import { createHash } from "node:crypto";
import { history, redo, undo, undoDepth } from "@codemirror/commands";
import { EditorState, type Transaction, type TransactionSpec } from "@codemirror/state";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ListingAdapter } from "../../test/recover/findHarness";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { drawStroke } from "../ink/StrokeRenderer";
import { inkSvgBody } from "../ink/SvgExport";
import { clearInkClipboard } from "../inline/InkClipboard";
import { inkApplied, inkEffect, inkHistorySupport, type InkOp } from "../inline/InkHistory";
import { inlineEditorHandlers, inlineInk, type InkOverlayPlugin } from "../inline/InkOverlay";
import { InlineInkStore } from "../inline/InlineInkStore";
import { mountOverlay, type MountedOverlay } from "../inline/mountRig.test.util";
import { emptyPage, parsePage, serializePage, type ImageData } from "../model/PageData";
import { PageStore, WRITE_ATTEMPTS, WRITE_RETRY_MS } from "../persistence/PageStore";
import { imagePath } from "./NoteImageFiles";

const hash = (v: Uint8Array) => createHash("sha256").update(v).digest("hex");
const utf8 = (s: string) => new TextEncoder().encode(s);
const fromLatin1 = (s: string) => Uint8Array.from(s, c => c.charCodeAt(0));
function latin1(bytes: Uint8Array): string {
	let s = "";
	for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192));
	return s;
}

const png = new Uint8Array(130184);
let seed = 7;
for (let i = 0; i < png.length; i++) {
	seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
	png[i] = seed >>> 24;
}
png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const pngHash = hash(png);

const note = "paste.md", id = "paste", folder = ".handwriting", live = folder + "/" + id + ".json";
const markdown = "---\r\nhandwriting-page-id: paste\r\n---\r\nuntouched\r\n";
const saved = emptyPage(id);
saved.surface = "inline";
saved.strokes = [342, 50, 61, 57, 36, 21, 35].map((n, i) => {
	const points = Array.from({ length: n }, (_, k) => ({
		x: 20 + i * 40 + k * 0.5, y: 30 + i * 9 + Math.sin(k / 5) * 12, pressure: 0.3 + (k % 7) / 20, t: k * 8,
	}));
	return { id: "old-" + i, tool: "pen", color: i % 2 ? "#1e66f5" : "#111111", width: 2, createdAt: 1000 + i,
		points, bbox: computeBBox(points, 4) } as InkStroke;
});
saved.unknownTop.extra = { keep: true };
const original = serializePage(saved);

const second = "other.md", otherPage = folder + "/other.json";
const otherMd = markdown.replace("paste", "other").replace("untouched", "peer stays");
const otherData = emptyPage("other");
otherData.surface = "inline";
otherData.strokes = [{ ...saved.strokes[0]!, id: "peer-before" }];
const otherRaw = serializePage(otherData);

class Disk extends ListingAdapter {
	async appendBinary(path: string, bytes: ArrayBuffer) {
		await this.write(path, latin1(new Uint8Array(bytes)));
	}
	async readBinary(path: string) {
		return Uint8Array.from(await this.read(path), c => c.charCodeAt(0)).buffer;
	}
}

function connect(ink: InlineInkStore, store: PageStore) {
	ink.attachHost({
		readPageId: path => path === second ? "other" : id,
		claimId: async () => { throw new Error("already has an ID"); },
		loadSidecar: key => store.load(key),
		scheduleSidecar: (key, page) => store.schedule(key, page),
		scheduleSidecarNow: (key, page) => store.saveNow(key, page),
		watchInlineSave: (page, life) => store.watchInlineSave(page, life),
		sidecarLanded: page => store.hasLanded(page),
		hasQueuedWrite: key => store.hasQueuedWrite(key),
		notify: vi.fn(),
	});
}

const mounted: MountedOverlay[] = [];
const decode = vi.fn(async (blob: Blob) => {
	const [width, height] = new Uint8Array(await blob.arrayBuffer());
	if (!width || !height) throw new Error("invalid image");
	return { width, height, close: vi.fn() };
});
const file = (w: number, h: number) => new File([new Uint8Array([w, h])], "image.png", { type: "image/png" });
beforeEach(() => {
	vi.useFakeTimers();
	vi.stubGlobal("window", globalThis);
	vi.stubGlobal("createImageBitmap", decode);
});
afterEach(() => {
	while (mounted.length) mounted.pop()!.destroy();
	inlineInk.byPath.clear();
	inlineInk.host = null;
	clearInkClipboard();
	vi.clearAllTimers();
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	decode.mockClear();
});

type Observed = { value: InkOp; historyMatch: boolean };
const observedOps: Observed[] = [];

async function open() {
	const disk = new Disk();
	disk.dirs.add(folder);
	disk.externalWrite(note, markdown);
	disk.externalWrite(live, original);
	let owner: unknown;
	const app = { vault: { adapter: disk, getFileByPath: (p: string) => p === note ? owner : null } };
	const store = new PageStore(app);
	connect(inlineInk, store);
	await inlineInk.ensureLoaded(note);
	function pane() {
		const m = mountOverlay(note, { app });
		mounted.push(m);
		const o = m.o as unknown as InkOverlayPlugin;
		const info = (o.view.state as unknown as { field(): { file: { path: string; extension: string } } }).field();
		info.file.extension = "md";
		if (owner) info.file = owner as typeof info.file;
		else owner = info.file;
		o.lastFile = owner as typeof o.lastFile;
		Object.assign(m.scrollDOM, { clientWidth: 800, clientHeight: 600, clientLeft: 0, clientTop: 0 });
		Object.assign(o, { cssWidth: 800, cssHeight: 600, penDown() {}, syncCamera() {}, scheduleRepaint() {},
			repaintPath() {}, updateExtent() {}, dissolveSelection() {} });
		let state = EditorState.create({ doc: markdown, extensions: [history(), inkHistorySupport()] });
		const dispatch = (tr: Transaction) => {
			state = tr.state;
			for (const effect of tr.effects) if (effect.is(inkEffect)) {
				observedOps.push({ value: JSON.parse(JSON.stringify(effect.value)) as InkOp,
					historyMatch: effect.value.historyIdentity === inlineInk.captureHistoryIdentity(note) });
				if (!tr.annotation(inkApplied)) expect(o.applyInkOp(effect.value)).toBe(true);
			}
		};
		const submit = vi.fn((spec: TransactionSpec) => dispatch(state.update(spec)));
		Object.assign(o.view, { plugin: () => o, dispatch: submit });
		const claim = () => {
			const router = m.o.router as { cb: { onPenDown(s: unknown, e: unknown): void } };
			router.cb.onPenDown({ x: 40, y: 40, pressure: 0.5 }, { pointerType: "pen", button: 0, buttons: 1 });
		};
		const paste = (files: File[], text: string) => {
			const items = files.map(f => ({ kind: "file", type: f.type, getAsFile: () => f }));
			const preventDefault = vi.fn(), stopPropagation = vi.fn();
			const e = { clipboardData: { files, items, getData: (type: string) => (type === "text/plain" ? text : "") }, preventDefault, stopPropagation };
			const taken = inlineEditorHandlers.paste!(e as unknown as ClipboardEvent, o.view);
			return [taken, preventDefault.mock.calls.length, stopPropagation.mock.calls.length];
		};
		return { o, m, info, claim, paste, submit, depth: () => undoDepth(state),
			undo: () => undo({ state, dispatch }), redo: () => redo({ state, dispatch }) };
	}
	const editor = pane();
	await vi.advanceTimersByTimeAsync(0);
	const flush = async () => {
		await vi.advanceTimersByTimeAsync(0);
		await inlineInk.settle();
		await store.flush();
	};
	return { ...editor, app, pane, disk, store, flush, replace: () => { owner = { path: note, extension: "md" }; } };
}

function paintTrace(strokes: readonly InkStroke[]) {
	const trace: unknown[] = [];
	const ctx = new Proxy({}, {
		get(_target, key) { return (...args: unknown[]) => { trace.push([key, ...args]); }; },
		set(_target, key, v) { trace.push([key, v]); return true; },
	}) as CanvasRenderingContext2D;
	for (const zoom of [1, 1.75]) for (const s of strokes) drawStroke(ctx, { x: 0, y: 0, zoom }, s, undefined, true, false);
	expect(trace.length).toBeGreaterThan(602);
	return { draws: trace.length, commands: hash(utf8(JSON.stringify(trace))), svg: hash(utf8(inkSvgBody([...strokes]))) };
}

const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const modes = ["control", "batch", "binary-pending", "page-pending", "held-restart", "binary-rejected", "page-rejected",
	"owner-replaced", "held-before"] as const;

it.each(modes)("a pasted picture is saved before it shows: %s", async mode => {
	observedOps.length = 0;
	const e = await open();
	e.disk.externalWrite(second, otherMd);
	e.disk.externalWrite(otherPage, otherRaw);
	await inlineInk.ensureLoaded(second);
	const originalRecord = inlineInk.record(note), originalFile = e.info.file, token = inlineInk.captureHistoryIdentity(note);
	const secondPane = e.pane();
	await vi.advanceTimersByTimeAsync(0);
	const before = JSON.stringify(inlineInk.strokes(note)), appearance = paintTrace(inlineInk.strokes(note));
	const peerBefore = JSON.stringify(inlineInk.strokes(second));
	const batch = mode === "batch";
	const incoming = [new File([png], "circuit.png", { type: "image/png" })];
	if (batch) incoming.push(file(110, 63), file(60, 25));
	const wanted = [pngHash, ...(batch ? [hash(new Uint8Array([110, 63])), hash(new Uint8Array([60, 25]))] : [])];

	const state = (disk: Disk = e.disk, ink: InlineInkStore = inlineInk) => {
		const page = JSON.parse(disk.files.get(live)!) as { strokes: unknown; extra: unknown };
		const peer = JSON.parse(disk.files.get(otherPage)!) as { images?: unknown[] };
		const refs: ImageData[] = parsePage(disk.files.get(live)!, id).data.images;
		const hashes = refs.map(i => disk.files.get(imagePath(folder, id, i.id)))
			.map(v => v == null ? null : hash(fromLatin1(v)));
		const app = e.app as { vault: { getFileByPath(p: string): unknown } };
		return copy({
			refs, hashes, ready: refs.length === wanted.length && hashes.every((h, i) => h === wanted[i]),
			shown: ink.images(note), other: ink.images(second), peerRefs: peer.images ?? [],
			firstPage: ink.pageIdOf(note), secondPage: ink.pageIdOf(second),
			firstMd: disk.files.get(note) === markdown, otherMd: disk.files.get(second) === otherMd,
			priorInk: JSON.stringify(page.strokes) === JSON.stringify((JSON.parse(original) as { strokes: unknown }).strokes) &&
				JSON.stringify(ink.strokes(note)) === before,
			priorPeer: disk.files.get(otherPage) === otherRaw && JSON.stringify(ink.strokes(second)) === peerBefore,
			extra: page.extra,
			same: ink === inlineInk ? {
				record: ink.record(note) === originalRecord, file: app.vault.getFileByPath(note) === originalFile,
				history: ink.pathForHistoryIdentity(token) === note, dispatch: e.submit.mock.calls.length, undo: e.depth(),
				otherPaneUndo: secondPane.depth(),
			} : null,
		});
	};
	type Snap = ReturnType<typeof state> & { label: string; files: { path: string; n: number; sha: string }[]; paint: ReturnType<typeof paintTrace> };
	const capture = (label: string, disk: Disk = e.disk, ink: InlineInkStore = inlineInk): Snap => {
		const files = [...disk.files].map(([path, value]) => {
			const bytes = path.endsWith(".md") || path.endsWith(".json") ? utf8(value) : fromLatin1(value);
			return { path, n: bytes.length, sha: hash(bytes) };
		});
		return { label, ...state(disk, ink), files, paint: paintTrace(ink.strokes(note)) };
	};
	const cold = async (label: string) => {
		const disk = new Disk();
		disk.dirs.add(folder);
		for (const [path, b] of e.disk.files) disk.externalWrite(path, b);
		const store = new PageStore({ vault: { adapter: disk } }), ink = new InlineInkStore();
		connect(ink, store);
		await ink.ensureLoaded(note);
		await ink.ensureLoaded(second);
		await ink.settle();
		await store.flush();
		return capture(label, disk, ink);
	};
	const priorKept = (s: Snap) => {
		expect([s.firstPage, s.secondPage, s.firstMd, s.otherMd, s.priorInk, s.priorPeer, s.extra, s.other, s.peerRefs, s.paint])
			.toEqual([id, "other", true, true, true, true, { keep: true }, [], [], appearance]);
		if (s.same) expect(s.same.otherPaneUndo).toBe(0);
	};

	const snaps: Snap[] = [], precommit: Snap[] = [];
	const dispatches: { when: ReturnType<typeof state>; op: InkOp }[] = [];
	const appends: string[] = [], writes: string[] = [], submitted: { n: number; sha: string }[] = [];
	const actual = e.o.view.dispatch.bind(e.o.view);
	Object.assign(e.o.view, { dispatch: (spec: TransactionSpec) => {
		const effects = spec.effects as { is?(t: unknown): boolean; value?: InkOp } | undefined;
		if (effects?.is?.(inkEffect)) dispatches.push({ when: state(), op: copy(effects.value!) });
		return actual(spec);
	} });
	vi.spyOn(console, "error").mockImplementation(() => {});
	e.store.onWriteError = vi.fn();
	let resume = () => {};
	const waiting = new Promise<void>(done => { resume = done; });
	let stopped = "";
	const pause = async (kind: string) => {
		if (stopped) return;
		stopped = kind;
		await waiting;
	};
	const append = e.disk.appendBinary.bind(e.disk), write = e.disk.write.bind(e.disk);
	e.disk.appendBinary = async (path: string, b: ArrayBuffer) => {
		appends.push(path);
		if (mode === "binary-pending" || mode === "held-restart") await pause("binary");
		if (mode === "binary-rejected") throw Error("injected picture refusal");
		await append(path, b);
	};
	e.disk.write = async (path: string, d: string) => {
		if (path.endsWith(".json.tmp") && d.startsWith("{")) {
			const page = JSON.parse(d) as { images?: unknown[] };
			if (page.images?.length) {
				writes.push(path);
				if (mode === "page-pending") await pause("placement");
				if (mode === "page-rejected") throw Error("injected placement refusal");
			}
		}
		return write(path, d);
	};
	const closed = vi.fn();
	decode.mockImplementationOnce(async (blob: Blob) => {
		const bytes = new Uint8Array(await blob.arrayBuffer());
		submitted.push({ n: bytes.length, sha: hash(bytes) });
		return { width: 1316, height: 602, close: closed };
	});

	if (mode === "held-before") inlineInk.markDuplicateLocked(note, second);
	snaps.push(capture("before"));
	e.claim();
	const handler = e.paste(incoming, "mixed");
	if (mode === "owner-replaced") e.replace();
	const synchronous = state();
	await vi.advanceTimersByTimeAsync(0);
	if (mode === "page-pending" && !stopped) await vi.advanceTimersByTimeAsync(700);
	if (stopped) {
		precommit.push(capture("paused"));
		if (mode === "held-restart") {
			inlineInk.markDuplicateLocked(note, second);
			precommit.push(capture("locked"));
		}
		resume();
	}
	await vi.advanceTimersByTimeAsync(WRITE_ATTEMPTS * WRITE_RETRY_MS + 700);
	await inlineInk.settle();
	if (mode !== "page-rejected") await e.store.flush();
	await vi.advanceTimersByTimeAsync(0);
	const settled = capture("settled");
	snaps.push(settled, ...precommit);
	const first = await cold("cold");
	snaps.push(first);

	for (const snap of snaps) priorKept(snap);
	expect(handler).toEqual([true, 1, 1]);
	expect([synchronous.shown.length, synchronous.same!.undo]).toEqual([0, 0]);
	expect(first.files).toEqual(settled.files);
	if (mode === "held-before" || mode === "owner-replaced") {
		expect([settled.shown.length, settled.same!.undo, dispatches.length, first.refs.length, appends.length, e.disk.log.length])
			.toEqual([0, 0, 0, 0, 0, 0]);
		expect(decode).toHaveBeenCalledTimes(mode === "held-before" ? 0 : 1);
		return;
	}
	expect(submitted).toEqual([{ n: 130184, sha: pngHash }]);
	expect(closed).toHaveBeenCalledTimes(1);
	if (mode === "held-restart" || mode === "binary-pending") expect(stopped).toBe("binary");
	if (mode === "page-pending") expect(stopped).toBe("placement");
	if (mode === "binary-rejected") expect(appends.length).toBeGreaterThan(0);
	if (mode === "page-rejected") expect(writes.length).toBeGreaterThan(0);
	if (mode === "held-restart" || mode === "binary-rejected" || mode === "page-rejected") {
		expect(first.refs).toEqual([]);
		expect(first.shown).toEqual([]);
		expect([settled.shown.length, settled.same!.dispatch, settled.same!.undo], "no live or undoable picture on interrupted save")
			.toEqual([0, 0, 0]);
		expect(dispatches).toHaveLength(0);
		expect(e.store.latestUnlanded(id)?.images ?? []).toEqual([]);
		await e.store.flush();
		expect(parsePage(e.disk.files.get(live)!, id).data.images).toEqual([]);
		return;
	}
	expect(settled.ready).toBe(true);
	expect(settled.same).toEqual({ record: true, file: true, history: true, dispatch: 1, undo: 1, otherPaneUndo: 0 });
	expect(settled.shown).toEqual(settled.refs);
	expect(first.refs).toEqual(settled.refs);
	expect(first.shown).toEqual(settled.refs);
	expect(first.hashes).toEqual(wanted);
	expect(new Set(first.refs.map(i => i.id)).size).toBe(incoming.length);
	expect(first.refs[0]).toMatchObject({ x: 200, y: 208.51, width: 400, height: 182.98, z: 0 });
	if (batch) {
		expect(first.refs[1]).toMatchObject({ x: 200, y: 407.49, width: 110, height: 63, z: 1 });
		expect(first.refs[2]).toMatchObject({ x: 200, y: 486.49, width: 60, height: 25, z: 2 });
	}
	const step = dispatches[0]!.op as Extract<InkOp, { type: "replace" }>;
	expect([step.path, step.pageId, step.images?.before, step.images?.after, observedOps[0]!.historyMatch])
		.toEqual([note, id, [], first.refs, true]);
	if (mode === "control" || batch) {
		expect(e.undo()).toBe(true);
		await e.flush();
		const removed = capture("undo");
		expect([removed.shown, removed.refs, removed.same!.undo]).toEqual([[], [], 0]);
		priorKept(removed);
		expect(e.redo()).toBe(true);
		await e.flush();
		const restored = capture("redo");
		const again = await cold("coldRedo");
		priorKept(restored);
		priorKept(again);
		expect([restored.shown, restored.refs, restored.same!.undo, restored.same!.dispatch]).toEqual([first.refs, first.refs, 1, 1]);
		expect(again.files).toEqual(first.files);
		expect(again.hashes).toEqual(wanted);
		expect(observedOps.map(op => {
			const images = (op.value as Extract<InkOp, { type: "replace" }>).images;
			return [op.historyMatch, images?.before, images?.after];
		})).toEqual([[true, [], first.refs], [true, first.refs, []], [true, [], first.refs]]);
		return;
	}
	for (const point of precommit) {
		expect([point.shown.length, point.same!.undo, point.same!.dispatch], "no shared image or Undo before binary and placement land")
			.toEqual([0, 0, 0]);
	}
	expect(dispatches[0]!.when.ready, "only dispatch after the original binary and placement are on disk").toBe(true);
	expect(dispatches[0]!.when.refs).toEqual(first.refs);
});

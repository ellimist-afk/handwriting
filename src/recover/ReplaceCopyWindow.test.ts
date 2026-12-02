// Replace onto an open note while another pane on it begins an erase or a selection drag inside Replace's copy.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EditorState, Transaction, type TransactionSpec } from "@codemirror/state";
import { history, undo } from "@codemirror/commands";

vi.mock("obsidian", async (importOriginal) => {
	const actual = (await importOriginal()) as Record<string, unknown>;
	return {
		...actual,
		Notice: class {
			constructor(_message: string) { /* recorded nowhere */ }
			hide(): void { /* no-op */ }
		},
	};
});

import { InkOverlayPlugin, inlineInk } from "../inline/InkOverlay";
import { inkApplied, inkEffect, inkHistorySupport } from "../inline/InkHistory";
import type { InlineInkHost } from "../inline/InlineInkStore";
import { resetTipModeForTest } from "../inline/TipMode";
import { resetForks } from "../persistence/ForkResolution";
import { PageStore } from "../persistence/PageStore";
import { FakeAdapter } from "../persistence/FakeAdapter";
import { emptyPage, parsePage, serializePage, type PageData } from "../model/PageData";
import type { InkStroke } from "../ink/Stroke";
import { inkReadStamp, type FoundRow } from "./FindInk";
import { REPLACE_WORDS, replaceRow } from "./ReplaceInk";
import { replaceHostFor } from "./ReplaceInkHost";
import { findInkLookups } from "./FindInkModal";
import { lookups } from "../../test/recover/findHarness";

type Fields = Record<string, any>;
const noop = (): undefined => undefined;
let serial = 0;
const made: Fields[] = [];
const paths = new Set<string>();

beforeEach(() => {
	vi.stubGlobal("window", globalThis);
	(inlineInk as unknown as { host: InlineInkHost | null }).host = null;
	resetTipModeForTest();
	resetForks();
	vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
	for (const o of made.splice(0)) {
		try { (o.destroy as () => void)(); } catch { /* inert rig: teardown of unmounted parts */ }
	}
	for (const p of paths) inlineInk.handleDelete(p);
	paths.clear();
	(inlineInk as unknown as { host: InlineInkHost | null }).host = null;
	resetForks();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

function stroke(id: string, x: number, y: number): InkStroke {
	const points = [];
	for (let i = 0; i <= 10; i++) points.push({ x: x + i * 4, y: y + (i % 2) * 6, pressure: 0.5, t: i * 8 });
	return { id, tool: "pen", color: "#000000", width: 2, points, bbox: { x, y, width: 40, height: 6 }, createdAt: 0 };
}

/** The live page: twelve strokes in a grid. */
const LIVE = Array.from({ length: 12 }, (_, i) => stroke(`s${i}`, (i % 4) * 60, Math.floor(i / 4) * 40));
/** The copy Replace puts back: no s1 or s5, and a stroke of its own, o1. */
const MINE = [...LIVE.filter((s) => s.id !== "s1" && s.id !== "s5"), stroke("o1", 300, 0)];
/** The live page with s1 and s5 erased, and s1 and s5 alone. */
const LIVE_LESS = LIVE.filter((s) => s.id !== "s1" && s.id !== "s5");
const S1_S5 = LIVE.filter((s) => s.id === "s1" || s.id === "s5");

const inlinePage = (id: string, strokes: readonly InkStroke[]): PageData => {
	const p = emptyPage(id);
	p.surface = "inline";
	p.strokes = strokes.map((s) => structuredClone(s));
	return p;
};

/** One editor pane on the note: a constructed overlay with inert paint parts, its own CodeMirror history. */
function pane(path: () => string) {
	const win = {
		requestAnimationFrame: () => 1, cancelAnimationFrame: noop, setTimeout: () => 0, clearTimeout: noop,
		devicePixelRatio: 1, getComputedStyle: () => ({ fontSize: "16px" }),
	};
	const classList = { add: noop, remove: noop, contains: () => false, toggle: noop };
	const dom = { isConnected: true, ownerDocument: { defaultView: win }, parentElement: null, closest: () => null, classList };
	const scrollDOM = { addEventListener: noop, removeEventListener: noop, classList };
	const o = new InkOverlayPlugin({ dom, scrollDOM, contentDOM: {}, state: { field: () => undefined } } as never) as unknown as Fields;
	made.push(o);
	let state = EditorState.create({ doc: "note", extensions: [history(), inkHistorySupport()] });
	let recorded = 0;
	const dispatch = (input: Transaction | TransactionSpec): void => {
		const tr = input instanceof Transaction ? input : state.update(input);
		state = tr.state;
		for (const e of tr.effects) {
			if (!e.is(inkEffect)) continue;
			if (tr.annotation(inkApplied)) recorded++;
			else o.applyInkOp(e.value);
		}
	};
	Object.assign(o, {
		view: { dom, scrollDOM, contentDOM: {}, get state() { return state; }, dispatch },
		container: { remove: noop, setCssStyles: noop }, scale: 1, cssScale: 1, filePath: path,
		camera: { screenToWorld: (x: number, y: number) => ({ x, y }), snapshot: { x: 0, y: 0, zoom: 1 } },
		redrawSelectionUI: noop, refreshStrip: noop, retirePanSettle: noop, indexDirty: true,
		scheduleRepaint: noop, repaintPath: noop, frontierCache: { invalidate: noop },
		frame: { locked: true, cancel() { this.locked = false; }, end() { this.locked = false; } },
		router: { abandonActiveStroke: () => false, finishActiveStroke: noop, dispose: noop, refreshRect: noop },
		selectionDeleteKeys: { reset: noop }, clearSnapPreview: noop, hidePenCursor: noop, hideEraserCursor: noop,
		hideSpaceCursor: noop, hideLassoCursor: noop, clearSpaceFeedback: noop, stopFrameTicker: noop, updateExtent: noop,
		mobileTools: null, noteZoomControls: null, damage: { addRect: noop, addAll: noop },
		handleResize: noop, updateHandwritingPageClass: noop,
		wet: { clear: noop }, highlightWet: { clear: noop }, highlightWetCanvas: { setCssStyles: noop },
		tail: { clearAll: noop, clear: noop, prepareLive: noop }, activeWet: { clearStroke: noop }, cssWidth: 800, cssHeight: 600,
	});
	Object.defineProperty(o, "emptyNotice", { value: { claim: noop, forgetAll: noop } });
	return {
		o,
		steps: () => recorded,
		undo: () => undo({ state, dispatch }),
	};
}
type Pane = ReturnType<typeof pane>;

/** One open note whose live page starts empty on disk, a kept copy holding MINE, and the plugin's Replace host over the real store. */
async function rig(opts: { realLookups?: boolean } = {}) {
	const n = ++serial;
	const path = `replace-window-${n}.md`;
	paths.add(path);
	const pageId = `replace-window-id-${n}`;
	const folder = ".handwriting";
	const live = `${folder}/${pageId}.json`;
	const adapter = new FakeAdapter();
	adapter.dirs.add(folder);
	adapter.externalWrite(live, serializePage(inlinePage(pageId, [])));
	const copyPath = `${folder}/${pageId}.conflict-1700000000000.json`;
	const copyText = serializePage(inlinePage(pageId, MINE));
	adapter.externalWrite(copyPath, copyText);
	const store = new PageStore({ vault: { adapter } } as never);
	// As PluginOnload.ts wires it.
	inlineInk.attachHost({
		readPageId: (p) => (p === path ? pageId : null),
		claimId: async () => ({ pageId }),
		loadSidecar: (id) => store.load(id),
		scheduleSidecar: (id, page) => store.schedule(id, page),
		scheduleSidecarNow: (id, page) => store.saveNow(id, page),
		prepareExternalAdoption: (id, outgoing) => store.prepareExternalAdoption(id, outgoing),
		acceptExternalAdoption: (prepared) => store.acceptExternalAdoption(prepared),
		sidecarChanged: (id) => store.externallyChanged(id),
		hasQueuedWrite: (id) => store.hasQueuedWrite(id),
		sidecarLanded: (page) => store.hasLanded(page),
		panesQuiet: () => true,
		notify: noop,
	});
	await inlineInk.ensureLoaded(path);
	expect(ids(inlineInk.strokes(path)), "precondition: the note starts empty").toEqual([]);
	const b = pane(() => path);
	const plugin = {
		app: { vault: { adapter, getFileByPath: () => null, getMarkdownFiles: () => [{ path }] }, loadLocalStorage: () => null },
		store,
		notePathFor: () => path,
		pdfStore: {
			restoreRevision: () => false, generation: () => null, inkReady: () => true,
			damagedLockLosesNothing: () => true, isEarlyBlank: () => false, waitingDeletions: () => new Set<string>(),
		},
		pdfInk: new Map(), pdfIds: new Map(), pdfFiles: new Map(),
		// What the plugin's own lookups read: the census, the owner ledger and its waits.
		pageIdWatchReady: true,
		recentPageIdFor: (file: { path: string }) => (file.path === path ? pageId : undefined),
		pageIds: { owner: () => undefined, idsOf: (p: string) => (p === path ? [pageId] : []) },
		declaimTimers: new Map<string, number>(), pendingRecycle: new Map(), settings: { partDoneFollows: {} },
	};
	const look = opts.realLookups ? findInkLookups(plugin as never) : lookups({ [pageId]: [path] });
	const host = replaceHostFor(plugin as never, look);
	const row: FoundRow = {
		path: copyPath, where: "kept", kind: "conflict", pageId, presentation: false, pdf: false, notes: [path],
		pdfPaths: [], olderPdfVersion: false, pdfGone: false, readStamp: await inkReadStamp(copyText), canPutBack: true,
		strokes: MINE.length, textBoxes: 0, images: 0, readable: true, date: 0,
	};
	return {
		path, pageId, b, store, row, host,
		note: () => inlineInk.strokes(path),
		/** The page on disk as it stands, no queued write flushed. */
		file(): readonly InkStroke[] {
			const text = adapter.files.get(live);
			expect(text, "the live ink file is on disk").toBeDefined();
			return parsePage(text!, pageId).data.strokes;
		},
		/** The page on disk once every queued write has landed. */
		async disk(): Promise<readonly InkStroke[]> {
			await store.flush();
			const text = adapter.files.get(live);
			expect(text, "the live ink file is on disk").toBeDefined();
			return parsePage(text!, pageId).data.strokes;
		},
	};
}
type Rig = Awaited<ReturnType<typeof rig>>;

const ids = (s: readonly InkStroke[]): string[] => s.map((x) => x.id);
const sample = (x: number, y: number) => ({ x, y, pressure: 0.5, timestamp: 0, tiltX: 0, tiltY: 0 });

function samePage(got: readonly InkStroke[], want: readonly InkStroke[], what: string): void {
	const key = (s: InkStroke) => `${s.id} ${JSON.stringify(s.points.map((p) => [p.x, p.y]))}`;
	const check = what.startsWith("precondition") ? expect : expect.soft;
	check([...got].map(key).sort(), what).toEqual([...want].map(key).sort());
}

/** B's whole-stroke eraser drag: pen-down fields, then the live erase of s1 and s5. */
function eraseStart(r: Rig, b: Pane): void {
	const o = b.o;
	(o.erasePieces as Set<string>).clear();
	Object.assign(o, {
		mode: "erase", erased: [], eraseWhole: true,
		eraseFrom: [...inlineInk.strokes(r.path)],
		eraseHistoryIdentity: inlineInk.captureHistoryIdentity(r.path),
	});
	for (let y = 0; y <= 46; y += 4) o.eraseAt(sample(80, y));
	expect(ids(r.note()), "precondition: the erase took s1 and s5 off the note live").not.toContain("s1");
	expect(ids(r.note())).not.toContain("s5");
	expect((o.erased as unknown[]).length, "precondition: the erase recorded both originals").toBe(2);
}

/** B's selection drag: the grab inside the selection carries s0 and s2 as a picture until the lift. */
function dragStart(r: Rig, b: Pane): void {
	const o = b.o;
	(o.selection as { selectExactly(ids: readonly string[]): void }).selectExactly(["s0", "s2"]);
	o.mode = "lasso";
	o.lassoDown(sample(20, 3));
	expect(o.spaceSnapshot?.kind, "precondition: the grab carries the selection as a picture").toBe("lasso");
	for (let i = 1; i <= 5; i++) o.lassoMove([sample(20 + i * 7, 3 + i * 3)]);
	expect(o.dragTotal, "precondition: the drag has moved").toEqual({ dx: 35, dy: 15 });
	samePage(r.note(), LIVE, "precondition: a picture drag moves nothing in the store before the lift");
}
const lift = (b: Pane): void => (b.o.endPenGesture as () => void)();

/** Counts Replace's copies of the live page; with `during`, runs it inside the first one; with `after`, once it is made. */
function wrapCopy(r: Rig, during?: () => void, after?: () => void): () => number {
	const store = r.store as unknown as { preserve(id: string): Promise<unknown> };
	const orig = store.preserve.bind(store);
	let copies = 0;
	store.preserve = async (id: string) => {
		copies++;
		if (copies === 1) during?.();
		const kept = await orig(id);
		if (copies === 1) after?.();
		return kept;
	};
	return () => copies;
}

/** Seeds strokes in memory on the open note without writing the live file on disk. */
function seedLive(r: Rig, strokes: readonly InkStroke[] = LIVE): void {
	const rec = inlineInk.record(r.path);
	rec.strokes = strokes.map((s) => structuredClone(s));
	rec.mutationGeneration++;
}

describe("Replace onto an open note while another pane on it begins a gesture inside Replace's copy", () => {
	it("cell: ink reaches the note inside Replace's copy and B's eraser begins on it: refused with the has-ink line, nothing handed over", async () => {
		const r = await rig();
		const copies = wrapCopy(r, () => {
			seedLive(r);
			eraseStart(r, r.b);
		});
		const out = await replaceRow(r.row, r.host);
		expect(out, "the note holds ink once the copy is made: refused").toEqual({ replaced: false, reason: REPLACE_WORDS.noteHasInk });
		expect(copies(), "precondition: the ink and B's erase came inside Replace's one copy").toBe(1);
		samePage(r.note(), LIVE, "the note keeps its ink, B's erase put back");
		lift(r.b);
		r.b.undo();
		expect(ids(r.note()), "nothing of the copy reached the note").not.toContain("o1");
		expect(ids(await r.disk()), "nothing of the copy reached the saved page").not.toContain("o1");
	});

	it("control: no gesture in the window: Replace writes the copy, and an Undo in B changes nothing", async () => {
		const r = await rig();
		const copies = wrapCopy(r);
		const out = await replaceRow(r.row, r.host);
		expect(out, "precondition: Replace wrote the copy").toMatchObject({ replaced: true });
		expect(copies(), "precondition: Replace made one copy").toBe(1);
		samePage(r.note(), MINE, "the note shows the page Replace wrote");
		samePage(await r.disk(), MINE, "the saved page is the page Replace wrote");
		expect(r.b.steps(), "B has no step").toBe(0);
		r.b.undo();
		samePage(r.note(), MINE, "the note after an Undo in B");
		samePage(await r.disk(), MINE, "the saved page after an Undo in B");
	});

	it("control 2: B's eraser begun before Replace, ended at its first step, puts s1 and s5 back: refused with the has-ink line, nothing handed over", async () => {
		const r = await rig();
		seedLive(r, S1_S5);
		eraseStart(r, r.b);
		const copies = wrapCopy(r);
		const out = await replaceRow(r.row, r.host);
		expect(out, "the note holds ink once the copy is made: refused").toEqual({ replaced: false, reason: REPLACE_WORDS.noteHasInk });
		expect(copies(), "precondition: Replace made one copy").toBe(1);
		samePage(r.note(), S1_S5, "the note keeps s1 and s5");
		samePage(r.file(), S1_S5, "the live file holds the note's own s1 and s5 and nothing of the copy");
		lift(r.b);
		r.b.undo();
		expect(ids(r.note()), "nothing of the copy reached the note").not.toContain("o1");
		expect(ids(await r.disk()), "nothing of the copy reached the saved page").not.toContain("o1");
	});

	it("drag: ink reaches the note inside Replace's copy and B's selection drag begins on it: refused with the has-ink line, nothing handed over", async () => {
		const r = await rig();
		const copies = wrapCopy(r, () => {
			seedLive(r);
			dragStart(r, r.b);
		});
		const out = await replaceRow(r.row, r.host);
		expect(out, "the note holds ink once the copy is made: refused").toEqual({ replaced: false, reason: REPLACE_WORDS.noteHasInk });
		expect(copies(), "precondition: the ink and B's drag came inside Replace's one copy").toBe(1);
		samePage(r.note(), LIVE, "the note keeps its ink, B's drag ended");
		lift(r.b);
		r.b.undo();
		expect(ids(r.note()), "nothing of the copy reached the note").not.toContain("o1");
		expect(ids(await r.disk()), "nothing of the copy reached the saved page").not.toContain("o1");
	});

	it("cell 2: ink reaches the note inside Replace's copy and B's eraser takes all of it there: refused with the has-ink line, s1 and s5 kept", async () => {
		const r = await rig();
		const copies = wrapCopy(r, () => {
			seedLive(r, S1_S5);
			eraseStart(r, r.b);
		});
		const out = await replaceRow(r.row, r.host);
		expect(copies(), "precondition: the ink and B's erase came inside Replace's one copy").toBe(1);
		expect(out, "the erase ends before the page is asked again: refused").toEqual({ replaced: false, reason: REPLACE_WORDS.noteHasInk });
		samePage(r.note(), S1_S5, "the note keeps s1 and s5");
		lift(r.b);
		r.b.undo();
		expect(ids(r.note()), "nothing of the copy reached the note").not.toContain("o1");
		samePage(await r.disk(), S1_S5, "the saved page holds s1 and s5 and nothing of the copy");
	});

	it("cell 3: a save queued on the note's page while Replace's copy is made, no ink in memory: refused with the has-ink line, the queued page lands", async () => {
		const r = await rig({ realLookups: true });
		const queued = inlinePage(r.pageId, [stroke("q1", 0, 200)]);
		const copies = wrapCopy(r, undefined, () => r.store.schedule(r.pageId, queued));
		const out = await replaceRow(r.row, r.host);
		expect(copies(), "precondition: the save was queued once Replace's one copy was made").toBe(1);
		expect(out, "the queued save is asked again: refused").toEqual({ replaced: false, reason: REPLACE_WORDS.noteHasInk });
		expect(ids(r.note()), "nothing of the copy reached the note").toEqual([]);
		expect(ids(await r.disk()), "the queued page lands, nothing of the copy").toEqual(["q1"]);
	});
});

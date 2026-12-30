import { history, redo, undo, undoDepth } from "@codemirror/commands";
import { EditorState, type Transaction, type TransactionSpec } from "@codemirror/state";
import { editorInfoField } from "obsidian";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ListingAdapter, stroke } from "../../test/recover/findHarness";
import { clearInkClipboard, copyInk, inkClipboardMarker } from "../inline/InkClipboard";
import { inkApplied, inkEffect, inkHistorySupport } from "../inline/InkHistory";
import { inlineEditorHandlers, inlineInk, type InkOverlayPlugin } from "../inline/InkOverlay";
import { parseMarkdownPage } from "../model/MarkdownPage";
import { InlineInkStore } from "../inline/InlineInkStore";
import { mountOverlay, type MountedOverlay } from "../inline/mountRig.test.util";
import { emptyPage, parsePage, serializePage, type ImageData } from "../model/PageData";
import { PageStore, WRITE_ATTEMPTS, WRITE_RETRY_MS } from "../persistence/PageStore";
import { imagePath, readImageBytes } from "./NoteImageFiles";
import { noteInput } from "./NoteImageInput";
import { insertNoteImages, saveThenInsertNoteImages } from "./NoteImageStore";
import { watchPointer } from "./NotePointer";

const note = "paste.md", id = "paste", folder = ".handwriting", live = folder + "/" + id + ".json";
const markdown = "---\r\nhandwriting-page-id: paste\r\n---\r\nuntouched\r\n";
const saved = emptyPage(id);
saved.surface = "inline";
saved.strokes = Array.from({ length: 7 }, (_, i) => {
	const s = stroke("old-" + i, 20 + i);
	delete s.page;
	return s;
});
saved.unknownTop.extra = { keep: true };
const original = serializePage(saved);

class Disk extends ListingAdapter {
	fail = false;
	async appendBinary(path: string, bytes: ArrayBuffer) {
		if (this.fail) throw new Error("binary write refused");
		await this.write(path, String.fromCharCode(...new Uint8Array(bytes)));
	}
	async readBinary(path: string) {
		return Uint8Array.from(await this.read(path), c => c.charCodeAt(0)).buffer;
	}
}

function connect(ink: InlineInkStore, store: PageStore, pageId: string | null = id) {
	ink.attachHost({
		readPageId: () => pageId,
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
const file = (w = 80, h = 50) => new File([new Uint8Array([w, h])], "image.png", { type: "image/png" });
const itemOf = (f: File, gives: File | null = f) => ({ kind: "file", type: f.type, getAsFile: () => gives });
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

async function open(freshNote?: string) {
	const disk = new Disk();
	disk.dirs.add(folder);
	disk.externalWrite(note, freshNote ?? markdown);
	if (freshNote === undefined) disk.externalWrite(live, original);
	let owner: unknown;
	const app = { vault: { adapter: disk, getFileByPath: (p: string) => p === note ? owner : null } };
	const store = new PageStore(app);
	connect(inlineInk, store, freshNote === undefined ? id : null);
	await inlineInk.ensureLoaded(note);
	function pane() {
		const m = mountOverlay(note, { app });
		mounted.push(m);
		const o = m.o as unknown as InkOverlayPlugin;
		const fields = o.view.state as unknown as { field(f?: unknown): { file: { path: string; extension: string } } | undefined };
		const info = fields.field(editorInfoField)!;
		fields.field = (f?: unknown) => (f === editorInfoField ? info : undefined);
		info.file.extension = "md";
		if (owner) info.file = owner as typeof info.file;
		else owner = info.file;
		o.lastFile = owner;
		Object.assign(m.scrollDOM, { clientWidth: 800, clientHeight: 600, clientLeft: 0, clientTop: 0 });
		Object.assign(o, { cssWidth: 800, cssHeight: 600, penDown() {}, syncCamera() {}, scheduleRepaint() {},
			repaintPath() {}, updateExtent() {}, dissolveSelection() {} });
		let state = EditorState.create({ doc: freshNote ?? markdown, extensions: [history(), inkHistorySupport()] });
		const dispatch = (tr: Transaction) => {
			state = tr.state;
			for (const effect of tr.effects) if (effect.is(inkEffect) && !tr.annotation(inkApplied)) {
				expect(o.applyInkOp(effect.value)).toBe(true);
			}
		};
		const submit = vi.fn((spec: TransactionSpec) => dispatch(state.update(spec)));
		Object.assign(o.view, { plugin: () => o, dispatch: submit });
		const claim = () => {
			const router = m.o.router as { cb: { onPenDown(s: unknown, e: unknown): void } };
			router.cb.onPenDown({ x: 40, y: 40, pressure: 0.5 }, { pointerType: "pen", button: 0, buttons: 1 });
		};
		const paste = (files: File[], text = "", filesOnly = false, items: unknown[] = filesOnly ? [] : files.map(f => itemOf(f))) => {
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
		expect(disk.files.get(note)).toBe(markdown);
		const raw = disk.files.get(live)!;
		expect(raw).toContain('"strokes":' + JSON.stringify(JSON.parse(original).strokes));
		expect(JSON.parse(raw).extra).toEqual({ keep: true });
		return parsePage(raw, id).data;
	};
	return { ...editor, pane, disk, store, flush, replace: () => { owner = { path: note, extension: "md" }; } };
}

const claimed = [true, 1, 1], untouched = [false, 0, 0];
it("writable control saves a picture and its bytes through the existing store", async () => {
	const { store, flush } = await open();
	const image = { id: "control", x: 10, y: 20, width: 80, height: 50, z: 0 };
	expect(insertNoteImages(inlineInk, inlineInk.captureHistoryIdentity(note), store,
		[{ image, bytes: await file().arrayBuffer() }])).not.toBeNull();
	expect((await flush()).images).toEqual([image]);
	expect(await readImageBytes(store, id, image.id)).toEqual(await file().arrayBuffer());
});

it("a claimed stroke then a mixed clipboard takes the image once without editing Markdown", async () => {
	const e = await open();
	e.claim();
	expect(e.paste([file()], "also text")).toEqual(claimed);
	const page = await e.flush();
	expect(page.images).toEqual([{ id: expect.any(String), x: 360, y: 275, width: 80, height: 50, z: 0 }]);
	expect(e.submit).toHaveBeenCalledTimes(1);
	expect(e.depth()).toBe(1);
	expect(await readImageBytes(e.store, id, page.images[0]!.id)).toEqual(await file().arrayBuffer());
});

it("typing leaves the event alone even when the clipboard includes an image", async () => {
	const e = await open();
	expect(e.paste([file()], "hello")).toEqual(untouched);
	expect(decode).not.toHaveBeenCalled();
	expect((await e.flush()).images).toEqual([]);
	expect(e.disk.log).toEqual([]);
});

it("three files form one column and one history entry through Undo, Redo and a cold read", async () => {
	const e = await open();
	e.claim();
	const files = [file(), file(110, 63), file(60, 25)];
	expect(e.paste(files, "", true)).toEqual(claimed);
	const page = await e.flush();
	const images = page.images;
	expect(images.map(({ id: _id, ...box }) => box)).toEqual([
		{ x: 360, y: 275, width: 80, height: 50, z: 0 },
		{ x: 360, y: 341, width: 110, height: 63, z: 1 },
		{ x: 360, y: 420, width: 60, height: 25, z: 2 },
	]);
	expect(new Set(images.map(i => i.id)).size).toBe(3);
	expect(e.depth()).toBe(1);
	expect(e.undo()).toBe(true);
	expect((await e.flush()).images).toEqual([]);
	expect(e.depth()).toBe(0);
	expect(e.redo()).toBe(true);
	expect((await e.flush()).images).toEqual(images);
	const cold = new Disk();
	cold.dirs.add(folder);
	for (const [path, bytes] of e.disk.files) cold.externalWrite(path, bytes);
	const store = new PageStore({ vault: { adapter: cold } });
	const ink = new InlineInkStore();
	connect(ink, store);
	await ink.ensureLoaded(note);
	expect(ink.images(note)).toEqual(images);
	expect(ink.strokes(note)).toEqual(parsePage(original, id).data.strokes);
	expect(ink.attachments(note)).toEqual([]);
	for (const [index, item] of images.entries()) {
		expect(await readImageBytes(store, id, item.id)).toEqual(await files[index]!.arrayBuffer());
	}
	expect(cold.files.get(note)).toBe(markdown);
});

it("the camera and band offset at the paste determine the box, and neither a scroll while it decodes nor the text's width does", async () => {
	const e = await open();
	e.claim();
	e.o.camera.setState(20, 70, 2);
	Object.assign(e.o, { cssWidth: 1000, cssHeight: 900, cssScale: 2, fontZoom: 2, scale: 4 });
	Object.assign(e.m.container, { getBoundingClientRect: () => ({ left: -200, top: -400, width: 2000, height: 1800 }) });
	Object.assign(e.m.scrollDOM, { offsetWidth: 800, offsetHeight: 600,
		getBoundingClientRect: () => ({ left: 0, top: 0, width: 1600, height: 1200 }) });
	expect(e.paste([file(240, 90)])).toEqual(claimed);
	e.o.camera.setState(20, 900, 2);
	expect((await e.flush()).images[0]).toMatchObject({ x: 170, y: 282.5, width: 200, height: 75 });
});

it.each([
	["a phone screenshot at the top of a note starts where the text starts, all of it in view", -250, 1500, 0, 320],
	["a picture a little higher than it may be does too, not over the title", -250, 340, 0, 320],
	["a picture under a first line that stands low in the pane has the room under that line", -400, 1500, 0, 188],
	["a picture taller than the pane, further down, stands in the middle of the pane", 1000, 1500, 1140, 320],
	["a picture under a first line at the very foot of the pane goes by the pane's height", -550, 1500, 0, 320],
	["CONTROL: a small picture at the top stands in the middle of the pane", -100, 300, 50, 300],
	["CONTROL: a small picture further down stands in the middle of the pane", 1000, 300, 1150, 300],
])("%s", async (_name, top, own, y, height) => {
	const e = await open();
	e.o.camera.setState(0, top, 1);
	decode.mockResolvedValueOnce({ width: 200, height: own, close: vi.fn() });
	e.claim();
	expect(e.paste([file(), file()])).toEqual(claimed);
	const [first, second] = (await e.flush()).images as [ImageData, ImageData], width = 200 * height / own;
	expect(first).toMatchObject({ y, height, z: 0 });
	expect(first.width).toBeCloseTo(width, 1);
	expect(first.x).toBeCloseTo(400 - width / 2, 1);
	expect(second).toMatchObject({ x: first.x, y: y + height + 16, width: 80, height: 50, z: 1 });
});

it("a batch stands at one left edge, and its widest picture is in view too", async () => {
	const e = await open();
	decode.mockResolvedValueOnce({ width: 10, height: 30, close: vi.fn() });
	decode.mockResolvedValueOnce({ width: 700, height: 100, close: vi.fn() });
	e.claim();
	expect(e.paste([file(), file()])).toEqual(claimed);
	expect((await e.flush()).images.map(i => [i.x, i.width])).toEqual([[388, 10], [388, 400]]);
});

function sized(e: Awaited<ReturnType<typeof open>>, [width, height]: readonly number[], dots = 1, zoom = 1) {
	Object.assign(e.m.doc.defaultView!, { devicePixelRatio: dots });
	const rect = { getBoundingClientRect: () => ({ left: 0, top: 0, right: width, bottom: height, width, height, x: 0, y: 0 }) };
	Object.assign(e.m.scrollDOM, { clientWidth: width, clientHeight: height, offsetWidth: width, offsetHeight: height, ...rect });
	Object.assign(e.m.container, rect);
	Object.assign(e.o, { cssWidth: width, cssHeight: height });
	e.o.camera.setState(0, 0, zoom);
}

function slowSave(e: { disk: Disk }, fails = false) {
	const append = e.disk.appendBinary.bind(e.disk), t = { held: 0, letGo: () => {} };
	const gate = new Promise<void>(done => { t.letGo = done; });
	let first: number | undefined;
	e.disk.appendBinary = async (path: string, bytes: ArrayBuffer) => {
		const width = new Uint8Array(bytes)[0]!;
		first ??= width;
		if (width === first) {
			t.held++;
			await gate;
			if (fails) throw new Error("binary write refused");
		}
		await append(path, bytes);
	};
	return t;
}
const boxes = (images: readonly ImageData[]) => images.map(({ id: _id, z: _z, ...box }) => box);

describe("a paste while the one before it is still being saved", () => {
	it.each([2, 3])("%d fast ones all come, in their order, each with its own Undo step and at the place of its own paste", async count => {
		const e = await open(), save = slowSave(e), sizes = [[80, 50], [90, 60], [100, 70]].slice(0, count) as [number, number][];
		e.claim();
		for (const [i, [w, h]] of sizes.entries()) {
			e.o.camera.setState(0, i * 200, 1);
			expect(e.paste([file(w, h)])).toEqual(claimed);
		}
		e.o.camera.setState(0, 5000, 1);
		await until(() => save.held > 0);
		await vi.advanceTimersByTimeAsync(1000);
		expect([inlineInk.images(note), e.depth(), decode.mock.calls.length], "[pictures, steps, sized] while the first is saved").toEqual([[], 0, 1]);
		save.letGo();
		await until(() => e.depth() === count);
		const want = sizes.map(([width, height], i) => ({ x: 400 - width / 2, y: i * 200 + 300 - height / 2, width, height }));
		const page = await e.flush();
		expect(boxes(page.images)).toEqual(want);
		expect([inlineInk.images(note), e.depth(), e.submit.mock.calls.length]).toEqual([page.images, count, count]);
		for (const [i, item] of page.images.entries()) expect(await readImageBytes(e.store, id, item.id)).toEqual(await file(...sizes[i]!).arrayBuffer());
		for (let left = count - 1; left >= 0; left--) {
			expect(e.undo()).toBe(true);
			expect(boxes(inlineInk.images(note)), "one Undo takes back one paste").toEqual(want.slice(0, left));
		}
	});

	it("the first one fails: the second still comes, and one made later too", async () => {
		const e = await open(), save = slowSave(e, true);
		vi.spyOn(console, "error").mockImplementation(() => {});
		e.claim();
		expect(e.paste([file(80, 50)])).toEqual(claimed);
		expect(e.paste([file(90, 60)])).toEqual(claimed);
		await until(() => save.held > 0);
		save.letGo();
		await vi.advanceTimersByTimeAsync(WRITE_ATTEMPTS * WRITE_RETRY_MS);
		await until(() => e.depth() === 1);
		expect(save.held, "premise: every try of the first was refused").toBe(WRITE_ATTEMPTS);
		expect(boxes((await e.flush()).images)).toEqual([{ x: 355, y: 270, width: 90, height: 60 }]);
		expect(e.paste([file(100, 70)])).toEqual(claimed);
		await until(() => e.depth() === 2);
		expect((await e.flush()).images.map(i => i.width)).toEqual([90, 100]);
	});

	it("a pane closed while two are under way: neither comes, and the note opened again takes the next one", async () => {
		const e = await open(), save = slowSave(e);
		e.claim();
		expect(e.paste([file(80, 50)])).toEqual(claimed);
		expect(e.paste([file(90, 60)])).toEqual(claimed);
		await until(() => save.held > 0);
		e.o.unmount();
		save.letGo();
		await until(() => decode.mock.calls.length > 1);
		expect((await e.flush()).images).toEqual([]);
		const again = e.pane();
		await vi.advanceTimersByTimeAsync(0);
		again.claim();
		expect(again.paste([file(100, 70)])).toEqual(claimed);
		await until(() => again.depth() === 1);
		expect((await e.flush()).images.map(i => i.width)).toEqual([100]);
		expect([e.depth(), again.depth()]).toEqual([0, 1]);
	});

	it.each(["the pane it was made in goes", "the note changed in that pane"])("one that waits falls when %s, and the one after it comes", async how => {
		const e = await open(), other = e.pane(), save = slowSave(e);
		await vi.advanceTimersByTimeAsync(0);
		e.claim();
		expect(e.paste([file(80, 50)])).toEqual(claimed);
		other.claim();
		expect(other.paste([file(90, 60)])).toEqual(claimed);
		e.claim();
		expect(e.paste([file(100, 70)])).toEqual(claimed);
		await until(() => save.held > 0);
		if (how.startsWith("the pane")) other.o.retiring = true;
		else other.info.file = { path: "other.md", extension: "md" };
		save.letGo();
		await until(() => e.depth() === 2);
		expect((await e.flush()).images.map(i => i.width)).toEqual([80, 100]);
		expect([e.depth(), other.depth()]).toEqual([2, 0]);
	});
});

function breaksOff() {
	const write = new Promise<void>((_done, no) => window.setTimeout(() => no(new Error("page write broke off")), 50));
	inlineInk.firstWrites.add(write);
	write.catch(() => inlineInk.firstWrites.delete(write));
}

it.each<[string, (save: () => void) => void, boolean]>([
	["breaks off, and the page never lands", () => breaksOff(), false],
	["breaks off, and the page lands all the same", save => { breaksOff(); save(); }, true],
	["breaks off, and the page lands a second later", save => { breaksOff(); window.setTimeout(save, 1000); }, true],
	["throws as it starts", () => { throw new Error("no page write"); }, false],
])("the page write of a picture %s: it goes in once or not at all, no later page carries one that did not, and a second paste comes", async (_name, write, lands) => {
	const e = await open(), dispatch = vi.fn(), real = inlineInk.scheduleFirst.bind(inlineInk);
	vi.spyOn(console, "error").mockImplementation(() => {});
	e.claim();
	vi.spyOn(inlineInk, "scheduleFirst").mockImplementationOnce((...args) => write(() => { real(...args); }));
	const image = { id: "first", x: 10, y: 20, width: 80, height: 50, z: 0 };
	const first = saveThenInsertNoteImages(inlineInk, inlineInk.captureHistoryIdentity(note), e.store,
		[{ image, read: () => file().arrayBuffer() }], { stands: () => true, dispatch }).catch(String);
	await vi.advanceTimersByTimeAsync(WRITE_ATTEMPTS * WRITE_RETRY_MS + 1000);
	inlineInk.save(note);
	const widths = async () => (await e.flush()).images.map(i => i.width), next = await widths();
	expect(e.paste([file(90, 60)])).toEqual(claimed);
	await until(() => e.depth() === 1);
	expect([await first, dispatch.mock.calls.length, next, await widths()], "[it went in, its steps, the next saved page, the page after a second paste]")
		.toEqual(lands ? [true, 1, [80], [80, 90]] : [false, 0, [], [90]]);
});

it("the same picture three times at one place: each 16 px right and down of the one before it, until the place is free", async () => {
	const e = await open();
	e.claim();
	for (let i = 0; i < 3; i++) expect(e.paste([file()])).toEqual(claimed);
	await until(() => e.depth() === 3);
	const all = [{ x: 360, y: 275 }, { x: 376, y: 291 }, { x: 392, y: 307 }].map(p => ({ ...p, width: 80, height: 50 }));
	expect(boxes((await e.flush()).images)).toEqual(all);
	expect([e.undo(), e.undo()]).toEqual([true, true]);
	expect(e.paste([file()])).toEqual(claimed);
	e.o.camera.setState(0, 1, 1);
	expect(e.paste([file(80, 52)])).toEqual(claimed);
	await until(() => e.depth() === 3);
	expect(boxes((await e.flush()).images)).toEqual([...all.slice(0, 2), { x: 360, y: 275, width: 80, height: 52 }]);
});

it.each([
	["as wide as the pane: it goes down only", [340, 600], 900, 90, [[12, 284.2], [12, 300.2], [12, 316.2]]],
	["as high as the pane: it goes right, and down past the foot", [800, 340], 60, 900, [[389.47, 12], [405.47, 28], [421.47, 44]]],
	["that fills the pane: it goes down past the foot, never exactly on the other", [340, 340], 1152, 1152, [[12, 12], [12, 28], [12, 44]]],
])("the same picture three times, one %s", async (_name, shows, width, height, want) => {
	const e = await open();
	sized(e, shows);
	for (let i = 0; i < 3; i++) decode.mockResolvedValueOnce({ width, height, close: vi.fn() });
	e.claim();
	for (let i = 0; i < 3; i++) expect(e.paste([file()])).toEqual(claimed);
	await until(() => e.depth() === 3);
	expect((await e.flush()).images.map(i => [i.x, i.y])).toEqual(want);
});

it.each<[string, [number, number][], number[][]]>([
	["at its own place, stays there", [[80, 50]], [[360, 275], [360, 280]]],
	["pushed in with the one under it, goes a whole step on", [[80, 250], [60, 250]], [[360, 72], [360, 338], [376, 93], [376, 359]]],
])("an equal picture 5 px under the first, %s", async (_name, sizes, want) => {
	const e = await open(), files = () => sizes.map(([width, height]) => file(width, height));
	e.claim();
	expect(e.paste(files())).toEqual(claimed);
	e.o.camera.setState(0, 5, 1);
	expect(e.paste(files())).toEqual(claimed);
	await until(() => e.depth() === 2);
	expect((await e.flush()).images.map(i => [i.x, i.y])).toEqual(want);
});

it("a batch pasted twice: its first picture goes beside the equal one, the others stand under it as ever", async () => {
	const e = await open();
	e.claim();
	for (let i = 0; i < 2; i++) expect(e.paste([file(), file(60, 30)])).toEqual(claimed);
	await until(() => e.depth() === 2);
	expect((await e.flush()).images.map(i => [i.x, i.y])).toEqual([[360, 275], [360, 341], [376, 291], [376, 357]]);
});

it("skip only the failed decode without leaking text or duplicating the file list", async () => {
	const e = await open();
	e.claim();
	expect(e.paste([file(0, 0)], "fallback")).toEqual(claimed);
	expect((await e.flush()).images).toEqual([]);
	expect(e.disk.log).toEqual([]);
	expect(e.paste([file(11), file(0), file(25)], "fallback")).toEqual(claimed);
	expect((await e.flush()).images.map(i => i.width)).toEqual([11, 25]);
	expect(e.depth()).toBe(1);
});

it("a failed companion save shows nothing, leaves no Undo and never puts the picture back later", async () => {
	const e = await open();
	e.disk.fail = true;
	const failed = vi.fn();
	e.store.onWriteError = failed;
	const logged = vi.spyOn(console, "error").mockImplementation(() => {});
	e.claim();
	expect(e.paste([file()])).toEqual(claimed);
	await vi.advanceTimersByTimeAsync(WRITE_ATTEMPTS * WRITE_RETRY_MS);
	expect(failed).toHaveBeenCalledTimes(1);
	expect(logged).toHaveBeenCalled();
	expect(inlineInk.images(note)).toEqual([]);
	expect([e.submit.mock.calls.length, e.depth()]).toEqual([0, 0]);
	expect([...e.disk.files.keys()].sort()).toEqual([live, note].sort());
	expect((await e.flush()).images).toEqual([]);
	e.disk.fail = false;
	inlineInk.save(note);
	expect((await e.flush()).images).toEqual([]);
	expect([inlineInk.images(note), e.depth()]).toEqual([[], 0]);
	expect(e.paste([file()])).toEqual(claimed);
	await vi.advanceTimersByTimeAsync(WRITE_RETRY_MS);
	const page = await e.flush();
	expect(page.images).toHaveLength(1);
	expect(inlineInk.images(note)).toEqual(page.images);
	expect(await e.disk.readBinary(imagePath(folder, id, page.images[0]!.id))).toEqual(await file().arrayBuffer());
	expect(e.depth()).toBe(1);
});

function vaulted(e: { store: PageStore }) {
	const held = new Map([["shot.png", [80, 50]], ["05 as 1.5.5 drew it.png", [80, 50]], ["my shots/a b.JPG", [90, 60]], ["draw.svg", [70, 40]],
		["ink.block-1.svg", [70, 40]], ["note.md", [35, 35]]].map(([path, bytes]) => {
		const name = (path as string).split("/").at(-1)!;
		return [path as string, { path: path as string, name, extension: name.split(".").at(-1)!, bytes: bytes as number[] }] as const;
	}));
	const app = e.store.app as unknown as { vault: { getFileByPath(p: string): unknown }; metadataCache?: unknown }, own = app.vault.getFileByPath;
	const t = { reads: [] as string[], reading: (_path: string): unknown => undefined };
	Object.assign(app.vault, {
		getFileByPath: (path: string) => own(path) ?? held.get(path) ?? null,
		getResourcePath: (file: { path: string }) => "app://0a1b/C:/My%20vault/" + encodeURI(file.path) + "?1766",
		readBinary: async (file: { path: string; bytes: number[] }) => {
			t.reads.push(file.path);
			return new Uint8Array((await t.reading(file.path) as number[] | undefined) ?? file.bytes).buffer;
		},
	});
	app.metadataCache = { getFirstLinkpathDest: (link: string) => held.get(link) ?? [...held.values()].find(file => file.name === link) ?? null };
	return t;
}

describe("a paste of picture links, after a stroke", () => {
	const both = "![[shot.png]]\n![[a b.JPG]]";
	it.each<[string, string, number[][]]>([
		["a click on a picture in the note and Ctrl+C, as Obsidian 1.16.2 copies it", "![[05 as 1.5.5 drew it.png]]", [[80, 50]]],
		["the same on one with a width", "![[05 as 1.5.5 drew it.png|300]]", [[80, 50]]],
		["the same on one written the other way", "![](05%20as%201.5.5%20drew%20it.png)", [[80, 50]]],
		["two pictures selected and copied, nothing between them", "![[shot.png]]![[a b.JPG]]", [[80, 50], [90, 60]]],
		["one link and a line end", "![[shot.png]]\r\n", [[80, 50]]],
		["a link with a width, which is not read", "![[shot.png|300]]", [[80, 50]]],
		["a link the other way, its letters escaped", "![](my%20shots/a%20b.JPG)", [[90, 60]]],
		["the same with words for the picture, a width and brackets round the path", "![a shot|300](<my shots/a b.JPG>)\n", [[90, 60]]],
		["two links on two lines", both + "\n", [[80, 50], [90, 60]]],
		["two links side by side", "![[shot.png]] ![](my%20shots/a%20b.JPG)", [[80, 50], [90, 60]]],
	])("%s: the pictures go on the page from their files, one Undo step, still writing, and no link comes in the note", async (_name, text, sizes) => {
		const e = await open(), vault = vaulted(e);
		e.claim();
		expect(e.paste([], text)).toEqual(claimed);
		await until(() => e.depth() === 1);
		const { images } = await e.flush(), [first] = sizes as [number[]];
		let y = 300 - first[1]! / 2;
		expect(boxes(images)).toEqual(sizes.map(([width, height]) => {
			const box = { x: 400 - first[0]! / 2, y, width, height };
			y += height! + 16;
			return box;
		}));
		for (const [i, item] of images.entries()) expect([...new Uint8Array((await readImageBytes(e.store, id, item.id))!)]).toEqual(sizes[i]);
		expect([e.depth(), e.submit.mock.calls.length, noteInput(e.o.container)]).toEqual([1, 1, "writing"]);
		expect(vault.reads.slice(0, sizes.length)).toEqual(vault.reads.slice(sizes.length));
		expect(e.undo()).toBe(true);
		expect((await e.flush()).images).toEqual([]);
	});

	it("each comes as a file of its own type", async () => {
		const e = await open();
		vaulted(e);
		e.claim();
		expect(e.paste([], both)).toEqual(claimed);
		await until(() => e.depth() === 1);
		expect(decode.mock.calls.map(([blob]) => [(blob as File).name, blob.type])).toEqual([["shot.png", "image/png"], ["a b.JPG", "image/jpeg"]]);
	});

	it.each([
		["the word behind it, copied with it", "![[05 as 1.5.5 drew it.png]]bright"],
		["a word before it", "see ![[shot.png]]"],
		["a word under it", "![[shot.png]]\nmy cat"],
		["a list of them", "- ![[shot.png]]\n- ![[a b.JPG]]"],
		["a link that shows no picture", "[[shot.png]]"],
		["a note", "![[note]]"],
		["a note by its whole name", "![[note.md]]"],
		["a picture that is not there", "![[gone.png]]"],
		["one there and one that is not", "![[shot.png]]\n![[gone.png]]"],
		["an SVG", "![[draw.svg]]"],
		["a block's own picture", "![[ink.block-1.svg]]"],
		["a picture on the web", "![a shot](https://example.com/shot.png)"],
		["a picture on this disk outside the vault", "![](file:///C:/shot.png)"],
		["a path with a broken escape", "![](shot%2.png)"],
		["the start of a link", "![[shot.png"],
		["an address and no html", "app://0a1b/C:/My%20vault/shot.png?1766"],
	])("%s: Obsidian's, and typing", async (_name, text) => {
		const e = await open(), vault = vaulted(e);
		e.claim();
		expect(e.paste([], text)).toEqual(untouched);
		expect((await e.flush()).images).toEqual([]);
		expect([vault.reads, decode.mock.calls.length, e.depth(), noteInput(e.o.container)]).toEqual([[], 0, 0, "typing"]);
	});

	it("a file that is no picture beside the link: Obsidian's", async () => {
		const e = await open();
		vaulted(e);
		e.claim();
		expect(e.paste([new File(["%PDF-1.4"], "paper.pdf", { type: "application/pdf" })], "![[shot.png]]")).toEqual(untouched);
		expect((await e.flush()).images).toEqual([]);
	});

	it.each<[string, (e: Awaited<ReturnType<typeof open>>) => void]>([
		["the note is typing", e => e.o.handleKeyDown({ key: "a" } as KeyboardEvent)],
		["a block has the pen", e => { Object.assign(e.o, { penBlock: {} }); }],
		["a block has the selection", e => { Object.assign(e.o, { blockSelectionTag: {} }); }],
		["the pane is not the note's own editor", e => { Object.assign(e.o, { ownsMarkdownEditorRoot: () => false }); }],
		["the note can only be read", e => { Object.assign(e.o.view.state, { readOnly: true }); }],
		["the note's ink is locked", () => { inlineInk.record(note).duplicateLocked = true; }],
	])("while %s: Obsidian's, so the link comes in the text", async (_name, state) => {
		const e = await open(), vault = vaulted(e);
		e.claim();
		state(e);
		expect(e.paste([], "![[shot.png]]")).toEqual(untouched);
		expect((await e.flush()).images).toEqual([]);
		expect([vault.reads, e.depth()]).toEqual([[], 0]);
	});

	it("the place is the one at the paste, not at the end of the read, and a file pasted after it comes after it", async () => {
		const e = await open(), vault = vaulted(e);
		let letGo = () => {};
		const gate = new Promise<void>(done => { letGo = done; });
		vault.reading = async () => { await gate; };
		e.claim();
		expect(e.paste([], "![[shot.png]]")).toEqual(claimed);
		e.o.camera.setState(0, 200, 1);
		expect(e.paste([file(100, 70)])).toEqual(claimed);
		e.o.camera.setState(0, 900, 1);
		await until(() => vault.reads.length > 0);
		expect([vault.reads, decode.mock.calls.length], "premise: the first is still read").toEqual([["shot.png"], 0]);
		letGo();
		await until(() => e.depth() === 2);
		expect(boxes((await e.flush()).images)).toEqual([{ x: 360, y: 275, width: 80, height: 50 }, { x: 350, y: 465, width: 100, height: 70 }]);
	});

	it.each<[string, () => unknown]>([
		["the read is refused", () => { throw new Error("read refused"); }],
		["the file is empty", () => []],
		["the file holds no picture", () => [0, 0]],
	])("%s each time: nothing of the paste comes, no Undo step, and the one notice of a save that fails names the file", async (_name, broken) => {
		const e = await open(), vault = vaulted(e), failed = vi.fn();
		vault.reading = path => (path === "shot.png" ? undefined : broken());
		e.store.onWriteError = failed;
		vi.spyOn(console, "error").mockImplementation(() => {});
		e.claim();
		expect(e.paste([], both)).toEqual(claimed);
		await vi.advanceTimersByTimeAsync(WRITE_ATTEMPTS * WRITE_RETRY_MS);
		expect(failed.mock.calls).toEqual([[id, "my shots/a b.JPG"]]);
		expect(vault.reads).toEqual(["shot.png", ...Array.from({ length: WRITE_ATTEMPTS }, () => "my shots/a b.JPG")]);
		expect([(await e.flush()).images, e.depth(), e.disk.log]).toEqual([[], 0, []]);
		vault.reading = () => undefined;
		expect(e.paste([], both)).toEqual(claimed);
		await until(() => e.depth() === 1);
		expect((await e.flush()).images.map(i => i.width)).toEqual([80, 90]);
	});

	it("a read refused once: the picture comes at the next try, and no notice", async () => {
		const e = await open(), vault = vaulted(e), failed = vi.fn();
		vault.reading = () => { if (vault.reads.length === 1) throw new Error("in use"); return undefined; };
		e.store.onWriteError = failed;
		vi.spyOn(console, "error").mockImplementation(() => {});
		e.claim();
		expect(e.paste([], "![[shot.png]]")).toEqual(claimed);
		await vi.advanceTimersByTimeAsync(WRITE_RETRY_MS);
		await until(() => e.depth() === 1);
		expect([(await e.flush()).images.length, failed.mock.calls.length]).toEqual([1, 0]);
	});
});

describe("the first size of a picture", () => {
	it.each<[string, number, number[], number, number[], number[]]>([
		["a small one, scaling 100 percent: its own size", 1, [1600, 1000], 1, [300, 200], [300, 200]],
		["a small one, scaling 150 percent: its dots over 1.5", 1.5, [1600, 1000], 1, [300, 210], [200, 140]],
		["a small one, scaling 200 percent: half its dots", 2, [1600, 1000], 1, [300, 200], [150, 100]],
		["a wide one, scaling 100 percent: half the pane's width", 1, [1600, 1000], 1, [3000, 900], [800, 240]],
		["a wide one, scaling 150 percent: the same half", 1.5, [1600, 1000], 1, [3000, 900], [800, 240]],
		["a high one: half the pane's height", 1, [1600, 1000], 1, [900, 3000], [150, 500]],
		["a phone's pane of 390 px, a wide picture: 320 px, not 195", 3, [390, 700], 1, [2532, 1170], [320, 147.87]],
		["a phone's pane of 390 px, a high picture: half the height", 3, [390, 700], 1, [1170, 2532], [161.73, 350]],
		["a phone's pane of 390 px, a small one: its dots over 3", 3, [390, 700], 1, [300, 210], [100, 70]],
		["a pane that has no 320 px: all of its room, 12 px left on each side", 1, [300, 300], 1, [1000, 500], [276, 138]],
		["a zoomed page, a wide one: half of what the pane shows of it", 1, [1600, 1000], 2, [3000, 900], [400, 120]],
		["a zoomed page in a low pane: 320 px high on the screen", 1, [1600, 500], 2, [900, 1600], [90, 160]],
		["a zoomed page, a small one: the size it has at 100 percent", 1.5, [1600, 1000], 2, [300, 210], [200, 140]],
	])("%s", async (_name, dots, shows, zoom, [width, height], want) => {
		const e = await open();
		sized(e, shows, dots, zoom);
		decode.mockResolvedValueOnce({ width: width!, height: height!, close: vi.fn() });
		e.claim();
		expect(e.paste([file()])).toEqual(claimed);
		const [image] = (await e.flush()).images as [ImageData];
		expect(image.width).toBeCloseTo(want[0]!, 1);
		expect(image.height).toBeCloseTo(want[1]!, 1);
		expect(image.x + image.width / 2, "its middle is the pane's").toBeCloseTo(shows[0]! / zoom / 2, 1);
		expect(image.y + image.height / 2).toBeCloseTo(shows[1]! / zoom / 2, 1);
	});

	it("several in one paste: each its own first size, one under the other", async () => {
		const e = await open();
		sized(e, [1600, 1000], 2);
		for (const [width, height] of [[400, 200], [4000, 1000], [100, 60]] as const) decode.mockResolvedValueOnce({ width, height, close: vi.fn() });
		e.claim();
		expect(e.paste([file(), file(), file()])).toEqual(claimed);
		expect(boxes((await e.flush()).images).map(({ y: _y, ...box }) => box)).toEqual([
			{ x: 700, width: 200, height: 100 }, { x: 700, width: 800, height: 200 }, { x: 700, width: 50, height: 30 }]);
	});

	it("the same picture twice, scaling 150 percent: the second stands 16 px right and down of the first", async () => {
		const e = await open();
		sized(e, [1600, 1000], 1.5);
		e.claim();
		for (let i = 0; i < 2; i++) expect(e.paste([file(100, 70)])).toEqual(claimed);
		await until(() => e.depth() === 2);
		const [first, second] = (await e.flush()).images as [ImageData, ImageData];
		expect([first.width, first.height, second.width, second.height]).toEqual([66.67, 46.67, 66.67, 46.67]);
		expect([second.x - first.x, second.y - first.y].map(v => Math.round(v * 10) / 10)).toEqual([16, 16]);
	});

	it.each(["Insert image", "a drop"])("%s: the same first size as a paste", async route => {
		const e = await insertion();
		sized(e, [1600, 1000], 2);
		if (route === "a drop") {
			e.claim();
			expect(e.drop()).toBe(true);
		} else {
			e.call(false);
			e.choose();
		}
		expect((await e.flush()).images.map(i => [i.width, i.height])).toEqual([[40, 25]]);
	});
});

it("the last claimed contact belongs to just one of two panes of the same file", async () => {
	const e = await open();
	const other = e.pane();
	await vi.advanceTimersByTimeAsync(0);
	e.claim();
	Object.assign(e.o.view, { hasFocus: false });
	expect(other.paste([file()])).toEqual(untouched);
	expect(e.paste([file()])).toEqual(claimed);
	expect((await e.flush()).images).toHaveLength(1);
	expect(other.depth()).toBe(0);
	expect(e.depth()).toBe(1);
});

it("an ink marker still owns a mixed clipboard", async () => {
	const e = await open();
	e.claim();
	copyInk(saved.strokes, note, null);
	const marker = inkClipboardMarker();
	expect(marker).toBeTruthy();
	const paste = vi.spyOn(e.o, "pasteInkHere").mockReturnValue(0);
	expect(e.paste([file()], marker!)).toEqual(claimed);
	expect(paste).toHaveBeenCalledTimes(1);
	expect(decode).not.toHaveBeenCalled();
	const vault = vaulted(e), html = "<img src=\"app://0a1b/C:/My%20vault/shot.png?1766\">";
	const event = { clipboardData: { files: [], items: [], getData: (type: string) => (type === "text/html" ? html : marker) }, preventDefault() {}, stopPropagation() {} };
	expect(inlineEditorHandlers.paste!(event as unknown as ClipboardEvent, e.o.view)).toBe(true);
	expect([paste.mock.calls.length, vault.reads]).toEqual([2, []]);
});

it.each(["damagedLocked", "duplicateLocked", "futureLocked", "legacyLocked", "claimRefused"] as const)(
	"%s stops a write before decode and if acquired during decode", async lock => {
		const e = await open();
		const rec = inlineInk.record(note);
		e.claim();
		rec[lock] = true;
		expect(e.paste([file()])).toEqual(claimed);
		expect(decode).not.toHaveBeenCalled();
		rec[lock] = false;
		expect(e.paste([file()])).toEqual(claimed);
		rec[lock] = true;
		await e.flush();
		expect(e.disk.log).toEqual([]);
		expect(e.depth()).toBe(0);
		expect(inlineInk.images(note)).toEqual([]);
	});

it.each(["rename", "replace", "switch", "retire", "history", "readonly", "unmount", "store", "page"])(
	"rejects %s between paste and decode completion", async change => {
		const e = await open();
		e.claim();
		let resume!: () => void;
		const pending = new Promise<void>(done => { resume = done; });
		decode.mockImplementationOnce(async () => {
			await pending;
			return { width: 80, height: 50, close: vi.fn() };
		});
		expect(e.paste([file()])).toEqual(claimed);
		await vi.advanceTimersByTimeAsync(0);
		expect(decode).toHaveBeenCalledTimes(1);
		switch (change) {
			case "rename": e.info.file.path = "renamed.md"; inlineInk.handleRename(note, "renamed.md"); break;
			case "replace": e.replace(); break;
			case "switch": e.info.file = { path: "other.md", extension: "md" }; break;
			case "retire": e.o.retiring = true; break;
			case "history": inlineInk.renewHistoryIdentity(note); break;
			case "readonly": Object.assign(e.o.view.state, { readOnly: true }); break;
			case "unmount": e.o.unmount(); break;
			case "store": new PageStore(e.store.app); break;
			case "page": inlineInk.record(note).pageId = "other"; break;
		}
		resume();
		await e.flush();
		expect(e.depth()).toBe(0);
		expect(e.disk.log).toEqual([]);
		for (const rec of inlineInk.byPath.values()) expect(rec.images ?? []).toEqual([]);
	});

it.each(["Shift", "Control", "Alt", "Meta", "Ctrl+Z", "right-click", "text", "Enter", "a", "mouse", "touch"])(
	"routes a second paste after %s", async action => {
		const e = await open();
		e.claim();
		if (action === "text") expect(e.paste([], "https://example.invalid/image.png")).toEqual(untouched);
		else if (["right-click", "mouse", "touch"].includes(action)) {
			e.o.handleEditorPointerDown({ pointerType: action === "touch" ? "touch" : "mouse" } as PointerEvent);
			e.o.handleEditorMouseDown({ button: action === "right-click" ? 2 : 0, detail: 1 } as MouseEvent);
		} else {
			e.o.handleKeyDown({ key: action === "Ctrl+Z" ? "z" : action, ctrlKey: action === "Ctrl+Z" } as KeyboardEvent);
		}
		const writing = !["text", "Enter", "a", "mouse", "touch"].includes(action);
		expect(e.paste([file()])).toEqual(writing ? claimed : untouched);
		expect((await e.flush()).images).toHaveLength(writing ? 1 : 0);
	});

async function insertion(freshNote?: string) {
	const { HandwritingPlugin } = await import("../main");
	const { PageIdIndex } = await import("../model/PageIdIndex");
	type Plugin = InstanceType<typeof HandwritingPlugin>;
	const commands = new Map<string, import("obsidian").Command>();
	const events = new Map<string, ((...args: unknown[]) => void)[]>();
	const teardown: (() => void)[] = [];
	const plugin = Object.assign(Object.create(HandwritingPlugin.prototype) as Plugin, {
		app: { workspace: { on(name: string, cb: (...args: unknown[]) => void) {
			events.set(name, [...events.get(name) ?? [], cb]);
		} }, metadataCache: { on() {} }, vault: { getAbstractFileByPath: () => null } },
		settings: { colorSizeCommands: false, devDiagnostics: false }, gatedCommandDefs: new Map(),
		registerView() {}, registerEvent() {}, registerEditorExtension() {}, pageIds: new PageIdIndex(),
		register(cleanup: () => void) { teardown.push(cleanup); },
		addCommand(command: import("obsidian").Command) { commands.set(command.id, command); return command; },
	});
	plugin.onloadViews();
	plugin.registerCommands({} as Parameters<Plugin["registerCommands"]>[0]);
	afterInsertion.push(() => teardown.reverse().forEach(f => f()));
	const e = await open(freshNote);
	const info = e.o.view.state.field(editorInfoField)!;
	const command = commands.get("insert-picture");
	const call = (checking: boolean) => command?.editorCheckCallback?.(checking, info.editor!, info);
	const pickers: (EventTarget & { files: File[]; click: ReturnType<typeof vi.fn> })[] = [];
	Object.assign(e.m.doc.defaultView, { createEl(tag: string) {
		expect(tag).toBe("input");
		const input = Object.assign(new EventTarget(), { files: [] as File[], click: vi.fn() });
		pickers.push(input);
		return input;
	} });
	const choose = () => {
		const picker = pickers.at(-1)!;
		expect(picker.click).toHaveBeenCalledTimes(1);
		expect(picker).toMatchObject({ type: "file", accept: "image/*" });
		picker.files = [file()];
		picker.dispatchEvent(new Event("change"));
	};
	const emit = (name: string, value: unknown) => {
		for (const cb of events.get(name) ?? []) cb(value, info.editor, info);
	};
	const menu = () => {
		const rows = new Map<string, () => void>();
		emit("editor-menu", { addItem(add: (item: unknown) => void) {
			let title = "";
			add({
				setTitle(value: string) { title = value; return this; },
				setIcon() { return this; },
				onClick(fn: () => void) { rows.set(title, fn); return this; },
			});
		} });
		return rows.get("Insert image");
	};
	const drop = (files = [file()], handled = false, items: unknown[] = []) => {
		const event = Object.assign(new Event("drop", { cancelable: true }), { dataTransfer: { files, items } });
		if (handled) event.preventDefault();
		emit("editor-drop", event);
		return event.defaultPrevented;
	};
	const placed = async () => {
		const page = await e.flush();
		expect(page.images).toEqual([{ id: expect.any(String), x: 360, y: 275, width: 80, height: 50, z: 0 }]);
		expect(await readImageBytes(e.store, id, page.images[0]!.id)).toEqual(await file().arrayBuffer());
		expect(e.depth()).toBe(1);
		expect(e.submit).toHaveBeenCalledTimes(1);
	};
	return { ...e, plugin, command, call, pickers, choose, menu, drop, placed };
}

const afterInsertion: (() => void)[] = [];
afterEach(() => { while (afterInsertion.length) afterInsertion.pop()!(); });

it("Insert image 1: the command places and saves the same box as a paste", async () => {
	const e = await insertion();
	expect(e.command?.name).toBe("Insert image");
	expect(e.call(true)).toBe(true);
	expect(e.pickers).toHaveLength(0);
	expect(e.call(false)).toBe(true);
	e.choose();
	await e.placed();
});

it("Insert image 2: the editor menu places and saves the same box as a paste", async () => {
	const e = await insertion();
	const click = e.menu();
	expect(click).toBeTypeOf("function");
	click!();
	e.choose();
	await e.placed();
});

it("Insert image 3: a writing drop claims the file before Obsidian and saves it once", async () => {
	const e = await insertion();
	e.claim();
	expect(e.drop([], false)).toBe(false);
	e.drop([file()], true);
	expect(decode).not.toHaveBeenCalled();
	expect(e.drop()).toBe(true);
	await e.placed();
});

it("Insert image 4: a native image drop stays with the editor until a handwriting tool claims input", async () => {
	const e = await insertion();
	expect(e.drop()).toBe(false);
	expect(decode).not.toHaveBeenCalled();
	expect((await e.flush()).images).toEqual([]);
	expect(e.depth()).toBe(0);
	expect(e.disk.log).toEqual([]);
	e.claim();
	expect(e.drop()).toBe(true);
	await e.placed();
});

function besideText(e: Awaited<ReturnType<typeof insertion>>) {
	const heard = new Map<string, (event: unknown) => void>(), { dom, scrollDOM } = e.o.view;
	Object.assign(dom, { addEventListener: (type: string, fn: (event: unknown) => void) => { heard.set(type, fn); }, removeEventListener: (type: string) => { heard.delete(type); } });
	afterInsertion.push(watchPointer(e.o));
	const send = (type: string, dataTransfer: unknown) => {
		const preventDefault = vi.fn();
		heard.get(type)!({ target: scrollDOM, offsetX: 5, offsetY: 5, clientX: 400, clientY: 300, defaultPrevented: false, dataTransfer, preventDefault });
		return preventDefault.mock.calls.length > 0;
	};
	return {
		over: (items: unknown[] = [itemOf(file())]) => send("dragover", { files: [], items: items.map(item => ({ ...item as object, getAsFile: () => null })) }),
		drop: () => send("drop", { files: [file()], items: [itemOf(file())] }),
	};
}

it("a drop beside the text: left alone until a handwriting tool claims input, then on the page, one picture and one step", async () => {
	const e = await insertion(), dragged = besideText(e);
	expect([dragged.over(), dragged.drop()], "typing").toEqual([false, false]);
	e.claim();
	expect([dragged.over(), dragged.drop()], "writing").toEqual([true, true]);
	await e.placed();
});

it.each([
	["a block has the pen", { penBlock: {} }],
	["a block has the selection", { blockSelectionTag: {} }],
	["the pane is not the note's own editor", { ownsMarkdownEditorRoot: () => false }],
])("a drop beside the text while %s: left alone, and one said yes to just before brings nothing", async (_name, state) => {
	const e = await insertion(), dragged = besideText(e);
	e.claim();
	expect(dragged.over(), "premise: taken without it").toBe(true);
	Object.assign(e.o, state);
	expect(dragged.drop(), "taken from the browser all the same").toBe(true);
	expect(dragged.over()).toBe(false);
	expect((await e.flush()).images).toEqual([]);
	expect([decode.mock.calls.length, e.depth()]).toEqual([0, 0]);
});

it("a drop beside the text of a note that is locked: taken from the browser, and nothing comes", async () => {
	const e = await insertion(), dragged = besideText(e);
	e.claim();
	inlineInk.record(note).duplicateLocked = true;
	expect([dragged.over(), dragged.drop()]).toEqual([true, true]);
	expect((await e.flush()).images).toEqual([]);
	expect(decode).not.toHaveBeenCalled();
	expect(e.disk.log).toEqual([]);
});

it("with the plugin off a picture over the page is left alone", async () => {
	const e = await insertion();
	e.claim();
	const off = afterInsertion.pop()!, dragged = besideText(e);
	expect(dragged.over(), "CONTROL").toBe(true);
	off();
	expect(dragged.over()).toBe(false);
});

it("Insert image 5: canceling a picker leaves both paste routes intact", async () => {
	const e = await insertion();
	expect(e.call(false)).toBe(true);
	e.pickers[0]!.dispatchEvent(new Event("cancel"));
	expect(e.paste([file()])).toEqual(untouched);
	expect((await e.flush()).images).toEqual([]);
	e.claim();
	expect(e.call(false)).toBe(true);
	e.pickers[1]!.dispatchEvent(new Event("cancel"));
	expect(e.paste([file()])).toEqual(claimed);
	await e.placed();
});

it("Insert image 6: a duplicate lock refuses a command, menu, drop and paste", async () => {
	const e = await insertion();
	e.claim();
	const click = e.menu();
	expect(click).toBeTypeOf("function");
	expect(e.call(false)).toBe(true);
	inlineInk.record(note).duplicateLocked = true;
	e.choose();
	click!();
	e.call(false);
	expect(e.pickers).toHaveLength(1);
	expect(e.drop()).toBe(true);
	expect(e.paste([file()])).toEqual(claimed);
	expect(decode).not.toHaveBeenCalled();
	expect((await e.flush()).images).toEqual([]);
	expect(e.depth()).toBe(0);
	expect(e.disk.log).toEqual([]);
});

const fresh = "---\r\ntitle: Plain note\r\n---\r\n\r\nKeep this text.  \r\n";

async function firstPicture(markdownBefore = fresh, sourceShift = 0) {
	const e = await insertion(markdownBefore);
	Object.assign(e.o.view.state, { doc: EditorState.create({ doc: markdownBefore }).doc });
	Object.assign(e.o.view, { posAtCoords: () => 0, coordsAtPos: () => null });
	const { copySaveHold } = await import("../persistence/PageIdentity");
	const { plugin } = e;
	const host = inlineInk.host!;
	let cached = markdownBefore;
	Object.assign(plugin, { pageIdWatchReady: true, persistOwners() {}, checkOwnClaimLater() {} });
	Object.assign(plugin.app.metadataCache, {
		getFileCache: () => ({ frontmatter: cached.includes("handwriting-page-id")
			? { "handwriting-page-id": cached === markdownBefore ? ["my page"] : parseMarkdownPage(cached).pageId }
			: { title: "Plain note" } }),
	});
	Object.assign(plugin.app.vault, {
		getFileByPath: (path: string) => path === note ? e.info.file : null,
		async process(file: { path: string }, change: (value: string) => string) {
			const text = change(e.disk.files.get(file.path)!);
			await e.disk.write(file.path, text);
			if (sourceShift) {
				cached = text;
				e.o.camera.setState(0, sourceShift / 2, 1);
			}
			return text;
		},
	});
	Object.assign(e.o.view, { requestMeasure(request: { read(): void }) {
		request.read();
		if (sourceShift) e.o.camera.setState(0, sourceShift, 1);
	} });
	host.readPageId = path => plugin.notePageId(path);
	const claimId = vi.spyOn(host, "claimId").mockImplementation((path, proposed) => plugin.claimNotePageId(path, proposed));
	const hold = vi.fn((path: () => string | null, key: string, waiting: boolean) => copySaveHold(plugin, path, key, waiting));
	host.copySaveHold = hold;
	const settle = async () => {
		await vi.advanceTimersByTimeAsync(WRITE_ATTEMPTS * WRITE_RETRY_MS + 100);
		cached = e.disk.files.get(note)!;
		await inlineInk.settle();
		await e.store.flush();
	};
	const report = (now: boolean) => { cached = now ? e.disk.files.get(note)! : markdownBefore; };
	return { ...e, claimId, settle, host, hold, report };
}

it("a first picture stays at the visible centre when the editor holds its top line after the ID write", async () => {
	const e = await firstPicture(fresh, 43);
	e.call(false);
	e.choose();
	await e.settle();
	expect(e.depth()).toBe(1);
	expect(inlineInk.images(note)[0]).toMatchObject({ x: 360, y: 318 });
});

it.each(["before", "while"])("a second paste made %s the first picture's page ID is written waits for it: both come, one ID, each its own step", async when => {
	const e = await firstPicture(fresh, 43), vault = e.plugin.app.vault, write = vault.process.bind(vault);
	let writing = false, letGo = () => {};
	const gate = new Promise<void>(done => { letGo = done; });
	Object.assign(vault, { process: async (...args: Parameters<typeof write>) => { writing = true; await gate; return write(...args); } });
	e.claim();
	expect(e.paste([file(80, 50)])).toEqual(claimed);
	if (when === "while") await until(() => writing);
	expect([writing, inlineInk.record(note).claimInFlight !== null], "premise: the ID is being written").toEqual([when === "while", when === "while"]);
	expect(e.paste([file(90, 60)])).toEqual(claimed);
	await until(() => writing);
	letGo();
	await until(() => e.depth() === 2);
	await e.settle();
	expect(e.claimId).toHaveBeenCalledTimes(1);
	expect(boxes(inlineInk.images(note))).toEqual([{ x: 360, y: 318, width: 80, height: 50 }, { x: 355, y: 313, width: 90, height: 60 }]);
	expect(e.disk.files.get(note)!.match(/handwriting-page-id/g)).toHaveLength(1);
	expect([e.depth(), e.submit.mock.calls.length]).toEqual([2, 2]);
});

it("a second paste made while the first picture is saved comes too, though Obsidian does not report the new ID yet", async () => {
	const e = await firstPicture(), save = slowSave(e);
	e.claim();
	expect(e.paste([file(80, 50)])).toEqual(claimed);
	await until(() => save.held > 0);
	expect([e.host.readPageId(note) ?? null, inlineInk.record(note).pageId], "premise: [Obsidian's ID, the note's own]").toEqual([null, expect.any(String)]);
	expect(e.paste([file(90, 60)])).toEqual(claimed);
	save.letGo();
	await until(() => e.depth() === 2);
	await e.settle();
	expect(inlineInk.images(note).map(i => i.width)).toEqual([80, 90]);
	expect(e.claimId).toHaveBeenCalledTimes(1);
});

const pictureErrors = (logged: { mock: { calls: unknown[][] } }) => logged.mock.calls.map(c => String(c[0])).filter(text => /picture|image/i.test(text));

describe("a picture that comes just after the pen's first stroke of a note", () => {
	async function firstStroke() {
		const e = await firstPicture(), vault = e.plugin.app.vault, write = vault.process.bind(vault);
		let writing = false, letGo = () => {};
		const gate = new Promise<void>(done => { letGo = done; });
		Object.assign(vault, { process: async (...args: Parameters<typeof write>) => { writing = true; await gate; return write(...args); } });
		e.claim();
		const drawn = stroke("first", 40);
		delete drawn.page;
		inlineInk.commit(note, drawn);
		for (let ms = 0; ms < 5000 && !writing; ms += 50) await vi.advanceTimersByTimeAsync(50);
		expect([writing, inlineInk.record(note).claimInFlight !== null], "premise: the ID is being written").toEqual([true, true]);
		const points = JSON.stringify(inlineInk.strokes(note).map(s => [s.id, s.points]));
		return { ...e, letGo: async () => { letGo(); await vi.advanceTimersByTimeAsync(300); },
			unharmed: () => expect(JSON.stringify(inlineInk.strokes(note).map(s => [s.id, s.points])), "the stroke").toBe(points),
			originals: () => [...e.disk.files.keys()].filter(path => path.includes(".hwi")) };
	}
	const second = { x: 355, y: 470, width: 90, height: 60 };

	it.each([["pasted", "while"], ["dropped", "while"], ["pasted", "behind"], ["dropped", "behind"]] as const)(
		"%s %s the write of the page ID: it waits until Obsidian reports the ID and comes at the place of its own moment, its own Undo step", async (route, when) => {
			const e = await firstStroke();
			if (when === "behind") await e.letGo();
			e.o.camera.setState(0, 200, 1);
			if (route === "pasted") expect(e.paste([file(90, 60)])).toEqual(claimed);
			else expect(e.drop([file(90, 60)])).toBe(true);
			e.o.camera.setState(0, 900, 1);
			await e.letGo();
			expect([e.host.readPageId(note), inlineInk.record(note).pageId], "premise: [Obsidian's ID, the note's own]").toEqual([null, expect.any(String)]);
			expect([inlineInk.images(note), e.originals(), e.depth()], "nothing of it before the ID is reported").toEqual([[], [], 0]);
			e.report(true);
			await vi.advanceTimersByTimeAsync(300);
			await until(() => e.depth() === 1);
			expect(boxes(inlineInk.images(note))).toEqual([second]);
			e.unharmed();
			await e.settle();
			const pageId = e.claimId.mock.calls[0]![1], data = parsePage(e.disk.files.get(`${folder}/${pageId}.json`)!, pageId).data;
			expect([boxes(data.images), data.strokes.map(s => s.id), e.claimId.mock.calls.length]).toEqual([[second], ["first"], 1]);
			expect(e.undo()).toBe(true);
			expect(inlineInk.images(note)).toEqual([]);
			e.unharmed();
		});

	it("two of them: both come, in their order, each its own Undo step", async () => {
		const e = await firstStroke();
		expect(e.paste([file(80, 50)])).toEqual(claimed);
		await e.letGo();
		expect(e.paste([file(90, 60)])).toEqual(claimed);
		e.report(true);
		await vi.advanceTimersByTimeAsync(300);
		await until(() => e.depth() === 2);
		expect([inlineInk.images(note).map(i => i.width), e.depth()]).toEqual([[80, 90], 2]);
		e.unharmed();
	});

	it("the ID never comes: nothing is put in, nothing throws, the stroke is unharmed, and a later one comes once the ID does", async () => {
		const e = await firstStroke(), logged = vi.spyOn(console, "error").mockImplementation(() => {});
		expect(e.paste([file(90, 60)])).toEqual(claimed);
		await e.letGo();
		await vi.advanceTimersByTimeAsync(10_500);
		e.report(true);
		await vi.advanceTimersByTimeAsync(1000);
		expect([inlineInk.images(note), e.originals(), e.depth(), decode.mock.calls.length, pictureErrors(logged)]).toEqual([[], [], 0, 0, []]);
		e.unharmed();
		expect(e.paste([file(80, 50)])).toEqual(claimed);
		await until(() => e.depth() === 1);
		expect(inlineInk.images(note).map(i => i.width)).toEqual([80]);
	});

	it.each(["closed", "switched to another note"])("the pane is %s in between: it falls at once, nothing throws, nothing goes into another note", async how => {
		const e = await firstStroke(), logged = vi.spyOn(console, "error").mockImplementation(() => {});
		expect(e.paste([file(90, 60)])).toEqual(claimed);
		if (how === "closed") e.o.unmount();
		else e.info.file = { path: "other.md", extension: "md" };
		await e.letGo();
		e.report(true);
		await vi.advanceTimersByTimeAsync(12_000);
		expect([...inlineInk.byPath.values()].flatMap(rec => rec.images ?? [])).toEqual([]);
		expect([e.originals(), e.depth(), decode.mock.calls.length, pictureErrors(logged)]).toEqual([[], 0, 0, []]);
		e.unharmed();
	});
});

describe("a picture that comes once the first one is in, before Obsidian reports the note's new page ID", () => {
	async function firstIn() {
		const e = await firstPicture();
		e.claim();
		expect(e.paste([file(80, 50)])).toEqual(claimed);
		await until(() => e.depth() === 1);
		expect([e.host.readPageId(note), inlineInk.record(note).pageId, inlineInk.images(note).length], "premise: [Obsidian's ID, the note's own, pictures]")
			.toEqual([null, expect.any(String), 1]);
		decode.mockClear();
		return e;
	}
	const pages = (e: { disk: Disk }) => [...e.disk.files.keys()].filter(path => path.endsWith(".json"));

	it.each([["pasted", 0], ["pasted", 5000], ["dropped", 0], ["dropped", 5000]] as const)(
		"%s %d ms later: it comes, at the place of its own moment, one ID, its own Undo step", async (route, ms) => {
			const e = await firstIn();
			await vi.advanceTimersByTimeAsync(ms);
			e.o.camera.setState(0, 200, 1);
			if (route === "pasted") expect(e.paste([file(90, 60)])).toEqual(claimed);
			else expect(e.drop([file(90, 60)])).toBe(true);
			e.o.camera.setState(0, 900, 1);
			await until(() => e.depth() === 2);
			const first = { x: 360, y: 275, width: 80, height: 50 }, second = { x: 355, y: 470, width: 90, height: 60 };
			expect(boxes(inlineInk.images(note))).toEqual([first, second]);
			expect(e.undo()).toBe(true);
			expect(boxes(inlineInk.images(note)), "one Undo takes back one of them").toEqual([first]);
			expect(e.redo()).toBe(true);
			await e.settle();
			const pageId = e.claimId.mock.calls[0]![1];
			expect([e.claimId.mock.calls.length, pages(e)]).toEqual([1, [`${folder}/${pageId}.json`]]);
			expect(boxes(parsePage(e.disk.files.get(`${folder}/${pageId}.json`)!, pageId).data.images)).toEqual([first, second]);
			expect(e.disk.files.get(note)!.match(/handwriting-page-id/g)).toHaveLength(1);
		});

	it.each([
		["the ID is never reported: refused as before, more than ten seconds later", async () => { await vi.advanceTimersByTimeAsync(10_500); }],
		["the ID was reported and then taken out of the note: refused as before", async (e: { report(now: boolean): void }) => {
			e.report(true);
			await vi.advanceTimersByTimeAsync(300);
			e.report(false);
		}],
	])("%s", async (_name, wait) => {
		const e = await firstIn();
		await wait(e);
		expect(e.paste([file(90, 60)])).toEqual(claimed);
		await vi.advanceTimersByTimeAsync(11_000);
		expect([decode.mock.calls.length, inlineInk.images(note).length, e.depth()]).toEqual([0, 1, 1]);
	});

	it.each(["closed", "renamed", "switched to another note"])("the pane is %s while it is on its way: it falls, nothing throws, nothing goes into another note", async how => {
		const e = await firstIn(), save = slowSave(e), logged = vi.spyOn(console, "error").mockImplementation(() => {}), had = pages(e);
		expect(e.paste([file(90, 60)])).toEqual(claimed);
		await until(() => save.held > 0);
		if (how === "closed") e.o.unmount();
		else if (how === "renamed") { e.info.file.path = "renamed.md"; inlineInk.handleRename(note, "renamed.md"); }
		else e.info.file = { path: "other.md", extension: "md" };
		save.letGo();
		if (how !== "closed") e.paste([file(100, 70)]);
		await vi.advanceTimersByTimeAsync(12_000);
		expect(save.held, "premise: it was being saved").toBe(1);
		expect([...inlineInk.byPath.values()].flatMap(rec => (rec.images ?? []).map(i => i.width))).toEqual([80]);
		expect([e.depth(), pages(e), pictureErrors(logged)]).toEqual([1, had, []]);
	});
});

it("a first picture whose claim breaks off holds up none: the second gives the note its ID and comes", async () => {
	const e = await firstPicture();
	vi.spyOn(console, "error").mockImplementation(() => {});
	const claim = vi.spyOn(inlineInk, "claimNoteId").mockRejectedValueOnce(new Error("claim broke off"));
	e.claim();
	expect(e.paste([file(80, 50)])).toEqual(claimed);
	expect(e.paste([file(90, 60)])).toEqual(claimed);
	await e.settle();
	expect(claim).toHaveBeenCalledTimes(2);
	expect(inlineInk.images(note).map(i => i.width)).toEqual([90]);
	expect(e.depth()).toBe(1);
});

it("the pane of a first picture closed before its next measure: that one falls, and the note opened again takes the next one", async () => {
	const e = await firstPicture();
	let closed = false;
	Object.assign(e.o.view, { requestMeasure() { closed = true; e.o.unmount(); } });
	e.claim();
	expect(e.paste([file(80, 50)])).toEqual(claimed);
	await e.settle();
	expect([e.claimId.mock.calls.length, closed], "premise: [IDs given, closed]").toEqual([1, true]);
	expect(inlineInk.images(note)).toEqual([]);
	const other = e.pane();
	await vi.advanceTimersByTimeAsync(0);
	Object.assign(other.o.view, { requestMeasure(request: { read(): void }) { request.read(); }, posAtCoords: () => 0, coordsAtPos: () => null });
	Object.assign(other.o.view.state, { doc: EditorState.create({ doc: fresh }).doc });
	other.claim();
	expect(other.paste([file(90, 60)])).toEqual(claimed);
	await e.settle();
	expect(inlineInk.images(note).map(i => i.width)).toEqual([90]);
	expect([e.depth(), other.depth()]).toEqual([0, 1]);
});

it.each(["command", "menu", "drop", "paste"])("the first picture from %s reopens with only an ID added to the note", async route => {
	const e = await firstPicture();
	if (route === "command" || route === "menu") {
		if (route === "command") expect(e.call(false)).toBe(true);
		else e.menu()!();
		expect(e.claimId).not.toHaveBeenCalled();
		e.choose();
	} else {
		e.claim();
		if (route === "drop") expect(e.drop()).toBe(true);
		else expect(e.paste([file()])).toEqual(claimed);
	}
	await e.settle();
	expect(e.claimId).toHaveBeenCalledTimes(1);
	const pageId = e.claimId.mock.calls[0]![1];
	expect(e.plugin.pageIds.mintedBy(pageId, note)).toBe(true);
	expect(e.hold.mock.results[0]?.value).toBeNull();
	const text = e.disk.files.get(note)!;
	expect(text).toBe(fresh.replace("Plain note\r\n", "Plain note\r\nhandwriting-page-id: " + pageId + "\r\n"));
	expect(e.depth()).toBe(1);
	expect(e.submit).toHaveBeenCalledTimes(1);

	const cold = new Disk();
	cold.dirs.add(folder);
	for (const [path, bytes] of e.disk.files) cold.externalWrite(path, bytes);
	const store = new PageStore({ vault: { adapter: cold } });
	const ink = new InlineInkStore();
	const savedId = parseMarkdownPage(cold.files.get(note)!).pageId;
	expect(savedId).toBe(pageId);
	connect(ink, store, savedId);
	await ink.ensureLoaded(note);
	expect(ink.strokes(note)).toEqual([]);
	expect(ink.images(note)).toEqual([{ id: expect.any(String), x: 360, y: 275, width: 80, height: 50, z: 0 }]);
	expect(await readImageBytes(store, pageId, ink.images(note)[0]!.id)).toEqual(await file().arrayBuffer());
	expect(cold.files.get(note)).toBe(text);
});

it("a refused first picture keeps the note and shows the existing notice without an undo step", async () => {
	const text = '---\n"handwriting-page-id": [my page]\n---\nbody\n';
	const e = await firstPicture(text);
	e.call(false);
	e.choose();
	await e.settle();
	expect(e.claimId).toHaveBeenCalledTimes(1);
	expect(e.disk.files.get(note)).toBe(text);
	expect(e.host.notify).toHaveBeenCalledTimes(1);
	expect(e.disk.log).toEqual([]);
	expect(e.depth()).toBe(0);
	expect(inlineInk.images(note)).toEqual([]);
});

it("cancelling the first picker or dropping undecodable bytes leaves an unmarked note alone", async () => {
	const e = await firstPicture();
	e.call(false);
	e.pickers[0]!.dispatchEvent(new Event("cancel"));
	e.claim();
	expect(e.drop([file(0, 0)])).toBe(true);
	await e.settle();
	expect(e.claimId).not.toHaveBeenCalled();
	expect(e.disk.files.get(note)).toBe(fresh);
	expect(e.disk.log).toEqual([]);
	expect(e.depth()).toBe(0);
});

it("a first picture cannot save after the ownership ledger gives the ID to another note", async () => {
	const e = await firstPicture();
	const ledger = e.plugin.pageIds;
	const register = ledger.register.bind(ledger);
	vi.spyOn(ledger, "register").mockImplementationOnce((path, pageId, minted) => {
		const result = register(path, pageId, minted);
		ledger.transfer(pageId, "other.md");
		return result;
	});
	e.call(false);
	e.choose();
	await e.settle();
	expect(e.hold.mock.results[0]?.value).toMatchObject({ used: false });
	expect(e.depth()).toBe(0);
	expect(e.submit).not.toHaveBeenCalled();
	expect(inlineInk.images(note)).toEqual([]);
	expect(e.disk.files.get(folder + "/" + e.claimId.mock.calls[0]![1] + ".json")).toBeUndefined();
});

function tenOriginals(e: Awaited<ReturnType<typeof open>>) {
	const sizes = Array.from({ length: 10 }, (_, i) => [40 + i * 7, 30 + i * 3] as const);
	const which = (width?: number) => sizes.findIndex(size => size[0] === width);
	const order: string[] = [], alive = new Set<number>(), given = new Map<number, ArrayBuffer>();
	let y = 300 - sizes[0]![1] / 2;
	const boxes = sizes.map(([width, height], z) => {
		const box = { x: 400 - sizes[0]![0] / 2, y, width, height, z };
		y += height + 16;
		return box;
	});
	const t = {
		sizes, boxes, order, alive, peak: 0, files: [] as File[],
		copies: 0,
		reading: (_index: number): Promise<ArrayBuffer | undefined> | ArrayBuffer | undefined => undefined,
		writing: (_index: number): Promise<void> | void => {},
		steps: (kind: string) => order.filter(step => step.startsWith(kind + " ")),
	};
	t.files = sizes.map(([w, h], i) => {
		const f = file(w, h), stored = f.arrayBuffer.bind(f);
		Object.defineProperty(f, "arrayBuffer", { value: async () => {
			order.push("read " + i);
			alive.add(i);
			t.peak = Math.max(t.peak, alive.size);
			let bytes: ArrayBuffer | undefined;
			try {
				bytes = await t.reading(i) ?? await stored();
				given.set(i, bytes);
				return bytes;
			} finally {
				if (!bytes?.byteLength) alive.delete(i);
			}
		} });
		return f;
	});
	vi.stubGlobal("createImageBitmap", async (blob: Blob) => {
		const i = t.files.indexOf(blob as File), [width, height] = sizes[i]!;
		order.push("size " + i);
		return { width, height, close: () => { order.push("close " + i); } };
	});
	const append = e.disk.appendBinary.bind(e.disk), rename = e.disk.rename.bind(e.disk);
	e.disk.appendBinary = async (path: string, bytes: ArrayBuffer) => {
		const i = which(new Uint8Array(bytes)[0]);
		order.push("write " + i);
		if (given.get(i) !== bytes) t.copies++;
		await t.writing(i);
		await append(path, bytes);
	};
	e.disk.rename = async (from: string, to: string) => {
		await rename(from, to);
		if (!to.endsWith(".hwi")) return;
		const i = which(e.disk.files.get(to)?.charCodeAt(0));
		order.push("saved " + i);
		alive.delete(i);
	};
	return t;
}

async function until(done: () => boolean) {
	for (let turn = 0; turn < 200 && !done(); turn++) await vi.advanceTimersByTimeAsync(0);
}

async function reopened(disk: Disk) {
	const cold = new Disk();
	cold.dirs.add(folder);
	for (const [path, bytes] of disk.files) cold.externalWrite(path, bytes);
	const store = new PageStore({ vault: { adapter: cold } }), ink = new InlineInkStore();
	connect(ink, store);
	await ink.ensureLoaded(note);
	return { store, ink };
}

it("ten pasted pictures are read one at a time, each only as it is saved, and come back the same after Undo, Redo and reopening", async () => {
	const e = await open();
	const t = tenOriginals(e);
	e.claim();
	expect(e.paste(t.files, "", true)).toEqual(claimed);
	await until(() => e.depth() === 1);
	const images = (await e.flush()).images;
	const order = [...t.order], peak = t.peak;

	expect(images.map(({ id: _id, ...box }) => box)).toEqual(t.boxes);
	expect(new Set(images.map(i => i.id)).size).toBe(10);
	expect(inlineInk.images(note)).toEqual(images);
	expect([e.depth(), e.submit.mock.calls.length]).toEqual([1, 1]);
	expect(e.undo()).toBe(true);
	expect((await e.flush()).images).toEqual([]);
	expect([inlineInk.images(note), e.depth()]).toEqual([[], 0]);
	expect(e.redo()).toBe(true);
	expect((await e.flush()).images).toEqual(images);
	expect([inlineInk.images(note), e.depth()]).toEqual([images, 1]);
	const cold = await reopened(e.disk);
	expect(cold.ink.images(note)).toEqual(images);
	expect(cold.ink.strokes(note)).toEqual(parsePage(original, id).data.strokes);
	for (const [index, item] of images.entries()) {
		expect([...new Uint8Array((await readImageBytes(cold.store, id, item.id))!)]).toEqual([...t.sizes[index]!]);
	}

	expect(order).toEqual([
		...t.sizes.flatMap((_, i) => ["size " + i, "close " + i]),
		...t.sizes.flatMap((_, i) => ["read " + i, "write " + i, "saved " + i]),
	]);
	expect(peak).toBe(1);
});

it("each pasted original goes to the disk as it was read, with no second copy made", async () => {
	const e = await open();
	const t = tenOriginals(e);
	e.claim();
	expect(e.paste(t.files, "", true)).toEqual(claimed);
	await until(() => e.depth() === 1);
	expect((await e.flush()).images).toHaveLength(10);
	expect(t.steps("write")).toHaveLength(10);
	expect(t.copies).toBe(0);
});

it("a stalled save of picture 3 then a note switch leaves no picture and no Undo step, and reads no later picture while it waits", async () => {
	const e = await open();
	const t = tenOriginals(e);
	let release = () => {}, stalled = false;
	const stall = new Promise<void>(done => { release = done; });
	t.writing = async index => {
		if (index !== 2 || stalled) return;
		stalled = true;
		await stall;
	};
	e.claim();
	expect(e.paste(t.files, "", true)).toEqual(claimed);
	await until(() => stalled);
	expect(stalled).toBe(true);
	e.info.file = { path: "other.md", extension: "md" };
	await vi.advanceTimersByTimeAsync(2 * WRITE_ATTEMPTS * WRITE_RETRY_MS);
	const waiting = { reads: t.steps("read"), alive: [...t.alive], shown: inlineInk.images(note), undo: e.depth(),
		steps: e.submit.mock.calls.length };
	release();
	await until(() => t.order.includes("saved 9"));
	await vi.advanceTimersByTimeAsync(WRITE_ATTEMPTS * WRITE_RETRY_MS + 700);

	expect([waiting.shown, waiting.undo, waiting.steps]).toEqual([[], 0, 0]);
	expect((await e.flush()).images).toEqual([]);
	expect([inlineInk.images(note), e.depth(), e.submit.mock.calls.length]).toEqual([[], 0, 0]);
	expect((await reopened(e.disk)).ink.images(note)).toEqual([]);

	expect(waiting.reads).toEqual(["read 0", "read 1", "read 2"]);
	expect(waiting.alive).toEqual([2]);
	expect(t.peak).toBe(1);
});

it("a note held during the read of picture 3 saves no further original and shows nothing", async () => {
	const e = await open();
	const t = tenOriginals(e);
	let release = () => {}, stalled = false;
	const stall = new Promise<void>(done => { release = done; });
	t.reading = async index => {
		if (index !== 2 || stalled) return undefined;
		stalled = true;
		await stall;
		return undefined;
	};
	e.claim();
	expect(e.paste(t.files, "", true)).toEqual(claimed);
	await until(() => stalled);
	expect(stalled).toBe(true);
	inlineInk.record(note).duplicateLocked = true;
	release();
	await until(() => t.order.includes("write 2"));
	await vi.advanceTimersByTimeAsync(WRITE_ATTEMPTS * WRITE_RETRY_MS + 700);

	expect(t.steps("write")).toEqual(["write 0", "write 1"]);
	expect(t.steps("read")).toEqual(["read 0", "read 1", "read 2"]);
	expect(t.peak).toBe(1);
	expect((await e.flush()).images).toEqual([]);
	expect([inlineInk.images(note), e.depth(), e.submit.mock.calls.length]).toEqual([[], 0, 0]);
	expect((await reopened(e.disk)).ink.images(note)).toEqual([]);
});

it.each(["is refused", "comes back empty"])(
	"a read of picture 5 that %s counts as a failed save: no picture, no Undo step, the one notice", async how => {
		const e = await open();
		const t = tenOriginals(e);
		let broken = true;
		t.reading = index => {
			if (index !== 4 || !broken) return undefined;
			if (how === "is refused") throw new Error("picture read refused");
			return new ArrayBuffer(0);
		};
		const failed = vi.fn();
		e.store.onWriteError = failed;
		const logged = vi.spyOn(console, "error").mockImplementation(() => {});
		e.claim();
		expect(e.paste(t.files, "", true)).toEqual(claimed);
		await until(() => t.order.includes("saved 3") && t.order.includes("read 4"));
		await vi.advanceTimersByTimeAsync(WRITE_ATTEMPTS * WRITE_RETRY_MS);
		await until(() => failed.mock.calls.length > 0 || e.depth() > 0);

		expect([inlineInk.images(note), e.depth(), e.submit.mock.calls.length]).toEqual([[], 0, 0]);
		expect(failed).toHaveBeenCalledTimes(1);
		expect(failed.mock.calls[0]).toEqual([id, how === "is refused" ? "Error: picture read refused" : "NotReadableError"]);
		expect(logged).toHaveBeenCalledTimes(WRITE_ATTEMPTS);
		expect(t.steps("read")).toEqual(["read 0", "read 1", "read 2", "read 3", ...Array.from({ length: WRITE_ATTEMPTS }, () => "read 4")]);
		expect(t.steps("write")).toEqual(["write 0", "write 1", "write 2", "write 3"]);
		expect(t.peak).toBe(1);
		expect((await e.flush()).images).toEqual([]);
		e.store.onWriteError = null;
		inlineInk.save(note);
		expect((await e.flush()).images).toEqual([]);
		expect([inlineInk.images(note), e.depth()]).toEqual([[], 0]);
		expect((await reopened(e.disk)).ink.images(note)).toEqual([]);

		broken = false;
		expect(e.paste(t.files, "", true)).toEqual(claimed);
		await until(() => e.depth() === 1);
		const page = await e.flush();
		expect(page.images.map(({ id: _id, ...box }) => box)).toEqual(t.boxes);
		expect(inlineInk.images(note)).toEqual(page.images);
		expect([e.depth(), e.submit.mock.calls.length]).toEqual([1, 1]);
		expect(t.peak).toBe(1);
	});

describe("a picture dropped or pasted together with another file, the writing last done", () => {
	const pdf = new File(["%PDF-1.4"], "paper.pdf", { type: "application/pdf" });
	const plain = new File(["words"], "words.txt", { type: "text/plain" });
	const unknown = new File(["words"], "words.canvas");
	const mixed: [string, File[], unknown[]][] = [
		["a PDF, in both lists", [file(), pdf], [itemOf(file()), itemOf(pdf)]],
		["the PDF first", [pdf, file()], [itemOf(pdf), itemOf(file())]],
		["a PDF, only `files` filled", [file(), pdf], []],
		["a PDF, only `items` filled", [], [itemOf(file()), itemOf(pdf)]],
		["a PDF whose item gives no file, `files` filled", [file(), pdf], [itemOf(file()), itemOf(pdf, null)]],
		["a text file", [file(), plain], [itemOf(file()), itemOf(plain)]],
		["a file of no known type", [file(), unknown], [itemOf(file()), itemOf(unknown)]],
	];
	it.each(mixed)("drop, %s: Obsidian has the whole drop, no picture goes on the page", async (_name, files, items) => {
		const e = await insertion();
		e.claim();
		expect(e.drop(files, false, items), "taken from Obsidian").toBe(false);
		expect((await e.flush()).images).toEqual([]);
		expect(decode).not.toHaveBeenCalled();
		expect(e.disk.log).toEqual([]);
		expect(noteInput(e.o.container), "the note's last input, as with any drop Obsidian has").toBe("writing");
	});
	it.each(mixed)("paste, %s: Obsidian has the whole paste, and the note is typing", async (_name, files, items) => {
		const e = await open();
		e.claim();
		expect(e.paste(files, "", false, items)).toEqual(untouched);
		expect((await e.flush()).images).toEqual([]);
		expect(decode).not.toHaveBeenCalled();
		expect(e.disk.log).toEqual([]);
		expect(noteInput(e.o.container), "as any paste at the caret").toBe("typing");
	});

	const pictures: [string, File[], unknown[]][] = [
		["one picture beside words and a link", [file()], [{ kind: "string", type: "text/plain", getAsFile: () => null }, { kind: "string", type: "text/uri-list", getAsFile: () => null }, itemOf(file())]],
		["one picture whose item gives no file, `files` filled", [file()], [itemOf(file(), null)]],
		["one picture beside an item that gives no file and is in no list", [file()], [itemOf(file()), itemOf(pdf, null)]],
	];
	it.each(pictures)("CONTROL: drop, %s: on the page", async (_name, files, items) => {
		const e = await insertion();
		e.claim();
		expect(e.drop(files, false, items)).toBe(true);
		await e.placed();
	});
	it.each(pictures)("CONTROL: paste, %s: on the page", async (_name, files, items) => {
		const e = await open();
		e.claim();
		expect(e.paste(files, "", false, items)).toEqual(claimed);
		expect((await e.flush()).images).toHaveLength(1);
		expect(noteInput(e.o.container)).toBe("writing");
	});
	it("CONTROL: two pictures dropped: both on the page", async () => {
		const e = await insertion();
		e.claim();
		expect(e.drop([file(), file(110, 63)], false, [itemOf(file()), itemOf(file(110, 63))])).toBe(true);
		expect((await e.flush()).images).toHaveLength(2);
	});
	it.each(mixed.slice(0, 2).concat(mixed.slice(5)))("over the page beside the text, %s, before the browser hands over any file: left alone", async (_name, _files, items) => {
		const e = await insertion(), dragged = besideText(e);
		e.claim();
		expect(dragged.over(items)).toBe(false);
	});
	it("CONTROL: a PDF alone, dropped or pasted: Obsidian's, as before", async () => {
		const e = await insertion();
		e.claim();
		expect(e.drop([pdf], false, [itemOf(pdf)])).toBe(false);
		expect(e.paste([pdf])).toEqual(untouched);
	});
});

import { history, redo, undo, undoDepth } from "@codemirror/commands";
import { EditorState, type Transaction, type TransactionSpec } from "@codemirror/state";
import { editorInfoField } from "obsidian";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ListingAdapter, stroke } from "../../test/recover/findHarness";
import { clearInkClipboard } from "../inline/InkClipboard";
import { inkApplied, inkEffect, inkHistorySupport } from "../inline/InkHistory";
import { inlineEditorHandlers, inlineInk, type InkOverlayPlugin } from "../inline/InkOverlay";
import { mouseInkEnabled, setMouseInk } from "../inline/MouseInk";
import { mountOverlay, type MountedOverlay } from "../inline/mountRig.test.util";
import type { HandwritingPlugin } from "../main";
import { emptyPage, serializePage, type ImageData } from "../model/PageData";
import { PageStore } from "../persistence/PageStore";
import { readImageBytes } from "./NoteImageFiles";
import { noteInput } from "./NoteImageInput";
import { registerPictureEvents } from "./NoteImageInsert";
import { imagesDirty, insertNoteImages, pendingBytes } from "./NoteImageStore";
import { watchPointer } from "./NotePointer";

const notices = vi.hoisted(() => ({ said: [] as string[] }));
vi.mock("obsidian", async (importOriginal) => {
	const actual = (await importOriginal()) as Record<string, unknown>;
	return { ...actual, Notice: class { constructor(message: string) { notices.said.push(message); } } };
});

const NOTE = "copy.md", OTHER = "other.md", IDS: Record<string, string> = { [NOTE]: "copy-page", [OTHER]: "other-page" };
const FAILED = "Handwriting: the image could not be encoded";
const DOTS = [80, 50, 100, 1], PNG = [80, 50, 100], FIRST: ImageData = { id: "first", x: 100, y: 100, width: 40, height: 25, z: 0 };

class Disk extends ListingAdapter {
	async appendBinary(path: string, bytes: ArrayBuffer) { await this.write(path, String.fromCharCode(...new Uint8Array(bytes))); }
	async readBinary(path: string) { return Uint8Array.from(await this.read(path), c => c.charCodeAt(0)).buffer; }
}

const png = (bytes: number[], name = "image.png") => new File([new Uint8Array(bytes)], name, { type: "image/png" });
const bytesOf = async (blob: Blob) => [...new Uint8Array(await blob.arrayBuffer())];

class Board {
	held: File | string | null = null;
	writes = 0;
	refuses = false;
	gate: Promise<void> | null = null;
	async write([item]: { data: Record<string, Promise<Blob> | Blob> }[]) {
		this.writes++;
		const blob = await item!.data["image/png"]!;
		if (this.gate) await this.gate;
		if (this.refuses) throw new Error("Write permission denied.");
		this.held = png(await bytesOf(blob));
	}
	async writeText(text: string) { this.held = text; }
	data() {
		const file = this.held instanceof File ? this.held : null, text = typeof this.held === "string" ? this.held : "";
		return { files: file ? [file] : [], items: file ? [{ kind: "file", type: file.type, getAsFile: () => file }] : [],
			getData: (type: string) => (type === "text/plain" ? text : "") };
	}
}

let encodes = true, canvases = true, making: Promise<void> | null = null, decoded = 0;
class Canvas {
	width = 0;
	height = 0;
	colour = 0;
	getContext() {
		return canvases ? { drawImage: (from: { colour: number }) => { this.colour = from.colour; }, getImageData: () => ({ data: Uint8ClampedArray.of(this.colour, 0, 0, 255) }) } : null;
	}
	async toBlob(done: (blob: Blob | null) => void) {
		const made = encodes ? png([this.width, this.height, this.colour]) : null;
		if (making) await making;
		done(made);
	}
}

const mounted: MountedOverlay[] = [];
const armed = mouseInkEnabled();
beforeEach(() => {
	vi.useFakeTimers();
	vi.stubGlobal("window", globalThis);
	vi.stubGlobal("createImageBitmap", async (blob: Blob) => {
		const [width, height, colour = 0] = await bytesOf(blob);
		if (!width || !height) throw new Error("The source image could not be decoded.");
		decoded++;
		return { width, height, colour, close: () => { decoded--; } };
	});
	vi.stubGlobal("createEl", () => new Canvas());
	setMouseInk(false);
	encodes = canvases = true;
	making = null;
	decoded = 0;
	notices.said.length = 0;
});
afterEach(() => {
	while (mounted.length) mounted.pop()!.destroy();
	inlineInk.byPath.clear();
	inlineInk.host = null;
	clearInkClipboard();
	setMouseInk(armed);
	vi.clearAllTimers();
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

async function until(done: () => boolean) {
	for (let turn = 0; turn < 200 && !done(); turn++) await vi.advanceTimersByTimeAsync(0);
}

async function vault(images: [ImageData, number[]][] = [[FIRST, DOTS]], saved = true) {
	const disk = new Disk(), clipboard = new Board(), owners = new Map<string, unknown>();
	disk.dirs.add(".handwriting");
	const old = stroke("old", 20);
	delete old.page;
	for (const [path, id] of Object.entries(IDS)) {
		const page = emptyPage(id);
		page.surface = "inline";
		if (path === NOTE) page.strokes = [old];
		disk.externalWrite(path, "text\n");
		disk.externalWrite(`.handwriting/${id}.json`, serializePage(page));
	}
	const app = { vault: { adapter: disk, getFileByPath: (p: string) => owners.get(p) ?? null } }, store = new PageStore(app);
	inlineInk.attachHost({
		readPageId: p => IDS[p] ?? null,
		claimId: async () => { throw new Error("already has an ID"); },
		loadSidecar: key => store.load(key),
		scheduleSidecar: (key, page) => store.schedule(key, page),
		scheduleSidecarNow: (key, page) => store.saveNow(key, page),
		watchInlineSave: (page, life) => store.watchInlineSave(page, life),
		sidecarLanded: page => store.hasLanded(page),
		hasQueuedWrite: key => store.hasQueuedWrite(key),
		notify: vi.fn(),
	});
	const flush = async () => {
		await vi.advanceTimersByTimeAsync(0);
		await inlineInk.settle();
		await store.flush();
	};
	async function pane(path: string) {
		await inlineInk.ensureLoaded(path);
		const m = mountOverlay(path, { app });
		mounted.push(m);
		const o = m.o as unknown as InkOverlayPlugin;
		const fields = o.view.state as unknown as { field(f?: unknown): { file: { path: string; extension: string } } | undefined; selection: { main: { empty: boolean } } };
		const info = fields.field(editorInfoField)!;
		fields.field = (f?: unknown) => (f === editorInfoField ? info : undefined);
		info.file.extension = "md";
		owners.set(path, info.file);
		Object.assign(m.scrollDOM, { clientWidth: 800, clientHeight: 600, clientLeft: 0, clientTop: 0 });
		Object.assign(o, { lastFile: info.file, cssWidth: 800, cssHeight: 600, penDown() {}, syncCamera() {}, scheduleRepaint() {},
			repaintPath() {}, updateExtent() {}, dissolveSelection() {}, redrawSelectionUI() {}, refreshStrip() {} });
		const heard = new EventTarget(), win = new EventTarget();
		Object.assign(m.doc, { addEventListener: heard.addEventListener.bind(heard), removeEventListener: heard.removeEventListener.bind(heard) });
		Object.assign(m.doc.defaultView, { addEventListener: win.addEventListener.bind(win), removeEventListener: win.removeEventListener.bind(win) });
		Object.assign(m.doc.defaultView, { navigator: { clipboard }, ClipboardItem: class { constructor(readonly data: unknown) {} } });
		let state = EditorState.create({ doc: "text\n", extensions: [history(), inkHistorySupport()] });
		const dispatch = (tr: Transaction) => {
			state = tr.state;
			for (const effect of tr.effects) if (effect.is(inkEffect) && !tr.annotation(inkApplied)) expect(o.applyInkOp(effect.value)).toBe(true);
		};
		Object.assign(o.view, { plugin: () => o, dispatch: (spec: TransactionSpec) => dispatch(state.update(spec)) });
		const key = (letter: string, more: object = { ctrlKey: true }) => {
			const preventDefault = vi.fn();
			const taken = inlineEditorHandlers.keydown!({ key: letter, code: "Key" + letter.toUpperCase(), ctrlKey: false, metaKey: false, shiftKey: false, altKey: false,
				repeat: false, defaultPrevented: false, isComposing: false, target: null, preventDefault, ...more } as unknown as KeyboardEvent, o.view);
			return [taken, preventDefault.mock.calls.length > 0];
		};
		const paste = (clipboardData: unknown = clipboard.data()) => {
			const preventDefault = vi.fn(), stopPropagation = vi.fn();
			const taken = inlineEditorHandlers.paste!({ clipboardData, defaultPrevented: false, preventDefault, stopPropagation } as unknown as ClipboardEvent, o.view);
			return [taken, preventDefault.mock.calls.length, stopPropagation.mock.calls.length];
		};
		const click = (x: number, y: number) => {
			const at = { button: 0, detail: 1, clientX: x, clientY: y, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, timeStamp: 0,
				target: m.contentDOM, preventDefault: vi.fn(), stopPropagation: vi.fn() };
			inlineEditorHandlers.pointerdown!({ ...at, pointerType: "mouse" } as unknown as PointerEvent, o.view);
			const taken = inlineEditorHandlers.mousedown!(at as unknown as MouseEvent, o.view);
			heard.dispatchEvent(Object.assign(new Event("mouseup"), { button: 0, clientX: x, clientY: y }));
			return taken;
		};
		const pen = () => (m.o.router as { cb: { onPenDown(s: unknown, e: unknown): void } }).cb.onPenDown({ x: 40, y: 40, pressure: 0.5 }, { pointerType: "pen", button: 0, buttons: 1 });
		const words = (how: "copy" | "cut") => { heard.dispatchEvent(new Event(how)); clipboard.held = "words"; };
		const blur = () => { win.dispatchEvent(new Event("blur")); };
		return { o, m, info, fields, key, paste, click, pen, words, blur, input: () => noteInput(o.container), images: () => inlineInk.images(path), depth: () => undoDepth(state),
			undo: () => undo({ state, dispatch }), redo: () => redo({ state, dispatch }), bytes: async (id: string) => [...new Uint8Array((await readImageBytes(store, IDS[path]!, id))!)] };
	}
	const e = await pane(NOTE);
	for (const [image, bytes] of images) {
		expect(insertNoteImages(inlineInk, inlineInk.captureHistoryIdentity(NOTE), store, [{ image, bytes: new Uint8Array(bytes).buffer }]), "premise: the picture is on the note").not.toBeNull();
	}
	if (saved) {
		const rec = inlineInk.record(NOTE);
		await flush();
		for (let turn = 0; turn < 5 && imagesDirty(rec); turn++) await flush();
		expect(images.filter(([i]) => pendingBytes(rec, i.id)), "premise: every picture comes from its file").toEqual([]);
	}
	const copied = async (p = e) => {
		expect(p.key("c"), "Ctrl+C is the note's").toEqual([true, true]);
		await until(() => clipboard.held instanceof File);
		return clipboard.held instanceof File ? bytesOf(clipboard.held) : clipboard.held;
	};
	return { ...e, pane, disk, store, clipboard, flush, copied, app };
}

function plugged(e: Awaited<ReturnType<typeof vault>>) {
	const events = new Map<string, (...args: unknown[]) => void>(), ends: (() => void)[] = [];
	registerPictureEvents({ app: { workspace: { on: (name: string, cb: (...args: unknown[]) => void) => { events.set(name, cb); } } },
		registerEvent() {}, register: (end: () => void) => { ends.push(end); }, addCommand() {} } as unknown as HandwritingPlugin, inlineInk, () => e.o);
	return { tell: (name: string, event: unknown) => events.get(name)!(event, {}, e.info), off: () => { for (const end of ends) end(); } };
}

const taken = [true, 1, 1];
const box = ({ id: _id, z: _z, ...rest }: ImageData) => rest;
const AGAIN = { x: 380, y: 287.5, width: 40, height: 25 };

it("a click on a picture is writing: a paste goes on the page then", async () => {
	const e = await vault();
	expect(e.input(), "premise: a note opens typing").toBe("typing");
	expect(e.click(120, 110)).toBe(true);
	expect([e.o.selection.imageIds, e.input()]).toEqual([["first"], "writing"]);
	expect(e.paste({ files: [png([30, 20])], items: [], getData: () => "" })).toEqual(taken);
	await until(() => e.images().length === 2);
	expect(e.images().map(box)[1]).toEqual({ x: 385, y: 290, width: 30, height: 20 });
});

describe("click, copy, paste", () => {
	it("the same note: a second one at the size of the first, saved, one Undo step; the first stays as it was", async () => {
		const e = await vault();
		e.click(120, 110);
		expect(await e.copied(), "a PNG at the picture's own dots").toEqual(PNG);
		expect([e.images(), e.depth(), notices.said], "the copy changes nothing and says nothing").toEqual([[FIRST], 0, []]);
		expect(e.paste()).toEqual(taken);
		await until(() => e.images().length === 2);
		await e.flush();
		const [first, second] = e.images() as [ImageData, ImageData];
		expect([first, box(second), second.z]).toEqual([FIRST, AGAIN, 1]);
		expect([await e.bytes("first"), await e.bytes(second.id)]).toEqual([DOTS, PNG]);
		expect(e.depth()).toBe(1);
		expect(e.undo()).toBe(true);
		expect(e.images()).toEqual([FIRST]);
		expect(e.redo()).toBe(true);
		expect(e.images()).toEqual([first, second]);
		e.undo();
		expect(e.paste(), "after Undo").toEqual(taken);
		await until(() => e.images().length === 2);
		expect(e.images().map(box)).toEqual([box(FIRST), AGAIN]);
	});

	it("Cmd+C does the same, and a held key copies once", async () => {
		const e = await vault();
		e.click(120, 110);
		expect(e.key("c", { metaKey: true })).toEqual([true, true]);
		expect(e.key("c", { metaKey: true, repeat: true })).toEqual([true, true]);
		await until(() => e.clipboard.held !== null);
		expect([await bytesOf(e.clipboard.held as File), e.clipboard.writes]).toEqual([PNG, 1]);
	});

	it("twice in a row: two more, none hides another", async () => {
		const e = await vault();
		e.click(120, 110);
		await e.copied();
		e.paste();
		e.paste();
		await until(() => e.images().length === 3);
		expect(e.images().map(box)).toEqual([box(FIRST), AGAIN, { ...AGAIN, x: AGAIN.x + 16, y: AGAIN.y + 16 }]);
	});

	it.each([[3, 2.5], [-6, 1], [10, -9]])("the place of the paste is %f and %f off the picture's own middle: the copy leaves a whole step of it in view", async (dx, dy) => {
		const at = { ...FIRST, x: AGAIN.x + dx, y: AGAIN.y + dy }, e = await vault([[at, DOTS]]);
		e.click(at.x + 20, at.y + 12);
		await e.copied();
		e.paste();
		await until(() => e.images().length === 2);
		const [first, second] = e.images() as [ImageData, ImageData];
		expect([first, second.width, second.height]).toEqual([at, 40, 25]);
		expect(Math.max(Math.abs(second.x - first.x), Math.abs(second.y - first.y)), `from ${JSON.stringify(box(first))} to ${JSON.stringify(box(second))}`).toBeGreaterThanOrEqual(15.5);
	});

	it.each([0.5, 2])("the page at zoom %f: the same dots on the clipboard, the same size on the page", async zoom => {
		const e = await vault();
		e.o.camera.setState(0, 0, zoom);
		e.click(120 * zoom, 110 * zoom);
		expect(await e.copied()).toEqual(PNG);
		e.paste();
		await until(() => e.images().length === 2);
		expect(e.images()[1]).toMatchObject({ width: 40, height: 25 });
	});

	it.each([[1, 40, 25], [2, 20, 12.5]])("another note, its text %f times as large: as large there as here, and this note keeps its one", async (fontZoom, width, height) => {
		const e = await vault(), there = await e.pane(OTHER);
		there.o.fontZoom = fontZoom;
		e.click(120, 110);
		await e.copied();
		there.pen();
		expect(there.paste()).toEqual(taken);
		await until(() => there.images().length === 1);
		await e.flush();
		expect([there.images()[0], e.images()]).toEqual([expect.objectContaining({ width, height }), [FIRST]]);
		expect(await there.bytes(there.images()[0]!.id)).toEqual(PNG);
	});

	it("a picture that is not saved yet", async () => {
		const e = await vault([[FIRST, DOTS]], false);
		expect(e.disk.files.has(".handwriting/copy-page+first.hwi"), "premise: its file is not there").toBe(false);
		e.click(120, 110);
		expect(await e.copied()).toEqual(PNG);
	});

	it("a locked note: the picture is copied, a paste there brings nothing, and another note takes it", async () => {
		const e = await vault(), there = await e.pane(OTHER);
		inlineInk.record(NOTE).duplicateLocked = true;
		e.click(120, 110);
		expect(await e.copied()).toEqual(PNG);
		expect(e.paste()).toEqual(taken);
		there.pen();
		there.paste();
		await until(() => there.images().length === 1);
		expect([e.images(), there.images().map(box)]).toEqual([[FIRST], [AGAIN]]);
	});

	it("two picked: the one in front", async () => {
		const front = { ...FIRST, id: "front", x: 160, z: 1 }, e = await vault([[FIRST, DOTS], [front, [90, 60, 30, 1]]]);
		e.o.selection.selectExactly([], ["front", "first"]);
		expect(await e.copied()).toEqual([90, 60, 30]);
	});
});

it("a picture that moved along with its words: the second one leaves a whole step of it in view where it is shown", async () => {
	const at = { ...FIRST, x: AGAIN.x }, e = await vault([[at, DOTS]]);
	inlineInk.record(NOTE).attachments = [{ opaque: true, id: "pin", raw: { v: 3, id: "pin", image: "first", ref: { x: at.x, y: at.y }, shown: { dx: 0, dy: AGAIN.y - at.y },
		target: { kind: "paragraph", from: 0, to: 4, text: "text", before: "", after: "" }, layout: { width: 800, font: 16 }, probe: { id: "first", x: at.x, y: at.y } } }];
	expect(e.click(AGAIN.x + 20, AGAIN.y + 12), "premise: it is shown in the pane's middle").toBe(true);
	await e.copied();
	e.paste();
	await until(() => e.images().length === 2);
	const [first, second] = e.images() as [ImageData, ImageData];
	expect([first, second.width, second.height]).toEqual([at, 40, 25]);
	expect(Math.max(Math.abs(second.x - AGAIN.x), Math.abs(second.y - AGAIN.y)), `at ${JSON.stringify(box(second))}`).toBeGreaterThanOrEqual(15.5);
});

it("a cursor key before the copy, the picture still picked: the paste goes on the page. One after the copy: it is the text's", async () => {
	const e = await vault();
	e.click(120, 110);
	e.key("ArrowRight", {});
	expect([e.input(), e.o.selection.imageIds], "premise: typing, and still picked").toEqual(["typing", ["first"]]);
	await e.copied();
	expect([e.input(), e.paste()]).toEqual(["writing", taken]);
	await until(() => e.images().length === 2);
	e.key("ArrowRight", {});
	expect([e.input(), e.paste()]).toEqual(["typing", [false, 0, 0]]);
});

it("Copy image in a menu that stood open while the pane went to another note does nothing there; on its own note, a locked one too, it copies", async () => {
	const e = await vault(), rows = new Map<string, () => void>(), dom = new Map<string, (event: unknown) => void>(), note = e.info.file;
	await inlineInk.ensureLoaded(OTHER);
	inlineInk.record(NOTE).duplicateLocked = true;
	Object.assign(e.o.view.dom, { addEventListener: (type: string, fn: (event: unknown) => void) => { dom.set(type, fn); }, removeEventListener() {} });
	const end = watchPointer(e.o);
	dom.get("contextmenu")!({ clientX: 120, clientY: 110, timeStamp: 0 });
	const row = { title: "", setTitle(title: string) { this.title = title; return this; }, setIcon() { return this; }, onClick(run: () => void) { rows.set(this.title, run); return this; } };
	plugged(e).tell("editor-menu", { addItem(add: (item: typeof row) => void) { add(row); } });
	end();
	vi.spyOn(console, "error").mockImplementation(() => {});
	e.info.file = { path: OTHER, extension: "md" };
	rows.get("Copy image")!();
	await e.flush();
	expect([e.clipboard.held, e.clipboard.writes, notices.said]).toEqual([null, 0, []]);
	e.info.file = note;
	rows.get("Copy image")!();
	await until(() => e.clipboard.held instanceof File);
	expect([await bytesOf(e.clipboard.held as unknown as File), notices.said]).toEqual([PNG, []]);
});

describe("the size of a paste", () => {
	it.each([
		["a picture with other dots comes in at its own size", [80, 51, 100], 80, 51],
		["another picture with the same dots comes in at its own size", [80, 50, 140], 80, 50],
		["the same picture, its colours rounded on the way, comes in as large as the first", [80, 50, 102], 40, 25],
	])("%s", async (_name, bytes, width, height) => {
		const e = await vault();
		e.click(120, 110);
		await e.copied();
		e.clipboard.held = png(bytes);
		e.paste();
		await until(() => e.images().length === 2);
		expect(e.images()[1]).toMatchObject({ width, height });
	});

	it("a drop comes in at its own size, with the same dots too", async () => {
		const e = await vault(), { tell } = plugged(e);
		e.click(120, 110);
		await e.copied();
		const preventDefault = vi.fn();
		tell("editor-drop", { dataTransfer: e.clipboard.data(), defaultPrevented: false, clientX: 400, clientY: 300, preventDefault });
		expect(preventDefault, "premise: the drop is the page's").toHaveBeenCalledTimes(1);
		await until(() => e.images().length === 2);
		expect(e.images()[1]).toMatchObject({ width: 80, height: 50 });
	});
});

describe("not a copy of a picture", () => {
	it("words marked in the text: the key is the editor's", async () => {
		const e = await vault();
		e.click(120, 110);
		e.fields.selection.main.empty = false;
		expect([e.key("c"), e.clipboard.writes]).toEqual([[false, false], 0]);
	});

	it("nothing picked, the cursor in the text: the key is the editor's", async () => {
		const e = await vault();
		expect([e.key("c"), e.clipboard.writes]).toEqual([[false, false], 0]);
	});

	it("Ctrl+X on a picture takes nothing away and copies nothing", async () => {
		const e = await vault();
		e.o.selection.selectExactly([], ["first"]);
		expect(e.key("x")).toEqual([true, true]);
		await e.flush();
		expect([e.clipboard.writes, e.images(), notices.said]).toEqual([0, [FIRST], []]);
	});

	it.each([["c", { ctrlKey: true }], ["C", { ctrlKey: true }], ["C", { metaKey: true }]])("with Shift held (%s) nothing is copied, a picture alone or with ink", async (letter, held) => {
		const e = await vault();
		for (const ink of [[], ["old"]]) {
			e.o.selection.selectExactly(ink, ["first"]);
			expect(e.key(letter, { ...held, shiftKey: true })).toEqual([true, true]);
		}
		await e.flush();
		expect([e.clipboard.held, e.clipboard.writes, notices.said]).toEqual([null, 0, []]);
	});

	it("ink and a picture picked together: the ink is copied as without the picture, and pastes as ink", async () => {
		const e = await vault();
		e.o.selection.selectExactly(["old"], []);
		e.key("c");
		const alone = [String(e.clipboard.held).replace(/v1 \S+/, "v1"), [...notices.said]];
		notices.said.length = 0;
		e.clipboard.held = null;
		e.o.selection.selectExactly(["old"], ["first"]);
		expect(e.key("c")).toEqual([true, true]);
		await e.flush();
		expect([String(e.clipboard.held).replace(/v1 \S+/, "v1"), notices.said], "[clipboard, notices]").toEqual(alone);
		expect([alone[0], e.clipboard.writes]).toEqual(["handwriting-ink/v1 (1 stroke)", 0]);
		expect(e.paste()).toEqual(taken);
		expect([inlineInk.strokes(NOTE).length, e.images()]).toEqual([2, [FIRST]]);
	});
});

describe("a copy that fails says so, and the clipboard and the page stay as they were", () => {
	beforeEach(() => { vi.spyOn(console, "error").mockImplementation(() => {}); });
	it.each<[string, (e: Awaited<ReturnType<typeof vault>>) => void]>([
		["the clipboard refuses", e => { e.clipboard.refuses = true; }],
		["there is no clipboard", e => { Object.assign(e.m.doc.defaultView, { navigator: {} }); }],
		["the picture's file is gone", e => { e.disk.files.delete(".handwriting/copy-page+first.hwi"); }],
		["the picture's file is damaged", e => { e.disk.externalWrite(".handwriting/copy-page+first.hwi", "\u0000\u0000"); }],
		["no PNG can be made", () => { encodes = false; }],
		["there is no canvas for a picture that large", () => { canvases = false; }],
	])("%s", async (_name, spoil) => {
		const e = await vault();
		e.clipboard.held = "words from before";
		e.click(120, 110);
		spoil(e);
		expect(e.key("c")).toEqual([true, true]);
		await until(() => notices.said.length > 0);
		await e.flush();
		expect([notices.said, e.clipboard.held, e.images(), e.depth()]).toEqual([[FAILED], "words from before", [FIRST], 0]);
		expect(decoded, "decoded pictures still held in memory").toBe(0);
	});

	it("a paste made meanwhile brings nothing, not even what was on the clipboard before", async () => {
		const e = await vault();
		e.clipboard.held = png([33, 44]);
		e.click(120, 110);
		e.clipboard.refuses = true;
		e.key("c");
		expect(e.paste()).toEqual(taken);
		await until(() => notices.said.length > 0);
		await e.flush();
		expect([notices.said, e.images()]).toEqual([[FAILED], [FIRST]]);
	});
});

describe("a large picture is still on its way to the clipboard", () => {
	async function slow(at: "clipboard" | "png" = "clipboard") {
		const e = await vault();
		let letGo = () => {};
		const gate = new Promise<void>(done => { letGo = done; });
		e.clipboard.held = png([33, 44]);
		if (at === "png") making = gate; else e.clipboard.gate = gate;
		e.click(120, 110);
		return { ...e, letGo: () => letGo() };
	}

	it.each([["copied", "c", "copy"], ["cut", "x", "cut"]] as const)("words of this very note %s after it: the paste is of the words, and they stay on the clipboard", async (_name, letter, how) => {
		const e = await slow("png");
		e.key("c");
		e.fields.selection.main.empty = false;
		expect([e.key(letter), e.input()], "premise: the key is the editor's, and the note still writing").toEqual([[false, false], "writing"]);
		e.words(how);
		expect(e.paste()).toEqual([false, 0, 0]);
		e.letGo();
		await e.flush();
		expect([e.clipboard.held, e.images(), notices.said]).toEqual(["words", [FIRST], []]);
	});

	it("the window lost the focus since: a paste is of what another program copied, and the picture still gets to the clipboard", async () => {
		const e = await slow("png");
		e.key("c");
		e.blur();
		e.clipboard.held = png([90, 60, 30]);
		expect(e.paste()).toEqual(taken);
		await until(() => e.images().length === 2);
		expect(e.images()[1]).toMatchObject({ width: 90, height: 60 });
		e.clipboard.held = "words";
		expect(e.paste()).toEqual([false, 0, 0]);
		e.letGo();
		await until(() => e.clipboard.held instanceof File);
		expect([await bytesOf(e.clipboard.held as unknown as File), notices.said]).toEqual([PNG, []]);
	});

	it("a clipboard that never answers: after ten seconds the copy has failed and says so, and the picture pasted behind it comes in", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		const e = await slow();
		e.key("c");
		e.paste();
		e.blur();
		e.clipboard.held = png([90, 60, 30]);
		e.paste();
		await vi.advanceTimersByTimeAsync(9_000);
		expect([e.images(), notices.said], "it can still answer").toEqual([[FIRST], []]);
		await vi.advanceTimersByTimeAsync(1_500);
		await until(() => e.images().length === 2);
		expect([e.images().map(({ width, height }) => [width, height]), notices.said]).toEqual([[[40, 25], [90, 60]], [FAILED]]);
	});

	it("the plugin turned off meanwhile: nothing more gets to the clipboard, and nothing is said", async () => {
		const e = await slow("png"), { off } = plugged(e);
		e.clipboard.held = "words from before";
		e.key("c");
		off();
		e.letGo();
		await e.flush();
		expect([e.clipboard.held, e.clipboard.writes, notices.said]).toEqual(["words from before", 1, []]);
	});

	it("pasted twice at once: both are the picture just copied, where the pane stood then, each its own step", async () => {
		const e = await slow();
		expect(e.key("c")).toEqual([true, true]);
		expect(e.paste()).toEqual(taken);
		e.o.camera.setState(0, 1000, 1);
		expect(e.paste()).toEqual(taken);
		e.letGo();
		await until(() => e.images().length === 3);
		await e.flush();
		expect(e.images().map(box)).toEqual([box(FIRST), AGAIN, { ...AGAIN, y: AGAIN.y + 1000 }]);
		expect(e.depth()).toBe(2);
	});

	it("while typing the paste is the editor's, as ever", async () => {
		const e = await slow();
		e.key("c");
		e.key("a", {});
		expect([e.input(), e.paste()]).toEqual(["typing", [false, 0, 0]]);
		e.letGo();
		await e.flush();
		expect(e.images()).toEqual([FIRST]);
	});

	it("ink copied after it is what stays on the clipboard, and what a paste brings", async () => {
		const e = await vault();
		e.click(120, 110);
		e.key("c");
		e.o.selection.selectExactly(["old"], []);
		e.key("c");
		await e.flush();
		expect([String(e.clipboard.held).slice(0, 18), notices.said.includes(FAILED)]).toEqual(["handwriting-ink/v1", false]);
		expect(e.paste()).toEqual(taken);
		await e.flush();
		expect([inlineInk.strokes(NOTE).length, e.images()]).toEqual([2, [FIRST]]);
	});

	it("another picture copied after it is what stays on the clipboard", async () => {
		const second = { ...FIRST, id: "second", x: 200, z: 1 }, e = await vault([[FIRST, DOTS], [second, [90, 60, 30, 1]]]);
		for (const id of ["first", "second"]) {
			e.o.selection.selectExactly([], [id]);
			e.key("c");
		}
		await until(() => e.clipboard.held !== null);
		await e.flush();
		expect([await bytesOf(e.clipboard.held as File), notices.said]).toEqual([[90, 60, 30], []]);
	});
});

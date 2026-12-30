import { history } from "@codemirror/commands";
import { EditorState, type TransactionSpec } from "@codemirror/state";
import { EditorView, type ViewUpdate } from "@codemirror/view";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { inlineInk } from "../inline/InkOverlayRegistry";
import { parsePage, type PageData } from "../model/PageData";
import { BlockInkWidget, blockEmbedExtension, type BlockEmbedHost } from "./BlockEmbedExtension";
import * as Hits from "./BlockHits";
import { noteIdOfBlock } from "./BlockIdentity";
import { changeBlockStrokes, liveBlockPage, setBlockSaves } from "./BlockInkSession";
import { BLOCK_NUMBER_LOW, draftHeldBy, isDraftBlock } from "./BlockMake";
import { insertHandwritingBlock } from "./BlockInsert";
import { BLOCK_INSERT_SEEN_KEY } from "./BlockInsertAsk";
import { BlockSvgWriter } from "./BlockSvgWriter";
import { blockEmbedHost, blockSvgHost, writeBlockPicturesOnSaves, type AskedBlockSaves } from "./BlockSvgWiring";
import { noteLanguage } from "./blockEmbedDrawRig.test.util";
import { A, SHARED, pastEveryTimer, rig, setUpRig, tearDownRig, type Rig } from "./blockDuplicateMoveRig.test.util";

const shown = vi.hoisted(() => ({ file: { path: "Original.md" }, live: true }));
const ui = vi.hoisted(() => {
	class El {
		text = "";
		kids: El[] = [];
		onClick: (() => void) | null = null;
		isConnected = true;
		readonly win = { requestAnimationFrame: (): number => 0 };
		constructor(readonly tag: string, opts?: { text?: string; cls?: string }) {
			this.text = opts?.text ?? "";
			this.cls = opts?.cls ?? "";
		}
		cls: string;
		createEl(tag: string, opts?: { text?: string; cls?: string }): El {
			const el = new El(tag, opts);
			this.kids.push(el);
			return el;
		}
		createDiv(opts?: { text?: string; cls?: string }): El {
			return this.createEl("div", opts);
		}
		setText(text: string): void {
			this.text = text;
		}
		empty(): void {
			this.kids = [];
		}
		addEventListener(type: string, fn: () => void): void {
			if (type === "click") this.onClick = fn;
		}
		focus(): void {}
		all(tag: string): El[] {
			return this.kids.flatMap((k) => [...(k.tag === tag ? [k] : []), ...k.all(tag)]);
		}
	}
	const opened: Modal[] = [];
	class Modal {
		titleEl = new El("div");
		contentEl = new El("div");
		open_ = false;
		constructor(readonly app: unknown) {}
		open(): void {
			this.open_ = true;
			opened.push(this);
			this.onOpen();
		}
		close(): void {
			if (!this.open_) return;
			this.open_ = false;
			this.onClose();
		}
		onOpen(): void {}
		onClose(): void {}
	}
	return { El, Modal, opened };
});

vi.mock("obsidian", async (original) => {
	const { StateField } = await import("@codemirror/state");
	return {
		...(await original<object>()),
		Modal: ui.Modal,
		editorInfoField: StateField.define({ create: () => ({ file: shown.file }), update: (v) => v }),
		editorLivePreviewField: StateField.define({ create: () => shown.live, update: (v) => v }),
	};
});
const { editorInfoField, editorLivePreviewField, MarkdownView, TFile } = await import("obsidian");

interface FakeEl {
	tag: string;
	className: string;
	style: Record<string, string>;
	children: FakeEl[];
	clientWidth: number;
	width: number;
	height: number;
	isConnected: boolean;
	attrs: Record<string, string>;
	listeners: Record<string, Array<(e: unknown) => void>>;
	classList: { toggle(name: string, on?: boolean): boolean; contains(name: string): boolean };
	createEl(tag: string, o?: { cls?: string; attr?: Record<string, string> }): FakeEl;
	setCssStyles(styles: Record<string, string>): void;
	setAttribute(name: string, value: string): void;
	addEventListener(type: string, fn: (e: unknown) => void): void;
	getContext(): null;
	getBoundingClientRect(): { left: number; top: number; right: number; bottom: number };
}

function el(tag = "div", className = ""): FakeEl {
	const classes = new Set(className.split(" ").filter(Boolean));
	const e: FakeEl = {
		tag,
		className,
		style: {},
		children: [],
		clientWidth: 0,
		width: 0,
		height: 0,
		isConnected: true,
		attrs: {},
		listeners: {},
		classList: {
			toggle(name, on) {
				const want = on ?? !classes.has(name);
				if (want) classes.add(name);
				else classes.delete(name);
				return want;
			},
			contains: (name) => classes.has(name),
		},
		createEl(childTag, o) {
			const c = el(childTag, o?.cls ?? "");
			Object.assign(c.attrs, o?.attr ?? {});
			e.children.push(c);
			return c;
		},
		setCssStyles(styles) {
			Object.assign(e.style, styles);
		},
		setAttribute(name, value) {
			e.attrs[name] = value;
		},
		addEventListener(type, fn) {
			(e.listeners[type] ??= []).push(fn);
		},
		getContext: () => null,
		getBoundingClientRect() {
			if (e.tag !== "button") return { left: 0, top: 0, right: e.clientWidth, bottom: parseFloat(e.style.height ?? "0") || 0 };
			const left = parseFloat(e.style.left ?? "0") || 0;
			return { left, top: 4, right: left + 32, bottom: 36 };
		},
	};
	return e;
}

function penStroke(id: string): InkStroke {
	const points = [{ x: 40, y: 20, pressure: 0.5, t: 0 }, { x: 90, y: 30, pressure: 0.5, t: 8 }];
	return { id, color: "#000", width: 2, tool: "pen", points, bbox: computeBBox(points, 4), createdAt: 1 } as InkStroke;
}

type Measure = { read: () => unknown; write?: (v: unknown) => void };
type Reader = { update(u: ViewUpdate): void; destroy(): void };
interface Drawn {
	widget: BlockInkWidget;
	wrap: FakeEl;
	firstHeight: string | undefined;
	from: number;
	to: number;
	lock: FakeEl | undefined;
	bin: FakeEl | undefined;
}

const unload: (() => void)[] = [];
let r: Rig;
let p: Rig["plugin"];
let host: BlockEmbedHost;
let extension: ReturnType<typeof blockEmbedExtension>;
let trashed: string[];
const head = `---\nhandwriting-page-id: ${SHARED}\n---\n`;
const PLAIN = `${head}First paragraph.\n\nSecond paragraph.\n\nThird.\n`;

beforeEach(() => {
	setUpRig();
	shown.file.path = A;
	shown.live = true;
	ui.opened.length = 0;
	trashed = [];
	vi.stubGlobal("getComputedStyle", () => ({ paddingLeft: "0px", paddingRight: "0px", lineHeight: "24px", fontSize: "16px", getPropertyValue: () => "" }));
	vi.stubGlobal("createDiv", (o?: { cls?: string }) => el("div", o?.cls));
	vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
	r = rig([A]);
	p = r.plugin;
	const notes = new Map<string, InstanceType<typeof TFile>>();
	const noteAt = (path: string) => {
		if (!r.texts.has(path)) return null;
		const file = notes.get(path) ?? Object.assign(new TFile(), { path, name: path.slice(path.lastIndexOf("/") + 1), basename: path.slice(path.lastIndexOf("/") + 1, -3), extension: "md", parent: null });
		notes.set(path, file);
		return file;
	};
	const svgAt = (path: string) => (path.endsWith(".svg") && r.fake.files.has(path) ? Object.assign(new TFile(), { path, name: path.slice(path.lastIndexOf("/") + 1), basename: path.slice(0, -4), extension: "svg" }) : null);
	const fileAt = (path: string) => noteAt(path) ?? svgAt(path);
	const folderAt = (path: string) => {
		const prefix = path === "/" ? "" : `${path}/`;
		const names = [...r.fake.files.keys(), ...r.texts.keys()].filter((k) => k.startsWith(prefix) && !k.slice(prefix.length).includes("/") && !k.startsWith("."));
		return names.length ? { path, children: names.map((k) => fileAt(k)!).filter(Boolean) } : null;
	};
	p.app.vault.getFileByPath = fileAt;
	p.app.vault.getAbstractFileByPath = (path: string) => fileAt(path) ?? folderAt(path);
	p.app.vault.getResourcePath = (f: { path: string }) => `app://vault/${f.path}`;
	p.register = (run: () => void) => void unload.push(run);
	p.app.vault.on = () => ({});
	p.app.vault.offref = () => {};
	p.app.workspace.getLeavesOfType = () => [];
	p.app.metadataCache.resolvedLinks = {};
	p.app.metadataCache.getFirstLinkpathDest = (path: string) => svgAt(path);
	p.app.metadataCache.fileToLinktext = (f: { path: string }) => f.path;
	p.app.vault.create = async (path: string, text: string) => r.fake.externalWrite(path, text);
	p.app.vault.adapter.list = async (folder: string) => ({
		files: [...r.fake.files.keys()].filter((k) => k.startsWith(folder + "/") && !k.slice(folder.length + 1).includes("/")),
		folders: [],
	});
	p.app.fileManager = {
		trashFile: async (f: { path: string }) => {
			trashed.push(f.path);
			r.fake.files.delete(f.path);
		},
		renameFile: async (f: { path: string }, to: string) => {
			r.fake.files.set(to, r.fake.files.get(f.path)!);
			r.fake.files.delete(f.path);
		},
	};
	p.app.loadLocalStorage = (k: string) => (k === BLOCK_INSERT_SEEN_KEY ? true : null);
	p.app.saveLocalStorage = () => {};
	host = blockEmbedHost(p);
	const asked: AskedBlockSaves = new Map();
	const writer = new BlockSvgWriter(blockSvgHost(p, asked));
	unload.push(() => writer.dispose());
	writeBlockPicturesOnSaves(p.store, writer, asked);
	p.blockPictures = writer;
	setBlockSaves(writer.savesFor);
	extension = blockEmbedExtension(host);
	vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
	for (const stop of unload.splice(0)) stop();
	setBlockSaves(null);
	inlineInk.handleDelete("Renamed.md");
	inlineInk.handleDelete("Folder/Original.md");
	tearDownRig();
});

function note(text: string): void {
	r.texts.set(shown.file.path, text);
	p.buildPageIdIndex();
}

async function pane(caret = 0) {
	const measures: Measure[] = [];
	let measureAsks = 0;
	let reader: Reader;
	const doc = r.texts.get(shown.file.path)!;
	const view = {
		state: EditorState.create({ doc, selection: { anchor: caret }, extensions: [history(), editorInfoField, editorLivePreviewField, noteLanguage(), extension] }),
		get viewport() {
			return { from: 0, to: view.state.doc.length };
		},
		contentDOM: { clientWidth: 640 },
		defaultLineHeight: 24,
		dom: { isConnected: true },
		requestMeasure: (m?: Measure) => {
			if (m?.write) measures.push(m);
			else measureAsks++;
		},
		dispatch(spec: TransactionSpec) {
			const tr = view.state.update(spec);
			view.state = tr.state;
			reader.update({ view, startState: tr.startState, state: tr.state, transactions: [tr], docChanged: tr.docChanged } as unknown as ViewUpdate);
		},
	};
	const cm = view as unknown as EditorView;
	reader = (extension as unknown as { create(view: EditorView): Reader }).create(cm);
	unload.push(() => reader.destroy());
	await pastEveryTimer();
	let live: Drawn[] = [];
	const flush = (): void => {
		for (const m of measures.splice(0)) m.write!(m.read());
	};
	const blocks = (): { from: number; to: number; id: string }[] => {
		const out: { from: number; to: number; id: string }[] = [];
		for (const source of view.state.facet(EditorView.decorations)) {
			const set = typeof source === "function" ? source(cm) : source;
			set.between(0, view.state.doc.length, (from, to, d) => {
				const w = (d as { widget?: unknown }).widget;
				if (w instanceof BlockInkWidget) out.push({ from, to, id: w.pageId });
			});
		}
		return out;
	};
	const draw = (): Drawn[] => {
		for (const d of live) {
			d.widget.destroy(d.wrap as unknown as HTMLElement);
			d.wrap.isConnected = false;
		}
		live = [];
		for (const source of view.state.facet(EditorView.decorations)) {
			const set = typeof source === "function" ? source(cm) : source;
			set.between(0, view.state.doc.length, (from, to, d) => {
				const widget = (d as { widget?: unknown }).widget;
				if (!(widget instanceof BlockInkWidget)) return;
				const wrap = widget.toDOM(cm) as unknown as FakeEl;
				const firstHeight = wrap.style.height;
				wrap.clientWidth = 640;
				const button = (cls: string) => wrap.children.find((c) => c.tag === "button" && c.className.split(" ").includes(cls));
				live.push({ widget, wrap, firstHeight, from, to, lock: button("handwriting-block-lock"), bin: button("handwriting-block-bin") });
			});
		}
		flush();
		return live;
	};
	unload.push(() => {
		for (const d of live) d.widget.destroy(d.wrap as unknown as HTMLElement);
	});
	const noteFiles: { path: string; name: string; basename: string }[] = [];
	const renamedTo = (to: string): void => {
		for (const f of noteFiles) Object.assign(f, { path: to, name: to, basename: to.slice(0, -3) });
	};
	const insert = async (): Promise<void> => {
		const file = Object.assign(new TFile(), { path: shown.file.path, name: shown.file.path, basename: shown.file.path.slice(0, -3), extension: "md" });
		class NoteView extends MarkdownView {
			constructor() {
				super(undefined as never);
				(this as unknown as { editor: unknown }).editor = { cm: view };
				(this as unknown as { file: unknown }).file = file;
			}
			getMode(): "source" {
				return "source";
			}
		}
		noteFiles.push(file);
		const run = insertHandwritingBlock(p, new NoteView());
		await pastEveryTimer();
		await run;
		await pastEveryTimer();
	};
	const write = async (id = "pen-in-block"): Promise<string> => {
		const first = draw()[0];
		if (!first) throw new Error("no block is drawn to write in");
		const hit = Hits.blockAt(cm, 100, 10);
		if (!hit || !hit.pen) throw new Error("the pen route finds no block");
		const layout = hit.layout()!;
		changeBlockStrokes(hit.pageId, (list) => [...list, penStroke(id)], hit.pen.page(), layout.rowPx, undefined, hit.sourcePath);
		await pastEveryTimer();
		await p.store.flushPage(hit.pageId);
		await p.store.flushPage(SHARED);
		await pastEveryTimer();
		return hit.pageId;
	};
	return { view, cm, blocks, draw, flush, insert, renamedTo, write, text: () => view.state.doc.toString(), measureAsks: () => measureAsks };
}

type Pane = Awaited<ReturnType<typeof pane>>;

const strokesOnDisk = (pageId: string): string[] | null => {
	const text = r.fake.files.get(`.handwriting/${pageId}.json`);
	return text === undefined ? null : parsePage(text, pageId).data.strokes.map((s) => s.id);
};

const livePages = (): string[] =>
	[...r.fake.files.keys()].filter((k) => /^\.handwriting\/[^/]*\.block[0-9]+\.json$/.test(k)).map((k) => k.slice(".handwriting/".length, -5)).sort();

const allStrokesOnDisk = (): string[] => livePages().flatMap((pid) => strokesOnDisk(pid) ?? []);

const placesIn = (noteId: string): { pageId: string; from: number; out?: boolean }[] => {
	const text = r.fake.files.get(`.handwriting/${noteId}.json`);
	return text === undefined ? [] : ((JSON.parse(text) as { blockPlaces?: { pageId: string; from: number; out?: boolean }[] }).blockPlaces ?? []);
};

const NO_ID = "First paragraph.\n\nSecond paragraph.\n\nThird.\n";

async function settle(): Promise<void> {
	for (let i = 0; i < 4; i++) await vi.advanceTimersByTimeAsync(1000);
	await pastEveryTimer();
}

async function insertHeld(e: Pane): Promise<{ nv: { file: unknown }; id: string; page: PageData }> {
	const file = Object.assign(new TFile(), { path: shown.file.path, name: shown.file.path, basename: shown.file.path.slice(0, -3), extension: "md" });
	class NoteView extends MarkdownView {
		constructor() {
			super(undefined as never);
			(this as unknown as { editor: unknown }).editor = { cm: e.view };
			(this as unknown as { file: unknown }).file = file;
		}
		getMode(): "source" {
			return "source";
		}
	}
	const nv = new NoteView();
	const run = insertHandwritingBlock(p, nv);
	await pastEveryTimer();
	await run;
	await pastEveryTimer();
	const drawn = e.draw()[0];
	if (!drawn) throw new Error("no block is drawn after the insert");
	return { nv: nv as unknown as { file: unknown }, id: drawn.widget.pageId, page: (drawn.widget as unknown as { page: PageData }).page };
}

function switchNote(nv: { file: unknown }): void {
	nv.file = Object.assign(new TFile(), { path: "Other.md", name: "Other.md", basename: "Other", extension: "md" });
}

function closePane(nv: { file: unknown }): void {
	nv.file = null;
}

function lift(id: string, page: PageData, strokeId: string): PageData | null {
	return changeBlockStrokes(id, (list) => [...list, penStroke(strokeId)], liveBlockPage(id) ?? page, 24, undefined, A);
}

describe("a new block's stroke on the glass when the note in its pane switches, or the pane closes", () => {
	it.each([
		["a note switch, in a note with no page id", NO_ID, switchNote],
		["a note switch, in a note that holds a page id (control)", PLAIN, switchNote],
		["a pane close, in a note with no page id", NO_ID, closePane],
		["a pane close, in a note that holds a page id (control)", PLAIN, closePane],
	] as const)("%s: the stroke is saved in the block", async (_what, text, leave) => {
		note(text);
		const e = await pane(text.indexOf("Second"));
		const { nv, id, page } = await insertHeld(e);
		expect(isDraftBlock(id), "precondition: the block is new, not saved yet").toBe(true);
		expect(draftHeldBy(id, A), "precondition: the pen may write in the new block at the pen-down").toBe(true);
		leave(nv);
		const saved = lift(id, page, "on-the-glass");
		await settle();
		expect(saved, "the lift keeps the stroke in the block").not.toBeNull();
		expect(allStrokesOnDisk(), "the stroke reaches a block page on disk").toContain("on-the-glass");
	});

	it.each([
		["a note switch", NO_ID, switchNote],
		["a pane close", NO_ID, closePane],
	] as const)("control, %s: a stroke in a block already saved, in a note that had no page id, is saved", async (_what, text, leave) => {
		note(text);
		const e = await pane(text.indexOf("Second"));
		const { nv, id, page } = await insertHeld(e);
		expect(lift(id, page, "first"), "precondition: the first stroke").not.toBeNull();
		await settle();
		expect(isDraftBlock(id), "precondition: the block's first save landed").toBe(false);
		expect(strokesOnDisk(id), "precondition: the first stroke is on disk").toEqual(["first"]);
		leave(nv);
		expect(lift(id, page, "on-the-glass"), "the lift keeps the stroke in the block").not.toBeNull();
		await settle();
		expect(strokesOnDisk(id)).toEqual(["first", "on-the-glass"]);
	});

	it("a note switch after the first save was asked and before it landed: both strokes are saved", async () => {
		note(NO_ID);
		const e = await pane(NO_ID.indexOf("Second"));
		const { nv, id, page } = await insertHeld(e);
		expect(lift(id, page, "lifted"), "precondition: the first stroke").not.toBeNull();
		expect(isDraftBlock(id), "precondition: its first save has not landed").toBe(true);
		switchNote(nv);
		expect(lift(id, page, "on-the-glass"), "the lift keeps the stroke in the block").not.toBeNull();
		await settle();
		expect(allStrokesOnDisk()).toEqual(expect.arrayContaining(["lifted", "on-the-glass"]));
	});
});

describe("a new block's strokes at a hide, the app frozen after it (promises run, timers do not)", () => {
	const frozen = async (): Promise<void> => {
		for (let i = 0; i < 2000; i++) await Promise.resolve();
	};

	it("control: a stroke in a block already saved reaches disk with no timer", async () => {
		note(PLAIN);
		const e = await pane(PLAIN.indexOf("Second"));
		await e.insert();
		const id = await e.write();
		changeBlockStrokes(id, (list) => [...list, penStroke("second")], liveBlockPage(id), 24, undefined, A);
		p.flushOnHide();
		await frozen();
		expect(strokesOnDisk(id)).toEqual(["pen-in-block", "second"]);
	});

	it.each([
		["a note that holds a page id", PLAIN, false],
		["a note with no page id", NO_ID, false],
		["control, a note that holds a page id, its first save in the queue at the hide", PLAIN, true],
		["control, a note with no page id, its first save in the queue at the hide", NO_ID, true],
	] as const)("%s: the hide writes the new block's first stroke and its place with no timer", async (_what, text, queuedFirst) => {
		note(text);
		const e = await pane(text.indexOf("Second"));
		await e.insert();
		const drawn = e.draw()[0]!;
		const id = drawn.widget.pageId;
		const page = (drawn.widget as unknown as { page: PageData }).page;
		expect(isDraftBlock(id), "precondition: the block is new, not saved yet").toBe(true);
		changeBlockStrokes(id, (list) => [...list, penStroke("first")], page, 24, undefined, A);
		if (queuedFirst) await frozen();
		p.flushOnHide();
		await frozen();
		expect(allStrokesOnDisk(), "the hide wrote the first stroke").toContain("first");
		const noteId = noteIdOfBlock(id)!;
		expect(p.notePageId(A), "the note holds the block's note id").toBe(noteId);
		expect(placesIn(noteId).filter((at) => !at.out).map((at) => at.pageId), "the hide wrote the block's place").toContain(id);
	});
});

describe("a hide saves each new block on its own: no folder listing, no timer, no other block waited on", () => {
	const tick = async (): Promise<void> => {
		for (let i = 0; i < 3000; i++) await Promise.resolve();
	};
	const idInNoteText = (): string | null => /^handwriting-page-id: (.+)$/m.exec(r.texts.get(A) ?? "")?.[1]?.trim() ?? null;
	const cold = (id: string) => {
		const noteId = idInNoteText();
		const named = noteId === null ? [] : placesIn(noteId).filter((at) => at.pageId === id);
		return {
			strokes: strokesOnDisk(id),
			noteHoldsIt: noteId !== null && noteIdOfBlock(id) === noteId,
			shown: named.some((at) => !at.out) ? "place" : named.length > 0 ? "out" : "end",
		};
	};
	const holdEveryListing = (): (() => void) => {
		const list = p.app.vault.adapter.list.bind(p.app.vault.adapter);
		let answer = (): void => undefined;
		const held = new Promise<void>((resolve) => (answer = resolve));
		vi.spyOn(p.app.vault.adapter, "list").mockImplementation(async (...a: Parameters<typeof list>) => {
			await held;
			return list(...a);
		});
		return () => answer();
	};
	const holdMetadata = (): void => {
		const mc = p.app.metadataCache;
		const before = mc.getCache(A);
		const real = mc.getCache.bind(mc);
		const live = mc.getFileCache.bind(mc);
		let stale = true;
		vi.spyOn(mc, "getCache").mockImplementation((...a: unknown[]) => (stale ? before : real(a[0] as string)));
		vi.spyOn(mc, "getFileCache").mockImplementation((...a: unknown[]) => (stale ? before : live(a[0] as { path: string })));
		setTimeout(() => (stale = false), 10);
	};
	const pagesWith = (strokeId: string): string[] => livePages().filter((pid) => (strokesOnDisk(pid) ?? []).includes(strokeId));
	const picturesOf = (id: string): number => [...r.fake.files].filter(([path, text]) => path.endsWith(".svg") && text.includes(id)).length;
	const numberOf = (id: string): number => Number(id.slice(id.lastIndexOf(".block") + 6));
	const pinDraws = (): (() => void) => {
		let next = 0;
		const real = globalThis.crypto.getRandomValues.bind(globalThis.crypto) as (into: Uint32Array) => Uint32Array;
		vi.spyOn(globalThis.crypto, "getRandomValues").mockImplementation(((into: Uint32Array) => {
			if (into.length !== 1) return real(into);
			into[0] = ++next;
			return into;
		}) as never);
		return () => {
			next = 0;
		};
	};
	const takeNumber = async (id: string): Promise<{ path: string; bytes: string }> => {
		const bytes = r.fake.files.get(`.handwriting/${SHARED}.block1.json`)!.split(`${SHARED}.block1`).join(id);
		const path = `.handwriting/${id}.json`;
		r.fake.externalWrite(path, bytes);
		await settle();
		return { path, bytes };
	};
	async function secondBlock(e: Pane, known: string | readonly string[], word = "Third"): Promise<{ id: string; page: PageData }> {
		e.view.dispatch({ selection: { anchor: e.text().indexOf(word) } });
		await e.insert();
		const other = e.draw().find((d) => ![known].flat().includes(d.widget.pageId));
		if (!other) throw new Error("no second block is drawn");
		return { id: other.widget.pageId, page: (other.widget as unknown as { page: PageData }).page };
	}

	it.each([
		["a note with no page id", NO_ID, ["place", "end"]],
		["a note that holds a page id", PLAIN, ["place"]],
	] as const)("the ink folder's listing never answers, %s: the stroke and the note's id are on disk, and the block shows once", async (_what, text, where) => {
		note(text);
		const e = await pane(text.indexOf("Second"));
		const { id, page } = await insertHeld(e);
		const answer = holdEveryListing();
		expect(lift(id, page, "held-list")).not.toBeNull();
		p.flushOnHide();
		await tick();
		const { shown, ...found } = cold(id);
		expect(found).toEqual({ strokes: ["held-list"], noteHoldsIt: true });
		expect(where).toContain(shown);
		expect(pagesWith("held-list"), "one page holds the stroke").toEqual([id]);
		answer();
		await settle();
		expect(cold(id), "shown again, not frozen").toEqual({ strokes: ["held-list"], noteHoldsIt: true, shown: "place" });
		expect(pagesWith("held-list"), "its own try, still running at the hide, saves it nowhere else").toEqual([id]);
		expect(picturesOf(id), "its picture is written once").toBe(1);
	});

	it.each([
		["the ink folder's listing never answers", () => holdEveryListing()],
		["the metadata shows the old note for 10 ms", () => holdMetadata()],
	] as const)("two new blocks in a note with no page id, %s: each stroke is on disk in a block of its own, under the note's id", async (_what, hold) => {
		note(NO_ID);
		const e = await pane(NO_ID.indexOf("Second"));
		const a = await insertHeld(e);
		const b = await secondBlock(e, a.id);
		expect(noteIdOfBlock(a.id), "precondition: each is under an id of its own").not.toBe(noteIdOfBlock(b.id));
		const answer = hold();
		expect(lift(a.id, a.page, "A")).not.toBeNull();
		expect(lift(b.id, b.page, "B")).not.toBeNull();
		p.flushOnHide();
		await tick();
		const [inA, inB] = [pagesWith("A"), pagesWith("B")];
		expect([inA.length, inB.length], "one page holds each stroke").toEqual([1, 1]);
		expect(inA[0], "not the same page").not.toBe(inB[0]);
		expect([strokesOnDisk(inA[0]!), strokesOnDisk(inB[0]!)]).toEqual([["A"], ["B"]]);
		expect([cold(inA[0]!).noteHoldsIt, cold(inB[0]!).noteHoldsIt], "both under the note's id").toEqual([true, true]);
		expect(Math.min(numberOf(inA[0]!), numberOf(inB[0]!)), "both numbers are drawn at random, as a make's are").toBeGreaterThanOrEqual(BLOCK_NUMBER_LOW);
		answer?.();
		await settle();
		expect([pagesWith("A"), pagesWith("B")], "shown again, not frozen: no other page").toEqual([inA, inB]);
		expect([cold(inA[0]!).shown, cold(inB[0]!).shown]).toEqual(["place", "place"]);
		expect([picturesOf(inA[0]!), picturesOf(inB[0]!)], "each has its picture").toEqual([1, 1]);
	});

	it("control: a block already saved, the listing never answering, keeps its stroke", async () => {
		note(NO_ID);
		const e = await pane(NO_ID.indexOf("Second"));
		const { id, page } = await insertHeld(e);
		expect(lift(id, page, "prior")).not.toBeNull();
		await settle();
		holdEveryListing();
		expect(lift(id, page, "after")).not.toBeNull();
		p.flushOnHide();
		await tick();
		expect(strokesOnDisk(id)).toEqual(["prior", "after"]);
	});

	it("a first block whose listing waits on a timer holds back no other new block, and neither stroke waits for it", async () => {
		note(PLAIN);
		const e = await pane(PLAIN.indexOf("Second"));
		const a = await insertHeld(e);
		const b = await secondBlock(e, a.id);
		const list = p.app.vault.adapter.list.bind(p.app.vault.adapter);
		vi.spyOn(p.app.vault.adapter, "list").mockImplementationOnce(async (...args: Parameters<typeof list>) => {
			const listed = new Promise<void>((go) => setTimeout(go, 25));
			await listed;
			return list(...args);
		});
		expect(lift(a.id, a.page, "A")).not.toBeNull();
		await tick();
		expect(lift(b.id, b.page, "B")).not.toBeNull();
		p.flushOnHide();
		await tick();
		expect(cold(b.id), "the second block").toEqual({ strokes: ["B"], noteHoldsIt: true, shown: "place" });
		expect(cold(a.id), "the first block").toEqual({ strokes: ["A"], noteHoldsIt: true, shown: "place" });
	});

	it("a first block whose listing never answers holds back no other new block", async () => {
		note(PLAIN);
		const e = await pane(PLAIN.indexOf("Second"));
		const a = await insertHeld(e);
		const b = await secondBlock(e, a.id);
		const list = p.app.vault.adapter.list.bind(p.app.vault.adapter);
		vi.spyOn(p.app.vault.adapter, "list").mockImplementationOnce(async (...args: Parameters<typeof list>) => {
			await new Promise<void>(() => undefined);
			return list(...args);
		});
		expect(lift(a.id, a.page, "A")).not.toBeNull();
		await tick();
		expect(lift(b.id, b.page, "B")).not.toBeNull();
		p.flushOnHide();
		await tick();
		expect(cold(b.id), "the second block").toEqual({ strokes: ["B"], noteHoldsIt: true, shown: "place" });
		expect(cold(a.id), "the first block").toEqual({ strokes: ["A"], noteHoldsIt: true, shown: "place" });
	});

	it("the id write lands but the metadata shows the old note for 10 ms: the hide uses the id its own write gave", async () => {
		note(NO_ID);
		const e = await pane(NO_ID.indexOf("Second"));
		const { id, page } = await insertHeld(e);
		holdMetadata();
		expect(lift(id, page, "late-id")).not.toBeNull();
		p.flushOnHide();
		await tick();
		const { shown: where, ...found } = cold(id);
		expect(found).toEqual({ strokes: ["late-id"], noteHoldsIt: true });
		expect(["place", "end"]).toContain(where);
		expect(pagesWith("late-id"), "one page holds the stroke").toEqual([id]);
		await settle();
		expect(cold(id), "shown again, not frozen").toEqual({ strokes: ["late-id"], noteHoldsIt: true, shown: "place" });
		expect(pagesWith("late-id")).toEqual([id]);
		expect(picturesOf(id), "its picture is written once").toBe(1);
	});

	const noticesFromHere = (): string[] => {
		const said: string[] = [];
		(inlineInk as unknown as { host: { notify: (message: string) => void } }).host.notify = (message) => void said.push(message);
		return said;
	};
	const TAGS = `---\ntags: x\n---\n${NO_ID}`;

	it.each([
		["the note had no frontmatter", NO_ID],
		["control, the note had other frontmatter", TAGS],
	] as const)("the id line is on disk and the metadata is still old when the hide comes, %s: the hide uses the id already written", async (_what, text) => {
		note(text);
		const e = await pane(text.indexOf("Second"));
		const { id, page } = await insertHeld(e);
		holdMetadata();
		expect(lift(id, page, "first")).not.toBeNull();
		await tick();
		expect(idInNoteText(), "precondition: the id line landed before the hide").toBe(noteIdOfBlock(id));
		const written = r.texts.get(A);
		expect(pagesWith("first"), "precondition: the stroke is in no file before the hide").toEqual([]);
		p.flushOnHide();
		await tick();
		expect(pagesWith("first"), "on disk with no timer").toEqual([id]);
		await settle();
		expect(r.texts.get(A), "one id line, written once").toBe(written);
		expect(cold(id), "shown again, not frozen").toEqual({ strokes: ["first"], noteHoldsIt: true, shown: "place" });
		expect(pagesWith("first")).toEqual([id]);
	});

	it.each([
		["then a hide", true],
		["with no hide", false],
	] as const)("a second new block drawn in after the first one's id line is on disk, the metadata still old, %s: both strokes are saved under that id, with one id write", async (_what, hide) => {
		note(NO_ID);
		const e = await pane(NO_ID.indexOf("Second"));
		const a = await insertHeld(e);
		const b = await secondBlock(e, a.id);
		holdMetadata();
		expect(lift(a.id, a.page, "A")).not.toBeNull();
		await tick();
		expect(idInNoteText(), "precondition: the first block's id line landed").toBe(noteIdOfBlock(a.id));
		const written = r.texts.get(A);
		expect(lift(b.id, b.page, "B")).not.toBeNull();
		if (hide) {
			p.flushOnHide();
			await tick();
			expect([pagesWith("A").length, pagesWith("B").length], "on disk with no timer").toEqual([1, 1]);
		}
		await settle();
		const [inA, inB] = [pagesWith("A"), pagesWith("B")];
		expect([inA.length, inB.length], "one page holds each stroke").toEqual([1, 1]);
		expect([cold(inA[0]!), cold(inB[0]!)]).toEqual([
			{ strokes: ["A"], noteHoldsIt: true, shown: "place" },
			{ strokes: ["B"], noteHoldsIt: true, shown: "place" },
		]);
		expect(r.texts.get(A), "one id line, written once").toBe(written);
	});

	it.each([
		["after the id line is on disk", true],
		["in the same turn as the stroke", false],
	] as const)("the metadata is still old and the hide comes %s: no notice says the frontmatter cannot be read, and the block's place is saved once the metadata comes", async (_what, landed) => {
		note(NO_ID);
		const e = await pane(NO_ID.indexOf("Second"));
		const { id, page } = await insertHeld(e);
		const said = noticesFromHere();
		holdMetadata();
		expect(lift(id, page, "quiet")).not.toBeNull();
		if (landed) await tick();
		p.flushOnHide();
		await tick();
		expect(pagesWith("quiet")).toEqual([id]);
		expect(said, "while the metadata is old").toEqual([]);
		await settle();
		expect(cold(id)).toEqual({ strokes: ["quiet"], noteHoldsIt: true, shown: "place" });
		expect(said, "after it").toEqual([]);
	});

	it("ink on the note itself writes the id line, then a new block is drawn in, the metadata still old, then a hide: both strokes are on disk under that id", async () => {
		note(NO_ID);
		const e = await pane(NO_ID.indexOf("Second"));
		const { id, page } = await insertHeld(e);
		await inlineInk.ensureLoaded(A);
		const said = noticesFromHere();
		holdMetadata();
		inlineInk.commitGesture(A, [penStroke("on-the-note")]);
		await tick();
		const noteId = idInNoteText();
		expect(noteId, "precondition: the note's own ink wrote its id").not.toBeNull();
		expect(noteId).not.toBe(noteIdOfBlock(id));
		expect(lift(id, page, "in-the-block")).not.toBeNull();
		p.flushOnHide();
		await tick();
		expect(strokesOnDisk(noteId!), "the note's ink").toEqual(["on-the-note"]);
		const inBlock = pagesWith("in-the-block");
		expect(inBlock, "the block's stroke, on one page").toHaveLength(1);
		expect(noteIdOfBlock(inBlock[0]!)).toBe(noteId);
		await settle();
		expect(cold(inBlock[0]!)).toEqual({ strokes: ["in-the-block"], noteHoldsIt: true, shown: "place" });
		expect(strokesOnDisk(noteId!)).toEqual(["on-the-note"]);
		expect(said).toEqual([]);
	});

	it("a new block writes the id line, then ink is drawn on the note itself, the metadata still old, then a hide: the block's stroke, its place and the note's ink are all on disk", async () => {
		note(NO_ID);
		const e = await pane(NO_ID.indexOf("Second"));
		const { id, page } = await insertHeld(e);
		await inlineInk.ensureLoaded(A);
		const said = noticesFromHere();
		holdMetadata();
		expect(lift(id, page, "in-the-block")).not.toBeNull();
		await tick();
		const noteId = noteIdOfBlock(id)!;
		expect(idInNoteText(), "precondition: the block wrote the id line").toBe(noteId);
		inlineInk.commitGesture(A, [penStroke("on-the-note")]);
		await tick();
		p.flushOnHide();
		await tick();
		expect(strokesOnDisk(noteId), "the note's ink, with no timer").toEqual(["on-the-note"]);
		expect(cold(id)).toEqual({ strokes: ["in-the-block"], noteHoldsIt: true, shown: "place" });
		await settle();
		expect(strokesOnDisk(noteId), "shown again, not frozen").toEqual(["on-the-note"]);
		expect(cold(id)).toEqual({ strokes: ["in-the-block"], noteHoldsIt: true, shown: "place" });
		expect(said).toEqual([]);
	});

	it("the id write fails while the hide waits on it: the hide asks for the id line itself, and the stroke is on disk", async () => {
		note(NO_ID);
		const e = await pane(NO_ID.indexOf("Second"));
		const { id, page } = await insertHeld(e);
		let fail = (): void => undefined;
		vi.spyOn(p.app.vault, "process").mockImplementationOnce(() => new Promise((_resolve, reject) => (fail = () => reject(new Error("the note is held")))));
		expect(lift(id, page, "after-a-failure")).not.toBeNull();
		await tick();
		p.flushOnHide();
		await tick();
		expect(pagesWith("after-a-failure"), "precondition: the write is still out").toEqual([]);
		fail();
		await tick();
		expect(pagesWith("after-a-failure")).toEqual([id]);
		expect(idInNoteText()).toBe(noteIdOfBlock(id));
	});

	it("control: a note whose frontmatter Obsidian cannot read is refused still, by the try and by the hide, and nothing is written in it", async () => {
		const broken = `---\ntags: [x\n---\n${NO_ID}`;
		note(broken);
		const e = await pane(broken.indexOf("Second"));
		const a = await insertHeld(e);
		const b = await secondBlock(e, a.id);
		const unread = { sections: [{ type: "yaml" }, { type: "paragraph" }] };
		vi.spyOn(p.app.metadataCache, "getCache").mockImplementation(() => unread);
		vi.spyOn(p.app.metadataCache, "getFileCache").mockImplementation(() => unread);
		expect(lift(a.id, a.page, "A")).not.toBeNull();
		expect(lift(b.id, b.page, "B")).not.toBeNull();
		await tick();
		p.flushOnHide();
		await tick();
		await settle();
		expect(r.texts.get(A), "the note is as it was").toBe(broken);
		expect([pagesWith("A"), pagesWith("B")], "no page names a note id the note does not hold").toEqual([[], []]);
		expect([isDraftBlock(a.id), isDraftBlock(b.id)], "both strokes are kept for the next try").toEqual([true, true]);
	});

	it("the last send of a hide throws: one console line says so, and the stroke is on disk", async () => {
		note(PLAIN);
		const e = await pane(PLAIN.indexOf("Second"));
		const { id, page } = await insertHeld(e);
		const settleInk = inlineInk.settle.bind(inlineInk);
		let asks = 0;
		vi.spyOn(inlineInk, "settle").mockImplementation((...a: Parameters<typeof settleInk>) => (++asks === 1 ? settleInk(...a) : Promise.reject(new Error("no dispatch"))));
		expect(lift(id, page, "sent")).not.toBeNull();
		p.flushOnHide();
		await tick();
		expect(pagesWith("sent")).toEqual([id]);
		const lines = vi.mocked(console.error).mock.calls.map((c) => String(c[0]));
		expect(lines.filter((line) => line.includes("place was not sent at hide"))).toHaveLength(1);
	});

	it("the id ledger does not show the note's new id during the hide: the stroke and the place are still on disk", async () => {
		note(NO_ID);
		const e = await pane(NO_ID.indexOf("Second"));
		const { id, page } = await insertHeld(e);
		const lookup = p.notePageId.bind(p);
		const lag = vi.spyOn(p, "notePageId").mockImplementation((...a: unknown[]) => (a[0] === A ? null : lookup(a[0] as string)));
		expect(lift(id, page, "delayed-index")).not.toBeNull();
		p.flushOnHide();
		await tick();
		lag.mockRestore();
		await tick();
		expect(cold(id)).toEqual({ strokes: ["delayed-index"], noteHoldsIt: true, shown: "place" });
	});

	it.each([
		["control: ", false],
		["the ink folder's listing never answers, ", true],
	] as const)("%sanother block took the new block's number before its first save: at the hide that block's bytes stay and the stroke goes under a free number", async (_what, listingHeld) => {
		note(PLAIN);
		const e = await pane(PLAIN.indexOf("Second"));
		const drawAgain = pinDraws();
		const first = await insertHeld(e);
		const last = await secondBlock(e, first.id, "First");
		const next = numberOf(last.id) + 1;
		const binnedCopy = r.fake.files.get(`.handwriting/${SHARED}.block1.json`)!.split(`${SHARED}.block1`).join(`${SHARED}.block${next}`);
		r.fake.externalWrite(`.handwriting/trash/${SHARED}.block${next}.json`, binnedCopy);
		const a = await secondBlock(e, [first.id, last.id]);
		expect(numberOf(a.id), "precondition: the insert steps over the copy in the trash").toBe(next + 1);
		const seeds = [...r.blocks.entries()];
		const { path: taken, bytes } = await takeNumber(a.id);
		if (listingHeld) holdEveryListing();
		drawAgain();
		const at = e.blocks().find((x) => x.id === a.id)!.from;
		expect(lift(a.id, a.page, "B")).not.toBeNull();
		p.flushOnHide();
		await tick();
		const target = e.blocks().find((x) => x.from === at)!.id;
		expect(target, "the stroke went under a number nothing holds").toBe(`${SHARED}.block${next + 2}`);
		expect(r.fake.files.get(taken), "the block that took the number keeps its bytes").toBe(bytes);
		for (const [path, was] of seeds) expect(r.fake.files.get(path)).toBe(was);
		expect(cold(target)).toEqual({ strokes: ["B"], noteHoldsIt: true, shown: "place" });
	});
});

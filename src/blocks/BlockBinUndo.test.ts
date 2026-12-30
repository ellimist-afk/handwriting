import { EditorState, type TransactionSpec } from "@codemirror/state";
import { EditorView, type ViewUpdate } from "@codemirror/view";
import { history } from "@codemirror/commands";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { invertInkOp, type InkOp } from "../inline/InkHistory";
import type { InkOverlayPlugin } from "../inline/InkOverlay";
import { deleteBlockSelection } from "../inline/InkOverlayBlockLasso";
import { parsePage } from "../model/PageData";
import { BlockInkWidget, blockEmbedExtension, type BlockEmbedHost } from "./BlockEmbedExtension";
import * as Hits from "./BlockHits";
import { applyBlockInkOp, blockStep, changeBlockStrokes, liveBlockPage, setBlockSaves } from "./BlockInkSession";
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

function penStroke(id: string, x = 40): InkStroke {
	const points = [{ x, y: 20, pressure: 0.5, t: 0 }, { x: x + 50, y: 30, pressure: 0.5, t: 8 }];
	return { id, color: "#000", width: 2, tool: "pen", points, bbox: computeBBox(points, 4), createdAt: 1 } as InkStroke;
}

type Measure = { read: () => unknown; write?: (v: unknown) => void };
type Reader = { update(u: ViewUpdate): void; destroy(): void };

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
	const noteAt = (path: string) => (r.texts.has(path) ? Object.assign(new TFile(), { path, name: path.slice(path.lastIndexOf("/") + 1), basename: path.slice(path.lastIndexOf("/") + 1, -3), extension: "md", parent: null }) : null);
	const svgAt = (path: string) => (path.endsWith(".svg") && r.fake.files.has(path) ? Object.assign(new TFile(), { path, name: path.slice(path.lastIndexOf("/") + 1), basename: path.slice(0, -4), extension: "svg" }) : null);
	const fileAt = (path: string) => noteAt(path) ?? svgAt(path);
	p.app.vault.getFileByPath = fileAt;
	p.app.vault.getAbstractFileByPath = (path: string) => fileAt(path);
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
	tearDownRig();
});

function note(text: string): void {
	r.texts.set(shown.file.path, text);
	p.buildPageIdIndex();
}

async function pane(caret = 0) {
	const measures: Measure[] = [];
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
	let live: { widget: BlockInkWidget; wrap: FakeEl; bin: FakeEl | undefined }[] = [];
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
	const draw = () => {
		for (const d of live) {
			d.widget.destroy(d.wrap as unknown as HTMLElement);
			d.wrap.isConnected = false;
		}
		live = [];
		for (const source of view.state.facet(EditorView.decorations)) {
			const set = typeof source === "function" ? source(cm) : source;
			set.between(0, view.state.doc.length, (_from, _to, d) => {
				const widget = (d as { widget?: unknown }).widget;
				if (!(widget instanceof BlockInkWidget)) return;
				const wrap = widget.toDOM(cm) as unknown as FakeEl;
				wrap.clientWidth = 640;
				live.push({ widget, wrap, bin: wrap.children.find((c) => c.tag === "button" && c.className.split(" ").includes("handwriting-block-bin")) });
			});
		}
		for (const m of measures.splice(0)) m.write!(m.read());
		return live;
	};
	unload.push(() => {
		for (const d of live) d.widget.destroy(d.wrap as unknown as HTMLElement);
	});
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
		const run = insertHandwritingBlock(p, new NoteView());
		await pastEveryTimer();
		await run;
		await pastEveryTimer();
	};
	return { view, cm, blocks, draw, insert };
}

type Pane = Awaited<ReturnType<typeof pane>>;

const inkTrash = (): string[] => [...r.fake.files.keys()].filter((k) => k.startsWith(".handwriting/trash/"));
const livePages = (): string[] =>
	[...r.fake.files.keys()].filter((k) => /^\.handwriting\/[^/]*\.block[0-9]+\.json$/.test(k)).map((k) => k.slice(".handwriting/".length, -5)).sort();
const pictureOf = (pageId: string, notePath = A): string => `${notePath.slice(0, -3)}${pageId.slice(pageId.lastIndexOf(".block"))}.svg`;
const strokesOnDisk = (pageId: string): string[] | null => {
	const text = r.fake.files.get(`.handwriting/${pageId}.json`);
	return text === undefined ? null : parsePage(text, pageId).data.strokes.map((s) => s.id);
};

async function settleAll(e: Pane): Promise<void> {
	await pastEveryTimer();
	for (const b of e.blocks()) await p.store.flushPage(b.id);
	await p.store.flushPage(SHARED);
	await pastEveryTimer();
}

async function savedBlock(): Promise<{ e: Pane; id: string; steps: InkOp[] }> {
	note(PLAIN);
	const e = await pane(PLAIN.indexOf("Second"));
	await e.insert();
	e.draw();
	const id = e.blocks()[0]!.id;
	const steps: InkOp[] = [];
	for (const [i, sid] of ["one", "two", "three"].entries()) {
		const stroke = penStroke(sid, 40 + i * 120);
		const page = liveBlockPage(id) ?? Hits.blockAt(e.cm, 100, 10)?.pen?.page();
		expect(changeBlockStrokes(id, (list) => [...list, stroke], page, 24, undefined, A), `precondition: stroke ${sid} is drawn`).not.toBeNull();
		steps.push(blockStep({ type: "add", path: id, pageId: id, strokes: [stroke] }, A));
		await settleAll(e);
	}
	expect(strokesOnDisk(id), "precondition: the block is saved with its three strokes").toEqual(["one", "two", "three"]);
	return { e, id, steps };
}

async function removeByBin(e: Pane): Promise<void> {
	const d = e.draw()[0]!;
	const rect = d.bin!.getBoundingClientRect();
	Hits.blockLockAt(e.cm, rect.left + 16, rect.top + 16)!.lock!.press();
	await pastEveryTimer();
	const modal = ui.opened[ui.opened.length - 1]!;
	modal.contentEl.all("button").find((b) => b.text === "Remove")!.onClick!();
	await pastEveryTimer();
	await p.store.flushPage(SHARED);
	await pastEveryTimer();
}

function removed(id: string, bytes: string): string {
	expect(r.fake.files.has(`.handwriting/${id}.json`), "precondition: no live page after the Remove").toBe(false);
	const inTrash = inkTrash().filter((k) => k.slice(k.lastIndexOf("/") + 1).startsWith(`${id}-`));
	expect(inTrash, "precondition: the page is in the ink trash once").toHaveLength(1);
	expect(r.fake.files.get(inTrash[0]!), "precondition: the trash copy is the page as at the Remove").toBe(bytes);
	expect(r.fake.files.has(pictureOf(id)), "precondition: the picture went to the trash").toBe(false);
	return inTrash[0]!;
}

async function twoTimerTurns(id: string): Promise<void> {
	await pastEveryTimer();
	await p.store.flushPage(id);
	await pastEveryTimer();
}

function stillRemoved(id: string, trashPath: string, bytes: string, why: string): void {
	expect(r.fake.files.get(`.handwriting/${id}.json`), `${why}: no page of the removed block is written again`).toBeUndefined();
	expect(livePages(), `${why}: no live page of it under any name`).not.toContain(id);
	expect(r.fake.files.has(pictureOf(id)), `${why}: no picture of it is written again`).toBe(false);
	expect(inkTrash().filter((k) => k.slice(k.lastIndexOf("/") + 1).startsWith(`${id}-`)), `${why}: the trash copy is the only copy`).toEqual([trashPath]);
	expect(r.fake.files.get(trashPath), `${why}: the trash copy is byte-same`).toBe(bytes);
}

async function listedAtNextStart(): Promise<string[]> {
	const fresh = blockEmbedHost(p);
	expect(fresh.places, "precondition: the host lists places").toBeDefined();
	fresh.places!.read(A);
	await pastEveryTimer();
	await pastEveryTimer();
	const read = fresh.places!.read(A);
	return [...(read?.places.map((x) => x.pageId) ?? []), ...(read?.unplaced ?? [])];
}

function lassoOn(e: Pane, id: string, ids: string[]): { o: InkOverlayPlugin; steps: InkOp[] } {
	const hit = Hits.blockAt(e.cm, 100, 10);
	expect(hit?.pageId, "precondition: the pen route finds the block").toBe(id);
	const steps: InkOp[] = [];
	const selection = {
		revision: 1,
		strokeIds: ids,
		get isEmpty() {
			return this.strokeIds.length === 0;
		},
		clear() {
			this.strokeIds = [];
		},
		prune() {},
		selectExactly(next: string[]) {
			this.strokeIds = next;
		},
	};
	const place = { pageId: id, hit: hit!, offset: { x: 0, y: 0 }, corner: { left: 0, top: 0 } };
	const o = {
		selection,
		blockContact: null,
		blockSelectionTag: { ...place, revision: 1, unwatch: () => {} },
		penBlock: place,
		filePath: () => A,
		redrawSelectionUI: () => {},
		refreshStrip: () => {},
		dispatchInk: (op: InkOp) => void steps.push(op),
		camera: { snapshot: { zoom: 1 }, screenToWorld: (x: number, y: number) => ({ x, y }) },
		cssScale: 1,
		view: e.cm,
	};
	return { o: o as unknown as InkOverlayPlugin, steps };
}

describe("after the bin's Remove of a saved block, nothing in the session writes its page again", () => {
	it("Undo of the block's last stroke after the Remove: the block stays removed, its page is not written again, and Undo changes nothing in it", async () => {
		const { e, id, steps } = await savedBlock();
		const bytes = r.fake.files.get(`.handwriting/${id}.json`)!;
		await removeByBin(e);
		const trashPath = removed(id, bytes);
		const before = liveBlockPage(id)?.strokes.map((s) => s.id);
		const undone = applyBlockInkOp(invertInkOp(steps[2]!));
		await twoTimerTurns(id);
		stillRemoved(id, trashPath, bytes, "after Undo");
		expect(liveBlockPage(id)?.strokes.map((s) => s.id), "Undo changes nothing in the removed block").toEqual(before);
		expect(undone, "the key stops at the block's step, as for a block the bin took out before its first save").toBe(true);
		for (const step of [steps[1]!, steps[0]!]) applyBlockInkOp(invertInkOp(step));
		await twoTimerTurns(id);
		stillRemoved(id, trashPath, bytes, "after every Undo");
		expect(e.blocks(), "the block stays gone").toEqual([]);
	});

	it("Redo of a stroke undone before the Remove: its page is not written again", async () => {
		const { e, id, steps } = await savedBlock();
		expect(applyBlockInkOp(invertInkOp(steps[2]!)), "precondition: Undo before the Remove is a step").toBe(true);
		await settleAll(e);
		expect(strokesOnDisk(id), "precondition: the Undo saved").toEqual(["one", "two"]);
		const bytes = r.fake.files.get(`.handwriting/${id}.json`)!;
		await removeByBin(e);
		const trashPath = removed(id, bytes);
		const before = liveBlockPage(id)?.strokes.map((s) => s.id);
		const redone = applyBlockInkOp(steps[2]!);
		await twoTimerTurns(id);
		stillRemoved(id, trashPath, bytes, "after Redo");
		expect(liveBlockPage(id)?.strokes.map((s) => s.id), "Redo changes nothing in the removed block").toEqual(before);
		expect(redone, "the key stops at the block's step").toBe(true);
	});

	it("a lasso Delete with a selection in the block still up when the bin is pressed: its page is not written again", async () => {
		const { e, id } = await savedBlock();
		const { o, steps } = lassoOn(e, id, ["two"]);
		const bytes = r.fake.files.get(`.handwriting/${id}.json`)!;
		await removeByBin(e);
		const trashPath = removed(id, bytes);
		deleteBlockSelection(o);
		await twoTimerTurns(id);
		stillRemoved(id, trashPath, bytes, "after the lasso Delete");
		expect(liveBlockPage(id)?.strokes.map((s) => s.id), "the Delete changes nothing in the removed block").toEqual(["one", "two", "three"]);
		expect(steps, "and makes no history step").toEqual([]);
	});

	it("a Remove whose picture cannot be moved to the trash, its page already in the ink trash: Undo writes no page again", async () => {
		const { e, id, steps } = await savedBlock();
		const bytes = r.fake.files.get(`.handwriting/${id}.json`)!;
		p.app.fileManager.trashFile = async () => {
			throw new Error("the picture is held by another program");
		};
		await removeByBin(e);
		const inTrash = inkTrash().filter((k) => k.slice(k.lastIndexOf("/") + 1).startsWith(`${id}-`));
		expect(inTrash.map((k) => r.fake.files.get(k)), "precondition: the page is in the ink trash once, as at the Remove").toEqual([bytes]);
		expect(strokesOnDisk(id), "precondition: no live page after the Remove").toBeNull();
		applyBlockInkOp(invertInkOp(steps[2]!));
		await twoTimerTurns(id);
		expect(strokesOnDisk(id), "no page of the removed block is written again").toBeNull();
		expect(r.fake.files.get(inTrash[0]!), "the trash copy is byte-same").toBe(bytes);
	});

	it("a cold reopen after Undo and Redo: the next start lists no block for it", async () => {
		const { e, id, steps } = await savedBlock();
		const bytes = r.fake.files.get(`.handwriting/${id}.json`)!;
		await removeByBin(e);
		const trashPath = removed(id, bytes);
		applyBlockInkOp(invertInkOp(steps[2]!));
		await twoTimerTurns(id);
		applyBlockInkOp(steps[2]!);
		applyBlockInkOp(invertInkOp(steps[2]!));
		await twoTimerTurns(id);
		expect(await listedAtNextStart(), "the next start lists no block for it").not.toContain(id);
		stillRemoved(id, trashPath, bytes, "at the reopen");
	});

	it("a save asked while the Remove is still out, its page already in the ink trash: the save is not made, and the trash copy is the page as at the Remove", async () => {
		const { e, id } = await savedBlock();
		const bytes = r.fake.files.get(`.handwriting/${id}.json`)!;
		const realRemove = p.store.remove.bind(p.store);
		let release: (() => void) | undefined;
		const remove = vi.spyOn(p.store, "remove").mockImplementation(async (...args: unknown[]) => {
			const gone = await realRemove(args[0] as string);
			await new Promise<void>((resolve) => (release = resolve));
			return gone;
		});
		let trashPath: string | undefined;
		try {
			const d = e.draw()[0]!;
			const rect = d.bin!.getBoundingClientRect();
			Hits.blockLockAt(e.cm, rect.left + 16, rect.top + 16)!.lock!.press();
			await pastEveryTimer();
			ui.opened[ui.opened.length - 1]!.contentEl.all("button").find((b) => b.text === "Remove")!.onClick!();
			await pastEveryTimer();
			expect(release, "precondition: the Remove is out").toBeDefined();
			expect(strokesOnDisk(id), "precondition: the page left the ink folder").toBeNull();
			trashPath = inkTrash().find((k) => k.slice(k.lastIndexOf("/") + 1).startsWith(`${id}-`));
			expect(trashPath, "precondition: the page is in the ink trash").toBeDefined();
			changeBlockStrokes(id, (list) => [...list, penStroke("late", 500)], liveBlockPage(id), 24, undefined, A);
			await twoTimerTurns(id);
			release!();
			await pastEveryTimer();
			await p.store.flushPage(SHARED);
			await twoTimerTurns(id);
		} finally {
			remove.mockRestore();
		}
		stillRemoved(id, trashPath!, bytes, "after the Remove");
	});

	it("control: a save asked while the Remove is still out, and the page then cannot go: the save is made after all, and the block keeps its ink", async () => {
		const { e, id } = await savedBlock();
		let release: (() => void) | undefined;
		const remove = vi.spyOn(p.store, "remove").mockImplementation(async () => {
			await new Promise<void>((resolve) => (release = resolve));
			return false;
		});
		try {
			const d = e.draw()[0]!;
			const rect = d.bin!.getBoundingClientRect();
			Hits.blockLockAt(e.cm, rect.left + 16, rect.top + 16)!.lock!.press();
			await pastEveryTimer();
			ui.opened[ui.opened.length - 1]!.contentEl.all("button").find((b) => b.text === "Remove")!.onClick!();
			await pastEveryTimer();
			expect(release, "precondition: the Remove is out, at the store").toBeDefined();
			changeBlockStrokes(id, (list) => [...list, penStroke("late", 500)], liveBlockPage(id), 24, undefined, A);
			await pastEveryTimer();
			release!();
			await settleAll(e);
		} finally {
			remove.mockRestore();
		}
		await twoTimerTurns(id);
		expect(strokesOnDisk(id), "the page stays, with the stroke made while the Remove was out").toEqual(["one", "two", "three", "late"]);
	});

	it("a removed block the user puts back with its embed line: its page comes back from the ink trash, and a stroke and an Undo in it are saved again", async () => {
		const { e, id, steps } = await savedBlock();
		const bytes = r.fake.files.get(`.handwriting/${id}.json`)!;
		await removeByBin(e);
		removed(id, bytes);
		applyBlockInkOp(invertInkOp(steps[2]!));
		await twoTimerTurns(id);
		expect(strokesOnDisk(id), "precondition: still removed").toBeNull();
		e.view.dispatch({ changes: { from: e.view.state.doc.length, insert: `![[${pictureOf(id)}]]\n` }, userEvent: "input.paste" });
		await twoTimerTurns(id);
		await twoTimerTurns(id);
		expect(strokesOnDisk(id), "precondition: the page is back in the ink folder, as at the Remove").toEqual(["one", "two", "three"]);
		const back = (await p.store.load(id))!.data;
		expect(changeBlockStrokes(id, (list) => [...list, penStroke("after", 500)], back, 24, undefined, A), "the pen writes in it").not.toBeNull();
		await twoTimerTurns(id);
		expect(strokesOnDisk(id), "the stroke is saved").toEqual(["one", "two", "three", "after"]);
		const step = blockStep({ type: "add", path: id, pageId: id, strokes: [penStroke("after", 500)] }, A);
		expect(applyBlockInkOp(invertInkOp(step)), "Undo is a step of the block").toBe(true);
		await twoTimerTurns(id);
		expect(strokesOnDisk(id), "the Undo is saved").toEqual(["one", "two", "three"]);
	});

	it("control: Undo in a block that was not removed saves as before, and the next start lists the block", async () => {
		const { e, id, steps } = await savedBlock();
		expect(applyBlockInkOp(invertInkOp(steps[2]!)), "Undo is a step of the block").toBe(true);
		await twoTimerTurns(id);
		await settleAll(e);
		expect(strokesOnDisk(id), "the Undo is saved").toEqual(["one", "two"]);
		expect(applyBlockInkOp(steps[2]!), "Redo is a step of the block").toBe(true);
		await settleAll(e);
		expect(strokesOnDisk(id), "the Redo is saved").toEqual(["one", "two", "three"]);
		expect(await listedAtNextStart(), "the next start lists the block").toContain(id);
	});

	it("control: a Remove whose page cannot go to the ink trash keeps the block, and Undo in it saves as before", async () => {
		const { e, id, steps } = await savedBlock();
		const remove = vi.spyOn(p.store, "remove").mockResolvedValue(false);
		try {
			await removeByBin(e);
		} finally {
			remove.mockRestore();
		}
		expect(strokesOnDisk(id), "precondition: the page stays").toEqual(["one", "two", "three"]);
		expect(applyBlockInkOp(invertInkOp(steps[2]!)), "Undo is a step of the block").toBe(true);
		await twoTimerTurns(id);
		await settleAll(e);
		expect(strokesOnDisk(id), "the Undo is saved").toEqual(["one", "two"]);
	});
});

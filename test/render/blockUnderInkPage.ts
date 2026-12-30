import { history, redo, undo } from "@codemirror/commands";
import { EditorState, StateEffect, StateField, type Text as Doc } from "@codemirror/state";
import { Decoration, EditorView, WidgetType, type DecorationSet } from "@codemirror/view";
import { MarkdownView, Modal, Platform, TFile, editorInfoField, editorLivePreviewField } from "obsidian";
import { blockEmbedExtension, placeDraft } from "../../src/blocks/BlockEmbedExtension";
import { withNoteFontZoom } from "../../src/blocks/BlockFontZoom";
import { blockAt } from "../../src/blocks/BlockHits";
import { liveBlockPage, setBlockSaves } from "../../src/blocks/BlockInkSession";
import { insertHandwritingBlock, measureBlockSize, registerBlockMenu } from "../../src/blocks/BlockInsert";
import { BLOCK_INSERT_SEEN_KEY } from "../../src/blocks/BlockInsertAsk";
import { newBlockPage } from "../../src/blocks/BlockMake";
import { registerPlacedBlockPictures } from "../../src/blocks/BlockPlaceRead";
import { BlockSvgWriter } from "../../src/blocks/BlockSvgWriter";
import { blockEmbedHost, blockSvgHost, writeBlockPicturesOnSaves, type AskedBlockSaves } from "../../src/blocks/BlockSvgWiring";
import { setInkColorHex } from "../../src/ink/InkColor";
import type { InkStroke } from "../../src/ink/Stroke";
import { setAutoAttach } from "../../src/inline/AutoAttach";
import { attachEmbedInkOnceReady, initEmbedInkFontRef, initEmbedInkRefresh } from "../../src/inline/EmbedInk";
import { armPrintSwap, initEmbedInkPrintPaper } from "../../src/inline/EmbedInkPrint";
import { inkOverlayExtension, inlineInk, instances, setInlineLassoMode, setInlineTool, setScrollExpansionEnabled } from "../../src/inline/InkOverlay";
import { setPenInk } from "../../src/inline/PenInk";
import { noteToVisual } from "../../src/inline/ZoomScale";
import HandwritingPlugin from "../../src/main";
import { PageIdIndex } from "../../src/model/PageIdIndex";
import { parseMarkdownPage } from "../../src/model/MarkdownPage";
import { FakeAdapter } from "../../src/persistence/FakeAdapter";
import { PageStore } from "../../src/persistence/PageStore";
import { installObsidianDom } from "../../test/render/obsidianDom";

Object.assign(Platform, { isMobile: false, isDesktop: true, isIosApp: false, isDesktopApp: true, isMobileApp: false, isPhone: false, isWin: true });
installObsidianDom();
Object.defineProperty(HTMLElement.prototype, "win", { configurable: true, get: () => window });
Object.assign(window, { activeWindow: window, activeDocument: document });

const PATH = "Note.md";
const errors: string[] = [];
window.addEventListener("error", (e) => {
	if (!String(e.message).includes("ResizeObserver loop")) errors.push(String(e.message));
});
window.addEventListener("unhandledrejection", (e) => void errors.push(String(e.reason)));
const logged = console.error;
console.error = (...said: unknown[]): void => {
	errors.push(said.map(String).join(" "));
	logged(...said);
};
const frame = (): Promise<void> => new Promise((r) => requestAnimationFrame(() => r()));
const settle = async (n = 24): Promise<void> => {
	for (let i = 0; i < n; i++) await frame();
};
const round = (v: number): number => Math.round(v * 100) / 100;

class Properties extends WidgetType {
	eq(): boolean {
		return true;
	}
	toDOM(): HTMLElement {
		const el = document.createElement("div");
		el.style.height = "15px";
		return el;
	}
}
const hidden = (doc: Doc): DecorationSet => (doc.lines > 3 && doc.line(1).text === "---" && doc.line(3).text === "---" ? Decoration.set(Decoration.replace({ widget: new Properties(), block: true }).range(0, doc.line(3).to)) : Decoration.none);
const properties = StateField.define<DecorationSet>({ create: (s) => hidden(s.doc), update: (v, tr) => (tr.docChanged ? hidden(tr.state.doc) : v), provide: (f) => EditorView.decorations.from(f) });

class Dots extends WidgetType {
	toDOM(): HTMLElement {
		const el = document.createElement("span");
		el.textContent = "...";
		return el;
	}
}
const setFold = StateEffect.define<{ from: number; to: number } | null>();
const folded = StateField.define<DecorationSet>({
	create: () => Decoration.none,
	update: (v, tr) => tr.effects.reduce((now, e) => (!e.is(setFold) ? now : e.value ? Decoration.set(Decoration.replace({ widget: new Dots() }).range(e.value.from, e.value.to)) : Decoration.none), v.map(tr.changes)),
	provide: (f) => EditorView.decorations.from(f),
});

export interface Mount {
	files: Record<string, string>;
	auto: boolean;
	infinite?: boolean;
	panes?: number;
	font?: number;
	height?: number;
}
type Span = { top: number; foot: number };
export interface Look {
	ink: Span | null;
	groups: (Span & { id: string; n: number; from: number; follows: boolean })[];
	strokes: ({ id: string } & Span)[];
	blocks: (Span & { id: string; ink: number })[];
	lines: { n: number; text: string; top: number }[];
	caret: number;
	corner: { x: number; y: number };
	pane: Span;
	errors: string[];
}

const disk = Object.assign(new FakeAdapter(), {
	list: async (folder: string) => ({ files: [...disk.files.keys()].filter((k) => k.startsWith(folder + "/") && !k.slice(folder.length + 1).includes("/")), folders: [...disk.dirs].filter((k) => k.startsWith(folder + "/")) }),
});
const vaultEvents = new Map<string, ((file: unknown) => void)[]>(), menus: ((menu: unknown, editor: unknown, info: unknown) => void)[] = [];
const known = new Map<string, TFile>();
function fileAt(path: string): TFile | null {
	if (!disk.files.has(path)) return null;
	const name = path.slice(path.lastIndexOf("/") + 1), dot = name.lastIndexOf(".");
	if (!known.has(path)) known.set(path, Object.assign(new TFile(), { path, name, basename: name.slice(0, dot), extension: name.slice(dot + 1), parent: null }));
	return known.get(path)!;
}
const tell = (name: string, path: string): void => vaultEvents.get(name)?.forEach((run) => run(fileAt(path)));
const read = (path: string): string => disk.files.get(path) ?? "";
function cacheOf(path: string): object {
	const lines = read(path).split("\n"), pageId = parseMarkdownPage(read(path)).pageId;
	const sections = lines.flatMap((text, i) => (text.trim() === "" || (lines[0] === "---" && i < 3) ? [] : [{ type: "paragraph", position: { start: { line: i }, end: { line: i } } }]));
	return { ...(lines[0] === "---" ? { frontmatter: pageId ? { "handwriting-page-id": pageId } : {} } : {}), sections: [...(lines[0] === "---" ? [{ type: "yaml", position: { start: { line: 0 }, end: { line: 2 } } }] : []), ...sections] };
}
const vault = {
	adapter: disk,
	getFileByPath: fileAt,
	getAbstractFileByPath: fileAt,
	getMarkdownFiles: () => [...disk.files.keys()].filter((p) => p.endsWith(".md")).map((p) => fileAt(p)!),
	getResourcePath: (f: TFile) => `data:image/svg+xml,${encodeURIComponent(read(f.path))}`,
	getConfig: () => undefined,
	cachedRead: async (f: TFile) => read(f.path),
	read: async (f: TFile) => read(f.path),
	create: async (path: string, text: string) => {
		disk.externalWrite(path, text);
		tell("create", path);
		return fileAt(path);
	},
	modify: async (f: TFile, text: string) => {
		disk.externalWrite(f.path, text);
		tell("modify", f.path);
	},
	process: async (f: TFile, change: (text: string) => string) => {
		disk.externalWrite(f.path, change(read(f.path)));
		return read(f.path);
	},
	on: (name: string, run: (file: unknown) => void) => {
		vaultEvents.set(name, [...(vaultEvents.get(name) ?? []), run]);
		return {};
	},
	offref: () => {},
};
const app = {
	vault,
	metadataCache: {
		getCache: cacheOf, getFileCache: (f: TFile) => cacheOf(f.path), resolvedLinks: {}, on: () => ({}), offref: () => {},
		getFirstLinkpathDest: (path: string) => (path.endsWith(".svg") ? fileAt(path) : null), fileToLinktext: (f: TFile) => f.path,
	},
	workspace: { on: (name: string, run: (menu: unknown, editor: unknown, info: unknown) => void) => (name === "editor-menu" && menus.push(run), {}), offref: () => {}, getActiveFile: () => fileAt(PATH), iterateAllLeaves: () => {}, getLeavesOfType: () => [] },
	fileManager: { trashFile: async (f: TFile) => void disk.files.delete(f.path), renameFile: async () => {} },
	commands: { executeCommandById: () => false },
	loadLocalStorage: (key: string) => (key === BLOCK_INSERT_SEEN_KEY ? true : null),
	saveLocalStorage: () => {},
};
const store = new PageStore(app as never);
type Post = (el: HTMLElement, ctx: unknown) => unknown;
let draws: Post | null = null;
const plugin = Object.assign(Object.create(HandwritingPlugin.prototype) as HandwritingPlugin, {
	app, store, settings: { paperStyle: "lined", cameras: {}, pageOwners: {}, extendCanvasWhileScrolling: false }, manifest: { version: "0" }, pageIdWatchReady: true, pageIds: new PageIdIndex(),
	pdfStore: { settle: async () => true, parkedInk: () => false }, saveData: async () => {}, flushSettings: async () => {}, persistOwners: () => {},
	ambiguousIds: new Map(), declaimTimers: new Map(), declaimedPaths: new Set(), resolvingDuplicates: new Set(),
	register: () => {}, registerEvent: () => {}, registerMarkdownPostProcessor: (run: Post) => (draws = run),
} as object) as HandwritingPlugin & { buildPageIdIndex(): void };

interface Pane {
	view: EditorView;
	el: HTMLElement;
	note: MarkdownView;
}
let panes: Pane[] = [];
let shown: Mount;
let pointer = 40;
let rendered: HTMLElement | null = null;
const overlayOf = (p: Pane) => [...instances].find((o) => o.view === p.view)!;

function openPane(extension: ReturnType<typeof blockEmbedExtension>): Pane {
	const leaf = document.body.appendChild(document.createElement("div"));
	leaf.className = "workspace-leaf-content";
	leaf.setAttribute("data-type", "markdown");
	const content = leaf.appendChild(document.createElement("div"));
	content.className = "view-content";
	const el = content.appendChild(document.createElement("div"));
	el.className = "markdown-source-view cm-s-obsidian mod-cm6 is-live-preview";
	el.style.cssText = `position:relative;width:1160px;height:${shown.height ?? 700}px;overflow:hidden;--page-font-size:${shown.font ?? 10}px`;
	const file = fileAt(PATH)!, editor: { cm?: EditorView } = {};
	const view = new EditorView({
		parent: el,
		state: EditorState.create({
			doc: read(PATH),
			extensions: [
				history(), EditorView.lineWrapping,
				(editorInfoField as unknown as { init(f: () => unknown): never }).init(() => ({ app, file, editor })),
				editorLivePreviewField as never, properties, folded, inkOverlayExtension(), extension,
				EditorView.theme({ "&": { width: "100%", height: "100%" }, ".cm-scroller": { overflowY: "auto", overflowX: "hidden", fontFamily: "Arial, sans-serif" }, ".cm-content": { fontSize: "var(--page-font-size)", lineHeight: "1.5" }, ".cm-line": { padding: "0" } }),
			],
		}),
	});
	const sizer = document.createElement("div");
	sizer.className = "cm-sizer";
	const container = sizer.appendChild(document.createElement("div"));
	container.className = "cm-contentContainer";
	view.contentDOM.parentElement!.insertBefore(sizer, view.contentDOM);
	container.appendChild(view.contentDOM);
	editor.cm = view;
	const note = Object.assign(new (MarkdownView as unknown as new () => MarkdownView)(), { editor, file, getMode: () => "source" });
	return { view, el, note: note as MarkdownView };
}

async function mount(o: Mount): Promise<Look> {
	shown = o;
	for (const [path, text] of Object.entries(o.files)) disk.externalWrite(path, text);
	disk.dirs.add(".handwriting");
	plugin.buildPageIdIndex();
	setPenInk(true);
	setInlineTool("pen");
	setInlineLassoMode(false);
	setScrollExpansionEnabled(o.infinite === true);
	setAutoAttach(o.auto);
	setInkColorHex("pen", "#b80012");
	const asked: AskedBlockSaves = new Map(), pictures = new BlockSvgWriter(blockSvgHost(plugin, asked));
	writeBlockPicturesOnSaves(store, pictures, asked);
	plugin.blockPictures = pictures;
	setBlockSaves(pictures.savesFor);
	inlineInk.attachHost({
		readPageId: (path) => plugin.notePageId(path),
		claimId: (path, proposed) => plugin.claimNotePageId(path, proposed),
		loadSidecar: (id) => store.load(id),
		scheduleSidecar: (id, page) => store.schedule(id, page),
		scheduleSidecarNow: (id, page) => store.saveNow(id, page),
		notify: () => {},
	});
	initEmbedInkRefresh((path) => inlineInk.strokes(path));
	initEmbedInkFontRef((path) => inlineInk.fontRefPx(path));
	initEmbedInkPrintPaper(() => ({ includeName: true, pageSize: "Letter", landscape: false, margin: "0", downscalePercent: 100 }));
	armPrintSwap(window);
	const extension = blockEmbedExtension(withNoteFontZoom(blockEmbedHost(plugin)));
	registerPlacedBlockPictures(plugin);
	registerBlockMenu(plugin);
	panes = Array.from({ length: o.panes ?? 1 }, () => openPane(extension));
	for (let i = 0; i < 90 && !(inlineInk.isLoaded(PATH) && panes.every((p) => overlayOf(p)?.lineAnchorState?.sig)); i++) await frame();
	await settle(40);
	return look();
}

function look(at = 0): Look {
	const p = panes[at]!, { view } = p, overlay = overlayOf(p), px = view.scaleY * overlay.fontZoom;
	const box = (b: { y: number; height: number }): Span => ({ top: round(b.y * px), foot: round((b.y + b.height) * px) });
	const span = (list: Span[]): Span | null => (list.length ? { top: Math.min(...list.map((s) => s.top)), foot: Math.max(...list.map((s) => s.foot)) } : null);
	const strokes = inlineInk.strokes(PATH).map((s) => {
		const b = overlay.lineAnchors.shownOne(s)!.bbox, ys = s.points.map((q) => q.y), pad = Math.min(...ys) - s.bbox.y;
		return { id: s.id, ...box({ y: b.y + pad, height: b.height - pad - (s.bbox.y + s.bbox.height - Math.max(...ys)) }) };
	});
	const groups = inlineInk.attachments(PATH).map((a) => {
		const t = a as unknown as { id: string; strokeIds?: string[]; target?: { from: number } };
		return { id: t.id, n: t.strokeIds?.length ?? 0, from: t.target?.from ?? -1, follows: overlay.lineAnchors.follow.followsText(t.id), ...(span(strokes.filter((s) => t.strokeIds?.includes(s.id))) ?? { top: 0, foot: 0 }) };
	});
	const blocks = Array.from(view.contentDOM.querySelectorAll<HTMLElement>(".handwriting-block")).map((el) => {
		const r = el.getBoundingClientRect(), top = r.top - view.documentTop;
		const id = blockAt(view, r.left + r.width / 2, r.top + 2)?.pageId ?? "";
		return { id, ink: liveBlockPage(id)?.strokes.length ?? 0, top: round(top), foot: round(top + r.height) };
	});
	const lines: Look["lines"] = [];
	for (let n = 1; n <= view.state.doc.lines; n++) {
		const line = view.state.doc.line(n), c = view.coordsAtPos(line.from, 1);
		if (c) lines.push({ n, text: line.text.slice(0, 24), top: round(c.top - view.documentTop) });
	}
	const s = view.scrollDOM, r = s.getBoundingClientRect(), top = r.top - view.documentTop;
	return { pane: { top: round(top), foot: round(top + (s.clientHeight * r.height) / s.offsetHeight) }, corner: { x: view.contentDOM.getBoundingClientRect().left, y: view.documentTop }, ink: span(strokes), groups, strokes, blocks, lines, caret: view.state.doc.lineAt(view.state.selection.main.head).number, errors: errors.slice() };
}

function screenOf(at: number, x: number, y: number): number[] {
	const overlay = overlayOf(panes[at]!), edge = overlay.container!.getBoundingClientRect(), k = overlay.cssScale, s = overlay.camera.worldToScreen(x, y);
	return [edge.left + overlay.inkInputPanX() + noteToVisual(s.x, k), edge.top + overlay.inkInputPanY() + noteToVisual(s.y, k)];
}

async function pen(points: number[][], at = 0): Promise<void> {
	const id = ++pointer, { view } = panes[at]!;
	const send = (type: string, p: number[], buttons: number): void => {
		(document.elementFromPoint(p[0]!, p[1]!) ?? view.contentDOM).dispatchEvent(
			new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: "pen", pointerId: id, isPrimary: true, clientX: p[0], clientY: p[1], buttons, pressure: buttons ? 0.5 : 0 })
		);
	};
	send("pointermove", points[0]!, 0);
	send("pointerdown", points[0]!, 1);
	for (const p of points.slice(1)) {
		send("pointermove", p, 1);
		await frame();
	}
	send("pointerup", points[points.length - 1]!, 0);
	await settle(2);
}

const wait = async (ms: number): Promise<void> => {
	for (const until = performance.now() + ms; performance.now() < until; ) await frame();
};
const from = (at: number, n: number): number => panes[at]!.view.state.doc.line(n).from;
const caretAt = (n: number, at = 0): void => panes[at]!.view.dispatch({ selection: { anchor: from(at, n) } });

const api = {
	mount,
	look,
	async write(strokes: number[][][], rest = 2300): Promise<Look> {
		for (const s of strokes) await pen(s.map(([x, y]) => screenOf(0, x!, y!)));
		await wait(rest);
		await settle();
		return look();
	},
	async writeInBlock(i: number, points: number[][], colour = "#0050c8", at = 0): Promise<Look> {
		setInkColorHex("pen", colour);
		const { view } = panes[at]!, r = view.contentDOM.querySelectorAll(".handwriting-block")[i]!.getBoundingClientRect(), left = view.contentDOM.getBoundingClientRect().left;
		await pen(points.map(([x, y]) => [left + x!, r.top + y!]), at);
		setInkColorHex("pen", "#b80012");
		await settle(40);
		return look(at);
	},
	async insert(n: number, by: "command" | "menu" = "command", at = 0): Promise<Look> {
		caretAt(n, at);
		const { note } = panes[at]!;
		if (by === "command") await insertHandwritingBlock(plugin, note);
		else {
			let run: (() => void) | null = null;
			const item = { setTitle: () => item, setIcon: () => item, setSection: () => item, onClick: (f: () => void) => ((run = f), item) };
			for (const offer of menus) offer({ addItem: (add: (i: typeof item) => void) => add(item) }, note.editor, note);
			(run as (() => void) | null)?.();
			await settle();
		}
		await settle(40);
		return look(at);
	},
	async insertFrom(n: number, down: number | null, at = 0): Promise<{ pages: number[][]; focus: boolean; look: Look }> {
		const { view, note } = panes[at]!, pages = (): number[] => panes.map((p) => round(p.view.scrollDOM.scrollTop));
		caretAt(n, at);
		if (down !== null) view.scrollDOM.scrollTop = down;
		await settle();
		const seen = [pages()], focused = document.activeElement;
		await insertHandwritingBlock(plugin, note);
		seen.push(pages());
		for (let i = 0; i < 40; i++) {
			await frame();
			seen.push(pages());
		}
		return { pages: seen, focus: document.activeElement === focused, look: look(at) };
	},
	async zoom(k: number): Promise<number> {
		const o = overlayOf(panes[0]!);
		for (let i = 0; i < 6 && Math.abs(o.getNoteViewportState().zoom - k) > 1e-6; i++) {
			o.zoomNoteBy(k / o.getNoteViewportState().zoom);
			for (let f = 0; f < 60 && (f < 24 || o.getNoteViewportState().busy); f++) await frame();
		}
		return o.getNoteViewportState().zoom;
	},
	async fold(n?: number, to?: number): Promise<Look> {
		const { view } = panes[0]!, { doc } = view.state;
		view.dispatch({ effects: setFold.of(n && to ? { from: doc.line(n).to, to: doc.line(to).to } : null) });
		await settle(40);
		return look();
	},
	async room(r: { width?: number; font?: number }, frames = 70, n?: number): Promise<Look> {
		const { el, note } = panes[0]!;
		if (r.width) el.style.width = `${r.width}px`;
		if (r.font) el.style.setProperty("--page-font-size", `${r.font}px`);
		for (let i = 0; i < frames; i++) await frame();
		if (n) {
			caretAt(n);
			await insertHandwritingBlock(plugin, note);
			await settle(70);
		}
		return look();
	},
	async place(n: number, rows: number, name = "block900001"): Promise<Look> {
		const { view } = panes[0]!, pageId = `${plugin.notePageId(PATH)}.${name}`, page = newBlockPage(pageId, measureBlockSize(view, inlineInk.fontRefPx(PATH)));
		page.blockBox!.height = measureBlockSize(view, inlineInk.fontRefPx(PATH)).rowPx * rows;
		view.dispatch({ effects: placeDraft.of({ pageId, from: from(0, n), page, draft: true }) });
		await settle(40);
		return look();
	},
	async type(n: number, text: string): Promise<Look> {
		caretAt(n);
		panes[0]!.view.dispatch({ changes: { from: from(0, n), insert: text }, selection: { anchor: from(0, n) + text.length }, userEvent: "input.type" });
		await settle(40);
		return look();
	},
	async undo(at = 0): Promise<Look> {
		undo(panes[at]!.view);
		await settle(40);
		return look(at);
	},
	async redo(at = 0): Promise<Look> {
		redo(panes[at]!.view);
		await settle(40);
		return look(at);
	},
	async bin(i: number): Promise<Look> {
		panes[0]!.view.contentDOM.querySelectorAll<HTMLElement>(".handwriting-block-bin")[i]!.click();
		for (let k = 0; k < 60 && !(Modal as unknown as { open: unknown }).open; k++) await frame();
		(Modal as unknown as { open: { contentEl: HTMLElement } | null }).open?.contentEl.querySelector<HTMLButtonElement>("button.mod-warning")?.click();
		await settle(60);
		return look();
	},
	kept: () => ({ ties: JSON.stringify(inlineInk.attachments(PATH)), strokes: JSON.stringify(inlineInk.strokes(PATH).map((s: InkStroke) => ({ ...s, lineAnchor: undefined }))) }),
	async files(): Promise<Record<string, string>> {
		inlineInk.save(PATH);
		await wait(1500);
		for (const p of panes) disk.files.set(PATH, p.view.state.doc.toString());
		return Object.fromEntries([...disk.files].filter(([path]) => !path.includes("/trash/")));
	},
	async wait(ms: number): Promise<Look> {
		await wait(ms);
		return look();
	},
	async read(kind: "reading" | "print", width = 1084): Promise<{ corner: { x: number; y: number }; pictures: Span[]; words: { text: string; top: number }[]; errors: string[] }> {
		for (const p of panes) (p.el.closest(".workspace-leaf-content") as HTMLElement).style.display = "none";
		rendered?.remove();
		const host = (rendered = document.body.appendChild(document.createElement("div")));
		host.className = kind === "print" ? "print" : "markdown-reading-view";
		const view = host.createDiv({ cls: "markdown-preview-view markdown-rendered" });
		view.style.cssText = `width:${width}px;padding:0 32px;font:10px/15px Arial,sans-serif;position:relative`;
		const text = read(PATH), lines = text.split("\n"), into = kind === "print" ? view : view.createDiv({ cls: "markdown-preview-sizer markdown-preview-section" });
		const flat = lines.flatMap((line, i) => (line.trim() === "" || (lines[0] === "---" && i < 3) ? [] : [{ type: "paragraph", lineStart: i, lineEnd: i, el: into.createDiv() }]));
		for (const s of flat) Object.assign(s.el.createEl("p", { text: lines[s.lineStart] }).style, { margin: "10px 0" });
		const info = (s: (typeof flat)[0]) => ({ text, lineStart: s.lineStart, lineEnd: s.lineEnd });
		const strokes = () => inlineInk.strokes(PATH);
		if (kind === "print") {
			await draws?.(view, { sourcePath: PATH, containerEl: view, getSectionInfo: () => null });
			attachEmbedInkOnceReady(view, view, PATH, strokes, undefined, false, { section: () => null, cached: () => ({ sections: flat, text }) });
		} else for (const s of flat) {
			await draws?.(s.el, { sourcePath: PATH, containerEl: into, getSectionInfo: () => info(s) });
			attachEmbedInkOnceReady(s.el, view, PATH, strokes, undefined, false, { section: () => info(s), cached: () => null });
		}
		await Promise.all([...view.querySelectorAll("img")].map((i) => i.decode().catch(() => {})));
		await settle(60);
		if (kind === "print") {
			window.dispatchEvent(new Event("beforeprint"));
			await settle(6);
		}
		const { top, left } = view.getBoundingClientRect();
		return {
			corner: { x: left + 32, y: top },
			pictures: [...view.querySelectorAll(".handwriting-block-picture")].map((el) => el.getBoundingClientRect()).map((r) => ({ top: round(r.top - top), foot: round(r.bottom - top) })),
			words: flat.map((s) => ({ text: lines[s.lineStart]!.slice(0, 24), top: round(s.el.querySelector("p")!.getBoundingClientRect().top - top) })),
			errors: errors.slice(),
		};
	},
};
export const inner = { plugin, disk, known };
export type BlockUnderInkApi = typeof api;
(window as unknown as { underInk: BlockUnderInkApi }).underInk = api;

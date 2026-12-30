import { EditorState, StateField, type Text as Doc } from "@codemirror/state";
import { Decoration, EditorView, WidgetType, type DecorationSet } from "@codemirror/view";
import { TFile, editorInfoField, editorLivePreviewField } from "obsidian";
import { blockLayout } from "../../src/blocks/BlockEmbed";
import { blockEmbedExtension, linesSeen } from "../../src/blocks/BlockEmbedExtension";
import { withNoteFontZoom } from "../../src/blocks/BlockFontZoom";
import { newBlockPage } from "../../src/blocks/BlockMake";
import { registerPlacedBlockPictures } from "../../src/blocks/BlockPlaceRead";
import { BlockSvgWriter, blockPictureFrame } from "../../src/blocks/BlockSvgWriter";
import { blockEmbedHost, blockSvgHost, type AskedBlockSaves } from "../../src/blocks/BlockSvgWiring";
import { computeBBox, type InkStroke } from "../../src/ink/Stroke";
import { inkToSvgSliced } from "../../src/ink/SvgExport";
import { attachEmbedInkOnceReady, initEmbedInkFontRef, initEmbedInkRefresh } from "../../src/inline/EmbedInk";
import { armPrintSwap, initEmbedInkPrintPaper } from "../../src/inline/EmbedInkPrint";
import { targetAt } from "../../src/inline/InkAttachments";
import { inkOverlayExtension, inlineInk, instances, setScrollExpansionEnabled } from "../../src/inline/InkOverlay";
import { aboveOf, lineKey, newAboveRun } from "../../src/inline/LineAnchor";
import HandwritingPlugin from "../../src/main";
import { parseMarkdownPage } from "../../src/model/MarkdownPage";
import { emptyPage, parsePage, serializePage, type PageData } from "../../src/model/PageData";
import { PageIdIndex } from "../../src/model/PageIdIndex";
import { FakeAdapter } from "../../src/persistence/FakeAdapter";
import { PageStore } from "../../src/persistence/PageStore";
import { installObsidianDom } from "./obsidianDom";

installObsidianDom();
Object.defineProperty(HTMLElement.prototype, "win", { configurable: true, get(this: HTMLElement) { return this.ownerDocument.defaultView; } });
Object.assign(window, { activeWindow: window, activeDocument: document });

const PATH = "Note.md", ID = "0b1c2d3e-4f50-4617-8293-a4b5c6d7e8f9", TOP = 3;
const errors: string[] = [];
window.addEventListener("error", (e) => {
	if (!String(e.message).includes("ResizeObserver loop")) errors.push(String(e.message));
});
window.addEventListener("unhandledrejection", (e) => void errors.push(String(e.reason)));
const frame = (): Promise<void> => new Promise((r) => window.requestAnimationFrame(() => r()));
const settle = async (n: number): Promise<void> => {
	for (let i = 0; i < n; i++) await frame();
};

export interface Block {
	box: { width: number; height: number; madeWidth?: number; strip?: number };
	ink?: number;
	held?: number;
	down?: number;
}
export interface Note {
	words: string;
	rows?: number;
	cut?: number;
	blocks: Block[];
	gone?: number;
	red: { block: number } | { under: number } | "below";
	width: number;
	column: number;
	font: number;
	ref: number;
	last?: boolean;
	beside?: boolean;
	mark?: boolean;
	more?: { by: number[]; own?: boolean; under?: boolean; kind?: number };
	classes?: string;
}
export interface Mount {
	note: Note;
	pane?: number;
	font: number;
	readable?: boolean;
	infinite?: boolean;
	apart?: boolean;
	unseen?: boolean;
	line?: number;
	phone?: boolean;
	css?: string;
}
export type Kind = "reading" | "print" | "embed" | "card" | "hover";
export interface Seen {
	view: { x: number; y: number; width: number; height: number };
	words: [top: number, foot: number][];
	blocks: [top: number, foot: number][];
	zoom: number;
	font: number;
	errors: string[];
}

class Hidden extends WidgetType {
	toDOM(): HTMLElement {
		const el = createDiv();
		el.setCssStyles({ height: "0" });
		return el;
	}
}
const hide = (doc: Doc): DecorationSet => (doc.line(1).text === "---" ? Decoration.set(Decoration.replace({ widget: new Hidden(), block: true }).range(0, doc.line(TOP).to)) : Decoration.none);
const HEADING = "font-size:1.5em;line-height:1.5";
const headings = StateField.define<DecorationSet>({
	create: (s) => Decoration.set(Array.from({ length: s.doc.lines }, (_, k) => s.doc.line(k + 1)).filter((l) => l.text.startsWith("# ")).map((l) => Decoration.line({ attributes: { style: HEADING } }).range(l.from))),
	update: (v, tr) => v.map(tr.changes), provide: (f) => EditorView.decorations.from(f),
});
const properties = StateField.define<DecorationSet>({ create: (s) => hide(s.doc), update: (v, tr) => (tr.docChanged ? hide(tr.state.doc) : v), provide: (f) => EditorView.decorations.from(f) });

const disk = new FakeAdapter(), known = new Map<string, TFile>();
function fileAt(path: string): TFile | null {
	if (!disk.files.has(path)) return null;
	const name = path.slice(path.lastIndexOf("/") + 1), dot = name.lastIndexOf(".");
	if (!known.has(path)) known.set(path, Object.assign(new TFile(), { path, name, basename: name.slice(0, dot), extension: name.slice(dot + 1), parent: null }));
	return known.get(path)!;
}
const read = (path: string): string => disk.files.get(path) ?? "";
const kindOf = (text: string): "heading" | "list" | "paragraph" => (text.startsWith("# ") ? "heading" : text.startsWith("- ") ? "list" : "paragraph");
const sections = (path: string): { type: string; lineStart: number; lineEnd: number }[] =>
	read(path).split("\n").flatMap((text, i) => (text === "" || (i < TOP && path === PATH) ? [] : [{ type: kindOf(text), lineStart: i, lineEnd: i }]));
let shown: Mount;
const cacheOf = (path: string): object => ({
	frontmatter: path === PATH ? { "handwriting-page-id": parseMarkdownPage(read(path)).pageId, ...(shown.note.classes ? { cssclasses: [shown.note.classes] } : {}) } : undefined,
	sections: [...(path === PATH ? [{ type: "yaml", position: { start: { line: 0 }, end: { line: TOP - 1 } } }] : []), ...sections(path).map((s) => ({ type: s.type, position: { start: { line: s.lineStart }, end: { line: s.lineEnd } } }))],
});
const heard: [string, () => void][] = [];
const vault = {
	adapter: disk, getFileByPath: fileAt, getAbstractFileByPath: fileAt, getMarkdownFiles: () => [fileAt(PATH)!], getConfig: (key: string) => (key === "readableLineLength" ? shown.readable === true : undefined),
	getResourcePath: (f: TFile) => `data:image/svg+xml,${encodeURIComponent(read(f.path))}`, cachedRead: async (f: TFile) => read(f.path), read: async (f: TFile) => read(f.path),
	process: async (f: TFile) => read(f.path), modify: async (f: TFile, text: string) => void disk.externalWrite(f.path, text), on: () => ({}), offref: () => {},
};
const app = {
	vault,
	metadataCache: { getCache: cacheOf, getFileCache: (f: TFile) => cacheOf(f.path), resolvedLinks: {}, on: () => ({}), offref: () => {}, getFirstLinkpathDest: () => null, fileToLinktext: (f: TFile) => f.path },
	workspace: { on: (name: string, tell: () => void) => void heard.push([name, tell]), offref: () => {}, getActiveFile: () => fileAt(PATH), iterateAllLeaves: () => {}, getLeavesOfType: () => [] },
	fileManager: { trashFile: async () => {}, renameFile: async () => {} }, commands: { executeCommandById: () => false }, loadLocalStorage: () => null, saveLocalStorage: () => {},
};
const store = new PageStore(app);
let draws: ((el: HTMLElement, ctx: unknown) => unknown) | null = null;
const plugin = Object.assign(Object.create(HandwritingPlugin.prototype), {
	app, store, settings: { paperStyle: "blank", cameras: {}, pageOwners: {}, extendCanvasWhileScrolling: false }, manifest: { version: "0" }, pageIdWatchReady: true, pageIds: new PageIdIndex(),
	pdfStore: { settle: async () => true, parkedInk: () => false }, saveData: async () => {}, flushSettings: async () => {}, persistOwners: () => {},
	ambiguousIds: new Map(), declaimTimers: new Map(), declaimedPaths: new Set(), resolvingDuplicates: new Set(),
	register: () => {}, registerEvent: () => {}, registerMarkdownPostProcessor: (run: typeof draws) => (draws = run),
} as object) as HandwritingPlugin & { buildPageIdIndex(): void };

function level(id: string, color: string, x: number, y: number, to = x + 58.5): InkStroke {
	const points = Array.from({ length: 40 }, (_, i) => ({ x: x + (i * (to - x)) / 39, y, pressure: 0.5, t: i * 8 }));
	return { id, tool: "pen", color, width: 3, points, bbox: computeBBox(points, 3), createdAt: 0, pressureProfile: "exp7", pressureSensitivity: "on", gen: 1 };
}

function rowsOf(words: string, width: number, font: number): number {
	const el = document.body.createDiv({ text: words });
	el.style.cssText = `position:absolute;width:${width}px;overflow-wrap:anywhere;font:${font}px/1.5 'Segoe UI',Arial`;
	const rows = Math.round(el.getBoundingClientRect().height / (font * 1.5));
	el.remove();
	return rows;
}

function lettersDown(size: number): number {
	const el = document.body.createDiv({ text: "The" }), range = document.createRange();
	el.style.cssText = `position:absolute;font:${size}px/1.5 'Segoe UI',Arial`;
	range.selectNodeContents(el);
	const down = range.getBoundingClientRect().top - el.getBoundingClientRect().top;
	el.remove();
	return down;
}

function cutTo({ words, column, font, cut }: Note): string {
	if (!cut) return words;
	const el = document.body.createDiv(), long = (text: string): number => {
		el.setText(text);
		return el.getBoundingClientRect().width;
	};
	el.style.cssText = `position:absolute;white-space:pre;font:${font}px/1.5 'Segoe UI',Arial`;
	const text = Array.from(words, (_, k) => words.slice(0, k + 1)).filter((t) => t === t.trim() && long(t) <= cut * column).pop()!;
	el.remove();
	return text;
}

async function write(n: Note): Promise<void> {
	const lines = ["---", `handwriting-page-id: ${ID}`, "---", "The first line of the note.", "", n.words, "", "", "", "", "The words under the block.", "", "The last words of the note."], text = lines.join("\n");
	const ROW = 1.5 * n.ref, column = (n.column * n.ref) / n.font, words = 2 * ROW, rows = n.rows ?? (n.words.startsWith("#") ? 1.5 : rowsOf(n.words, n.column, n.font)), first = words + rows * ROW, at = lines.slice(0, 5).join("\n").length + 1, down = (lettersDown(n.font * (n.words.startsWith("#") ? 1.5 : 1)) * n.ref) / n.font, late = n.last ? n.words.lastIndexOf(" ") + 1 : 0;
	const laid = n.blocks.map((b) => blockLayout({ ...b.box, height: b.box.height - 0.02 }, column, ROW, 1, { room: column, infinite: true })!);
	const top = first + n.blocks.reduce((h, b, k) => h + (b.down ? 0 : (b.held ?? laid[k]!.rows) * ROW), 0) + (n.gone ?? 0) * ROW;
	for (const path of [...disk.files.keys()]) if (path.includes(".block")) disk.files.delete(path);
	let y = 0;
	const ids = n.blocks.map((_, k) => `${ID}.block10000${k + 1}`);
	for (const [k, b] of n.blocks.entries()) {
		const page = { ...newBlockPage(ids[k]!, { width: b.box.width, rowPx: ROW }), blockBox: b.box, strokes: b.ink === undefined ? [] : [level(`blue${k}`, "#0000ff", 280, b.ink)], unknownTop: { blockPlaced: true } } as PageData;
		disk.externalWrite(`.handwriting/${ids[k]}.json`, serializePage(page));
		const svg = await inkToSvgSliced(page.strokes, { pageId: ids[k]!, stamp: "1:2:3" }, async () => true, 4, () => 0, blockPictureFrame(page)!);
		disk.externalWrite(`Note.block10000${k + 1}.svg`, svg!);
		if (n.red !== "below" && "block" in n.red && n.red.block === k) y = first + laid.slice(0, k).reduce((h, l) => h + l.rows * ROW, 0) + b.ink! * laid[k]!.cam.zoom;
	}
	const line = n.red === "below" ? 11 : 7, own = top + (line - 7) * ROW + (n.red === "below" ? n.blocks.reduce((h, b, k) => h + (b.down ? laid[k]!.rows * ROW : 0), 0) : 0);
	if (n.red === "below") y = own + ROW / 2;
	else if ("under" in n.red) y = own + n.red.under;
	const above = aboveOf(newAboveRun(), line, (k) => lineKey(lines[k - 1]!)), drawn = [level("red", "#ff0000", n.beside ? 470 : 30, y), ...(n.mark ? [level("green", "#00b400", 150, own + 6)] : []), ...(n.more?.by ?? []).map((by, k, all) => (k === all.length - 1 ? level("green", "#00b400", 100, y + by) : level(`more${k}`, "#000000", 100, y + by)))];
	const { data: back } = parsePage(serializePage({ ...emptyPage(ID), strokes: drawn }), ID);
	const strokes = drawn.map((s, k) => {
		const by = n.more ? Math.floor((back.strokes[k]!.bbox.y - first) / ROW) : 0, on = line + by, kind = n.more?.kind && s.id === "green" ? n.more.kind * ROW : 0;
		return { ...s, lineAnchor: { line: on, top: own + by * ROW + kind, y: back.strokes[k]!.bbox.y, key: lineKey(lines[on - 1]!), width: n.width, fontPx: n.font, above: by ? aboveOf(newAboveRun(), on, (q) => lineKey(lines[q - 1]!)) : above } };
	});
	const together = n.more && !n.more.own && !n.more.under, attachments = (together ? drawn.slice(0, 1) : drawn).map((s) => ({ v: 1, id: `att-${s.id}`, strokeIds: together ? drawn.map((d) => d.id) : [s.id], target: targetAt(text, at + late, at + n.words.length, late ? "range" : "paragraph"), ref: { x: 0, y: words + (late ? rows - 1 : 0) * ROW + down }, layout: { width: n.width, font: n.font }, probe: { id: s.id, x: s.points[0]!.x, y: s.points[0]!.y }, ...(n.more?.under && s.id !== "red" ? { target: targetAt(text, text.indexOf(lines[10]!), text.indexOf(lines[10]!) + lines[10]!.length, "paragraph"), ref: { x: 0, y: first + 4 * ROW + down } } : {}) }));
	const blockPlaces = ids.map((pageId, k) => ({ pageId, from: at + n.words.length + 1 + (n.blocks[k]!.down ?? 0) }));
	const page = { ...emptyPage(ID), surface: "inline", fontRefPx: n.ref, strokes, attachments, unknownTop: { blockPlaces } } as unknown as PageData;
	disk.externalWrite(`.handwriting/${ID}.json`, serializePage(page));
	disk.externalWrite(PATH, text);
}

interface Pane {
	view: EditorView;
	el: HTMLElement;
	info: { file: TFile };
}
let panes: Pane[] = [], extension: ReturnType<typeof blockEmbedExtension>;
const stands = new Map<Kind, HTMLElement>(), overlayOf = (p: Pane) => [...instances].find((o) => o.view === p.view);
const classesOf = (path: string): string => (shown.readable ? " is-readable-line-width" : "") + (path === PATH && shown.note.classes ? ` ${shown.note.classes}` : "");

function secondWindow(): HTMLElement {
	const other = window.open("", "_blank", "width=1500,height=1200") as typeof window, { document: doc } = other;
	for (const [from, to] of [[HTMLElement.prototype, other.HTMLElement.prototype], [Document.prototype, other.Document.prototype]] as const)
		for (const [name, how] of Object.entries(Object.getOwnPropertyDescriptors(from))) if (!(name in to)) Object.defineProperty(to, name, how);
	for (const style of Array.from(document.querySelectorAll("style"))) doc.head.appendChild(doc.importNode(style, true));
	doc.body.className = document.body.className;
	doc.body.style.cssText = document.body.style.cssText;
	return doc.body;
}

async function open(width: number, path = PATH, body = document.body, unseen = false): Promise<void> {
	const leaf = body.appendChild(document.body.createDiv({ cls: "workspace-leaf-content", attr: { "data-type": "markdown" } })), el = leaf.createDiv({ cls: "view-content" }).createDiv({ cls: `markdown-source-view cm-s-obsidian mod-cm6 is-live-preview${classesOf(path)}` });
	el.setCssStyles({ position: "relative", width: `${width}px`, height: "1100px", overflow: "hidden", ...(unseen ? { display: "none" } : {}) });
	const editor: { cm?: EditorView } = {}, info = { app, file: fileAt(path)!, editor };
	const view = new EditorView({
		parent: el,
		state: EditorState.create({
			doc: read(path),
			extensions: [
				EditorView.lineWrapping, (editorInfoField as unknown as { init(f: () => unknown): never }).init(() => info), editorLivePreviewField,
				...(path === PATH ? [properties, headings] : []), inkOverlayExtension(), extension,
				EditorView.theme({ "&": { width: "100%", height: "100%" }, ".cm-scroller": { overflowY: "auto", overflowX: "hidden", fontFamily: "Segoe UI, Arial" }, ".cm-content": { fontSize: "var(--page-font-size)", lineHeight: "1.5" }, ".cm-line": { padding: "0" } }),
			],
		}),
	});
	const sizer = createDiv(), container = sizer.createDiv({ cls: "cm-contentContainer" });
	sizer.className = "cm-sizer";
	view.contentDOM.parentElement!.insertBefore(sizer, view.contentDOM);
	container.appendChild(view.contentDOM);
	editor.cm = view;
	const pane = { view, el, info };
	panes.push(pane);
	for (let i = 0; i < 90 && !(inlineInk.isLoaded(path) && (unseen || overlayOf(pane)?.lineAnchorState?.sig)); i++) await frame();
	await settle(60);
}

const partsOf = new Map<Kind, HTMLElement[]>();
const span = (el: Element, top: number): [number, number] => {
	const r = el.getBoundingClientRect();
	return [r.top - top, r.bottom - top];
};

const api = {
	async mount(o: Mount): Promise<void> {
		shown = o = { ...o, note: { ...o.note, words: cutTo(o.note) } };
		document.body.style.setProperty("--page-font-size", `${o.font}px`);
		document.body.setCssProps({ "--font-text": "'Segoe UI', Arial" });
		disk.dirs.add(".handwriting");
		await write(o.note);
		plugin.buildPageIdIndex();
		setScrollExpansionEnabled(o.infinite === true);
		const asked: AskedBlockSaves = new Map();
		plugin.blockPictures = new BlockSvgWriter(blockSvgHost(plugin, asked));
		inlineInk.attachHost({
			readPageId: (path: string) => plugin.notePageId(path), claimId: (path: string, proposed: string) => plugin.claimNotePageId(path, proposed), loadSidecar: (id: string) => store.load(id),
			scheduleSidecar: () => {}, scheduleSidecarNow: async () => {}, notify: () => {},
		});
		initEmbedInkRefresh((path) => inlineInk.strokes(path));
		initEmbedInkFontRef((path) => inlineInk.fontRefPx(path));
		initEmbedInkPrintPaper(() => ({ includeName: true, pageSize: "Letter", landscape: false, margin: "2", downscalePercent: 100 }));
		armPrintSwap(window);
		extension = blockEmbedExtension(withNoteFontZoom(blockEmbedHost(plugin)));
		registerPlacedBlockPictures(plugin);
		if (o.pane) await open(o.pane, PATH, o.apart ? secondWindow() : undefined, o.unseen);
		else await inlineInk.ensureLoaded(PATH);
	},
	async room(width: number): Promise<void> {
		panes[0]!.el.setCssStyles({ width: `${width}px` });
		await settle(70);
	},
	async letters(font: number): Promise<void> {
		shown = { ...shown, font };
		document.body.style.setProperty("--page-font-size", `${font}px`);
		await settle(30);
	},
	async behind(at: number, hidden: boolean): Promise<void> {
		panes[at]!.el.setCssStyles({ display: hidden ? "none" : "" });
		await settle(30);
	},
	turned(other: boolean): number | null {
		const { info, view } = panes[0]!;
		info.file = other ? Object.assign(new TFile(), { path: "Other.md", name: "Other.md", basename: "Other", extension: "md", parent: null }) : fileAt(PATH)!;
		return linesSeen(view)?.width ?? null;
	},
	frames: (n: number): Promise<void> => settle(n),
	apart(): number {
		const [red, green] = ["red", "green"].map((id) => parsePage(read(`.handwriting/${ID}.json`), ID).data.strokes.find((s) => s.id === id));
		return green!.points[0]!.y - red!.points[0]!.y;
	},
	async asFile(): Promise<void> {
		const { strokes } = parsePage(read(`.handwriting/${ID}.json`), ID).data;
		for (const s of inlineInk.strokes(PATH)) Object.assign(s.lineAnchor!, strokes.find((f) => f.id === s.id)!.lineAnchor);
		await settle(10);
	},
	async byWords(): Promise<void> {
		const lines = read(PATH).split("\n"), line = lines.indexOf(shown.note.words) + 1, keyOf = (k: number): number => lineKey(lines[k - 1]!);
		Object.assign(inlineInk.strokes(PATH).find((s) => s.id === "red")!.lineAnchor!, { line, top: 3 * shown.note.ref, key: keyOf(line), above: aboveOf(newAboveRun(), line, keyOf) });
		await settle(10);
	},
	says: (event: string): void => heard.forEach(([name, tell]) => name === event && tell()),
	told: (): [boolean, boolean] => {
		const { strokes } = parsePage(read(`.handwriting/${ID}.json`), ID).data;
		return [!!overlayOf(panes[0]!)?.lineAnchorState?.sig, inlineInk.strokes(PATH).every((s) => s.lineAnchor!.top === strokes.find((f) => f.id === s.id)!.lineAnchor!.top)];
	},
	content: (): number => panes[0]!.view.contentDOM.clientWidth,
	elsewhere: (): boolean => panes[0]!.view.dom.ownerDocument !== document && !!overlayOf(panes[0]!)?.lineAnchorState?.sig,
	again: (width: number): Promise<void> => open(width),
	async close(): Promise<void> {
		for (const p of panes) {
			p.view.destroy();
			p.el.closest(".workspace-leaf-content")!.remove();
		}
		panes = [];
		await settle(10);
	},
	async outside(note: Note): Promise<void> {
		shown = { ...shown, note };
		await write(note);
		await inlineInk.reloadExternal(PATH);
		await settle(10);
	},
	editor(): Seen {
		const { view } = panes[0]!, box = view.scrollDOM.getBoundingClientRect(), lines = Array.from(view.contentDOM.querySelectorAll<HTMLElement>(".cm-line")).filter((l) => l.textContent);
		return {
			view: { x: box.left, y: box.top, width: box.width, height: box.height }, words: lines.map((l) => span(l, box.top)), blocks: Array.from(view.contentDOM.querySelectorAll(".handwriting-block")).map((b) => span(b, box.top)), zoom: 1, font: shown.font, errors: errors.slice(),
		};
	},
	async read(kind: Kind, width?: number): Promise<Seen> {
		stands.get(kind)?.remove();
		const own = kind === "reading", print = kind === "print", pane = own ? panes[0]?.el : undefined;
		pane?.setCssStyles({ display: "none" });
		const host = (pane?.parentElement ?? document.body).createDiv({ cls: own ? "markdown-reading-view" : print ? "print" : "other-note" }), { font } = shown;
		stands.set(kind, host);
		const inside = kind === "embed" ? host.createDiv({ cls: "markdown-preview-view markdown-rendered" }).createDiv({ cls: "internal-embed markdown-embed inline-embed is-loaded" }).createDiv({ cls: "markdown-embed-content" })
			: kind === "card" ? host.createDiv({ cls: "canvas-node-content markdown-embed" }).createDiv({ cls: "markdown-embed-content" })
			: kind === "hover" ? host.createDiv({ cls: "popover hover-popover" }).createDiv({ cls: "markdown-embed is-loaded" }).createDiv({ cls: "markdown-embed-content" }) : host;
		const view = inside.createDiv({ cls: `markdown-preview-view markdown-rendered${print ? (shown.note.classes ? ` ${shown.note.classes}` : "") : classesOf(PATH)}` });
		if (kind === "embed") (host.firstElementChild as HTMLElement).setCssStyles({ font: `${font}px/1.5 'Segoe UI',Arial` });
		view.style.cssText = `width:${print ? "100%" : `${width ?? (shown.pane ?? 1160) - 12}px`};padding:${print ? 32 : 0}px 32px;font:${font}px/1.5 'Segoe UI',Arial;position:relative`;
		const sized = own || kind === "card" || kind === "hover", into = sized ? view.createDiv({ cls: "markdown-preview-sizer markdown-preview-section" }) : view;
		if (print) view.createEl("h1", { text: "Note" }).setCssStyles({ fontSize: "1.125em", margin: "0 0 1.75em" });
		const text = read(PATH), parts = sections(PATH).map((s) => {
			const el = into.createDiv(), line = text.split("\n")[s.lineStart]!.replace(/^[#-] /, ""), words = el.createEl(s.type === "heading" ? "h1" : s.type === "list" ? "ul" : "p", s.type === "list" ? {} : { text: line });
			if (s.type === "list") words.createEl("li", { text: line });
			words.style.cssText = `margin:${font * 1.75}px 0;${s.type === "heading" ? HEADING : ""}`;
			return { ...s, el, words };
		});
		const strokes = (): readonly InkStroke[] => inlineInk.strokes(PATH);
		if (sized) for (const s of parts) {
			const info = (): object => ({ text, lineStart: s.lineStart, lineEnd: s.lineEnd });
			await draws?.(s.el, { sourcePath: PATH, containerEl: into, getSectionInfo: info });
			attachEmbedInkOnceReady(s.el, view, PATH, strokes, undefined, kind === "hover", { section: info, cached: () => null } as never);
		} else {
			await draws?.(view, { sourcePath: PATH, containerEl: view, getSectionInfo: () => null });
			attachEmbedInkOnceReady(view, view, PATH, strokes, undefined, false, { section: () => null, cached: () => ({ sections: parts, text }) });
		}
		await Promise.all(Array.from(view.querySelectorAll("img")).map((i) => i.decode().catch(() => {})));
		await settle(60);
		if (print) {
			if (shown.phone) host.setCssStyles({ width: "800px", zoom: "1" });
			else window.dispatchEvent(new Event("beforeprint"));
			await settle(shown.phone ? 20 : 6);
		}
		partsOf.set(kind, [view, ...parts.map((s) => s.words)]);
		return api.seen(kind);
	},
	seen(kind: Kind): Seen {
		const [view, ...words] = partsOf.get(kind)!, r = view!.getBoundingClientRect();
		return {
			view: { x: r.left, y: r.top, width: r.width, height: r.height }, words: words.map((el) => span(el, r.top)), blocks: Array.from(view!.querySelectorAll(".handwriting-block-picture img")).map((el) => span(el, r.top)),
			zoom: Number.parseFloat(view!.style.zoom) || 1, font: shown.font, errors: errors.slice(),
		};
	},
	async done(kind: Kind): Promise<void> {
		if (kind === "print") window.dispatchEvent(new Event("afterprint"));
		stands.get(kind)?.remove();
		stands.delete(kind);
		if (kind === "reading" && !shown.unseen) panes[0]?.el.setCssStyles({ display: "" });
		await settle(20);
	},
};
export type InkOverBlockApi = typeof api;
(window as unknown as { note: InkOverBlockApi }).note = api;

import { history, isolateHistory, redo, undo } from "@codemirror/commands";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { MarkdownView, Platform, TFile, editorInfoField, editorLivePreviewField } from "obsidian";
import { blockEmbedExtension, placeDraft } from "../../src/blocks/BlockEmbedExtension";
import { withNoteFontZoom } from "../../src/blocks/BlockFontZoom";
import { setBlockSaves } from "../../src/blocks/BlockInkSession";
import { blockMakeHost, measureBlockSize } from "../../src/blocks/BlockInsert";
import { makeDraft } from "../../src/blocks/BlockMake";
import { BlockSvgWriter } from "../../src/blocks/BlockSvgWriter";
import { blockEmbedHost, blockSvgHost, writeBlockPicturesOnSaves, type AskedBlockSaves } from "../../src/blocks/BlockSvgWiring";
import { setAutoAttach } from "../../src/inline/AutoAttach";
import { inkOverlayExtension, inlineInk, instances, setInlineTool, setScrollExpansionEnabled } from "../../src/inline/InkOverlay";
import { setRegularNoteZoomOn } from "../../src/inline/NoteZoomControlsMode";
import { noteCameras, setNoteCameraStore, type NoteCamera } from "../../src/inline/NoteCamera";
import { copyInk } from "../../src/inline/InkClipboard";
import { setPenInk } from "../../src/inline/PenInk";
import HandwritingPlugin from "../../src/main";
import { PageIdIndex } from "../../src/model/PageIdIndex";
import { parseMarkdownPage } from "../../src/model/MarkdownPage";
import { FakeAdapter } from "../../src/persistence/FakeAdapter";
import { PageStore } from "../../src/persistence/PageStore";
import { installObsidianDom } from "./obsidianDom";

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
const wait = async (ms: number): Promise<void> => {
	for (const until = performance.now() + ms; performance.now() < until; ) await frame();
};
const round = (v: number): number => Math.round(v * 100) / 100;

export interface Open {
	camera?: NoteCamera;
	jump?: number;
	width?: number;
	hidden?: boolean;
	path?: string;
	others?: Record<string, NoteCamera>;
}
export interface Mount extends Open {
	files: Record<string, string>;
	infinite?: boolean;
	attach?: boolean;
	font?: number;
	late?: number;
	latePages?: number;
	apart?: number;
	perBlock?: number;
}
export interface Look {
	strokes: { id: string; top: number; tall: number }[];
	lines: { n: number; top: number }[];
	blocks: { counted: number; drawn: boolean }[];
	zoom: number;
	scroll: number;
	first: number;
	errors: string[];
}

let late = 0, latePages = 0, apart = 0, perBlock = 0, pagesRead = 0;
const disk = Object.assign(new FakeAdapter(), {
	list: async (folder: string) => ({ files: [...disk.files.keys()].filter((k) => k.startsWith(folder + "/") && !k.slice(folder.length + 1).includes("/")), folders: [...disk.dirs].filter((k) => k.startsWith(folder + "/")) }),
});
const readNow = disk.read.bind(disk);
disk.read = async (path) => {
	const nth = [...disk.files.keys()].filter((k) => /\.block\d+\.json$/.test(k)).indexOf(path);
	const ms = path.endsWith(".json") ? late + (nth < 0 ? 0 : latePages + apart * pagesRead++ + perBlock * nth) : 0;
	if (ms > 0) await new Promise((r) => setTimeout(r, ms));
	return readNow(path);
};
const known = new Map<string, TFile>();
function fileAt(path: string): TFile | null {
	if (!disk.files.has(path)) return null;
	const name = path.slice(path.lastIndexOf("/") + 1), dot = name.lastIndexOf(".");
	if (!known.has(path)) known.set(path, Object.assign(new TFile(), { path, name, basename: name.slice(0, dot), extension: name.slice(dot + 1), parent: null }));
	return known.get(path)!;
}
const read = (path: string): string => disk.files.get(path) ?? "";
function cacheOf(path: string): object {
	const pageId = parseMarkdownPage(read(path)).pageId;
	return { frontmatter: pageId ? { "handwriting-page-id": pageId } : {}, sections: [] };
}
const heard: Record<string, ((file: TFile) => void)[]> = {};
function write(path: string, text: string): TFile {
	const event = disk.files.has(path) ? "modify" : "create";
	disk.externalWrite(path, text);
	setTimeout(() => heard[event]?.forEach((run) => run(fileAt(path)!)));
	return fileAt(path)!;
}
const app = {
	vault: {
		adapter: disk,
		getFileByPath: fileAt,
		getAbstractFileByPath: fileAt,
		getMarkdownFiles: () => [...disk.files.keys()].filter((p) => p.endsWith(".md")).map((p) => fileAt(p)!),
		getResourcePath: (f: TFile) => `data:image/svg+xml,${encodeURIComponent(read(f.path))}`,
		getConfig: () => undefined,
		cachedRead: async (f: TFile) => read(f.path),
		read: async (f: TFile) => read(f.path),
		create: async (path: string, text: string) => write(path, text),
		modify: async (f: TFile, text: string) => void write(f.path, text),
		process: async (f: TFile, change: (text: string) => string) => (write(f.path, change(read(f.path))), read(f.path)),
		on: (name: string, run: (file: TFile) => void) => ((heard[name] ??= []).push(run), {}),
		offref: () => {},
	},
	metadataCache: {
		getCache: cacheOf, getFileCache: (f: TFile) => cacheOf(f.path), resolvedLinks: {}, on: () => ({}), offref: () => {},
		getFirstLinkpathDest: (path: string) => (path.endsWith(".svg") ? fileAt(path) : null), fileToLinktext: (f: TFile) => f.path,
	},
	workspace: { on: () => ({}), offref: () => {}, getActiveFile: () => fileAt(PATH), iterateAllLeaves: () => {}, getLeavesOfType: () => [] },
	fileManager: { trashFile: async (f: TFile) => void disk.files.delete(f.path), renameFile: async () => {} },
	commands: { executeCommandById: () => false },
	loadLocalStorage: () => null,
	saveLocalStorage: () => {},
};
const store = new PageStore(app as never);
const plugin = Object.assign(Object.create(HandwritingPlugin.prototype) as HandwritingPlugin, {
	app, store, settings: { paperStyle: "lined", cameras: {}, pageOwners: {}, extendCanvasWhileScrolling: false }, manifest: { version: "0" }, pageIdWatchReady: true, pageIds: new PageIdIndex(),
	pdfStore: { settle: async () => true, parkedInk: () => false }, saveData: async () => {}, flushSettings: async () => {}, persistOwners: () => {},
	ambiguousIds: new Map(), declaimTimers: new Map(), declaimedPaths: new Set(), resolvingDuplicates: new Set(),
	register: () => {}, registerEvent: () => {}, registerMarkdownPostProcessor: () => {},
} as object) as HandwritingPlugin & { buildPageIdIndex(): void };

interface Pane {
	path: string;
	view: EditorView;
	el: HTMLElement;
	leaf: HTMLElement;
	put: (path: string) => void;
	heard?: () => void;
	asked: number;
}
const panes: Pane[] = [];
let shown: Mount, blocks: ReturnType<typeof blockEmbedExtension>;
let pointer = 40;
const overlayOf = (p: Pane) => [...instances].find((o) => o.view === p.view)!;

let frames: string[] = [];
function follow(p: Pane): void {
	const at = frames = [];
	const seen = (): void => {
		if (at !== frames) return;
		const pane = p.view.scrollDOM.getBoundingClientRect(), line = [...p.view.contentDOM.querySelectorAll<HTMLElement>(".cm-line")].find((l) => l.getBoundingClientRect().bottom > pane.top);
		const now = `${Math.round(p.view.scrollDOM.scrollTop)} ${line ? `${line.textContent!.slice(0, 8).trim()} ${Math.round(line.getBoundingClientRect().top - pane.top)}` : "no line"}`;
		if (at[at.length - 1] !== now) (at as string[]).push(now);
	};
	const next = (): void => void requestAnimationFrame(() => {
		const { port1, port2 } = new MessageChannel();
		port1.onmessage = () => (seen(), port1.close());
		port2.postMessage(0);
		if (at === frames) next();
	});
	next();
}

function openPane(o: Open): Pane {
	const leaf = document.body.appendChild(document.createElement("div"));
	leaf.className = "workspace-leaf-content";
	leaf.setAttribute("data-type", "markdown");
	if (o.hidden) leaf.style.display = "none";
	const content = leaf.appendChild(document.createElement("div"));
	content.className = "view-content";
	const el = content.appendChild(document.createElement("div"));
	el.className = "markdown-source-view cm-s-obsidian mod-cm6 is-live-preview";
	el.style.cssText = `position:relative;width:${o.width ?? 1160}px;height:700px;overflow:hidden;--page-font-size:${shown.font ?? 16}px`;
	const camera = o.camera, path = o.path ?? PATH;
	setNoteCameraStore({ load: () => ({ v: 1, cameras: Object.fromEntries(Object.entries({ ...o.others, ...(camera ? { [path]: camera } : {}) }).map(([k, c]) => [k, { ...c, at: 1 }])) }), save: () => {} });
	const file = fileAt(path)!, editor: { cm?: EditorView } = {}, p = { path, el, leaf, asked: 0 } as unknown as Pane;
	const info = Object.assign(new (MarkdownView as unknown as new () => object)(), { app, file, editor, getMode: () => "source" });
	const fresh = (path: string): EditorState =>
		EditorState.create({
			doc: read(path),
			extensions: [
				history(), EditorView.lineWrapping,
				EditorView.updateListener.of((u) => {
					p.asked += u.transactions.length;
					p.heard?.();
				}),
				(editorInfoField as unknown as { init(f: () => unknown): never }).init(() => info),
				editorLivePreviewField as never, inkOverlayExtension(), blocks,
				EditorView.theme({ "&": { width: "100%", height: "100%" }, ".cm-scroller": { overflowY: "auto", overflowX: "hidden", fontFamily: "Arial, sans-serif" }, ".cm-content": { fontSize: "var(--page-font-size)", lineHeight: "1.5" }, ".cm-line": { padding: "0" } }),
			],
		});
	const view = new EditorView({ parent: el, state: fresh(path) });
	p.put = (next) => {
		p.path = next;
		(info as { file: unknown }).file = fileAt(next);
		view.setState(fresh(next));
	};
	const sizer = document.createElement("div");
	sizer.className = "cm-sizer";
	const container = sizer.appendChild(document.createElement("div"));
	container.className = "cm-contentContainer";
	view.contentDOM.parentElement!.insertBefore(sizer, view.contentDOM);
	container.appendChild(view.contentDOM);
	editor.cm = view;
	p.view = view;
	panes.push(p);
	if (o.jump !== undefined) view.dispatch({ effects: EditorView.scrollIntoView(view.state.doc.line(o.jump).from, { y: "center" }) });
	follow(p);
	return p;
}
async function opened(p: Pane): Promise<void> {
	for (let i = 0; i < 90 && !(inlineInk.isLoaded(p.path) && overlayOf(p)?.lineAnchorState?.sig); i++) await frame();
	await settle(40);
}

function blockParts(view: EditorView): { height: number; from: number }[] {
	const at = new Set<number>();
	for (const set of view.state.facet(EditorView.decorations)) {
		if (typeof set === "function") continue;
		set.between(0, view.state.doc.length, (from, to, d) => {
			if (from === to && typeof (d.spec as { widget?: { pageId?: unknown } }).widget?.pageId === "string") at.add(from);
		});
	}
	return [...at].sort((a, b) => a - b).flatMap((from) => {
		const parts = view.lineBlockAt(from).type;
		return typeof parts === "number" ? [] : parts.filter((b) => b.widget && typeof (b.widget as { pageId?: unknown }).pageId === "string").map((b) => ({ height: b.height, from }));
	});
}

function look(at = 0): Look {
	const p = panes[at]!, { view } = p, overlay = overlayOf(p), k = view.scaleY, px = overlay.fontZoom;
	const lines: Look["lines"] = [];
	for (let n = 4; n <= view.state.doc.lines; n++) {
		const c = view.coordsAtPos(view.state.doc.line(n).from, 1);
		if (c) lines.push({ n, top: round((c.top - view.documentTop) / k) });
	}
	const top = view.scrollDOM.getBoundingClientRect().top, first = lines.find((l) => l.top * k + view.documentTop > top - 1);
	const drawn = new Set([...view.contentDOM.querySelectorAll<HTMLElement>(".handwriting-block")].map((el) => view.posAtDOM(el)));
	return {
		strokes: inlineInk.strokes(p.path).map((s) => {
			const bbox = overlay.lineAnchors.shownOne(s)?.bbox;
			return { id: s.id, top: round((bbox?.y ?? Number.NaN) * px), tall: round((bbox?.height ?? Number.NaN) * px) };
		}),
		lines,
		blocks: blockParts(view).map((b) => ({ counted: round(b.height / k), drawn: drawn.has(b.from) })),
		zoom: round(k), scroll: round(view.scrollDOM.scrollTop), first: first?.n ?? 0, errors: errors.slice(),
	};
}

async function pen(points: number[][], at: number): Promise<void> {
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
const asBlocksCome = (p: Pane, n: number, then: () => void): Promise<void> => new Promise((done) => {
	p.heard = () => {
		let shows = 0;
		for (const set of p.view.state.facet(EditorView.decorations)) {
			if (typeof set !== "function") set.between(0, p.view.state.doc.length, (from, to, d) => void (shows += from === to && typeof (d.spec as { widget?: { pageId?: unknown } }).widget?.pageId === "string" ? 1 : 0));
		}
		if (shows < n) return;
		p.heard = undefined;
		queueMicrotask(() => {
			then();
			done();
		});
	};
});
const zigzag = (x: number, y: number, w: number, h: number): number[][] => Array.from({ length: 12 }, (_, i) => [x + (i * w) / 11, y + (i % 2) * h]);

const api = {
	async mount(o: Mount): Promise<Look> {
		shown = o;
		for (const [path, text] of Object.entries(o.files)) disk.externalWrite(path, text);
		disk.dirs.add(".handwriting");
		late = o.late ?? 0;
		latePages = o.latePages ?? 0;
		apart = o.apart ?? 0;
		perBlock = o.perBlock ?? 0;
		plugin.buildPageIdIndex();
		setPenInk(true);
		setInlineTool("pen");
		setScrollExpansionEnabled(o.infinite === true);
		setAutoAttach(o.attach === true);
		setRegularNoteZoomOn(true);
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
		blocks = blockEmbedExtension(withNoteFontZoom(blockEmbedHost(plugin)));
		await opened(openPane(o));
		return look();
	},
	async split(o: Open): Promise<Look> {
		await opened(openPane(o));
		return look(panes.length - 1);
	},
	async show(at = 0): Promise<Look> {
		panes[at]!.leaf.style.display = "";
		await settle(60);
		return look(at);
	},
	async hide(at = 0): Promise<void> {
		panes[at]!.leaf.style.display = "none";
		await settle();
	},
	look,
	attached: (): number => inlineInk.attachments(PATH).length,
	async again(at = 0): Promise<Look> {
		const p = panes[at]!;
		p.put(p.path);
		p.view.scrollDOM.scrollTop = 0;
		follow(p);
		await opened(p);
		return look(at);
	},
	async next(path: string, n: number, slow: { late?: number; latePages?: number }, at = 0): Promise<Look> {
		late = slow.late ?? 0;
		latePages = slow.latePages ?? 0;
		const p = panes[at]!;
		p.view.scrollDOM.scrollTop = 0;
		p.put(path);
		p.view.dispatch({ effects: EditorView.scrollIntoView(p.view.state.doc.line(n).from, { y: "center" }) });
		follow(p);
		await opened(p);
		return look(at);
	},
	copy(ids: string[], at = 0): number {
		const { path } = panes[at]!;
		return copyInk(inlineInk.strokes(path).filter((s) => ids.includes(s.id)), path, inlineInk.fontRefPx(path));
	},
	async paste(at = 0): Promise<Look> {
		overlayOf(panes[at]!).pasteInkHere();
		await settle();
		return look(at);
	},
	async nextAsBlocksCome(path: string, n: number, at = 0): Promise<Look> {
		const p = panes[at]!;
		await asBlocksCome(p, n, () => {
			p.view.scrollDOM.scrollTop = 0;
			p.put(path);
		});
		follow(p);
		await opened(p);
		return look(at);
	},
	async goAsBlocksCome(n: number, block: number, at = 0): Promise<Look> {
		const p = panes[at]!;
		await asBlocksCome(p, block, () => p.view.dispatch({ effects: EditorView.scrollIntoView(p.view.state.doc.line(n).from, { y: "center" }) }));
		await settle(60);
		return look(at);
	},
	async arrive(path: string, text: string): Promise<Look> {
		disk.externalWrite(path, text);
		const { view } = panes[0]!;
		view.dispatch({ changes: { from: view.state.doc.length, insert: " more" } });
		await settle(60);
		return look();
	},
	async hold(): Promise<Look> {
		inlineInk.holdUnreadQuietly(inlineInk.record(PATH));
		await settle();
		return look();
	},
	async readable(): Promise<Look> {
		await inlineInk.ensureLoaded(PATH);
		await settle(60);
		return look();
	},
	frames: () => frames.slice(),
	async goTo(n: number, at = 0): Promise<Look> {
		const { view } = panes[at]!;
		view.dispatch({ effects: EditorView.scrollIntoView(view.state.doc.line(n).from, { y: "center" }) });
		await settle(40);
		return look(at);
	},
	async roll(n: number, at = 0): Promise<Look> {
		const s = panes[at]!.view.scrollDOM;
		for (let i = 0; i < 400 && s.scrollTop > 0; i++) {
			s.scrollTop -= 300;
			await frame();
		}
		await settle();
		for (let i = 0; i < 400 && s.scrollTop < s.scrollHeight - s.clientHeight - 1; i++) {
			s.scrollTop += 300;
			await frame();
		}
		return api.goTo(n, at);
	},
	async writeOn(n: number, at = 0): Promise<Look> {
		const { view } = panes[at]!, c = view.coordsAtPos(view.state.doc.line(n).from, 1)!, k = view.scaleY;
		await pen(zigzag(c.left + 260 * k, c.top + 5 * k, 60 * k, 10 * k), at);
		await settle();
		return look(at);
	},
	async insert(n: number): Promise<Look> {
		const { view } = panes[0]!, size = measureBlockSize(view, inlineInk.fontRefPx(PATH));
		const { pageId, page } = await makeDraft(blockMakeHost(plugin, view, plugin.blockPictures!), () => PATH, size);
		view.dispatch({ effects: placeDraft.of({ pageId, from: view.state.doc.line(n).from, page, draft: true }), annotations: isolateHistory.of("full") });
		await settle();
		return look();
	},
	async undo(): Promise<Look> {
		undo(panes[0]!.view);
		await settle();
		return look();
	},
	async redo(): Promise<Look> {
		redo(panes[0]!.view);
		await settle();
		return look();
	},
	async block(n: number): Promise<Look> {
		const { view } = panes[0]!, from = view.state.doc.line(n).from;
		await api.insert(n);
		await api.goTo(n);
		const r = [...view.contentDOM.querySelectorAll<HTMLElement>(".handwriting-block")].find((el) => view.posAtDOM(el) === from)!.getBoundingClientRect();
		await pen(zigzag(r.left + 80, r.top + 30, 90, 30), 0);
		await wait(400);
		return look();
	},
	async writeLow(at = 0): Promise<Look> {
		const r = [...panes[at]!.view.contentDOM.querySelectorAll<HTMLElement>(".handwriting-block")].at(-1)!.getBoundingClientRect();
		await pen(zigzag(r.left + 80, r.bottom - 16, 90, 10), at);
		await settle();
		return look(at);
	},
	async zoom(k: number, at = 0): Promise<Look> {
		const o = overlayOf(panes[at]!);
		for (let i = 0; i < 6 && Math.abs(o.getNoteViewportState().zoom - k) > 1e-6; i++) {
			o.zoomNoteBy(k / o.getNoteViewportState().zoom);
			for (let f = 0; f < 60 && (f < 24 || o.getNoteViewportState().busy); f++) await frame();
		}
		await settle(40);
		return look(at);
	},
	async font(px: number, at = 0): Promise<Look> {
		panes[at]!.el.style.setProperty("--page-font-size", `${px}px`);
		await settle(60);
		return look(at);
	},
	async width(px: number, at = 0): Promise<Look> {
		panes[at]!.el.style.width = `${px}px`;
		await settle(60);
		return look(at);
	},
	async infinite(on: boolean, at = 0): Promise<Look> {
		setScrollExpansionEnabled(on);
		await settle(60);
		return look(at);
	},
	async flip(a: number, b: number, times: number, at = 0): Promise<Look> {
		for (let i = 0; i < times; i++) {
			panes[at]!.el.style.width = `${i % 2 ? b : a}px`;
			await frame();
		}
		return look(at);
	},
	async asks(ms: number, at = 0): Promise<number> {
		const was = panes[at]!.asked;
		await wait(ms);
		return panes[at]!.asked - was;
	},
	async writeAcross(n: number, held: { ms: number; width?: number; file?: [string, string]; typed?: number }, at = 0): Promise<{ asked: number; moved: number; wet: boolean; inked: number[]; stand: number; after: Look }> {
		const p = panes[at]!, { view } = p, id = ++pointer, from = view.state.doc.line(n).from;
		const place = (): { left: number; top: number } => view.coordsAtPos(from, 1)!;
		const start = place(), points = zigzag(start.left + 260, start.top + 5, 60, 10);
		const send = (type: string, q: number[], buttons: number): void => void (document.elementFromPoint(q[0]!, q[1]!) ?? view.contentDOM).dispatchEvent(
			new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: "pen", pointerId: id, isPrimary: true, clientX: q[0], clientY: q[1], buttons, pressure: buttons ? 0.5 : 0 })
		);
		send("pointermove", points[0]!, 0);
		send("pointerdown", points[0]!, 1);
		for (const q of points.slice(1, 6)) {
			send("pointermove", q, 1);
			await frame();
		}
		const asked = p.asked;
		if (held.width !== undefined) p.el.style.width = `${held.width}px`;
		if (held.file) {
			disk.externalWrite(...held.file);
			view.dispatch({ changes: { from: view.state.doc.length, insert: " more" } });
		}
		await wait(held.typed ?? held.ms);
		if (held.typed !== undefined) {
			view.dispatch({ changes: { from: view.state.doc.length, insert: " more" } });
			await wait(held.ms - held.typed);
		}
		const out = { asked: p.asked - asked, moved: round(place().top - start.top), wet: overlayOf(p).router?.isStroking === true, inked: api.inked(at) };
		for (const q of points.slice(6)) {
			send("pointermove", q, 1);
			await frame();
		}
		send("pointerup", points[points.length - 1]!, 0);
		const stand = blockParts(view).length;
		await settle(60);
		return { ...out, stand, after: look(at) };
	},
	async writeInBlock(ms: number): Promise<{ ink: number[]; still: boolean; stand: number }> {
		const { view, leaf } = panes[0]!, id = ++pointer, el = [...view.contentDOM.querySelectorAll<HTMLElement>(".handwriting-block")].at(-1)!, r = el.getBoundingClientRect();
		const begun = performance.now(), ink: number[] = [];
		let still = true;
		const send = (type: string, buttons: number): void => {
			const t = Math.min(1, (performance.now() - begun) / ms), x = r.left + 80 + 400 * t, y = r.top + 60 + 20 * Math.sin(60 * t);
			(document.elementFromPoint(x, y) ?? view.contentDOM).dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: "pen", pointerId: id, isPrimary: true, clientX: x, clientY: y, buttons, pressure: buttons ? 0.5 : 0 }));
		};
		send("pointermove", 0);
		send("pointerdown", 1);
		for (let quarter = 1; quarter <= 4; quarter++) {
			if (quarter === 4) view.dispatch({ changes: { from: view.state.doc.length, insert: " more" } });
			while (performance.now() < begun + (ms * quarter) / 4) {
				send("pointermove", 1);
				await frame();
				still &&= el.isConnected && Math.abs(el.getBoundingClientRect().top - r.top) < 0.5;
			}
			ink.push([...leaf.querySelectorAll("canvas")].reduce((sum, canvas) => {
				const c = canvas.getBoundingClientRect(), sx = canvas.width / c.width, sy = canvas.height / c.height;
				if (!(canvas.width > 0 && c.width > 0)) return sum;
				const { data } = canvas.getContext("2d")!.getImageData((r.left + 70 - c.left) * sx, (r.top + 30 - c.top) * sy, 420 * sx, 60 * sy);
				return sum + data.reduce((n, v, i) => n + (i % 4 === 3 && v > 100 ? 1 : 0), 0);
			}, 0));
		}
		send("pointerup", 0);
		return { ink, still, stand: blockParts(view).length };
	},
	async wait(ms: number, at = 0): Promise<Look> {
		await wait(ms);
		return look(at);
	},
	camera: (path = PATH): NoteCamera | null => noteCameras.get(path),
	inked(at = 0): number[] {
		const { view, el, leaf } = panes[at]!, k = view.scaleY, pane = el.getBoundingClientRect(), found: number[] = [];
		for (let n = 4; n <= view.state.doc.lines; n++) {
			const c = view.coordsAtPos(view.state.doc.line(n).from, 1);
			if (!c || c.top < pane.top || c.top + 24 * k > pane.bottom) continue;
			const ink = [...leaf.querySelectorAll("canvas")].some((canvas) => {
				const r = canvas.getBoundingClientRect(), sx = canvas.width / r.width, sy = canvas.height / r.height;
				if (!(canvas.width > 0 && r.width > 0)) return false;
				const { data } = canvas.getContext("2d")!.getImageData((c.left + 262 * k - r.left) * sx, (c.top + 6 * k - r.top) * sy, 56 * k * sx, 8 * k * sy);
				return data.some((v, i) => i % 4 === 3 && v > 100);
			});
			if (ink) found.push(n);
		}
		return found;
	},
	async files(ask = true): Promise<Record<string, string>> {
		const reads = late + latePages;
		late = latePages = 0;
		if (ask) inlineInk.save(PATH);
		await wait(1500 + Math.min(reads, 10_000));
		return Object.fromEntries([...disk.files].filter(([path]) => !path.includes("/trash/")));
	},
};
export type BlockHeightsFarApi = typeof api;
(window as unknown as { heightsFar: BlockHeightsFarApi }).heightsFar = api;

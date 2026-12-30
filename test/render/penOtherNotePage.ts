import { history, undo } from "@codemirror/commands";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { Platform } from "obsidian";
import { inkOverlayExtension, inlineInk, overlayForPath, setEraserWholeStrokes, setInlineEraserMode, setInlineLassoMode, setInlineTool, setScribbleErase } from "../../src/inline/InkOverlay";
import { noteCameras } from "../../src/inline/NoteCamera";
import { setPenInk } from "../../src/inline/PenInk";
import { surfaceExtents } from "../../src/inline/SurfaceExtent";
import { setTipMode } from "../../src/inline/TipMode";
import { emptyPage, parsePage, serializePage } from "../../src/model/PageData";
import { installObsidianDom } from "./obsidianDom";
import { editorInfoField } from "./iphoneObsidianStub";

/* eslint-disable @typescript-eslint/no-explicit-any */
installObsidianDom();
Object.assign(Platform, { isMobile: false, isDesktop: true, isIosApp: false, isAndroidApp: false, isDesktopApp: true, isMobileApp: false, isPhone: false, isTablet: false, isWin: true });

const ids = new Map<string, string>(), pages = new Map<string, string>(), saves: string[] = [];
const keep = (id: string, page: any): void => { pages.set(id, serializePage(page)); saves.push(id); };
const gate = (): { wait: Promise<void>; open: () => void } => { let open = (): void => {}; const wait = new Promise<void>((r) => { open = r; }); return { wait, open }; };
const lateRead = gate();
inlineInk.attachHost({
	readPageId: (p: string) => ids.get(p) ?? null,
	claimId: async (p: string, id: string) => { ids.set(p, id); return { pageId: id }; },
	loadSidecar: async (id: string) => { if (id === "page-d") await lateRead.wait; return pages.has(id) ? parsePage(pages.get(id)!, id) : null; },
	scheduleSidecar: keep, scheduleSidecarNow: async (id: string, p: any) => keep(id, p), notify: () => {},
} as any);

const stored = (path: string): any[] => { const id = ids.get(path)!; return parsePage(pages.get(id)!, id).data.strokes; };

const frame = (): Promise<void> => new Promise((r) => requestAnimationFrame(() => r()));
const frames = async (n: number): Promise<void> => { for (let i = 0; i < n; i++) await frame(); };

const words = (n: string): string => Array.from({ length: 40 }, (_, i) => `${n}${i + 1} the train leaves at six and we meet`).join("\n");
const text: Record<string, string> = { "a.md": words("A"), "b.md": words("B"), "c.md": words("C") };
const line = (id: string, x: number, y: number): any => ({
	id, tool: "pen", color: "#c00000", width: 3, createdAt: 1, bbox: { x: 0, y: 0, width: 0, height: 0 },
	points: Array.from({ length: 24 }, (_, i) => ({ x: x + i * 6, y: y + (i % 2), pressure: 0.5, t: i * 8 })),
});
const INK: Record<string, any[]> = { "a.md": [line("one", 80, 300), line("two", 80, 340)], "b.md": [line("other", 330, 200)], "c.md": [line("one", 80, 300), line("two", 80, 340)] };

const order: string[] = [];
let view: EditorView, content: HTMLElement, reading = gate(), saving: ReturnType<typeof gate> | null = null;

class Pane {
	file: { path: string } | null = null;
	editor = {};
	app = { commands: { executeCommandById: () => false } };
	async onUnloadFile(file: { path: string }): Promise<void> {
		order.push(`unload ${file.path} named ${this.file?.path ?? "none"}`);
		if (saving) await saving.wait;
	}
	async loadFile(next: { path: string } | null): Promise<void> {
		const old = this.file;
		if (old === next) return;
		if (old) await this.onUnloadFile(old);
		this.file = null;
		if (!next) return;
		this.file = next;
		order.push(`named ${next.path}`);
		await reading.wait;
		view.setState(state(text[next.path]!));
		order.push(`text ${next.path}`);
		view.dispatch({ effects: [EditorView.scrollIntoView(0)] });
		view.scrollDOM.scrollTop = 0;
		view.dispatch({});
	}
}
const pane = new Pane(), files: Record<string, { path: string }> = { a: { path: "a.md" }, b: { path: "b.md" }, c: { path: "c.md" } };
const state = (doc: string): EditorState => EditorState.create({ doc, extensions: [history(), EditorView.lineWrapping,
	(editorInfoField as any).init(() => pane), inkOverlayExtension(),
	EditorView.theme({ "&": { width: "900px", height: "600px" }, ".cm-scroller": { overflowY: "auto", overflowX: "hidden" } })] });
let switching: Promise<void> = Promise.resolve();
const overlay = (): any => overlayForPath(pane.file!.path);
const until = async (ok: () => boolean): Promise<void> => { for (let i = 0; i < 300 && !ok(); i++) await frame(); };

const lined = (path: string): boolean => inlineInk.strokes(path).every((s: any) => s.lineAnchor);

async function open(name: string): Promise<void> {
	reading = gate();
	reading.open();
	await pane.loadFile(files[name]!);
	await until(() => inlineInk.strokes(files[name]!.path).length > 0 && lined(files[name]!.path));
	await frames(10);
}

function tab(): void {
	content = document.body.appendChild(document.createElement("div"));
	content.className = "markdown-source-view mod-cm6";
	content.style.cssText = "position:relative;margin:20px;width:900px;height:600px;overflow:hidden";
	view = new EditorView({ parent: content, state: EditorState.create({}) });
	const sizer = document.createElement("div"), holder = document.createElement("div");
	sizer.className = "cm-sizer"; holder.className = "cm-contentContainer";
	view.contentDOM.parentElement!.insertBefore(sizer, view.contentDOM); sizer.appendChild(holder); holder.appendChild(view.contentDOM);
}
function at(x: number, y: number): { x: number; y: number } {
	const o = overlay(), c = o.container.getBoundingClientRect(), s = o.camera.worldToScreen(x, y);
	return { x: c.left + s.x * o.cssScale + o.inkInputPanX(), y: c.top + s.y * o.cssScale + o.inkInputPanY() };
}
const r1 = (n: number): number => Math.round(n * 10) / 10;
const letGo: any[] = [];

(window as any).other = {
	async mount() {
		setPenInk(true); setInlineTool("pen"); setEraserWholeStrokes(true);
		for (const [path, strokes] of Object.entries(INK)) {
			const page = emptyPage(`page-${path[0]}`) as any;
			page.surface = "inline";
			page.strokes = strokes;
			ids.set(path, page.pageId ?? `page-${path[0]}`);
			keep(`page-${path[0]}`, page);
		}
		tab();
		for (const name of ["c", "b", "a"]) await open(name);
		view.focus();
		await frames(4);
		order.length = 0; saves.length = 0;
		return { a: inlineInk.strokes("a.md").length, b: inlineInk.strokes("b.md").length, c: inlineInk.strokes("c.md").length, ready: !!overlay() && view.hasFocus && ["a.md", "b.md", "c.md"].every(lined) };
	},
	at,
	corner() { const b = content.getBoundingClientRect(); return { x: b.left, y: b.top }; },
	async early() {
		document.head.appendChild(document.createElement("style")).textContent = ".cm-editor .cm-content { font-size: 16px !important }";
		const page = emptyPage("page-d") as any;
		page.surface = "inline"; page.strokes = [line("dee", 80, 100)]; page.fontRefPx = 20;
		files.d = { path: "d.md" }; text["d.md"] = words("D"); ids.set("d.md", "page-d");
		keep("page-d", page);
		reading = gate(); reading.open();
		await pane.loadFile(files.d);
		await frames(12);
	},
	async read() {
		const o = overlay(), own = o.releaseHeldFontRef;
		o.releaseHeldFontRef = function (): number {
			const held = o.heldFontRef, knew = { held, stored: inlineInk.fontRefPx("d.md"), ref: o.refFontPx, zoom: r1(o.fontZoom), onPage: view.dom.isConnected, retiring: o.retiring };
			const factor = own.call(o);
			if (held) letGo.push({ ...knew, factor, zoomAfter: r1(o.fontZoom) });
			return factor;
		};
		lateRead.open();
		await frames(12);
		return { held: o.heldFontRef, stored: inlineInk.fontRefPx("d.md"), ref: o.refFontPx, editor: getComputedStyle(view.contentDOM).fontSize };
	},
	letGo() { return letGo; },
	last() {
		const o = overlay(), s: any = inlineInk.strokes(pane.file!.path).at(-1), seen = o.lineAnchors.shownOf(s).points, box = content.getBoundingClientRect();
		const end = (p: any): number[] => { const q = at(p.x, p.y); return [r1(q.x - box.left), r1(q.y - box.top)]; };
		return { line: s.lineAnchor?.line, top: r1(s.lineAnchor?.top), long: r1(s.points.at(-1).x - s.points[0].x), from: end(seen[0]), to: end(seen.at(-1)), ref: o.refFontPx, zoom: r1(o.fontZoom) };
	},
	async out() { content.remove(); await frames(3); },
	async into(place: "split" | "window") {
		const w = place === "window" ? window.open("", "", "width=1000,height=700")! : window;
		if (w !== window) {
			for (const k of ["createEl", "createDiv", "createSpan", "setText", "empty", "detach", "addClass", "removeClass", "toggleClass", "setCssStyles", "setCssProps"]) (w as any).HTMLElement.prototype[k] = (HTMLElement.prototype as any)[k];
			for (const s of document.querySelectorAll("style")) w.document.head.appendChild(w.document.importNode(s, true));
			w.document.body.className = document.body.className;
		} else content.style.width = view.dom.style.width = "460px";
		w.document.body.appendChild(content);
		if (w !== window) { view.setRoot(w.document); overlay().windowMoved(w); }
		await frames(20);
	},
	async tab(name: string) { (inlineInk as any).byPath.delete(files[name]!.path); tab(); await open(name); },
	async tool(name: "pen" | "eraser" | "lasso" | "space" | "scribble") {
		if (name === "eraser") setInlineEraserMode(true);
		if (name === "space") setTipMode("space");
		if (name === "scribble") setScribbleErase(true);
		if (name === "lasso") { setInlineLassoMode(true); overlay().selection.selectExactly(["one", "two"]); overlay().scheduleRepaint("other"); }
		await frames(6);
	},
	async begin(name: string | null, waits: boolean) {
		reading = gate();
		saving = waits ? gate() : null;
		switching = pane.loadFile(name ? files[name]! : null);
		await new Promise((r) => setTimeout(r));
	},
	async saved() { saving?.open(); saving = null; await new Promise((r) => setTimeout(r)); },
	async land() { reading.open(); await switching; await frames(10); },
	async nudge() { view.dispatch({}); await frame(); },
	async close() {
		content.remove();
		saving = null;
		await pane.loadFile(null);
		view.setState(EditorState.create({}));
		view.destroy();
		await frames(4);
	},
	async rename() {
		files.a!.path = "moved.md";
		ids.set("moved.md", ids.get("a.md")!);
		ids.delete("a.md");
		inlineInk.handleRename("a.md", "moved.md");
		await frame();
	},
	async rest() { await frames(6); },
	async settled() {
		const same = (path: string): boolean => JSON.stringify(inlineInk.strokes(path).map((s) => s.id)) === JSON.stringify(stored(path).map((s) => s.id));
		for (let i = 0; i < 180 && !Object.values(files).every((f) => same(f.path)); i++) await frame();
	},
	undo() { return undo(view); },
	ink(note: string) {
		const path = files[note]!.path;
		const tell = (s: any): any => ({ id: s.id, points: s.points.map((p: any) => [Math.round(p.x * 10) / 10, Math.round(p.y * 10) / 10]) });
		const live = inlineInk.strokes(path);
		return { live: live.map(tell), disk: stored(path).map(tell), lines: live.map((s: any) => JSON.stringify(s.lineAnchor ?? null, (_k, v) => (typeof v === "number" ? Math.round(v * 10) / 10 : v))) };
	},
	room(note: string) { return JSON.stringify([surfaceExtents.get(files[note]!.path), noteCameras.get(files[note]!.path)]); },
	doc() { return view.state.doc.toString(); },
	order() { return [...order]; },
	watch() {
		const o = overlay(), own = o.penDown, box = Element.prototype.getBoundingClientRect, look = window.getComputedStyle;
		const out = { ms: [] as number[], reads: [] as number[] };
		let n = 0;
		Element.prototype.getBoundingClientRect = function (this: Element) { n++; return box.call(this); };
		window.getComputedStyle = ((...a: Parameters<typeof look>) => { n++; return look.apply(window, a); }) as typeof look;
		o.penDown = function (this: unknown, ...a: unknown[]) { const t = performance.now(), was = n; own.apply(o, a); out.ms.push(performance.now() - t); out.reads.push(n - was); };
		(window as any).other.watched = () => out;
	},
};

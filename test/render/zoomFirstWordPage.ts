import { EditorState, RangeSetBuilder, StateField } from "@codemirror/state";
import { Decoration, EditorView, type DecorationSet } from "@codemirror/view";
import { Platform } from "obsidian";
import { inlineInk, inkOverlayExtension, overlayForPath, pickStripColor, setInkSizeMult, setInlineTool, setRegularNoteZoomEnabled, setScrollExpansionEnabled } from "../../src/inline/InkOverlay";
import { claimAnchorHeldForTest } from "../../src/inline/InkOverlayReload";
import { setPenInk } from "../../src/inline/PenInk";
import { parsePage, serializePage } from "../../src/model/PageData";
import { installObsidianDom } from "./obsidianDom";
import { editorInfoField } from "./iphoneObsidianStub";

Object.assign(Platform, { isMobile: false, isDesktop: true, isIosApp: false, isDesktopApp: true, isMobileApp: false, isPhone: false, isWin: true });
installObsidianDom();
const PATH = "notes/first-word.md";
const frame = () => new Promise<void>(r => requestAnimationFrame(() => r()));
const frames = async (ms: number) => { for (const end = performance.now() + ms; performance.now() < end;) await frame(); };

let view: EditorView, pageId: string | null = null, asked: string | null = null, askedAt = 0, saved: string | null = null;
const overlay = () => overlayForPath(PATH) as any;

function frontEnd(state: EditorState): number {
	const { doc } = state;
	if (doc.line(1).text !== "---") return 0;
	for (let n = 2; n <= doc.lines; n++) if (doc.line(n).text === "---") return doc.line(n).to;
	return 0;
}
function hidden(state: EditorState): DecorationSet {
	const b = new RangeSetBuilder<Decoration>(), end = frontEnd(state);
	if (end > 0) b.add(0, end, Decoration.replace({ block: true }));
	return b.finish();
}
const hideFront = StateField.define<DecorationSet>({ create: hidden, update: (d, tr) => (tr.docChanged ? hidden(tr.state) : d), provide: f => EditorView.decorations.from(f) });

function tall(state: EditorState): DecorationSet {
	const b = new RangeSetBuilder<Decoration>(), { doc } = state;
	for (let n = 1; n <= doc.lines; n++) if (doc.line(n).text.startsWith("# ")) b.add(doc.line(n).from, doc.line(n).from, Decoration.line({ attributes: { style: "font-size:28px" } }));
	return b.finish();
}
const headings = StateField.define<DecorationSet>({ create: tall, update: (d, tr) => (tr.docChanged ? tall(tr.state) : d), provide: f => EditorView.decorations.from(f) });

const lineOf = (text: string) => { for (let n = 1; n <= view.state.doc.lines; n++) if (view.state.doc.line(n).text === text) return view.state.doc.line(n); throw new Error("no line " + text); };
function word(text: string) {
	const at = lineOf(text), a = view.coordsAtPos(at.from, 1), b = view.coordsAtPos(at.to, -1);
	return a && b ? { l: a.left, r: b.right, t: a.top, b: a.bottom } : null;
}
function ink() {
	const canvas = overlay().committedCanvas as HTMLCanvasElement, r = canvas.getBoundingClientRect(), { width: w, height: h } = canvas;
	if (!(w > 0 && h > 0)) return null;
	const data = canvas.getContext("2d")!.getImageData(0, 0, w, h).data;
	let t = Infinity, b = -Infinity;
	for (let i = 0; i < data.length; i += 4) if (data[i + 3]! > 20 && data[i]! > 180 && data[i + 1]! < 60 && data[i + 2]! < 60) { const y = Math.floor(i / 4 / w); t = Math.min(t, y); b = Math.max(b, y + 1); }
	return b > t ? { t: r.top + t * r.height / h, b: r.top + b * r.height / h } : null;
}

(window as any).zf = {
	async mount(o: { source: boolean; text: string; page: string | null; id: string | null }) {
		setPenInk(true); setScrollExpansionEnabled(false); setRegularNoteZoomEnabled(true); setInlineTool("pen"); pickStripColor("Red", "#ff0000"); setInkSizeMult("pen", 2);
		pageId = o.id; saved = o.page;
		const keep = (id: string, page: any) => { saved = serializePage(page); };
		inlineInk.attachHost({ readPageId: () => pageId, claimId: async (_path: string, id: string) => { pageId = asked = id; askedAt = performance.now(); return { pageId: id }; },
			loadSidecar: async (id: string) => (saved ? parsePage(saved, id) : null), scheduleSidecar: keep, scheduleSidecarNow: async (id: string, page: any) => keep(id, page), notify: () => {} } as any);
		const leaf = document.body.appendChild(document.createElement("div")), content = leaf.appendChild(document.createElement("div")), pane = content.appendChild(document.createElement("div"));
		leaf.className = "workspace-leaf-content"; leaf.setAttribute("data-type", "markdown"); content.className = "view-content";
		pane.className = "markdown-source-view mod-cm6" + (o.source ? "" : " is-live-preview");
		pane.style.cssText = "position:relative;margin:40px 0 0 60px;width:1300px;height:840px;overflow:hidden";
		const app = { commands: { executeCommandById: () => false }, vault: { getConfig: () => undefined } };
		view = new EditorView({ parent: pane, state: EditorState.create({ doc: o.text, extensions: [EditorView.lineWrapping, headings, o.source ? [] : hideFront,
			editorInfoField.init(() => ({ app, file: { path: PATH }, editor: {} }) as any), inkOverlayExtension(),
			EditorView.theme({ "&": { width: "100%", height: "840px" }, ".cm-scroller": { overflowY: "auto", overflowX: "hidden" }, ".cm-content": { fontSize: "16px", lineHeight: "1.5" } })] }) });
		const sizer = document.createElement("div"), container = document.createElement("div"), title = sizer.appendChild(document.createElement("div"));
		sizer.className = "cm-sizer"; container.className = "cm-contentContainer"; title.className = "inline-title"; title.textContent = "First word";
		title.style.cssText = "height:80px;font-size:40px";
		view.contentDOM.parentElement!.insertBefore(sizer, view.contentDOM); sizer.appendChild(container); container.appendChild(view.contentDOM);
		await frames(700);
		if (!overlay()) throw new Error("no overlay");
	},
	async scroll(top: number) { for (let at = 0; at < top;) { view.scrollDOM.scrollTop = at = Math.min(at + 300, top); await frame(); await frame(); } await frames(500); },
	lineAt(y: number) {
		let near = Infinity, text = "";
		for (const { from } of view.viewportLineBlocks) {
			const line = view.state.doc.lineAt(from).text, w = line.startsWith("line ") ? word(line) : null;
			if (w && Math.abs((w.t + w.b) / 2 - y) < near) { near = Math.abs((w.t + w.b) / 2 - y); text = line; }
		}
		return text;
	},
	word,
	async write(text: string) {
		const w = word(text)!, x0 = w.l + 220, y = (w.t + w.b) / 2, at = document.elementFromPoint(x0, y)!;
		const send = (type: string, x: number, dy: number, buttons: number) => at.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: "pen", pointerId: 41, isPrimary: true, clientX: x, clientY: y + dy, buttons, pressure: buttons ? 0.5 : 0 }));
		send("pointermove", x0, -5, 0); await frame();
		send("pointerdown", x0, -5, 1);
		for (let i = 1; i <= 8; i++) { send("pointermove", x0 + i * 8, i % 2 ? 5 : -5, 1); await frame(); }
		send("pointerup", x0 + 64, -5, 0);
		await frames(450);
	},
	async land() {
		const was = { ms: Math.round(performance.now() - askedAt), waits: claimAnchorHeldForTest(overlay()), preview: !!overlay().pinchPreview, k: overlay().pinchScaleNow as number, pan: overlay().panY() as number, scroll: view.scrollDOM.scrollTop };
		view.dispatch({ changes: { from: 0, insert: `---\nhandwriting-page-id: ${asked}\n---\n` } });
		delete overlay().wheelZoomRun.endIfQuiet;
		await frame(); await frame();
		return was;
	},
	frame,
	rest: (ms: number) => frames(ms),
	bar: (by: number) => overlay().zoomNoteBy(by) as boolean,
	async wheel(x: number, y: number) {
		overlay().wheelZoomRun.endIfQuiet = () => null;
		for (let i = 0; i < 5; i++) { view.scrollDOM.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, ctrlKey: true, deltaY: 40, deltaMode: 0, clientX: x, clientY: y })); await frame(); }
	},
	read(text: string) {
		const box = word(text), painted = ink();
		return { k: overlay().pinchScaleNow as number, line: box ? (box.t - view.documentTop) / overlay().scale : null, store: inlineInk.strokes(PATH)[0]!.bbox.y, saved: saved ? parsePage(saved, pageId!).data.strokes[0]!.bbox.y : null,
			strokes: inlineInk.strokes(PATH).length, painted: box && painted ? (painted.t + painted.b) / 2 - (box.t + box.b) / 2 : null, text: view.state.doc.toString(), page: saved, id: pageId };
	},
};

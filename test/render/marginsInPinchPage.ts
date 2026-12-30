import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { computeBBox, type InkStroke } from "../../src/ink/Stroke";
import { attachEmbedInkOnceReady } from "../../src/inline/EmbedInk";
import * as Ink from "../../src/inline/InkOverlay";
import { noteCameras } from "../../src/inline/NoteCamera";
import { setPenInk } from "../../src/inline/PenInk";
import { setPenOnly } from "../../src/inline/PenOnlyTouch";
import { setTipMode } from "../../src/inline/TipMode";
import { PdfInkController } from "../../src/pdf/PdfInkController";
import { editorInfoField, Platform } from "./iphoneObsidianStub";
import { installHostDom } from "./penMarks";

Object.assign(Platform, { isMobile: false, isDesktop: true, isIosApp: false, isDesktopApp: true, isMobileApp: false, isPhone: false, isWin: true });
installHostDom();
Object.defineProperty(Document.prototype, "win", { configurable: true, get(this: Document) { return this.defaultView; } });

export type Mount = { readable: boolean; canvas: boolean; paneX: number; paneW: number; paneH: number; camera?: { zoom: number; left: number; top: number } };
export type Read = {
	k: number; live: boolean; glide: boolean;
	from: number;
	edge: [number, number] | null;
	text: number; top: number;
	pane: [number, number]; scroll: [number, number];
};

const PATH = "notes/long note.md", LINES = 300;
const SAY = ["By eight the market is loud. Crates come up the steps two at a time, somebody counts them aloud, and the ice under the fish has already begun to run.",
	"A school class crosses the bridge in pairs. The teacher stops halfway to show them the tide marks on the pillar, and one boy writes the numbers down.",
	"At noon the wind drops and the flags hang straight down. The old men move their chairs into the shade of the net store, where the talk is slow."];
const TEXT = Array.from({ length: LINES }, (_, i) => (i % 20 === 0 ? `Part ${i / 20 + 1}` : i % 2 ? "" : SAY[(i / 2) % 3]!)).join("\n");

let view: EditorView, pane: HTMLElement, content: HTMLElement, mounted: Mount;
const O = (): any => [...Ink.instances].find(o => o.view === view);
const frame = () => new Promise<void>(r => requestAnimationFrame(() => r()));
const frames = async (n: number) => { for (let i = 0; i < n; i++) await frame(); };
const r3 = (v: number) => Math.round(v * 1000) / 1000;

function middleLine(): HTMLElement {
	const sr = view.scrollDOM.getBoundingClientRect(), mid = (sr.top + sr.bottom) / 2;
	const lines = Array.from(view.contentDOM.querySelectorAll<HTMLElement>(".cm-line")).filter(l => l.textContent);
	return lines.find(l => l.textContent!.length > 20 && l.getBoundingClientRect().bottom > mid) ?? lines.pop() ?? view.contentDOM;
}
function read(): Read {
	const o = O(), s = view.scrollDOM, sr = s.getBoundingClientRect(), scale = sr.width / (s.offsetWidth || 1), range = document.createRange();
	range.selectNodeContents(middleLine());
	const left = sr.left + s.clientLeft * scale, page = s.querySelector(".handwriting-regular-page")?.getBoundingClientRect(), glide = o.overscrollBounceReadout();
	return {
		k: o.pinchScaleNow, live: !!o.pinchPreview, glide: glide.active, from: glide.active ? r3(glide.fromX) : 0,
		edge: page && page.width > 0 ? [r3(page.left), r3(page.right)] : null, text: r3(range.getBoundingClientRect().left), top: r3(view.contentDOM.getBoundingClientRect().top),
		pane: [r3(left), r3(left + s.clientWidth * scale)], scroll: [s.scrollLeft, s.scrollTop],
	};
}

let log: Read[] | null = null;
const after = new MessageChannel();
let stood = new Set<string>();
after.port1.onmessage = () => { if (log) { log.push(read()); if (other) stood.add(otherBoxes()); } };
const tick = () => { if (!log) return; after.port2.postMessage(0); requestAnimationFrame(tick); };

function editor(parent: HTMLElement, h: number, readable: boolean): EditorView {
	const app = { commands: { executeCommandById: () => false }, vault: { getConfig: (k: string) => (k === "readableLineLength" ? readable : undefined) } };
	const v = new EditorView({ parent, state: EditorState.create({ doc: TEXT, extensions: [EditorView.lineWrapping, editorInfoField.init(() => ({ app, file: { path: PATH }, editor: {} }) as any), Ink.inkOverlayExtension(),
		EditorView.theme({ "&": { width: "100%", height: `${h}px` }, ".cm-scroller": { overflowY: "auto", overflowX: "hidden" }, ".cm-content": { fontSize: "12px", lineHeight: "1.5" } })] }) });
	const sizer = document.createElement("div"), container = document.createElement("div");
	sizer.className = "cm-sizer"; container.className = "cm-contentContainer";
	v.scrollDOM.insertBefore(sizer, v.contentDOM); sizer.appendChild(container); container.appendChild(v.contentDOM);
	return v;
}
async function open(m: Mount): Promise<void> {
	mounted = m;
	pane = content.appendChild(document.createElement("div"));
	pane.className = "markdown-source-view mod-cm6" + (m.readable ? " is-readable-line-width" : "");
	pane.style.cssText = `position:absolute;left:${m.paneX}px;top:40px;width:${m.paneW}px;height:${m.paneH}px;overflow:hidden`;
	view = editor(pane, m.paneH, m.readable);
	for (let i = 0; i < 60 && !O(); i++) await frame();
	if (!O()) throw new Error("no overlay");
	await frames(20);
}

async function mount(m: Mount): Promise<Read> {
	setPenInk(true); Ink.setScrollExpansionEnabled(m.canvas); (Ink as any).setRegularNoteZoomEnabled?.(true); Ink.setInlineTool("pen");
	Ink.inlineInk.attachHost({ readPageId: () => "long-note", claimId: async () => ({ pageId: "long-note" }), loadSidecar: async () => null, scheduleSidecar: () => {}, scheduleSidecarNow: async () => {}, notify: () => {} } as any);
	if (m.camera) noteCameras.save(PATH, m.camera);
	content = document.body.appendChild(document.createElement("div")); content.className = "view-content";
	await open(m);
	if (!m.camera) view.scrollDOM.scrollTop = 1200;
	await frames(20);
	return read();
}

async function reopen(w: number): Promise<Read> {
	view.destroy(); pane.remove();
	await frames(5);
	await open({ ...mounted, paneW: w });
	return read();
}

let other: HTMLElement | null = null;
async function beside(kind: "editor" | "reading" | "pdf", x: number, w: number): Promise<void> {
	other = content.appendChild(document.createElement("div"));
	other.style.cssText = `position:absolute;left:${x}px;top:40px;width:${w}px;height:${mounted.paneH}px;overflow:hidden`;
	if (kind === "editor") {
		other.className = pane.className;
		editor(other, mounted.paneH, mounted.readable).scrollDOM.scrollTop = 1200;
	} else if (kind === "reading") {
		const root = other.createDiv({ cls: "markdown-preview-view markdown-rendered" }), sizer = root.createDiv({ cls: "markdown-preview-sizer markdown-preview-section" });
		root.style.cssText = `height:${mounted.paneH}px;overflow:auto;font-size:12px;line-height:1.5`;
		TEXT.split("\n").forEach((text, i) => {
			if (!text) return;
			const el = sizer.createDiv({ cls: "el-p" });
			el.createEl("p", { text });
			attachEmbedInkOnceReady(el, sizer, PATH, () => Ink.inlineInk.strokes(PATH), undefined, false, { section: () => ({ text: TEXT, lineStart: i, lineEnd: i }), cached: () => null });
		});
		await frames(10);
		root.scrollTop = 1200;
	} else {
		const points = Array.from({ length: 21 }, (_, i) => ({ x: 100 + 15 * i, y: 200 + 5 * (i % 4), pressure: 0.5, t: i * 8 }));
		const saved: InkStroke[] = [{ id: "on-the-pdf", tool: "pen", color: "#000000", width: 6, points, bbox: computeBBox(points, 6), createdAt: 0, page: 1 }];
		const viewer = other.createDiv({ cls: "pdfViewer" });
		viewer.style.cssText = `position:relative;width:${w}px;height:${mounted.paneH}px;overflow:auto;background:#808080`;
		viewer.style.setProperty("--scale-factor", "0.4");
		for (let n = 1; n <= 3; n++) {
			const page = viewer.createDiv({ cls: "page" }), shown = page.createDiv({ cls: "canvasWrapper" }).createEl("canvas");
			page.setAttribute("data-page-number", String(n));
			page.style.cssText = "position:relative;margin:10px auto;width:240px;height:320px;background:#ffffff";
			shown.width = 240; shown.height = 320;
			shown.style.cssText = "display:block;width:240px;height:320px";
		}
		new PdfInkController(other, window, (n: number) => saved.filter(s => s.page === n), () => "a-pdf", () => saved, () => {}, () => {}, () => {}, () => {}, () => false, () => "lighten").mount();
	}
	await frames(60);
}
const otherBoxes = () => (other ? Array.from(other.querySelectorAll("*")).map(e => { const r = e.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map(r3).join(" "); }).join("|") : "");
const otherInk = () => (other ? Array.from(other.querySelectorAll("canvas")).map(c => {
	const d = c.width && c.height ? c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data : [];
	let h = 0x811c9dc5, painted = 0;
	for (let i = 0; i < d.length; i++) { h = Math.imul(h ^ d[i]!, 0x01000193) >>> 0; if (i % 4 === 3 && d[i]) painted++; }
	return `${c.width}x${c.height} ${painted} ${h.toString(16)}`;
}) : []);
const besideNow = () => ({ boxes: otherBoxes(), ink: otherInk() });

async function bar(k: number): Promise<Read> {
	const o = O();
	if (Math.abs(k / o.pinchScaleNow - 1) > 1e-6 && !o.zoomNoteBy(k / o.pinchScaleNow)) throw new Error(`the zoom bar refused ${k}`);
	await frames(10);
	return read();
}

async function wheel(dx: number, n: number, dy = 0): Promise<Read> {
	const r = view.scrollDOM.getBoundingClientRect(), x = (r.left + r.right) / 2, y = (r.top + r.bottom) / 2;
	for (let i = 0; i < n; i++) {
		const e = new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaX: dx, deltaY: dy, clientX: x, clientY: y });
		(document.elementFromPoint(x, y) ?? view.contentDOM).dispatchEvent(e);
		if (!e.defaultPrevented) { view.scrollDOM.scrollLeft += dx; view.scrollDOM.scrollTop += dy; }
		await frame();
	}
	await frames(40);
	return read();
}
async function ctrlWheel(x: number, y: number, deltaY: number, n: number): Promise<Read> {
	for (let i = 0; i < n; i++) {
		(document.elementFromPoint(x, y) ?? view.contentDOM).dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, ctrlKey: true, deltaY, clientX: x, clientY: y }));
		await frame();
	}
	await frames(120);
	return read();
}

async function contact(points: [number, number][], each = () => {}): Promise<void> {
	const send = (type: string, [x, y]: [number, number], buttons: number) => (document.elementFromPoint(x, y) ?? view.contentDOM).dispatchEvent(new PointerEvent(type, {
		bubbles: true, cancelable: true, pointerType: "pen", pointerId: 901, isPrimary: true, clientX: x, clientY: y, buttons, pressure: buttons ? 0.5 : 0 }));
	send("pointermove", points[0]!, 0); await frame();
	send("pointerdown", points[0]!, 1); await frame();
	each();
	for (const p of points.slice(1)) { send("pointermove", p, 1); await frame(); each(); }
	send("pointerup", points.at(-1)!, 0);
}
async function pen(points: [number, number][]): Promise<number> {
	const before = Ink.inlineInk.strokes(PATH).length;
	await contact(points);
	await frames(20);
	return Ink.inlineInk.strokes(PATH).length - before;
}
async function drag(points: [number, number][], penOnly = false): Promise<Read[]> {
	const stood: Read[] = [];
	setTipMode(penOnly ? "nib" : "pan"); setPenOnly(penOnly);
	await contact(points, () => stood.push(read()));
	setTipMode("nib"); setPenOnly(false);
	await frames(90);
	return [...stood, read()];
}
async function widthUnderPen(points: [number, number][], w: number | null, tool: string): Promise<Record<"before" | "lift" | "rest", Read>> {
	setTipMode(tool === "hand" ? "pan" : "nib"); setPenOnly(tool === "pen only");
	const before = read();
	let n = 0;
	await contact(points, () => {
		if (++n !== Math.ceil(points.length / 2)) return;
		if (w === null) pane.classList.remove("is-readable-line-width"); else pane.style.width = `${w}px`;
	});
	const lift = read();
	setTipMode("nib"); setPenOnly(false);
	await frames(90);
	return { before, lift, rest: read() };
}
function ink(): { strokes: [number, number][]; drawn: [number, number] | null } {
	const o = O(), text = read().text, at = (x: number) => r3(text + x * (o.fontZoom || 1) * o.cssScale);
	const strokes = Ink.inlineInk.strokes(PATH).map((s: any) => { const xs = s.points.map((p: any) => p.x as number); return [at(Math.min(...xs)), at(Math.max(...xs))] as [number, number]; });
	const c = o.committedCanvas as HTMLCanvasElement, d = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data, r = c.getBoundingClientRect();
	let lo = c.width, hi = -1;
	for (let i = 3; i < d.length; i += 4) if (d[i]! > 40) { const x = ((i - 3) / 4) % c.width; if (x < lo) lo = x; if (x > hi) hi = x; }
	return { strokes, drawn: hi < 0 ? null : [r3(r.left + lo * r.width / c.width), r3(r.left + (hi + 1) * r.width / c.width)] };
}

(window as any).margins = {
	mount, reopen, read, bar, wheel, ctrlWheel, pen, drag, ink, beside, besideNow, stood: () => [...stood],
	record: () => { log = []; stood = new Set(); requestAnimationFrame(tick); },
	taken: () => { const l = log ?? []; log = null; return l; },
	rest: async (n = 90) => { await frames(n); return read(); },
	caret: () => { view.focus(); view.dispatch({ selection: { anchor: view.posAtDOM(middleLine()) } }); },
	widthUnderPen,
	widthNow: (w: number) => { pane.style.width = `${w}px`; },
	width: async (w: number) => { pane.style.width = `${w}px`; await frames(30); return read(); },
};

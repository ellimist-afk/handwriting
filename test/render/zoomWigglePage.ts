import { EditorState, StateField } from "@codemirror/state";
import { Decoration, EditorView, WidgetType, type DecorationSet } from "@codemirror/view";
import * as Ink from "../../src/inline/InkOverlay";
import { setInkColorHex } from "../../src/ink/InkColor";
import { setPenInk } from "../../src/inline/PenInk";
import { WHEEL_ZOOM_QUIET_MS } from "../../src/inline/WheelZoom";
import { parsePage, serializePage } from "../../src/model/PageData";
import { installObsidianDom } from "./obsidianDom";
import { editorInfoField, Platform, setBrowserEditorInfo } from "./iphoneObsidianStub";

Object.assign(Platform, { isMobile: false, isDesktop: true, isIosApp: false, isDesktopApp: true, isMobileApp: false, isPhone: false, isWin: true });
installObsidianDom();

export type Note = "plain" | "tall" | "between" | "far" | "long" | "end" | "wide" | "short" | "sideways" | "deep";

const FONT = (() => { const c = document.createElement("canvas").getContext("2d")!; c.font = "16px monospace"; return c.measureText("H").width; })();
const SPACING = (window as any).wiggleNarrow ? 8 - FONT : 0, GLYPH = FONT + SPACING;
const PATH = "zoom-wiggle.md", LINE_H = 24, TEXT = "    HHHHHHHH", WIDE = TEXT.padEnd(Math.ceil(1372 / GLYPH)) + "HHHHHHHH";
let MID = 200, SPAN = 3;
const LONG = Array.from({ length: 20 }, (_, i) => `word${i} amino acid`).join(" ");
const LONG_AT = [190, 206];
const TABLE_AT = 185, PICTURE_AT = 178;
const INK_X0 = 130, INK_X1 = 230, WIDE_X0 = 1250;
const FOCAL_X = 77;
const AHEAD_MS = 60_000;
const TOUCHPAD_K = 0.005, CLICK_PX = 100;

const ids = new Map<string, string>(), sidecars = new Map<string, string>();
const save = (id: string, page: any): void => { sidecars.set(id, serializePage(page)); };
Ink.inlineInk.attachHost({
	readPageId: (p: string) => ids.get(p) ?? null, claimId: async (p: string, id: string) => { ids.set(p, id); return { pageId: id }; },
	loadSidecar: async (id: string) => (sidecars.has(id) ? parsePage(sidecars.get(id)!, id) : null),
	scheduleSidecar: save, scheduleSidecarNow: async (id: string, p: any) => save(id, p), notify: () => {},
} as any);

let view: EditorView, repaints = 0;
let asked: number[][] = [];
const sheet = document.head.appendChild(document.createElement("style"));
const O = (): any => Ink.overlayForPath(PATH);
const frame = () => new Promise<void>(r => requestAnimationFrame(() => r()));
const frames = async (n: number) => { for (let i = 0; i < n; i++) await frame(); };

const lineEls = () => Array.from(view.contentDOM.querySelectorAll<HTMLElement>(".cm-line"));
const numberOf = (el: HTMLElement) => view.state.doc.lineAt(view.posAtDOM(el)).number - 1;
const elOf = (n: number) => { const el = lineEls().find(e => numberOf(e) === n); if (!el) throw new Error(`line ${n} is not in the page`); return el; };
function place(el: HTMLElement) {
	const range = document.createRange(); range.selectNodeContents(el);
	const r = el.getBoundingClientRect();
	return { top: r.top, height: r.height, left: range.getBoundingClientRect().left };
}
function under(x: number, y: number): Element {
	const el = document.elementFromPoint(x, y), p = view.scrollDOM.getBoundingClientRect();
	if (!el || !view.scrollDOM.contains(el)) throw new Error(`x ${x}, y ${y} misses the note: the pane goes from x ${p.left} to ${p.right} and from y ${p.top} to ${p.bottom}, and ${el ? el.tagName.toLowerCase() + "." + el.className : "nothing"} is there`);
	return el;
}
const wrapped = () => LONG_AT.map(n => {
	const el = lineEls().find(e => numberOf(e) === n);
	if (!el) return null;
	const range = document.createRange(); range.selectNodeContents(el);
	return new Set(Array.from(range.getClientRects()).filter(r => r.width > 0).map(r => Math.round(r.top))).size;
});
const formNow = () => (view.dom.style.transform.includes("scale(") ? "transform" : "zoom");
const outNow = (dom = view.dom) => /translate\(0\.001px[^)]*\)/.exec(dom.style.transform)?.[0] ?? "";
const leanNow = () => {
	const b = /matrix\(1, ?(-?[\d.e-]+),/.exec(view.dom.querySelector<HTMLElement>(".cm-sizer")?.style.transform ?? "")?.[1];
	return b === undefined ? 0 : Math.round(Number(b) * view.dom.getBoundingClientRect().width / view.dom.offsetWidth * 1e5) / 1e5;
};
const paperNow = (dom = view.dom) => { const el = dom.querySelector<HTMLElement>(".handwriting-paper-preview"); return el ? getComputedStyle(el).willChange : "none"; };
const lineNow = (dom = view.dom) => {
	const v = [...(dom.querySelector<HTMLElement>(".handwriting-paper-preview")?.style.backgroundImage ?? "").matchAll(/(-?[\d.]+)px/g)].map(m => Number(m[1]));
	return v.length < 4 ? "" : ((v[3]! - v[2]!) * (O().pinchScaleNow as number) * devicePixelRatio).toFixed(3);
};
const hintNow = () => view.dom.style.willChange + (view.dom.querySelector<HTMLElement>(".cm-sizer")?.style.willChange ?? "");

function state() {
	const o = O(), host = view.dom, sizer = host.querySelector<HTMLElement>(".cm-sizer"), pane = view.scrollDOM.getBoundingClientRect();
	const lines = lineEls().map(el => ({ el, n: numberOf(el) })).filter(l => Math.abs(l.n - MID) <= SPAN).map(l => ({ n: l.n, ...place(l.el) }));
	return {
		repaints, live: !!o.pinchPreview, k: o.pinchScaleNow as number, form: formNow(), hint: hintNow(), lean: leanNow(), out: outNow(), paper: paperNow(), line: lineNow(),
		host: [host.style.zoom, host.style.transform, host.style.width, host.style.height], pan: sizer?.style.transform ?? "", ink: (o.inkLayer?.style.transform ?? "") as string,
		scroll: [view.scrollDOM.scrollLeft, view.scrollDOM.scrollTop], pane: { top: pane.top, bottom: pane.bottom, left: pane.left, right: pane.right },
		lines, read: 2 * SPAN + 1, wrapped: wrapped(), strokes: Ink.inlineInk.strokes(PATH).length,
	};
}

let drawn: string | null = null;
function picture(): string {
	if (drawn) return drawn;
	const c = document.createElement("canvas"); c.width = 800; c.height = 500;
	const ctx = c.getContext("2d")!;
	for (let i = 0; i < 400; i++) { ctx.fillStyle = `hsl(${i * 37 % 360} 60% ${40 + i % 40}%)`; ctx.fillRect(i * 131 % 800, i * 89 % 500, 60, 40); }
	return drawn = c.toDataURL("image/png");
}
type What = "table" | "picture" | "photo" | "wide table" | "wide code";
class Block extends WidgetType {
	what: What;
	constructor(what: What) { super(); this.what = what; }
	eq(o: Block) { return o.what === this.what; }
	toDOM() {
		const block = document.createElement("div");
		if (this.what === "wide table" || this.what === "wide code") {
			const table = this.what === "wide table", box = block.appendChild(document.createElement(table ? "div" : "pre"));
			block.className = `cm-embed-block markdown-rendered ${table ? "cm-table-widget" : "cm-preview-code-block"}`; box.style.cssText = "overflow-x:auto;margin:0;font:16px/24px monospace;overflow-wrap:normal;word-break:normal;white-space:pre";
			if (!table) box.appendChild(document.createElement("code")).textContent = Array.from({ length: 5 }, () => "HHHHHHHH ".repeat(20)).join("\n");
			else for (let i = 0, body = box.appendChild(document.createElement("table")).appendChild(document.createElement("tbody")); i < 5; i++) { const tr = body.appendChild(document.createElement("tr")); for (let c = 0; c < 16; c++) { const td = tr.appendChild(document.createElement("td")); td.textContent = "HHHHHHHH"; td.style.whiteSpace = "pre"; } }
			return block;
		}
		if (this.what !== "table") {
			block.className = "internal-embed media-embed image-embed is-loaded";
			if (this.what === "picture") block.appendChild(document.createElement("div")).style.cssText = "width:400px;height:300px;background:#dcdcdc";
			else { const img = block.appendChild(document.createElement("img")); img.style.cssText = "width:400px;height:250px"; img.src = picture(); }
			return block;
		}
		block.className = "cm-embed-block cm-table-widget markdown-rendered";
		const body = block.appendChild(document.createElement("table")).appendChild(document.createElement("tbody"));
		for (let i = 0; i < 8; i++) { const tr = body.appendChild(document.createElement("tr")); for (const cell of [`part ${i}`, "amino acid", "two words"]) tr.appendChild(document.createElement("td")).textContent = cell; }
		return block;
	}
}
const CODE = "const amino = acids.map((a, i) => a.mass * weights[i] + 0.5);";
const longAt = (n: number) => (Math.abs(n - MID) < 12 ? "" : n % 60 === 5 ? "table" : n % 25 === 3 ? "photo" : n % 40 < 8 ? "code" : "");
const blocksOf = (note: Note) => StateField.define<DecorationSet>({
	create: s => {
		if (note === "tall") return Decoration.set(([[PICTURE_AT, "picture"], [TABLE_AT, "table"]] as const).map(([n, what]) => { const l = s.doc.line(n + 1); return Decoration.replace({ widget: new Block(what), block: true }).range(l.from, l.to); }));
		if (note === "sideways") return Decoration.set(([[MID - 4, "wide table"], [MID + 4, "wide code"]] as const).map(([n, what]) => { const l = s.doc.line(n + 1); return Decoration.replace({ widget: new Block(what), block: true }).range(l.from, l.to); }));
		if (note === "between" || note === "far" || note === "end") return Decoration.set([...(note === "far" ? [10] : []), MID - 4, MID + 4].map(n => { const l = s.doc.line(n + 1); return Decoration.replace({ widget: new Block("table"), block: true }).range(l.from, l.to); }));
		const out: any[] = [];
		for (let n = 0; n < s.doc.lines; n++) {
			const what = longAt(n), l = s.doc.line(n + 1);
			if (what === "code") {
				out.push(Decoration.line({ class: "HyperMD-codeblock" }).range(l.from));
				for (const m of l.text.matchAll(/[A-Za-z]+/g)) out.push(Decoration.mark({ class: "cm-hmd-codeblock cm-variable" }).range(l.from + m.index, l.from + m.index + m[0].length));
			} else if (what) out.push(Decoration.replace({ widget: new Block(what as "table" | "photo"), block: true }).range(l.from, l.to));
		}
		return Decoration.set(out, true);
	},
	update: v => v,
	provide: f => EditorView.decorations.from(f),
});

const stateOf = (doc: string, path: string, note: Note) => EditorState.create({ doc, extensions: [
	editorInfoField.init(() => infoOf(path)),
	EditorView.lineWrapping, Ink.inkOverlayExtension(), note === "plain" || note === "wide" || note === "short" || note === "deep" ? [] : blocksOf(note),
	EditorView.theme({ ".cm-content": { fontFamily: "monospace", ...(SPACING ? { letterSpacing: `${SPACING}px` } : {}), fontSize: "16px", lineHeight: `${LINE_H}px`, color: "#000000", caretColor: "transparent" } }),
] });
const infoOf = (path: string) => ({ app: { commands: { executeCommandById: () => false } }, file: { path }, editor: {} }) as any;

async function mount(regular: boolean, note: Note, kept?: [string, string]) {
	if (kept) { ids.set(PATH, kept[0]); sidecars.set(kept[0], kept[1]); }
	if (note === "short") { MID = 1; SPAN = 1; }
	setPenInk(true); Ink.setScrollExpansionEnabled(!regular);
	if (regular) (Ink as any).setRegularNoteZoomEnabled?.(true);
	Ink.setInlineTool("pen"); setInkColorHex("pen", "#0000ff"); Ink.setInkSizeMult("pen", 4);
	const doc = Array.from({ length: note === "long" ? 3000 : note === "end" ? MID + 8 : note === "short" ? 3 : note === "deep" ? 1240 : 400 }, (_, i) => ((note !== "deep" && LONG_AT.includes(i)) || (note === "end" && i < MID - 10 && i % 7 === 0) ? LONG : note === "long" && longAt(i) === "code" ? CODE : note === "wide" ? WIDE : TEXT)).join("\n");
	const host = document.body.appendChild(document.createElement("div")); host.className = "markdown-source-view mod-cm6 wiggle-host";
	view = new EditorView({ parent: host, state: stateOf(doc, PATH, note) });
	const sizer = document.createElement("div"), container = document.createElement("div");
	sizer.className = "cm-sizer"; container.className = "cm-contentContainer";
	view.scrollDOM.insertBefore(sizer, view.contentDOM); sizer.appendChild(container); container.appendChild(view.contentDOM);
	if (note === "end") view.contentDOM.style.setProperty("padding-bottom", "360px", "important");
	await frames(12);
	const o = O();
	if (!o) throw new Error("no overlay");
	const repaint = o.repaint;
	o.repaint = function (...a: unknown[]) { repaints++; return repaint.apply(this, a); };
	const extent = o.updateExtent;
	o.updateExtent = function (...a: any[]) { if (a[1]) asked.push([a[1].left - view.scrollDOM.scrollLeft, a[1].top - view.scrollDOM.scrollTop]); return extent.apply(this, a); };
	const s = view.scaleY;
	view.scrollDOM.scrollTop = view.lineBlockAt(view.state.doc.line(MID + 1).from).top / s; await frames(8);
	for (let i = 0; i < 4; i++) {
		const pane = view.scrollDOM.getBoundingClientRect(), r = place(elOf(MID));
		view.scrollDOM.scrollTop = Math.round(view.scrollDOM.scrollTop + (r.top + r.height / 2 - (pane.top + pane.bottom) / 2) / s); await frames(8);
	}
	const from = note === "wide" ? [INK_X0, WIDE_X0] : [INK_X0];
	if (!kept) for (const x0 of from) for (let n = MID - SPAN; n <= MID + SPAN; n++) {
		const r = place(elOf(n)), y = r.top + r.height / 2;
		const pen = (type: string, x: number, buttons: number) => under(r.left + x * s, y).dispatchEvent(new PointerEvent(type, {
			bubbles: true, cancelable: true, pointerType: "pen", pointerId: 901, isPrimary: true, clientX: r.left + x * s, clientY: y, buttons, pressure: buttons ? 0.5 : 0 }));
		const x1 = x0 + INK_X1 - INK_X0;
		pen("pointerdown", x0, 1);
		for (let x = x0 + 10; x <= x1; x += 10) { await frame(); pen("pointermove", x, 1); }
		await frame(); pen("pointerup", x1, 0);
		await frames(4);
	}
	await frames(30);
	const long = Ink.inlineInk.strokes(PATH).map(s => Math.round(s.points.at(-1)!.x - s.points[0]!.x));
	if (!kept && (long.length !== from.length * (2 * SPAN + 1) || long.some(px => px < 90))) throw new Error(`the page's own strokes are ${long.join(", ")} px long, not one of ${INK_X1 - INK_X0} on every line that is read: a picture would miss the short ones`);
	return { dpr: devicePixelRatio, canvas: !!o.canvasMode, glyph: GLYPH, strokes: Ink.inlineInk.strokes(PATH).length,
		blocks: [".cm-table-widget", ".image-embed"].map(q => { const b = view.contentDOM.querySelector<HTMLElement>(q); return b ? Math.round(b.offsetHeight) : 0; }) };
}

let g: { by: "pinch" | "wheel"; cx: number; cy: number; from: number; to: number; steps: number } | null = null;
const event = (type: string) => new PointerEvent(type, { pointerId: 912, pointerType: "touch" });
const fingers = (spread: number) => { const t = O().router.touchPos; t.set(911, { x: g!.cx - spread / 2, y: g!.cy }); t.set(912, { x: g!.cx + spread / 2, y: g!.cy }); };
const ratioAt = (i: number) => 1 + (g!.to / g!.from - 1) * i / g!.steps;
let zoomedAt = 0;
const wheel = (deltaY: number, x: number, y: number) => {
	const e = new WheelEvent("wheel", { bubbles: true, cancelable: true, ctrlKey: true, deltaY, deltaMode: 0, clientX: x, clientY: y });
	const el = under(x, y);
	zoomedAt = performance.now(); el.dispatchEvent(e);
	O().wheelZoomRun.lastAt = zoomedAt + AHEAD_MS;
	return e.defaultPrevented;
};
const letGo = () => { O().wheelZoomRun.lastAt = zoomedAt; };

async function begin(by: "pinch" | "wheel", to: number, steps: number, corner = false) {
	const o = O(), p = view.scrollDOM.getBoundingClientRect(), r = corner ? { left: p.left - FOCAL_X * o.pinchScaleNow, top: p.top, height: 0 } : place(elOf(MID)), from = o.pinchScaleNow as number;
	g = { by, cx: r.left + FOCAL_X * from, cy: r.top + r.height / 2, from, to, steps };
	under(g.cx, g.cy);
	if (by === "pinch") { fingers(300); o.router.beginPinch(event("pointerdown")); await frames(2); }
	return { ...state(), cx: g.cx, cy: g.cy };
}

function hold() { O().pinchScrollAt = performance.now() + AHEAD_MS; return state(); }

async function step(i: number) {
	if (g!.by === "pinch") { fingers(300 * ratioAt(i)); O().router.updatePinch(event("pointermove")); }
	else wheel(-Math.log(ratioAt(i) / ratioAt(i - 1)) / TOUCHPAD_K, g!.cx, g!.cy);
	await frames(3);
	return hold();
}

let track: { y: number; pan: number }[] = [], tracking = false;
function follow() {
	track = []; tracking = true;
	const live = () => !!O().pinchPreview, next = () => requestAnimationFrame(() => { const was = live(); setTimeout(() => one(was)); });
	const one = (was: boolean) => { const el = lineEls().find(e => numberOf(e) === MID), r = el && place(el); if (r && was === live()) track.push({ y: r.top + r.height / 2, pan: O().viewportPan.y }); if (r && track.length < 90) next(); else tracking = false; };
	next();
}
async function followed() { while (tracking) await frame(); return track; }

async function lift() {
	const o = O();
	follow();
	o.pinchScrollAt = performance.now() - 1000;
	if (g!.by === "pinch") { o.router.endPinch(event("pointerup"), { x: g!.cx, y: g!.cy }); o.router.touchPos.clear(); }
	else { o.wheelZoomRun.lastAt = performance.now() - 1000; for (let i = 0; i < 120 && o.wheelZoomRun.isLive; i++) await frame(); }
	g = null;
	await frames(3);
	return state();
}

async function clicks(n: number, quick: boolean) {
	const o = O(), p = view.scrollDOM.getBoundingClientRect(), seen: string[] = [formNow()];
	const paintedFrame = async () => { await frame(); await new Promise(r => setTimeout(r)); const now = formNow(); if (now !== seen.at(-1)) seen.push(now); };
	const moves = () => o.wheelZoomRun.isLive || !!o.pinchPreview || !!o.bounceState || !!o.pinchGive || o.getNoteViewportState().busy;
	const toRest = async () => { letGo(); for (let i = 0; i < 600 && moves(); i++) await paintedFrame(); for (let i = 0; i < 4; i++) await paintedFrame(); };
	let zoomed = 0;
	for (let i = 0; i < n; i++) {
		const was = o.pinchScaleNow, took = wheel(i < n / 2 ? CLICK_PX : -CLICK_PX, p.left + FOCAL_X, (p.top + p.bottom) / 2);
		await paintedFrame();
		if (took && o.pinchScaleNow !== was) zoomed++;
		if (!quick || i === n - 1) await toRest();
	}
	return { seen, zoomed, rests: !moves() };
}

let pen: { down: number; into: number; done: number; frame: number; first: { at: number; frame: number; call: string } | null; tail: number | null; live: boolean; glide: boolean; form: string; hint: string; formAfter: string; hintAfter: string; nib: { x: number; y: number; k: number }; entry: Record<string, number> | null } | null = null;
let ticks = 0, tickAt = 0;
function watchPen() {
	const o = O();
	pen = null; ticks = 0;
	const tick = (t: number) => { ticks++; tickAt = t; requestAnimationFrame(tick); };
	requestAnimationFrame(tick);
	window.addEventListener("pointerdown", e => {
		if (e.pointerType !== "pen") return;
		const r = place(elOf(MID)), k = o.pinchScaleNow as number, nib = { x: (e.clientX - r.left) / k, y: (e.clientY - r.top - r.height / 2) / k, k };
		pen = { nib, down: performance.now(), into: performance.now() - tickAt, done: NaN, frame: ticks, first: null, tail: null, live: !!o.pinchPreview, glide: !!o.bounceState || !!o.pinchGive, form: formNow(), hint: hintNow(), formAfter: "", hintAfter: "", entry: null };
		setTimeout(() => { if (pen && Number.isNaN(pen.done)) pen.done = performance.now(); });
	}, { capture: true });
	const seen = new WeakSet<object>();
	for (const [name, c] of [["wet", o.wetCanvas], ["tile", o.wetTileCanvas], ["tail", o.tailCanvas]] as [string, HTMLCanvasElement][]) {
		const ctx = c.getContext("2d") as any;
		if (!ctx || seen.has(ctx)) continue;
		seen.add(ctx);
		for (const call of ["stroke", "fill", "drawImage", "fillRect"]) { const was = ctx[call]; ctx[call] = function (...a: unknown[]) { if (pen && name === "tail") pen.tail ??= performance.now(); else if (pen && !pen.first) pen.first = { at: performance.now(), frame: ticks, call: `${name} ${call}` }; return was.apply(this, a); }; }
	}
	new PerformanceObserver(l => { for (const e of l.getEntries() as any[]) if (e.name === "pointerdown" && pen) pen.entry = { start: e.startTime, begun: e.processingStart, ended: e.processingEnd, shown: e.startTime + e.duration }; }).observe({ type: "event", durationThreshold: 16, buffered: true } as any);
}
async function penSaid(strokes: number) {
	await frames(20);
	if (pen) { pen.formAfter = formNow(); pen.hintAfter = hintNow(); }
	const all = Ink.inlineInk.strokes(PATH), on = all[SPAN]!.points, first = all.at(-1)!.points[0]!, unit = (all[2 * SPAN]!.points[0]!.y - all[0]!.points[0]!.y) / (2 * SPAN * LINE_H);
	const off = pen && all.length > strokes ? { x: ((first.x - on[0]!.x) / unit + INK_X0 - pen.nib.x) * pen.nib.k, y: ((first.y - on[0]!.y) / unit - pen.nib.y) * pen.nib.k } : null;
	return { ...pen, off, saved: all.length - strokes };
}
type Aim = number | [number, number];
const aimEl = (at: Aim) => (typeof at === "number" ? elOf(at) : view.contentDOM.querySelectorAll(".cm-table-widget")[at[0]]!.querySelectorAll("tr")[at[1]]!.cells[1]!);
let aims: { live: boolean; form: string; k: number; off: number; at: number; y: number; after: number }[] = [];
let painted: { at: number; k: number; y: number }[] = [], watching = false;
function aimAt(aim: Aim) {
	const r = place(aimEl(aim)), o = O(), k = o.pinchScaleNow as number;
	window.addEventListener("pointerdown", e => {
		if (e.pointerType !== "pen") return;
		const l = place(aimEl(aim)), k = o.pinchScaleNow as number, at = performance.now(), last = painted.at(-1), y = last && last.at > zoomedAt && last.k === k ? last.y : l.top + l.height / 2;
		aims.push({ live: !!o.pinchPreview, form: formNow(), k, off: (e.clientY - y) / k, at, y, after: at - zoomedAt });
	}, { capture: true, once: true });
	under(r.left + 300 * k, r.top + r.height / 2);
	return { x: r.left + 300 * k, y: r.top + r.height / 2 };
}
function aimed() {
	const all = Ink.inlineInk.strokes(PATH), [a, b] = all.slice(-2).map(s => s.points[0]!.y), unit = (all[2 * SPAN]!.points[0]!.y - all[0]!.points[0]!.y) / (2 * SPAN * LINE_H);
	return { aims, strokes: all.length, file: ((a! - b!) / unit - (aims[0]!.off - aims[1]!.off)) * aims[1]!.k };
}
async function run(by: "pinch" | "wheel" | "none", to: number, steps: number, drift = 0, aim: Aim | null = null) {
	if (by !== "none") await begin(by, to, steps);
	const cx = g?.cx ?? 0, at: number[] = [];
	for (let i = 1; i <= steps; i++) {
		if (by === "pinch") { g!.cx = cx + drift * i / steps; fingers(300 * ratioAt(i)); O().router.updatePinch(event("pointermove")); }
		else if (by === "wheel") wheel(-Math.log(ratioAt(i) / ratioAt(i - 1)) / TOUCHPAD_K, cx, g!.cy);
		await frame();
		at.push(performance.now());
	}
	const pane = view.scrollDOM.getBoundingClientRect();
	under(pane.left + pane.width * 0.6, pane.top + pane.height * 0.5);
	return { live: !!O().pinchPreview, form: formNow(), k: O().pinchScaleNow as number, at, x: pane.left + pane.width * 0.6, y: pane.top + pane.height * 0.5, ...(aim === null ? {} : aimAt(aim)), strokes: Ink.inlineInk.strokes(PATH).length };
}
async function quiet(by: "touchpad" | "click" | "clicks" | "bar", to: number, wait: number | null) {
	const o = O(), r = place(elOf(MID)), x = r.left + FOCAL_X * o.pinchScaleNow, y = r.top + r.height / 2;
	const look = () => {
		if (!watching) return;
		const l = lineEls().find(e => numberOf(e) === MID), p = l ? place(l) : null;
		painted.push({ at: performance.now(), k: o.pinchScaleNow, y: p ? p.top + p.height / 2 : NaN });
		requestAnimationFrame(() => setTimeout(look));
	};
	painted = []; watching = true; look();
	if (by === "touchpad") await run("wheel", to, 16);
	else if (by === "bar") { zoomedAt = performance.now(); if (!o.zoomNoteBy(to / o.pinchScaleNow)) throw new Error(`the zoom bar refused ${to}`); await frame(); }
	else for (let i = 0; i < (by === "click" ? 1 : 3); i++) { wheel(CLICK_PX, x, y); await frame(); }
	if (wait === null || wait >= WHEEL_ZOOM_QUIET_MS) letGo();
	await new Promise(done => setTimeout(done, Math.max(0, zoomedAt + (wait ?? 0) - performance.now())));
	return aimAt(MID);
}
function moved() {
	const c = aims[0] ?? painted.find(p => p.at > zoomedAt)!, all = painted.filter(p => p.at > c.at).map(p => Math.abs(p.y - c.y));
	painted = []; watching = false;
	return { most: Math.max(...all), frames: all.length };
}
const line = () => { const r = place(elOf(MID)); return { x: r.left, y: r.top + r.height / 2, k: O().pinchScaleNow as number }; };
const kept = () => { const id = ids.get(PATH)!; return [id, sidecars.get(id)!]; };
async function pastEnd(back: "pinch" | "bar") {
	const o = O(), s = view.scrollDOM, ends: number[] = [], tops: number[] = [];
	for (let i = 0; i < 4; i++) { s.scrollTop = s.scrollHeight; await frames(8); }
	for (const to of [0.6, 1]) {
		const p = s.getBoundingClientRect(), from = o.pinchScaleNow as number;
		if (to === 1 && back === "bar") { if (!o.zoomNoteBy(to / from)) throw new Error(`the zoom bar refused ${to}`); } else {
			g = { by: "pinch", cx: p.left + p.width / 2, cy: p.top + p.height * 0.9, from, to, steps: 24 };
			under(g.cx, g.cy);
			fingers(300); o.router.beginPinch(event("pointerdown")); await frame();
			for (let i = 1; i <= 24; i++) { fingers(300 * ratioAt(i)); o.router.updatePinch(event("pointermove")); await frame(); }
			await up(1);
		}
		await frames(60);
		ends.push(view.contentDOM.lastElementChild!.getBoundingClientRect().bottom - p.top); tops.push(view.lineBlockAt(view.state.doc.line(MID + 1).from).top / view.scaleY);
	}
	return { k: o.pinchScaleNow as number, ends, tops };
}
function offLines(on: Aim[] = []) {
	const o = O(), k = o.pinchScaleNow as number, top = view.contentDOM.getBoundingClientRect().top, all = Ink.inlineInk.strokes(PATH) as any[];
	return [...Array.from({ length: 2 * SPAN + 1 }, (_, i) => MID - SPAN + i), ...on].map((at, i) => {
		const el = typeof at === "number" ? lineEls().find(e => numberOf(e) === at) : aimEl(at);
		if (!el || !all[i]) return NaN;
		const r = place(el);
		return all[i].points[0].y + o.lineAnchorDy(all[i]) - (r.top + r.height / 2 - top) / k;
	});
}
function seven() {
	const p = view.scrollDOM.getBoundingClientRect(), off = offLines();
	return { off, pane: off.map((_, i) => {
		const n = MID - SPAN + i, b = view.lineBlockAt(view.state.doc.line(n + 1).from), r = lineEls().find(e => numberOf(e) === n)?.getBoundingClientRect() ?? { top: view.documentTop + b.top, bottom: view.documentTop + b.bottom };
		return r.bottom > p.top && r.top < p.bottom;
	}) };
}
async function slowlyUp(plant = "") {
	const s = view.scrollDOM, all: ReturnType<typeof seven>[] = [], low = () => { const p = s.getBoundingClientRect(), el = lineEls().find(e => numberOf(e) === MID), r = el && place(el); return !!r && r.top + r.height / 2 >= p.top + p.height / 2; };
	const now = () => {
		const is = seven(), how = is.pane[SPAN - 1] ? plant : "";
		if (how === "moved") for (const p of (Ink.inlineInk.strokes(PATH) as any[])[SPAN - 1].points) p.y += 1;
		else if (how === "undrawn") elOf(MID - 1).classList.replace("cm-line", "undrawn");
		else return is;
		plant = "";
		const then = seven();
		view.contentDOM.querySelector(".undrawn")?.classList.replace("undrawn", "cm-line");
		return then;
	};
	for (let i = 0; i < 400 && !low(); i++) { s.scrollTop -= 12; await frame(); await new Promise(r => setTimeout(r)); all.push(now()); }
	await frames(30); all.push(now());
	return all;
}
async function up(wait: number) {
	const o = O();
	if (g!.by === "pinch") { o.router.endPinch(event("pointerup"), { x: g!.cx, y: g!.cy }); o.router.touchPos.clear(); } else letGo();
	g = null;
	await frames(wait);
	return { glide: !!o.bounceState || !!o.pinchGive, k: o.pinchScaleNow as number };
}

async function bar(to: number) {
	const o = O();
	if (!o.zoomNoteBy(to / o.pinchScaleNow)) throw new Error(`the zoom bar refused ${to}`);
	await frames(40);
	return state();
}

async function cancel() { const o = O(); o.cancelZoomPreview(); o.router.touchPos.clear(); g = null; await frames(20); return state(); }

const room = () => { const o = O(), s = view.scrollDOM; return { spacer: [o.spacerLeft, o.spacerTop], ends: [s.scrollWidth, s.scrollHeight], scroll: [s.scrollLeft, s.scrollTop], asked: asked.splice(0) }; };
const oneForm = () => { O().liveFormOff = true; };
async function stand(k: number) {
	const o = O(), s = view.scrollDOM, r = place(elOf(MID)), p = s.getBoundingClientRect(), shown = o.cssScale as number, top = s.scrollTop + (r.top + r.height / 2 - p.top) / shown - p.height * o.pinchScaleNow / (shown * k) / 2;
	if (!o.commitCameraScale(k, { left: s.scrollLeft, top: Math.max(0, top) }, undefined, false, true)) throw new Error(`the note refused ${k}`);
	await frames(40);
	return state();
}
async function top() { view.scrollDOM.scrollTop = 0; await frames(12); return state(); }
const sideways = () => [".cm-table-widget td", ".cm-preview-code-block code"].map(q => {
	const el = view.contentDOM.querySelector<HTMLElement>(q)!, box = el.closest<HTMLElement>(".cm-embed-block")!.firstElementChild!, range = document.createRange();
	range.setStart(el.firstChild!, 0); range.setEnd(el.firstChild!, 8);
	const r = range.getBoundingClientRect();
	return { left: r.left, top: r.top, width: r.width, height: r.height, scrolls: box.scrollWidth - box.clientWidth };
});
function glyphs() {
	const p = view.scrollDOM.getBoundingClientRect();
	return lineEls().flatMap(el => {
		const n = numberOf(el), text = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode(), l = el.getBoundingClientRect();
		if (Math.abs(n - MID) > SPAN || !text || l.top < p.top || l.bottom > p.bottom) return [];
		return Array.from({ length: 8 }, (_, i) => { const r = document.createRange(); r.setStart(text, 4 + i); r.setEnd(text, 5 + i); const b = r.getBoundingClientRect(); return { at: `${n}.${i}`, ch: "H", left: b.left, right: b.right, top: l.top, bottom: l.bottom }; }).filter(b => b.left >= p.left && b.right <= p.right);
	});
}
function letters() {
	const p = view.scrollDOM.getBoundingClientRect(), r = document.createRange();
	return lineEls().flatMap(el => {
		const text = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode(), s = text?.textContent ?? "", n = numberOf(el);
		return !text || !LONG.startsWith(s) || s.length < 100 ? [] : Array.from(s).map((ch, i) => { r.setStart(text, i); r.setEnd(text, i + 1); const b = r.getBoundingClientRect(); return { at: `${n}.${i}`, ch, left: b.left, right: b.right, top: b.top, bottom: b.bottom }; })
			.filter(b => b.ch !== " " && b.left >= p.left && b.right <= p.right && b.top >= p.top && b.bottom <= p.bottom);
	});
}
const level = () => { const o = O(), write = o.writeTextPan; if (write) o.writeTextPan = function () { return write.call(this, null); }; };
const ipad = () => { Object.assign(Platform, { isMobile: true, isDesktop: false, isIosApp: true, isDesktopApp: false, isMobileApp: true, isTablet: true, isWin: false }); };
async function to(k: number) { fingers(300 * k / g!.from); O().router.updatePinch(event("pointermove")); await frames(3); return hold(); }
async function push(dx: number, dy: number) {
	const t = O().router.touchPos as Map<number, { x: number; y: number }>;
	for (const [id, p] of [...t]) t.set(id, { x: p.x + dx, y: p.y + dy });
	g!.cx += dx; g!.cy += dy;
	O().router.updatePinch(event("pointermove")); await frames(3); return hold();
}
async function leave(how: "file" | "state" | "close") {
	const dom = view.dom, sizer = dom.querySelector<HTMLElement>(".cm-sizer")!;
	if (how === "close") view.destroy();
	else if (how === "state") view.setState(stateOf("another note", "another.md", "plain"));
	else view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: "another note" }, effects: setBrowserEditorInfo.of(infoOf("another.md")) });
	O()?.router?.touchPos.clear(); g = null;
	await frames(20);
	return { out: outNow(dom), paper: paperNow(dom), line: lineNow(dom), hint: dom.style.willChange + sizer.style.willChange, lean: sizer.style.transform.includes("matrix(") ? 1 : 0, scaled: dom.style.transform.includes("scale(") };
}

async function plant(px: number) {
	const at = Array.from(view.contentDOM.children).indexOf(elOf(MID)) + 1;
	sheet.textContent = px ? `.wiggle-host .cm-content > :nth-child(${at}) { position: relative; top: ${px}px; }` : "";
	await frames(4);
	return state();
}

(window as any).wiggle = { mount, state, begin, hold, step, lift, followed, bar, cancel, plant, clicks, run, up, aimAt, aimed, quiet, moved, line, kept, pastEnd, offLines, seven, slowlyUp, watchPen, penSaid, to, push, leave, room, oneForm, level, stand, top, sideways, glyphs, letters, ipad, rest: async () => { await frames(60); return state(); } };

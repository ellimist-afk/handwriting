import { EditorState, RangeSetBuilder, StateEffect, StateField } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { history, undo } from "@codemirror/commands";
import { inlineInk, inkOverlayExtension, setEraserWholeStrokes, setInlineEraserMode, setInlineLassoMode, setScrollExpansionEnabled, setInlineTool } from "../../src/inline/InkOverlay";
import { instances } from "../../src/inline/InkOverlayRegistry";
import { setAutoAttach } from "../../src/inline/AutoAttach";
import { setPenInk } from "../../src/inline/PenInk";
import { targetAt } from "../../src/inline/InkAttachments";
import { parsePage, serializePage } from "../../src/model/PageData";
import { installObsidianDom } from "./obsidianDom";
import { editorInfoField } from "./iphoneObsidianStub";

installObsidianDom();

const PAGE_ID = "tied-once-0001", PATH = "Tied once.md", OTHER = "Another note.md";
const PANE = 834;
const ROWS = 520, FAR = 450, MARK = "marked", HEADING = "font-size:35px;line-height:53px";
const row = (n: number) => (n === FAR ? `Row ${n} holds the ${MARK} word of this note.` : n % 8 === 0 ? `## Heading ${n} of this long note` : `Row ${n} of the note, a few words.`);
const TEXT = ["---", `handwriting-page-id: ${PAGE_ID}`, "---", ...Array.from({ length: ROWS }, (_, i) => row(i + 1))].join("\n");
const LONGER = TEXT.replace("Row 3 of", "A line put in from outside.\nRow 3 of");
const wordIn = (doc: string) => doc.indexOf(MARK);

const ids = new Map<string, string>([[PATH, PAGE_ID]]), files = new Map<string, string>();
let wait = 0, writes = 0;
const frame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const painted = () => new Promise<void>((r) => { const c = new MessageChannel(); c.port1.onmessage = () => r(); c.port2.postMessage(0); });
const rest = async (ms = 600) => { await frame(); await sleep(ms); await frame(); await painted(); };
const keep = (id: string, page: any) => { if (id === PAGE_ID) writes++; files.set(id, serializePage(page)); };
inlineInk.attachHost({
	readPageId: (p: string) => ids.get(p) ?? null,
	claimId: async (p: string, id: string) => { ids.set(p, id); return { pageId: id }; },
	loadSidecar: async (id: string) => (files.has(id) ? parsePage(files.get(id)!, id) : null),
	sidecarChanged: async () => { await sleep(wait); return false; },
	scheduleSidecar: keep, scheduleSidecarNow: async (id: string, page: any) => keep(id, page), notify: () => {},
} as any);

const dress = StateEffect.define<boolean>();
const dressing = StateField.define<boolean>({ create: () => true, update(v, tr) { for (const e of tr.effects) if (e.is(dress)) v = e.value; return v; } });
const headingsIn = (v: EditorView): DecorationSet => {
	const b = new RangeSetBuilder<Decoration>();
	if (v.state.field(dressing)) for (const { from, to } of v.visibleRanges) for (let at = from; at <= to;) {
		const l = v.state.doc.lineAt(at);
		if (l.text.startsWith("## ")) b.add(l.from, l.from, Decoration.line({ attributes: { style: HEADING } }));
		at = l.to + 1;
	}
	return b.finish();
};
const headings = ViewPlugin.fromClass(class {
	set: DecorationSet;
	constructor(v: EditorView) { this.set = headingsIn(v); }
	update(u: ViewUpdate) { if (u.docChanged || u.viewportChanged || u.startState.field(dressing) !== u.state.field(dressing)) this.set = headingsIn(u.view); }
}, { decorations: (v) => v.set });
const hideOf = (s: EditorState): DecorationSet => {
	const at = s.doc.toString().indexOf("\n---\n");
	return s.doc.line(1).text === "---" && at > 0 ? Decoration.set(Decoration.replace({ block: true }).range(0, at + 4)) : Decoration.none;
};
const hidden = StateField.define<DecorationSet>({ create: hideOf, update: (d, tr) => (tr.docChanged ? hideOf(tr.state) : d), provide: (f) => EditorView.decorations.from(f) });

interface Pane { view: EditorView; info: any }
const overlayOf = (p: Pane): any => [...instances].find((o: any) => o.view === p.view);
const stateOf = (info: any, doc: string, look: boolean) => EditorState.create({ doc, extensions: [history(), EditorView.lineWrapping, dressing.init(() => look), headings, hidden, editorInfoField.init(() => info), inkOverlayExtension() as any,
	EditorView.theme({ "&": { width: "100%", height: `${PANE}px` }, ".cm-scroller": { overflowY: "auto", overflowX: "hidden" } })] });

function openPane(left: number, look: boolean): Pane {
	const box = document.body.appendChild(document.createElement("div"));
	box.style.cssText = `position:absolute;left:${left}px;top:40px;width:900px;height:${PANE}px;overflow:hidden`;
	const host = box.appendChild(document.createElement("div"));
	host.className = "markdown-source-view cm-s-obsidian mod-cm6 is-readable-line-width is-live-preview show-properties";
	host.style.cssText = "width:100%;height:100%;overflow:hidden";
	const info: any = { app: { commands: { executeCommandById: () => false }, vault: { getConfig: () => undefined } }, file: { path: PATH }, editor: {} };
	const view = new EditorView({ parent: host, state: stateOf(info, TEXT, look) });
	const sizer = document.createElement("div"), container = document.createElement("div"), above = document.createElement("div");
	sizer.className = "cm-sizer"; container.className = "cm-contentContainer"; above.className = "metadata-container";
	above.style.cssText = "height:114px;box-sizing:border-box;flex:none;overflow:hidden";
	above.textContent = "Properties";
	const other = above.appendChild(document.createElement("div"));
	other.className = "metadata-property"; other.setAttribute("data-property-key", "tags"); other.textContent = "tags";
	view.contentDOM.parentElement!.insertBefore(sizer, view.contentDOM);
	sizer.append(above, container); container.append(view.contentDOM);
	return { view, info };
}

type Colour = "blue" | "pink" | "green";
const IS: Record<Colour, (r: number, g: number, b: number) => boolean> = {
	blue: (r, g, b) => b - r > 120 && b - g > 120, pink: (r, g, b) => r - g > 120 && b - g > 120, green: (r, g, b) => g - r > 60 && g - b > 60,
};
type Run = { x: number; y: number; px: number };
function runs(p: Pane, c: HTMLCanvasElement | undefined, colour: Colour = "blue", strip?: [number, number]): Run[] {
	if (!c?.width || !c.height) return [];
	const r = c.getBoundingClientRect(), k = c.width / r.width, is = IS[colour], out: Run[] = [];
	const x0 = strip ? Math.max(0, Math.floor((strip[0] - r.left) * k)) : 0, w = (strip ? Math.min(c.width, Math.ceil((strip[1] - r.left) * k)) : c.width) - x0;
	if (!(w > 0)) return [];
	const d = c.getContext("2d")!.getImageData(x0, 0, w, c.height).data;
	let last = -9;
	for (let y = 0; y < c.height; y++) {
		let n = 0, left = Infinity;
		for (let i = y * w * 4, e = i + w * 4, x = x0; i < e; i += 4, x++) if (d[i + 3]! > 127 && is(d[i]!, d[i + 1]!, d[i + 2]!)) { n++; left = Math.min(left, x); }
		if (n === 0) continue;
		if (y - last > 3) out.push({ y: Math.round((r.top + y / k - p.view.documentTop) * 10) / 10, px: 0, x: Infinity });
		const at = out.at(-1)!;
		at.px += n;
		at.x = Math.min(at.x, Math.round(r.left + left / k));
		last = y;
	}
	return out;
}
function look(p: Pane) {
	const o = overlayOf(p), w = p.view.coordsAtPos(wordIn(p.view.state.doc.toString()), 1);
	return { word: w ? Math.round((w.top - p.view.documentTop) * 10) / 10 : null, tied: runs(p, o?.attachedLayer?.pen), loose: runs(p, o?.committedCanvas) };
}
const sum = (l: Run[]) => l.reduce((n, r) => n + r.px, 0);
async function watch(p: Pane, ms: number, crossed: boolean, left: number) {
	const t0 = performance.now(), strip: [number, number] = [left - 14, left + 56], out: { ms: number; tied: number[]; loose: number; px: number; index: number; pink: number; green: number }[] = [];
	while (performance.now() - t0 < ms) {
		await frame(); await painted();
		const o = overlayOf(p), n = o?.indexRebuilds, tied = runs(p, o?.attachedLayer?.pen, "blue", strip), loose = runs(p, o?.committedCanvas, "blue", strip);
		out.push({ ms: Math.round(performance.now() - t0), tied: tied.map((r) => r.y), loose: loose.length, px: sum(tied), index: (n?.lazy ?? 0) + (n?.idle ?? 0),
			pink: crossed ? sum(runs(p, o?.attachedLayer?.pen, "pink", strip)) : 0, green: crossed ? sum(runs(p, o?.committedCanvas, "green", strip)) : 0 });
	}
	return out;
}
async function byWhole(p: Pane): Promise<{ off: number; far: number }> {
	const o = overlayOf(p), c = o.attachedLayer?.pen as HTMLCanvasElement, take = () => c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data;
	const was = take(), whole = o.attachedLayer.counts.whole;
	o.scheduleRepaint(); await frame(); await frame(); await painted();
	if (o.attachedLayer.counts.whole === whole) return { off: -1, far: -1 };
	const now = take(), w = c.width;
	if (was.length !== now.length) return { off: -2, far: -2 };
	const near = (d: Uint8ClampedArray, i: number) => [-1, 0, 1].some((y) => [-1, 0, 1].some((x) => (d[i + 4 * (y * w + x) + 3] ?? 0) > 0));
	let off = 0, far = 0;
	for (let i = 0; i < now.length; i += 4) if (was[i] !== now[i] || was[i + 1] !== now[i + 1] || was[i + 2] !== now[i + 2] || was[i + 3] !== now[i + 3]) { off++; if (!near(was, i) || !near(now, i)) far++; }
	return { off, far };
}
const offWhole = async (p: Pane): Promise<number> => (await byWhole(p)).off;
function inkIn(p: Pane, x0: number, y0: number, x1: number, y1: number): number {
	const c = overlayOf(p).attachedLayer.pen as HTMLCanvasElement, r = c.getBoundingClientRect(), k = c.width / r.width;
	const d = c.getContext("2d")!.getImageData(Math.round((x0 - r.left) * k), Math.round((y0 - r.top) * k), Math.round((x1 - x0) * k), Math.round((y1 - y0) * k)).data;
	let n = 0;
	for (let i = 3; i < d.length; i += 4) if (d[i]! > 0) n++;
	return n;
}
async function pen(p: Pane, way: [number, number][]) {
	const send = (type: string, [x, y]: [number, number], buttons: number) => (document.elementFromPoint(x, y) ?? p.view.scrollDOM).dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, composed: true,
		pointerType: "pen", pointerId: 31, isPrimary: true, clientX: x, clientY: y, buttons, button: type === "pointermove" ? -1 : 0, pressure: buttons ? 0.5 : 0 }));
	send("pointermove", way[0]!, 0); send("pointerdown", way[0]!, 1);
	for (const at of way.slice(1)) { await frame(); send("pointermove", at, 1); }
	send("pointerup", way.at(-1)!, 0);
	await rest(400);
}
async function tools(p: Pane) {
	const o = overlayOf(p), out: { step: string; tied: Run[]; loose: Run[]; word: number | null; picked: boolean; off: number }[] = [], at = look(p).tied[0]!, x = at.x + 20, y = at.y + p.view.documentTop + 3;
	const note = async (step: string) => { out.push({ step, ...look(p), picked: !o.selection.isEmpty, off: await offWhole(p) }); };
	const back = async () => { p.view.focus(); undo(p.view); await rest(400); };
	await note("before");
	setEraserWholeStrokes(true); setInlineEraserMode(true);
	await pen(p, [[x - 30, y], [x - 10, y], [x, y], [x + 10, y]]); await note("rubbed out");
	setInlineEraserMode(false);
	await back(); await note("taken back");
	setInlineLassoMode(true);
	await pen(p, [[x - 34, y - 12], [x + 34, y - 12], [x + 34, y + 12], [x - 34, y + 12], [x - 34, y - 11]]); await note("lassoed");
	await pen(p, [[x, y], [x + 30, y], [x + 60, y], [x + 90, y], [x + 120, y]]);
	o.selection.clear(); await rest(200); await note("drawn aside");
	setInlineLassoMode(false);
	await back(); await note("aside taken back");
	return out;
}
async function beside(p: Pane) {
	const o = overlayOf(p), out: object[] = [], at = look(p).tied[0]!, y = at.y + p.view.documentTop + 3, end = at.x + 40;
	const note = async (step: string) => { out.push({ step, ...look(p), rubbed: inkIn(p, end - 6, y - 14, end + 5, y + 14), pink: runs(p, o.attachedLayer.pen, "pink"), green: runs(p, o.committedCanvas, "green"), ...await byWhole(p) }); };
	const back = async () => { p.view.focus(); undo(p.view); await rest(400); };
	const rub = async (whole: boolean) => { setEraserWholeStrokes(whole); setInlineEraserMode(true); await pen(p, [[end + 30, y], [end + 20, y], [end + 12, y], [end + 6, y]]); };
	await note("before");
	await rub(true); await note("rubbed out");
	setInlineEraserMode(false); await back(); await note("taken back");
	await rub(false); await note("rubbed out in part");
	setInlineEraserMode(false); setEraserWholeStrokes(true); await back(); await note("taken back");
	setInlineLassoMode(true);
	o.selection.selectExactly(["s1"]); o.deleteSelectedInk(); await rest(400); await note("taken out by the lasso");
	await back(); await note("taken back");
	o.selection.selectExactly(["s1"]); o.cutSelectedInk(); await rest(400); await note("cut");
	await back(); await note("taken back");
	setInlineLassoMode(false);
	return out;
}
async function walkAll(p: Pane) {
	const s = p.view.scrollDOM;
	for (let y = 0; y < s.scrollHeight; y += 500) { s.scrollTop = y; await frame(); await frame(); }
}
const goFar = (p: Pane) => {
	p.view.dispatch({ effects: EditorView.scrollIntoView(wordIn(p.view.state.doc.toString()), { y: "start", yMargin: 340 }) });
	for (let i = 0; i < 3; i++) (p.view as any).measure();
};

export interface Scene {
	line?: boolean;
	dressAt?: number;
	readAll?: boolean;
	wait?: number;
	stepAt?: number;
	again?: boolean;
	fresh?: boolean;
	forced?: boolean;
	paintAt?: number;
	second?: boolean;
	crossed?: boolean;
	tools?: boolean;
	beside?: boolean;
	many?: { groups: number; each: number; loose: number };
}
const zigzag = (x: number, y: number, step = 2.5) => { const pts: number[] = []; for (let i = 0; i <= 16; i++) pts.push(x + step * i, y + (i % 2) * 3, 0.5, i * 8); return pts; };

async function scene(o: Scene) {
	setPenInk(true); setScrollExpansionEnabled(false); setInlineTool("pen"); setAutoAttach(false);
	wait = 0;
	const page = (strokes: object[], attachments: object[]) => JSON.stringify({ schemaVersion: 1, pageId: PAGE_ID, surface: "inline", textBoxes: [], images: [], strokes, attachments });
	files.set(PAGE_ID, page([], []));
	let p = openPane(0, true);
	await rest();
	if (o.readAll) await walkAll(p);
	goFar(p); await rest();
	const c = p.view.coordsAtPos(wordIn(TEXT), 1)!, l = [...p.view.contentDOM.querySelectorAll(".cm-line")].map((e) => e.getBoundingClientRect()).find((r) => r.width > 0)!;
	const ref = { x: c.left - l.left, y: c.top - p.view.documentTop }, sig = overlayOf(p).lineAnchors.sig, strokes: object[] = [], ties: object[] = [];
	const add = (id: string, color: string, pts: number[]) => strokes.push({ id, tool: "pen", color, width: 3, createdAt: 1, pts });
	const tie = (id: string, members: string[], target: object, at: { x: number; y: number }, pts: number[]) =>
		ties.push({ v: 1, id, strokeIds: members, target, ref: at, layout: { width: sig.width, font: sig.fontPx }, probe: { id: members[0], x: pts[0], y: pts[1] } });
	const own = zigzag(ref.x, ref.y + 20);
	add("s1", "#0000ff", own);
	tie("a1", ["s1"], targetAt(TEXT, wordIn(TEXT), wordIn(TEXT) + MARK.length, "range"), ref, own);
	if (o.crossed) {
		const pink = [ref.x + 12, ref.y - 60, 0.5, 0, ref.x + 14, ref.y - 20, 0.5, 8, ref.x + 12, ref.y + 22, 0.5, 16, ref.x + 14, ref.y + 60, 0.5, 24], green = pink.map((v, i) => (i % 4 === 0 ? v + 14 : v));
		add("s2", "#ff00ff", pink);
		add("s3", "#008000", green);
		const near = targetAt(TEXT, wordIn(TEXT) - 6, wordIn(TEXT) - 2, "range");
		tie("a2", ["s2"], { ...near, text: "gone words", before: "the note no longer has ", after: " anywhere" }, ref, pink);
	}
	for (let g = 0; g < (o.many?.groups ?? 0); g++) {
		const n = FAR - 1 - g, at = TEXT.indexOf(`${n % 8 === 0 ? "Heading" : "Row"} ${n}`), y = p.view.lineBlockAt(at).top, members: string[] = [];
		for (let i = 0; i < o.many!.each; i++) { add(`g${g}-${i}`, "#008000", zigzag(300 + 12 * i, y + 14, 0.6)); members.push(`g${g}-${i}`); }
		tie(`b${g}`, members, targetAt(TEXT, at, at + 7, "range"), { x: 0, y }, zigzag(300, y + 14, 0.6));
	}
	for (let i = 0; i < (o.many?.loose ?? 0); i++) add(`l${i}`, "#008000", zigzag(400 + 20 * (i % 10), 40 + 24 * Math.floor(i / 10) + 4, 0.8));
	files.set(PAGE_ID, page(strokes, ties));
	inlineInk.byPath.clear();
	const away = async () => { p.info.file = { path: OTHER }; p.view.setState(stateOf(p.info, "The other note.\n\nIt has no ink.", true)); await rest(); };
	const back = (text: string, on: boolean, tap = () => {}) => { p.info.file = { path: PATH }; p.view.setState(stateOf(p.info, text, on)); tap(); goFar(p); };
	await away();
	back(TEXT, true); await rest(); goFar(p); await rest();
	const written = look(p), first = p;
	writes = 0;
	if (!o.second) await away();
	wait = o.wait ?? 0;
	if (o.again) { back(LONGER, true); await rest(1200); await away(); }
	if (o.fresh) inlineInk.byPath.clear();
	const late = o.dressAt !== undefined, cost = { ms: 0, most: 0, calls: 0 };
	let moves: Move[] = [];
	const left = c.left + (o.second ? 920 : 0);
	const tap = () => {
		hold(p, o);
		if (!o.many) moves = movesOf(p, left);
		const layer = overlayOf(p).attachedLayer, paint = layer.paint;
		layer.paint = function (...args: any[]) { const t = performance.now(); paint.apply(this, args); const d = performance.now() - t; cost.ms += d; cost.most = Math.max(cost.most, d); cost.calls++; };
	};
	if (o.second) { p = openPane(920, !late); p.view.dispatch({}); tap(); goFar(p); } else back(o.line ? LONGER : TEXT, !late, tap);
	const layer = overlayOf(p).attachedLayer;
	if (late) { const v = p.view; setTimeout(() => v.dispatch({ effects: dress.of(true) }), o.dressAt); }
	if (o.stepAt !== undefined) { const d = p.view.scrollDOM; setTimeout(() => { d.scrollTop += 96; }, o.stepAt); }
	if (o.many) await rest(1500);
	const frames = o.many ? [] : await watch(p, 1500, !!o.crossed, left);
	const o1 = overlayOf(p), follow = o1.lineAnchors.follow, opened = look(p), at = follow.groupOffset("a1"), n = layer.counts;
	const road = { unseenFirst: follow.nullCounts.unseenFirst, paints: n.paints, whole: n.whole, blits: n.blits, blitPx: n.blitPx, ms: Math.round(cost.ms * 100) / 100, most: Math.round(cost.most * 100) / 100, calls: cost.calls };
	const others = o.crossed ? { pink: runs(p, o1.attachedLayer.pen, "pink"), green: runs(p, o1.committedCanvas, "green") } : null;
	const other = o.second ? look(first) : null;
	const off = await offWhole(p);
	if (o.many) return { road, off };
	const went = moves.slice();
	if (o.tools) return { written, frames, opened, road, off, moves: went, tools: await tools(p) };
	if (o.beside) return { written, frames, opened, road, off, moves: went, beside: await beside(p) };
	p.view.scrollDOM.scrollTop += 20; await rest(300);
	const nudged = look(p);
	p.view.scrollDOM.scrollTop = Math.max(0, ref.y - 300); await rest(300);
	const atFile = { page: ref.y, runs: runs(p, overlayOf(p).attachedLayer?.pen) };
	goFar(p); await rest(300);
	return { moves: went, written, frames, opened, road, off, others, other, nudged, atFile, read: look(p), moved: at ? [at.dx, at.dy] : null, writes, strokes: JSON.parse(files.get(PAGE_ID)!).strokes.length };
}
function hold(p: Pane, s: Scene) {
	const o = overlayOf(p);
	if (s.forced) {
		const rebuild = o.rebuildIndex, idle = o.scheduleIndexIdle;
		let held = true;
		o.rebuildIndex = function (...a: any[]) { if (!held) rebuild.apply(this, a); };
		o.scheduleIndexIdle = function () { if (!held) idle.call(this); };
		setTimeout(() => { held = false; o.scheduleIndexIdle(); }, 700);
	}
	if (s.paintAt) {
		const repaint = o.repaint;
		let held = true;
		o.repaint = function (...a: any[]) { if (!held) repaint.apply(this, a); };
		setTimeout(() => { held = false; o.scheduleRepaint(); }, s.paintAt);
	}
}
interface Move { from: number; to: number; seen: boolean; glass: number }
function movesOf(p: Pane, left: number): Move[] {
	const o = overlayOf(p), f = o.lineAnchors.follow, out: Move[] = [], measure = f.measure, told = o.followMoved, at = (): number | null => f.groupOffset("a1")?.dy ?? null;
	let from: number | null = null;
	f.measure = function (...a: any[]) { from = at(); return measure.apply(this, a); };
	o.followMoved = function (...a: any[]) {
		const to = at();
		if (from !== null && to !== null && Math.abs(to - from) > 0.5) out.push({ from: Math.round(from), to: Math.round(to), seen: f.seen.has("s1"), glass: runs(p, o.attachedLayer.pen, "blue", [left - 14, left + 56]).length });
		from = to;
		return told.apply(this, a);
	};
	return out;
}
(window as any).to = { scene };

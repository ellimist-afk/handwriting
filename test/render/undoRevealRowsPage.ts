import { EditorState, StateField, Transaction, type Range } from "@codemirror/state";
import { Decoration, EditorView, keymap, type DecorationSet } from "@codemirror/view";
import { history, historyKeymap, insertNewlineAndIndent, undoDepth } from "@codemirror/commands";
import { inlineInk, inkOverlayExtension, overlayForActiveEditor, refreshPenToolsAll, setInlineEraserMode, setInlineLassoMode, setInlineSpaceMode, setScrollExpansionEnabled } from "../../src/inline/InkOverlay";
import { setPenInk } from "../../src/inline/PenInk";
import { restorePenHardwareEverSeen, setPenToolsMode } from "../../src/inline/PenToolsMode";
import { serializePage, parsePage, emptyPage, type PageData } from "../../src/model/PageData";
import { targetAt } from "../../src/inline/InkAttachments";
import { installObsidianDom } from "./obsidianDom";
import { editorInfoField } from "./iphoneObsidianStub";

installObsidianDom();
const ids = new Map<string, string>(), pages = new Map<string, string>();
const save = (id: string, page: PageData) => { pages.set(id, serializePage(page)); };
inlineInk.attachHost({ readPageId: p => ids.get(p) ?? null, claimId: async (p, id) => { ids.set(p, id); return { pageId: id }; }, loadSidecar: async id => pages.has(id) ? parsePage(pages.get(id)!, id) : null, scheduleSidecar: save, scheduleSidecarNow: async (id, p) => save(id, p), notify: () => {} });

const frame = () => new Promise<void>(r => requestAnimationFrame(() => r()));
const settle = async () => { for (let i = 0; i < 8; i++) await frame(); };
type Box = { left: number; top: number; right: number; bottom: number };
type Kind = "ink" | "letter" | "enter" | "attached" | "word";
const WORD = "Wordy ";
const PATH = "undo-rows.md";
const TALL_TEXT = "tall row, drawn sixty px high";
const WORD_LINE_TAIL = "words words words words words words";
const tallDeco = Decoration.line({ class: "hw-tall-row" });
function tallRows(state: EditorState): DecorationSet {
 const out: Range<Decoration>[] = [];
 for (let n = 1; n <= state.doc.lines; n++) { const l = state.doc.line(n); if (l.text.startsWith(TALL_TEXT)) out.push(tallDeco.range(l.from)); }
 return Decoration.set(out);
}
const tallField = StateField.define<DecorationSet>({ create: tallRows, update: (d, tr) => tr.docChanged ? tallRows(tr.state) : d, provide: f => EditorView.decorations.from(f) });

let view: EditorView, overlay: any, kind: Kind, tall = false, LINE = 60;
let docBox: Box | null = null;
let changeAt = -1;
let afterChange: { doc: string; strokes: string } | null = null;
let before: { doc: string; strokes: string } | null = null;
let workTop = 0;
let preHeights: number[] = [], preAnchorLine = 0;
const writes = { count: 0, sets: [] as string[] };
function watchScroller(s: HTMLElement) {
 const who = () => (new Error().stack ?? "").split("\n").slice(3, 8).map(l => l.trim().replace(/^at /, "").split(" ")[0]).join("<");
 const note = (line: string) => { writes.count++; writes.sets.push(line); if (writes.sets.length > 30) writes.sets.shift(); };
 for (const prop of ["scrollTop", "scrollLeft"] as const) {
  const d = Object.getOwnPropertyDescriptor(Element.prototype, prop)!;
  Object.defineProperty(s, prop, { configurable: true, get() { return d.get!.call(this); }, set(v: number) { note(`${prop === "scrollTop" ? "top" : "left"} ${Math.round(v)} ${who()}`); d.set!.call(this, v); } });
 }
}

const strokesJson = () => JSON.stringify(inlineInk.strokes(PATH), (k, v) => k === "lineAnchor" ? undefined : v);
const origin = () => { const cr = view.contentDOM.getBoundingClientRect(); return { x: cr.left, y: view.documentTop }; };
function unit() { const s = view.scrollDOM; return s.offsetWidth ? s.getBoundingClientRect().width / s.offsetWidth : 1; }
function pane(): Box { const s = view.scrollDOM, r = s.getBoundingClientRect(), k = unit(); const left = r.left + s.clientLeft * k, top = r.top + s.clientTop * k; return { left, top, right: left + s.clientWidth * k, bottom: top + s.clientHeight * k }; }
const overlaps = (a: Box, b: Box) => a.left <= b.right && a.right >= b.left && a.top < b.bottom && a.bottom > b.top;
function scroll() { const s = view.scrollDOM; return { left: s.scrollLeft, top: s.scrollTop, maxLeft: s.scrollWidth - s.clientWidth, maxTop: s.scrollHeight - s.clientHeight }; }
async function rest() { await settle(); for (let f = 0; f < 90 && overlay?.overscrollBounceReadout?.().active; f++) await frame(); }
async function scrollTo(left: number, top: number) { view.scrollDOM.scrollLeft = left; view.scrollDOM.scrollTop = top; view.scrollDOM.dispatchEvent(new Event("scroll")); await rest(); }
function toDoc(r: Box): Box { const o = origin(); return { left: r.left - o.x, top: r.top - o.y, right: r.right - o.x, bottom: r.bottom - o.y }; }
function union(a: Box | null, b: Box): Box { return a ? { left: Math.min(a.left, b.left), top: Math.min(a.top, b.top), right: Math.max(a.right, b.right), bottom: Math.max(a.bottom, b.bottom) } : b; }
function heights() { const d = view.state.doc, out: number[] = []; for (let n = 1; n <= d.lines; n++) out.push(view.lineBlockAt(d.line(n).from).height); return out; }
const oracle = () => { const o = (view as any).viewState?.heightOracle; return o ? { lineHeight: o.lineHeight, lineLength: o.lineLength } : null; };
function drawnTall() { const el = view.contentDOM.querySelector(".cm-line.hw-tall-row"); return el ? el.getBoundingClientRect().height / unit() : null; }

let inkStroke: any = null;
const isInk = () => kind === "ink" || kind === "attached";
function inkShown(): { box: Box; dx: number; dy: number } | null {
 if (!inkStroke) return null;
 const s = inlineInk.strokes(PATH).find((x: any) => x.id === inkStroke.id) ?? inkStroke;
 const g = overlay.lineAnchors?.follow?.offsetOf?.(s.id), dx = g ? g.dx : 0, dy = overlay.lineAnchorDy(s);
 const k = overlay.cssScale * overlay.fontZoom;
 return { box: { left: (s.bbox.x + dx) * k, top: (s.bbox.y + dy) * k, right: (s.bbox.x + s.bbox.width + dx) * k, bottom: (s.bbox.y + s.bbox.height + dy) * k }, dx, dy };
}
function changeBox(): { box: Box; drawn: boolean | null } {
 if (isInk()) { const sh = inkShown(); if (sh) docBox = sh.box; }
 const o = origin(), b = docBox!, doc = { left: o.x + b.left, top: o.y + b.top, right: o.x + b.right, bottom: o.y + b.bottom };
 if (isInk() || !tall) return { box: doc, drawn: null };
 const c = view.coordsAtPos(changeAt, -1);
 if (c) return { box: { left: doc.left, right: doc.right, top: c.top, bottom: c.bottom }, drawn: true };
 const blk = view.lineBlockAt(changeAt);
 return { box: { left: doc.left, right: doc.right, top: view.documentTop + blk.top, bottom: view.documentTop + blk.bottom }, drawn: false };
}
function read() {
 const p = pane(), { box: b, drawn } = changeBox();
 const sh = isInk() ? inkShown() : null;
 return { scroll: scroll(), unit: unit(), zoom: overlay.getNoteViewportState().zoom, pane: p, box: b, drawn, inkCorrection: sh && { dx: sh.dx, dy: sh.dy }, mid: { x: (b.left + b.right) / 2, y: (b.top + b.bottom) / 2 }, paneMid: { x: (p.left + p.right) / 2, y: (p.top + p.bottom) / 2 }, onScreen: overlaps(b, p), doc: view.state.doc.toString(), strokes: strokesJson(), history: undoDepth(view.state), caret: { anchor: view.state.selection.main.anchor, head: view.state.selection.main.head }, oracle: oracle(), scaleY: view.scaleY, viewport: [view.viewport.from, view.viewport.to], writes: { count: writes.count, sets: [...writes.sets] } };
}
function penEvent(type: string, x: number, y: number, pointerId: number) { document.elementFromPoint(x, y)?.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: "pen", pointerId, isPrimary: true, clientX: x, clientY: y, buttons: type === "pointerup" ? 0 : 1, pressure: .5 })); const t = performance.now(); while (performance.now() - t < 1); }
function anchorPos() { return view.state.doc.line(LINE).to; }

async function setup(k: Kind, withTall: boolean, paneHeight: number) {
 kind = k; tall = withTall; docBox = null; afterChange = null; changeAt = -1; inkStroke = null;
 const ph = `${paneHeight}px`;
 LINE = tall ? 200 : k === "word" ? 20 : 60;
 restorePenHardwareEverSeen();
 setScrollExpansionEnabled(true);
 const pageId = "undo-rows-page"; const data = emptyPage(pageId); data.surface = "inline"; ids.set(PATH, pageId);
 pages.set(pageId, serializePage(data));
 setPenToolsMode("show");
 const host = document.body.appendChild(document.createElement("div")); host.className = "markdown-source-view"; host.style.width = "640px"; host.style.height = ph;
 const lines = tall ? 600 : 150;
 const doc = Array.from({ length: lines }, (_, i) => { const n = i + 1; return tall && n % 3 === 0 && Math.abs(n - LINE) > 2 ? `${TALL_TEXT} ${n}` : k === "word" && n === LINE ? `text line ${n} ${WORD_LINE_TAIL}` : `text line ${n}`; }).join("\n");
 view = new EditorView({ parent: host, state: EditorState.create({ doc, extensions: [history(), keymap.of([...historyKeymap, { key: "Enter", run: insertNewlineAndIndent }]), EditorView.lineWrapping, tallField, editorInfoField.init(() => ({ app: { commands: { executeCommandById: () => false } }, file: { path: PATH }, editor: {} }) as never), inkOverlayExtension(), EditorView.theme({ "&": { width: "640px", height: ph }, ".cm-content": { fontFamily: "monospace", fontSize: "16px", lineHeight: "24px" }, ".cm-line.hw-tall-row": { lineHeight: "60px" } })] }) });
 await settle();
 const info = view.state.field(editorInfoField)!; overlay = overlayForActiveEditor(info.editor as never, info.file as never);
 writes.count = 0; writes.sets.length = 0; watchScroller(view.scrollDOM);
 refreshPenToolsAll(); await settle();
 view.focus();
 const tries = await centreAnchor();
 workTop = view.scrollDOM.scrollTop;
 before = { doc: view.state.doc.toString(), strokes: strokesJson() };
 return { zoom: overlay.getNoteViewportState().zoom, canvas: !!overlay.canvasModeOn?.(), unit: unit(), anchor: anchorPoint(), tries, scroll: scroll(), viewport: [view.viewport.from, view.viewport.to], oracle: oracle(), tallDrawn: drawnTall(), lines: view.state.doc.lines, line: LINE, pane: pane() };
}

function anchorPoint() { const c = view.coordsAtPos(anchorPos()); return c ? { x: c.left, y: (c.top + c.bottom) / 2 } : null; }
async function centreAnchor() {
 const tries: { p: { x: number; y: number } | null; top: number; viewport: number[] }[] = [];
 for (let i = 0; i < 8; i++) {
  const p = anchorPoint(), m = pane(), k = unit(), s = view.scrollDOM;
  tries.push({ p, top: s.scrollTop, viewport: [view.viewport.from, view.viewport.to] });
  if (!p) { view.dispatch({ effects: EditorView.scrollIntoView(anchorPos(), { y: "center", x: "center" }) }); await rest(); continue; }
  const dx = (p.x - (m.left + m.right) / 2) / k, dy = (p.y - (m.top + m.bottom) / 2) / k;
  if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return tries;
  await scrollTo(s.scrollLeft + dx, s.scrollTop + dy);
 }
 return tries;
}

async function change() {
 const c = view.coordsAtPos(anchorPos())!;
 if (!isInk()) { changeAt = anchorPos(); view.dispatch({ selection: { anchor: changeAt } }); return { at: changeAt, caret: { x: c.left, y: (c.top + c.bottom) / 2 } }; }
 setPenInk(true); setInlineEraserMode(false); setInlineLassoMode(false); setInlineSpaceMode(false);
 const x = c.left + 40, y = c.top - 6, pts = [[x, y], [x + 14, y + 10], [x + 28, y + 4], [x + 40, y + 18]];
 penEvent("pointerdown", pts[0]![0]!, pts[0]![1]!, 941);
 for (const [px, py] of pts.slice(1)) { penEvent("pointermove", px!, py!, 941); await frame(); }
 penEvent("pointerup", pts[3]![0]!, pts[3]![1]!, 941); await rest(); setPenInk(false);
 const s = inlineInk.strokes(PATH).at(-1);
 if (!s) return { drawn: 0 };
 inkStroke = s; docBox = inkShown()!.box;
 afterChange = { doc: view.state.doc.toString(), strokes: strokesJson() };
 const b = changeBox().box, m = { x: x + 20, y: y + 9 };
 return { drawn: inlineInk.strokes(PATH).length, box: b, penMidInBox: m.x >= b.left - 3 && m.x <= b.right + 3 && m.y >= b.top - 3 && m.y <= b.bottom + 3 };
}

function typedBox() {
 const was = before!.doc, now = view.state.doc.toString(), n = now.length - was.length;
 const typed = n > 0 && now.slice(0, changeAt) === was.slice(0, changeAt) && now.slice(changeAt + n) === was.slice(changeAt) ? now.slice(changeAt, changeAt + n) : null;
 let box: Box | null = null;
 for (let pos = changeAt; pos <= changeAt + Math.max(n, 1); pos++) for (const side of [1, -1] as const) { const r = view.coordsAtPos(pos, side); if (r) box = union(box, toDoc(r)); }
 docBox = box;
 afterChange = { doc: now, strokes: strokesJson() };
 return { at: changeAt, typed, box: box ? changeBox().box : null, history: undoDepth(view.state) };
}

async function place() {
 if (tall) await scrollTo(view.scrollDOM.scrollLeft, workTop + 3000);
 else await scrollTo(0, 0);
 preHeights = heights();
 preAnchorLine = view.state.doc.lineAt(view.lineBlockAtHeight(view.scrollDOM.scrollTop * (view.scaleY || 1) + 8).from).number;
 return { ...read(), anchorLine: preAnchorLine };
}

async function zoomInAndOut() {
 const steps: { asked: number; took: boolean; zoom: number; oracle: unknown; scaleY: number; tallDrawn: number | null }[] = [];
 for (const f of [2, 0.5]) {
  const took = overlay.zoomNoteBy(f); await rest();
  for (let i = 0; i < 30 && overlay.getNoteViewportState().busy; i++) await frame();
  await rest();
  steps.push({ asked: f, took, zoom: overlay.getNoteViewportState().zoom, oracle: oracle(), scaleY: view.scaleY, tallDrawn: drawnTall() });
 }
 return steps;
}

async function attach() {
 const line = view.state.doc.line(LINE), s = inkStroke;
 const target = targetAt(view.state.doc.toString(), line.from, line.to, "paragraph"), ref = overlay.followRefAt(line.from);
 overlay.attachAt(PATH, "undo-rows-group", [s.id], target, ref, false); await rest();
 return { ref, groups: inlineInk.attachments(PATH).length, member: !!overlay.lineAnchors.follow.offsetOf(s.id), shown: inkShown() };
}
async function typeAbove(n: number) {
 const at = view.state.doc.line(10).from;
 view.dispatch({ changes: { from: at, insert: "typed line\n".repeat(n) }, annotations: Transaction.addToHistory.of(false) });
 LINE += n; await rest(); await rest();
 return { shown: inkShown(), line: LINE };
}
async function recolour() {
 before = { doc: view.state.doc.toString(), strokes: strokesJson() };
 const s = inlineInk.strokes(PATH).find((x: any) => x.id === inkStroke.id);
 if (!s) return { took: false, history: undoDepth(view.state), shown: inkShown() };
 const took = overlay.recolourInk([s.id], s.tool, "#c03030"); await rest();
 afterChange = { doc: view.state.doc.toString(), strokes: strokesJson() };
 return { took, history: undoDepth(view.state), shown: inkShown() };
}
async function centreChange() {
 for (let i = 0; i < 6; i++) {
  const r = read(), k = r.unit, dx = (r.mid.x - r.paneMid.x) / k, dy = (r.mid.y - r.paneMid.y) / k;
  if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) break;
  await scrollTo(view.scrollDOM.scrollLeft + dx, view.scrollDOM.scrollTop + dy);
 }
 return read();
}
async function zoomTo(z: number) {
 for (let i = 0; i < 6 && Math.abs(overlay.getNoteViewportState().zoom - z) > 1e-6; i++) { overlay.zoomNoteBy(z / overlay.getNoteViewportState().zoom); await rest(); for (let f = 0; f < 30 && overlay.getNoteViewportState().busy; f++) await frame(); await rest(); }
 return { zoom: overlay.getNoteViewportState().zoom, unit: unit(), scroll: scroll() };
}
async function placeAt(acrossShare: number, downBy: number) {
 const s = scroll(); await scrollTo(s.maxLeft * acrossShare, Math.max(0, Math.min(s.maxTop, s.top + downBy)));
 preHeights = heights();
 preAnchorLine = view.state.doc.lineAt(view.lineBlockAtHeight(view.scrollDOM.scrollTop * (view.scaleY || 1) + 8).from).number;
 return { ...read(), anchorLine: preAnchorLine };
}

function focusEditor() { view.focus(); return document.activeElement === view.contentDOM; }

async function caretToEnd() {
 const text = view.state.doc.toString(), depth = undoDepth(view.state), end = view.state.doc.length;
 view.dispatch({ selection: { anchor: end }, annotations: Transaction.addToHistory.of(false) });
 await rest();
 return { head: view.state.selection.main.head, end, sameText: view.state.doc.toString() === text, depthBefore: depth, depthAfter: undoDepth(view.state) };
}

function premises() {
 const p = pane(), c = view.contentDOM.getBoundingClientRect(), { from, to } = view.viewport, at = Math.min(changeAt, view.state.doc.length), l = view.state.doc.lineAt(at);
 return { viewport: [from, to], caret: view.state.selection.main.head, at: changeAt, row: [l.from, l.to], rowDrawn: view.coordsAtPos(at, -1) !== null, content: { left: c.left, right: c.right }, pane: p, spans: c.left <= p.left && c.right >= p.right };
}

async function after() {
 const frames: { left: number; top: number }[] = [];
 for (let i = 0; i < 20; i++) { await frame(); frames.push({ left: view.scrollDOM.scrollLeft, top: view.scrollDOM.scrollTop }); }
 await rest();
 const now = heights(), moved: { line: number; before: number; after: number }[] = [];
 for (let n = 1; n < preAnchorLine && n <= now.length && n <= preHeights.length; n++) if (Math.abs(now[n - 1]! - preHeights[n - 1]!) > 1) moved.push({ line: n, before: preHeights[n - 1]!, after: now[n - 1]! });
 return { frames, ...read(), rowsAbove: { anchorLine: preAnchorLine, count: moved.length, first: moved.slice(0, 8) } };
}

async function guardTailOver() {
 const r = overlay.router, t0 = performance.now();
 const over = () => !r || (r.activePenId === null && performance.now() >= r.ownershipTailUntil);
 let frames = 0;
 while (!over() && frames < 240) { await frame(); frames++; }
 return { over: over(), frames, waitedMs: Math.round(performance.now() - t0) };
}

(window as any).undoRows = { setup, change, typedBox, place, zoomInAndOut, centreAnchor, attach, typeAbove, recolour, centreChange, zoomTo, placeAt, focusEditor, caretToEnd, premises, after, read, guardTailOver, before: () => before, afterChange: () => afterChange };

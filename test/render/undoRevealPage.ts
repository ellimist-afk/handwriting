// Page side of UndoReveal.test.ts: one mounted note, one change, then reads of where the page sits.
import { EditorState } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { history, historyKeymap, undoDepth } from "@codemirror/commands";
import { inlineInk, inkOverlayExtension, overlayForActiveEditor, refreshPenToolsAll, setInlineEraserMode, setInlineLassoMode, setInlineSpaceMode, setScrollExpansionEnabled } from "../../src/inline/InkOverlay";
import { setPenInk } from "../../src/inline/PenInk";
import { restorePenHardwareEverSeen, setPenToolsMode } from "../../src/inline/PenToolsMode";
import { serializePage, parsePage, emptyPage, type PageData } from "../../src/model/PageData";
import { installObsidianDom } from "./obsidianDom";
import { editorInfoField } from "./iphoneObsidianStub";

installObsidianDom();
const ids = new Map<string, string>(), pages = new Map<string, string>();
const save = (id: string, page: PageData) => { pages.set(id, serializePage(page)); };
inlineInk.attachHost({ readPageId: p => ids.get(p) ?? null, claimId: async (p, id) => { ids.set(p, id); return { pageId: id }; }, loadSidecar: async id => pages.has(id) ? parsePage(pages.get(id)!, id) : null, scheduleSidecar: save, scheduleSidecarNow: async (id, p) => save(id, p), notify: () => {} });

const frame = () => new Promise<void>(r => requestAnimationFrame(() => r()));
const settle = async () => { for (let i = 0; i < 8; i++) await frame(); };
type Box = { left: number; top: number; right: number; bottom: number };
type Kind = "ink" | "letter" | "space";
const PATH = "undo-step.md", LINE = 60;
let view: EditorView, overlay: any, kind: Kind;
// The change's box in page px from the content's top-left corner, taken while the change is showing.
let docBox: Box | null = null;
let afterChange: { doc: string; strokes: string } | null = null;
let before: { doc: string; strokes: string } | null = null;
// Insert space: the text of the line just above the added rows and the line just under them.
let gapSides: { above: string; under: string } | null = null;
// The strip as setup found it, so a read can tell whether it was rebuilt since.
let stripAtSetup: unknown = null;
// How many times the editor was asked for a copy of the page's place to put back.
let snapshots = 0;
// Scroll requests: the overlay's handler, first in line (calls, kept); those no handler took (fell); errors the editor caught.
const asks = { calls: 0, kept: 0, fell: 0, errors: [] as string[], setCount: 0, sets: [] as string[] };
// Who moves the scroller: each write to its place, with the calls that made it; the last 30 are kept.
function watchScroller(s: HTMLElement) {
 const who = () => (new Error().stack ?? "").split("\n").slice(3, 8).map(l => l.trim().replace(/^at /, "").split(" ")[0]).join("<");
 const note = (line: string) => { asks.setCount++; asks.sets.push(line); if (asks.sets.length > 30) asks.sets.shift(); };
 for (const prop of ["scrollTop", "scrollLeft"] as const) {
  const d = Object.getOwnPropertyDescriptor(Element.prototype, prop)!;
  Object.defineProperty(s, prop, { configurable: true, get() { return d.get!.call(this); }, set(v: number) { note(`${prop === "scrollTop" ? "top" : "left"} ${Math.round(v)} ${who()}`); d.set!.call(this, v); } });
 }
 for (const m of ["scrollTo", "scrollBy"] as const) { const f = (s as any)[m].bind(s) as (...a: unknown[]) => void; (s as any)[m] = (...a: unknown[]) => { note(`${m} ${JSON.stringify(a).slice(0, 60)} ${who()}`); f(...a); }; }
}
// The editor's own numbers for the work spot's row beside the drawn row, for the zoomed note.
function rowNumbers() { const pos = view.state.doc.line(LINE).from, c = view.coordsAtPos(pos); return { scaleY: view.scaleY, docTop: view.documentTop, blockTop: view.lineBlockAt(pos).top, drawnTop: c ? c.top : null, cssScale: overlay.cssScale, fontZoom: overlay.fontZoom }; }

const strokesJson = () => JSON.stringify(inlineInk.strokes(PATH), (k, v) => k === "lineAnchor" ? undefined : v);
const origin = () => { const cr = view.contentDOM.getBoundingClientRect(); return { x: cr.left, y: view.documentTop }; };
// Screen px per scroll unit: the note's zoom scales the scroller, so its scroll units grow with it.
function unit() { const s = view.scrollDOM; return s.offsetWidth ? s.getBoundingClientRect().width / s.offsetWidth : 1; }
function pane(): Box { const s = view.scrollDOM, r = s.getBoundingClientRect(), k = unit(); const left = r.left + s.clientLeft * k, top = r.top + s.clientTop * k; return { left, top, right: left + s.clientWidth * k, bottom: top + s.clientHeight * k }; }
function screenBox(): Box { const o = origin(), b = docBox!; return { left: o.x + b.left, top: o.y + b.top, right: o.x + b.right, bottom: o.y + b.bottom }; }
const overlaps = (a: Box, b: Box) => a.left <= b.right && a.right >= b.left && a.top < b.bottom && a.bottom > b.top;
const inside = (a: Box, b: Box) => a.left >= b.left && a.right <= b.right && a.top >= b.top && a.bottom <= b.bottom;
function scroll() { const s = view.scrollDOM; return { left: s.scrollLeft, top: s.scrollTop, maxLeft: s.scrollWidth - s.clientWidth, maxTop: s.scrollHeight - s.clientHeight }; }
async function rest() { await settle(); for (let f = 0; f < 90 && overlay?.overscrollBounceReadout?.().active; f++) await frame(); }
async function scrollTo(left: number, top: number) { view.scrollDOM.scrollLeft = left; view.scrollDOM.scrollTop = top; view.scrollDOM.dispatchEvent(new Event("scroll")); await rest(); }
// Insert space, client px: the line above the added rows, the first text line under them, the drawn added rows, the first text line wholly in the pane.
function gapLines() {
 if (kind !== "space" || !gapSides) return null;
 const p = pane(), rows = Array.from(view.contentDOM.querySelectorAll(".cm-line"), el => ({ text: el.textContent ?? "", r: el.getBoundingClientRect() }));
 const at = (text: string) => { const l = rows.find(x => x.text === text); return l ? { text, top: l.r.top, bottom: l.r.bottom, onScreen: l.r.bottom > p.top && l.r.top < p.bottom } : { text, top: null, bottom: null, onScreen: false }; };
 let gap: Box | null = null;
 for (const l of rows) if (l.text.trim() === "") gap = union(gap, { left: l.r.left, top: l.r.top, right: l.r.right, bottom: l.r.bottom });
 const whole = rows.find(l => l.text.trim() !== "" && l.r.top >= p.top && l.r.bottom <= p.bottom);
 return { above: at(gapSides.above), under: at(gapSides.under), gap, firstWhole: whole ? { text: whole.text, top: whole.r.top } : null, scrollTop: view.scrollDOM.scrollTop, paneTop: p.top };
}
function read() {
 const p = pane(), b = screenBox();
 return { lines: gapLines(), scroll: scroll(), unit: unit(), zoom: overlay.getNoteViewportState().zoom, pane: p, box: b, mid: { x: (b.left + b.right) / 2, y: (b.top + b.bottom) / 2 }, paneMid: { x: (p.left + p.right) / 2, y: (p.top + p.bottom) / 2 }, onScreen: overlaps(b, p), wholly: inside(b, p), doc: view.state.doc.toString(), strokes: strokesJson(), history: undoDepth(view.state), snapshots, asks: { ...asks, errors: [...asks.errors], sets: [...asks.sets] }, rows: rowNumbers(), caret: { anchor: view.state.selection.main.anchor, head: view.state.selection.main.head } };
}
function penEvent(type: string, x: number, y: number, pointerId: number) { document.elementFromPoint(x, y)?.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: "pen", pointerId, isPrimary: true, clientX: x, clientY: y, buttons: type === "pointerup" ? 0 : 1, pressure: .5 })); const t = performance.now(); while (performance.now() - t < 1); }
function anchorPos() { return view.state.doc.line(LINE).to; }
function toDoc(r: Box): Box { const o = origin(); return { left: r.left - o.x, top: r.top - o.y, right: r.right - o.x, bottom: r.bottom - o.y }; }
function union(a: Box | null, b: Box): Box { return a ? { left: Math.min(a.left, b.left), top: Math.min(a.top, b.top), right: Math.max(a.right, b.right), bottom: Math.max(a.bottom, b.bottom) } : b; }

async function setup(k: Kind, canvas: boolean, zoom: number, outer = 1, font = 1) {
 kind = k; docBox = null; afterChange = null; gapSides = null;
 // A device that has held a pen, as the app restores it at load: the strip is built once with its pen buttons, not rebuilt on the first pen stroke.
 restorePenHardwareEverSeen();
 setScrollExpansionEnabled(canvas);
 const pageId = "undo-step-page"; const data = emptyPage(pageId); data.surface = "inline"; ids.set(PATH, pageId);
 // A note inked at a smaller font size than the 16 px it opens at.
 if (font !== 1) data.fontRefPx = 16 / font;
 pages.set(pageId, serializePage(data));
 setPenToolsMode("show");
 // A pane of fixed size, as the app gives a note: the zoomed note is sized from it.
 const host = document.body.appendChild(document.createElement("div")); host.className = "markdown-source-view"; host.style.width = "640px"; host.style.height = "480px";
 // A pane scaled from outside the note, as a scaled page around it would draw it.
 if (outer !== 1) { host.style.transform = `scale(${outer})`; host.style.transformOrigin = "0 0"; }
 const doc = Array.from({ length: 150 }, (_, i) => `text line ${i + 1}`).join("\n");
 view = new EditorView({ parent: host, state: EditorState.create({ doc, extensions: [history(), keymap.of(historyKeymap), EditorView.lineWrapping, editorInfoField.init(() => ({ app: { commands: { executeCommandById: () => false } }, file: { path: PATH }, editor: {} }) as never), inkOverlayExtension(), EditorView.scrollHandler.of(() => { asks.fell++; return false; }), EditorView.exceptionSink.of((e) => { asks.errors.push(String(e).slice(0, 160)); }), EditorView.theme({ "&": { width: "640px", height: "480px" }, ".cm-content": { fontFamily: "monospace", fontSize: "16px", lineHeight: "24px" } })] }) });
 snapshots = 0; const snap = view.scrollSnapshot.bind(view); view.scrollSnapshot = () => { snapshots++; return snap(); };
 await settle();
 const info = view.state.field(editorInfoField)!; overlay = overlayForActiveEditor(info.editor as never, info.file as never);
 Object.assign(asks, { calls: 0, kept: 0, fell: 0, errors: [], setCount: 0, sets: [] }); watchScroller(view.scrollDOM); const consume = overlay.consumeViewportScroll.bind(overlay); overlay.consumeViewportScroll = (r: unknown, q?: object) => { asks.calls++; const k = consume(r, q); if (k) asks.kept++; return k; };
 refreshPenToolsAll(); await settle();
 for (let tries = 0; tries < 6 && overlay.getNoteViewportState().zoom !== zoom; tries++) { overlay.zoomNoteBy(zoom / overlay.getNoteViewportState().zoom); await rest(); }
 view.focus();
 const anchorTries = await centreAnchor();
 before = { doc: view.state.doc.toString(), strokes: strokesJson() };
 const s = view.scrollDOM, strip = overlay.mobileTools;
 stripAtSetup = strip;
 return { zoom: overlay.getNoteViewportState().zoom, canvas: !!overlay.canvasModeOn?.(), outer: { asked: outer, cmScaleY: view.scaleY, cameraScale: overlay.scale, unit: unit() }, font: { asked: font, fontZoom: overlay.fontZoom, camZoom: overlay.camera?.snapshot?.zoom ?? null, refFontPx: overlay.refFontPx }, scroll: scroll(), pane: pane(), unit: unit(), history: undoDepth(view.state), button: !!stripButton("Undo"),
  anchor: anchorPoint(), anchorTries, viewport: [view.viewport.from, view.viewport.to], sizes: { client: [s.clientWidth, s.clientHeight], offset: [s.offsetWidth, s.offsetHeight], host: host.getBoundingClientRect().toJSON() }, strip: !!strip, labels: strip ? strip.buttons.map((b: any) => b.spec.commandId) : [] };
}

function anchorPoint() { const c = view.coordsAtPos(anchorPos()); return c ? { x: c.left, y: (c.top + c.bottom) / 2 } : null; }
// The work spot: the end of the anchor line on the middle of the pane, measured and moved until it sits there.
async function centreAnchor() {
 const tries: { p: { x: number; y: number } | null; left: number; top: number; viewport: number[] }[] = [];
 for (let i = 0; i < 6; i++) {
  const p = anchorPoint(), m = pane(), k = unit(), s = view.scrollDOM;
  tries.push({ p, left: s.scrollLeft, top: s.scrollTop, viewport: [view.viewport.from, view.viewport.to] });
  // Not drawn yet: the editor brings the line in itself, then the measuring below puts it on the middle.
  if (!p) { view.dispatch({ effects: EditorView.scrollIntoView(anchorPos(), { y: "center", x: "center" }) }); await rest(); continue; }
  const dx = (p.x - (m.left + m.right) / 2) / k, dy = (p.y - (m.top + m.bottom) / 2) / k;
  if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return tries;
  await scrollTo(s.scrollLeft + dx, s.scrollTop + dy);
 }
 return tries;
}

// The change at the work spot; the letter is typed by the test's keyboard after this returns.
async function change() {
 const c = view.coordsAtPos(anchorPos())!;
 if (kind === "letter") { view.dispatch({ selection: { anchor: anchorPos() } }); return { caret: { x: c.left, y: (c.top + c.bottom) / 2 } }; }
 if (kind === "ink") {
  setPenInk(true); setInlineEraserMode(false); setInlineLassoMode(false); setInlineSpaceMode(false);
  const x = c.left + 40, y = c.top - 6, pts = [[x, y], [x + 14, y + 10], [x + 28, y + 4], [x + 40, y + 18]];
  penEvent("pointerdown", pts[0]![0]!, pts[0]![1]!, 931);
  for (const [px, py] of pts.slice(1)) { penEvent("pointermove", px!, py!, 931); await frame(); }
  penEvent("pointerup", pts[3]![0]!, pts[3]![1]!, 931); await rest(); setPenInk(false);
  const s = inlineInk.strokes(PATH).at(-1);
  if (!s) return { drawn: 0 };
  const k = overlay.cssScale * overlay.fontZoom;
  docBox = { left: s.bbox.x * k, top: s.bbox.y * k, right: (s.bbox.x + s.bbox.width) * k, bottom: (s.bbox.y + s.bbox.height) * k };
  const b = screenBox(), m = { x: x + 20, y: y + 9 };
  afterChange = { doc: view.state.doc.toString(), strokes: strokesJson() };
  return { drawn: inlineInk.strokes(PATH).length, box: b, pen: { left: x, top: y, right: x + 40, bottom: y + 18 }, penMidInBox: m.x >= b.left - 3 && m.x <= b.right + 3 && m.y >= b.top - 3 && m.y <= b.bottom + 3 };
 }
 const line = view.state.doc.line(LINE), top = view.coordsAtPos(line.from)!;
 setPenInk(true); setInlineSpaceMode(true);
 // The drag stays inside the pane at every zoom: 30 page px, cut to the pane's bottom edge.
 const x = pane().left + 120, y = top.top + 4, dy = Math.min(30 * overlay.scale, pane().bottom - 8 - y);
 penEvent("pointermove", x, y, 932); await frame();
 penEvent("pointerdown", x, y, 932); await frame();
 penEvent("pointermove", x, y + dy, 932); await frame();
 penEvent("pointerup", x, y + dy, 932); await rest();
 setInlineSpaceMode(false); setPenInk(false);
 return letterOrSpaceBox();
}

// For text: the inserted range's caret rects, from the first changed place to the end of the insert.
function letterOrSpaceBox() {
 const was = before!.doc, now = view.state.doc.toString();
 let from = 0; while (from < was.length && was[from] === now[from]) from++;
 let tail = 0; while (tail < was.length - from && was[was.length - 1 - tail] === now[now.length - 1 - tail]) tail++;
 const to = now.length - tail;
 let box: Box | null = null;
 if (kind === "space") {
  // Insert space opens rows across the note: the box is the rows it added, each line's whole row.
  const first = view.state.doc.lineAt(from).number, last = view.state.doc.lineAt(to).number;
  const rows = Array.from({ length: last - first + 1 }, (_, i) => view.state.doc.line(first + i));
  const blank = rows.filter(l => l.text.trim() === "");
  for (const l of blank.length ? blank : rows) { const el = (view.domAtPos(l.from).node as Node); const line = (el.nodeType === 1 ? el as Element : el.parentElement)?.closest(".cm-line"); if (line) box = union(box, toDoc(line.getBoundingClientRect())); }
  const d = view.state.doc, firstBlank = blank[0]?.number, lastBlank = blank.at(-1)?.number;
  if (firstBlank && lastBlank) gapSides = { above: firstBlank > 1 ? d.line(firstBlank - 1).text : "", under: lastBlank < d.lines ? d.line(lastBlank + 1).text : "" };
 } else for (let pos = from; pos <= to; pos++) { const a = view.coordsAtPos(pos, 1), b = view.coordsAtPos(pos, -1); for (const r of [a, b]) if (r) box = union(box, toDoc(r)); }
 docBox = box;
 afterChange = { doc: now, strokes: strokesJson() };
 return { from, to, inserted: now.slice(from, to), box: box ? screenBox() : null, history: undoDepth(view.state) };
}

// The scroller's grain: a fractional place written and read back; whole means it only stops on whole scroll px.
async function scrollGrain() {
 const s = view.scrollDOM, was = s.scrollTop, wrote = was + 0.37;
 s.scrollTop = wrote; const read = s.scrollTop; s.scrollTop = was; await rest();
 const whole = Number.isInteger(read);
 return { was, wrote, read, whole, grain: whole ? 1 : Math.min(1, 2 * Math.abs(read - wrote)), unit: unit() };
}

// Puts the change far from the pane (both axes back to the start) or across the pane's top edge.
async function place(where: "far" | "near") {
 if (where === "far") await scrollTo(0, 0);
 else { const s = scroll(), b = screenBox(), p = pane(); await scrollTo(s.left, s.top + ((b.top + b.bottom) / 2 - p.top) / unit()); }
 return read();
}

// The strip's own Undo or Redo button, found by the command it runs.
function stripButton(step: "Undo" | "Redo"): HTMLButtonElement | null { const id = step === "Undo" ? "editor:undo" : "editor:redo"; return overlay?.mobileTools?.buttons?.find((b: any) => b.spec.commandId === id)?.el ?? null; }
function buttonAt(step: "Undo" | "Redo") { const b = stripButton(step); if (!b) return null; const r = b.getBoundingClientRect(), x = (r.left + r.right) / 2, y = (r.top + r.bottom) / 2; return { x, y, hit: b.contains(document.elementFromPoint(x, y)), disabled: b.disabled || b.getAttribute("aria-disabled") === "true", sameStrip: overlay.mobileTools === stripAtSetup, history: undoDepth(view.state) }; }
function focusEditor() { view.focus(); return document.activeElement === view.contentDOM; }

// Scroll positions frame by frame after the step, then the settled read.
async function after() {
 const frames: { left: number; top: number }[] = [];
 for (let i = 0; i < 20; i++) { await frame(); frames.push({ left: view.scrollDOM.scrollLeft, top: view.scrollDOM.scrollTop }); }
 await rest();
 return { frames, sameStrip: overlay.mobileTools === stripAtSetup, ...read() };
}

// Frames until the pen guard's tail after the last stroke has run out: a mouse or pen press inside it is kept from the page as the stroke's own fallout.
async function guardTailOver() {
 const r = overlay.router, t0 = performance.now();
 const over = () => !r || (r.activePenId === null && performance.now() >= r.ownershipTailUntil);
 let frames = 0;
 while (!over() && frames < 240) { await frame(); frames++; }
 return { over: over(), frames, waitedMs: Math.round(performance.now() - t0) };
}
// How many times the strip has run a command, so a press can be told to have reached its button.
const execCount = new Map<string, number>();
let execWatched = false;
function execSeen(id: string) {
 if (!execWatched) { execWatched = true; const host = overlay.mobileTools.host, exec = host.exec; host.exec = (c: string) => { execCount.set(c, (execCount.get(c) ?? 0) + 1); return exec.call(host, c); }; }
 return execCount.get(id) ?? 0;
}

(window as any).undoReveal = { setup, change, letterBox: letterOrSpaceBox, place, buttonAt, focusEditor, after, read, before: () => before, afterChange: () => afterChange, guardTailOver, execSeen, scrollGrain };

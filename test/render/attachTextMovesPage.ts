import { EditorState, RangeSetBuilder, StateEffect, StateField, Transaction } from "@codemirror/state";
import { Decoration, EditorView, WidgetType, type DecorationSet } from "@codemirror/view";
import { history, undo } from "@codemirror/commands";
import { inlineInk, inkOverlayExtension, setScrollExpansionEnabled, setInlineTool } from "../../src/inline/InkOverlay";
import { instances } from "../../src/inline/InkOverlayRegistry";
import { setAutoAttach } from "../../src/inline/AutoAttach";
import { setPenInk } from "../../src/inline/PenInk";
import { setInkColorHex } from "../../src/ink/InkColor";
import { targetAt } from "../../src/inline/InkAttachments";
import { parsePage, serializePage } from "../../src/model/PageData";
import { installObsidianDom } from "./obsidianDom";
import { editorInfoField } from "./iphoneObsidianStub";

installObsidianDom();

const PAGE_ID = "text-moves-0001", PATH = "Text moves.md", OTHER = "Another note.md", COPY = "Text moves 1.md", COPY_ID = "text-moves-0002";
const LINE = "This is the word to move with.", TABLE = "| one | two |\n| --- | --- |\n| three | to move |";
const PLAIN = `---\nhandwriting-page-id: ${PAGE_ID}\n---\nAn opening line of the note.\n\n${LINE}\n\nOne more line, with a pink ring.\n\nA line under both of them.\n\nThe last line.`;
const ELSE = "---\ntitle: other\n---\nThe other note has other words.\n\nAnd no ink at all.";
const HOLDS = `${ELSE}\n\nOne more line of it, and one more.\n\nAnd a line under that.\n\nwords the note no longer has ${PLAIN.slice(PLAIN.indexOf("One more"))}`;
const FIRST_LINE = PLAIN.indexOf("An opening");
type Tie = "line" | "cell" | "closed";
let tie: Tie = "line", NOTE = PLAIN, WORD = 0, PINK_LINE = 0;
function setNote(text: string) { NOTE = text; WORD = text.indexOf("to move") + 3; PINK_LINE = text.indexOf("One more"); }
setNote(PLAIN);
const BLOCK_PX = 100, TITLE_PX = 30;
const RING = { x: 130, y: 16, r: 10 };

const ids = new Map<string, string>(), files = new Map<string, string>();
let shownNote = { path: PATH, id: PAGE_ID };
let pinkFrom = 0;
let wait = 0, writes = 0;
const frame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));
const settle = async (n: number) => { for (let i = 0; i < n; i++) await frame(); };
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const r1 = (v: number) => Math.round(v * 10) / 10;
const keep = (id: string, page: any) => { if (id !== ids.get(OTHER)) writes++; files.set(id, serializePage(page)); };
inlineInk.attachHost({
	readPageId: (p: string) => ids.get(p) ?? null,
	claimId: async (p: string, id: string) => { ids.set(p, id); return { pageId: id }; },
	loadSidecar: async (id: string) => (files.has(id) ? parsePage(files.get(id)!, id) : null),
	sidecarChanged: async () => { await sleep(wait); return false; },
	scheduleSidecar: keep, scheduleSidecarNow: async (id: string, page: any) => keep(id, page), notify: () => {},
} as any);

const setSource = StateEffect.define<boolean>();
const sourceField = StateField.define<boolean>({ create: () => false, update(v, tr) { for (const e of tr.effects) if (e.is(setSource)) v = e.value; return v; } });
class Table extends WidgetType {
	override eq(): boolean { return true; }
	toDOM(): HTMLElement {
		const block = document.createElement("div"), table = block.appendChild(document.createElement("table"));
		block.className = "cm-embed-block cm-table-widget markdown-rendered";
		table.style.cssText = "border-collapse:collapse";
		for (const line of TABLE.split("\n").filter((l) => !l.includes("---"))) {
			const row = table.appendChild(document.createElement("tr"));
			for (const cell of line.split("|").slice(1, -1)) {
				const wrap = row.appendChild(document.createElement("td")).appendChild(document.createElement("div"));
				wrap.className = "table-cell-wrapper";
				wrap.textContent = cell.trim();
			}
		}
		return block;
	}
}
const hideOf = (s: EditorState): DecorationSet => {
	const b = new RangeSetBuilder<Decoration>(), doc = s.doc.toString(), at = doc.indexOf("\n---\n"), live = !s.field(sourceField, false);
	if (s.doc.line(1).text === "---" && at > 0 && live) b.add(0, at + 4, Decoration.replace({ block: true }));
	const table = doc.indexOf(TABLE), line = doc.indexOf(LINE);
	if (table > 0 && live) b.add(table, table + TABLE.length, Decoration.replace({ widget: new Table(), block: true }));
	if (tie === "closed" && line > 0) b.add(line - 2, line + LINE.length, Decoration.replace({}));
	return b.finish();
};
function wordAt(p: Pane): { left: number; top: number } {
	const cell = [...p.view.contentDOM.querySelectorAll(".table-cell-wrapper")].find((w) => w.textContent!.includes("move"));
	if (!cell) return p.view.coordsAtPos(WORD, 1)!;
	const r = document.createRange(), i = cell.textContent!.indexOf("move");
	r.setStart(cell.firstChild!, i); r.setEnd(cell.firstChild!, i + 1);
	return r.getBoundingClientRect();
}
const hideField = StateField.define<DecorationSet>({
	create: hideOf, update: (d, tr) => (tr.docChanged || tr.effects.some((e) => e.is(setSource)) ? hideOf(tr.state) : d),
	provide: (f) => EditorView.decorations.from(f),
});

interface Pane { box: HTMLElement; host: HTMLElement; view: EditorView; props: HTMLElement; info: any }
const panes: Pane[] = [];
const overlayOf = (p: Pane): any => [...instances].find((o: any) => o.view === p.view);
const stateOf = (info: any, doc: string) => EditorState.create({ doc, extensions: [history(), EditorView.lineWrapping, sourceField, hideField, editorInfoField.init(() => info), inkOverlayExtension() as any,
	EditorView.theme({ "&": { width: "100%", height: "640px" }, ".cm-scroller": { overflowY: "auto", overflowX: "hidden" } })] });

function openPane(left: number, width: number, { late = false, empty = false } = {}): Pane {
	const box = document.body.appendChild(document.createElement("div"));
	box.style.cssText = `position:absolute;left:${left}px;top:40px;width:${width}px;height:640px;overflow:hidden`;
	const host = box.appendChild(document.createElement("div"));
	host.className = "markdown-source-view cm-s-obsidian mod-cm6 is-readable-line-width is-live-preview show-properties";
	host.style.cssText = "width:100%;height:100%;overflow:hidden";
	const info: any = { app: { commands: { executeCommandById: () => false }, vault: { getConfig: () => undefined } }, file: { path: PATH }, editor: {} };
	const view = new EditorView({ parent: host, state: stateOf(info, empty ? "" : NOTE) });
	const sizer = document.createElement("div"), container = document.createElement("div");
	sizer.className = "cm-sizer"; container.className = "cm-contentContainer";
	view.contentDOM.parentElement!.insertBefore(sizer, view.contentDOM);
	const title = sizer.appendChild(document.createElement("div")), props = sizer.appendChild(document.createElement("div"));
	title.style.cssText = `height:${TITLE_PX}px;flex:none`;
	props.style.cssText = `height:${late ? 0 : BLOCK_PX}px;flex:none;overflow:hidden`;
	sizer.appendChild(container); container.appendChild(view.contentDOM);
	if (empty) view.dispatch({ changes: { from: 0, insert: NOTE }, userEvent: "set", annotations: Transaction.addToHistory.of(false) });
	const p: Pane = { box, host, view, props, info };
	panes.push(p);
	if (late) { props.style.height = `${BLOCK_PX}px`; measure(p); }
	return p;
}

const rest = async () => { await settle(6); await sleep(500); await settle(6); };
async function show(p: Pane, path: string, text: string, { hide = 0, pen: down = false, measured = false, block = false, gap = "", emptied = false, held = () => {} } = {}) {
	if (emptied) { await frame(); await sleep(0); p.view.setState(stateOf(p.info, "")); }
	p.info.file = { path };
	if (emptied) await sleep(2);
	if (gap) {
		if (gap === "width") width(p, 700);
		else if (gap === "redraw") p.view.dispatch({});
		await settle(3); await sleep(gap === "timer" ? 1000 : 200); await settle(3);
	}
	p.props.style.height = `${BLOCK_PX}px`;
	p.view.setState(stateOf(p.info, text));
	if (block) return;
	if (down) { pen(p, "pointermove", 420, 560, 0); pen(p, "pointerdown", 420, 560, 1); for (let i = 1; i <= 8; i++) pen(p, "pointermove", 420 + 6 * i, 560 + (i % 2), 1); }
	await settle(hide);
	p.props.style.height = "0px";
	if (measured) measure(p);
	if (!down) return;
	for (let i = 9; i <= 40; i++) { pen(p, "pointermove", 420 + 6 * i, 560 + (i % 2), 1); await frame(); }
	held();
	pen(p, "pointerup", 660, 560, 0);
}
const measure = (p: Pane) => (p.view as any).measure();
function source(p: Pane, on: boolean) {
	p.view.dispatch({ effects: setSource.of(on) });
	p.host.classList.toggle("is-live-preview", !on);
	p.props.style.height = on ? "0px" : `${BLOCK_PX}px`;
	measure(p);
}
function width(p: Pane, w: number) { p.box.style.width = `${w}px`; measure(p); }
async function place(p: Pane, left: number, w: number, top = 40, block = BLOCK_PX) {
	await sleep(0);
	Object.assign(p.box.style, { left: `${left}px`, width: `${w}px`, top: `${top}px`, height: `${680 - top}px` });
	p.view.dom.style.height = `${680 - top}px`;
	p.props.style.height = `${block}px`;
	p.view.requestMeasure();
	await rest();
}

function patches(p: Pane, is: (r: number, g: number, b: number) => boolean): { x: number; y: number }[] {
	const cells = new Map<string, { x: number; y: number }>(), S = 8;
	for (const c of p.box.querySelectorAll("canvas")) {
		const r = c.getBoundingClientRect(), st = getComputedStyle(c);
		if (!c.width || !c.height || !r.width || st.display === "none" || st.visibility === "hidden" || st.opacity === "0") continue;
		const d = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data, k = c.width / r.width;
		for (let i = 0; i < d.length; i += 4) {
			if (d[i + 3]! < 128 || !is(d[i]!, d[i + 1]!, d[i + 2]!)) continue;
			const n = i / 4, x = r.left + (n % c.width) / k, y = r.top + Math.floor(n / c.width) / k;
			cells.set(`${Math.floor(x / S)},${Math.floor(y / S)}`, { x, y });
		}
	}
	const out: { x: number; y: number }[] = [], left = new Set(cells.keys());
	for (const first of cells.keys()) {
		if (!left.has(first)) continue;
		const todo = [first]; left.delete(first);
		let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
		while (todo.length) {
			const id = todo.pop()!, q = cells.get(id)!, [cx, cy] = id.split(",").map(Number) as [number, number];
			x0 = Math.min(x0, q.x); y0 = Math.min(y0, q.y); x1 = Math.max(x1, q.x); y1 = Math.max(y1, q.y);
			for (const dy of [-1, 0, 1]) for (const dx of [-1, 0, 1]) { const j = `${cx + dx},${cy + dy}`; if (left.has(j)) { left.delete(j); todo.push(j); } }
		}
		out.push({ x: (x0 + x1) / 2, y: (y0 + y1) / 2 });
	}
	return out;
}
const text = (p: Pane) => ({ left: [...p.view.contentDOM.querySelectorAll(".cm-line")].map((l) => l.getBoundingClientRect()).find((r) => r.width > 0)!.left, top: p.view.documentTop });
function look(p: Pane) {
	const o = overlayOf(p), t = text(p), c = wordAt(p), near = (at: { x: number; y: number }) => (q: { x: number; y: number }) => [Math.round((q.x - at.x) / 3) * 3 || 0, Math.round((q.y - at.y) / 3) * 3 || 0];
	const f = o.lineAnchors.follow, at = (id: string) => { const g = f.groupOffset(id); return g ? [r1(g.dx), r1(g.dy)] : null; };
	return {
		blue: patches(p, (r, g, b) => b - r > 120 && b - g > 120).map(near({ x: c.left + RING.x, y: c.top + RING.y })),
		pink: patches(p, (r, g, b) => r - g > 120 && b - g > 120).map(near({ x: t.left + refs.pink.x + RING.x, y: t.top + refs.pink.y + RING.y })),
		pin: f.followsText("att-pink") ? "chain" : "drag it to the text", gone: (o.lineAnchors.peers ?? []).filter((h: any) => ![...instances].some((i: any) => i.lineAnchors === h)).length, is: { blue: at("att-blue"), pink: at("att-pink") }, right: { blue: [r1(c.left - t.left - refs.blue.x), r1(c.top - t.top - refs.blue.y)], pink: [0, 0] },
	};
}
function kept(p: Pane) {
	const page = JSON.parse(files.get(shownNote.id)!), shown = (id: string) => { const s = page.attachments.find((a: any) => a.id === id).shown; return s ? [r1(s.dx), r1(s.dy)] : [0, 0]; };
	const line = (id: string) => { const a = page.strokes.find((s: any) => s.id === id).lineAnchor; return a ? [a.line, r1(a.y - a.top)] : null; };
	const a = page.strokes.find((s: any) => s.id === "blue").lineAnchor, doc = p.view.state.doc;
	const by = a && a.line <= doc.lines ? r1(p.view.lineBlockAt(doc.line(a.line).from).top - a.top) : null;
	return { shown: { blue: shown("att-blue"), pink: shown("att-pink") }, line: { blue: line("blue"), pink: line("pink") }, by, pinkMoved: page.attachments.find((a: any) => a.id === "att-pink").target.from - pinkFrom, strokes: page.strokes.length };
}
async function saved(p: Pane) {
	const n = writes;
	inlineInk.save(shownNote.path);
	await settle(4);
	writes = n;
	return kept(p);
}

let refs = { blue: { x: 0, y: 0 }, pink: { x: 0, y: 0 } };
function inkFile(sig: { width: number; font: number }, pink: "own" | "other", wrong: boolean) {
	const ring = (id: string, color: string, at: { x: number; y: number }, extra: object) => {
		const pts: number[] = [];
		for (let i = 0; i <= 24; i++) pts.push(at.x + RING.x + RING.r * Math.cos((i * Math.PI) / 12), at.y + RING.y + RING.r * Math.sin((i * Math.PI) / 12), 0.5, i * 8);
		return { id, tool: "pen", color, width: 3, createdAt: 1, pts, ...extra };
	};
	const rec = (id: string, strokeId: string, target: object, ref: { x: number; y: number }, extra: object) => ({ v: 1, id, strokeIds: [strokeId], target, ref, layout: { width: sig.width, font: sig.font }, probe: { id: strokeId, x: ref.x + RING.x + RING.r, y: ref.y + RING.y }, ...extra });
	const from = pink === "own" ? PINK_LINE : FIRST_LINE, lost = { ...targetAt(NOTE, from, from + 8, "range"), before: "words the note no longer has " };
	pinkFrom = from;
	return JSON.stringify({ schemaVersion: 1, pageId: PAGE_ID, surface: "inline", textBoxes: [], images: [],
		strokes: [ring("blue", "#0000ff", refs.blue, wrong ? { lineAnchor: { line: 3, top: 0, y: 12, key: 1, width: sig.width, fontPx: sig.font, above: 1 } } : {}), ring("pink", "#ff00ff", refs.pink, {})],
		attachments: [rec("att-blue", "blue", targetAt(NOTE, WORD, WORD + 4, "range"), refs.blue, wrong ? { shown: { dx: 40, dy: 260 } } : {}), rec("att-pink", "pink", lost, refs.pink, {})] });
}

function pen(p: Pane, type: string, x: number, y: number, buttons: number) {
	const r = p.box.getBoundingClientRect(), init = { bubbles: true, cancelable: true, composed: true, pointerType: "pen", pointerId: 31, isPrimary: true, clientX: r.left + x, clientY: r.top + y, buttons, button: type === "pointermove" ? -1 : 0, pressure: buttons ? 0.5 : 0 };
	document.elementFromPoint(init.clientX, init.clientY)?.dispatchEvent(new PointerEvent(type, init));
}
async function stroke(p: Pane) {
	pen(p, "pointermove", 420, 560, 0); pen(p, "pointerdown", 420, 560, 1);
	for (let i = 1; i <= 8; i++) { pen(p, "pointermove", 420 + 6 * i, 560 + (i % 2), 1); if (i % 3 === 0) await frame(); }
	pen(p, "pointerup", 468, 560, 0);
	await rest();
}
function markedWord(p: Pane, words = "word to move", doc = NOTE) {
	const from = doc.indexOf(words), l = p.view.coordsAtPos(from, 1)!, e = p.view.coordsAtPos(from + 4, -1)!;
	return { left: l.left, right: e.right, y: (l.top + l.bottom) / 2 };
}
async function through(p: Pane, w = markedWord(p), wait = 3000) {
	const b = p.box.getBoundingClientRect(), x = w.left - b.left, y = w.y - b.top, by = (w.right - w.left) / 8;
	pen(p, "pointermove", x, y, 0); pen(p, "pointerdown", x, y, 1);
	for (let i = 1; i <= 8; i++) { pen(p, "pointermove", x + by * i, y, 1); if (i % 3 === 0) await frame(); }
	pen(p, "pointerup", x + 8 * by, y, 0);
	await sleep(wait);
}
function ownTie(p: Pane) {
	const page = JSON.parse(files.get(PAGE_ID)!), made = page.attachments.find((a: any) => a.id !== "att-blue" && a.id !== "att-pink");
	if (!made) return null;
	const w = markedWord(p), g = overlayOf(p).lineAnchors.follow.groupOffset(made.id);
	const at = patches(p, (r, green, b) => green - r > 60 && green - b > 60).map((q) => [Math.round(q.x - (w.left + w.right) / 2), Math.round(q.y - w.y)]);
	return { text: made.target.text, at: at.filter((d) => Math.abs(d[0]!) < 40), is: g ? [r1(g.dx), r1(g.dy)] : null, kept: made.shown ? [r1(made.shown.dx), r1(made.shown.dy)] : [0, 0] };
}
const undone = async (p: Pane) => { p.view.focus(); undo(p.view); await rest(); };

async function scene(name: string, o: { pink?: "own" | "other"; hide?: number; wait?: number; pen?: boolean; measured?: boolean; canvas?: boolean; tie?: Tie; longer?: boolean; even?: boolean; twice?: boolean; unsaved?: boolean; source?: boolean; gap?: "redraw" | "width" | "timer" } = {}) {
	setPenInk(true); setScrollExpansionEnabled(o.canvas !== false); setInlineTool("pen"); setInkColorHex("pen", "#008000");
	setAutoAttach(name === "automatic" || o.gap === "timer");
	wait = 0;
	tie = o.tie ?? "line";
	shownNote = { path: PATH, id: PAGE_ID };
	setNote(tie === "cell" ? PLAIN.replace(LINE, TABLE) : PLAIN);
	ids.set(PATH, PAGE_ID);
	files.set(PAGE_ID, JSON.stringify({ schemaVersion: 1, pageId: PAGE_ID, surface: "inline", strokes: [], textBoxes: [], images: [], attachments: [] }));
	const probe = openPane(0, 900);
	await rest();
	const t = text(probe), at = (c: { left: number; top: number }) => ({ x: r1(c.left - t.left), y: r1(c.top - t.top) }), word = at(wordAt(probe));
	refs = { blue: { x: word.x - 8, y: word.y + 24 }, pink: at(probe.view.coordsAtPos(PINK_LINE, 1)!) };
	const sig = overlayOf(probe).lineAnchors.sig, s = { width: sig.width, font: sig.fontPx };
	probe.view.destroy(); probe.box.remove(); panes.length = 0;
	inlineInk.byPath.clear();
	files.set(PAGE_ID, inkFile(s, o.pink ?? "own", name === "wrong file"));
	wait = o.wait ?? 60;
	const steps: { step: string; look: ReturnType<typeof look>; wrote: number; reads?: number; saved?: ReturnType<typeof kept>; own?: ReturnType<typeof ownTie> }[] = [];
	const step = async (what: string, p: Pane, save = false) => { const wrote = writes; writes = 0; steps.push({ step: what, look: look(p), wrote, ...(save ? { saved: await saved(p) } : {}), ...(name === "automatic" ? { own: ownTie(p) } : {}) }); };
	writes = 0;
	const a = openPane(name === "side bars" ? 200 : 0, name === "second pane" ? 700 : name === "side bars" ? 1000 : 900);
	await rest();
	await step("open", a, name !== "second pane" && name !== "again");
	if (name === "second pane") {
		const b = openPane(700, 700, { late: true, empty: true });
		await rest();
		await step("second pane", b, true);
		await stroke(b); await step("written", b, true);
		await undone(b); await step("undone", b, true);
	} else if (name === "source") {
		source(a, true); await rest(); await step("Source", a, true);
		await stroke(a); await step("written", a, true);
		source(a, false); await rest(); await step("back", a, true);
		await stroke(a); await step("written", a, true);
		await undone(a); await step("undone", a, true);
	} else if (name === "width") {
		width(a, 520); await rest(); await step("narrow", a, true);
		width(a, 900); await rest(); await step("wide", a, true);
		await stroke(a); await step("written", a, true);
	} else if (name === "automatic") {
		await through(a); await rest(); await step("tied", a, true);
		for (const n of [1, 2]) {
			await show(a, OTHER, ELSE, o); await sleep(3000);
			await show(a, PATH, NOTE, o); await rest(); await step(`back ${n}`, a, true);
			await sleep(2500);
		}
	} else if (name === "copy") {
		ids.set(COPY, COPY_ID);
		files.set(COPY_ID, JSON.stringify({ ...JSON.parse(inkFile(s, "own", false)), pageId: COPY_ID }));
		shownNote = { path: COPY, id: COPY_ID };
		await show(a, COPY, NOTE, o); await rest(); await step("copy", a, true);
		a.view.dispatch({ changes: { from: FIRST_LINE, insert: "A line typed above.\n" }, userEvent: "input.type" });
		setNote(a.view.state.doc.toString());
		await rest(); await step("typed", a, true);
	} else if (name === "again") {
		await show(a, OTHER, o.gap ? HOLDS : ELSE, { block: true }); await rest();
		if (o.gap === "timer") {
			await through(a, markedWord(a, "note has other", HOLDS), 2500);
			if (inlineInk.attachments(OTHER).length === 0) throw new Error("automatic attach tied nothing in the note before");
		}
		if (o.longer) setNote(NOTE.slice(0, FIRST_LINE) + "A line put in while away.\n\n" + NOTE.slice(FIRST_LINE));
		if (o.even) setNote(NOTE.replace("An opening", "An openin").replace("\n\nThis", "\n\n\nThis"));
		let reads = 0;
		await show(a, PATH, NOTE, { ...o, held: () => {
			steps.push({ step: "pen down", look: look(a), wrote: writes, saved: kept(a) });
			const v = overlayOf(a), read = v.followRefAt;
			v.followRefAt = function (...args: any[]) { reads++; return read.apply(this, args); };
		} });
		await rest();
		await step("again", a, !o.twice);
		if (o.pen) steps.at(-1)!.reads = reads;
		if (o.twice) {
			await sleep(2000); await step("2 s later", a);
			await show(a, OTHER, ELSE, { block: true }); await rest();
			await show(a, PATH, NOTE, o); await rest(); await step("once more", a);
			await sleep(2000); await step("2 s later", a, true);
		}
	} else if (name === "side bars") {
		await place(a, 0, 1400); await step("both gone", a, true);
		await stroke(a); await step("written", a, true);
		await place(a, 200, 1000); await step("both there", a, true);
		await place(a, 0, 1200); await step("one gone", a, true);
		await place(a, 200, 1000); await step("one there", a, true);
	} else if (name === "tab bar") {
		await place(a, 0, 900, 0, BLOCK_PX + 40); await step("gone", a, true);
		await stroke(a); await step("written", a, true);
		await place(a, 0, 900); await step("there", a, true);
	} else if (name === "link back") {
		for (let n = 0; n < 2; n++) {
			await show(a, OTHER, ELSE, { block: true }); await rest();
			if (o.unsaved) a.view.dispatch({ changes: { from: ELSE.length, insert: "x" }, userEvent: "input.type" });
			await show(a, PATH, NOTE, { measured: true, emptied: !!o.unsaved }); await rest();
		}
		await step("back", a);
		a.view.focus();
		if (o.source) {
			source(a, true); await rest(); await step("Source", a);
			await stroke(a); await step("written", a, true);
			source(a, false); await rest(); await step("Live", a, true);
		} else {
			a.view.dispatch({ changes: { from: FIRST_LINE, insert: "A line typed above.\n" }, userEvent: "input.type" });
			setNote(a.view.state.doc.toString());
			await rest(); await step("typed", a);
			await stroke(a); await step("typed, written", a, true);
			a.view.destroy(); a.box.remove(); panes.length = 0;
			inlineInk.byPath.clear();
			const b = openPane(0, 900); await rest(); await step("typed, opened anew", b, true);
		}
	} else if (name === "wrong file") {
		await stroke(a); await step("written", a, true);
	}
	return steps;
}

async function reads(kind: "scroll" | "type" | "idle") {
	const p = openPane(0, 900);
	await rest();
	const n = { boxes: 0, ranges: 0, syncs: 0 }, o = overlayOf(p), E = Element.prototype, R = Range.prototype;
	const box = E.getBoundingClientRect, one = R.getBoundingClientRect, many = R.getClientRects, sync = o.syncCamera;
	E.getBoundingClientRect = function () { n.boxes++; return box.call(this); };
	R.getBoundingClientRect = function () { n.ranges++; return one.call(this); };
	R.getClientRects = function () { n.ranges++; return many.call(this); };
	o.syncCamera = function () { n.syncs++; return sync.call(this); };
	try {
		if (kind === "scroll") for (let i = 0; i < 30; i++) { p.view.scrollDOM.scrollTop += 2; await frame(); }
		else if (kind === "type") for (let i = 0; i < 20; i++) { p.view.dispatch({ changes: { from: FIRST_LINE, insert: i % 5 ? "x" : "\n" }, userEvent: "input.type" }); await frame(); }
		else await settle(30);
		await settle(4);
	} finally { E.getBoundingClientRect = box; R.getBoundingClientRect = one; R.getClientRects = many; delete o.syncCamera; }
	return n;
}

(window as any).tm = { scene, reads };

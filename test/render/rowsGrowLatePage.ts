import { EditorState, StateEffect, StateField } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { Platform } from "obsidian";
import { inlineInk, inkOverlayExtension, overlayForPath, setInlineTool, setScrollExpansionEnabled } from "../../src/inline/InkOverlay";
import * as Ink from "../../src/inline/InkOverlay";
import { setPenInk } from "../../src/inline/PenInk";
import { parsePage, serializePage, type PageData } from "../../src/model/PageData";
import { computeBBox } from "../../src/ink/Stroke";
import { installObsidianDom } from "./obsidianDom";
import { editorInfoField } from "./iphoneObsidianStub";

Object.assign(Platform, { isMobile: false, isDesktop: true, isIosApp: false, isDesktopApp: true, isMobileApp: false, isPhone: false, isWin: true });
installObsidianDom();
const PATH = "notes/rows-grow-late.md", PANE = 834, LINES = 3000;
const O = (): any => overlayForPath(PATH);
const frame = () => new Promise<void>(r => requestAnimationFrame(() => r())), frames = async (n: number) => { for (let i = 0; i < n; i++) await frame(); };
const r1 = (v: number) => Math.round(v * 10) / 10, since = () => Math.round(performance.now() - t0);
const isHead = (text: string) => text.startsWith("## ");
const NOTE = Array.from({ length: LINES }, (_, i) => (i % 4 === 3 ? `row ${i + 1} of the note with a few plain words in it` : `## heading of part ${i + 1}`)).join("\n");
const ID = "a0d17000-0000-4000-8000-000000081000", TOP = `---\nhandwriting-page-id: ${ID}\n---`, BOX = 114;
const topHidden = StateField.define<DecorationSet>({ create: s => Decoration.set([Decoration.replace({ block: true }).range(0, s.doc.line(3).to)]), update: v => v, provide: f => EditorView.decorations.from(f) });

const HIDDEN = Decoration.replace({}), HEAD = Decoration.line({ class: "HyperMD-header HyperMD-header-2" });
let late = [20];
let words = 0, given = 0;
let holds = false;
const read = new Uint8Array(LINES + 1), READ = StateEffect.define<null>();
function forget(v: EditorView) { const d = v.state.doc, drawn = v.visibleRanges.map(r => [d.lineAt(r.from).number, d.lineAt(r.to).number] as const); for (let n = 1; n <= d.lines; n++) if (read[n] && !drawn.some(([a, b]) => n >= a && n <= b)) read[n] = 0; }
function each(v: EditorView, on: (number: number, from: number, text: string) => void) { let last = -1; for (const { from, to } of v.visibleRanges) for (let p = from; p <= to;) { const l = v.state.doc.lineAt(p); p = l.to + 1; if (l.from > last) on(l.number, l.from, l.text); last = l.from; } }
function dress(v: EditorView): DecorationSet { const all: ReturnType<typeof HEAD.range>[] = []; each(v, (n, from, text) => { if (isHead(text) && read[n]) all.push(HEAD.range(from), HIDDEN.range(from, from + 3)); }); return Decoration.set(all, true); }
let busy = false, waits = 0;
const grown: { t: number; headings: number }[] = [];
let pictures = 0;
function readSoon(v: EditorView) { if (waits || words || holds) return; if (pictures) { waits = 1; void frames(pictures).then(() => { waits--; readMarks(v, 1); }); return; } const when = late; waits = when.length; when.forEach((ms, i) => window.setTimeout(() => { waits--; readMarks(v, when.length - i); }, ms)); }
function readMarks(v: EditorView, parts: number) {
	let headings = 0, unread = 0;
	each(v, (n, _from, text) => { if (!read[n] && unread++ % parts === 0) { read[n] = 1; if (isHead(text)) headings++; } });
	if (!headings) return;
	grown.push({ t: since(), headings });
	if (busy) { let left = 9; const spin = () => v.requestMeasure({ read: () => null, write: () => { if (--left > 0) spin(); } }); spin(); }
	v.dispatch({ effects: READ.of(null) });
	const come = penComes;
	penComes = null;
	come?.();
}
function give() {
	if (!words) throw new Error("premise: the headings have had their look already");
	const parts = words--;
	given = since();
	readMarks(view, parts);
}
const look = () => new Promise<void>((done, no) => window.setTimeout(() => { try { give(); done(); } catch (e) { no(e); } }));
const afterPaint = () => new Promise<void>(done => requestAnimationFrame(() => { const c = new MessageChannel(); c.port1.onmessage = () => done(); c.port2.postMessage(0); }));
const dresser = ViewPlugin.fromClass(class {
	decorations: DecorationSet;
	constructor(v: EditorView) { this.decorations = dress(v); readSoon(v); }
	update(u: ViewUpdate) {
		if (u.viewportChanged) { forget(u.view); readSoon(u.view); }
		if (u.docChanged || u.viewportChanged || u.transactions.some(t => t.effects.some(e => e.is(READ)))) this.decorations = dress(u.view);
	}
}, { decorations: p => p.decorations });

export type Gone = { line: number | null; ms: number; under: number | null };
let view: EditorView, leaf: HTMLElement, t0 = 0, held = 0, aim = 0;
let file = "";
let penComes: (() => void) | null = null, penAt: number | null = null, glass: { n: number; under: number; left: number } | null = null;
const rows = () => (Array.from(view.contentDOM.children) as HTMLElement[]).filter(b => b.classList.contains("cm-line"));
const numberOf = (el: HTMLElement) => view.state.doc.lineAt(view.posAtDOM(el)).number;
const at = (y: number) => rows().find(b => { const r = b.getBoundingClientRect(); return y >= r.top && y < r.bottom; });
const listMiddle = (n: number) => { const b = view.lineBlockAt(view.state.doc.line(n).from); return view.documentTop + (b.top + b.bottom) / 2; };
const middleOf = (n: number) => { const from = view.state.doc.line(n).from, r = rows().find(b => view.posAtDOM(b) === from)?.getBoundingClientRect(); return r && r.height ? (r.top + r.bottom) / 2 : null; };
const pane = () => view.scrollDOM.getBoundingClientRect(), mid = () => (pane().top + pane().bottom) / 2;
const bare = () => rows().filter(b => isHead(b.textContent!) && !b.classList.contains("HyperMD-header") && view.posAtDOM(b) > 0).length;

type Frame = { t: number; off: number | null; scroll: number; bare: number };
type Write = { t: number; from: number; to: number; who: string };
const seen: Frame[] = [], said: string[] = [], writes: Write[] = [];
let watching = false;
type Step = { t: number; asked: number; went: number };
const steps: Step[] = [];
const down = new Set<number>();
for (const [type, on] of [["pointerdown", true], ["pointerup", false], ["pointercancel", false]] as const) window.addEventListener(type, e => { if (e.pointerType !== "touch") return; if (on) down.add(e.pointerId); else down.delete(e.pointerId); }, true);
const rowAt = (y: number) => { const b = at(y)!, r = b.getBoundingClientRect(); return { n: numberOf(b), under: r1(y - r.top), left: r.left, t: since() }; };
let edge = 0, pressed: ReturnType<typeof rowAt> | null = null;
window.addEventListener("pointerdown", e => { if (e.pointerType !== "pen") return; edge = rows()[0]!.getBoundingClientRect().left; pressed = at(e.clientY) ? rowAt(e.clientY) : null; }, true);
const painted = new MessageChannel();
painted.port1.onmessage = () => { if (penAt !== null) { const b = at(penAt); glass = b ? { n: numberOf(b), under: r1(penAt - b.getBoundingClientRect().top), left: b.getBoundingClientRect().left } : null; } if (watching) { const m = middleOf(held); seen.push({ t: since(), off: m === null ? null : r1(m - aim), scroll: r1(view.scrollDOM.scrollTop), bare: bare() }); } };
const pump = () => { requestAnimationFrame(pump); if (watching) painted.port2.postMessage(0); };
requestAnimationFrame(pump);
function listen() {
	const warn = console.warn, top = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop")!;
	console.warn = (...a: unknown[]) => { said.push(`${since()} ${String(a[0]).slice(0, 80)}`); warn.apply(console, a); };
	Object.defineProperty(Element.prototype, "scrollTop", { configurable: true, enumerable: true, get() { return top.get!.call(this); }, set(to: number) {
		const from = top.get!.call(this) as number;
		top.set!.call(this, to);
		if (watching && this === view.scrollDOM) writes.push({ t: since(), from: r1(from), to: r1(top.get!.call(this) as number), who: new Error().stack!.split("\n").slice(2, 9).map(s => /at (?:Object\.|_?\w*\.)?([\w$.<>]+)/.exec(s)?.[1] ?? "?").join(" < ") });
	} });
}

(window as any).grow = {
	async open(canvas: boolean, top = false, ink: number[] = [], high = false) {
		leaf = document.body.appendChild(document.createElement("div"));
		const content = leaf.appendChild(document.createElement("div")), el = content.appendChild(document.createElement("div"));
		leaf.className = "workspace-leaf-content"; leaf.setAttribute("data-type", "markdown"); content.className = "view-content"; el.className = "markdown-source-view mod-cm6";
		el.style.cssText = `position:relative;margin-left:40px;margin-top:40px;width:1400px;height:${PANE}px;overflow:hidden`;
		setPenInk(true); setScrollExpansionEnabled(canvas); (Ink as any).setRegularNoteZoomEnabled?.(true); setInlineTool("pen");
		const id = ID;
		const old = parsePage(JSON.stringify({ schemaVersion: 1, pageId: id, surface: "inline", strokes: [], textBoxes: [], images: [], attachments: [] }), id).data;
		let write = (_: string) => {};
		const had = new Promise<string>(done => { write = done; }), inkBy = (head: number, words: number) => { for (const n of ink) {
			const y = (n - 1 - Math.floor((n - 1) / 4)) * head + Math.floor((n - 1) / 4) * words + 6, points = [0, 1, 2, 3].map(i => ({ x: 300 + i * 8, y: y + (i % 2), pressure: 0.5, t: i }));
			old.strokes.push({ id: `row-${n}`, tool: "pen", color: "#de6b12", width: 2, createdAt: 1, points, bbox: computeBBox(points, 2) } as any);
		} write(serializePage(old)); };
		if (!ink.length) inkBy(0, 0);
		inlineInk.attachHost({ readPageId: () => id, claimId: async () => ({ pageId: id }), loadSidecar: async (i: string) => parsePage(await had, i), scheduleSidecar: (_id: string, page: PageData) => { file = serializePage(page); }, scheduleSidecarNow: async (_id: string, page: PageData) => { file = serializePage(page); }, notify: () => {} } as any);
		const app = { commands: { executeCommandById: () => false }, vault: { getConfig: (k: string) => (k === "readableLineLength" ? false : undefined) } };
		view = new EditorView({ parent: el, state: EditorState.create({ doc: top ? [TOP, ...NOTE.split("\n").slice(3)].join("\n") : NOTE, extensions: [EditorView.lineWrapping, top ? topHidden : [], editorInfoField.init(() => ({ app, file: { path: PATH }, editor: {} }) as any), inkOverlayExtension(), dresser, high ? EditorView.theme({ ".cm-line": { height: "15px" }, ".cm-line.HyperMD-header": { height: "22px", boxSizing: "border-box" } }) : [],
			EditorView.theme({ "&": { width: "100%", height: PANE + "px" }, ".cm-scroller": { overflowY: "auto", overflowX: "hidden" }, ".cm-content": { fontSize: "10px", lineHeight: "15px" } })] }) });
		const sizer = document.createElement("div"), container = document.createElement("div");
		sizer.className = "cm-sizer"; container.className = "cm-contentContainer";
		view.contentDOM.parentElement!.insertBefore(sizer, view.contentDOM); if (top) sizer.appendChild(document.createElement("div")).style.height = `${BOX}px`; sizer.appendChild(container); container.appendChild(view.contentDOM);
		view.requestMeasure();
		for (let i = 0; i < 60 && !O(); i++) await frame();
		await frames(20);
		const head = middleOf(2)! - middleOf(1)!, words = middleOf(5)! - middleOf(3)! - head;
		if (ink.length) inkBy(head, words);
		for (let i = 0; i < 240 && inlineInk.strokes(PATH).length < ink.length; i++) await frame();
		listen();
		return { canvas: !!O().canvasMode, lines: view.state.doc.lines, head, words, ink: inlineInk.strokes(PATH).length };
	},
	ties(put = false): Record<string, number | null> {
		if (put) inlineInk.save(PATH);
		const all = (put ? JSON.parse(file).strokes : inlineInk.strokes(PATH)) as { id: string; lineAnchor?: { line: number } }[];
		return Object.fromEntries(all.map(s => [s.id.slice(4), s.lineAnchor?.line ?? null]));
	},
	soon(n: number) { pictures = n; },
	async toTop() { const s = view.scrollDOM, p = pane(), text = view.contentDOM.getBoundingClientRect(); if (Math.min(text.right, p.right) - Math.max(text.left, p.left) < 100) s.scrollLeft += text.left - p.left; s.scrollTop = 0; await frames(40); },
	async down(n: number, most: number): Promise<Gone> {
		const o = O(), s = view.scrollDOM, stroke = () => inlineInk.strokes(PATH).find(q => q.id === `row-${n}`)!;
		for (let i = 0; i < 2000 && (middleOf(n) ?? Infinity) > mid(); i++) { s.scrollTop += 60; await frames(2); }
		const there = performance.now();
		while (!stroke().lineAnchor && performance.now() - there < most) await frame();
		const ms = Math.round(performance.now() - there), q = stroke(), p = q.points[0]!, row = rows().find(b => numberOf(b) === n)?.getBoundingClientRect();
		const y = o.container.getBoundingClientRect().top + o.camera.worldToScreen(p.x, p.y + (Number(o.lineAnchors.dyOf(q)) || 0)).y * o.cssScale + o.inkInputPanY();
		return { line: q.lineAnchor?.line ?? null, ms, under: row ? r1(y - row.top) : null };
	},
	async start(k: number, n: number, known: boolean) {
		const s = view.scrollDOM, to = async (line: number, until: number) => { for (let i = 0, still = 0; i < 80 && still < until; i++) { const m = middleOf(line), by = (m ?? listMiddle(line)) - mid(); if (m !== null && Math.abs(by) < 2 && !waits) still++; else { still = 0; if (Math.abs(by) >= 2) s.scrollTop += by / O().pinchScaleNow; } await frames(4); } };
		O().zoomNoteBy(k / O().pinchScaleNow);
		await frames(60);
		if (known) for (let line = 800; line <= 2200; line += 100) await to(line, 1);
		await to(n, 5);
		aim = mid(); held = numberOf(at(aim)!); aim = middleOf(held)!;
		return { k: O().pinchScaleNow as number, n: held, y: aim, bare: bare() };
	},
	lose() {
		const v = view as any, choice = v.viewState, fits = choice.viewportIsAppropriate, measure = v.measure, choose = choice.measure;
		let turn = 0, open = true;
		const spin = () => v.requestMeasure({ read: () => null, write: () => { if (open) spin(); } });
		choice.viewportIsAppropriate = function (...a: unknown[]) { return open || fits.apply(this, a); };
		v.measure = function (...a: unknown[]) { turn = 0; if (open && O().panAnchorHold) spin(); return measure.apply(this, a); };
		choice.measure = function (...a: unknown[]) { if (++turn === 7) open = false; return choose.apply(this, a); };
	},
	busy() { busy = true; },
	watch(when: number[], parts = 0, hold = false) {
		late = when; words = parts; holds = hold; seen.length = said.length = writes.length = grown.length = 0; t0 = performance.now(); watching = true;
		if (hold) void (async () => {
			for (let still = 0; still < 2; still = O().pinchScaleNow < 0.12 && !down.size && O().pinchRefScale === null && !O().panAnchorHold ? still + 1 : 0) await frame();
			holds = false;
			given = since() + late.at(-1)!;
			readSoon(view);
		})();
	},
	lifted() { seen.length = writes.length = 0; t0 = performance.now(); },
	focus() { view.contentDOM.focus({ preventScroll: true }); return document.activeElement === view.contentDOM; },
	now: () => since(),
	look,
	async lookAs(when: "it glides" | "it rests") {
		if (when === "it glides") { const from = steps.length; for (let i = 0; i < 300 && steps.length < from + 8; i++) await frame(); if (steps.length < from + 8) throw new Error("premise: the page glides"); }
		else for (let n = -1, since = performance.now(); performance.now() - since < 400; await frame()) if (steps.length !== n) { n = steps.length; since = performance.now(); }
		give();
	},
	async given() { for (let i = 0; i < 600 && holds; i++) await frame(); if (words || holds) throw new Error("premise: the test has given its word for all of them, and the zoom has landed"); return given; },
	fingers: () => down.size,
	async plain(many: number) { for (let i = 0; i < 120 && bare() <= many; i++) await frame(); return bare(); },
	jump(n: number) { view.dispatch({ effects: EditorView.scrollIntoView(view.state.doc.line(n).from, { y: "center" }) }); return since(); },
	async shows(n: number) { await frames(6); const m = middleOf(n), p = pane(); return m !== null && m > p.top && m < p.bottom; },
	straight(by: number) { view.dispatch({ effects: READ.of(null) }); view.scrollDOM.scrollTop += by; return since(); },
	size(by: number) { const el = view.dom.parentElement!; el.style.width = `${el.offsetWidth + by}px`; return since(); },
	canvas(on: boolean) { setScrollExpansionEnabled(on); return since(); },
	zoom: () => O().pinchScaleNow as number,
	hundred() { O().resetNoteZoom(); return since(); },
	mark() { held = numberOf(at(mid()) ?? rows().at(-1)!); aim = middleOf(held)!; return since(); },
	hide(on: boolean) { const was = view.scrollDOM.scrollTop; leaf.style.display = on ? "none" : ""; return on ? was : view.scrollDOM.scrollTop; },
	follow(y: number) {
		const router = O().router, carry = router.carryScrollBy;
		held = numberOf(at(y) ?? rows().at(-1)!); aim = middleOf(held)!;
		router.carryScrollBy = function (this: unknown, dx: number, dy: number) {
			let was = middleOf(held);
			if (was === null || was < pane().top || was > pane().bottom) { const by = was === null ? seen.at(-1)?.off ?? 0 : was - aim; held = numberOf(at(mid()) ?? rows().at(-1)!); was = middleOf(held)!; aim = was - by; }
			const done = carry.call(this, dx, dy), went = middleOf(held)! - was;
			aim += went;
			steps.push({ t: since(), asked: dy, went });
			return done;
		};
		return since();
	},
	steps: () => steps.slice(),
	ends() { const p = pane(), top = middleOf(1), foot = middleOf(LINES); return { top: top === null ? null : r1(top - p.top), foot: foot === null ? null : r1(p.bottom - foot) }; },
	glide(v: number) { O().router.startFling(0, v); return since(); },
	rowAt,
	pressed() { if (!pressed) throw new Error("premise: the pen came down on a row"); return pressed; },
	penAsTheyGrow(when: "before" | "after", y: number) {
		if (!words) throw new Error("premise: the headings have grown already");
		penAt = y;
		const send = (type: string, x: number, buttons: number) => (document.elementFromPoint(x, y) ?? view.contentDOM).dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, composed: true, pointerType: "pen", pointerId: 77, isPrimary: true, clientX: x, clientY: y, buttons, pressure: buttons ? 0.5 : 0 }));
		return new Promise((done, no) => {
			const come = async () => {
				const on = glass!, b = at(y) ?? rows().filter(r => r.getBoundingClientRect().top <= y).at(-1)!, x = b.getBoundingClientRect().left + 40, t = since(), page = numberOf(b);
				send("pointerdown", x, 1);
				for (let i = 1; i <= 10; i++) { await frame(); send("pointermove", x + 2 * i, 1); }
				send("pointerup", x + 20, 0);
				await frames(6);
				done({ ...on, page, t, x });
			};
			penComes = when === "before" ? () => { void Promise.resolve().then(() => undefined).then(() => undefined).then(come).catch(no); } : () => { requestAnimationFrame(() => { const c = new MessageChannel(); c.port1.onmessage = () => void come().catch(no); c.port2.postMessage(0); }); };
			void frames(4).then(afterPaint).then(give).catch(no);
		});
	},
	async written(n: number) {
		const o = O(), s = inlineInk.strokes(PATH).at(-1)!, t = since(), r = o.container.getBoundingClientRect(), p = s.points[0]!, y = r.top + o.camera.worldToScreen(p.x, p.y + (Number(o.lineAnchors.dyOf(s)) || 0)).y * o.cssScale + o.inkInputPanY();
		const row = rows().find(b => numberOf(b) === n)?.getBoundingClientRect(), under = row ? r1(y - row.top) : null;
		const line = () => (file ? JSON.parse(file).strokes.find((q: { id: string }) => q.id === s.id)?.lineAnchor?.line ?? null : null) as number | null;
		for (let i = 0; i < 240 && line() === null; i++) await frame();
		return { across: r1(r.left + o.camera.worldToScreen(p.x, p.y).x * o.cssScale + o.inkInputPanX() - rows()[0]!.getBoundingClientRect().left), edge, line: line(), now: inlineInk.strokes(PATH).find(q => q.id === s.id)?.lineAnchor?.line ?? null, y: r1(y), under, t, filed: since() };
	},
	seen(n: number) {
		watching = false;
		const m = middleOf(n), p = pane();
		return { frames: seen.slice(), said: said.slice(), writes: writes.slice(), grown: grown.slice(), k: O().pinchScaleNow as number, bare: bare(), scroll: r1(view.scrollDOM.scrollTop), shows: m !== null && m > p.top && m < p.bottom, strokes: inlineInk.strokes(PATH).length };
	},
};

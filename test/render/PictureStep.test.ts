import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build, type PluginBuild } from "esbuild";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";

declare const process: { env: Record<string, string | undefined> };
const OUT = process.env.PICTURE_STEP_OUT;
const TREE = process.env.PICTURE_STEP_TREE;

const FLEX = `.markdown-source-view.mod-cm6{display:flex;flex-direction:column}.markdown-source-view.mod-cm6 .cm-editor{flex:1 1 0px;min-height:0;height:auto}`;
const EXTRA_CSS = (tall: number): string => `body { --size-4-8: 32px; --file-margins: 32px 32px; --file-folding-offset: 24px; margin: 0; background: #fff; }
.view-content>.markdown-source-view.mod-cm6>.cm-editor>.cm-scroller{padding:var(--file-margins)}
.markdown-source-view.mod-cm6 .cm-scroller .cm-content{font-size:10px!important;line-height:16px!important}
.markdown-source-view.mod-cm6 .cm-content .image-embed img{display:block;width:${tall * 4}px!important;height:${tall}px!important}`;
const PANE = { x: 44, y: 40, w: 1397, h: 834 }, MIDDLE = { x: 742, y: 457 }, DPR = 2, ROW = 16;
const OBSIDIANS: [string, string][] = [
	["let { scrollAnchorPos, scrollAnchorHeight } = this.viewState;", "let { scrollAnchorPos, scrollAnchorHeight, scaleY: anchorScale } = this.viewState;"],
	["scrollAnchorHeight = block.top;\n                    }", "scrollAnchorHeight = block.top;\n                    }\n                    anchorScale = this.scaleY;"],
	["let diff = newAnchorHeight - scrollAnchorHeight;", "let diff = newAnchorHeight - scrollAnchorHeight * this.scaleY / anchorScale;"],
	["sDOM.scrollTop = scrollTop / this.scaleY;", "sDOM.scrollTop += diff / this.scaleY; scrollTop = sDOM.scrollTop * this.scaleY;"],
	["measured.more)\n            this.setHeight(measured.heights[measured.index++]);\n        else if (force", "measured.more && !((force || this.outdated) && ++measured.index))\n            this.setHeight(measured.heights[measured.index++]);\n        else if (force"],
	["let changed = Math.round(lineHeight) != Math.round(this.lineHeight) ||", "let changed = Math.abs(lineHeight - this.lineHeight) > 0.3 ||"],
];
const PIXEL = 1 / DPR + 0.05;
const LATEST = 6000, SOON = 2500;
type Ends = "stroke" | "lasso" | "cancelled" | "eraser";
type Arm = { over: number; pictures?: number; tall?: number; under?: number; zoom?: number; from?: number; to?: number; at: number; below?: number; y?: number; button?: number; late?: number; writes?: number; drag?: number; nib?: number; early?: number; ends?: Ends; then?: "scroll" | "letter" | "enter"; letter?: number; never?: true };
const NOTE = ({ over, pictures = 1, under = 80 }: Arm): string => [...Array.from({ length: over }, (_, i) => `Line ${i + 1} of the note.`), ...(pictures ? [Array(pictures).fill("![[pic.png]]").join("\nBetween two pictures.\n")] : []),
	...Array.from({ length: under }, (_, i) => `Line ${i + 1} under it.`)].join("\n");
const FOOT = (over: number, pictures = 1, tall = 140): number => over * ROW + pictures * tall + Math.max(0, pictures - 1) * ROW;

const DRIVER = `
import "./zoomCentrePage";
import { Platform } from "obsidian";
import { inlineInk, overlayForPath, setScrollExpansionEnabled } from "../../src/inline/InkOverlay";
import { settleAnchorLines } from "../../src/inline/InkOverlayPinch";
import { markContentForMeasure } from "../../src/inline/InkOverlayViewportBox";
import { settleLineAnchors } from "../../src/ink/Stroke";
import { setTipMode } from "../../src/inline/TipMode";
import { insertNewline } from "@codemirror/commands";
Object.assign(Platform, { isMobile: false, isDesktop: true, isIosApp: false, isDesktopApp: true, isMobileApp: false, isPhone: false, isTablet: false, isWin: true });
const PATH = "notes/zoom-centre.md", O = () => overlayForPath(PATH), frame = () => new Promise(r => requestAnimationFrame(() => r()));
let line = null, pos = -1, inside = 0, middle = 0, rows = null, wrong = 0, wrongEnd = 0, asked = 0, ms = 0, moved = 0, drew = 0, drawMs = 0, looked = 0, askers = [], reads = 0, paints = 0, late = null, ties = [], nib = null, lateOn = 0, home = NaN;
const send = (type, buttons) => document.elementFromPoint(nib.x, nib.y).dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: "pen", pointerId: 77, isPrimary: true, clientX: nib.x, clientY: nib.y, buttons, pressure: buttons ? 0.5 : 0 }));
const lines = () => Array.from(O().view.contentDOM.children).filter(c => c.classList.contains("cm-line"));
const down = y => (y - O().view.documentTop) / O().pinchScaleNow;
const end = () => { const v = O().view; return v.lineBlockAt(v.state.doc.length).bottom / v.scaleY - down(v.contentDOM.lastElementChild.getBoundingClientRect().bottom); };
const row = y => { const v = O().view, l = lines().find(c => { const r = c.getBoundingClientRect(); return y >= r.top && y < r.bottom; }); return [v.state.doc.lineAt(v.posAtDOM(l)).number, down(l.getBoundingClientRect().top)]; };
const numberOf = c => O().view.state.doc.lineAt(O().view.posAtDOM(c)).number;
const stroke = id => inlineInk.strokes(PATH).find(s => s.id === id), shown = s => s.points[0].y + O().lineAnchorDy(s);
const tie = when => { const now = late ? String(stroke("late")?.lineAnchor?.line ?? "none") : ""; if (late && ties.at(-1)?.split(" ")[0] !== now) ties.push(now + " " + when + (Number.isNaN(home) ? "" : " " + Math.round(performance.now() - home) + " ms after the landing")); };
function read() {
	const o = O(), v = o.view, s = v.scrollDOM;
	if (!line?.isConnected || v.posAtDOM(line) !== pos) line = lines().find(c => v.posAtDOM(c) === pos);
	const top = line ? line.getBoundingClientRect().top : NaN;
	return { k: o.pinchScaleNow, live: !!o.pinchPreview, spot: top + inside * o.pinchScaleNow - middle, scroll: s.scrollTop, room: s.scrollHeight - s.clientHeight, pan: o.panY(),
		gap: v.lineBlockAt(pos).top / v.scaleY - down(top), end: end(), foot: down(v.contentDOM.lastElementChild.getBoundingClientRect().bottom), held: (o.pinchAnchor && settleAnchorLines.get(o.pinchAnchor)?.pos) ?? null, drawn: [v.state.doc.lineAt(v.viewport.from).number, v.state.doc.lineAt(v.viewport.to).number] };
}
function watch() {
	const v = O().view, vs = v.viewState, measure = vs.measure, paint = O().paintCommittedWork, repaint = O().repaint;
	O().repaint = function () { const t = performance.now(), look = rows && / look\\d* \\(/.test(new Error().stack ?? ""); try { return repaint.call(this); } finally { if (look) drawMs += performance.now() - t; } };
	const view = v.docView, readLines = view.measureVisibleLineHeights; view.measureVisibleLineHeights = function (...a) { if (rows) reads++; return readLines.apply(this, a); };
	O().paintCommittedWork = function (cam, work, strokes) { if (rows) paints++; if (rows && (work === "all" || work.length) && / look\\d* \\(/.test(new Error().stack ?? "")) drew++; return paint.call(this, cam, work, strokes); };
	const next = window.requestAnimationFrame; window.requestAnimationFrame = f => { if (rows && /^look\\d*$/.test(f.name)) looked++; return next.call(window, f); };
	const column = () => { const o = O(); return [o.columnHeld, o.columnCapped, o.columnCapSizer, o.columnHeldSizer].join(); };
	let must = vs.mustMeasureContent, width = column();
	Object.defineProperty(vs, "mustMeasureContent", { get: () => must, set(to) {
		const [asks, who = ""] = (new Error().stack ?? "").split("\\n").slice(2).map(l => l.trim().split(" ")[1] ?? ""), ours = to && (v.updateState === 0 || asks === markContentForMeasure.name), was = width;
		if (ours) width = column();
		if (ours && rows) { askers.push(who); if (width === was) asked++; tie("as it is asked to read again"); const t = performance.now(), shown = O().shownMoves; queueMicrotask(() => { ms = performance.now() - t; moved = O().shownMoves - shown; tie("after that read"); }); }
		must = to;
	} });
	vs.measure = function (view) {
		tie("before a measure");
		const got = measure.call(vs, view);
		if (rows && line?.isConnected) { wrong = Math.max(wrong, Math.abs(vs.lineBlockAt(pos).top / vs.scaleY - down(line.getBoundingClientRect().top))); wrongEnd = Math.max(wrongEnd, Math.abs(end())); }
		return got;
	};
}
window.ps = {
	canvas(on) { setScrollExpansionEnabled(on); },
	foot() { const v = O().view; return v.lineBlockAt(v.state.doc.length).bottom / v.scaleY; },
	async hold(at, y) {
		const o = O(), v = o.view, s = v.scrollDOM, whole = () => v.viewport.from === 0 && v.viewport.to === v.state.doc.length;
		const place = async () => { for (let i = 0; i < 3; i++) { s.scrollTop += (v.contentDOM.getBoundingClientRect().top - y) / o.pinchScaleNow + at; await window.zc.quiet(); } };
		await place();
		if (v.state.doc.lines < 500 && !whole()) { for (let i = 0; i < 24; i++) { s.scrollTop += i < 6 || i > 17 ? 100 : -100; await frame(); await frame(); } await place(); }
		middle = y = v.contentDOM.getBoundingClientRect().top + at * o.pinchScaleNow; line = lines().find(c => { const r = c.getBoundingClientRect(); return y >= r.top && y < r.bottom; }) ?? lines().at(-1);
		pos = v.posAtDOM(line); inside = (y - line.getBoundingClientRect().top) / o.pinchScaleNow;
		watch();
		return { ...read(), y };
	},
	async live() { await frame(); return read(); },
	record() {
		rows = []; home = NaN; wrong = wrongEnd = asked = ms = moved = drew = drawMs = looked = reads = paints = 0; askers = [];
		const pump = () => { if (!rows) return; rows.push(read()); tie("in a frame"); if (Number.isNaN(home) && !rows.at(-1).live && Math.abs(rows.at(-1).k - 1) < 0.001) home = performance.now(); requestAnimationFrame(pump); };
		requestAnimationFrame(pump);
	},
	async rest(frames) { while (rows.length < frames) await frame(); const got = rows; rows = null; settleLineAnchors(); tie("at rest"); return { after: got, wrong, wrongEnd, asked, askers, ms, moved, drew, drawMs, looked, reads, paints, ties }; },
	late(n) {
		const l = lines().find(c => O().view.state.doc.lineAt(O().view.posAtDOM(c)).number === n), y = down(l.getBoundingClientRect().top) + 8, points = [0, 1, 2, 3].map(i => ({ x: 700 + 8 * i, y, pressure: 0.5, t: i }));
		late = true; lateOn = n; inlineInk.applyAdd(PATH, [{ id: "late", tool: "pen", color: "#ff0000", width: 2, createdAt: 1, points, bbox: { x: 698, y: y - 2, width: 28, height: 4 } }]); tie("as it came"); return window.ps.old();
	},
	old() {
		settleLineAnchors(); tie("at a look");
		const s = stroke("late"), y = shown(s), l = lines().find(c => numberOf(c) === lateOn), top = l ? down(l.getBoundingClientRect().top) : NaN, lies = lines().find(c => { const r = c.getBoundingClientRect(); return y >= down(r.top) && y < down(r.bottom); }), its = lines().find(c => numberOf(c) === s.lineAnchor?.line);
		return { line: s.lineAnchor?.line ?? null, at: s.lineAnchor?.top ?? NaN, laid: its ? down(its.getBoundingClientRect().top) : NaN, top, on: lies ? numberOf(lies) : null, y, under: y - top, scroll: O().view.scrollDOM.scrollTop, letters: O().view.state.doc.length, since: performance.now() - home };
	},
	async frames(n) { for (let i = 0; i < n; i++) { await frame(); tie("in a frame"); } },
	async still(frames) { await window.ps.frames(frames); await window.zc.quiet(); return window.ps.old(); },
	async waited(least) { while (performance.now() - home <= least) await window.ps.frames(1); await window.zc.quiet(); return { ...window.ps.old(), had: ties }; },
	caret(n) { const v = O().view; v.focus(); v.dispatch({ selection: { anchor: v.state.doc.line(n).to } }); return window.ps.old(); },
	step(k) { if (!O().zoomNoteBy(k / O().pinchScaleNow)) throw new Error("zoom refused " + k); },
	async lined() { const typed = performance.now(); await window.ps.frames(60); while (!stroke("late").lineAnchor && performance.now() - typed < 2000) await frame(); const ms = performance.now() - typed; await window.zc.quiet(); return { ...window.ps.old(), ms }; },
	async enter() { insertNewline(O().view); lateOn++; return window.ps.lined(); },
	kept() { settleLineAnchors(); return { text: O().view.state.doc.toString(), stroke: JSON.parse(JSON.stringify(stroke("late"))), words: lateOn }; },
	async write(n) {
		const l = lines().find(c => O().view.state.doc.lineAt(O().view.posAtDOM(c)).number === n), r = l.getBoundingClientRect(), y = r.top + (r.bottom - r.top) * 0.75;
		const { ids } = await window.zc.pen([0, 1, 2, 3, 4].map(i => [700 + 8 * i, y]));
		settleLineAnchors();
		const s = stroke(ids[0]), edge = s.bbox.y + O().lineAnchorDy(s), [on, top] = row(O().view.documentTop + edge * O().pinchScaleNow);
		return { on, top, edge, line: s.lineAnchor?.line ?? null, lineTop: s.lineAnchor?.top ?? NaN, under: shown(s) - top, y, stroke: s };
	},
	nib(n, ends) {
		if (ends === "lasso" || ends === "eraser") setTipMode(ends);
		const l = lines().find(c => numberOf(c) === n), r = l.getBoundingClientRect();
		nib = { y: r.top + (r.bottom - r.top) * 0.75, had: new Set(inlineInk.strokes(PATH).map(s => s.id)), x: 700 }; send("pointermove", 0); send("pointerdown", 1);
	},
	async nibUp(ends) {
		for (let i = 0; i < 4; i++) { nib.x += 8; send("pointermove", 1); await frame(); }
		const o = O(), v = o.view, l = lines().find(c => { const r = c.getBoundingClientRect(); return nib.y >= r.top && nib.y < r.bottom; }), at = v.posAtDOM(l), was = l.getBoundingClientRect().top, off = end(), asks = askers.length, paint = o.paintCommittedWork, all = o.wholePaints ?? 0;
		const place = () => lines().find(c => v.posAtDOM(c) === at).getBoundingClientRect().top - was, seen = s => s ? v.documentTop + shown(s) * o.pinchScaleNow - nib.y : 0, late = () => { const s = stroke("late"); return s ? shown(s) - down(lines().find(c => numberOf(c) === lateOn).getBoundingClientRect().top) : null; };
		const old = [late()], tied = inlineInk.strokes(PATH).filter(s => s.lineAnchor).length, layout = !!o.viewportLayout, t = performance.now(); send(ends === "cancelled" ? "pointercancel" : "pointerup", 0); const ms = performance.now() - t; old.push(late());
		const s = inlineInk.strokes(PATH).find(s => !nib.had.has(s.id)), edge = s ? s.bbox.y + o.lineAnchorDy(s) : NaN, [on, top] = s ? row(v.documentTop + edge * o.pinchScaleNow) : [0, NaN];
		const got = { off, offAfter: end(), tied, layout, asked: askers.slice(asks), ms, page: place(), ink: seen(s), pageMost: 0, inkMost: 0, drew: 0, on, top, edge, line: s?.lineAnchor?.line ?? null, lineTop: s?.lineAnchor?.top ?? NaN, under: s ? shown(s) - top : NaN, y: nib.y, old };
		o.paintCommittedWork = function (cam, work, strokes) { if (work === "all" || work.length) got.drew++; return paint.call(this, cam, work, strokes); };
		for (let i = 0; i < 60; i++) { await frame(); got.pageMost = Math.max(got.pageMost, Math.abs(place())); got.inkMost = Math.max(got.inkMost, Math.abs(seen(s && stroke(s.id)))); }
		o.paintCommittedWork = paint; old.push(late()); settleLineAnchors(); setTipMode("nib");
		return { ...got, lineAtRest: s ? stroke(s.id).lineAnchor?.line ?? null : null, stroke: s ? stroke(s.id) : null };
	},
	async again(s, n) {
		inlineInk.applyAdd(PATH, [s]); O().scheduleRepaint(); await window.zc.quiet();
		const v = O().view;
		for (let i = 0; i < 4; i++) { v.scrollDOM.scrollTop = v.lineBlockAt(v.state.doc.line(n).from).top / v.scaleY - 200; await window.zc.quiet(); }
		return shown(stroke(s.id)) - down(lines().find(c => v.state.doc.lineAt(v.posAtDOM(c)).number === n).getBoundingClientRect().top);
	},
};`;

type Row = { k: number; live: boolean; spot: number; scroll: number; room: number; pan: number; gap: number; end: number; foot: number; held: number | null; drawn: [number, number]; y?: number };
type Written = { on: number; top: number; edge: number; line: number | null; lineTop: number; under: number; y: number; stroke: unknown };
type Lifted = Written & { off: number; offAfter: number; tied: number; layout: boolean; asked: string[]; ms: number; page: number; ink: number; pageMost: number; inkMost: number; lineAtRest: number | null; drew: number; old: (number | null)[] };
type Old = { line: number | null; at: number; laid: number; top: number; on: number | null; y: number; under: number; scroll: number; letters: number; since: number; ms?: number; had?: string[] };
type Got = { old: Old[]; foot: number; start: Row; lift: Row; after: Row[]; wrong: number; wrongEnd: number; asked: number; askers: string[]; ms: number; moved: number; drew: number; drawMs: number; looked: number; reads: number; paints: number; ties: string[]; last: number; dragged: Row[]; written?: Written; again?: number; lifted?: Lifted; second?: Lifted };

let bundle: string, browser: Browser;
beforeAll(async () => {
	const dir = fileURLToPath(new URL(".", import.meta.url));
	const b = await build({
		stdin: { contents: DRIVER, resolveDir: dir, loader: "ts", sourcefile: "pictureStepDriver.ts" }, bundle: true, write: false, format: "iife", platform: "browser",
		nodePaths: [fileURLToPath(new URL("../../node_modules", import.meta.url))], alias: { obsidian: `${dir}/iphoneObsidianStub.ts` },
		plugins: [{ name: "Obsidian's editor", setup(b) { b.onLoad({ filter: /@codemirror[\\/]view[\\/]dist[\\/]index\.js$/ }, a => {
			let s = readFileSync(a.path, "utf8").replace(/\r\n/g, "\n");
			for (const [from, to] of OBSIDIANS) { if (s.split(from).length !== 2) throw new Error(`not once in the editor: ${from}`); s = s.replace(from, () => to); }
			return { contents: s, loader: "js", resolveDir: a.path.replace(/[\\/][^\\/]+$/, "") };
		}); } }, ...(TREE ? [{ name: "tree", setup(b: PluginBuild) { b.onResolve({ filter: /^\.\.\/\.\.\/src\// }, a => ({ path: `${TREE}/${a.path.slice(6)}.ts` })); } }] : [])],
	});
	bundle = b.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true, ignoreDefaultArgs: ["--hide-scrollbars"] });
	if (OUT) mkdirSync(OUT, { recursive: true });
}, 180_000);
afterAll(async () => { await browser?.close(); });

const finger = (id: number, y: number) => ({ id, x: MIDDLE.x, y, radiusX: 11, radiusY: 12, force: 0.5 });

async function run(id: string, arm: Arm, canvas: boolean): Promise<Got> {
	const text = NOTE(arm), tall = arm.tall ?? 140;
	const context = await browser.newContext({ viewport: { width: 1440, height: 912 }, deviceScaleFactor: DPR, hasTouch: true });
	const open = async (page: Page, body = text): Promise<void> => {
		await page.setContent(`<!doctype html><body class="theme-light"></body>`);
		await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS + EXTRA_CSS(tall) + FLEX });
		await page.addScriptTag({ content: bundle });
		await page.evaluate(m => (window as any).zc.mount(m), { text: body, theme: "stock", readable: false, gutter: false, paneX: PANE.x, paneW: PANE.w, paneH: PANE.h, blocks: true, guess: 100 });
	};
	try {
		const page = await context.newPage(), cdp = await context.newCDPSession(page), live = () => page.evaluate(() => (window as any).ps.live()) as Promise<Row>;
		await open(page);
		if (canvas) await page.evaluate(() => (window as any).ps.canvas(true));
		const foot = arm.below === undefined ? 0 : await page.evaluate(() => (window as any).ps.foot()) as number, inkAt = arm.below === undefined ? FOOT(arm.over, arm.pictures, tall) + ((arm.under ?? 80) + 6) * ROW : foot + arm.below;
		await page.evaluate(([y, x]) => (window as any).zc.addStroke("under the text", [[80, y - 20], [120, y - 10], [160, y - 14], [200, y - 4], [240, y - 8], [x, y]]), [inkAt, canvas ? 1400 : 760] as const);
		if (!arm.never) await page.evaluate(k => (window as any).zc.zoom(k), arm.zoom ?? 0.628);
		const start = await page.evaluate(([at, y]) => (window as any).ps.hold(at, y), [foot + arm.at, arm.y ?? MIDDLE.y] as const) as Row, y = start.y!, count = text.split("\n").length;
		if (count < 500 && !arm.never) expect(start.drawn, "premise: every line of the note is drawn as the fingers come down, the first and the last drawn one").toEqual([1, count]);
		const touch = (type: "touchStart" | "touchMove" | "touchEnd", touchPoints: ReturnType<typeof finger>[]) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints });
		const { from = 0, to = 0 } = arm, fingers = !arm.button && !arm.never;
		let lift = start;
		if (fingers) { await touch("touchStart", [finger(0, y - from / 2)]); await touch("touchStart", [finger(0, y - from / 2), finger(1, y + from / 2)]); }
		for (let i = 1; fingers && i <= 16; i++) {
			const spread = from * (to / from) ** (Math.min(i, 10) / 10);
			await touch("touchMove", [finger(0, y - (spread + (i > 10 ? i % 2 / 4 : 0)) / 2), finger(1, y + spread / 2)]);
			lift = await live();
		}
		const old: Old[] = [];
		if (arm.late) old.push(await page.evaluate(n => (window as any).ps.late(n), arm.late) as Old);
		await page.evaluate(() => (window as any).ps.record());
		if (arm.nib) { await page.evaluate(([n, e]) => (window as any).ps.nib(n, e), [arm.nib, arm.ends] as const); for (let i = 0; i < arm.early!; i++) await live(); }
		const soon = arm.letter !== undefined;
		if (arm.button) await page.evaluate(([k, soon]) => soon ? (window as any).ps.step(k) : (window as any).zc.zoom(k), [arm.button, soon] as const); else if (fingers) await touch("touchEnd", []);
		let lifted: Lifted | undefined, second: Lifted | undefined;
		if (arm.nib) {
			for (let i = 0; i < 10; i++) await live();
			lifted = await page.evaluate(e => (window as any).ps.nibUp(e), arm.ends) as Lifted;
			await page.evaluate(n => (window as any).ps.nib(n), arm.nib + 2);
			second = await page.evaluate(() => (window as any).ps.nibUp()) as Lifted;
		}
		const rest = await page.evaluate(n => (window as any).ps.rest(n), soon ? 30 : 90) as Pick<Got, "after" | "wrong" | "wrongEnd" | "asked" | "askers" | "ms" | "moved" | "drew" | "drawMs" | "looked" | "reads" | "paints" | "ties">;
		const got: Got = { old, foot, start, lift, ...rest, last: text.split("\n").length, dragged: [], lifted, second };
		if (arm.drag) {
			await touch("touchStart", [finger(2, 640)]);
			for (let i = 1; i <= 24; i++) { await touch("touchMove", [finger(2, 640 - arm.drag * Math.min(i, 12) / 12 - (i > 12 ? i % 2 / 4 : 0))]); got.dragged.push(await live()); }
			await touch("touchEnd", []);
			for (let i = 0; i < 30; i++) got.dragged.push(await live());
		}
		const still = () => page.evaluate(() => (window as any).ps.still(60)) as Promise<Old>;
		if (arm.then) old.push(soon ? await page.evaluate(() => (window as any).ps.old()) as Old : await still());
		if (arm.writes || lifted) got.written = (lifted?.stroke ? lifted : second) ?? await page.evaluate(n => (window as any).ps.write(n), arm.writes) as Written;
		if (arm.then === "scroll") {
			old.push(await still());
			await page.mouse.move(MIDDLE.x, MIDDLE.y);
			await page.mouse.wheel(0, 300);
			old.push(await still());
		}
		if (arm.then === "letter" || arm.then === "enter") {
			old.push(await page.evaluate(n => (window as any).ps.caret(n), arm.letter) as Old);
			if (arm.then === "letter") { await page.keyboard.type("x"); old.push(await page.evaluate(() => (window as any).ps.lined()) as Old); } else old.push(await page.evaluate(() => (window as any).ps.enter()) as Old);
		}
		if (arm.then) old.push(await page.evaluate(least => (window as any).ps.waited(least), LATEST) as Old);
		if (arm.then === "enter") {
			const kept = await page.evaluate(() => (window as any).ps.kept()) as { text: string; stroke: unknown; words: number }, anew = await context.newPage();
			await open(anew, kept.text);
			got.again = await anew.evaluate(([s, n]) => (window as any).ps.again(s, n), [kept.stroke, kept.words] as const) as number;
		}
		if (got.written) {
			const anew = await context.newPage();
			await open(anew);
			got.again = await anew.evaluate(([s, n]) => (window as any).ps.again(s, n), [got.written.stroke, got.written.on] as const) as number;
		}
		if (OUT) writeFileSync(`${OUT}/${id}.json`, JSON.stringify({ arm, ...got }));
		expect(await page.evaluate(() => (window as any).zc.errors()), "nothing thrown in the page").toEqual([]);
		return got;
	} finally { await context.close(); }
}
const tellOld = (old: Old[]): string => old.map((o, i) => `${["as it came", "at rest", "right before it", "after it", "at the last look"][i]}${Number.isNaN(o.since) ? "" : `, ${o.since.toFixed(0)} ms after the landing`}: line ${o.line ?? "none"}${o.line === null ? "" : ` at ${o.at.toFixed(1)}, painted at ${o.laid.toFixed(1)}`}, at ${o.y.toFixed(2)} on line ${o.on}, ${o.under.toFixed(2)} under its words' top at ${o.top.toFixed(1)}, scroll ${o.scroll.toFixed(1)}${o.ms === undefined ? "" : `, looked at ${o.ms.toFixed(0)} ms after the letter`}`).join("; ") + `; its lines, one after the other: ${old.at(-1)?.had?.join(", ") ?? "not told"}`;
const high = (o: Old): boolean => o.line === null || Math.abs(o.at - o.laid) <= 1;
const oldInk = (old: Old[], line: number, then: "scroll" | "letter"): void => {
	const [came, landed, before, after, last] = old as [Old, Old, Old, Old, Old], told = tellOld(old), stands = (o: Old): boolean => Math.abs(o.y - came.y) <= 1 && Math.abs(o.under - came.under) <= 1, all = [landed, before, after, last];
	expect(then === "scroll" ? Math.abs(after.scroll - before.scroll) > 100 : after.letters === before.letters + 1, `premise: the ${then} came through (${told})`).toBe(true);
	expect([came.line, then === "scroll" || before.since < SOON, last.since > LATEST], `premise: it came without a line, a letter comes less than ${SOON} ms after the landing, and the last look more than ${LATEST} (${told})`).toEqual([null, true, true]);
	const had = last.had!.map(l => l.split(" ")[0]);
	expect.soft(had.slice(had[0] === "none" ? 1 : 0), `the lines the old ink beside line ${line} had from the landing to the last look, one after the other: its own and no other (${told})`).toEqual([String(line)]);
	expect.soft(all.map(stands), `whether it stands where it came: after the landing, right before the ${then}, after it and at the last look (${told})`).toEqual([true, true, true, true]);
	expect.soft(all.map(high), `whether its line, where it has one, has the top it is painted at, at the same looks (${told})`).toEqual([true, true, true, true]);
	expect.soft(last.line, `its line at the last look (${told})`).toBe(line);
};
const say = (r: Row) => `spot ${r.spot.toFixed(2)}, scroll ${r.scroll.toFixed(2)} of ${r.room.toFixed(1)}, pan ${r.pan.toFixed(2)}, ${(r.k * 100).toFixed(1)}%, list ${r.gap.toFixed(2)} off there and ${r.end.toFixed(2)} at the end, lines ${r.drawn.join(" to ")}`;

const ARMS: [string, string, Arm][] = [
	["P1", "in from 62.8 to 92 percent, on text under a picture", { from: 300, to: 441, over: 40, at: FOOT(40) + 480 }],
	["P3", "out from 62.8 to 40 percent, on text under a picture told taller than it is", { from: 440, to: 280, over: 50, at: FOOT(50) + 480 }],
	["E", "in from 50 to 100 percent, under four pictures and over a fifth, and one finger drags the page then", { zoom: 0.5, from: 240, to: 480, over: 10, pictures: 5, tall: 300, under: 40, at: FOOT(10, 4, 300) + 8, drag: 300 }],
];
describe("a zoom by two fingers in a note with a picture", () => {
	for (const canvas of [false, true]) for (const [id, name, arm] of ARMS)
		it(`${id}${canvas ? "c" : ""}: ${name}, Infinite canvas ${canvas ? "on" : "off"}: the page rests where the lift left it`, async () => {
			const { start, lift, after, wrong, asked, ms, last, dragged } = await run(id + (canvas ? "c" : ""), arm, canvas), end = after.at(-1)!, told = `at the start ${say(start)}; at the lift ${say(lift)}; at rest ${say(end)}`;
			const most = Math.max(...after.map(r => Math.abs(r.spot - lift.spot)));
			console.log(`${id}${canvas ? "c" : ""}: rests ${(end.spot - lift.spot).toFixed(2)} px off, at most ${most.toFixed(2)} on the way, the list ${wrong.toFixed(1)} off at most, asked ${asked} times to read again (${ms.toFixed(2)} ms)${dragged.length ? `; the finger went ${arm.drag} px up, the page ${(end.spot - dragged.at(-1)!.spot).toFixed(1)}` : ""}; ${told}`);
			expect([lift.live, end.live, Math.abs(end.k - lift.k) < 0.02], `premise: a zoom by the fingers, landed (${told})`).toEqual([true, false, true]);
			expect(start.drawn, "premise: the whole note is drawn as the fingers come down").toEqual([1, last]);
			expect(Math.min(end.scroll, end.room - end.scroll), `premise: far from the note's top and end (${told})`).toBeGreaterThan(200);
			expect(wrong, `premise: the editor takes the picture over the held line at its guess after the lift (${told})`).toBeGreaterThan(10);
			expect.soft(Math.abs(end.spot - lift.spot), `px the spot rests from where the lift left it (${told})`).toBeLessThanOrEqual(PIXEL);
			expect.soft(most, `px the spot went off on its way (${told})`).toBeLessThanOrEqual(PIXEL);
			expect.soft(asked, "times the landing asked the editor to read its text again").toBe(1);
			expect.soft(Math.abs(end.end), `px its list has the text's end off at rest (${told})`).toBeLessThanOrEqual(2);
			if (arm.drag) expect.soft(Math.abs(end.spot - dragged.at(-1)!.spot - arm.drag), `px the first drag took the page beside the finger's way (${say(dragged.at(-1)!)})`).toBeLessThanOrEqual(20);
		}, 120_000);

	const OVER: Arm = { zoom: 0.5, from: 140, to: 280, over: 30, tall: 300, at: 27 * ROW + 8, y: 230, late: 38 }, BUTTON: Arm = { zoom: 0.5, button: 1, over: 60, tall: 300, under: 60, at: 58 * ROW + 8, late: 70 };
	for (const canvas of [false, true]) it(`B${canvas ? "c" : ""}: in from 50 to 100 percent over a picture, Infinite canvas ${canvas ? "on" : "off"}: the held line stood right, and the list is right under the picture too: the pen's stroke there has the line it lies on, and stands there when the note is opened anew; old ink that came in without a line stands where it came, there and after the next scroll, and some seconds later it has the line it lies on, and never had another`, async () => {
		const { old, start, lift, after, wrong, wrongEnd, asked, askers, ms, ties, last, written, again } = await run(`B${canvas ? "c" : ""}`, { ...OVER, writes: 36, then: "scroll" }, canvas), end = after.at(-1)!, w = written!, told = `at the start ${say(start)}; at the lift ${say(lift)}; at rest ${say(end)}`;
		console.log(`B${canvas ? "c" : ""}: rests ${(end.spot - lift.spot).toFixed(2)} px off, the list ${wrong.toFixed(1)} off there and ${wrongEnd.toFixed(1)} at the end at most, asked ${asked} times (by ${askers.join(", ")}, ${ms.toFixed(2)} ms); the pen on line 36, the stroke's upper edge at ${w.edge.toFixed(1)}, on line ${w.on}, painted at ${w.top.toFixed(1)}: its line ${w.line} at ${w.lineTop.toFixed(1)}, ${w.under.toFixed(2)} under it, opened anew ${again!.toFixed(2)}; the old ink beside line 38, the scroll after the pen: ${tellOld(old)}; its line in the landing's frames: ${ties.join(", ")}; ${told}`);
		expect([lift.live, end.live, start.drawn, w.on > 31], `premise: a zoom by the fingers, landed, the whole note drawn, the stroke's upper edge on a line under the picture, which is line 31 (${told})`).toEqual([true, false, [1, last], true]);
		expect([wrong < 2, wrongEnd > 100], `premise: the held line stood right all the time, the text's end did not (${told})`).toEqual([true, true]);
		expect.soft(Math.max(...after.map(r => Math.abs(r.spot - lift.spot))), `px the spot went off (${told})`).toBeLessThanOrEqual(PIXEL);
		expect.soft(asked, "times the landing asked the editor to read its text again").toBe(1);
		expect.soft(Math.abs(end.end), `px its list has the text's end off at rest (${told})`).toBeLessThanOrEqual(2);
		oldInk(old, 38, "scroll");
		expect.soft([w.line, Math.abs(w.lineTop - w.top) <= 1], `the stroke's line is the one at its upper edge, its top ${w.lineTop} for ${w.top}`).toEqual([w.on, true]);
		expect.soft(Math.abs(again! - w.under), "px the stroke stands elsewhere on its line, the note opened anew").toBeLessThanOrEqual(1);
	}, 120_000);

	const TALL: Arm = { zoom: 0.5, from: 240, to: 480, over: 10, pictures: 5, tall: 300, under: 40, at: FOOT(10, 5, 300) + 6 * ROW + 8 }, ICONS: Arm = { zoom: 0.5, from: 240, to: 480, over: 60, pictures: 5, tall: 24, under: 60, at: FOOT(60, 5, 24) + 6 * ROW + 8 };
	const NIBS: [string, string, Ends, number, Arm?][] = [["PenI", "writes, the pictures 24 px high and told 100", "stroke", 3, ICONS], ["Pen1", "writes", "stroke", 1], ["Pen3", "writes", "stroke", 3], ["Pen10", "writes", "stroke", 10], ["PenL", "lifts with the lasso and leaves no stroke", "lasso", 3], ["PenX", "is cancelled", "cancelled", 3], ["PenE", "erases", "eraser", 3]];
	for (const canvas of [false, true]) for (const [id, does, ends, early, arm = TALL] of NIBS) it(`${id}${canvas ? "c" : ""}: in from 50 to 100 percent under five pictures, the pen comes down ${early} frame${early > 1 ? "s" : ""} before the fingers lift and ${does}, Infinite canvas ${canvas ? "on" : "off"}: what is written has the line it lies on, and as the pen lifts neither the page nor the ink moves`, async () => {
		const { lift, after, last, start, lifted, second, written, again, wrongEnd, askers } = await run(`${id}${canvas ? "c" : ""}`, { ...arm, nib: arm.over + (ends === "eraser" ? 17 : 15), early, late: arm.over + 17, ends }, canvas);
		const w = lifted!, n = second!, end = after.at(-1)!, told = `at the lift ${say(lift)}; at rest ${say(end)}`, px = (v: number | null) => v === null ? "none" : v.toFixed(2);
		const tell = (g: Lifted) => `the list ${g.off.toFixed(1)} off at the end as the pen lifts, ${g.offAfter.toFixed(1)} after it (asked by ${g.asked.join(", ") || "nobody"}, ${g.ms.toFixed(1)} ms for the lift, ${g.drew} paints in 60 frames, the zoom's layout ${g.layout ? "still on" : "given back"}); the stroke's upper edge on line ${g.on}, painted at ${g.top.toFixed(1)}: its line ${g.line} (${g.lineAtRest} at rest) at ${g.lineTop.toFixed(1)}; the page moves ${px(g.page)} px at the lift, at most ${px(g.pageMost)}, the stroke ${px(g.ink)} and ${px(g.inkMost)}, the old ink two lines on stands ${g.old.map(px).join(", ")} under its top before, after and at rest`;
		const most = Math.max(...after.map(r => Math.abs(r.spot - lift.spot)));
		console.log(`${id}${canvas ? "c" : ""}: the list ${wrongEnd.toFixed(1)} off at the end at most, asked by ${askers.join(", ")}, ${w.tied} strokes with a line before the lift, the page at most ${most.toFixed(2)} px off from before the pen on; ${tell(w)}; THE NEXT PEN: ${tell(n)}; opened anew ${again!.toFixed(2)} under its line for ${written!.under.toFixed(2)}; ${told}`);
		expect([lift.live, end.live, start.drawn, !!w.stroke], `premise: a zoom by the fingers, landed, the whole note drawn, a stroke where the pen writes (${told})`).toEqual([true, false, [1, last], ends === "stroke" || (ends === "cancelled" && !!w.stroke)]);
		expect(wrongEnd, `premise: the list was off in the landing (${told})`).toBeGreaterThan(100);
		expect.soft(most, `px the page went off from before the pen came down on (${told})`).toBeLessThanOrEqual(PIXEL);
		for (const [g, who] of [[w, "the pen's stroke"], [n, "the next pen's"]] as const) if (g.stroke) expect.soft([g.line, g.lineAtRest, Math.abs(g.lineTop - g.top) <= 1], `${who} line is the one at its upper edge, its top ${g.lineTop} for ${g.top}`).toEqual([g.on, g.on, true]);
		const moved = [w.page, w.pageMost, w.ink, w.inkMost, n.page, n.pageMost, n.ink, n.inkMost];
		expect.soft(moved.every(v => Math.abs(v) <= 1), `px the page and the stroke moved as the pen lifted, and as the next one did: ${moved.map(px).join(", ")}`).toBe(true);
		if (ends !== "eraser") expect.soft(w.old.every(v => v !== null && Math.abs(v - w.old.at(-1)!) <= 1), `the old ink stands on its line all the time: ${w.old.map(px).join(", ")}`).toBe(true);
		expect.soft(Math.abs(again! - written!.under), "px the stroke stands elsewhere on its line, the note opened anew").toBeLessThanOrEqual(1);
		expect.soft([Math.abs(w.off) <= 2, Math.abs(w.offAfter) <= 2], "the list is right as the pen lifts and after it").toEqual([true, true]);
		const column = (names: string[]) => names.filter(name => /applyColumnHold\d*$/.test(name)).length, others = (names: string[]) => names.length - column(names);
		expect(w.tied, `premise: no stroke of the note has a line before the pen lifts (${told})`).toBe(0);
		expect.soft([others(askers), others(w.asked), others(n.asked)], `asks to read the text again, but for the column's: one in the whole zoom, none as a pen lifts (${askers.join(", ")})`).toEqual([1, 0, 0]);
		expect.soft([column(w.asked), column(n.asked), column(askers)], `the column's: one as the first pen that leaves a stroke lifts, none as the other one does; and in the whole zoom, its layout ${n.layout ? "still on" : "given back"} as the other one lifts (${askers.join(", ")})`).toEqual(w.stroke ? [1, 0, canvas ? 1 : 2] : [0, 1, canvas || !n.layout ? 1 : 2]);
	}, 120_000);

	for (const canvas of [false, true]) it(`N${canvas ? "c" : ""}: in from 50 to 100 percent on ink with no line under the text, two pictures in it, Infinite canvas ${canvas ? "on" : "off"}: no line is held, the page stays, the list is right, and no ink is drawn for it`, async () => {
		const { start, lift, after, wrongEnd, asked, ms, moved, drew, looked, last } = await run(`N${canvas ? "c" : ""}`, { zoom: 0.5, from: 240, to: 480, over: 10, pictures: 2, tall: 300, under: 20, at: FOOT(10, 2, 300) + 26 * ROW }, canvas), end = after.at(-1)!, told = `at the start ${say(start)}; at the lift ${say(lift)}; at rest ${say(end)}`;
		const most = Math.max(...after.map(r => Math.abs(r.spot - lift.spot)));
		console.log(`N${canvas ? "c" : ""}: rests ${(end.spot - lift.spot).toFixed(2)} px off, at most ${most.toFixed(2)}, held ${lift.held}, the list ${wrongEnd.toFixed(1)} off at the end at most, asked ${asked} times (${ms.toFixed(2)} ms), the ink moved ${moved} times by it, ${drew} paints by the look; ${told}`);
		expect([lift.live, end.live, lift.held, start.drawn], `premise: a zoom by the fingers that holds no line, landed, the whole note drawn (${told})`).toEqual([true, false, null, [1, last]]);
		expect(wrongEnd, `premise: the list was off after the lift (${told})`).toBeGreaterThan(100);
		expect.soft(most, `px the page went off (${told})`).toBeLessThanOrEqual(PIXEL);
		expect(looked, "premise: the look came, by the name its paints are known by").toBeGreaterThan(0);
		expect.soft([moved, drew], "how often the read moved the ink, and the paints the look made").toEqual([0, 0]);
		expect.soft(asked, "times the landing asked the editor to read its text again").toBe(1);
		expect.soft(Math.abs(end.end), `px its list has the text's end off at rest (${told})`).toBeLessThanOrEqual(2);
	}, 120_000);

	for (const canvas of [false, true]) it(`K${canvas ? "c" : ""}: the zoom button from 100 to 50 percent and back, a picture under the middle of the pane, Infinite canvas ${canvas ? "on" : "off"}: the page stays, and the list is right; old ink that came in without a line stands where it came, there and after the next scroll, and some seconds later it has the line it lies on, and never had another`, async () => {
		const { old, start, after, wrongEnd, asked, askers, ms, ties, last } = await run(`K${canvas ? "c" : ""}`, { ...BUTTON, then: "scroll" }, canvas), end = after.at(-1)!, told = `at the start ${say(start)}; at rest ${say(end)}`;
		console.log(`K${canvas ? "c" : ""}: rests ${(end.spot - start.spot).toFixed(2)} px off, the list ${wrongEnd.toFixed(1)} off at the end at most, asked ${asked} times (by ${askers.join(", ")}, ${ms.toFixed(2)} ms); the old ink beside line 70: ${tellOld(old)}; its line in the landing's frames: ${ties.join(", ")}; ${told}`);
		expect([Math.abs(end.k - 1) < 1e-6, start.drawn], `premise: back at 100 percent, the whole note drawn before (${told})`).toEqual([true, [1, last]]);
		expect(wrongEnd, `premise: the list was off after the step (${told})`).toBeGreaterThan(100);
		oldInk(old, 70, "scroll");
		expect.soft(Math.abs(end.spot - start.spot), `px the spot rests from where it stood (${told})`).toBeLessThanOrEqual(PIXEL);
		expect.soft(asked, "times the landing asked the editor to read its text again").toBe(1);
		expect.soft(Math.abs(end.end), `px its list has the text's end off at rest (${told})`).toBeLessThanOrEqual(2);
	}, 120_000);

	for (const canvas of [false, true]) for (const [id, how, arm, letter] of [["BL", "two fingers in from 50 to 100 percent over a picture", OVER, 36], ["KL", "the zoom button from 100 to 50 percent and back", BUTTON, 59]] as [string, string, Arm, number][])
		it(`${id}${canvas ? "c" : ""}: ${how}, Infinite canvas ${canvas ? "on" : "off"}, and a letter right after it: old ink that came in at the landing stands where it came, and some seconds later it has the line it lies on, and never had another`, async () => {
			const { old, after, start, last } = await run(`${id}${canvas ? "c" : ""}`, { ...arm, then: "letter", letter }, canvas), end = after.at(-1)!;
			console.log(`${id}${canvas ? "c" : ""}: a letter on line ${letter}, the old ink beside line ${arm.late}: ${tellOld(old)}; at rest ${say(end)}`);
			expect([end.live, Math.abs(end.k - 1) < 0.02, start.drawn], `premise: landed at 100 percent, the whole note drawn before (${say(end)})`).toEqual([false, true, [1, last]]);
			oldInk(old, arm.late!, "letter");
		}, 120_000);

	type Enter = { before: Old; after: Old; last: Old; again: number };
	it("BE: Enter over old ink that came in without a line, as a zoom of B's fingers lands and in the note never zoomed: the ink stays in its place and some seconds later has the line it lies on, never another before, the same in both, and opened anew", async () => {
		const arm: Arm = { ...OVER, then: "enter", letter: 26 }, got = [await run("BE-never", { ...arm, never: true }, false), await run("BE-zoomed", arm, false)], [never, zoomed] = got.map(g => ({ before: g.old[2]!, after: g.old[3]!, last: g.old[4]!, again: g.again! })) as [Enter, Enter];
		const told = got.map((g, i) => `${i ? "zoomed" : "never zoomed"}: ${tellOld(g.old)}; opened anew ${g.again!.toFixed(2)} under its words' top; at rest ${say(g.after.at(-1)!)}`).join("; ");
		console.log(`BE: Enter on line ${arm.letter}, the old ink beside line ${arm.late}: ${told}`);
		expect([got[0]!.lift.live, got[1]!.lift.live, got[1]!.after.at(-1)!.live, Math.abs(got[1]!.after.at(-1)!.k - 1) < 0.02], `premise: one never zoomed, one by the fingers and landed at 100 percent (${told})`).toEqual([false, true, false, true]);
		for (const [how, { before, after, last, again }] of [["never zoomed", never], ["zoomed", zoomed]] as const) {
			expect([after.letters - before.letters, Math.abs(after.top - before.top - ROW) <= 1], `premise, ${how}: one line more over it, and its words a row lower (${told})`).toEqual([1, true]);
			expect([before.since < SOON, before.line, last.since > LATEST], `premise, ${how}: Enter comes less than ${SOON} ms after the landing and finds the ink without a line, and the last look comes more than ${LATEST} ms after it (${told})`).toEqual([true, null, true]);
			expect.soft(Math.max(Math.abs(after.y - before.y), Math.abs(last.y - before.y)), `${how}: px the ink moved (${told})`).toBeLessThanOrEqual(1);
			expect.soft(after.line, `${how}: its line after Enter, none or the one it lies on (${told})`).toBe(how === "zoomed" && after.line === null ? null : after.on);
			expect.soft([last.line !== null, last.line], `${how}: its line at the last look is the one it lies on (${told})`).toEqual([true, last.on]);
			expect.soft([after, last].map(high), `${how}: whether its line, where it has one, has the top it is painted at, after Enter and at the last look (${told})`).toEqual([true, true]);
			expect.soft(Math.abs(again - last.under), `${how}: px it stands elsewhere, the note opened anew (${told})`).toBeLessThanOrEqual(1);
		}
		expect.soft([zoomed.last.line, Math.abs(zoomed.after.y - never.after.y) <= 1, Math.abs(zoomed.last.y - never.last.y) <= 1, Math.abs(zoomed.again - never.again) <= 1], `its line at the last look, its place after Enter, then and opened anew: zoomed as never zoomed (${told})`).toEqual([never.last.line, true, true, true]);
	}, 120_000);

	const DROPS: [string, string, number][] = [["D1", "on a line of the text", -82], ["D2", "on ink with no line under the text", 96], ["D3", "on the paper further down", 218]];
	for (const canvas of [false, true]) for (const [id, on, at] of DROPS) it(`${id}${canvas ? "c" : ""}: in from 50 to 100 percent, five icons far above that the editor takes for 100 px each, the fingers ${on}, Infinite canvas ${canvas ? "on" : "off"}: the text stays where the lift left it in every frame, and a stroke there has the line it lies on`, async () => {
		const { foot, start, lift, after, wrong, wrongEnd, asked, ms, last, written, again } = await run(`${id}${canvas ? "c" : ""}`, { zoom: 0.5, from: 240, to: 480, over: 10, pictures: 5, tall: 24, under: 108, at, below: 96, writes: 124 }, canvas), end = after.at(-1)!, w = written!, told = `at the start ${say(start)}; at the lift ${say(lift)}; at rest ${say(end)}`;
		const most = Math.max(...after.map(r => Math.abs(r.spot - lift.spot)));
		console.log(`${id}${canvas ? "c" : ""}: rests ${(end.spot - lift.spot).toFixed(2)} px off, at most ${most.toFixed(2)} on the way, the text ends at ${start.foot.toFixed(1)}, held ${lift.held}, the list ${Math.max(wrong, wrongEnd).toFixed(1)} off at most, asked ${asked} times (${ms.toFixed(2)} ms); the pen on line 124: its line ${w.line} at ${w.lineTop.toFixed(1)}, painted ${w.on} at ${w.top.toFixed(1)}, opened anew ${again!.toFixed(2)} under it for ${w.under.toFixed(2)}; ${told}`);
		expect(Math.abs(start.foot - foot), "premise: the text is painted to the end the places are counted from").toBeLessThanOrEqual(1);
		expect([lift.live, end.live, start.drawn, lift.held === null], `premise: a zoom by the fingers, landed, the whole note drawn before, a line held only on the text (${told})`).toEqual([true, false, [1, last], id !== "D1"]);
		expect.soft([Math.abs(end.spot - lift.spot) <= PIXEL, most <= PIXEL], `px the text rests from where the lift left it, and at most on the way (${told})`).toEqual([true, true]);
		expect.soft([w.line, Math.abs(w.lineTop - w.top) <= 1], `the stroke's line is the one at its upper edge, its top ${w.lineTop} for ${w.top}`).toEqual([w.on, true]);
		expect.soft(Math.abs(again! - w.under), "px the stroke stands elsewhere on its line, the note opened anew").toBeLessThanOrEqual(1);
	}, 120_000);

	it("Q: in from 50 to 100 percent in a plain note: the editor is not asked to read again", async () => {
		const { lift, after, wrongEnd, asked, reads, paints } = await run("Q", { zoom: 0.5, from: 240, to: 480, over: 60, pictures: 0, under: 60, at: 900 }, false), end = after.at(-1)!, told = `at the lift ${say(lift)}; at rest ${say(end)}`;
		console.log(`Q: rests ${(end.spot - lift.spot).toFixed(2)} px off, the list ${wrongEnd.toFixed(2)} off at the end at most, asked ${asked} times; from the lift on the editor read its lines ${reads} times and the ink was painted ${paints} times; ${told}`);
		expect([lift.live, end.live, asked], told).toEqual([true, false, 0]);
	}, 120_000);

	it("M: in from 50 to 100 percent in the middle of 2,000 lines, under a picture: one more read, of the drawn lines alone", async () => {
		const { start, lift, after, wrong, asked, ms, moved, drew, drawMs, last } = await run("M", { zoom: 0.5, from: 240, to: 480, over: 1000, tall: 300, under: 999, at: FOOT(1000, 1, 300) + 200 }, false), end = after.at(-1)!, told = `at the start ${say(start)}; at the lift ${say(lift)}; at rest ${say(end)}`;
		console.log(`M: ${last} lines, rests ${(end.spot - lift.spot).toFixed(2)} px off, the list ${wrong.toFixed(1)} off at most, asked ${asked} times, ${ms.toFixed(2)} ms from there to the end of the task, the ink moved ${moved} times by it, ${drew} paints by the look, ${drawMs.toFixed(2)} ms of that; ${told}`);
		expect([lift.live, end.live, start.drawn[0] > 1, start.drawn[1] < last], `premise: a zoom by the fingers, landed, the note not drawn whole (${told})`).toEqual([true, false, true, true]);
		expect.soft(Math.abs(end.spot - lift.spot), `px the spot rests from where the lift left it (${told})`).toBeLessThanOrEqual(PIXEL);
		expect.soft(asked, "times the editor was asked to read its text again").toBeLessThanOrEqual(1);
	}, 120_000);
});

const LEAVES: [string, string] = ["if (!this.inView && !this.scrollTarget && !inWindow(view.dom))", "if (!this.inView)"];
const OUT_DRIVER = `
import "./zoomTextOutPage";
import { inlineInk, overlayForPath } from "../../src/inline/InkOverlay";
const P = "notes/old note.md", O = () => overlayForPath(P), of = id => inlineInk.strokes(P).find(s => s.id === id);
let asked = -1, reel = null, clock = null;
const lineTop = n => { const v = O().view, l = [...v.contentDOM.querySelectorAll(".cm-line")].find(l => v.state.doc.lineAt(v.posAtDOM(l)).number === n); return l ? l.getBoundingClientRect().top : null; };
const inkDown = () => {
	const o = O(), held = o.heldRaster, c = held?.hidden.length ? held.src.pen : o.committedCanvas, r = c.getBoundingClientRect(), p = o.view.scrollDOM.getBoundingClientRect(), sx = c.width / r.width, sy = c.height / r.height;
	const l = Math.max(0, Math.ceil((p.left - r.left) * sx)), t = Math.max(0, Math.ceil((p.top - r.top) * sy)), w = Math.min(c.width, Math.floor((p.right - r.left) * sx)) - l, h = Math.min(c.height, Math.floor((p.bottom - r.top) * sy)) - t;
	if (!(w > 0 && h > 0)) return null;
	const d = c.getContext("2d").getImageData(l, t, w, h).data;
	let all = 0, down = 0;
	for (let y = 0, i = 3; y < h; y++) for (let x = 0; x < w; x++, i += 4) if (d[i]) { all += d[i]; down += d[i] * y; }
	return all ? r.top + (t + down / all + 0.5) / sy : null;
};
Object.assign(window.room, {
	clock() {
		const first = !clock; clock = { lift: 0, on: false, frames: [] };
		if (!first) return;
		const o = O(), pinch = o.pinch, next = window.requestAnimationFrame;
		o.pinch = function (phase, ...a) { const t = performance.now(); try { return pinch.call(this, phase, ...a); } finally { if (phase === "end") queueMicrotask(() => { clock.lift += performance.now() - t; clock.on = true; }); } };
		window.requestAnimationFrame = f => next.call(window, now => { const t = performance.now(); try { f(now); } finally { if (clock.on) { if (clock.frames.at(-1)?.now !== now) clock.frames.push({ now, ms: 0 }); clock.frames.at(-1).ms += performance.now() - t; } } });
	},
	clocked() { return { lift: clock.lift, frames: clock.frames.map(f => f.ms) }; },
	film(n, id) {
		const o = O(), paint = o.paintCommittedWork, repaint = o.repaint, next = window.requestAnimationFrame, r = reel = { id, shots: [], paints: [], whole: [], looks: [], at: -1, since: 0, dy: 0 }, tick = document.body.appendChild(document.createElement("i"));
		o.paintCommittedWork = function (cam, work, strokes) {
			const was = this.wholePaints ?? 0, look = / look\\d* \\(/.test(new Error().stack ?? ""), got = paint.call(this, cam, work, strokes);
			if (work === "all" || work.length) r.paints.push({ at: r.shots.length, look, drawn: (this.wholePaints ?? 0) - was, by: (new Error().stack ?? "").split("\\n").slice(2).map(l => l.trim().split(" ")[1] ?? "").filter(n => n && !/repaint$/.test(n)).slice(0, 5).join(" < ") });
			return got;
		};
		o.repaint = function () { const at = r.shots.length, look = / look\\d* \\(/.test(new Error().stack ?? ""), t = performance.now(); try { return repaint.call(this); } finally { r.whole.push({ at, look, ms: performance.now() - t }); } };
		window.requestAnimationFrame = f => next.call(window, /^look\\d*$/.test(f.name) ? t => { r.looks.push(r.shots.length); f(t); } : f);
		tick.style.cssText = "position:fixed;left:-99px;top:0;width:1px;height:1px;display:block";
		const seen = new ResizeObserver(() => { const live = !!o.pinchPreview; if (live) r.at = -1; r.shots.push({ live, k: o.pinchScaleNow, line: lineTop(n), ink: inkDown() }); });
		seen.observe(tick);
		const pump = () => { if (reel !== r) { seen.disconnect(); o.paintCommittedWork = paint; o.repaint = repaint; window.requestAnimationFrame = next; return; } tick.style.width = 1 + r.shots.length % 2 + "px"; requestAnimationFrame(pump); };
		requestAnimationFrame(pump);
	},
	filmed() { const r = reel; reel = null; return { shots: r.shots, paints: r.paints, whole: r.whole, looks: r.looks, at: r.at, since: r.since, went: r.at < 0 ? 0 : (O().lineAnchorDy(of(r.id)) - r.dy) * O().pinchScaleNow }; },
	hangWith(id, other) { const s = of(id), own = of(other), was = s.bbox.y + O().lineAnchorDy(s); s.lineAnchor = { ...own.lineAnchor, top: own.lineAnchor.top + O().lineAnchorDy(own), y: s.bbox.y }; return s.bbox.y + O().lineAnchorDy(s) - was; },
	asked() {
		const v = O().view, vs = v.viewState;
		if (asked < 0) { let must = vs.mustMeasureContent; Object.defineProperty(vs, "mustMeasureContent", { get: () => must, set(to) { if (to && v.updateState === 0) { asked++; if (reel && reel.at < 0) { reel.at = reel.shots.length; reel.since = reel.paints.length; reel.dy = O().lineAnchorDy(of(reel.id)); } } must = to; } }); }
		const n = asked; asked = 0; return n;
	},
});`;
type Look = { asked: number; k: number; out: string; heights: number; lines: Record<number, number>; ink: Record<string, number>; scroll: [number, number] };
type Shot = { live: boolean; k: number; line: number | null; ink: number | null };
type Clock = { lift: number; frames: number[] };
const took = (c: Clock): string => `the landing took ${c.lift.toFixed(1)} ms in the lift's task and ${c.frames.slice(0, 4).map(ms => ms.toFixed(1)).join(", ")} in the frames after it`;
type Film = { shots: Shot[]; paints: { at: number; look: boolean; drawn: number; by: string }[]; whole: { at: number; look: boolean; ms: number }[]; looks: number[]; at: number; since: number; went: number };
describe("a zoom by two fingers on ink under a long text that is out of the pane", () => {
	const last = 90, text = [...Array.from({ length: last - 1 }, (_, i) => `${i + 1} ${"ill lit till tilt ".repeat(9 + i % 5)}`), "the end"].join("\n"), MID = [470, 380] as const;
	let page = "";
	beforeAll(async () => {
		const dir = fileURLToPath(new URL(".", import.meta.url));
		page = (await build({ stdin: { contents: OUT_DRIVER, resolveDir: dir, loader: "ts", sourcefile: "textOutDriver.ts" }, bundle: true, write: false, format: "iife", platform: "browser", logLevel: "error",
			nodePaths: [fileURLToPath(new URL("../../node_modules", import.meta.url))], alias: { obsidian: `${dir}/iphoneObsidianStub.ts` },
			plugins: [{ name: "Obsidian's editor", setup(b) { b.onLoad({ filter: /@codemirror[\\/]view[\\/]dist[\\/]index\.js$/ }, a => {
				let s = readFileSync(a.path, "utf8").replace(/\r\n/g, "\n");
				for (const [from, to] of [LEAVES, ...OBSIDIANS]) { if (s.split(from).length !== 2) throw new Error(`not once in the editor: ${from}`); s = s.replace(from, () => to); }
				return { contents: s, loader: "js", resolveDir: a.path.replace(/[\\/][^\\/]+$/, "") };
			}); } }, ...(TREE ? [{ name: "tree", setup(b: PluginBuild) { b.onResolve({ filter: /^\.\.\/\.\.\/src\// }, a => ({ path: `${TREE}/${a.path.slice(6)}.ts` })); } }] : [])] })).outputFiles[0]!.text;
	}, 60_000);

	type Ask = <T = any>(m: string, ...a: unknown[]) => Promise<T>;
	const step = (from: { k: number }, to: { k: number }, was: number, is: number): number => is - (MID[1] + (was - MID[1]) * to.k / from.k);
	const BAR = (k: number): number => Math.min(3, Math.max(1, k));
	async function scene(out: string, on: number, body: (ask: Ask, spread: (from: number, to: number, frames: number) => Promise<Look[]>, ink: string) => Promise<void>, canvas = true): Promise<void> {
		const context = await browser.newContext({ viewport: { width: 960, height: 960 }, hasTouch: true });
		try {
			const tab = await context.newPage(), cdp = await context.newCDPSession(tab), errors: string[] = [];
			tab.on("pageerror", e => errors.push(e.message.slice(0, 200)));
			await tab.setContent('<!doctype html><body class="theme-light"></body>');
			await tab.addStyleTag({ content: css + REAL_OBSIDIAN_CSS + "body{margin:0;background:#fff;overflow:hidden}" }); await tab.addScriptTag({ content: page });
			const ask: Ask = (m, ...a) => tab.evaluate(([m, a]) => (window as any).room[m](...a), [m, a] as const) as Promise<any>;
			await ask("mountWith", { inkTo: 0, paneH: 720, wide: 3000, canvas, wrap: true, lines: last, text }, [[2900, 9000]]);
			await ask("walk");
			let own = "";
			if (on !== last) { await ask("bring", on, 350); own = await ask<string>("write"); }
			if (out !== "above") await ask("putOut", "left", 60);
			await ask("bring", last, 60); await ask("putOut", "above", 60); await ask("rest", 40);
			const ink = await ask<string>("write", -20, 10), went = own ? await ask<number>("hangWith", ink, own) : 0; await ask("rest", 60);
			const ties = await ask<Record<string, [number, number] | null>>("ties");
			expect([await ask("where"), ties[own || ink]?.[0], Math.abs(went) < 0.5], `premise: the text is out of the pane, the ink hangs on that line and stands where it stood (${went})`).toEqual([out, on, true]);
			const touch = (type: "touchStart" | "touchMove" | "touchEnd", half?: number) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: half === undefined ? [] : [-1, 1].map((side, i) => ({ id: i, x: MID[0] + side * half, y: MID[1], radiusX: 11, radiusY: 12, force: 0.5 })) });
			await body(ask, async (from, to, frames) => {
				await touch("touchStart", from);
				for (let i = 1; i <= 22; i++) { await touch("touchMove", from * (to / from) ** (Math.min(i, 16) / 16)); await ask("rest", 1); }
				await ask("asked"); await ask("clock");
				await touch("touchEnd");
				const after: Look[] = [];
				for (let i = 0; i < frames; i++) { await ask("rest", 1); after.push({ ...await ask<Look>("look"), asked: await ask<number>("asked") }); }
				return after;
			}, ink);
			expect(errors).toEqual([]);
		} finally { await context.close(); }
	}

	it.each([["L", "left and above", last], ["La", "above", last], ["Lo", "left and above", last - 3]] as const)("%s: the text out %s, the ink on line %i of 90, in to 139 and on to 375 percent: the ink and its line stay under the fingers", (id, out, on) => scene(out, on, async (ask, spread, ink) => {
		for (const [from, to] of [[100, 139], [80, 216]] as const) {
			const a = await ask<Look>("look"), after = await spread(from, to, 60), clock = await ask<Clock>("clocked"), asked = after.reduce((n, l) => n + l.asked, 0), b = after.at(-1)!;
			const drawn = (l: Look): string => `${Object.keys(l.lines).at(0)} to ${Object.keys(l.lines).at(-1)}`, seen = a.lines[on] !== undefined && b.lines[on] !== undefined;
			const line = step(a, b, a.lines[on]!, b.lines[on]!), off = step(a, b, a.ink[ink]!, b.ink[ink]!), most = Math.max(...after.map(l => Math.abs(step(a, l, a.lines[on]!, l.lines[on]!))));
			console.log(`${id}: to ${(b.k * 100).toFixed(1)}%, the text ${b.out}: line ${on} ${seen ? `${line.toFixed(1)} px off, at most ${most.toFixed(1)}` : "not drawn"}, the ink on it ${off.toFixed(1)}; painted over told ${b.heights}; asked ${asked} times (${after.flatMap((l, i) => l.asked ? [`${l.asked} by frame ${i}`] : []).join(", ") || "never"}); ${took(clock)}; lines ${drawn(a)} drawn before, ${drawn(b)} after`);
			expect(b.k / a.k, "premise: zoomed by the fingers").toBeGreaterThan(1.3);
			expect.soft(seen || on !== last, "premise: the last line is drawn").toBe(true);
			if (seen) expect.soft(Math.abs(line), "px the line went").toBeLessThanOrEqual(BAR(b.k));
			expect.soft(Math.abs(off), "px the ink went").toBeLessThanOrEqual(BAR(b.k));
			expect.soft(b.heights, "the editor has the last line where it is painted").toBeCloseTo(1, 3);
			expect.soft(asked, "times the editor was asked to read its text again: twelve places and the way back").toBeLessThanOrEqual(13);
			expect.soft(after.flatMap((l, i) => i && l.asked ? [`${l.asked} by frame ${i}`] : []), "times it was asked again in a later frame").toEqual([]);
		}
		for (const side of out.split(" and ").reverse()) {
			const a = await ask<Look>("look"), went = await ask<number>("putIn", side), b = await ask<Look>("look"), way = (x?: number, y?: number): string => `${x?.toFixed(1) ?? "not drawn"} to ${y?.toFixed(1) ?? "not drawn"}`;
			console.log(`${id}: the text drawn back into the pane from ${side}: something went ${went} px beside the way asked; px down the screen, the pane from 20 to 740: the ink from ${way(a.ink[ink], b.ink[ink])}, the last line from ${way(a.lines[last], b.lines[last])}; the scroll from ${way(a.scroll[1], b.scroll[1])} at ${(b.k * 100).toFixed(1)}%`);
		}
	}), 120_000);

	it.each([["I", "two fingers", false, 3.475, 3], ["Ic", "two fingers", true, 3.753, 2], ["Iw", "Ctrl and the wheel", true, 3.753, 2]] as const)("%s: the text out above, the ink on the last line, by %s, Infinite canvas %s, on to %f times its size: the ink stands on its line in every frame", (id, way, canvas, to, atMost) => scene("above", last, async (ask, spread, ink) => {
		await spread(100, 139, 60);
		await ask("clock"); await ask("film", last, ink);
		if (way === "two fingers") await spread(80, 216, 60); else await ask("zoom", 3.753, way);
		const { shots, paints, whole, looks, at, since, went } = await ask<Film>("filmed"), clock = await ask<Clock>("clocked"), live = shots.map(s => s.live).lastIndexOf(true), from = live < 0 ? at : live + 1, held = shots[from - 1]!, rest = shots.at(-1)!;
		const put = (n: number | null): string => n?.toFixed(1) ?? "none", way1 = (s: Shot, of: "line" | "ink"): number | null => s[of] === null || held[of] === null ? null : step(held, s, held[of]!, s[of]!);
		const off = shots.slice(from).map(s => s.ink === null || s.line === null ? null : s.ink - s.line - (rest.ink! - rest.line!) * s.k / rest.k), beside = off.flatMap((v, i) => v === null || Math.abs(v) > 1 ? [`frame ${i}: ${put(v)}`] : []);
		const after = paints.slice(since).filter(p => p.at <= at + 1), drawn = paints.filter(p => p.at >= from).reduce((n, p) => n + p.drawn, 0), again = looks.filter(n => n >= from), late = whole.filter(p => p.look && p.at > (again[0] ?? at));
		console.log(`${id}: ${took(clock)}`);
		console.log(`${id}: ms of each repaint in the read's frame and the next, the look's named: ${whole.filter(p => p.at >= at && p.at <= at + 1).map(p => `${p.at - from}${p.look ? " the look" : ""} ${p.ms.toFixed(2)}`).join(", ")}; the looks came again in frames ${again.map(n => n - from).join(", ")}, and painted in ${whole.filter(p => p.look && p.at >= from).map(p => p.at - from).join(", ") || "none"}`);
		console.log(`${id}: to ${(rest.k * 100).toFixed(1)}%, Infinite canvas ${canvas ? "on" : "off"}; the read in frame ${at - from} took the ink's place ${went.toFixed(1)} px; off the place under the fingers, the line and the ink: ${shots.slice(from - 1, from + 6).map((s, i) => `${i ? `frame ${i - 1}` : "before"} ${put(way1(s, "line"))} and ${put(way1(s, "ink"))}`).join("; ")}; at rest ${put(way1(rest, "line"))} and ${put(way1(rest, "ink"))}; beside its line: ${beside.join(", ") || "in no frame"}; paints from the read to the next frame ${JSON.stringify(after.map(p => ({ ...p, at: p.at - from })))}, all from the lift on ${paints.filter(p => p.at >= from).map(p => `${p.at - from}${p.look ? " the look" : ""}${p.drawn ? " drawn" : ""}`).join(", ")}`);
		expect(rest.k, "premise: the zoom it lands at").toBeCloseTo(to, 2);
		expect([Math.abs(rest.k / held.k - 1) < 0.02, at >= from, shots.length - from > 40], "premise: landed there, read in that time, and filmed on to its rest").toEqual([true, true, true]);
		expect(shots.slice(from).every(s => s.line !== null), "premise: the ink's line is drawn in every frame").toBe(true);
		expect(Math.abs(went), "premise: px the editor's read took the ink's place").toBeGreaterThan(20);
		expect.soft(beside, "frames in which the ink stands over 1 px off its place on its line").toEqual([]);
		expect.soft(drawn, "times the strokes were drawn whole from the lift on, in all frames").toBeLessThanOrEqual(atMost);
		expect.soft(late, "repaints by a look after the second one").toEqual([]);
	}, canvas), 120_000);

	it("L5: the same ink on the last line, from 139 to 375 percent and back five times, the fingers in the same place: the page does not creep away", () => scene("left and above", last, async (ask, spread, ink) => {
		await spread(100, 139, 40);
		const first = await ask<Look>("look"), said: string[] = [];
		let now = first;
		for (let i = 0; i < 5; i++) {
			await spread(80, 216, 30);
			now = (await spread(216, 80, 30)).at(-1)!;
			said.push(`${step(first, now, first.lines[last]!, now.lines[last]!).toFixed(1)} and ${step(first, now, first.ink[ink]!, now.ink[ink]!).toFixed(1)}`);
		}
		console.log(`L5: from ${(first.k * 100).toFixed(1)}% to ${(now.k * 100).toFixed(1)}%, the last line and the ink on it from their first place after each round: ${said.join("; ")} px`);
		expect(Math.abs(now.k / first.k - 1), "premise: back at the same zoom").toBeLessThan(0.02);
		expect.soft(Math.abs(step(first, now, first.lines[last]!, now.lines[last]!)), "px the line stands from its first place after five rounds").toBeLessThanOrEqual(BAR(now.k));
		expect.soft(Math.abs(step(first, now, first.ink[ink]!, now.ink[ink]!)), "px the ink does").toBeLessThanOrEqual(BAR(now.k));
	}), 120_000);
});

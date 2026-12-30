import { afterAll, beforeAll, expect, it } from "vitest";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium, type Browser } from "playwright";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";
import { frameClock } from "./frameClock";

const here = (f: string) => fileURLToPath(new URL(f, import.meta.url));
const APP_CSS = `
body { --file-margins: 32px 32px; --file-folding-offset: 24px; --font-text-size: 12px; --font-ui-smaller: 12px; margin: 0; }
.view-content>.markdown-source-view.mod-cm6>.cm-editor>.cm-scroller{padding:var(--file-margins);overflow-y:auto;overflow-x:hidden}
.markdown-source-view.mod-cm6 .cm-editor{height:100%;font-size:var(--font-text-size)}
.markdown-source-view.mod-cm6 .cm-gutters{flex:0 0 auto;border-right:none!important;margin-inline-end:var(--file-folding-offset);font-size:var(--font-ui-smaller);z-index:1}
.is-rtl .cm-editor{direction:rtl}
`;
const PAGE = `
import { Compartment, EditorState } from "@codemirror/state";
import { Decoration, EditorView, lineNumbers } from "@codemirror/view";
import { Platform } from "obsidian";
import { inlineInk, inkOverlayExtension, overlayForPath, setRegularNoteZoomEnabled, setScrollExpansionEnabled } from "../../src/inline/InkOverlay";
import { computeBBox } from "../../src/ink/Stroke";
import { installObsidianDom } from "./obsidianDom";
import { editorInfoField } from "./iphoneObsidianStub";
Object.assign(Platform, { isMobile: false, isDesktop: true, isIosApp: false, isDesktopApp: true, isMobileApp: false, isPhone: false, isWin: true });
installObsidianDom();
inlineInk.attachHost({ readPageId: () => null, claimId: async (p, id) => ({ pageId: id }), loadSidecar: async () => null, scheduleSidecar: () => {}, scheduleSidecarNow: async () => {}, notify: () => {} });
const frame = () => new Promise(r => requestAnimationFrame(r)), frames = async n => { for (let i = 0; i < n; i++) await frame(); };
const text = Array.from({ length: 224 }, (_, i) => i % 2 ? "" : "the train leaves early and we take the blue folder with two tickets ".repeat(1 + i % 3)).join("\\n");
const shown = new Compartment();
let view, o, pane, rtl, inner, away = null;
function look(at) {
	const p = pane.getBoundingClientRect(), numbers = new Map(), rows = [];
	for (const e of view.dom.querySelectorAll(".cm-lineNumbers .cm-gutterElement")) if (e.style.visibility !== "hidden") numbers.set(Number(e.textContent), e.getBoundingClientRect());
	for (const e of view.contentDOM.querySelectorAll(".cm-line")) {
		const b = e.getBoundingClientRect(), n = view.state.doc.lineAt(view.posAtDOM(e)).number, g = numbers.get(n);
		if (b.bottom > p.top && b.top < p.bottom) rows.push(g ? [n, rtl ? g.left - b.right : b.left - g.right, g.top - b.top] : [n, null, null]);
	}
	return { at, k: o.pinchScaleNow, rows };
}
window.numbers = {
	async mount(part, ink, toLeft, wide, line) {
		rtl = toLeft; setScrollExpansionEnabled(false); setRegularNoteZoomEnabled(true);
		const leaf = document.body.appendChild(document.createElement("div")), content = leaf.appendChild(document.createElement("div"));
		leaf.className = "workspace-leaf-content"; content.className = "view-content";
		pane = content.appendChild(document.createElement("div"));
		pane.className = "markdown-source-view cm-s-obsidian mod-cm6 is-live-preview" + (wide ? "" : " is-readable-line-width") + (rtl ? " is-rtl" : "");
		pane.style.cssText = "position:absolute;left:60px;top:40px;width:1235px;height:760px;overflow:hidden;display:flex;flex-direction:column";
		view = new EditorView({ parent: pane });
		const sizer = document.createElement("div"), native = view.scrollDOM.insertBefore.bind(view.scrollDOM);
		inner = document.createElement("div");
		sizer.className = "cm-sizer"; inner.className = "cm-contentContainer";
		view.contentDOM.parentElement.insertBefore(sizer, view.contentDOM); sizer.append(inner); inner.append(view.contentDOM);
		view.scrollDOM.insertBefore = (n, before) => n === away ? n : n.classList?.contains("cm-gutters") ? inner.insertBefore(n, view.contentDOM) : native(n, before);
		view.setState(EditorState.create({ doc: text, extensions: [EditorView.lineWrapping, shown.of(lineNumbers()), inkOverlayExtension(), line ? EditorView.decorations.of(v => Decoration.set([Decoration.line({ attributes: { dir: "rtl", class: "to-left" } }).range(v.state.doc.line(101).from)])) : [],
			editorInfoField.init(() => ({ app: { commands: { executeCommandById: () => false } }, file: { path: "note.md" }, editor: {} }))] }));
		await frames(40);
		o = overlayForPath("note.md");
		const s = view.scrollDOM;
		for (let i = 0; i < 40; i++) { s.scrollTop = (s.scrollHeight - s.clientHeight) * part * Math.min(1, i / 20); await frame(); }
		if (ink) {
			const points = Array.from({ length: 14 }, (_, j) => ({ x: 420 + j * 6, y: s.scrollTop + 330 + (j % 4) * 5, pressure: 0.5, t: j * 9 }));
			inlineInk.applyAdd("note.md", [{ id: "one", tool: "pen", color: "#c02020", width: 3, createdAt: 1, points, bbox: computeBBox(points, 6) }]); o.updateExtent(true); o.scheduleRepaint();
		}
		await frames(40);
		return look("before");
	},
	async off(by) {
		if (by === "editor") view.dispatch({ effects: shown.reconfigure([]) });
		else { away = view.dom.querySelector(".cm-gutters"); away.remove(); o.writeViewportPan(); }
		await frames(20);
	},
	async on() {
		const same = away;
		away = null;
		if (same) { inner.insertBefore(same, view.contentDOM); o.writeViewportPan(); } else view.dispatch({ effects: shown.reconfigure(lineNumbers()) });
		await frames(20);
		return look("the numbers back");
	},
	async bar() {
		if (!o.noteZoomControls) o.ensurePenTools();
		o.noteZoomControls.refresh();
		o.noteZoomControls.element.querySelectorAll("button")[1].click();
		await frames(90);
		return look("the bar's 100");
	},
	async pinch(to, name) {
		const router = o.router, p = pane.getBoundingClientRect(), x = p.left + 560, y = p.top + 380, tape = [], from = o.pinchScaleNow, q = to / from * (from === 1 ? (to < 1 ? 0.92 : 1.08) : 1);
		const ev = type => new PointerEvent(type, { pointerId: 862, pointerType: "touch" });
		const touch = s => { router.touchPos.set(861, { x: x - s / 2, y }); router.touchPos.set(862, { x: x + s / 2, y }); };
		touch(300); router.beginPinch(ev("pointerdown"));
		for (let i = 1; i <= 60; i++) { const u = i / 60; touch(300 * (1 + (q - 1) * u * u * (3 - 2 * u))); router.updatePinch(ev("pointermove")); await frame(); tape.push(look(name + " frame " + i)); }
		router.endPinch(ev("pointerup"), { x, y }); router.touchPos.clear();
		await frame(); tape.push(look(name + ", the lift"));
		await frames(17); tape.push(look(name + ", 0.3 s")); await frames(162); tape.push(look(name + ", 3 s"));
		return tape;
	},
};
`;
type Look = { at: string; k: number; rows: [number, number | null, number | null][] };
let script = "", browser: Browser;
beforeAll(async () => {
	script = (await build({ stdin: { contents: PAGE, resolveDir: here("."), loader: "js" }, bundle: true, write: false, format: "iife", platform: "browser", logLevel: "error", alias: { obsidian: here("./iphoneObsidianStub.ts") } })).outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true, ignoreDefaultArgs: ["--hide-scrollbars"] });
}, 120_000);
afterAll(async () => { await browser?.close(); });

interface Walk { name: string; part: number; to: number[]; ink?: boolean; rtl?: boolean; wide?: boolean; line?: boolean; away?: "at once" | "after the fingers" | "after the bar" }
const WALKS: Walk[] = [
	{ name: "in the middle of the note, to 60 percent and back", part: 0.45, to: [0.6, 1] },
	{ name: "at its top, to 60 percent and back", part: 0, to: [0.6, 1] },
	{ name: "with ink, to 40 percent, let go, and in to 220", part: 0.45, to: [0.4, 2.2], ink: true },
	{ name: "right to left, at its top, to 60, 95 and back", part: 0, to: [0.6, 0.95, 1], rtl: true },
	{ name: "right to left, in the middle, to 60, 95 and back", part: 0.45, to: [0.6, 0.95, 1], rtl: true },
	{ name: "right to left, wide lines, to 60, 95, back and in to 150", part: 0.45, to: [0.6, 0.95, 1, 1.5], rtl: true, wide: true },
	{ name: "left to right with one right to left line in it, wide lines, to 60, 95 and back", part: 0.45, to: [0.6, 0.95, 1], wide: true, line: true },
	{ name: "to 40 percent, its numbers off and on there, and back", part: 0.45, to: [0.4, 1], away: "at once" },
	{ name: "to 40 percent, its numbers taken out there and put back after a pinch to 100", part: 0.45, to: [0.4, 1], away: "after the fingers" },
	{ name: "to 40 percent, its numbers taken out there and put back after the zoom bar's 100", part: 0.45, to: [0.4, 1], away: "after the bar" },
];
for (const w of WALKS) it(`Minimal, a regular note, ${w.name}: every line in view has its number beside it, and none stands on the text`, async () => {
	const page = await browser.newPage({ viewport: { width: 1440, height: 912 }, deviceScaleFactor: 2 });
	try {
		await page.setContent('<!doctype html><body class="theme-light mod-windows"></body>');
		for (const content of [APP_CSS, css + REAL_OBSIDIAN_CSS, readFileSync(here("./fixtures/minimal-9.0.2-theme.css"), "utf8"), "body{--font-text-size:12px;--font-ui-smaller:12px}"]) await page.addStyleTag({ content });
		await page.evaluate(frameClock);
		await page.addScriptTag({ content: script });
		const ask = (m: string, ...a: unknown[]) => page.evaluate(([m, a]) => (window as any).numbers[m as string](...(a as unknown[])), [m, a] as const);
		const before = await ask("mount", w.part, !!w.ink, !!w.rtl, !!w.wide, !!w.line) as Look, tape: Look[] = [];
		if (w.line) expect([before.rows.some(([n]) => n === 101), await page.evaluate(() => getComputedStyle(document.querySelector(".to-left")!).direction)], "premise: line 101 is in view and stands right to left").toEqual([true, "rtl"]);
		let gone = false;
		for (const to of w.to) {
			const went = gone && w.away === "after the bar" ? [await ask("bar") as Look] : await ask("pinch", to, `to ${Math.round(to * 100)}`) as Look[];
			expect(went.at(-1)!.k, `premise: the zoom reached ${to}`).toBeCloseTo(to, 1);
			if (gone) tape.push(await ask("on") as Look); else tape.push(...went);
			if (w.away && to === w.to[0]) {
				if (w.away === "at once") for (const by of ["editor", "hand"]) { await ask("off", by); tape.push(await ask("on") as Look); }
				else { await ask("off", "hand"); gone = true; }
			}
		}
		const [, gap, down] = before.rows[0]!;
		expect(before.rows.length, "premise: lines in view").toBeGreaterThan(10);
		expect(gap, "premise: the numbers stand beside the text").toBeGreaterThan(w.wide ? -0.1 : 100);
		const most = (of: (f: Look, g: number, d: number) => number) => tape.flatMap(f => f.rows.map(([n, g, d]) => ({ at: f.at, line: n, px: g === null || d === null ? Infinity : of(f, g, d) }))).reduce((a, b) => (b.px > a.px ? b : a));
		const sideways = most((f, g) => (f.k > 1.001 ? Math.max(0, -g) : Math.abs(g - gap! * f.k)));
		expect(sideways.px, `px a number stands off sideways, the most: ${JSON.stringify(sideways)}`).toBeLessThan(1);
		const upOrDown = most((f, _g, d) => (w.to[0]! < 0.5 ? 0 : Math.abs(d - down! * f.k)));
		expect(upOrDown.px, `px a number stands off up or down, the most: ${JSON.stringify(upOrDown)}`).toBeLessThan(3);
	} finally { await page.close(); }
}, 120_000);

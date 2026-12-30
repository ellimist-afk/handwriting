import { afterAll, beforeAll, expect, it } from "vitest";
import { build } from "esbuild";
import { chromium, type Browser, type Page } from "playwright";
import { fileURLToPath } from "node:url";
import css from "../../styles.css?raw";
import { decodePng } from "./pngInk";

const root = fileURLToPath(new URL("../../", import.meta.url));
const WIDE = 940, HIGH = 1400, SCALE = 2;
const TOP = [9, 12, 15], DEEP = [831, 834, 837], ZOOMS = [0.988, 0.75], WRITTEN = [840, 843], LINE = 24;
const MOST = 1;

const PANE_CSS = `html,body{margin:0;width:100%;height:100%;overflow:hidden;background:#fff!important}body{display:flex}
	.wiggle-host{position:relative;display:flex;flex:1;min-width:0;min-height:0;height:${HIGH}px;overflow:hidden}
	.wiggle-host .cm-editor{display:flex;flex:1;min-width:0;min-height:0;height:${HIGH}px;background:#fff!important}
	.wiggle-host .cm-scroller{flex:1;min-height:0;overflow:auto}.wiggle-host .cm-content{padding:8px 0!important}.wiggle-host .cm-line{padding:0;color:#000!important}
	.markdown-source-view.mod-cm6{height:100%;display:flex;flex-direction:column}.markdown-source-view.mod-cm6 .cm-editor{flex:1 1;min-height:0}.wiggle-host.markdown-source-view{height:${HIGH}px}
	.markdown-source-view.mod-cm6 .cm-sizer{display:flex;flex-direction:column;align-items:stretch;width:100%;min-height:100%}
	.markdown-source-view.mod-cm6 .cm-contentContainer{flex:1 1 auto;display:flex;align-items:stretch;overflow-x:visible}
	.markdown-source-view.mod-cm6 .cm-content{flex-basis:unset!important;width:0;min-height:unset}
	.cm-cursor,.cm-dropCursor{display:none!important}`;
const PAGE = `import "./zoomWigglePage"; import { inlineInk, overlayForPath } from "../../src/inline/InkOverlay"; import { emptyPage, parsePage, serializePage } from "../../src/model/PageData";
	const ID = "00000000-0000-4000-8000-00000000c0de", PATH = "zoom-wiggle.md", O = () => overlayForPath(PATH), frame = () => new Promise(r => requestAnimationFrame(r)), rest = async n => { for (let i = 0; i < n; i++) await frame(); };
	const at = n => { const v = O().view, el = Array.from(v.contentDOM.querySelectorAll(".cm-line")).find(e => v.state.doc.lineAt(v.posAtDOM(e)).number - 1 === n); if (!el) throw new Error("line " + n + " is not in the page"); const g = document.createRange(); g.selectNodeContents(el); const r = el.getBoundingClientRect(); return { top: r.top, height: r.height, left: g.getBoundingClientRect().left }; };
	window.deep = {
		file(wide) {
			const page = emptyPage(ID); page.surface = "inline";
			page.strokes = wide ? [{ id: "far-out", tool: "pen", color: "#0000ff", width: 4, points: Array.from({ length: 11 }, (_, i) => ({ x: 1500 + i * 10, y: 492, pressure: 0.5, t: i * 8 })), bbox: { x: 1500, y: 492, width: 100, height: 1 }, createdAt: 0 }] : [];
			return [ID, serializePage(page)];
		},
		async stand(n) {
			const v = O().view, s = v.scrollDOM; s.scrollTop = v.lineBlockAt(v.state.doc.line(n + 1).from).top / v.scaleY; await rest(10);
			for (let i = 0; i < 3; i++) { const p = s.getBoundingClientRect(), r = at(n), k = O().pinchScaleNow; s.scrollTop += (r.top + r.height / 2 - (p.top + p.bottom) / 2) / k; if (r.left < p.left || r.left + 240 * k > p.right) s.scrollLeft += (r.left - p.left) / k; await rest(10); }
			await rest(20);
		},
		async draw(n) {
			const r = at(n), k = O().pinchScaleNow, y = r.top + r.height / 2, was = inlineInk.strokes(PATH).length;
			const pen = (type, x, buttons) => { const cx = r.left + x * k, el = document.elementFromPoint(cx, y); if (!el || !O().view.scrollDOM.contains(el)) throw new Error("the pen misses the note at line " + n); el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: "pen", pointerId: 901, isPrimary: true, clientX: cx, clientY: y, buttons, pressure: buttons ? 0.5 : 0 })); };
			pen("pointerdown", 130, 1); for (let x = 140; x <= 230; x += 10) { await frame(); pen("pointermove", x, 1); } await frame(); pen("pointerup", 230, 0); await rest(30);
			return inlineInk.strokes(PATH).length - was;
		},
		read(lines) {
			const o = O(), s = o.view.scrollDOM, top = o.view.contentDOM.getBoundingClientRect().top;
			return { k: o.pinchScaleNow, form: o.view.dom.style.transform.includes("scale(") ? "transform" : "zoom", pane: [s.getBoundingClientRect().width, s.getBoundingClientRect().height], sideways: s.scrollWidth - s.clientWidth, lines: lines.map(n => { const l = at(n); return { ...l, down: (l.top - top) / o.pinchScaleNow }; }) };
		},
		saved: () => inlineInk.strokes(PATH).map(s => s.points[0].y),
		held() { const [id, text] = window.wiggle.kept(); return parsePage(text, id).data.strokes.map(s => ({ y: s.points[0].y, line: s.lineAnchor?.line ?? -1, top: s.lineAnchor?.top ?? NaN })); },
	};`;

type Read = { k: number; form: string; pane: number[]; sideways: number; lines: { top: number; height: number; left: number; down: number }[] };
type Held = { y: number; line: number; top: number };
let browser: Browser, bundle = "";
beforeAll(async () => {
	bundle = (await build({ stdin: { contents: PAGE, resolveDir: root + "test/render", loader: "js" }, bundle: true, write: false, format: "iife", platform: "browser", logLevel: "error", alias: { obsidian: root + "test/render/iphoneObsidianStub.ts" } })).outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true, args: [`--force-device-scale-factor=${SCALE}`, `--window-size=${WIDE},${HIGH + 90}`] });
}, 180_000);
afterAll(() => browser?.close());

for (const canvas of [true, false]) it(`ink 20,000 px down a note stays on its line and is saved on it, Infinite canvas ${canvas ? "on" : "off and ink out to the right"}`, async () => {
	const errors: string[] = [], wrong: string[] = [];
	let page: Page;
	const ask = <T>(on: "wiggle" | "deep", what: string, ...a: unknown[]): Promise<T> => page.evaluate(([on, what, a]) => (window as any)[on][what](...a), [on, what, a] as const) as Promise<T>;
	const open = async (file?: [string, string]) => {
		page = await (await browser.newContext({ viewport: null })).newPage();
		page.on("pageerror", e => errors.push(e.message.slice(0, 120)));
		await page.setContent('<!doctype html><body class="theme-light" style="margin:0"></body>');
		await page.addStyleTag({ content: css });
		await page.addStyleTag({ content: PANE_CSS });
		await page.addScriptTag({ content: bundle });
		const mounted = await ask<{ canvas: boolean; dpr: number }>("wiggle", "mount", !canvas, "deep", file ?? await ask("deep", "file", !canvas));
		expect(mounted).toMatchObject({ canvas, dpr: SCALE });
	};
	await open();
	const look = async (lines: number[]) => {
		const r = await ask<Read>("deep", "read", lines), d = decodePng(await page.screenshot());
		const middle = (x0: number, x1: number, y0: number, y1: number, weight: (p: number) => number) => {
			let sum = 0, all = 0;
			for (let y = Math.max(0, Math.round(y0 * SCALE)); y < Math.min(d.height, Math.round(y1 * SCALE)); y++) for (let x = Math.round(x0 * SCALE); x < Math.min(d.width, Math.round(x1 * SCALE)); x++) { const v = weight((y * d.width + x) * d.channels); sum += v; all += v * (y + 0.5); }
			return sum > 40 ? all / sum / SCALE : NaN;
		};
		const off = r.lines.map(l => {
			const c = l.top + l.height / 2;
			return middle(l.left + 150 * r.k, l.left + 210 * r.k, c - 30 * r.k, c + 30 * r.k, p => { const v = d.px[p + 2]! - Math.max(d.px[p]!, d.px[p + 1]!); return v > 30 ? v / 255 : 0; })
				- middle(l.left + 30 * r.k, l.left + 122 * r.k, l.top, l.top + l.height, p => { const v = 255 - Math.max(d.px[p]!, d.px[p + 1]!, d.px[p + 2]!); return v > 60 ? v / 255 : 0; });
		});
		return { r, off };
	};
	const say = (name: string, off: number[]) => {
		const s = `${name}: ${off.map(o => o.toFixed(2)).join(", ")}`;
		if (!off.every(o => Math.abs(o) < MOST)) wrong.push(s);
		// eslint-disable-next-line no-console
		console.log(`INK DEEP canvas ${canvas ? "on" : "off"}, ${s}`);
	};
	const bar = async (to: number, line: number) => { await ask("wiggle", "bar", to); await ask("deep", "stand", line); };
	for (const lines of [TOP, DEEP]) { await ask("deep", "stand", lines[1]); for (const n of lines) expect(await ask<number>("deep", "draw", n), `a stroke on line ${n}`).toBe(1); }
	const deep = await look(DEEP); await ask("deep", "stand", TOP[1]); const top = await look(TOP), before = await ask<number[]>("deep", "saved"), drawn = await ask<Held[]>("deep", "held");
	expect(deep.r.pane, "the pane as laid out").toEqual([WIDE, HIGH]);
	expect(deep.r.lines[1]!.down, "the deep line, note px down the note").toBeGreaterThan(20_000);
	expect(deep.r.sideways, "the page scrolls sideways").toBeGreaterThan(0);
	expect([...deep.off, ...top.off].every(Number.isFinite), "every stroke and its letters are in the picture").toBe(true);
	const against = (now: { r: Read; off: number[] }, then: number[]) => now.off.map((o, i) => o - then[i]! * now.r.k), middle = deep.off.reduce((a, b) => a + b, 0) / deep.off.length;
	for (const [i, to] of ZOOMS.entries()) {
		const at = `${(to * 100).toFixed(1)} percent`;
		await bar(to, DEEP[1]!); const d = await look(DEEP);
		expect.soft([d.r.k, d.r.form], "the zoom at rest, and its form").toEqual([to, "zoom"]);
		say(`${at}, 20,000 px down`, against(d, deep.off));
		expect(await ask<number>("deep", "draw", WRITTEN[i]!), `the stroke written at ${at}`).toBe(1);
		say(`written at ${at}, there`, against(await look([WRITTEN[i]!]), [middle]));
		await ask("deep", "stand", TOP[1]); say(`${at}, near the top`, against(await look(TOP), top.off));
	}
	const home = async (when: string) => {
		say(`written at ${ZOOMS.map(z => (z * 100).toFixed(1)).join(" and ")} percent, ${when}`, against(await look(WRITTEN), WRITTEN.map(() => middle)));
		say(`20,000 px down, ${when}`, against(await look(DEEP), deep.off));
		await ask("deep", "stand", TOP[1]); say(`near the top, ${when}`, against(await look(TOP), top.off));
	};
	await bar(0.993, DEEP[1]!); expect.soft((await look(DEEP)).r.k, "a step to 99.3 percent is one to 100").toBe(1);
	await home("after a step to 99.3");
	const held = await ask<Held[]>("deep", "held"), by = drawn.at(-2)!;
	for (const [i, n] of WRITTEN.entries()) {
		const s = held[drawn.length + i]!, down = (n - DEEP[1]!) * LINE;
		expect.soft(s.line - by.line, "lines in the ink file from the one drawn at 100 percent to the one written").toBe(n - DEEP[1]!);
		say(`written at ${(ZOOMS[i]! * 100).toFixed(1)} percent, in the ink file, its height and its line's top`, [s.y - by.y - down, s.top - by.top - down]);
	}
	expect((await ask<number[]>("deep", "saved")).slice(0, before.length), "the older strokes in the store").toEqual(before);
	await open(await ask<[string, string]>("wiggle", "kept")); await ask("deep", "stand", DEEP[1]!); await home("opened anew");
	expect(errors).toEqual([]);
	expect(wrong, "px of the screen off their line").toEqual([]);
}, 240_000);

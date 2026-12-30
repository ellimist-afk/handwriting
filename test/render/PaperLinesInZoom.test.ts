import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build } from "esbuild";
import { chromium, type Browser, type Page } from "playwright";
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import css from "../../styles.css?raw";
import { decodePng, type Decoded } from "./pngInk";

declare const process: { env: Record<string, string | undefined> };
const env = process.env, BASE = env.HW_LINES_BASE === "1";
const SCALES = (env.HW_LINES_SCALES ?? "1,1.25,1.37,1.5,1.8257,2").split(",").map(Number), PAPERS = (env.HW_LINES_PAPERS ?? "grid,lines").split(",") as ("grid" | "lines")[];
const ZOOMS: [number, number[]][] = [[1, [0.9, 0.75, 0.6, 0.5, 0.3, 0.25, 0.1]], [0.75, [0.6, 0.5, 0.25]], [1.4, [0.75, 0.5]], [0.5, [0.6, 0.75, 0.9, 1]]];
const outerOf = (scale: number) => (scale === 1.8257 ? 0.913 : 1);
const BIG = { scale: 2, width: 1682, height: 1080, from: 0.5, stops: [0.33, 0.3, 0.27] };
const PLACES = 6, PUSH = [0.3, 0.37] as const, ROW = 24, STRIP = 32, PAGE = 255, LINE = 0x77;
type State = { k: number; live: boolean; form: string; pane: { top: number; bottom: number; left: number; right: number } };
type Read = { gap: number; lines: number; thick: number; dark: number; ends: [number, number] };

let script = "";
const browsers = new Map<string, Browser>();
beforeAll(async () => {
	script = (await build({ entryPoints: [fileURLToPath(new URL("./zoomWigglePage.ts", import.meta.url))], bundle: true, write: false, format: "iife", platform: "browser", logLevel: "error",
		alias: { obsidian: fileURLToPath(new URL("./iphoneObsidianStub.ts", import.meta.url)) } })).outputFiles[0]!.text;
}, 180_000);
afterAll(async () => { for (const b of browsers.values()) await b.close(); });

const PANE_CSS = `html,body{margin:0;width:100%;height:100%;overflow:hidden;background:#fff!important}body{display:flex}
	.wiggle-host{position:relative;display:flex;flex:1;min-width:0;min-height:0;height:480px;overflow:hidden;margin-left:300px}
	.wiggle-host .cm-editor{display:flex;flex:1;min-width:0;min-height:0;height:480px;background:#fff!important}
	.wiggle-host .cm-scroller{flex:1;min-height:0;overflow:auto}.wiggle-host .cm-content{padding:8px 0!important}.wiggle-host .cm-line{padding:0;color:transparent!important}
	.markdown-source-view.mod-cm6{height:100%;display:flex;flex-direction:column}.markdown-source-view.mod-cm6 .cm-editor{flex:1 1;min-height:0}.wiggle-host.markdown-source-view{height:480px}
	.markdown-source-view.mod-cm6 .cm-sizer{display:flex;flex-direction:column;align-items:stretch;width:100%;min-height:100%}
	.markdown-source-view.mod-cm6 .cm-contentContainer{flex:1 1 auto;display:flex;align-items:stretch;overflow-x:visible}
	.markdown-source-view.mod-cm6 .cm-content{flex-basis:unset!important;width:0;min-height:unset}
	canvas,.handwriting-mobile-tools,.handwriting-note-viewport-controls{visibility:hidden!important}.cm-cursor,.cm-dropCursor{display:none!important}`;

async function open(scale: number, paper: string, big = false): Promise<{ page: Page; errors: string[] }> {
	const size = big ? `${BIG.width},${BIG.height}` : "900,700", key = `${scale} ${size}`;
	let b = browsers.get(key);
	if (!b) { b = await chromium.launch({ headless: true, args: [`--force-device-scale-factor=${scale}`, `--window-size=${size}`] }); browsers.set(key, b); }
	const page = await (await b.newContext({ viewport: null })).newPage(), errors: string[] = [];
	page.on("pageerror", e => errors.push(String(e.message).slice(0, 200)));
	await page.setContent(`<!doctype html><body class="theme-light handwriting-paper-${paper} handwriting-page-guides-off" style="margin:0;--background-modifier-border:#777777"></body>`);
	await page.addStyleTag({ content: `${css}${big ? PANE_CSS.replaceAll("480px", `${BIG.height}px`).replace("margin-left:300px", "margin-left:0") : PANE_CSS}${outerOf(scale) === 1 ? "" : `.wiggle-host{transform:scale(${outerOf(scale)});transform-origin:0 0}`}` });
	await page.addScriptTag({ content: script });
	await call(page, "mount", false, "plain");
	return { page, errors };
}
const call = <T>(p: Page, m: string, ...a: unknown[]): Promise<T> => p.evaluate(([m, a]) => (window as any).wiggle[m](...a), [m, a] as const) as Promise<T>;
const zoom = async (p: Page, from: number, k: number) => { for (let i = 1; i <= 4; i++) await call(p, "to", from * (k / from) ** (i / 4)); };
async function stand(p: Page, k: number): Promise<void> {
	const was = (await call<State>(p, "state")).k;
	if (Math.abs(was - k) > 0.001) { await call(p, "begin", "pinch", k, 1); await zoom(p, was, k); await call(p, "lift"); await call(p, "rest"); }
	const st = await call<State>(p, "state");
	expect([Math.abs(st.k - k) < 0.002, st.live], `premise: the note rests at ${k}, it stands at ${st.k}`).toEqual([true, false]);
}
async function shot(p: Page, st: State, scale: number, name = ""): Promise<Decoded> {
	const png = await p.screenshot(), d = decodePng(png), x = Math.ceil(st.pane.left * scale - 0.01), y = Math.ceil(st.pane.top * scale - 0.01);
	const width = Math.min(d.width, Math.floor(st.pane.right * scale + 0.01)) - x, height = Math.min(d.height, Math.floor(st.pane.bottom * scale + 0.01)) - y, px = new Uint8Array(width * height * d.channels);
	for (let row = 0; row < height; row++) { const from = ((y + row) * d.width + x) * d.channels; px.set(d.px.subarray(from, from + width * d.channels), row * width * d.channels); }
	if (env.HW_LINES_PICS && name) { mkdirSync(env.HW_LINES_PICS, { recursive: true }); writeFileSync(`${env.HW_LINES_PICS}/${name}.png`, png); }
	return { ...d, width, height, px };
}

function read(d: Decoded, upright: boolean): Read {
	const long = upright ? d.width : d.height, across = upright ? d.height : d.width, out: Read = { gap: 0, lines: Infinity, thick: NaN, dark: NaN, ends: [0, 0] }, thick: number[] = [], dark: number[] = [];
	for (let s = 0; s * STRIP < across; s++) {
		const from = Math.min(s * STRIP, across - STRIP), rows = Array.from({ length: long }, (_, at) => {
			let sum = 0;
			for (let i = from; i < from + STRIP; i++) { const p = ((upright ? i : at) * d.width + (upright ? at : i)) * d.channels; sum += Math.min(1, Math.max(0, (PAGE - (d.px[p]! + d.px[p + 1]! + d.px[p + 2]!) / 3) / (PAGE - LINE))); }
			return sum / STRIP;
		});
		const none = [...rows].sort((a, b) => a - b)[Math.floor(long / 5)]!, ink = rows.map(v => Math.max(0, (v - none) / Math.max(0.05, 1 - none)));
		let clear = 0, lines = 0, on = false;
		for (const v of ink) { if (v > 0.25) { if (!on) lines++; on = true; clear = 0; } else { on = false; out.gap = Math.max(out.gap, ++clear); } }
		out.lines = Math.min(out.lines, lines);
		const first = ink.findIndex(v => v > 0.25);
		out.ends = [Math.max(out.ends[0], first < 0 ? long : first), Math.max(out.ends[1], clear)];
		if (lines) { thick.push(ink.reduce((a, b) => a + b, 0) / lines); dark.push(Math.max(...ink)); }
	}
	const middle = (v: number[]) => Math.round(([...v].sort((a, b) => a - b)[Math.floor(v.length / 2)] ?? NaN) * 100) / 100;
	return { ...out, thick: middle(thick), dark: middle(dark) };
}
function crossing(d: Decoded, upright: boolean): number[] {
	const long = upright ? d.width : d.height, across = upright ? d.height : d.width;
	return [[0, 1], [across >> 1, 1], [across - 1, -1]].map(([from, way]) => {
		for (let at = from!; Math.abs(at - from!) < 3; at += way!) {
			let lines = 0, dark = 0, on = false;
			for (let i = 0; i < long; i++) { const is = d.px[((upright ? at : i) * d.width + (upright ? i : at)) * d.channels]! < (PAGE + LINE) / 2; if (is) { dark++; if (!on) lines++; } on = is; }
			if (dark < long / 2) return lines;
		}
		return -1;
	});
}

describe("the paper's lines while a zoom runs", () => {
	for (const scale of SCALES) for (const paper of PAPERS)
		it(`${paper === "grid" ? "grid" : "lined"} paper, screen scale ${scale}: no line is missing at any zoom, and none is thicker than at rest`, async () => {
			const { page, errors } = await open(scale, paper), axes = paper === "grid" ? [false, true] : [false], NAME = ["flat", "upright"];
			try {
				const look = async (name: string): Promise<{ st: State; reads: Read[] }> => {
					const st = await call<State>(page, "state"), d = await shot(page, st, scale, name && `${scale}-${paper}-${name}`);
					return { st, reads: axes.map(u => read(d, u)) };
				};
				const say = (from: number, k: number, what: string, all: Read[][]) => axes.map((_, a) => {
					const pitch = ROW * k * scale * outerOf(scale), of = all.map(r => r[a]!), middle = (v: number[]) => [...v].sort((x, y) => x - y)[Math.floor(v.length / 2)]!;
					return { scale, paper, from, k, what, axis: NAME[a]!, missing: of.filter(r => r.gap > 1.5 * pitch - 1).length, of: of.length, lines: Math.min(...of.map(r => r.lines)), gap: Math.max(...of.map(r => r.gap)), pitch: Math.round(pitch * 100) / 100,
						thick: middle(of.map(r => r.thick)), thickest: Math.max(...of.map(r => r.thick)), dark: middle(of.map(r => r.dark)) };
				});
				const rows: ReturnType<typeof say> = [];
				for (const [from, stops] of ZOOMS) {
					await stand(page, from);
					await call(page, "begin", "pinch", 0.5, 1);
					let was = from;
					const had = rows.length;
					for (const k of stops) {
						await zoom(page, was, k);
						was = k;
						const all: Read[][] = [];
						for (let n = 0; n < PLACES; n++) {
							if (n) await call(page, "push", ...PUSH);
							const { st, reads } = await look(n === PLACES - 1 ? `${from * 100}-to-${k * 100}` : "");
							expect(Math.abs(st.k - k), `premise: the zoom stands at ${k}`).toBeLessThan(0.002);
							expect([st.live, BASE || st.form === "transform"], "premise: it is a zoom that runs, in its own form").toEqual([true, true]);
							all.push(reads);
						}
						rows.push(...say(from, k, "live", all));
					}
					await call(page, "lift"); await call(page, "rest");
					rows.push(...say(from, was, "rest", [(await look(`${from * 100}-rest-at-${was * 100}`)).reads]));
					// eslint-disable-next-line no-console
					for (const r of rows.slice(had)) console.log("LINES " + JSON.stringify(r));
				}
				expect(errors).toEqual([]);
				for (const r of rows) {
					const where = `${r.axis} lines, from ${r.from * 100} to ${r.k * 100} percent, ${r.what}`;
					expect.soft(r.missing, `${where}: places of ${r.of} with a line missing (${r.gap} clear device px where the lines stand ${r.pitch} apart)`).toBe(0);
					const halves = scale === 1.25 && r.axis === "upright" && r.what === "live" && (r.k === 0.75 || r.k === 0.25);
					expect.soft(r.thick, `${where}: device px thick`).toBeLessThanOrEqual(halves ? 1.52 : Math.ceil(Math.max(1, r.k * scale * outerOf(scale)) - 0.001) + 0.25);
				}
			} finally { await page.context().close(); }
		}, 300_000);

	it.runIf(SCALES.includes(BIG.scale))(`grid paper in a pane of ${BIG.width} by ${BIG.height}, screen scale ${BIG.scale}: every line is there while a zoom is held and moved, up to the pane's four edges`, async () => {
		const { page, errors } = await open(BIG.scale, "grid", true);
		try {
			await stand(page, BIG.from);
			const scrolled = await page.evaluate(async half => { const s = document.querySelector<HTMLElement>(".cm-scroller")!, was = s.scrollTop; s.scrollTop += half; await (window as any).wiggle.rest(); return s.scrollTop - was; }, ROW / 2);
			expect(Math.abs(scrolled - ROW / 2), `premise: the note is scrolled half a row, it went ${scrolled} px`).toBeLessThan(1);
			await call(page, "begin", "pinch", 0.3, 1);
			let was = BIG.from;
			for (const k of BIG.stops) {
				await zoom(page, was, k); was = k;
				const pitch = ROW * k * BIG.scale;
				for (let n = 0; n < PLACES; n++) {
					if (n) await call(page, "push", 1.7, 2.3);
					const st = await call<State>(page, "state"), d = await shot(page, st, BIG.scale, n % (PLACES - 1) ? "" : `big-${k * 100}-${n}`);
					expect([Math.abs(st.k - k) < 0.002, st.live, BASE || st.form === "transform"], "premise: a zoom that stands and runs, in its own form").toEqual([true, true, true]);
					expect([d.width, d.height], "premise: the pane's device px").toEqual([BIG.width * BIG.scale, BIG.height * BIG.scale]);
					const box = await page.evaluate(() => { const el = document.querySelector<HTMLElement>(".handwriting-paper-preview")!, c = getComputedStyle(el); return { width: c.width, height: c.height, repeat: c.backgroundRepeat }; });
					for (const [axis, upright] of [["flat", false], ["upright", true]] as const) {
						const r = read(d, upright), cross = crossing(d, upright), where = `${axis} lines at ${k * 100} percent, place ${n}`;
						// eslint-disable-next-line no-console
						console.log("BIG " + JSON.stringify({ k, n, axis, pitch, ...r, cross, box }));
						expect.soft(r.gap, `${where}: clear device px between two lines that stand ${pitch.toFixed(1)} apart, ${r.lines} lines`).toBeLessThanOrEqual(1.5 * pitch - 1);
						expect.soft(Math.max(...r.ends), `${where}: clear device px from the pane's edges to the first line and the last, ${r.ends.join(" and ")}`).toBeLessThanOrEqual(pitch + 0.5);
						expect.soft(Math.max(...cross) - Math.min(...cross), `${where}: lines in the px at the one edge, the middle and the other edge: ${cross.join(", ")}`).toBeLessThanOrEqual(1);
					}
				}
			}
			expect(errors).toEqual([]);
		} finally { await page.context().close(); }
	}, 300_000);

	it.runIf(SCALES.includes(2))("grid paper, screen scale 2, zooms in the form of rest as on an iPad: at 33 and 30 percent no line is missing, begun at 100 and at 50, nor thicker or thinner than after the lift", async () => {
		const { page, errors } = await open(2, "grid");
		try {
			await call(page, "oneForm");
			for (const from of [1, 0.5]) {
				await stand(page, from);
				await call(page, "begin", "pinch", 0.3, 1);
				let was = from, held: Read[] = [];
				for (const k of [0.33, 0.3]) {
					await zoom(page, was, k); was = k;
					for (let n = 0; n < PLACES; n++) {
						if (n) await call(page, "push", ...PUSH);
						const st = await call<State>(page, "state"), d = await shot(page, st, 2, n === PLACES - 1 ? `rest-form-${from * 100}-to-${k * 100}` : "");
						expect([Math.abs(st.k - k) < 0.002, st.live, st.form], "premise: a zoom that stands and runs, in the form of rest").toEqual([true, true, "zoom"]);
						held = [read(d, false), read(d, true)];
						for (const [a, axis] of (["flat", "upright"] as const).entries()) expect.soft(held[a]!.gap, `${axis} lines, from ${from * 100} to ${k * 100} percent, place ${n}: clear device px between two lines that stand ${(ROW * k * 2).toFixed(1)} apart, ${held[a]!.lines} lines`).toBeLessThanOrEqual(1.5 * ROW * k * 2 - 1);
					}
				}
				await call(page, "lift"); await call(page, "rest");
				const d = await shot(page, await call<State>(page, "state"), 2), rest = [read(d, false), read(d, true)];
				// eslint-disable-next-line no-console
				console.log("FORM OF REST " + JSON.stringify({ from, held, rest }));
				for (const [a, axis] of (["flat", "upright"] as const).entries()) expect.soft(Math.abs(held[a]!.thick - rest[a]!.thick), `${axis} lines at 30 percent, from ${from * 100}: ${held[a]!.thick} device px thick in the zoom, ${rest[a]!.thick} at rest`).toBeLessThanOrEqual(0.25);
			}
			expect(errors).toEqual([]);
		} finally { await page.context().close(); }
	}, 180_000);

	for (const scale of SCALES.filter(s => s === 1 || s === 2))
		it(`grid paper, screen scale ${scale}: after a zoom from 50 percent no line changes its thickness at the lift, at 90, 100 and 120 percent`, async () => {
			const { page, errors } = await open(scale, "grid");
			try {
				for (const k of [0.9, 1, 1.2]) {
					await stand(page, 0.5);
					await call(page, "begin", "pinch", k, 1); await zoom(page, 0.5, k);
					const look = async (name: string) => { const st = await call<State>(page, "state"), d = await shot(page, st, scale, `${scale}-lift-at-${k * 100}-${name}`); return { live: st.live, reads: [read(d, false), read(d, true)] }; };
					const live = await look("live");
					await call(page, "lift"); const soon = await look("soon");
					await call(page, "rest"); const rest = await look("rest");
					expect([live.live, rest.live], "premise: a zoom that runs, then rest").toEqual([true, false]);
					for (const [a, axis] of (["flat", "upright"] as const).entries()) {
						const [was, then, is] = [live, soon, rest].map(v => v.reads[a]!) as [Read, Read, Read];
						// eslint-disable-next-line no-console
						console.log("LIFT " + JSON.stringify({ scale, k, axis, live: was, soon: then, rest: is }));
						expect.soft(Math.abs(was.thick - is.thick), `${axis} lines at ${k * 100} percent: ${was.thick} device px thick in the zoom's last frame, ${is.thick} at rest`).toBeLessThanOrEqual(0.25);
						expect.soft(was.lines, `${axis} lines at ${k * 100} percent in the zoom's last frame, ${is.lines} at rest`).toBeGreaterThanOrEqual(is.lines - 1);
					}
				}
				expect(errors).toEqual([]);
			} finally { await page.context().close(); }
		}, 180_000);

	it("a push at a steady 50 percent writes the paper's place and nothing else", async () => {
		const { page, errors } = await open(1, "grid");
		try {
			await call(page, "begin", "pinch", 0.5, 1);
			await call(page, "to", 0.5);
			const watch = () => page.evaluate(() => {
				const el = document.querySelector<HTMLElement>(".handwriting-paper-preview")!, w = window as any;
				w.told = 0; w.image = el.style.backgroundImage; w.place = el.style.transform;
				new MutationObserver(r => { w.told += r.length; }).observe(el, { attributes: true, attributeFilter: ["style"] });
			});
			await watch();
			const seen: number[] = [];
			for (let i = 0; i < 6; i++) { await call(page, "push", 1.3, 2.7); seen.push(await page.evaluate(() => { const w = window as any, n = w.told as number; w.told = 0; return n; })); }
			const same = await page.evaluate(() => { const el = document.querySelector<HTMLElement>(".handwriting-paper-preview")!, w = window as any; return [el.style.backgroundImage === w.image, el.style.transform !== w.place]; });
			expect(errors).toEqual([]);
			expect(same, "the lines are what they were, and the paper moved").toEqual([true, true]);
			expect(Math.max(...seen), `writes on the paper a push: ${seen.join(", ")}`).toBe(1);
		} finally { await page.context().close(); }
	}, 120_000);
});

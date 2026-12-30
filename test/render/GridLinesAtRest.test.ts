import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build } from "esbuild";
import { chromium, type Browser, type Page } from "playwright";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import css from "../../styles.css?raw";
import { decodePng, type Decoded } from "./pngInk";
import type { Place, State } from "./gridLinesAtRestPage";

const here = (f: string): string => fileURLToPath(new URL(f, import.meta.url));
const ROW = 24, STRIP = 32, PAPER = 255, LINE = 0x77;
const PAGE_CSS = `html,body{margin:0;width:100%;height:100%;overflow:hidden;background:#fff!important}body{display:flex}
	.grid-host{position:relative;display:flex;flex:1;min-width:0;height:480px;overflow:hidden;margin-left:300px}.grid-host .cm-editor{flex:1 1;min-width:0;min-height:0;height:480px;background:#fff!important}
	.grid-host .cm-scroller{overflow:auto}.grid-host .cm-content{padding:8px 0!important}.grid-host .cm-line{padding:0;color:transparent!important}
	canvas,.handwriting-mobile-tools,.handwriting-note-viewport-controls{visibility:hidden!important}.cm-cursor,.cm-dropCursor{display:none!important}`;

declare const process: { env: Record<string, string | undefined> };
const PLANT = process.env.HW_GRID_PLANT ?? "", REST_Y = "foldIntoPitch(onPx(y, this.paperSnapResidual.y), pitch)";
if (PLANT && PLANT !== "restup") throw Error(`unknown HW_GRID_PLANT ${PLANT}`);

let script = "", planted = 0;
const browsers = new Map<number, Browser>();
beforeAll(async () => {
	script = (await build({ entryPoints: [here("./gridLinesAtRestPage.ts")], bundle: true, write: false, format: "iife", platform: "browser", logLevel: "error", alias: { obsidian: here("./iphoneObsidianStub.ts") },
		plugins: PLANT ? [{ name: "grid-plant", setup(builder) {
			builder.onLoad({ filter: /src[\\/]inline[\\/]InkOverlayPaperPinch\.ts$/ }, args => {
				const source = readFileSync(args.path, "utf8");
				planted += source.split(REST_Y).length - 1;
				return { loader: "ts", contents: source.replace(REST_Y, () => "foldIntoPitch(onPx(y, this.paperSnapResidual.y) - 1 / kd, pitch)") };
			});
		} }] : [] })).outputFiles[0]!.text;
	if (PLANT && planted !== 1) throw Error(`plant ${PLANT}: matched ${planted} times, want 1`);
}, 180_000);
afterAll(async () => { for (const b of browsers.values()) await b.close(); });

const call = <T = State>(p: Page, m: string, ...a: unknown[]): Promise<T> => p.evaluate(([m, a]) => (window as any).grid[m](...a), [m, a] as const) as Promise<T>;
async function note(scale: number, run: (p: Page) => Promise<void>): Promise<void> {
	let b = browsers.get(scale);
	if (!b) browsers.set(scale, b = await chromium.launch({ headless: true, args: [`--force-device-scale-factor=${scale}`, "--window-size=900,700"] }));
	const context = await b.newContext({ viewport: null }), page = await context.newPage(), errors: string[] = [];
	try {
		page.on("pageerror", e => errors.push(String(e.message).slice(0, 200)));
		await page.setContent('<!doctype html><body class="theme-light handwriting-paper-grid handwriting-page-guides-off" style="--background-modifier-border:#777777"></body>');
		await page.addStyleTag({ content: css + PAGE_CSS });
		await page.addScriptTag({ content: script });
		await call(page, "mount");
		await run(page);
		expect(errors).toEqual([]);
	} finally { await context.close(); }
}

function ends(d: Decoded, upright: boolean): number[] {
	const long = upright ? d.width : d.height, across = upright ? d.height : d.width;
	let fewest: number[] | null = null;
	for (let from = 0; from + STRIP <= across; from += STRIP) {
		const rows = Array.from({ length: long }, (_, at) => {
			let sum = 0;
			for (let i = from; i < from + STRIP; i++) { const p = ((upright ? i : at) * d.width + (upright ? at : i)) * d.channels; sum += (PAPER - d.px[p]!) / (PAPER - LINE); }
			return sum / STRIP;
		});
		const out = rows.flatMap((v, i) => (v > 0.5 && !(rows[i + 1]! > 0.5) ? [i + 1] : []));
		if (!fewest || out.length < fewest.length) fewest = out;
	}
	return fewest!;
}
type Look = { st: State; ends: number[][]; missing: number[]; off: number[] };
async function look(p: Page, scale: number): Promise<Look> {
	const st = await call(p, "state"), { x, y, w, h } = st.pane, d = decodePng(await p.screenshot({ clip: { x, y, width: w, height: h } })), pitch = ROW * st.k * scale;
	const found = [ends(d, true), ends(d, false)], missing = [0, 0], off = [0, 0];
	for (const [a, at] of [st.text.x * scale, st.text.y * scale].entries()) {
		const size = (a ? h : w) * scale;
		for (let want = ((at % pitch) + pitch) % pitch; want < size - 2; want += pitch) {
			if (want < 2) continue;
			const near = Math.min(...found[a]!.map(e => Math.abs(e - want)));
			if (near > 1.5) missing[a]!++; else off[a] = Math.max(off[a]!, near);
		}
	}
	return { st, ends: found, missing, off };
}
const part = (v: number, scale: number): number => ((v * scale) % 1 + 1) % 1;

async function onHalf(p: Page, scale: number): Promise<{ live: Look; rest: Look }> {
	const k = 1 / scale, other = scale === 1 ? 0.5 : 1, gain = 1 - k / other;
	let st = await call(p, "state");
	if (Math.abs(st.k - k) > 1e-6) { await call(p, "zoom", k, 0, 0); st = await call(p, "lift"); }
	for (let i = 0; i < 6; i++) {
		const by = (v: number, more: number) => ((0.5 - part(v, scale)) / scale - more) / gain;
		await call(p, "zoom", other, 0, 0); await call(p, "lift");
		await call(p, "zoom", k, by(st.pan.x, 8), by(st.pan.y, 0));
		const live = await look(p, scale);
		st = await call(p, "lift");
		if (Math.abs(part(st.pan.x, scale) - 0.5) < 1 / 200 && Math.abs(part(st.pan.y, scale) - 0.5) < 1 / 200) return { live, rest: await look(p, scale) };
	}
	throw new Error(`premise: the page never came to rest on a half px: pan ${st.pan.x}, ${st.pan.y}`);
}
const say = (what: string, l: Look): void => {
	// eslint-disable-next-line no-console
	console.info(`GRID ${what} | zoom ${l.st.k} | pan ${l.st.pan.x.toFixed(4)}, ${l.st.pan.y.toFixed(4)} | written ${l.st.written.join(", ")} | upright ${l.ends[0]!.length}, ${l.missing[0]} missing, ${l.off[0]!.toFixed(3)} off | flat ${l.ends[1]!.length}, ${l.missing[1]} missing, ${l.off[1]!.toFixed(3)} off`);
};
function whole(l: Look, scale: number, what: string): void {
	expect([l.st.live, l.st.busy, Math.abs(l.st.k * scale - 1) < 1e-6], "premise: at rest, a line is one px of the screen wide").toEqual([false, false, true]);
	expect.soft(l.missing, `${what}: upright and flat lines that are not there`).toEqual([0, 0]);
	expect.soft(Math.max(...l.off), `${what}: px of the screen from the text's own place`).toBeLessThanOrEqual(0.52);
}

describe("grid paper at rest where a line is one px of the screen wide", () => {
	for (const scale of [1, 2]) {
		const at = `screen scale ${scale}, ${100 / scale} percent`;
		it(`${at}: after a zoom that leaves the page on a half px every line is there, on the px the zoom's last frame showed it on`, async () => note(scale, async p => {
			const { live, rest } = await onHalf(p, scale);
			say(`${scale} live`, live); say(`${scale} rest`, rest);
			whole(rest, scale, "after the lift");
			const line = live.st.text, same = await call<Place | null>(p, "lineAt", line.line);
			expect(same, `premise: line ${line.line}, read in the zoom's last frame, is drawn at rest`).not.toBeNull();
			expect([live.st.live, Math.abs(line.x - same!.x) < 0.02, Math.abs(line.y - same!.y) < 0.02], `premise: the lift does not move the page, by line ${line.line}`).toEqual([true, true, true]);
			for (const [a, name] of ["upright", "flat"].entries()) {
				const was = live.ends[a]!, now = rest.ends[a]!, by = [...new Set(now.map((e, i) => e - was[i]!))];
				const tie = scale === 2 && name === "flat" && [live.off[a]!, rest.off[a]!].every(v => v > 0.48 && v <= 0.52);
				expect(now.length, `${name}: as many lines as in the zoom's last frame`).toBe(was.length);
				expect(by, `${name}: every line went the same way`).toHaveLength(1);
				expect(Math.abs(by[0]!), `${name}: px of the screen a line went from the zoom's last frame`).toBeLessThanOrEqual(tie ? 1 : 0);
			}
		}), 120_000);

		it(`${at}: the same after a change of the pane's width`, async () => note(scale, async p => {
			await onHalf(p, scale);
			for (const w of [563, 487]) { await call(p, "width", w); const l = await look(p, scale); say(`${scale} width ${w}`, l); whole(l, scale, `${w} px wide`); }
		}), 120_000);

		it(`${at}: the same after a sideways wheel, away and back to the left edge`, async () => note(scale, async p => {
			const { rest } = await onHalf(p, scale), { x, y } = rest.st.pane;
			await p.mouse.move(x + 200, y + 200);
			for (const dx of [37, -2000]) { await p.mouse.wheel(dx, 0); await call(p, "rest"); const l = await look(p, scale); say(`${scale} wheel ${dx}`, l); whole(l, scale, `a wheel by ${dx}`); }
		}), 120_000);
	}
});

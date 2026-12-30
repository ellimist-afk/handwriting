import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build } from "esbuild";
import { chromium, type Browser, type Page } from "playwright";
import { fileURLToPath } from "node:url";
import css from "../../styles.css?raw";

declare const process: { env: Record<string, string | undefined> };
const BASE = process.env.HW_ROOM_BASE === "1";
type Room = { spacer: number[]; ends: number[]; scroll: number[]; asked: number[][] };
type State = { k: number; form: string; live: boolean };
type Zoom = ["pinch" | "wheel", number[]];
type Setup = { canvas: boolean; left: number; outer: number; k: number; runs: Zoom[][]; note?: "end"; more?: number };
type Row = { zoom: string; room: Room };

const RUNS: Zoom[][] = [[["pinch", [0.5, 0.4]]], [["pinch", [0.3, 0.4]]], [["wheel", [0.5]], ["wheel", [0.4]]]];
const FAR: Zoom[][] = [[["pinch", [0.06, 0.05]]], [["pinch", [0.06]]]];
const SETUPS: Setup[] = [true, false].flatMap(canvas => [
	{ canvas, left: 300, outer: 1, k: 0.4, runs: [...RUNS, ...(canvas ? [Array.from({ length: 9 }, (): Zoom => ["pinch", [0.5, 0.4]])] : [])] },
	{ canvas, left: 0, outer: 1, k: 0.4, runs: RUNS },
	{ canvas, left: 300, outer: 0.8, k: 0.4, runs: RUNS },
	{ canvas, left: 300, outer: 1.25, k: 0.4, runs: RUNS, ...(canvas ? { more: 512 } : {}) },
	{ canvas, left: 300, outer: 1, k: 0.05, runs: FAR },
	{ canvas, left: 300, outer: 1, k: 0.4, runs: RUNS, note: "end" },
]);

let script = "", browser: Browser;
beforeAll(async () => {
	script = (await build({ entryPoints: [fileURLToPath(new URL("./zoomWigglePage.ts", import.meta.url))], bundle: true, write: false, format: "iife", platform: "browser", logLevel: "error",
		alias: { obsidian: fileURLToPath(new URL("./iphoneObsidianStub.ts", import.meta.url)) } })).outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
}, 180_000);
afterAll(async () => { await browser?.close(); });

const paneCss = (left: number, outer: number) => `html,body{margin:0;width:100%;height:100%;overflow:hidden;background:#fff!important}body{display:flex}
	.wiggle-host{position:relative;display:flex;flex:1;min-width:0;min-height:0;height:480px;overflow:hidden;margin-left:${left}px${outer === 1 ? "" : `;transform:scale(${outer});transform-origin:0 0`}}
	.wiggle-host .cm-editor{display:flex;flex:1;min-width:0;min-height:0;height:480px;background:#fff!important}
	.wiggle-host .cm-scroller{flex:1;min-height:0;overflow:auto}.wiggle-host .cm-content{padding:8px 0!important}.wiggle-host .cm-line{padding:0}
	.markdown-source-view.mod-cm6{height:100%;display:flex;flex-direction:column}.markdown-source-view.mod-cm6 .cm-editor{flex:1 1;min-height:0}.wiggle-host.markdown-source-view{height:480px}
	.markdown-source-view.mod-cm6 .cm-sizer{display:flex;flex-direction:column;align-items:stretch;width:100%;min-height:100%}
	.markdown-source-view.mod-cm6 .cm-contentContainer{flex:1 1 auto;display:flex;align-items:stretch;overflow-x:visible}
	.markdown-source-view.mod-cm6 .cm-content{flex-basis:unset!important;width:0;min-height:unset}`;
const call = <T>(p: Page, m: string, ...a: unknown[]): Promise<T> => p.evaluate(([m, a]) => (window as any).wiggle[m](...a), [m, a] as const) as Promise<T>;

async function rooms(s: Setup, zooms: Zoom[], own: boolean): Promise<{ rows: Row[]; forms: string[]; errors: string[] }> {
	const page = await browser.newPage({ viewport: { width: 900, height: 700 }, deviceScaleFactor: 1 }), errors: string[] = [], rows: Row[] = [], forms = new Set<string>();
	page.on("pageerror", e => errors.push(String(e.message).slice(0, 200)));
	try {
		await page.setContent(`<!doctype html><body class="theme-light" style="margin:0"></body>`);
		await page.addStyleTag({ content: css + paneCss(s.left, s.outer) });
		await page.addScriptTag({ content: script });
		const made = await call<{ canvas: boolean }>(page, "mount", !s.canvas, s.note ?? "plain");
		expect(made.canvas, "premise: Infinite canvas as asked").toBe(s.canvas);
		if (!own) await call(page, "oneForm");
		await call(page, "stand", s.k);
		rows.push({ zoom: "before the first", room: await call<Room>(page, "room") });
		for (const [i, [by, to]] of zooms.entries()) {
			let was = (await call<State>(page, "state")).k;
			await call(page, "begin", by, to[0], 3);
			if (by === "wheel") for (let i = 1; i <= 3; i++) forms.add((await call<State>(page, "step", i)).form);
			else for (const k of to) { for (let i = 1; i <= 3; i++) forms.add((await call<State>(page, "to", was * (k / was) ** (i / 3))).form); was = k; }
			await call(page, "lift"); await call(page, "rest");
			const st = await call<State>(page, "state");
			expect([Math.abs(st.k - to.at(-1)!) < 0.01, st.live], `premise: the zoom came to rest at ${to.at(-1)}, it stands at ${st.k}`).toEqual([true, false]);
			rows.push({ zoom: `${i + 1}, ${by} to ${to.map(k => k * 100).join(" and ")} percent`, room: await call<Room>(page, "room") });
		}
	} finally { await page.close(); }
	return { rows, forms: [...forms], errors };
}

describe("the room of a note after a zoom", () => {
	for (const s of SETUPS) it(`is the same whether the zoom ran in its own form or in the form of rest: Infinite canvas ${s.canvas ? "on" : "off"}, at ${s.k * 100} percent, the pane ${s.left} px from the left, an outer scale of ${s.outer}${s.note ? ", a note that ends in the pane" : ""}`, async () => {
		for (const zooms of s.runs) {
			const [own, rest] = await Promise.all([rooms(s, zooms, true), rooms(s, zooms, false)]);
			// eslint-disable-next-line no-console
			for (const [form, all] of [["own", own], ["rest", rest]] as const) for (const r of all.rows) console.log("ROOM " + JSON.stringify({ canvas: s.canvas, left: s.left, outer: s.outer, k: s.k, note: s.note ?? "plain", form, zoom: r.zoom, ...r.room }));
			expect([own.errors, rest.errors]).toEqual([[], []]);
			expect([own.forms, rest.forms], "premise: the forms the zooms ran in").toEqual([[BASE ? "zoom" : "transform"], ["zoom"]]);
			for (const [i, { zoom, room }] of own.rows.entries()) {
				const as = rest.rows[i]!.room, before = own.rows[i - 1]?.room;
				const want = as.ends.map((end, axis) => (!BASE && before && as.asked.length && as.asked.every(a => Math.abs(a[axis]!) * s.k * s.outer < 1 / 64) ? before.ends[axis]! : end));
				const says = `zoom ${zoom}: how far the pane scrolls across and down, note px, in the form of rest ${as.ends.join(" and ")}`;
				if (s.more && !BASE) {
					expect.soft(room.ends[0], says).toBeGreaterThanOrEqual(want[0]!);
					expect.soft(room.ends[0], says).toBeLessThanOrEqual(want[0]! + s.more);
					expect.soft(room.ends[1], says).toBe(want[1]);
				} else expect.soft(room.ends, says).toEqual(want);
				expect.soft(Math.abs(room.scroll[0]! - as.scroll[0]!) * s.k * s.outer, `zoom ${zoom}: the pane stands at ${room.scroll[0]} across, after one in the form of rest at ${as.scroll[0]}; px on the screen between them`).toBeLessThanOrEqual(s.more ? 0.5 : 1 / 64);
			}
		}
	}, 240_000);
});

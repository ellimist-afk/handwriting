import { beforeAll, afterAll, it, expect } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { readFileSync, writeFileSync } from "node:fs";
import { chromium, type Browser } from "playwright";
import css from "../../styles.css?raw";
import { bandCovers, bandMargin } from "../../src/inline/ScrollBand";

declare const process: { env: Record<string, string | undefined> };
const DPR = Number(process.env.HW_BLC_DPR ?? "2");
let browser: Browser, script: string;
const evidence: unknown[] = [];

beforeAll(async () => {
	const plants: [string, string, string, string][] = [];
	if (process.env.HW_BANDLIFT_PLANT_NEVER_CLEARED) plants.push(["never-cleared", "InkOverlayBand", "this.bandGrowthMayWait = false;", ""]);
	const applied = new Set<string>();
	const b = await build({ entryPoints: [fileURLToPath(new URL("./bandLiftClearPage.ts", import.meta.url))], bundle: true, write: false, format: "iife", platform: "browser", target: "es2022",
		alias: { obsidian: fileURLToPath(new URL("./iphoneObsidianStub.ts", import.meta.url)) },
		plugins: plants.length ? [{ name: "band-lift-plants", setup(builder) {
			builder.onLoad({ filter: /src[\\/]inline[\\/]InkOverlayBand\.ts$/ }, args => {
				let text = readFileSync(args.path, "utf8");
				for (const [name, , from, to] of plants) {
					if (text.split(from).length !== 2) throw new Error(`plant ${name}: anchor not found exactly once`);
					text = text.replace(from, to);
					applied.add(name);
				}
				return { contents: text, loader: "ts" };
			});
		} }] : [] });
	for (const [name] of plants) if (!applied.has(name)) throw new Error(`plant ${name} requested but never applied`);
	// eslint-disable-next-line no-console
	if (plants.length) console.log(`BAND LIFT PLANTS ${plants.map(p => p[0]).join(",")}`);
	script = b.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true, args: [`--force-device-scale-factor=${DPR}`, "--window-size=1000,900"] });
}, 180_000);

afterAll(async () => {
	await browser?.close();
	if (process.env.HW_BANDLIFT_EVIDENCE) writeFileSync(process.env.HW_BANDLIFT_EVIDENCE, JSON.stringify(evidence, null, 1));
});

type Band = { left: number; top: number; width: number; height: number };
type Snap = { label: string; scrollLeft: number; scrollWidth: number; clientWidth: number; clientHeight: number; scale: number; band: Band | null; strokes: number; frontierX: number; dpr: number; mark: boolean | null };

async function walk(): Promise<Snap[]> {
	const page = await (await browser.newContext({ viewport: null })).newPage();
	try {
		const errors: string[] = [];
		page.on("pageerror", e => errors.push(e.message));
		await page.setContent("<!doctype html><html><body></body></html>");
		await page.addStyleTag({ content: css });
		await page.addScriptTag({ content: script });
		const r = await page.evaluate(() => (window as any).bandLiftClear());
		evidence.push(r);
		expect(errors, "page errors").toEqual([]);
		expect(r.events, "premise: the pen grabbed the selection").toEqual(["grabbed true"]);
		return r.snaps;
	} finally {
		await page.close();
	}
}

const at = (snaps: Snap[], label: string) => { const s = snaps.find(k => k.label === label); if (!s) throw Error(`no snap "${label}"`); return s; };
const show = (s: unknown) => JSON.stringify(s);
const view = (s: Snap) => ({ scrollLeft: s.scrollLeft, scrollTop: 0, clientWidth: s.clientWidth, clientHeight: s.clientHeight, scrollWidth: s.scrollWidth, scrollHeight: s.clientHeight, scale: s.scale });

it("a lift's wait is spent once: a lasso lift adds no room, and a later widening with no lift takes the margin at once", async () => {
	const snaps = await walk();
	// eslint-disable-next-line no-console
	console.log("BAND-LIFT " + show(snaps));
	const mounted = at(snaps, "mounted"), lifted = at(snaps, "lifted"), emptied = at(snaps, "emptied"), grown = at(snaps, "grown");
	expect(mounted.dpr, `premise: the forced device ratio, read back ${show(mounted)}`).toBe(DPR);
	expect(mounted.scrollWidth, `premise: the note fits the pane before the lift ${show(mounted)}`).toBe(mounted.clientWidth);
	expect(mounted.band?.width, `premise: no sideways margin on the band ${show(mounted)}`).toBe(mounted.clientWidth);
	expect(mounted.strokes, `premise: the three strokes are in ${show(mounted)}`).toBe(3);
	const margin = bandMargin(lifted.clientHeight, lifted.scale);
	expect(lifted.scrollWidth, `the lift adds no room with Infinite Canvas off ${show(lifted)}`).toBe(lifted.clientWidth);
	expect(emptied.strokes, `premise: the strokes are deleted ${show(emptied)}`).toBe(0);
	expect(emptied.scrollWidth, `premise: the range is back to the pane ${show(emptied)}`).toBe(emptied.clientWidth);
	expect(emptied.band?.width, `premise: the band lost the margin ${show(emptied)}`).toBe(emptied.clientWidth);
	expect(grown.strokes, `premise: the late stroke is in ${show(grown)}`).toBe(1);
	expect(grown.scrollWidth, `premise: the late stroke widened the range past the pane ${show(grown)}`).toBeGreaterThan(grown.clientWidth);
	expect(grown.band?.width, `the second widening has no lift: the band takes the margin at once ${show(grown)}`).toBe(grown.clientWidth + 2 * margin);
	expect(bandCovers(grown.band!, view(grown)), `and covers the pane ${show(grown)}`).toBe(true);
});

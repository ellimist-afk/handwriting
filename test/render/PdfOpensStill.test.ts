import { afterAll, beforeAll, expect, it } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import { hostFixture, launch, stylesCss } from "./harness";
import type { Cause, Opening, Row } from "./pdfOpensStillPage";

let hidden: Browser, bars: Browser, script: string;
beforeAll(async () => {
	const path = (p: string) => fileURLToPath(new URL(p, import.meta.url));
	const result = await build({
		entryPoints: [path("./pdfOpensStillPage.ts")], bundle: true, write: false, format: "iife",
		platform: "browser", target: "es2022", keepNames: true, alias: { obsidian: path("../obsidian-stub.ts") },
	});
	script = result.outputFiles[0]!.text;
	hidden = await launch();
	bars = await chromium.launch({ headless: true, ignoreDefaultArgs: ["--hide-scrollbars"] });
});
afterAll(async () => { await hidden?.close(); await bars?.close(); });

async function run(test: (p: Page) => Promise<void>, browser: Browser, scaled = false) {
	const ctx = await browser.newContext({ viewport: scaled ? null : { width: 1500, height: 720 } });
	try {
		const p = await ctx.newPage(), errors: string[] = [];
		p.on("pageerror", err => errors.push(err.message));
		await p.setContent("<!doctype html><html><body style='margin:0'></body></html>");
		await p.addStyleTag({ content: hostFixture("obsidian-1.16.2-pdf-view-rules.css") });
		await p.addStyleTag({ content: stylesCss() });
		await p.addScriptTag({ content: script });
		await test(p);
		expect(errors).toEqual([]);
	} finally {
		await ctx.close();
	}
}

const LETTER = [612, 792] as const, SLIDE = [960, 540] as const;
const letter = [LETTER, LETTER, LETTER];
const first = [SLIDE, LETTER, LETTER, LETTER], second = [LETTER, SLIDE, LETTER, LETTER];
const cases: [string, Omit<Opening, "ours">, (readonly [number, number])?][] = [
	["page-width in a pane narrower than the page at 100%", { pane: 700, pages: letter }, [16, 668]],
	["page-width in a wide pane", { pane: 1250, pages: letter }, [13, 1224]],
	["page-width after another PDF in the same tab", { pane: 700, pages: letter, after: true }, [16, 668]],
	["page-width when the pages stand at 100% for three frames first", { pane: 700, pages: letter, early: 3 }, [16, 668]],
	["pages of different widths, where the app scrolls the first page to the edge", { pane: 700, pages: [LETTER, [900, 612], LETTER, [420, 595]] }, [0, 668]],
	["a page narrower than the pane", { pane: 700, pages: [[298, 420], [298, 420]] }, [12.5, 675]],
	["a kept fit to the whole page", { pane: 700, pages: letter, zoom: "page-height" }],
	["a kept zoom wider than the pane, inside page 2", { pane: 700, pages: letter, zoom: 1.5, at: [2, 90, 200] }],
	["a kept zoom narrower than the pane", { pane: 700, pages: letter, zoom: 0.5, at: [1, 0, 0] }],
	["the page panel open, narrow pane", { pane: 700, pages: letter, panel: true }, [157, 526]],
	["the page panel open, wide pane", { pane: 1250, pages: letter, panel: true }, [154, 1082]],
	["the page panel open, after another PDF", { pane: 700, pages: letter, panel: true, after: true }, [157.5, 525]],
	["the page panel open, pages of different widths", { pane: 1000, pages: [LETTER, [900, 612], LETTER, [420, 595]], panel: true }],
	["a click on the page of the PDF that goes away", { pane: 700, pages: letter, after: true, click: "old", zoom: "page-height" }],
	["a click on the page before it is drawn", { pane: 700, pages: letter, click: "early" }, [16, 668]],
	["the pane made narrower in one step, ten frames after a click", { pane: 1250, pages: letter, click: "rest", resize: [[0, 700]] }, [16, 668]],
	["the pane dragged narrower and wider again", { pane: 1000, pages: letter, resize: [[0, 940], [2, 880], [4, 820], [6, 900], [8, 980]] }],
	["the pane made wider at a kept zoom", { pane: 700, pages: letter, zoom: 0.9, resize: [[0, 760], [2, 900]] }],
	["a wide first page", { pane: 1000, pages: first }],
	["a wide first page, opened again further down", { pane: 1000, pages: first, at: [2, 0, 150] }],
	["the page panel open, a wide first page, opened again further down", { pane: 1000, pages: first, at: [2, 0, 150], panel: true }],
	["the page panel open, a wide second page", { pane: 1000, pages: second, panel: true }],
	["the page panel open, a wide second page, opened again further down", { pane: 1000, pages: second, at: [1, 0, 170], panel: true }],
	["the page panel opened by its button", { pane: 1000, pages: letter, click: "panel" }],
	["the page panel opened by its button beside a wide second page", { pane: 1000, pages: second, click: "panel" }],
	["a click before the page is drawn at a kept zoom", { pane: 700, pages: letter, zoom: 1.5, at: [2, 90, 200], click: "early" }],
];

const most = (rows: number[]) => Math.max(0, ...rows.map(Math.abs));
const words = (r: Row) => `${r.page?.map(n => +n.toFixed(2)).join(",")} moved ${r.moved} pad ${r.pad || "-"} bars ${r.bars}`;

async function still(p: Page, opts: Omit<Opening, "ours">, want?: readonly [number, number]) {
	const [plain, ours] = [await p.evaluate(o => window.opening.open(o), { ...opts, ours: false }),
		await p.evaluate(o => window.opening.open(o), { ...opts, ours: true })];
	expect(ours).toHaveLength(plain.length);
	const off = [0, 1, 2].map(k => ours.map((r, i) => (r.page?.[k] ?? 0) - (plain[i]!.page?.[k] ?? 0)));
	const worst = ours.findIndex((_, i) => Math.abs(off[0]![i]!) === most(off[0]!));
	const eased = ours.filter(r => r.runs || r.moved !== "none").length;
	const last = plain.at(-1)!, inked = ours.filter(r => r.ink);
	console.info(JSON.stringify({ off: off.map(most), eased, inked: inked.length, ink: most(inked.flatMap(r => [...r.ink!])), rest: last.page, scale: last.scale }));
	const adrift = ours.findIndex(r => r.ink && most([...r.ink]) > 1);
	if (adrift >= 0) console.info("ink off its place", ours.slice(adrift - 1, adrift + 4).map((r, i) => `frame ${adrift - 1 + i} ${words(r)} ink ${r.ink?.map(n => n.toFixed(2))} scale ${r.scale.toFixed(3)}`).join("\n"));
	if (most(off.flat()) > 0.5) console.info("off at rest", off.map(rows => +rows.at(-1)!.toFixed(2)));
	if (most(off[0]!) > 0.5) console.info(ours.slice(Math.max(0, worst - 1), worst + 4).map((r, i) => `frame ${Math.max(0, worst - 1) + i} plain ${words(plain[Math.max(0, worst - 1) + i]!)} | ours ${words(r)}`).join("\n"));
	expect(plain.every(r => !r.runs && !r.others && r.moved === "none")).toBe(true);
	if (want) {
		expect.soft(Math.abs(last.page![0] - want[0]), "the model's rest").toBeLessThanOrEqual(0.5);
		expect.soft(Math.abs(last.page![2] - want[1]), "the model's width").toBeLessThanOrEqual(1);
	}
	expect(ours.map(r => !!r.page)).toEqual(plain.map(r => !!r.page));
	expect.soft(ours.find(r => r.page)!.pad, "our room in the page's first picture").toBe("");
	expect.soft(eased, "frames with an animation of ours on the pages").toBe(0);
	expect.soft(ours.filter(r => r.others).length, "frames with another animation on the scroller").toBe(0);
	expect.soft(most(off[0]!), "sideways, px").toBeLessThanOrEqual(0.5);
	expect.soft(most(off[1]!), "up and down, px").toBeLessThanOrEqual(0.5);
	expect.soft(most(off[2]!), "width, px").toBeLessThanOrEqual(0.5);
	expect.soft(most(inked.flatMap(r => [...r.ink!])), "ink off its place on the page, px").toBeLessThanOrEqual(1);
	if (!opts.at || opts.at[0] === 1) expect(ours.at(-1)!.ink).not.toBeNull();
}

for (const [name, opts, want] of cases) {
	it(`opens still: ${name}`, () => run(p => still(p, opts, want), hidden));
}

for (const [name, opts] of cases.filter((_, i) => [0, 1, 2, 4, 9, 10, 15, 16].includes(i) || i > 17)) {
	it(`opens still beside scrollbars: ${name}`, () => run(p => still(p, opts), bars));
}
for (const scaling of [1.25, 1.5]) {
	it(`opens still at ${scaling * 100}% display scaling, the page panel open`, async () => {
		const browser = await chromium.launch({ headless: true, ignoreDefaultArgs: ["--hide-scrollbars"],
			args: [`--force-device-scale-factor=${scaling}`, "--window-size=1500,900"] });
		try {
			await run(async p => {
				expect(await p.evaluate(() => devicePixelRatio)).toBe(scaling);
				for (const pane of [700, 1250]) await still(p, { pane, pages: letter, panel: true });
			}, browser, true);
		} finally {
			await browser.close();
		}
	});
}

it("a PDF view closed while the room still waits keeps the app's own styles", () => run(async p => {
	expect(await p.evaluate(() => window.opening.leave())).toEqual(["", ""]);
}, hidden));

for (const [name, grow, over] of [["a quick pinch", 2, 70], ["a slow pinch", 1.6, 600], ["two fingers that only rest", 1, 1]] as const) {
	it(`the room waits for the lift: ${name}`, () => run(async p => {
		const { before, down, up } = await p.evaluate(([g, o]) => window.opening.fingers(g, o), [grow, over] as const);
		const held = down.at(-1)!, last = up.at(-1)!, off = (rows: typeof up) => most(rows.flatMap(r => [...r.off]));
		console.info(name, JSON.stringify({ frames: down.length, wide: held.wide, down: off(down), lift: most([...up[0]!.off]), up: off(up), pad: last.pad, scale: last.scale }));
		expect(before, "the room still waits when they land").toBe("");
		expect(Math.abs(held.wide / grow - 1), "the page grows with the fingers").toBeLessThanOrEqual(0.03);
		expect.soft(down.filter(r => r.pad).length, "frames with the room under the fingers").toBe(0);
		expect.soft(off(down), "under the fingers, px").toBeLessThanOrEqual(0.5);
		expect.soft(off(up), "after the lift, px").toBeLessThanOrEqual(2);
		expect.soft(Math.abs(last.scale / (1.25 * grow) - 1), "the zoom they asked for").toBeLessThanOrEqual(0.03);
		expect(last.pad, "the room at rest").not.toBe("");
	}, hidden));
}

it("the ring of a pen held still in the air stays at its tip when the room comes", () => run(async p => {
	const { before, after } = await p.evaluate(() => window.opening.hover());
	console.info("ring", JSON.stringify({ before, after: after[0] }));
	expect(before.pad).toBe("");
	for (const { ring } of [before, ...after]) {
		expect(ring, "the ring is shown").not.toBeNull();
		expect(most([...ring!]), "the ring off the tip, px").toBeLessThanOrEqual(1);
	}
	expect(after.every(r => r.pad !== "")).toBe(true);
}, hidden));

const eases: [string, Cause, boolean][] = [
	["a zoom button in the PDF's own bar settles", "bar", true],
	["a zoom key with the focus in the PDF settles", "key", true],
	["two fingers on the page settle", "pinch", true],
	["one finger that moves the page does not count", "finger", false],
	["a command lands at rest", "command", false],
	["a click six frames before the zoom does not count", "late", false],
	["a click outside the PDF does not count", "list", false],
	["a click that makes the pane wider lands at rest", "pane", false],
];
for (const [name, cause, settles] of eases) {
	it(`closing the room beside the page: ${name}`, () => run(async p => {
		const { before, rows } = await p.evaluate(c => window.opening.fitBy(c), cause);
		const rest = rows.at(-1)!;
		console.info(cause, words(before), "->", words(rows[0]!), "->", words(rest), "eased", rows.filter(r => r.runs).length);
		expect(before.pad).not.toBe("");
		expect(rest).toMatchObject({ pad: "", moved: "none", runs: 0 });
		if (settles) {
			expect(rows[0]!.page![0] - rest.page![0]).toBeGreaterThan(10);
			expect(rows.filter(r => r.runs).length).toBeGreaterThan(1);
			const left = rows.map(r => Math.abs(r.page![0] - rest.page![0]));
			expect(most(left.slice(1).map((d, i) => Math.max(0, d - left[i]!)))).toBeLessThanOrEqual(0.5);
		} else {
			expect(rows.filter(r => r.runs || r.moved !== "none")).toEqual([]);
			expect(most(rows.map(r => r.page![0] - rest.page![0]))).toBeLessThanOrEqual(0.5);
		}
	}, hidden));
}

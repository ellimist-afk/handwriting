import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import type { Page } from "playwright";
import { BOX_SIZING_RESET, INJECTED, launch, stylesCss, type Browser } from "./harness";
import type { ColumnBuild, ColumnProbe, Edge, Rect } from "./stripColumnPage";

const PX = 0.5;
const INSET = 8;
const WIDTH = 1000;
const TALL = 900;
declare const process: { env: Record<string, string | undefined> };
const SHOTS = process.env.HW_TIP_SHOTS ?? "";
const LONGEST = "Keyboard mode (pen input off)";

let browser: Browser;
let script: string;
const open: Page[] = [];

beforeAll(async () => {
	const out = await build({
		entryPoints: [fileURLToPath(new URL("./stripColumnPage.ts", import.meta.url))],
		bundle: true,
		write: false,
		format: "iife",
		platform: "browser",
		target: "es2022",
		alias: { obsidian: fileURLToPath(new URL("../obsidian-stub.ts", import.meta.url)) },
	});
	script = out.outputFiles[0]!.text;
	browser = await launch();
}, 180_000);

afterEach(async () => {
	for (const page of open.splice(0)) await page.close();
});

afterAll(async () => {
	await browser?.close();
});

async function page(): Promise<{ page: Page; errors: string[] }> {
	const p = await browser.newPage({ viewport: { width: WIDTH + 60, height: TALL + 60 } });
	open.push(p);
	const errors: string[] = [];
	p.on("pageerror", (e) => errors.push(e.message));
	const vars = Object.entries({ ...INJECTED.loadBearing, ...INJECTED.cosmetic })
		.map(([k, v]) => `${k}: ${v};`)
		.join("\n\t");
	await p.setContent("<!doctype html><meta charset=utf-8><title>edge column</title>");
	await p.addStyleTag({
		content: [BOX_SIZING_RESET, `:root {\n\t${vars}\n}`, "body { margin: 0; font-size: 16px; font-family: Arial, sans-serif; }"].join("\n"),
	});
	await p.addStyleTag({ content: stylesCss() });
	await p.addScriptTag({ content: script });
	return { page: p, errors };
}

async function column(p: Page, opts: ColumnBuild): Promise<ColumnProbe> {
	await p.evaluate((o) => window.__col.build(o), opts);
	return p.evaluate(() => window.__col.measure());
}

const inside = (inner: Rect, outer: Rect): boolean =>
	inner.left >= outer.left - PX &&
	inner.right <= outer.right + PX &&
	inner.top >= outer.top - PX &&
	inner.bottom <= outer.bottom + PX;

const acrossX = (a: Rect, b: Rect): boolean => a.left < b.right && b.left < a.right;
const meets = (a: Rect, b: Rect): boolean => acrossX(a, b) && a.top < b.bottom && b.top < a.bottom;

function columnsOf(probe: ColumnProbe): { x: number; labels: string[] }[] {
	const by = new Map<number, string[]>();
	for (const item of probe.items) {
		const x = Math.round((item.rect.left + item.rect.right) / 2);
		const near = [...by.keys()].find((k) => Math.abs(k - x) <= 2);
		const key = near ?? x;
		by.set(key, [...(by.get(key) ?? []), item.label]);
	}
	return [...by.entries()].sort((a, b) => a[0] - b[0]).map(([x, labels]) => ({ x, labels }));
}

const gaps = (probe: ColumnProbe): { above: number; below: number } => ({
	above: probe.strip.top - probe.pane.top,
	below: probe.pane.bottom - probe.strip.bottom,
});

const unmoved = (probe: ColumnProbe): boolean => probe.transform === "none" || probe.transform === "";

function keepsBelow(probe: ColumnProbe, obstacle: Rect, at: string): void {
	expect(meets(probe.strip, obstacle), `the column meets it ${at}`).toBe(false);
	expect(probe.strip.top, at).toBeGreaterThanOrEqual(obstacle.bottom - PX);
	if (!unmoved(probe)) {
		const off = Math.abs(probe.strip.top - (obstacle.bottom + INSET));
		expect(off, `moved: gap ${at}, top ${probe.strip.top}, obstacle bottom ${obstacle.bottom}`).toBeLessThanOrEqual(PX);
	}
}

const SWEEP = Array.from({ length: 34 }, (_, i) => TALL - i * 20);

describe("the note: the overlay's zoom bar and the strip in one chrome host", () => {
	it("left edge: one column, centred top to bottom, on the screen edge, nothing moved", async () => {
		const { page: p, errors } = await page();
		const probe = await column(p, { kind: "note", corner: "left-edge", width: WIDTH, height: TALL });
		expect(probe.classes.column).toBe(true);
		expect(probe.classes.wrapped).toBe(false);
		expect(probe.classes.moreNeeded).toBe(false);
		expect(columnsOf(probe), "one column of controls").toHaveLength(1);
		expect(probe.strip.left - probe.pane.left).toBeCloseTo(INSET, 0);
		const { above, below } = gaps(probe);
		expect(Math.abs(above - below), `above ${above} below ${below}`).toBeLessThanOrEqual(1);
		expect(unmoved(probe)).toBe(true);
		expect(errors).toEqual([]);
	}, 120_000);

	it("right edge with the bar hidden: centred, on the screen edge, nothing moved", async () => {
		const { page: p, errors } = await page();
		const probe = await column(p, { kind: "note", corner: "right-edge", width: WIDTH, height: TALL, zoomBar: "hide" });
		expect(probe.zoomBar, "the bar is display: none").toBeNull();
		expect(columnsOf(probe)).toHaveLength(1);
		expect(probe.pane.right - probe.strip.right).toBeCloseTo(INSET, 0);
		const { above, below } = gaps(probe);
		expect(Math.abs(above - below), `above ${above} below ${below}`).toBeLessThanOrEqual(1);
		expect(unmoved(probe)).toBe(true);
		expect(errors).toEqual([]);
	}, 120_000);

	it("right edge with the bar shown: at every height the column is below the bar's bottom and inside the pane", async () => {
		const { page: p, errors } = await page();
		let dodged = 0;
		for (const height of SWEEP) {
			const probe = await column(p, { kind: "note", corner: "right-edge", width: WIDTH, height, zoomBar: "show" });
			const at = `at leaf height ${height}`;
			expect(probe.zoomBar, `the overlay's bar is on screen ${at}`).not.toBeNull();
			expect(acrossX(probe.strip, probe.zoomBar!), `the bar stands across the column ${at}`).toBe(true);
			keepsBelow(probe, probe.zoomBar!, at);
			expect(probe.strip.bottom, `${at} ${JSON.stringify(probe)}`).toBeLessThanOrEqual(probe.pane.bottom - INSET + PX);
			if (meets(probe.undodged, probe.zoomBar!)) dodged += 1;
		}
		expect(dodged, "heights where the unmoved column would meet the bar").toBeGreaterThan(0);
		expect(errors).toEqual([]);
	}, 180_000);

	it("right edge: the column follows the bar as it hides and shows again", async () => {
		const { page: p, errors } = await page();
		let height = 0;
		let found: ColumnProbe | null = null;
		for (const h of SWEEP) {
			height = h;
			found = await column(p, { kind: "note", corner: "right-edge", width: WIDTH, height, zoomBar: "show" });
			if (meets(found.undodged, found.zoomBar!)) break;
		}
		const shown = found!;
		expect(meets(shown.undodged, shown.zoomBar!), `a height where the bar is in the way (${height})`).toBe(true);
		keepsBelow(shown, shown.zoomBar!, `at leaf height ${height}`);

		const hidden = await p.evaluate(() => window.__col.setZoomBar("hide"));
		expect(hidden.zoomBar).toBeNull();
		expect(unmoved(hidden), "nothing to keep below once the bar is gone").toBe(true);
		const { above, below } = gaps(hidden);
		expect(Math.abs(above - below), `above ${above} below ${below}`).toBeLessThanOrEqual(1);

		const back = await p.evaluate(() => window.__col.setZoomBar("show"));
		expect(back.zoomBar).not.toBeNull();
		expect(back.strip.top).toBeCloseTo(shown.strip.top, 0);
		expect(back.strip.bottom).toBeLessThanOrEqual(back.pane.bottom - INSET + PX);
		expect(errors).toEqual([]);
	}, 180_000);
});

describe("a short pane: two columns before any fold, the first on the screen edge", () => {
	for (const corner of ["left-edge", "right-edge"] as const satisfies readonly Edge[]) {
		it(`${corner}: one column, then two, then two with More, in that order as the pane shortens`, async () => {
			const { page: p, errors } = await page();
			const states: string[] = [];
			for (const height of SWEEP) {
				const probe = await column(p, { kind: "note", corner, width: WIDTH, height, zoomBar: "hide" });
				const at = `at leaf height ${height}`;
				const cols = columnsOf(probe);
				const state = !probe.classes.wrapped ? "one" : probe.classes.moreNeeded ? "more" : "two";
				if (states[states.length - 1] !== state) states.push(state);
				expect(cols.length, `${state} ${at}`).toBe(state === "one" ? 1 : 2);
				expect(inside(probe.strip, probe.pane), `the column inside the pane ${at}`).toBe(true);
				if (probe.classes.moreNeeded) expect(probe.classes.wrapped, at).toBe(true);
				if (cols.length === 2) {
					const first = probe.items[0]!;
					const firstX = Math.round((first.rect.left + first.rect.right) / 2);
					const edgeCol = corner === "left-edge" ? cols[0]! : cols[cols.length - 1]!;
					expect(Math.abs(firstX - edgeCol.x), `${first.label} on the screen edge ${at}`).toBeLessThanOrEqual(2);
					const edgeGap = corner === "left-edge" ? probe.strip.left - probe.pane.left : probe.pane.right - probe.strip.right;
					expect(edgeGap, at).toBeCloseTo(INSET, 0);
				}
			}
			expect(states, "every state reached, in order").toEqual(["one", "two", "more"]);
			expect(errors).toEqual([]);
		}, 180_000);
	}

	for (const corner of ["left-edge", "right-edge"] as const satisfies readonly Edge[]) {
		it(`${corner}: the More group opens beside the column, into the pane`, async () => {
			const { page: p, errors } = await page();
			let probe: ColumnProbe | null = null;
			for (const height of SWEEP) {
				probe = await column(p, { kind: "note", corner, width: WIDTH, height, zoomBar: "hide" });
				if (probe.classes.moreNeeded) break;
			}
			expect(probe?.classes.moreNeeded, "a height where More is needed").toBe(true);
			expect(probe?.classes.wrapped, "More comes only with two columns").toBe(true);
			const more = await p.evaluate(() => window.__col.openMore());
			expect(more.open).toBe(true);
			const clear = corner === "left-edge" ? more.row.left - more.strip.right : more.strip.left - more.row.right;
			expect(clear, JSON.stringify(more)).toBeCloseTo(4, 0);
			expect(more.row.left).toBeGreaterThanOrEqual(more.pane.left - PX);
			expect(more.row.right).toBeLessThanOrEqual(more.pane.right + PX);
			expect(errors).toEqual([]);
		}, 180_000);
	}
});

const LOW = Array.from({ length: 36 }, (_, i) => TALL - i * 20);

const edgeGapOf = (probe: { strip: Rect; pane: Rect }, corner: Edge): number =>
	corner === "left-edge" ? probe.strip.left - probe.pane.left : probe.pane.right - probe.strip.right;

describe("a pane too short for two folded columns: more columns, every cell inside the pane", () => {
	for (const corner of ["left-edge", "right-edge"] as const satisfies readonly Edge[]) {
		for (const zoomBar of ["show", "hide"] as const) {
			it(`${corner}, bar ${zoomBar}: down to leaf 200, never fewer columns, the first on the screen edge, every cell inside`, async () => {
				const { page: p, errors } = await page();
				let widest = 0;
				for (const height of LOW) {
					const probe = await column(p, { kind: "note", corner, width: WIDTH, height, zoomBar });
					const at = `at leaf height ${height}`;
					const dump = `${at} ${JSON.stringify(probe)}`;
					const cols = columnsOf(probe);
					expect(cols.length, `never fewer columns as the pane shortens ${at}`).toBeGreaterThanOrEqual(widest);
					widest = cols.length;
					for (const item of probe.items) expect(inside(item.rect, probe.pane), `${item.label} inside the pane ${dump}`).toBe(true);
					expect(probe.strip.top, dump).toBeGreaterThanOrEqual(probe.pane.top + INSET - PX);
					expect(probe.strip.bottom, dump).toBeLessThanOrEqual(probe.pane.bottom - INSET + PX);
					if (probe.zoomBar) expect(meets(probe.strip, probe.zoomBar), `the column meets the bar ${at}`).toBe(false);
					expect(edgeGapOf(probe, corner), at).toBeCloseTo(INSET, 0);
					if (cols.length >= 2) {
						const first = probe.items[0]!;
						const firstX = Math.round((first.rect.left + first.rect.right) / 2);
						const edgeCol = corner === "left-edge" ? cols[0]! : cols[cols.length - 1]!;
						expect(Math.abs(firstX - edgeCol.x), `${first.label} on the screen edge ${at}`).toBeLessThanOrEqual(2);
					}
				}
				expect(widest, "the sweep reached three columns").toBeGreaterThanOrEqual(3);
				expect(errors).toEqual([]);
			}, 240_000);
		}
	}

	for (const [corner, zoomBar] of [
		["left-edge", "hide"],
		["right-edge", "hide"],
		["right-edge", "show"],
	] as const) {
		it(`${corner}, bar ${zoomBar}: the open More group stays inside the pane, no taller than the column`, async () => {
			const { page: p, errors } = await page();
			let opened = 0;
			for (const height of LOW) {
				const probe = await column(p, { kind: "note", corner, width: WIDTH, height, zoomBar });
				if (!probe.classes.moreNeeded) continue;
				const at = `at leaf height ${height}`;
				const more = await p.evaluate(() => window.__col.openMore());
				const dump = `${at} ${JSON.stringify(more)}`;
				expect(more.open, at).toBe(true);
				expect(inside(more.row, more.pane), dump).toBe(true);
				expect(more.row.bottom, dump).toBeLessThanOrEqual(more.strip.bottom + 1 + PX);
				if (probe.zoomBar) expect(meets(more.row, probe.zoomBar), `More meets the bar ${dump}`).toBe(false);
				opened += 1;
			}
			expect(opened, "heights where More is on").toBeGreaterThan(0);
			expect(errors).toEqual([]);
		}, 240_000);
	}

	it("right edge, bar shown, leaf 160: under one row of cells is the named floor; below the bar, on the edge, past the bottom", async () => {
		const { page: p, errors } = await page();
		const probe = await column(p, { kind: "note", corner: "right-edge", width: WIDTH, height: 160, zoomBar: "show" });
		const dump = JSON.stringify(probe);
		expect(probe.zoomBar, "the bar is on screen").not.toBeNull();
		expect(meets(probe.strip, probe.zoomBar!), `never under the bar ${dump}`).toBe(false);
		expect(probe.strip.top, dump).toBeGreaterThanOrEqual(probe.zoomBar!.bottom - PX);
		expect(edgeGapOf(probe, "right-edge"), dump).toBeCloseTo(INSET, 0);
		expect(probe.strip.bottom, `the floor: it runs past the bottom ${dump}`).toBeGreaterThan(probe.pane.bottom - INSET);
		expect(errors).toEqual([]);
	}, 120_000);
});

const SHADE = 48;

describe("Android: a column that fills the pane starts below the notification shade", () => {
	for (const corner of ["left-edge", "right-edge"] as const satisfies readonly Edge[]) {
		it(`${corner}: at every height the top is 48px down or lower, centred in what is left, and the column ends inside the pane`, async () => {
			const { page: p, errors } = await page();
			let full = 0;
			for (const height of LOW) {
				const probe = await column(p, { kind: "note", corner, width: WIDTH, height, zoomBar: "hide", body: "is-mobile handwriting-android" });
				const dump = `at leaf height ${height} ${JSON.stringify(probe)}`;
				const { above, below } = gaps(probe);
				expect(above, dump).toBeGreaterThanOrEqual(SHADE - PX);
				expect(below, dump).toBeGreaterThanOrEqual(INSET - PX);
				expect(Math.abs(above - SHADE - (below - INSET)), `centred between its bounds ${dump}`).toBeLessThanOrEqual(1);
				for (const item of probe.items) expect(inside(item.rect, probe.pane), `${item.label} inside the pane ${dump}`).toBe(true);
				expect(edgeGapOf(probe, corner), dump).toBeCloseTo(INSET, 0);
				if (above < SHADE + 20) full += 1;
			}
			expect(full, "heights where the column reaches its top bound").toBeGreaterThan(0);
			expect(errors).toEqual([]);
		}, 240_000);

		it(`${corner}: on an iPhone or iPad the column keeps the whole pane, 8px in from the top and the bottom`, async () => {
			const { page: p, errors } = await page();
			let high = 0;
			for (const height of LOW) {
				const probe = await column(p, { kind: "note", corner, width: WIDTH, height, zoomBar: "hide", body: "is-mobile" });
				const { above, below } = gaps(probe);
				expect(Math.abs(above - below), `above ${above} below ${below} at leaf height ${height}`).toBeLessThanOrEqual(1);
				expect(above).toBeGreaterThanOrEqual(INSET - PX);
				if (above < SHADE - 1) high += 1;
			}
			expect(high, "heights where the column stands above the Android line").toBeGreaterThan(0);
			expect(errors).toEqual([]);
		}, 240_000);
	}
});

describe("pops and the tip open sideways, into the pane, and stay inside it", () => {
	for (const corner of ["left-edge", "right-edge"] as const satisfies readonly Edge[]) {
		for (const height of [TALL, 460]) {
			it(`${corner}, leaf ${height}px: the pen's pop`, async () => {
				const { page: p, errors } = await page();
				await column(p, { kind: "note", corner, width: WIDTH, height, zoomBar: "hide" });
				const pop = await p.evaluate(() => window.__col.openPenPop());
				expect(pop.opened, "the pop opened").toBe(true);
				expect(pop.pop.bottom - pop.pop.top, "the pop has a box").toBeGreaterThan(0);
				if (corner === "left-edge") expect(pop.pop.left).toBeGreaterThanOrEqual(pop.strip.right - PX);
				else expect(pop.pop.right).toBeLessThanOrEqual(pop.strip.left + PX);
				expect(inside(pop.pop, pop.pane), JSON.stringify(pop)).toBe(true);
				expect(errors).toEqual([]);
			}, 120_000);
		}

		it(`${corner}: the tip of the first and the last control`, async () => {
			const { page: p, errors } = await page();
			await column(p, { kind: "note", corner, width: WIDTH, height: TALL, zoomBar: "hide" });
			for (const which of ["first", "last"] as const) {
				const tip = await p.evaluate((w) => window.__col.hoverTip(w), which);
				expect(tip.shown, `${which} (${tip.label}) tip showing`).toBe(true);
				if (corner === "left-edge") expect(tip.tip.left).toBeGreaterThanOrEqual(tip.strip.right - PX);
				else expect(tip.tip.right).toBeLessThanOrEqual(tip.strip.left + PX);
				expect(inside(tip.tip, tip.pane), `${which}: ${JSON.stringify(tip)}`).toBe(true);
				expect(tip.tip.top < tip.button.bottom && tip.button.top < tip.tip.bottom, `${which} level with its control`).toBe(true);
			}
			expect(errors).toEqual([]);
		}, 120_000);
	}
});

describe("a button's name beside the column reads as a line, not one word under the other", () => {
	for (const corner of ["left-edge", "right-edge"] as const satisfies readonly Edge[]) {
		for (const [pane, width, height, body, lines] of [
			["a wide pane", WIDTH, TALL, "", 1],
			["a pane 300px wide", 300, TALL, "", 1],
			["a phone, one column", 360, 760, "is-mobile", 1],
			["a small phone, two columns", 320, 480, "is-mobile", 2],
		] as const) {
			it(`${corner}, ${pane}: every name stands on ${lines} line(s) at most, inside the pane`, async () => {
				const { page: p, errors } = await page();
				if (body) await p.setViewportSize({ width, height });
				const probe = await column(p, { kind: "note", corner, width, height, zoomBar: "hide", body, penSeen: true });
				expect(probe.classes.wrapped, "premise: two columns").toBe(lines === 2);
				const names = probe.items.map((i) => i.label).filter((l) => l.includes(" "));
				expect(names, "premise: the longest name is on the column").toContain(LONGEST);
				const tall: string[] = [], outside: string[] = [];
				for (const name of names) {
					const tip = await p.evaluate((w) => window.__col.hoverTip(w), name);
					expect([tip.shown, tip.label, tip.lines > 0], "premise: the name shows").toEqual([true, name, true]);
					if (tip.lines > lines) tall.push(`${name}: ${tip.lines} lines`);
					if (!inside(tip.tip, tip.pane)) outside.push(`${name}: ${JSON.stringify(tip)}`);
					if (SHOTS && name === LONGEST) {
						const x = corner === "left-edge" ? 0 : Math.max(0, width - 520);
						await p.screenshot({ path: `${SHOTS}/${corner}-${width}.png`, clip: { x, y: 0, width: Math.min(width, 520), height } });
					}
				}
				expect(tall).toEqual([]);
				expect(outside).toEqual([]);
				expect(errors).toEqual([]);
			}, 120_000);
		}
	}
});

describe("the PDF leaf: the column mounts on the leaf, its actions row inside the pane", () => {
	it("right edge: at every height the column is below the actions row and its bottom inside the pane", async () => {
		const { page: p, errors } = await page();
		let dodged = 0;
		for (const height of SWEEP) {
			const probe = await column(p, { kind: "pdf", corner: "right-edge", width: WIDTH, height });
			const at = `at leaf height ${height}`;
			expect(acrossX(probe.strip, probe.actions), `the actions row stands across the column ${at}`).toBe(true);
			keepsBelow(probe, probe.actions, at);
			expect(probe.strip.bottom, at).toBeLessThanOrEqual(probe.pane.bottom - INSET + PX);
			expect(probe.pane.right - probe.strip.right, at).toBeCloseTo(INSET, 0);
			if (meets(probe.undodged, probe.actions)) dodged += 1;
		}
		expect(dodged, "heights where the unmoved column would meet the actions row").toBeGreaterThan(0);
		expect(errors).toEqual([]);
	}, 180_000);

	it("left edge: the actions row is not across the column; centred and unmoved", async () => {
		const { page: p, errors } = await page();
		const probe = await column(p, { kind: "pdf", corner: "left-edge", width: WIDTH, height: TALL });
		expect(acrossX(probe.strip, probe.actions)).toBe(false);
		expect(probe.strip.left - probe.pane.left).toBeCloseTo(INSET, 0);
		const { above, below } = gaps(probe);
		expect(Math.abs(above - below), `above ${above} below ${below}`).toBeLessThanOrEqual(1);
		expect(unmoved(probe)).toBe(true);
		expect(errors).toEqual([]);
	}, 120_000);
});

describe("collapsed: the pill stands where the collapse button was, across", () => {
	for (const corner of ["left-edge", "right-edge"] as const satisfies readonly Edge[]) {
		it(`${corner}: the pill shows and is concentric with the collapse button across`, async () => {
			const { page: p, errors } = await page();
			await column(p, { kind: "note", corner, width: WIDTH, height: TALL, zoomBar: "hide" });
			const r = await p.evaluate(() => window.__col.collapse());
			expect(r.pillShown).toBe(true);
			const mid = (x: Rect): number => (x.left + x.right) / 2;
			expect(Math.abs(mid(r.pill) - mid(r.collapseBtn)), JSON.stringify(r)).toBeLessThanOrEqual(1);
			expect(inside(r.pill, r.pane)).toBe(true);
			expect(errors).toEqual([]);
		}, 120_000);
	}
});

describe("B edge selection on a phone-wide note", () => {
	for (const corner of ["left-edge", "right-edge"] as const) {
		it(corner + " keeps all visible tools reachable in the chosen column", async () => {
			const { page: p, errors } = await page();
			await p.setViewportSize({ width: 390, height: 760 });
			for (const height of [760, 420]) {
				const probe = await column(p, { kind: "note", corner, width: 390, height, zoomBar: "show" });
				expect(probe.classes.column).toBe(true);
				expect(probe.pane.right - probe.pane.left).toBeCloseTo(390, 0);
				const inset = corner === "left-edge" ? probe.strip.left - probe.pane.left : probe.pane.right - probe.strip.right;
				expect(inset).toBeCloseTo(INSET, 0);
				expect(probe.items.length).toBeGreaterThan(0);
				expect(inside(probe.strip, probe.pane)).toBe(true);
				for (const item of probe.items) expect(inside(item.rect, probe.pane), item.label).toBe(true);
				expect(probe.zoomBar).not.toBeNull();
				expect(meets(probe.strip, probe.zoomBar!)).toBe(false);
			}
			expect(errors).toEqual([]);
		});
	}
});

describe("a note's column moved to the other edge is laid out as if it were built there", () => {
	for (const [from, to] of [["left-edge", "right-edge"], ["right-edge", "left-edge"]] as const) {
		it(from + " to " + to, async () => {
			const { page: p, errors } = await page();
			await p.setViewportSize({ width: 390, height: 760 });
			for (const height of [420, 560, 760]) {
				await column(p, { kind: "note", corner: from, width: 390, height, zoomBar: "show" });
				const moved = await p.evaluate((c) => window.__col.setCorner(c), to);
				const fresh = await column(p, { kind: "note", corner: to, width: 390, height, zoomBar: "show" });
				console.log(JSON.stringify({ from, to, height, moved, fresh }));
				expect(moved, to + " after " + from + " at " + height).toEqual(fresh);
				expect(inside(moved.strip, moved.pane), "inside the pane at " + height).toBe(true);
				for (const item of moved.items) expect(inside(item.rect, moved.pane), item.label + " at " + height).toBe(true);
			}
			expect(errors).toEqual([]);
		});
	}
});

describe("B edge selection on Canvas", () => {
	const canvasCss = `
	.workspace-leaf-content, .view-content { position: relative; width: 100%; height: 100%; }
	.workspace-leaf-content { --size-4-2: 8px; --icon-s: 16px; --canvas-controls-icon-size: var(--icon-s); --layer-cover: 5; }
	.canvas-wrapper, .canvas { position: absolute; inset: 0; width: 100%; height: 100%; }
	.canvas-wrapper { overflow: hidden; contain: strict; touch-action: none; }
	.canvas { transform-origin: 0 0; pointer-events: none; }
	.canvas-controls { position: absolute; z-index: var(--layer-cover); inset-inline-end: var(--size-4-2);
		top: var(--size-4-2); gap: var(--size-4-2); display: flex; flex-direction: column; }
	.canvas-control-group { border: 1px solid var(--background-modifier-border, currentColor);
		display: flex; flex-direction: column; overflow: hidden; }
	.canvas-control-item { display: flex; line-height: 1; align-items: center; justify-content: center;
		padding: var(--size-4-2); border-bottom: 1px solid var(--background-modifier-border, currentColor);
		--icon-size: var(--canvas-controls-icon-size); }
	.canvas-control-item:last-child { border-bottom: none; }
	.canvas-control-item svg.svg-icon { width: var(--icon-size); height: var(--icon-size); pointer-events: none; }
	`;

	let boardScript: string;
	beforeAll(async () => {
		const out = await build({
			stdin: {
				resolveDir: fileURLToPath(new URL(".", import.meta.url)),
				contents: `
					import { mountBoardTools } from "../../src/board/BoardTools";
					import { setToolbarCorner } from "../../src/inline/InkOverlay";
					import { setPenToolsMode } from "../../src/inline/PenToolsMode";
					import { installObsidianDom } from "./obsidianDom";
					installObsidianDom();
					setPenToolsMode("show");
					window.setCornerLive = (edge) => setToolbarCorner(edge);
					window.mountForEdge = (parent, edge) => {
						setToolbarCorner(edge);
						const noop = () => {};
						return mountBoardTools(parent, {
							live: () => true, undo: noop, redo: noop,
							canUndo: () => true, canRedo: () => true, endStroke: noop,
						}, noop, noop);
					};`,
			},
			bundle: true, write: false, format: "iife", platform: "browser", target: "es2022",
			alias: { obsidian: fileURLToPath(new URL("../obsidian-stub.ts", import.meta.url)) },
		});
		boardScript = out.outputFiles[0]!.text;
	});

	for (const edge of ["left-edge", "right-edge"] as const) {
		it(edge + " keeps every Canvas group accessible and the page still", async () => {
			const { page: p, errors } = await page();
			await p.setViewportSize({ width: 560, height: 700 });
			await p.addStyleTag({ content: "html,body{height:100%}" + canvasCss });
			await p.addScriptTag({ content: boardScript });
			const result = await p.evaluate(async (corner) => {
				const add = (parent: HTMLElement, cls: string) => {
					const el = document.createElement("div");
					el.className = cls;
					parent.appendChild(el);
					return el;
				};
				const leaf = add(document.body, "workspace-leaf-content");
				leaf.dataset.type = "canvas";
				const content = add(leaf, "view-content");
				const wrapper = add(content, "canvas-wrapper");
				const controls = add(wrapper, "canvas-controls");
				for (const icons of [["settings"], ["plus", "rotate-cw", "maximize", "minus"], ["undo-2", "redo-2"], ["help-circle"]]) {
					const group = add(controls, "canvas-control-group mod-raised");
					for (const icon of icons) {
						const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
						svg.setAttribute("class", "svg-icon lucide-" + icon);
						add(group, "canvas-control-item").appendChild(svg);
					}
				}
				const canvas = add(wrapper, "canvas");
				const rect = (e: Element) => {
					const { left, top, right, bottom } = e.getBoundingClientRect();
					return { left, top, right, bottom };
				};
				const state = () => ({
					pane: rect(content), page: rect(canvas), transform: getComputedStyle(canvas).transform,
					scroll: [window.scrollX, window.scrollY, content.scrollLeft, content.scrollTop],
					groups: Array.from(controls.children, rect),
					items: Array.from(controls.querySelectorAll(".canvas-control-item"), rect),
				});
				const before = state();
				const host = window as unknown as { mountForEdge(parent: HTMLElement, edge: string): () => void };
				const remove = host.mountForEdge(content, corner);
				await new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done())));
				const strip = content.querySelector(".handwriting-board-tools .handwriting-mobile-tools.is-column");
				if (!strip) throw new Error("the board column did not mount");
				const after = state(), shown = rect(strip);
				remove();
				return { before, after, shown };
			}, edge);
			const { before, after, shown } = result;
			console.log(edge, JSON.stringify(result));
			expect(errors).toEqual([]);
			expect(before.groups).toHaveLength(4);
			expect(before.items).toHaveLength(8);
			expect(before.pane.right - before.pane.left).toBe(560);
			expect(before.pane.bottom - before.pane.top).toBe(700);
			for (const box of [before.page, ...before.groups, ...before.items, shown]) {
				expect(box.right).toBeGreaterThan(box.left);
				expect(box.bottom).toBeGreaterThan(box.top);
				expect(inside(box, before.pane)).toBe(true);
			}
			expect(after).toEqual(before);
			const inset = edge === "left-edge" ? shown.left - before.pane.left : before.pane.right - shown.right;
			expect(inset).toBeCloseTo(INSET, 0);
			expect(after.groups.filter(g => meets(shown, g)), "covered Canvas groups").toEqual([]);
		});
	}

	const moveOnBoard = async ([start, end]: readonly [string, string]) => {
		const add = (parent: HTMLElement, cls: string) => {
			const el = document.createElement("div");
			el.className = cls;
			parent.appendChild(el);
			return el;
		};
		const rect = (e: Element) => {
			const { left, top, right, bottom } = e.getBoundingClientRect();
			return { left, top, right, bottom };
		};
		const frames = () => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done())));
		const host = window as unknown as {
			mountForEdge(parent: HTMLElement, edge: string): () => void;
			setCornerLive(edge: string): void;
		};
		const leaf = add(document.body, "workspace-leaf-content");
		leaf.dataset.type = "canvas";
		const content = add(leaf, "view-content");
		const wrapper = add(content, "canvas-wrapper");
		const controls = add(wrapper, "canvas-controls");
		for (const icons of [["settings"], ["plus", "rotate-cw", "maximize", "minus"], ["undo-2", "redo-2"], ["help-circle"]]) {
			const group = add(controls, "canvas-control-group mod-raised");
			for (const icon of icons) {
				const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
				svg.setAttribute("class", "svg-icon lucide-" + icon);
				add(group, "canvas-control-item").appendChild(svg);
			}
		}
		add(wrapper, "canvas");
		const read = () => {
			const strip = content.querySelector<HTMLElement>(".handwriting-board-tools .handwriting-mobile-tools");
			if (!strip) throw new Error("the board strip did not mount");
			const face = strip.querySelector<HTMLElement>(":scope > .handwriting-mobile-tools-face");
			const items = face ? Array.from(face.children).filter(k => {
				const cs = getComputedStyle(k);
				return cs.display !== "none" && cs.position === "static" && !k.classList.contains("handwriting-mobile-tools-more");
			}).map(rect) : [];
			return {
				strip: rect(strip), transform: getComputedStyle(strip).transform, items,
				classes: ["is-column", "is-wrapped", "is-more-needed"].filter(c => strip.classList.contains(c)),
			};
		};
		let remove = host.mountForEdge(content, start);
		await frames();
		const before = read();
		host.setCornerLive(end);
		await frames();
		const moved = read();
		remove();
		remove = host.mountForEdge(content, end);
		await frames();
		const fresh = read();
		remove();
		const pane = rect(content), groups = Array.from(controls.children, rect);
		leaf.remove();
		return { before, moved, fresh, pane, groups };
	};

	const switches = [["top-right", "right-edge"], ["left-edge", "right-edge"], ["right-edge", "left-edge"]] as const;
	for (const [from, to] of switches) {
		it(from + " to " + to + " on an open board is laid out as if mounted there", async () => {
			const { page: p, errors } = await page();
			await p.addStyleTag({ content: "html,body{height:100%}" + canvasCss });
			await p.addScriptTag({ content: boardScript });
			for (const [width, height] of [[560, 700], [560, 560], [390, 600]] as const) {
				await p.setViewportSize({ width, height });
				const result = await p.evaluate(moveOnBoard, [from, to] as const);
				const at = to + " after " + from + " at " + width + "x" + height;
				console.log(JSON.stringify({ at, ...result }));
				expect(result.before.classes.includes("is-column")).toBe(from !== "top-right");
				expect(result.moved, at).toEqual(result.fresh);
				expect(inside(result.moved.strip, result.pane), "inside the pane " + at).toBe(true);
				for (const item of result.moved.items) expect(inside(item, result.pane), "tool inside the pane " + at).toBe(true);
				expect(result.groups.filter(g => meets(result.moved.strip, g)), "covered Canvas groups " + at).toEqual([]);
			}
			expect(errors).toEqual([]);
		});
	}

	const tight = [["F1", "right-edge", "left-edge", 280, 370], ["F2", "left-edge", "right-edge", 560, 240]] as const;
	for (const [finding, from, to, width, height] of tight) {
		it(`${finding}: ${from} to ${to} on a ${width}x${height} board is laid out as if mounted there`, async () => {
			const { page: p, errors } = await page();
			await p.addStyleTag({ content: "html,body{height:100%}" + canvasCss });
			await p.addScriptTag({ content: boardScript });
			await p.setViewportSize({ width, height });
			const result = await p.evaluate(moveOnBoard, [from, to] as const);
			const at = to + " after " + from + " at " + width + "x" + height;
			console.log(JSON.stringify({ at, ...result }));
			if (finding === "F1") expect(result.before.classes, "premise: the right-edge column is wrapped there").toContain("is-wrapped");
			expect(result.moved, at).toEqual(result.fresh);
			expect(errors).toEqual([]);
		});
	}
});

describe("B serialized note position", () => {
	let positionScript: string;

	beforeAll(async () => {
		const out = await build({
			stdin: {
				resolveDir: fileURLToPath(new URL(".", import.meta.url)),
				contents: `
					import { installObsidianDom } from "./obsidianDom";
					import { applyToolbarPlacement } from "../../src/inline/InkOverlay";
					import { setPenToolsMode } from "../../src/inline/PenToolsMode";

					installObsidianDom();
					setPenToolsMode("show");
					let writes = 0;
					const nextFrame = () => new Promise(resolve => requestAnimationFrame(resolve));
					const settle = async () => {
						for (let frame = 0; frame < 8; frame++) await nextFrame();
					};

					import { EditorState } from "@codemirror/state";
					import { EditorView } from "@codemirror/view";
					import { history } from "@codemirror/commands";
					import { editorInfoField } from "./iphoneObsidianStub";
					import { inlineInk, inkOverlayExtension, overlayForPath, setScrollExpansionEnabled } from "../../src/inline/InkOverlay";
					import { emptyPage, parsePage, serializePage } from "../../src/model/PageData";
					import { setNoteZoomControlsMode } from "../../src/inline/NoteZoomControlsMode";
					import { holdAnchorPass } from "./holdAnchorPass";

					import { PageStore } from "../../src/persistence/PageStore";
					import { FakeAdapter } from "../../src/persistence/FakeAdapter";
					const mount = async (width, height, bytes) => {
						const path = "position.md", id = "position-page";
						const live = ".handwriting/" + id + ".json";
						const adapter = new FakeAdapter();
						adapter.externalWrite(live, bytes);
						const store = new PageStore({ vault: { adapter } });
						const notices = [], loads = [];
						inlineInk.attachHost({
							readPageId: () => id, claimId: async () => { writes++; return { pageId: id }; },
							loadSidecar: async key => { loads.push(key); return store.load(key); },
							scheduleSidecar: (key, data) => { writes++; store.schedule(key, data); },
							scheduleSidecarNow: (key, data) => { writes++; return store.saveNow(key, data); },
							notify: message => notices.push(message),
						});

						setScrollExpansionEnabled(true);
						setNoteZoomControlsMode("show");
						const leaf = document.body.createDiv({ cls: "workspace-leaf-content" });
						leaf.style.cssText = "position:relative;width:" + width + "px;height:" + height + "px";
						const head = leaf.createDiv({ cls: "view-header" });
						head.style.cssText = "display:flex;align-items:center;justify-content:flex-end;height:40px";
						const actions = head.createDiv({ cls: "view-actions" });
						actions.style.cssText = "display:flex;gap:4px;padding-right:8px";
						for (let n = 0; n < 2; n++) actions.createDiv({ cls: "view-action" }).style.cssText = "width:26px;height:26px";
						const host = leaf.createDiv({ cls: "view-content" }).createDiv({ cls: "markdown-source-view" });
						host.style.cssText = "position:relative;overflow:hidden;width:100%;height:" + (height - 40) + "px";
						const doc = Array.from({ length: 90 }, (_, i) => "line " + (i + 1)).join("\\n");
						const view = new EditorView({ parent: host, state: EditorState.create({ doc, extensions: [
							history(), EditorView.lineWrapping, editorInfoField.init(() => ({
								app: { commands: { executeCommandById: () => false } }, file: { path }, editor: {},
							})), inkOverlayExtension(), EditorView.theme({
								"&": { width: "100%", height: "100%" }, ".cm-scroller": { overflow: "auto" },
								".cm-content": { fontFamily: "monospace", fontSize: "16px", lineHeight: "24px" },
							}),
						] }) });
						await settle();
						const overlay = overlayForPath(path);
						const scroll = view.scrollDOM;
						scroll.scrollTop = 300;
						await settle();
						const offset = view.state.doc.line(26).from + 6;
						const target = view.domAtPos(offset).node.parentElement.closest(".cm-line");
						return {
							metrics: () => [view.contentDOM.clientWidth, parseFloat(getComputedStyle(view.contentDOM).fontSize), view.lineBlockAt(view.state.doc.line(27).from).top],
							disk: () => adapter.files.get(live), loads, notices,
							add: async () => {
								inlineInk.commit(path, {
									id: "distant", tool: "pen", color: "#000000", width: 6, createdAt: 2,
									points: [{ x: 110, y: 1850, pressure: .5, t: 0 }, { x: 180, y: 1855, pressure: .5, t: 10 }],
									bbox: { x: 98, y: 1838, width: 94, height: 29 },
								});
								await store.flush();
							},

							scroll, target,
							point: () => {
								const r = view.coordsAtPos(offset);
								return [r.left, r.top];
							},
							zoom: () => [overlay.getNoteViewportState().zoom, overlay.cssScale, overlay.fontZoom],
							content: () => [target.textContent, view.state.doc.toString()],
							strokes: () => inlineInk.strokes(path),
							canvases: () => [overlay.committedCanvas],
							controls: ".view-action, .handwriting-note-viewport-controls button",
							obstacles: ".view-actions, .handwriting-note-viewport-controls",
						};
					};

					window.anchorProof = async ({ width, height, dark, bytes, moving, save }) => {

						document.body.className = dark ? "theme-dark" : "theme-light";
						applyToolbarPlacement("bottom-right");
						const releasePass = holdAnchorPass();
						const rig = await mount(width, height, bytes);

						const { scroll, target } = rig;
						const strip = document.querySelector(".handwriting-mobile-tools");
						const bounds = el => {
							const r = el.getBoundingClientRect();
							return [r.left, r.top, r.width, r.height];
						};
						const visible = el => el.getClientRects().length && getComputedStyle(el).visibility === "visible";
						const hit = el => {
							const r = el.getBoundingClientRect();
							return r.width > 0 && r.height > 0 && r.left >= 0 && r.top >= 0 && r.right <= innerWidth &&
								r.bottom <= innerHeight && el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
						};
						const read = () => {
							const pixels = rig.canvases();
							const buttons = Array.from(strip.querySelectorAll(".handwriting-mobile-tools-face > button, .handwriting-tools-grip")).filter(visible);
							const controls = Array.from(document.querySelectorAll(rig.controls));
							const obstacles = Array.from(document.querySelectorAll(rig.obstacles));
							const box = strip.getBoundingClientRect();
							const transforms = [];
							for (let node = target; node; node = node.parentElement) {
								const css = getComputedStyle(node);
								transforms.push([css.transform, css.translate, css.zoom, node.scrollLeft, node.scrollTop]);
							}
							const [x, y] = rig.point();
							const viewport = scroll.getBoundingClientRect();
							return {
								point: [x, y],
								visible: scroll.isConnected && target.isConnected && scroll.contains(target) && strip.isConnected &&
									x >= viewport.left && x < viewport.right && y >= viewport.top && y < viewport.bottom &&
									!strip.contains(document.elementFromPoint(x, y)),
								state: {
									scroll: [scroll.scrollLeft, scroll.scrollTop, scroll.scrollWidth, scroll.scrollHeight, window.scrollX, window.scrollY],
									zoom: rig.zoom(), transforms, viewport: bounds(scroll), target: bounds(target), content: rig.content(),
									controls: controls.map(bounds), obstacles: obstacles.map(bounds),
									strokes: JSON.stringify(rig.strokes()), writes,
									ink: pixels.map(c => [bounds(c), c.toDataURL()]),
								},
								painted: pixels.some(c => c.getContext("2d").getImageData(0, 0, c.width, c.height).data.some((a, i) => i % 4 === 3 && a > 0)),
								strip: bounds(strip), buttons: buttons.length,
								blocked: [...controls, ...buttons].filter(el => !hit(el)).map(el => el.outerHTML.slice(0, 100)),
								overlap: obstacles.filter(el => {
									const r = el.getBoundingClientRect();
									return r.left < box.right && r.right > box.left && r.top < box.bottom && r.bottom > box.top;
								}).map(el => el.className),
								corner: Array.from(strip.classList).filter(c => c.startsWith("handwriting-corner-")),
							};
						};
						const first = read(), steps = [], transitions = [];
						let frame = 16;
						const sample = () => {
							const strokes = JSON.stringify(rig.strokes());
							if (!transitions.length || strokes !== transitions.at(-1).strokes) transitions.push({ frame, strokes });
						};
						sample();
						for (const corner of ["bottom-right", "left-edge", "right-edge", "bottom-right"]) {
							if (steps.length && moving) applyToolbarPlacement(corner);
							for (let i = 0; i < 8; ++i) {
								await nextFrame();
								frame++;
								sample();
								if (frame === 28) releasePass(0);
							}
							const current = read();
							steps.push({ ...current, frame, disk: rig.disk(), metrics: rig.metrics() });
						}
						if (save) await rig.add();
						return { first, steps, transitions, writes, disk: rig.disk(), loads: rig.loads, notices: rig.notices };
					};

				`,
			},
			bundle: true, write: false, format: "iife", platform: "browser", target: "es2022",
			alias: { obsidian: fileURLToPath(new URL("./iphoneObsidianStub.ts", import.meta.url)) },
		});
		positionScript = out.outputFiles[0]!.text;
	});

	const source = '{"schemaVersion":1,"pageId":"position-page","surface":"inline","textBoxes":[],"images":[],"strokes":[{"id":"line-26","tool":"pen","color":"#000000","width":6,"createdAt":1,"pts":[110,650,0.5,0,180,655,0.5,10]}]}';
	const original = {"id":"line-26","tool":"pen","color":"#000000","width":6,"points":[{"x":110,"y":650,"pressure":0.5,"t":0},{"x":180,"y":655,"pressure":0.5,"t":10}],"bbox":{"x":98,"y":638,"width":94,"height":29},"createdAt":1};
	const anchor = (width: number) => ({ line: 27, top: 624, y: 638, key: 593253894, width, fontPx: 16, above: 1313437922 });
	const anchored = (width: number) => source.replace('"pts":', '"lineAnchor":' + JSON.stringify(anchor(width)) + ',"pts":');
	type Reading = {
		point: number[]; visible: boolean; painted: boolean; buttons: number; blocked: string[]; overlap: string[];
		strip: [number, number, number, number]; corner: string[];
		state: { strokes: string; writes: number; controls: number[][]; scroll: number[]; zoom: number[]; ink: unknown[] };
	};
	type Result = {
		first: Reading; steps: (Reading & { frame: number; disk: string; metrics: number[] })[];
		transitions: { frame: number; strokes: string }[]; disk: string; writes: number; loads: string[]; notices: string[];
	};
	async function arm(width: number, dark: boolean, bytes: string, moving: boolean, save = false) {
		const height = width <= 390 ? 760 : 900;
		const { page: p, errors } = await page();
		await p.setViewportSize({ width, height });
		await p.addScriptTag({ content: positionScript });
		const result = await p.evaluate(input => (window as unknown as {
			anchorProof(args: typeof input): Promise<Result>;
		}).anchorProof(input), { width, height, dark, bytes, moving, save });
		await p.close();
		open.splice(open.indexOf(p), 1);
		console.log(JSON.stringify({ width, dark, moving, save, bytes, disk: result.disk, transitions: result.transitions,
			points: result.steps.map(s => [s.frame, s.point, s.corner, s.metrics, s.state.writes]), writes: result.writes }));
		expect(errors).toEqual([]);
		expect(result.loads).toEqual(["position-page"]);
		expect(result.notices).toEqual([]);
		expect(result.writes).toBe(save ? 1 : 0);
		if (!save) expect(result.disk).toBe(bytes);
		expect(result.steps.map(s => s.frame)).toEqual([24, 32, 40, 48]);
		const fixed = { ...original, lineAnchor: anchor(width) };
		const before = bytes === source;
		const cold = JSON.parse(bytes).strokes.length === 2;
		const initial = before ? original : fixed;
		const start = JSON.parse(result.first.state.strokes);
		expect(start[0]).toEqual(initial);
		expect(start.map((s: { id: string }) => s.id)).toEqual(cold ? ["line-26", "distant"] : ["line-26"]);
		const { first, steps, transitions } = result;
		expect(first.state.writes).toBe(0);
		expect(first.painted && first.visible).toBe(true);
		expect(transitions[0]).toEqual({ frame: 16, strokes: first.state.strokes });
		if (before) {
			expect(transitions).toHaveLength(2);
			expect(transitions[1]!.frame).toBeGreaterThan(16);
			expect(transitions[1]!.frame).toBeLessThanOrEqual(48);
			expect(JSON.parse(transitions[1]!.strokes)).toEqual([fixed]);
		} else if (!cold) expect(transitions).toHaveLength(1);
		if (cold) {
			expect(transitions.length).toBeLessThanOrEqual(2);
			if (transitions.length === 2) expect(JSON.parse(transitions[1]!.strokes)).toEqual([fixed, {
				...start[1], lineAnchor: { line: 77, top: 1824, y: 1838, key: 592415251, width, fontPx: 16, above: 2208558008 },
			}]);
		}
		for (const t of transitions) expect(JSON.parse(t.strokes)[0]).toEqual(before && t.frame === 16 ? original : fixed);
		const corners = ["bottom-right", "left-edge", "right-edge", "bottom-right"];
		for (const [i, step] of steps.entries()) {
			const corner = moving ? corners[i]! : "bottom-right";
			expect(step.point, "same scrolled note point at " + corner).toEqual(steps[0]!.point);
			expect(step.point).toEqual(first.point);
			expect(step.metrics).toEqual([width, 16, 624]);
			expect(step.disk).toBe(bytes);
			const expected = transitions.filter(t => t.frame <= step.frame).at(-1)!;
			expect(step.state).toEqual({ ...first.state, strokes: expected.strokes });
			expect(step.state.scroll[1]).toBeGreaterThan(0);
			expect(Number(step.state.zoom[0])).toBe(1);
			expect(step.visible && step.painted).toBe(true);
			expect(step.state.writes).toBe(0);
			expect(step.corner).toEqual(["handwriting-corner-" + corner]);
			expect(step.state.controls).toHaveLength(6);
			expect(step.buttons).toBeGreaterThan(0);
			expect(step.blocked).toEqual([]);
			expect(step.overlap).toEqual([]);
			const [left, top, w, h] = step.strip;
			expect(left >= 0 && top >= 0 && w > 0 && h > 0 && left + w <= width && top + h <= height).toBe(true);
			if (corner.endsWith("-edge")) expect(corner === "left-edge" ? left : width - left - w).toBeCloseTo(8, 0);
		}
		expect(steps[3]!.strip).toEqual(steps[0]!.strip);
		return result;
	}

	for (const width of [320, 390, 560, 700, 1000]) {
		for (const dark of [false, true]) {
			it(width + (dark ? " dark" : " light") + " serialized anchor", async () => {
				await arm(width, dark, anchored(width), true);
			}, 60_000);
		}
	}

	function compare(a: Result, b: Result) {
		expect(a.disk).toBe(b.disk);
		expect(a.first.buttons).toBe(10);
		expect(b.first.buttons).toBe(10);
		expect(a.first).toEqual(b.first);
		expect(a.transitions.map(t => t.strokes)).toEqual(b.transitions.map(t => t.strokes));
		for (const [i, s] of a.steps.entries()) {
			const moved = b.steps[i]!;
			expect(s.buttons).toBe(10);
			expect(moved).toEqual({ ...s, strip: moved.strip, corner: moved.corner, buttons: [10, 14, 14, 10][i] });
			if (i === 0 || i === 3) expect(moved.strip).toEqual(s.strip);
			else expect(moved.strip).not.toEqual(s.strip);
		}
	}
	it("390 light original quiet transition", async () => {
		compare(await arm(390, false, source, false), await arm(390, false, source, true));
	}, 60_000);

	it("390 light independent flush and cold reopen", async () => {
		const a = await arm(390, false, source, false, true);
		const b = await arm(390, false, source, true, true);
		compare(a, b);
		const saved = JSON.parse(a.disk);
		const expected = JSON.parse(anchored(390));
		expected.strokes.push({ ...JSON.parse(source).strokes[0], id: "distant", createdAt: 2,
			pts: [110, 1850, .5, 0, 180, 1855, .5, 10] });
		if ("columnRefPx" in saved) expected.columnRefPx = 390;
		if ("fontRefPx" in saved) expected.fontRefPx = 16;
		expect(saved).toEqual(expected);
		const left = await arm(390, false, a.disk, false);
		const right = await arm(390, false, b.disk, true);
		compare(left, right);
		for (const [warm, cold] of [[a, left], [b, right]] as const) {
			expect(cold.first.point).toEqual(warm.first.point);
			expect(cold.first.state).toEqual({ ...warm.first.state, strokes: cold.first.state.strokes });
			expect(JSON.parse(cold.first.state.strokes)).toEqual([JSON.parse(warm.steps[3]!.state.strokes)[0], {
				...original, id: "distant", createdAt: 2, bbox: { ...original.bbox, y: 1838 },
				points: original.points.map(p => ({ ...p, y: p.y + 1200 })),
			}]);
		}
	}, 60_000);

	function afterBothPasses(still: Result, moved: Result, width: number) {
		expect(still.transitions).toHaveLength(2);
		expect(moved.transitions).toHaveLength(2);
		const ended = Math.max(still.transitions[1]!.frame, moved.transitions[1]!.frame);
		expect(ended).toBeLessThanOrEqual(48);
		expect(moved.first, "before any move and before either pass").toEqual(still.first);
		const expected = [{ ...original, lineAnchor: anchor(width) }];
		const strokes = (r: Reading) => JSON.parse(r.state.strokes) as { lineAnchor?: unknown }[];
		let compared = 0;
		for (const [i, s] of still.steps.entries()) {
			const m = moved.steps[i]!;
			expect(m.frame).toBe(s.frame);
			if (s.frame < ended) continue;
			compared++;
			const at = " at frame " + s.frame + ", moved toolbar " + m.corner.join(" ");
			expect(strokes(m).map(x => x.lineAnchor), "anchors" + at).toEqual(strokes(s).map(x => x.lineAnchor));
			expect(m.state.strokes, "strokes" + at).toBe(s.state.strokes);
			expect(strokes(s), "strokes" + at).toEqual(expected);
			expect(m.disk, "saved bytes" + at).toBe(s.disk);
			expect(m.state.ink, "pixels" + at).toEqual(s.state.ink);
			expect(m.point, "point" + at).toEqual(s.point);
			expect(m.state.scroll, "scroll" + at).toEqual(s.state.scroll);
		}
		expect(compared).toBeGreaterThan(0);
		expect(moved.disk, "saved bytes at the end").toBe(still.disk);
		expect(moved.steps[3], "both back at the first spot").toEqual(still.steps[3]);
	}

	for (const width of [320, 390, 560, 700, 1000]) {
		for (const dark of [false, true]) {
			it(width + (dark ? " dark" : " light") + " moved toolbar beside a still twin, equal once both quiet passes end", async () => {
				afterBothPasses(await arm(width, dark, source, false), await arm(width, dark, source, true), width);
			}, 60_000);
		}
	}
});

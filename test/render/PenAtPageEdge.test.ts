import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { chromium, type Browser } from "playwright";
import css from "../../styles.css?raw";
import type { Read } from "./marginsInPinchPage";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";
import type { Across, PageEdgeApi, Painted, Way, When } from "./penAtPageEdgePage";

const APP_CSS = `body{--file-margins:32px 32px;margin:0;background:#fff;overflow:hidden;--scrollbar-width:12px;--scrollbar-height:12px}
.view-content>.markdown-source-view.mod-cm6>.cm-editor>.cm-scroller{padding:var(--file-margins)}
body.styled-scrollbars ::-webkit-scrollbar{width:var(--scrollbar-width);height:var(--scrollbar-height)}`;

const here = (name: string) => fileURLToPath(new URL(name, import.meta.url));
let script = "", browser: Browser;
beforeAll(async () => {
	const out = await build({ entryPoints: [here("./penAtPageEdgePage.ts")], bundle: true, write: false, format: "iife", platform: "browser", logLevel: "error", alias: { obsidian: here("./iphoneObsidianStub.ts") } });
	script = out.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true, ignoreDefaultArgs: ["--hide-scrollbars"] });
}, 180_000);
afterAll(async () => { await browser?.close(); });

type Wheel = [dx: number, n: number, dy?: number];
const TO_THE_FOOT: Wheel[] = [[0, 2, 40000]];
type Call = <T>(on: "margins" | "pageEdge", fn: string, ...args: unknown[]) => Promise<T>;
async function opened<T>(saved: string | null, run: (call: Call) => Promise<T>): Promise<T> {
	const context = await browser.newContext({ viewport: { width: 1900, height: 912 }, deviceScaleFactor: 2 });
	try {
		const page = await context.newPage(), errors: string[] = [];
		page.on("pageerror", (e) => errors.push(e.message.slice(0, 200)));
		await page.setContent('<!doctype html><body class="theme-light styled-scrollbars"></body>');
		await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS + APP_CSS });
		await page.addScriptTag({ content: script });
		const call: Call = <T>(on: "margins" | "pageEdge", fn: string, ...args: unknown[]) => page.evaluate(([on, f, a]) => (window as any)[on][f](...a), [on, fn, args] as const) as Promise<T>;
		await call("pageEdge", "keep", saved);
		await call("margins", "mount", { readable: false, canvas: false, paneX: 300, paneW: 1300, paneH: 840 });
		const got = await run(call);
		expect(errors).toEqual([]);
		return got;
	} finally {
		await context.close();
	}
}
async function writtenOn(call: Call): Promise<void> {
	expect(await call("margins", "pen", [[900, 700], [920, 705], [940, 700]]), "premise: a note written on").toBe(1);
}
async function zoomed(call: Call, k: number, wheels: Wheel[]): Promise<void> {
	if (k !== 1) expect((await call<Read>("margins", "bar", k)).k, "premise: the zoom").toBeCloseTo(k, 6);
	for (const w of wheels) await call("margins", "wheel", ...w);
}
const stroke = (k: number, wheels: Wheel[], ...how: Parameters<PageEdgeApi["across"]>): Promise<Across> => opened(null, async (call) => {
	await writtenOn(call);
	await zoomed(call, k, wheels);
	return call<Across>("pageEdge", "across", ...how);
});

const say = (p: readonly number[]) => p.map((v) => Math.round(v * 10) / 10).join(", ");
function scrolledUnderPen(s: Across, axis: 0 | 1, others = 1): void {
	expect(s.strokes, "premise: the strokes from before, the yardstick and this one in the file").toBe(others + 2);
	expect(Math.abs(s.scrolled[axis]), `premise: a long way, ${say(s.scrolled)} px`).toBeGreaterThan(150);
	expect(Math.abs(s.went[axis]), `premise: the ink layer went after it, ${say(s.went)} px`).toBeGreaterThan(100);
	if (axis === 0) expect(s.overflowX, "premise: the reader can scroll it sideways").toBe("auto");
}
function whole(s: Across, axis: 0 | 1): void {
	const end = s.line.at(-1)!, other = 1 - axis;
	expect(Math.abs(end[other]! - s.lift[other]!), `THE REST OF THE LINE IS GONE, px of the file: it ends at ${say(end)}, the pen lifted at ${say(s.lift)}`).toBeLessThanOrEqual(3);
}

describe("the page scrolled away from the edge the pen then goes to: the line is saved whole", () => {
	for (const edge of ["top", "left", "right"] as const) it(`at 100 percent, ${edge}`, async () => {
		const s = await stroke(1, [[0, 20, -120]], edge, { top: 600 }, false);
		scrolledUnderPen(s, 1);
		expect(s.edges, "premise: no edge a stroke ends at").toBeNull();
		whole(s, 1);
	}, 120_000);

	const AWAY: Record<"top" | "left" | "bottom", [Wheel[], Way]> = {
		top: [[[0, 1, -5000]], { top: 400 }], left: [[[-5000, 1]], { left: 250 }], bottom: [TO_THE_FOOT, { by: [-400] }],
	};
	for (const edge of ["top", "left", "bottom"] as const) it(`at 150 percent, ${edge}`, async () => {
		const [wheels, to] = AWAY[edge], axis = edge === "left" ? 0 : 1, s = await stroke(1.5, wheels, edge, to, false);
		scrolledUnderPen(s, axis);
		expect(s.edges, "premise: the page has edges").not.toBeNull();
		whole(s, axis);
	}, 120_000);

	it("at 125 percent, right, the scroll reaching past the page", async () => {
		const s = await opened(null, async (call) => {
			await writtenOn(call);
			await call("pageEdge", "inkPastThePane");
			await zoomed(call, 1.25, [[5000, 1]]);
			return call<Across>("pageEdge", "across", "right", { by: [-200] }, false);
		});
		scrolledUnderPen(s, 0, 2);
		expect(s.edges, "premise: the page has edges").not.toBeNull();
		whole(s, 0);
	}, 120_000);
});

describe("the page scrolled up to the edge the pen then goes over: the line ends there, and no ink is saved past it", () => {
	const TOWARDS: Record<"top" | "left" | "right", [Wheel[], Way]> = {
		top: [[[0, 1, -5000], [0, 1, 600]], { top: 0 }], left: [[[5000, 1], [-200, 1]], { left: 0 }], right: [[[-5000, 1], [200, 1]], { left: 99999 }],
	};
	for (const edge of ["top", "left", "right"] as const) it(`at 150 percent, ${edge}`, async () => {
		const [wheels, to] = TOWARDS[edge], axis = edge === "top" ? 1 : 0, s = await stroke(1.5, wheels, edge, to, true);
		scrolledUnderPen(s, axis);
		const sign = edge === "right" ? 1 : -1, over = Math.max(...s.line.map((p) => (p[axis] - s.edges![edge]) * sign));
		expect((s.lift[axis] - s.edges![edge]) * sign, "premise: the pen went over the page's edge").toBeGreaterThan(30);
		expect(over, `INK PAST THE PAGE'S EDGE, px of the file: the edge at ${say([s.edges![edge]])}, the pen lifted at ${say(s.lift)}`).toBeLessThanOrEqual(1);
		const end = s.line.at(-1)!, other = 1 - axis;
		expect(end[other]! - s.within[other]!, `px of the file it ends before the edge: at ${say(end)}, the pen last on the page at ${say(s.within)}`).toBeGreaterThanOrEqual(-3);
	}, 120_000);
});

describe("at 150 percent the page scrolled there and back near its foot: the line ends where the foot was at the landing", () => {
	const WAYS: [string, number[]][] = [
		["300 px up and back", [-300, 300]], ["300 px up and back, three times", [-300, 300, -300, 300, -300, 300]],
		["300 px up and 690 px down, to the end of the scroll", [-300, 690]],
	];
	for (const [name, by] of WAYS) it(name, async () => {
		const s = await stroke(1.5, TO_THE_FOOT, "bottom", { by }, false, true);
		scrolledUnderPen(s, 1);
		const past = s.line.at(-1)![1] - s.landedFoot!;
		expect(s.lift[1] - s.landedFoot!, "premise: the pen went over that place").toBeGreaterThan(30);
		expect(past, "INK UNDER THE PAGE, px of the file past the place its foot had").toBeLessThanOrEqual(10);
		expect(past, "THE LINE ENDED EARLY, px of the file before that place").toBeGreaterThanOrEqual(-20);
	}, 120_000);
});

interface Under { s: Across; back: Painted; again: Painted; end: { lift: number; foot: number; newFoot: number }; told: string }
async function underPicture(to: Way, when: When): Promise<Under> {
	const { file, ...made } = await opened(null, async (call) => {
		await writtenOn(call);
		await call("pageEdge", "picture", 400);
		await zoomed(call, 1.5, TO_THE_FOOT);
		const s = await call<Across>("pageEdge", "across", "bottom", to, false, true, when);
		await call("margins", "wheel", 0, 1, -3000);
		return { s, back: await call<Painted>("pageEdge", "painted", true), file: await call<string>("pageEdge", "saved") };
	});
	const { s } = made, y = s.line.at(-1)?.[1] ?? NaN, foot = s.edges!.bottom, end = { lift: y - s.lift[1], foot: y - foot, newFoot: y - foot - s.grown };
	const told = JSON.stringify({ to, when, end, row: s.row, long: s.long, grown: s.grown, scrolled: s.scrolled, went: s.went, painted: s.painted });
	console.log(`NEAR THE FOOT ${told}`);
	expect(s.grows, `premise: rows can still grow by themselves as the pen comes down, or none can: ${told}`).toBe(when === "still");
	expect(made.s.strokes, "premise: the stroke from before, the yardstick and this one in the file").toBe(3);
	expect(Math.abs(made.s.grown), "premise: the picture above, px of the note").toBeCloseTo(300, 0);
	const again = await opened(file, async (call) => {
		await zoomed(call, 1.5, []);
		return call<Painted>("pageEdge", "painted", true);
	});
	return { ...made, again, end, told };
}
function seen(...later: Painted[]): void {
	expect(later.map((p) => p.points - p.seen), "SAVED AND NOT ON THE PAGE, points: after a scroll away and back, opened again").toEqual([0, 0]);
	expect(later.map((p) => p.seen - p.painted), "SAVED AND NOT PAINTED, points: after a scroll away and back, opened again").toEqual([0, 0]);
}

it("at 150 percent a picture above gets 300 px lower, near the page's foot, once no row can grow any more: the line ends at that foot, and all of it is painted, now and later", async () => {
	const { s, back, again, end, told } = await underPicture({ higher: [-300] }, "over");
	scrolledUnderPen(s, 1);
	expect(end.foot, `INK UNDER THE PAGE, px of the file past its foot: ${told}`).toBeLessThanOrEqual(0);
	expect(end.foot, `THE LINE ENDED EARLY, px of the file before that place: ${told}`).toBeGreaterThanOrEqual(-20);
	seen(back, again);
}, 180_000);
it("the same while rows can still grow after the zoom: the line is on the row it was begun on, and ends at the foot the page has then", async () => {
	const { s, back, again, end, told } = await underPicture({ higher: [-300] }, "still");
	scrolledUnderPen(s, 1);
	expect(Math.abs(s.row.after - s.row.before), `px of the note its first point is off its place under the row, signed ${s.row.after - s.row.before}: ${told}`).toBeLessThanOrEqual(1);
	expect(end.newFoot, `INK UNDER THE PAGE, px of the file past its new foot: ${told}`).toBeLessThanOrEqual(1);
	expect(end.newFoot, `THE LINE ENDED EARLY, px of the file before that place: ${told}`).toBeGreaterThanOrEqual(-20);
	seen(back, again);
}, 180_000);

it("at 150 percent a picture above gets 300 px higher, near the page's foot, and the page is scrolled 240 px up, once no row can grow any more: the line does not end early", async () => {
	const { s, back, again, end, told } = await underPicture({ higher: [300], by: [-240] }, "over");
	expect(s.lift[1] - s.landedFoot!, "premise: the pen went over the place the foot had").toBeGreaterThan(30);
	whole(s, 1);
	expect(Math.abs(end.lift), `px of the file from where the pen lifted, signed ${end.lift}: ${told}`).toBeLessThanOrEqual(3);
	expect(s.painted.seen, "premise: the line is on the glass at the lift").toBeGreaterThan(10);
	expect(s.painted.seen - s.painted.painted, "SAVED AND NOT PAINTED, points, after the lift").toBe(0);
	seen(back, again);
}, 180_000);
it("the same while rows can still grow after the zoom: the line is whole and on the row it was begun on, and its end is as far from where the pen lifted as that row went down", async () => {
	const { s, back, again, end, told } = await underPicture({ higher: [300], by: [-240] }, "still"), off = s.row.after - s.row.before, long = s.long.line - s.long.pen;
	expect(Math.abs(off), `px of the note its first point is off its place under the row, signed ${off}: ${told}`).toBeLessThanOrEqual(1);
	whole(s, 1);
	expect(Math.abs(long), `px the line is longer than the pen's way over the page, signed ${long}: ${told}`).toBeLessThanOrEqual(3);
	expect(Math.abs(s.row.went - s.grown), `px of the note the row went down the glass, less what the picture grew, signed ${s.row.went - s.grown}: ${told}`).toBeLessThanOrEqual(1);
	expect(Math.abs(end.lift - s.row.went), `px of the file the line ends off the place the pen lifted at, less what the row went down, signed ${end.lift - s.row.went}: ${told}`).toBeLessThanOrEqual(3);
	expect(s.painted.seen - s.painted.painted, "SAVED AND NOT PAINTED, points, after the lift").toBe(0);
	seen(back, again);
}, 180_000);

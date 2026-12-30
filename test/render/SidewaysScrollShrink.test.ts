import { beforeAll, afterAll, it, expect } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { readFileSync, writeFileSync } from "node:fs";
import { chromium, type Browser } from "playwright";
import css from "../../styles.css?raw";
import { EXTENT_CHUNK, SHRINK_SCROLL_IDLE_MS } from "../../src/inline/SurfaceExtent";

declare const process: { env: Record<string, string | undefined> };
let browser: Browser, script: string;
const evidence: unknown[] = [];

beforeAll(async () => {
	const plants: [string, string, string, string][] = [];
	if (process.env.HW_SIDEWAYS_PLANT_NO_FLOOR) plants.push(["no-floor", "InkOverlayBand", "floor = Math.max(floor, onScreenFloorX(view));", "floor = Math.max(floor, 0);"]);
	if (process.env.HW_SIDEWAYS_PLANT_NO_RELEASE_GUARD) plants.push(["no-release-guard", "InkOverlayBand", "if (Math.max(scroller.clientWidth, spacerRight) < scroller.scrollLeft + scroller.clientWidth) return;", ""]);
	if (process.env.HW_SIDEWAYS_PLANT_STEP_WHILE_SCROLLING) plants.push(["step-while-scrolling", "InkOverlayBand", "if (this.shrinkStepped.get(path) === due && !force) return granted;", ""]);
	if (process.env.HW_SIDEWAYS_PLANT_NO_HOLD) plants.push(["no-hold", "SurfaceExtent", "drewInk(path: string, strokes: readonly InkStroke[]): void {", "drewInk(path: string, strokes: readonly InkStroke[]): void { return;"]);
	if (process.env.HW_SIDEWAYS_PLANT_NO_CLEAR_WITH_CANVAS) plants.push(["no-clear-with-canvas", "InkOverlayBand", "if (this.canvasMode && !clearing) {", "if (this.canvasMode) {"]);
	const applied = new Set<string>();
	const b = await build({ entryPoints: [fileURLToPath(new URL("./sidewaysScrollPage.ts", import.meta.url))], bundle: true, write: false, format: "iife", platform: "browser", target: "es2022",
		alias: { obsidian: fileURLToPath(new URL("./iphoneObsidianStub.ts", import.meta.url)) },
		plugins: plants.length ? [{ name: "sideways-plants", setup(builder) {
			builder.onLoad({ filter: /src[\\/]inline[\\/](InkOverlay|InkOverlayBand|SurfaceExtent)\.ts$/ }, args => {
				let text = readFileSync(args.path, "utf8");
				for (const [name, file, from, to] of plants) {
					if (!args.path.replace(/\\/g, "/").endsWith(`/${file}.ts`)) continue;
					if (text.split(from).length !== 2) throw new Error(`plant ${name}: anchor not found exactly once`);
					text = text.replace(from, to);
					applied.add(name);
				}
				return { contents: text, loader: "ts" };
			});
		} }] : [] });
	for (const [name] of plants) if (!applied.has(name)) throw new Error(`plant ${name} requested but never applied`);
	// eslint-disable-next-line no-console
	if (plants.length) console.log(`SIDEWAYS PLANTS ${plants.map(p => p[0]).join(",")}`);
	script = b.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
}, 180_000);

afterAll(async () => {
	await browser?.close();
	if (process.env.HW_SIDEWAYS_EVIDENCE) writeFileSync(process.env.HW_SIDEWAYS_EVIDENCE, JSON.stringify(evidence, null, 1));
});

type Snap = { frontierX: number; originLeft: number; fontZoom: number; label: string; left: number; width: number; clientWidth: number; range: number; grant: { x: number; y: number }; strokes: number; extentWrites: number; lefts?: number[]; target?: number; band?: { left: number; top: number; width: number; height: number } | null };

async function scenario(name: string, entry = "sidewaysRun"): Promise<Snap[]> {
	const page = await browser.newPage({ viewport: { width: 500, height: 850 } });
	try {
		const errors: string[] = [];
		page.on("pageerror", e => errors.push(e.message));
		await page.setContent("<!doctype html><html><body></body></html>");
		await page.addStyleTag({ content: css });
		await page.addScriptTag({ content: script });
		const r = await page.evaluate(([fn, n]) => (window as any)[fn](n), [entry, name] as const);
		evidence.push(r);
		expect(errors, `${name}: page errors`).toEqual([]);
		return r.snaps;
	} finally {
		await page.close();
	}
}

const at = (snaps: Snap[], label: string) => { const s = snaps.find(k => k.label === label); if (!s) throw Error(`no snap "${label}"`); return s; };
const show = (s: unknown) => JSON.stringify(s);

const MARGIN = 120;
const inset = (s: Snap) => (s.clientWidth - (s.originLeft + s.frontierX * s.fontZoom)) / s.fontZoom;
type Placement = { reset: { strokes: number; width: number; clientWidth: number; grantX: number }; aim: number; inset: number; points: number[]; grantX: number };

function expectPlacedFromClean(drawn: Snap, nominal: number) {
	const attempts = (drawn as Snap & { attempts?: Placement[] }).attempts ?? [];
	expect(attempts.length, `premise: the placements are logged ${show(attempts)}`).toBeGreaterThan(0);
	for (const a of attempts) {
		expect(a.reset.strokes, `premise: no ink before each placement ${show(attempts)}`).toBe(0);
		expect(a.reset.width, `premise: no sideways range before each placement ${show(attempts)}`).toBe(a.reset.clientWidth);
		expect(a.reset.grantX, `premise: no sideways grant before each placement ${show(attempts)}`).toBe(0);
	}
	expect(Math.abs(inset(drawn) - nominal), `premise: the stroke ends within 10 px of ${nominal} note px in, after ${attempts.length} of at most 5 placements ${show(attempts)}`).toBeLessThanOrEqual(10);
}

it("INFINITE CANVAS OFF, A STROKE ENDING 100 NOTE PX INSIDE THE RIGHT EDGE: no sideways room, and the view stays put", async () => {
	const snaps = await scenario("near-edge-100");
	const reset = at(snaps, "reset"), drawn = at(snaps, "drawn"), still = at(snaps, "still");
	expect(reset.grant.x, `premise: no sideways room before the stroke ${show(reset)}`).toBe(0);
	expect(drawn.strokes, `premise: the stroke landed ${show(drawn)}`).toBe(1);
	expectPlacedFromClean(drawn, 100);
	expect(inset(drawn), `premise: the stroke ends inside the margin, about 100 note px in ${show(drawn)}`).toBeGreaterThan(60);
	expect(inset(drawn), `premise: the stroke ends inside the margin, about 100 note px in ${show(drawn)}`).toBeLessThan(MARGIN);
	expect(drawn.grant.x, `no x grant: ink near the edge adds no room ${show(drawn)}`).toBe(0);
	expect(drawn.range, `no horizontal scroll range ${show(drawn)}`).toBeLessThanOrEqual(0);
	expect(still.range, `and none a moment later ${show(still)}`).toBeLessThanOrEqual(0);
	expect([drawn.left, still.left], "scrollLeft does not move").toEqual([0, 0]);
	expect(still.width, "and the page stays that wide").toBe(drawn.width);
});

it("INFINITE CANVAS OFF, CONTROL: a stroke ending 200 note px inside the right edge grants no sideways room", async () => {
	const snaps = await scenario("near-edge-200");
	const drawn = at(snaps, "drawn"), still = at(snaps, "still");
	expect(drawn.strokes, `premise: the stroke landed ${show(drawn)}`).toBe(1);
	expectPlacedFromClean(drawn, 200);
	expect(inset(drawn), `premise: the stroke ends outside the margin, about 200 note px in ${show(drawn)}`).toBeGreaterThan(MARGIN + 40);
	expect(drawn.grant.x, `no x grant ${show(drawn)}`).toBe(0);
	expect(drawn.range, `no horizontal scroll range ${show(drawn)}`).toBeLessThanOrEqual(0);
	expect(still.range, `and none a moment later ${show(still)}`).toBeLessThanOrEqual(0);
});

it("INFINITE CANVAS OFF: a stroke drawn right up to the pane's right edge grants no sideways room", async () => {
	const snaps = await scenario("edge-off");
	const drawn = at(snaps, "drawn near the right edge"), still = at(snaps, "still");
	expect(drawn.strokes, `premise: the stroke landed ${show(drawn)}`).toBe(1);
	expect(drawn.grant.y, `premise: the vertical grant still comes (writing room) ${show(drawn)}`).toBeGreaterThan(0);
	expect(inset(drawn), `premise: the stroke ends within the margin ${show(drawn)}`).toBeLessThan(MARGIN);
	expect(drawn.grant.x, `no x grant ${show(drawn)}`).toBe(0);
	expect(drawn.range, `no horizontal scroll range ${show(drawn)}`).toBeLessThanOrEqual(0);
	expect(still.range, `and none a moment later ${show(still)}`).toBeLessThanOrEqual(0);
});

it("INFINITE CANVAS OFF: a stroke drawn on past the pane's right edge grants no sideways room (HW_SIDEWAYS_PLANT_NO_HOLD turns it red)", async () => {
	const snaps = await scenario("edge-past-off");
	const drawn = at(snaps, "drawn past the right edge"), still = at(snaps, "still");
	expect(drawn.strokes, `premise: the stroke landed ${show(drawn)}`).toBe(1);
	expect(inset(drawn), `premise: the stroke ends past the pane's right edge ${show(drawn)}`).toBeLessThan(-20);
	expect(drawn.grant.x, `no x grant: ink drawn here adds no room ${show(drawn)}`).toBe(0);
	expect(drawn.range, `no horizontal scroll range ${show(drawn)}`).toBeLessThanOrEqual(0);
	expect(still.grant.x, `nor a moment later ${show(still)}`).toBe(0);
	expect(still.range, `and no range a moment later ${show(still)}`).toBeLessThanOrEqual(0);
});

type Placed = Snap & { zoom: number; inkRight: number | null };

function expectRoomReachesTheInk(placed: Placed, back: Placed, end: Placed) {
	expect(placed.strokes, `premise: the stroke landed ${show(placed)}`).toBe(1);
	expect(back.zoom, `premise: back at 100% ${show(back)}`).toBeCloseTo(1, 6);
	expect(back.inkRight ?? 0, `premise: the ink now reaches past the pane's right edge ${show(back)}`).toBeGreaterThan(back.clientWidth);
	expect(back.grant.x, `sideways room is granted ${show(back)}`).toBeGreaterThan(0);
	expect(back.range, `and can be scrolled into ${show(back)}`).toBeGreaterThan(0);
	expect(end.left + end.clientWidth, `scrolled to the end, the view reaches the ink's end ${show(end)}`).toBeGreaterThanOrEqual(end.inkRight ?? Infinity);
	expect(end.width, `the room stops within two chunks past the ink ${show(end)}`).toBeLessThanOrEqual((end.inkRight ?? 0) + 2 * EXTENT_CHUNK + 1);
}

it("PANE NARROWED: a stroke near the right edge of a wide pane gives the note sideways room once the pane is narrowed", async () => {
	const snaps = (await scenario("narrowed-pane-edge-ink")) as Placed[];
	expectRoomReachesTheInk(at(snaps, "drawn near the right edge of a wide pane") as Placed, at(snaps, "back at 100%") as Placed, at(snaps, "scrolled right to the end") as Placed);
});

it("INFINITE CANVAS ON: the same stroke still grants sideways room", async () => {
	const snaps = await scenario("edge-on");
	const drawn = at(snaps, "drawn near the right edge");
	expect(drawn.strokes, `premise: the stroke landed ${show(drawn)}`).toBe(1);
	expect(drawn.grant.x, `x grant ${show(drawn)}`).toBeGreaterThan(0);
	expect(drawn.range, `horizontal scroll range ${show(drawn)}`).toBeGreaterThan(0);
});

function expectShrinkWithoutJump(snaps: Snap[], strokesLeft: number, before = "seeded far right", after = "removed, still scrolled out") {
	const seeded = at(snaps, before), out = at(snaps, "scrolled out"), removed = at(snaps, after);
	const home = at(snaps, "scrolled home"), still = at(snaps, "home, still");
	expect(seeded.range, `premise: there is sideways room to begin with ${show(seeded)}`).toBeGreaterThan(0);
	expect(out.left, `premise: scrolled out into the range ${show(out)}`).toBeGreaterThan(0);
	expect(out.width - out.left - out.clientWidth, `premise: part of the range is off screen to the right ${show(out)}`).toBeGreaterThan(0);
	expect(removed.strokes, `premise: the ink is as expected ${show(removed)}`).toBe(strokesLeft);
	expect(removed.left, `scrollLeft did not move ${show(removed)}`).toBe(out.left);
	expect((removed.lefts ?? []).every(l => l === out.left), `no scroll event moved it either ${show(removed)}`).toBe(true);
	expect(removed.width, `the range still covers what is on screen ${show(removed)}`).toBeGreaterThanOrEqual(removed.left + removed.clientWidth);
	expect(removed.width, `the part off screen to the right is gone ${show({ out, removed })}`).toBeLessThan(out.width);
	expect(removed.grant.y, `the vertical grant is untouched ${show({ out, removed })}`).toBe(out.grant.y);
	const partway = at(snaps, "partway home");
	expect(partway.left, `the scroll landed where it was sent ${show(partway)}`).toBe(partway.target);
	expect((partway.lefts ?? []).every(l => l === partway.target), `and nothing moved it after ${show(partway)}`).toBe(true);
	expect(partway.width, `the range still covers what is on screen ${show(partway)}`).toBeGreaterThanOrEqual(partway.left + partway.clientWidth);
	expect(partway.width, `what the view left is gone ${show({ removed, partway })}`).toBeLessThan(removed.width);
	expect(home.left, `premise: back at the left edge ${show(home)}`).toBe(0);
	expect(home.grant.x, `no x grant once home ${show(home)}`).toBe(0);
	expect(home.range, `no horizontal scroll range once home ${show(home)}`).toBeLessThanOrEqual(0);
	expect(still.range, `and none a moment later ${show(still)}`).toBeLessThanOrEqual(0);
}

it("TURNING INFINITE CANVAS OFF while scrolled out: the room scrolling made shrinks with no scroll jump, and is gone once home", async () => {
	expectShrinkWithoutJump(await scenario("canvas-off-scrolled"), 0, "infinite canvas on", "infinite canvas off, still scrolled out");
});

it("TURNING INFINITE CANVAS OFF keeps the room ink past the pane needs", async () => {
	const snaps = await scenario("canvas-off-far-ink");
	const on = at(snaps, "infinite canvas on"), off = at(snaps, "infinite canvas off"), far = at(snaps, "scrolled to the far ink");
	expect(on.strokes, `premise: the far ink is there ${show(on)}`).toBe(2);
	expect(off.range, `sideways room is still there ${show(off)}`).toBeGreaterThan(0);
	expect(far.left + far.clientWidth, `the far ink can still be scrolled to ${show(far)}`).toBeGreaterThanOrEqual(1542);
});

it("TWO PANES on one note: Delete all ink in the pane at home does not move the pane scrolled out, and both lose the room once home", async () => {
	const snaps = await scenario("", "sidewaysTwoPanes");
	const out = at(snaps, "out: scrolled out"), removed = at(snaps, "out: removed, still scrolled out");
	const outHome = at(snaps, "out: scrolled home"), home = at(snaps, "home: after out went home");
	expect(out.left, `premise: one pane is scrolled out ${show(out)}`).toBeGreaterThan(0);
	expect(removed.strokes, `premise: the ink is gone ${show(removed)}`).toBe(0);
	expect(removed.left, `the scrolled-out pane did not move ${show(removed)}`).toBe(out.left);
	expect((removed.lefts ?? []).every(l => l === out.left), `no scroll event moved it either ${show(removed)}`).toBe(true);
	expect(removed.width, `its range still covers what it shows ${show(removed)}`).toBeGreaterThanOrEqual(removed.left + removed.clientWidth);
	expect(outHome.range, `no sideways room in the pane that went home ${show(outHome)}`).toBeLessThanOrEqual(0);
	expect(home.range, `none in the other pane either ${show(home)}`).toBeLessThanOrEqual(0);
});

it("DELETE ALL INK while scrolled out: the range shrinks with no scroll jump, and is gone once home", async () => {
	expectShrinkWithoutJump(await scenario("far-delete-all"), 0);
});

it("BAND MARGIN: with the band's sideways margin in place at the shrink, the range is still gone once home", async () => {
	const snaps = await scenario("far-delete-all");
	const out = at(snaps, "scrolled out"), removed = at(snaps, "removed, still scrolled out"), home = at(snaps, "home, still");
	expect(out.band && out.band.width, `premise: the band carries a sideways margin before the shrink ${show(out)}`).toBeGreaterThan(out.clientWidth);
	expect(removed.band && removed.band.width, `premise: and still at the shrink ${show(removed)}`).toBeGreaterThan(removed.clientWidth);
	expect(home.range, `no horizontal scroll range once home ${show(home)}`).toBeLessThanOrEqual(0);
	expect(home.band && home.band.width, `the band gave up its margin ${show(home)}`).toBe(home.clientWidth);
});

it("BAND MARGIN PLANT: without the release, the band's margin holds the range after the grant is gone", async () => {
	const snaps = await scenario("far-band-plant");
	const removed = at(snaps, "removed, still scrolled out"), home = at(snaps, "home, still");
	expect(removed.band && removed.band.width, `premise: the band carries a sideways margin at the shrink ${show(removed)}`).toBeGreaterThan(removed.clientWidth);
	expect(home.grant.x, `premise: the grant itself is gone ${show(home)}`).toBe(0);
	expect(home.range, `PLANT: a margin's width of range is left behind ${show(home)}`).toBeGreaterThan(0);
	expect(home.band ? home.band.width - home.clientWidth : 0, `PLANT: exactly the band's margin holds it ${show(home)}`).toBeGreaterThanOrEqual(home.range);
});

it("ERASE the far stroke while scrolled out: the same, from the ink that is left", async () => {
	expectShrinkWithoutJump(await scenario("far-erase"), 1);
});

it("SCROLLING LEFT THROUGH A HELD SHRINK: continuous frame to frame, never under the view, and the shrink steps only once the scroll is quiet", async () => {
	const snaps = await scenario("far-held-scroll-left");
	const removed = at(snaps, "removed, still scrolled out"), during = at(snaps, "scrolled left, frame by frame") as Snap & { perFrame: (Snap & { sent: number; t: number })[] };
	const quiet = at(snaps, "scroll quiet"), home = at(snaps, "home, still");
	expect(removed.strokes, `premise: the ink is gone ${show(removed)}`).toBe(0);
	expect(removed.grant.x, `premise: the view is holding part of the grant ${show(removed)}`).toBeGreaterThan(0);
	expect(during.perFrame.length, "premise: twenty scrolled frames").toBe(20);
	let quietYet = false, scrolledFrames = 0;
	during.perFrame.forEach((f, i) => {
		if (i > 0 && f.t - during.perFrame[i - 1]!.t >= SHRINK_SCROLL_IDLE_MS) quietYet = true;
		expect(f.left, `every frame lands where it was sent ${show(f)}`).toBe(f.sent);
		expect(f.width, `the range covers the view on every frame ${show(f)}`).toBeGreaterThanOrEqual(f.left + f.clientWidth);
		if (!quietYet) { scrolledFrames++; expect(f.grant.x, `the held shrink does not step while scrolling ${show({ removed, f })}`).toBe(removed.grant.x); }
	});
	expect(scrolledFrames, "premise: most frames came inside the quiet window").toBeGreaterThanOrEqual(10);
	expect(quiet.left, `the quiet step does not move the view ${show({ during, quiet })}`).toBe(during.left);
	expect(quiet.grant.x, `once quiet, the held shrink steps down ${show({ removed, quiet })}`).toBeLessThan(removed.grant.x);
	expect(quiet.width, `and still covers the view ${show(quiet)}`).toBeGreaterThanOrEqual(quiet.left + quiet.clientWidth);
	expect(home.range, `no sideways room once home ${show(home)}`).toBeLessThanOrEqual(0);
});

it("INFINITE CANVAS ON, DELETE ALL INK scrolled out: no jump, and once home the room is a fresh note's; scrolling right still extends it", async () => {
	const fresh = at(await scenario("ic-on-fresh"), "fresh");
	const snaps = await scenario("far-ic-on-delete-all");
	const seeded = at(snaps, "seeded far right"), out = at(snaps, "scrolled out"), removed = at(snaps, "removed, still scrolled out");
	const partway = at(snaps, "partway home"), home = at(snaps, "home, still"), again = at(snaps, "scrolled right again");
	expect(fresh.grant.x, `premise: Infinite Canvas starts a note with sideways room ${show(fresh)}`).toBeGreaterThan(0);
	expect(seeded.grant.x, `premise: the far ink holds more than a fresh note ${show({ fresh, seeded })}`).toBeGreaterThan(fresh.grant.x);
	expect(out.left, `premise: scrolled out ${show(out)}`).toBeGreaterThan(0);
	expect(removed.strokes, `premise: all ink deleted ${show(removed)}`).toBe(0);
	expect(removed.left, `scrollLeft did not move ${show(removed)}`).toBe(out.left);
	expect((removed.lefts ?? []).every(l => l === out.left), `no scroll event moved it either ${show(removed)}`).toBe(true);
	expect(removed.width, `the range still covers what is on screen ${show(removed)}`).toBeGreaterThanOrEqual(removed.left + removed.clientWidth);
	expect(removed.width, `the part off screen to the right is gone ${show({ out, removed })}`).toBeLessThan(out.width);
	expect(removed.grant.y, `the vertical grant is untouched ${show({ out, removed })}`).toBe(out.grant.y);
	expect(partway.left, `the scroll home landed where it was sent ${show(partway)}`).toBe(partway.target);
	expect(partway.width, `the range covers the view partway home ${show(partway)}`).toBeGreaterThanOrEqual(partway.left + partway.clientWidth);
	expect(home.grant.x, `once home the sideways room is a fresh Infinite Canvas note's ${show({ fresh, home })}`).toBe(fresh.grant.x);
	expect(home.range, `and so is the range ${show({ fresh, home })}`).toBe(fresh.range);
	expect(again.range, `scrolling right still extends the page ${show({ home, again })}`).toBeGreaterThan(home.range);
});

it("INFINITE CANVAS ON, ERASE the far stroke: the room stays, as before (only Delete all ink clears it)", async () => {
	const snaps = await scenario("far-ic-on-erase");
	const out = at(snaps, "scrolled out"), removed = at(snaps, "removed, still scrolled out"), home = at(snaps, "home, still");
	expect(removed.strokes, `premise: the far stroke is erased ${show(removed)}`).toBe(1);
	expect(removed.left, `scrollLeft did not move ${show(removed)}`).toBe(out.left);
	expect(home.grant.x, `the sideways room is kept ${show({ out, home })}`).toBeGreaterThanOrEqual(out.grant.x);
});

it("INFINITE CANVAS ON, UNDO Delete all ink: the ink comes back and so does the room to reach it", async () => {
	const snaps = await scenario("far-ic-on-undo-delete");
	const undone = at(snaps, "undone"), again = at(snaps, "scrolled right again");
	expect(undone.strokes, `premise: undo restored both strokes ${show(undone)}`).toBe(2);
	expect(again.left + again.clientWidth, `the far ink can be scrolled to again ${show(again)}`).toBeGreaterThanOrEqual(1542);
});

it("DELETE ALL INK WITH INFINITE CANVAS ON, THEN OFF: the sideways room goes to nothing; the vertical room stays", async () => {
	const fresh = at(await scenario("ic-on-fresh"), "fresh");
	const snaps = await scenario("far-ic-on-delete-all-then-off");
	const cleared = at(snaps, "cleared, infinite canvas on"), off = at(snaps, "infinite canvas off"), still = at(snaps, "off, still");
	expect(cleared.strokes, `premise: all ink deleted ${show(cleared)}`).toBe(0);
	expect(cleared.grant.x, `with Infinite Canvas on the room is a fresh note's ${show({ fresh, cleared })}`).toBe(fresh.grant.x);
	expect(off.grant.x, `Infinite Canvas off: no sideways grant ${show(off)}`).toBe(0);
	expect(off.range, `and no sideways range ${show(off)}`).toBeLessThanOrEqual(0);
	expect(still.range, `nor a moment later ${show(still)}`).toBeLessThanOrEqual(0);
	expect(off.grant.y, `the vertical grant is untouched ${show({ cleared, off })}`).toBe(cleared.grant.y);
});

it("LASSO DELETE the far stroke while scrolled out: the same", async () => {
	expectShrinkWithoutJump(await scenario("far-lasso-delete"), 1);
});

it("UNDO the delete: the far ink comes back and so does its room", async () => {
	const snaps = await scenario("far-undo-delete");
	const undone = at(snaps, "undone"), home = at(snaps, "home, still");
	expect(undone.strokes, `premise: undo restored both strokes ${show(undone)}`).toBe(2);
	expect(home.grant.x, `x grant back ${show(home)}`).toBeGreaterThan(0);
	expect(home.range, `horizontal scroll range back ${show(home)}`).toBeGreaterThan(0);
});

it.each(["chunked-growth-on", "chunked-growth-off"])("%s: twelve strokes marching right grow the grant in chunks, never back and forth", async (name) => {
	const snaps = (await scenario(name)).filter(s => s.label.startsWith("stroke "));
	expect(snaps.at(-1)!.strokes, `premise: all twelve landed ${show(snaps.at(-1))}`).toBe(12);
	let changes = 0;
	for (let i = 1; i < snaps.length; i++) {
		const a = snaps[i - 1]!, b = snaps[i]!;
		expect(b.grant.x, `x never shrinks while writing ${show({ a, b })}`).toBeGreaterThanOrEqual(a.grant.x);
		expect(b.grant.y, `y never shrinks while writing ${show({ a, b })}`).toBeGreaterThanOrEqual(a.grant.y);
		expect(b.width, `scrollWidth never shrinks while writing ${show({ a, b })}`).toBeGreaterThanOrEqual(a.width);
		if (b.grant.x !== a.grant.x || b.grant.y !== a.grant.y) changes++;
	}
	expect(changes, `a chunked grant changes a few times, not per stroke ${show(snaps.map(s => s.grant))}`).toBeLessThanOrEqual(3);
	if (name.endsWith("-off")) for (const s of snaps) expect(s.grant.x, `no x grant (inset ${inset(s)}) ${show(s.grant)}`).toBe(0);
});

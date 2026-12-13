/**
 * PDF pinch lift ease: a pinch out that ends where no scroll can hold the point under the fingers. The page stays where
 * the fingers left it at the lift, then eases to where the clamped scroll holds it; nothing jumps at the commit.
 *
 * The page (test/render/pdfPinchLiftEasePage.ts) is the real controller and pinch bridge over a stand-in viewer whose
 * zoom is our model of pdf.js. Cell 3 pinches out from 100% to about 40% near the foot of page 1, right of its centre,
 * scrolled 300 px down: at 40% no scroll holds that point. Cell 3b makes the same pinch on page 3's centre column,
 * scrolled 1700 px down, where the scroll can hold it. Frames are read at the paint point.
 *
 * 1. Cell 3: the point moves at most 2 px in the first frame after the lift.
 * 2. Cell 3: it then rests where the clamped scroll holds, within 1 px, with no transform left, by 700 ms after the
 *    lift; no frame is more than 0.5 px farther from rest than the one before.
 * 3. Cell 3b: the point stays within 0.1 px of the fingers' centre after the lift, and no frame after it is eased.
 * 4. Cell 3 with ink drawn first: in every eased frame our ink shows within 1 px of its page points.
 * 5. Cell 3, then a pen stroke, a finger or a wheel while the ease runs: the page is at rest when the contact arrives
 *    and when a pen sample is mapped, and the stroke's ink shows within 1 px of where the pen touched.
 *
 * PDF_LIFT_EASE_EVIDENCE names a folder for each cell's full frame log (JSON).
 */
import { afterAll, beforeAll, expect, it } from "vitest";
import { build } from "esbuild";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Browser, CDPSession, Page } from "playwright";
import { launch, stylesCss } from "./harness";
import type { FrameRead } from "./pdfPinchLiftEasePage";
declare const process: { env: Record<string, string | undefined> };

type Pt = { x: number; y: number };
type Log = { frames: FrameRead[]; liftAt: number | null; probes: Array<{ type: string; t: number; transform: string }>; mapped: Array<{ t: number; transform: string }>; strokes: number };

const CELL3 = { c: { x: 650, y: 430 }, top: 300 };
const CELL3B = { c: { x: 500, y: 430 }, top: 1700 };
/** The note page's bounce plus 200 ms. */
const REST_BY_MS = 700;
/** Inside page 1 both where the ease holds it and where it rests, in cell 3 at about 40%. */
const PEN = { a: { x: 480, y: 250 }, b: { x: 540, y: 250 } };

let browser: Browser, bundle: string;
beforeAll(async () => {
	const result = await build({
		entryPoints: [fileURLToPath(new URL("./pdfPinchLiftEasePage.ts", import.meta.url))],
		bundle: true,
		write: false,
		format: "iife",
		platform: "browser",
		target: "es2022",
		keepNames: true,
		alias: { obsidian: fileURLToPath(new URL("../obsidian-stub.ts", import.meta.url)) },
	});
	bundle = result.outputFiles[0]!.text;
	browser = await launch();
}, 120_000);
afterAll(async () => {
	await browser?.close();
});

async function open(startTop: number): Promise<{ page: Page; cdp: CDPSession; errors: string[]; close: () => Promise<void> }> {
	const context = await browser.newContext({ viewport: { width: 1200, height: 900 }, deviceScaleFactor: 1, hasTouch: true });
	const page = await context.newPage();
	const errors: string[] = [];
	page.on("pageerror", (e) => errors.push(String(e.message).slice(0, 200)));
	await page.setContent("<!doctype html><html><body style='margin:0'></body></html>");
	await page.addStyleTag({ content: stylesCss() });
	await page.addScriptTag({ content: bundle });
	await page.evaluate((t) => window.pdfLiftEase.open(t), startTop);
	const cdp = await context.newCDPSession(page);
	return { page, cdp, errors, close: () => context.close() };
}

const frame = (p: Page, n = 1) => p.evaluate((k) => window.pdfLiftEase.frames(k), n);
const dist = (a: Pt | null, b: Pt | null): number => (a && b ? Math.hypot(a.x - b.x, a.y - b.y) : Infinity);

/** Two fingers from `from` px apart to `to` about c (400 to 160 by default), a frame a move, then lifted. The reader runs from before the touch. */
async function pinchLift(p: Page, cdp: CDPSession, c: Pt, from = 400, to = 160): Promise<void> {
	const pts = (sp: number) => [
		{ x: c.x - sp / 2, y: c.y, id: 1, radiusX: 4, radiusY: 4, force: 0.5 },
		{ x: c.x + sp / 2, y: c.y, id: 2, radiusX: 4, radiusY: 4, force: 0.5 },
	];
	expect(await p.evaluate(([x, y]) => window.pdfLiftEase.pin(x, y), [c.x, c.y] as const), "premise: the fingers' centre is on a page").not.toBeNull();
	await p.evaluate(() => window.pdfLiftEase.start());
	await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: pts(from) } as never);
	await frame(p);
	for (let i = 1; i <= 24; i++) {
		await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: pts(from + ((to - from) * i) / 24) } as never);
		await frame(p);
	}
	await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] } as never);
}

async function settleAndStop(p: Page): Promise<Log> {
	await frame(p, 4);
	await p.waitForTimeout(REST_BY_MS + 100);
	await frame(p, 2);
	return (await p.evaluate(() => window.pdfLiftEase.stop())) as Log;
}

/** Index of the first frame painted after the lift. */
function firstAfter(log: Log): number {
	expect(log.liftAt, "premise: the lift was heard").not.toBeNull();
	const i = log.frames.findIndex((f) => f.t > log.liftAt!);
	expect(i, "premise: frames on both sides of the lift").toBeGreaterThan(0);
	return i;
}

/** The point's move in the first frame after the lift, and the largest move between any two frames. */
function moves(log: Log): { first: number; most: number } {
	const i = firstAfter(log);
	let most = 0;
	for (let k = 1; k < log.frames.length; k++) most = Math.max(most, dist(log.frames[k]!.p, log.frames[k - 1]!.p));
	return { first: dist(log.frames[i]!.p, log.frames[i - 1]!.p), most };
}

const eased = (f: FrameRead): boolean => f.transform.startsWith("translate");

function keep(cell: string, rec: Record<string, unknown>, log: Log): void {
	console.log(`[LIFTEASE ${cell}] ${JSON.stringify(rec)}`);
	const dir = process.env.PDF_LIFT_EASE_EVIDENCE;
	if (dir) writeFileSync(`${dir}/${cell}.json`, JSON.stringify({ ...rec, log }, null, 1));
}

it("1, cell 3: the point under the fingers moves at most 2 px in the first frame after the lift", async () => {
	const s = await open(CELL3.top);
	try {
		await pinchLift(s.page, s.cdp, CELL3.c);
		const log = await settleAndStop(s.page);
		const m = moves(log);
		const end = log.frames[log.frames.length - 1]!;
		keep("b1-cell3", { m, endScale: end.scale, miss: dist(end.p, CELL3.c), errors: s.errors }, log);
		expect(end.scale, "premise: the pinch zoomed out to about 40%").toBeLessThan(0.6);
		expect(s.errors).toEqual([]);
		expect(m.first, `the point moved ${m.first} px in the first frame after the lift`).toBeLessThanOrEqual(2);
	} finally {
		await s.close();
	}
}, 120_000);

it(`2, cell 3: then rests where the clamped scroll holds, within 1 px, no transform by ${REST_BY_MS} ms, never back out`, async () => {
	const s = await open(CELL3.top);
	try {
		await pinchLift(s.page, s.cdp, CELL3.c);
		const log = await settleAndStop(s.page);
		const i = firstAfter(log);
		const after = log.frames.slice(i);
		const rest = after[after.length - 1]!;
		const restAt = after.findIndex((f, k) => after.slice(k).every((g) => g.transform === ""));
		const restMs = restAt >= 0 ? after[restAt]!.t - log.liftAt! : null;
		const scrolls = new Set(after.map((f) => `${f.top},${f.left}`));
		let worse = 0;
		for (let k = 1; k < after.length; k++) worse = Math.max(worse, dist(after[k]!.p, rest.p) - dist(after[k - 1]!.p, rest.p));
		const wander = restAt >= 0 ? Math.max(...after.slice(restAt).map((f) => dist(f.p, rest.p))) : null;
		const held = dist(log.frames[i]!.p, log.frames[i - 1]!.p);
		keep("b2-cell3", { held, restMs, wander, worse, scrolls: [...scrolls], easedFrames: after.filter(eased).length, errors: s.errors }, log);
		expect(held, "premise: the point was held at the lift").toBeLessThanOrEqual(2);
		expect(restMs, "no transform left").not.toBeNull();
		expect(restMs!, "at rest by the bounce's time plus 200 ms").toBeLessThanOrEqual(REST_BY_MS);
		expect(scrolls.size, `the scroll is the clamped one throughout: ${[...scrolls].join(" ")}`).toBe(1);
		expect(wander!, "rests within 1 px").toBeLessThanOrEqual(1);
		expect(worse, "no frame more than 0.5 px farther from rest than the one before").toBeLessThanOrEqual(0.5);
	} finally {
		await s.close();
	}
}, 120_000);

it("3, cell 3b: a point the scroll can hold stays under the fingers and is not eased", async () => {
	const s = await open(CELL3B.top);
	try {
		await pinchLift(s.page, s.cdp, CELL3B.c);
		const log = await settleAndStop(s.page);
		const i = firstAfter(log);
		const after = log.frames.slice(i);
		const off = Math.max(...after.map((f) => dist(f.p, CELL3B.c)));
		const m = moves(log);
		keep("b3-cell3b", { off, m, easedFrames: after.filter(eased).length, endScale: after[after.length - 1]!.scale, errors: s.errors }, log);
		expect(after[after.length - 1]!.scale, "premise: the pinch zoomed out to about 40%").toBeLessThan(0.6);
		expect(off, "the point under the fingers' centre after the lift").toBeLessThanOrEqual(0.1);
		expect(after.filter(eased).length, "no eased frame").toBe(0);
	} finally {
		await s.close();
	}
}, 120_000);

it("4, cell 3 with ink: in every eased frame the ink shows within 1 px of its page points", async () => {
	const s = await open(CELL3.top);
	try {
		const pts = (await s.page.evaluate(([a, b]) => window.pdfLiftEase.stroke(a, b), [{ x: 610, y: 400 }, { x: 700, y: 400 }] as const)) as Pt[];
		const mid = pts.slice(1, -1);
		const before = (await s.page.evaluate((q) => window.pdfLiftEase.inkAt(q), mid)) as number;
		const n = (await s.page.evaluate((q) => window.pdfLiftEase.track(q), mid)) as number;
		// The pen gate refuses a new touch for 300 ms after the pen (src/input/PalmGate.ts HOVER_TAIL_MS).
		await s.page.waitForTimeout(500);
		await pinchLift(s.page, s.cdp, CELL3.c);
		const log = await settleAndStop(s.page);
		const i = firstAfter(log);
		const after = log.frames.slice(i);
		const easedFrames = after.filter(eased);
		const firstRest = after.find((f) => !eased(f));
		const missing = easedFrames.filter((f) => !(f.ink! > 0)).map((f) => f.t);
		keep("b4-cell3-ink", { before, tracked: n, strokes: log.strokes, easedFrames: easedFrames.length, missing, firstRestInk: firstRest?.ink ?? null, errors: s.errors }, log);
		expect(log.strokes, "premise: the stroke was saved").toBe(1);
		expect(before, "premise: the ink shows at rest before the pinch").toBeGreaterThan(0);
		expect(easedFrames.length, "premise: the ease ran").toBeGreaterThanOrEqual(5);
		expect(missing, "eased frames with no ink within 1 px of its page points").toEqual([]);
		expect(firstRest?.ink ?? 0, "the first frame at rest shows it too").toBeGreaterThan(0);
	} finally {
		await s.close();
	}
}, 120_000);

it.each(["pen", "finger", "wheel"] as const)("5, cell 3: a %s during the ease finds the page at rest", async (kind) => {
	const s = await open(CELL3.top);
	try {
		await pinchLift(s.page, s.cdp, CELL3.c);
		await frame(s.page, 3);
		const mark = (await s.page.evaluate(() => window.pdfLiftEase.mark())) as { t: number; transform: string };
		const easing = mark.transform;
		let ink: number | null = null;
		if (kind === "pen") {
			const pts = (await s.page.evaluate(([a, b]) => window.pdfLiftEase.stroke(a, b), [PEN.a, PEN.b] as const)) as Pt[];
			ink = (await s.page.evaluate((q) => window.pdfLiftEase.inkAt(q), pts.slice(1, -1))) as number;
		} else if (kind === "finger") {
			await s.cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: PEN.a.x, y: PEN.a.y, id: 9, radiusX: 4, radiusY: 4, force: 0.5 }] } as never);
			await frame(s.page);
			await s.cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] } as never);
		} else {
			await s.cdp.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: PEN.a.x, y: PEN.a.y, deltaX: 0, deltaY: 60 } as never);
		}
		await frame(s.page, 2);
		const log = (await s.page.evaluate(() => window.pdfLiftEase.stop())) as Log;
		const type = { pen: "pointerdown", finger: "touchstart", wheel: "wheel" }[kind];
		// Only the contact's own: the pinch's touches and the landing's wheels came before the mark.
		const probe = log.probes.find((q) => q.type === type && q.t >= mark.t) ?? null;
		const mapped = log.mapped.filter((q) => q.t >= mark.t);
		keep(`b5-${kind}`, { mark, probe, mapped: mapped.slice(0, 3), ink, strokes: log.strokes, errors: s.errors }, log);
		expect(easing, "premise: the ease was running before the contact").toMatch(/^translate/);
		expect(probe, `premise: the ${type} reached the page`).not.toBeNull();
		expect(probe!.transform, `the page at rest when the ${type} arrives`).toBe("");
		if (kind === "pen") {
			expect(log.strokes, "premise: the stroke was saved").toBe(1);
			expect(mapped.length, "premise: pen samples were mapped").toBeGreaterThan(0);
			expect(mapped[0]!.transform, "the page at rest when the first sample is mapped").toBe("");
			expect(ink!, "the stroke's ink within 1 px of where the pen touched").toBeGreaterThan(0);
		}
	} finally {
		await s.close();
	}
}, 120_000);

/**
 * The far end: a lift whose scroll the browser clamps at its END (bottom or right), so the hold moves the page up or
 * left. Cell 3c: the cell 3 pinch at the foot of the document, scrolled to the end. Cell 3d: a pinch in from 100% to
 * about 250% right of page 1's centre, where the page outgrows the pane and the scroll stops at its right end. Same
 * measures as 1 and 2: held in the first frame, then at rest where the clamped scroll holds, the scroll never moved.
 */
const FAR = {
	"3c": { c: { x: 650, y: 430 }, top: 99_999, from: 400, to: 160 },
	"3d": { c: { x: 750, y: 430 }, top: 300, from: 160, to: 400 },
} as const;

it.each(["3c", "3d"] as const)("far end, cell %s: held at the lift, then at rest where the clamped scroll holds", async (cell) => {
	const k = FAR[cell];
	const s = await open(k.top);
	try {
		await pinchLift(s.page, s.cdp, k.c, k.from, k.to);
		const log = await settleAndStop(s.page);
		const i = firstAfter(log);
		const after = log.frames.slice(i);
		const rest = after[after.length - 1]!;
		const restAt = after.findIndex((f, n) => after.slice(n).every((g) => g.transform === ""));
		const restMs = restAt >= 0 ? after[restAt]!.t - log.liftAt! : null;
		const scrolls = new Set(after.map((f) => `${f.top},${f.left}`));
		let worse = 0;
		for (let n = 1; n < after.length; n++) worse = Math.max(worse, dist(after[n]!.p, rest.p) - dist(after[n - 1]!.p, rest.p));
		const wander = restAt >= 0 ? Math.max(...after.slice(restAt).map((f) => dist(f.p, rest.p))) : null;
		const held = dist(log.frames[i]!.p, log.frames[i - 1]!.p);
		const lifted = log.frames[i - 1]!;
		keep(`far-${cell}`, { held, restMs, wander, worse, scrolls: [...scrolls], easedFrames: after.filter(eased).length, liftScroll: `${lifted.top},${lifted.left}`, liftAtFingers: dist(lifted.p, k.c), endScale: rest.scale, restOff: dist(rest.p, k.c), errors: s.errors }, log);
		expect(s.errors).toEqual([]);
		expect(held, `the point moved ${held} px in the first frame after the lift`).toBeLessThanOrEqual(2);
		expect(scrolls.size, `the scroll is the clamped one throughout: ${[...scrolls].join(" ")}`).toBe(1);
		expect(restMs, "no transform left").not.toBeNull();
		expect(restMs!, "at rest by the bounce's time plus 200 ms").toBeLessThanOrEqual(REST_BY_MS);
		expect(wander!, "rests within 1 px").toBeLessThanOrEqual(1);
		expect(worse, "no frame more than 0.5 px farther from rest than the one before").toBeLessThanOrEqual(0.5);
	} finally {
		await s.close();
	}
}, 120_000);

/** Cell 3e: the pinch out low on the last page, scrolled to the end, with ink drawn first. */
const CELL3E = { c: { x: 650, y: 720 }, top: 99_999, a: { x: 610, y: 690 }, b: { x: 700, y: 690 } } as const;

it("7, cell 3e: held up at the document's end, the point and the ink stay put, then rest with nothing added to the scroller", async () => {
	const s = await open(CELL3E.top);
	try {
		const children = () => s.page.evaluate(() => document.querySelector(".pdf-viewer-container")!.childElementCount);
		const pts = (await s.page.evaluate(([a, b]) => window.pdfLiftEase.stroke(a, b), [CELL3E.a, CELL3E.b] as const)) as Pt[];
		const mid = pts.slice(1, -1);
		const before = (await s.page.evaluate((q) => window.pdfLiftEase.inkAt(q), mid)) as number;
		const n = (await s.page.evaluate((q) => window.pdfLiftEase.track(q), mid)) as number;
		const atStart = await children();
		// The pen gate refuses a new touch for 300 ms after the pen (src/input/PalmGate.ts HOVER_TAIL_MS).
		await s.page.waitForTimeout(500);
		await pinchLift(s.page, s.cdp, CELL3E.c);
		await frame(s.page, 3);
		const midEase = await children();
		const log = await settleAndStop(s.page);
		const atRest = await children();
		const i = firstAfter(log);
		const after = log.frames.slice(i);
		const rest = after[after.length - 1]!;
		const restAt = after.findIndex((f, k) => after.slice(k).every((g) => g.transform === ""));
		const restMs = restAt >= 0 ? after[restAt]!.t - log.liftAt! : null;
		const scrolls = new Set(after.map((f) => `${f.top},${f.left}`));
		let worse = 0;
		for (let k = 1; k < after.length; k++) worse = Math.max(worse, dist(after[k]!.p, rest.p) - dist(after[k - 1]!.p, rest.p));
		const wander = restAt >= 0 ? Math.max(...after.slice(restAt).map((f) => dist(f.p, rest.p))) : null;
		const held = dist(log.frames[i]!.p, log.frames[i - 1]!.p);
		const hold = /translate\((-?[\d.]+(?:e[-+]?\d+)?)px, (-?[\d.]+(?:e[-+]?\d+)?)px\)/.exec(after[0]!.transform);
		const holdY = hold ? Number(hold[2]) : NaN;
		const easedFrames = after.filter(eased);
		const firstRest = after.find((f) => !eased(f));
		const missing = easedFrames.filter((f) => !(f.ink! > 0)).map((f) => f.t);
		const lifted = log.frames[i - 1]!;
		keep("far-3e", { held, hold: hold ? [Number(hold[1]), holdY] : null, restMs, wander, worse, scrolls: [...scrolls], liftScroll: `${lifted.top},${lifted.left}`, children: { atStart, midEase, atRest }, before, tracked: n, strokes: log.strokes, easedFrames: easedFrames.length, missing, firstRestInk: firstRest?.ink ?? null, endScale: rest.scale, errors: s.errors }, log);
		expect(s.errors).toEqual([]);
		expect(log.strokes, "premise: the stroke was saved").toBe(1);
		expect(before, "premise: the ink shows at rest before the pinch").toBeGreaterThan(0);
		expect(rest.scale, "premise: the pinch zoomed out to about 40%").toBeLessThan(0.6);
		expect(held, `the point moved ${held} px in the first frame after the lift`).toBeLessThanOrEqual(2);
		expect(holdY, `premise: held up (y below 0), the scroll clamped at its end: ${after[0]!.transform}`).toBeLessThan(0);
		expect(midEase, "premise: while held the scroller holds one added element").toBe(atStart + 1);
		expect(`${after[0]!.top},${after[0]!.left}`, "the scroll in the lift's first frame is the one it rests at").toBe(`${rest.top},${rest.left}`);
		expect(scrolls.size, `the scroll is the clamped one throughout: ${[...scrolls].join(" ")}`).toBe(1);
		expect(restMs, "no transform left").not.toBeNull();
		expect(restMs!, "at rest by the bounce's time plus 200 ms").toBeLessThanOrEqual(REST_BY_MS);
		expect(wander!, "rests within 1 px").toBeLessThanOrEqual(1);
		expect(worse, "no frame more than 0.5 px farther from rest than the one before").toBeLessThanOrEqual(0.5);
		expect(easedFrames.length, "premise: the ease ran").toBeGreaterThanOrEqual(5);
		expect(missing, "eased frames with no ink within 1 px of its page points").toEqual([]);
		expect(firstRest?.ink ?? 0, "the first frame at rest shows it too").toBeGreaterThan(0);
		expect(atRest, "at rest the scroller holds no added element").toBe(atStart);
	} finally {
		await s.close();
	}
}, 120_000);

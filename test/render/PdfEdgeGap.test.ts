import { afterAll, beforeAll, expect, it } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { writeFileSync } from "node:fs";
import type { Browser, CDPSession, Page } from "playwright";
import { launch, stylesCss } from "./harness";
import type {} from "./pdfEdgeGapPage";

let browser: Browser, script: string;
beforeAll(async () => {
	const path = (p: string) => fileURLToPath(new URL(p, import.meta.url));
	const result = await build({
		entryPoints: [path("./pdfEdgeGapPage.ts")], bundle: true, write: false, format: "iife",
		platform: "browser", target: "es2022", keepNames: true, alias: { obsidian: path("../obsidian-stub.ts") },
	});
	script = result.outputFiles[0]!.text;
	browser = await launch();
});
afterAll(async () => { await browser?.close(); });

async function run(test: (p: Page, cdp: CDPSession) => Promise<void>, width = 816, deviceScaleFactor = 1) {
	const ctx = await browser.newContext({ viewport: { width, height: 600 }, deviceScaleFactor, hasTouch: true });
	try {
		const p = await ctx.newPage(), errors: string[] = [];
		p.on("pageerror", err => errors.push(err.message));
		await p.setContent("<!doctype html><html><body style='margin:0'></body></html>");
		await p.addStyleTag({ content: stylesCss() });
		await p.addScriptTag({ content: script });
		await test(p, await ctx.newCDPSession(p));
		expect(errors).toEqual([]);
	} finally {
		await ctx.close();
	}
}

const frame = (p: Page, n = 1) => p.evaluate(count => window.gapTest.frames(count), n);
const open = (p: Page, mixed = false) => p.evaluate(m => window.gapTest.open({ mixed: m }), mixed);
const zoom = (p: Page, z: number) => p.evaluate(ratio => window.gapTest.zoom(ratio), z);
const state = (p: Page) => p.evaluate(() => window.gapTest.read());
const limits = (p: Page) => p.evaluate(() => window.gapTest.limits());
const at = (p: Page, x: number, y: number) => p.evaluate(pos => window.gapTest.at(pos.x, pos.y), { x, y });

const FIT = 816 / 800;

for (const [z, sides] of [[1.125, [32, 32, 25, 25]], [1.25, [64, 64, 50, 50]], [2, [64, 64, 50, 50]]] as const) {
	it(`rests at all four physical page edges at ${z * 100}% of fit`, () => run(async p => {
		await open(p);
		await zoom(p, z * FIT);
		const measured = await limits(p);
		console.info("gap", z, measured.sides);
		expect(measured.sides).toEqual(sides);
		const pan = await p.evaluate(() => window.gapTest.pan());
		expect(pan).toEqual({ maxX: measured.end.x, maxY: measured.end.y });
	}));
}

it("uses the widest page in a mixed document", () => run(async p => {
	await open(p, true);
	await zoom(p, 2);
	expect((await limits(p)).sides).toEqual([64, 64, 50, 50]);
}));

it("does not change fit or smaller views and gives styles back on unmount", () => run(async p => {
	await p.evaluate(() => window.gapTest.open({ plain: true }));
	const fit = await limits(p);
	await zoom(p, 0.8);
	const small = await limits(p);
	await open(p);
	expect(await limits(p)).toEqual(fit);
	await zoom(p, 2);
	await zoom(p, 0.8);
	await settle(p);
	expect(await limits(p)).toEqual(small);
	await zoom(p, 1);
	expect(await limits(p)).toEqual(fit);
	await zoom(p, 2);
	await at(p, 400, 200);
	const before = await p.evaluate(() => window.gapTest.spot());
	await p.evaluate(() => window.gapTest.unmount());
	expect(await p.evaluate(() => window.gapTest.spot())).toEqual(before);
	expect((await state(p)).style).toBe(fit.start.style);
}));

it("keeps selection, find, page jump and outline targets in view", () => run(async p => {
	for (const z of [1.25 * FIT, 2]) {
		await p.evaluate(() => window.gapTest.open({ plain: true }));
		await zoom(p, z);
		const baseline = await p.evaluate(() => window.gapTest.navigate());
		expect(baseline.selected).toBe("target three");
		expect(baseline.jump).toEqual([0, 0]);
		expect(baseline.outline).toBe(0);
		await open(p);
		await zoom(p, z);
		const landed = await p.evaluate(() => window.gapTest.navigate());
		console.info("navigation", z, landed);
		const { find, center, visible, ...navigation } = landed;
		const { find: old, center: oldCenter, visible: oldVisible, ...original } = baseline;
		expect(navigation).toEqual(original);
		const dx = find[0]! - old[0]!;
		expect(Math.abs(dx)).toBeLessThanOrEqual(64);
		expect(Math.abs(center - 408)).toBeLessThanOrEqual(Math.abs(oldCenter - 408));
		expect(visible && oldVisible).toBe(true);
		expect(find[1]).toBe(old[1]);
		expect.soft((await limits(p)).sides[0]).toBe(64);
	}
}));

it("keeps zoom and edge room in the pop-out after the old window closes", () => run(async source => {
	const opened = source.waitForEvent("popup", { timeout: 15000 });
	await source.evaluate(() => { window.open("about:blank"); });
	const p = await opened, errors: string[] = [];
	p.on("pageerror", e => errors.push(e.message));
	await p.setContent("<!doctype html><html><body style='margin:0'></body></html>");
	await p.addStyleTag({ content: stylesCss() });
	await p.addScriptTag({ content: script });
	await p.evaluate(() => window.gapTest.open({}, window.opener));
	await zoom(p, 2);
	console.info("before move", await state(p));
	const local = await p.evaluate(() => window.gapTest.movePane(window));
	await source.close();
	console.info("after move", local);
	expect(source.isClosed()).toBe(true);

	await at(p, 1e7, 400);
	await p.evaluate(() => {
		const host = document.querySelector(".pdf-viewer-container")!;
		host.addEventListener("wheel", e => e.stopImmediatePropagation(), { once: true, capture: true });
		host.dispatchEvent(new WheelEvent("wheel", { ctrlKey: true, clientX: 200, clientY: 300 }));
	});
	await frame(p, 4);
	await zoom(p, 2.12);
	const button = await settle(p);
	await at(p, 500, 400);
	const before = await p.evaluate(() => window.gapTest.snapshot());
	await p.evaluate(() => window.gapTest.firstFrame(2.4, { x: 400, y: 300 }));
	await settle(p);
	const after = await p.evaluate(() => window.gapTest.snapshot());
	const x = after.left + (400 - before.left) * after.pageWidth / before.pageWidth;
	const y = after.top + (300 - before.top) * after.pageHeight / before.pageHeight;
	console.info("pop-out", { local, right: button.right, x, y, scale: after.scale });
	expect.soft(local).toEqual([true, true]);
	expect.soft(button.right).toBeCloseTo(64, 0);
	expect(after.scale).toBe(2.4);
	expect(Math.hypot(x - 400, y - 300)).toBeLessThanOrEqual(2);
	await p.evaluate(() => window.gapTest.unmount());
	expect(await p.evaluate(() => document.querySelector(".pdf-viewer-container")!.childElementCount)).toBe(1);
	expect(errors).toEqual([]);
}));

async function digest(s: string) {
	const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
	return Array.from(new Uint8Array(bytes), x => x.toString(16).padStart(2, "0")).join("");
}

it("preserves the stored bytes and every painted pixel after zoom and reopen", () => run(async p => {
	const painted = (n: number) => p.evaluate(i => window.gapTest.painted(i), n);
	for (const n of [1, 3]) {
		await open(p);
		const old = await painted(n);
		expect(old.same).toBe(true);
		await zoom(p, 2);
		const enlarged = await painted(n);
		expect(enlarged.same).toBe(true);
		expect(Math.abs(old.center[0]! - 420)).toBeLessThan(1);
		expect(Math.abs(old.center[1]! - (n === 1 ? 158 : 718))).toBeLessThan(1);
		expect(Math.abs(enlarged.center[0]! - 420)).toBeLessThan(1);
		expect(Math.abs(enlarged.center[1]! - (n === 1 ? 158 : 718))).toBeLessThan(1);
		console.info("centroid in points", n, old.center, enlarged.center);
		await zoom(p, 1);
		expect(await painted(n)).toEqual(old);
		await open(p);
		await zoom(p, 2);
		expect(await painted(n)).toEqual(enlarged);
		console.info("ink", n, old.box, enlarged.box, "PNG and store identical", await digest(old.pixels), await digest(enlarged.pixels));
	}
	expect((await limits(p)).sides[1]).toBe(64);
}));

const contact = (x: number, y: number, id = 1) => ({ x, y, id, radiusX: 4, radiusY: 4, force: 0.5 });
const touch = (cdp: CDPSession, type: "touchStart" | "touchMove" | "touchEnd", ...touchPoints: ReturnType<typeof contact>[]) =>
	cdp.send("Input.dispatchTouchEvent", { type, touchPoints });

const trace = (p: Page) => p.evaluate(() => window.gapTest.trace());
const observe = (p: Page, unbound = false) => p.evaluate(off => window.gapTest.observeRouter(off), unbound);
const settle = (p: Page) => p.evaluate(async () => {
	await window.gapTest.frames(3);
	await Promise.all(document.querySelector(".pdfViewer")!.getAnimations().map(a => a.finished));
	await window.gapTest.frames(2);
	return window.gapTest.read();
});

async function drag(p: Page, cdp: CDPSession, x: number, from: number, step: number, count: number) {
	await touch(cdp, "touchStart", contact(x, from));
	for (let i = 1; i <= count; i++) {
		await touch(cdp, "touchMove", contact(x, from + step * i));
		await frame(p);
	}
	return state(p);
}

async function panPath(p: Page, cdp: CDPSession, ratio: number, unbound: boolean) {
	await open(p);
	await zoom(p, ratio);
	await observe(p, unbound);
	await at(p, 200, 320);
	const path = [];
	await touch(cdp, "touchStart", contact(450, 380));
	for (let i = 1; i <= 5; i++) {
		await touch(cdp, "touchMove", contact(450, 380 - 24 * i));
		await frame(p);
		const { x, y } = await state(p);
		path.push([x, y]);
	}
	await touch(cdp, "touchEnd");
	if (ratio === 1) {
		await at(p, 0, 0);
		await drag(p, cdp, 320, 130, 20, 6);
		await touch(cdp, "touchEnd");
	}
	return { path, report: await trace(p) };
}

async function zoomFromPull(p: Page, cdp: CDPSession, wheel: boolean) {
	await open(p);
	await zoom(p, 2);
	await at(p, 400, 0);
	await observe(p);
	const held = await drag(p, cdp, 320, 120, 18, 5);
	expect(held.top).toBeGreaterThan(50);
	if (wheel) {
		await p.evaluate(() => {
			document.querySelector(".pdf-viewer-container")!.dispatchEvent(new WheelEvent("wheel", {
				clientX: 400, clientY: 320, ctrlKey: true, deltaY: -100 * Math.log(1.25),
				bubbles: true, cancelable: true,
			}));
		});
		await frame(p, 3);
	} else {
		await zoom(p, 2.5);
	}
	expect((await trace(p)).active).toEqual(["running"]);
	const rest = await settle(p);
	expect(rest.scale).toBeGreaterThan(2);
	expect((await trace(p)).offset).toBe("none");
	if (wheel) expect(await anchorError(p)).toBeLessThan(1);
	else expect(rest.top).toBe(50);
	await touch(cdp, "touchEnd");
}

async function anchorError(p: Page) {
	return p.evaluate(() => {
		const box = document.querySelector(".page")!.getBoundingClientRect();
		const x = box.x + box.width * (400 + 400 - 64) / 1600;
		const y = box.y + box.height * (320 - 50) / 2100;
		return Math.hypot(x - 400, y - 320);
	});
}

async function pinchFromPull(p: Page, cdp: CDPSession, wheel: boolean) {
	await open(p);
	await zoom(p, 2);
	await at(p, 400, 0);
	await observe(p);
	const held = await drag(p, cdp, 280, 160, 20, 8);
	if (wheel) {
		await p.mouse.move(400, 320);
		await p.mouse.wheel(0, -120);
		await frame(p, 2);
	}
	const interrupted = await trace(p);
	const pair = (d: number) => [contact(400 - d, 320), contact(400 + d, 320, 2)];
	await touch(cdp, "touchStart", ...pair(120));
	const second = await trace(p);
	for (const d of [130, 140, 150, 160]) {
		await touch(cdp, "touchMove", ...pair(d));
		await frame(p);
	}
	await touch(cdp, "touchEnd");
	await p.waitForFunction(() => !document.querySelector<HTMLElement>(".pdfViewer")!.style.transform);
	const rest = await settle(p);
	const drift = await anchorError(p);
	console.info("pinch", { wheel, held: held.top, interrupted, second, drift, scale: rest.scale });
	expect(held.top).toBeGreaterThan(50);
	if (wheel) expect(interrupted.active).toEqual(["running"]);
	else expect(second.releases).toBeGreaterThan(0);
	expect(second.offset).toBe("none");
	expect(rest.scale).toBeGreaterThan(2);
	expect((await trace(p)).offset).toBe("none");
	expect(drift).toBeLessThan(1);
	await frame(p, 3);
	expect(await state(p)).toEqual(rest);
	const sides = (await limits(p)).sides;
	await open(p);
	await zoom(p, rest.scale);
	expect(sides).toEqual((await limits(p)).sides);
	expect(sides[0]).toBe(64);
	expect(sides[2]).toBe(50);
}

const cases: [string, (p: Page, cdp: CDPSession) => Promise<void>][] = [
	["selection at the last page stays exactly where the viewer landed", async p => {
		await open(p);
		await zoom(p, 2);
		const { first, after, visible } = await p.evaluate(() => window.gapTest.landing());
		console.info("landing", first, after);
		expect(visible).toBe(true);
		for (const position of after) expect(position).toEqual(first);
	}],
	["binding again at 200% retains full gaps then gives them back at fit", async p => {
		await open(p);
		await zoom(p, 2);
		await p.evaluate(() => window.gapTest.rebind());
		expect((await limits(p)).sides).toEqual([64, 64, 50, 50]);
		await zoom(p, 1);
		await settle(p);
		const fit = await limits(p);
		await p.evaluate(() => window.gapTest.open({ plain: true }));
		expect(fit).toEqual(await limits(p));
	}],
	["wrapped, horizontal, single-page and spread layouts keep the viewer boxes", async p => {
		const modes = ["scrollWrapped", "scrollHorizontal", "scrollPage", "spread"] as const;
		const measure = async (plain: boolean) => {
			await p.evaluate(off => window.gapTest.open({ plain: off }), plain);
			await zoom(p, 2);
			if (!plain) await observe(p);
			const boxes = [];
			for (const mode of modes) {
				boxes.push(await p.evaluate(m => window.gapTest.layout(m), mode));
				if (!plain) expect.soft((await trace(p)).allowance).toBe(0);
			}
			return boxes;
		};
		const baseline = await measure(true);
		expect(await measure(false)).toEqual(baseline);
		await p.evaluate(() => window.gapTest.layout("vertical"));
		expect((await limits(p)).sides).toEqual([64, 64, 50, 50]);
	}],
	["bottom give comes only from the attached router and returns to rest", async (p, cdp) => {
		for (const off of [false, true]) {
			await open(p);
			await zoom(p, 2);
			await observe(p, off);
			const end = await at(p, 400, 1e7);
			const held = await drag(p, cdp, 410, 440, -24, 9);
			const report = await trace(p);
			await touch(cdp, "touchEnd");
			const rest = await settle(p);
			console.info("bottom", { off, held: held.bottom, report, rest: rest.bottom });
			expect(held.y).toBe(end.y);
			expect(held.bottom).toBe(off ? 50 : 146);
			expect(report.pulls.at(-1)).toEqual(off ? undefined : [0, -96]);
			expect(rest).toMatchObject({ x: end.x, y: end.y, bottom: 50 });
		}
	}],
	["mid-page pan follows the same offsets without a pull", async (p, cdp) => {
		const base = await panPath(p, cdp, 2, true);
		const live = await panPath(p, cdp, 2, false);
		expect(base.path.at(-1)![1]).toBeGreaterThan(320);
		expect(live.path).toEqual(base.path);
		expect(live.report.pulls).toEqual([]);
	}],
	["at fit normal scrolling has zero allowance and no pull", async (p, cdp) => {
		const base = await panPath(p, cdp, 1, true);
		const live = await panPath(p, cdp, 1, false);
		expect(base.path.at(-1)![1]).toBeGreaterThan(320);
		expect(live.path).toEqual(base.path);
		expect(live.report.allowance).toBe(0);
		expect(live.report.pulls).toEqual([]);
	}],
	["second finger during a pull releases it before pinch landing",
		(p, cdp) => pinchFromPull(p, cdp, false)],
	["page and painted ink travel together with no extra draw", async (p, cdp) => {
		await open(p);
		await zoom(p, 2);
		await at(p, 400, 0);
		await frame(p, 10);
		const before = await p.evaluate(() => window.gapTest.watchInk());
		await drag(p, cdp, 360, 160, 18, 4);
		const held = await p.evaluate(() => window.gapTest.inkSample());
		await touch(cdp, "touchEnd");
		console.info("ink pull", before, held);
		expect(held.page[1]!).toBeGreaterThan(before.page[1]!);
		expect(held.ink.map((x, i) => x - before.ink[i]!)).toEqual(held.page.map((x, i) => x - before.page[i]!));
		expect(held).toMatchObject({ mounted: true, same: true, draws: before.draws });
	}],
	["130% zoom keeps every physical edge within half a pixel", async p => {
		await open(p);
		await zoom(p, 1.3);
		const { start, sides } = await limits(p);
		const gap = (size: number) => Math.min(64, size / 12) * Math.min(1, (800 * 1.3 / start.w - 1) * 4);
		const expected = [gap(start.w), gap(start.w), gap(start.h), gap(start.h)];
		sides.forEach((px, i) => expect(Math.abs(px - expected[i]!)).toBeLessThanOrEqual(0.5));
	}],
	["wheel interrupts a held pull before pinch without drift",
		async (p, cdp) => {
			await pinchFromPull(p, cdp, true);
			await zoomFromPull(p, cdp, true);
			await zoomFromPull(p, cdp, false);
		}],
];

it.each(cases)("%s", (_name, test) => run(test));

async function pull(p: Page, cdp: CDPSession) {
	await open(p);
	await zoom(p, 2);
	await at(p, 400, 0);
	await touch(cdp, "touchStart", contact(400, 130));
	for (let y = 150; y <= 390; y += 20) {
		await touch(cdp, "touchMove", contact(400, y));
		await frame(p);
	}
	return state(p);
}

it("gives only under a finger and eases to the top gap at lift", () => run(async (p, cdp) => {
	const held = await pull(p, cdp);
	await touch(cdp, "touchEnd");
	const during = await p.evaluate(async () => {
		const time = performance.now();
		await window.gapTest.frames(2);
		const mid = window.gapTest.read().top;
		do { await window.gapTest.frames(1); } while (performance.now() - time < 560);
		return { mid, end: window.gapTest.read().top };
	});
	console.info("pull", held.top, during);
	expect(held.moves).toBeGreaterThan(0);
	expect(held.prevented).toBe(0);
	expect(held.top).toBeGreaterThan(50);
	expect(held.top).toBeLessThanOrEqual(146);
	expect(during.mid).toBeGreaterThan(50);
	expect(during.mid).toBeLessThanOrEqual(held.top);
	expect(during.end).toBe(50);
}));

it("interrupts the return on new contact and still pans through the router on reversal", () => run(async (p, cdp) => {
	const held = await pull(p, cdp);
	await touch(cdp, "touchEnd");
	await frame(p, 2);
	const easing = await state(p);
	await touch(cdp, "touchStart", contact(400, 390));
	const interrupted = await state(p);
	for (let y = 370; y >= 90; y -= 20) {
		await touch(cdp, "touchMove", contact(400, y));
		await frame(p);
	}
	await touch(cdp, "touchEnd");
	const back = await state(p);
	console.info("reverse", held.top, easing.top, interrupted.top, back.y, back.cancelled);
	expect(easing.top).toBeGreaterThan(50);
	expect(interrupted.top).toBe(50);
	expect(back.y).toBeGreaterThan(0);
	expect(back.cancelled).toBe(interrupted.cancelled);
	expect(back.prevented).toBe(0);
}));

it("keeps both far limits while the last page gives and returns", () => run(async (p, cdp) => {
	await open(p);
	await zoom(p, 2);
	const end = await at(p, 1e7, 1e7);
	await touch(cdp, "touchStart", contact(640, 400));
	for (let i = 1; i <= 9; i++) {
		await touch(cdp, "touchMove", contact(640 - 16 * i, 400 - 16 * i));
		await frame(p);
	}
	await frame(p, 2);
	const held = await state(p);
	await touch(cdp, "touchEnd");
	await p.evaluate(async () => {
		await window.gapTest.frames(2);
		await Promise.all(document.querySelector(".pdfViewer")!.getAnimations().map(a => a.finished));
	});
	const rest = await state(p);
	console.info("far limits", held.right, held.bottom, held.x - end.x, held.y - end.y, rest.right, rest.bottom);
	expect(held.x).toBe(end.x);
	expect(held.y).toBe(end.y);
	expect(held.right).toBeGreaterThan(64);
	expect(held.bottom).toBeGreaterThan(50);
	expect(held.right).toBeLessThanOrEqual(160);
	expect(held.bottom).toBeLessThanOrEqual(146);
	expect(rest).toMatchObject({ x: end.x, y: end.y, right: 64, bottom: 50 });
}));

it("the wheel stops at the rest gap without a bounce", () => run(async p => {
	await open(p);
	await zoom(p, 2);
	await at(p, 400, 120);
	await p.mouse.move(350, 260);
	await p.mouse.wheel(0, -700);
	await frame(p, 5);
	const top = await state(p);
	expect(top.y).toBe(0);
	expect(top.top).toBe(50);
	await p.mouse.wheel(0, -240);
	await frame(p, 3);
	expect((await state(p)).top).toBe(50);
	await at(p, 1e7, 1e7);
	await p.mouse.wheel(300, 300);
	await frame(p, 3);
	expect(await state(p)).toMatchObject({ right: 64, bottom: 50 });
}));

it("keeps the page point under the cursor through the ramp in both directions", () => run(async p => {
	await open(p);
	const errors: number[] = [];
	for (const next of [1.12, 1.25, 2, 1.25, 1.12, 1]) {
		await p.evaluate(z => {
			const host = document.querySelector(".pdf-viewer-container")!;
			host.dispatchEvent(new WheelEvent("wheel", {
				clientX: 288, clientY: 344, ctrlKey: true, deltaY: -100 * Math.log(z / window.gapTest.read().scale),
				bubbles: true, cancelable: true,
			}));
		}, next);
		await frame(p, 5);
		const q = await p.evaluate(() => window.gapTest.spot());
		expect(q.scale).toBe(Math.round(125 * next) / 125);
		errors.push(Math.hypot(q.x - 288, q.y - 344));
	}
	console.info("wheel drift px", errors);
	expect(Math.max(...errors)).toBeLessThan(1);
	expect((await state(p)).scale).toBe(1);
}));

it("a wheel step that switches the gap on at the page's right end keeps the page point under the cursor", () => run(async p => {
	await open(p);
	const f = { fx: 0.99, fy: 0.32 };
	const cursor = await p.evaluate(({ fx, fy }) => {
		const r = document.querySelector("div.page[data-page-number]")!.getBoundingClientRect();
		return { x: r.left + r.width * fx, y: r.top + r.height * fy };
	}, f);
	const { first: s } = await p.evaluate(pt => window.gapTest.firstFrame(1.25, pt), cursor);
	const after = { x: s.left + s.pageWidth * f.fx, y: s.top + s.pageHeight * f.fy };
	const moved = Math.hypot(after.x - cursor.x, after.y - cursor.y);
	console.info("right-end wheel switch-on", { cursor, after, moved, scrollLeft: s.x, end: s.sw - s.w, style: s.style });
	expect(s.scale, "the viewer rounds to a whole zoom tick").toBe(156 / 125);
	expect(s.style, "the gap is on").toContain("padding");
	expect(s.sw).toBeGreaterThan(s.pageWidth);
	expect(moved, `the page point moved ${moved} px`).toBeLessThanOrEqual(2);
	await settle(p);
	const rest = await snapshot(p);
	const dx = rest.left + rest.pageWidth * f.fx - cursor.x;
	const dy = rest.top + rest.pageHeight * f.fy - cursor.y;
	console.info("wheel at rest", { scroll: rest.x, dx, dy });
	expect(Math.hypot(dx, dy)).toBeLessThanOrEqual(2);
}));

it("keeps the page point under the two fingers through bridge landing", () => run(async (p, cdp) => {
	await open(p);
	const pair = (d: number) => [contact(288 - d, 344), contact(288 + d, 344, 2)];
	await touch(cdp, "touchStart", ...pair(80));
	for (let d = 85; d <= 160; d += 5) {
		await touch(cdp, "touchMove", ...pair(d));
		await frame(p);
	}
	await touch(cdp, "touchEnd");
	await frame(p, 15);
	const q = await p.evaluate(() => window.gapTest.spot());
	const drift = Math.hypot(q.x - 288, q.y - 344);
	console.info("pinch drift px", drift, q.scale);
	expect(q.scale).toBeGreaterThan(1.9);
	expect((await state(p)).viewport).toBe(1);
	expect(drift).toBeLessThan(1);
	expect((await limits(p)).sides).toEqual([64, 64, 50, 50]);
}));

it("keeps the pane background and recomputes the screen allowance on resize", () => run(async p => {
	await open(p);
	await zoom(p, 2);
	await p.evaluate(() => {
		const host = document.querySelector<HTMLElement>(".pdf-viewer-container")!;
		host.style.height = "480px";
		host.style.width = "600px";
	});
	await frame(p, 10);
	expect((await limits(p)).sides).toEqual([50, 50, 40, 40]);
	const css = await p.evaluate(() => {
		const v = document.querySelector(".pdfViewer")!;
		const s = getComputedStyle(v);
		return [s.backgroundColor, s.borderLeftWidth, s.boxShadow];
	});
	expect(css).toEqual(["rgba(0, 0, 0, 0)", "0px", "none"]);
}));

const openPane = (p: Page, pane: number, plain = false) =>
	p.evaluate(o => window.gapTest.open(o), { pane, plain });
const styleWrites = (p: Page) => p.evaluate(() => window.gapTest.styleWrites());

for (const inset of [25, 33, 0]) {
	it(`at fit with ${inset} px beside the page there is no gap, no style write and no give`, () => run(async (p, cdp) => {
		await openPane(p, 800 + inset, true);
		const plain = await limits(p);
		await openPane(p, 800 + inset);
		await observe(p);
		expect(await limits(p)).toEqual(plain);
		const top = await at(p, 0, 0);
		const held = await drag(p, cdp, 400, 130, 24, 6);
		await touch(cdp, "touchEnd");
		const report = await trace(p);
		expect(held.top).toBe(top.top);
		expect(report.allowance).toBe(0);
		expect(report.pulls).toEqual([]);
		expect(await styleWrites(p)).toBe(0);
	}, 800 + inset));
}

it("a gap under half a pixel counts as none, and one past it switches on", () => run(async p => {
	await openPane(p, 800);
	await observe(p);
	await zoom(p, 801 / 800);
	expect(await styleWrites(p)).toBe(0);
	expect((await trace(p)).allowance).toBe(0);
	expect((await state(p)).sw).toBe(801);
	await zoom(p, 803 / 800);
	expect(await styleWrites(p)).toBeGreaterThan(0);
	expect((await trace(p)).allowance).toBe(96);
}, 800));

it("at 1.1 times fit with 25 px beside the page the gap is on and a pull gives up to 96 px", () => run(async (p, cdp) => {
	await openPane(p, 825);
	await zoom(p, 1.1);
	await observe(p);
	const rest = await at(p, 200, 0);
	expect(Math.abs(rest.top - 50 * (880 / 825 - 1) * 4)).toBeLessThanOrEqual(0.5);
	const held = await drag(p, cdp, 410, 130, 24, 9);
	const report = await trace(p);
	await touch(cdp, "touchEnd");
	const back = await settle(p);
	console.info("pull at 1.1 of fit", rest.top, held.top, report.pulls.at(-1));
	expect(report.allowance).toBe(96);
	expect(report.pulls.at(-1)).toEqual([0, 96]);
	expect(Math.abs(held.top - rest.top - 96)).toBeLessThanOrEqual(0.5);
	expect(back).toMatchObject({ x: rest.x, y: rest.y, top: rest.top });
}, 825));

for (const inset of [16, 25]) {
	it(`the first page's left edge stays within half a pixel of the plain viewer as the gap switches on, ${inset} px beside it`, () => run(async p => {
		const pane = 800 + inset, over = pane / 800;
		const steps = [1, 1.005, 1.01, (1 + over) / 2, 1.005 * over, 1.01 * over];
		const walk = async (plain: boolean) => {
			await openPane(p, pane, plain);
			const lefts: number[] = [];
			for (const z of steps) {
				await zoom(p, z);
				lefts.push((await state(p)).left);
			}
			return { lefts, writes: await styleWrites(p) };
		};
		const base = await walk(true), live = await walk(false);
		console.info("switch on", inset, base.lefts, live.lefts);
		live.lefts.forEach((left, i) => expect.soft(Math.abs(left - base.lefts[i]!), `step ${steps[i]}`).toBeLessThanOrEqual(0.5));
		expect(live.writes).toBeGreaterThan(0);
	}, 800 + inset));
}

for (const how of ["hotkey", "blur"] as const) {
	it(`a zoom under a stroke that ends with no pointerup (${how}) sets the gap within 2 frames`, () => run(async p => {
		await p.evaluate(() => window.gapTest.open({ plain: true }));
		const fit = await state(p);
		await open(p);
		await zoom(p, 2);
		await observe(p);
		await at(p, 400, 200);
		expect(await p.evaluate(() => window.gapTest.penDown())).toBe(true);
		await zoom(p, 1);
		const during = await state(p);
		expect(await p.evaluate(() => window.gapTest.stroking())).toBe(true);
		expect(during.style).not.toBe(fit.style);
		expect(await p.evaluate(h => window.gapTest.penEnd(h), how)).toBe(false);
		await frame(p, 2);
		expect((await state(p)).style).toBe(fit.style);
		expect((await trace(p)).allowance).toBe(0);
	}));
}

it("keeps the point 1% across the page at the first 1.024 wheel tick", () => run(async p => {
	await open(p);
	const cursor = { x: 16, y: 344 };
	const before = await state(p);
	expect(before.left).toBe(8);
	const { first } = await p.evaluate(pt => window.gapTest.firstFrame(1.024, pt), cursor);
	const dx = first.left + 0.01 * first.pageWidth - cursor.x;
	const dy = first.top + 0.32 * first.pageHeight - cursor.y;
	console.info("small wheel", { dx, dy, range: first.sw - first.w });
	expect(first.scale).toBe(1.024);
	expect(first.sw).toBeGreaterThan(first.pageWidth);
	expect(Math.hypot(dx, dy)).toBeLessThanOrEqual(2);
}));

for (const mixed of [false, true]) {
	it(`keeps the right stop from 918 to 934 with ${mixed ? "mixed" : "equal"} widths`, () => run(async p => {
		await open(p, mixed);
		await zoom(p, 918 / 800);
		const before = await at(p, 1e7, 400);
		expect(Math.abs(before.right - 32)).toBeLessThanOrEqual(1);
		expect(before.x).toBe(before.sw - before.w);
		const { immediate, first } = await p.evaluate(() => window.gapTest.firstFrame(934 / 800, "right"));
		expect(immediate.x).toBe(before.x);
		expect(first.pageWidth).toBe(934);
		console.info("partial button", { mixed, x: first.x, stop: first.sw - first.w, margin: first.right });
		expect.soft(first.x).toBe(first.sw - first.w);
		expect(Math.abs(first.right - 37)).toBeLessThanOrEqual(1);
	}));
}

type View = ReturnType<Window["gapTest"]["snapshot"]>;

function comparePages(plain: View, live: View, dx = 0, dy = 0) {
	expect(live.scale).toBe(plain.scale);
	expect(live.boxes).toHaveLength(3);
	expect(plain.boxes).toHaveLength(3);
	plain.boxes.forEach((box, i) => {
		for (const key of ["left", "right", "top", "bottom"] as const) {
			const offset = key === "left" || key === "right" ? dx : dy;
			const error = live.boxes[i]![key] - (box[key] + offset);
			expect.soft(Math.abs(error), `page ${i + 1} ${key}`).toBeLessThanOrEqual(1);
		}
	});
}

const snapshot = (p: Page) => p.evaluate(() => window.gapTest.snapshot());

async function pinchToRest(p: Page, cdp: CDPSession, x: number, from: number, to: number) {
	const pair = (d: number) => [contact(x, 300 - d), contact(x, 300 + d, 2)];
	await touch(cdp, "touchStart", ...pair(from));
	for (let i = 1; i <= 5; ++i) {
		await touch(cdp, "touchMove", ...pair(from + (to - from) * i / 5));
		await frame(p);
	}
	const preview = await p.evaluate(() => {
		window.gapTest.watchRest();
		return window.gapTest.watchLift();
	});
	await touch(cdp, "touchEnd");
	const first = await p.evaluate(() => window.gapTest.lifted());
	return { preview, views: [first, ...await p.evaluate(() => window.gapTest.resting())] };
}

for (const action of ["pinch", "wheel"] as const) {
	it(`holds the point on every frame of a ${action} back to fit`, () => run(async (p, cdp) => {
		await open(p);
		const fit = await snapshot(p);
		const from = action === "pinch" ? 1.84 : 2;
		await zoom(p, from);
		const x = 752;
		await at(p, 64 + (x - fit.left) * from - x, 400);
		const start = await snapshot(p);
		const views = action === "pinch" ? (await pinchToRest(p, cdp, x, 183, 99)).views :
			await p.evaluate(async x => {
				window.gapTest.watchRest();
				const { first } = await window.gapTest.firstFrame(1, { x, y: 300 });
				return [first, ...await window.gapTest.resting()];
			}, x);
		const drift = views.map(v => Math.hypot(
			v.left + (x - start.left) * v.pageWidth / start.pageWidth - x,
			v.top + (300 - start.top) * v.pageHeight / start.pageHeight - 300));
		const rest = views.at(-1)!;
		console.info("back to fit", { action, drift, scale: rest.scale });
		expect(start.scale).toBe(from);
		expect(rest.scale).toBe(1);
		expect(rest.style).toBe(fit.style);
		expect(views.length).toBeGreaterThanOrEqual(4);
		expect(Math.max(...drift)).toBeLessThanOrEqual(2);
	}));
}

for (const action of ["wheel", "pinch"] as const) {
	it("matches the plain viewer on the same reachable point back to fit by " + action, () => run(async (p, cdp) => {
		const point = { x: 408, y: 300 };
		const step = async (plain: boolean) => {
			await p.evaluate(plain => window.gapTest.open({ plain }), plain);
			const fit = await snapshot(p);
			expect(fit.boxes[0]).toMatchObject({ left: 8, top: 8 });
			const from = action === "wheel" ? 1.28 : 1.84;
			await zoom(p, from);
			await at(p, 0, 0);
			const corner = await snapshot(p);
			await at(p, corner.left + (point.x - fit.left) * from - point.x,
				corner.top + (point.y - fit.top) * from - point.y);
			const start = await snapshot(p);
			const views = action === "pinch" ? (await pinchToRest(p, cdp, point.x, 183, 99)).views :
				await p.evaluate(async pt => {
					window.gapTest.watchRest();
					const { first } = await window.gapTest.firstFrame(1, pt);
					return [first, ...await window.gapTest.resting()];
				}, point);
			return { start, views, rest: views.at(-1)! };
		};
		const plain = await step(true), live = await step(false);
		comparePages(plain.start, live.start);
		const fx = (point.x - live.start.left) / live.start.pageWidth;
		const fy = (point.y - live.start.top) / live.start.pageHeight;
		const distance = (a: View, b: View) => Math.hypot(
			a.left - b.left + fx * (a.pageWidth - b.pageWidth),
			a.top - b.top + fy * (a.pageHeight - b.pageHeight));
		expect(distance(live.views[0]!, plain.views[0]!)).toBeLessThanOrEqual(2);
		expect(Math.max(...live.views.slice(1).map(v => distance(v, plain.rest)))).toBeLessThanOrEqual(2);
		expect(distance(live.rest, plain.rest)).toBeLessThanOrEqual(1);
		expect(plain.rest.boxes[0]).toMatchObject({ left: 8, top: 8 });
		comparePages(plain.rest, live.rest);
	}));
}

for (const action of ["wheel", "button", "pinch"] as const) {
	for (const to of [1, 0.8]) {
		it(`closes the top-left gap on ${action} to ${to} without a jump`, () => run(async (p, cdp) => {
			const pointer = { x: 408, y: 300 };
			const step = async (plain: boolean) => {
				await p.evaluate(plain => window.gapTest.open({ plain }), plain);
				await zoom(p, action === "pinch" && to === 1 ? 1.84 : 1.28);
				await at(p, 0, 0);
				const start = await snapshot(p);
				const views = action === "pinch" ?
					(await pinchToRest(p, cdp, pointer.x, to === 1 ? 183 : 200, to === 1 ? 99 : 125)).views :
					await p.evaluate(async ({ action, to, pointer }) => {
						window.gapTest.watchRest();
						const { first } = await window.gapTest.firstFrame(to, action === "wheel" ? pointer : "resize");
						return [first, ...await window.gapTest.resting()];
					}, { action, to, pointer });
				return { start, views, rest: views.at(-1)! };
			};
			const plain = await step(true), live = await step(false);
			const drift = (start: View, view: View) => ({
				x: view.left + (pointer.x - start.left) * view.pageWidth / start.pageWidth - pointer.x,
				y: view.top + (pointer.y - start.top) * view.pageHeight / start.pageHeight - pointer.y,
			});
			const end = drift(live.start, plain.rest);
			const path = live.views.map(v => drift(live.start, v));
			console.info("close gap", { action, to, end, first: path[0], last: path.at(-1), frames: path.length });
			expect(live.start.left).toBe(64);
			expect(live.start.top).toBe(50);
			expect(plain.rest.scale).toBe(to);
			expect(live.rest.scale).toBe(to);
			expect(live.rest.style).toBe(plain.rest.style);
			comparePages(plain.rest, live.rest);
			const first = path[0]!;
			const carryX = action === "button" ? live.start.left - plain.start.left : -end.x;
			const carryY = action === "button" ? live.start.top - plain.start.top : -end.y;
			expect(Math.hypot(first.x - end.x - carryX, first.y - end.y - carryY)).toBeLessThanOrEqual(2);
			if (to === 1) expect(plain.rest.boxes[0]).toMatchObject({ left: 8, top: 8 });
			const overshoot = path.map(d => Math.max(end.x - d.x, end.y - d.y, d.x, d.y));
			expect(Math.max(...overshoot)).toBeLessThanOrEqual(2);
			const distance = path.map(d => Math.hypot(end.x - d.x, end.y - d.y));
			expect(distance.some(d => d > 2 && d < distance[0]! - 2)).toBe(true);
			expect(Math.max(...distance.slice(1).map((d, i) => d - distance[i]!))).toBeLessThanOrEqual(0.5);
			expect(distance.at(-1)!).toBeLessThanOrEqual(1);
		}));
	}
}

it("keeps every page top at rest when the gap opens inside the original padding", () => run(async p => {
	const step = async (plain: boolean) => {
		await p.evaluate(plain => window.gapTest.open({ plain }), plain);
		return p.evaluate(async () => {
			window.gapTest.watchRest();
			const { first } = await window.gapTest.firstFrame(1.025, "left");
			return [first, ...await window.gapTest.resting()];
		});
	};
	const plain = (await step(true)).at(-1)!, views = await step(false);
	const live = views.at(-1)!;
	expect(plain.boxes[0]!.top).toBe(8);
	expect(live.y).toBe(0);
	expect(live.sw).toBeGreaterThan(plain.sw);
	const drift = plain.boxes.map((b, i) => Math.max(...views.map(v => Math.abs(v.boxes[i]!.top - b.top))));
	console.info("page tops through rest", { frames: views.length, drift });
	expect(views.length).toBeGreaterThanOrEqual(4);
	expect(drift).toEqual([0, 0, 0]);
	comparePages(plain, live);
}));

it("follows a fractional right stop on a button zoom", () => run(async p => {
	await open(p);
	await p.evaluate(() => { document.querySelector<HTMLElement>(".pdf-viewer-container")!.style.zoom = "1.5"; });
	await zoom(p, 920 / 800);
	const before = await at(p, 1e7, 400);
	const rounding = Math.abs(before.x - (before.sw - before.w));
	const dpr = await p.evaluate(() => window.devicePixelRatio);
	console.info("fractional stop", { dpr, x: before.x, limit: before.sw - before.w });
	expect(dpr).toBeGreaterThan(1);
	expect(rounding).toBeGreaterThan(0);
	expect(rounding).toBeLessThanOrEqual(1);
	await p.evaluate(() => window.gapTest.firstFrame(936 / 800, "resize"));
	const rest = await settle(p);
	console.info("fractional button", { x: rest.x, limit: rest.sw - rest.w });
	expect(rest.sw).toBeGreaterThan(before.sw);
	expect(Math.abs(rest.x - (rest.sw - rest.w)) * 1.5).toBeLessThanOrEqual(2);
}, 1224, 2));

it("keeps an interior button zoom off the new right stop after an interim clamp", () => run(async p => {
	await open(p);
	await zoom(p, 2);
	const before = await at(p, 900, 400);
	expect(before.sw - before.w - before.x).toBe(12);
	const { immediate, first } = await p.evaluate(() => window.gapTest.firstFrame(2.12, "scaleScroll"));
	const rest = await settle(p);
	expect(immediate.x).toBe(immediate.sw - immediate.w);
	expect(immediate.x).toBeLessThan(before.x * 1.06);
	expect(rest.sw).toBeGreaterThan(immediate.sw);
	console.info("interior clamp", { start: before.x, clamp: immediate.x, first: first.x, rest: rest.x });
	expect(first.x).toBe(immediate.x);
	expect(rest.x).toBe(immediate.x);
}));

it("keeps an interior button zoom off the stop when it lands on the old limit", () => run(async p => {
	await open(p);
	await zoom(p, 2);
	const before = await at(p, 860, 400);
	const { immediate, first } = await p.evaluate(() => window.gapTest.firstFrame(2.12, "scaleScroll"));
	const rest = await settle(p);
	expect(before.sw - before.w - before.x).toBe(52);
	expect(immediate.x).toBe(before.sw - before.w);
	console.info("interior at old limit", { start: before.x, immediate: immediate.x, first: first.x, rest: rest.x });
	expect(first.x).toBe(immediate.x);
	expect(rest.x).toBe(immediate.x);
}));

for (const x of [752, 790]) {
	it(`keeps the right edge under a pinch at x=${x} through rest`, () => run(async (p, cdp) => {
		await open(p);
		await zoom(p, 2);
		const start = await at(p, 1e7, 400);
		expect(start.right).toBe(64);
		const { preview, views } = await pinchToRest(p, cdp, x, 100, 150);
		const first = views[0]!, rest = views.at(-1)!;
		const dy = (v: View) => v.top + (300 - preview.top) * v.pageHeight / preview.pageHeight - 300;
		console.info("right pinch", { x, preview: preview.right, first: first.right, rest: rest.right,
			scroll: rest.x, limit: rest.sw - rest.w, dy: dy(rest), frames: views.length });
		expect(rest.scale).toBeCloseTo(3, 1);
		expect(Math.hypot(first.right - preview.right, dy(first))).toBeLessThanOrEqual(2);
		expect(Math.hypot(rest.right - start.right, dy(rest))).toBeLessThanOrEqual(2);
		expect(Math.abs(rest.x - (rest.sw - rest.w))).toBeLessThanOrEqual(2);
	}));
}

for (const mixed of [false, true]) {
	const widths = mixed ? "mixed" : "equal";
	for (const side of ["left", "right"] as const) {
		const right = side === "right";
		const limit = right ? 1e7 : 0;

		it(`${widths} widths: button at the ${side} stop without a second scroll`, () => run(async p => {
			for (const [from, to, margin] of [[918 / 800, 934 / 800, 37], [2, 2.12, 64]] as const) {
				const step = async (plain: boolean) => {
					await p.evaluate(o => window.gapTest.open(o), { mixed, plain });
					await zoom(p, from);
					await at(p, limit, (plain ? 8 : from === 2 ? 50 : 25) + 400);
					const start = await snapshot(p);
					const result = await p.evaluate(({ to, mode }) => window.gapTest.firstFrame(to, mode),
						{ to, mode: plain ? side : "resize" as const });
					if (!plain) expect(result.immediate.x).toBe(start.x);
					return result.first;
				};
				const plain = await step(true), live = await step(false);
				console.info("button without scroll", { mixed, side, from, stop: live.sw - live.w, x: live.x, gap: live[side] });
				expect.soft(live.x).toBe(right ? live.sw - live.w : 0);
				expect.soft(Math.abs(live[side] - margin)).toBeLessThanOrEqual(1);
				comparePages(plain, live, right ? -margin : margin);
			}
		}));

		for (const action of ["wheel", "pinch"] as const) {
			for (const overGap of [false, true]) {
				it(`${widths} widths: first ${action} layout over the ${side} ${overGap ? "gap" : "page"} on zoom out`, () => run(async (p, cdp) => {
					const x = right ? 816 - (overGap ? 26 : 80) : overGap ? 26 : 80;
					const y = 300;
					const step = async (plain: boolean) => {
						await p.evaluate(o => window.gapTest.open(o), { mixed, plain });
						await zoom(p, 1.28);
						const second = await p.evaluate(() => window.gapTest.atSecondPage());
						await at(p, limit, second.y);
						const start = await snapshot(p);
						if (action === "wheel") {
							const { first } = await p.evaluate(pt => window.gapTest.firstFrame(1.2, pt), { x, y });
							return { start, held: start, first };
						}
						const pair = (d: number) => [contact(x, y - d), contact(x, y + d, 2)];
						await touch(cdp, "touchStart", ...pair(150));
						for (const d of [145, 140, 135]) {
							await touch(cdp, "touchMove", ...pair(d));
							await frame(p);
						}
						const held = await p.evaluate(() => window.gapTest.watchLift());
						await touch(cdp, "touchEnd");
						return { start, held, first: await p.evaluate(() => window.gapTest.lifted()) };
					};
					const plain = (await step(true)).first;
					const { start, held, first } = await step(false);
					expect(Math.abs(start[side] - 64)).toBeLessThanOrEqual(1);
					expect(first.scale).toBeCloseTo(action === "wheel" ? 1.2 : 1.152, 2);
					expect(first.sw).toBeGreaterThan(plain.sw);
					const page = held.boxes[1]!;
					expect(page.top).toBeLessThan(y);
					expect(page.bottom).toBeGreaterThan(y);
					expect(x < page.left || x > page.right).toBe(overGap);
					const px = overGap ? page[side] : x;
					const fx = (px - page.left) / (page.right - page.left);
					const fy = (y - page.top) / (page.bottom - page.top);
					const drift = (view: View) => {
						const b = view.boxes[1]!;
						return { dx: b.left + fx * (b.right - b.left) - px, dy: b.top + fy * (b.bottom - b.top) - y };
					};
					const raw = drift(plain), actual = drift(first);
					console.info("held page 2", { action, mixed, side, overGap, raw, actual });
					expect.soft(Math.hypot(actual.dx, actual.dy)).toBeLessThanOrEqual(2);
					comparePages(plain, first, -raw.dx, -raw.dy);
				}));
			}
		}
	}
}

it("does not pull a button zoom to the right stop from inside the page", () => run(async p => {
	await open(p);
	await zoom(p, 2);
	const before = await at(p, 900, 400);
	expect(before.sw - before.w - before.x).toBe(12);
	const { first } = await p.evaluate(() => window.gapTest.firstFrame(2.12, "resize"));
	expect(first.x).toBe(before.x);
}));

for (const side of ["left", "right"] as const) {
	it(`keeps the first frame at the ${side} edge without leaving extra scroll room`, () => run(async p => {
		for (const [from, to, inset] of [[1, 1.024, 16], [1, 1.248, 16], [2, 1.2, 790]] as const) {
			const cursor = { x: side === "left" ? inset : 816 - inset, y: 344 };
			const step = async (plain: boolean) => {
				await p.evaluate(o => window.gapTest.open(o), { plain });
				await zoom(p, from);
				await at(p, side === "left" ? 0 : 1e7, from === 1 ? 0 : 400);
				const before = await snapshot(p);
				const { first } = await p.evaluate(o => window.gapTest.firstFrame(o.to, o.cursor), { to, cursor });
				return { before, first };
			};
			const plain = (await step(true)).first;
			const { before, first } = await step(false);
			const fx = (cursor.x - before.left) / before.pageWidth;
			const fy = (cursor.y - before.top) / before.pageHeight;
			const dx = cursor.x - (plain.left + fx * plain.pageWidth);
			const dy = cursor.y - (plain.top + fy * plain.pageHeight);
			const drift = Math.hypot(first.left + fx * first.pageWidth - cursor.x,
				first.top + fy * first.pageHeight - cursor.y);
			console.info("wheel at limit", { side, from, to, dx, dy, drift });
			expect(first.scale).toBe(to);
			expect(first.sw).toBeGreaterThan(plain.sw);
			expect.soft(drift).toBeLessThanOrEqual(2);
			comparePages(plain, first, dx, dy);
			await settle(p);
			const sides = (await limits(p)).sides;
			await open(p);
			await zoom(p, to);
			await settle(p);
			expect.soft(sides).toEqual((await limits(p)).sides);
		}
	}));
}

it("anchors the next wheel tick to the visible page during the return", () => run(async p => {
	await open(p);
	await zoom(p, 1.28);
	await at(p, 0, 400);
	const { before, first } = await p.evaluate(async () => {
		const pt = { x: 80, y: 300 };
		await window.gapTest.firstFrame(1.2, pt);
		const before = window.gapTest.snapshot();
		const { first } = await window.gapTest.firstFrame(1.36, pt);
		return { before, first };
	});
	expect(before.scale).toBe(1.2);
	expect(first.scale).toBe(1.36);
	const dx = first.left + (80 - before.left) * first.pageWidth / before.pageWidth - 80;
	const dy = first.top + (300 - before.top) * first.pageHeight / before.pageHeight - 300;
	console.info("wheel during return", { dx, dy });
	expect(Math.hypot(dx, dy)).toBeLessThanOrEqual(2);
}));

for (const end of ["left", "right"] as const) {
	it(`mixed page widths: every page stays within 1 px of the plain viewer as the gap switches on at the ${end} limit`, () => run(async p => {
		const steps = [1, 1.005 * FIT, 1.01 * FIT];
		const walk = async (plain: boolean) => {
			await p.evaluate(o => window.gapTest.open(o), { mixed: true, plain });
			await at(p, end === "left" ? 0 : 1e7, 0);
			const rows: number[][] = [];
			for (const z of steps) {
				await zoom(p, z);
				rows.push(await p.evaluate(() => window.gapTest.lefts()));
			}
			return { rows, writes: await styleWrites(p) };
		};
		const base = await walk(true), live = await walk(false);
		console.info("mixed switch on", end, JSON.stringify(base.rows), JSON.stringify(live.rows));
		live.rows.forEach((row, i) => row.forEach((left, j) =>
			expect.soft(Math.abs(left - base.rows[i]![j]!), `step ${steps[i]} page ${j + 1}`).toBeLessThanOrEqual(1)));
		expect(live.writes).toBeGreaterThan(0);
	}));
}

it("a stroke starting in the left gap goes on the nearest page, from its real point off the page", () => run(async p => {
	await open(p);
	await zoom(p, 2);
	const rest = await at(p, 0, 400);
	expect(rest.left).toBe(64);
	const { added, same } = await p.evaluate(() => window.gapTest.penStroke(20, 260, 150));
	expect(added).toHaveLength(1);
	expect(added[0]!.page).toBe(1);
	expect(added[0]!.points[0]!.x).toBeLessThan(0);
	expect(added[0]!.points.at(-1)!.x).toBeGreaterThan(0);
	expect(same).toBe(true);
}));

for (const side of ["left", "right"] as const) {
	it(`a zoom step at the ${side} stop keeps the full gap when the page grows`, () => run(async p => {
		await open(p);
		await zoom(p, 2);
		const before = await at(p, side === "right" ? 1e7 : 0, 400);
		expect(before[side]).toBe(64);
		const { immediate, first } = await p.evaluate(end => window.gapTest.firstFrame(2.12, end), side);
		expect(immediate.x).toBe(side === "right" ? immediate.sw - immediate.w : 0);
		expect(first.scale).toBe(2.12);
		console.info("zoom at stop", side, { x: first.x, gap: first[side] });
		expect(first[side]).toBe(64);
		expect(first.x).toBe(side === "right" ? 1008 : 0);
	}));

	it(`a pinch over the ${side} gap keeps the preview in place at lift`, () => run(async (p, cdp) => {
		await open(p);
		await zoom(p, 2);
		const rest = await at(p, side === "right" ? 1e7 : 0, 400);
		expect(rest[side]).toBe(64);
		const x = side === "right" ? 790 : 26;
		const pair = (d: number) => [contact(x, 300 - d), contact(x, 300 + d, 2)];
		await touch(cdp, "touchStart", ...pair(100));
		for (let d = 110; d <= 150; d += 10) {
			await touch(cdp, "touchMove", ...pair(d));
			await frame(p);
		}
		const preview = await p.evaluate(() => window.gapTest.watchLift());
		await touch(cdp, "touchEnd");
		const first = await p.evaluate(() => window.gapTest.lifted());
		expect(preview.pageWidth).toBeCloseTo(2400);
		expect(first.scale).toBeCloseTo(3, 1);
		const dx = first[side] - preview[side];
		const dy = first.top + (300 - preview.top) * first.pageHeight / preview.pageHeight - 300;
		console.info("lift over gap", { side, dx, dy });
		expect(Math.hypot(dx, dy)).toBeLessThanOrEqual(2);
		expect(Math.abs(dx)).toBeLessThanOrEqual(1);
	}));

	it(`a wheel over the ${side} gap keeps the nearest page edge in place on the first frame`, () => run(async p => {
		await open(p);
		await zoom(p, 2);
		let before = await at(p, side === "right" ? 1e7 : 0, 400);
		expect(before[side]).toBe(64);
		expect(before.x).toBe(side === "right" ? 912 : 0);
		const cursor = { x: side === "right" ? 790 : 26, y: 150 };
		for (const ratio of [2.12, 2]) {
			const { first } = await p.evaluate(({ ratio, cursor }) => window.gapTest.firstFrame(ratio, cursor), { ratio, cursor });
			const dy = first.top + (cursor.y - before.top) * ratio / before.scale - cursor.y;
			const dx = first[side] - before[side];
			console.info("wheel over gap", side, { ratio, x: first.x, gap: first[side], dx, dy });
			expect(first.scale).toBe(ratio);
			expect(Math.hypot(dx, dy)).toBeLessThanOrEqual(2);
			expect(first.x).toBe(side === "right" ? first.sw - first.w : 0);
			expect(first.lefts).toHaveLength(3);
			for (const left of first.lefts) {
				const edge = side === "right" ? first.w - left - first.pageWidth : left;
				expect(Math.abs(edge - before[side])).toBeLessThanOrEqual(1);
			}
			before = first;
		}
	}));

	for (const mixed of [false, true]) {
		it(`${mixed ? "mixed" : "equal"} widths: pin the new ${side} limit before the gap switches on`, () => run(async p => {
			const step = async (plain: boolean) => {
				await p.evaluate(o => window.gapTest.open(o), { mixed, plain });
				return p.evaluate(({ ratio, side }) => window.gapTest.firstFrame(ratio, side), { ratio: FIT * 1.005, side });
			};
			const base = await step(true), live = await step(false);
			const limit = Math.round((mixed ? 1050 : 800) * FIT * 1.005) - 816;
			for (const { immediate } of [base, live]) {
				expect(immediate.sw - immediate.w).toBe(limit);
				expect(immediate.x).toBe(side === "right" ? limit : 0);
				expect(immediate.style).not.toContain("content-box");
			}
			expect(live.first.sw).toBeGreaterThan(base.first.sw);
			comparePages(base.first, live.first);
			expect(live.first.lefts).toHaveLength(3);
			console.info("pinned", { mixed, side, limit, plain: base.first.lefts, live: live.first.lefts });
			live.first.lefts.forEach((left, i) =>
				expect(Math.abs(left - base.first.lefts[i]!), `page ${i + 1}`).toBeLessThanOrEqual(1));
		}));
	}
}

it("a stroke from the gap beside page 2 paints up to its edge and leaves earlier ink alone", () => run(async p => {
	await open(p);
	await zoom(p, 2);
	const pixels = (n: number) => p.evaluate(async i => (await window.gapTest.painted(i)).pixels, n);
	const one = await pixels(1), three = await pixels(3);
	const rest = await p.evaluate(() => window.gapTest.atSecondPage());
	expect(rest.left).toBe(64);
	const gap = () => p.screenshot({ clip: { x: 0, y: 0, width: rest.left, height: rest.h } });
	const strip = (x: number) => p.screenshot({ clip: { x, y: 140, width: 1, height: 20 } });
	await p.locator(".pdf-viewer-container").focus();
	const blank = await gap(), edge = await strip(rest.left), inside = await strip(100);
	const { added, same, writes } = await p.evaluate(() => window.gapTest.penStroke(20, 260, 150));
	expect(writes).toBe(1);
	expect(added).toHaveLength(1);
	expect(added[0]!.page).toBe(2);
	expect(added[0]!.points[0]!.x).toBeLessThan(0);
	expect(added[0]!.points.at(-1)!.x).toBeGreaterThan(0);
	expect((await gap()).equals(blank)).toBe(true);
	expect((await strip(rest.left)).equals(edge)).toBe(false);
	expect((await strip(100)).equals(inside)).toBe(false);
	expect(same).toBe(true);
	expect(await pixels(1) === one).toBe(true);
	expect(await pixels(3) === three).toBe(true);
}));

declare const process: { env: Record<string, string | undefined> };
if (process.env.PDF_EDGE_COST === "1") it("measures 20 forced layouts on 300 page divs", () => run(async p => {
	await p.evaluate(() => window.gapTest.open({ plain: true, count: 300 }));
	await zoom(p, 1.25);
	const result = await p.evaluate(() => window.gapTest.cost());
	expect(result.pages).toBe(300);
	for (const [name, values] of [["read", result.reads], ["write", result.writes]] as const) {
		const sorted = [...values].sort((a, b) => a - b);
		expect(sorted).toHaveLength(20);
		console.info("layout ms", name, JSON.stringify(values), "median", (sorted[9]! + sorted[10]!) / 2, "worst", sorted[19]);
	}
}));

for (const [location, scale, x, y] of [
	["top left", 2, 0, 0], ["bottom right", 2, 1e7, 1e7],
	["interior", 2, 320, 400], ["fit", 1, 0, 0],
] as const) {
	it("keeps every page edge when moving a resting pane, " + location, () => run(async source => {
		await source.context().setOffline(true);
		const opened = source.waitForEvent("popup", { timeout: 15000 });
		await source.evaluate(() => { window.open("about:blank"); });
		const p = await opened, errors: string[] = [];
		p.on("pageerror", e => errors.push(e.message));
		await p.setContent("<!doctype html><html><body style='margin:0'></body></html>");
		await p.addStyleTag({ content: stylesCss() });
		await p.addScriptTag({ content: script });
		await p.evaluate(() => window.gapTest.open({}, window.opener));
		await zoom(p, scale);
		if (location !== "fit") await p.evaluate(() => window.gapTest.roomed());
		await at(p, x, y);
		const moved = await p.evaluate(() => window.gapTest.observeAdoption());
		await source.close();
		await settle(p);
		const closed = await snapshot(p);
		const { before, first, rest } = moved;
		const displacement = (s: View) => Math.max(...s.boxes.flatMap((box, i) =>
			(["left", "right", "top", "bottom"] as const).map(k => Math.abs(box[k] - before.boxes[i]![k]))));
		const maxShift = [first, rest, closed].map(displacement);
		console.info("pane move", location, [before.x, before.y], [rest.x, rest.y], maxShift);
		expect(errors).toEqual([]);
		expect(moved.following && moved.owner && source.isClosed()).toBe(true);
		expect(moved.writes).toBe(0);
		expect(moved.same).toBe(true);
		for (const view of [before, first, rest, closed]) {
			expect(view).toMatchObject({ scale, w: 816, h: 600, pageWidth: 800 * scale });
			expect(view.boxes).toHaveLength(3);
		}
		if (location === "top left") expect(before).toMatchObject({ x: 0, y: 0, left: 64, top: 50 });
		if (location === "bottom right") expect(before).toMatchObject({ right: 64, bottom: 50 });
		if (location === "interior") expect(before).toMatchObject({ x, y });
		if (location === "fit") expect(before).toMatchObject({ x: 0, y: 0, left: 8, top: 8 });
		expect.soft(maxShift[0], "first layout after moving").toBeLessThanOrEqual(2);
		expect.soft(maxShift[1], "all page edges at rest").toBeLessThanOrEqual(1);
		expect.soft(maxShift[2], "all page edges after original closes").toBeLessThanOrEqual(1);
	}));
}

for (const [end, advance] of [[0.912, false], [0.912, true], [1.12, false]] as const) {
	it("holds the visible point on the second wheel from fit to " + end + (advance ? " mid-return" : ""), () => run(async p => {
		const step = async (plain: boolean) => {
			await p.evaluate(plain => window.gapTest.open({ plain }), plain);
			await zoom(p, 1.12);
			await at(p, 0, 0);
			await settle(p);
			return p.evaluate(async ({ end, advance }) => {
				const pt = { x: 400, y: 300 };
				const start = window.gapTest.snapshot();
				const { first: fit } = await window.gapTest.firstFrame(1, pt);
				if (advance) await window.gapTest.frames(4);
				const before = window.gapTest.snapshot();
				const returning = document.querySelector(".pdfViewer")!.getAnimations().length;
				window.gapTest.watchRest();
				const { first } = await window.gapTest.firstFrame(end, pt);
				const frames = await window.gapTest.resting();
				return { start, fit, before, returning, first, frames, rest: frames.at(-1)! };
			}, { end, advance });
		};
		const plain = await step(true), live = await step(false);
		for (const sequence of [plain, live]) {
			expect(sequence.start).toMatchObject({ scale: 1.12, w: 816, h: 600, x: 0, y: 0 });
			expect(sequence.fit.scale).toBe(1);
			expect(sequence.before.scale).toBe(1);
			expect(sequence.first.scale).toBe(end);
		}
		expect(live.returning).toBeGreaterThan(0);
		if (advance) expect(live.before.left).toBeLessThan(live.fit.left - 2);
		const project = (from: View, to: View) => [
			to.left + (400 - from.left) * to.pageWidth / from.pageWidth,
			to.top + (300 - from.top) * to.pageHeight / from.pageHeight,
		] as const;
		const error = (from: View, to: View) => {
			const [x, y] = project(from, to);
			return Math.hypot(x - 400, y - 300);
		};
		console.info("second wheel", end, project(live.before, live.first), error(live.before, live.first),
			"plain", error(plain.before, plain.first));
		expect(error(live.start, live.fit)).toBeLessThanOrEqual(2);
		expect(error(live.before, live.first)).toBeLessThanOrEqual(2);
		if (end < 1) {
			const [x, y] = project(live.before, plain.rest);
			const remaining = [live.first, ...live.frames].map(view => {
				const [left, top] = project(live.before, view);
				return Math.hypot(left - x, top - y);
			});
			expect(remaining.some(d => d > 2 && d < remaining[0]! - 2)).toBe(true);
			expect(Math.max(...remaining.slice(1).map((d, i) => d - remaining[i]!))).toBeLessThanOrEqual(0.5);
			expect(remaining.at(-1)!).toBeLessThanOrEqual(1);
			comparePages(plain.rest, live.rest);
		}
	}));
}

async function pinchThenWrite(p: Page, cdp: CDPSession, wait: boolean, extra = 0, dot = false) {
	await open(p);
	await p.evaluate(({ wait, extra, dot }) => window.gapTest.armViewer(wait, extra, dot), { wait, extra, dot });
	const pair = (d: number) => [contact(400, 300 - d), contact(400, 300 + d, 2)];
	await touch(cdp, "touchStart", ...pair(100));
	for (let i = 1; i <= 5; ++i) {
		await touch(cdp, "touchMove", ...pair(100 + 20 * i));
		await frame(p);
	}
	await touch(cdp, "touchEnd");
	return p.evaluate(() => window.gapTest.delayed());
}

async function delayedLift(p: Page, cdp: CDPSession, wait: boolean, extra = 0, dot = false) {
	const d = await pinchThenWrite(p, cdp, wait, extra, dot);
	const view = d.after.view;
	expect(d.origin).toMatchObject({ scale: 1, left: 8, top: 8, x: 0, y: 0, w: 816, h: 600 });
	expect(d.wheels).toHaveLength(3);
	expect(d.late.view.scale).toBe(1);
	expect(d.late.bridge).toMatchObject({ held: false, owed: true,
		pending: { pageNo: "1", cx: 400, cy: 300, ax: 392, ay: 292, preScale: 1.25 } });
	expect(d.landed.view).toMatchObject({ scale: 2, pageWidth: 1600, left: -384, top: -284, x: 384, y: 292 });
	expect(d.landed.bridge.owed).toBe(true);
	expect(d.down.box).toMatchObject({ widthPx: 1600, leftPx: wait ? 64 : 0, topPx: wait ? 50 : 8 });
	expect(d.down.bridge).toMatchObject({ held: !wait, owed: !wait });
	expect(d.beforeLift).toMatchObject({ stroking: true, frameScale: 2.5, writes: 0,
		bridge: { held: !wait }, point: [236.8, 200], view: { x: wait ? 448 : 384, y: wait ? 334 : 292 } });
	expect(d.up).toEqual([208 + extra, 216]);
	expect(d.after.bridge.held).toBe(false);
	expect(d.after.stroking).toBe(false);
	expect(view).toMatchObject({ scale: 2, pageWidth: 1600, left: -384, top: -284, x: 448, y: 334 });
	expect(d.oldUnchanged).toBe(true);
	expect(d.writes).toBe(1);
	expect(d.stored).toEqual(d.strokes);
	expect(d.stored).toHaveLength(1);
	expect(d.stored[0]).toMatchObject({ page: 1, tool: "pen" });
	const points = d.stored[0]!.points;
	const last = points.at(-1)!;
	const screen = [view.left + last[0]! * view.pageWidth / 640, view.top + last[1]! * view.pageHeight / 840];
	console.info("lift", { wait, extra, count: points.length, last, screen });
	return { points, screen, pixels: d.pixels };
}

const pixelChange = (p: Page, from: string, to: string) => p.evaluate(async urls => {
	const [a, b] = await Promise.all(urls.map(async url => {
		const img = new Image();
		img.src = url;
		await img.decode();
		const canvas = document.createElement("canvas");
		canvas.width = img.width;
		canvas.height = img.height;
		const ctx = canvas.getContext("2d")!;
		ctx.drawImage(img, 0, 0);
		return ctx.getImageData(0, 0, img.width, img.height);
	}));
	const rows: number[][] = [];
	for (let i = 0; i < a!.data.length; i += 4) {
		const was = Array.from(a!.data.subarray(i, i + 4)), now = Array.from(b!.data.subarray(i, i + 4));
		if (was.some((v, k) => v !== now[k])) rows.push([i / 4 % a!.width, Math.floor(i / 4 / a!.width), ...was, ...now]);
	}
	return rows;
}, [from, to]);

for (const extra of [0, 10]) {
	it("stores the exact pen lift after a delayed pinch, extra px " + extra, () => run(async (p, cdp) => {
		const settled = await delayedLift(p, cdp, true, extra);
		const held = await delayedLift(p, cdp, false, extra);
		expect(settled.points).toHaveLength(extra ? 10 : 9);
		expect(settled.points.at(-1)).toEqual([extra ? 240.8 : 236.8, 200]);
		expect(settled.screen).toEqual([208 + extra, 216]);
		expect.soft(held.screen).toEqual(settled.screen);
		expect.soft(held.points).toEqual(settled.points);
		if (!extra) {
			for (const stage of ["wet", "first", "rest"] as const) {
				expect.soft(await pixelChange(p, settled.pixels![stage].png, held.pixels![stage].png), stage).toEqual([]);
			}
		}
	}));
}

it("keeps the wet stroke in place through commit after a delayed pinch", () => run(async (p, cdp) => {
	for (const wait of [true, false]) {
		const { wet, first, rest } = (await delayedLift(p, cdp, wait, 0, true)).pixels!;
		console.info("lift pixels", wait, [wet, first, rest].map(f => [f.origin, f.pixels.length, f.pixels[0], f.pixels.at(-1)]));
		expect(wet.pixels.length).toBeGreaterThan(0);
		expect.soft(first.origin).toEqual(wet.origin);
		expect.soft(rest.origin).toEqual(wet.origin);
		expect.soft(first.pixels).toEqual(wet.pixels);
		expect.soft(rest.png).toBe(first.png);
	}
}));

const LIFT_OUT = process.env.PDF_LIFT_OUT;
for (const dot of [false, true]) {
	const name = dot ? "dot" : "line";
	it(`keeps a settled ${name} on its page from the last wet frame to rest`, () => run(async (p, cdp) => {
		const d = await pinchThenWrite(p, cdp, true, 0, dot);
		const { wet, first, rest } = d.pixels!;
		expect(d.after.view).toMatchObject({ scale: 2, pageWidth: 1600, left: -384, top: -284 });
		expect(d.oldUnchanged).toBe(true);
		expect(d.writes).toBe(1);
		expect(d.stored).toEqual(d.strokes);
		expect(d.stored).toHaveLength(1);
		const points = d.stored[0]!.points;
		expect(points).toHaveLength(dot ? 2 : 9);
		expect(points.at(-1)).toEqual([dot ? 236.81 : 236.8, 200]);
		expect(wet.pixels.length).toBeGreaterThan(0);
		expect(wet.origin).toEqual([-384, -284]);
		expect(first.origin).toEqual(wet.origin);
		expect(rest.origin).toEqual(wet.origin);
		expect(rest.png).toBe(first.png);
		if (!LIFT_OUT) return;
		const change = await pixelChange(p, wet.png, first.png);
		for (const [stage, shot] of Object.entries({ wet, first, rest })) {
			const bytes = Uint8Array.from(atob(shot.png.split(",")[1]!), char => char.charCodeAt(0));
			writeFileSync(`${LIFT_OUT}/${name}-${stage}.png`, bytes);
		}
		writeFileSync(`${LIFT_OUT}/${name}.json`, JSON.stringify({ origin: wet.origin, points, occupied: wet.pixels.length, change }));
	}));
}

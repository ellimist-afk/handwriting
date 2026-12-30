import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { launch, openStrip, type Browser, type Harness } from "./harness";
import type { DragProbe } from "./stripPage";

let browser: Browser;
let strip: Harness;
let drag: DragProbe;

const FROM = 520;
const TO = 116;
const STEP = 2;

beforeAll(async () => {
	browser = await launch();
	strip = await openStrip(browser);
	drag = await strip.drag({ from: FROM, to: TO, step: STEP });
}, 180_000);
afterAll(async () => {
	await strip?.close();
	await browser?.close();
});

describe("dragging a pane narrower, one step per frame", () => {
	it("walks the whole band", () => {
		expect(drag.steps.length).toBe((FROM - TO) / STEP + 1);
		const heights = new Set(drag.steps.map((s) => s.height));
		expect(heights.size).toBeGreaterThan(1);
	});

	it("never gets shorter as the pane gets narrower", () => {
		const rebounds: string[] = [];
		for (let i = 1; i < drag.steps.length; i++) {
			const was = drag.steps[i - 1];
			const now = drag.steps[i];
			if (!was || !now) continue;
			if (now.height < was.height) {
				rebounds.push(`${was.width}px:${was.height} -> ${now.width}px:${now.height}`);
			}
		}
		expect(rebounds).toEqual([]);
	});

	it("never puts a line back either", () => {
		const rebounds: string[] = [];
		for (let i = 1; i < drag.steps.length; i++) {
			const was = drag.steps[i - 1];
			const now = drag.steps[i];
			if (!was || !now) continue;
			if (now.lines < was.lines) rebounds.push(`${was.width}px -> ${now.width}px`);
		}
		expect(rebounds).toEqual([]);
	});

	it("enters the grid once and stays in it", () => {
		const flips = drag.steps
			.map((s, i) => (i > 0 && s.wrapped !== drag.steps[i - 1]?.wrapped ? s.width : 0))
			.filter((w) => w > 0);
		expect(flips).toHaveLength(1);
		expect(drag.steps[0]?.wrapped).toBe(false);
		expect(drag.steps[drag.steps.length - 1]?.wrapped).toBe(true);
	});
});

describe("what the drag cost", () => {
	it("never made the engine give up on settling a frame", () => {
		expect(drag.cost.loops).toBe(0);
	});

	it("delivered about one callback per observer per step", () => {
		expect(drag.cost.callbacks / drag.steps.length).toBeLessThan(4);
	});

	it("reports its scripted milliseconds without asserting them", () => {
		const per = drag.cost.ms / Math.max(1, drag.cost.callbacks);
		// eslint-disable-next-line no-console
		console.log(
			`[strip drag] ${drag.steps.length} steps, ${drag.cost.callbacks} callbacks, ` +
				`${drag.cost.ms.toFixed(1)}ms total, ${per.toFixed(3)}ms per callback`
		);
		expect(drag.cost.ms).toBeGreaterThanOrEqual(0);
	});
});

describe("the forced measurement never reaches a frame", () => {
	it("writes the class attribute on the way past, which is what makes this a test", () => {
		expect(drag.mutations).toBeGreaterThan(drag.steps.length);
	});

	it("is never what the strip is left holding at the end of a task", () => {
		const open = drag.settled.filter((c) => c.includes("is-more-open"));
		expect(open).toEqual([]);
	});

	it("is never on at a frame boundary", () => {
		const open = drag.steps.filter((s) => s.open).map((s) => s.width);
		expect(open).toEqual([]);
	});
});

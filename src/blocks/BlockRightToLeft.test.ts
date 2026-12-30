import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { InkStroke } from "../ink/Stroke";
import { setEraserRadiusPx, setEraserWholeStrokes } from "../inline/InkOverlayToolState";
import {
	BLOCK, closeBrowser, drawBlock, inFile, LAYER, leaveNote, note, onScreen, openBrowser, ROW, sampleAt, sizeSeen, STEPS, STRIP, upright, view, type Box, type Drawn,
} from "./blockDirections.test.util";
import { blockLayout } from "./BlockEmbed";
import { blockAt, blockHitFor } from "./BlockHits";
import { BlockPenContact } from "./BlockPenContact";
import { EraserBlocks } from "./EraserBlocks";
import { besideAsBefore, besideRows, leftToRightRows, LEFT_TO_RIGHT } from "./blockLeftToRight.test.util";

const HIGH = 3 * ROW;
const LAID = 1 / 16;
const THEMES = [["the app's own theme", false], ["a theme that sizes its own lines", true]] as const;

function place(margin: number, column: number, own = false): void {
	Object.assign(note, { own, margin, column, pane: Math.round(column + 2 * margin) });
}
const boxes = (text: number): Record<string, Box> => ({
	"as made": { width: STRIP + text, height: HIGH, strip: STRIP },
	narrower: { width: STRIP + 200, height: HIGH, strip: STRIP },
	"widened past the text": { width: STRIP + text + 50.37, height: HIGH, madeWidth: STRIP + text, strip: STRIP },
	"widened far past the pane": { width: STRIP + 3 * text + 0.41, height: HIGH, madeWidth: STRIP + text, strip: STRIP },
	"with no strip": { width: text, height: HIGH },
});

function wrongs(name: string, got: Drawn & { steps: number }, as: { start: number; layout: ReturnType<Drawn["layout"]> }): string[] {
	const { left, cssWidth, cam } = got.layout(), start = got.start(), out: string[] = [];
	if (got.steps > STEPS) out.push(`${name}: ${got.steps} measures, its edge at ${got.edges.slice(-4).map((e) => e.toFixed(2)).join(", ")}`);
	if (Math.abs(note.margin - left - start) > LAID) out.push(`${name}: its edge stands at ${start}, the text less the strip at ${note.margin - left}`);
	if (start < -LAID) out.push(`${name}: ${-start} px past the pane`);
	const share = 1.2 / as.layout.cssWidth, near = Math.max(0.1, STRIP * share);
	if (Math.abs(left - as.layout.left) > near || Math.abs(start - as.start) > near) out.push(`${name}: strip ${left}, edge ${start}; left to right ${as.layout.left}, ${as.start}`);
	if (Math.abs(cssWidth - as.layout.cssWidth) > 1.2 || Math.abs(cam.zoom / as.layout.cam.zoom - 1) > share) out.push(`${name}: frame ${cssWidth} at ${cam.zoom}; left to right ${as.layout.cssWidth} at ${as.layout.cam.zoom}`);
	return out;
}
const told = (wrong: string[], of: number): string => `${wrong.length} wrong in ${of}: ${[...wrong.slice(0, 3), ...wrong.slice(-3)].join("; ")}`;

function both(box: Box, infinite: boolean, name: string, more?: (d: Drawn) => number): string[] {
	const one = (rtl: boolean): Drawn & { steps: number } => {
		leaveNote();
		note.rtl = rtl;
		const d = drawBlock(box, { infinite });
		return more ? { ...d, steps: Math.max(d.steps, more(d)) } : d;
	};
	const ltr = one(false), as = { start: ltr.start(), layout: ltr.layout() };
	return wrongs(name, one(true), as);
}

beforeEach(openBrowser);
afterEach(closeBrowser);

describe("a handwriting block in a note that runs right to left", () => {
	it.each([0, 1, 5, 12, 20, 32, 45, 60, 140])("%f px of space left of the text: it rests, at the text's edge less its strip as far as the pane has room, as left to right but for one whole px of the text's width", (margin) => {
		const wrong: string[] = [];
		let cells = 0;
		for (const own of [false, true]) {
			if (own && margin <= 1) continue;
			for (const pane of [390, 1033]) {
				for (let step = 0; step < (own ? 1 : 64); step += 7) {
					place(margin, pane - 2 * margin - step / 64, own);
					for (const [kind, box] of Object.entries(boxes(Math.round(note.column)))) {
						for (const infinite of [false, true]) {
							cells++;
							wrong.push(...both(box, infinite, `${kind}, pane ${pane}, text ${note.column}, canvas ${infinite}, own lines ${own}`));
						}
					}
				}
			}
		}
		expect(wrong.length, told(wrong, cells)).toBe(0);
	});

	it.each(["narrower", "as made"])("the numbers read in Obsidian, the text at 87.71 beside a scroll bar of 12, a block %s: its edge stands at 63.44, and does not go from 39.17 to 72.8 and back", (kind) => {
		Object.assign(note, { rtl: true, paneLeft: 44, margin: 87.71 - 44 - 12, column: 1321.16, pane: 1385 });
		const d = drawBlock(boxes(1321)[kind]!);
		const seen = d.edges.map((e) => Math.round(onScreen(e) * 10) / 10);
		expect([...new Set(seen)], "the places of its left edge on the screen").toEqual([63.4]);
		expect(d.steps).toBeLessThanOrEqual(STEPS);
	});

	it("a pane made narrower by half a px at a time: it follows its text, and rests after each", () => {
		const wrong: string[] = [], ltr: { start: number; layout: ReturnType<Drawn["layout"]> }[] = [];
		for (const rtl of [false, true]) {
			leaveNote();
			note.rtl = rtl;
			place(60, 880);
			const d = drawBlock(boxes(880)["as made"]!);
			for (let step = 1; step <= 200; step++) {
				place(60 - step / 4, 880 - step / 2);
				const steps = d.again();
				if (rtl) wrong.push(...wrongs(`space ${note.margin}`, { ...d, steps }, ltr[step - 1]!));
				else ltr.push({ start: d.start(), layout: d.layout() });
			}
		}
		expect(wrong.length, told(wrong, 200)).toBe(0);
	});

	it.each([20, 32, 140])("%f px of space, the note zoomed and back: it stands and rests as left to right", (margin) => {
		const wrong: string[] = [];
		place(margin, 620.25);
		for (const [kind, box] of Object.entries(boxes(620))) {
			for (const infinite of [false, true]) {
				for (const last of [1.5, 0.6, 1]) {
					wrong.push(...both(box, infinite, `${kind}, canvas ${infinite}, zoom ${last}`, (d) => {
						let steps = 0;
						for (note.zoom of last === 1 ? [1.5, 0.6, 1] : [last]) steps = Math.max(steps, d.again());
						return steps;
					}));
					note.zoom = 1;
				}
			}
		}
		expect(wrong.length, told(wrong, 30)).toBe(0);
	});

	it("at rest it writes nothing: a size read once more is the size it has", () => {
		note.rtl = true;
		for (const margin of [1, 20, 32, 140]) {
			leaveNote();
			place(margin, 620.25);
			const d = drawBlock(boxes(620)["as made"]!);
			d.log.length = 0;
			expect([d.again(), d.log], `${margin} px of space`).toEqual([1, []]);
		}
	});
});

type Tip = readonly [x: number, y: number];
const tipOnScreen = ([x, y]: Tip): [number, number] => [onScreen(note.margin + x), y * note.zoom];

interface Written {
	edges: number[];
	off: number[];
	stroke: InkStroke;
	box: Box;
	ends: [Tip, Tip];
}

function write(d: Drawn, tips: readonly Tip[]): Written {
	const edges = [d.start()], off: number[] = [];
	const [x0, y0] = tipOnScreen(tips[0]!);
	const hit = blockAt(view, x0, y0)!;
	const contact = BlockPenContact.start(hit, sampleAt(x0, y0, 0), { clientX: x0, clientY: y0, pointerType: "pen" }, 1, false)!;
	expect(contact.kind, "premise: the block takes the pen").toBe("ink");
	const look = (tip: Tip, i: number): void => {
		sizeSeen();
		d.settle();
		const s = sampleAt(...tipOnScreen(tip), i);
		edges.push(d.start());
		off.push(Math.abs(d.start() + contact.toBlock(s).x * d.layout().cam.zoom - (note.margin + tip[0])));
	};
	look(tips[0]!, 0);
	tips.slice(1).forEach((tip, i) => {
		contact.move([sampleAt(...tipOnScreen(tip), i + 1)]);
		look(tip, i + 1);
	});
	contact.lift();
	sizeSeen();
	d.settle();
	edges.push(d.start());
	const page = inFile(), stroke = page.strokes.at(-1)!, { zoom } = d.layout().cam;
	const shown = (p: { x: number; y: number }): Tip => [d.start() + p.x * zoom - note.margin, p.y * zoom];
	return { edges, off, stroke, box: page.blockBox!, ends: [shown(stroke.points[0]!), shown(stroke.points.at(-1)!)] };
}

const road = (): Tip[] => {
	const from = note.column / 2, to = note.pane - note.margin - 4;
	return Array.from({ length: 25 }, (_v, i) => [from + ((to - from) * i) / 24, 8 + (i % 5)] as const);
};

describe.each(THEMES)("ink in a block of a note that runs right to left, %s", (_, own) => {
	it.each([12, 20, 32, 60, 140])("%f px of space: a pen-down, the stroke and its lift leave the block where it stands, and each point is where the tip is, on the screen and in the file", (margin) => {
		const written = (rtl: boolean): Written => {
			leaveNote();
			place(margin, 620, own);
			note.rtl = rtl;
			return write(drawBlock(boxes(620)["as made"]!, { strokes: [upright("before", 100)] }), road());
		};
		const ltr = written(false), rtl = written(true), tips = road();
		const strip = Math.min(STRIP, margin);
		expect(Math.max(...ltr.off, ...ltr.edges.map((e) => Math.abs(e - margin + strip))), "premise: left to right").toBeLessThan(LAID);
		expect(rtl.edges.filter((e) => Math.abs(e - (margin - strip)) > LAID), `its left edge, which is to stand at ${margin - strip}`).toEqual([]);
		expect(rtl.off.filter((by) => by > LAID), "how far a point shows from the tip").toEqual([]);
		for (const [i, end] of rtl.ends.entries()) {
			const tip = i === 0 ? tips[0]! : tips.at(-1)!;
			expect(Math.hypot(end[0] - tip[0], end[1] - tip[1]), `${i === 0 ? "the first" : "the last"} point after the lift, from its tip`).toBeLessThan(0.1);
		}
		expect(rtl.stroke.points.length).toBe(ltr.stroke.points.length);
		const apart = rtl.stroke.points.map((p, i) => Math.hypot(p.x - ltr.stroke.points[i]!.x, p.y - ltr.stroke.points[i]!.y));
		expect(Math.max(...apart), "the points in the file, from those written left to right").toBeLessThan(0.1);
		expect(Math.abs(rtl.box.width - ltr.box.width), `the box in the file ${rtl.box.width}, left to right ${ltr.box.width}`).toBeLessThanOrEqual(1.1);
		expect([rtl.box.height, rtl.box.madeWidth, rtl.box.strip]).toEqual([ltr.box.height, ltr.box.madeWidth, ltr.box.strip]);
	});

	const three = (): InkStroke[] => [upright("one", 100), upright("two", 200), upright("three", 300)];
	const onTwo = (margin: number): Tip => [200 - Math.min(STRIP, margin), 18];
	const idsInFile = (): string[] => inFile().strokes.map((s) => s.id);

	it.each([0, 5, 12, 20, 32, 60, 140].filter((m) => !own || m > 1))("%f px of space: an eraser that comes down in the block takes the ink under its tip", (margin) => {
		setEraserRadiusPx(10);
		setEraserWholeStrokes(true);
		place(margin, 620, own);
		note.rtl = true;
		const d = drawBlock(boxes(620)["as made"]!, { strokes: three() });
		expect(d.steps, "premise: at rest").toBeLessThanOrEqual(STEPS);
		const [x, y] = tipOnScreen(onTwo(margin));
		const contact = BlockPenContact.start(blockAt(view, x, y)!, sampleAt(x, y, 0), { clientX: x, clientY: y, pointerType: "pen" }, 1, true)!;
		contact.move([sampleAt(x + 1, y + 2, 1)]);
		expect(contact.lift(), "a step for Undo").not.toBeNull();
		expect(idsInFile()).toEqual(["one", "three"]);
		expect(d.start()).toBeCloseTo(margin - Math.min(STRIP, margin), 1);
	});

	it.each([0, 5, 12, 20, 32, 60, 140].filter((m) => !own || m > 1))("%f px of space: an eraser that comes in from the note takes the ink under its tip", (margin) => {
		setEraserRadiusPx(10);
		setEraserWholeStrokes(true);
		place(margin, 620, own);
		note.rtl = true;
		const d = drawBlock(boxes(620)["as made"]!, { strokes: three() });
		expect(d.steps, "premise: at rest").toBeLessThanOrEqual(STEPS);
		const [x, y] = tipOnScreen(onTwo(margin)), eraser = new EraserBlocks(view);
		for (const [i, down] of [90, 60, 30, 0].entries()) eraser.move([sampleAt(x, y + down, i)], LAYER, 1, () => false);
		expect(eraser.holds(BLOCK), "premise: it came into the block").toBe(true);
		expect(eraser.lift(), "steps for Undo").toHaveLength(1);
		expect(idsInFile()).toEqual(["one", "three"]);
	});
});

const SIDES = [[60, 220], [220, 60], [40, 100]] as const;

describe("a block among lines of a theme's own width that are not in the middle", () => {
	const lay = (left: number, right: number, rtl = true): void => void Object.assign(note, { rtl, own: true, margin: left, column: 620, pane: left + 620 + right });

	it.each(SIDES)("%i px left of the text and %i right of it, right to left: at rest, and through a pen-down, the stroke and its lift, it stands at the text's left edge less its strip, with each point under the tip", (left, right) => {
		lay(left, right);
		const d = drawBlock(boxes(620)["as made"]!, { strokes: [upright("before", 100)] });
		expect(d.steps, "measures till it rests").toBeLessThanOrEqual(STEPS);
		expect(Math.abs(d.start() - (left - STRIP)), `at rest its left edge is at ${d.start()}, to be ${left - STRIP}`).toBeLessThan(LAID);
		const tips = road(), { edges, off, ends } = write(d, tips);
		expect(edges.filter((e) => Math.abs(e - (left - STRIP)) > LAID), `its left edge, which is to stand at ${left - STRIP}`).toEqual([]);
		expect(off.filter((by) => by > LAID), "how far a point shows from the tip").toEqual([]);
		for (const [i, end] of ends.entries()) {
			const tip = i === 0 ? tips[0]! : tips.at(-1)!;
			expect(Math.hypot(end[0] - tip[0], end[1] - tip[1]), `${i === 0 ? "the first" : "the last"} point after the lift, from its tip`).toBeLessThan(0.1);
		}
	});

	it.each(SIDES)("%i px left of the text and %i right of it, left to right: the numbers from before", (left, right) => {
		expect(besideRows(left, right)).toEqual(besideAsBefore(left, right));
	});

	it.each(SIDES)("%i px left of the text and %i right of it, right to left, the pane made wider and narrower: after one measure it stands at the text, and it rests there", (left, right) => {
		lay(left, right);
		const d = drawBlock(boxes(620)["as made"]!);
		d.asked();
		for (const [l, r] of [[left, right + 30], [left, right - 45], [left, right], [left + 30, right], [left - 25, right], [left, right]] as const) {
			lay(l, r);
			const name = `${l} px left, ${r} right`, at = l - Math.min(STRIP, l);
			expect(d.again(), `${name}: measures`).toBe(1);
			expect(Math.abs(d.start() - at), `${name}: its left edge is at ${d.start()}, to be ${at}`).toBeLessThan(LAID);
			d.log.length = 0;
			expect([d.again(), d.log, d.asked()], `${name}: at rest`).toEqual([1, [], 0]);
		}
	});
});

describe("the direction of a note changed while its block is drawn", () => {
	const ways = [["left to right to right to left", true], ["right to left to left to right", false]] as const;
	const cases = ways.flatMap(([way, to]) => [5, 20, 32, 140].map((margin) => [way, margin, to] as const));

	it.each(cases)("%s, %f px of space: it stands at once as a block drawn that way, with no measure and nothing written, and at the next measure too", (_, margin, to) => {
		const wrong: string[] = [];
		for (const own of [false, true]) {
			for (const [kind, box] of Object.entries(boxes(620))) {
				for (const infinite of [false, true]) {
					leaveNote();
					place(margin, 620, own);
					note.rtl = to;
					const fresh = drawBlock(box, { infinite }), as = { start: fresh.start(), layout: fresh.layout() };
					leaveNote();
					note.rtl = !to;
					const d = drawBlock(box, { infinite }), name = `${kind}, canvas ${infinite}, own lines ${own}`;
					d.again();
					d.log.length = 0;
					d.asked();
					note.rtl = to;
					wrong.push(...wrongs(`${name}, at once`, { ...d, steps: d.settle() }, as));
					const steps = d.again();
					wrong.push(...wrongs(`${name}, measured`, { ...d, steps }, as));
					if (d.asked() + d.log.length > 0 || steps > 1) wrong.push(`${name}: ${steps} measures, written ${d.log.join("; ")}`);
				}
			}
		}
		expect(wrong.length, told(wrong, 20)).toBe(0);
	});

	it.each(cases)("%s, %f px of space: ink can widen it as far as a block drawn that way", (_, margin, to) => {
		const wrong: string[] = [];
		for (const own of [false, true]) {
			for (const [kind, box] of Object.entries(boxes(620))) {
				leaveNote();
				place(margin, 620, own);
				note.rtl = to;
				const { cap, reach } = drawBlock(box).layout();
				leaveNote();
				note.rtl = !to;
				const d = drawBlock(box);
				note.rtl = to;
				const now = d.layout();
				if (Math.abs(now.cap - cap) * now.cam.zoom > 1.1 || Math.abs(now.reach - reach) > 1.1) wrong.push(`${kind}, own lines ${own}: cap ${now.cap}, reach ${now.reach}; drawn that way ${cap}, ${reach}`);
			}
		}
		expect(wrong.length, told(wrong, 10)).toBe(0);
	});

	const spaces = ways.flatMap(([way, to]) => THEMES.flatMap(([theme, own]) => [20, 140].map((margin) => [way, theme, margin, to, own] as const)));
	const turning = (margin: number, to: boolean, own: boolean, right = margin): Drawn => {
		place(margin, 620, own);
		note.pane = margin + 620 + right;
		note.rtl = !to;
		const d = drawBlock(boxes(620)["as made"]!);
		expect(d.again(), "premise: at rest").toBe(1);
		d.log.length = 0;
		d.asked();
		return d;
	};
	const standsRight = (d: Drawn, margin: number): void => {
		const at = margin - Math.min(STRIP, margin);
		expect(Math.abs(d.start() - at), `its edge at ${d.start()}, to be ${at}`).toBeLessThan(LAID);
		expect([d.log, d.asked(), d.settle()], "written, asked for, measured").toEqual([[], 0, 0]);
		d.again();
		d.log.length = 0;
		expect([d.again(), d.log, d.asked()], "at rest").toEqual([1, [], 0]);
		expect(Math.abs(d.start() - at), `at rest its edge at ${d.start()}, to be ${at}`).toBeLessThan(LAID);
	};

	it.each(ways.flatMap(([way, to]) => SIDES.map(([left, right]) => [way, left, right, to] as const)))("%s, %i px of space left of a theme's own lines and %i right of them: it stands at the text at once", (_, left, right, to) => {
		const d = turning(left, to, true, right);
		note.rtl = to;
		standsRight(d, left);
	});

	it.each(spaces)("%s, %s, %f px of space, the pen down right after it: the block stands still under the stroke and after its lift, with each point under the tip", (_, _theme, margin, to, own) => {
		const d = turning(margin, to, own), at = margin - Math.min(STRIP, margin);
		note.rtl = to;
		const { edges, off } = write(d, road());
		expect(edges.filter((e) => Math.abs(e - at) > LAID), `its left edge, which is to stand at ${at}`).toEqual([]);
		expect(off.filter((by) => by > LAID), "how far a point shows from the tip").toEqual([]);
	});

	it.each(spaces)("%s, %s, %f px of space, with the pen down in it: it stands still, and after the lift too", (_, _theme, margin, to, own) => {
		const d = turning(margin, to, own), at = d.start();
		const [x, y] = tipOnScreen([300, 10]);
		const contact = BlockPenContact.start(blockAt(view, x, y)!, sampleAt(x, y, 0), { clientX: x, clientY: y, pointerType: "pen" }, 1, false)!;
		sizeSeen();
		d.settle();
		d.log.length = 0;
		d.asked();
		const held = d.layout();
		note.rtl = to;
		expect([d.again(), d.again(), d.log, d.asked()], "under the pen").toEqual([1, 1, [], 0]);
		expect(d.layout()).toBe(held);
		expect(Math.abs(d.start() - at), `under the pen its edge went from ${at} to ${d.start()}`).toBeLessThan(LAID);
		contact.cancel();
		sizeSeen();
		d.settle();
		d.log.length = 0;
		d.asked();
		standsRight(d, margin);
	});

	it.each(spaces)("%s, %s, %f px of space, in a tab behind another: it asks for nothing and writes nothing there, and stands right once the tab shows", (_, _theme, margin, to, own) => {
		const d = turning(margin, to, own);
		note.hidden = true;
		note.rtl = to;
		expect([d.again(), d.again(), d.log, d.asked()], "hidden").toEqual([1, 1, [], 0]);
		note.hidden = false;
		standsRight(d, margin);
	});
});

describe("the written offset", () => {
	it.each([["left to right", false], ["right to left", true]] as const)("%s: `left` and `right` are written together, both a length or both none, as one alone counts in either direction", (_, rtl) => {
		const wrong: string[] = [];
		let set = 0;
		for (const margin of [0, 5, 32, 140]) {
			for (const own of margin > 1 ? [false, true] : [false]) {
				for (const [kind, box] of Object.entries(boxes(620))) {
					leaveNote();
					place(margin, 620, own);
					note.rtl = rtl;
					const d = drawBlock(box, { strokes: [upright("before", 100)] });
					write(d, road());
					const pairs = d.log.flatMap((w, i) => (w.startsWith("left: ") ? [`${w} ${d.log[i + 1]}`] : []));
					const lengths = pairs.filter((p) => /^left: -?[0-9.e-]+px right: -?[0-9.e-]+px$/.test(p)).length;
					const none = pairs.filter((p) => p === "left:  right: ").length;
					if (lengths + none < pairs.length || d.log.filter((w) => w.startsWith("right: ")).length !== pairs.length) wrong.push(`${kind}, ${margin} px, own lines ${own}: ${pairs.join(", ")}`);
					set += lengths;
				}
			}
		}
		expect(wrong).toEqual([]);
		expect(set, "premise: lengths were written").toBeGreaterThan(50);
	});
});

describe("the box of a block in a note that runs right to left", () => {
	it.each([60, 140, 300].flatMap((margin) => [[margin, false], [margin, true]] as const))("%f px of space, Infinite canvas %s: six strokes out to the pane's right edge give it the width they give it left to right, and none after the first widens it", (margin, infinite) => {
		const widths = (rtl: boolean): number[] => {
			leaveNote();
			place(margin, 620);
			note.rtl = rtl;
			const d = drawBlock(boxes(620)["as made"]!, { infinite });
			const tips = Array.from({ length: 13 }, (_v, i) => [300 + ((620 + margin - 4 - 300) * i) / 12, 10 + (i % 3)] as const);
			return Array.from({ length: 6 }, () => write(d, tips).box.width);
		};
		const ltr = widths(false), rtl = widths(true);
		expect(new Set(ltr).size, `premise, left to right: ${ltr.join(", ")}`).toBe(1);
		expect(rtl.filter((w) => Math.abs(w - ltr[0]!) > LAID), `left to right ${ltr[0]}`).toEqual([]);
	});

	const kept = [[60, 728, 0.966], [60, 1143, 0.607], [140, 808, 0.969], [140, 971, 0.802], [140, 1623, 0.475], [140, 853.95, 0.916], [140, 1901.6, 0.404], [300, 968, 0.974], [300, 2583, 0.359]] as const;
	it.each(kept)("%f px of space, a box of %f px in the file from before: drawn at %f, as left to right and in Reading view", (margin, width, zoom) => {
		const box: Box = { width, height: 75, madeWidth: 644.27, strip: 24.27 }, wrong: string[] = [];
		place(margin, 620);
		const drawn = (infinite: boolean): number => {
			wrong.push(...both(box, infinite, `canvas ${infinite}`));
			return blockHitFor(view, BLOCK)!.layout()!.cam.zoom;
		};
		const off = drawn(false), on = drawn(true);
		const reading = (infinite: boolean): number => blockLayout(box, 620, ROW, 1, { room: 620 + margin, margin, infinite })!.cam.zoom;
		expect(wrong).toEqual([]);
		expect([Math.abs(off - zoom) < 0.001, Math.abs(off - reading(false)) < 0.002, Math.abs(on - reading(true)) < 0.002], `at ${off}, with Infinite canvas ${on}; Reading view ${reading(false)}, ${reading(true)}`).toEqual([true, true, true]);
	});
});

it("left to right nothing is written, laid out or measured that was not before, but what counts right to left alone: the numbers from before", () => {
	expect(leftToRightRows()).toEqual(LEFT_TO_RIGHT);
});

import { describe, expect, it } from "vitest";
import { Text } from "@codemirror/state";
import { LineAnchors, type LineLayout, type LineSignature } from "./LineAnchor";
import { computeBBox, translatedAnchor, type InkStroke } from "../ink/Stroke";

const PATH = "nudge.md", ROW = 120, WIDE = 1425, NARROW = 1125, OWN = 7;

function shownOff(higher: number, k = 1, fontPx = 16, downs: readonly number[] = [3], tall: number | readonly number[] = 4, more = 0) {
	const sigOf = (width: number): LineSignature => ({ width, fontPx, charWidth: fontPx / 2 });
	const doc = Text.of(Array.from({ length: 20 }, (_, i) => `line ${i + 1} words`));
	const ink = downs.map((down, n): InkStroke => {
		const points = [0, 1, 2, 3].map((i) => ({ x: 10 + i * 4, y: ROW * (OWN - 1) + down + 1 + (i % 2) * ((typeof tall === "number" ? tall : tall[n]!) - 2), pressure: 0.5, t: i }));
		return { id: `old-${n}`, tool: "pen", color: "#111", width: 1, points, bbox: computeBBox(points, 1), createdAt: 1 };
	});
	let up = 0, down = 0;
	const top = (n: number): number => (n - 1) * ROW - (n > 5 ? up : 0) + (n > OWN + 1 ? down : 0);
	const a = new LineAnchors((): LineLayout => ({ lines: doc.lines, lineText: (n) => doc.line(n).text, lineTop: (n) => top(n) * k, pxPerWorld: k }));
	const pane = (width: number, off: number): void => {
		up = off;
		down = width === NARROW ? more : 0;
		a.setSignature(sigOf(width));
		a.layoutChanged(PATH, ink, "signature");
	};
	const move = (by: number, right: number): void => {
		for (const s of ink) {
			s.points = s.points.map((p) => ({ ...p, x: p.x + right, y: p.y + by }));
			s.bbox = { ...s.bbox, x: s.bbox.x + right, y: s.bbox.y + by };
			s.lineAnchor = translatedAnchor(s.lineAnchor!, by);
		}
	};
	a.setSignature(sigOf(WIDE));
	a.drawn(1, doc.lines);
	a.drawn(1, doc.lines, true, true);
	for (const s of ink) a.anchorNew(PATH, s);
	a.tracks(PATH, ink);
	pane(NARROW, higher);
	return {
		put(by: number, right = 0): () => void {
			const step = new Map();
			move(by, right);
			a.retake(PATH, ink, undefined, ink, step, (x) => x.bbox.y - by, true);
			return () => {
				move(-by, -right);
				a.retake(PATH, ink, undefined, ink, step, undefined, true);
			};
		},
		wide: (): void => pane(WIDE, 0),
		under: (n: number, i = 0): number => ink[i]!.bbox.y + a.dyOf(ink[i]!) - top(n),
	};
}

describe("ink a zoomed pane shows off its word, let go over the line it was shown over", () => {
	it("premise: shown 157 px under its word, over the next line", () => {
		const z = shownOff(157);
		expect([z.under(OWN), z.under(OWN + 1)]).toEqual([160, 40]);
	});

	it.each([
		["put on that line's word, 37 px up", 157, -37, OWN + 1],
		["brought back onto its own word, over its own line all the way", 58, -58, OWN],
	] as const)("%s: by that word once wide", (_, higher, by, on) => {
		const z = shownOff(higher);
		z.put(by);
		expect(z.under(on), "let go").toBe(3);
		z.wide();
		expect(z.under(on), "wide").toBe(3);
	});

	it.each([[11, 157], [-24, 157], [32, 58]] as const)("nudged by %i px: as much lower than its own word once wide, and as far from ink left beside it", (by, higher) => {
		const z = shownOff(higher);
		z.put(by);
		z.wide();
		expect(z.under(OWN)).toBe(3 + by);
	});

	it.each([
		[1.6, 16, -24, "a nudge"], [1.6, 16, -37, "put there"], [0.5, 16, -24, "a nudge"], [0.5, 16, -37, "put there"],
		[1, 24, -37, "a nudge"], [1, 24, -56, "put there"], [1.6, 24, -37, "a nudge"], [0.5, 24, -56, "put there"],
	] as const)("zoom %f, %i px text, %i px of the page: %s", (k, fontPx, by, what) => {
		const z = shownOff(ROW - by, k, fontPx);
		z.put(by);
		expect(z.under(OWN + 1), "let go").toBeCloseTo(3, 6);
		z.wide();
		expect(z.under(what === "a nudge" ? OWN : OWN + 1), "wide").toBeCloseTo(what === "a nudge" ? 3 + by : 3, 6);
	});

	it("moved to the side alone: by its own word once wide", () => {
		const z = shownOff(157);
		z.put(0, 300);
		z.wide();
		expect(z.under(OWN)).toBe(3);
	});

	it("two strokes over one line, 40 px up: both go with that line", () => {
		const z = shownOff(163, 1, 16, [3, 43]);
		expect([z.under(OWN + 1), z.under(OWN + 1, 1)], "premise: both over the next line").toEqual([46, 86]);
		z.put(-40);
		z.wide();
		expect([z.under(OWN + 1), z.under(OWN + 1, 1)]).toEqual([6, 46]);
	});

	it.each([
		["over two paragraphs before and after", -40, [3, 123]],
		["over two paragraphs before", -40, [3, 83]],
		["over two paragraphs after", 40, [3, 63]],
	] as const)("two strokes %s, %i px inside the line of the first: each keeps its own", (_, by, downs) => {
		const z = shownOff(163, 1, 16, downs), far = (i: number): number => z.under(OWN + 1, i);
		const before = [far(0), far(1)].map((d) => Math.floor(d / ROW));
		z.put(by);
		const after = [far(0), far(1)].map((d) => Math.floor(d / ROW));
		expect([before[0], after[0], Math.max(before[1]!, after[1]!)], "premise: the first over the next line all the way, the other not").toEqual([0, 0, 1]);
		z.wide();
		expect([z.under(OWN), z.under(OWN, 1)]).toEqual(downs.map((d) => d + by));
	});

	const WORD = [0, 7, 14], TALL = 26, at = (first: number, tops: readonly number[] = WORD): number[] => tops.map((d) => first + d);

	it.each([
		["put on that paragraph's word", 119, -116],
		["put a row and a half up", 119, -40],
		["put there from higher up, most of its tops on the paragraph", 43, 69],
	] as const)("a word on a paragraph's last row, lower strokes past the paragraph's end, %s: by that paragraph once wide", (_, shown, by) => {
		const z = shownOff(ROW - 3 + shown, 1, 16, at(3), TALL), far = (): number[] => WORD.map((_d, i) => z.under(OWN + 1, i));
		expect(far(), "premise: where it is shown").toEqual(at(shown));
		z.put(by);
		expect(Math.max(shown, shown + by) + 14, "premise: a stroke past the end, before or after").toBeGreaterThan(ROW);
		z.wide();
		expect(far()).toEqual(at(shown + by));
	});

	it.each([
		[1, 16, 15, true], [1, 16, 16, false], [1.6, 16, 15, true], [1.6, 16, 16, false], [0.5, 16, 15, true], [0.5, 16, 16, false],
		[1, 24, 23, true], [1, 24, 24, false], [1.6, 24, 23, true], [0.5, 24, 24, false],
	] as const)("zoom %f, %i px text, a stroke past the paragraph's end, its top %i px under the first one's: goes with the paragraph: %s", (k, fontPx, apart, goes) => {
		const z = shownOff(ROW - 3 + 110, k, fontPx, [3, 3 + apart]);
		z.put(-60);
		z.wide();
		expect([0, 1].map((i) => Math.round(z.under(OWN + (goes ? 1 : 0), i) * 1e6) / 1e6)).toEqual(goes ? [50, 50 + apart] : [-57, -57 + apart]);
	});

	it.each([
		["a period", [0, 7, 12], [15, 8, 3]],
		["a comma", [0, 7, 12], [15, 8, 6]],
		["a \"!\"", [0, 7, 0, 12], [15, 8, 10, 3]],
	] as const)("a word with %s, on the last row, put on that paragraph's word: by it once wide", (_, tops, tall) => {
		const z = shownOff(ROW - 3 + 110, 1, 16, at(3, tops), tall);
		z.put(-107);
		z.wide();
		expect(tops.map((_d, i) => z.under(OWN + 1, i))).toEqual(at(3, tops));
	});

	const ROWS = {
		"words of three strokes": [[...at(97), ...at(121)], TALL],
		"words of one stroke": [[97, 121], TALL],
		"three strokes over one": [[...at(97), 121], TALL],
		"a low word over a tall letter": [[105, 105, 121], [9, 9, 17]],
		"a low word over a tall one": [[105, 105, 121, 129], [9, 9, 17, 9]],
		"a letter with a long tail over a low one": [[105, 129], [20, 9]],
		"two words with long tails over a low letter": [[105, 105, 129], [20, 20, 9]],
		"a tall word over a single low letter": [[97, 105, 129], [17, 9, 9]],
	} as const;
	it.each((Object.keys(ROWS) as (keyof typeof ROWS)[]).flatMap((what) => ([["shown one paragraph off, 40 px up", ROW, -40], ["shown a row and a half higher, 40 px down", ROW - 40, 40], ["shown right, 40 px up", 0, -40]] as const).map((how) => [what, ...how] as const)))("a lasso over two paragraphs' touching rows, %s, %s: each by its own", (what, _, higher, by) => {
		const [tops, tall] = ROWS[what], z = shownOff(higher, 1, 16, tops, tall);
		z.put(by);
		z.wide();
		expect(tops.map((_d, i) => z.under(OWN, i))).toEqual(tops.map((d) => d + by));
	});

	it.each([
		["shown right on a last row, pulled down onto the next paragraph's word", 0, ROW + 99, OWN + 2],
		["shown a row over its own word, brought back onto it", -24, 3, OWN],
		["shown on another paragraph's last row, pulled down onto the next one's word", ROW - 3 + 99, 3, OWN + 2],
	] as const)("%s, 24 px over the edge: by the word it was put on once wide", (_, higher, down, on) => {
		const z = shownOff(higher, 1, 16, [down]);
		z.put(24);
		expect(z.under(on), "let go").toBe(3);
		z.wide();
		expect(z.under(on), "wide").toBe(3);
	});

	it.each([
		["one stroke", 11, 1, 16, true, [0]], ["three strokes", 11, 1, 16, true, WORD], ["three strokes", -11, 1, 16, true, WORD],
		["one stroke", 15, 1, 16, true, [0]], ["one stroke", 16, 1, 16, true, [0]], ["one stroke", 17, 1, 16, false, [0]],
		["one stroke", 16, 1.6, 16, true, [0]], ["one stroke", 17, 1.6, 16, false, [0]], ["one stroke", 16, 0.5, 16, true, [0]],
		["one stroke", 24, 1.6, 24, true, [0]], ["one stroke", 25, 1, 24, false, [0]],
	] as const)("%s, %i px over the edge of the paragraph it is shown over, which is not its own (zoom %f, %i px text): stays by its own: %s", (_, by, k, fontPx, stays, tops) => {
		const z = shownOff(by > 0 ? 2 * ROW - by : 2 * ROW + 2, k, fontPx, at(3, tops), TALL), on = stays ? OWN : OWN + 2;
		z.put(by);
		z.wide();
		expect(tops.map((_d, i) => Math.round(z.under(on, i) * 1e6) / 1e6)).toEqual(at(stays ? 3 + by : 3, tops));
	});

	it.each([17, 24, 32])("shown at a paragraph's end and put on the word right beside it, %i px over the edge: by that word once wide", (by) => {
		const z = shownOff(2 * ROW - by, 1, 16, at(3), TALL);
		z.put(by);
		z.wide();
		expect(WORD.map((_d, i) => z.under(OWN + 2, i))).toEqual(at(3));
	});

	it.each([15, 24])("put on a paragraph's last row, then %i px down onto the next one's word: by that word once wide", (by) => {
		const z = shownOff(ROW - 3 + 50, 1, 16, at(3), TALL, 24), far = (): number[] => WORD.map((_d, i) => z.under(OWN + 2, i));
		z.put(97 - by);
		expect(far(), "premise: on the last of the six rows it has in this pane").toEqual(at(3 - by));
		z.put(by);
		z.wide();
		expect(far()).toEqual(at(3));
	});

	it.each([10, 16])("shown %i px over its own word, brought back onto it: there once wide", (off) => {
		const z = shownOff(-off, 1, 16, at(3), TALL);
		z.put(off);
		z.wide();
		expect(WORD.map((_d, i) => z.under(OWN, i))).toEqual(at(3));
	});

	it("a word put on the next paragraph's first row: by that paragraph once wide", () => {
		const z = shownOff(2 * ROW + 24 + 58, 1, 16, at(3), TALL, 24), far = (): number[] => WORD.map((_d, i) => z.under(OWN + 2, i));
		expect(far(), "premise: farther down in it").toEqual(at(61));
		z.put(-60);
		z.wide();
		expect(far()).toEqual(at(1));
	});

	it("a word on the next paragraph's first row whose tall letter reaches into the one above: not taken for that one's", () => {
		const tops = [0, 7, 8], z = shownOff(ROW - 3 + 57, 1, 16, at(3, tops), [22, 15, 14]);
		z.put(60);
		expect(tops.map((_d, i) => z.under(OWN + 2, i)), "let go").toEqual([-3, 4, 5]);
		z.wide();
		expect(tops.map((_d, i) => z.under(OWN, i))).toEqual(at(63, tops));
	});

	it("a word whose strokes reach onto the empty line, their tops on the paragraph: by that paragraph once wide", () => {
		const z = shownOff(ROW - 3 + 104, 1, 16, at(3), TALL);
		z.put(-60);
		z.wide();
		expect(WORD.map((_d, i) => z.under(OWN + 1, i))).toEqual(at(44));
	});

	it.each([["a comma, in large letters", [0, 11, 20], [24, 13, 8]], ["a line drawn under it", [0, 7, 19], [15, 8, 3]]] as const)("a word with %s, past the paragraph's end: each by its own", (_, tops, tall) => {
		const z = shownOff(ROW - 3 + 110, 1, 16, at(3, tops), tall);
		z.put(-60);
		z.wide();
		expect(tops.map((_d, i) => z.under(OWN, i))).toEqual(at(-57, tops));
	});

	it("shown 624 px off and put on that line's word 24 px up: a nudge, so back by its own word once wide", () => {
		const z = shownOff(624);
		z.put(-24);
		expect(z.under(OWN + 5), "let go").toBe(3);
		z.wide();
		expect(z.under(OWN), "wide").toBe(3 - 24);
	});

	it("put on that line's word, then Undo: by its own word once wide", () => {
		const z = shownOff(157);
		z.put(-37)();
		z.wide();
		expect(z.under(OWN)).toBe(3);
	});
});

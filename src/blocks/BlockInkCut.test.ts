import { describe, expect, it } from "vitest";
import { splitStrokeByCircle } from "../ink/Eraser";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { emptyPage, parsePage, serializePage } from "../model/PageData";
import { cutLineOf, sharedLines } from "./BlockInkCut";

type XY = [number, number];

function stroke(id: string, at: XY[], more: Partial<InkStroke> = {}): InkStroke {
	const points = at.map(([x, y], i) => ({ x, y, pressure: 0.2 + i * 0.0731, t: i * 7.6 }));
	return { id, tool: "pen", color: "#315482", width: 2, createdAt: 5000, points, bbox: computeBBox(points, 4), ...more } as InkStroke;
}

function saved(s: InkStroke): InkStroke {
	const [back] = parsePage(serializePage({ ...emptyPage("p.block1"), surface: "block", strokes: [s] }), "p.block1").data.strokes;
	if (!back) throw new Error(`the page's file dropped ${s.id}`);
	return back;
}

function erase(list: InkStroke[], x: number, y = 30, radius = 7): InkStroke[] {
	let n = 0;
	return list.flatMap((s) => splitStrokeByCircle(s, x, y, radius, () => `${s.id}-${x}-${++n}`));
}

function reshaped(s: InkStroke, to: (p: { x: number; y: number }) => { x: number; y: number }, more: Partial<InkStroke> = {}): InkStroke {
	return { ...s, ...more, points: s.points.map((p) => ({ ...p, ...to(p) })) };
}

const wavy = stroke("line", [[40.123, 30.456], [71.337, 33.21], [100.004, 29.995], [133.71, 26.18], [160.5, 31.777], [221.09, 30.2], [280.66, 34.4]]);
const straight = stroke("line", [[40, 30], [280, 30]]);
const turn = (p: { x: number; y: number }) => ({ x: 200 - p.y * 0.8 + p.x * 0.6, y: p.x * 0.8 + p.y * 0.6 });

describe("the line a piece was cut from", () => {
	const cuts: Array<[string, InkStroke, InkStroke[]]> = [
		["one cut", wavy, erase([wavy], 150)],
		["three cuts, each on what the last left", wavy, erase(erase(erase([wavy], 90), 190), 250)],
		["two cuts on one segment, the middle holding no sample", straight, erase(erase([straight], 100), 200)],
	];
	it.each(cuts)("finds it for each piece: %s", (_name, line, pieces) => {
		expect(pieces.length, "precondition: the eraser left pieces").toBeGreaterThan(1);
		const other = saved(stroke("other", [[40, 90], [280, 90]]));
		for (const piece of pieces) {
			const at = (s: InkStroke) => cutLineOf(saved(s), [other, saved(line)])?.id;
			expect.soft(at(piece), `${piece.id} as cut`).toBe("line");
			expect.soft(at({ ...piece, color: "#aa2211" }), `${piece.id} recoloured`).toBe("line");
		}
	});

	it.each(cuts.slice(0, 2))("finds it for a piece moved, resized or turned since: %s", (_name, line, pieces) => {
		for (const piece of pieces) {
			const at = (s: InkStroke) => cutLineOf(saved(s), [saved(line)])?.id;
			expect.soft(at(reshaped(piece, (p) => ({ x: p.x + 31.415, y: p.y + 92.6 }))), `${piece.id} moved`).toBe("line");
			expect.soft(at(reshaped(piece, (p) => ({ x: p.x * 1.7, y: p.y * 1.7 }), { width: piece.width * 1.7 })), `${piece.id} resized`).toBe("line");
			expect.soft(at(reshaped(piece, turn)), `${piece.id} turned`).toBe("line");
		}
	});

	it("gives a piece to the line it lies on, not to another line of the same lift", () => {
		const twin = stroke("twin", wavy.points.map((p): XY => [p.x, p.y + 60]));
		for (const piece of erase([wavy], 150)) expect(cutLineOf(saved(piece), [saved(twin), saved(wavy)])?.id).toBe("line");
	});

	it("finds none for ink of its own", () => {
		const lines = [saved(wavy)];
		const along = erase([{ ...wavy, createdAt: 9000 }], 150)[0]!;
		expect.soft(cutLineOf(saved(along), lines), "drawn along the line at another time").toBeUndefined();
		expect.soft(cutLineOf(saved({ ...erase([wavy], 150)[0]!, tool: "highlighter" }), lines), "another tool").toBeUndefined();
		expect.soft(cutLineOf(saved(reshaped({ ...wavy, id: "copy" }, (p) => ({ x: p.x + 5, y: p.y + 80 }))), lines), "a copy of the whole line put elsewhere").toBeUndefined();
		expect.soft(cutLineOf(saved(wavy), lines), "the line itself").toBeUndefined();
	});

	it("takes a copy of the whole line put right on it for that line, so it is never drawn over it", () => {
		expect(cutLineOf(saved({ ...wavy, id: "copy" }), [saved(wavy)])?.id).toBe("line");
	});
});

describe("the strokes of two sides that carry ink of one line", () => {
	const lower = (s: InkStroke): InkStroke => reshaped(s, (p) => ({ x: p.x + 9, y: p.y + 70 }));
	const paired = (kept: InkStroke[], taken: InkStroke[]): string[] =>
		sharedLines(kept.map(saved), taken.map(saved)).map(([s, l]) => `${s.id} with ${l.id}`).sort();

	it("pairs a line with each of its pieces, whichever side holds the line", () => {
		const pieces = erase(erase([wavy], 90), 190);
		expect(pieces.length, "precondition: the eraser left three pieces").toBe(3);
		expect.soft(paired(pieces, [wavy])).toEqual(pieces.map((s) => `${s.id} with line`).sort());
		expect.soft(paired([wavy], pieces)).toEqual(pieces.map((s) => `line with ${s.id}`).sort());
		expect(paired([wavy], [lower(pieces[0]!), ...pieces.slice(1)]), "a piece moved since").toEqual(pieces.map((s) => `line with ${s.id}`).sort());
	});

	it.each<[string, InkStroke, number, number]>([["with a sample in common", wavy, 110, 230], ["with no sample in common", straight, 100, 200]])(
		"pairs two pieces that lie over each other in part, %s", (_name, line, first, second) => {
			const [left, right] = erase([line], first) as [InkStroke, InkStroke];
			const [newLeft, newRight] = erase([line], second) as [InkStroke, InkStroke];
			expect(paired([newLeft, newRight], [left, right])).toEqual(
				[`${newLeft.id} with ${left.id}`, `${newLeft.id} with ${right.id}`, `${newRight.id} with ${right.id}`].sort());
		});

	it("pairs two pieces with a sample in common after one is moved", () => {
		const [left, right] = erase([wavy], 110) as [InkStroke, InkStroke];
		const newLeft = erase([wavy], 230)[0]!;
		expect(paired([lower(newLeft)], [left, right])).toEqual([`${newLeft.id} with ${left.id}`, `${newLeft.id} with ${right.id}`].sort());
	});

	it("pairs none of two lines that cross or lie close, nor two pieces side by side", () => {
		const crossing = (more: Partial<InkStroke>) => stroke("crossing", [[158, 2], [160, 20], [161, 41], [163, 66]], more);
		const close = { ...reshaped(wavy, (p) => ({ x: p.x, y: p.y + 0.5 })), id: "close", createdAt: 9000 };
		const lighter = crossing({});
		lighter.points = lighter.points.map((p) => ({ ...p, pressure: p.pressure / 3 }));
		expect.soft(paired([wavy], [crossing({ createdAt: 9000 })]), "crossing, drawn at another time").toEqual([]);
		expect.soft(paired([wavy], [lighter]), "crossing, of the same lift").toEqual([]);
		expect.soft(paired([wavy], [close]), "close along it").toEqual([]);
		const [left, right] = erase([wavy], 150) as [InkStroke, InkStroke];
		expect(paired([left], [right]), "the two sides of one cut").toEqual([]);
	});

	it("pairs no second copy of a line or a piece put elsewhere", () => {
		const [left, right] = erase([wavy], 150) as [InkStroke, InkStroke];
		const copy = (s: InkStroke): InkStroke => ({ ...lower(s), id: "copy" });
		expect.soft(paired([wavy], [copy(wavy), left, right]), "a copy of the line, on the side of the pieces").toEqual([`line with ${left.id}`, `line with ${right.id}`].sort());
		expect.soft(paired([copy(wavy), wavy], [left, right]), "a copy of the line, beside it").toEqual([`line with ${left.id}`, `line with ${right.id}`].sort());
		expect(paired([copy(left), left, right], [wavy]), "a copy of a piece, beside it").toEqual([`${left.id} with line`, `${right.id} with line`].sort());
	});
});

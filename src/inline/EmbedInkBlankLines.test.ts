import { describe, expect, it } from "vitest";
import type { InkStroke, LineAnchor } from "../ink/Stroke";
import type { AttachmentRecord } from "./InkAttachments";
import { embedInkDy, lineTopIn, shownStrokes, splitLines, type BlockLines, type LineSpans } from "./EmbedInkLines";
import { aboveOf, lineKey, newAboveRun } from "./LineAnchor";

const LINE = 24;
const MARGIN = 16;
const FM = ["---", "handwriting-page-id: 6a670000-0000-4000-8000-00000000000a", "---"];
const A_BODY = ["Testing", "", "", "", "", "", "Testing123"];
const B_BODY = ["", "", "", "", "", "", "", "", "Testing123"];

interface Note {
	name: string;
	lines: readonly string[];
	spans: LineSpans;
	f: number;
	blanks: number[];
}

function note(name: string, body: readonly string[], fm: boolean): Note {
	const lines = splitLines([...(fm ? FM : []), ...body].join("\n"));
	const f = fm ? FM.length : 0;
	const blocks: BlockLines[] = [];
	const blanks: number[] = [];
	let top = 0;
	body.forEach((text, j) => {
		if (text === "") {
			blanks.push(f + j);
			return;
		}
		const t = top;
		blocks.push({ lineStart: f + j, lineEnd: f + j, box: () => ({ top: t, height: LINE }), lineHeight: () => LINE });
		top += LINE + MARGIN;
	});
	return { name, lines, f, blanks, spans: { lines, blocks, skip: fm ? [{ from: 0, to: f - 1 }] : [] } };
}

const A = note("a", A_BODY, false);
const A_FM = note("a with page-id frontmatter", A_BODY, true);
const B = note("b", B_BODY, false);
const B_FM = note("b with page-id frontmatter", B_BODY, true);

const editorTop = (N: Note, n: number) => (n - 1 - N.f) * LINE;
const aboveIn = (lines: readonly string[], n: number) => aboveOf(newAboveRun(), n, (k) => lineKey(lines[k - 1]!));

let serial = 0;
function anchored(N: Note, n: number, below = 4, x = 8): InkStroke {
	const y = editorTop(N, n) + below;
	const a: LineAnchor = { line: n, top: editorTop(N, n), y, key: lineKey(N.lines[n - 1]!), width: 668, fontPx: 16, above: aboveIn(N.lines, n) };
	return {
		id: `b${serial++}`,
		tool: "pen",
		color: "#000000",
		width: 2,
		createdAt: 0,
		points: [{ x: x + 2, y: y + 2, pressure: 0.5, t: 0 }, { x: x + 32, y: y + 2, pressure: 0.5, t: 9 }],
		bbox: { x, y, width: 34, height: 4 },
		lineAnchor: a,
	} as InkStroke;
}

const notRightAbove = (N: Note) => N.blanks.slice(0, -1);
const rightAbove = (N: Note) => N.blanks[N.blanks.length - 1]!;

describe("RED at 23a4686b: a blank line not right above the text below keeps its place (issue 67)", () => {
	it.each([A, A_FM])("note $name: each blank line under \"Testing\" keeps its distance under it, at its editor top", (N) => {
		const got = notRightAbove(N).map((i) => lineTopIn(N.spans, i));
		expect(got).toEqual(notRightAbove(N).map((i) => editorTop(N, i + 1)));
	});

	it.each([B, B_FM])("note $name: no text above, the run counts down from the first block's top, frontmatter not counted", (N) => {
		const got = notRightAbove(N).map((i) => lineTopIn(N.spans, i));
		expect(got).toEqual(notRightAbove(N).map((i) => editorTop(N, i + 1)));
	});

	it.each([A, A_FM, B, B_FM])("note $name: a stroke on each blank line not right above the text is shown where it was drawn (dy 0)", (N) => {
		const strokes = notRightAbove(N).map((i) => anchored(N, i + 1, 10));
		const shown = shownStrokes(strokes, N.spans);
		expect(shown.map((s) => s.bbox.y)).toEqual(strokes.map((s) => s.bbox.y));
		expect(shown.every((s) => s.bbox.y >= 0)).toBe(true);
	});

	it("the middle of note a's gap (today's tie): strokes on body lines 3 and 4 are shown 24 px apart, at their editor tops", () => {
		const upper = anchored(A, 3), lower = anchored(A, 4);
		const [u, l] = shownStrokes([upper, lower], A.spans);
		expect([u!.bbox.y, l!.bbox.y]).toEqual([upper.bbox.y, lower.bbox.y]);
		expect(l!.bbox.y - u!.bbox.y).toBe(LINE);
	});

	it("text with no block above a run (a comment line): the run counts down from the block below's top (a block above that text blocks counts as none above)", () => {
		const lines = ["Text", "%% a comment %%", "", "", "", "More"];
		const blocks: BlockLines[] = [
			{ lineStart: 0, lineEnd: 0, box: () => ({ top: 0, height: LINE }), lineHeight: () => LINE },
			{ lineStart: 5, lineEnd: 5, box: () => ({ top: LINE + MARGIN, height: LINE }), lineHeight: () => LINE },
		];
		const spans: LineSpans = { lines, blocks, skip: [] };
		expect([2, 3, 4].map((i) => lineTopIn(spans, i))).toEqual([40, 64, 16]);
	});
});

describe("GUARD, green at 23a4686b: what the rule keeps", () => {
	it.each([A, A_FM])("note $name: the line right above \"Testing123\" rides it, one line above its top (the 10-18 case)", (N) => {
		expect(lineTopIn(N.spans, rightAbove(N))).toBe(LINE + MARGIN - LINE);
	});

	it.each([B, B_FM])("note $name: the line right above \"Testing123\" rides it, one line above its top (the 10-18 case)", (N) => {
		expect(lineTopIn(N.spans, rightAbove(N))).toBe(0 - LINE);
	});

	it("ink on a word whose top pokes into the blank line right above it stays on the word (the 10-18 case)", () => {
		const s = anchored(A, rightAbove(A) + 1, 20);
		const [v] = shownStrokes([s], A.spans);
		expect(v!.bbox.y).toBe(LINE + MARGIN - 4);
	});
});

describe("GUARD, green at 23a4686b and through the fix: what a fix must not move", () => {
	it.each([A, A_FM])("ink on a text line of note $name stays on its word: dy is the block's top less the editor's (B67-4)", (N) => {
		const first = N.f + 1, last = N.f + A_BODY.length;
		expect(embedInkDy(anchored(N, first), N.spans)).toBe(0 - editorTop(N, first));
		expect(embedInkDy(anchored(N, last), N.spans)).toBe(LINE + MARGIN - editorTop(N, last));
	});

	it("a stroke with no anchor keeps its page position: drawn as stored, the same object (B67-4)", () => {
		const free = { ...anchored(A, 3), id: "free", lineAnchor: undefined } as InkStroke;
		const list = [anchored(A, 1), free];
		const shown = shownStrokes(list, A.spans);
		expect(shown[1]).toBe(free);
	});

	it.each([A, A_FM, B, B_FM])("every blank line of note $name has a top: never null (B67-5)", (N) => {
		const t = N.blanks.map((i) => lineTopIn(N.spans, i));
		expect(t.every((v) => typeof v === "number" && Number.isFinite(v)), `blank line tops ${JSON.stringify(t)}`).toBe(true);
	});

	it("an attached member anchored on blank line 1 of note b keeps its group's sideways move, dx 30 (B67-5)", () => {
		const member = { ...anchored(B, 1, 4, 60), id: "m67" } as InkStroke;
		const record: AttachmentRecord = {
			v: 1,
			id: "g67",
			strokeIds: ["m67"],
			target: { from: 8, to: 18 } as unknown as AttachmentRecord["target"],
			ref: { x: 60, y: 0 },
			layout: { width: 668, font: 16 },
			probe: { id: "m67", x: 62, y: 6 },
			shown: { dx: 30, dy: 0 },
		};
		const [view] = shownStrokes([member], B.spans, 1, null, [record]);
		expect(view!.bbox.x).toBe(member.bbox.x + 30);
	});

	it("strokes on blank lines 1 and 3 of note b keep their editor distance, 48 px: no clamp piles them on one line (B67-6)", () => {
		const one = anchored(B, 1), three = anchored(B, 3);
		const [o, t] = shownStrokes([one, three], B.spans);
		expect(t!.bbox.y - o!.bbox.y).toBe(2 * LINE);
	});

	it.each([A, A_FM, B, B_FM])("showing note $name writes nothing: each stored stroke's points, bbox and line anchor are as they were (B67-7)", (N) => {
		const strokes = N.blanks.map((i) => anchored(N, i + 1, 10)).concat(anchored(N, N.lines.length));
		const before = JSON.stringify(strokes);
		const shown = shownStrokes(strokes, N.spans);
		expect(JSON.stringify(strokes)).toBe(before);
		shown.forEach((s, k) => {
			if (s.bbox.y !== strokes[k]!.bbox.y) expect(s).not.toBe(strokes[k]);
		});
	});
});

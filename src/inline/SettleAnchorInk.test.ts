import { EditorState, type ChangeSpec } from "@codemirror/state";
import { afterEach, describe, expect, it, vi } from "vitest";
import { inlineInk, type InkOverlayPlugin } from "./InkOverlay";
import { heldPlaceFollows, settleAnchorAt, settleAnchorLines } from "./InkOverlayPinch";

const SIG = { width: 700, fontPx: 16, charWidth: 8 }, STARTS = [0, 10, 20, 30];
type Ink = { id: string; x: number; y: number; line?: number; width?: number; down?: number };
function note(canvasMode: boolean, ink: Ink[], pictures: { x: number; y: number }[] = [], groups: { id: string; strokeIds: string[]; target: { from: number } }[] = [], { top = 0, right = 400, room = -1 } = {}): InkOverlayPlugin {
	vi.spyOn(inlineInk, "strokes").mockReturnValue(ink.map(({ id, x, y, line, width = SIG.width }) => ({ id, bbox: { x, y, width: 20, height: 4 }, ...(line && { lineAnchor: { line, width, fontPx: SIG.fontPx } }) })) as any);
	vi.spyOn(inlineInk, "images").mockReturnValue(pictures.map(p => ({ ...p, id: "picture", width: 40, height: 40 })) as any);
	const els = STARTS.map((pos, i) => ({ pos, classList: { contains: () => i === room }, getBoundingClientRect: () => ({ left: right - 400, right, top: 100 + 12 * i, bottom: 112 + 12 * i }) })) as any[];
	els.forEach((el, i) => { el.previousElementSibling = els[i - 1] ?? null; el.nextElementSibling = els[i + 1] ?? null; });
	const at = (pos: number) => STARTS.filter(l => l <= pos).length - 1;
	return {
		canvasMode, cssScale: .5, dpr: 2, filePath: () => "note.md", lastSyncRectLeft: 0, lastSyncRectTop: 100, camera: { screenToWorld: (x: number, y: number) => ({ x, y }) },
		lineAnchorDy: (s: { id: string }) => ink.find(i => i.id === s.id)!.down ?? 0, lineAnchors: { sig: SIG, follow: { groups: () => groups.values() } },
		view: {
			contentDOM: { firstElementChild: els[0], lastElementChild: els[3], getBoundingClientRect: () => ({ left: right - 400, right, top: 100 }) }, scrollDOM: { getBoundingClientRect: () => ({ left: 0, right: 400, top, bottom: 700 }) },
			documentTop: 100, scaleY: .5, state: { doc: { length: 39, lines: 4, line: (n: number) => ({ from: STARTS[n - 1]! }) } }, posAtDOM: (el: any) => el.pos, lineBlockAt: (pos: number) => { if (pos > 39) throw new RangeError(`Invalid position ${pos} in document of length 39`); return { from: STARTS[at(pos)]!, to: STARTS[at(pos)]! + 9, top: 12 * at(pos) }; },
		},
	} as unknown as InkOverlayPlugin;
}
const FINGERS = 248, held = (o: InkOverlayPlugin, x?: number, y = FINGERS) => settleAnchorAt(o, y, x), line = (n: number) => ({ pos: STARTS[n - 1], top: 24 * (n - 1), paintScale: .5, dpr: 2 });

afterEach(() => vi.restoreAllMocks());
describe.each([["an infinite canvas", true], ["a regular note", false]])("under the text of %s", (_, canvas) => {
	it.each<[string, Ink[], number]>([
		["the line of the ink nearest the fingers", [{ id: "a", x: 390, y: 296, line: 4 }], 4],
		["that line further up in the note too", [{ id: "a", x: 390, y: 296, line: 2 }], 2],
		["the nearer one's", [{ id: "a", x: 390, y: 700, line: 4 }, { id: "b", x: 390, y: 320, line: 2 }, { id: "c", x: 390, y: 600 }], 2],
		["by where the ink is shown, not by where it was drawn", [{ id: "a", x: 390, y: 1300, down: -1000, line: 2 }, { id: "b", x: 390, y: 700, line: 3 }], 2],
		["the last line's where no ink is in the pane", [{ id: "a", x: 390, y: 1300 }, { id: "b", x: 900, y: 296 }], 4],
		["the last line's in a note with no ink", [], 4],
	])("%s", (_, ink, n) => expect(held(note(canvas, ink))).toMatchObject(line(n)));

	it.each<[string, Ink[]]>([
		["ink with no line", [{ id: "a", x: 390, y: 296 }]], ["ink with no line that is nearer than one that has one", [{ id: "a", x: 390, y: 296 }, { id: "b", x: 390, y: 400, line: 4 }]],
		["ink whose line was taken at another width of the text", [{ id: "a", x: 390, y: 296, line: 4, width: 420 }]], ["ink whose line the note no longer has", [{ id: "a", x: 390, y: 296, line: 9 }]],
	])("nothing for %s", (_, ink) => expect(held(note(canvas, ink))).toBeNull());

	it("nothing for a placed picture", () => expect(held(note(canvas, [{ id: "a", x: 390, y: 500, line: 4 }], [{ x: 380, y: 290 }]))).toBeNull());
	it("the words that ink is attached to", () => expect(held(note(canvas, [{ id: "a", x: 390, y: 296 }], [], [{ id: "g", strokeIds: ["a"], target: { from: 23 } }]))).toMatchObject(line(3)));
	it("the last line for words the note no longer has: the text got shorter than where they stood", () => expect(held(note(canvas, [{ id: "a", x: 390, y: 296, line: 2 }], [], [{ id: "g", strokeIds: ["a"], target: { from: 99 } }]))).toMatchObject(line(4)));
	it("for a contact that writes, whatever ink is there: the last line of a regular note, nothing on an infinite canvas", () => {
		for (const n of [undefined, 2]) { const o = settleAnchorAt(note(canvas, [{ id: "a", x: 390, y: 296, line: n }]), FINGERS, null); canvas ? expect(o).toBeNull() : expect(o).toMatchObject(line(4)); }
	});
	it.each<[string, number, Partial<Ink>, number | null]>([
		["the last line under which the fingers are, not ink with no line further off", 20, { y: 416 }, 4], ["the last line, not ink further off that hangs on another", 20, { y: 416, line: 2 }, 4],
		["nothing for ink with no line that is nearer than the text", 300, { y: 416 }, null], ["the last line where both are as near", 160, { y: 416 }, 4], ["nothing for ink with no line that is nearer by a px", 161, { y: 416 }, null],
	])("%s", (_, under, at, n) => {
		const o = held(note(canvas, [{ id: "a", x: 390, y: 0, ...at }]), undefined, 148 + under / 2);
		n === null ? expect(o).toBeNull() : expect(o).toMatchObject(line(n));
	});
	it.each([["over the pane", { top: 200 }], ["left of the pane", { right: -20 }], ["further off across than the ink, the fingers beside the column", { right: 60 }]])("what the ink in the pane hangs on where the text is %s", (_, at) => {
		const under = (ink: Ink[]) => held(note(canvas, ink, [], [], at), 350);
		expect(under([{ id: "a", x: 690, y: 700 }])).toBeNull();
		expect(under([{ id: "a", x: 690, y: 700, line: 2 }])).toMatchObject(line(2));
		expect(under([]), "and the last line where the pane shows no ink").toMatchObject(line(4));
	});
	it("the ink nearest the fingers across, too", () => {
		const o = note(canvas, [{ id: "a", x: 100, y: 296, line: 2 }, { id: "b", x: 700, y: 296, line: 3 }]);
		expect([held(o, 60), held(o, 350)]).toMatchObject([line(2), line(3)]);
	});
});

describe("beside a line, the third of four", () => {
	const LOOSE: Ink = { id: "a", x: 390, y: 40 }, TIED: Ink = { ...LOOSE, line: 2 }, beside = (canvas: boolean, ink: Ink[], right: number, x: number | null = 350) => settleAnchorAt(note(canvas, ink, [], [], { right }), 130, x);
	it.each([["left", -20], ["left, by its edge", 0], ["right", 800]])("the column out of the pane at its %s, an infinite canvas: what the ink nearest the fingers hangs on, else nothing", (_, right) => {
		expect(beside(true, [TIED], right)).toMatchObject(line(2));
		expect([beside(true, [LOOSE], right), beside(true, [LOOSE, { ...TIED, id: "b", y: 90 }], right), beside(true, [], right), beside(true, [{ ...TIED, x: 900 }], right), beside(true, [TIED], right, null)]).toEqual([null, null, null, null, null]);
	});
	it("the line itself with a px of the column in the pane, and on a regular note, for a contact that writes too", () => {
		for (const x of [350, null]) for (const o of [beside(true, [LOOSE], 1, x), beside(true, [LOOSE], 799, x), beside(false, [LOOSE], -20, x)]) expect(o).toMatchObject(line(3));
	});
	it("the room the editor keeps for lines it has not drawn, in the third's place and the column out of the pane, an infinite canvas: what the ink hangs on too, else nothing", () => {
		const at = (ink: Ink[], { canvas = true, right = -20, room = 2, y = 130 } = {}) => settleAnchorAt(note(canvas, ink, [], [], { right, room }), y, 350);
		expect(at([TIED])).toMatchObject(line(2));
		expect([at([LOOSE]), at([]), at([TIED], { right: 1 }), at([TIED], { canvas: false }), at([TIED], { room: 3, y: FINGERS })], "loose ink, none, a px of the column in the pane, a regular note, under a text whose end is not drawn").toEqual([null, null, null, null, null]);
	});
});

describe("the held place when the text changes under the fingers or while the page settles", () => {
	const after = (key: "pinchAnchor" | "panAnchorHold", changes: (at: (n: number) => { from: number; to: number }, end: number) => ChangeSpec, n = 6): string | null => {
		const { doc } = EditorState.create({ doc: Array.from({ length: 8 }, (_, i) => `line ${i + 1}`).join("\n") }), by = {}, o = { pinchAnchor: null, panAnchorHold: null, [key]: by } as unknown as InkOverlayPlugin;
		settleAnchorLines.set(by, { pos: doc.line(n).from, top: 120, paintScale: 1, dpr: 1 });
		const tr = EditorState.create({ doc }).update({ changes: changes(k => doc.line(k), doc.length) });
		heldPlaceFollows(o, tr as any);
		const now = settleAnchorLines.get(by);
		if (now) expect([now.top, tr.state.doc.lineAt(now.pos).from]).toEqual([120, now.pos]);
		return now ? tr.state.doc.lineAt(now.pos).text : null;
	};
	it.each(["pinchAnchor", "panAnchorHold"] as const)("goes along with its line, of %s", key => {
		expect(after(key, at => ({ from: at(2).from, to: at(4).from })), "lines above are gone").toBe("line 6");
		expect(after(key, at => ({ from: at(1).from, to: at(6).from })), "all lines above are gone").toBe(null);
		expect(after(key, () => ({ from: 0, insert: "a line of another pane\n" })), "a line more above").toBe("line 6");
		expect(after(key, at => ({ from: at(6).from, insert: "put in right above\n" })), "a line more right above").toBe("line 6");
		expect(after(key, at => ({ from: at(6).from, insert: "the " })), "words more at its start").toBe("the line 6");
		expect(after(key, at => ({ from: at(6).from, to: at(6).to, insert: "other words" })), "its words are others").toBe("other words");
		expect(after(key, (at, end) => ({ from: at(7).from, to: end })), "the text under it is gone").toBe("line 6");
		expect(after(key, () => ({ from: 0, insert: "above\n" }), 1), "the first line").toBe("line 1");
	});
	it.each(["pinchAnchor", "panAnchorHold"] as const)("nothing is held where the line was taken away, of %s", key => {
		expect(after(key, (at, end) => ({ from: at(3).to, to: end })), "the text's second half").toBeNull();
		expect(after(key, at => ({ from: at(5).to, to: at(6).to })), "that line alone").toBeNull();
		expect(after(key, (at, end) => ({ from: at(3).to, to: at(8).from }), 8), "all between it and the third line, and its break").toBeNull();
	});
	it("nothing to do where nothing is held", () => {
		const tr = EditorState.create({ doc: "a" }).update({ changes: { from: 0, to: 1 } });
		expect(() => heldPlaceFollows({ pinchAnchor: null, panAnchorHold: null } as unknown as InkOverlayPlugin, tr as any)).not.toThrow();
	});
});

import { describe, expect, it } from "vitest";
import { Text } from "@codemirror/state";
import { LineAnchors, editorLineLayout, oldHeights } from "./LineAnchor";
import { computeBBox, type InkStroke } from "../ink/Stroke";

const PATH = "note.md";
const strokeAt = (id: string, y: number): InkStroke => {
	const points = [0, 1, 2, 3].map((i) => ({ x: 10 + i * 4, y: y + 4 + (i % 2) * 2, pressure: 0.5, t: i }));
	return { id, tool: "pen", color: "#111", width: 1, points, bbox: computeBBox(points, 2), createdAt: 1 };
};

function editor(blocks: Parameters<typeof editorLineLayout>[2] = []) {
	const doc = Text.of(Array.from({ length: 6 }, (_, i) => `line ${i + 1} words`));
	const view = { h: 40, inView: true, state: { doc }, lineBlockAt: (pos: number) => { const n = doc.lineAt(pos).number; return { top: (n - 1) * view.h, bottom: n * view.h }; } };
	const anchors = new LineAnchors(() => editorLineLayout(view, 1, blocks));
	anchors.setSignature({ width: 892, fontPx: 26, charWidth: 14 });
	return { view, anchors };
}

describe("a stroke put down while the editor's heights are another zoom's", () => {
	it.each([["", []], [" with a handwriting block over it", [{ top: 40, height: 20, pageId: "b" }]]] as const)("has no line%s, the ink before it keeps its own, and the next one has its line once the text is read", (_, blocks) => {
		const { view, anchors } = editor(blocks as never), before = strokeAt("before", 125), during = strokeAt("during", 125), after = strokeAt("after", 125);
		anchors.anchorNew(PATH, before);
		const had = { ...before.lineAnchor! };
		expect(had.line).toBeGreaterThan(1);
		oldHeights.add(view); view.inView = false; view.h = 20;
		expect(anchors.anchorNew(PATH, during)).toBe(false);
		expect(during.lineAnchor).toBeUndefined();
		expect(before.lineAnchor).toEqual(had);
		view.inView = true; view.h = 40;
		anchors.anchorNew(PATH, after);
		expect(after.lineAnchor!.line).toBe(had.line);
		expect(during.lineAnchor).toBeUndefined();
	});

	it("an editor out of the pane whose heights are this zoom's gives its line as ever", () => {
		const { view, anchors } = editor(), s = strokeAt("s", 125);
		view.inView = false;
		anchors.anchorNew(PATH, s);
		expect(s.lineAnchor!.line).toBe(4);
	});
});

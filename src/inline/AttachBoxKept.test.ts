/** The group's box after a pin drop sets the note's list again and stores its members lower, in place. */
import { beforeEach, describe, expect, it } from "vitest";
import { Text } from "@codemirror/state";
import { LineAnchors, type LineLayout } from "./LineAnchor";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { targetAt, type AttachmentRecord } from "./InkAttachments";
import { groupBoxes } from "./AttachDecoration";
import { emptyPage, type PageData, type ParseResult } from "../model/PageData";
import { InlineInkStore, type InlineInkHost } from "./InlineInkStore";

const SIG = { width: 892, fontPx: 26, charWidth: 14 };
const PATH = "note.md";
const LINES = 40;
const doc = Text.of(Array.from({ length: LINES }, (_, i) => `line ${i + 1} words`));
const DOC = doc.toString();
/** Two text lines at the editor's pitch here: what the members are stored lower by when the drop settles them. */
const SETTLE_DY = 57;

function strokeAt(id: string, x: number, y: number): InkStroke {
	const points = [0, 1, 2, 3].map((i) => ({ x: x + i * 4, y: y + 4 + (i % 2) * 2, pressure: 0.5, t: i }));
	return { id, tool: "pen", color: "#111", width: 1, points, bbox: computeBBox(points, 2), createdAt: 1 };
}

function pageWith(id: string, strokes: InkStroke[]): PageData {
	const p = emptyPage(id);
	p.surface = "inline";
	p.strokes = strokes;
	return p;
}

class FakeHost implements InlineInkHost {
	sidecars = new Map<string, ParseResult>();
	readPageId(path: string): string | null {
		return path === PATH ? "p1" : null;
	}
	async claimId(_path: string, proposedId: string): Promise<{ pageId: string }> {
		return { pageId: proposedId };
	}
	async loadSidecar(pageId: string): Promise<ParseResult | null> {
		return this.sidecars.get(pageId) ?? null;
	}
	scheduleSidecar(): void {}
	notify(): void {}
}

/** The group's record on `word`: a new object and a new member list each call, as an Attach makes it. */
const recordOn = (word: string): AttachmentRecord => {
	const from = DOC.indexOf(word);
	return { v: 1, id: "att-1", strokeIds: ["s1", "s2"], target: targetAt(DOC, from, from + word.length, "range"), ref: { x: 0, y: 80 }, layout: { width: 892, font: 26 }, probe: { id: "s1", x: 10, y: 89 } };
};

let store: InlineInkStore;

beforeEach(async () => {
	store = new InlineInkStore();
	const host = new FakeHost();
	store.attachHost(host);
	host.sidecars.set("p1", { data: pageWith("p1", [strokeAt("s1", 10, 85), strokeAt("s2", 40, 90), strokeAt("free", 10, 205), strokeAt("free2", 60, 245)]), recovered: false, damaged: false } as ParseResult);
	await store.ensureLoaded(PATH);
});

/** Line anchors over the store's list, s1 and s2 in a read group on line 3, and the free list answered once. */
function anchorsOver(list: AttachmentRecord[]) {
	const layout = (): LineLayout => ({ lines: doc.lines, lineText: (n) => doc.line(n).text, lineTop: (n) => (n - 1) * 40, pxPerWorld: 1 });
	const anchors = new LineAnchors(layout);
	anchors.setSignature(SIG);
	anchors.drawn(1, LINES);
	anchors.drawn(1, LINES, true, true);
	anchors.follow.setList(list);
	anchors.follow.measure({ inView: () => true, refAt: () => ({ x: 6, y: 92 }), blockTop: () => 80 });
	anchors.freeFor(PATH, store.strokes(PATH));
	return anchors;
}

/** The group's shown box with no correction, read the way the selection chrome reads it. */
function boxOf(anchors: LineAnchors, list: AttachmentRecord[]) {
	const members = anchors.freeFor(PATH, store.strokes(PATH)).members;
	const boxes = groupBoxes(list, members, () => ({ dx: 0, dy: 0 }), () => true, () => undefined);
	expect(boxes.length, "premise: one box for the group").toBe(1);
	return { box: boxes[0]!.box, members };
}

describe("the group's box after a pin drop", () => {
	it("members stored where they are shown after the list is set again: the box moves with them", () => {
		const list = [recordOn("line 3 words")], anchors = anchorsOver(list);
		const before = boxOf(anchors, list);
		// The drop: the record on its new words with the same members, then each member stored where it is shown.
		const dropped = [recordOn("line 1 words")];
		anchors.follow.setList(dropped);
		store.moveStrokes(PATH, ["s1", "s2"], 0, SETTLE_DY);
		const patched = anchors.freeCounts.patched;
		const after = boxOf(anchors, dropped);
		expect(anchors.freeCounts.patched - patched, "premise: the patch path answered").toBe(1);
		const stored = store.strokes(PATH).filter((s) => s.id === "s1" || s.id === "s2");
		expect(Math.min(...stored.map((s) => s.bbox.y)) - before.box.y, "premise: the members are stored lower by the settle").toBeCloseTo(SETTLE_DY, 6);
		expect(after.box.y - before.box.y, "the box moved with its members").toBeCloseTo(SETTLE_DY, 6);
		expect(after.box.height, "the box keeps its size").toBeCloseTo(before.box.height, 6);
	});
});

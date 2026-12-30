import { describe, expect, it } from "vitest";
import { ChangeSet, Text } from "@codemirror/state";
import type { ViewUpdate } from "@codemirror/view";
import { AttachFollow, GROUP_READS_PER_MEASURE, applyAttachOp, type FollowMeasure } from "./AttachFollow";
import { resolveAttachments, targetAt, type AttachmentData, type AttachmentRecord } from "./InkAttachments";
import { InkOverlayPlugin } from "./InkOverlay";
import { inlineInk } from "./InkOverlayRegistry";
import { LineAnchors } from "./LineAnchor";
import { emptyPage, parsePage, serializePage } from "../model/PageData";
import type { InkStroke } from "../ink/Stroke";

const DOC = "Intro line here.\nThe word benzene sits in this line.\nLast line of the note.\n";
const LH = 40, PX = 2;
const lineOf = (doc: string, pos: number) => doc.slice(0, pos).split("\n").length - 1;
const blockTopIn = (doc: string) => (pos: number) => lineOf(doc, pos) * LH;
const record = (): AttachmentRecord => {
	const from = DOC.indexOf("benzene");
	return { v: 1, id: "att-1", strokeIds: ["s1", "s2"], target: targetAt(DOC, from, from + 7, "range"), ref: { x: 36, y: 20 }, layout: { width: 672, font: 19 }, probe: { id: "s1", x: 40, y: 24 } };
};
const apply = (doc: string, cs: ChangeSet) => cs.apply(Text.of(doc.split("\n"))).toString();
const stroke = (id: string, y: number): InkStroke => ({
	id, tool: "pen", color: "#000000", width: 2,
	points: [{ x: 40, y, pressure: 0.5, t: 0 }, { x: 60, y: y + 8, pressure: 0.5, t: 8 }],
	bbox: { x: 40, y, width: 20, height: 8 }, createdAt: 1,
}) as InkStroke;
const STROKES = [stroke("s1", 24), stroke("s2", 30)];

function written(list: readonly AttachmentData[], strip = false): AttachmentData[] {
	const json = serializePage({ ...emptyPage("pg-last-shown"), strokes: STROKES, attachments: [...list] });
	let text = json;
	if (strip) {
		const o = JSON.parse(json) as { attachments: Array<Record<string, unknown>> };
		for (const a of o.attachments) delete a.shown;
		text = JSON.stringify(o);
	}
	const back = parsePage(text, "pg-last-shown").data;
	expect(back.strokes.map((s) => s.points[0]!.y)).toEqual([24, 30]);
	return back.attachments ?? [];
}

function followedDown(): { follow: AttachFollow; doc: string; list: readonly AttachmentData[] } {
	const follow = new AttachFollow();
	follow.setList([record()]);
	follow.attached(record(), LH);
	const cs = ChangeSet.of([{ from: 0, insert: "a\n" }], DOC.length);
	const doc = apply(DOC, cs);
	const list = follow.docChanged(cs, blockTopIn(doc), PX);
	expect(follow.groupOffset("att-1")).toEqual({ dx: 0, dy: 20 });
	return { follow, doc, list };
}

function overlayFollowedDown(path: string): { overlay: InkOverlayPlugin; doc: string; measure: (taller: number) => void; writes: () => number } {
	const rec = inlineInk.record(path);
	rec.pageId = `page-${path}`;
	rec.basePage = { ...emptyPage(rec.pageId), attachments: [record()] };
	let writes = 0;
	Object.defineProperty(inlineInk, "persist", { value: () => { writes++; }, configurable: true });
	const state = { doc: Text.of(DOC.split("\n")) };
	let shift = 0;
	const top = (pos: number) => {
		const line = lineOf(state.doc.toString(), pos);
		return line === 0 ? 0 : line * LH + shift;
	};
	const view = {
		state, scaleY: PX, viewport: { from: 0, to: Infinity }, lineBlockAt: (pos: number) => ({ top: top(pos) }),
		requestMeasure: (req: { read: () => unknown; write: (m: unknown) => void }) => req.write(req.read()),
	};
	const overlay = Object.create(InkOverlayPlugin.prototype) as InkOverlayPlugin;
	Object.assign(overlay, {
		view, fontZoom: 1, lineAnchorState: new LineAnchors(() => null), lineAnchorsMoved: () => {}, filePath: () => path,
		followRefAt: (pos: number) => ({ x: 36, y: top(pos) / PX }),
	});
	const follow = overlay.lineAnchors.follow;
	follow.setList(inlineInk.attachments(path));
	follow.attached(record(), LH);
	const changes = ChangeSet.of([{ from: 0, insert: "a\n" }], state.doc.length);
	state.doc = changes.apply(state.doc);
	overlay.followDocChanged(path, { changes } as unknown as ViewUpdate);
	expect(follow.groupOffset("att-1")).toEqual({ dx: 0, dy: 20 });
	const measure = (taller: number) => {
		shift = taller;
		overlay.requestFollowMeasure();
	};
	return { overlay, doc: state.doc.toString(), measure, writes: () => writes };
}

interface AfterZoom { typed(insert: string): void; measured(taller: number): void; zoomed(to: number): void; focus: { here: boolean }; overlay: InkOverlayPlugin; written: number[] }

function typedAfterZoom(path: string, read: number, now: number, insert: string, { picture = 0, lineAt = undefined as number | undefined, groups = 1, then = undefined as ((pane: AfterZoom) => void) | undefined } = {}): { shown: number[]; kept: number[] } {
	const text = "Intro\n\n\n\n\nThe word benzene sits in this line.\nLast line.\n", from = text.indexOf("benzene");
	const rec = inlineInk.record(path), ids = Array.from({ length: groups }, (_, i) => `att-${i}`);
	rec.pageId = `page-${path}`;
	rec.basePage = { ...emptyPage(rec.pageId), attachments: ids.map((id) => ({ ...record(), id, strokeIds: [`${id}-s`], target: targetAt(text, from, from + 7, "range"), ref: { x: 36, y: 100 + picture } })) };
	const written: number[] = [];
	Object.defineProperty(inlineInk, "persist", { value: () => { written.push(answer().kept[0]!); }, configurable: true });
	const state = { doc: Text.of(text.split("\n")) }, lines = state.doc.lines, focus = { here: true };
	let taller = 0;
	const top = (pos: number): number => {
		const line = lineOf(state.doc.toString(), pos), typed = Math.min(line, state.doc.lines - lines);
		return view.viewport.to > 0 ? (line * 20 + (line > 1 ? picture : 0)) * view.scaleY : (typed * 20 + taller) * view.scaleY + (line - typed) * 20 * (lineAt ?? view.scaleY);
	};
	const view = {
		state, scaleY: read, viewport: { from: 0, to: text.length }, lineBlockAt: (pos: number) => ({ top: top(pos) }),
		requestMeasure: (req: { read: () => unknown; write: (m: unknown) => void }) => req.write(req.read()),
	};
	const overlay = Object.create(InkOverlayPlugin.prototype) as InkOverlayPlugin;
	Object.assign(overlay, {
		view, fontZoom: 1, lineAnchorState: new LineAnchors(() => null, () => focus.here), lineAnchorsMoved: () => {}, filePath: () => path,
		followRefAt: (pos: number) => ({ x: 36, y: top(pos) / view.scaleY }),
	});
	for (const pane of [overlay.lineAnchors, new LineAnchors(() => null, () => !focus.here)]) pane.tracks(path, inlineInk.strokes(path));
	const follow = overlay.lineAnchors.follow, round = (y: number) => Math.round(y * 1e6) / 1e6;
	const answer = () => ({ shown: ids.map((id) => round(follow.groupOffset(id)?.dy ?? NaN)), kept: inlineInk.attachments(path).map((a) => round((a as AttachmentRecord).shown?.dy ?? 0)) });
	follow.setList(inlineInk.attachments(path));
	for (let read = 0; read < groups; read += GROUP_READS_PER_MEASURE) overlay.requestFollowMeasure();
	expect(answer().shown, "premise: read on its word").toEqual(ids.map(() => 0));
	view.viewport = { from: 0, to: 0 };
	const measured = (more: number) => {
		taller += more;
		follow.layoutChanged();
		overlay.requestFollowMeasure();
	};
	const zoomed = (to: number) => {
		view.scaleY = to;
		measured(0);
	};
	zoomed(now);
	expect(answer().shown, "premise: the zoom alone moves nothing").toEqual(ids.map(() => 0));
	const typed = (insert: string) => {
		const changes = ChangeSet.of([{ from: 0, insert }], state.doc.length);
		state.doc = changes.apply(state.doc);
		overlay.followDocChanged(path, { changes } as unknown as ViewUpdate);
	};
	typed(insert);
	then?.({ typed, measured, zoomed, focus, overlay, written });
	return answer();
}

const withoutTarget = (doc: string) => doc.replace("benzene ", "");

function reopened(list: AttachmentData[], doc: string): AttachFollow {
	const { list: resolved, status } = resolveAttachments(list, doc);
	const follow = new AttachFollow();
	follow.setList(resolved, status);
	return follow;
}

describe("ink attached to a word out of the drawn part, typed above after a zoom, moves by the typed lines alone", () => {
	for (const [read, now] of [[2, 1], [1, 0.5], [1, 1.5], [1, 1]] as const)
		for (const [name, insert, dy] of [["a letter", "a", 0], ["a letter and a new line", "a\n", 20]] as const)
			it(`read at ${read * 100} percent, typed at ${now * 100}: ${name}`, () => {
				expect(typedAfterZoom(`after-zoom-${read}-${now}-${insert.length}.md`, read, now, insert)).toEqual({ shown: [dy], kept: [dy] });
			});

	it("a picture above the word, drawn at the read and counted as one row after the zoom", () => {
		expect(typedAfterZoom("after-zoom-picture.md", 2, 1, "a\n", { picture: 380 })).toEqual({ shown: [20], kept: [20] });
	});

	it("more groups there than one measure reads", () => {
		const twenty = Array.from({ length: 2 * GROUP_READS_PER_MEASURE + 1 }, () => 20);
		expect(typedAfterZoom("after-zoom-many.md", 2, 1, "a\n", { groups: twenty.length })).toEqual({ shown: twenty, kept: twenty });
	});

	it("from 100 to 101 percent, the heights of the lines not drawn still those of 100", () => {
		expect(typedAfterZoom("after-zoom-101.md", 1, 1.01, "a\n", { lineAt: 1 })).toEqual({ shown: [20], kept: [20] });
	});

	it("a paragraph pasted and the focus gone to another pane before its rows are measured: the next line typed here adds to all of them", () => {
		const then = ({ typed, measured, focus, overlay }: AfterZoom) => {
			focus.here = false;
			expect(overlay.lineAnchors.writesAttachments, "premise: the other pane writes the list now").toBe(false);
			measured(40);
			measured(0);
			focus.here = true;
			typed("a\n");
		};
		expect(typedAfterZoom("after-zoom-leaves.md", 2, 1, "a long paragraph\n", { then })).toEqual({ shown: [80], kept: [80] });
	});

	it("zoomed there and back, letters typed until their line wraps: the page is written with the row at the next letter", () => {
		const then = ({ typed, measured, zoomed, written }: AfterZoom) => {
			zoomed(1);
			typed("many words");
			measured(20);
			expect(written, "a measure writes nothing").toEqual([]);
			typed("b");
			expect(written, "what each page written holds").toEqual([20]);
		};
		expect(typedAfterZoom("after-zoom-written.md", 1, 2, "a", { then })).toEqual({ shown: [20], kept: [20] });
	});
});

describe("a group whose target is lost reopens where it was last shown", () => {
	it("followed one line down, written, its target deleted, reopened: shown one line down", () => {
		const { doc, list } = followedDown();
		const back = written(list);
		const follow = reopened(back, withoutTarget(doc));
		expect(follow.followsText("att-1")).toBe(false);
		expect(follow.groupOffset("att-1")).toEqual({ dx: 0, dy: 20 });
		expect(follow.offsetOf("s1")).toEqual({ dx: 0, dy: 20 });
	});

	it("the target deleted in the session, then a write: reopened one line down, its stored points unchanged", () => {
		const { follow, doc } = followedDown();
		const gone = withoutTarget(doc), del = ChangeSet.of([{ from: doc.indexOf("benzene "), to: doc.indexOf("benzene ") + 8 }], doc.length);
		const after = follow.docChanged(del, blockTopIn(gone), PX);
		expect(follow.groupOffset("att-1")).toEqual({ dx: 0, dy: 20 });
		const back = written(after);
		expect(reopened(back, gone).groupOffset("att-1")).toEqual({ dx: 0, dy: 20 });
	});

	it("a move only the measure found, then the target deleted and the page written: reopened where last shown", () => {
		const { follow, doc } = followedDown();
		const view: FollowMeasure = { inView: () => true, refAt: (pos) => ({ x: 36, y: (blockTopIn(doc)(pos) + 20) / PX }), blockTop: (pos) => blockTopIn(doc)(pos) + 20 };
		follow.measure(view);
		expect(follow.groupOffset("att-1"), "premise: the measure shows the group 30 down").toEqual({ dx: 0, dy: 30 });
		const gone = withoutTarget(doc), at = doc.indexOf("benzene ");
		const after = follow.docChanged(ChangeSet.of([{ from: at, to: at + 8 }], doc.length), (pos) => blockTopIn(gone)(pos) + 20, PX);
		expect(follow.groupOffset("att-1"), "premise: the held group shows where it was").toEqual({ dx: 0, dy: 30 });
		expect(reopened(written(after), gone).groupOffset("att-1"), "reopened where last shown").toEqual({ dx: 0, dy: 30 });
	});

	it("a move only the measure found, then a page write with no text change, the target lost elsewhere: reopened where last shown", () => {
		const path = "last-shown-measure-write.md";
		const { overlay, doc, measure, writes } = overlayFollowedDown(path);
		const before = writes();
		measure(20);
		expect(overlay.lineAnchors.follow.groupOffset("att-1"), "premise: the measure shows the group 30 down").toEqual({ dx: 0, dy: 30 });
		expect(writes(), "the measure writes no page").toBe(before);
		expect(reopened(written(inlineInk.attachments(path)), withoutTarget(doc)).groupOffset("att-1"), "reopened where last shown").toEqual({ dx: 0, dy: 30 });
	});

	it("control: a measure that finds no move leaves the store's list as it is", () => {
		const path = "last-shown-measure-same.md";
		const { measure } = overlayFollowedDown(path);
		const list = inlineInk.attachments(path);
		measure(0);
		expect(inlineInk.attachments(path)).toBe(list);
	});

	it("a move only the measure found, then a text change that leaves the group, written, the target lost elsewhere: reopened where last shown", () => {
		const { follow, doc } = followedDown();
		const view: FollowMeasure = { inView: () => true, refAt: (pos) => ({ x: 36, y: (blockTopIn(doc)(pos) + 20) / PX }), blockTop: (pos) => blockTopIn(doc)(pos) + 20 };
		follow.measure(view);
		expect(follow.groupOffset("att-1"), "premise: the measure shows the group 30 down").toEqual({ dx: 0, dy: 30 });
		const at = doc.indexOf("The word"), cs = ChangeSet.of([{ from: at, insert: "x" }], doc.length), doc2 = apply(doc, cs);
		const after = follow.docChanged(cs, (pos) => blockTopIn(doc2)(pos) + 20, PX);
		expect(follow.groupOffset("att-1"), "premise: the change leaves the group 30 down").toEqual({ dx: 0, dy: 30 });
		expect(reopened(written(after), withoutTarget(doc2)).groupOffset("att-1"), "reopened where last shown").toEqual({ dx: 0, dy: 30 });
	});

	it("control: a page written without the last correction reopens as today, at the stored points", () => {
		const { doc, list } = followedDown();
		const back = written(list, true);
		expect(reopened(back, withoutTarget(doc)).groupOffset("att-1")).toEqual({ dx: 0, dy: 0 });
	});

	it("control: a target found at reopen is read again; the kept correction is not shown first", () => {
		const { doc, list } = followedDown();
		const back = written(list), moved = "b\nc\n" + doc;
		const follow = reopened(back, moved);
		expect(follow.followsText("att-1")).toBe(true);
		expect(follow.groupOffset("att-1")).toBeNull();
		const view: FollowMeasure = { inView: () => true, refAt: (pos) => ({ x: 36, y: blockTopIn(moved)(pos) / PX }), blockTop: blockTopIn(moved) };
		follow.measure(view);
		expect(follow.groupOffset("att-1")).toEqual({ dx: 0, dy: 60 });
	});

	it("control: an Attach step still undoes on a record that carries a kept correction", () => {
		const { list } = followedDown();
		expect(applyAttachOp(list, { type: "attach", id: "att-1", before: record(), after: null }, true)).toEqual([]);
	});

	it("control: with no text change in the step, an Attach still undoes on a record that carries a kept correction", () => {
		const { list } = followedDown();
		const kept = list[0] as AttachmentRecord;
		expect(kept.shown, "premise: the list's record carries a kept correction").toEqual({ dx: 0, dy: 20 });
		const before: AttachmentRecord = { ...kept };
		delete before.shown;
		expect(applyAttachOp(list, { type: "attach", id: "att-1", before, after: null }, false)).toEqual([]);
	});
});

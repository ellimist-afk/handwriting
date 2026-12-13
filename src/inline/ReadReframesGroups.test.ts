/**
 * A word with attached ink, cut and pasted into a note whose ink file is still being read the first time: the paste puts
 * the strokes and the group's record in the frame of the font size the editor latched for the note. The read then finds
 * another size stored with the note and moves the strokes drawn meanwhile into it, in place, once. The group's own
 * note-space numbers (ref, probe, a kept correction) must move by the same factor, or the follow shows the group off its
 * word by (stored/latched - 1) times the word's distance from the note's top, and the save writes it there.
 *
 * Real: the store (ensureLoaded and the read's adoption, applyAdd, setAttachments, fontRefPx, setFontRefPx), the attach
 * step's apply and its undo (attachStands, invertAttachStep), followOffset.
 * Mirrored: the paste's step as pasteCutWord builds it (cut and paste note at the same size, so its own factor is 1); the
 * pane's frame: a note unit is editorFont / fontRefPx px at scale 1, so the word's line top in note space is its px top
 * over that, as the follow reads it.
 */
import { afterEach, expect, it } from "vitest";
import { inlineInk } from "./InkOverlay";
import type { InlineInkHost } from "./InlineInkStore";
import { attachStands } from "./InkOverlayOps";
import { followOffset, invertAttachStep, targetAt, type AttachmentRecord, type AttachStep } from "./InkAttachments";
import { emptyPage, type PageData } from "../model/PageData";
import { computeBBox, type InkStroke } from "../ink/Stroke";

const EDITOR_FONT = 16;
const LATCHED = 16;
const STORED = 20;
const LINE_PX = 24;
/** The pasted word sits far down the note, so a group left in the old frame lands far off it. */
const WORD_LINE = 400;
const WORD_LEFT_PX = 120;
const DOC = Array.from({ length: WORD_LINE + 5 }, (_, i) => (i === WORD_LINE ? "the pasted word here" : `line ${i}`)).join("\n");
const WORD = "pasted";

const settle = async (): Promise<void> => {
	for (let i = 0; i < 20; i++) await Promise.resolve();
};

afterEach(() => {
	(inlineInk as unknown as { host: InlineInkHost | null }).host = null;
});

function strokeAt(id: string, x: number, y: number): InkStroke {
	const points = [0, 1, 2, 3].map((i) => ({ x: x + i * 5, y: y + (i % 2) * 3, pressure: 0.5, t: i }));
	return { id, tool: "pen", color: "#111111", width: 2, points, bbox: computeBBox(points, 2), createdAt: 1 };
}

/** A host whose first read waits until `land` is called, then answers a file at `stored` holding `saved`. */
function slowHost(pageId: string, stored: number, saved: InkStroke[] = [], groups: AttachmentRecord[] = []) {
	let land: () => void = () => {};
	const gate = new Promise<void>((r) => (land = r));
	let reads = 0;
	inlineInk.attachHost({
		readPageId: () => pageId,
		claimId: async (_p, pid) => ({ pageId: pid }),
		loadSidecar: async (pid) => {
			if (reads++ === 0) await gate;
			const p: PageData = emptyPage(pid);
			p.surface = "inline";
			p.fontRefPx = stored;
			p.strokes = saved.map((s) => ({ ...s, points: s.points.map((q) => ({ ...q })), bbox: { ...s.bbox } }));
			p.attachments = groups.map((g) => ({ ...g }));
			return { data: p, recovered: false };
		},
		scheduleSidecar: () => {},
		notify: () => {},
	});
	return { land: () => land() };
}

/** The word's line top-left, in the note's units as the pane reads them now. */
function wordRefNow(path: string): { x: number; y: number } {
	const unit = EDITOR_FONT / inlineInk.fontRefPx(path)!;
	return { x: WORD_LEFT_PX / unit, y: (WORD_LINE * LINE_PX) / unit };
}

/** Where the group's first member's first point shows, in editor px, against its word: the follow's offset applied. */
function shown(path: string, groupId: string): { x: number; y: number } {
	const g = inlineInk.attachments(path).find((a) => a.id === groupId) as AttachmentRecord;
	const o = followOffset(g, wordRefNow(path))!;
	const s = inlineInk.strokes(path).find((x) => x.id === g.strokeIds[0])!;
	const unit = EDITOR_FONT / inlineInk.fontRefPx(path)!;
	return { x: (s.points[0]!.x + o.dx) * unit, y: (s.points[0]!.y + o.dy) * unit };
}

/** The paste's two steps as pasteCutWord makes them, applied to the store: its strokes, then its group on the word. */
function pasteGroup(path: string, gid: string, ids: string[]): AttachStep & { path: string } {
	const top = WORD_LINE * LINE_PX, from = DOC.indexOf(WORD);
	const strokes = ids.map((id, i) => strokeAt(id, WORD_LEFT_PX + 10 + i * 30, top - 18));
	inlineInk.applyAdd(path, strokes);
	const record: AttachmentRecord = {
		v: 1, id: gid, strokeIds: ids, target: targetAt(DOC, from, from + WORD.length, "range"),
		ref: { x: WORD_LEFT_PX, y: top }, layout: { width: 700, font: EDITOR_FONT },
		probe: { id: ids[0]!, x: strokes[0]!.points[0]!.x, y: strokes[0]!.points[0]!.y },
	};
	const step = { type: "attach" as const, path, id: gid, before: null, after: record };
	const list = attachStands(step, true);
	expect(list, "premise: the paste's attach step stands").not.toBeNull();
	inlineInk.setAttachments(path, list!, true);
	return step;
}

/** A note open in the read's window, latched at LATCHED; its file holds `stored`. */
async function inWindow(path: string, stored: number, saved: InkStroke[] = [], groups: AttachmentRecord[] = []) {
	const host = slowHost(`pg-${path}`, stored, saved, groups);
	inlineInk.record(path);
	expect(inlineInk.setFontRefPx(path, LATCHED), "premise: the editor latched its size").toBe(true);
	const read = inlineInk.ensureLoaded(path);
	await settle();
	expect(inlineInk.fontRefPx(path), "premise: the read is out, the latched size answers").toBe(LATCHED);
	return { land: async () => { host.land(); await read; await settle(); } };
}

it("a cut word pasted far down before the read lands keeps its place against its word after the read", async () => {
	const path = "reframe/far-down.md";
	const w = await inWindow(path, STORED);
	pasteGroup(path, "g-paste", ["p1", "p2"]);
	const before = shown(path, "g-paste");
	await w.land();
	expect(inlineInk.fontRefPx(path), "premise: the stored size won").toBe(STORED);
	const after = shown(path, "g-paste");
	expect(Math.abs(after.x - before.x), `x off by ${after.x - before.x}px`).toBeLessThanOrEqual(1);
	expect(Math.abs(after.y - before.y), `y off by ${after.y - before.y}px`).toBeLessThanOrEqual(1);
});

it("the group's ref, probe and kept correction move by the factor, once", async () => {
	const path = "reframe/once.md";
	const w = await inWindow(path, STORED);
	pasteGroup(path, "g-once", ["o1"]);
	const was = inlineInk.attachments(path).find((a) => a.id === "g-once") as AttachmentRecord;
	was.shown = { dx: 4, dy: -8 };
	const ref = { ...was.ref }, probe = { ...was.probe };
	await w.land();
	const k = STORED / LATCHED;
	const g = inlineInk.attachments(path).find((a) => a.id === "g-once") as AttachmentRecord;
	expect([g.ref, g.probe, g.shown]).toEqual([{ x: ref.x * k, y: ref.y * k }, { ...probe, x: probe.x * k, y: probe.y * k }, { dx: 4 * k, dy: -8 * k }]);
	expect(g.layout, "layout is editor px, not note space: it stays").toEqual({ width: 700, font: EDITOR_FONT });
	expect(inlineInk.fontRefPx(path), "the latch now names the stored size: a later read finds equal sizes").toBe(STORED);
});

it("control: equal sizes leave the pasted group's bytes as they were", async () => {
	const path = "reframe/equal.md";
	const w = await inWindow(path, LATCHED);
	pasteGroup(path, "g-eq", ["e1"]);
	const bytes = JSON.stringify(inlineInk.attachments(path).find((a) => a.id === "g-eq"));
	await w.land();
	expect(JSON.stringify(inlineInk.attachments(path).find((a) => a.id === "g-eq"))).toBe(bytes);
});

it("control: a file's group whose strokes the read did not move keeps its bytes", async () => {
	const path = "reframe/file-group.md";
	const from = DOC.indexOf("line 3");
	const fileStroke = strokeAt("f1", 40, 80);
	const fileGroup: AttachmentRecord = {
		v: 1, id: "g-file", strokeIds: ["f1"], target: targetAt(DOC, from, from + 6, "range"),
		ref: { x: 0, y: 72 }, layout: { width: 700, font: EDITOR_FONT }, probe: { id: "f1", x: 40, y: 80 },
	};
	const w = await inWindow(path, STORED, [fileStroke], [fileGroup]);
	pasteGroup(path, "g-new", ["n1"]);
	await w.land();
	const g = inlineInk.attachments(path).find((a) => a.id === "g-file");
	expect(JSON.stringify(g)).toBe(JSON.stringify(fileGroup));
});

it("undo of that paste after the read takes the group out; redo puts it back in the stored frame", async () => {
	const path = "reframe/undo-redo.md";
	const w = await inWindow(path, STORED);
	const step = pasteGroup(path, "g-ur", ["u1"]);
	const before = shown(path, "g-ur");
	await w.land();
	const undone = attachStands({ ...invertAttachStep(step), path }, true);
	expect(undone, "the undo's attach step stands on the moved record").not.toBeNull();
	expect(undone!.some((a) => a.id === "g-ur"), "undo took the group out").toBe(false);
	inlineInk.setAttachments(path, undone!, true);
	const redone = attachStands(step, true);
	expect(redone, "the redo's attach step stands").not.toBeNull();
	inlineInk.setAttachments(path, redone!, true);
	const after = shown(path, "g-ur");
	expect([Math.abs(after.x - before.x) <= 1, Math.abs(after.y - before.y) <= 1], `redo off by ${after.x - before.x}, ${after.y - before.y}px`).toEqual([true, true]);
});

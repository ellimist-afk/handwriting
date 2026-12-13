// An open pane takes its note's stored font reference on an ink change, before its column hold; a contact holds it to the lift.
import { afterEach, expect, it } from "vitest";
import { mountOverlay, type MountedOverlay } from "./mountRig.test.util";
import { InkOverlayPlugin, inlineInk } from "./InkOverlay";
import { notifyInkChanged } from "./InkEvents";
import type { InlineInkHost } from "./InlineInkStore";
import type { StrokeFrame } from "./StrokeFrame";
import { emptyPage, type PageData } from "../model/PageData";
import type { InkStroke } from "../ink/Stroke";

const proto = InkOverlayPlugin.prototype as unknown as { releaseHeldFontRef(this: unknown): number };
const settle = async () => {
	for (let i = 0; i < 10; i++) await Promise.resolve();
};

let m: MountedOverlay | null = null;
afterEach(() => {
	m?.destroy();
	m = null;
	(inlineInk as unknown as { host: InlineInkHost | null }).host = null;
});

/** A mounted pane on `path` at reference 10; its note's store holds `stored`. Each column hold records the reference it saw. */
async function paneAt10(path: string, stored: number | null) {
	m = mountOverlay(path);
	await settle();
	const o = m.o;
	o.refFontPx = 10;
	if (stored !== null) expect(inlineInk.setFontRefPx(path, stored), "premise: the store takes the reference").toBe(true);
	const seen: number[] = [];
	o.applyColumnHold = () => void seen.push(o.refFontPx as number);
	let resizes = 0;
	o.handleResize = () => void resizes++;
	return { o, seen, frame: o.frame as StrokeFrame, resizes: () => resizes };
}

it("an ink change of the open note takes the stored reference before the column hold", async () => {
	const path = "ref/ink-change.md";
	const { o, seen } = await paneAt10(path, 12);
	notifyInkChanged(path);
	expect(o.refFontPx, "the pane is on the stored reference").toBe(12);
	expect(seen, "the column hold ran on the stored reference").toEqual([12]);
});

it("a contact holds the stored reference to the lift", async () => {
	const path = "ref/contact.md";
	const { o, frame } = await paneAt10(path, 12);
	frame.begin();
	notifyInkChanged(path);
	expect([o.refFontPx, o.heldFontRef], "held while the contact owns the frame").toEqual([10, path]);
	frame.end();
	const k = proto.releaseHeldFontRef.call(o);
	expect([o.refFontPx, k], "taken at the lift, with the factor for the stroke drawn before").toEqual([12, 1.2]);
});

it("control: an ink change of another note leaves the reference", async () => {
	const { o, seen } = await paneAt10("ref/open.md", 12);
	notifyInkChanged("ref/elsewhere.md");
	expect([o.refFontPx, seen]).toEqual([10, []]);
});

it("control: an ink change on the stored reference, or with none stored, re-measures nothing", async () => {
	const same = await paneAt10("ref/same.md", 10);
	notifyInkChanged("ref/same.md");
	expect([same.o.refFontPx, same.resizes(), same.seen]).toEqual([10, 0, [10]]);
	m?.destroy();
	const none = await paneAt10("ref/none.md", null);
	notifyInkChanged("ref/none.md");
	expect([none.o.refFontPx, none.resizes(), none.seen]).toEqual([10, 0, [10]]);
});

function stroke(id: string, y: number): InkStroke {
	return {
		id, tool: "pen", color: "#000000", width: 2,
		points: [{ x: 40, y, pressure: 0.5, t: 0 }, { x: 60, y: y + 10, pressure: 0.5, t: 8 }],
		bbox: { x: 38, y: y - 2, width: 24, height: 14 },
		createdAt: 1,
	} as InkStroke;
}

/** The first read throws at the open; the next one finds the file at reference 12. */
function heldThenRead(id: string): void {
	let reads = 0;
	inlineInk.attachHost({
		readPageId: () => id,
		claimId: async (_p, pid) => ({ pageId: pid }),
		loadSidecar: async (pid) => {
			if (reads++ === 0) return { data: emptyPage(pid), recovered: true, damaged: true, transient: true, problem: "Error: EIO", damagedPath: `.handwriting/${pid}.json` };
			const p: PageData = emptyPage(pid);
			p.surface = "inline";
			p.fontRefPx = 12;
			p.strokes = [stroke("a", 40), stroke("b", 80)];
			return { data: p, recovered: false };
		},
		scheduleSidecar: () => {},
		notify: () => {},
	});
}

/** A pane opened on a note whose first read threw, latched at 10; the header's refresh then reads the file. */
async function headerReadsHeld(path: string, contact: boolean) {
	heldThenRead(`pg-${path}`);
	const pane = await paneAt10(path, 10);
	expect(inlineInk.isDamagedLocked(path), "premise: the open's read threw and holds the note").toBe(true);
	pane.o.resolveAttachedText = () => {};
	pane.o.scheduleRepaint = () => {};
	if (contact) pane.frame.begin();
	await inlineInk.ensureLoaded(path);
	await settle();
	expect([inlineInk.isDamagedLocked(path), inlineInk.fontRefPx(path)], "premise: the read landed").toEqual([false, 12]);
	return pane;
}

it("a held note read by the header's refresh puts the open pane on the stored reference", async () => {
	const { o } = await headerReadsHeld("ref/held.md", false);
	expect(o.refFontPx).toBe(12);
});

it("a contact held across that read keeps its frame, and the pane takes the stored reference at the lift", async () => {
	const path = "ref/held-contact.md";
	const { o, frame } = await headerReadsHeld(path, true);
	expect([o.refFontPx, o.heldFontRef], "held while the contact owns the frame").toEqual([10, path]);
	frame.end();
	const k = proto.releaseHeldFontRef.call(o);
	expect([o.refFontPx, k], "taken at the lift").toEqual([12, 1.2]);
});

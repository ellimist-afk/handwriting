// A capture names a held note read again, and a font reference an open pane took outside a note open.
import { afterEach, beforeEach, expect, it } from "vitest";
import { setDiagnosticsEnabled } from "./DiagSwitch";
import { clearInlinePenTrace, formatInlinePenTrace } from "../inline/InlinePenRouterTrace";
import { InlineInkStore, type InlineInkHost } from "../inline/InlineInkStore";
import { InkOverlayPlugin, inlineInk } from "../inline/InkOverlay";
import { notifyInkChanged } from "../inline/InkEvents";
import { mountOverlay, type MountedOverlay } from "../inline/mountRig.test.util";
import { resetTipModeForTest } from "../inline/TipMode";
import type { StrokeFrame } from "../inline/StrokeFrame";
import { emptyPage, type PageData } from "../model/PageData";
import type { InkStroke } from "../ink/Stroke";

const rows = (type: string) =>
	formatInlinePenTrace()
		.split("\n")
		.filter((line) => new RegExp(`ms {2}${type} `).test(line));

const PATH = "rows/held-read.md";
const ID = "pg-held-rows";

function stroke(id: string, y: number): InkStroke {
	return {
		id, tool: "pen", color: "#000000", width: 2,
		points: [{ x: 40, y, pressure: 0.5, t: 0 }, { x: 60, y: y + 10, pressure: 0.5, t: 8 }],
		bbox: { x: 38, y: y - 2, width: 24, height: 14 },
		createdAt: 1,
	} as InkStroke;
}

/** A store whose reads answer in turn: "throws" is a read that threw, "rejects" one whose throw reaches the caller, a page is the file. */
function storeOver(answers: Array<"throws" | "rejects" | PageData>): InlineInkStore {
	const host: InlineInkHost = {
		readPageId: (p) => (p === PATH ? ID : null),
		claimId: async (_p, id) => ({ pageId: id }),
		loadSidecar: async (id) => {
			const a = answers.shift() ?? "throws";
			if (a === "rejects") throw new Error("EIO");
			if (a === "throws") return { data: emptyPage(id), recovered: true, damaged: true, transient: true, problem: "Error: EIO", damagedPath: `.handwriting/${id}.json` };
			return { data: structuredClone(a), recovered: false };
		},
		scheduleSidecar: () => {},
		notify: () => {},
	};
	const store = new InlineInkStore();
	store.attachHost(host);
	return store;
}

function page(ref: number, strokes: InkStroke[]): PageData {
	const p = emptyPage(ID);
	p.surface = "inline";
	p.fontRefPx = ref;
	p.strokes = strokes;
	return p;
}

let m: MountedOverlay | null = null;
beforeEach(() => {
	resetTipModeForTest();
	setDiagnosticsEnabled(true);
	clearInlinePenTrace();
});
afterEach(() => {
	m?.destroy();
	m = null;
	(inlineInk as unknown as { host: InlineInkHost | null }).host = null;
	setDiagnosticsEnabled(false);
	clearInlinePenTrace();
	resetTipModeForTest();
});

it("a held note read again writes one row: still held, strokes changed, the reference before and after, what the panes were told; no path", async () => {
	const store = storeOver(["throws", page(12, [stroke("a", 40)])]);
	await store.ensureLoaded(PATH, true);
	expect(store.setFontRefPx(PATH, 10), "premise: the pane latched 10 while held").toBe(true);
	clearInlinePenTrace();
	await store.ensureLoaded(PATH);
	const got = rows("held-read");
	expect(got).toHaveLength(1);
	expect(got[0]).toContain("held note read again: still held=no, strokes changed=yes, reference 10 -> 12, panes told ink=yes reread=yes");
	expect(got[0], "no path or id").not.toMatch(/rows\/|held-read\.md|pg-held/);
});

it("a held note whose file still cannot be read writes its row too", async () => {
	const store = storeOver(["throws", "throws"]);
	await store.ensureLoaded(PATH, true);
	clearInlinePenTrace();
	await store.ensureLoaded(PATH);
	expect(rows("held-read")).toEqual([
		expect.stringContaining("held note read again: still held=yes, strokes changed=no, reference none -> none, panes told ink=no reread=no"),
	]);
});

it("a held note whose read again throws writes its row, still held and nothing told, and the caller still sees the throw", async () => {
	const store = storeOver(["throws", "rejects"]);
	await store.ensureLoaded(PATH, true);
	clearInlinePenTrace();
	await expect(store.ensureLoaded(PATH)).rejects.toThrow("EIO");
	expect(rows("held-read")).toEqual([
		expect.stringContaining("held note read again: still held=yes, strokes changed=no, reference none -> none, panes told ink=no reread=no"),
	]);
});

const proto = InkOverlayPlugin.prototype as unknown as { releaseHeldFontRef(this: unknown): number };

/** A mounted pane at reference 10 whose note's store holds 12. */
async function paneAt10(path: string) {
	m = mountOverlay(path);
	for (let i = 0; i < 10; i++) await Promise.resolve();
	const o = m.o;
	o.refFontPx = 10;
	expect(inlineInk.setFontRefPx(path, 12), "premise: the store takes 12").toBe(true);
	o.applyColumnHold = () => {};
	o.handleResize = () => {};
	clearInlinePenTrace();
	return { o, frame: o.frame as StrokeFrame };
}

it("a reference taken on an ink change, or held for a contact and taken at its lift, writes a row each; no path", async () => {
	const path = "rows/taken.md";
	const { o, frame } = await paneAt10(path);
	frame.begin();
	notifyInkChanged(path);
	frame.end();
	proto.releaseHeldFontRef.call(o);
	const got = rows("font-ref-taken");
	expect(got).toEqual([
		expect.stringContaining("held for the contact via ink change, reference 10 -> 12"),
		expect.stringContaining("taken via lift, reference 10 -> 12"),
	]);
	expect(got.join("\n"), "no path").not.toMatch(/rows\/|taken\.md/);
});

it("a reference taken on a reread from disk writes its row", async () => {
	const path = "rows/reread.md";
	const { o } = await paneAt10(path);
	(o as unknown as { resolveAttachedText(): void }).resolveAttachedText = () => {};
	(o as unknown as { scheduleRepaint(): void }).scheduleRepaint = () => {};
	(o as unknown as { noteExternallyReloaded(p: string, s?: boolean): void }).noteExternallyReloaded(path, false);
	expect(rows("font-ref-taken")).toEqual([expect.stringContaining("taken via reread, reference 10 -> 12")]);
});

it("control: a note open, and an ink change on the stored reference, write no reference row", async () => {
	m = mountOverlay("rows/open.md");
	for (let i = 0; i < 10; i++) await Promise.resolve();
	m.o.applyColumnHold = () => {};
	notifyInkChanged("rows/open.md");
	expect(rows("font-ref-taken")).toHaveLength(0);
});

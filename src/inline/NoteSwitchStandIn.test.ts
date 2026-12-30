import { afterEach, describe, expect, it, vi } from "vitest";
import { inlineInk } from "./InkOverlay";
import type { InlineInkHost } from "./InlineInkStore";
import { emptyPage, type ParseResult } from "../model/PageData";
import { DEFAULT_PEN } from "../ink/PenStyle";
import type { InkStroke } from "../ink/Stroke";
import { openRepaintRig, type RepaintRig, type SizedCanvases } from "./overlayRig.testutil";

const noHooks = { onCommittedDraw: () => undefined, onPostDraw: () => undefined };

type Fields = Record<string, unknown>;

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

function picturesReady(o: Fields): void {
	o.pinchRefScale = null;
	o.lastScrollAskAt = Number.NEGATIVE_INFINITY;
	o.standInSnapshots ??= 0;
	o.standInRetryTimer ??= 0;
}

function strokeOfB(id: string, y: number): InkStroke {
	return {
		id, tool: "pen", color: DEFAULT_PEN.color, width: DEFAULT_PEN.baseWidth, createdAt: 0,
		points: [{ x: 400, y, pressure: 0.5, t: 0 }, { x: 440, y: y + 10, pressure: 0.5, t: 8 }, { x: 480, y, pressure: 0.5, t: 16 }],
		bbox: { x: 400, y, width: 80, height: 10 },
	};
}

let notes = 0;

async function loadNoteB(count: number, at?: string): Promise<string> {
	const n = ++notes;
	const NOTE_B = at ?? `another note ${n}.md`;
	const pageB = `page-b-${n}`;
	const host = (inlineInk as unknown as { host: InlineInkHost }).host;
	inlineInk.attachHost({
		...host,
		readPageId: (path) => (path === NOTE_B ? pageB : host.readPageId(path)),
		loadSidecar: async (pageId): Promise<ParseResult | null> => {
			if (pageId !== pageB) return host.loadSidecar(pageId) as Promise<ParseResult | null>;
			const data = emptyPage(pageB);
			data.surface = "inline";
			data.fontRefPx = 12;
			data.strokes = Array.from({ length: count }, (_, i) => strokeOfB("b" + i, 80 + i * 300));
			return { data, recovered: false };
		},
	});
	await inlineInk.ensureLoaded(NOTE_B);
	expect(inlineInk.strokes(NOTE_B).length, "precondition: note B is loaded with its strokes").toBe(count);
	expect(inlineInk.fontRefPx(NOTE_B), "precondition: note B keeps its own font size").toBe(12);
	return NOTE_B;
}

function switchTo(o: Fields, path: string): void {
	o.filePath = () => path;
	o.lastPath = path;
	(o.scheduleRepaint as () => void)();
	(o.loadInk as (path: string) => void)(path);
}

function renameTo(o: Fields, to: string): void {
	const from = (o.filePath as () => string)();
	o.lastPath = from;
	inlineInk.handleRename(from, to);
	o.filePath = () => to;
	o.currentFile = () => null;
	o.ownsMarkdownEditorRoot = () => true;
	o.updateLineAnchors = () => undefined;
	(o.update as (u: unknown) => void)({ transactions: [], docChanged: false, geometryChanged: false, viewportChanged: false });
}

async function noteA(): Promise<{ rig: RepaintRig; o: Fields; cs: SizedCanvases }> {
	const rig = await openRepaintRig(3, noHooks, { dpr: 2, sized: true });
	const o = rig.overlay;
	const cs = rig.canvases!;
	rig.deliverPaintCallbacks();
	picturesReady(o);
	expect(o.paintedStrokeCount, "precondition: note A's three strokes are painted").toBe(3);
	expect(o.committedBlank, "precondition: the committed layer holds note A's ink").toBe(false);
	return { rig, o, cs };
}

describe("a note switch with the last note's ink on the committed layer", () => {
	it("control: the new note has another number of strokes; no stand-in is taken, and the paint draws its strokes by path", async () => {
		const { rig, o, cs } = await noteA();
		const b = await loadNoteB(2);
		const s0 = o.standInSnapshots;
		const i0 = cs.committed.images.length;
		const d0 = cs.committed.drawScales.length;
		switchTo(o, b);
		expect(o.scale, "precondition: the adoption re-measured the scale").toBeCloseTo(4 / 3, 9);
		rig.deliverPaintCallbacks();
		expect(cs.committed.images.slice(i0), "a picture was copied onto the committed layer").toEqual([]);
		expect(o.standInSnapshots, "a stand-in was taken from the last note's pixels").toBe(s0);
		expect(cs.committed.drawScales.slice(d0), "note B's strokes drawn by path at the backing scale").toEqual([2, 2]);
	});

	it("the new note has the same number of strokes: no stand-in is taken from the last note's pixels, and the paint draws its strokes by path", async () => {
		const { rig, o, cs } = await noteA();
		const b = await loadNoteB(3);
		const s0 = o.standInSnapshots;
		const i0 = cs.committed.images.length;
		const d0 = cs.committed.drawScales.length;
		switchTo(o, b);
		expect(o.scale, "precondition: the adoption re-measured the scale").toBeCloseTo(4 / 3, 9);
		rig.deliverPaintCallbacks();
		expect(cs.committed.images.slice(i0), "the last note's picture was copied onto the new note's committed layer").toEqual([]);
		expect(o.standInSnapshots, "a stand-in was taken from the last note's pixels").toBe(s0);
		expect(cs.committed.drawScales.slice(d0), "note B's strokes drawn by path at the backing scale").toEqual([2, 2, 2]);
	});

	it("the open note renamed, then a switch to another note now at the old path with the same number of strokes: no stand-in is taken from the renamed note's pixels", async () => {
		const { rig, o, cs } = await noteA();
		const p = (o.filePath as () => string)();
		const q = "renamed " + p;
		const r0 = inlineInk.pendingRenameCount;
		const i1 = cs.committed.images.length;
		const d1 = cs.committed.drawScales.length;
		renameTo(o, q);
		expect(inlineInk.pendingRenameCount, "precondition: the rename branch ran and took the store's rename").toBe(r0);
		expect(o.lastPath, "precondition: the view follows the renamed note").toBe(q);
		rig.deliverPaintCallbacks();
		expect(cs.committed.images.length + cs.committed.drawScales.length, "precondition: the rename painted nothing").toBe(i1 + d1);
		const b = await loadNoteB(3, p);
		const s0 = o.standInSnapshots;
		const i0 = cs.committed.images.length;
		const d0 = cs.committed.drawScales.length;
		switchTo(o, b);
		expect(o.scale, "precondition: the adoption re-measured the scale").toBeCloseTo(4 / 3, 9);
		rig.deliverPaintCallbacks();
		expect(cs.committed.images.slice(i0), "the renamed note's picture was copied onto the new note's committed layer").toEqual([]);
		expect(o.standInSnapshots, "a stand-in was taken from the renamed note's pixels").toBe(s0);
		expect(cs.committed.drawScales.slice(d0), "note B's strokes drawn by path at the backing scale").toEqual([2, 2, 2]);
	});
});

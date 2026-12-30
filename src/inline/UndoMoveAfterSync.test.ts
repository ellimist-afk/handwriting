import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EditorState, Transaction, type StateCommand, type TransactionSpec } from "@codemirror/state";
import { history, redo, undo } from "@codemirror/commands";
import { InkOverlayPlugin, inlineInk } from "./InkOverlay";
import { inkApplied, inkEffect, inkHistorySupport, type InkOp } from "./InkHistory";
import type { InlineInkHost } from "./InlineInkStore";
import { attachGroup, targetAt, type AttachmentRecord } from "./InkAttachments";
import { LineAnchors, type LineLayout } from "./LineAnchor";
import { shapeOf, transformedShape, type TransformParams } from "./LassoTransform";
import { SelectionModel } from "../objects/SelectionModel";
import { emptyPage, parsePage, serializePage, type PageData, type ParseResult } from "../model/PageData";
import type { InkStroke } from "../ink/Stroke";

let serial = 0;
const paths = new Set<string>();
beforeEach(() => {
	vi.stubGlobal("window", globalThis);
	(inlineInk as unknown as { host: InlineInkHost | null }).host = null;
});
afterEach(() => {
	for (const p of paths) inlineInk.handleDelete(p);
	paths.clear();
	(inlineInk as unknown as { host: InlineInkHost | null }).host = null;
	vi.unstubAllGlobals();
});
function stroke(id: string, x: number, y: number): InkStroke {
	return { id, tool: "pen", color: "#000000", width: 2, createdAt: 0,
		points: [{ x, y, pressure: 0.5, t: 0 }, { x: x + 10, y: y + 10, pressure: 0.5, t: 8 }, { x: x + 17.3, y: y + 4.1, pressure: 0.5, t: 16 }],
		bbox: { x, y, width: 17.3, height: 10 } };
}
const inlinePage = (id: string, strokes: InkStroke[]): PageData => {
	const p = emptyPage(id);
	p.surface = "inline";
	p.strokes = strokes;
	return p;
};
const ticks = async () => { for (let i = 0; i < 50; i++) await Promise.resolve(); };
const RESIZE: TransformParams = { pivot: { x: 3.331, y: 7.017 }, scale: 1.373, angle: 0 };
const TURN: TransformParams = { pivot: { x: 3.331, y: 7.017 }, scale: 1, angle: 0.4137 };

async function rig() {
	const path = `undo-move-after-sync-${++serial}.md`;
	paths.add(path);
	const pageId = `undo-move-after-sync-id-${serial}`;
	let incoming: PageData | null = null;
	const handed = new Set<PageData>();
	inlineInk.attachHost({
		readPageId: (p) => (p === path ? pageId : null),
		claimId: async () => ({ pageId }),
		loadSidecar: async (): Promise<ParseResult> => ({ data: inlinePage(pageId, []), recovered: false }),
		scheduleSidecar: (_id: string, page: PageData) => void handed.add(page),
		sidecarLanded: (page: PageData) => handed.has(page),
		prepareExternalAdoption: async () => ({ kind: "prepared", prepared: {
			pageId, data: incoming!, reused: false, mtime: 1, stamp: "s" } as never }),
		acceptExternalAdoption() {},
		notify() {},
	});
	await inlineInk.ensureLoaded(path);
	let state = EditorState.create({ doc: "note", extensions: [history(), inkHistorySupport()] });
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	const overlay = Object.create(InkOverlayPlugin.prototype) as any;
	const applied: boolean[] = [];
	Object.assign(overlay, { filePath: () => path, selection: new SelectionModel(),
		scheduleRepaint() {}, repaintPath() {}, redrawSelectionUI() {}, retakeLineAnchors() {} });
	const dispatch = (input: Transaction | TransactionSpec) => {
		const tr = input instanceof Transaction ? input : state.update(input);
		state = tr.state;
		if (tr.annotation(inkApplied)) return;
		const ops = tr.effects.filter((e) => e.is(inkEffect)).map((e) => e.value as InkOp);
		let changed = false;
		if (ops.length > 1 && !ops.every((op) => overlay.inkOpStands(op, tr.docChanged) as boolean)) applied.push(false);
		else for (const op of ops) {
			const did = overlay.applyInkOp(op) as boolean;
			applied.push(did);
			changed = did || changed;
		}
		if (ops.length > 0 && !changed) (tr.isUserEvent("undo") ? undo : redo)({ state, dispatch });
	};
	overlay.view = { get state() { return state; }, dispatch, scaleY: 1, lineBlockAt: () => ({ top: 0, bottom: 40 }) };
	const layout: LineLayout = { lines: 1, lineText: () => "note", lineTop: (n) => (n - 1) * 40, pxPerWorld: 1 };
	Object.assign(overlay, { lineAnchorState: new LineAnchors(() => layout), requestFollowMeasure() {} });
	const live = (id: string) => inlineInk.strokes(path).find((s) => s.id === id);
	return {
		path,
		applied,
		first: (id: string) => live(id)?.points[0],
		points: (id: string) => live(id)?.points.map((p) => ({ x: p.x, y: p.y })),
		ids: () => inlineInk.strokes(path).map((s) => s.id),
		run: (c: StateCommand) => c({ state, dispatch }),
		draw(s: InkStroke) { inlineInk.commit(path, s); overlay.dispatchInk({ type: "add", path, strokes: [s] } as InkOp); },
		move(id: string, dx: number, dy: number) {
			inlineInk.moveStrokes(path, [id], dx, dy);
			inlineInk.save(path);
			overlay.dispatchInk({ type: "move", path, strokeIds: [id], dx, dy } as InkOp);
		},
		drop(id: string, dx: number, dy: number, zoom: number, backing: number) {
			Object.assign(overlay, { dragTotal: { dx, dy }, dragIds: [id], committedBacking: backing, camera: { snapshot: { x: 0, y: 0, zoom } },
				spaceSnapshot: { kind: "lasso", canvas: null, painted: 1, box: { ...live(id)!.bbox } },
				frontierCache: { invalidate() {} }, damage: { addRect() {} } });
			overlay.commitLiveDrag();
		},
		attach(id: string) {
			const p = live(id)!.points[0]!;
			const { list, step } = attachGroup(inlineInk.attachments(path), { v: 1, id: "g", strokeIds: [id], target: targetAt("note", 0, 4, "range"),
				ref: { x: 1.23456, y: 8.76543 }, layout: { width: 701.23456, font: 16.66667 }, probe: { id, x: p.x, y: p.y } });
			inlineInk.setAttachments(path, list, true);
			inlineInk.save(path);
			overlay.dispatchInk({ ...step!, path } as InkOp);
		},
		groupAt: () => (inlineInk.attachments(path)[0] as AttachmentRecord | undefined)?.probe ?? null,
		transform(id: string, t: TransformParams) {
			const s = live(id)!;
			const before = shapeOf(s), after = transformedShape(s, t, 0);
			inlineInk.rewriteStrokes(path, [{ id, shape: after }]);
			inlineInk.save(path);
			overlay.dispatchInk({ type: "transform", path, strokeIds: [id], before: [before], after: [after] } as InkOp);
		},
		async otherDeviceWrote(extra: InkStroke[]) {
			const now = inlinePage(pageId, [...inlineInk.strokes(path).map((s) => ({ ...s, points: s.points.map((p) => ({ ...p })) })), ...extra]);
			if (inlineInk.attachments(path).length) now.attachments = [...inlineInk.attachments(path)];
			incoming = parsePage(serializePage(now), pageId).data;
			expect((await inlineInk.adoptExternal(path, () => true)).outcome).toBe("adopted");
		},
	};
}

const near = (a: number, b: number) => Math.abs(a - b) < 0.01;

it("a lasso move's Undo after a read of another device's save puts the stroke back where it was drawn", async () => {
	const r = await rig();
	r.draw(stroke("S", 10.123, 20.456));
	await ticks();
	r.move("S", 30.337, 5.111);
	await ticks();
	await r.otherDeviceWrote([stroke("T", 300, 300)]);
	const before = r.first("S")!;
	expect(near(before.x, 40.46) && !near(before.x, 10.123), "premise: S stands where the move left it").toBe(true);
	r.run(undo);
	const after = r.first("S");
	console.log(`move after sync: ids=${JSON.stringify(r.ids())} applied=${JSON.stringify(r.applied)} after=${after?.x},${after?.y}`);
	expect(r.ids(), "the Undo key press left S in the note").toContain("S");
	expect(near(after!.x, 10.123) && near(after!.y, 20.456), "the Undo put S back where it was drawn").toBe(true);
	expect(r.ids(), "T, the other device's stroke, stays").toContain("T");
});

it("that Undo is the move's own: the press does not go on to the drawing of the stroke", async () => {
	const r = await rig();
	r.draw(stroke("S", 10.123, 20.456));
	await ticks();
	r.move("S", 30.337, 5.111);
	await ticks();
	await r.otherDeviceWrote([stroke("T", 300, 300)]);
	r.run(undo);
	console.log(`move pass-on: ids=${JSON.stringify(r.ids())} applied=${JSON.stringify(r.applied)}`);
	expect(r.applied, "one op replayed, and it applied").toEqual([true]);
	expect(r.ids(), "one Undo key press took S out of the note instead of moving it back").toContain("S");
});

it("then Redo moves S to where it was dragged, and Undo back again", async () => {
	const r = await rig();
	r.draw(stroke("S", 10.123, 20.456));
	await ticks();
	r.move("S", 30.337, 5.111);
	await ticks();
	await r.otherDeviceWrote([stroke("T", 300, 300)]);
	r.run(undo);
	r.run(redo);
	const there = r.first("S")!;
	expect(near(there.x, 40.46) && near(there.y, 25.567), "Redo moved S to the dragged place").toBe(true);
	r.run(undo);
	const back = r.first("S")!;
	expect(near(back.x, 10.123) && near(back.y, 20.456), "Undo moved S back again").toBe(true);
	expect(r.applied, "every replay applied").toEqual([true, true, true]);
});

it("a lasso resize's Undo after the same read puts the stroke's shape back, and the press stops there", async () => {
	const r = await rig();
	r.draw(stroke("S", 10.123, 20.456));
	await ticks();
	const drawn = r.points("S")!;
	r.transform("S", RESIZE);
	await ticks();
	await r.otherDeviceWrote([stroke("T", 300, 300)]);
	expect(near(r.first("S")!.x, 10.123), "premise: the resize moved S's first point").toBe(false);
	r.run(undo);
	console.log(`resize after sync: ids=${JSON.stringify(r.ids())} applied=${JSON.stringify(r.applied)} first=${JSON.stringify(r.first("S"))}`);
	expect(r.ids(), "the Undo key press left S in the note").toContain("S");
	expect(r.points("S"), "the Undo put S's shape back as drawn").toEqual(drawn);
	expect(r.applied).toEqual([true]);
});

it("a lasso turn's Undo after the same read puts the stroke's shape back, and the press stops there", async () => {
	const r = await rig();
	r.draw(stroke("S", 10.123, 20.456));
	await ticks();
	const drawn = r.points("S")!;
	r.transform("S", TURN);
	await ticks();
	await r.otherDeviceWrote([stroke("T", 300, 300)]);
	expect(near(r.first("S")!.x, 10.123), "premise: the turn moved S's first point").toBe(false);
	r.run(undo);
	console.log(`turn after sync: ids=${JSON.stringify(r.ids())} applied=${JSON.stringify(r.applied)} first=${JSON.stringify(r.first("S"))}`);
	expect(r.ids(), "the Undo key press left S in the note").toContain("S");
	expect(r.points("S"), "the Undo put S's shape back as drawn").toEqual(drawn);
	expect(r.applied).toEqual([true]);
});

it.each([
	{ backing: 1.5, zoom: 1, x: 10.12, y: 20.45 },
	{ backing: 1, zoom: 1.1, x: 10.12, y: 20.45 },
	{ backing: 1, zoom: 1.25, x: 10.123, y: 20.456 },
])("a real lasso drop at backing $backing, zoom $zoom, from $x, $y: after the same read Undo moves the ink back and Redo drops it again", async ({ backing, zoom, x, y }) => {
	const r = await rig();
	r.draw(stroke("S", x, y));
	await ticks();
	r.drop("S", 30.9, 5.3, zoom, backing);
	const dropped = { ...r.first("S")! };
	const steps = (dropped.x - x) * zoom * backing;
	expect(Math.round(steps) > 0 && Math.abs(steps - Math.round(steps)) < 1e-6, "premise: the drop moved S by whole backing px").toBe(true);
	expect(Math.abs(dropped.x * 100 - Math.round(dropped.x * 100)) > 1e-6, "premise: S does not stand on hundredths").toBe(true);
	await ticks();
	await r.otherDeviceWrote([stroke("T", 300, 300)]);
	r.run(undo);
	const back = r.first("S");
	console.log(`drop k=${zoom * backing}: ids=${JSON.stringify(r.ids())} applied=${JSON.stringify(r.applied)} back=${back?.x},${back?.y}`);
	expect(r.ids(), "the Undo key press left S in the note").toContain("S");
	expect(near(back!.x, x) && near(back!.y, y), "the Undo put S back where it was drawn").toBe(true);
	r.run(redo);
	const again = r.first("S")!;
	expect(near(again.x, dropped.x) && near(again.y, dropped.y), "Redo put S where it was dropped").toBe(true);
	expect(r.applied).toEqual([true, true]);
});

const at = (p: { x: number; y: number } | null | undefined, x: number, y: number) => !!p && near(p.x, x) && near(p.y, y);

it("a real lasso drop at 150% of ink attached to a word: after the same read Undo moves the ink and its group back, and Redo drops them again", async () => {
	const r = await rig();
	r.draw(stroke("S", 10.12, 20.45));
	r.attach("S");
	await ticks();
	r.drop("S", 30.9, 5.3, 1, 1.5);
	const dropped = { ...r.first("S")! };
	expect(at(r.groupAt(), dropped.x, dropped.y) && !at(dropped, 10.12, 20.45), "premise: the drop moved S and its group's record").toBe(true);
	await ticks();
	await r.otherDeviceWrote([stroke("T", 300, 300)]);
	r.run(undo);
	console.log(`attached drop: ids=${JSON.stringify(r.ids())} applied=${JSON.stringify(r.applied)} S=${JSON.stringify(r.first("S"))} group=${JSON.stringify(r.groupAt())}`);
	expect(r.ids(), "the Undo key press left S in the note").toContain("S");
	expect(at(r.first("S"), 10.12, 20.45), "the Undo put S back where it was drawn").toBe(true);
	expect(at(r.groupAt(), 10.12, 20.45), "and its group's record with it").toBe(true);
	r.run(redo);
	expect(at(r.first("S"), dropped.x, dropped.y) && at(r.groupAt(), dropped.x, dropped.y), "Redo dropped both again").toBe(true);
	expect(r.applied, "the move and the group's record, both ways").toEqual([true, true, true, true]);
});

it("drawn, attached, dropped at 150%, then the same read: three Undos take the steps back one by one, and three Redos bring them again", async () => {
	const r = await rig();
	r.draw(stroke("P", 200, 200));
	r.draw(stroke("S", 10.12, 20.45));
	r.attach("S");
	await ticks();
	r.drop("S", 30.9, 5.3, 1, 1.5);
	const dropped = { ...r.first("S")! };
	await ticks();
	await r.otherDeviceWrote([stroke("T", 300, 300)]);
	r.run(undo);
	expect(at(r.first("S"), 10.12, 20.45) && at(r.groupAt(), 10.12, 20.45), "press 1: the drop").toBe(true);
	r.run(undo);
	expect([r.ids().sort(), r.groupAt()], "press 2: the attach").toEqual([["P", "S", "T"], null]);
	r.run(undo);
	expect(r.ids().sort(), "press 3: the drawing of S").toEqual(["P", "T"]);
	r.run(redo);
	expect(at(r.first("S"), 10.12, 20.45) && r.groupAt() === null, "Redo 1: S where it was drawn").toBe(true);
	r.run(redo);
	expect(at(r.groupAt(), 10.12, 20.45), "Redo 2: attached").toBe(true);
	r.run(redo);
	expect(at(r.first("S"), dropped.x, dropped.y) && at(r.groupAt(), dropped.x, dropped.y), "Redo 3: dropped").toBe(true);
	expect(r.applied, "no step was refused").not.toContain(false);
});

it.each([
	{ who: "the ink and its group", ink: true },
	{ who: "the group's record alone", ink: false },
])("control: another pane moved $who by 0.05 since the read; the drop's Undo is still refused", async ({ ink }) => {
	const r = await rig();
	r.draw(stroke("S", 10.12, 20.45));
	r.attach("S");
	await ticks();
	r.drop("S", 30.9, 5.3, 1, 1.5);
	await ticks();
	await r.otherDeviceWrote([stroke("T", 300, 300)]);
	const g = inlineInk.attachments(r.path)[0] as AttachmentRecord;
	if (ink) inlineInk.moveStrokes(r.path, ["S"], 0.05, 0);
	inlineInk.setAttachments(r.path, [{ ...g, probe: { ...g.probe, x: g.probe.x + 0.05 } }], true);
	r.run(undo);
	expect(r.applied[0], "the drop's step no longer stands").toBe(false);
});

it.each(["a real drop at 150%", "a move on hundredths", "a resize", "a turn"] as const)("P and S drawn, S changed by %s, then the same read: the second Undo takes S and leaves P, and two Redos bring S back changed", async (how) => {
	const r = await rig();
	r.draw(stroke("P", 200, 200));
	r.draw(stroke("S", 10.12, 20.45));
	await ticks();
	if (how === "a real drop at 150%") r.drop("S", 30.9, 5.3, 1, 1.5);
	else if (how === "a move on hundredths") r.move("S", 30.25, 5.5);
	else r.transform("S", how === "a resize" ? RESIZE : TURN);
	const left = { ...r.first("S")! };
	expect(at(left, 10.12, 20.45), "premise: S moved").toBe(false);
	await ticks();
	await r.otherDeviceWrote([stroke("T", 300, 300)]);
	r.run(undo);
	expect(at(r.first("S"), 10.12, 20.45), "press 1 put S back where it was drawn").toBe(true);
	r.run(undo);
	console.log(`second press after ${how}: ids=${JSON.stringify(r.ids())} applied=${JSON.stringify(r.applied)}`);
	expect(r.ids().sort(), "press 2 took S, not the stroke drawn before it").toEqual(["P", "T"]);
	r.run(redo);
	expect(at(r.first("S"), 10.12, 20.45), "Redo 1 brought S back where it was drawn").toBe(true);
	r.run(redo);
	expect(at(r.first("S"), left.x, left.y), "Redo 2 changed S again").toBe(true);
	r.run(undo);
	r.run(undo);
	expect(r.ids().sort(), "and two more Undos take the same two steps").toEqual(["P", "T"]);
	expect(r.applied, "no step was refused").toEqual([true, true, true, true, true, true]);
});

it("control: another pane moved S after the first Undo; the second Undo does not take it", async () => {
	const r = await rig();
	r.draw(stroke("S", 10.12, 20.45));
	await ticks();
	r.move("S", 30.25, 5.5);
	await ticks();
	await r.otherDeviceWrote([stroke("T", 300, 300)]);
	r.run(undo);
	inlineInk.moveStrokes(r.path, ["S"], 0.05, 0);
	r.run(undo);
	expect(r.ids(), "S, moved by another pane since, stays").toContain("S");
	expect(r.applied).toEqual([true, false]);
});

it("control: the same move with no read in between; Undo moves S back, Redo moves it again", async () => {
	const r = await rig();
	r.draw(stroke("S", 10.123, 20.456));
	await ticks();
	r.move("S", 30.337, 5.111);
	await ticks();
	r.run(undo);
	const back = r.first("S")!;
	expect(near(back.x, 10.123) && near(back.y, 20.456)).toBe(true);
	r.run(redo);
	const there = r.first("S")!;
	expect(near(there.x, 40.46) && near(there.y, 25.567)).toBe(true);
	expect(r.applied).toEqual([true, true]);
});

it("control: the same read, points and move on hundredths; the Undo moves S back", async () => {
	const r = await rig();
	r.draw(stroke("S", 10.12, 20.45));
	await ticks();
	r.move("S", 30.25, 5.5);
	await ticks();
	await r.otherDeviceWrote([stroke("T", 300, 300)]);
	r.run(undo);
	const after = r.first("S")!;
	expect(near(after.x, 10.12) && near(after.y, 20.45)).toBe(true);
	expect(r.applied).toEqual([true]);
});

it("control: another pane moved S a little since the read; the move's Undo is still refused", async () => {
	const r = await rig();
	r.draw(stroke("S", 10.123, 20.456));
	await ticks();
	r.move("S", 30.337, 5.111);
	await ticks();
	await r.otherDeviceWrote([stroke("T", 300, 300)]);
	inlineInk.moveStrokes(r.path, ["S"], 0.05, 0);
	r.run(undo);
	expect(r.applied[0], "the move's Undo is refused: S does not stand where the step left it").toBe(false);
});

const frac = (i: number, k: number) => (i * k) % 1;
function written(id: string, x: number, y: number): InkStroke {
	const points = Array.from({ length: 40 }, (_, i) => ({ x: x + i * 0.7371 + 3 * frac(i, 0.6180339), y: y + 4 * frac(i, 0.7548776), pressure: 0.5, t: i * 8 }));
	const xs = points.map((p) => p.x), ys = points.map((p) => p.y), bx = Math.min(...xs), by = Math.min(...ys);
	return { id, tool: "pen", color: "#000000", width: 2, createdAt: 0, points, bbox: { x: bx, y: by, width: Math.max(...xs) - bx, height: Math.max(...ys) - by } };
}
type Rig = Awaited<ReturnType<typeof rig>>;
type Place = { x: number; y: number };
const twice = (p: Place | undefined, q: Place) => !!p && Math.abs(p.x - q.x) < 0.0101 && Math.abs(p.y - q.y) < 0.0101;
const place = (r: Rig): Place => ({ x: r.first("S")!.x, y: r.first("S")!.y });
async function read(r: Rig, extra: InkStroke[] = []) {
	await ticks();
	await r.otherDeviceWrote(extra);
	await ticks();
}
const dragOne = (r: Rig, i: number, zoom: number, backing: number) => r.drop("S", 30 + 7 * frac(i, 0.5698403), 5 + 7 * frac(i, 0.3247179), zoom, backing);
const dragTwo = (r: Rig, i: number, zoom: number, backing: number) => r.drop("S", 11 + 7 * frac(i, 0.4142135), 9 + 7 * frac(i, 0.2360679), zoom, backing);
async function overStarts(road: (r: Rig, i: number, drawn: Place) => Promise<void>): Promise<string[]> {
	const wrong: string[] = [];
	for (let i = 0; i < 30; i++) {
		const r = await rig();
		r.draw(written("P", 200, 200));
		r.draw(written("S", 10 + frac(i, 0.6180339), 20 + frac(i, 0.7548776)));
		try {
			await road(r, i, place(r));
		} catch (e) {
			wrong.push(`start ${i}: ${(e as Error).message.split("\n")[0]} (left: ${r.ids().join(" ")})`);
		}
	}
	return wrong;
}
const TWICE_AT = [{ zoom: 1, backing: 1.5 }, { zoom: 1.1, backing: 1 }];

it.each(TWICE_AT)("a read, a drop of S at zoom $zoom, backing $backing, a read: Undo moves S back, the next takes S's drawing and leaves P, and two Redos bring S back dropped", async ({ zoom, backing }) => {
	expect(await overStarts(async (r, i, drawn) => {
		await read(r, [written("T", 300, 300)]);
		dragOne(r, i, zoom, backing);
		const dropped = place(r);
		await read(r);
		r.run(undo);
		expect(twice(r.first("S"), drawn), "Undo 1 put S back where it was drawn").toBe(true);
		r.run(undo);
		expect(r.ids().sort(), "Undo 2 took S and left P").toEqual(["P", "T"]);
		r.run(redo);
		expect(twice(r.first("S"), drawn), "Redo 1 brought S back where it was drawn").toBe(true);
		r.run(redo);
		expect(twice(r.first("S"), dropped), "Redo 2 dropped S again").toBe(true);
		expect(r.applied, "no step was refused").toEqual([true, true, true, true]);
	})).toEqual([]);
});

it.each(TWICE_AT)("two drops of S at zoom $zoom, backing $backing, a read after each: three Undos take the steps back one by one, and three Redos bring them again", async ({ zoom, backing }) => {
	expect(await overStarts(async (r, i, drawn) => {
		await ticks();
		dragOne(r, i, zoom, backing);
		const one = place(r);
		await read(r, [written("T", 300, 300)]);
		dragTwo(r, i, zoom, backing);
		const two = place(r);
		await read(r);
		r.run(undo);
		expect(twice(r.first("S"), one), "Undo 1 put S where the first drop left it").toBe(true);
		r.run(undo);
		expect(twice(r.first("S"), drawn), "Undo 2 put S back where it was drawn").toBe(true);
		r.run(undo);
		expect(r.ids().sort(), "Undo 3 took S and left P").toEqual(["P", "T"]);
		r.run(redo);
		expect(twice(r.first("S"), drawn), "Redo 1 brought S back where it was drawn").toBe(true);
		r.run(redo);
		expect(twice(r.first("S"), one), "Redo 2 made the first drop again").toBe(true);
		r.run(redo);
		expect(twice(r.first("S"), two), "Redo 3 made the second drop again").toBe(true);
		expect(r.applied, "no step was refused").toEqual([true, true, true, true, true, true]);
	})).toEqual([]);
});

it.each(TWICE_AT)("a drop of S at zoom $zoom, backing $backing, a read, Undo, a read: Redo drops S again, and a second Undo instead takes S's drawing", async ({ zoom, backing }) => {
	const start = async (r: Rig, i: number, drawn: Place) => {
		await ticks();
		dragOne(r, i, zoom, backing);
		const dropped = place(r);
		await read(r, [written("T", 300, 300)]);
		r.run(undo);
		expect(twice(r.first("S"), drawn), "Undo put S back where it was drawn").toBe(true);
		await read(r);
		return dropped;
	};
	const redone = await overStarts(async (r, i, drawn) => {
		const dropped = await start(r, i, drawn);
		r.run(redo);
		expect(r.applied, "the Redo was not refused").toEqual([true, true]);
		expect(twice(r.first("S"), dropped), "the Redo dropped S again").toBe(true);
	});
	const undone = await overStarts(async (r, i, drawn) => {
		await start(r, i, drawn);
		r.run(undo);
		expect(r.ids().sort(), "Undo 2 took S and left P").toEqual(["P", "T"]);
	});
	expect({ redone, undone }).toEqual({ redone: [], undone: [] });
});

const ONE_PX = 1 / (10 * 3);
it.each(["a stroke", "a group and its ink", "a group's record alone"].flatMap((what) => [0, ONE_PX, 0.05].map((by) => ({ what, by }))))(
	"control: a read, a drop, a read, then another pane moved $what by $by; the drop's Undo is refused unless that is 0", async ({ what, by }) => {
		const r = await rig();
		r.draw(stroke("S", 10.123, 20.456));
		if (what !== "a stroke") r.attach("S");
		await read(r, [stroke("T", 300, 300)]);
		r.drop("S", 30.9, 5.3, 1, 1.5);
		await read(r);
		if (what !== "a group's record alone" && by !== 0) inlineInk.moveStrokes(r.path, ["S"], by, 0);
		if (what !== "a stroke") {
			const g = inlineInk.attachments(r.path)[0] as AttachmentRecord;
			inlineInk.setAttachments(r.path, [{ ...g, probe: { ...g.probe, x: g.probe.x + by } }], true);
		}
		r.run(undo);
		expect(r.applied[0], "whether the drop's step still stands").toBe(by === 0);
	});

it("control: another pane moved S by one backing px after the first Undo and two reads; the second Undo does not take it", async () => {
	const r = await rig();
	r.draw(stroke("S", 10.123, 20.456));
	await read(r, [stroke("T", 300, 300)]);
	r.drop("S", 30.9, 5.3, 1, 1.5);
	await read(r);
	r.run(undo);
	inlineInk.moveStrokes(r.path, ["S"], ONE_PX, 0);
	r.run(undo);
	expect(r.ids(), "S, moved by another pane since, stays").toContain("S");
	expect(r.applied).toEqual([true, false]);
});

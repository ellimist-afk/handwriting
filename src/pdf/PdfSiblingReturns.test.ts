import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import type { InkOp } from "../inline/InkHistory";
import { getEraserRadiusPx, setEraserRadiusPx, setEraserWholeStrokes } from "../inline/InkOverlay";
import { resetTipModeForTest, setTipMode } from "../inline/TipMode";
import type { PenSample } from "../input/PointerRouter";
import { emptyPage, serializePage } from "../model/PageData";
import { FakeAdapter } from "../persistence/FakeAdapter";
import { PageStore } from "../persistence/PageStore";

const probe = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("./PdfViewerProbe", () => ({ probeViewer: () => probe.current, viewerCanvasOf: () => null, wholePageCanvasOf: () => null }));
import { PdfInkController } from "./PdfInkController";
import { applyOp } from "./PdfInkHistory";
import { PdfInkStore } from "./PdfInkStore";

const ID = "pdf-a";
const SCALE = 2;
const DRAWN = 1_790_000_000_000;

let radius = 0;
beforeEach(() => {
	vi.stubGlobal("window", globalThis);
	vi.useFakeTimers();
	resetTipModeForTest();
	radius = getEraserRadiusPx();
	setEraserRadiusPx(10);
	const scroller = { scrollLeft: 0, scrollTop: 0, classList: { add() {}, remove() {} }, querySelector: () => null };
	probe.current = {
		scroller, scaleFactor: SCALE, scaleSource: "test",
		pages: [1, 2].map((pageNumber) => ({ pageNumber, leftPx: 0, topPx: (pageNumber - 1) * 810, widthPx: 600, heightPx: 800, hasCanvas: true })),
	};
});
afterEach(() => {
	setEraserRadiusPx(radius);
	setEraserWholeStrokes(true);
	vi.clearAllTimers();
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

function line(id: string, y: number, after = 0): InkStroke {
	const points = Array.from({ length: 61 }, (_, i) => ({ x: 80 + i, y, pressure: 0.5, t: i * 8 }));
	return { id, page: 1, tool: "pen", color: "#111111", width: 2, createdAt: DRAWN + after, points, bbox: computeBBox(points, 4) };
}
const S = () => line("S", 100);
const T = () => line("T", 150, 1000);
const R = () => line("R", 200, 2000);
const KEPT = () => line("kept", 300, 3000);
const NEW = () => line("new", 250, 60_000);
const NEWER = () => line("newer", 350, 90_000);

const fileOf = (strokes: readonly InkStroke[]) => serializePage({ ...emptyPage(ID), surface: "pdf", coordSpace: "page-css@1", pdfPaths: ["Paper.pdf"], strokes: [...strokes] });
const written = (strokes: readonly InkStroke[]) => (JSON.parse(fileOf(strokes)) as { strokes: { id: string }[] }).strokes;

async function device(file: string) {
	const disk = new FakeAdapter();
	const pages = new PageStore({ vault: { adapter: disk } } as never);
	const path = pages.path(ID);
	disk.externalWrite(path, file);
	const ink = new PdfInkStore();
	ink.attachHost({
		load: (id, options) => pages.load(id, options),
		schedule: (id, page) => pages.schedule(id, page),
		notice: () => {},
		prepareExternalAdoption: (id, outgoing) => pages.prepareExternalAdoption(id, outgoing, "pdf"),
		acceptExternalAdoption: (prepared) => pages.acceptExternalAdoption(prepared),
	});
	await ink.ensureLoaded(ID);

	function pane() {
		const win = { devicePixelRatio: 1, clearTimeout() {}, setTimeout: () => 0, cancelAnimationFrame() {}, requestAnimationFrame: () => 0 };
		const controller = new PdfInkController(
			{} as HTMLElement, win as unknown as Window,
			(page) => ink.strokesOnPage(ID, page), () => ID, () => ink.strokes(ID),
			(op, mode, sources) => {
				if (mode === "live-page") return ink.applyLivePage(ID, op, sources);
				const next = applyOp(ink.strokes(ID), op);
				if (mode === "live") return ink.replaceAllLive(ID, next);
				ink.trackLinkOp(op);
				ink.replaceAll(ID, next);
			},
			() => {}, () => {}, (id) => ink.save(id), () => false, () => "auto", () => ink.inkReady(ID), () => false, () => "Paper.pdf",
			() => ({ store: ink }) as unknown as ReturnType<PdfInkController["linkHost"]>
		);
		expect(controller.linkHost()?.store, "premise: undo can ask the store").toBe(ink);
		const pen = controller as unknown as {
			penDown(s: PenSample): void; penRaw(s: PenSample[]): void; penUp(): void;
			emit(op: InkOp): boolean; historyStep(redo: boolean): boolean;
		};
		const at = (x: number, y: number): PenSample => ({ x: x * SCALE, y: y * SCALE, pressure: 0.5, timestamp: 0, tiltX: 0, tiltY: 0 });
		const contact = (points: readonly (readonly [number, number])[]) => {
			pen.penDown(at(...points[0]!));
			for (const p of points.slice(1)) pen.penRaw([at(...p)]);
			pen.penUp();
		};
		return {
			controller,
			contact,
			emit: (op: InkOp) => expect(pen.emit(op)).toBe(true),
			draw: (...strokes: InkStroke[]) => expect(pen.emit({ type: "add", path: ID, strokes })).toBe(true),
			erase(whole: boolean, ...points: (readonly [number, number])[]) {
				setTipMode("eraser");
				setEraserWholeStrokes(whole);
				contact(points);
			},
			lassoDelete(top: number, bottom: number, count: number) {
				setTipMode("lasso");
				contact([[60, top], [160, top], [160, bottom], [60, bottom], [60, top]]);
				expect(controller.selected, "premise: the loop chose the strokes").toHaveLength(count);
				expect(controller.deleteSelection()).toBe(true);
			},
			undo: () => pen.historyStep(false),
			redo: () => pen.historyStep(true),
			steps: () => controller.history.depth,
		};
	}
	const saved = async () => {
		await vi.runAllTimersAsync();
		await pages.flush();
		return disk.files.get(path)!;
	};
	return { disk, path, ink, pane: pane(), secondPane: pane, saved, strokes: () => [...ink.strokes(ID)] };
}
type Device = Awaited<ReturnType<typeof device>>;

async function twoDevices(...strokes: InkStroke[]) {
	const file = fileOf(strokes);
	return { pc: await device(file), tablet: await device(file) };
}

type Road = "adopt" | "reload";
const ROADS: Road[] = ["adopt", "reload"];

async function arrives(to: Device, file: string, road: Road = "adopt") {
	await to.saved();
	to.disk.externalWrite(to.path, file);
	if (road === "adopt") expect((await to.ink.adoptExternal(ID, () => true)).outcome).toBe("adopted");
	else await to.ink.reloadExternal(ID);
	expect(to.strokes().map((s) => s.id), "premise: the device shows the file that came").toEqual((JSON.parse(file) as { strokes: { id: string }[] }).strokes.map((s) => s.id));
}
const sync = async (from: Device, to: Device, road?: Road) => arrives(to, await from.saved(), road);

async function holds(on: Device, expected: readonly InkStroke[], when: string) {
	const file = await on.saved();
	expect(written(on.strokes()), `${when}: on screen`).toEqual(written(expected));
	expect((JSON.parse(file) as { strokes: unknown }).strokes, `${when}: in the file`).toEqual(written(expected));
	expect(written((await device(file)).strokes()), `${when}: after a reopen`).toEqual(written(expected));
}

async function refused(on: Device, step: "undo" | "redo") {
	const before = written(on.strokes()), file = await on.saved();
	on.pane[step]();
	expect(on.pane.steps(), "the step is spent").toEqual({ done: 0, undone: 0 });
	expect(written(on.strokes()), `${step} refused: on screen`).toEqual(before);
	expect(await on.saved(), `${step} refused: in the file`).toBe(file);
	expect(written((await device(file)).strokes()), `${step} refused: after a reopen`).toEqual(before);
}

function cutsS(on: Device, pane = on.pane): InkStroke[] {
	pane.erase(false, [110, 100]);
	const pieces = on.strokes().filter((s) => s.points[0]!.y === 100);
	expect(pieces.map((s) => s.id), "premise: S is in two pieces with ids of their own").toHaveLength(2);
	expect(pieces.map((s) => s.id)).not.toContain("S");
	return pieces;
}

async function has(on: Device, expected: readonly InkStroke[], when: string) {
	const sorted = (list: readonly { id: string }[]) => [...list].sort((a, b) => (a.id < b.id ? -1 : 1));
	const file = await on.saved(), want = sorted(written(expected));
	expect(sorted(written(on.strokes())), `${when}: on screen`).toEqual(want);
	expect(sorted((JSON.parse(file) as { strokes: { id: string }[] }).strokes), `${when}: in the file`).toEqual(want);
	expect(sorted(written((await device(file)).strokes())), `${when}: after a reopen`).toEqual(want);
}

const H1 = () => line("H1", 100);
const H2 = () => line("H2", 120);

describe.each(ROADS)("ink that stood beside the erased ink leaves and comes back by a file (%s)", (road) => {
	it("control: a piece erased, its other piece never leaves, a new stroke comes: undo brings the piece back", async () => {
		const { pc, tablet } = await twoDevices(S(), T());
		const [left, right] = cutsS(pc);
		pc.pane.erase(true, [85, 100]);
		await sync(pc, tablet);
		tablet.pane.erase(true, [110, 150]);
		await sync(tablet, pc, road);
		pc.pane.undo();
		await has(pc, [left!, right!], "undo");
	});

	it("1: the other piece erased and undone on the other device", async () => {
		const { pc, tablet } = await twoDevices(S(), T());
		const [left, right] = cutsS(pc);
		pc.pane.erase(true, [85, 100]);
		await sync(pc, tablet);
		tablet.pane.erase(true, [130, 100]);
		await sync(tablet, pc, road);
		expect(tablet.pane.undo()).toBe(true);
		await sync(tablet, pc, road);
		await has(pc, [right!, T()], "premise: the other piece is back");
		pc.pane.undo();
		await has(pc, [left!, right!, T()], "undo");
	});

	it("2: both pieces erased here one by one, and a file of the other device that had not heard of the second", async () => {
		const { pc, tablet } = await twoDevices(S(), T(), KEPT());
		const [left, right] = cutsS(pc);
		pc.pane.erase(true, [85, 100]);
		await sync(pc, tablet);
		pc.pane.erase(true, [130, 100]);
		await has(pc, [T(), KEPT()], "premise: both pieces are gone here");
		tablet.pane.erase(true, [110, 300]);
		await sync(tablet, pc, road);
		await has(pc, [right!, T()], "premise: the second piece is back by the file");
		pc.pane.undo();
		pc.pane.undo();
		await has(pc, [left!, right!, T()], "undo twice");
	});

	it("3: a text highlight over two lines, one erased here, the other erased and undone on the other device", async () => {
		const { pc, tablet } = await twoDevices(H1(), H2(), T());
		pc.pane.erase(true, [110, 100]);
		await has(pc, [H2(), T()], "premise: one line of the highlight erased");
		await sync(pc, tablet);
		tablet.pane.erase(true, [110, 120]);
		await sync(tablet, pc, road);
		expect(tablet.pane.undo()).toBe(true);
		await sync(tablet, pc, road);
		pc.pane.undo();
		await has(pc, [H1(), H2(), T()], "undo");
	});

	it("4: a text highlight over two lines, both erased here one by one, and a file that had not heard of the second", async () => {
		const { pc, tablet } = await twoDevices(H1(), H2(), T(), KEPT());
		pc.pane.erase(true, [110, 100]);
		await sync(pc, tablet);
		pc.pane.erase(true, [110, 120]);
		await has(pc, [T(), KEPT()], "premise: both lines are gone here");
		tablet.pane.erase(true, [110, 300]);
		await sync(tablet, pc, road);
		await has(pc, [H2(), T()], "premise: the second line is back by the file");
		pc.pane.undo();
		pc.pane.undo();
		await has(pc, [H1(), H2(), T()], "undo twice");
	});

	it("5: the other half of the same: the piece that came back was cut again there, so undo stays refused and nothing lies double", async () => {
		const { pc, tablet } = await twoDevices(S(), T());
		cutsS(pc);
		pc.pane.erase(true, [85, 100]);
		await sync(pc, tablet);
		tablet.pane.erase(false, [128, 100]);
		await sync(tablet, pc, road);
		pc.pane.undo();
		const ids = pc.strokes().map((s) => s.id);
		expect(new Set(ids).size, "each once").toBe(ids.length);
		expect(ids).not.toContain("S");
	});
});

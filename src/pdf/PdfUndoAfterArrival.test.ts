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

describe.each(ROADS)("undo brings the ink back beside a new stroke from the other device (%s)", (road) => {
	it("a stroke erased whole", async () => {
		const { pc, tablet } = await twoDevices(S(), T());
		pc.pane.erase(true, [110, 100]);
		await holds(pc, [T()], "erased");
		await sync(pc, tablet);
		tablet.pane.draw(NEW());
		await sync(tablet, pc, road);
		expect(pc.pane.undo()).toBe(true);
		await holds(pc, [S(), T(), NEW()], "undo");
	});

	it("three strokes deleted with the lasso", async () => {
		const { pc, tablet } = await twoDevices(S(), T(), R(), KEPT());
		pc.pane.lassoDelete(90, 210, 3);
		await holds(pc, [KEPT()], "deleted");
		await sync(pc, tablet);
		tablet.pane.draw(NEW());
		await sync(tablet, pc, road);
		expect(pc.pane.undo()).toBe(true);
		await holds(pc, [S(), T(), R(), KEPT(), NEW()], "undo");
	});

	it("after two syncs, each with a new stroke", async () => {
		const { pc, tablet } = await twoDevices(S(), T());
		pc.pane.erase(true, [110, 100]);
		await sync(pc, tablet);
		for (const stroke of [NEW(), NEWER()]) {
			tablet.pane.draw(stroke);
			await sync(tablet, pc, road);
		}
		expect(pc.pane.undo()).toBe(true);
		await holds(pc, [S(), T(), NEW(), NEWER()], "undo");
	});

	it("undo, redo, undo, with another new stroke after the redo", async () => {
		const { pc, tablet } = await twoDevices(S(), T());
		pc.pane.erase(true, [110, 100]);
		await sync(pc, tablet);
		tablet.pane.draw(NEW());
		await sync(tablet, pc, road);
		expect(pc.pane.undo()).toBe(true);
		await holds(pc, [S(), T(), NEW()], "undo");
		expect(pc.pane.redo()).toBe(true);
		await holds(pc, [T(), NEW()], "redo");
		await sync(pc, tablet);
		tablet.pane.draw(NEWER());
		await sync(tablet, pc, road);
		expect(pc.pane.undo()).toBe(true);
		await holds(pc, [S(), T(), NEW(), NEWER()], "undo again");
	});

	it("one drag that took a short stroke away and cut a long one", async () => {
		const points = [0, 1, 2].map((i) => ({ x: 110 + i, y: 105, pressure: 0.5, t: i * 8 }));
		const dot: InkStroke = { ...line("dot", 105, 500), points, bbox: computeBBox(points, 4) };
		const { pc, tablet } = await twoDevices(S(), dot, T());
		pc.pane.erase(false, [111, 100]);
		expect(pc.strokes().map((s) => s.id), "premise: the dot is gone and S is in two pieces").toHaveLength(3);
		await sync(pc, tablet);
		tablet.pane.draw(NEW());
		await sync(tablet, pc, road);
		expect(pc.pane.undo()).toBe(true);
		await holds(pc, [S(), dot, T(), NEW()], "undo");
	});

	it("one piece of a stroke cut earlier, its other piece still on the page", async () => {
		const { pc, tablet } = await twoDevices(S(), T());
		const [left, right] = cutsS(pc);
		await sync(pc, tablet);
		pc.pane.erase(true, [85, 100]);
		await holds(pc, [right!, T()], "one piece erased");
		await sync(pc, tablet);
		tablet.pane.draw(NEW());
		await sync(tablet, pc, road);
		expect(pc.pane.undo()).toBe(true);
		await holds(pc, [left!, right!, T(), NEW()], "undo");
	});
});

describe.each(ROADS)("undo stays refused when what came can be a piece of the ink (%s)", (road) => {
	it("the other device cut the erased stroke", async () => {
		const { pc, tablet } = await twoDevices(S(), T());
		pc.pane.erase(true, [110, 100]);
		const pieces = cutsS(tablet);
		await sync(tablet, pc, road);
		await refused(pc, "undo");
		await holds(pc, [...pieces, T()], "the pieces alone");
	});

	it("the other device cut one of three strokes deleted with the lasso", async () => {
		const { pc, tablet } = await twoDevices(S(), T(), R());
		pc.pane.lassoDelete(90, 210, 3);
		const pieces = cutsS(tablet);
		await sync(tablet, pc, road);
		await refused(pc, "undo");
		await holds(pc, [...pieces, T(), R()], "the other device's page");
	});

	it("the other device cut a piece again", async () => {
		const { pc, tablet } = await twoDevices(S(), T());
		pc.pane.erase(true, [110, 100]);
		cutsS(tablet);
		tablet.pane.erase(false, [90, 100]);
		expect(tablet.strokes(), "premise: three pieces and T").toHaveLength(4);
		await sync(tablet, pc, road);
		await refused(pc, "undo");
	});

	it("the other device moved the pieces", async () => {
		const { pc, tablet } = await twoDevices(S(), T());
		pc.pane.erase(true, [110, 100]);
		const pieces = cutsS(tablet);
		tablet.pane.emit({ type: "move", path: ID, strokeIds: pieces.map((s) => s.id), dx: 40, dy: 120 });
		await sync(tablet, pc, road);
		await refused(pc, "undo");
	});

	it("the other device gave the pieces another colour", async () => {
		const { pc, tablet } = await twoDevices(S(), T());
		pc.pane.erase(true, [110, 100]);
		const pieces = cutsS(tablet);
		expect(tablet.pane.controller.recolourInk(pieces.map((s) => s.id), "pen", "#cc0000")).toBe(true);
		await sync(tablet, pc, road);
		await refused(pc, "undo");
	});

	it("a new stroke came first and the pieces in a second sync", async () => {
		const { pc, tablet } = await twoDevices(S(), T());
		pc.pane.erase(true, [110, 100]);
		await arrives(pc, fileOf([T(), NEW()]), road);
		tablet.pane.draw(NEW());
		cutsS(tablet);
		await sync(tablet, pc, road);
		await refused(pc, "undo");
	});

	it("redo of an erase, over a cut the other device made after the undo", async () => {
		const { pc, tablet } = await twoDevices(S(), T());
		pc.pane.erase(true, [110, 100]);
		expect(pc.pane.undo()).toBe(true);
		const pieces = cutsS(tablet);
		await sync(tablet, pc, road);
		await refused(pc, "redo");
		await holds(pc, [...pieces, T()], "the pieces alone");
	});

	it("redo of a drawing, over a cut the other device made before it heard of the undo", async () => {
		const { pc, tablet } = await twoDevices(T());
		pc.pane.draw(S());
		await sync(pc, tablet);
		expect(pc.pane.undo()).toBe(true);
		cutsS(tablet);
		await sync(tablet, pc, road);
		await refused(pc, "redo");
	});

	it.each([["with a new stroke", true], ["and nothing new", false]])("the pieces of a cut made and undone here come back %s", async (_name, drew) => {
		const { pc, tablet } = await twoDevices(S(), T());
		const pieces = cutsS(pc);
		await sync(pc, tablet);
		expect(pc.pane.undo()).toBe(true);
		pc.pane.erase(true, [110, 100]);
		await holds(pc, [T()], "S erased whole");
		if (drew) tablet.pane.draw(NEW());
		else tablet.pane.erase(true, [110, 150]);
		await sync(tablet, pc, road);
		await refused(pc, "undo");
		await holds(pc, drew ? [...pieces, T(), NEW()] : pieces, "the pieces alone");
	});

	it("another stroke with the same time, as imported ink has", async () => {
		const { pc, tablet } = await twoDevices(S(), T());
		pc.pane.erase(true, [110, 100]);
		await sync(pc, tablet);
		tablet.pane.draw({ ...NEW(), createdAt: DRAWN });
		await sync(tablet, pc, road);
		await refused(pc, "undo");
	});

	it.each([["no time", undefined], ["an empty time", null], ["a time that is no number", "then"]])("the new stroke has %s", async (_name, createdAt) => {
		const { pc } = await twoDevices(S(), T());
		pc.pane.erase(true, [110, 100]);
		const file = JSON.parse(fileOf([T(), NEW()])) as { strokes: { createdAt?: unknown }[] };
		file.strokes[1]!.createdAt = createdAt;
		await arrives(pc, JSON.stringify(file), road);
		await refused(pc, "undo");
	});

	it.each([["no time", undefined], ["an empty time", null], ["a time that is no number", "then"]])("the erased stroke has %s", async (_name, createdAt) => {
		const file = JSON.parse(fileOf([S(), T()])) as { strokes: { createdAt?: unknown }[] };
		file.strokes[0]!.createdAt = createdAt;
		const pc = await device(JSON.stringify(file));
		pc.pane.erase(true, [110, 100]);
		await arrives(pc, fileOf([T(), NEW()]), road);
		await refused(pc, "undo");
	});
});

describe.each(ROADS)("the erased stroke came back in a file and was cut here (%s)", (road) => {
	async function cutHere(pc: Device, tablet: Device, second: boolean): Promise<void> {
		expect(pc.strokes().map((s) => s.id), "premise: the file brought S back").toContain("S");
		if (second) return void cutsS(pc, pc.secondPane());
		const [piece] = cutsS(pc);
		await sync(pc, tablet);
		tablet.pane.emit({ type: "move", path: ID, strokeIds: [piece!.id], dx: 0, dy: 300 });
		await sync(tablet, pc, road);
		pc.pane.undo();
		expect(pc.pane.steps(), "premise: undo of the cut is refused, the old step is next").toEqual({ done: 1, undone: 0 });
	}

	describe.each([["in the same pane", false], ["in a second pane", true]])("%s", (_name, second) => {
		it.each([["with a new stroke", true], ["and no new stroke", false]])("a stroke erased whole, the file %s", async (_file, drew) => {
			const { pc, tablet } = await twoDevices(S(), T());
			pc.pane.erase(true, [110, 100]);
			if (drew) tablet.pane.draw(NEW());
			await sync(tablet, pc, road);
			await cutHere(pc, tablet, second);
			await refused(pc, "undo");
			expect(pc.strokes(), "two pieces beside the rest").toHaveLength(drew ? 4 : 3);
		});

		it("three strokes deleted with the lasso, two of them gone there too", async () => {
			const { pc, tablet } = await twoDevices(S(), T(), R(), KEPT());
			pc.pane.lassoDelete(90, 210, 3);
			tablet.pane.lassoDelete(140, 210, 2);
			await sync(tablet, pc, road);
			await cutHere(pc, tablet, second);
			const page = pc.strokes();
			expect(page, "two pieces and the kept stroke").toHaveLength(3);
			for (const _ of [1, 2]) {
				expect(pc.pane.undo()).toBe(true);
				await holds(pc, [page[0]!, page[1]!, T(), R(), page[2]!], "undo");
				expect(pc.pane.redo()).toBe(true);
				await holds(pc, page, "redo");
			}
		});

		it("the file has it with no time", async () => {
			const { pc, tablet } = await twoDevices(S(), T());
			pc.pane.erase(true, [110, 100]);
			const file = JSON.parse(fileOf([S(), T(), NEW()])) as { strokes: { createdAt?: unknown }[] };
			delete file.strokes[0]!.createdAt;
			await arrives(pc, JSON.stringify(file), road);
			await cutHere(pc, tablet, second);
			await refused(pc, "undo");
		});
	});

	async function nothing(on: Device, step: () => boolean, when: string) {
		const before = on.strokes();
		step();
		await holds(on, before, when);
	}

	it("in a second pane, one piece erased there and the other cut again", async () => {
		const { pc, tablet } = await twoDevices(S(), T());
		pc.pane.erase(true, [110, 100]);
		await sync(tablet, pc, road);
		const second = pc.secondPane(), pieces = cutsS(pc, second);
		second.erase(true, [85, 100]);
		setEraserRadiusPx(4);
		second.erase(false, [128, 100]);
		expect(pc.strokes(), "premise: two pieces of a piece, and T").toHaveLength(3);
		expect(pc.strokes().map((s) => s.id)).not.toContain(pieces[1]!.id);
		await refused(pc, "undo");
	});

	it("in a second pane, a piece of it moved away and given another colour there", async () => {
		const { pc, tablet } = await twoDevices(S(), T());
		pc.pane.erase(true, [110, 100]);
		await sync(tablet, pc, road);
		const second = pc.secondPane(), [left, right] = cutsS(pc, second);
		second.erase(true, [130, 100]);
		second.emit({ type: "move", path: ID, strokeIds: [left!.id], dx: 0, dy: 300 });
		expect(second.controller.recolourInk([left!.id], "pen", "#cc0000")).toBe(true);
		expect(pc.strokes().map((s) => s.id), "premise").not.toContain(right!.id);
		await refused(pc, "undo");
	});

	it.each([["with a new stroke", true], ["and no new stroke", false]])("a stroke drawn and undone here, cut in a second pane: redo, the file %s", async (_file, drew) => {
		const { pc, tablet } = await twoDevices(T());
		pc.pane.draw(S());
		await sync(pc, tablet);
		expect(pc.pane.undo()).toBe(true);
		if (drew) tablet.pane.draw(NEW());
		await sync(tablet, pc, road);
		cutsS(pc, pc.secondPane());
		await refused(pc, "redo");
	});

	async function drags() {
		const points = Array.from({ length: 11 }, (_, i) => ({ x: 105 + i, y: 105, pressure: 0.5, t: i * 8 }));
		const short: InkStroke = { ...line("short", 105, 500), points, bbox: computeBBox(points, 4) };
		const { pc } = await twoDevices(S(), short, T());
		pc.pane.erase(false, ...Array.from({ length: 9 }, (_, i) => [102 + 2 * i, 103] as const));
		const [left, right, ...rest] = pc.strokes();
		expect(rest.map((s) => s.id), "premise: S is in two pieces and the short stroke is gone").toEqual(["T"]);
		return { pc, short, left: left!, right: right! };
	}

	it("one drag cut a long stroke and took a short one whole, and the short one came back and was cut in a second pane", async () => {
		const { pc, short, left, right } = await drags();
		await arrives(pc, fileOf([left, right, short, T()]), road);
		setEraserRadiusPx(2);
		pc.secondPane().erase(false, [110, 105]);
		expect(pc.strokes(), "premise: the short stroke is in two pieces too").toHaveLength(5);
		await refused(pc, "undo");
	});

	it("one drag cut a long stroke and took a short one whole: undo, redo, undo, with a new stroke from there or not", async () => {
		const { pc, short, left, right } = await drags();
		for (const came of [[], [NEW()]]) {
			if (came.length) await arrives(pc, fileOf([left, right, T(), ...came]), road);
			expect(pc.pane.undo()).toBe(true);
			await holds(pc, [S(), short, T(), ...came], "undo");
			expect(pc.pane.redo()).toBe(true);
			await holds(pc, [left, right, T(), ...came], "redo");
		}
	});

	it("its pieces erased in a second pane: S comes back, and undo there brings none of them back over it", async () => {
		const { pc, tablet } = await twoDevices(S(), T());
		pc.pane.erase(true, [110, 100]);
		await sync(tablet, pc, road);
		const second = pc.secondPane();
		cutsS(pc, second);
		second.erase(true, [85, 100]);
		second.erase(true, [130, 100]);
		await holds(pc, [T()], "both pieces erased");
		expect(pc.pane.undo()).toBe(true);
		await holds(pc, [S(), T()], "undo");
		await nothing(pc, second.undo, "undo of the second piece's erase");
		setEraserRadiusPx(4);
		pc.pane.erase(false, [95, 100]);
		expect(pc.strokes(), "premise: S is cut at another place").toHaveLength(3);
		await nothing(pc, second.undo, "undo of the first piece's erase");
		await nothing(pc, second.undo, "undo of the first cut");
	});
});

describe.each(ROADS)("the same, the record let go and read again between the steps (%s)", (road) => {
	async function letGo(on: Device) {
		const file = await on.saved();
		expect(on.ink.forgetIfUnchanged(ID, on.ink.generation(ID)!)).toBe(true);
		await on.ink.ensureLoaded(ID);
		expect(written(on.strokes()), "premise: the same page is read again").toEqual((JSON.parse(file) as { strokes: unknown }).strokes);
	}

	it.each([["after its pieces were erased", false], ["after the cut, and after its pieces were erased", true]])("%s: S comes back, and undo in the second pane brings none of them back over it", async (_name, twice) => {
		const { pc, tablet } = await twoDevices(S(), T());
		pc.pane.erase(true, [110, 100]);
		await sync(tablet, pc, road);
		const second = pc.secondPane();
		cutsS(pc, second);
		if (twice) await letGo(pc);
		second.erase(true, [85, 100]);
		second.erase(true, [130, 100]);
		await letGo(pc);
		await holds(pc, [T()], "both pieces erased");
		expect(pc.pane.undo()).toBe(true);
		await holds(pc, [S(), T()], "undo");
		for (const step of ["the second piece's erase", "the first piece's erase", "the cut"]) {
			second.undo();
			await holds(pc, [S(), T()], `undo of ${step} in the second pane`);
		}
	});

	it("after an erase, and a new stroke drawn here since: undo, redo, undo", async () => {
		const { pc, tablet } = await twoDevices(S(), T());
		pc.pane.erase(true, [110, 100]);
		await sync(pc, tablet);
		tablet.pane.draw(NEW());
		await sync(tablet, pc, road);
		await letGo(pc);
		pc.secondPane().draw(NEWER());
		expect(pc.pane.undo()).toBe(true);
		await holds(pc, [S(), T(), NEW(), NEWER()], "undo");
		expect(pc.pane.redo()).toBe(true);
		await holds(pc, [T(), NEW(), NEWER()], "redo");
		expect(pc.pane.undo()).toBe(true);
		await holds(pc, [S(), T(), NEW(), NEWER()], "undo again");
	});
});

describe("ink that is no part of it, or lay beside it as another piece, does not stop a return", () => {
	it("a piece comes back beside its other piece, and goes and comes again", async () => {
		const { pc } = await twoDevices(S(), T());
		const [left, right] = cutsS(pc);
		pc.pane.erase(true, [85, 100]);
		for (const _ of [1, 2]) {
			expect(pc.pane.undo()).toBe(true);
			await holds(pc, [left!, right!, T()], "undo");
			expect(pc.pane.redo()).toBe(true);
			await holds(pc, [right!, T()], "redo");
		}
		expect(pc.pane.undo()).toBe(true);
		expect(pc.pane.undo()).toBe(true);
		await holds(pc, [S(), T()], "the cut undone too");
	});

	it("a piece comes back after a second pane cut the other piece, and that one again", async () => {
		const { pc } = await twoDevices(S(), T());
		const [left] = cutsS(pc), second = pc.secondPane();
		pc.pane.erase(true, [85, 100]);
		setEraserRadiusPx(4);
		second.erase(false, [122, 100]);
		second.erase(false, [132, 100]);
		const rest = pc.strokes();
		expect(rest, "premise: the other piece is in three, and T").toHaveLength(4);
		expect(pc.pane.undo()).toBe(true);
		await holds(pc, [left!, ...rest], "undo");
	});

	it("two pieces of one stroke, each erased in a pane of its own, come back one after the other", async () => {
		const { pc } = await twoDevices(S(), T());
		const [left, right] = cutsS(pc), second = pc.secondPane();
		second.erase(true, [130, 100]);
		pc.pane.erase(true, [85, 100]);
		await holds(pc, [T()], "both erased");
		expect(second.undo()).toBe(true);
		await holds(pc, [right!, T()], "undo in the second pane");
		expect(pc.pane.undo()).toBe(true);
		await holds(pc, [left!, right!, T()], "undo in the first");
	});

	it.each([["", false], [", the file read back between the steps", true]])("two strokes of one millisecond, one drawn in each pane%s", async (_name, reads) => {
		const one = R(), other = { ...KEPT(), createdAt: R().createdAt };
		const { pc } = await twoDevices(T());
		const second = pc.secondPane();
		pc.pane.draw(one);
		second.draw(other);
		const step = async (pane: typeof second, which: "undo" | "redo", ...page: InkStroke[]) => {
			expect(pane[which]()).toBe(true);
			await holds(pc, page, which);
			if (reads) await pc.ink.reloadExternal(ID);
		};
		await step(pc.pane, "undo", T(), other);
		await step(pc.pane, "redo", T(), one, other);
		await step(second, "undo", T(), one);
		await step(pc.pane, "undo", T());
		await step(second, "redo", T(), other);
		await step(pc.pane, "redo", T(), one, other);
		pc.pane.erase(true, [110, 200]);
		await holds(pc, [T(), other], "erased");
		await step(pc.pane, "undo", T(), one, other);
		second.erase(true, [110, 300]);
		pc.pane.erase(true, [110, 200]);
		await holds(pc, [T()], "both erased");
		await step(second, "undo", T(), other);
		await step(pc.pane, "undo", T(), one, other);
	});

	it.each(ROADS)("a piece comes back after undo of a later cut was refused (%s)", async (road) => {
		const { pc, tablet } = await twoDevices(S(), T());
		const [left] = cutsS(pc);
		pc.pane.erase(true, [85, 100]);
		pc.pane.erase(false, [128, 100]);
		await sync(pc, tablet);
		tablet.pane.emit({ type: "move", path: ID, strokeIds: [tablet.strokes()[0]!.id], dx: 0, dy: 300 });
		await sync(tablet, pc, road);
		const before = pc.strokes();
		pc.pane.undo();
		expect(pc.strokes(), "premise: undo of the later cut is refused").toEqual(before);
		expect(pc.pane.undo()).toBe(true);
		await holds(pc, [left!, ...before], "undo");
	});

	it("ink that all has one time, as imported ink has: each step back, forward and back again", async () => {
		const one = (s: InkStroke) => ({ ...s, createdAt: DRAWN });
		const all = [S(), one(T()), one(R()), one(KEPT())];
		const { pc } = await twoDevices(...all);
		pc.pane.erase(true, [110, 150]);
		cutsS(pc);
		pc.pane.erase(true, [85, 100]);
		pc.pane.lassoDelete(190, 310, 2);
		const end = pc.strokes();
		expect(end, "premise: one piece is left").toHaveLength(1);
		for (const _ of [1, 2, 3, 4]) expect(pc.pane.undo()).toBe(true);
		await holds(pc, all, "all four back");
		for (const _ of [1, 2, 3, 4]) expect(pc.pane.redo()).toBe(true);
		await holds(pc, end, "all four again");
		for (const _ of [1, 2, 3, 4]) expect(pc.pane.undo()).toBe(true);
		await holds(pc, all, "all four back again");
	});
});

function P(): InkStroke {
	const points = Array.from({ length: 61 }, (_, i) => ({ x: 80.123456 + i * 0.987654, y: 100 + 0.037123 * (i % 5), pressure: 0.5, t: i * 8 }));
	return { ...line("P", 100), points, bbox: computeBBox(points, 4) };
}
const ofP = (on: Device) => on.strokes().filter((s) => s.createdAt === DRAWN);

function dragsP(on: Device): InkStroke {
	setTipMode("lasso");
	on.pane.contact([[60, 90], [160, 90], [160, 110], [60, 110], [60, 90]]);
	expect(on.pane.controller.selected, "premise: the loop chose P").toEqual(["P"]);
	on.pane.contact([[110, 100], [113.137, 108.411], [121.3719, 131.7283]]);
	const [moved] = ofP(on);
	expect(moved!.points[0]!.x - P().points[0]!.x, "premise: the drag moved P").toBeCloseTo(11.3719, 1);
	return moved!;
}

describe.each(ROADS)("the other device's file came in with this device's ink as it was (%s)", (road) => {
	describe.each([["it wrote a stroke", true], ["it only took a stroke off", false]])("%s", (_name, wrote) => {
		async function trip(pc: Device, tablet: Device, second = false) {
			await sync(pc, tablet);
			if (wrote) tablet.pane.draw(second ? NEWER() : NEW());
			else tablet.pane.erase(true, [110, second ? 300 : 150]);
			await sync(tablet, pc, road);
		}
		const page = (trips: 1 | 2, ...own: InkStroke[]) => wrote
			? [T(), KEPT(), ...own, ...[NEW(), NEWER()].slice(0, trips)] : [...[T(), KEPT()].slice(trips), ...own];
		const step = (on: Device, which: "undo" | "redo") => expect(on.pane[which]()).toBe(true);

		it("a stroke drawn here: undo, redo", async () => {
			const { pc, tablet } = await twoDevices(T(), KEPT());
			pc.pane.draw(P());
			await trip(pc, tablet);
			step(pc, "undo");
			await holds(pc, page(1), "undo");
			step(pc, "redo");
			await holds(pc, page(1, P()), "redo");
		});

		it("a stroke drawn here: two files in a row, undo, redo", async () => {
			const { pc, tablet } = await twoDevices(T(), KEPT());
			pc.pane.draw(P());
			await trip(pc, tablet);
			await trip(pc, tablet, true);
			step(pc, "undo");
			await holds(pc, page(2), "undo");
			step(pc, "redo");
			await holds(pc, page(2, P()), "redo");
		});

		it("a part rubbed out: undo, redo, then both steps back", async () => {
			const { pc, tablet } = await twoDevices(T(), KEPT());
			pc.pane.draw(P());
			pc.pane.erase(false, [111, 103]);
			const pieces = ofP(pc);
			expect(pieces, "premise: P is in two pieces").toHaveLength(2);
			await trip(pc, tablet);
			step(pc, "undo");
			await holds(pc, page(1, P()), "undo");
			step(pc, "redo");
			await holds(pc, page(1, ...pieces), "redo");
			step(pc, "undo");
			step(pc, "undo");
			await holds(pc, page(1), "both steps back");
		});

		it("a part rubbed out: a file before the undo and one before the redo", async () => {
			const { pc, tablet } = await twoDevices(T(), KEPT());
			pc.pane.draw(P());
			pc.pane.erase(false, [111, 103]);
			const pieces = ofP(pc);
			await trip(pc, tablet);
			step(pc, "undo");
			await holds(pc, page(1, P()), "undo");
			await trip(pc, tablet, true);
			step(pc, "redo");
			await holds(pc, page(2, ...pieces), "redo");
		});

		it("a stroke moved with the lasso: undo, redo, then both steps back", async () => {
			const { pc, tablet } = await twoDevices(T(), KEPT());
			pc.pane.draw(P());
			const moved = dragsP(pc);
			await trip(pc, tablet);
			step(pc, "undo");
			await holds(pc, page(1, P()), "undo");
			step(pc, "redo");
			await holds(pc, page(1, moved), "redo");
			step(pc, "undo");
			step(pc, "undo");
			await holds(pc, page(1), "both steps back");
		});

		it("a stroke given another colour: undo, redo, then both steps back", async () => {
			const { pc, tablet } = await twoDevices(T(), KEPT());
			pc.pane.draw(P());
			expect(pc.pane.controller.recolourInk(["P"], "pen", "#cc0000")).toBe(true);
			await trip(pc, tablet);
			step(pc, "undo");
			await holds(pc, page(1, P()), "undo");
			step(pc, "redo");
			await holds(pc, page(1, { ...P(), color: "#cc0000" }), "redo");
			step(pc, "undo");
			step(pc, "undo");
			await holds(pc, page(1), "both steps back");
		});

		it("a stroke erased whole: undo, a second file, redo", async () => {
			const { pc, tablet } = await twoDevices(T(), KEPT());
			pc.pane.draw(P());
			pc.pane.erase(true, [110, 100]);
			await trip(pc, tablet);
			step(pc, "undo");
			await holds(pc, page(1, P()), "undo");
			await trip(pc, tablet, true);
			step(pc, "redo");
			await holds(pc, page(2), "redo");
		});
	});
});

describe.each(ROADS)("the other device changed this very ink (%s)", (road) => {
	const steps: Record<string, (pc: Device) => void> = {
		"rubbed a part of it out": (pc) => {
			pc.pane.erase(false, [111, 103]);
			expect(ofP(pc), "premise: P is in two pieces").toHaveLength(2);
		},
		"moved it": (pc) => void dragsP(pc),
		"gave it another colour": (pc) => void expect(pc.pane.controller.recolourInk(["P"], "pen", "#cc0000")).toBe(true),
	};
	const middle = (s: InkStroke) => { const p = s.points[Math.floor(s.points.length / 2)]!; return [p.x, p.y] as const; };
	const changes: Record<string, (tablet: Device, ink: InkStroke) => void> = {
		"moved": (tablet, ink) => tablet.pane.emit({ type: "move", path: ID, strokeIds: [ink.id], dx: 30, dy: 90 }),
		"cut": (tablet, ink) => tablet.pane.erase(false, middle(ink)),
		"recoloured": (tablet, ink) => void expect(tablet.pane.controller.recolourInk([ink.id], "pen", "#0000cc")).toBe(true),
		"erased": (tablet, ink) => tablet.pane.erase(true, middle(ink)),
	};
	async function changed(pc: Device, tablet: Device, change: string) {
		await sync(pc, tablet);
		const before = written(tablet.strokes());
		changes[change]!(tablet, ofP(tablet)[0]!);
		expect(written(tablet.strokes()), "premise: the other device changed the ink").not.toEqual(before);
		await sync(tablet, pc, road);
	}

	it.each(Object.keys(changes))("drawn here, %s there: undo is refused", async (change) => {
		const { pc, tablet } = await twoDevices(T());
		pc.pane.draw(P());
		await changed(pc, tablet, change);
		await refused(pc, "undo");
	});

	it.each(Object.keys(steps).flatMap((step) => Object.keys(changes).map((change) => [step, change] as const))
		.filter(([step, change]) => !(step === "gave it another colour" && change === "moved")))(
		"this device %s, %s there: undo is refused", async (step, change) => {
			const { pc, tablet } = await twoDevices(P(), T());
			steps[step]!(pc);
			await changed(pc, tablet, change);
			await refused(pc, "undo");
		});

	it("this device gave it another colour, moved there: undo gives the colour back where it lies now", async () => {
		const { pc, tablet } = await twoDevices(P(), T());
		steps["gave it another colour"]!(pc);
		await changed(pc, tablet, "moved");
		const [there] = ofP(pc);
		expect(pc.pane.undo()).toBe(true);
		await holds(pc, [{ ...there!, color: P().color }, T()], "undo");
	});

	it("moved here and put back there: undo of the drawing is refused too", async () => {
		const { pc, tablet } = await twoDevices(T());
		pc.pane.draw(P());
		dragsP(pc);
		await sync(pc, tablet);
		const [far] = ofP(tablet), [first] = JSON.parse(fileOf([P()])).strokes[0].pts as number[];
		tablet.pane.emit({ type: "move", path: ID, strokeIds: ["P"], dx: first! - far!.points[0]!.x, dy: 100 - far!.points[0]!.y });
		await sync(tablet, pc, road);
		pc.pane.undo();
		await refused(pc, "undo");
	});
});

describe("a step kept while Restore put another version of the page back", () => {
	const restore = (on: Device, strokes: InkStroke[]) => {
		expect(on.ink.restoreRevision(ID, { ...emptyPage(ID), surface: "pdf", coordSpace: "page-css@1", pdfPaths: ["Paper.pdf"], strokes })).toBe(true);
		on.ink.save(ID);
	};

	it("a version with a stroke of its own", async () => {
		const { pc } = await twoDevices(S(), T());
		pc.pane.erase(true, [110, 100]);
		restore(pc, [T(), NEW()]);
		expect(pc.pane.undo()).toBe(true);
		await holds(pc, [S(), T(), NEW()], "undo");
	});

	it("a version with the pieces of the erased stroke", async () => {
		const { pc, tablet } = await twoDevices(S(), T());
		pc.pane.erase(true, [110, 100]);
		restore(pc, [...cutsS(tablet), T()]);
		await refused(pc, "undo");
	});
});

describe("undo as before", () => {
	it("a record let go and read again after the erase: the pieces in that file still refuse it", async () => {
		const { pc, tablet } = await twoDevices(S(), T());
		pc.pane.erase(true, [110, 100]);
		await pc.saved();
		const pieces = cutsS(tablet);
		pc.disk.externalWrite(pc.path, await tablet.saved());
		expect(pc.ink.forgetIfUnchanged(ID, pc.ink.generation(ID)!)).toBe(true);
		await pc.ink.ensureLoaded(ID);
		await refused(pc, "undo");
		await holds(pc, [...pieces, T()], "the pieces alone");
	});

	it("pieces that lie on another page do not refuse it", async () => {
		const { pc, tablet } = await twoDevices(S(), T());
		pc.pane.erase(true, [110, 100]);
		const pieces = cutsS(tablet), there = pieces.map((s) => ({ ...s, page: 2 }));
		tablet.pane.emit({ type: "remove", path: ID, strokes: pieces, indices: [0, 1] });
		tablet.pane.draw(...there);
		await sync(tablet, pc);
		expect(pc.pane.undo()).toBe(true);
		await holds(pc, [S(), T(), ...there], "undo");
	});

	it.each([["with its time", DRAWN], ["with no time", undefined]])("its own file read back, the erased stroke %s", async (_name, createdAt) => {
		const file = JSON.parse(fileOf([S(), T()])) as { strokes: { createdAt?: unknown }[] };
		file.strokes[0]!.createdAt = createdAt;
		const pc = await device(JSON.stringify(file));
		const before = pc.strokes();
		pc.pane.erase(true, [110, 100]);
		await pc.saved();
		await pc.ink.reloadExternal(ID);
		expect(pc.pane.undo()).toBe(true);
		await holds(pc, before, "undo");
		expect(pc.pane.redo()).toBe(true);
		await pc.saved();
		await pc.ink.reloadExternal(ID);
		expect(pc.pane.undo()).toBe(true);
		await holds(pc, before, "undo again");
	});

	it("a stroke drawn in a second pane here, and that file read back", async () => {
		const { pc } = await twoDevices(S(), T());
		const second = pc.secondPane();
		pc.pane.erase(true, [110, 100]);
		second.draw({ ...NEW(), createdAt: DRAWN });
		await pc.saved();
		await pc.ink.reloadExternal(ID);
		expect(pc.pane.undo()).toBe(true);
		await holds(pc, [S(), T(), { ...NEW(), createdAt: DRAWN }], "undo");
	});

	it("an older file put the erased stroke back and the next one took it off again", async () => {
		const { pc } = await twoDevices(S(), T());
		pc.pane.erase(true, [110, 100]);
		await arrives(pc, fileOf([S(), T()]));
		await arrives(pc, fileOf([T()]));
		expect(pc.pane.undo()).toBe(true);
		await holds(pc, [S(), T()], "undo");
	});

	it("a stroke that came before the erase", async () => {
		const { pc, tablet } = await twoDevices(S(), T());
		tablet.pane.draw({ ...NEW(), createdAt: DRAWN });
		await sync(tablet, pc);
		pc.pane.erase(true, [110, 100]);
		expect(pc.pane.undo()).toBe(true);
		await holds(pc, [S(), T(), { ...NEW(), createdAt: DRAWN }], "undo");
	});
});

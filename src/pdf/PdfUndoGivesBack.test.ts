import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import type { InkOp } from "../inline/InkHistory";
import { getEraserRadiusPx, setEraserRadiusPx, setEraserWholeStrokes } from "../inline/InkOverlay";
import { resetTipModeForTest, setTipMode } from "../inline/TipMode";
import type { PenSample } from "../input/PointerRouter";
import { emptyPage, serializePage, type PdfLinkData } from "../model/PageData";
import { FakeAdapter } from "../persistence/FakeAdapter";
import { PageStore } from "../persistence/PageStore";

const probe = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("./PdfViewerProbe", () => ({ probeViewer: () => probe.current, viewerCanvasOf: () => null, wholePageCanvasOf: () => null }));
import { PdfInkController } from "./PdfInkController";
import { applyOp, HISTORY_LIMIT, PdfInkHistory } from "./PdfInkHistory";
import { PdfInkStore } from "./PdfInkStore";
import { highlightStrokes } from "./PdfTextLines";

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
const LOW = () => line("low", 60, 100);
const S = () => line("S", 100);
const T = () => line("T", 150, 1000);
const R = () => line("R", 200, 2000);
const KEPT = () => line("kept", 300, 3000);
const NEW = () => line("new", 250, 60_000);

const link = (id: string, ...strokeIds: string[]): PdfLinkData => ({ id, page: 1, strokeIds, target: { path: `${id}.md` } });
const fileOf = (strokes: readonly InkStroke[], links: readonly PdfLinkData[] = []) => serializePage({
	...emptyPage(ID), surface: "pdf", coordSpace: "page-css@1", pdfPaths: ["Paper.pdf"], strokes: [...strokes],
	...(links.length ? { pdfLinks: [...links] } : {}),
});
type Written = { strokes: { id: string }[]; pdfLinks?: PdfLinkData[] };
const written = (strokes: readonly InkStroke[]) => (JSON.parse(fileOf(strokes)) as Written).strokes;
const names = (strokes: readonly { id: string }[]) => strokes.map((s) => s.id);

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
	const shown: (() => InkStroke[])[] = [];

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
			penDown(s: PenSample): void; penRaw(s: PenSample[]): void; penUp(): void; strokes(page: number): InkStroke[];
			emit(op: InkOp): boolean; historyStep(redo: boolean): boolean;
		};
		shown.push(() => [...pen.strokes(1), ...pen.strokes(2)]);
		const at = (x: number, y: number): PenSample => ({ x: x * SCALE, y: y * SCALE, pressure: 0.5, timestamp: 0, tiltX: 0, tiltY: 0 });
		const contact = (points: readonly (readonly [number, number])[]) => {
			pen.penDown(at(...points[0]!));
			for (const p of points.slice(1)) pen.penRaw([at(...p)]);
			pen.penUp();
		};
		return {
			controller,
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
			close: () => controller.history.clear(),
		};
	}
	const saved = async () => {
		await vi.runAllTimersAsync();
		await pages.flush();
		return disk.files.get(path)!;
	};
	return { disk, path, ink, pane: pane(), secondPane: pane, shown, saved, strokes: () => [...ink.strokes(ID)] };
}
type Device = Awaited<ReturnType<typeof device>>;
type Pane = Device["pane"];

async function twoDevices(strokes: readonly InkStroke[], links: readonly PdfLinkData[] = []) {
	const file = fileOf(strokes, links);
	return { pc: await device(file), tablet: await device(file) };
}

type Road = "adopt" | "reload";
const ROADS: Road[] = ["adopt", "reload"];

async function arrives(to: Device, file: string, road: Road = "adopt") {
	await to.saved();
	to.disk.externalWrite(to.path, file);
	if (road === "adopt") expect((await to.ink.adoptExternal(ID, () => true)).outcome).toBe("adopted");
	else await to.ink.reloadExternal(ID);
	expect(names(to.strokes()), "premise: the device shows the file that came").toEqual(names((JSON.parse(file) as Written).strokes));
}
const sync = async (from: Device, to: Device, road?: Road) => arrives(to, await from.saved(), road);

async function holds(on: Device, expected: readonly InkStroke[], when: string) {
	const file = await on.saved();
	expect(names(on.strokes()), `${when}: on screen`).toEqual(names(expected));
	expect(written(on.strokes()), `${when}: on screen, as they were`).toEqual(written(expected));
	for (const pane of on.shown) expect(written(pane()), `${when}: in each pane`).toEqual(written(expected));
	expect((JSON.parse(file) as Written).strokes, `${when}: in the file`).toEqual(written(expected));
	expect(written((await device(file)).strokes()), `${when}: after a reopen`).toEqual(written(expected));
}

async function nothing(on: Device, step: () => boolean, when: string) {
	const before = on.strokes(), file = await on.saved();
	step();
	await holds(on, before, when);
	expect(await on.saved(), `${when}: nothing is written`).toBe(file);
}

async function letGo(on: Device) {
	await on.saved();
	expect(on.ink.forgetIfUnchanged(ID, on.ink.generation(ID)!)).toBe(true);
	await on.ink.ensureLoaded(ID);
}

function cuts(on: Device, y: number, pane: Pane = on.pane): InkStroke[] {
	pane.erase(false, [110, y]);
	const pieces = on.strokes().filter((s) => s.points[0]!.y === y);
	expect(pieces, "premise: two pieces").toHaveLength(2);
	return pieces;
}

const WAYS: [string, (pane: Pane) => void][] = [
	["the lasso and Delete", (pane) => pane.lassoDelete(90, 160, 2)],
	["one eraser contact", (pane) => pane.erase(true, [110, 100], [110, 150])],
];

describe.each(ROADS)("two strokes deleted in one step, one of them on the page in the other device's file (%s)", (road) => {
	describe.each(WAYS)("%s", (_way, takeBoth) => {
		async function halfBack(cut: boolean) {
			const { pc, tablet } = await twoDevices([LOW(), S(), T(), KEPT()]);
			takeBoth(pc.pane);
			await holds(pc, [LOW(), KEPT()], "deleted");
			tablet.pane.erase(true, [110, 150]);
			const there = cut ? cuts(tablet, 100) : [S()];
			await sync(tablet, pc, road);
			await holds(pc, [LOW(), ...there, KEPT()], "the file came");
			const both = cut ? [T(), ...there] : [...there, T()];
			return { pc, tablet, there, both };
		}

		it.each([["whole", false], ["in two pieces", true]])("the one on the page %s: undo brings the other back, redo takes just that off, undo brings it back", async (_name, cut) => {
			const { pc, there, both } = await halfBack(cut);
			for (const round of ["first", "second", "third"]) {
				expect(pc.pane.undo()).toBe(true);
				expect(pc.pane.steps(), "the step can be done again").toEqual({ done: 0, undone: 1 });
				await holds(pc, [LOW(), ...both, KEPT()], `${round} undo`);
				expect(pc.pane.redo()).toBe(true);
				await holds(pc, [LOW(), ...there, KEPT()], `${round} redo`);
			}
		});

		it.each([["whole", false], ["in two pieces", true]])("the one on the page %s, the record let go and read again before each step", async (_name, cut) => {
			const { pc, there, both } = await halfBack(cut);
			for (const round of ["first", "second"]) {
				await letGo(pc);
				expect(pc.pane.undo()).toBe(true);
				await holds(pc, [LOW(), ...both, KEPT()], `${round} undo`);
				await letGo(pc);
				expect(pc.pane.redo()).toBe(true);
				await holds(pc, [LOW(), ...there, KEPT()], `${round} redo`);
			}
		});

		const LATER: [string, "as it was" | "whole" | "gone", boolean][] = [
			["the one that was there", "as it was", false], ["the one that came back", "gone", true], ["both", "as it was", true],
			["the first one whole", "whole", false], ["the first one whole and the other", "whole", true], ["neither", "gone", false],
		];
		describe.each([["whole", false], ["in two pieces", true]])("the one on the page %s", (_state, cut) => {
			it.each(LATER)("a later file has %s: no step after it brings any ink twice", async (_name, first, other) => {
				const { pc, there, both } = await halfBack(cut);
				pc.secondPane();
				expect(pc.pane.undo()).toBe(true);
				await holds(pc, [LOW(), ...both, KEPT()], "undo");
				const own = first === "gone" ? [] : first === "whole" ? [S()] : there;
				const page = !other ? own : own === there ? both : [...own, T()];
				await arrives(pc, fileOf([LOW(), ...page, KEPT()]), road);
				await holds(pc, [LOW(), ...page, KEPT()], "the later file");
				pc.pane.redo();
				await holds(pc, [LOW(), ...own, KEPT()], "redo");
				pc.pane.undo();
				await holds(pc, [LOW(), ...page, KEPT()], "undo again");
			});
		});

		it("nothing of it may come back: the step is spent and nothing is written", async () => {
			const { pc, tablet } = await twoDevices([S(), T(), KEPT()]);
			takeBoth(pc.pane);
			const pieces = cuts(tablet, 100);
			await sync(tablet, pc, road);
			await nothing(pc, pc.pane.undo, "undo");
			expect(pc.pane.steps(), "the step is spent").toEqual({ done: 0, undone: 0 });
			await holds(pc, [...pieces, T(), KEPT()], "the other device's page");
		});
	});
});

describe.each(ROADS)("three strokes deleted in one step, one of them on the page in the other device's file (%s)", (road) => {
	const three: [string, number, number[]][] = [["first", 0, [150, 200]], ["middle", 1, [100, 200]], ["last", 2, [100, 150]]];
	describe.each(three)("the %s stands", (_name, at, others) => {
		it.each([["whole", false], ["in two pieces", true]])("%s: the other two come back at their depth, go, and come back", async (_state, cut) => {
			const all = [S(), T(), R()], between = [line("a", 120, 4000), line("b", 175, 5000)];
			const { pc, tablet } = await twoDevices([LOW(), S(), between[0]!, T(), between[1]!, R(), KEPT()]);
			pc.pane.erase(true, [110, 100], [110, 150], [110, 200]);
			await holds(pc, [LOW(), ...between, KEPT()], "deleted");
			tablet.pane.erase(true, ...others.map((y) => [110, y] as const));
			const there = cut ? cuts(tablet, 100 + 50 * at) : [all[at]!];
			tablet.pane.draw(NEW());
			await sync(tablet, pc, road);
			const page = (back: boolean) => {
				const own = all.map((s, i) => (i === at ? there : back ? [s] : []));
				return [LOW(), ...own[0]!, between[0]!, ...own[1]!, between[1]!, ...own[2]!, KEPT(), NEW()];
			};
			await holds(pc, page(false), "the file came");
			for (const round of ["first", "second"]) {
				expect(pc.pane.undo()).toBe(true);
				await holds(pc, page(true), `${round} undo`);
				expect(pc.pane.redo()).toBe(true);
				await holds(pc, page(false), `${round} redo`);
			}
		});
	});
});

describe.each(ROADS)("the same with a second pane on the PDF (%s)", (road) => {
	async function sBack(together = true) {
		const { pc, tablet } = await twoDevices([S(), T(), KEPT()]);
		const second = pc.secondPane();
		if (together) pc.pane.lassoDelete(90, 160, 2);
		else for (const y of [100, 150]) pc.pane.erase(true, [110, y]);
		tablet.pane.erase(true, [110, 150]);
		await sync(tablet, pc, road);
		return { pc, second };
	}

	it("the one that came back is taken off in the second pane: each pane's undo brings its own back, once", async () => {
		const { pc, second } = await sBack();
		expect(pc.pane.undo()).toBe(true);
		second.erase(true, [110, 150]);
		await holds(pc, [S(), KEPT()], "T erased in the second pane");
		await nothing(pc, pc.pane.redo, "redo in the first: T is not there to take");
		expect(second.undo()).toBe(true);
		await holds(pc, [S(), T(), KEPT()], "undo in the second");
		expect(second.redo()).toBe(true);
		await holds(pc, [S(), KEPT()], "redo in the second");
	});

	it.each([["one step", true], ["two steps, the same", false]])("the one that stands is taken off in the second pane after the undo, and comes back there alone: deleted in %s", async (_name, together) => {
		const { pc, second } = await sBack(together);
		expect(pc.pane.undo()).toBe(true);
		second.erase(true, [110, 100]);
		await holds(pc, [T(), KEPT()], "S erased in the second pane");
		expect(pc.pane.redo()).toBe(true);
		await holds(pc, [KEPT()], "redo in the first");
		expect(second.undo()).toBe(true);
		await holds(pc, [S(), KEPT()], "undo in the second");
		expect(pc.pane.undo()).toBe(true);
		await holds(pc, [T(), S(), KEPT()], "undo in the first: T goes where the redo found it");
	});

	it("the one that stands is taken off in the second pane before the undo: both come back, and none twice", async () => {
		const { pc, second } = await sBack();
		second.erase(true, [110, 100]);
		expect(pc.pane.undo()).toBe(true);
		await holds(pc, [S(), T(), KEPT()], "undo in the first");
		await nothing(pc, second.undo, "undo in the second");
	});

	it("the one that stands is cut in the second pane: the other comes back, and the cut can be undone after it", async () => {
		const { pc, second } = await sBack();
		const pieces = cuts(pc, 100, second);
		expect(pc.pane.undo()).toBe(true);
		await holds(pc, [...pieces, T(), KEPT()], "undo in the first");
		expect(second.undo()).toBe(true);
		await holds(pc, [S(), T(), KEPT()], "undo of the cut");
		expect(pc.pane.redo()).toBe(true);
		await holds(pc, [S(), KEPT()], "redo in the first");
		expect(second.redo()).toBe(true);
		await holds(pc, [...pieces, KEPT()], "redo of the cut");
		expect(pc.pane.undo()).toBe(true);
		await holds(pc, [...pieces, T(), KEPT()], "undo in the first again");
	});

	it.each([["moved", false], ["given another colour", true]])("the one that stands is %s in the second pane: the other comes back, and that one stays as it is now", async (_name, colour) => {
		const { pc, second } = await sBack();
		if (colour) expect(second.controller.recolourInk(["S"], "pen", "#cc0000")).toBe(true);
		else second.emit({ type: "move", path: ID, strokeIds: ["S"], dx: 20, dy: 300 });
		const [now] = pc.strokes();
		expect(written([now!]), "premise: S is changed").not.toEqual(written([S()]));
		for (const round of ["first", "second"]) {
			expect(pc.pane.undo()).toBe(true);
			await holds(pc, [now!, T(), KEPT()], `${round} undo in the first`);
			expect(pc.pane.redo()).toBe(true);
			await holds(pc, [now!, KEPT()], `${round} redo in the first`);
		}
		expect(second.undo()).toBe(true);
		await holds(pc, [S(), KEPT()], "undo in the second");
		expect(pc.pane.undo()).toBe(true);
		await holds(pc, [S(), T(), KEPT()], "undo in the first");
	});

	it("the one that came back is cut in the second pane, and a piece erased: redo and undo in the first do nothing", async () => {
		const { pc, second } = await sBack();
		expect(pc.pane.undo()).toBe(true);
		const [, right] = cuts(pc, 150, second);
		second.erase(true, [85, 150]);
		await nothing(pc, pc.pane.redo, "redo");
		await nothing(pc, pc.pane.undo, "undo");
		await holds(pc, [S(), right!, KEPT()], "one piece");
	});
});

describe.each(ROADS)("two strokes of one time (%s)", (road) => {
	const twin = () => ({ ...T(), createdAt: DRAWN });
	async function twins(change: (tablet: Device) => void = () => {}) {
		const { pc, tablet } = await twoDevices([S(), twin(), KEPT()]);
		pc.secondPane();
		pc.pane.lassoDelete(90, 160, 2);
		tablet.pane.erase(true, [110, 150]);
		change(tablet);
		await sync(tablet, pc, road);
		return pc;
	}
	async function halves(change: (tablet: Device) => void = () => {}) {
		const { pc, tablet } = await twoDevices([S(), KEPT()]);
		const [left, right] = cuts(pc, 100);
		pc.secondPane();
		await sync(pc, tablet);
		pc.pane.lassoDelete(90, 110, 2);
		tablet.pane.erase(true, [130, 100]);
		change(tablet);
		await sync(tablet, pc, road);
		return { pc, left: left!, right: right! };
	}
	async function goes(pc: Device, back: InkStroke[], without: InkStroke[]) {
		for (const round of ["first", "second"]) {
			expect(pc.pane.undo()).toBe(true);
			await holds(pc, back, `${round} undo`);
			expect(pc.pane.redo()).toBe(true);
			await holds(pc, without, `${round} redo`);
		}
	}

	it("as imported ink has, one of them whole on the page: the other comes back", async () => {
		await goes(await twins(), [S(), twin(), KEPT()], [S(), KEPT()]);
	});

	it("two pieces of one stroke cut here, one of them whole on the page: the other comes back beside it", async () => {
		const { pc, left, right } = await halves();
		await goes(pc, [left, right, KEPT()], [left, KEPT()]);
	});

	it("two pieces of one stroke cut here, one of them on the page and cut again here in a second pane: the other comes back", async () => {
		const { pc, right } = await halves();
		setEraserRadiusPx(4);
		pc.secondPane().erase(false, [92, 100]);
		const page = pc.strokes();
		expect(page, "premise: two pieces of the left piece and the kept stroke").toHaveLength(3);
		await goes(pc, [page[0]!, page[1]!, right, KEPT()], page);
	});

	it("as imported ink has, one of them on the page in pieces from there: undo does nothing", async () => {
		const pc = await twins((tablet) => void cuts(tablet, 100));
		await nothing(pc, pc.pane.undo, "undo");
		expect(pc.pane.steps(), "the step is spent").toEqual({ done: 0, undone: 0 });
	});

	it("two pieces of one stroke cut here, one of them on the page in pieces from there: undo does nothing", async () => {
		const { pc } = await halves((tablet) => {
			setEraserRadiusPx(4);
			tablet.pane.erase(false, [92, 100]);
			expect(tablet.strokes(), "premise: two pieces of the left piece and the kept stroke").toHaveLength(3);
		});
		await nothing(pc, pc.pane.undo, "undo");
	});

	it.each([["imported ink", true], ["two pieces of one stroke cut here", false]])("%s, one of them whole on the page beside a stroke of that time that never stood here: undo does nothing", async (_name, imported) => {
		const draw = (tablet: Device) => tablet.pane.draw({ ...NEW(), createdAt: DRAWN });
		const pc = imported ? await twins(draw) : (await halves(draw)).pc;
		await nothing(pc, pc.pane.undo, "undo");
		expect(pc.pane.steps(), "the step is spent, and the cut before it is still there").toEqual({ done: imported ? 0 : 1, undone: 0 });
	});

	it("as imported ink has, on two pages, the one on the first page there in pieces: the one on the second page comes back", async () => {
		const other = { ...twin(), page: 2 };
		const { pc, tablet } = await twoDevices([S(), other, KEPT()]);
		pc.secondPane();
		pc.pane.emit({ type: "remove", path: ID, strokes: pc.strokes().slice(0, 2), indices: [0, 1] });
		tablet.pane.emit({ type: "remove", path: ID, strokes: tablet.strokes().slice(1, 2), indices: [1] });
		const pieces = cuts(tablet, 100);
		await sync(tablet, pc, road);
		await holds(pc, [...pieces, KEPT()], "the file came");
		for (const round of ["first", "second"]) {
			expect(pc.pane.undo()).toBe(true);
			expect([...names(pc.strokes())].sort(), `${round} undo`).toEqual([...names([...pieces, other, KEPT()])].sort());
			expect(pc.pane.redo()).toBe(true);
			await holds(pc, [...pieces, KEPT()], `${round} redo`);
		}
	});

	it("both away: undo brings both, as before", async () => {
		const { pc } = await twoDevices([S(), twin(), KEPT()]);
		const before = pc.strokes();
		pc.pane.lassoDelete(90, 160, 2);
		await arrives(pc, fileOf([KEPT(), NEW()]), road);
		expect(pc.pane.undo()).toBe(true);
		await holds(pc, [...before, NEW()], "undo");
	});
});

describe.each(ROADS)("a highlight over three lines of text, one stroke for each line and all of one time (%s)", (road) => {
	const ways: [string, (pane: Pane) => void][] = [
		["the lasso and Delete", (pane) => pane.lassoDelete(85, 155, 3)],
		["one eraser drag", (pane) => pane.erase(true, [110, 100], [110, 120], [110, 140])],
	];
	describe.each(ways)("taken off with %s", (_way, takeAll) => {
		async function firstLineBack(cut: boolean) {
			const lines = highlightStrokes([100, 120, 140].map((y) => ({ page: 1, left: 80, top: y - 5, right: 140, bottom: y + 5 })), "#ffd54f", DRAWN);
			const { pc, tablet } = await twoDevices([...lines, KEPT()]);
			pc.secondPane();
			takeAll(pc.pane);
			await holds(pc, [KEPT()], "deleted");
			tablet.pane.erase(true, [110, 120], [110, 140]);
			if (cut) cuts(tablet, 100);
			await sync(tablet, pc, road);
			return { pc, lines };
		}

		it("the first line whole in the other device's file: undo brings the other two back, redo takes them off, undo brings them back", async () => {
			const { pc, lines } = await firstLineBack(false);
			await holds(pc, [lines[0]!, KEPT()], "the file came");
			for (const round of ["first", "second"]) {
				expect(pc.pane.undo()).toBe(true);
				await holds(pc, [...lines, KEPT()], `${round} undo`);
				expect(pc.pane.redo()).toBe(true);
				await holds(pc, [lines[0]!, KEPT()], `${round} redo`);
			}
		});

		it("the first line in pieces in the other device's file: undo does nothing for all three, as before, for their time tells no line from another", async () => {
			const { pc } = await firstLineBack(true);
			expect(pc.strokes(), "premise: two pieces and the kept stroke").toHaveLength(3);
			await nothing(pc, pc.pane.undo, "undo");
			expect(pc.pane.steps(), "the step is spent").toEqual({ done: 0, undone: 0 });
		});
	});
});

describe.each(ROADS)("two strokes that came in one step, undone, one of them on the page in the other device's file (%s)", (road) => {
	it.each([["whole", false], ["in two pieces", true]])("%s: redo brings the other, undo takes just that off, redo brings it again", async (_name, cut) => {
		const { pc, tablet } = await twoDevices([KEPT()]);
		pc.pane.draw(S(), T());
		await sync(pc, tablet);
		expect(pc.pane.undo()).toBe(true);
		tablet.pane.erase(true, [110, 150]);
		const there = cut ? cuts(tablet, 100) : [S()];
		await sync(tablet, pc, road);
		await holds(pc, [KEPT(), ...there], "the file came");
		for (const round of ["first", "second"]) {
			expect(pc.pane.redo()).toBe(true);
			expect([...names(pc.strokes())].sort(), `${round} redo`).toEqual([...names([KEPT(), ...there, T()])].sort());
			expect(pc.pane.undo()).toBe(true);
			await holds(pc, [KEPT(), ...there], `${round} undo`);
		}
	});
});

describe.each(ROADS)("what a step that cut a stroke puts back stays whole (%s)", (road) => {
	it("one drag cut a long stroke and took a short one, and the short one is on the page in a file: undo does nothing", async () => {
		const points = Array.from({ length: 11 }, (_, i) => ({ x: 105 + i, y: 105, pressure: 0.5, t: i * 8 }));
		const short: InkStroke = { ...line("short", 105, 500), points, bbox: computeBBox(points, 4) };
		const { pc } = await twoDevices([S(), short, T()]);
		pc.pane.erase(false, ...Array.from({ length: 9 }, (_, i) => [102 + 2 * i, 103] as const));
		const [left, right, ...rest] = pc.strokes();
		expect(names(rest), "premise: S is in two pieces and the short stroke is gone").toEqual(["T"]);
		await arrives(pc, fileOf([left!, right!, short, T()]), road);
		await nothing(pc, pc.pane.undo, "undo");
		expect(pc.pane.steps(), "the step is spent").toEqual({ done: 0, undone: 0 });
	});

	it("a file has the stroke beside the pieces it was cut into here: undo of the cut puts no second one there", async () => {
		const { pc } = await twoDevices([S(), T()]);
		const pieces = cuts(pc, 100);
		await arrives(pc, fileOf([S(), ...pieces, T()]), road);
		await nothing(pc, pc.pane.undo, "undo");
		expect(pc.pane.steps(), "the step is spent").toEqual({ done: 0, undone: 0 });
	});
});

describe("the places of a step that goes on with some of its strokes", () => {
	const all = [S(), T(), R()], at = [0, 2, 4], back = [all[1]!, all[2]!];
	const steps: [string, InkOp][] = [
		["strokes deleted", { type: "remove", path: ID, strokes: all, indices: at }],
		["strokes erased whole", { type: "replace", path: ID, removed: all, removedAt: at, inserted: [], insertedAt: [] }],
	];
	it.each(steps)("%s", (_name, step) => {
		const ring = new PdfInkHistory();
		ring.record(step);
		const page = applyOp([LOW(), KEPT()], ring.take(false, () => back)!);
		expect(names(page)).toEqual(["low", "kept", "T", "R"]);
		expect(ring.take(true)).toMatchObject(step.type === "remove" ? { strokes: back, indices: [2, 4] } : { removed: back, removedAt: [2, 4] });
	});
});

describe.each(ROADS)("what hangs on the ink of such a step, against two steps of one stroke each (%s)", (road) => {
	type Scene = { links?: PdfLinkData[]; cut?: boolean; newer?: boolean; after?: (pc: Device) => void | Promise<void> };
	async function day(together: boolean, { links = [], cut = false, newer = false, after }: Scene) {
		const extra = JSON.parse(fileOf([LOW(), S(), T(), KEPT()], links)) as Written;
		if (newer) for (const s of extra.strokes) Object.assign(s, { later: `of ${s.id}` });
		const file = JSON.stringify(extra), pc = await device(file), tablet = await device(file);
		if (together) pc.pane.lassoDelete(90, 160, 2);
		else for (const y of [150, 100]) pc.pane.erase(true, [110, y]);
		tablet.pane.erase(true, [110, 150]);
		if (cut) cuts(tablet, 100);
		await sync(tablet, pc, road);
		if (!together) {
			const page = names(pc.strokes());
			expect(pc.pane.undo(), "undo of S alone").toBe(true);
			expect(names(pc.strokes()), "undo of S alone does nothing").toEqual(page);
		}
		const seen: unknown[] = [];
		const look = async (when: string) => {
			const raw = JSON.parse(await pc.saved()) as Written;
			seen.push([when, raw.strokes.map((s) => ({ ...s, id: s.id.length > 4 ? "piece" : s.id })), pieceless(pc.ink.links(ID)), pieceless(raw.pdfLinks ?? [])]);
		};
		await look("the file came");
		for (const step of ["undo", "redo", "undo"] as const) {
			const did = pc.pane[step]();
			if (newer) seen.push(did);
			else {
				expect(did, step).toBe(true);
				expect(names(pc.strokes()).includes("T"), `${step}: T`).toBe(step === "undo");
			}
			await look(step);
		}
		await after?.(pc);
		await look("after");
		return seen;
	}
	const pieceless = (links: readonly PdfLinkData[]) => links.map((l) => ({ ...l, strokeIds: l.strokeIds.map((s) => (s.length > 4 ? "piece" : s)) }));
	const same = async (scene: Scene) => {
		const one = await day(true, scene);
		expect(one).toEqual(await day(false, scene));
		return one;
	};

	const FILES: [string, (own: InkStroke[]) => InkStroke[]][] = [
		["S on top", (own) => [LOW(), KEPT(), ...own]],
		["S at the bottom", (own) => [...own, LOW(), KEPT()]],
		["all turned round", (own) => [KEPT(), ...own, LOW()]],
		["new ink over and under S", (own) => [LOW(), NEW(), ...own, line("newer", 350, 90_000), KEPT()]],
	];
	it.each(FILES.flatMap(([name, order]) => [[name, "whole", order, false], [name, "in pieces", order, true]] as const))("the depth of the one that comes back, %s, S %s", async (_name, _state, order, cut) => {
		const orders: string[][] = [];
		for (const together of [true, false]) {
			const { pc, tablet } = await twoDevices([LOW(), S(), T(), KEPT()]);
			if (together) pc.pane.lassoDelete(90, 160, 2);
			else for (const y of [150, 100]) pc.pane.erase(true, [110, y]);
			await arrives(pc, fileOf(order(cut ? cuts(tablet, 100) : [S()])), road);
			if (!together) await nothing(pc, pc.pane.undo, "undo of S alone");
			const seen: string[] = [];
			for (const step of ["undo", "redo", "undo"] as const) {
				expect(pc.pane[step](), step).toBe(true);
				seen.push(pc.strokes().map((s) => (s.id.length > 5 ? "piece" : s.id)).join(" "));
			}
			expect(seen[0]).toContain("T");
			expect(seen[2], "the same place twice").toBe(seen[0]);
			orders.push(seen);
		}
		expect(orders[0]).toEqual(orders[1]);
	});
	const LINKS: [string, PdfLinkData[]][] = [
		["on the one that comes back", [link("t", "T")]],
		["on the one that does not", [link("s", "S")]],
		["on both", [link("both", "S", "T")]],
		["on each its own", [link("s", "S"), link("t", "T")]],
	];
	const CASES = LINKS.flatMap(([name, links]) => [[name, "whole", links, false], [name, "in pieces", links, true]] as const);
	it.each(CASES)("a link %s, the other on the page %s", async (_name, _state, links, cut) => {
		const seen = await same({ links: [...links], cut });
		expect(JSON.stringify(seen.at(-1)), "every link is still there").toContain(links.at(-1)!.target.path);
	});

	it.each(CASES)("a link %s, the other on the page %s: the pane closes after the undo, and after the redo", async (_name, _state, links, cut) => {
		await same({ links: [...links], cut, after: (pc) => pc.pane.close() });
		await same({ links: [...links], cut, after: (pc) => {
			expect(pc.pane.redo()).toBe(true);
			pc.pane.close();
		} });
	});

	it("the strokes have a field of a newer version", async () => {
		const seen = await same({ newer: true });
		expect(JSON.stringify(seen[0]), "premise: the field is in the file").toContain("of S");
		expect(JSON.stringify(seen.at(-1)), "T came back and stayed").toContain('"T"');
	});

	it("the link of the one that came back goes when it is erased in a second pane and that pane closes", async () => {
		const seen = await same({ links: [link("t", "T")], after: (pc) => {
			const second = pc.secondPane();
			second.erase(true, [110, 150]);
			second.close();
		} });
		expect(JSON.stringify(seen.at(-1)), "no step can bring T back, so its link is gone").not.toContain("t.md");
	});

	it("the link of the one taken off again goes when a hundred newer steps push the step out", async () => {
		const seen = await same({ links: [link("t", "T")], after: (pc) => {
			expect(pc.pane.redo()).toBe(true);
			for (let i = 0; i < HISTORY_LIMIT; i++) pc.pane.draw(line(`n${i}`, 400, 10_000 + i));
		} });
		expect(JSON.stringify(seen.at(-1)), "no step can bring T back, so its link is gone").not.toContain("t.md");
	});
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { emptyPage, parsePage, readLineAnchor, serializePage, type PageData } from "../model/PageData";
import { Book, cutOne, inkOf, like, LINE, NEW, otherDevice, REACH, ROADS, startDevices, startOn, stopDevices, TOP, x0, x1, yAt, type Road } from "./cutTwiceRig.test.util";
import { isOpaqueAttachment, type AttachmentData } from "./InkAttachments";
import { inlineInk } from "./InkOverlay";
import { cutReadFor } from "./InlineInkStoreCommit";
import { shapeOf, type StrokeShape } from "./LassoTransform";

beforeEach(() => {
	vi.useFakeTimers();
	startDevices();
});
afterEach(stopDevices);

type Here = Awaited<ReturnType<typeof startOn>>;
type There = Awaited<ReturnType<typeof otherDevice>>;
const at = (list: readonly InkStroke[], x: number): InkStroke => list.find((s) => s.createdAt === LINE && x0(s) < x && x1(s) > x)!;
const span = (s: InkStroke): string => `${x0(s).toFixed(0)}-${x1(s).toFixed(0)}`;
const shown = (list: readonly InkStroke[]): string[] => list.map((s) => `${s.id} ${span(s)}`);
const lineOf = (s: InkStroke, line = 3): NonNullable<InkStroke["lineAnchor"]> => ({ line, top: line * 24, y: s.bbox.y, key: 70 + line, width: 700, fontPx: 16, above: 5 });

async function lineHere(road: Road, onLine: boolean) {
	const main = inkOf("flat", "line", LINE), book = new Book();
	if (onLine) main.lineAnchor = lineOf(main);
	book.add(main);
	return { d: await startOn(road, [main]), book };
}
async function cut(d: Here, book: Book, x: number): Promise<void> {
	book.ring(x, REACH);
	d.erase(x, yAt(at(d.strokes(), x), x));
	await d.land();
}
async function cutThere(d: Here, book: Book): Promise<There & { piece: InkStroke }> {
	const there = await otherDevice(d.id, d.bytes()), piece = at(d.strokes(), 201);
	book.ring(201, 9.5);
	expect((await there.cut(piece.id, 201)).length, "premise: in two").toBe(2);
	await d.meet(there.bytes());
	return Object.assign(there, { piece });
}
function expectOnce(d: Here, book: Book, there: There): void {
	for (const [where, list] of [["screen", d.strokes()], ["file", d.saved()]] as const) {
		expect.soft(shown(list), `the strokes on the ${where}`).toEqual(shown(there.strokes()));
		expect.soft(book.check(list), `ink on the ${where}`).toEqual({ lost: [], twice: [] });
	}
}

const ONCE = "the halves the other device cut are shown, once";
const TWICE = "the piece and the halves the other device cut both stand, TWICE, nothing is gone";
function expectTwice(d: Here, book: Book, there: There & { piece: InkStroke }): void {
	for (const [where, list] of [["screen", d.strokes()], ["file", d.saved()]] as const) {
		expect.soft(list.map((s) => s.id).sort(), `the strokes on the ${where}`).toEqual([...there.strokes().map((s) => s.id), there.piece.id].sort());
		const { lost, twice } = book.check(list);
		expect.soft(lost, `ink gone from the ${where}`).toEqual([]);
		expect.soft(twice, `twice on the ${where}`).not.toEqual([]);
	}
}

const ACTS = ["has none", "stays as it was", "comes", "is a row further down"] as const;
type Act = (typeof ACTS)[number];
const hasLine = (what: Act): boolean => what === "stays as it was" || what === "is a row further down";
const WHOSE = ["the line, before the first cut", "the piece, before the second cut", "the middle piece, after the second cut"] as const;
type Whose = (typeof WHOSE)[number];

function act(d: Here, what: Act): void {
	const s = at(d.strokes(), 201);
	if (what === "comes") {
		expect(s.lineAnchor, "premise: no line yet").toBeUndefined();
		s.lineAnchor = lineOf(s);
	}
	if (what === "is a row further down") {
		expect(s.lineAnchor?.line, "premise: it has a line").toBe(3);
		s.lineAnchor = lineOf(s, 4);
	}
	const inFile = d.saved().find((f) => f.id === s.id)!.lineAnchor?.line, same = what === "has none" || what === "stays as it was";
	expect(inFile === s.lineAnchor?.line, "premise: the file has the line it stands on now").toBe(same);
}

type Step = (path: string, s: InkStroke) => () => void;
const reshape = (shape: (s: InkStroke) => Partial<StrokeShape>): Step => (path, s) => {
	const before = shapeOf(s), to = { ...before, ...shape(s) };
	inlineInk.rewriteStrokes(path, [{ id: s.id, shape: { ...to, bbox: computeBBox(to.points, 4) } }]);
	return () => inlineInk.rewriteStrokes(path, [{ id: s.id, shape: before }]);
};
const STEPS: [string, Step][] = [
	["a move", (path, s) => {
		inlineInk.moveStrokes(path, [s.id], 0, 40);
		return () => void inlineInk.moveStrokes(path, [s.id], 0, -40);
	}],
	["another colour", (path, s) => {
		const was = s.color;
		inlineInk.recolourStrokes(path, [s.id], ["#ff0000"]);
		return () => inlineInk.recolourStrokes(path, [s.id], [was]);
	}],
	["a resize", reshape((s) => ({ width: 3, points: s.points.map((p) => ({ ...p, y: p.y * 1.5 })) }))],
];
const UNSAVED = [...STEPS, ["its points the other way round", reshape((s) => ({ points: [...s.points].reverse() }))] as [string, Step]]
	.flatMap(([name, step]) => [true, false].map((once): [string, string, Step, boolean] => [name, once ? "a line cut once" : "a line cut twice", step, once]));
async function save(d: Here): Promise<void> {
	inlineInk.save(d.path);
	await d.land();
}
async function cutTwice(road: Road, onLine = true) {
	const here = await lineHere(road, onLine);
	for (const x of [300, 100]) await cut(here.d, here.book, x);
	return here;
}

describe.each(ROADS)("%s", (road) => {
	const cells = ACTS.flatMap((what): [Whose, Act][] => (what === "has none" || what === "stays as it was" ? [[WHOSE[1], what]] : WHOSE.map((w) => [w, what])));
	it.each(cells)("the text line of %s %s: the halves the other device cut are shown, once", async (whose, what) => {
		const { d, book } = await lineHere(road, hasLine(what));
		if (whose === WHOSE[0]) act(d, what);
		for (const x of [300, 100]) {
			await cut(d, book, x);
			if (whose === WHOSE[x === 300 ? 1 : 2]) act(d, what);
		}
		expectOnce(d, book, await cutThere(d, book));
	});

	it("the text line of the middle piece goes after the second cut: the halves the other device cut are shown, once", async () => {
		const { d, book } = await cutTwice(road);
		delete (at(d.strokes(), 201) as { lineAnchor?: unknown }).lineAnchor;
		expectOnce(d, book, await cutThere(d, book));
	});

	it.each([["none at first", false], ["one from the first", true]])("a row is typed above after each save, every stroke has a text line of a new row, %s: the halves the other device cut are shown, once", async (_, onLine) => {
		const { d, book } = await lineHere(road, onLine);
		let row = 3;
		const type = (): void => {
			row++;
			for (const s of d.strokes()) s.lineAnchor = lineOf(s, row);
			expect(d.saved().map((s) => s.lineAnchor?.line), "premise: the file has the row before").not.toContain(row);
		};
		type();
		for (const x of [300, 100]) {
			await cut(d, book, x);
			type();
		}
		expectOnce(d, book, await cutThere(d, book));
	});

	it("two lines, each eraser sweep cuts one and then the other before it is lifted, and the other device cuts the middle piece of both: their halves are shown, once", async () => {
		const lines = [inkOf("flat", "line", LINE), inkOf("flat", "low", TOP, 300)], book = new Book(), d = await startOn(road, lines);
		for (const s of lines) book.add(s);
		for (const x of [300, 100]) {
			book.ring(x, REACH);
			for (const y of [100, 300]) d.touch(x, y);
			d.lift();
			await d.land();
		}
		const middles = d.strokes().filter((s) => x0(s) < 201 && x1(s) > 201), there = await otherDevice(d.id, d.bytes());
		expect([d.strokes().length, middles.map((s) => s.createdAt)], "premise: each line in three pieces").toEqual([6, [LINE, TOP]]);
		book.ring(201, 9.5);
		for (const s of middles) expect((await there.cut(s.id, 201)).length, "premise: in two").toBe(2);
		await d.meet(there.bytes());
		expectOnce(d, book, there);
	});

	it("two lines close together, each touch of the eraser cuts both at once, and the other device cuts the middle piece of both: their halves are shown, once", async () => {
		const lines = [inkOf("flat", "line", LINE), inkOf("flat", "low", TOP, 101)], book = new Book(), d = await startOn(road, lines);
		for (const s of lines) book.add(s);
		for (const x of [300, 100]) {
			book.ring(x, REACH);
			d.touch(x, 100);
			d.lift();
			await d.land();
		}
		const middles = d.strokes().filter((s) => x0(s) < 201 && x1(s) > 201), there = await otherDevice(d.id, d.bytes());
		expect([d.strokes().length, middles.map((s) => s.createdAt)], "premise: each line in three pieces").toEqual([6, [LINE, TOP]]);
		book.ring(201, 9.5);
		for (const s of middles) expect((await there.cut(s.id, 201)).length, "premise: in two").toBe(2);
		await d.meet(there.bytes());
		expectOnce(d, book, there);
	});

	it.each(STEPS)(`%s of the middle piece, saved, undone and saved: ${TWICE}`, async (_, step) => {
		const { d, book } = await cutTwice(road);
		const text = d.bytes(), back = step(d.path, at(d.strokes(), 201));
		await save(d);
		expect(d.bytes(), "premise: the file holds the step").not.toBe(text);
		back();
		await save(d);
		expect(d.bytes(), "premise: the file is as before it").toBe(text);
		expectTwice(d, book, await cutThere(d, book));
	});

	it(`a move of the middle piece, saved, undone and saved, and its text line is a row further down since: ${TWICE}`, async () => {
		const { d, book } = await cutTwice(road);
		const back = STEPS[0]![1](d.path, at(d.strokes(), 201));
		await save(d);
		back();
		await save(d);
		act(d, "is a row further down");
		expectTwice(d, book, await cutThere(d, book));
	});

	it.each(STEPS)("%s of the middle piece, saved, and the other device cuts it as it is now: the halves are shown, once", async (_, step) => {
		const { d, book } = await cutTwice(road);
		step(d.path, at(d.strokes(), 201));
		await save(d);
		expectOnce(d, book, await cutThere(d, book));
	});

	it.each(UNSAVED)(`%s of a piece of %s, and another text line, not saved when the other device's cut of it comes: ${TWICE}`, async (_, __, step, once) => {
		const { d, book } = once ? await lineHere(road, true) : await cutTwice(road);
		if (once) await cut(d, book, 300);
		const text = d.bytes(), piece = at(d.strokes(), 201), saved = structuredClone(piece);
		step(d.path, piece);
		piece.lineAnchor = lineOf(piece, 9);
		const here = structuredClone(piece);
		expect(d.bytes(), "premise: not saved").toBe(text);
		expect([here.points, here.color, here.width], "premise: it is changed").not.toEqual([saved.points, saved.color, saved.width]);
		expectTwice(d, book, await cutThere(d, book));
		for (const [where, list] of [["screen", d.strokes()], ["file", d.saved()]] as const) {
			const s = list.find((t) => t.id === here.id);
			expect.soft(s && [s.points, s.color, s.width], `the piece on the ${where}`).toEqual([here.points, here.color, here.width]);
		}
	});

	it.each(["the line, before the first cut", "the longer piece, between the cuts"].flatMap((whose) => STEPS.flatMap(([name, step]) => [true, false].map((saved): [string, string, string, string, Step, boolean] => {
		const twice = !saved && whose === "the line, before the first cut" && road === "a lock lifts, in the file";
		return [name, whose, saved ? "saved" : "not saved before the cut", twice ? TWICE : ONCE, step, saved];
	}))))("%s of %s, %s: %s", async (_, whose, __, how, step, saved) => {
		const { d, book } = await lineHere(road, true);
		for (const x of [300, 100]) {
			if ((x === 300) === (whose === "the line, before the first cut")) {
				step(d.path, at(d.strokes(), 201));
				if (saved) await save(d);
			}
			await cut(d, book, x);
		}
		(how === TWICE ? expectTwice : expectOnce)(d, book, await cutThere(d, book));
	});

	it.each([["saved between", true], ["before a save", false]])(`the second cut undone and redone, %s: ${TWICE}`, async (_, between) => {
		const { d, book } = await cutTwice(road);
		const cuts = shown(d.strokes());
		d.undo();
		expect(d.strokes().length, "premise: undone").toBe(2);
		if (between) await d.land();
		d.redo();
		await d.land();
		expect(shown(d.strokes()), "premise: redone").toEqual(cuts);
		expectTwice(d, book, await cutThere(d, book));
	});

	it(`both cuts undone and made again, all saved: ${TWICE}`, async () => {
		const { d, book } = await cutTwice(road);
		for (let n = 0; n < 2; n++) {
			d.undo();
			await d.land();
		}
		expect(shown(d.strokes()), "premise: undone").toEqual(["line 0-400"]);
		for (const x of [300, 100]) await cut(d, book, x);
		expectTwice(d, book, await cutThere(d, book));
	});

	it.each(ACTS)("the first cut undone and saved, the text line of the line %s, the cut redone, and then the second cut: the halves the other device cut are shown, once", async (what) => {
		const { d, book } = await lineHere(road, hasLine(what));
		await cut(d, book, 300);
		d.undo();
		await d.land();
		expect(shown(d.strokes()), "premise: undone").toEqual(["line 0-400"]);
		act(d, what);
		d.redo();
		await d.land();
		await cut(d, book, 100);
		expectOnce(d, book, await cutThere(d, book));
	});

	it.each<[string, Step | null]>([["nothing done to it: " + ONCE, null], ...STEPS.map(([name, step]): [string, Step] => [`${name}, saved, undone and saved: ${TWICE}`, step])])("the first ring rubbed off the line's end, so no stroke lies over the middle piece, %s", async (_, step) => {
		const { d, book } = await lineHere(road, true);
		for (const x of [398, 100]) await cut(d, book, x);
		expect(at(d.strokes(), 201), "premise: the last stroke of the note").toBe(d.strokes().at(-1));
		if (step) {
			const back = step(d.path, at(d.strokes(), 201));
			await save(d);
			back();
			await save(d);
		}
		(step ? expectTwice : expectOnce)(d, book, await cutThere(d, book));
	});

	async function erasedAndBack(d: Here, piece: InkStroke, between?: () => Promise<void>): Promise<void> {
		const [gone] = inlineInk.applyRemove(d.path, [piece.id]);
		await save(d);
		await between?.();
		inlineInk.applyAdd(d.path, [gone!.stroke], [gone!.index]);
		await save(d);
		expect(at(d.strokes(), (x0(piece) + x1(piece)) / 2), "premise: it is back").toBe(piece);
	}

	it.each<[string, string, number[], number, boolean]>([
		["the middle piece", "", [300, 100], 201, false],
		["the middle piece", ", and erases the piece at the line's end", [300, 100], 201, true],
		["the piece at the line's end, the last stroke of the note,", "", [100, 300], 355, false],
	])("%s erased whole here, saved, and that undone, while the other device, on the page without it, pastes it in place, cuts the paste%s: the piece stays", async (_, __, cuts, x, endGone) => {
		const { d, book } = await lineHere(road, true);
		for (const c of cuts) await cut(d, book, c);
		const piece = at(d.strokes(), x);
		let there!: There, copy!: InkStroke;
		await erasedAndBack(d, piece, async () => {
			there = await otherDevice(d.id, d.bytes());
			copy = (await there.paste([piece]))[0]!;
		});
		expect([span(copy), copy.points[0]!.y], "premise: pasted in place").toEqual([span(piece), 100]);
		expect((await there.cut(copy.id, x)).length, "premise: in two").toBe(2);
		if (endGone) {
			book.ring(357, 43);
			await there.take(at(there.strokes(), 355).id);
		}
		await d.meet(there.bytes());
		for (const [where, list] of [["screen", d.strokes()], ["file", d.saved()]] as const) {
			expect.soft(list.map((s) => s.id), `the piece on the ${where}`).toContain(piece.id);
			expect.soft(book.check(list).lost, `ink gone from the ${where}`).toEqual([]);
			expect.soft(list.map((s) => s.id), `the other device's strokes on the ${where}`).toEqual(expect.arrayContaining(there.strokes().map((s) => s.id)));
		}
	});

	it(`the middle piece erased whole here, saved, that undone and saved, and the other device cuts it as it is now: ${TWICE}`, async () => {
		const { d, book } = await cutTwice(road);
		await erasedAndBack(d, at(d.strokes(), 201));
		expectTwice(d, book, await cutThere(d, book));
	});

	async function overItsHalves(d: Here, piece: InkStroke) {
		await erasedAndBack(d, piece);
		const there = await otherDevice(d.id, d.bytes()), halves = await there.cut(piece.id, 201, 24);
		expect(halves.map(span), "premise: a gap the eraser fits in").toEqual(["115-176", "226-285"]);
		await d.meet(there.bytes());
		expect(d.strokes().map((s) => s.id), "premise: all three stand").toEqual(expect.arrayContaining([piece.id, ...halves.map((s) => s.id)]));
		return { there, halves };
	}
	async function stays(d: Here, there: There, want: string[]): Promise<void> {
		const line = (list: readonly InkStroke[]): string[] => list.filter((s) => s.createdAt === LINE).map(span).sort();
		await there.meet(d.bytes());
		for (const [where, list] of [["here", d.strokes()], ["in the file here", d.saved()], ["there", there.strokes()], ["in the file there", parsePage(there.bytes(), d.id).data.strokes]] as const) expect.soft(line(list), where).toEqual(want);
		const here2 = await otherDevice(d.id, d.bytes()), there2 = await otherDevice(d.id, there.bytes());
		expect.soft([line(here2.strokes()), line(there2.strokes())], "opened anew").toEqual([want, want]);
		await there2.draw(inkOf("flat", "new", NEW, 500));
		await here2.meet(there2.bytes());
		for (const [where, list] of [["here", here2.strokes()], ["in the file here", parsePage(here2.bytes(), d.id).data.strokes], ["there", there2.strokes()]] as const) {
			expect.soft(line(list), `${where}, after a stroke drawn there`).toEqual(want);
			expect.soft(list.map((s) => s.id), `the new stroke ${where}`).toContain("new");
		}
		if (road === "copied in the file list") return;
		await d.meet(there2.bytes());
		expect.soft(line(d.strokes()), "here, still open, after a stroke drawn there").toEqual(want);
		expect.soft(line(d.saved()), "in the file here, still open, after a stroke drawn there").toEqual(want);
	}

	it("a piece that stands over its halves, taken away with the eraser in the gap between them: the halves stand, once, on both devices, and it does not come back", async () => {
		const { d } = await cutTwice(road), piece = at(d.strokes(), 201), { there } = await overItsHalves(d, piece);
		d.eraseWhole(201, 100);
		expect(d.strokes().map((s) => s.id), "premise: it alone is taken").not.toContain(piece.id);
		await d.land();
		await stays(d, there, ["0-85", "115-176", "226-285", "315-400"]);
	});

	it("a piece that stands over its halves, and the halves are taken away: the piece stands, once, on both devices, and they do not come back", async () => {
		const { d } = await cutTwice(road), { there, halves } = await overItsHalves(d, at(d.strokes(), 201));
		expect(inlineInk.applyRemove(d.path, halves.map((s) => s.id)).length, "premise: both taken").toBe(2);
		await save(d);
		await stays(d, there, ["0-85", "115-285", "315-400"]);
	});

	const again = async (there: There, book: Book, x: number, into: number): Promise<void> => {
		book.ring(x, 9.5);
		expect((await there.cut(at(there.strokes(), x).id, x)).length, "premise: cut there").toBe(into);
	};
	const cutBeside = async (d: Here, book: Book): Promise<void> => {
		book.ring(45, REACH);
		d.erase(45, 100);
		await d.land();
	};
	const goneBeside = async (d: Here, book: Book): Promise<void> => {
		book.ring(42, 45);
		inlineInk.applyRemove(d.path, [at(d.strokes(), 50).id]);
		await save(d);
	};
	type Act2 = (d: Here, book: Book) => Promise<void>;
	it.each<[string, Act2 | null, (there: There, book: Book) => Promise<void>, Act2 | null]>([
		["the other device cuts the middle piece in two places", null, async (there, book) => { await again(there, book, 170, 2); await again(there, book, 230, 2); }, null],
		["the other device takes an end off the middle piece", null, (there, book) => again(there, book, 118, 1), null],
		["the other device cuts the middle piece and the stroke beside it", null, async (there, book) => { await again(there, book, 201, 2); await again(there, book, 45, 2); }, null],
		["the stroke beside the middle piece erased whole here, and then the other device cuts the middle piece", goneBeside, (there, book) => again(there, book, 201, 2), null],
		["the other device cuts the middle piece, and before that comes the stroke beside it is erased whole here", null, (there, book) => again(there, book, 201, 2), goneBeside],
		["the stroke beside the middle piece cut again here, and then the other device cuts the middle piece", cutBeside, (there, book) => again(there, book, 201, 2), null],
		["the other device cuts the middle piece, and before that comes the stroke beside it is cut again here", null, (there, book) => again(there, book, 201, 2), cutBeside],
	])(`%s: ${TWICE}`, async (_, before, act2, after) => {
		const { d, book } = await cutTwice(road);
		await before?.(d, book);
		const piece = at(d.strokes(), 201), there = await otherDevice(d.id, d.bytes());
		await act2(there, book);
		await after?.(d, book);
		await d.meet(there.bytes());
		for (const [where, list] of [["screen", d.strokes()], ["file", d.saved()]] as const) {
			expect.soft(list.map((s) => s.id), `the piece on the ${where}`).toContain(piece.id);
			const { lost, twice } = book.check(list);
			expect.soft(lost, `ink gone from the ${where}`).toEqual([]);
			expect.soft(twice, `twice on the ${where}`).not.toEqual([]);
		}
	});

	it.each([["", false], [", after a first cut undone before its save and made again", true]])("the middle piece cut a third time here with a wide gap, saved, and that undone, while the other device trims both halves at the gap%s: what the undo brought back is there", async (_, twice) => {
		const { d, book } = await lineHere(road, true);
		if (twice) {
			d.erase(300, 100);
			d.undo();
		}
		for (const x of [300, 100]) await cut(d, book, x);
		const piece = at(d.strokes(), 201), index = d.strokes().indexOf(piece), halves = cutOne(d, piece.id, 201, 100, 40);
		expect(halves.map(span), "premise: a wide gap").toEqual(["115-160", "242-285"]);
		await d.land();
		const there = await otherDevice(d.id, d.bytes());
		for (const [i, x] of [158, 244].entries()) {
			book.ring(x, 9.5);
			expect((await there.cut(halves[i]!.id, x)).length, "premise: trimmed").toBe(1);
		}
		inlineInk.takeLive(d.path, halves.map((s) => s.id));
		inlineInk.applyAddLive(d.path, [piece], [index]);
		await save(d);
		expect(at(d.strokes(), 201), "premise: undone").toBe(piece);
		await d.meet(there.bytes());
		for (const [where, list] of [["screen", d.strokes()], ["file", d.saved()]] as const) expect.soft(book.check(list).lost, `ink gone from the ${where}`).toEqual([]);
	});

	it.each(ACTS)(`the first cut undone before its save, the text line of the line %s, and cut again: ${TWICE}`, async (what) => {
		const { d, book } = await lineHere(road, hasLine(what));
		book.ring(300, REACH);
		d.erase(300, 100);
		d.undo();
		expect(shown(d.strokes()), "premise: the line is back").toEqual(["line 0-400"]);
		act(d, what);
		for (const x of [300, 100]) await cut(d, book, x);
		expectTwice(d, book, await cutThere(d, book));
	});

	it.each(ACTS)(`the first cut undone after its save, that saved, the text line of the line %s, and cut again: ${TWICE}`, async (what) => {
		const { d, book } = await lineHere(road, hasLine(what));
		await cut(d, book, 300);
		d.undo();
		await d.land();
		act(d, what);
		for (const x of [300, 100]) await cut(d, book, x);
		expectTwice(d, book, await cutThere(d, book));
	});

	it("a copy of the longer piece pasted in its place here and erased again, each saved, and then the second cut: their halves may be the copy's, the piece stays and nothing is gone", async () => {
		const { d, book } = await lineHere(road, true);
		await cut(d, book, 300);
		d.draw(like(at(d.strokes(), 201), "copy", LINE));
		await d.land();
		inlineInk.applyRemove(d.path, ["copy"]);
		await save(d);
		await cut(d, book, 100);
		const piece = at(d.strokes(), 201).id, there = await cutThere(d, book);
		for (const [where, list] of [["screen", d.strokes()], ["file", d.saved()]] as const) {
			expect.soft(list.map((s) => s.id), `on the ${where}`).toEqual(expect.arrayContaining([piece, ...there.strokes().map((s) => s.id)]));
			expect.soft(book.check(list).lost, `ink gone from the ${where}`).toEqual([]);
		}
	});

	it("the stroke beside the middle piece erased whole here and cut on the other device, where the middle piece is whole: it stands, once", async () => {
		const { d, book } = await cutTwice(road);
		const piece = at(d.strokes(), 201).id, beside = at(d.strokes(), 50).id, there = await otherDevice(d.id, d.bytes());
		expect((await there.cut(beside, 45)).length, "premise: in two").toBe(2);
		inlineInk.applyRemove(d.path, [beside]);
		await save(d);
		book.ring(42, 45);
		await d.meet(there.bytes());
		for (const [where, list] of [["screen", d.strokes()], ["file", d.saved()]] as const) {
			expect.soft(list.filter((s) => s.id === piece).length, `the piece on the ${where}`).toBe(1);
			expect.soft(book.check(list), `ink on the ${where}`).toEqual({ lost: [], twice: [] });
		}
	});

	const FIRST = [["the other device takes our page in first: every place of the line stands, once", true], ["ours takes theirs in first: a part of the line stands TWICE, nothing is gone", false]] as const;
	function expectLine(d: Here, book: Book, once: boolean): void {
		for (const [where, list] of [["screen", d.strokes()], ["file", d.saved()]] as const) {
			const { lost, twice } = book.check(list);
			expect.soft(lost, `ink gone from the ${where}`).toEqual([]);
			if (once) expect.soft(twice, `twice on the ${where}`).toEqual([]);
			else expect.soft(twice, `twice on the ${where}`).not.toEqual([]);
		}
	}
	it.each(["and the stroke beside the middle piece is moved here", "and nothing else is done here", "the same place, with a wider ring"].flatMap((how) => FIRST.map(([name, theirs]): [string, string, boolean] => [how, name, theirs])))("the other device cuts the longer piece before our second cut of it reaches it, %s, %s", async (how, _, theirs) => {
		const { d, book } = await lineHere(road, true);
		await cut(d, book, 300);
		const there = await otherDevice(d.id, d.bytes()), wider = how.startsWith("the same place"), x = wider ? 100 : 201;
		book.ring(x, wider ? 27 : 9.5);
		expect((await there.cut(at(there.strokes(), x).id, x, wider ? 24 : 7)).length, "premise: in two").toBe(2);
		await cut(d, book, 100);
		if (how.includes("moved")) {
			inlineInk.moveStrokes(d.path, [at(d.strokes(), 50).id], 0, 40);
			await save(d);
		}
		if (theirs) await there.meet(d.bytes());
		await d.meet(there.bytes());
		expectLine(d, book, theirs);
	});

	it("the other device cuts the longer piece, and our second cut of it is not saved when that comes: every place of the line stands, once", async () => {
		const { d, book } = await lineHere(road, true);
		await cut(d, book, 300);
		const text = d.bytes(), there = await otherDevice(d.id, text);
		book.ring(201, 9.5);
		expect((await there.cut(at(there.strokes(), 201).id, 201)).length, "premise: in two").toBe(2);
		book.ring(100, REACH);
		d.erase(100, 100);
		expect([d.strokes().length, d.bytes() === text], "premise: cut, and not saved").toEqual([3, true]);
		await d.meet(there.bytes());
		expectLine(d, book, true);
	});

	it.each(FIRST)("the other device has the pieces of a first cut undone here since and cuts one, the line is cut again twice here and the stroke beside the middle piece moved, %s", async (_, theirs) => {
		const { d, book } = await lineHere(road, true);
		await cut(d, book, 300);
		const there = await otherDevice(d.id, d.bytes());
		book.ring(201, 9.5);
		expect((await there.cut(at(there.strokes(), 201).id, 201)).length, "premise: in two").toBe(2);
		d.undo();
		await d.land();
		for (const x of [300, 100]) await cut(d, book, x);
		inlineInk.moveStrokes(d.path, [at(d.strokes(), 50).id], 0, 40);
		await save(d);
		if (theirs) await there.meet(d.bytes());
		await d.meet(there.bytes());
		expectLine(d, book, theirs);
	});

	it.each(ACTS)("attached ink, the text line of each piece %s: the halves are shown once and are the group's", async (what) => {
		const { d, book } = await lineHere(road, hasLine(what));
		const group: AttachmentData = {
			v: 1, id: "tie", strokeIds: ["line"], target: { kind: "range", from: 0, to: 4, text: "note", before: "", after: "" },
			ref: { x: 0, y: 20 }, layout: { width: 700, font: 16 }, probe: { id: "line", x: 0, y: 100 },
		};
		inlineInk.setAttachments(d.path, [group], true);
		await d.land();
		await cut(d, book, 300);
		act(d, what);
		await cut(d, book, 100);
		if (!["has none", "stays as it was"].includes(what)) at(d.strokes(), 201).lineAnchor = lineOf(at(d.strokes(), 201), 5);
		const there = await cutThere(d, book);
		expectOnce(d, book, there);
		for (const [where, list, groups] of [["screen", d.strokes(), inlineInk.attachments(d.path)], ["file", d.saved(), parsePage(d.bytes(), d.id).data.attachments ?? []]] as const) {
			const tie = groups.find((g) => g.id === "tie");
			expect(tie && !isOpaqueAttachment(tie), `the group on the ${where}`).toBe(true);
			const members = tie && !isOpaqueAttachment(tie) ? tie.strokeIds : [];
			expect.soft(list.filter((s) => members.includes(s.id)).map(span), `the group's ink on the ${where}`).toEqual(there.strokes().map(span));
		}
	});
});

it("a line drawn here, cut, undone and cut again before any save: no file held it whole, the piece stays and nothing is gone", async () => {
	const d = await startOn(ROADS[0], []), main = inkOf("flat", "line", LINE), book = new Book();
	book.add(main);
	main.lineAnchor = lineOf(main);
	d.draw(main);
	d.erase(300, 100);
	d.undo();
	expect(shown(d.strokes()), "premise: undone").toEqual(["line 0-400"]);
	for (const x of [300, 100]) await cut(d, book, x);
	const piece = at(d.strokes(), 201).id, there = await cutThere(d, book);
	expect(shown(d.strokes()), "the other device's strokes").toEqual(expect.arrayContaining(shown(there.strokes())));
	expect(d.strokes().map((s) => s.id)).toContain(piece);
	expect(book.check(d.strokes()).lost).toEqual([]);
});

describe("what the read-back of a save proves of a piece", () => {
	async function saved(line?: InkStroke["lineAnchor"]) {
		const { d, book } = await lineHere(ROADS[0], true);
		await cut(d, book, 300);
		const s = at(d.strokes(), 201);
		if (line) {
			s.lineAnchor = line;
			inlineInk.save(d.path);
			await d.land();
		}
		const held = (): boolean => cutReadFor(inlineInk.record(d.path), inlineInk.host!)(s);
		expect(held(), "premise: saved, and read back").toBe(true);
		return { d, s, held };
	}

	it("another text line, or none, is no other piece", async () => {
		const { s, held } = await saved();
		s.lineAnchor = lineOf(s, 9);
		expect(held(), "another line").toBe(true);
		delete (s as { lineAnchor?: unknown }).lineAnchor;
		expect(held(), "none").toBe(true);
	});

	it("nor where the saved line has places of other widths in it, and a field of a later build with brackets and quotes", async () => {
		const kept = [{ line: 2, top: 40.5, y: 90, key: 8, width: 500, fontPx: 16, above: 3 }];
		const { s, held } = await saved(readLineAnchor({ line: 3, top: 72.125, y: 98, key: 73, width: 700, fontPx: 16, above: 5, kept, later: [{ note: '"}],{"pts":[' }, [1]] }));
		expect(s.lineAnchor?.kept, "premise").toEqual(kept);
		s.lineAnchor = lineOf(s, 9);
		expect(held()).toBe(true);
	});

	it.each<[string, Partial<InkStroke> | ((s: InkStroke) => Partial<InkStroke>)]>([
		["colour", { color: "#ff0000" }],
		["width", { width: 2.5 }],
		["tool", { tool: "highlighter" }],
		["time", { createdAt: 9 }],
		["device", { device: "mouse" }],
		["generation", { gen: 1 }],
		["one point a hundredth further", (s) => ({ points: s.points.map((p, i) => (i === 30 ? { ...p, x: p.x + 0.01 } : p)) })],
		["the pressure of its last point", (s) => ({ points: s.points.map((p, i) => (i === s.points.length - 1 ? { ...p, pressure: 0.6 } : p)) })],
		["one point fewer", (s) => ({ points: s.points.slice(1) })],
		["its points the other way round", (s) => ({ points: [...s.points].reverse() })],
	])("another %s is another piece, on the same text line or another", async (_, change) => {
		const { s, held } = await saved();
		const other = typeof change === "function" ? change(s) : change, was = { ...s }, line = s.lineAnchor!;
		Object.assign(s, other);
		expect.soft(held(), "the same line").toBe(false);
		s.lineAnchor = lineOf(s, 9);
		expect.soft(held(), "another line").toBe(false);
		Object.assign(s, was);
		for (const key of Object.keys(other)) if (!(key in was)) delete (s as unknown as Record<string, unknown>)[key];
		s.lineAnchor = line;
		expect(held(), "premise: as it was, it is held again").toBe(true);
	});

	it("not while a later save is on its way", async () => {
		const { d, s, held } = await saved();
		s.lineAnchor = lineOf(s, 9);
		d.draw(inkOf("flat", "new", NEW, 500));
		expect(held(), "on its way").toBe(false);
		await d.land();
		expect(held(), "landed").toBe(true);
	});

	const probe = (id: string): AttachmentData => ({
		v: 1, id: "tie", strokeIds: ["other"], target: { kind: "range", from: 0, to: 4, text: "note", before: "", after: "" },
		ref: { x: 0, y: 20 }, layout: { width: 700, font: 16 }, probe: { id, x: 0, y: 100 },
	});
	const named = (id: string): Partial<PageData> => ({
		attachments: [probe(id)], textBoxes: [{ id, x: 1, y: 2, width: 3, z: 0 }] as PageData["textBoxes"], images: [{ id, x: 1, y: 2, width: 3, height: 4, z: 0 }] as PageData["images"],
	});
	const WORD = '"}],{"pts":[';
	const behind = (page: PageData, s: InkStroke, later: unknown): InkStroke[] => page.strokes.map((o) => (o.id === s.id ? o : { ...o, lineAnchor: readLineAnchor({ ...lineOf(o), kept: [lineOf(o, 5), lineOf(o, 6)], later }) }));
	it.each<[string, boolean, (page: PageData, others: InkStroke[], s: InkStroke, record: Record<string, unknown>) => string]>([
		["as it is", true, (page) => serializePage(page)],
		["as it is, a stroke behind it with a field of a later build in front, brackets and quotes in it,", true, (page, others) => serializePage({ ...page, unknownByObject: { [others[0]!.id]: { later: [WORD, { pts: [1] }, [WORD]] } } })],
		["as it is, a stroke behind it whose text line has places of other widths and a later build's field,", true, (page, _, s) => serializePage({ ...page, strokes: behind(page, s, [{ note: WORD }, { pts: [1] }]) })],
		["as it is, brackets and quotes in a field of the page,", true, (page) => serializePage({ ...page, unknownTop: { note: WORD, notes: [WORD, { strokes: [WORD] }] } })],
		["only in a field of another stroke, with one that has no points behind it there,", false, (page, others, _, record) => serializePage({ ...page, strokes: others, unknownByObject: { [others[0]!.id]: { was: [record, { id: "none" }] } } })],
		["only in a field right before the last stroke's points, a brace in a word of it,", false, (page, others, s) => serializePage({ ...page, strokes: others }).replace(/,"pts":(?!.*"pts":)/, `,"later":{"id":${JSON.stringify(s.id)},"note":"{"},"pts":`)],
		["with a field more right before its points, a brace in a word of it,", false, (page, others, s) => serializePage({ ...page, strokes: [...others, s] }).replace(/,"pts":(?!.*"pts":)/, ',"later":{"note":"{"},"pts":')],
		["only in a later build's field of the last stroke's text line", false, (page, _, s, record) => serializePage({ ...page, strokes: behind(page, s, [record]).filter((o) => o.id !== s.id) })],
		["as it is, its id on an attachment, a text box and a picture too, and it stands in another stroke's field", true, (page, others, s, record) => serializePage({ ...page, ...named(s.id), unknownByObject: { [others[0]!.id]: { was: [record], copy: { strokes: [record] } } } })],
		["its id only on an attachment, a text box and a picture", false, (page, others, s) => serializePage({ ...page, ...named(s.id), strokes: others })],
		["in a list of erased strokes only", false, (page, others, _, record) => serializePage({ ...page, strokes: others, unknownTop: { erased: [record] } })],
		["in a page of erased strokes in a field of the page only", false, (page, others, _, record) => serializePage({ ...page, strokes: others, unknownTop: { erased: { strokes: [record] } } })],
		["as it is, a page of another stroke in a field of the page,", true, (page, _, __, record) => serializePage({ ...page, unknownTop: { erased: { strokes: [{ ...record, id: "none" }] } } })],
		["as it is, a stroke before it with a field more behind its points, a bracket and a brace in a word of it,", true, (page, others, s) => serializePage({ ...page, strokes: [...others, s] }).replace("]},{", '],"later":"]}"},{')],
		["in a field of another stroke only", false, (page, others, _, record) => serializePage({ ...page, strokes: others, unknownByObject: { [others[0]!.id]: { was: [record] } } })],
		["in a page of its own in the last stroke's field only", false, (page, others, _, record) => serializePage({ ...page, strokes: others, unknownByObject: { [others.at(-1)!.id]: { copy: { strokes: [record] } } } })],
		["with a field more", false, (page, _, s) => serializePage({ ...page, unknownByObject: { [s.id]: { later: 1 } } })],
		["with a field more behind its points", false, (page, others, _, record) => serializePage({ ...page, strokes: others }).slice(0, -2) + `,${JSON.stringify({ ...record, later: 1 })}]}`],
		["twice", false, (page, _, s) => serializePage({ ...page, strokes: [...page.strokes, s] })],
		["and another of its id in another colour", false, (page, _, s) => serializePage({ ...page, strokes: [{ ...s, color: "#ff0000" }, ...page.strokes] })],
		["and another of its id with a field more in front", false, (page, _, __, record) => serializePage(page).slice(0, -2) + `,${JSON.stringify({ later: 1, ...record })}]}`],
	])("%s in the text, on another text line: held %s", async (_, want, make) => {
		const { d, s, held } = await saved();
		const page = parsePage(d.bytes(), d.id).data, others = page.strokes.filter((o) => o.id !== s.id), inFile = page.strokes.find((o) => o.id === s.id)!;
		const record = (JSON.parse(serializePage({ ...emptyPage("p"), surface: "inline", strokes: [inFile] })) as { strokes: Record<string, unknown>[] }).strokes[0]!;
		const text = make(page, others, inFile, record);
		expect(text, "premise: its id is in it").toContain(JSON.stringify(s.id));
		expect(() => { JSON.parse(text); }, "premise").not.toThrow();
		vi.spyOn(inlineInk.host!, "watchInlineSave").mockImplementation(() => () => text);
		s.lineAnchor = lineOf(s, 9);
		inlineInk.save(d.path);
		await vi.advanceTimersByTimeAsync(10_000);
		expect(held()).toBe(want);
	});
});

it("a piece moved here and cut again before a save: what the file held is the piece before the move, whatever its text line", async () => {
	const { d, book } = await lineHere(ROADS[0], true);
	await cut(d, book, 300);
	const piece = at(d.strokes(), 201);
	act(d, "is a row further down");
	const old = d.bytes();
	expect(inlineInk.moveStrokes(d.path, [piece.id], 0, 40), "premise: it moved").toBe(true);
	d.erase(100, 140);
	expect(d.strokes().length, "premise: it is cut").toBe(3);
	await d.land();
	expect(parsePage(old, d.id).data.strokes.map((s) => s.id), "premise: the file held it").toContain(piece.id);
	expect(d.strokes().map((s) => `${span(s)} at ${s.points[1]!.y}`)).toEqual(["0-85 at 140", "115-285 at 140", "315-400 at 100"]);
});

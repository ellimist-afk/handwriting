import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { InkStroke } from "../ink/Stroke";
import { Book, inkOf, LINE, NEW, noteHere, otherDevice, pane, REACH, type Kind, type Road, ROADS, startDevices, startOn, stopDevices, textWith, x0, x1, yAt } from "./cutTwiceRig.test.util";

beforeEach(() => {
	vi.useFakeTimers();
	startDevices();
});
afterEach(stopDevices);

type Here = Awaited<ReturnType<typeof startOn>>;
const KINDS: Kind[] = ["flat", "pen", "slope", "still", "few", "two"];
const at = (list: readonly InkStroke[], x: number): InkStroke => list.find((s) => s.createdAt === LINE && x0(s) < x && x1(s) > x)!;
const ids = (list: readonly InkStroke[]): string[] => list.map((s) => s.id);

async function cutTwice(road: Road, kind: Kind, second = 100) {
	const main = inkOf(kind, "line", LINE), book = new Book();
	book.add(main);
	const d = await startOn(road, [main]), files = [d.bytes()];
	for (const x of [300, second]) {
		book.ring(x, REACH);
		d.erase(x, yAt(at(d.strokes(), x), x));
		await d.land();
		files.push(d.bytes());
	}
	return { d, book, files, piece: structuredClone(at(d.strokes(), 201)), beside: structuredClone(d.strokes()[0]!) };
}

function expectPiece(d: Here, book: Book, piece: InkStroke, stands: boolean, theirs: readonly InkStroke[]): void {
	for (const [where, list] of [["screen", d.strokes()], ["file", d.saved()]] as const) {
		expect(book.check(list).lost, `gone from the ${where}`).toEqual([]);
		if (!stands) expect(book.check(list).twice, `drawn twice in the ${where}`).toEqual([]);
		expect(ids(list), `the other device's strokes in the ${where}`).toEqual(expect.arrayContaining(ids(theirs)));
		expect(ids(list).includes(piece.id), `the piece in the ${where}`).toBe(stands);
	}
}

describe.each(ROADS)("%s", (road) => {
	it.each(KINDS)("%s: the other device cut the piece: its halves are shown, once", async (kind) => {
		const { d, book, files, piece } = await cutTwice(road, kind);
		const there = await otherDevice(d.id, files[2]!);
		book.ring(201, 9.5);
		expect((await there.cut(piece.id, 201)).length, "premise: in two").toBe(2);
		await d.meet(there.bytes());
		expectPiece(d, book, piece, false, there.strokes());
	});

	it.each(KINDS)("%s: the same, but the second cut here only rubbed off an end and left nothing beside the piece: it stays", async (kind) => {
		const { d, book, files, piece } = await cutTwice(road, kind, 2);
		expect(d.strokes().length, "premise: the second cut left the piece alone").toBe(2);
		const there = await otherDevice(d.id, files[2]!);
		book.ring(201, 9.5);
		expect((await there.cut(piece.id, 201)).length, "premise: in two").toBe(2);
		await d.meet(there.bytes());
		expectPiece(d, book, piece, true, there.strokes());
	});

	describe.each(["flat", "pen"] as const)("%s", (kind) => {
		async function bothPasted(moved: boolean): Promise<void> {
			const { d, book, files, piece, beside } = await cutTwice(road, kind);
			const there = await otherDevice(d.id, textWith(d.id, files[0]!, []));
			const [neighbour, copy] = await there.paste([beside, piece]);
			if (moved) await there.move(neighbour!.id, 40);
			expect((await there.cut(copy!.id, 201)).length, "premise: in two").toBe(2);
			await d.meet(there.bytes());
			expectPiece(d, book, piece, true, there.strokes());
		}
		it("the page is older than the line, and the stroke beside the piece was pasted there, too: the piece stays", () => bothPasted(false));

		it.fails("the same, and that paste was moved there: the piece stays", () => bothPasted(true));

		it("the page is from between the two cuts, its longer piece erased and the paste cut: a stroke beside the first cut proves nothing, the piece stays", async () => {
			const { d, book, files, piece } = await cutTwice(road, kind);
			const there = await otherDevice(d.id, files[1]!);
			await there.take(at(there.strokes(), 201).id);
			const [copy] = await there.paste([piece]);
			expect((await there.cut(copy!.id, 201)).length, "premise: in two").toBe(2);
			await d.meet(there.bytes());
			expectPiece(d, book, piece, true, there.strokes());
		});

		it("the other device moved the stroke beside the piece, which keeps its id, and cut the piece: its halves are shown, once", async () => {
			const { d, book, files, piece, beside } = await cutTwice(road, kind);
			const there = await otherDevice(d.id, files[2]!);
			await there.move(beside.id, 40);
			book.ring(201, 9.5);
			expect((await there.cut(piece.id, 201)).length, "premise: in two").toBe(2);
			await d.meet(there.bytes());
			expectPiece(d, book, piece, false, there.strokes());
		});

		it.each(["with the cut on it", "with the cut undone"])("the second cut undone, saved, redone and saved here, the other page from between, %s: nothing is gone", async (when) => {
			const { d, book, files, piece } = await cutTwice(road, kind);
			d.undo();
			await d.land();
			const undone = d.bytes();
			d.redo();
			await d.land();
			expect(ids(d.strokes()), "premise: the piece is back").toContain(piece.id);
			const there = await otherDevice(d.id, when === "with the cut on it" ? files[2]! : undone);
			let mark = piece.id;
			if (when === "with the cut undone") {
				await there.take(at(there.strokes(), 201).id);
				mark = (await there.paste([piece]))[0]!.id;
			} else book.ring(201, 9.5);
			expect((await there.cut(mark, 201)).length, "premise: in two").toBe(2);
			await d.meet(there.bytes());
			expectPiece(d, book, piece, true, there.strokes());
		});
	});
});

it.each(["flat", "pen"] as const)("%s: the second cut undone and made at another place while no save went out: the stroke the undone cut left proves nothing of the new piece", async (kind) => {
	const main = inkOf(kind, "line", LINE), book = new Book();
	book.add(main);
	const d = await noteHere([main]);
	let held = false;
	d.host.copySaveHold = () => (held ? { used: false } : null);
	const cut = (x: number): void => { book.ring(x, REACH); d.erase(x, yAt(at(d.strokes(), x), x)); };
	cut(300);
	await d.land();
	cut(100);
	await d.land();
	const old = d.bytes(), undone = ids(d.strokes());
	held = true;
	d.undo();
	cut(120);
	await vi.advanceTimersByTimeAsync(10_000);
	expect(d.bytes(), "premise: no save went out").toBe(old);
	held = false;
	d.draw(inkOf("flat", "new", NEW, 500));
	await d.land();
	const piece = structuredClone(at(d.strokes(), 201));
	expect(undone, "premise: a piece of another cut").not.toContain(piece.id);

	const there = await otherDevice(d.id, old);
	await there.take(at(there.strokes(), 201).id);
	const [copy] = await there.paste([piece]);
	expect((await there.cut(copy!.id, 201)).length, "premise: in two").toBe(2);
	await d.meet(there.bytes());
	expectPiece(d, book, piece, true, there.strokes().filter((s) => s.id !== undone[0]));
});

describe.each(ROADS)("a save in the middle of the second erase, %s", (road) => {
	async function halfErased(kind: Kind, first: number, then: number) {
		const main = inkOf(kind, "line", LINE), book = new Book();
		book.add(main);
		const d = await startOn(road, [main]);
		for (const x of [300, 100, 120]) book.ring(x, REACH);
		d.erase(300, yAt(main, 300));
		await d.land();
		d.touch(first, yAt(main, first));
		pane(d.path).draw(inkOf("flat", "new", NEW, 500));
		await d.land();
		const half = d.bytes();
		d.touch(then, yAt(main, then));
		d.lift();
		await d.land();
		return { d, book, half, piece: structuredClone(at(d.strokes(), 201)), beside: structuredClone(d.strokes()[0]!) };
	}
	const expectNothingGone = (d: Here, book: Book, theirs: readonly InkStroke[]): void => {
		for (const [where, list] of [["screen", d.strokes()], ["file", d.saved()]] as const) {
			expect(book.check(list).lost, `gone from the ${where}`).toEqual([]);
			expect(ids(list), `the other device's strokes in the ${where}`).toEqual(expect.arrayContaining(ids(theirs)));
		}
	};

	describe.each(["flat", "pen", "two"] as const)("%s", (kind) => {
		it.each([
			"comes back here as it is",
			"its longer piece cut there",
			"its longer piece cut there where the rest of this erase cut it, and again",
			"its longer piece left there, and a paste of the piece cut",
			"its longer piece erased there, and a paste of the piece cut",
		])("it holds the stroke beside the piece and a longer piece, %s: nothing is gone", async (act) => {
			const { d, book, half, piece, beside } = await halfErased(kind, 100, 120);
			const there = await otherDevice(d.id, half), longer = at(there.strokes(), 201);
			expect(ids(there.strokes()), "premise: the stroke beside the piece is in it").toContain(beside.id);
			expect(longer.id, "premise: the piece is not").not.toBe(piece.id);
			let mark = longer.id;
			if (act.includes("the rest of this erase")) mark = at(await there.cut(longer.id, 120, 14), 201).id;
			if (act.includes("erased there")) await there.take(longer.id);
			if (act.includes("a paste")) {
				mark = (await there.paste([piece]))[0]!.id;
				if (!act.includes("erased there")) book.add(piece);
			}
			if (act !== "comes back here as it is") {
				book.ring(201, 9.5);
				expect((await there.cut(mark, 201)).length, "premise: in two").toBe(2);
			}
			await d.meet(there.bytes());
			expectNothingGone(d, book, there.strokes());
		});

		it.each(["comes back here as it is", "the piece cut there"])("it holds the piece and a longer stroke beside it, %s: nothing is gone", async (act) => {
			const { d, book, half, piece, beside } = await halfErased(kind, 120, 100);
			const there = await otherDevice(d.id, half);
			expect(ids(there.strokes()), "premise: the piece is in it").toContain(piece.id);
			expect(ids(there.strokes()), "premise: the stroke beside it is not").not.toContain(beside.id);
			if (act !== "comes back here as it is") {
				book.ring(201, 9.5);
				expect((await there.cut(piece.id, 201)).length, "premise: in two").toBe(2);
			}
			await d.meet(there.bytes());
			expectNothingGone(d, book, there.strokes());
		});
	});
});

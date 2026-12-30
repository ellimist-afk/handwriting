import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { undo } from "@codemirror/commands";
import { emptyPage, parsePage, serializePage } from "../model/PageData";
import { gate } from "../persistence/FakeAdapter";
import { inlineInk } from "../inline/InkOverlay";
import { FIND_INK_RULE_WORDS, FIND_INK_WORDS } from "../recover/FindInk";
import { RECOVER_WORDS } from "../recover/RecoverInk";
import { PageStore } from "../persistence/PageStore";
import { strokeFrom } from "../ink/ScribbleErase.fixture";
import { DEFAULT_PEN } from "../ink/PenStyle";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { setEraserWholeStrokes } from "../inline/InkOverlayToolState";
import { beginBlockRead, blockContactDown, blockPenClosed, finishBlockRead, liveBlockPage } from "./BlockInkSession";
import {
	blockFile, blockId, coldOpen, dark, blue, doc, expectBlockHolds, keepVersionB, line, liveFile, mount, namesIn, note, noteFile,
	noteOtherFile, otherFile, owner, pageOf, picture, pictureOf, records, red, rigAfter, rigBefore, ui, until,
	type Files, type Mounted, type Pane,
} from "./blockDirectWriteRig.test.util";

vi.mock("obsidian", async (original) => (await import("./blockDirectWriteDialog.test.util")).rigObsidian(original as never));

beforeEach(rigBefore);
afterEach(rigAfter);

const A = blockFile([]);
const B = blockFile([line("b", 75, 24, red)]);

async function files(live = A, more: Array<[string, string]> = [[otherFile, B]]): Promise<Files> {
	return new Map([[note, doc], [liveFile, live], ...more, [picture, await pictureOf(live)]]);
}

async function draw(ed: Pane): Promise<string | null> {
	ed.pen.down();
	await ed.pen.moves();
	return ed.pen.up();
}

async function expectWarmAndCold(run: Mounted, want: string[]): Promise<void> {
	await run.settle();
	await expectBlockHolds(run, want, "warm");
	const cold = await coldOpen(run);
	await expectBlockHolds(cold, want, "after a cold open");
	expect(cold.disk.files.get(note)).toBe(doc);
	cold.close();
}

async function opened(live = A, more?: Array<[string, string]>, panes = 1): Promise<Mounted> {
	const run = await mount(await files(live, more), panes);
	await run.settle();
	await expectBlockHolds(run, records(live), "as opened");
	return run;
}

function blockLoads() {
	const own = vi.spyOn(PageStore.prototype, "load");
	let asked: ReturnType<typeof vi.spyOn> | null = null;
	let from = 0, fromAsked = 0;
	const ofBlock = (calls: unknown[][]) => calls.filter(([id]) => id === blockId);
	return {
		from(run: Mounted): void {
			asked ??= vi.spyOn(run.store, "load");
			from = own.mock.calls.length;
			fromAsked = asked.mock.calls.length;
		},
		since: () => ofBlock(own.mock.calls.slice(from)),
		readsAfterWrite: () => ofBlock(own.mock.calls.slice(from)).length - ofBlock(asked!.mock.calls.slice(fromAsked)).length,
	};
}

describe("Keep this version on an open block", () => {
	it("the note's id is late, so the picture waits: the first stroke lands on the kept version", async () => {
		const run = await opened();
		await keepVersionB(run, () => (run.late.metadata = true));
		expect(run.disk.files.get(liveFile)).toBe(B);
		await until(() => run.pictureWaiting(), "the picture waits for the note's id");
		expect(run.late.misses).toBeGreaterThan(0);
		await vi.advanceTimersByTimeAsync(15);
		run.late.metadata = false;
		expect(run.disk.files.get(picture)).toBe(await pictureOf(A));
		const C = await draw(run.ed);
		expect(C, "the block takes the stroke").not.toBeNull();
		await expectWarmAndCold(run, [...records(B), C!]);
	});

	it("the picture's write is slow, the note's id is there: the first stroke lands on the kept version", async () => {
		const run = await opened();
		await keepVersionB(run, () => (run.slow.armed = true));
		expect(run.disk.files.get(liveFile)).toBe(B);
		expect(run.slow.waiting, "the picture's write is still out").not.toBeNull();
		expect(run.late.misses).toBe(0);
		expect(run.disk.files.get(picture)).toBe(await pictureOf(A));
		const C = await draw(run.ed);
		expect(C, "the block takes the stroke").not.toBeNull();
		expect(run.slow.finished).toBe(0);
		run.slow.waiting!();
		await expectWarmAndCold(run, [...records(B), C!]);
	});

	it("a second pane is open on the note: a stroke in it lands on the kept version, and both panes show it", async () => {
		const run = await opened(A, undefined, 2);
		await keepVersionB(run, () => (run.late.metadata = true));
		await until(() => run.pictureWaiting(), "the picture waits for the note's id");
		await vi.advanceTimersByTimeAsync(15);
		run.late.metadata = false;
		const C = await draw(run.eds[1]!);
		expect(C, "the block takes the stroke").not.toBeNull();
		await expectWarmAndCold(run, [...records(B), C!]);
	});

	it("control, the picture is written at once: the kept version and the stroke are both kept", async () => {
		const run = await opened();
		await keepVersionB(run);
		await run.settle();
		expect(run.late.misses).toBe(0);
		await expectBlockHolds(run, records(B), "after the kept version's picture");
		const C = await draw(run.ed);
		expect(C, "the block takes the stroke").not.toBeNull();
		await expectWarmAndCold(run, [...records(B), C!]);
	});
});

describe("a save of a block page handed straight to the store, under the open block", () => {
	it.each(["saveNow", "schedule"] as const)("store.%s while the note's id is late: the first stroke lands on the written page", async (how) => {
		const run = await opened(A, []);
		run.late.metadata = true;
		const page = pageOf(B);
		if (how === "saveNow") await run.store.saveNow(blockId, page);
		else run.store.schedule(blockId, page);
		await until(() => run.disk.files.get(liveFile) === B && run.pictureWaiting(), "the page is written and its picture waits", 2000);
		await vi.advanceTimersByTimeAsync(15);
		run.late.metadata = false;
		expect(run.disk.files.get(picture)).toBe(await pictureOf(A));
		const C = await draw(run.ed);
		expect(C, "the block takes the stroke").not.toBeNull();
		await expectWarmAndCold(run, [...records(B), C!]);
	});

	it("a read of the block begun before the write and answered after it does not bring the old page back", async () => {
		const run = await opened(A, []);
		const old = liveBlockPage(blockId)!;
		expect(old.strokes).toEqual([]);
		const removal = run.store.removals.get(blockId) ?? 0;
		const read = beginBlockRead(blockId, undefined, removal);
		await run.store.saveNow(blockId, pageOf(B));
		await run.settle();
		expect(run.disk.files.get(liveFile)).toBe(B);
		finishBlockRead(blockId, read, old, undefined, { removal, current: () => true, closed: false });
		await run.settle();
		await expectBlockHolds(run, records(B), "after the old answer");
		const C = await draw(run.ed);
		expect(C, "the block takes the stroke").not.toBeNull();
		await expectWarmAndCold(run, [...records(B), C!]);
	});

	it("the pen is already down when the page is written: its line is kept, on the written page", async () => {
		const run = await opened(A, []);
		expect(run.ed.pen.down(), "the pen is down in the block").toBe(true);
		await run.ed.pen.moves();
		await run.store.saveNow(blockId, pageOf(B));
		await vi.advanceTimersByTimeAsync(40);
		expect(run.disk.files.get(liveFile)).toBe(B);
		expect(blockContactDown(blockId)).toBe(true);
		const C = run.ed.pen.up();
		expect(C, "the line the screen showed is kept").not.toBeNull();
		await expectWarmAndCold(run, [...records(B), C!]);
	});

	it("a pen-down while the page is being written draws nothing, in the block or on the note", async () => {
		const run = await opened(A, []);
		const slow = gate();
		run.disk.writeGate = slow.promise;
		const saved = run.store.saveNow(blockId, pageOf(B));
		await vi.advanceTimersByTimeAsync(5);
		expect(run.disk.files.get(liveFile), "the write is still out").toBe(A);
		const counted = run.ed.pen.down();
		expect.soft(run.ed.pen.inBlock, "the pen-down stays with the block").toBe(true);
		expect.soft(counted, "the block counts no contact down").toBe(false);
		await run.ed.pen.moves();
		expect.soft(run.ed.pen.wet(), "nothing is drawn wet").toEqual([]);
		expect.soft(run.ed.pen.up(), "no stroke is added").toBeNull();
		expect.soft(run.ed.steps, "no step is recorded, for the block or the note").toEqual([]);
		expect.soft(inlineInk.strokes(note), "the note has no stroke").toEqual([]);
		run.disk.writeGate = null;
		slow.release();
		await saved;
		await run.settle();
		await expectBlockHolds(run, records(B), "after the write");
		const C = await draw(run.ed);
		expect(C, "the block takes the stroke").not.toBeNull();
		await expectWarmAndCold(run, [...records(B), C!]);
	});

	it("a lasso pen-down while the page is being written chooses nothing", async () => {
		const first = blockFile([line("X", 75, 24, dark)]);
		const next = blockFile([line("X", 75, 24, dark), line("Y", 405, 72, blue)]);
		const run = await opened(first, []);
		const slow = gate();
		run.disk.writeGate = slow.promise;
		const saved = run.store.saveNow(blockId, pageOf(next));
		await vi.advanceTimersByTimeAsync(5);
		expect(run.disk.files.get(liveFile), "the write is still out").toBe(first);
		expect.soft(run.ed.loop(), "the loop is the block's, counts no contact and chooses nothing").toEqual({ counted: false, chosen: [] });
		run.disk.writeGate = null;
		slow.release();
		await saved;
		await run.settle();
		await expectBlockHolds(run, records(next), "after the write");
		expect(run.ed.loop()).toEqual({ counted: true, chosen: ["X"] });
		await expectWarmAndCold(run, records(next));
	});

	it("control, no direct write: a stroke in the block is saved and one Undo takes it back", async () => {
		const loads = blockLoads();
		const run = await opened(A, []);
		loads.from(run);
		const C = await draw(run.ed);
		expect(C, "the block takes the stroke").not.toBeNull();
		await run.settle();
		await expectBlockHolds(run, [C!], "after the stroke");
		expect(run.ed.depth()).toEqual({ undo: 1, redo: 0 });
		expect(undo(run.ed.v)).toBe(true);
		await run.settle();
		expect(loads.since().length, "the picture of each save is read at most once").toBeLessThanOrEqual(2);
		expect(loads.readsAfterWrite(), "the block's own saves start no read of its file").toBe(0);
		await expectWarmAndCold(run, []);
	});

	it("an editor save never shuts the pen and never starts a read of the block's file", async () => {
		const loads = blockLoads();
		const run = await opened(A, []);
		loads.from(run);
		const shut: string[] = [];
		const C = await draw(run.ed);
		expect(C, "the block takes the stroke").not.toBeNull();
		for (let i = 0; i < 40; i++) {
			if (blockPenClosed(blockId)) shut.push("after " + i * 50 + " ms");
			await vi.advanceTimersByTimeAsync(50);
		}
		await run.settle();
		expect(records(run.disk.files.get(liveFile)!), "the editor's save landed").toEqual([C!]);
		expect(shut, "the pen is never shut").toEqual([]);
		expect(loads.readsAfterWrite(), "no read of the block's file after the save").toBe(0);
		const D = await draw(run.ed);
		expect(D, "the next stroke is taken").not.toBeNull();
		await expectWarmAndCold(run, [C!, D!]);
	});
});

describe("Undo after Keep this version on an open block", () => {
	const original = blockFile([line("X", 75, 24, dark)]);
	const recoloured = blockFile([line("X", 75, 24, red)]);
	const moved = blockFile([line("X", 275, 48, red), { ...line("Y", 405, 72, blue) }], 168);

	it.each(["kept", "control"] as const)("%s: one Undo of a recolour made before", async (mode) => {
		const run = await opened(original, []);
		run.ed.recolour("X");
		await run.settle();
		expect(records(run.disk.files.get(liveFile)!)).toEqual(records(recoloured));
		expect(run.ed.depth()).toEqual({ undo: 1, redo: 0 });
		if (mode === "kept") {
			run.disk.externalWrite(otherFile, moved);
			await keepVersionB(run);
			await run.settle();
			expect(run.disk.files.get(liveFile)).toBe(moved);
			await expectBlockHolds(run, records(moved), "after the kept version's picture");
		}
		expect(undo(run.ed.v), "the key is taken").toBe(true);
		expect(run.ed.depth()).toEqual({ undo: 0, redo: 1 });
		const want = mode === "kept" ? moved : original;
		await run.settle();
		if (mode === "kept") expect.soft(run.disk.files.get(liveFile), "the kept version's file, to the byte").toBe(moved);
		await expectWarmAndCold(run, records(want));
	});
});

describe("Keep this version on a note's own ink, with a block of the note open", () => {
	it("control: the note's page is written, and the open block is as it was", async () => {
		const inkOf = (strokes: ReturnType<typeof line>[]): string => {
			const p = emptyPage(owner);
			p.surface = "inline";
			p.strokes = strokes;
			return serializePage(p);
		};
		const mine = inkOf([line("m", 40, 300, dark)]), theirs = inkOf([line("t", 40, 340, blue)]);
		const loads = blockLoads();
		const run = await opened(B, [[noteFile, mine], [noteOtherFile, theirs]]);
		loads.from(run);
		await keepVersionB(run);
		await run.settle();
		expect(namesIn(run.disk.files.get(noteFile)!)).toEqual(["t"]);
		expect(parsePage(run.disk.files.get(noteFile)!, owner).data.surface).toBe("inline");
		expect(loads.since(), "the block's file is not read again").toEqual([]);
		expect(run.disk.files.get(liveFile)).toBe(B);
		await expectBlockHolds(run, records(B), "after the note's version is kept");
		const C = await draw(run.ed);
		expect(C, "the block takes the stroke").not.toBeNull();
		await expectWarmAndCold(run, [...records(B), C!]);
	});
});

describe("Recover ink with a block open", () => {
	const older = blockFile([line("older", 200, 60, blue)]);
	const copies: Array<[string, string]> = [
		[".handwriting/" + blockId + ".conflict-resolved-123.json", older],
		[".handwriting/trash/" + blockId + ".deleted-123.json", older],
	];

	async function listOverOpenBlock(buttons: (texts: string[]) => void): Promise<void> {
		const loads = blockLoads();
		const run = await opened(B, copies);
		const before = new Map(run.disk.files);
		loads.from(run);
		run.commands.get("find-orphaned-ink")!.callback();
		await until(() => ui.open, "the list opens");
		expect(ui.text.filter((t) => t === "Deck"), "both copies of the block's page are listed, under the note's name").toHaveLength(2);
		buttons(ui.buttons.map((b) => b.text));
		ui.modal!.close();
		await run.settle();
		expect(run.disk.files, "the list wrote nothing").toEqual(before);
		expect(loads.since(), "the block's file is not read again").toEqual([]);
		await expectBlockHolds(run, records(B), "after the list");
		const C = await draw(run.ed);
		expect(C, "the block takes the stroke").not.toBeNull();
		await expectWarmAndCold(run, [...records(B), C!]);
	}

	it.each([FIND_INK_WORDS.restore])("control: the list offers no %s for a copy of the open block's page, and the block is as it was", async (button) => {
		await listOverOpenBlock((texts) => expect(texts).not.toContain(button));
	});

	it("the list offers New note for each copy of the open block's page, and the block is as it was", async () => {
		await listOverOpenBlock((texts) => expect(texts.filter((t) => t === RECOVER_WORDS.newNote), "one New note for each copy").toHaveLength(2));
	});
});

describe("the store gives up on a direct write of an open block", () => {
	it.each(["saveNow", "schedule"] as const)("store.%s fails four times: the pen works again, and the strokes from before and after land on the next good save", async (how) => {
		const run = await opened(A, []);
		const errors: unknown[][] = [];
		run.store.onWriteError = (...told) => errors.push(told);
		const tmp = run.store.saveTmpFor(liveFile);
		const write = run.disk.write.bind(run.disk);
		let faults = 0;
		run.disk.write = async (path: string, text: string) => {
			if (path === tmp && faults < 4) {
				faults++;
				throw new Error("the disk refused the write");
			}
			return write(path, text);
		};
		expect(run.ed.pen.down(), "the pen is down in the block").toBe(true);
		await run.ed.pen.moves();
		if (how === "saveNow") await run.store.saveNow(blockId, pageOf(B));
		else run.store.schedule(blockId, pageOf(B));
		await vi.advanceTimersByTimeAsync(40);
		const before = run.ed.pen.up();
		expect(before, "the line the screen showed is taken").not.toBeNull();
		await until(() => faults === 4 && errors.length === 1, "the store gives up after four tries", 10_000);
		expect(run.disk.files.get(liveFile), "nothing was written").toBe(A);
		await until(() => !blockPenClosed(blockId), "the pen opens again", 2000);
		const after = await draw(run.ed);
		expect(after, "the block takes the next stroke").not.toBeNull();
		await expectWarmAndCold(run, [...records(B), before!, after!]);
		expect(errors, "the save-failed notice once, and nothing more").toHaveLength(1);
		expect(ui.notices).toEqual([]);
	});
});

describe("the read after a direct write fails once", () => {
	function failNextRead(run: Mounted, text: string): () => number {
		const read = run.disk.read.bind(run.disk);
		let faults = 0;
		run.disk.read = async (path: string) => {
			if (faults === 0 && path === liveFile && run.disk.files.get(path) === text && new Error().stack?.includes("PageStoreLoad")) {
				faults++;
				throw new Error("the disk could not read the file");
			}
			return read(path);
		};
		return () => faults;
	}

	it.each([
		["Keep this version, the picture's write slow", "keep", "slow"],
		["store.saveNow, the picture's write slow", "saveNow", "slow"],
		["store.saveNow, the note's id late and back before the pen", "saveNow", "late"],
	] as const)("%s: the pen opens on the written page, and the first stroke is kept", async (_name, how, wait) => {
		const run = await opened(A, how === "keep" ? undefined : []);
		const faults = failNextRead(run, B);
		if (how === "keep") await keepVersionB(run, () => (run.slow.armed = true));
		else {
			if (wait === "slow") run.slow.armed = true;
			else run.late.metadata = true;
			await run.store.saveNow(blockId, pageOf(B));
		}
		expect(run.disk.files.get(liveFile)).toBe(B);
		await until(() => faults() === 1 && !blockPenClosed(blockId), "the read failed once and the pen is back", 2000);
		if (wait === "late") {
			await until(() => run.pictureWaiting(), "the picture waits for the note's id");
			await vi.advanceTimersByTimeAsync(15);
			run.late.metadata = false;
		}
		expect(run.disk.files.get(picture), "the picture is still the old page's").toBe(await pictureOf(A));
		expect(liveBlockPage(blockId)?.strokes.map((s) => s.id), "the pen is on the written page").toEqual(["b"]);
		const C = await draw(run.ed);
		expect(C, "the line the screen showed is kept at the lift").not.toBeNull();
		if (wait === "slow") run.slow.waiting!();
		await expectWarmAndCold(run, [...records(B), C!]);
		expect(ui.notices).toEqual([]);
	});
});

describe("the read after Keep this version does not read the kept file", () => {
	const damaged = B.slice(0, Math.floor(B.length / 2));
	const E = blockFile([line("e", 175, 48, blue)]);
	const fromLoad = () => !!new Error().stack?.includes("PageStoreLoad");

	function atTheReadOfB(run: Mounted, instead: () => Promise<string>): () => number {
		const read = run.disk.read.bind(run.disk);
		let runs = 0;
		run.disk.read = async (path: string) => {
			if (runs === 0 && path === liveFile && run.disk.files.get(path) === B && fromLoad()) {
				runs++;
				return instead();
			}
			return read(path);
		};
		return () => runs;
	}

	function afterTheLoadOfB(then: (store: PageStore, again: () => Promise<unknown>) => Promise<void>): () => number {
		const real = PageStore.prototype.load;
		let runs = 0;
		vi.spyOn(PageStore.prototype, "load").mockImplementation(async function (this: PageStore, id, options) {
			const got = await real.call(this, id, options);
			if (runs === 0 && id === blockId && got && typeof this.readStamps.get(got.data) === "string" && got.data.strokes.map((s) => s.id).join() === "b") {
				runs++;
				await then(this, () => real.call(this, blockId, { reloadRead: true }));
			}
			return got;
		});
		return () => runs;
	}

	async function strokesKept(run: Mounted, met: () => number, on: string): Promise<void> {
		await until(() => met() === 1 && !blockPenClosed(blockId), "the read met it once and the pen is back", 3000);
		expect.soft(liveBlockPage(blockId)?.strokes.map((s) => s.id), "the pen is on the page shown").toEqual(namesIn(on));
		expect(run.disk.files.get(picture), "the picture is still the old page's").toBe(await pictureOf(A));
		const C = await draw(run.ed);
		expect(C, "the line the screen showed is kept at the lift").not.toBeNull();
		if (on === B) {
			const asked = vi.spyOn(run.store, "load");
			run.slow.waiting!();
			await until(() => asked.mock.calls.some(([id]) => id === blockId), "the block reads the page of its new picture", 200);
			await vi.advanceTimersByTimeAsync(20);
			expect(run.store.hasQueuedWrite(blockId), "that read met C's save still waiting").toBe(true);
		} else {
			expect(run.slow.waiting, "no picture of B is written").toBeNull();
			run.slow.armed = false;
		}
		const D = await draw(run.ed);
		expect(D, "the next line the screen showed is kept at the lift").not.toBeNull();
		await expectWarmAndCold(run, [...records(on), C!, D!]);
	}

	it("the read fails, and the block's read of its new picture meets the next stroke's save: the strokes after it are kept", async () => {
		const run = await opened();
		const met = atTheReadOfB(run, async () => {
			throw new Error("the disk could not read the file");
		});
		await keepVersionB(run, () => (run.slow.armed = true));
		await strokesKept(run, met, B);
		expect(ui.notices).toEqual([]);
	});

	it("the file is damaged when read: the pen opens on the kept version, and the damaged file is kept as a separate copy", async () => {
		const run = await opened();
		const conflicts: string[] = [];
		run.store.onConflict = (id, path) => conflicts.push(id + " " + path);
		const keep = gate();
		const met = atTheReadOfB(run, async () => {
			await keep.promise;
			run.disk.externalWrite(liveFile, damaged);
			return damaged;
		});
		await keepVersionB(run, () => (run.slow.armed = true));
		keep.release();
		await strokesKept(run, met, B);
		const copies = [...run.disk.files].filter(([path, text]) => path.startsWith(".handwriting/" + blockId + ".conflict-") && text === damaged);
		expect(copies, "the damaged file is kept once, to the byte").toHaveLength(1);
		expect(conflicts, "the separate copy is announced once").toEqual([blockId + " " + copies[0]![0]]);
		const cold = await coldOpen(run);
		cold.commands.get("find-orphaned-ink")!.callback();
		await until(() => ui.open, "the list opens");
		expect(ui.text.filter((t) => t === "Deck"), "Recover ink lists the copy, under the note's name").toHaveLength(2);
		expect(ui.text.filter((t) => t === '1 stroke · from a handwriting block in the note "Deck"'), "the copy of B Keep this version leaves").toHaveLength(1);
		expect(ui.text.filter((t) => t === FIND_INK_RULE_WORDS.unreadable), "the damaged copy").toHaveLength(1);
		ui.modal!.close();
		expect(cold.disk.files.get(copies[0]![0]), "the copy is still there after a cold open").toBe(damaged);
		cold.close();
	});

	it("the file is gone when read: the pen opens on the kept version, and the next save writes it again", async () => {
		const run = await opened();
		const keep = gate();
		const exists = run.disk.exists.bind(run.disk);
		let gone = 0;
		run.disk.exists = async (path: string) => {
			if (gone === 0 && path === liveFile && run.disk.files.get(path) === B && fromLoad()) {
				gone++;
				await keep.promise;
				run.disk.files.delete(path);
				run.disk.mtimes.delete(path);
			}
			return exists(path);
		};
		await keepVersionB(run, () => (run.slow.armed = true));
		keep.release();
		await strokesKept(run, () => gone, B);
		expect(ui.notices).toEqual([]);
	});

	it("a later read of the file fails before the read is taken: the pen opens on the kept version", async () => {
		const met = afterTheLoadOfB(async (store, again) => {
			const disk = store.app.vault.adapter as unknown as { read(path: string): Promise<string> };
			const read = disk.read;
			disk.read = async (path: string) => {
				disk.read = read;
				throw new Error("the disk could not read " + path);
			};
			await again();
		});
		const run = await opened();
		await keepVersionB(run, () => (run.slow.armed = true));
		await strokesKept(run, met, B);
		expect(ui.notices).toEqual([]);
	});

	it("a later read of the file finds another version before the read is taken: the pen stays shut until the block reads that version, and opens on it", async () => {
		const met = afterTheLoadOfB(async (store, again) => {
			(store.app.vault.adapter as unknown as Mounted["disk"]).externalWrite(liveFile, E);
			await again();
		});
		const run = await opened();
		await keepVersionB(run, () => (run.slow.armed = true));
		await strokesKept(run, met, E);
		expect(ui.notices).toEqual([]);
	});
});

describe("a pen-down in a drawn block while the note's id cannot be read", () => {
	function tap(ed: Pane, x: number, y: number): { inBlock: boolean; paints: string[]; steps: string[] } {
		const paints: string[] = [], steps: string[] = [];
		const skip = () => {};
		const ctx = new Proxy({ canvas: { width: 800, height: 500 } } as Record<string | symbol, unknown>, { get: (o, k) => o[k] ?? skip });
		const own = ed.tip as unknown as Record<string, unknown>;
		const stubs: Record<string, unknown> = {
			penStyle: { ...DEFAULT_PEN }, startFrameTicker: skip, stopFrameTicker: skip, ensurePenTools: skip, allocateWet: skip,
			dressTail: skip, probeSample: skip, selectionContactAt: () => null, releaseHeldFontRef: () => 1, oweNoteMoveAtLift: skip,
			extentHoldsStore: () => false, anchorNewInk: skip, updateHandwritingPageClass: skip, markCommittedPaint: skip,
			committedCtxFor: () => ctx, committedBacking: 1, highlightWetCanvas: { setCssStyles: skip }, updateExtent: skip,
			repaintPath: skip, updateLayers: skip,
			wet: { beginStroke: () => paints.push("note wet"), clearStroke: () => paints.push("note wet cleared"), contactHalfWidth: () => 1 },
			tail: { clear: skip, prepareLive: skip, drawHead: () => paints.push("note head") },
			dispatchInk: (op: { type: string; path: string }) => steps.push(op.type + " " + op.path),
		};
		const was = new Map(Object.keys(stubs).map((k) => [k, Object.prototype.hasOwnProperty.call(own, k) ? { value: own[k] } : null]));
		Object.assign(own, stubs);
		const tip = ed.tip as unknown as { penDown(s: unknown, ev: unknown): void; penUp(ev: unknown): void };
		const ev = { type: "pointerdown", pointerType: "pen", clientX: x, clientY: y, buttons: 1, button: 0 };
		try {
			tip.penDown({ x, y, pressure: 0.5, timestamp: 15, tiltX: 0, tiltY: 0 }, ev);
			const inBlock = ed.pen.inBlock;
			tip.penUp({ ...ev, type: "pointerup", buttons: 0 });
			return { inBlock, paints, steps };
		} finally {
			for (const [k, held] of was) {
				if (held) own[k] = held.value;
				else delete own[k];
			}
		}
	}

	function writeB(run: Mounted, how: "schedule" | "saveNow"): () => void {
		if (how === "schedule") {
			run.store.schedule(blockId, pageOf(B));
			return () => {};
		}
		const held = gate();
		run.disk.writeGate = held.promise;
		void run.store.saveNow(blockId, pageOf(B));
		return () => {
			run.disk.writeGate = null;
			held.release();
		};
	}

	function nothingDrawn(run: Mounted, got: ReturnType<typeof tap>): void {
		expect.soft(got.inBlock, "the block takes the contact").toBe(true);
		expect.soft(got.paints, "nothing is drawn on the note").toEqual([]);
		expect.soft(got.steps, "no step is made").toEqual([]);
		expect.soft(run.ed.pen.wet(), "nothing is left wet in the block").toEqual([]);
		expect(inlineInk.strokes(note), "the note took no ink").toEqual([]);
	}

	it.each(["schedule", "saveNow"] as const)("store.%s, the block shut: a tap on it draws nothing, in the block or on the note", async (how) => {
		const run = await opened(A, []);
		const go = writeB(run, how);
		await vi.advanceTimersByTimeAsync(5);
		expect(blockPenClosed(blockId), "the block is shut").toBe(true);
		run.late.metadata = true;
		expect(run.ed.screen().drawn, "the block is still drawn").toBe(1);
		const got = tap(run.ed, 362, 58);
		run.late.metadata = false;
		go();
		nothingDrawn(run, got);
		await until(() => run.disk.files.get(liveFile) === B && !blockPenClosed(blockId), "the page is written and the pen is back", 2000);
		await expectWarmAndCold(run, records(B));
		expect(run.disk.files.has(noteFile), "no note ink file").toBe(false);
	});

	it("no direct write: a tap on the block draws nothing, and once the id is read the block takes the next stroke", async () => {
		const run = await opened(A, []);
		run.late.metadata = true;
		expect(run.ed.screen().drawn, "the block is still drawn").toBe(1);
		const got = tap(run.ed, 362, 58);
		run.late.metadata = false;
		nothingDrawn(run, got);
		const C = await draw(run.ed);
		expect(C, "the block takes the stroke").not.toBeNull();
		await expectWarmAndCold(run, [C!]);
		expect(run.disk.files.has(noteFile), "no note ink file").toBe(false);
	});

	it("control: the id is back before the tap on the shut block: nothing is drawn", async () => {
		const run = await opened(A, []);
		const go = writeB(run, "schedule");
		await vi.advanceTimersByTimeAsync(5);
		run.late.metadata = true;
		await vi.advanceTimersByTimeAsync(1);
		run.late.metadata = false;
		const got = tap(run.ed, 362, 58);
		go();
		nothingDrawn(run, got);
		await expectWarmAndCold(run, records(B));
		expect(run.disk.files.has(noteFile), "no note ink file").toBe(false);
	});

	it("control: a tap below the block, on the note, inks the note", async () => {
		const run = await opened(A, []);
		const go = writeB(run, "schedule");
		await vi.advanceTimersByTimeAsync(5);
		run.late.metadata = true;
		const { inBlock, paints, steps } = tap(run.ed, 362, 250);
		run.late.metadata = false;
		go();
		expect(inBlock, "the block does not take it").toBe(false);
		expect(paints, "the note draws the tap").toContain("note head");
		expect(steps, "one step on the note").toEqual(["add " + note]);
		expect(inlineInk.strokes(note), "the note holds the dot").toHaveLength(1);
		await expectWarmAndCold(run, records(B));
		expect(namesIn(run.disk.files.get(noteFile)!), "the note's ink file holds the dot").toHaveLength(1);
	});
});

describe("a block whose read comes back refused", () => {
	async function refusedStroke(run: Mounted): Promise<void> {
		expect.soft(run.ed.pen.down(), "the block counts no contact down").toBe(false);
		expect.soft(run.ed.pen.inBlock, "the pen-down is the block's, not the note's").toBe(true);
		await run.ed.pen.moves();
		expect.soft(run.ed.pen.wet(), "nothing is drawn wet in the block").toEqual([]);
		expect.soft(run.ed.pen.up(), "the lift adds nothing").toBeNull();
		expect(inlineInk.strokes(note), "the note took no ink").toEqual([]);
	}

	it("a read of the open block comes back refused: a pen-down in it draws nothing, the block reads again, and the next stroke is kept", async () => {
		const run = await opened(B, []);
		const read = beginBlockRead(blockId, undefined, run.store.removals?.get(blockId) ?? 0, (id, p, base) => run.store.keepWaitingBlock(id, p, base));
		finishBlockRead(blockId, read, null);
		await refusedStroke(run);
		await run.settle();
		const D = await draw(run.ed);
		expect(D, "the block takes the next stroke").not.toBeNull();
		await expectWarmAndCold(run, [...records(B), D!]);
		expect(run.disk.files.has(noteFile), "no note ink file").toBe(false);
	});

	it("a read out while a stroke is drawn comes back refused: the stroke waits, a pen-down draws nothing, and once the block reads again both strokes are kept", async () => {
		const run = await opened(B, []);
		const read = beginBlockRead(blockId, undefined, run.store.removals?.get(blockId) ?? 0, (id, p, base) => run.store.keepWaitingBlock(id, p, base));
		const C = await draw(run.ed);
		expect(C, "the block takes the stroke while the read is out").not.toBeNull();
		finishBlockRead(blockId, read, null);
		await refusedStroke(run);
		await run.settle();
		const D = await draw(run.ed);
		expect(D, "the block takes the next stroke").not.toBeNull();
		await expectWarmAndCold(run, [...records(B), C!, D!]);
		expect(run.disk.files.has(noteFile), "no note ink file").toBe(false);
	});
});

describe("an edit held across a direct write that the read cannot join", () => {
	function long(name: string, x: number, y: number, color: string): InkStroke {
		const s = strokeFrom(name, Array.from({ length: 13 }, (_, i) => ({ x: x + i * 5, y: y + (i % 2) })));
		const points = s.points.map((p) => ({ ...p, pressure: 0.6 }));
		return { ...s, points, color, width: 2.2, bbox: computeBBox(points, 4.4) };
	}
	const first = blockFile([long("X", 75, 24, dark)]);
	const kept = blockFile([long("X", 275, 48, red), line("Y", 405, 72, blue)], 168);
	const xOf = (text: string) => pageOf(text).strokes.find((s) => s.id === "X");

	async function heldAcross(begin: (run: Mounted) => () => Promise<void> | void, edited: (live: string) => void): Promise<void> {
		const run = await opened(first, []);
		const conflicts: string[] = [];
		run.store.onConflict = (id, path) => conflicts.push(id + " " + path);
		const end = begin(run);
		await run.store.saveNow(blockId, pageOf(kept));
		await vi.advanceTimersByTimeAsync(25);
		expect(run.disk.files.get(liveFile), "the page is written").toBe(kept);
		await end();
		await run.settle();
		const copies = [...run.disk.files].filter(([path]) => path.startsWith(".handwriting/" + blockId + ".conflict-"));
		expect.soft(copies.filter(([, text]) => text === kept).map(([path]) => path), "version B is kept as a separate copy, to the byte").toHaveLength(1);
		const copy = copies.find(([, text]) => text === kept)?.[0];
		expect.soft(conflicts, "the separate copy is announced once").toEqual(copy ? [blockId + " " + copy] : ["a copy of B"]);
		const live = run.disk.files.get(liveFile)!;
		expect(live, "the live file holds the edit, not B").not.toBe(kept);
		edited(live);
		await expectBlockHolds(run, records(live), "warm");
		run.commands.get("find-orphaned-ink")!.callback();
		await until(() => ui.open, "the list opens");
		expect.soft(ui.text.filter((t) => t === "Deck"), "Recover ink lists the copy, under the note's name").toHaveLength(1);
		ui.modal!.close();
		const cold = await coldOpen(run);
		await expectBlockHolds(cold, records(live), "after a cold open");
		expect(cold.disk.files.get(copy ?? "no copy")).toBe(kept);
		cold.close();
	}

	afterEach(() => setEraserWholeStrokes(true));

	it("a partial erase of X", async () => {
		setEraserWholeStrokes(false);
		await heldAcross((run) => {
			const eraser = run.ed.eraser([[105, 25]]);
			return () => expect(eraser.lift(), "the eraser took ink").toBe(true);
		}, (live) => {
			const names = namesIn(live);
			expect(names, "X is cut: B's X is not in the live file").not.toContain("X");
			expect(names.filter((n) => n !== "Y").length, "two pieces of the dark X").toBe(2);
		});
	});

	it("an erase of X", async () => {
		setEraserWholeStrokes(true);
		await heldAcross((run) => {
			const eraser = run.ed.eraser([[105, 25]]);
			return () => expect(eraser.lift(), "the eraser took ink").toBe(true);
		}, (live) => expect(namesIn(live), "X is erased").toEqual(["Y"]));
	});

	it("a lasso move of X", async () => {
		await heldAcross((run) => {
			expect(run.ed.loop().chosen).toEqual(["X"]);
			const grab = run.ed.grab(100, 26, 20, 10);
			return () => grab.lift();
		}, (live) => {
			const x = xOf(live)!;
			expect(x.color, "the moved X is the dark one").toBe(dark);
			expect(x.points[0]!.x, "moved from where it was, not where B has it").toBeCloseTo(95, 0);
		});
	});

	it("a recolour of X", async () => {
		await heldAcross((run) => {
			expect(run.ed.loop().chosen).toEqual(["X"]);
			const slow = gate();
			run.disk.writeGate = slow.promise;
			queueMicrotask(() => {
				expect(run.ed.overlay.recolourInk(run.ed.overlay.selection.strokeIds, "pen", blue)).toBe(true);
				run.disk.writeGate = null;
				slow.release();
			});
			return () => {};
		}, (live) => {
			const x = xOf(live)!;
			expect(x.color, "X has the colour pressed").toBe(blue);
			expect(x.points[0]!.x, "X where it was").toBeCloseTo(75, 0);
		});
	});
});

afterEach(() => expect(ui.open).toBe(false));

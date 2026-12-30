import { afterEach, describe, expect, it, vi } from "vitest";
import { inlineInk } from "../inline/InkOverlay";
import { refuseCopyInput } from "../inline/InlineInkStorePersist";
import { emptyPage, serializePage } from "../model/PageData";
import {
	A, B, ID, endSessions, idOf, inTurn, inkFiles, page, start, stroke, strokesOf, vaultWith,
	type Session, type Shown, type Vault,
} from "./copiedBlocksRig.test.util";

const shown = vi.hoisted((): { file: unknown; notices: string[] } => ({ file: null, notices: [] }));
vi.mock("obsidian", async (original) => {
	const { StateField } = await import("@codemirror/state");
	class Notice {
		constructor(message: string) {
			shown.notices.push(message);
		}
	}
	return {
		...(await original<object>()),
		Notice,
		editorInfoField: StateField.define({ create: () => ({ file: shown.file }), update: (v) => v }),
		editorLivePreviewField: StateField.define({ create: () => true, update: (v) => v }),
	};
});
const pane = shown as Shown;

afterEach(() => {
	endSessions();
	shown.notices.length = 0;
	shown.file = null;
});

const LOCKED = 'Handwriting: this note and "Original.md" carry the same handwriting-page-id, so they point at the same ink file. Ink on both is read-only until that is resolved. Delete the handwriting-page-id line from the copy (its next stroke gets a fresh id), or delete one of the notes.';
const WHOLE = [
	{ block: "own.block1", line: "Second paragraph." },
	{ block: "own.block2", line: "Third paragraph." },
	{ block: "own.block3", line: "end" },
];
type How = "the second look" | "the read";
const HOWS: How[] = ["the second look", "the read"];
const CASES: [string, boolean, How][] = [true, false].flatMap((blocks) => HOWS.map((how): [string, boolean, How] => [blocks ? "a note with blocks" : "a note without blocks", blocks, how]));
const vaultOf = (blocks: boolean): Promise<Vault> => vaultWith(pane, blocks ? {} : { over: [] });

const asker = (): string => /PageStore\w*(?=\.ts)/.exec(new Error().stack ?? "")?.[0] ?? "";

function refuse(s: Session, how: How, { id = ID, wait = 0, instead }: { id?: string; wait?: number; instead?: () => void } = {}): { on: boolean; hits: number } {
	const state = { on: true, hits: 0 };
	s.step = (op, path) => {
		if (!state.on || path !== page(id) || op !== (how === "the read" ? "read" : "exists") || asker() !== "PageStoreRemove") return;
		state.hits++;
		if (instead) return instead();
		return new Promise<void>((_, stop) => void (wait ? setTimeout(() => stop(new Error("EBUSY")), wait) : stop(new Error("EBUSY"))));
	};
	return state;
}

async function lockedCopy(v: Vault, how: How): Promise<{ s: Session; state: { on: boolean; hits: number } }> {
	const s = start(v, pane), files = new Map(v.files);
	const state = refuse(s, how);
	s.put(B, v.texts.get(A)!);
	await s.settle();
	expect(state.hits, "premise: the disk refused it").toBe(1);
	expect(inlineInk.isDuplicateLocked(B), "the copy is locked").toBe(true);
	expect(shown.notices, "it says so, in the old words").toEqual([LOCKED]);
	expect(idOf(v, B), "its id line is as it came").toBe(ID);
	expect(v.files, "no file was written, moved or taken away").toEqual(files);
	return { s, state };
}

async function expectWhole(s: Session, path: string, blocks: boolean, loose = ["loose"]): Promise<string> {
	const id = idOf(s.v, path);
	expect.soft(id, `${path} has an id of its own`).not.toBe(ID);
	expect.soft(inlineInk.isDuplicateLocked(path), `${path} is locked`).toBe(false);
	expect.soft(strokesOf(s.v, id), `${path}: its loose ink`).toEqual(loose);
	expect.soft(await s.draws(path), `${path}: an editor draws its blocks`).toEqual(blocks ? WHOLE : []);
	if (blocks) expect.soft([1, 2, 3].map((n) => strokesOf(s.v, `${id}.block${n}`)), `${path}: its blocks' ink`).toEqual([["ink1"], ["ink2"], ["ink3"]]);
	return id;
}

describe("the original's ink file refused while the copy is made", () => {
	it.each(CASES)("%s (blocks: %s), %s refused once: locked with the old message and nothing written; whole at the next opening", async (_what, blocks, how) => {
		const v = await vaultOf(blocks), before = new Map(v.files), { s, state } = await lockedCopy(v, how);
		state.on = false;
		s.openPane(B).close();
		await s.settle();
		await expectWhole(s, B, blocks);
		expect(await s.recover(), "Ink recovery lists nothing").toEqual([]);
		expect(new Map([...before.keys()].map((f) => [f, v.files.get(f)])), "every file of the original").toEqual(before);
	});

	it.each(CASES)("%s (blocks: %s), %s refused once, Obsidian ended and started again: whole", async (_what, blocks, how) => {
		const v = await vaultOf(blocks), before = new Map(v.files), { s } = await lockedCopy(v, how);
		s.end();
		const again = start(v, pane);
		await again.settle();
		await expectWhole(again, B, blocks);
		expect(await again.recover(), "Ink recovery lists nothing").toEqual([]);
		expect(new Map([...before.keys()].map((f) => [f, v.files.get(f)])), "every file of the original").toEqual(before);
	});

	it.each(CASES)("%s (blocks: %s), %s refused at every opening: it stays locked, says so at a pen try, nothing piles up, and the original opens and saves as always", async (_what, blocks, how) => {
		const v = await vaultOf(blocks), { s, state } = await lockedCopy(v, how), files = new Map(v.files);
		for (let i = 1; i <= 6; i++) {
			const copy = s.openPane(B), said = shown.notices.length;
			await s.settle(11000);
			expect.soft(inlineInk.isDuplicateLocked(B), `opening ${i}`).toBe(true);
			expect.soft(copy.blocks(), `opening ${i}: no block drawn`).toEqual([]);
			expect.soft(refuseCopyInput(inlineInk, B), `opening ${i}: the pen is refused`).toBe(true);
			expect.soft(shown.notices.slice(said), `opening ${i}: the message`).toEqual([LOCKED]);
			copy.close();
			s.index(B);
			await s.settle(1000);
		}
		expect(state.hits, "premise: it was tried again").toBeGreaterThan(3);
		expect(v.files, "every file").toEqual(files);
		const own = s.openPane(A);
		await s.settle();
		expect(own.blocks()).toEqual(blocks ? WHOLE : []);
		inlineInk.commitGesture(A, [stroke("later", 200)]);
		await s.settle();
		own.close();
		expect(strokesOf(v, ID), "the original saves").toEqual(["loose", "later"]);
		expect(inkFiles(v)).toEqual([...files.keys()].filter((f) => f.startsWith(".handwriting/")).sort());
		state.on = false;
		s.index(B);
		await s.settle();
		await expectWhole(s, B, blocks);
		expect(strokesOf(v, ID), "the original").toEqual(["loose", "later"]);
	});

	it.each(CASES)("%s (blocks: %s), the ink file taken away between the two looks (%s): locked with nothing written, and the next opening goes on with no ink, as for a note without any", async (_what, blocks, how) => {
		const v = await vaultOf(blocks), s = start(v, pane), gone = (): void => void v.files.delete(page(ID));
		const state = refuse(s, how, { instead: gone });
		s.put(B, v.texts.get(A)!);
		await s.settle();
		expect(state.hits, "premise").toBe(1);
		expect(inlineInk.isDuplicateLocked(B)).toBe(true);
		expect(idOf(v, B)).toBe(ID);
		const files = new Map(v.files);
		s.openPane(B).close();
		await s.settle();
		expect(inlineInk.isDuplicateLocked(B)).toBe(false);
		const id = idOf(v, B);
		expect(id).not.toBe(ID);
		expect(strokesOf(v, id) ?? [], "no ink is made up").toEqual([]);
		expect(new Map([...v.files].filter(([f]) => f !== page(id))), "every other file").toEqual(files);
		inlineInk.commitGesture(B, [stroke("new", 200)]);
		await s.settle();
		expect(strokesOf(v, id)).toEqual(["new"]);
	});

	async function expectOneRow(v: Vault, before: Map<string, string>, blocks: boolean, say: string): Promise<void> {
		const kept = inkFiles(v).filter((f) => v.files.get(f)!.includes('"waits"'));
		expect.soft(kept, `${say}: one file has the stroke`).toHaveLength(1);
		expect.soft(new Map([...v.files].filter(([f]) => before.has(f) || !kept.includes(f))), `${say}: every other file`).toEqual(before);
		const again = start(v, pane);
		await again.settle();
		expect.soft(await again.recover(), `${say}: Ink recovery`).toEqual(kept);
		await expectWhole(again, B, blocks);
		again.end();
	}
	const SCENES = [true, false].flatMap((blocks) => [1, 5].flatMap((ms) => [true, false].flatMap((all) => [true, false].map((atOnce): [boolean, number, boolean, boolean] => [blocks, ms, all, atOnce]))));

	it.each(SCENES)("every read of it refused, a stroke drawn on the copy at each moment and a normal close (blocks: %s, %i ms a step, for the open copy too: %s, the copy opened at once: %s): the stroke is in one page of its own that Ink recovery lists, every other file is as it was, and the next start makes the copy whole", async (blocks, ms, all, atOnce) => {
		let drawn = 0;
		for (const at of [0, 1, 2, 3, 4, 6, 10, 15, 20, 25, 30, 40]) for (const after of [20, 1000]) {
			const v = await vaultOf(blocks), s = start(v, pane), before = new Map(v.files), say = `drawn after ${at}, closed ${after} later`;
			s.step = inTurn(ms, { fails: (op, path) => (op === "read" && path === page(ID) && (all || asker() === "PageStoreRemove") ? ms : undefined) });
			s.put(B, v.texts.get(A)!);
			if (!atOnce) await vi.advanceTimersByTimeAsync(21);
			s.openPane(B);
			await vi.advanceTimersByTimeAsync(at);
			if (refuseCopyInput(inlineInk, B)) break;
			drawn++;
			inlineInk.commitGesture(B, [stroke("waits", 300)]);
			await vi.advanceTimersByTimeAsync(after);
			if (after === 1000) expect.soft(inlineInk.isDuplicateLocked(B), `${say}: the copy is locked`).toBe(true);
			await s.quit();
			await expectOneRow(v, before, blocks, say);
		}
		expect(drawn, "premise: there is time to draw").toBeGreaterThan(4);
	});

	async function onceRefused(blocks: boolean, id: string, at: number, change: (v: Vault) => void = () => undefined) {
		const v = await vaultOf(blocks), s = start(v, pane);
		change(v);
		s.openPane(A);
		await s.settle(3000);
		const before = new Map(v.files);
		let hits = 0;
		s.step = inTurn(5, { fails: (op, path) => (op === "read" && path === page(id) && hits++ === 0 ? 5 : undefined) });
		s.put(B, v.texts.get(A)!);
		s.openPane(B);
		await vi.advanceTimersByTimeAsync(at);
		inlineInk.commitGesture(B, [stroke("waits", 300)]);
		return { v, s, before, hits: () => hits };
	}
	const ENDS: [string, number, boolean][] = [["an ordinary close as soon as Obsidian has read the copy", 0, false], ["an ordinary close after 2 s", 2000, false], ["an ordinary close after 20 s", 20_000, false], ["an end by force after 2 s", 2000, true], ["an end by force after 20 s", 20_000, true]];
	it.each([true, false].flatMap((blocks) => ENDS.map(([what, after, force]): [string, boolean, number, boolean] => [what, blocks, after, force])))("one read of it refused, the first since the copy came, the copy opened at once, and %s (blocks: %s): the original is byte for byte as it was, and the stroke is in one page of its own that Ink recovery lists, or on the copy when the close came first", async (_what, blocks, after, force) => {
		for (const at of [0, 1, 2, 4, 6, 10, 15]) {
			const { v, s, before, hits } = await onceRefused(blocks, ID, at), say = `drawn after ${at}`;
			await s.settle(Math.max(after, 21 - at));
			if (after > 0) expect.soft([hits() > 0, inlineInk.isDuplicateLocked(B)], `${say}: premise, refused and locked`).toEqual([true, true]);
			if (force) s.end();
			else await s.quit();
			if (after > 0) await expectOneRow(v, before, blocks, say);
			else {
				expect.soft(v.files.get(page(ID)), `${say}: the original's page`).toBe(before.get(page(ID)));
				expect.soft(inkFiles(v).filter((f) => v.files.get(f)!.includes('"waits"')), `${say}: one file has the stroke`).toHaveLength(1);
				endSessions();
			}
		}
	});

	it.each([true, false].flatMap((blocks) => [false, true].map((away) => [blocks, away])))("it was there and is not found at the second look, a stroke waits on the open copy, and an ordinary close after 2 s (blocks: %s, away till after the close: %s): nothing is written under the original's id, and the stroke is in one page of its own", async (blocks, away) => {
		let drawn = 0;
		for (const at of [0, 4, 10, 15, 21]) {
			const v = await vaultOf(blocks), s = start(v, pane), before = new Map(v.files), say = `drawn after ${at}`;
			await s.settle(3000);
			const state = refuse(s, "the second look", { instead: away ? (): void => void v.files.delete(page(ID)) : undefined });
			s.put(B, v.texts.get(A)!);
			s.openPane(B);
			await vi.advanceTimersByTimeAsync(at);
			if (refuseCopyInput(inlineInk, B)) break;
			drawn++;
			inlineInk.commitGesture(B, [stroke("waits", 300)]);
			await s.settle(2000);
			expect.soft([state.hits, inlineInk.isDuplicateLocked(B)], `${say}: premise, not found and locked`).toEqual([1, true]);
			state.on = false;
			await s.quit();
			expect.soft(v.files.get(page(ID)), `${say}: the original's page`).toBe(away ? undefined : before.get(page(ID)));
			v.files.set(page(ID), before.get(page(ID))!);
			await expectOneRow(v, before, blocks, say);
		}
		expect(drawn, "premise: there is time to draw").toBeGreaterThan(3);
	});

	it.each([true, false])("one read of it refused, the copy closed and opened again in the same session (blocks: %s): it is whole, with the stroke on it, and the original is as it was", async (blocks) => {
		const { v, s, before } = await onceRefused(blocks, ID, 4);
		await s.settle(5000);
		expect(inlineInk.isDuplicateLocked(B), "premise: locked").toBe(true);
		s.openPane(B);
		await s.settle();
		expect(inlineInk.isDuplicateLocked(B)).toBe(false);
		expect(idOf(v, B)).not.toBe(ID);
		expect(strokesOf(v, idOf(v, B))).toEqual(["loose", "waits"]);
		expect(new Map([...v.files].filter(([f]) => before.has(f))), "the original's files").toEqual(before);
		expect((await s.recover()).filter((f) => v.files.get(f)!.includes('"waits"'))).toHaveLength(1);
	});

	it("the Slides page's read refused, a note without blocks: as in the build before, the stroke goes into the shared page at the close, and the copy has it at the next start", async () => {
		const deck = `${ID}.slides`;
		const { v, s } = await onceRefused(false, deck, 4, (v) => void v.files.set(page(deck), serializePage({ ...emptyPage(deck), surface: "slides", coordSpace: "slide-logical", deck: { width: 960, height: 700 }, slides: [{ index: 0, hash: "1a2b3c4d" }], strokes: [stroke("on-the-deck")] })));
		await s.settle(2000);
		expect(inlineInk.isDuplicateLocked(B), "premise: locked").toBe(true);
		await s.quit();
		expect(strokesOf(v, ID)).toEqual(["loose", "waits"]);
		const again = start(v, pane);
		await again.settle();
		expect(strokesOf(v, idOf(v, B))).toEqual(["loose", "waits"]);
	});

	it.each([[1, true], [1, false], [5, true], [5, false]])("every read of it refused till the close, and none by it (a note with blocks, %i ms a step, the copy opened at once: %s): the stroke is in one page of its own all the same, and not in the original's", async (ms, atOnce) => {
		for (const at of [0, 4, 10, 20]) for (const after of [100, 1000]) {
			const v = await vaultOf(true), s = start(v, pane), before = new Map(v.files), say = `drawn after ${at}, closed ${after} later`;
			let refused = true;
			s.step = inTurn(ms, { fails: (op, path) => (refused && op === "read" && path === page(ID) ? ms : undefined) });
			s.put(B, v.texts.get(A)!);
			if (!atOnce) await vi.advanceTimersByTimeAsync(21);
			s.openPane(B);
			await vi.advanceTimersByTimeAsync(at);
			if (refuseCopyInput(inlineInk, B)) break;
			inlineInk.commitGesture(B, [stroke("waits", 300)]);
			await vi.advanceTimersByTimeAsync(after);
			expect.soft(inlineInk.isDuplicateLocked(B), `${say}: premise, the copy is locked`).toBe(true);
			refused = false;
			await s.quit();
			await expectOneRow(v, before, true, say);
		}
	});

	it.each([[true, true], [true, false], [false, true], [false, false]])("every read of it refused, the write of the page with the stroke takes up to two seconds and the close comes at each moment of it (blocks: %s, the original open: %s): that one page and no second", async (blocks, open) => {
		for (const hold of [200, 500, 1000, 2000]) for (const after of [0, 50, 150, 400, 900, 1900].filter((x) => x <= hold + 50)) {
			const v = await vaultOf(blocks), s = start(v, pane), before = new Map(v.files), say = `the write takes ${hold} ms, closed after ${after}`;
			if (open) s.openPane(A);
			await s.settle(3000);
			let held = 0;
			s.step = inTurn(5, {
				fails: (op, path) => (op === "read" && path === page(ID) ? 5 : undefined),
				takes: (op, path) => (op === "write" && !path.includes(ID) && ++held === 1 ? hold : undefined),
			});
			s.put(B, v.texts.get(A)!);
			s.openPane(B);
			await vi.advanceTimersByTimeAsync(6);
			inlineInk.commitGesture(B, [stroke("waits", 300)]);
			for (let i = 0; i < 2000 && held === 0; i++) await vi.advanceTimersByTimeAsync(1);
			expect.soft(held, `${say}: premise, it was asked`).toBe(1);
			await vi.advanceTimersByTimeAsync(after);
			await s.quit();
			await expectOneRow(v, before, blocks, say);
		}
	});

	it.each([[true, true], [true, false], [false, true], [false, false]])("an original with no ink file (blocks: %s, the copy opened at once: %s): no lock and no message about one, and the copy can be drawn on", async (blocks, opened) => {
		const v = await vaultOf(blocks);
		v.files.delete(page(ID));
		const s = start(v, pane), files = new Map(v.files);
		s.put(B, v.texts.get(A)!);
		if (opened) s.openPane(B).close();
		await s.settle();
		expect(inlineInk.isDuplicateLocked(B)).toBe(false);
		expect(shown.notices).not.toContain(LOCKED);
		const id = idOf(v, B);
		expect(id).not.toBe(ID);
		expect(strokesOf(v, id) ?? []).toEqual([]);
		expect(new Map([...v.files].filter(([f]) => f !== page(id))), "every other file").toEqual(files);
		s.openPane(B).close();
		inlineInk.commitGesture(B, [stroke("new", 200)]);
		await s.settle();
		expect(strokesOf(v, id)).toEqual(["new"]);
	});
});

describe("what happens to the original while its copy waits", () => {
	const WAYS = [true, false];
	const MEANWHILE = CASES.filter(([, , how]) => how === "the read").flatMap(([what, blocks, how]) => WAYS.map((restart): [string, boolean, How, boolean] => [what, blocks, how, restart]));
	async function tryAgain(s: Session, state: { on: boolean }, restart: boolean): Promise<Session> {
		state.on = false;
		if (!restart) {
			s.openPane(B).close();
			await s.settle();
			return s;
		}
		s.end();
		const again = start(s.v, pane);
		await again.settle();
		return again;
	}

	it.each(MEANWHILE)("%s (blocks: %s, %s refused, restart: %s), drawn on: the copy has that ink too, as the original has it when the copy is made", async (_what, blocks, how, restart) => {
		const v = await vaultOf(blocks), { s, state } = await lockedCopy(v, how), own = s.openPane(A);
		await s.settle();
		inlineInk.commitGesture(A, [stroke("later", 200)]);
		await s.settle();
		own.close();
		const after = v.files.get(page(ID));
		const last = await tryAgain(s, state, restart);
		await expectWhole(last, B, blocks, ["loose", "later"]);
		expect(v.files.get(page(ID)), "the original").toBe(after);
	});

	it.each(MEANWHILE)("%s (blocks: %s, %s refused, restart: %s), renamed: the copy is whole, the original keeps its id and its ink", async (_what, blocks, how, restart) => {
		const v = await vaultOf(blocks), { s, state } = await lockedCopy(v, how), ink = v.files.get(page(ID));
		s.rename(A, "Renamed.md");
		await s.settle();
		const last = await tryAgain(s, state, restart);
		await expectWhole(last, B, blocks);
		expect(idOf(v, "Renamed.md")).toBe(ID);
		expect(v.files.get(page(ID))).toBe(ink);
		expect(await last.draws("Renamed.md")).toEqual(blocks ? WHOLE : []);
	});

	it.each(MEANWHILE)("%s (blocks: %s, %s refused, restart: %s), moved to the trash: the copy goes on as that note, with its ink, and can be drawn on", async (_what, blocks, how, restart) => {
		const v = await vaultOf(blocks), { s, state } = await lockedCopy(v, how);
		await s.trash(A);
		await s.settle();
		const last = await tryAgain(s, state, restart), id = idOf(v, B);
		expect(inlineInk.isDuplicateLocked(B)).toBe(false);
		expect(await last.draws(B)).toEqual(blocks ? WHOLE : []);
		expect(strokesOf(v, id)).toEqual(["loose"]);
		inlineInk.commitGesture(B, [stroke("new", 200)]);
		await last.settle();
		expect(strokesOf(v, id)).toEqual(["loose", "new"]);
	});

	it.each(MEANWHILE)("%s (blocks: %s, %s refused, restart: %s), and the locked copy renamed and the note copied again: three notes, three ids, each whole", async (_what, blocks, how, restart) => {
		const v = await vaultOf(blocks), { s, state } = await lockedCopy(v, how);
		s.rename(B, "X.md");
		s.put(B, v.texts.get(A)!);
		await s.settle();
		let last = await tryAgain(s, state, restart);
		last.openPane("X.md").close();
		last.index("X.md");
		await last.settle(30000);
		const ids = [A, B, "X.md"].map((path) => idOf(v, path));
		expect(new Set(ids).size, ids.join(" ")).toBe(3);
		await expectWhole(last, B, blocks);
		await expectWhole(last, "X.md", blocks);
		expect(strokesOf(v, ID)).toEqual(["loose"]);
	});

	it.each(MEANWHILE)("%s (blocks: %s, %s refused, restart: %s), a stroke drawn on the copy before it was locked: never in the original; in the copy at the next opening, or in Ink recovery after a restart", async (_what, blocks, how, restart) => {
		const v = await vaultOf(blocks), s = start(v, pane), state = refuse(s, how, { wait: 500 });
		s.put(B, v.texts.get(A)!);
		await s.settle(21);
		const copy = s.openPane(B);
		await s.settle(100);
		inlineInk.commitGesture(B, [stroke("waits", 200)]);
		await s.settle(3000);
		expect(state.hits, "premise").toBe(1);
		expect(inlineInk.isDuplicateLocked(B)).toBe(true);
		expect(strokesOf(v, ID), "the original").toEqual(["loose"]);
		copy.close();
		const last = await tryAgain(s, state, restart), id = await expectWhole(last, B, blocks, restart ? ["loose"] : ["loose", "waits"]);
		expect(strokesOf(v, ID), "the original").toEqual(["loose"]);
		const kept = (await last.recover()).map((f) => strokesOf(v, f.slice(".handwriting/".length, -".json".length)) ?? []);
		expect([...kept, strokesOf(v, id)!].some((ink) => ink.includes("waits")), "the stroke is in the copy or listed").toBe(true);
	});
});

describe("the note's Slides ink refused the same way", () => {
	it.each(CASES)("%s (blocks: %s), %s refused once: locked, and whole with its Slides ink at the next opening", async (_what, blocks, how) => {
		const v = await vaultOf(blocks), deck = `${ID}.slides`;
		v.files.set(page(deck), serializePage({ ...emptyPage(deck), surface: "slides", coordSpace: "slide-logical", deck: { width: 960, height: 700 }, slides: [{ index: 0, hash: "1a2b3c4d" }], strokes: [stroke("on-the-deck")] }));
		const s = start(v, pane), files = inkFiles(v), state = refuse(s, how, { id: deck });
		s.put(B, v.texts.get(A)!);
		await s.settle();
		expect(state.hits, "premise").toBe(1);
		expect(inlineInk.isDuplicateLocked(B)).toBe(true);
		expect(idOf(v, B)).toBe(ID);
		expect(inkFiles(v).filter((f) => !files.includes(f))).toHaveLength(blocks ? 0 : 1);
		state.on = false;
		s.openPane(B).close();
		await s.settle();
		const id = await expectWhole(s, B, blocks);
		expect(strokesOf(v, `${id}.slides`)).toEqual(["on-the-deck"]);
	});
});

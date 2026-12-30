import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { inlineInk } from "../inline/InkOverlay";
import {
	A, B, BROKEN, KEY, LIST_ID, NOTE_FILE, NO_ID, PLAIN, SHARED, THIRD, UNREADABLE, WITH_ID,
	close, draw, drawUnread, holding, idIn, nextStart, pastEveryTimer, readsBeforeCount, saves, setUpStart, shown, start, tearDownStart, type Start,
} from "./unreadNoteRig.test.util";

beforeEach(setUpStart);
afterEach(tearDownStart);

describe("Obsidian reads the note before the count", () => {
	it.each([
		["one stroke", ["early"], {}],
		["two strokes, the second after the message", ["early", "second"], {}],
		["one stroke, our data knowing the note", ["early"], { [SHARED]: A }],
	] as const)("%s: in the note's own ink file at the count, once each, beside the older ink", async (_name, ids, owners) => {
		const r = start({ [A]: WITH_ID, [B]: PLAIN }, { owners });
		await drawUnread(r, A, [...ids]);
		await readsBeforeCount(r, A, B);
		r.resolved();
		await vi.advanceTimersByTimeAsync(1000);
		expect(r.onDisk(SHARED)).toEqual(["orig", ...ids]);
		expect(shown(A)).toEqual(["orig", ...ids]);
		for (const id of ids) expect(holding(r, id), "in one file").toEqual([NOTE_FILE]);
		await pastEveryTimer();
		expect(saves(r, NOTE_FILE), "one save").toBe(1);
		expect(r.texts.get(A), "the note's text").toBe(WITH_ID);
		expect(r.said, "the message at the pen, and no second one").toHaveLength(1);
	});

	it("the note's older ink comes on the screen by the same look, with no letter typed and nothing drawn", async () => {
		const r = start({ [A]: WITH_ID, [B]: PLAIN });
		await drawUnread(r, A, ["early"]);
		await readsBeforeCount(r, A, B);
		expect(shown(A), "premise: the older ink is not there yet").toEqual(["early"]);
		expect(r.told).toEqual([]);
		r.resolved();
		await vi.advanceTimersByTimeAsync(1000);
		expect(shown(A)).toEqual(["orig", "early"]);
		expect(r.told, "the panes on the note are told to draw it").toEqual([A]);
	});

	it("the stroke before the read and the one after it both stand on the note after a restart, once each", async () => {
		const r = start({ [A]: WITH_ID, [B]: PLAIN });
		await drawUnread(r, A, ["early"]);
		await readsBeforeCount(r, A, B);
		r.resolved();
		await pastEveryTimer();
		await draw(r, A, "later", 60);
		await close(r);
		const n = await nextStart(r);
		expect(shown(A)).toEqual(["orig", "early", "later"]);
		expect(n.onDisk(SHARED)).toEqual(["orig", "early", "later"]);
		expect(n.said).toEqual([]);
	});

	it("Obsidian closed in the moment of the count: the stroke is there at the next start", async () => {
		const r = start({ [A]: WITH_ID, [B]: PLAIN });
		await drawUnread(r, A, ["early"]);
		await readsBeforeCount(r, A, B);
		r.resolved();
		await close(r);
		await nextStart(r);
		expect(shown(A)).toEqual(["orig", "early"]);
	});

	it.each([["in no pane any more", []], ["open in two panes", [A, A]]] as const)("the note %s, the person on another one: saved by itself", async (_name, panes) => {
		const r = start({ [A]: WITH_ID, [B]: PLAIN });
		await drawUnread(r, A, ["early"]);
		r.panes.splice(0, r.panes.length, ...panes, B);
		await inlineInk.ensureLoaded(B);
		await readsBeforeCount(r, A, B);
		r.resolved();
		await vi.advanceTimersByTimeAsync(1000);
		expect(r.onDisk(SHARED)).toEqual(["orig", "early"]);
		await close(r);
		await nextStart(r);
		expect(shown(A)).toEqual(["orig", "early"]);
	});
});

describe("Obsidian reads the note after the count", () => {
	it.each([["the count some time before", true], ["the count and the read in one turn", false]] as const)("%s: saved when it is read, as before, with one save", async (_name, apart) => {
		const r = start({ [A]: WITH_ID, [B]: PLAIN });
		await drawUnread(r, A, ["early"]);
		r.resolved();
		if (apart) await pastEveryTimer();
		expect(r.looks, "a note still unread is not looked at by the count").toEqual([]);
		expect(r.claims).toEqual([A]);
		expect(r.texts.get(A), "nothing is written over its header").toBe(WITH_ID);
		expect(r.onDisk(SHARED)).toEqual(["orig"]);
		expect(shown(A), "nothing is given up meanwhile").toEqual(["early"]);
		r.reads(A);
		await pastEveryTimer();
		expect(r.claims, "asked once more").toEqual([A, A]);
		expect(saves(r, NOTE_FILE), "one save").toBe(1);
		expect(r.onDisk(SHARED)).toEqual(["orig", "early"]);
		expect(r.said).toHaveLength(1);
	});

	it("read before the count, and once more after it: one save", async () => {
		const r = start({ [A]: WITH_ID, [B]: PLAIN });
		await drawUnread(r, A, ["early"]);
		await readsBeforeCount(r, A, B);
		r.resolved();
		r.reads(A);
		await pastEveryTimer();
		expect(r.claims).toEqual([A, A]);
		expect(saves(r, NOTE_FILE)).toBe(1);
		expect(r.onDisk(SHARED)).toEqual(["orig", "early"]);
	});
});

describe("a note with no page id yet", () => {
	it("with properties: one id line more and the rest as it was, the stroke once, and nothing given up later", async () => {
		const r = start({ [A]: NO_ID, [B]: PLAIN });
		await drawUnread(r, A, ["early"]);
		await readsBeforeCount(r, A, B);
		r.resolved();
		await vi.advanceTimersByTimeAsync(1000);
		const id = idIn(r, A)!;
		expect(id, "the note names its ink file").toBeTruthy();
		expect(r.onDisk(id)).toEqual(["early"]);
		await pastEveryTimer();
		expect(r.texts.get(A)!.split(KEY), "one id line").toHaveLength(2);
		expect(r.texts.get(A)!.replace(`${KEY}: ${id}\n`, "").replace("handwriting-version: 1\n", "")).toBe(NO_ID);
		expect(inlineInk.pageIdOf(A)).toBe(id);
		expect(shown(A)).toEqual(["early"]);
		expect(r.plugin.pageIds.owner(id)).toBe(A);
		expect([...r.plugin.declaimedPaths], "not given up").toEqual([]);
		expect(holding(r, "early")).toHaveLength(1);
		expect(r.said).toHaveLength(1);
		await close(r);
		await nextStart(r);
		expect(shown(A)).toEqual(["early"]);
	});

	it("with properties, and the note cannot be written at the count: the stroke stays on the note, and the timed try saves it", async () => {
		const r = start({ [A]: NO_ID, [B]: PLAIN });
		await drawUnread(r, A, ["early"]);
		await readsBeforeCount(r, A, B);
		const { vault } = r.plugin.app;
		const write = vault.process;
		vault.process = async () => {
			throw new Error("EBUSY");
		};
		r.resolved();
		await pastEveryTimer();
		expect(r.claims, "premise: the count's try failed").toEqual([A, A]);
		expect(shown(A), "nothing is given up").toEqual(["early"]);
		expect(r.texts.get(A)).toBe(NO_ID);
		vault.process = write;
		await pastEveryTimer();
		await pastEveryTimer();
		const id = idIn(r, A)!;
		expect(r.onDisk(id)).toEqual(["early"]);
		expect(r.texts.get(A)!.split(KEY), "one id line").toHaveLength(2);
	});

	it("with no properties: it got its id at the pen, and the count changes nothing", async () => {
		const r = start({ [A]: PLAIN, [B]: PLAIN });
		await draw(r, A, "early", 30);
		const text = r.texts.get(A)!;
		const id = idIn(r, A)!;
		expect(r.onDisk(id), "premise: saved at the pen").toEqual(["early"]);
		await readsBeforeCount(r, A, B);
		const claims = r.claims.length;
		r.resolved();
		await pastEveryTimer();
		expect(r.texts.get(A)).toBe(text);
		expect(r.claims).toHaveLength(claims);
		expect(saves(r, `.handwriting/${id}.json`)).toBe(1);
		expect(r.said).toEqual([]);
	});
});

describe("two notes with one page id", () => {
	it("the copy drawn on, our data knowing the original: the stroke is on the copy after its repair, never in the original's file", async () => {
		const r = start({ [A]: WITH_ID, [B]: WITH_ID }, { owners: { [SHARED]: A } });
		const before = r.fake.files.get(NOTE_FILE);
		await drawUnread(r, B, ["early"]);
		await readsBeforeCount(r, A, B);
		r.resolved();
		expect.soft(r.looks, "the count leaves the copy to its repair").toEqual([]);
		await pastEveryTimer();
		const id = idIn(r, B)!;
		expect.soft(id, "the copy has an id of its own").not.toBe(SHARED);
		expect.soft(holding(r, "early"), "in the copy's file and no other").toEqual([`.handwriting/${id}.json`]);
		expect.soft(r.fake.files.get(NOTE_FILE), "the original's ink file").toBe(before);
		await close(r);
		expect.soft(r.fake.files.get(NOTE_FILE)).toBe(before);
		const n = await nextStart(r);
		expect.soft(shown(B), "the copy").toContain("early");
		expect.soft(shown(A), "the original").toEqual(["orig"]);
		expect.soft(n.plugin.settings.pageOwners[SHARED]).toBe(A);
	});

	it("the original drawn on, our data knowing it: the stroke is on the original once, and the copy gets the older ink only", async () => {
		const r = start({ [A]: WITH_ID, [B]: WITH_ID }, { owners: { [SHARED]: A } });
		await drawUnread(r, A, ["early"]);
		await readsBeforeCount(r, A, B);
		r.resolved();
		await pastEveryTimer();
		expect.soft(r.onDisk(SHARED)).toEqual(["orig", "early"]);
		const id = idIn(r, B)!;
		expect.soft(id).not.toBe(SHARED);
		expect.soft(r.onDisk(id)).toEqual(["orig"]);
		await close(r);
		await nextStart(r);
		expect.soft(shown(A)).toEqual(["orig", "early"]);
		expect.soft(shown(B)).toEqual(["orig"]);
	});

	it.each([["the first", A], ["the second", B]] as const)("%s drawn on, our data knowing neither: both stay locked, no owner is noted, and the next start takes neither for the copy", async (_name, path) => {
		const r = start({ [A]: WITH_ID, [B]: WITH_ID });
		const before = r.fake.files.get(NOTE_FILE);
		await drawUnread(r, path, ["early"]);
		await readsBeforeCount(r, A, B);
		r.resolved();
		await pastEveryTimer();
		const same = (run: Start, when: string): void => {
			expect.soft([A, B].map((p) => inlineInk.isDuplicateLocked(p)), `${when}: both locked`).toEqual([true, true]);
			expect.soft(run.plugin.settings.pageOwners, `${when}: the owner table`).toEqual({});
			expect.soft(run.plugin.pageIds.owner(SHARED), when).toBeUndefined();
			expect.soft([A, B].map((p) => run.texts.get(p)), `${when}: the notes' text`).toEqual([WITH_ID, WITH_ID]);
			expect.soft(run.fake.files.get(NOTE_FILE), `${when}: the shared ink file`).toBe(before);
		};
		same(r, "after the count");
		expect.soft(r.looks).toEqual([]);
		expect.soft(shown(path), "the stroke stays on the screen").toContain("early");
		await close(r);
		same(r, "after the close");
		same(await nextStart(r), "at the next start");
	});

});

describe("a note that stays refused", () => {
	it("properties Obsidian cannot read: the message, nothing written, nothing overwritten, no loop; mended, it is saved", async () => {
		const r = start({ [A]: BROKEN, [B]: PLAIN });
		const before = r.fake.files.get(NOTE_FILE);
		await drawUnread(r, A, ["early"]);
		await readsBeforeCount(r, A, B);
		const steps = r.steps.length;
		r.resolved();
		for (let i = 0; i < 4; i++) await pastEveryTimer();
		const more = r.steps.slice(steps);
		expect(more.length, "one read of the note at most").toBeLessThanOrEqual(1);
		expect(more.filter((step) => step !== `read ${A}`)).toEqual([]);
		expect(r.looks.length, "one look at most").toBeLessThanOrEqual(1);
		await draw(r, A, "second", 60);
		expect(r.claims, "not asked again").toEqual([A]);
		expect(r.said, "told once").toHaveLength(1);
		expect(r.texts.get(A)).toBe(BROKEN);
		expect(r.fake.files.get(NOTE_FILE)).toBe(before);
		expect(shown(A), "the ink stays on the screen").toEqual(["early", "second"]);
		r.texts.set(A, WITH_ID);
		r.reads(A);
		await pastEveryTimer();
		expect(r.onDisk(SHARED)).toEqual(["orig", "early", "second"]);
	});

	it("an id key the claim cannot change: one read of the note at the count, no second message, nothing written", async () => {
		const r = start({ [A]: LIST_ID, [B]: PLAIN });
		r.reads(A);
		await draw(r, A, "early", 30);
		expect(r.said, "premise: refused on the key, told once").toHaveLength(1);
		expect(r.said[0]).not.toContain(UNREADABLE);
		const steps = r.steps.length;
		r.resolved();
		for (let i = 0; i < 4; i++) await pastEveryTimer();
		const more = r.steps.slice(steps);
		expect(more.length, "one read of the note at most").toBeLessThanOrEqual(1);
		expect(more.filter((step) => step !== `read ${A}`)).toEqual([]);
		expect(r.claims).toEqual([A]);
		expect(r.said).toHaveLength(1);
		expect(r.texts.get(A)).toBe(LIST_ID);
		expect(shown(A)).toEqual(["early"]);
	});
});

it("a start with nothing refused: the count looks at no note and takes no step on the disk", async () => {
	const r = start({ [A]: WITH_ID, [B]: NO_ID, [THIRD]: PLAIN }, { owners: { [SHARED]: A } });
	r.reads(A);
	r.reads(B);
	await draw(r, A, "early", 30);
	await inlineInk.ensureLoaded(B);
	await inlineInk.ensureLoaded(THIRD);
	r.panes.push(B, THIRD);
	expect(r.onDisk(SHARED), "premise: saved at the pen").toEqual(["orig", "early"]);
	const steps = [...r.steps];
	r.resolved();
	for (let i = 0; i < 4; i++) await pastEveryTimer();
	expect(r.steps).toEqual(steps);
	expect(r.looks).toEqual([]);
	expect(r.said).toEqual([]);
});

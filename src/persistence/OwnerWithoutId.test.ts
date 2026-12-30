import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	A, B, BROKEN, NOTE_FILE, NO_ID, PLAIN, SHARED, THIRD, WITH_ID,
	close, draw, holding, nextStart, pastEveryTimer, setUpStart, shown, start, tearDownStart, type Start,
} from "./unreadNoteRig.test.util";

beforeEach(setUpStart);
afterEach(tearDownStart);

const GRACE_MS = 5000;
const SOON_MS = 3000;

function counted(notes: Record<string, string>): Start {
	const r = start(notes, { owners: { [SHARED]: A } });
	r.resolved();
	return r;
}

describe("the noted owner has no id line, one other note carries the id", () => {
	it.each([
		["the noted owner read first", [A, B], NO_ID], ["the other note read first", [B, A], NO_ID],
		["the noted owner read first, a note with no properties", [A, B], PLAIN],
	] as const)("%s: the other note's ink is saved after the grace, and every stroke after it at once", async (_name, order, owner) => {
		const r = counted({ [A]: owner, [B]: WITH_ID });
		for (const path of order) r.reads(path);
		await vi.advanceTimersByTimeAsync(100);
		await drawSoon(r, "held", 30);
		expect.soft(r.onDisk(SHARED), "held while the line may only be typed over").toEqual(["orig"]);
		await vi.advanceTimersByTimeAsync(GRACE_MS);
		await vi.advanceTimersByTimeAsync(1000);
		expect.soft(r.onDisk(SHARED)).toEqual(["orig", "held"]);
		expect.soft(r.plugin.settings.pageOwners).toEqual({ [SHARED]: B });
		await draw(r, B, "later", 60);
		expect.soft(r.onDisk(SHARED)).toEqual(["orig", "held", "later"]);
		expect.soft(holding(r, "held")).toEqual([NOTE_FILE]);
		expect.soft([A, B].map((p) => r.texts.get(p)), "the notes' text").toEqual([owner, WITH_ID]);
		expect.soft(r.said).toEqual([]);
		await close(r);
		await nextStart(r);
		expect.soft(shown(B)).toEqual(["orig", "held", "later"]);
		expect.soft(shown(A)).toEqual([]);
	});

	it.each([["the noted owner read first", [A, B]], ["the other note read first", [B, A]]] as const)("%s, the other note drawn on before it was read: the stroke is saved after the grace", async (_name, order) => {
		const r = counted({ [A]: NO_ID, [B]: WITH_ID });
		await draw(r, B, "early", 30);
		for (const path of order) {
			r.reads(path);
			await vi.advanceTimersByTimeAsync(100);
		}
		await vi.advanceTimersByTimeAsync(GRACE_MS + 1000);
		expect.soft(r.onDisk(SHARED)).toEqual(["orig", "early"]);
		expect.soft(shown(B)).toEqual(["orig", "early"]);
		await draw(r, B, "later", 60);
		expect.soft(r.onDisk(SHARED)).toEqual(["orig", "early", "later"]);
		expect.soft(r.texts.get(B)).toBe(WITH_ID);
	});

	it("the other note read before the count and refused at the pen, the noted owner read after it: saved after the grace", async () => {
		const r = start({ [A]: NO_ID, [B]: WITH_ID }, { owners: { [SHARED]: A } });
		await draw(r, B, "early", 30);
		r.reads(B);
		r.resolved();
		await pastEveryTimer();
		r.reads(A);
		await pastEveryTimer();
		expect.soft(r.onDisk(SHARED)).toEqual(["orig", "early"]);
		expect.soft(shown(B)).toEqual(["orig", "early"]);
	});

	it("the other note read long after the noted owner: its ink is saved at once", async () => {
		const r = counted({ [A]: NO_ID, [B]: WITH_ID });
		r.reads(A);
		await pastEveryTimer();
		r.reads(B);
		await vi.advanceTimersByTimeAsync(100);
		await drawSoon(r, "late", 30);
		expect.soft(r.onDisk(SHARED)).toEqual(["orig", "late"]);
		expect.soft(r.plugin.settings.pageOwners).toEqual({ [SHARED]: B });
	});

	it("Obsidian closed inside the grace: the stroke is on the other note at the next start, once", async () => {
		const r = counted({ [A]: NO_ID, [B]: WITH_ID });
		r.reads(A);
		r.reads(B);
		await vi.advanceTimersByTimeAsync(100);
		await drawSoon(r, "held", 30);
		await close(r);
		await nextStart(r);
		expect.soft(shown(B)).toEqual(["orig", "held"]);
	});
});

describe("the hold stays", () => {
	it("the noted owner shows its id again inside the grace: it owns it, and the other note is repaired as its copy", async () => {
		const r = counted({ [A]: NO_ID, [B]: WITH_ID });
		const before = r.fake.files.get(NOTE_FILE);
		r.reads(A);
		r.reads(B);
		await vi.advanceTimersByTimeAsync(100);
		await drawSoon(r, "held", 30);
		r.texts.set(A, WITH_ID);
		r.reads(A);
		await pastEveryTimer();
		expect.soft(r.plugin.settings.pageOwners[SHARED]).toBe(A);
		expect.soft(r.texts.get(B)).not.toBe(WITH_ID);
		expect.soft(r.fake.files.get(NOTE_FILE), "the noted owner's ink file").toBe(before);
		expect.soft(shown(B)).toEqual(["orig", "held"]);
	});

	it("the noted owner's properties cannot be read: they may hold the id, so nothing is let go", async () => {
		const r = counted({ [A]: BROKEN, [B]: WITH_ID });
		r.reads(A);
		r.reads(B);
		await draw(r, B, "held", 30);
		expect.soft(r.onDisk(SHARED)).toEqual(["orig"]);
		expect.soft(r.plugin.settings.pageOwners).toEqual({ [SHARED]: A });
		await close(r);
		await nextStart(r);
		expect.soft(shown(B), "at the close it is saved, as before").toContain("held");
	});

	it("two other notes carry the id: neither is made the owner", async () => {
		const r = counted({ [A]: NO_ID, [B]: WITH_ID, [THIRD]: WITH_ID });
		for (const path of [A, B, THIRD]) r.reads(path);
		await draw(r, B, "held", 30);
		expect.soft(r.plugin.pageIds.owner(SHARED)).toBeUndefined();
		expect.soft(r.plugin.settings.pageOwners).toEqual({ [SHARED]: A });
		expect.soft(r.onDisk(SHARED)).toEqual(["orig"]);
		expect.soft([B, THIRD].map((p) => r.texts.get(p))).toEqual([WITH_ID, WITH_ID]);
	});
});

it("a start that knows every note: the other note owns the id from the count on, with no wait", async () => {
	const r = start({ [A]: NO_ID, [B]: WITH_ID }, { owners: { [SHARED]: A } });
	r.reads(A);
	r.reads(B);
	r.resolved();
	await drawSoon(r, "early", 30);
	expect.soft(r.onDisk(SHARED)).toEqual(["orig", "early"]);
	expect.soft(r.plugin.settings.pageOwners).toEqual({ [SHARED]: B });
});

async function drawSoon(r: Start, id: string, at: number): Promise<void> {
	await draw(r, B, id, at, SOON_MS);
}

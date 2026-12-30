import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { draws, hostOn } from "./blockCopyHost.test.util";
import { A, B, BLOCK_1, BLOCK_2, SHARED, moveId, pastEveryTimer, repairDuplicate, setUpRig, tearDownRig } from "./blockDuplicateMoveRig.test.util";

const unload: (() => void)[] = [];
beforeEach(setUpRig);
afterEach(() => {
	for (const stop of unload.splice(0)) stop();
	tearDownRig();
});

describe("A6, step 1: the embeds after a duplicate repair", () => {
	it("the original's embeds still draw its own blocks, and the copy's draw none of the original's", async () => {
		const { r, host } = hostOn([A, B], unload);
		r.plugin.pageIds.register(A, SHARED);
		expect(draws(r, host, A), "precondition: the note's embeds draw its two blocks").toEqual([BLOCK_1, BLOCK_2]);
		expect(draws(r, host, B), "before the repair, the copy holds the shared id and draws none of the original's blocks").toEqual([]);
		await repairDuplicate(r);
		expect(draws(r, host, A), "the original's embeds still draw its own blocks").toEqual([BLOCK_1, BLOCK_2]);
		expect(draws(r, host, B), "the copy's embeds draw none of the original's blocks").toEqual([]);
	});
});

describe("A6, step 1: the embeds after an id move", () => {
	it("the moved note shows the old blocks as pictures", async () => {
		const { r, host } = hostOn([A], unload);
		r.plugin.pageIds.register(A, SHARED);
		expect(draws(r, host, A), "precondition: the note's embeds draw its two blocks").toEqual([BLOCK_1, BLOCK_2]);
		await moveId(r);
		expect(draws(r, host, A), "the old id has no holder").toEqual([]);
	});
});

it("a different id stops drawing the old blocks before the recovery grace ends", async () => {
	const { r, host } = hostOn([A], unload);
	r.plugin.buildPageIdIndex();
	expect(draws(r, host, A)).toEqual([BLOCK_1, BLOCK_2]);
	r.texts.set(A, r.texts.get(A)!.replace(SHARED, "moved-id"));
	r.plugin.checkPageIdentity(A);
	expect(r.plugin.pageIds.owner(SHARED)).toBe(A);
	expect.soft(draws(r, host, A)).toEqual([]);
	await pastEveryTimer();
	expect(draws(r, host, A)).toEqual([]);
});

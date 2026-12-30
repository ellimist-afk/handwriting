import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { inlineInk } from "../inline/InkOverlay";
import { A, B, BLOCK_1, BLOCK_2, MOVED, SHARED, blocksUntouched, moveId, pastEveryTimer, repairDuplicate, rig, setUpRig, tearDownRig } from "./blockDuplicateMoveRig.test.util";

beforeEach(setUpRig);
afterEach(tearDownRig);

describe("A2 and A3, pin, green at base: a note with block pages, loaded", () => {
	it("the note's record holds only the note's page, and no block id leads back to the note", async () => {
		const r = rig([A]);
		r.plugin.pageIds.register(A, SHARED);
		await inlineInk.ensureLoaded(A);
		await pastEveryTimer();
		expect(inlineInk.pageIdOf(A), "the note's record names the note's page").toBe(SHARED);
		expect(inlineInk.pathForPageId(BLOCK_1), "a block id has no note record").toBeNull();
		expect(inlineInk.pathForPageId(BLOCK_2), "a block id has no note record").toBeNull();
		expect(inlineInk.pathForPageId(SHARED), "control: the note's id leads to the note").toBe(A);
		blocksUntouched(r, "after the note's load");
	});
});

describe("A6, pin, green at base: a duplicated note with block pages", () => {
	it("the repair clones the note's page and writes, clones or removes no block page or picture", async () => {
		const r = rig([A, B]);
		const id = await repairDuplicate(r);
		expect(r.onDisk(id), "precondition: the copy's note page was cloned").toEqual(["orig"]);
		expect(r.onDisk(SHARED), "precondition: the original's note page stays").toEqual(["orig"]);
		blocksUntouched(r, "after the duplicate repair");
		expect([...r.fake.files.keys()].filter((p) => p.startsWith(`.handwriting/${id}.block`)), "a block page appeared under the copy's id").toEqual([]);
	});
});

describe("A6, pin, green at base: a note with block pages, its id line changed", () => {
	it("the move takes the note's page to the new id and writes, moves or removes no block page or picture", async () => {
		const r = rig([A]);
		await moveId(r);
		expect(r.onDisk(MOVED), "precondition: the note's page reached the new id").toEqual(["orig"]);
		blocksUntouched(r, "after the id move");
		expect([...r.fake.files.keys()].filter((p) => p.startsWith(`.handwriting/${MOVED}.block`)), "a block page appeared under the new id").toEqual([]);
	});
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { A, B, BLOCK_1, pastEveryTimer, repairDuplicate, rig, setUpRig, SHARED, tearDownRig, type Rig } from "../blocks/blockDuplicateMoveRig.test.util";
import { RECYCLE_GRACE_MS } from "../ink/RecycleOnDelete";
import { parseMarkdownPage } from "../model/MarkdownPage";
import { emptyPage, parsePage, serializePage } from "../model/PageData";
import { slidesSidecarId } from "../slides/SlidesInkSurface";

const shown = vi.hoisted(() => [] as string[]);
vi.mock("obsidian", async (importOriginal) => {
	const actual = (await importOriginal()) as Record<string, unknown>;
	class Notice {
		constructor(message: string) {
			shown.push(message);
		}
	}
	return { ...actual, Notice };
});

const NOTE = `.handwriting/${SHARED}.json`;
const COPY = 'Handwriting: "Original 1" was a copy of another Handwriting note. It now has its own ink identity';
const INK = " and an independent copy of the ink.";
const NO_INK = ".";

interface Note {
	places?: unknown[];
	ink?: false | "no file";
	slides?: true;
}

function noteAndCopy(note: Note): Rig {
	const r = rig([A, B]);
	for (const path of [A, B]) r.texts.set(path, `---\nhandwriting-page-id: ${SHARED}\n---\nBody\n`);
	const page = parsePage(r.fake.files.get(NOTE)!, SHARED).data;
	const { strokes } = page;
	if (note.ink === false) page.strokes = [];
	if (note.places) page.unknownTop.blockPlaces = note.places;
	if (note.ink === "no file") r.fake.files.delete(NOTE);
	else r.fake.externalWrite(NOTE, serializePage(page));
	if (note.slides) {
		const id = slidesSidecarId(SHARED);
		const deck = emptyPage(id);
		deck.surface = "slides";
		deck.coordSpace = "slide-logical";
		deck.deck = { width: 960, height: 700 };
		deck.slides = [{ index: 0, hash: "1a2b3c4d" }];
		deck.strokes = strokes;
		r.fake.externalWrite(`.handwriting/${id}.json`, serializePage(deck));
	}
	return r;
}

async function repairUnopened(r: Rig): Promise<void> {
	r.plugin.pageIds.register(A, SHARED);
	const repair = vi.spyOn(r.plugin, "resolveDuplicate");
	r.plugin.checkPageIdentity(B);
	await vi.advanceTimersByTimeAsync(RECYCLE_GRACE_MS);
	expect(repair, "precondition: the metadata check reaches the real repair").toHaveBeenCalledTimes(1);
	await repair.mock.results[0]!.value;
	await pastEveryTimer();
	const id = parseMarkdownPage(r.texts.get(B)!).pageId;
	expect(id, "precondition: the copy has an id of its own").toBeTruthy();
	expect(id).not.toBe(SHARED);
}

beforeEach(() => {
	setUpRig();
	shown.length = 0;
});
afterEach(tearDownRig);

const placed = (pageId: string, more: object = {}) => ({ pageId, from: 4, ...more });

const ROADS: [string, (r: Rig) => Promise<unknown>][] = [["both notes open", repairDuplicate], ["neither note opened", repairUnopened]];

describe.each(ROADS)("the message about a copy, %s", (_how, repaired) => {
	it.each<[string, Note, string]>([
		["ink and no block", {}, INK],
		["a block with its place", { places: [placed(BLOCK_1)] }, INK],
		["a block listed twice", { places: [placed(BLOCK_1), placed(BLOCK_1, { from: 0 })] }, INK],
		["no ink of its own, only a block", { ink: false, places: [placed(BLOCK_1)] }, INK],
		["no ink file", { ink: "no file" }, NO_INK],
		["slides ink only", { ink: "no file", slides: true }, INK],
		["a list with another note's block, as a copy has", { places: [placed("first-id.block1")] }, INK],
		["a block an undo took out", { places: [placed(BLOCK_1, { out: true })] }, INK],
		["a list this build cannot read", { places: [null, 7, { pageId: SHARED, from: 4 }, { pageId: BLOCK_1 }] }, INK],
	])("reads as it did: %s", async (_what, note, ink) => {
		await repaired(noteAndCopy(note));
		expect(shown).toEqual([COPY + ink]);
	});
});

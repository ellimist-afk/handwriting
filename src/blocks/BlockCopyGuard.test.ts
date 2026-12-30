import { EditorState, StateField } from "@codemirror/state";
import { Decoration, EditorView, type DecorationSet } from "@codemirror/view";
import { describe, expect, it, vi } from "vitest";
import { blockEmbedField, lookAgainOnOwners, type BlockEmbedHost, type BlockOwners, type HeldBlocks } from "./BlockEmbedExtension";
import { blockPage, drawn, heldText, noteLanguage, obsidianImageEmbeds } from "./blockEmbedDrawRig.test.util";

const at = vi.hoisted(() => ({ path: "Original.md" }));

vi.mock("obsidian", async (importOriginal) => {
	const { StateField: Field } = await import("@codemirror/state");
	return {
		...(await importOriginal<object>()),
		editorInfoField: Field.define({ create: () => ({ file: { path: at.path } }), update: (v) => v }),
		editorLivePreviewField: Field.define({ create: () => true, update: (v) => v }),
	};
});

const { editorInfoField, editorLivePreviewField } = await import("obsidian");

const ORIGINAL = "Original.md";
const COPY = "Original 1.md";
const OTHER = "Other.md";
const SHARED = "shared-id";
const PIC_1 = "Original.block1.svg";
const PIC_2 = "Original.block2.svg";
const MARKS: Record<string, { pageId: string; stamp: string }> = {
	[PIC_1]: { pageId: `${SHARED}.block1`, stamp: "1:2:3" },
	[PIC_2]: { pageId: `${SHARED}.block2`, stamp: "4:5:6" },
};
const ONE = `Body\n\n![[${PIC_1}]]\n`;
const TWO = `Body\n\n![[${PIC_1}]]\n\n![[${PIC_2}]]\n`;
const PICTURE_1 = `Obsidian's image embed ![[${PIC_1}]]`;
const PICTURE_2 = `Obsidian's image embed ![[${PIC_2}]]`;

function noteState(path: string, doc: string, host: BlockEmbedHost): { state: EditorState; field: StateField<HeldBlocks> } {
	at.path = path;
	const field = blockEmbedField(host, { peek: (p) => MARKS[p] ?? null, pageOf: (pageId) => blockPage(pageId) });
	const own = StateField.define<DecorationSet>({
		create: () => Decoration.set(obsidianImageEmbeds(doc), true),
		update: (set, tr) => set.map(tr.changes),
		provide: (f) => EditorView.decorations.from(f),
	});
	return { state: EditorState.create({ doc, extensions: [editorInfoField, editorLivePreviewField, noteLanguage(), own, field] }), field };
}

function look(path: string, doc: string, holders: Record<string, string> | undefined, owners?: BlockOwners): { held: string[]; drawn: string[] } {
	const host = { resolveSvg: (link: string) => link, ...(holders && { noteFor: (id: string) => holders[id] ?? null }), ...(owners && { owners }) } as unknown as BlockEmbedHost;
	const { state, field } = noteState(path, doc, host);
	return { held: heldText(state, field), drawn: drawn(state) };
}

interface Ledger {
	done: boolean;
	noteIds: Record<string, string>;
	memory?: Record<string, string>;
	minted?: Record<string, string>;
	locked?: string[];
}

function ownersOf(l: Ledger): BlockOwners & { fire(): void } {
	const listeners = new Set<() => void>();
	return {
		censusDone: () => l.done,
		noteIdOf: (p) => l.noteIds[p] ?? null,
		knownOwner: (id, p) => l.memory?.[id] === p || l.minted?.[id] === p,
		duplicateLocked: (p) => l.locked?.includes(p) ?? false,
		onChange: (run) => {
			listeners.add(run);
			return () => listeners.delete(run);
		},
		fire: () => {
			for (const run of [...listeners]) run();
		},
	};
}

const BLOCKS = { held: [`![[${PIC_1}]]`, `![[${PIC_2}]]`], drawn: [`the block ![[${PIC_1}]]`, `the block ![[${PIC_2}]]`] };
const PICTURES = { held: [], drawn: [PICTURE_1, PICTURE_2] };

describe("an embed of a block another live note holds shows as its picture", () => {
	it.each<{ case: string; path: string; doc: string; holders: Record<string, string>; want: string[] }>([
		{ case: "a copy with one block, before the repair (it still holds the shared id)", path: COPY, doc: ONE, holders: { [SHARED]: ORIGINAL }, want: [PICTURE_1] },
		{ case: "a copy with two blocks, before the repair", path: COPY, doc: TWO, holders: { [SHARED]: ORIGINAL }, want: [PICTURE_1, PICTURE_2] },
		{ case: "a copy with one block, after the repair (it holds its own id)", path: COPY, doc: ONE, holders: { [SHARED]: ORIGINAL, "copy-id": COPY }, want: [PICTURE_1] },
		{ case: "a copy with two blocks, after the repair", path: COPY, doc: TWO, holders: { [SHARED]: ORIGINAL, "copy-id": COPY }, want: [PICTURE_1, PICTURE_2] },
		{ case: "a note with another id that embeds the original's block", path: OTHER, doc: ONE, holders: { [SHARED]: ORIGINAL, "other-id": OTHER }, want: [PICTURE_1] },
	])("$case: no block is drawn, Obsidian's picture stands", ({ path, doc, holders, want }) => {
		const got = look(path, doc, holders);
		expect(got.held, "no block is held, so no pen, eraser, lasso, undo, grow or lock reaches the original's page").toEqual([]);
		expect(got.drawn).toEqual(want);
	});
});

it.each([{}, undefined])("a missing holder or lookup leaves the old pictures after an id move (%j)", (holders) => {
	expect(look(ORIGINAL, TWO, holders)).toEqual(PICTURES);
});

describe("blocks are still drawn where they belong", () => {
	it.each<{ case: string; path: string; holders: Record<string, string> | undefined }>([
		{ case: "the original, which holds the id", path: ORIGINAL, holders: { [SHARED]: ORIGINAL } },
		{ case: "the original while its repaired copy is open too", path: ORIGINAL, holders: { [SHARED]: ORIGINAL, "copy-id": COPY } },
	])("$case: both blocks are drawn", ({ path, holders }) => {
		const got = look(path, TWO, holders);
		expect(got.held).toEqual([`![[${PIC_1}]]`, `![[${PIC_2}]]`]);
		expect(got.drawn).toEqual([`the block ![[${PIC_1}]]`, `the block ![[${PIC_2}]]`]);
	});
});

describe("before the census, only a note known as the owner of its own id draws its blocks", () => {
	it.each<{ case: string; path: string; ledger: Ledger; want: typeof BLOCKS }>([
		{ case: "the original: its own id, the memory names it", path: ORIGINAL, ledger: { done: false, noteIds: { [ORIGINAL]: SHARED }, memory: { [SHARED]: ORIGINAL } }, want: BLOCKS },
		{ case: "a copy made while the app was closed: its own id is the original's, the memory names the original", path: COPY, ledger: { done: false, noteIds: { [COPY]: SHARED }, memory: { [SHARED]: ORIGINAL } }, want: PICTURES },
		{ case: "a note renamed while the app was closed: the memory names its old path", path: ORIGINAL, ledger: { done: false, noteIds: { [ORIGINAL]: SHARED }, memory: { [SHARED]: "Old name.md" } }, want: PICTURES },
		{ case: "a vault with no memory yet", path: ORIGINAL, ledger: { done: false, noteIds: { [ORIGINAL]: SHARED }, memory: {} }, want: PICTURES },
		{ case: "a note whose claim wrote its id this session", path: ORIGINAL, ledger: { done: false, noteIds: { [ORIGINAL]: SHARED }, minted: { [SHARED]: ORIGINAL } }, want: BLOCKS },
		{ case: "a note with another id that embeds the original's blocks", path: OTHER, ledger: { done: false, noteIds: { [OTHER]: "other-id" }, memory: { [SHARED]: ORIGINAL, "other-id": OTHER } }, want: PICTURES },
		{ case: "a note whose own id is not read yet", path: ORIGINAL, ledger: { done: false, noteIds: {}, memory: { [SHARED]: ORIGINAL } }, want: PICTURES },
	])("$case", ({ path, ledger, want }) => {
		expect(look(path, TWO, {}, ownersOf(ledger))).toEqual(want);
	});
});

describe("a note with the duplicate lock draws no block", () => {
	it.each<{ case: string; path: string; locked: string[]; want: typeof BLOCKS }>([
		{ case: "two notes, one id, no owner memory: the first", path: ORIGINAL, locked: [ORIGINAL, COPY], want: PICTURES },
		{ case: "two notes, one id, no owner memory: the second", path: COPY, locked: [ORIGINAL, COPY], want: PICTURES },
		{ case: "control: the lock is lifted and the holder draws both blocks", path: ORIGINAL, locked: [], want: BLOCKS },
	])("$case", ({ path, locked, want }) => {
		const ledger = { done: true, noteIds: { [ORIGINAL]: SHARED, [COPY]: SHARED }, locked };
		expect(look(path, TWO, { [SHARED]: path }, ownersOf(ledger))).toEqual(want);
	});
});

describe("the census ending or an owner changing alone makes the blocks look again", () => {
	function watched(path: string, holders: Record<string, string>, owners: BlockOwners) {
		const host = { resolveSvg: (link: string) => link, noteFor: (id: string) => holders[id] ?? null, owners } as unknown as BlockEmbedHost;
		const built = noteState(path, TWO, host);
		let state = built.state;
		let asks = 0;
		const stop = lookAgainOnOwners(owners, (spec) => {
			asks++;
			state = state.update(spec).state;
		});
		return { now: () => ({ held: heldText(state, built.field), drawn: drawn(state) }), asks: () => asks, stop };
	}

	it.each<{ case: string; path: string; ledger: Ledger; before: Record<string, string>; after: Record<string, string>; census: boolean; first: typeof BLOCKS; then: typeof BLOCKS }>([
		{ case: "a vault with no memory: the census names the note, its blocks are drawn", path: ORIGINAL, ledger: { done: false, noteIds: { [ORIGINAL]: SHARED } }, before: {}, after: { [SHARED]: ORIGINAL }, census: true, first: PICTURES, then: BLOCKS },
		{ case: "a copy not yet repaired: the census names the original, the copy stays pictures", path: COPY, ledger: { done: false, noteIds: { [COPY]: SHARED }, memory: { [SHARED]: ORIGINAL } }, before: {}, after: { [SHARED]: ORIGINAL }, census: true, first: PICTURES, then: PICTURES },
		{ case: "an owner changes: the original is deleted and the copy is given the id", path: COPY, ledger: { done: true, noteIds: { [COPY]: SHARED } }, before: { [SHARED]: ORIGINAL }, after: { [SHARED]: COPY }, census: false, first: PICTURES, then: BLOCKS },
	])("$case", async ({ path, ledger, before, after, census, first, then }) => {
		const holders: Record<string, string> = { ...before };
		const owners = ownersOf(ledger);
		const note = watched(path, holders, owners);
		expect(note.now(), "before the change").toEqual(first);
		Object.assign(holders, after);
		if (census) ledger.done = true;
		owners.fire();
		owners.fire();
		expect(note.asks(), "the ask waits for the change in hand to finish").toBe(0);
		await Promise.resolve();
		expect(note.asks(), "two changes in one go ask once").toBe(1);
		expect(note.now(), "after the change, with no edit").toEqual(then);
		note.stop();
		owners.fire();
		await Promise.resolve();
		expect(note.asks(), "a stopped watch asks nothing").toBe(1);
	});
});

import { PageIdIndex } from "../model/PageIdIndex";

it.each(["current", "missing metadata", "different ID"])("uses current note evidence to show an editable block (%s)", state => {
	const noteIds: Record<string, string> = {};
	if (state !== "missing metadata") noteIds[ORIGINAL] = state === "current" ? SHARED : "different";
	const shown = look(ORIGINAL, TWO, { [SHARED]: ORIGINAL }, ownersOf({ done: true, noteIds }));
	expect(shown).toEqual(state === "current" ? BLOCKS : PICTURES);
});

it.each(["uninterrupted", "renamed", "deleted", "released"])("keeps a new note's block permission only through a continuous identity (%s)", state => {
	const index = new PageIdIndex();
	index.register(ORIGINAL, SHARED, true);
	const path = state === "renamed" ? OTHER : ORIGINAL;
	if (state === "renamed") index.handleRename(ORIGINAL, OTHER);
	if (state === "deleted") index.handleDelete(ORIGINAL);
	if (state === "released") index.release(ORIGINAL, SHARED);
	const proven = state === "uninterrupted" || state === "renamed";
	const owners = ownersOf({ done: false, noteIds: { [path]: SHARED } });
	owners.knownOwner = (id, source) => index.mintedBy(id, source);
	const shown = look(path, TWO, {}, owners);
	expect(shown).toEqual(proven ? BLOCKS : PICTURES);
});

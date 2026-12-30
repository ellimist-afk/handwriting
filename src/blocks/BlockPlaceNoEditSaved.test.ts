import { beforeAll, expect, it, vi } from "vitest";
import { BlockKeeper } from "./BlockKeep";
import { parsePage, serializePage } from "../model/PageData";
import { at, body, noteId, oldFiles, openNote } from "../../test/block-place/note";

vi.mock("obsidian", async (importOriginal) => {
	const { StateField } = await import("@codemirror/state");
	const field = <T>(value: T) => StateField.define<T>({ create: () => value, update: (v) => v });
	return { ...(await importOriginal<object>()), editorInfoField: field({ file: { path: "note.md" } }), editorLivePreviewField: field(true) };
});

const id = noteId + ".block1";
const picture = "note.block1.svg";
const end = [{ from: body.length, to: body.length, id }];

async function reopen(offsets: number[], state: "present" | "missing" | "damaged" = "present", made = true) {
	const disk = oldFiles(id, picture, made);
	const noteBytes = disk.pages[0]![1];
	const blockPlaces = offsets.map((from) => ({ pageId: id, from }));
	const saved = offsets.length ? JSON.stringify({ ...(JSON.parse(noteBytes) as object), blockPlaces }) : noteBytes;
	disk.pages[0] = [noteId, saved];
	if (state === "missing") disk.pages.pop();
	if (state === "damaged") disk.pages[1] = [id, '{"pageId":'];
	const note = openNote(disk);
	const keeper = new BlockKeeper(note.keep);
	try {
		const before = note.snapshot();
		const page = await note.keep.loadPage(id);
		const decoded = parsePage(note.pages.get(noteId)!, noteId);
		if (decoded.damaged || (page?.strokes[0]?.id === "first") !== (state === "present")) {
			throw Error("Unexpected page read");
		}
		const cm = note.editor(body, 0);
		const blocks = note.blocks(cm);
		const shown = await keeper.shown(id, picture);
		if (state === "present") await keeper.trashIfGone(id, picture);
		const roundTrip = JSON.parse(serializePage(decoded.data)) as { blockPlaces?: unknown };
		return {
			blocks, shown, before, after: note.snapshot(), writes: note.writes, trash: note.trash,
			places: roundTrip.blockPlaces, blockPlaces, page, text: cm.state.doc.toString(),
		};
	} finally {
		keeper.dispose();
		note.close();
	}
}

type Read = Awaited<ReturnType<typeof reopen>>;
let placed: Read, orphan: Read, duplicate: Read, older: Read;
beforeAll(async () => {
	placed = await reopen([at]);
	orphan = await reopen([]);
	duplicate = await reopen([0, at]);
	older = await reopen([], "present", false);
});

function observed(read: Read) {
	return { blocks: read.blocks, shown: read.shown, trash: read.trash, writes: read.writes, after: read.after, text: read.text };
}

it("5b A block with a saved place stays shown and out of the trash", () => {
	expect(observed(placed)).toEqual({
		blocks: [{ from: at, to: at, id }], shown: true, trash: [], writes: [], after: placed.before, text: body,
	});
});

it("5c A block without a place draws once at the end and keeps its original files", () => {
	expect(observed(orphan)).toEqual({ blocks: end, shown: true, trash: [], writes: [], after: orphan.before, text: body });
});

it("5d Two places for one page show the block once at the end", () => {
	expect(duplicate.blocks).toEqual(end);
	expect(duplicate.text).toBe(body);
	expect(duplicate.trash).toEqual([]);
	expect(duplicate.writes).toEqual([]);
	expect(duplicate.after).toEqual(duplicate.before);
});

it("5c A page an embed line showed, with no line and no place, is not drawn at the end and is not counted as shown", () => {
	expect({ blocks: older.blocks, shown: older.shown, text: older.text }).toEqual({ blocks: [], shown: false, text: body });
});

function untouched(read: Read) {
	expect(read.page).toBeNull();
	expect(read.places).toEqual(read.blockPlaces);
	expect(read.blocks).toEqual([]);
	expect(read.writes).toEqual([]);
	expect(read.trash).toEqual([]);
	expect(read.after).toEqual(read.before);
	expect(read.text).toBe(body);
}

it("5e Reading a missing page keeps its place and writes nothing", async () => {
	untouched(await reopen([at], "missing"));
});

it("5f Reading a damaged page keeps its place and writes nothing", async () => {
	untouched(await reopen([at], "damaged"));
});

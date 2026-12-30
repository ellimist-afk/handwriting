import { undo, undoDepth } from "@codemirror/commands";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { installFakeWindow } from "../../test/routerHarness";
import { at, body, noteId, oldFiles, openNote } from "../../test/block-place/note";

vi.mock("obsidian", async (importOriginal) => {
	const { StateField } = await import("@codemirror/state");
	const field = <T>(value: T) => StateField.define<T>({ create: () => value, update: (v) => v });
	return { ...(await importOriginal<object>()), editorInfoField: field({ file: { path: "note.md" } }), editorLivePreviewField: field(true) };
});

let restore: () => void;
const bytes = (text: string) => new TextEncoder().encode(text);
const front = "---\ntitle: Morning\n---\n\nAfter";
const fence = "Before\n\n~~~ts\nlet x = 1;\n~~~\n\nAfter";

async function insert(text: string, cursor: number, options: { type?: string; stroke?: boolean; fresh?: boolean } = {}) {
	const note = openNote(undefined, !options.fresh);
	try {
		const cm = note.editor(text, cursor);
		if (options.type) cm.dispatch({ ...cm.state.replaceSelection(options.type), userEvent: "input.type" });
		const original = cm.state.doc.toString();
		await note.insert(cm);
		const blocks = note.blocks(cm);
		if (blocks.length !== 1) throw Error("Insert must show one block");
		const pos = blocks[0]!;
		const inserted = cm.state.doc.toString();
		const id = options.stroke ? note.write(cm) : pos.id;
		const saved = note.pages.get(noteId);
		if (options.stroke && !saved) throw Error("The note ink file disappeared");
		const after = cm.state.doc.toString();
		const files = note.snapshot();
		const depth = undoDepth(cm.state);
		const undone = undo(cm);
		return {
			original, inserted, after, id, saved, depth, blocks, files,
			claims: note.claims, writes: note.writes, pictures: [...note.pictures.keys()],
			undo: { undone, text: cm.state.doc.toString(), blocks: note.blocks(cm), depth: undoDepth(cm.state) },
		};
	} finally {
		note.close();
	}
}

type Result = Awaited<ReturnType<typeof insert>>;
let reopened: Result["blocks"];
let blank: Result, fresh: Result, typed: Result, ink: Result, metadata: Result, code: Result;
beforeAll(async () => {
	restore = installFakeWindow();
	vi.stubGlobal("getComputedStyle", () => ({ lineHeight: "24px", paddingLeft: "0px", paddingRight: "0px" }));
	blank = await insert(body, at - 1);
	fresh = await insert(body, at - 1, { fresh: true });
	typed = await insert(body, body.indexOf("lake"), { type: "blue " });
	ink = await insert(body, at - 1, { stroke: true });
	const cold = openNote(ink.files);
	try {
		reopened = cold.blocks(cold.editor(body, 0));
	} finally {
		cold.close();
	}
	metadata = await insert(front, front.indexOf("Morning"));
	code = await insert(fence, fence.indexOf("let"));
});

afterAll(() => {
	vi.unstubAllGlobals();
	restore();
});

it("1a Insert leaves every character in the note alone", () => {
	expect(blank.inserted).toBe(body);
});

it("1b An empty block in a new note claims and records no page id", () => {
	expect({ claims: fresh.claims, saves: fresh.writes.filter((p) => !p.endsWith(".svg")), recorded: fresh.inserted.includes("handwriting-page-id:") })
		.toEqual({ claims: [], saves: [], recorded: false });
});

it("1c An empty block writes no picture", () => {
	expect({ files: blank.pictures, writes: blank.writes.filter((p) => p.endsWith(".svg")) }).toEqual({ files: [], writes: [] });
});

it("1d One Undo removes the empty block and restores the original note", () => {
	expect(blank.depth).toBe(1);
	expect(blank.undo).toEqual({ undone: true, text: body, blocks: [], depth: 0 });
});

it("1d One Undo leaves no page id in a note that started without one", () => {
	expect(fresh.undo.undone).toBe(true);
	expect(fresh.undo.blocks).toEqual([]);
	expect(fresh.undo.text).toBe(body);
});

it("1e One Undo removes the block and keeps the word typed just before it", () => {
	expect(typed.depth).toBe(2);
	expect(typed.undo).toEqual({ undone: true, text: body.replace("lake", "blue lake"), blocks: [], depth: 1 });
});

it("2a A new block occupies one point at a line start", () => {
	const { from, to } = blank.blocks[0]!;
	expect({ from, to, start: blank.inserted.lastIndexOf("\n", from - 1) + 1 }).toEqual({ from, to: from, start: from });
});

function outside(result: Result, closing: string) {
	const { from, to } = result.blocks[0]!;
	const end = result.inserted.lastIndexOf(closing);
	expect(end).toBeGreaterThan(0);
	expect(result.inserted.slice(0, end + closing.length)).toBe(result.original.slice(0, result.original.lastIndexOf(closing) + closing.length));
	expect(from).toBeGreaterThanOrEqual(end + closing.length);
	expect(to).toBeLessThanOrEqual(result.inserted.indexOf("After"));
}

it("2b A block inserted from frontmatter stays outside the frontmatter", () => {
	outside(metadata, "---");
});

it("2c A block inserted from code stays outside the fence", () => {
	outside(code, "~~~");
});

it("2d An existing picture embed still draws its block without rewriting the link", () => {
	const link = "![[note.block1.svg]]";
	const text = "Above\n\n" + link + "\n\nBelow";
	const from = text.indexOf(link);
	const picture = "note.block1.svg";
	const id = noteId + ".block1";
	const old = openNote(oldFiles(id, picture));
	try {
		const cm = old.editor(text, 0);
		const shown = [{ from, to: from + link.length, id }];
		expect(old.blocks(cm)).toEqual(shown);
		cm.dispatch({ selection: { anchor: text.length } });
		expect(old.blocks(cm)).toEqual(shown);
		expect(bytes(cm.state.doc.toString())).toEqual(bytes(text));
		expect(old.writes).toEqual([]);
	} finally {
		old.close();
	}
});

it("4a Adding ink to a block preserves the note bytes", () => {
	expect(bytes(ink.after)).toEqual(bytes(body));
});

it("4e Undo of the insert restores the original bytes after writing in the block", () => {
	expect(ink.undo.undone).toBe(true);
	expect(ink.undo.blocks).toEqual([]);
	expect(bytes(ink.undo.text)).toEqual(bytes(body));
});

it("5a The first stroke saves the block’s place in the note’s ink file", () => {
	expect(ink.saved).toContain(ink.id);
	expect(ink.writes).toContain(noteId);
	const from = ink.blocks[0]!.from;
	expect(reopened).toEqual([{ from, to: from, id: ink.id }]);
});

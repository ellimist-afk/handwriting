import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ListingAdapter } from "../../test/recover/findHarness";
import { recoverRig } from "../../test/recover/recoverHarness";
import { inlineInk } from "../inline/InkOverlay";
import { copySavePending } from "../inline/InlineInkStorePersist";
import { parseMarkdownPage } from "../model/MarkdownPage";
import { parsePage } from "../model/PageData";
import { findInkOffPage } from "../recover/FindInk";
import { canRecover } from "../recover/RecoverInk";
import {
	A, B, BROKEN, LIST_ID, NOTE_FILE, SHARED, UNREADABLE, WITH_ID,
	close, draw, holding, idIn, nextStart, pastEveryTimer, setUpStart, shown, start, tearDownStart, type Start,
} from "./unreadNoteRig.test.util";

beforeEach(setUpStart);
afterEach(tearDownStart);

const wait = (ms: number): Promise<unknown> => vi.advanceTimersByTimeAsync(ms);

async function unload(r: Start): Promise<void> {
	const done = r.plugin.finishPersistence();
	await pastEveryTimer();
	await done;
}

async function quit(r: Start): Promise<void> {
	const tasks: (() => Promise<void>)[] = [];
	r.plugin.flushOnQuit({ add: (task: () => Promise<void>) => tasks.push(task) });
	expect(tasks, "the window waits for the save").toHaveLength(1);
	const done = Promise.all(tasks.map((task) => task()));
	await pastEveryTimer();
	await done;
}

const ENDS: Record<string, (r: Start) => Promise<void>> = { "Obsidian is closed": quit, "the plugin is unloaded": unload };

async function apart(r: Start): Promise<string[][]> {
	const disk = new ListingAdapter();
	for (const dir of r.fake.dirs) disk.dirs.add(dir);
	for (const [path, text] of r.fake.files) disk.externalWrite(path, text);
	const notes: Record<string, string[]> = { [SHARED]: [A] };
	for (const [path, text] of r.texts) {
		const id = parseMarkdownPage(text).pageId;
		if (id) (notes[id] ??= []).push(path);
	}
	const { host, store } = recoverRig(disk, ".handwriting", Date.now, { notes });
	const { rows } = await findInkOffPage(disk, store.inkFolders(), host.lookups);
	return rows.filter((row) => row.notes.length === 0).map((row) => {
		expect(row).toMatchObject({ kind: "live", readable: true });
		expect(canRecover(row), "with New note").toBe(true);
		return parsePage(disk.files.get(row.path)!, row.pageId!).data.strokes.map((s) => s.id);
	});
}

async function copyDrawnOn(): Promise<{ r: Start; before: string }> {
	const r = start({ [A]: WITH_ID, [B]: WITH_ID }, { owners: { [SHARED]: A } });
	const before = r.fake.files.get(NOTE_FILE)!;
	r.reads(A);
	r.resolved();
	await draw(r, B, "early", 30, 100);
	expect(r.said.filter((line) => line.includes(UNREADABLE)), "premise: refused, told once").toHaveLength(1);
	expect(holding(r, "early"), "premise: in no file").toEqual([]);
	return { r, before };
}

describe.each(Object.keys(ENDS))("a copy drawn on before Obsidian has read it, and %s", (how) => {
	it("a moment after the pen is lifted: the stroke is whole on one page of its own, and the original is as it was", async () => {
		const { r, before } = await copyDrawnOn();
		const drawn = JSON.stringify(inlineInk.strokes(B)[0]);
		await ENDS[how]!(r);
		expect(await apart(r)).toEqual([["early"]]);
		const file = holding(r, "early")[0]!;
		expect(JSON.stringify(parsePage(r.fake.files.get(file)!, file.slice(13, -5)).data.strokes[0]), "as it was drawn").toBe(drawn);
		expect(r.fake.files.get(NOTE_FILE)).toBe(before);
		expect([r.texts.get(A), r.texts.get(B)]).toEqual([WITH_ID, WITH_ID]);
	});

	it("after a hide and a change: still one page, with the ink as it is at the end", async () => {
		const { r, before } = await copyDrawnOn();
		await draw(r, B, "second", 60, 100);
		r.plugin.flushOnHide();
		await wait(1_000);
		expect(await apart(r), "at the hide").toEqual([["early", "second"]]);
		inlineInk.applyRemove(B, ["early"]);
		await draw(r, B, "third", 90, 100);
		await ENDS[how]!(r);
		expect(await apart(r)).toEqual([["second", "third"]]);
		expect(r.fake.files.get(NOTE_FILE)).toBe(before);
	});
});

it("put away, then Obsidian reads the copy: the stroke is on the copy once, beside its older ink, and the original is as it was", async () => {
	const { r, before } = await copyDrawnOn();
	r.plugin.flushOnHide();
	await wait(1_000);
	expect(await apart(r)).toEqual([["early"]]);
	r.reads(B);
	await pastEveryTimer();
	expect(idIn(r, B), "premise: an id of its own").not.toBe(SHARED);
	expect.soft(r.onDisk(idIn(r, B)!)).toEqual(["orig", "early"]);
	expect.soft(await apart(r), "the page made at the hide stays, as with every other note").toEqual([["early"]]);
	expect.soft(shown(B)).toEqual(["orig", "early"]);
	await close(r);
	await nextStart(r);
	expect.soft(shown(B)).toEqual(["orig", "early"]);
	expect.soft(shown(A)).toEqual(["orig"]);
	expect.soft(r.fake.files.get(NOTE_FILE)).toBe(before);
});

it.each([["properties Obsidian cannot read", BROKEN], ["an id key the note cannot be given", LIST_ID]])("%s for the whole session: one page of its own, not one for each hide", async (_name, text) => {
	const r = start({ [A]: text, [B]: "Body\n" });
	const before = r.fake.files.get(NOTE_FILE);
	r.reads(A);
	r.reads(B);
	r.resolved();
	await draw(r, A, "first", 30);
	for (const [i, id] of ["second", "third"].entries()) {
		r.plugin.flushOnHide();
		await wait(1_000);
		await draw(r, A, id, 60 + 30 * i);
	}
	await close(r);
	expect(await apart(r)).toEqual([["first", "second", "third"]]);
	expect(copySavePending(inlineInk), "nothing waits any more").toBe(false);
	expect(r.texts.get(A)).toBe(text);
	expect(r.fake.files.get(NOTE_FILE)).toBe(before);
});

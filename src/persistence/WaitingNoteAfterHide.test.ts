import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ListingAdapter } from "../../test/recover/findHarness";
import { recoverRig } from "../../test/recover/recoverHarness";
import { ReplaceDisk, rig as restoreRig } from "../../test/recover/replaceHarness";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { targetAt, type AttachmentRecord } from "../inline/InkAttachments";
import { inlineInk } from "../inline/InkOverlay";
import { copySavePending } from "../inline/InlineInkStorePersist";
import { parseMarkdownPage } from "../model/MarkdownPage";
import { emptyPage, newPageId, parsePage, serializePage } from "../model/PageData";
import { findInkOffPage, type FoundRow } from "../recover/FindInk";
import { canRecover, recoverRow } from "../recover/RecoverInk";
import { replaceRow, REPLACE_WORDS } from "../recover/ReplaceInk";
import {
	A, B, NOTE_FILE, NO_ID, SHARED, THIRD, WITH_ID,
	close, draw, holding, idIn, nextStart, setUpStart, shown, start, tearDownStart, type Start,
} from "./unreadNoteRig.test.util";

beforeEach(setUpStart);
afterEach(tearDownStart);

const wait = (ms: number): Promise<unknown> => vi.advanceTimersByTimeAsync(ms);
const UNKNOWN = "---\ntitle: [Plan\ntags: old\n---\nBody\n";

const look = (list: readonly InkStroke[]): string[] => list.map((s) => `${s.id}${s.color === "#000" ? "" : ` ${s.color}`} at ${Math.round(s.points[0]!.x)}`);
const pageOf = (r: Start, id: string | null = SHARED): string[] => look(parsePage(r.fake.files.get(`.handwriting/${id}.json`)!, id!).data.strokes);
const apart = (r: Start): string[][] => [...r.fake.files.keys()].flatMap((path) => {
	const id = /^\.handwriting\/([^/.]+)\.json$/.exec(path)?.[1];
	return id === undefined || id === SHARED || [...r.texts.keys()].some((note) => idIn(r, note) === id) ? [] : [pageOf(r, id)];
});

const ORIG = "orig at 5", ONE = "one at 35", TWO = "two at 65", THREE = "three at 95";

async function waiting(notes: Record<string, string> = { [A]: UNKNOWN, [B]: WITH_ID }): Promise<Start> {
	const r = start(notes, { owners: { [SHARED]: A } });
	r.resolved();
	for (const path of Object.keys(notes)) r.reads(path);
	await wait(6_000);
	return r;
}

async function hide(r: Start): Promise<void> {
	r.plugin.flushOnHide();
	await wait(1_000);
}

async function putAway(): Promise<Start> {
	const r = await waiting();
	for (const [i, id] of ["one", "two", "three"].entries()) await draw(r, B, id, 30 * (i + 1), 10);
	expect(copySavePending(inlineInk), "premise: the save waits").toBe(true);
	await hide(r);
	expect(pageOf(r), "the note's page is not written").toEqual([ORIG]);
	expect(apart(r), "the strokes are on one page of their own").toEqual([[ONE, TWO, THREE]]);
	expect(copySavePending(inlineInk), "the note goes on waiting").toBe(true);
	return r;
}

async function mended(r: Start, text: string): Promise<void> {
	r.texts.set(A, text);
	r.reads(A);
	await wait(20_000);
}

const erase = (...ids: string[]) => inlineInk.applyRemove(B, ids);
function move(id: string): void {
	inlineInk.moveStrokes(B, [id], 200, 0);
	inlineInk.save(B);
}
function recolour(id: string): void {
	inlineInk.recolourStrokes(B, [id], ["#f00"]);
	inlineInk.save(B);
}
const piece = (id: string, x: number): InkStroke => {
	const two = inlineInk.strokes(B).find((s) => s.id === "two")!;
	return { ...two, id, points: two.points.map((p) => ({ ...p, x: p.x + x })) };
};

const CHANGES: Record<string, { change: () => void; want: string[] }> = {
	"one erased": { change: () => void erase("one"), want: [ORIG, TWO, THREE] },
	"all erased": { change: () => void erase("one", "two", "three"), want: [ORIG] },
	"one moved": { change: () => move("two"), want: [ORIG, ONE, "two at 265", THREE] },
	"one recoloured": { change: () => recolour("two"), want: [ORIG, ONE, "two #f00 at 65", THREE] },
	"one cut in two": {
		change: () => {
			const pieces = [piece("left", 1), piece("right", 7)];
			const [taken] = inlineInk.takeLive(B, ["two"]);
			inlineInk.reinsertLive(B, [{ index: taken!.index, pieces, parent: "two" }]);
			inlineInk.save(B);
		},
		want: [ORIG, ONE, "left at 66", "right at 72", THREE],
	},
	"one erased and a new one drawn": {
		change: () => {
			erase("one");
			const three = inlineInk.strokes(B).find((s) => s.id === "three")!;
			inlineInk.commitGesture(B, [{ ...three, id: "four", points: three.points.map((p) => ({ ...p, x: p.x + 30 })) }]);
		},
		want: [ORIG, TWO, THREE, "four at 125"],
	},
};

const ENDS: Record<string, (r: Start) => Promise<void>> = {
	"Obsidian is closed": close,
	"the app is put away again, then closed": async (r) => {
		await hide(r);
		await close(r);
	},
	"the wait ends with the note open, then ended by force": (r) => mended(r, NO_ID),
	"the wait ends with the note open, then closed": async (r) => {
		await mended(r, NO_ID);
		await close(r);
	},
	"put away again, the wait ends, then closed": async (r) => {
		await hide(r);
		await mended(r, NO_ID);
		await close(r);
	},
};

describe.each(Object.keys(CHANGES))("%s after the app was put away", (name) => {
	const { change, want } = CHANGES[name]!;

	it.each(Object.keys(ENDS))("%s: the page and the next start show what the user left", async (how) => {
		const r = await putAway();
		change();
		expect(look(inlineInk.strokes(B)), "premise: on the screen").toEqual(want);
		await ENDS[how]!(r);
		expect.soft(pageOf(r)).toEqual(want);
		await nextStart(r);
		expect.soft(look(inlineInk.strokes(B))).toEqual(want);
	});

	it("put away again and ended there by force: the strokes as they are now are on their page of their own, the note's page is as before", async () => {
		const r = await putAway();
		change();
		await hide(r);
		expect.soft(pageOf(r)).toEqual([ORIG]);
		expect.soft(apart(r)).toEqual([want.length === 1 ? [ONE, TWO, THREE] : want.slice(1)]);
		await nextStart(r);
		expect.soft(look(inlineInk.strokes(B))).toEqual([ORIG]);
	});

	it("the copy gets a page id of its own after that: it has what the user left, and the original has none of its strokes", async () => {
		const r = await putAway();
		change();
		await mended(r, WITH_ID);
		expect(idIn(r, B), "premise: an id of its own").not.toBe(SHARED);
		await close(r);
		expect.soft(pageOf(r, idIn(r, B))).toEqual(want);
		expect.soft(pageOf(r)).toEqual([ORIG]);
		await nextStart(r);
		expect.soft(look(inlineInk.strokes(B))).toEqual(want);
		expect.soft(shown(A)).toEqual(["orig"]);
	});
});

it("an erase undone after the app was put away again: the stroke is there once, in its place", async () => {
	const r = await putAway();
	const [gone] = erase("one");
	await hide(r);
	inlineInk.applyAdd(B, [gone!.stroke], [gone!.index]);
	await close(r);
	expect.soft(pageOf(r)).toEqual([ORIG, ONE, TWO, THREE]);
	await nextStart(r);
	expect.soft(shown(B)).toEqual(["orig", "one", "two", "three"]);
});

it("drawn after coming back, then ended by force: only what was drawn since the hide is in no file; with one more hide it is kept, with a close it is on the note", async () => {
	const r = await putAway();
	await draw(r, B, "later", 120, 40_000);
	expect.soft(holding(r, "later"), "ended by force here").toEqual([]);
	expect.soft(apart(r)).toEqual([[ONE, TWO, THREE]]);
	await hide(r);
	expect.soft(apart(r), "ended by force here").toEqual([[ONE, TWO, THREE, "later at 125"]]);
	await close(r);
	expect.soft(pageOf(r)).toEqual([ORIG, ONE, TWO, THREE, "later at 125"]);
});

it("nothing changed: a second hide writes nothing more, and the close puts the strokes on the page once", async () => {
	const r = await putAway();
	const at = r.steps.length;
	await hide(r);
	expect(r.steps.slice(at).filter((step) => /^(write|rename|remove) /.test(step))).toEqual([]);
	await close(r);
	expect(pageOf(r)).toEqual([ORIG, ONE, TWO, THREE]);
});

describe("a highlighter stroke under pen ink", () => {
	const inks = (): string[] => inlineInk.strokes(B).map((s, i) => `${s.tool} ${look(inlineInk.strokes(B))[i]!}`);
	async function ink(r: Start, path: string, id: string, at: number, tool: InkStroke["tool"]): Promise<void> {
		await inlineInk.ensureLoaded(path);
		const sample = parsePage(r.fake.files.get(NOTE_FILE)!, SHARED).data.strokes[0]!;
		const points = sample.points.map((p) => ({ ...p, x: p.x + at }));
		inlineInk.commitGesture(path, [{ ...sample, id, tool, points, bbox: computeBBox(points, sample.width * 2) }]);
		await wait(6_000);
	}
	const changes: Record<string, () => void> = {
		"the pen stroke moved": () => move("pen"),
		"the highlighter moved": () => move("marker"),
		"the pen stroke recoloured": () => recolour("pen"),
		"the highlighter recoloured": () => recolour("marker"),
	};

	it.each(Object.keys(changes))("%s after a hide, then closed: at the next start it is still under the pen ink, and all else as on the screen", async (name) => {
		const r = await waiting();
		await ink(r, B, "marker", 30, "highlighter");
		await ink(r, B, "pen", 31, "pen");
		await hide(r);
		await wait(30_000);
		changes[name]!();
		const screen = inks();
		expect(screen.map((s) => s.split(" ")[1])).toEqual(["orig", "marker", "pen"]);
		await close(r);
		await nextStart(r);
		expect(inks()).toEqual(screen);
	});

	it.each(Object.keys(changes))("on two copies that both drew, %s on one of them: each copy's strokes keep their order", async (name) => {
		const r = await waiting({ [A]: UNKNOWN, [B]: WITH_ID, [THIRD]: WITH_ID });
		await ink(r, B, "marker", 30, "highlighter");
		await ink(r, THIRD, "marker3", 32, "highlighter");
		await ink(r, B, "pen", 31, "pen");
		await ink(r, THIRD, "pen3", 33, "pen");
		await hide(r);
		await wait(30_000);
		changes[name]!();
		const screen = inks(), other = look(inlineInk.strokes(THIRD)).slice(1);
		await close(r);
		await nextStart(r);
		expect(inks().filter((s) => !s.includes("3 at"))).toEqual(screen);
		expect(look(inlineInk.strokes(B)).filter((s) => s.includes("3 at"))).toEqual(other);
	});
});

const ON_THE_PAGE: [string, () => void][] = [
	["erased", () => void erase("orig")],
	["moved", () => move("orig")],
	["recoloured", () => recolour("orig")],
];
it.each(ON_THE_PAGE)("a stroke that was on the page before, %s on the note that waits: the page keeps it as it was, and the next start shows it so, once", async (_how, change) => {
	const r = await putAway();
	change();
	await hide(r);
	await close(r);
	expect.soft(pageOf(r)).toEqual([ORIG, ONE, TWO, THREE]);
	await nextStart(r);
	expect.soft(look(inlineInk.strokes(B))).toEqual([ORIG, ONE, TWO, THREE]);
});

describe("a stroke that was on the page before, changed on the note that waits, and the wait ends with the note open", () => {
	const olds: Record<string, { change: () => void; want: string[] }> = {
		erased: { change: () => void erase("orig"), want: [] },
		moved: { change: () => move("orig"), want: ["orig at 205"] },
		recoloured: { change: () => recolour("orig"), want: ["orig #f00 at 5"] },
	};

	it.each(Object.keys(olds))("the copy gets a page id of its own: %s on the copy, and the original has it as it was", async (how) => {
		const r = await putAway();
		olds[how]!.change();
		await mended(r, WITH_ID);
		expect(idIn(r, B), "premise: an id of its own").not.toBe(SHARED);
		await close(r);
		await nextStart(r);
		expect.soft(look(inlineInk.strokes(B))).toEqual([...olds[how]!.want, ONE, TWO, THREE]);
		expect.soft(look(inlineInk.strokes(A))).toEqual([ORIG]);
	});

	it.each(Object.keys(olds))("the count finds that the page is this note's alone: %s on the note, with no close", async (how) => {
		const r = start({ [B]: WITH_ID });
		r.reads(B);
		await draw(r, B, "one", 30, 10);
		expect(copySavePending(inlineInk), "premise: the save waits for the count").toBe(true);
		await hide(r);
		expect(pageOf(r)).toEqual([ORIG]);
		olds[how]!.change();
		r.resolved();
		await wait(20_000);
		expect.soft(pageOf(r)).toEqual([...olds[how]!.want, ONE]);
		await nextStart(r);
		expect.soft(look(inlineInk.strokes(B))).toEqual([...olds[how]!.want, ONE]);
	});
});

it("strokes tied to a line of text: after a hide an erased one leaves the group, a moved one stays in it", async () => {
	const r = await waiting();
	for (const [i, id] of ["one", "two", "three"].entries()) await draw(r, B, id, 30 * (i + 1), 10);
	const group: AttachmentRecord = { v: 1, id: "g1", strokeIds: ["one", "two", "three"], target: targetAt("Body", 0, 4, "range"), ref: { x: 0, y: 10 }, layout: { width: 800, font: 16 }, probe: { id: "one", x: 35, y: 10 } };
	inlineInk.setAttachments(B, [group], true);
	inlineInk.save(B);
	await hide(r);
	erase("one");
	move("two");
	await close(r);
	expect.soft(pageOf(r)).toEqual([ORIG, "two at 265", THREE]);
	expect.soft((parsePage(r.fake.files.get(NOTE_FILE)!, SHARED).data.attachments ?? []).map((g) => (g as AttachmentRecord).strokeIds)).toEqual([["two", "three"]]);
});

it("strokes that begin to wait only after the hide, as the ink file was still being read: they go to a page of their own too", async () => {
	const r = await waiting();
	const read = r.fake.read.bind(r.fake);
	const sample = parsePage(r.fake.files.get(NOTE_FILE)!, SHARED).data.strokes[0]!;
	let go!: () => void;
	const gate = new Promise<void>((resolve) => (go = resolve));
	r.fake.read = async (path: string) => {
		if (path === NOTE_FILE) await gate;
		return read(path);
	};
	void inlineInk.ensureLoaded(B);
	inlineInk.commitGesture(B, [{ ...sample, id: "early", points: sample.points.map((p) => ({ ...p, x: p.x + 30 })) }]);
	await wait(100);
	r.plugin.flushOnHide();
	expect(holding(r, "early"), "premise: not kept by the hide's own keep").toEqual([]);
	await wait(100);
	go();
	await wait(1_500);
	expect.soft(pageOf(r)).toEqual([ORIG]);
	expect.soft(apart(r)).toEqual([["early at 35"]]);
	await close(r);
	expect.soft(pageOf(r)).toEqual([ORIG, "early at 35"]);
});

describe("ended by force while hidden: Recover ink at the next start", () => {
	async function found(r: Start, disk: ListingAdapter): Promise<{ rows: FoundRow[]; notes: Record<string, string[]> }> {
		for (const dir of r.fake.dirs) disk.dirs.add(dir);
		for (const [path, text] of [...r.fake.files, ...r.texts]) disk.externalWrite(path, text);
		const notes: Record<string, string[]> = {};
		for (const [path, text] of r.texts) {
			const id = parseMarkdownPage(text).pageId;
			if (id) (notes[id] ??= []).push(path);
		}
		const { host, store } = recoverRig(disk, ".handwriting", Date.now, { notes });
		const list = await findInkOffPage(disk, store.inkFolders(), host.lookups);
		return { rows: list.rows.filter((row) => row.pageId !== SHARED && row.kind === "live"), notes };
	}
	const inkAt = (disk: ListingAdapter, id: string): string[] => look(parsePage(disk.files.get(`.handwriting/${id}.json`)!, id).data.strokes);

	it.each([["the note still waits", false], ["the copy got a page id of its own at that start", true]] as const)("%s: one row holds the strokes whole; Restore leaves a note with ink alone; New note shows them once", async (_when, own) => {
		const r = await putAway();
		if (own) r.texts.set(A, WITH_ID);
		const n = await nextStart(r);
		if (own) expect(idIn(n, B), "premise: an id of its own").not.toBe(SHARED);
		expect(look(inlineInk.strokes(B)), "not on the note").toEqual([ORIG]);
		const disk = new ReplaceDisk();
		const { rows, notes } = await found(n, disk);
		expect(rows).toHaveLength(1);
		const row = rows[0]!;
		expect(inkAt(disk, row.pageId!)).toEqual([ONE, TWO, THREE]);
		expect(row, "the row names no note").toMatchObject({ notes: [], readable: true, canPutBack: true });
		const before = new Map(disk.files);
		const restore = restoreRig(disk, ".handwriting", Date.now, { notes, open: { path: B, pageId: idIn(n, B) } });
		expect(await replaceRow(row, restore.host as never)).toEqual({ replaced: false, reason: REPLACE_WORDS.noteHasInk });
		expect(disk.files, "nothing written").toEqual(before);
		expect(canRecover(row)).toBe(true);
		const kept = disk.files.get(row.path);
		const refused = await recoverRow(row, { ...recoverRig(disk, ".handwriting", Date.now, { notes, failSave: true }).host, newPageId } as never);
		expect(refused.recovered, "the ink file could not be written").toBe(false);
		expect(disk.files.get(row.path), "the row's file stands as it was").toBe(kept);
		const made = await recoverRow(row, { ...recoverRig(disk, ".handwriting", Date.now, { notes }).host, newPageId } as never);
		if (!made.recovered) throw new Error(made.reason);
		expect(inkAt(disk, made.pageId), "once in the new note").toEqual([ONE, TWO, THREE]);
		expect(disk.files.get(row.path), "New note takes nothing away").toBe(kept);
		expect(inkAt(disk, idIn(n, B)!), "the note is as it was").toEqual([ORIG]);
	});

	it("the note's own page has no ink: Restore puts the strokes on the open note once, and a second press leaves it so", async () => {
		const r = await putAway();
		r.fake.externalWrite(NOTE_FILE, serializePage({ ...emptyPage(SHARED), surface: "inline" }));
		const disk = new ReplaceDisk();
		const { rows, notes } = await found(r, disk);
		const { host } = restoreRig(disk, ".handwriting", Date.now, { notes, open: { path: B, pageId: SHARED } });
		const kept = disk.files.get(rows[0]!.path);
		const failing = { ...host, restoreOpen: () => Promise.reject(new Error("the disk refused the write")), store: { ...host.store, saveNow: () => Promise.reject(new Error("the disk refused the write")) } };
		expect((await replaceRow(rows[0]!, failing as never).catch(() => ({ replaced: false }))).replaced, "the write failed").toBe(false);
		expect(disk.files.get(rows[0]!.path), "the row's file stands as it was").toBe(kept);
		expect(await replaceRow(rows[0]!, host as never)).toMatchObject({ replaced: true, pageId: SHARED });
		expect(disk.files.get(rows[0]!.path), "Restore takes nothing away").toBe(kept);
		expect(inkAt(disk, SHARED)).toEqual([ONE, TWO, THREE]);
		expect(await replaceRow(rows[0]!, host as never)).toMatchObject({ replaced: false });
		expect(inkAt(disk, SHARED)).toEqual([ONE, TWO, THREE]);
	});
});

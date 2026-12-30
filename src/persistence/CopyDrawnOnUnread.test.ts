import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { inlineInk } from "../inline/InkOverlay";
import { parsePage } from "../model/PageData";
import { findInkOffPage } from "../recover/FindInk";
import { canRecover } from "../recover/RecoverInk";
import { ListingAdapter } from "../../test/recover/findHarness";
import { recoverRig } from "../../test/recover/recoverHarness";
import {
	A, B, NOTE_FILE, SHARED, WITH_ID,
	close, draw, drawUnread, holding, idIn, nextStart, pastEveryTimer, readsBeforeCount, setUpStart, shown, start, tearDownStart, type Start,
} from "./unreadNoteRig.test.util";

beforeEach(setUpStart);
afterEach(tearDownStart);

async function repaired(ids: string[], meanwhile: (r: Start) => void = () => undefined): Promise<{ r: Start; before: string | undefined }> {
	const r = start({ [A]: WITH_ID, [B]: WITH_ID }, { owners: { [SHARED]: A } });
	const before = r.fake.files.get(NOTE_FILE);
	await drawUnread(r, B, ids);
	await readsBeforeCount(r, A, B);
	meanwhile(r);
	r.resolved();
	return { r, before };
}

function gated(r: Start, gate: () => Promise<void>): void {
	const disk = r.fake as unknown as { read: (path: string) => Promise<string> };
	const read = disk.read;
	disk.read = async (path) => {
		const id = inlineInk.pageIdOf(B);
		if (id && id !== SHARED && path === `.handwriting/${id}.json`) await gate();
		return read(path);
	};
}

async function keptApart(r: Start, id: string): Promise<void> {
	const at = holding(r, id);
	expect(at, "in one file").toHaveLength(1);
	const pageId = at[0]!.replace(".handwriting/", "").replace(".json", "");
	expect([idIn(r, A), idIn(r, B)], "no note's file").not.toContain(pageId);
	expect(parsePage(r.fake.files.get(at[0]!)!, pageId).data.strokes.map((s) => s.id)).toEqual([id]);
	const disk = new ListingAdapter();
	for (const dir of r.fake.dirs) disk.dirs.add(dir);
	for (const [path, text] of r.fake.files) disk.externalWrite(path, text);
	const { host, store } = recoverRig(disk, ".handwriting", Date.now, { notes: { [idIn(r, A)!]: [A], [idIn(r, B)!]: [B] } });
	const { rows } = await findInkOffPage(disk, store.inkFolders(), host.lookups);
	const row = rows.find((entry) => entry.path === at[0]);
	expect(row, "Recover ink lists it").toMatchObject({ kind: "live", notes: [], readable: true });
	expect(canRecover(row!), "with New note").toBe(true);
}

async function end(r: Start, how: "closed" | "put away"): Promise<void> {
	if (how === "closed") return close(r);
	r.plugin.flushOnHide();
	await vi.advanceTimersByTimeAsync(100);
}

describe("a copy drawn on before Obsidian has read it, the original known", () => {
	it.each([["one stroke", ["early"]], ["two strokes", ["early", "second"]]] as const)("%s: the copy keeps its older ink beside the new, once each, and the original is as it was", async (_name, ids) => {
		const { r, before } = await repaired([...ids]);
		await pastEveryTimer();
		const id = idIn(r, B)!;
		expect(id, "the copy has an id of its own").not.toBe(SHARED);
		expect.soft(r.onDisk(id), "the copy's ink file").toEqual(["orig", ...ids]);
		expect.soft(shown(B), "on the screen").toEqual(["orig", ...ids]);
		expect.soft(r.told, "the panes on the copy are told to draw it").toContain(B);
		for (const stroke of ids) expect.soft(holding(r, stroke), "in the copy's file and no other").toEqual([`.handwriting/${id}.json`]);
		await draw(r, B, "later", 90);
		expect.soft(r.onDisk(id)).toEqual(["orig", ...ids, "later"]);
		await close(r);
		await nextStart(r);
		expect.soft(shown(B)).toEqual(["orig", ...ids, "later"]);
		expect.soft(shown(A)).toEqual(["orig"]);
		expect.soft(r.fake.files.get(NOTE_FILE), "the original's ink file").toBe(before);
	});

	it("Obsidian closed in the moment of the repair: the same at the next start", async () => {
		const { r, before } = await repaired(["early"]);
		await close(r);
		expect.soft(r.fake.files.get(NOTE_FILE)).toBe(before);
		await nextStart(r);
		expect.soft(shown(B)).toEqual(["orig", "early"]);
		expect.soft(shown(A)).toEqual(["orig"]);
	});

	it("another program held the copy when it was drawn on: the same", async () => {
		const r = start({ [A]: WITH_ID, [B]: WITH_ID }, { owners: { [SHARED]: A } });
		const before = r.fake.files.get(NOTE_FILE);
		const vault = r.plugin.app.vault as { process: (file: { path: string }, fn: (data: string) => string) => Promise<string> };
		const process = vault.process;
		vault.process = () => Promise.reject(Object.assign(new Error("EBUSY"), { code: "EBUSY" }));
		await draw(r, B, "early", 30, 100);
		vault.process = process;
		expect(inlineInk.byPath.get(B), "premise: no page id, and not refused").toMatchObject({ pageId: null, claimRefused: false });
		for (const path of [A, B]) r.reads(path);
		r.resolved();
		await pastEveryTimer();
		expect.soft(r.onDisk(idIn(r, B)!)).toEqual(["orig", "early"]);
		expect.soft(shown(B)).toEqual(["orig", "early"]);
		await close(r);
		await nextStart(r);
		expect.soft(shown(B)).toEqual(["orig", "early"]);
		expect.soft(shown(A)).toEqual(["orig"]);
		expect.soft(r.fake.files.get(NOTE_FILE)).toBe(before);
	});

	it.each([50, 300, 1000, 3000])("Obsidian at rest, a copy just made, and another program holds it for %i ms when it is drawn on: the same", async (ms) => {
		const r = start({ [A]: WITH_ID, [B]: WITH_ID }, { owners: { [SHARED]: A } });
		const before = r.fake.files.get(NOTE_FILE);
		const vault = r.plugin.app.vault as { process: (file: { path: string }, fn: (data: string) => string) => Promise<string>; getMarkdownFiles: () => { path: string }[] };
		const { process, getMarkdownFiles } = vault;
		vault.getMarkdownFiles = () => getMarkdownFiles().filter((file) => file.path !== B);
		r.reads(A);
		r.resolved();
		await pastEveryTimer();
		vault.getMarkdownFiles = getMarkdownFiles;
		vault.process = () => Promise.reject(Object.assign(new Error("EBUSY"), { code: "EBUSY" }));
		window.setTimeout(() => void (vault.process = process), ms);
		await draw(r, B, "early", 30, 10);
		expect(inlineInk.byPath.get(B), "premise: no page id, and not refused").toMatchObject({ pageId: null, claimRefused: false });
		await vi.advanceTimersByTimeAsync(ms + 100);
		r.reads(B);
		await pastEveryTimer();
		expect.soft(r.onDisk(idIn(r, B)!)).toEqual(["orig", "early"]);
		expect.soft(shown(B)).toEqual(["orig", "early"]);
		await close(r);
		await nextStart(r);
		expect.soft(shown(B)).toEqual(["orig", "early"]);
		expect.soft(shown(A)).toEqual(["orig"]);
		expect.soft(r.fake.files.get(NOTE_FILE)).toBe(before);
	});

	it("the original still unread at the count: the copy waits, and is repaired the same way once the original is read", async () => {
		const r = start({ [A]: WITH_ID, [B]: WITH_ID }, { owners: { [SHARED]: A } });
		const before = r.fake.files.get(NOTE_FILE);
		await drawUnread(r, B, ["early"]);
		await readsBeforeCount(r, B);
		r.resolved();
		await pastEveryTimer();
		expect.soft(r.plugin.settings.pageOwners, "the original is still noted").toEqual({ [SHARED]: A });
		r.reads(A);
		await pastEveryTimer();
		const id = idIn(r, B)!;
		expect(id).not.toBe(SHARED);
		expect.soft(r.onDisk(id)).toEqual(["orig", "early"]);
		await close(r);
		await nextStart(r);
		expect.soft(shown(B)).toEqual(["orig", "early"]);
		expect.soft(shown(A)).toEqual(["orig"]);
		expect.soft(r.fake.files.get(NOTE_FILE)).toBe(before);
	});

	it("the copied file cannot be read at that moment: nothing goes over it, and the stroke is saved beside the older ink at the next read", async () => {
		let busy = true;
		const { r } = await repaired(["early"], (run) => {
			const disk = run.fake as unknown as { read: (path: string) => Promise<string> };
			const read = disk.read;
			disk.read = async (path) => {
				if (busy && path !== NOTE_FILE && path.startsWith(".handwriting/")) throw Object.assign(new Error("EBUSY"), { code: "EBUSY" });
				return read(path);
			};
		});
		await pastEveryTimer();
		const id = idIn(r, B)!;
		expect(id).not.toBe(SHARED);
		expect.soft(r.onDisk(id), "the copied file as it was").toEqual(["orig"]);
		expect.soft(shown(B), "the stroke stays on the screen").toContain("early");
		busy = false;
		await inlineInk.ensureLoaded(B);
		await pastEveryTimer();
		expect.soft(r.onDisk(id)).toEqual(["orig", "early"]);
		expect.soft(shown(B)).toEqual(["orig", "early"]);
	});

	it.each(["closed", "put away"] as const)("the copied file cannot be read, and Obsidian is %s: the stroke is in a page of its own, and the copied file is as it was", async (how) => {
		const { r, before } = await repaired(["early"], (run) => gated(run, () => Promise.reject(Object.assign(new Error("EBUSY"), { code: "EBUSY" }))));
		await pastEveryTimer();
		await end(r, how);
		expect.soft(r.onDisk(idIn(r, B)!), "the copied file").toEqual(["orig"]);
		await keptApart(r, "early");
		await nextStart(r);
		expect.soft(shown(B)).toEqual(["orig"]);
		expect.soft(shown(A)).toEqual(["orig"]);
		expect.soft(r.fake.files.get(NOTE_FILE)).toBe(before);
	});

	it.each(["closed", "put away"] as const)("the read of the copied file is still out when Obsidian is %s: the stroke is in a page of its own, and a read that ends after all brings both on the copy", async (how) => {
		let answer = (): void => undefined;
		const out = new Promise<void>((resolve) => (answer = resolve));
		const { r, before } = await repaired(["early"], (run) => gated(run, () => out));
		await vi.advanceTimersByTimeAsync(200);
		expect(inlineInk.byPath.get(B)?.loadInFlight, "premise: the read is out").not.toBeNull();
		await end(r, how);
		expect.soft(r.onDisk(idIn(r, B)!), "the copied file").toEqual(["orig"]);
		await keptApart(r, "early");
		answer();
		await pastEveryTimer();
		expect.soft(shown(B)).toEqual(["orig", "early"]);
		expect.soft(r.onDisk(idIn(r, B)!)).toEqual(["orig", "early"]);
		await nextStart(r);
		expect.soft(shown(B)).toEqual(["orig", "early"]);
		expect.soft(shown(A)).toEqual(["orig"]);
		expect.soft(r.fake.files.get(NOTE_FILE)).toBe(before);
	});

	it("a note with no ink file at all: the copy's stroke is saved in a file of its own", async () => {
		const { r } = await repaired(["early"], (run) => void run.fake.files.delete(NOTE_FILE));
		await vi.advanceTimersByTimeAsync(1000);
		await pastEveryTimer();
		const id = idIn(r, B)!;
		expect(id).not.toBe(SHARED);
		expect.soft(r.onDisk(id)).toEqual(["early"]);
		expect.soft(r.fake.files.has(NOTE_FILE)).toBe(false);
	});
});

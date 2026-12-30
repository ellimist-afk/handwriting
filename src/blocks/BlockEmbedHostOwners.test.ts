import { draws, hostOn as makeHost } from "./blockCopyHost.test.util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TFile } from "obsidian";
import { inlineInk } from "../inline/InkOverlay";
import { COPY_PAGE_ATTR } from "../ink/SvgExport";
import { emptyPage, serializePage } from "../model/PageData";
import { blockHeldAway } from "./BlockEmbedExtension";
import { A, B, BLOCK_1, BLOCK_2, SHARED, setUpRig, tearDownRig, type Rig } from "./blockDuplicateMoveRig.test.util";

const hostOn = (paths: string[]) => makeHost(paths, unload);
const unload: (() => void)[] = [];

const NEW_NOTE = "New.md";

function blockOf(r: Rig, pageId: string, svgPath: string): void {
	const page = emptyPage(pageId);
	page.surface = "block";
	page.blockBox = { width: 600, height: 120 };
	r.fake.externalWrite(`.handwriting/${pageId}.json`, serializePage(page));
	r.fake.externalWrite(svgPath, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 120" ${COPY_PAGE_ATTR}="${pageId}"></svg>`);
}

beforeEach(setUpRig);
afterEach(() => {
	for (const run of unload.splice(0)) run();
	tearDownRig();
});

describe("the plugin's host says which live note holds a note id", () => {
	it.each<{ case: string; setUp: (r: Rig) => void; id: string; want: string | null }>([
		{ case: "the ledger names a live note", setUp: (r) => r.plugin.pageIds.register(A, SHARED), id: SHARED, want: A },
		{ case: "no note holds the id", setUp: () => undefined, id: "unheld-id", want: null },
		{ case: "the ledger still names the holder, its file is gone", setUp: (r) => (r.plugin.pageIds.register(A, SHARED), r.texts.delete(A)), id: SHARED, want: null },
	])("$case", ({ setUp, id, want }) => {
		const { r, host } = hostOn([A, B]);
		setUp(r);
		expect(host.noteFor?.(id)).toBe(want);
	});

	it("a draw through it: the copy shows the original's blocks as pictures, the original draws them", () => {
		const { r, host } = hostOn([A, B]);
		r.plugin.pageIds.register(A, SHARED);
		expect(draws(r, host, B), "the copy draws none of the original's blocks").toEqual([]);
		expect(draws(r, host, A), "the original draws its blocks").toEqual([BLOCK_1, BLOCK_2]);
	});
});

describe("the plugin's host before the census and with the duplicate lock", () => {
	it("the census is done once the plugin's id watch is ready", () => {
		const { r, host } = hostOn([A]);
		r.plugin.pageIdWatchReady = false;
		expect(host.owners?.censusDone()).toBe(false);
		r.plugin.pageIdWatchReady = true;
		expect(host.owners?.censusDone()).toBe(true);
	});

	it.each<{ case: string; memory: Record<string, string>; want: boolean }>([
		{ case: "the saved owner memory names the note", memory: { [SHARED]: A }, want: true },
		{ case: "the memory names another note", memory: { [SHARED]: B }, want: false },
		{ case: "the memory names none", memory: {}, want: false },
	])("$case: known as the owner = $want", ({ memory, want }) => {
		const { r, host } = hostOn([A, B]);
		r.plugin.settings.pageOwners = memory;
		expect(host.owners?.knownOwner(SHARED, A)).toBe(want);
	});

	it("a claim that writes a new id makes the note known as its owner; a claim that finds the note's id does not", async () => {
		const { r, host } = hostOn([A, B]);
		r.plugin.pageIdWatchReady = false;
		r.texts.set(B, "Body\n");
		const made = await r.plugin.claimNotePageId(B, "new-id");
		expect(made.pageId, "precondition: the claim wrote the new id").toBe("new-id");
		expect(host.owners?.knownOwner("new-id", B)).toBe(true);
		const found = await r.plugin.claimNotePageId(A, "other-new-id");
		expect(found.pageId, "precondition: the claim found the note's id").toBe(SHARED);
		expect(r.plugin.pageIds.owner(SHARED), "precondition: the ledger names the note that claimed").toBe(A);
		expect(host.owners?.knownOwner(SHARED, A), "a copy claiming the id it carries is not known by that").toBe(false);
	});

	it("before the census: a copy's first stroke claims the id it carries, its blocks stay pictures; a new note's claim writes its id, its block draws at once", async () => {
		const { r, host } = hostOn([A, B]);
		r.plugin.pageIdWatchReady = false;
		r.plugin.settings.pageOwners = { [SHARED]: A };
		await r.plugin.claimNotePageId(B, "first-stroke-id");
		expect(r.plugin.pageIds.owner(SHARED), "precondition: the copy's claim made it the ledger's owner").toBe(B);
		expect(draws(r, host, B), "the copy draws none of the original's blocks: no pen reaches their pages").toEqual([]);
		expect(draws(r, host, A), "the original, named by the memory, draws its blocks").toEqual([BLOCK_1, BLOCK_2]);
		r.texts.set(NEW_NOTE, "Body\n\n![[New.block1.svg]]\n");
		const made = await r.plugin.claimNotePageId(NEW_NOTE, "new-id");
		expect(made.pageId, "precondition: the claim wrote the new id").toBe("new-id");
		blockOf(r, "new-id.block1", "New.block1.svg");
		expect(draws(r, host, NEW_NOTE), "the new note's block draws at once").toEqual(["new-id.block1"]);
	});

	it("the duplicate lock of the note is read", async () => {
		const { host } = hostOn([A, B]);
		await inlineInk.ensureLoaded(A);
		expect(host.owners?.duplicateLocked(A)).toBe(false);
		inlineInk.markDuplicateLocked(A, B);
		expect(host.owners?.duplicateLocked(A)).toBe(true);
	});

	it("the ledger's changes reach the host's watch, and stop when asked", () => {
		const { r, host } = hostOn([A]);
		let heard = 0;
		const stop = host.owners!.onChange(() => heard++);
		r.plugin.pageIds.register(A, SHARED);
		r.plugin.pageIds.claimOwnership(SHARED, A);
		r.plugin.pageIds.release(A, SHARED);
		r.plugin.pageIds.rebuild([{ path: A, id: SHARED }]);
		expect(heard).toBe(4);
		stop();
		r.plugin.pageIds.handleDelete(A);
		expect(heard).toBe(4);
	});
});

describe("only the current holder draws a block after startup", () => {
	it.each(["unclaimed", "missing file", "released", "locked", "another note"] as const)("a block stays a picture when its id is %s", async (state) => {
		const { r, host } = hostOn([A, B]);
		if (state !== "unclaimed") r.plugin.pageIds.register(A, SHARED);
		if (state === "missing file") r.texts.delete(A);
		if (state === "released") r.plugin.pageIds.release(A, SHARED);
		if (state === "another note") r.plugin.pageIds.claimOwnership(SHARED, B);
		if (state === "locked") {
			await inlineInk.ensureLoaded(A);
			inlineInk.markDuplicateLocked(A, B);
		}
		if (state === "missing file") {
			expect(blockHeldAway(BLOCK_1, A, host.noteFor, host.owners)).toBe(true);
		} else expect(draws(r, host, A)).toEqual([]);
	});

	it.each([1, 2])("a copy with %i block pictures cannot acquire them when the original disappears", (count) => {
		const { r, host } = hostOn([A, B]);
		if (count === 1) r.texts.set(B, r.texts.get(B)!.split("![[Original.block2")[0]!);
		r.plugin.pageIds.register(A, SHARED);
		expect(draws(r, host, A)).toEqual([BLOCK_1, BLOCK_2]);
		expect(draws(r, host, B)).toEqual([]);
		r.plugin.pageIds.handleDelete(A);
		expect(draws(r, host, B)).toEqual([]);
		r.plugin.pageIds.register(A, SHARED);
		expect(draws(r, host, B)).toEqual([]);
		expect(draws(r, host, A)).toEqual([BLOCK_1, BLOCK_2]);
	});
});

describe("the plugin's host gives the address Obsidian's own picture of a block loads", () => {
	it("the vault's address of the block's svg, with the file's time; none for a path with no file", () => {
		const { r, host } = hostOn([A]);
		const svg = Object.assign(new TFile(), { path: "Original.block1.svg", name: "Original.block1.svg", basename: "Original.block1", extension: "svg", stat: { ctime: 1, mtime: 7, size: 1 } });
		const notes = r.plugin.app.vault.getAbstractFileByPath;
		r.plugin.app.vault.getAbstractFileByPath = (p: string) => (p === svg.path ? svg : notes(p));
		r.plugin.app.vault.getResourcePath = (f: typeof svg) => `app://vault/${f.path}?${f.stat.mtime}`;
		expect(host.pictureSrc?.(svg.path)).toBe("app://vault/Original.block1.svg?7");
		svg.stat.mtime = 9;
		expect(host.pictureSrc?.(svg.path), "the file written again: its new time").toBe("app://vault/Original.block1.svg?9");
		expect(host.pictureSrc?.("Gone.block1.svg")).toBeNull();
	});
});

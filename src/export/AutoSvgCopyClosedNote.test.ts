/**
 * Saves this device makes past the note's own host, on a note that is not open: Restore on the Recover ink list, a
 * fork pick, and New note on the Recover ink list. Setting on: the page is owed, and one copy is written after the data
 * save lands (at the note's opening, since a closed note's ink is not read). Setting off: nothing owed, no copy. Real
 * PageStore over the list's adapter, real InlineInkStore, the store wrapped as the plugin wraps it, the real copier
 * over a vault in memory.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { inlineInk } from "../inline/InkOverlay";
import { claimMarkdown } from "../inline/InlineClaim";
import type { InlineInkHost } from "../inline/InlineInkStore";
import { parsePage } from "../model/PageData";
import { applyForkDecision, forkHostFor, recordFork, resetForks, scanForForks } from "../persistence/ForkResolution";
import { PageStore } from "../persistence/PageStore";
import { notOpenedLine, recoverHostFor, recoverRow } from "../recover/RecoverInk";
import { replaceRow } from "../recover/ReplaceInk";
import { replaceHostFor } from "../recover/ReplaceInkHost";
import { installFakeWindow } from "../../test/routerHarness";
import { ListingAdapter, lookups, pageText, rowFor, runFind } from "../../test/recover/findHarness";
import { idLineIn } from "../../test/recover/recoverHarness";
import { emptyCopySvg, readSvgCopyMarker } from "../ink/SvgExport";
import { AutoSvgCopy, type AutoSvgCopyHost } from "./AutoSvgCopy";
import { markOwedOnSaves, tellInkReads } from "./AutoSvgCopyHost";

const F = ".handwriting";
const FOLDERS = [F, "handwriting"];
const ID = "X";
const NOTE = "A.md";
const LIVE = `${F}/${ID}.json`;
const KEPT = `${F}/${ID}.conflict-1700000000000.json`;
const SVG = "A.ink.svg";
const TRASH = `${F}/trash`;
const TRASHED = `${TRASH}/${ID}-5000.json`;
const NEW_ID = "page-r1";
const NEW_NOTE = "A.recover.md";
const NEW_SVG = "A.recover.ink.svg";

let undoWindow: () => void = () => {};
beforeEach(() => {
	undoWindow = installFakeWindow();
	vi.useFakeTimers();
	vi.spyOn(console, "warn").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
	inlineInk.byPath.clear();
	inlineInk.firstWrites.clear();
	inlineInk.pendingPersists.clear();
	(inlineInk as unknown as { host: InlineInkHost | null }).host = null;
	resetForks();
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	undoWindow();
});

const idsIn = (text: string | undefined): string[] => (text === undefined ? [] : parsePage(text, ID).data.strokes.map((s) => s.id));

/** The id line of a note made during the cell; null for any other path. */
const madeNoteId = (d: ListingAdapter, p: string): string | null => (p.endsWith(".md") && d.files.has(p) ? idLineIn(d.files.get(p)!) : null);

/** A closed note on page X, its live file as `live` holds, a store wrapped as the plugin wraps it, and the copier. */
function rig(live: string[], on: boolean) {
	const d = new ListingAdapter();
	d.dirs.add(F);
	d.externalWrite(NOTE, `---\nhandwriting-page-id: ${ID}\n---\nwords\n`);
	d.externalWrite(LIVE, pageText(ID, live, { surface: "inline" }));
	const store = new PageStore({ vault: { adapter: d } }, F, () => 9000);
	inlineInk.attachHost({
		readPageId: (p) => (p === NOTE ? ID : madeNoteId(d, p)),
		claimId: async () => ({ pageId: ID }),
		loadSidecar: (id) => store.load(id),
		scheduleSidecar: (id, page) => store.schedule(id, page),
		scheduleSidecarNow: (id, page) => store.saveNow(id, page),
		notify: () => {},
	});
	const svgs = new Map<string, string>();
	const writes: Array<{ path: string; liveAtWrite: string[] }> = [];
	const keep = (p: string, t: string): void => {
		svgs.set(p, t);
		writes.push({ path: p, liveAtWrite: idsIn(d.files.get(LIVE)) });
	};
	const host: AutoSvgCopyHost = {
		enabled: () => on,
		// A note made during the cell, as the plugin finds it: by its loaded record, and by its id line.
		pathForPageId: (id) => (id === ID ? NOTE : inlineInk.pathForPageId(id)),
		pageIdForPath: (p) => (p === NOTE ? ID : madeNoteId(d, p)),
		noteExists: (p) => p === NOTE || madeNoteId(d, p) !== null,
		strokes: (p) => (inlineInk.isLoaded(p) ? inlineInk.strokes(p) : null),
		noteInk: (p) => (inlineInk.isLoaded(p) ? inlineInk.strokes(p) : null),
		landedStamp: (id) => store.knownHash.get(id),
		hasQueuedWrite: (id) => store.hasQueuedWrite(id),
		watchPens: () => {},
		pensDown: () => false,
		untilPensUp: async () => {},
		exists: async (p) => svgs.has(p),
		read: async (p) => svgs.get(p)!,
		stat: async (p) => (svgs.has(p) ? { mtime: 1, size: svgs.get(p)!.length } : null),
		create: async (p, t) => keep(p, t),
		modify: async (p, t) => keep(p, t),
		loadOwed: () => null,
		saveOwed: () => {},
	};
	const copier = new AutoSvgCopy(host);
	markOwedOnSaves(store, copier);
	tellInkReads(store, copier);
	return { d, store, copier, svgs, writes };
}

async function run(ms = 0): Promise<void> {
	await vi.advanceTimersByTimeAsync(ms);
	for (let i = 0; i < 40; i++) await vi.advanceTimersByTimeAsync(0);
}

/** The note opened after the act: its ink read, then the copier told. */
async function openNote(r: ReturnType<typeof rig>): Promise<void> {
	await inlineInk.ensureLoaded(NOTE);
	r.copier.opened(NOTE);
	await run(1000);
}

/** The parts of the plugin the Recover ink list's Restore reads, with no note open. */
function listPlugin(r: ReturnType<typeof rig>) {
	return {
		app: { vault: { adapter: r.d, getFileByPath: () => null, getMarkdownFiles: () => [{ path: NOTE }] }, loadLocalStorage: () => null },
		store: r.store,
		notePathFor: () => NOTE,
		activeInkSurface: () => null,
		pdfStore: {
			restoreRevision: () => false, generation: () => null, inkReady: () => true, hasInk: () => false,
			damagedLockLosesNothing: () => true, isEarlyBlank: () => false, waitingDeletions: () => new Set<string>(),
		},
		pdfInk: new Map(), pdfIds: new Map(), pdfFiles: new Map(),
		declaimTimers: new Map<string, number>(),
	};
}

/** Restore on the Recover ink list, onto the closed note, from its kept copy. */
async function restoreFromList(r: ReturnType<typeof rig>): Promise<void> {
	const look = lookups({ [ID]: [NOTE] });
	const row = rowFor(await runFind(r.d, FOLDERS, look), KEPT);
	expect(row, "precondition: the note's own kept copy, which the list can put back").toMatchObject({ pageId: ID, canPutBack: true, notes: [NOTE] });
	const host = replaceHostFor(listPlugin(r) as never, look);
	host.confirm = vi.fn(async () => true);
	const result = await replaceRow(row, host);
	expect(result, "precondition: Restore put the kept ink on the note").toMatchObject({ replaced: true, pageId: ID });
}

/** A fork pick on the closed note: "Take the other" puts the kept copy's ink on the page. */
async function takeTheOther(r: ReturnType<typeof rig>): Promise<void> {
	const fork = forkHostFor({ adapter: r.d, store: r.store, restoreOpen: async () => false });
	const rec = (await scanForForks(fork, F)).find((x) => x.pageId === ID && x.incomingPath === KEPT);
	expect(rec, "precondition: the kept copy is listed as a fork of the page").toBeDefined();
	recordFork(rec!);
	const out = await applyForkDecision(fork, rec!, "take-theirs");
	expect(out, "precondition: the pick wrote the page").toMatchObject({ kind: "applied", wrote: true });
}

const acts: Array<{ name: string; live: string[]; act: (r: ReturnType<typeof rig>) => Promise<void> }> = [
	{ name: "Restore on the Recover ink list", live: [], act: restoreFromList },
	{ name: "a fork pick (Take the other)", live: ["mine"], act: takeTheOther },
];

describe("a save past the note's host, on a closed note", () => {
	for (const { name, live, act } of acts) {
		it(`${name}, setting on: owed, and one copy written after the data save lands, at the note's opening`, async () => {
			const r = rig(live, true);
			r.d.externalWrite(KEPT, pageText(ID, ["r1"], { surface: "inline" }));
			await act(r);
			await r.store.flush();
			await run();
			expect(idsIn(r.d.files.get(LIVE)), "precondition: the data save landed").toEqual(["r1"]);
			expect(r.copier.isOwed(ID)).toBe(true);
			expect(r.writes, "no copy while the note is closed (its ink is not read)").toEqual([]);
			await openNote(r);
			expect(r.writes).toEqual([{ path: SVG, liveAtWrite: ["r1"] }]);
			expect(readSvgCopyMarker(r.svgs.get(SVG)!)).toEqual({ pageId: ID, stamp: r.store.knownHash.get(ID) });
			expect(r.copier.isOwed(ID)).toBe(false);
			await openNote(r);
			expect(r.writes, "one copy, not one per opening").toHaveLength(1);
		});

		it(`${name}, setting off: nothing owed, and no copy at the note's opening`, async () => {
			const r = rig(live, false);
			r.d.externalWrite(KEPT, pageText(ID, ["r1"], { surface: "inline" }));
			await act(r);
			await r.store.flush();
			await run();
			expect(idsIn(r.d.files.get(LIVE)), "precondition: the data save landed").toEqual(["r1"]);
			expect(r.copier.hasOwed()).toBe(false);
			await openNote(r);
			expect(r.writes).toEqual([]);
			expect(r.svgs.size).toBe(0);
		});
	}
});

describe("record: Restore or a fork pick to the ink the note already holds", () => {
	it("Restore on the Recover ink list, the kept copy holding the live ink: what it does, and no copy at the opening", async () => {
		const r = rig(["r1"], true);
		r.d.externalWrite(KEPT, pageText(ID, ["r1"], { surface: "inline" }));
		const before = r.d.files.get(LIVE);
		const look = lookups({ [ID]: [NOTE] });
		const row = (await runFind(r.d, FOLDERS, look)).rows.find((x) => x.path === KEPT);
		console.log(`[record] same-ink Restore: row ${JSON.stringify(row && { kind: row.kind, canPutBack: row.canPutBack })}`);
		if (row) {
			const host = replaceHostFor(listPlugin(r) as never, look);
			host.confirm = vi.fn(async () => true);
			console.log(`[record] same-ink Restore: result ${JSON.stringify(await replaceRow(row, host))}`);
		}
		await r.store.flush();
		await run();
		console.log(`[record] same-ink Restore: owed ${r.copier.isOwed(ID)} live same ${r.d.files.get(LIVE) === before}`);
		await openNote(r);
		console.log(`[record] same-ink Restore: copies ${JSON.stringify(r.writes.map((w) => w.path))}`);
		expect(r.writes).toEqual([]);
	});

	it("a fork pick (Take the other), the kept copy holding the live ink: what it does, and no copy at the opening", async () => {
		const r = rig(["r1"], true);
		r.d.externalWrite(KEPT, pageText(ID, ["r1"], { surface: "inline" }));
		const fork = forkHostFor({ adapter: r.d, store: r.store, restoreOpen: async () => false });
		const rec = (await scanForForks(fork, F)).find((x) => x.pageId === ID && x.incomingPath === KEPT);
		console.log(`[record] same-ink fork pick: listed ${rec !== undefined}`);
		if (rec) {
			recordFork(rec);
			console.log(`[record] same-ink fork pick: result ${JSON.stringify(await applyForkDecision(fork, rec, "take-theirs"))}`);
		}
		await r.store.flush();
		await run();
		console.log(`[record] same-ink fork pick: owed ${r.copier.isOwed(ID)}`);
		await openNote(r);
		console.log(`[record] same-ink fork pick: copies ${JSON.stringify(r.writes.map((w) => w.path))}`);
		expect(r.writes).toEqual([]);
	});
});

/** The host the list builds for New note, over the plugin's store; `idLags`: Obsidian has not read the new id line. */
function newNoteHost(r: ReturnType<typeof rig>, look: ReturnType<typeof lookups>, idLags = { value: false }) {
	const base = listPlugin(r);
	const opened: string[] = [];
	const plugin = {
		...base,
		app: {
			...base.app,
			vault: {
				...base.app.vault,
				getFileByPath: (p: string) => (r.d.files.has(p) ? { path: p } : null),
				create: async (p: string, text: string) => {
					await r.d.write(p, text);
				},
			},
			fileManager: { getNewFileParent: () => ({ path: "/" }) },
			workspace: {
				getActiveFile: () => null,
				getLeaf: () => ({
					// As "file-open" does: the note's ink read, then the copier told.
					openFile: async (file: { path: string }) => {
						opened.push(file.path);
						await inlineInk.ensureLoaded(file.path);
						r.copier.opened(file.path);
					},
				}),
			},
			metadataCache: { on: () => ({}), offref: () => {} },
		},
		notePathFor: (id: string) => (id === ID ? NOTE : null),
		notePageId: (p: string) => (p === NOTE ? ID : idLags.value ? null : madeNoteId(r.d, p)),
		claimNotePageId: async (p: string, proposed: string) => {
			const c = claimMarkdown(await r.d.read(p), proposed);
			if (c.futureVersion === undefined && c.changed) await r.d.write(p, c.content);
			return { pageId: c.pageId, ...(c.futureVersion !== undefined ? { futureVersion: c.futureVersion } : {}) };
		},
	};
	const host = recoverHostFor(plugin as never, replaceHostFor(plugin as never, look));
	host.newPageId = () => NEW_ID;
	return { host, opened };
}

/** The closed note's trash copy of ink it lost, an earlier copy beside the note, and the list's row for the trash copy. */
async function lostInkRow(r: ReturnType<typeof rig>) {
	r.d.dirs.add(TRASH);
	r.d.externalWrite(TRASHED, pageText(ID, ["a", "b"], { surface: "inline" }));
	r.svgs.set(SVG, emptyCopySvg({ pageId: ID, stamp: "earlier" }));
	const look = lookups({ [ID]: [NOTE] });
	const row = rowFor(await runFind(r.d, FOLDERS, look), TRASHED);
	expect(row, "precondition: a note row the list can put back").toMatchObject({ kind: "trash", pageId: ID, canPutBack: true, notes: [NOTE] });
	const kept = { svg: r.svgs.get(SVG), source: `${r.d.mtimes.get(TRASHED)} ${r.d.files.get(TRASHED)}`, live: r.d.files.get(LIVE) };
	return { look, row, kept };
}

/** The old note's copy, the row's file and the old note's ink file are as they were; the old page owes nothing. */
function oldNoteUntouched(r: ReturnType<typeof rig>, kept: Awaited<ReturnType<typeof lostInkRow>>["kept"]): void {
	expect(r.svgs.get(SVG), "the old note's copy byte-same").toBe(kept.svg);
	expect(`${r.d.mtimes.get(TRASHED)} ${r.d.files.get(TRASHED)}`, "the row's file byte-same").toBe(kept.source);
	expect(r.d.files.get(LIVE), "the old note's ink file byte-same").toBe(kept.live);
	expect(r.copier.isOwed(ID), "the old page owes no copy").toBe(false);
}

describe("New note on the Recover ink list", () => {
	it("setting on: one copy, under the new note's name, after the new note opens; the old note's copy and the row's file byte-same", async () => {
		const r = rig(["mine"], true);
		const { look, row, kept } = await lostInkRow(r);
		const { host, opened } = newNoteHost(r, look);
		const result = await recoverRow(row, host);
		expect(result).toEqual({ recovered: true, path: NEW_NOTE, pageId: NEW_ID, line: null });
		expect(opened, "precondition: the new note opened").toEqual([NEW_NOTE]);
		await run(1000);
		expect(r.writes.map((w) => w.path)).toEqual([NEW_SVG]);
		expect(readSvgCopyMarker(r.svgs.get(NEW_SVG)!)).toEqual({ pageId: NEW_ID, stamp: r.store.knownHash.get(NEW_ID) });
		expect(r.copier.isOwed(NEW_ID)).toBe(false);
		oldNoteUntouched(r, kept);
	});

	it("setting off: no copy for the new note, nothing owed; the old note's copy and the row's file byte-same", async () => {
		const r = rig(["mine"], false);
		const { look, row, kept } = await lostInkRow(r);
		const { host, opened } = newNoteHost(r, look);
		expect(await recoverRow(row, host)).toEqual({ recovered: true, path: NEW_NOTE, pageId: NEW_ID, line: null });
		expect(opened, "precondition: the new note opened").toEqual([NEW_NOTE]);
		await run(1000);
		expect(r.writes).toEqual([]);
		expect([...r.svgs.keys()]).toEqual([SVG]);
		expect(r.copier.hasOwed()).toBe(false);
		oldNoteUntouched(r, kept);
	});

	it("record: the new note's id not read in the wait, the note not opened: owed, and one copy written at its first opening", async () => {
		const r = rig(["mine"], true);
		const { look, row, kept } = await lostInkRow(r);
		const idLags = { value: true };
		const { host, opened } = newNoteHost(r, look, idLags);
		const recovering = recoverRow(row, host);
		await run();
		await run(5000);
		await run(5000);
		const result = await recovering;
		console.log(`[record] New note, id not read: result ${JSON.stringify(result)} opened ${JSON.stringify(opened)} owed ${r.copier.isOwed(NEW_ID)}`);
		expect(result).toEqual({ recovered: true, path: NEW_NOTE, pageId: NEW_ID, line: notOpenedLine("A.recover") });
		expect(opened).toEqual([]);
		expect(r.copier.isOwed(NEW_ID)).toBe(true);
		expect(r.writes, "no copy while the new note is closed").toEqual([]);
		idLags.value = false;
		await host.openNote(NEW_NOTE);
		await run(1000);
		console.log(`[record] New note, id not read: copies at its first opening ${JSON.stringify(r.writes.map((w) => w.path))}`);
		expect(r.writes.map((w) => w.path)).toEqual([NEW_SVG]);
		expect(r.copier.isOwed(NEW_ID)).toBe(false);
		await host.openNote(NEW_NOTE);
		await run(1000);
		expect(r.writes, "one copy, not one per opening").toHaveLength(1);
		oldNoteUntouched(r, kept);
	});
});

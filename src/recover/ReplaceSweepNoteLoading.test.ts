// Replace onto a note with an id whose ink is still loading: refused with the did-not-finish line, nothing written.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { inlineInk } from "../inline/InkOverlay";
import type { InlineInkHost } from "../inline/InlineInkStore";
import { resetForks } from "../persistence/ForkResolution";
import { PageStore } from "../persistence/PageStore";
import { gate } from "../persistence/FakeAdapter";
import { installFakeWindow } from "../../test/routerHarness";
import { ListingAdapter, lookups, pageText, rowFor, runFind, snapshot } from "../../test/recover/findHarness";
import { replaceRow } from "./ReplaceInk";
import { replaceHostFor } from "./ReplaceInkHost";

const F = ".handwriting";
const FOLDERS = [F, "handwriting"];
const NOTE = "A.md";
const LIVE = `${F}/X.json`;
const COPY = `${F}/X.conflict-1700000000000.json`;
const NOT_FINISHED = "Restore did not finish. Close and re-open the list to try again.";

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

describe("Replace onto a note whose ink is still loading", () => {
	it("the note's own kept copy, nothing asked, the note open with its ink file read but its load not finished: refused with the did-not-finish line; nothing written, and the load ends on the note's own page", async () => {
		const d = new ListingAdapter();
		d.dirs.add(F);
		d.externalWrite(NOTE, "---\nhandwriting-page-id: X\n---\nwords\n");
		d.externalWrite(LIVE, pageText("X", [], { surface: "inline" }));
		d.externalWrite(COPY, pageText("X", ["r1"], { surface: "inline" }));
		const store = new PageStore({ vault: { adapter: d } }, F, () => 9000);
		const held = gate();
		inlineInk.attachHost({
			readPageId: (p) => (p === NOTE ? "X" : null),
			claimId: async () => ({ pageId: "X" }),
			// The file is read, then the load waits before it hands the page to the note.
			loadSidecar: async (id) => {
				const page = await store.load(id);
				await held.promise;
				return page;
			},
			scheduleSidecar: (id, page) => store.schedule(id, page),
			scheduleSidecarNow: (id, page) => store.saveNow(id, page),
			notify: () => {},
		});
		const loading = inlineInk.ensureLoaded(NOTE);
		await vi.advanceTimersByTimeAsync(0);
		const rec = inlineInk.byPath.get(NOTE);
		expect(rec?.pageId, "precondition: the note's record has its id").toBe("X");
		expect(rec?.load, "precondition: its load is in flight").toBe("loading");
		const plugin = {
			app: { vault: { adapter: d, getFileByPath: () => null, getMarkdownFiles: () => [{ path: NOTE }] }, loadLocalStorage: () => null },
			store,
			notePathFor: () => NOTE,
			activeInkSurface: () => ({ kind: "inline" as const, overlay: { filePath: () => NOTE } }),
			pdfStore: {
				restoreRevision: () => false, generation: () => null, inkReady: () => true,
				damagedLockLosesNothing: () => true, isEarlyBlank: () => false, waitingDeletions: () => new Set<string>(),
			},
			pdfInk: new Map(), pdfIds: new Map(), pdfFiles: new Map(),
			declaimTimers: new Map<string, number>(),
		};
		const look = lookups({ X: [NOTE] });
		const row = rowFor(await runFind(d, FOLDERS, look), COPY);
		expect(row, "precondition: the note's own kept copy, which the list can put back").toMatchObject({ kind: "conflict", pageId: "X", canPutBack: true, notes: [NOTE] });
		const host = replaceHostFor(plugin as never, look);
		const asked = vi.fn(async () => true);
		host.confirm = asked;
		const before = snapshot(d);
		const logAt = d.log.length;
		const result = await replaceRow(row, host);
		held.release();
		await loading;
		expect(result).toEqual({ replaced: false, reason: NOT_FINISHED });
		expect(asked, "nothing asked").not.toHaveBeenCalled();
		expect(d.log.slice(logAt), "nothing written, renamed or deleted").toEqual([]);
		expect(snapshot(d), "the disk is as it was").toEqual(before);
		expect(inlineInk.byPath.get(NOTE)?.load, "the load finished").toBe("yes");
		expect(inlineInk.strokes(NOTE).map((s) => s.id), "the note shows its own page").toEqual([]);
	});
});

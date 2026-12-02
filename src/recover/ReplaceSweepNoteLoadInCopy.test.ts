// Replace onto a note with an id whose ink starts loading while Replace makes its copy: refused, the live file untouched.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { inlineInk } from "../inline/InkOverlay";
import type { InlineInkHost } from "../inline/InlineInkStore";
import { resetForks } from "../persistence/ForkResolution";
import { PageStore } from "../persistence/PageStore";
import { gate } from "../persistence/FakeAdapter";
import { installFakeWindow } from "../../test/routerHarness";
import { ListingAdapter, lookups, pageText, rowFor, runFind } from "../../test/recover/findHarness";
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

describe("Replace onto a note whose ink starts loading during Replace's copy", () => {
	it("the note's own kept copy, nothing asked, the note's load begun inside the copy and not finished at the handover: refused with the did-not-finish line; the live file is as it was, and the load ends on the note's own page", async () => {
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
		expect(inlineInk.byPath.get(NOTE), "precondition: no load before Replace").toBeUndefined();
		// The note's load begins once the copy is made, and is still in flight when the copy returns.
		let loading: Promise<unknown> = Promise.resolve();
		let atCopy: string | undefined;
		const copy = store.preserve.bind(store);
		store.preserve = async (id: string) => {
			const kept = await copy(id);
			loading = inlineInk.ensureLoaded(NOTE);
			await vi.advanceTimersByTimeAsync(0);
			atCopy = inlineInk.byPath.get(NOTE)?.load;
			return kept;
		};
		const host = replaceHostFor(plugin as never, look);
		const asked = vi.fn(async () => true);
		host.confirm = asked;
		const liveBefore = d.files.get(LIVE);
		const result = await replaceRow(row, host);
		held.release();
		await loading;
		expect(atCopy, "precondition: the note's load was in flight when the copy returned").toBe("loading");
		expect(result).toEqual({ replaced: false, reason: NOT_FINISHED });
		expect(asked, "nothing asked").not.toHaveBeenCalled();
		expect(d.files.get(LIVE), "the live file is as it was").toBe(liveBefore);
		expect(inlineInk.byPath.get(NOTE)?.load, "the load finished").toBe("yes");
		expect(inlineInk.strokes(NOTE).map((s) => s.id), "the note shows its own page").toEqual([]);
	});
});

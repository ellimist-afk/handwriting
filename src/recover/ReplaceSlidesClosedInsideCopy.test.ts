// Replace onto a slides page whose presentation is opened, drawn on and closed while Replace makes its copy.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { inlineInk } from "../inline/InkOverlay";
import type { InlineInkHost } from "../inline/InlineInkStore";
import { resetForks } from "../persistence/ForkResolution";
import { newPageWriter, PageStore } from "../persistence/PageStore";
import { slidesSidecarId } from "../slides/SlidesSections";
import { installFakeWindow } from "../../test/routerHarness";
import { ListingAdapter, lookups, pageOf, pageText, rowFor, runFind } from "../../test/recover/findHarness";
import { replaceRow } from "./ReplaceInk";
import { replaceHostFor } from "./ReplaceInkHost";

const F = ".handwriting";
const FOLDERS = [F, "handwriting"];
const NOTE = "A.md";
const SID = slidesSidecarId("X");
const LIVE = `${F}/${SID}.json`;
const COPY = `${F}/${SID}.conflict-1700000000000.json`;
const SLIDES = { surface: "slides" as const, coordSpace: "slide-logical" as const, deck: { width: 960, height: 700 }, slides: [{ index: 0, hash: "1a2b3c4d" }] };
const HAS_INK = "This note already has ink. Handwriting can't overwrite your ink.";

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

/** Every file on the disk whose page holds a stroke with this id. */
function filesHolding(d: ListingAdapter, strokeId: string): string[] {
	const out: string[] = [];
	for (const [path, text] of d.files) {
		try {
			const raw = JSON.parse(text) as { strokes?: { id?: unknown }[] };
			if (raw?.strokes?.some((s) => s.id === strokeId)) out.push(path);
		} catch {
			// Not a page file.
		}
	}
	return out.sort();
}

describe("Replace onto a slides page whose presentation is opened, drawn on and closed inside Replace's copy", () => {
	it("refused with the has-ink line; the stroke drawn stays in the slides file and the row's ink in its copy", async () => {
		const d = new ListingAdapter();
		d.dirs.add(F);
		d.externalWrite(NOTE, "---\nhandwriting-page-id: X\n---\nwords\n");
		d.externalWrite(LIVE, pageText(SID, [], SLIDES));
		d.externalWrite(COPY, pageText(SID, ["r1"], SLIDES));
		const store = new PageStore({ vault: { adapter: d } }, F, () => 9000);
		inlineInk.attachHost({
			readPageId: (p) => (p === NOTE ? "X" : null),
			claimId: async () => ({ pageId: "X" }),
			loadSidecar: (id) => store.load(id),
			scheduleSidecar: (id, page) => store.schedule(id, page),
			scheduleSidecarNow: (id, page) => store.saveNow(id, page),
			notify: () => {},
		});
		const plugin = {
			app: { vault: { adapter: d, getFileByPath: () => null, getMarkdownFiles: () => [{ path: NOTE }] }, loadLocalStorage: () => null },
			store,
			notePathFor: () => NOTE,
			activeInkSurface: () => null,
			pdfStore: {
				restoreRevision: () => false, generation: () => null, inkReady: () => true, hasInk: () => false,
				damagedLockLosesNothing: () => true, isEarlyBlank: () => false, waitingDeletions: () => new Set<string>(),
			},
			pdfInk: new Map(), pdfIds: new Map(), pdfFiles: new Map(),
			declaimTimers: new Map<string, number>(),
		};
		const look = lookups({ X: [NOTE] });
		const row = rowFor(await runFind(d, FOLDERS, look), COPY);
		expect(row, "precondition: the slides page's own kept copy, which the list can put back").toMatchObject({ kind: "conflict", pageId: SID, presentation: true, canPutBack: true });
		const host = replaceHostFor(plugin as never, look);
		expect(host.deckHolds?.(SID), "precondition: no presentation is open at the click").toBe(false);
		// The deck's own save route: the plugin's store with the slides writer.
		const writer = newPageWriter("slides");
		const copy = store.preserve.bind(store);
		let copies = 0;
		store.preserve = async (id: string) => {
			const kept = await copy(id);
			if (copies++ === 0) {
				// Once the copy is taken: the presentation opens and reads its page, a stroke, the presentation closes, and its flush lands.
				await store.load(SID);
				await store.saveNow(SID, pageOf(SID, ["drawn"], SLIDES), writer);
				expect(filesHolding(d, "drawn"), "precondition: the stroke is saved to the slides file").toEqual([LIVE]);
				expect(host.deckHolds?.(SID), "precondition: no presentation holds the page once it closed").toBe(false);
			}
			return kept;
		};
		const asked = vi.fn(async () => true);
		host.confirm = asked;
		const result = await replaceRow(row, host);
		await store.flush();
		expect(copies, "Replace made its copy").toBe(1);
		expect(result).toEqual({ replaced: false, reason: HAS_INK });
		expect(filesHolding(d, "drawn"), "the stroke drawn is in the slides file").toEqual([LIVE]);
		expect(filesHolding(d, "r1"), "the row's ink is in a file").not.toEqual([]);
	});
});

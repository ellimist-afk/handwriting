// Replace onto a closed note that is opened, drawn on and closed while Replace makes its copy.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { inlineInk } from "../inline/InkOverlay";
import type { InlineInkHost } from "../inline/InlineInkStore";
import { resetForks } from "../persistence/ForkResolution";
import { PageStore } from "../persistence/PageStore";
import { installFakeWindow } from "../../test/routerHarness";
import { ListingAdapter, lookups, pageText, rowFor, runFind, stroke } from "../../test/recover/findHarness";
import { replaceRow } from "./ReplaceInk";
import { replaceHostFor } from "./ReplaceInkHost";

const F = ".handwriting";
const FOLDERS = [F, "handwriting"];
const NOTE = "A.md";
const LIVE = `${F}/X.json`;
const COPY = `${F}/X.conflict-1700000000000.json`;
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

describe("Replace onto a closed note opened, drawn on and closed inside Replace's copy", () => {
	it("refused with the has-ink line; the stroke drawn stays in the note's file and the row's ink in its copy", async () => {
		const d = new ListingAdapter();
		d.dirs.add(F);
		d.externalWrite(NOTE, "---\nhandwriting-page-id: X\n---\nwords\n");
		d.externalWrite(LIVE, pageText("X", [], { surface: "inline" }));
		d.externalWrite(COPY, pageText("X", ["r1"], { surface: "inline" }));
		const store = new PageStore({ vault: { adapter: d } }, F, () => 9000);
		inlineInk.attachHost({
			readPageId: (p) => (p === NOTE ? "X" : null),
			claimId: async () => ({ pageId: "X" }),
			loadSidecar: (id) => store.load(id),
			scheduleSidecar: (id, page) => store.schedule(id, page),
			scheduleSidecarNow: (id, page) => store.saveNow(id, page),
			notify: () => {},
		});
		let shown = false;
		const plugin = {
			app: { vault: { adapter: d, getFileByPath: () => null, getMarkdownFiles: () => [{ path: NOTE }] }, loadLocalStorage: () => null },
			store,
			notePathFor: () => NOTE,
			activeInkSurface: () => (shown ? { kind: "inline" as const, overlay: { filePath: () => NOTE } } : null),
			pdfStore: {
				restoreRevision: () => false, generation: () => null, inkReady: () => true, hasInk: () => false,
				damagedLockLosesNothing: () => true, isEarlyBlank: () => false, waitingDeletions: () => new Set<string>(),
			},
			pdfInk: new Map(), pdfIds: new Map(), pdfFiles: new Map(),
			declaimTimers: new Map<string, number>(),
		};
		const look = lookups({ X: [NOTE] });
		const row = rowFor(await runFind(d, FOLDERS, look), COPY);
		expect(row, "precondition: the note's own kept copy, which the list can put back").toMatchObject({ kind: "conflict", pageId: "X", canPutBack: true, notes: [NOTE] });
		expect(inlineInk.byPath.get(NOTE), "precondition: the note is not open at the click").toBeUndefined();
		const copy = store.preserve.bind(store);
		let copies = 0;
		store.preserve = async (id: string) => {
			const kept = await copy(id);
			if (copies++ === 0) {
				// Once the copy is taken: the note opens, a stroke, the note closes, and the stroke's save lands.
				shown = true;
				await inlineInk.ensureLoaded(NOTE);
				inlineInk.commit(NOTE, stroke("drawn", 40));
				shown = false;
				await store.flush();
				expect(filesHolding(d, "drawn"), "precondition: the stroke is saved to the note's file").toEqual([LIVE]);
			}
			return kept;
		};
		const host = replaceHostFor(plugin as never, look);
		const asked = vi.fn(async () => true);
		host.confirm = asked;
		const result = await replaceRow(row, host);
		await store.flush();
		expect(copies, "Replace made its copy").toBe(1);
		expect(result).toEqual({ replaced: false, reason: HAS_INK });
		expect(filesHolding(d, "drawn"), "the stroke drawn is in the note's file").toEqual([LIVE]);
		expect(filesHolding(d, "r1"), "the row's ink is in a file").not.toEqual([]);
	});
});

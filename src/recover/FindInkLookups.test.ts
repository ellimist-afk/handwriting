// The list's plugin lookups: a PDF deleted while closed is seen waiting by the path its ink claims.
import { describe, expect, it } from "vitest";
import type { HandwritingPlugin } from "../main";
import { findInkLookups } from "./FindInkModal";
import type { FindInkLookups } from "../../test/recover/findHarness";

const CLOSED = "Papers/Closed.pdf";
const ID = "pdf-0123456789abcdef0123456789abcdef";

/** A plugin with no save, timer or open behind it; only the PDF store's deletions in their grace are set. */
function pluginWith(waiting: string[]): HandwritingPlugin {
	return {
		pageIdWatchReady: false,
		app: { loadLocalStorage: () => null, vault: { getMarkdownFiles: () => [] } },
		store: { hasQueuedWrite: () => false, tails: new Map(), moving: new Set(), liveMoveRetries: new Map() },
		pendingRecycle: new Map(),
		declaimTimers: new Map(),
		pageIds: { idsOf: () => [], owner: () => undefined },
		settings: { partDoneFollows: {} },
		pdfPathById: new Map<string, string>(),
		pdfStore: { waitingDeletions: () => new Map(waiting.map((path) => [path, {}])) },
	} as unknown as HandwritingPlugin;
}

describe("the list's lookups", () => {
	it("a PDF deleted with no open this session: its wait is seen by the path its ink claims, where the page id's wait cannot see it", () => {
		const look: FindInkLookups = findInkLookups(pluginWith([CLOSED]));
		expect(look.pending?.(ID), "precondition: no open gave the id a path, so the page id's wait does not see it").toBeNull();
		expect(look.pdfWaiting?.(CLOSED)).toBe(true);
		expect(look.pdfWaiting?.("Papers/Other.pdf"), "the control: a path with no deletion waiting").toBe(false);
	});

	it("the control: with no deletion waiting, no path is held", () => {
		const look: FindInkLookups = findInkLookups(pluginWith([]));
		expect(look.pdfWaiting?.(CLOSED)).toBe(false);
	});
});

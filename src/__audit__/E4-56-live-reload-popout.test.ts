import { describe, expect, it, vi } from "vitest";
import HandwritingPlugin from "../main";
import { installLiveReloadPoll } from "../testUtils/LiveReloadTestHarness";
import { makePopoutWindow } from "../../test/popoutWindow";

const census = (HandwritingPlugin.prototype as unknown as Record<string, unknown>).reloadPanesHidden;

const inline = vi.hoisted(() => ({ bindings: [] as Array<{ attachment: { ownerDocument: unknown } }> }));
vi.mock("../inline/InkOverlay", async (importOriginal) => ({
	...(await importOriginal<object>()),
	inlineReloadBindings: () => inline.bindings,
}));

type Doc = { hidden: boolean };

function poll(mainDocument: Doc, panes: { pdf?: Doc; note?: Doc }) {
	let callback!: () => void;
	let pending = Promise.resolve();
	const stats: string[] = [];
	const pdfInk = new Map<object, object>();
	const pdfIds = new Map<object, string>();
	if (panes.pdf) {
		const root = { isConnected: true, ownerDocument: panes.pdf };
		pdfInk.set(root, { idle: true, refresh() {} });
		pdfIds.set(root, "pdf-1");
	}
	inline.bindings = panes.note ? [{ attachment: { ownerDocument: panes.note } }] : [];
	const state = {
		store: {
			externallyChanged: async (id: string) => {
				stats.push(id);
				return false;
			},
			hasQueuedWrite: () => false,
		},
		pdfStore: {},
		pdfInk,
		pdfIds,
		pollStats: { ticks: 0, hidden: 0, spaced: 0, checks: 0 },
		registerInterval() {},
		...(typeof census === "function" ? { reloadPanesHidden: census } : {}),
	};
	(installLiveReloadPoll as (...a: unknown[]) => void).call(
		state,
		{ setInterval: (fn: () => void) => ((callback = fn), 1) },
		mainDocument,
		(p: Promise<void>) => void (pending = p),
		() => [],
		{},
		() => {},
		() => {},
		() => null,
		async () => false,
		{ error() {} },
		() => () => true
	);
	return {
		state,
		stats,
		async ticks(n: number) {
			for (let i = 0; i < n; i++) {
				callback();
				await pending;
			}
		},
	};
}

describe("E4 item 56 controls", () => {
	it("main window and popout both visible: the poll checks the popout's PDF", async () => {
		const popout = makePopoutWindow();
		const p = poll({ hidden: false }, { pdf: popout.document });
		await p.ticks(3);
		expect(p.state.pollStats.hidden).toBe(0);
		expect(p.stats.length).toBeGreaterThan(0);
	});

	it("every window hidden: the tick is skipped, nothing is checked", async () => {
		const popout = makePopoutWindow({ hidden: true });
		const p = poll({ hidden: true }, { pdf: popout.document, note: popout.document });
		await p.ticks(3);
		expect([p.state.pollStats.hidden, p.stats.length]).toEqual([3, 0]);
	});

	it("main window visible, the only pane in a hidden popout: the poll still runs", async () => {
		const popout = makePopoutWindow({ hidden: true });
		const p = poll({ hidden: false }, { note: popout.document });
		await p.ticks(3);
		expect(p.state.pollStats.hidden).toBe(0);
		expect(p.state.pollStats.checks).toBeGreaterThan(0);
	});
});

describe("E4 item 56 probe: a visible popout keeps live reload running", () => {
	it("main window minimized, PDF open in a visible popout: the poll still checks it", async () => {
		const popout = makePopoutWindow();
		const p = poll({ hidden: true }, { pdf: popout.document });
		await p.ticks(3);
		expect({ skippedHidden: p.state.pollStats.hidden, checked: p.stats.length > 0 }).toEqual({
			skippedHidden: 0,
			checked: true,
		});
	});

	it("main window minimized, note open in a visible popout, no PDF: the poll still runs", async () => {
		const popout = makePopoutWindow();
		const p = poll({ hidden: true }, { note: popout.document });
		await p.ticks(3);
		expect({ skippedHidden: p.state.pollStats.hidden, ran: p.state.pollStats.checks > 0 }).toEqual({
			skippedHidden: 0,
			ran: true,
		});
	});
});

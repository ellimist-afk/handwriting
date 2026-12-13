/** "Bug report: send" carries the page store's flush counts, done and failed, through the real registration. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ captured: [] as Record<string, unknown>[] }));

vi.mock("../inline/InlinePenRouter", async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	captureInlinePenTrace: vi.fn((context: Record<string, unknown>) => {
		mocks.captured.push(context);
		throw new Error("capture recorded");
	}),
}));
vi.mock("../inline/InkOverlay", async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	refreshAllStrips: vi.fn(),
}));

import { HandwritingPlugin } from "../main";
import { PageStore } from "../persistence/PageStore";
import { FakeAdapter } from "../persistence/FakeAdapter";
import * as PageStoreWrite from "../persistence/PageStoreWrite";

type Command = { id: string; name: string; callback?: () => unknown };
type Counts = { done: number; failed: number };

/** One flush done through a page store on a desktop adapter, over a stand-in for Node's fs whose sync succeeds. */
async function flushOnce(): Promise<void> {
	(globalThis as { require?: unknown }).require = (mod: string) =>
		mod === "fs" ? { promises: { open: async () => ({ sync: async () => {}, close: async () => {} }) } } : undefined;
	const adapter = new (class extends FakeAdapter {
		getFullPath(path: string): string {
			return `/vault-root/${path}`;
		}
	})();
	const store = new PageStore({ vault: { adapter } } as never);
	const flush = (store as unknown as { flushToDisk?: (path: string) => Promise<void> | null }).flushToDisk;
	expect(typeof flush, "the page store has no flush to disk").toBe("function");
	await flush!.call(store, ".handwriting/p1.json");
}

beforeEach(() => {
	mocks.captured.length = 0;
	vi.stubGlobal("window", globalThis);
	vi.stubGlobal("screen", { width: 1920, height: 1080 });
});
afterEach(() => {
	delete (globalThis as { require?: unknown }).require;
	vi.unstubAllGlobals();
});

describe("the bug report carries the page flush numbers", () => {
	it("Bug report: send hands the capture pageFlush, done and failed, as they stand", async () => {
		const plugin = Object.create(HandwritingPlugin.prototype) as Record<string, unknown> & {
			registerDiagCommands(deps: unknown): void;
		};
		const commands = new Map<string, Command>();
		Object.assign(plugin, {
			addCommand: (command: Command) => {
				commands.set(command.name, command);
				return command;
			},
			settings: { devDiagnostics: false },
			manifest: { version: "0.0.0-test" },
			guardEmptyTrace: () => false,
			syncRecordingBadge: () => {},
		});
		plugin.registerDiagCommands({
			TRACE_UPLOAD_URL: "",
			loadedBuild: (version: string) => ({ version, sourceCommit: "", sourceTree: "", dirtyStatus: "", verified: false }),
			platformOs: () => "",
		});
		const send = commands.get("Bug report: send");
		expect(send?.callback, "premise: Bug report: send is registered").toBeTypeOf("function");
		const counts = (PageStoreWrite as { pageFlushCounts?: () => Counts }).pageFlushCounts;
		expect(typeof counts, "the page store exports no flush counts").toBe("function");
		const before = counts!();
		// Move the numbers first.
		await flushOnce();
		const moved = counts!();
		expect(moved, "premise: one flush counted done before the send").toEqual({ done: before.done + 1, failed: before.failed });

		expect(() => send!.callback!(), "premise: the report reached the capture").toThrow("capture recorded");

		expect(mocks.captured, "premise: one capture").toHaveLength(1);
		expect(mocks.captured[0]!.pageFlush, "the bug report does not carry the page flush numbers").toEqual(moved);
	});
});

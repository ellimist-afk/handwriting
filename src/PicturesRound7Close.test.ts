import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Tasks } from "obsidian";
import HandwritingPlugin from "./main";
import { inlineInk as ink } from "./inline/InkOverlay";
import { emptyPage, parsePage, serializePage } from "./model/PageData";
import { applyImageChange } from "./images/NoteImageStore";

const notices = vi.hoisted(() => vi.fn());
vi.mock("obsidian", async importOriginal => ({
	...await importOriginal<typeof import("obsidian")>(),
	Notice: class { constructor(message: string) { notices(message); } },
}));

const prior = ink.host;
const path = "close.md";
beforeEach(() => {
	vi.stubGlobal("window", globalThis);
	vi.spyOn(console, "error").mockImplementation(() => undefined);
	notices.mockClear();
});
afterEach(() => {
	ink.byPath.delete(path);
	ink.host = prior;
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

async function close(quit: boolean, recovery: "available" | "unreadable" | "already saved") {
	const a = { id: "A", x: 10, y: 12, width: 40, height: 60, z: 0 };
	let bytes = serializePage({ ...emptyPage("page"), surface: "inline", images: [a] });
	const events: string[] = [];
	let readable = true;
	ink.attachHost({
		readPageId: () => "page", claimId: async () => ({ pageId: "page" }),
		loadSidecar: async id => {
			events.push("read");
			if (!readable) throw new Error("unreadable");
			return parsePage(bytes, id);
		},
		scheduleSidecar: (_, page) => { events.push("save"); bytes = serializePage(page); },
		notify: vi.fn(),
	});
	await ink.ensureLoaded(path);
	ink.markDuplicateLocked(path, "other.md");
	expect(applyImageChange(ink.record(path), { before: [a], after: [{ ...a, x: 30 }] })).toBe(true);
	ink.save(path);
	readable = recovery === "already saved";
	ink.clearDuplicateLock(path);
	expect(await ink.settle()).toBe(true);
	expect(ink.isDamagedLocked(path)).toBe(!readable);
	const x = () => parsePage(bytes, "page").data.images[0]!.x;
	expect(x()).toBe(readable ? 30 : 10);
	expect(events).toEqual(readable ? ["read", "read", "save"] : ["read", "read"]);
	events.length = 0;
	readable = recovery !== "unreadable";
	const plugin = Object.assign(Object.create(HandwritingPlugin.prototype), {
		store: { flushDispatch: vi.fn(), hasAnyQueuedWrite: () => false, flush: async () => { events.push("flush"); } },
		pdfStore: { parkedInk: () => false, settle: async () => true },
		flushSettings: async () => undefined,
	}) as HandwritingPlugin;
	if (quit) {
		const tasks: (() => Promise<void>)[] = [];
		plugin.flushOnQuit({ add: (task: () => Promise<void>) => { tasks.push(task); } } as Tasks);
		for (const task of tasks) await task();
	} else await plugin.finishPersistence();
	const expected = recovery === "available" ? ["read", "save", "flush"] :
		recovery === "unreadable" ? ["read", "flush"] : quit ? [] : ["flush"];
	expect({ events, savedX: x(), notices: notices.mock.calls.length }).toEqual({
		events: expected, savedX: readable ? 30 : 10, notices: !quit && !readable ? 1 : 0,
	});
}

it("13 G33 unloading saves a moved picture once the file is readable", () => close(false, "available"));
it("13 G33 unloading warns once if the picture still cannot be saved", () => close(false, "unreadable"));
it("13 G33 quitting waits for the outstanding picture read", () => close(true, "available"));
it("13 G33 quitting retries the unreadable file only once", () => close(true, "unreadable"));
it("13 G33 unloading leaves a saved picture alone", () => close(false, "already saved"));
it("13 G33 quitting needs no extra task after the save", () => close(true, "already saved"));

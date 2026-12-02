/** Closing Obsidian on desktop with a page queued and a slow flush to disk, through the real quit wiring. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./slides/SlidesInkSurface", async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	settleSlidesInk: vi.fn(async () => true),
	slidesParkedInk: vi.fn(() => false),
}));

import HandwritingPlugin from "./main";
import { PageStore } from "./persistence/PageStore";
import { FakeAdapter } from "./persistence/FakeAdapter";
import { emptyPage } from "./model/PageData";
import { computeBBox, type InkStroke } from "./ink/Stroke";
import { inlineInk } from "./inline/InkOverlayRegistry";

const QUEUED = "quit-queued-page";
const CAP_MS = 3000;
const SLOW_SYNC_MS = 5000;
const VAULT = "/vault-root";

function pageWith(id: string, strokeId: string) {
	const points = [{ x: 10, y: 20, pressure: 0.5, t: 0 }, { x: 20, y: 30, pressure: 0.6, t: 4 }];
	const stroke: InkStroke = { id: strokeId, tool: "pen", color: "#000000", width: 2, createdAt: 7, points, bbox: computeBBox(points, 4), page: 1 };
	const page = emptyPage(id);
	page.strokes = [stroke];
	return page;
}

class DesktopAdapter extends FakeAdapter {
	getFullPath(path: string): string {
		return `${VAULT}/${path}`;
	}
}

/** Node's fs as the flush uses it: every sync takes five seconds; each open is written into the adapter's log. */
function slowFs(adapter: FakeAdapter) {
	return {
		promises: {
			open: async (full: string, flags: string) => {
				adapter.log.push(`open ${full.slice(VAULT.length + 1)} ${flags}`);
				return {
					sync: () => new Promise<void>((done) => window.setTimeout(done, SLOW_SYNC_MS)),
					close: async () => {},
				};
			},
		},
	};
}

class TasksDouble {
	readonly list: Promise<unknown>[] = [];
	add(callback: () => Promise<unknown>): void {
		this.list.push(callback());
	}
	promise(): Promise<unknown[]> {
		return Promise.all(this.list);
	}
}

type Handler = (...args: unknown[]) => unknown;

function device() {
	const adapter = new DesktopAdapter();
	const store = new PageStore({ vault: { adapter } } as never);
	const handlers = new Map<string, Handler[]>();
	const workspace = {
		on(name: string, callback: Handler) {
			handlers.set(name, [...(handlers.get(name) ?? []), callback]);
			return { name, callback };
		},
		onLayoutReady() {},
	};
	const plugin = Object.create(HandwritingPlugin.prototype) as HandwritingPlugin;
	Object.assign(plugin, {
		app: { workspace },
		store,
		pdfStore: { settle: async () => true, parkedInk: () => false },
		flushSettings: vi.fn(async () => {}),
		registerEvent: () => {},
		registerDomEvent: () => {},
		register: () => {},
	});
	plugin.onloadFlushAndForeground();
	const quit = (): TasksDouble => {
		const tasks = new TasksDouble();
		for (const h of handlers.get("quit") ?? []) h(tasks);
		return tasks;
	};
	return { adapter, store, quit };
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.stubGlobal("window", globalThis);
	vi.stubGlobal("document", {});
	vi.spyOn(console, "error").mockImplementation(() => {});
	vi.spyOn(inlineInk, "settle").mockResolvedValue(true);
	vi.spyOn(inlineInk, "parkedInk").mockReturnValue(false);
});
afterEach(() => {
	delete (globalThis as { require?: unknown }).require;
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

describe("closing Obsidian with a page queued while every flush to disk is slow", () => {
	it("the window goes by the three second cap, the ink is on disk, and the carrier written at quit is not flushed", async () => {
		const d = device();
		(globalThis as { require?: unknown }).require = (mod: string) => (mod === "fs" ? slowFs(d.adapter) : undefined);
		d.store.schedule(QUEUED, pageWith(QUEUED, "queued"));

		const tasks = d.quit();
		expect(tasks.list.length, "premise: ink was pending at quit and a task holds the window").toBe(1);
		let resolved = false;
		let rejected = false;
		tasks.promise().then(() => (resolved = true), () => (rejected = true));
		await vi.advanceTimersByTimeAsync(CAP_MS);

		expect(resolved, "a slow flush held the window on Saving past the cap").toBe(true);
		expect(rejected, "the quit task rejected, which stops the close").toBe(false);
		const disk = new FakeAdapter();
		for (const [path, text] of d.adapter.files) disk.files.set(path, text);
		for (const [path, mtime] of d.adapter.mtimes) disk.mtimes.set(path, mtime);
		for (const dir of d.adapter.dirs) disk.dirs.add(dir);
		const reopened = await new PageStore({ vault: { adapter: disk } } as never).load(QUEUED);
		expect(reopened?.data.strokes.map((s) => s.id), "the queued ink was not on disk when the window went").toContain("queued");
		expect(d.adapter.log, "premise: a carrier was written at quit").toContain(`write .handwriting/${QUEUED}.json.flush`);
		const carrierOpens = d.adapter.log.filter((l) => l.startsWith("open ") && /\.json\.flush /.test(l));
		expect(carrierOpens, "the carrier written at quit was flushed").toEqual([]);
	});
});

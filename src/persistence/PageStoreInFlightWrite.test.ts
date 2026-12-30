import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("obsidian", () => ({
	normalizePath: (p: string) => p.replace(/\\/g, "/").replace(/\/+/g, "/"),
}));

import { PageStore } from "./PageStore";
import { FakeAdapter, gate } from "./FakeAdapter";
import { PageData, emptyPage, serializePage } from "../model/PageData";

const DEBOUNCE_MS = 700;

function pageWithInk(id: string, ...strokeIds: string[]): PageData {
	const p = emptyPage(id);
	p.surface = "inline";
	p.strokes = (strokeIds.length ? strokeIds : ["s1"]).map((sid) => ({
		id: sid,
		tool: "pen",
		color: "#4b7bec",
		width: 2.2,
		points: [
			{ x: 0, y: 0, pressure: 0.5, t: 0 },
			{ x: 10, y: 0, pressure: 0.5, t: 8 },
		],
		bbox: { x: 0, y: 0, width: 10, height: 0 },
		createdAt: 0,
	})) as PageData["strokes"];
	return p;
}

let fake: FakeAdapter;
let store: PageStore;

function onDisk(pageId: string): boolean {
	return livePaths(pageId).length > 0;
}

function livePaths(pageId: string): string[] {
	return [...fake.files.keys()].filter(
		(k) => k.includes(pageId) && !k.endsWith(".tmp") && !k.includes(".conflict-")
	);
}

async function until(done: () => boolean, label: string): Promise<void> {
	for (let i = 0; i < 100 && !done(); i++) await vi.advanceTimersByTimeAsync(0);
	if (!done()) throw new Error(`never reached: ${label}`);
}

beforeEach(() => {
	vi.useFakeTimers();
	(globalThis as { window?: unknown }).window = globalThis;
	fake = new FakeAdapter();
	store = new PageStore({ vault: { adapter: fake } } as never, ".handwriting", () => 5_000_000);
});

describe("CALIBRATION: the observers move at all", () => {
	it("are true while queued and false once the write has landed", async () => {
		store.schedule("p1", pageWithInk("p1"));
		expect(store.hasQueuedWrite("p1")).toBe(true);
		expect(store.busy).toBe(true);
		expect(onDisk("p1")).toBe(false);

		await vi.runAllTimersAsync();

		expect(store.hasQueuedWrite("p1")).toBe(false);
		expect(store.busy).toBe(false);
		expect(onDisk("p1")).toBe(true);
	});
});

describe("THE WINDOW: a write that has left the queue but not reached disk", () => {
	it("hasQueuedWrite and busy stay TRUE while the write is IN FLIGHT", async () => {
		store.schedule("p1", pageWithInk("p1"));
		expect(store.hasQueuedWrite("p1")).toBe(true);

		const g = gate();
		fake.writeGate = g.promise;

		await vi.advanceTimersByTimeAsync(DEBOUNCE_MS + 1);
		expect(fake.writeAttempts).toBeGreaterThan(0);
		expect(onDisk("p1")).toBe(false);

		expect(store.hasQueuedWrite("p1")).toBe(true);
		expect(store.busy).toBe(true);

		fake.writeGate = null;
		g.release();
		await vi.runAllTimersAsync();

		expect(onDisk("p1")).toBe(true);
		expect(store.hasQueuedWrite("p1")).toBe(false);
		expect(store.busy).toBe(false);
	});

	it("externallyChanged refuses for the whole of that window", async () => {
		store.schedule("p1", pageWithInk("p1"));
		await vi.runAllTimersAsync();
		const live = livePaths("p1")[0]!;
		expect(await store.externallyChanged("p1")).toBe(false);

		store.schedule("p1", pageWithInk("p1", "s1", "s2"));
		const g = gate();
		fake.writeGate = g.promise;
		await vi.advanceTimersByTimeAsync(DEBOUNCE_MS + 1);
		expect(fake.writeAttempts).toBeGreaterThan(1);

		fake.externalWrite(live, serializePage(pageWithInk("p1", "s1", "s3")));

		expect(await store.externallyChanged("p1")).toBe(false);

		fake.writeGate = null;
		g.release();
		await vi.runAllTimersAsync();
	});
});

describe("the outstanding-write state itself", () => {
	it("CLEARS ON A FAILED WRITE: re-queued, never falsely idle, never blocked", async () => {
		store.schedule("p1", pageWithInk("p1"));
		fake.failWriteTimes = 1;

		await vi.advanceTimersByTimeAsync(DEBOUNCE_MS + 1);

		expect(store.hasQueuedWrite("p1")).toBe(true);
		expect(store.busy).toBe(true);
		expect(onDisk("p1")).toBe(false);

		store.discardPending("p1");
		expect(store.hasQueuedWrite("p1")).toBe(false);
		expect(store.busy).toBe(false);
	});

	it("REJECTED -> RETRY -> IDLE: the retry lands and the store goes quiet", async () => {
		store.schedule("p1", pageWithInk("p1"));
		fake.failWriteTimes = 1;

		await vi.advanceTimersByTimeAsync(DEBOUNCE_MS + 1);
		expect(store.hasQueuedWrite("p1")).toBe(true);
		expect(onDisk("p1")).toBe(false);

		await vi.runAllTimersAsync();

		expect(onDisk("p1")).toBe(true);
		expect(store.hasQueuedWrite("p1")).toBe(false);
		expect(store.busy).toBe(false);
		expect(fake.writeAttempts).toBe(2);
	});

	it("TWO OUTSTANDING BATCHES: the first settling does not clear the second", async () => {
		store.schedule("p1", pageWithInk("p1", "s1"));
		const first = gate();
		fake.writeGate = first.promise;
		await vi.advanceTimersByTimeAsync(DEBOUNCE_MS + 1);
		await until(() => fake.writeAttempts >= 1, "the first write reaches the adapter");

		const second = gate();
		const saved = store.saveNow("p1", pageWithInk("p1", "s1", "s2"));
		expect(store.hasQueuedWrite("p1")).toBe(true);

		fake.writeGate = second.promise;
		first.release();
		await until(() => fake.writeAttempts >= 2, "the second write reaches the adapter");

		expect(onDisk("p1")).toBe(true);
		expect(fake.files.get(livePaths("p1")[0]!)).not.toContain('"s2"');
		expect(store.hasQueuedWrite("p1")).toBe(true);
		expect(store.busy).toBe(true);

		fake.writeGate = null;
		second.release();
		await saved;
		await vi.runAllTimersAsync();

		expect(fake.files.get(livePaths("p1")[0]!)).toContain('"s2"');
		expect(store.hasQueuedWrite("p1")).toBe(false);
		expect(store.busy).toBe(false);
	});

	it("INDEPENDENT PAGES: one page's in-flight write does not gag another", async () => {
		store.schedule("p2", pageWithInk("p2"));
		await vi.runAllTimersAsync();
		const otherLive = livePaths("p2")[0]!;

		store.schedule("p1", pageWithInk("p1"));
		const g = gate();
		fake.writeGate = g.promise;
		await vi.advanceTimersByTimeAsync(DEBOUNCE_MS + 1);
		await until(() => fake.writeAttempts >= 2, "p1's write reaches the adapter");

		fake.externalWrite(otherLive, serializePage(pageWithInk("p2", "s1", "s9")));

		expect(store.hasQueuedWrite("p1")).toBe(true);
		expect(store.hasQueuedWrite("p2")).toBe(false);
		expect(await store.externallyChanged("p2")).toBe(true);

		fake.writeGate = null;
		g.release();
		await vi.runAllTimersAsync();
		expect(store.busy).toBe(false);
	});

	it("A SETTLED CLONE leaves the store idle (tails would not)", async () => {
		store.schedule("p1", pageWithInk("p1"));
		await vi.runAllTimersAsync();
		expect(store.busy).toBe(false);

		expect(await store.clone("p1", "p2")).toBe("cloned");

		expect(store.busy).toBe(false);
		expect(store.hasQueuedWrite("p2")).toBe(false);
		expect(store.hasQueuedWrite("p1")).toBe(false);

		await vi.runAllTimersAsync();
		expect(store.busy).toBe(false);
		expect(store.hasQueuedWrite("p2")).toBe(false);
	});

	it("FLUSH settles everything it dispatched, including a stalled write", async () => {
		store.schedule("p1", pageWithInk("p1"));
		store.schedule("p2", pageWithInk("p2"));
		const g = gate();
		fake.writeGate = g.promise;
		const flushing = store.flush();
		await until(() => fake.writeAttempts >= 1, "flush reaches the adapter");
		expect(store.busy).toBe(true);

		fake.writeGate = null;
		g.release();
		await flushing;

		expect(store.busy).toBe(false);
		expect(onDisk("p1")).toBe(true);
		expect(onDisk("p2")).toBe(true);
	});
});

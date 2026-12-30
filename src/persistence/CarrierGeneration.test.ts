import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeAdapter } from "./FakeAdapter";
import { PageStore } from "./PageStore";
import { PageData, emptyPage, parsePage, serializePage } from "../model/PageData";

const LIVE = ".handwriting/p1.json";
const CARRIER = `${LIVE}.flush`;
const TMP = ".handwriting/p1+save-local.json.tmp";

function pageWith(...ids: string[]): PageData {
	const p = emptyPage("p1");
	p.surface = "inline";
	p.strokes = ids.map((id) => ({
		id,
		tool: "pen",
		color: "#000000",
		width: 2,
		points: [
			{ x: 0, y: 0, pressure: 0.5, t: 0 },
			{ x: 10, y: 0, pressure: 0.5, t: 8 },
		],
		bbox: { x: 0, y: 0, width: 10, height: 0 },
		createdAt: 0,
	}));
	return p;
}

function idsIn(text: string | undefined): string[] {
	if (text === undefined) return [];
	const raw = JSON.parse(text) as { page?: unknown };
	const page = raw.page !== undefined ? JSON.stringify(raw.page) : text;
	return parsePage(page, "p1").data.strokes.map((s) => s.id);
}

let fake: FakeAdapter;
let held: Array<{ release: () => void; fail: () => void; reached: Promise<void> }>;

function holdTmpWrites(): void {
	const write = fake.write.bind(fake);
	const into = held;
	fake.write = (path: string, data: string) => {
		if (path !== TMP) return write(path, data);
		let release!: () => void;
		let fail!: () => void;
		const gate = new Promise<void>((resolve, reject) => {
			release = resolve;
			fail = () => reject(new Error("held .tmp write failed"));
		});
		let reached!: () => void;
		const entry = { release, fail, reached: new Promise<void>((r) => (reached = r)) };
		into.push(entry);
		reached();
		return gate.then(() => write(path, data));
	};
}

async function restartFrom(disk: FakeAdapter): Promise<{ loaded: string[]; onDisk: string[][] }> {
	const frozen = new FakeAdapter();
	for (const [k, v] of disk.files) frozen.files.set(k, v);
	for (const [k, v] of disk.mtimes) frozen.mtimes.set(k, v);
	const next = new PageStore({ vault: { adapter: frozen } }, ".handwriting");
	const loaded = await next.load("p1");
	const onDisk = [...frozen.files.entries()]
		.filter(([k]) => k.startsWith(".handwriting/p1."))
		.map(([, v]) => idsIn(v));
	return { loaded: loaded?.data.strokes.map((s) => s.id) ?? [], onDisk };
}

async function settle(): Promise<void> {
	for (let i = 0; i < 50; i++) await Promise.resolve();
}

async function untilHeld(n: number, message: string): Promise<void> {
	await vi.waitFor(() => expect(held, message).toHaveLength(n), { timeout: 10_000, interval: 1 });
}

beforeEach(() => {
	(globalThis as { window?: unknown }).window = globalThis;
	fake = new FakeAdapter();
	held = [];
});

afterEach(() => {
	for (const h of held) h.release();
});

describe("a flush carrier survives an older save that lands after it", () => {
	it("save A in flight, carrier B written, A lands: B is still on disk and a fresh store can recover it", async () => {
		fake.files.set(LIVE, serializePage(pageWith("a0")));
		fake.mtimes.set(LIVE, ++fake.clock);
		const store = new PageStore({ vault: { adapter: fake } }, ".handwriting");
		await store.load("p1");
		holdTmpWrites();

		const saveA = store.saveNow("p1", pageWith("a0", "a1"));
		await untilHeld(1, "precondition: A's .tmp write is in flight");

		store.schedule("p1", pageWith("a0", "a1", "b1"));
		store.flushDispatch();
		await settle();
		expect(idsIn(fake.files.get(CARRIER)), "precondition: the carrier holds B").toEqual(["a0", "a1", "b1"]);

		held[0]!.release();
		await saveA;
		await settle();
		expect(idsIn(fake.files.get(LIVE)), "precondition: A is live").toEqual(["a0", "a1"]);
		expect(held.length, "precondition: B's own .tmp write has not landed").toBeLessThanOrEqual(2);
		expect(fake.files.get(TMP) === undefined || !idsIn(fake.files.get(TMP)).includes("b1")).toBe(true);

		expect.soft(idsIn(fake.files.get(CARRIER)), "A's completion removed the carrier holding B").toEqual(["a0", "a1", "b1"]);
		const frozen = new FakeAdapter();
		for (const [k, v] of fake.files) frozen.files.set(k, v);
		for (const [k, v] of fake.mtimes) frozen.mtimes.set(k, v);
		const next = new PageStore({ vault: { adapter: frozen } }, ".handwriting");
		const loaded = await next.load("p1");
		const onDisk = [...frozen.files.entries()]
			.filter(([k]) => k.startsWith(".handwriting/p1."))
			.map(([, v]) => idsIn(v));
		expect(
			(loaded?.data.strokes.map((s) => s.id) ?? []).includes("b1") || onDisk.some((ids) => ids.includes("b1")),
			"B's strokes are in no file after a restart"
		).toBe(true);
	});

	it("control: B's own save removes the carrier once B is live", async () => {
		fake.files.set(LIVE, serializePage(pageWith("a0")));
		fake.mtimes.set(LIVE, ++fake.clock);
		const store = new PageStore({ vault: { adapter: fake } }, ".handwriting");
		await store.load("p1");
		holdTmpWrites();

		const saveA = store.saveNow("p1", pageWith("a0", "a1"));
		await untilHeld(1, "precondition: A's .tmp write is in flight");
		store.schedule("p1", pageWith("a0", "a1", "b1"));
		store.flushDispatch();
		await settle();
		held[0]!.release();
		await saveA;
		await settle();
		await untilHeld(2, "precondition: B's normal write reached its .tmp");
		held[1]!.release();
		await settle();
		await store.flushPage("p1");
		expect(idsIn(fake.files.get(LIVE))).toEqual(["a0", "a1", "b1"]);
		expect(fake.files.has(CARRIER), "a carrier outlived the save that made it durable").toBe(false);
	});

	it("control: a newer snapshot C that lands removes an older carrier B", async () => {
		fake.files.set(LIVE, serializePage(pageWith("a0")));
		fake.mtimes.set(LIVE, ++fake.clock);
		const store = new PageStore({ vault: { adapter: fake } }, ".handwriting");
		await store.load("p1");
		store.schedule("p1", pageWith("a0", "b1"));
		store.flushDispatch();
		store.schedule("p1", pageWith("a0", "b1", "c1"));
		await settle();
		await store.flushPage("p1");
		await settle();
		expect(idsIn(fake.files.get(LIVE))).toEqual(["a0", "b1", "c1"]);
		expect(fake.files.has(CARRIER)).toBe(false);
	});
});

describe("a failed older save does not take a newer carrier's generation", () => {
	it("A fails, B fails: A is not retried, the carrier keeps b1 until B's own retry lands, and a fresh store can recover b1", async () => {
		fake.files.set(LIVE, serializePage(pageWith("a0")));
		fake.mtimes.set(LIVE, ++fake.clock);
		const store = new PageStore({ vault: { adapter: fake } }, ".handwriting");
		await store.load("p1");
		holdTmpWrites();

		const saveA = store.saveNow("p1", pageWith("a0", "a1"));
		await untilHeld(1, "precondition: A's .tmp write is in flight");

		store.schedule("p1", pageWith("a0", "a1", "b1"));
		store.flushDispatch();
		await settle();
		expect(idsIn(fake.files.get(CARRIER)), "precondition: the carrier holds B").toEqual(["a0", "a1", "b1"]);

		held[0]!.fail();
		await saveA;
		await untilHeld(2, "precondition: B's .tmp write is in flight");

		held[1]!.fail();
		for (let i = 0; i < 5; i++) await settle();
		expect(held, "A was retried after B had left the queue").toHaveLength(2);
		expect(idsIn(fake.files.get(LIVE)), "precondition: the live file still holds a0").toEqual(["a0"]);

		expect.soft(idsIn(fake.files.get(CARRIER)), "the carrier holding b1 was removed").toEqual(["a0", "a1", "b1"]);
		const { loaded, onDisk } = await restartFrom(fake);
		expect(
			loaded.includes("b1") || onDisk.some((ids) => ids.includes("b1")),
			"b1 is in no file after a restart"
		).toBe(true);

		const retryB = store.flushPage("p1");
		await untilHeld(3, "precondition: B's retry reached its .tmp");
		held[2]!.release();
		await retryB;
		await settle();
		expect(idsIn(fake.files.get(LIVE))).toEqual(["a0", "a1", "b1"]);
		expect(fake.files.has(CARRIER), "B's retry landed and left the carrier it made durable").toBe(false);
	});
});

describe("an older save held for an ink-folder move does not take a newer carrier's generation", () => {
	it("A and B held for the move: only B is retried after it, the carrier keeps b1 until B lands, and a fresh store can recover b1", async () => {
		fake.files.set(LIVE, serializePage(pageWith("a0")));
		fake.mtimes.set(LIVE, ++fake.clock);
		const store = new PageStore({ vault: { adapter: fake } }, ".handwriting");
		await store.load("p1");
		holdTmpWrites();

		const saveX = store.saveNow("p1", pageWith("a0", "a1"));
		await untilHeld(1, "precondition: X's .tmp write is in flight");
		const saveA = store.saveNow("p1", pageWith("a0", "a1", "a2"));
		await settle();

		store.schedule("p1", pageWith("a0", "a1", "a2", "b1"));
		store.flushDispatch();
		await settle();
		expect(idsIn(fake.files.get(CARRIER)), "precondition: the carrier holds B").toEqual(["a0", "a1", "a2", "b1"]);

		store.holdWrites();
		held[0]!.release();
		await saveX;
		await saveA;
		await settle();
		expect(idsIn(fake.files.get(LIVE)), "precondition: X is live").toEqual(["a0", "a1"]);
		expect(held, "precondition: neither A nor B reached its .tmp").toHaveLength(1);

		expect.soft(idsIn(fake.files.get(CARRIER)), "the carrier holding b1 was removed").toEqual([
			"a0",
			"a1",
			"a2",
			"b1",
		]);
		const during = await restartFrom(fake);
		expect(
			during.loaded.includes("b1") || during.onDisk.some((ids) => ids.includes("b1")),
			"b1 is in no file after a restart during the move"
		).toBe(true);

		store.releaseWrites();
		const retry = store.flushPage("p1");
		await untilHeld(2, "precondition: one retry reached its .tmp");
		held[1]!.release();
		await retry;
		await settle();
		expect(idsIn(fake.files.get(LIVE)), "the held older A was retried instead of B").toEqual(["a0", "a1", "a2", "b1"]);
		expect(held, "a second retry ran after B landed").toHaveLength(2);
		expect(fake.files.has(CARRIER), "B landed and left the carrier it made durable").toBe(false);
		const { loaded, onDisk } = await restartFrom(fake);
		expect(
			loaded.includes("b1") || onDisk.some((ids) => ids.includes("b1")),
			"b1 is in no file after a restart"
		).toBe(true);
	});
});

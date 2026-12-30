import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const notices = vi.hoisted(() => ({ messages: [] as string[] }));
vi.mock("obsidian", async (importOriginal) => {
	const actual = (await importOriginal()) as Record<string, unknown>;
	return {
		...actual,
		Notice: class {
			constructor(message: string) {
				notices.messages.push(message);
			}
		},
	};
});

import { installFakeWindow } from "../../test/routerHarness";
installFakeWindow();

import { FakeAdapter } from "./FakeAdapter";
import { PageStore, contentStamp, newPageWriter } from "./PageStore";
import { PageData, emptyPage, parsePage, serializePage } from "../model/PageData";
import { bindRecoveryNotices } from "../main";

const LIVE = ".handwriting/p1.json";
const TMP = ".handwriting/p1+save-local.json.tmp";
const CARRIER = `${LIVE}.flush`;

function pageWith(...strokes: Array<[id: string, x: number]>): PageData {
	const p = emptyPage("p1");
	p.surface = "inline";
	p.strokes = strokes.map(([id, x]) => ({
		id,
		tool: "pen",
		color: "#000000",
		width: 2,
		points: [
			{ x, y: 0, pressure: 0.5, t: 0 },
			{ x: x + 10, y: 0, pressure: 0.5, t: 8 },
		],
		bbox: { x, y: 0, width: 10, height: 0 },
		createdAt: 0,
	}));
	return p;
}

function shape(text: string | undefined): string[] {
	if (text === undefined) return [];
	return parsePage(text, "p1").data.strokes.map((s) => `${s.id}@${s.points[0]!.x}`);
}

let fake: FakeAdapter;
let held: Array<() => void>;

function holdTmpWrites(): void {
	const write = fake.write.bind(fake);
	const into = held;
	fake.write = (path: string, data: string) => {
		if (path !== TMP) return write(path, data);
		let release!: () => void;
		const gate = new Promise<void>((r) => (release = r));
		into.push(release);
		return gate.then(() => write(path, data));
	};
}

async function settle(): Promise<void> {
	for (let i = 0; i < 50; i++) await Promise.resolve();
}

async function untilHeld(n: number, message: string): Promise<void> {
	await vi.waitFor(() => expect(held, message).toHaveLength(n), { timeout: 10_000, interval: 1 });
}

function freeze(from: FakeAdapter): FakeAdapter {
	const frozen = new FakeAdapter();
	for (const [k, v] of from.files) frozen.files.set(k, v);
	for (const [k, v] of from.mtimes) frozen.mtimes.set(k, v);
	frozen.clock = from.clock;
	return frozen;
}

async function restart(frozen: FakeAdapter) {
	const next = new PageStore({ vault: { adapter: frozen } }, ".handwriting");
	bindRecoveryNotices(next, () => "Budget");
	const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
	const loaded = await next.load("p1");
	warn.mockRestore();
	return loaded;
}

function carrierInFlight(files: FakeAdapter): unknown {
	return (JSON.parse(files.files.get(CARRIER)!) as { flushInFlight?: unknown }).flushInFlight;
}

function setInFlight(frozen: FakeAdapter, list: Array<string | null> | undefined): void {
	const raw = JSON.parse(frozen.files.get(CARRIER)!) as Record<string, unknown>;
	const next: Record<string, unknown> = { flushBase: raw.flushBase };
	if (list !== undefined) next.flushInFlight = list;
	next.page = raw.page;
	frozen.files.set(CARRIER, JSON.stringify(next));
}

const kept = (files: FakeAdapter, kind: string) => [...files.files.keys()].filter((k) => k.includes(`.${kind}-`));

async function killedAfterTheSaveInFlightLanded(d0: PageData, d1: PageData, d2: PageData): Promise<FakeAdapter> {
	fake.files.set(LIVE, serializePage(d0));
	fake.mtimes.set(LIVE, ++fake.clock);
	const store = new PageStore({ vault: { adapter: fake } }, ".handwriting");
	await store.load("p1");
	holdTmpWrites();
	const save1 = store.saveNow("p1", d1);
	await untilHeld(1, "precondition: D1's write is held");
	store.schedule("p1", d2);
	store.flushDispatch();
	await settle();
	expect(fake.files.has(CARRIER), "precondition: the carrier is on disk").toBe(true);
	held[0]!();
	await save1;
	await settle();
	expect(shape(fake.files.get(LIVE)), "precondition: D1 is live").toEqual(shape(serializePage(d1)));
	expect(fake.files.has(CARRIER), "precondition: the carrier survived D1").toBe(true);
	const list = carrierInFlight(fake);
	expect(list, "precondition: the carrier names D1's stamp, the live bytes").toEqual([contentStamp(fake.files.get(LIVE)!)]);
	return freeze(fake);
}

function holdFolderLooks(): () => void {
	const exists = fake.exists.bind(fake);
	let release!: () => void;
	const gate = new Promise<void>((r) => (release = r));
	fake.exists = async (path: string) => {
		if (path === ".handwriting") await gate;
		return exists(path);
	};
	return release;
}

async function killedAfterTheSaveWithNoBytesYetLanded(d0: PageData, d1: PageData, d2: PageData): Promise<{ frozen: FakeAdapter; list: unknown }> {
	fake.files.set(LIVE, serializePage(d0));
	fake.mtimes.set(LIVE, ++fake.clock);
	const store = new PageStore({ vault: { adapter: fake } }, ".handwriting");
	await store.load("p1");
	const letGo = holdFolderLooks();
	holdTmpWrites();
	const save1 = store.saveNow("p1", d1);
	await settle();
	expect([...store.savesInFlight.get("p1")!].map((f) => f.stamp), "precondition: D1 is in flight, its bytes not made").toEqual([null]);
	store.schedule("p1", d2);
	store.flushDispatch();
	await settle();
	expect(shape(JSON.stringify((JSON.parse(fake.files.get(CARRIER)!) as { page: unknown }).page)), "precondition: the carrier holds D2").toEqual(shape(serializePage(d2)));
	const list = carrierInFlight(fake);
	letGo();
	await untilHeld(1, "precondition: D1's write is held");
	held[0]!();
	await save1;
	await settle();
	expect(shape(fake.files.get(LIVE)), "precondition: D1 is live").toEqual(shape(serializePage(d1)));
	return { frozen: freeze(fake), list };
}

beforeEach(() => {
	fake = new FakeAdapter();
	held = [];
	notices.messages.length = 0;
});
afterEach(() => {
	for (const release of held) release();
	vi.restoreAllMocks();
});

describe("a quit mid-save after an erase: the carrier names the live bytes' stamp, so the newest page opens", () => {
	async function promoted(frozen: FakeAdapter, want: string[], replaced: string[]): Promise<void> {
		const loaded = await restart(frozen);
		expect(loaded?.data.strokes.map((s) => `${s.id}@${s.points[0]!.x}`), "the older save opened, not the carrier's newer page").toEqual(want);
		expect(shape(frozen.files.get(LIVE)), "the live file is not the carrier's page").toEqual(want);
		expect(kept(frozen, "flush-conflict"), "the newer page was kept aside as a conflict").toEqual([]);
		const superseded = kept(frozen, "superseded");
		expect(superseded, "the replaced live page was not kept").toHaveLength(1);
		expect(shape(frozen.files.get(superseded[0]!)), "the kept copy is not the save that landed").toEqual(replaced);
		expect(frozen.files.has(CARRIER), "the carrier is still on disk").toBe(false);
		expect(notices.messages).toEqual([
			`Handwriting restored ink on "Budget" from a save that was cut off. The page as it was before is kept as ${superseded[0]}`,
		]);
	}

	it("an erase: the stroke stays erased and the stroke drawn last is there", async () => {
		const frozen = await killedAfterTheSaveInFlightLanded(pageWith(["a", 0], ["b", 20]), pageWith(["a", 0], ["b", 20], ["c", 40]), pageWith(["a", 0], ["c", 40]));
		await promoted(frozen, ["a@0", "c@40"], ["a@0", "b@20", "c@40"]);
	});

	it("a partial erase that split a stroke into two new ids: the split opens", async () => {
		const frozen = await killedAfterTheSaveInFlightLanded(
			pageWith(["a", 0], ["b", 20]),
			pageWith(["a", 0], ["b", 20], ["c", 40]),
			pageWith(["a", 0], ["b1", 20], ["b2", 25], ["c", 40])
		);
		await promoted(frozen, ["a@0", "b1@20", "b2@25", "c@40"], ["a@0", "b@20", "c@40"]);
	});

	it("an undo of the stroke the landed save added: the undo holds", async () => {
		const frozen = await killedAfterTheSaveInFlightLanded(pageWith(["a", 0], ["b", 20]), pageWith(["a", 0], ["b", 20], ["c", 40]), pageWith(["a", 0], ["b", 20]));
		await promoted(frozen, ["a@0", "b@20"], ["a@0", "b@20", "c@40"]);
	});

	it("a stroke drawn, the app hidden, the stroke erased, the app hidden again before the first save made its bytes: the stroke stays erased", async () => {
		const { frozen } = await killedAfterTheSaveWithNoBytesYetLanded(pageWith(["a", 0]), pageWith(["a", 0], ["b", 20]), pageWith(["a", 0]));
		await promoted(frozen, ["a@0"], ["a@0", "b@20"]);
	});

	it("a save whose bytes are not made yet: the carrier names the very stamp the save then writes, and null beside it", async () => {
		const { frozen, list } = await killedAfterTheSaveWithNoBytesYetLanded(pageWith(["a", 0]), pageWith(["a", 0], ["b", 20]), pageWith(["a", 0]));
		expect(list).toEqual([contentStamp(frozen.files.get(LIVE)!), null]);
	});

	it("a save in flight whose page cannot be made into text: named null alone, and the carrier is written all the same", async () => {
		fake.files.set(LIVE, serializePage(pageWith(["a", 0])));
		fake.mtimes.set(LIVE, ++fake.clock);
		const store = new PageStore({ vault: { adapter: fake } }, ".handwriting");
		await store.load("p1");
		const broken: PageData = { ...pageWith(["a", 0]), strokes: null as never };
		store.savesInFlight.set("p1", new Set([{ stamp: null, data: broken, writer: undefined }]));
		holdTmpWrites();
		store.schedule("p1", pageWith(["a", 0], ["b", 20]));
		store.flushDispatch();
		await settle();
		expect(fake.files.has(CARRIER), "the carrier was not written").toBe(true);
		expect(carrierInFlight(fake)).toEqual([null]);
	});

	it("a save of a page of more than 20,000 points whose bytes are not made yet: named null alone, its text not made, and the carrier is written", async () => {
		fake.files.set(LIVE, serializePage(pageWith(["a", 0])));
		fake.mtimes.set(LIVE, ++fake.clock);
		const store = new PageStore({ vault: { adapter: fake } }, ".handwriting");
		await store.load("p1");
		const older = pageWith(["a", 0], ["b", 20]);
		older.strokes[1]!.points = Array.from({ length: 19_999 }, (_, i) => ({ x: 20 + (i % 10), y: 0, pressure: 0.5, t: i * 8 }));
		expect(older.strokes.reduce((n, s) => n + s.points.length, 0), "precondition: one point over").toBe(20_001);
		let texts = 0;
		const boxes = older.textBoxes;
		Object.defineProperty(older, "textBoxes", { enumerable: true, get: () => (texts++, boxes) });
		const letGo = holdFolderLooks();
		holdTmpWrites();
		const save1 = store.saveNow("p1", older);
		await settle();
		expect([...store.savesInFlight.get("p1")!].map((f) => f.stamp), "precondition: the save is in flight, its bytes not made").toEqual([null]);
		store.schedule("p1", pageWith(["a", 0], ["c", 40]));
		texts = 0;
		store.flushDispatch();
		expect(texts, "the older page was made into text").toBe(0);
		await settle();
		expect(shape(JSON.stringify((JSON.parse(fake.files.get(CARRIER)!) as { page: unknown }).page)), "the carrier does not hold the newest page").toEqual(["a@0", "c@40"]);
		expect(carrierInFlight(fake)).toEqual([null]);
		letGo();
		await untilHeld(1, "the older save's write is held");
		expect(texts, "control: the save itself makes the text").toBeGreaterThan(0);
		held[0]!();
		await save1;
	});

	it("a save of another writer whose bytes are not made yet: named null alone, as the carrier's page never had its strokes", async () => {
		fake.files.set(LIVE, serializePage(pageWith(["a", 0])));
		fake.mtimes.set(LIVE, ++fake.clock);
		const store = new PageStore({ vault: { adapter: fake } }, ".handwriting");
		await store.load("p1");
		const letGo = holdFolderLooks();
		holdTmpWrites();
		const saveA = store.saveNow("p1", pageWith(["a", 0], ["b", 20]), newPageWriter("pane-a"));
		await settle();
		store.schedule("p1", pageWith(["a", 0], ["c", 40]), newPageWriter("pane-b"));
		store.flushDispatch();
		await settle();
		expect(carrierInFlight(fake)).toEqual([null]);
		letGo();
		await untilHeld(1, "A's write is held");
		held[0]!();
		await saveA;
	});
});

describe("pins: a carrier that cannot say, or bytes no save of this page wrote, keep today's rule", () => {
	async function keptAside(frozen: FakeAdapter, live: string[], carrier: string[]): Promise<void> {
		const loaded = await restart(frozen);
		expect(loaded?.data.strokes.map((s) => `${s.id}@${s.points[0]!.x}`), "the live page did not stand").toEqual(live);
		expect(shape(frozen.files.get(LIVE)), "the live file was replaced").toEqual(live);
		const aside = kept(frozen, "flush-conflict");
		expect(aside, "the carrier was not kept aside").toHaveLength(1);
		expect(shape(frozen.files.get(aside[0]!))).toEqual(carrier);
		expect(kept(frozen, "superseded"), "the live page was superseded").toEqual([]);
		expect(frozen.files.has(CARRIER)).toBe(false);
	}

	it("a save whose bytes were not known yet when the carrier was written (a null entry), after an erase: kept aside, the live page stands", async () => {
		const frozen = await killedAfterTheSaveInFlightLanded(pageWith(["a", 0], ["b", 20]), pageWith(["a", 0], ["b", 20], ["c", 40]), pageWith(["a", 0], ["c", 40]));
		setInFlight(frozen, [null]);
		await keptAside(frozen, ["a@0", "b@20", "c@40"], ["a@0", "c@40"]);
	});

	it("an older build's carrier with no list, after an erase: kept aside, the live page stands", async () => {
		const frozen = await killedAfterTheSaveInFlightLanded(pageWith(["a", 0], ["b", 20]), pageWith(["a", 0], ["b", 20], ["c", 40]), pageWith(["a", 0], ["c", 40]));
		setInFlight(frozen, undefined);
		await keptAside(frozen, ["a@0", "b@20", "c@40"], ["a@0", "c@40"]);
	});

	it("the carrier names a save, but the live bytes came from another device that moved a stroke: kept aside, the move stands", async () => {
		const frozen = await killedAfterTheSaveInFlightLanded(pageWith(["a", 0], ["b", 20]), pageWith(["a", 0], ["b", 20], ["c", 40]), pageWith(["a", 0], ["c", 40]));
		frozen.files.set(LIVE, serializePage(pageWith(["a", 100], ["b", 20], ["c", 40])));
		frozen.mtimes.set(LIVE, ++frozen.clock);
		await keptAside(frozen, ["a@100", "b@20", "c@40"], ["a@0", "c@40"]);
	});

	async function mergedSaveThenKilled(): Promise<FakeAdapter> {
		fake.files.set(LIVE, serializePage(pageWith(["a", 0])));
		fake.mtimes.set(LIVE, ++fake.clock);
		const store = new PageStore({ vault: { adapter: fake } }, ".handwriting");
		await store.load("p1");
		const A = newPageWriter("pane-a");
		const B = newPageWriter("pane-b");
		await store.saveNow("p1", pageWith(["a", 0], ["b", 20]), A);
		await settle();
		holdTmpWrites();
		const saveB = store.saveNow("p1", pageWith(["a", 0], ["c", 40]), B);
		await untilHeld(1, "precondition: B's write is held");
		store.schedule("p1", pageWith(["a", 0], ["c", 40], ["d", 60]), B);
		store.flushDispatch();
		await settle();
		held[0]!();
		await saveB;
		await settle();
		expect([...shape(fake.files.get(LIVE))].sort(), "precondition: B's landed bytes are the merge").toEqual(["a@0", "b@20", "c@40"]);
		expect(fake.files.has(CARRIER), "precondition: the carrier survived B's save").toBe(true);
		expect(carrierInFlight(fake), "precondition: the carrier lists the one save in flight").toHaveLength(1);
		return freeze(fake);
	}

	it("a save merged with another writer's file is listed with no stamp: its bytes are not a page this document composed", async () => {
		const frozen = await mergedSaveThenKilled();
		expect(carrierInFlight(frozen), "the merged save named its stamp").toEqual([null]);
	});

	it("so a carrier written during a merged save, which lacks the merged-in stroke, is kept aside", async () => {
		const frozen = await mergedSaveThenKilled();
		const loaded = await restart(frozen);
		expect([...(loaded?.data.strokes.map((s) => `${s.id}@${s.points[0]!.x}`) ?? [])].sort(), "the merged-in stroke was lost").toEqual(["a@0", "b@20", "c@40"]);
		expect(kept(frozen, "flush-conflict"), "the carrier was not kept aside").toHaveLength(1);
		expect(kept(frozen, "superseded")).toEqual([]);
	});
});

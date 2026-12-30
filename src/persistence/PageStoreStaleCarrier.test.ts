import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PageStore } from "./PageStore";
import { FakeAdapter } from "./FakeAdapter";
import { resetForks } from "./ForkResolution";
import { computeBBox } from "../ink/Stroke";
import { emptyPage, parsePage, serializePage, type PageData } from "../model/PageData";

const F = ".handwriting";
const T = F + "/trash";
const P = "11111111-2222-3333-4444-555555555555";
const LIVE = F + "/" + P + ".json";
const CARRIER = LIVE + ".flush";
const X: Record<string, number> = { base: 20, here: 50, there: 80 };
const ink = (id: string) => {
	const x = X[id]!;
	const points = [
		{ x, y: 15, pressure: 0.5, t: 0 },
		{ x: x + 8, y: 23, pressure: 0.75, t: 16 },
	];
	return { id, points, bbox: computeBBox(points, 2), tool: "pen" as const, color: "#123456", width: 2, createdAt: 101 };
};
const note = (names: string[]): PageData => ({ ...emptyPage(P), surface: "inline" as const, strokes: names.map(ink) });
const ids = (xs: readonly { id: string }[] = []) => xs.map((x) => x.id);
const liveIds = (d: Disk) => ids(parsePage(d.files.get(LIVE)!, P).data.strokes);

class Disk extends FakeAdapter {
	onRead: ((path: string) => void) | null = null;
	failCarrierReads = 0;
	constructor() {
		super();
		this.dirs.add(F);
		this.dirs.add(T);
		this.refuseRenameOntoFile = true;
	}
	override async read(path: string): Promise<string> {
		if (path === CARRIER && this.failCarrierReads > 0) {
			this.failCarrierReads--;
			throw Object.assign(new Error(`EBUSY ${path}`), { code: "EBUSY" });
		}
		const raw = await super.read(path);
		this.onRead?.(path);
		return raw;
	}
}
const store = (d: Disk) => new PageStore({ vault: { adapter: d } } as never, F, () => Date.now());
const settle = async (steps: number, ms: number) => {
	for (let i = 0; i < steps; i++) await vi.advanceTimersByTimeAsync(ms);
};

beforeEach(() => {
	vi.stubGlobal("window", globalThis);
	vi.useFakeTimers();
	vi.setSystemTime(1797818400000);
	resetForks();
	vi.spyOn(console, "warn").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
	resetForks();
	vi.clearAllTimers();
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

it("an undone stroke stays undone after a failed carrier write and a reopen", async () => {
	const d = new Disk();
	const pages = store(d);
	const before = serializePage(note(["base"]));
	d.externalWrite(LIVE, before);
	await pages.load(P);
	pages.schedule(P, note(["base", "here"]));
	pages.flushDispatch();
	const first = d.files.get(CARRIER);
	expect(first, "premise: the first carrier on disk").toBeDefined();
	let hits = 0;
	d.onRead = (path) => {
		if (hits || path !== LIVE) return;
		hits++;
		d.failWriteTimes = 1;
		pages.flushDispatch();
		d.failWriteTimes = 0;
	};
	await settle(20, 1);
	d.onRead = null;
	expect(hits, "premise: the second flush ran while the save was in flight").toBe(1);
	expect(liveIds(d), "premise: the save holding 'here' landed").toEqual(["base", "here"]);
	const staleLeft = d.files.get(CARRIER) === first;
	pages.schedule(P, note(["base"]));
	await settle(40, 100);
	expect(d.files.get(LIVE), "premise: the undo's save landed, the same bytes as before the stroke").toBe(before);
	const cold = await store(d).load(P);
	expect({ staleLeft, strokes: ids(cold?.data.strokes) }, "the undone stroke stays undone after a reopen").toEqual({ staleLeft: false, strokes: ["base"] });
	expect(d.files.has(CARRIER), "no carrier is left on disk").toBe(false);
});

it("an undone stroke stays undone after the landed save could not read the carrier back, and a reopen", async () => {
	const d = new Disk();
	const pages = store(d);
	const before = serializePage(note(["base"]));
	d.externalWrite(LIVE, before);
	await pages.load(P);
	pages.schedule(P, note(["base", "here"]));
	pages.flushDispatch();
	const carrier = d.files.get(CARRIER);
	expect(carrier, "premise: the carrier on disk").toBeDefined();
	d.failCarrierReads = 1;
	await settle(20, 1);
	expect(liveIds(d), "premise: the save holding 'here' landed").toEqual(["base", "here"]);
	expect(d.failCarrierReads, "premise: the landed save looked at the carrier, and that read failed").toBe(0);
	expect(d.files.get(CARRIER), "premise: the carrier could not be removed then").toBe(carrier);
	pages.schedule(P, note(["base"]));
	await settle(40, 100);
	expect(d.files.get(LIVE), "premise: the undo's save landed, the same bytes as before the stroke").toBe(before);
	const carrierLeft = d.files.has(CARRIER);
	const cold = await store(d).load(P);
	expect({ carrierLeft, strokes: ids(cold?.data.strokes) }, "the undone stroke stays undone after a reopen").toEqual({ carrierLeft: false, strokes: ["base"] });
});

it("control: a carrier newer than the landed save stays on disk, and the next open shows its strokes", async () => {
	const d = new Disk();
	const pages = store(d);
	d.externalWrite(LIVE, serializePage(note(["base"])));
	await pages.load(P);
	pages.schedule(P, note(["base", "here"]));
	pages.flushDispatch();
	expect(d.files.has(CARRIER), "premise: the first carrier on disk").toBe(true);
	let hits = 0;
	d.onRead = (path) => {
		if (hits || path !== LIVE) return;
		hits++;
		pages.schedule(P, note(["base", "here", "there"]));
		pages.flushDispatch();
		d.failWriteTimes = 1000;
	};
	await settle(20, 1);
	d.onRead = null;
	const second = d.files.get(CARRIER);
	expect(hits, "premise: the second hide came while the first save was in flight").toBe(1);
	expect(liveIds(d), "premise: the older save, holding 'here' only, landed").toEqual(["base", "here"]);
	expect(second && ids(JSON.parse(second).page.strokes), "the newer carrier stays on disk after the older save landed").toEqual(["base", "here", "there"]);
	d.failWriteTimes = 0;
	const cold = await store(d).load(P);
	expect(ids(cold?.data.strokes), "the newer carrier's strokes open").toEqual(["base", "here", "there"]);
});

/** A closed presentation's waiting save, landing while another presentation's reload of the same deck has read the other device's file, keeps that file on disk. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PageStore } from "./PageStore";
import { FakeAdapter } from "./FakeAdapter";
import { ownWriteStampOf } from "./PageStoreWrite";
import { type InkPoint, type InkStroke, computeBBox } from "../ink/Stroke";
import { emptyPage, type PageData, parsePage, serializePage } from "../model/PageData";
import { pageOfSlide, sectionHashes, slidesSidecarId } from "../slides/SlidesInkSurface";

const DECK_ID = "deck-reopen-save-keeps";
const DECK_SOURCE = "slide 0\n\n---\n\nslide 1\n\n---\n\nslide 2";
const SID = slidesSidecarId(DECK_ID);
const LIVE = `.handwriting/${SID}.json`;

// A save that runs past its 4 ms slice pauses through window.setTimeout: give every cell a window.
beforeEach(() => {
	vi.stubGlobal("window", globalThis);
});

afterEach(() => {
	vi.unstubAllGlobals();
});

let createdAt = 1_757_900_000_000;
function stroke(id: string, x0: number, y0: number): InkStroke {
	const points: InkPoint[] = Array.from({ length: 12 }, (_, i) => ({ x: x0 + i * 1.5, y: y0 + i, pressure: 0.5, t: i * 8 }));
	return { id, tool: "pen", color: "#1e2a3b", width: 2.2, points, bbox: computeBBox(points, 4.4), createdAt: createdAt++, page: pageOfSlide(0) };
}

function deckPage(strokes: InkStroke[]): PageData {
	return {
		...emptyPage(SID), surface: "slides", coordSpace: "slide-logical", deck: { width: 960, height: 700 },
		slides: sectionHashes(DECK_SOURCE).map((hash, index) => ({ index, hash })),
		strokes,
	};
}

function plus(page: PageData, s: InkStroke): PageData {
	return { ...page, strokes: [...page.strokes, s] };
}

/** A step the cell needs did not happen: the cell did not reach its road. */
function reach(ok: boolean, what: string): void {
	if (!ok) throw new Error(`ROAD NOT REACHED: ${what}`);
}

function strokesIn(text: string): string[] {
	return parsePage(text, SID).data.strokes.map((s) => s.id).sort();
}

function setup() {
	const adapter = new FakeAdapter();
	adapter.dirs.add(".handwriting");
	const store = new PageStore({ vault: { adapter } } as never);
	// The product's conflict notice is given from this hook (PluginOnload); each kept copy is named once.
	const notices: string[] = [];
	store.onConflict = (_id, kept) => void notices.push(kept);
	// Every file the store deletes, with the strokes it held: the save guard's "own file" removal shows here.
	const removed: string[] = [];
	const remove = adapter.remove.bind(adapter);
	vi.spyOn(adapter, "remove").mockImplementation(async (p: string) => {
		const text = adapter.files.get(p);
		removed.push(`${p.slice(".handwriting/".length)} {${text === undefined ? "?" : strokesIn(text).join(",")}}`);
		return remove(p);
	});
	const inkMap = (): string => [...adapter.files.entries()].filter(([p]) => p.startsWith(".handwriting/")).sort(([x], [y]) => x.localeCompare(y))
		.map(([p, text]) => `${p.slice(".handwriting/".length)} {${strokesIn(text).join(",")}}`).join("; ");
	const holding = (id: string): string[] =>
		[...adapter.files.entries()].filter(([p, text]) => p.startsWith(".handwriting/") && strokesIn(text).includes(id)).map(([p]) => p).sort();
	const copies = (): string[] => [...adapter.files.keys()].filter((p) => p.startsWith(".handwriting/") && p.includes(".conflict-")).sort();
	return { adapter, store, notices, removed, inkMap, holding, copies };
}

/**
 * The road up to the window: A has read H0 {x} and holds its waiting page; the other device's sync replaces the
 * file (the old one goes first); B's reload starts in that gap, so its first step finds no file and holds the
 * baseline; the new file F1 {x, remote} lands and B's reload reads it, which moves the baseline onto F1.
 */
async function toTheWindow() {
	const s = setup();
	s.adapter.externalWrite(LIVE, serializePage(deckPage([stroke("x", 100, 100)])));
	const a = await s.store.load(SID);
	reach(a !== null && a.data.strokes.map((t) => t.id).join(",") === "x", "A read H0");
	await s.adapter.remove(LIVE);
	s.removed.length = 0;
	const first = await s.store.prepareExternalAdoption(SID, a!.data, "slides", false);
	reach(first.kind === "unavailable", `B's first step found no file (kind ${first.kind})`);
	s.adapter.externalWrite(LIVE, serializePage(deckPage([stroke("x", 100, 100), stroke("remote", 200, 150)])));
	const b = await s.store.load(SID);
	reach(b !== null && b.data.strokes.map((t) => t.id).sort().join(",") === "remote,x", "B's reload read F1");
	return { ...s, a: a!.data, b: b!.data };
}

type Road = Awaited<ReturnType<typeof toTheWindow>>;

function idsOf(page: PageData): string {
	return page.strokes.map((t) => t.id).sort().join(",");
}

/** Where A's reload read falls in the other ordering. */
type AReadAt = "before B opens" | "before B's second step" | "after B's second step" | "after B's second step, on F3";

/**
 * The other ordering: A is closed partway through its own reload, and B's second step
 * runs before A's second step and A's write. H0 {x}; A read H0. F1 {x, r1} lands; A's first step holds the baseline.
 * B opens and reads F1. F2 {x, r1, r2} lands; B's first step takes A's hold and holds F1; B's reload reads F2; B's
 * second step. A's reload read falls where `at` says (F3 {x, r1, r2, r3} lands first on the last road); then A's second
 * step, then A's waiting save. Every pair step's look is blind. Returns the newest outside stroke, "r2" or "r3".
 */
async function otherOrdering(at: AReadAt) {
	const s = setup();
	const x = stroke("x", 100, 100);
	const outside = [x, stroke("r1", 150, 120), stroke("r2", 200, 150), stroke("r3", 240, 170)];
	const file = (n: number): string => serializePage(deckPage(outside.slice(0, n + 1)));
	const aRead = async (want: string): Promise<void> => {
		const got = await s.store.load(SID);
		reach(got !== null && idsOf(got.data) === want, `A's reload read [${want}] (got [${got === null ? "none" : idsOf(got.data)}])`);
	};
	s.adapter.externalWrite(LIVE, file(0));
	const a = await s.store.load(SID);
	reach(a !== null && idsOf(a.data) === "x", "A read H0");
	s.adapter.externalWrite(LIVE, file(1));
	await blindStep(s, a!.data, false, "A's first step");
	if (at === "before B opens") await aRead("r1,x");
	const b = await s.store.load(SID);
	reach(b !== null && idsOf(b.data) === "r1,x", "B read F1");
	s.adapter.externalWrite(LIVE, file(2));
	await blindStep(s, b!.data, false, "B's first step");
	const bRead = await s.store.load(SID);
	reach(bRead !== null && idsOf(bRead.data) === "r1,r2,x", "B's reload read F2");
	if (at === "before B's second step") await aRead("r1,r2,x");
	await blindStep(s, b!.data, true, "B's second step");
	if (at === "after B's second step") await aRead("r1,r2,x");
	if (at === "after B's second step, on F3") {
		s.adapter.externalWrite(LIVE, file(3));
		await aRead("r1,r2,r3,x");
	}
	await blindStep(s, a!.data, true, "A's second step");
	const newest = at === "after B's second step, on F3" ? "r3" : "r2";
	await s.store.saveNow(SID, plus(a!.data, stroke("mine", 320, 260)));
	const after = { ink: s.inkMap(), removed: [...s.removed], holding: s.holding(newest), noticed: s.notices.filter((p) => s.holding(newest).includes(p)) };
	await s.store.flush();
	const line = `OTHER-ORDER (A's read ${at}) FACTS: newest outside stroke ${newest}; after A's save: ink ${after.ink}; removed ` +
		`${JSON.stringify(after.removed)}; files holding ${newest} [${after.holding.join(", ")}]; notices ${JSON.stringify(s.notices)}; ` +
		`copies with no notice ${JSON.stringify(s.copies().filter((p) => !s.notices.includes(p)))}`;
	console.log(line);
	expect(after.holding.length, `RESULT: A's save left the other device's newest stroke "${newest}" on no file. ${line}`).toBeGreaterThan(0);
	expect(after.noticed.length, `RESULT: no notice names a file that holds "${newest}". ${line}`).toBeGreaterThan(0);
	expect(s.holding("mine").length, `RESULT: A's own stroke is on no file. ${line}`).toBeGreaterThan(0);
	expect(s.copies().filter((p) => !s.notices.includes(p)), `RESULT: a conflict copy was kept with no notice. ${line}`).toEqual([]);
}

/** The next pair step's look at the live file, the one after its path resolves, answers "no file" while the file stands (the B4 cells' fake). */
function blindNextStep(r: { store: PageStore; adapter: FakeAdapter }): void {
	let armed = false;
	const resolve = r.store.resolvePath.bind(r.store);
	const rs = vi.spyOn(r.store, "resolvePath").mockImplementation(async (id: string) => {
		const p = await resolve(id);
		armed = id === SID && p === LIVE;
		rs.mockRestore();
		return p;
	});
	const exists = r.adapter.exists.bind(r.adapter);
	const ex = vi.spyOn(r.adapter, "exists").mockImplementation(async (p: string) => {
		if (armed && p === LIVE && r.adapter.files.has(LIVE)) {
			armed = false;
			ex.mockRestore();
			return false;
		}
		return exists(p);
	});
}

/** A pair step whose look is blind; it must come back without a pair. */
async function blindStep(r: { store: PageStore; adapter: FakeAdapter }, page: PageData, again: boolean, who: string): Promise<void> {
	blindNextStep(r);
	const prep = await r.store.prepareExternalAdoption(SID, page, "slides", again);
	reach(prep.kind === "unavailable", `${who} came back without a pair (kind ${prep.kind})`);
}

/** What a user would find on disk after A's waiting save, and at the end. */
function facts(r: Road, label: string, afterA: { ink: string; removed: string[]; holding: string[]; noticed: string[] }): string {
	return `${label} FACTS: after A's save: ink ${afterA.ink}; removed ${JSON.stringify(afterA.removed)}; files holding remote ` +
		`[${afterA.holding.join(", ")}]; noticed then ${JSON.stringify(afterA.noticed)}; end: ink ${r.inkMap()}; conflict copies ` +
		`${r.copies().length} [${r.copies().join(", ")}]; files holding remote [${r.holding("remote").join(", ")}]; files holding mine ` +
		`[${r.holding("mine").join(", ")}]; notices ${JSON.stringify(r.notices)}; copies with no notice ` +
		`${JSON.stringify(r.copies().filter((p) => !r.notices.includes(p)))}`;
}

async function aSaves(r: Road) {
	await r.store.saveNow(SID, plus(r.a, stroke("mine", 320, 260)));
	return { ink: r.inkMap(), removed: [...r.removed], holding: r.holding("remote"), noticed: r.notices.filter((p) => r.holding("remote").includes(p)) };
}

function expectKept(r: Road, afterA: Awaited<ReturnType<typeof aSaves>>, line: string): void {
	console.log(line);
	expect(afterA.holding.length, `RESULT: A's save left the other device's stroke "remote" on no file. ${line}`).toBeGreaterThan(0);
	expect(afterA.noticed.length, `RESULT: no notice names a file that holds "remote". ${line}`).toBeGreaterThan(0);
	expect(r.holding("remote").length, `RESULT: at the end "remote" is on no file. ${line}`).toBeGreaterThan(0);
	expect(r.holding("mine").length, `RESULT: A's own stroke is on no file. ${line}`).toBeGreaterThan(0);
	expect(r.copies().filter((p) => !r.notices.includes(p)), `RESULT: a conflict copy was kept with no notice. ${line}`).toEqual([]);
}

/** The pin's road: a blind first look, a read of the other device's file, a second step that pairs and is accepted, two saves. */
async function blindFirstLookPin(): Promise<void> {
	const s = setup();
	const x = stroke("x", 100, 100);
	s.adapter.externalWrite(LIVE, serializePage(deckPage([x])));
	const a = await s.store.load(SID);
	reach(a !== null, "the presentation read H0");
	s.adapter.externalWrite(LIVE, serializePage(deckPage([x, stroke("remote", 200, 150)])));
	await blindStep(s, a!.data, false, "the first step");
	const read = await s.store.load(SID);
	reach(read !== null && idsOf(read.data) === "remote,x", "the reload read F1");
	const second = await s.store.prepareExternalAdoption(SID, a!.data, "slides", true);
	reach(second.kind === "prepared", `the second step paired (kind ${second.kind})`);
	if (second.kind !== "prepared") return;
	s.store.acceptExternalAdoption(second.prepared);
	let page = plus(second.prepared.data, stroke("mine", 320, 260));
	await s.store.saveNow(SID, page);
	page = plus(page, stroke("mine-2", 360, 280));
	await s.store.saveNow(SID, page);
	await s.store.flush();
	const line = `ACCEPTED-PIN FACTS: ink ${s.inkMap()}; removed ${JSON.stringify(s.removed)}; notices ${JSON.stringify(s.notices)}`;
	console.log(line);
	expect(s.inkMap(), line).toBe(`${SID}.json {mine,mine-2,remote,x}`);
	expect(s.notices, line).toEqual([]);
}

/** Runs `run` with a clock that moves 5 ms at each read, so every save slice runs past its 4 ms and pauses. */
async function withEverySliceOver4ms(run: () => Promise<void>): Promise<void> {
	let now = performance.now();
	const clock = vi.spyOn(performance, "now").mockImplementation(() => (now += 5));
	try {
		await run();
	} finally {
		clock.mockRestore();
	}
}

describe("a closed presentation's waiting save while another presentation of the deck has read the other device's file", () => {
	it("road A, store: A's save lands after B's reload read F1 and before its second step; then B's reload ends and B saves", async () => {
		const r = await toTheWindow();
		const afterA = await aSaves(r);
		await blindStep(r, r.b, true, "B's second step");
		await r.store.saveNow(SID, plus(r.b, stroke("b-later", 520, 300)));
		await r.store.flush();
		expectKept(r, afterA, facts(r, "STORE ROAD-A", afterA));
	});

	it("S1 exit 1: B goes away after its read and its second step never runs; A's save, then one more save of A's page", async () => {
		const r = await toTheWindow();
		const afterA = await aSaves(r);
		await r.store.saveNow(SID, plus(plus(r.a, stroke("mine", 320, 260)), stroke("mine-2", 360, 280)));
		await r.store.flush();
		expectKept(r, afterA, facts(r, "S1-EXIT-1", afterA));
	});

	it("S1 exit 3: B's second step throws after it took the hold; then A's save", async () => {
		const r = await toTheWindow();
		vi.spyOn(r.store, "resolvePath").mockRejectedValueOnce(new Error("second step could not build the path"));
		const second = await r.store.prepareExternalAdoption(SID, r.b, "slides", true).then(() => "returned", (e: unknown) => `threw ${String(e)}`);
		reach(second.startsWith("threw"), `B's second step threw (${second})`);
		const afterA = await aSaves(r);
		await r.store.flush();
		expectKept(r, afterA, facts(r, "S1-EXIT-3", afterA));
	});

	it("S4: two presentations reload at once (B step 1, B read, C step 1, B step 2, C read, C step 2); then A's save", async () => {
		const r = await toTheWindow();
		await blindStep(r, r.b, false, "C's first step");
		await blindStep(r, r.b, true, "B's second step");
		const c = await r.store.load(SID);
		reach(c !== null && c.data.strokes.length === 2, "C read F1");
		await blindStep(r, c!.data, true, "C's second step");
		const afterA = await aSaves(r);
		await r.store.flush();
		expectKept(r, afterA, facts(r, "S4", afterA));
	});

	it("control: one presentation that read the other device's file saves on top of it; the file it read is replaced, with no copy and no notice", async () => {
		const s = setup();
		s.adapter.externalWrite(LIVE, serializePage(deckPage([stroke("x", 100, 100), stroke("remote", 200, 150)])));
		const b = await s.store.load(SID);
		reach(b !== null && b.data.strokes.length === 2, "the presentation read F1");
		await s.store.saveNow(SID, plus(b!.data, stroke("b-later", 520, 300)));
		await s.store.flush();
		const line = `CONTROL FACTS: ink ${s.inkMap()}; removed ${JSON.stringify(s.removed)}; notices ${JSON.stringify(s.notices)}`;
		console.log(line);
		expect(s.inkMap(), line).toBe(`${SID}.json {b-later,remote,x}`);
		expect(s.notices, line).toEqual([]);
	});

	it("control: a reload holds the baseline and has read nothing yet; the closed presentation's save replaces the file it read itself, with no copy", async () => {
		const s = setup();
		s.adapter.externalWrite(LIVE, serializePage(deckPage([stroke("x", 100, 100)])));
		const a = await s.store.load(SID);
		reach(a !== null, "A read H0");
		// A reload's first step fails for a reason of its own (here the file is gone a moment and back, unchanged).
		const h0 = s.adapter.files.get(LIVE)!;
		const mtime = s.adapter.mtimes.get(LIVE)!;
		await s.adapter.remove(LIVE);
		const first = await s.store.prepareExternalAdoption(SID, a!.data, "slides", false);
		reach(first.kind === "unavailable", `the first step found no file (kind ${first.kind})`);
		s.adapter.externalWrite(LIVE, h0);
		s.adapter.setMtime(LIVE, mtime);
		await s.store.saveNow(SID, plus(a!.data, stroke("mine", 320, 260)));
		await s.store.flush();
		const line = `HELD-NO-READ FACTS: ink ${s.inkMap()}; notices ${JSON.stringify(s.notices)}`;
		console.log(line);
		expect(s.inkMap(), line).toBe(`${SID}.json {mine,x}`);
		expect(s.notices, line).toEqual([]);
	});

	it("other ordering, A's reload read before B opens: B's second step runs before A's second step and A's save", async () => {
		await otherOrdering("before B opens");
	});

	it("other ordering, A's reload read on F2 before B's second step; then A's second step and save", async () => {
		await otherOrdering("before B's second step");
	});

	it("other ordering, A's reload read on F2 after B's second step put the baseline back; then A's second step and save", async () => {
		await otherOrdering("after B's second step");
	});

	it("other ordering, A's reload read on F3 after B's second step, a file no read made with a hold open saw; then A's second step and save", async () => {
		await otherOrdering("after B's second step, on F3");
	});

	it("pin: after B goes away past its read and A's save keeps the file, two more saves with nothing new on disk make no new copy and no new notice", async () => {
		const r = await toTheWindow();
		await aSaves(r);
		const copies = r.copies().length;
		const notices = r.notices.length;
		let page = plus(r.a, stroke("mine", 320, 260));
		for (const id of ["mine-2", "mine-3"]) {
			page = plus(page, stroke(id, 360, 280));
			await r.store.saveNow(SID, page);
		}
		await r.store.flush();
		const line = `LEAK-PIN FACTS: copies after A's save ${copies}, at the end ${r.copies().length}; notices after A's save ${notices}, ` +
			`at the end ${r.notices.length}; ink ${r.inkMap()}`;
		console.log(line);
		expect(r.copies().length, line).toBe(copies);
		expect(r.notices.length, line).toBe(notices);
	});

	it("pin: after B goes away past its read and A's save keeps the file, a normal sync file F2 lands, a cold load reads it, and a save on it makes no new copy and no new notice", async () => {
		const r = await toTheWindow();
		await aSaves(r);
		const copies = r.copies().length;
		const notices = r.notices.length;
		reach(copies > 0 && notices > 0, `A's save kept the other device's file (copies ${copies}, notices ${notices})`);
		const live = r.adapter.files.get(LIVE);
		reach(live !== undefined, "A's save left a live file");
		r.adapter.externalWrite(LIVE, serializePage(plus(parsePage(live!, SID).data, stroke("f2", 420, 200))));
		const cold = await r.store.load(SID);
		reach(cold !== null && cold.data.strokes.some((t) => t.id === "f2"), "the cold load read F2");
		await r.store.saveNow(SID, plus(cold!.data, stroke("after-f2", 460, 320)));
		await r.store.flush();
		const line = `LANDED-END-PIN FACTS: copies after A's save ${copies}, at the end ${r.copies().length}; notices after A's save ${notices}, ` +
			`at the end ${r.notices.length}; ink ${r.inkMap()}`;
		console.log(line);
		expect(r.copies().length, line).toBe(copies);
		expect(r.notices.length, line).toBe(notices);
		expect(r.holding("after-f2"), line).toEqual([LIVE]);
		expect(r.holding("f2"), line).toContain(LIVE);
	});

	it("pin: a reload's first step, then this session's own save lands, then the reload reads that file and goes away; the next save makes no copy and no notice", async () => {
		const s = setup();
		const x = stroke("x", 100, 100);
		s.adapter.externalWrite(LIVE, serializePage(deckPage([x])));
		const a = await s.store.load(SID);
		reach(a !== null, "A read H0");
		await blindStep(s, a!.data, false, "B's first step");
		let page = plus(a!.data, stroke("mine", 320, 260));
		await s.store.saveNow(SID, page);
		await s.store.flush();
		reach(s.inkMap() === `${SID}.json {mine,x}` && s.notices.length === 0, `A's own save landed on the file (ink ${s.inkMap()})`);
		const read = await s.store.load(SID);
		reach(read !== null && idsOf(read.data) === "mine,x", "B's reload read A's own file");
		reach(s.store.knownHash.get(SID) !== undefined && s.store.knownHash.get(SID) === ownWriteStampOf(s.store, SID), "the stamp B's read left is this session's own write's");
		page = plus(page, stroke("mine-2", 360, 280));
		await s.store.saveNow(SID, page);
		await s.store.flush();
		const line = `OWN-SAVE-READ-PIN FACTS: ink ${s.inkMap()}; removed ${JSON.stringify(s.removed)}; notices ${JSON.stringify(s.notices)}`;
		console.log(line);
		expect(s.inkMap(), line).toBe(`${SID}.json {mine,mine-2,x}`);
		expect(s.notices, line).toEqual([]);
	});

	it("pin: a reload's first step throws while it keeps the pair and no read of that reload follows; the next load and save cost at most one copy, with its notice, and a later sync file's load and save cost none", async () => {
		const s = setup();
		const x = stroke("x", 100, 100);
		s.adapter.externalWrite(LIVE, serializePage(deckPage([x])));
		const a = await s.store.load(SID);
		reach(a !== null, "the presentation read H0");
		s.adapter.externalWrite(LIVE, serializePage(deckPage([x, stroke("remote", 200, 150)])));
		const pair = vi.spyOn(s.store, "preserveAdoptionPair").mockRejectedValueOnce(new Error("the pair could not be kept"));
		const first = await s.store.prepareExternalAdoption(SID, plus(a!.data, stroke("mine-0", 300, 240)), "slides", false)
			.then(() => "returned", (e: unknown) => `threw ${String(e)}`);
		reach(first.startsWith("threw") && pair.mock.calls.length === 1, `the first step threw while it kept the pair (${first})`);
		pair.mockRestore();
		const next = await s.store.load(SID);
		reach(next !== null && idsOf(next.data) === "remote,x", "the next load read F1");
		await s.store.saveNow(SID, plus(next!.data, stroke("mine", 320, 260)));
		await s.store.flush();
		const copies = s.copies().length;
		const notices = s.notices.length;
		const live = s.adapter.files.get(LIVE);
		reach(live !== undefined, "the save left a live file");
		s.adapter.externalWrite(LIVE, serializePage(plus(parsePage(live!, SID).data, stroke("f2", 420, 200))));
		const later = await s.store.load(SID);
		reach(later !== null && later.data.strokes.some((t) => t.id === "f2"), "the later load read F2");
		await s.store.saveNow(SID, plus(later!.data, stroke("after-f2", 460, 320)));
		await s.store.flush();
		const line = `LEAK-THROW-PIN FACTS: after the first save: copies ${copies}, notices ${notices}; end: copies ${s.copies().length}, ` +
			`notices ${s.notices.length}; ink ${s.inkMap()}`;
		console.log(line);
		expect(copies, line).toBeLessThanOrEqual(1);
		expect(s.copies().filter((p) => !s.notices.includes(p)), line).toEqual([]);
		expect(s.copies().length, line).toBe(copies);
		expect(s.notices.length, line).toBe(notices);
		expect(s.holding("after-f2"), line).toEqual([LIVE]);
	});

	it("pin: a reload whose first look is blind, whose read lands on the other device's file and whose second step pairs and is accepted; then two saves make no copy and no notice", blindFirstLookPin);

	it("the same pin with every save slice past 4 ms, as on a loaded machine: each save pauses for a turn of the event loop and still makes no copy and no notice", () => withEverySliceOver4ms(blindFirstLookPin));

	it("pin: a reload whose first step pairs at once and is accepted (no read); then two saves make no copy and no notice", async () => {
		const s = setup();
		const x = stroke("x", 100, 100);
		s.adapter.externalWrite(LIVE, serializePage(deckPage([x])));
		const a = await s.store.load(SID);
		reach(a !== null, "the presentation read H0");
		s.adapter.externalWrite(LIVE, serializePage(deckPage([x, stroke("remote", 200, 150)])));
		const first = await s.store.prepareExternalAdoption(SID, a!.data, "slides", false);
		reach(first.kind === "prepared", `the first step paired (kind ${first.kind})`);
		if (first.kind !== "prepared") return;
		s.store.acceptExternalAdoption(first.prepared);
		let page = plus(first.prepared.data, stroke("mine", 320, 260));
		await s.store.saveNow(SID, page);
		page = plus(page, stroke("mine-2", 360, 280));
		await s.store.saveNow(SID, page);
		await s.store.flush();
		const line = `ACCEPTED-AT-ONCE-PIN FACTS: ink ${s.inkMap()}; removed ${JSON.stringify(s.removed)}; notices ${JSON.stringify(s.notices)}`;
		console.log(line);
		expect(s.inkMap(), line).toBe(`${SID}.json {mine,mine-2,remote,x}`);
		expect(s.notices, line).toEqual([]);
	});
});

/** After the next save: the other device's newest stroke is on a file a notice names, and the saver's own stroke is on disk. */
function expectNewestKept(s: ReturnType<typeof setup>, newest: string, own: string, label: string, facts: string): void {
	const line = `${label} FACTS: ${facts}; end: ink ${s.inkMap()}; removed ${JSON.stringify(s.removed)}; files holding ${newest} ` +
		`[${s.holding(newest).join(", ")}]; notices ${JSON.stringify(s.notices)}; copies with no notice ${JSON.stringify(s.copies().filter((p) => !s.notices.includes(p)))}`;
	console.log(line);
	expect(s.holding(newest).length, `RESULT: the other device's newest stroke "${newest}" is on no file. ${line}`).toBeGreaterThan(0);
	expect(s.notices.filter((p) => s.holding(newest).includes(p)).length, `RESULT: no notice names a file that holds "${newest}". ${line}`).toBeGreaterThan(0);
	expect(s.holding(own).length, `RESULT: the saver's own stroke "${own}" is on no file. ${line}`).toBeGreaterThan(0);
	expect(s.copies().filter((p) => !s.notices.includes(p)), `RESULT: a conflict copy was kept with no notice. ${line}`).toEqual([]);
}

describe("the gap: B's hold is taken and the marks end before B's reload reads a newer file", () => {
	it("gap, taken by A's second step: A step 1, B step 1, A's read, A step 2, A's save lands, F2 lands, B's read, B goes away; then A's next save", async () => {
		const s = setup();
		const x = stroke("x", 100, 100);
		const outside = [x, stroke("r1", 150, 120), stroke("r2", 200, 150)];
		s.adapter.externalWrite(LIVE, serializePage(deckPage(outside.slice(0, 1))));
		const a = await s.store.load(SID);
		reach(a !== null && idsOf(a.data) === "x", "A read H0");
		s.adapter.externalWrite(LIVE, serializePage(deckPage(outside.slice(0, 2))));
		await blindStep(s, a!.data, false, "A's first step");
		await blindStep(s, a!.data, false, "B's first step");
		const aRead = await s.store.load(SID);
		reach(aRead !== null && idsOf(aRead.data) === "r1,x", "A's reload read F1");
		await blindStep(s, a!.data, true, "A's second step");
		const mine = plus(a!.data, stroke("mine", 320, 260));
		await s.store.saveNow(SID, mine);
		reach(s.holding("mine").length > 0, "A's save landed");
		const afterFirst = s.inkMap();
		s.adapter.externalWrite(LIVE, serializePage(deckPage(outside)));
		const bRead = await s.store.load(SID);
		reach(bRead !== null && idsOf(bRead.data) === "r1,r2,x", "B's reload read F2");
		// B goes away here: its second step never runs.
		await s.store.saveNow(SID, plus(mine, stroke("mine-2", 360, 280)));
		await s.store.flush();
		expectNewestKept(s, "r2", "mine-2", "GAP-STEP2", `after A's first save: ink ${afterFirst}`);
	});

	it("gap, taken by an accept: B step 1, C's first step pairs at once and is accepted, F2 lands, B's read, B's second step finds nothing held; then C's save", async () => {
		const s = setup();
		const x = stroke("x", 100, 100);
		const outside = [x, stroke("r1", 150, 120), stroke("r2", 200, 150)];
		s.adapter.externalWrite(LIVE, serializePage(deckPage(outside.slice(0, 1))));
		const b = await s.store.load(SID);
		reach(b !== null && idsOf(b.data) === "x", "B read H0");
		s.adapter.externalWrite(LIVE, serializePage(deckPage(outside.slice(0, 2))));
		await blindStep(s, b!.data, false, "B's first step");
		const c = await s.store.prepareExternalAdoption(SID, b!.data, "slides", false);
		reach(c.kind === "prepared", `C's first step paired (kind ${c.kind})`);
		if (c.kind !== "prepared") return;
		s.store.acceptExternalAdoption(c.prepared);
		s.adapter.externalWrite(LIVE, serializePage(deckPage(outside)));
		const bRead = await s.store.load(SID);
		reach(bRead !== null && idsOf(bRead.data) === "r1,r2,x", "B's reload read F2");
		await blindStep(s, b!.data, true, "B's second step");
		await s.store.saveNow(SID, plus(c.prepared.data, stroke("c-mine", 320, 260)));
		await s.store.flush();
		expectNewestKept(s, "r2", "c-mine", "GAP-ACCEPT", "C took F1");
	});
});

describe("another load takes the read a reload's first step owes, before that reload reads", () => {
	it("residual: B step 1, an unrelated load reads H0, a whole save lands, F1 lands, B's reload reads F1 as its own and goes away; then A's waiting save keeps the other device's file", async () => {
		const s = setup();
		const x = stroke("x", 100, 100);
		s.adapter.externalWrite(LIVE, serializePage(deckPage([x])));
		const a = await s.store.load(SID);
		reach(a !== null, "A read H0");
		await blindStep(s, a!.data, false, "B's first step");
		const other = await s.store.load(SID);
		reach(other !== null && idsOf(other.data) === "x", "the unrelated load read H0");
		await s.store.saveNow(SID, plus(other!.data, stroke("c", 260, 200)));
		await s.store.flush();
		const live = s.adapter.files.get(LIVE);
		reach(live !== undefined && strokesIn(live).includes("c"), "the whole save landed");
		const afterWhole = `ink ${s.inkMap()}; notices ${JSON.stringify(s.notices)}`;
		s.adapter.externalWrite(LIVE, serializePage(plus(parsePage(live!, SID).data, stroke("remote", 200, 150))));
		const b = await s.store.load(SID, { reloadRead: true });
		reach(b !== null && b.data.strokes.some((t) => t.id === "remote"), "B's reload read F1");
		await s.store.saveNow(SID, plus(a!.data, stroke("mine", 320, 260)));
		await s.store.flush();
		console.log(`RESIDUAL FACTS: after the whole save: ${afterWhole}; end: ink ${s.inkMap()}; files holding remote ` +
			`[${s.holding("remote").join(", ")}]; files holding mine [${s.holding("mine").join(", ")}]; notices ${JSON.stringify(s.notices)}`);
		console.log(`RESIDUAL RESULT: the other device's stroke is ${s.holding("remote").length > 0 ? "ON disk (green)" : "on NO file (red)"}`);
		expect(s.holding("remote").length, `the other device's stroke is on no file: ink ${s.inkMap()}`).toBeGreaterThan(0);
	});
});

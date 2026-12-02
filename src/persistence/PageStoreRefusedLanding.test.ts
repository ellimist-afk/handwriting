/**
 * A save whose landing rename is refused because a synced file arrived at the live path: from the refused landing till a
 * save lands, every stroke of that save is on disk where load or the kept-copy list reads it (plain save path).
 * In-memory adapter, fake timers, the real PageStore and InlineInkStore.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("obsidian", () => ({
	normalizePath: (p: string) => p.replace(/\\/g, "/").replace(/\/+/g, "/"),
}));

import { PageStore } from "./PageStore";
import { FakeAdapter } from "./FakeAdapter";
import { InlineInkStore } from "../inline/InlineInkStore";
import { emptyPage, parsePage, serializePage } from "../model/PageData";
import type { InkStroke } from "../ink/Stroke";

const DEBOUNCE_MS = 700;
const PATH = "note.md";
const ID = "p1";
const HOME = ".handwriting";
const LIVE = ".handwriting/p1.json";
const TMP = ".handwriting/p1.json.tmp";
const CARRIER = ".handwriting/p1.json.flush";
const KEPT = `${HOME}/${ID}.conflict-`;
const NEVER = new Promise<never>(() => {});

function stroke(id: string): InkStroke {
	const x = 1 + (id.charCodeAt(id.length - 1) % 10) * 20;
	return {
		id,
		tool: "pen",
		color: "#4b7bec",
		width: 2.2,
		points: [
			{ x, y: 2, pressure: 0.5, t: 0 },
			{ x: x + 10, y: 6, pressure: 0.5, t: 8 },
		],
		bbox: { x, y: 2, width: 10, height: 4 },
		createdAt: 0,
	};
}

/** A page's bytes: the given strokes. */
function bytes(ids: string[]): string {
	const p = emptyPage(ID);
	p.surface = "inline";
	p.strokes = ids.map(stroke);
	return serializePage(p);
}

/**
 * A disk that counts every call from arm() and never answers call number `stopAt`, nor any call after it. A write
 * stopped there leaves the first half of its bytes at its path. `stopAt` 0 only counts.
 */
class StopAdapter extends FakeAdapter {
	calls: string[] = [];
	stopped: string | null = null;
	private armed = false;
	private stopAt = 0;

	arm(stopAt: number): void {
		this.armed = true;
		this.stopAt = stopAt;
	}

	/** True for the stop and every call after it. */
	private halt(call: string): boolean {
		if (this.stopped !== null) return true;
		if (!this.armed) return false;
		this.calls.push(call);
		if (this.calls.length !== this.stopAt) return false;
		this.stopped = call;
		return true;
	}

	/** A path whose next look rejects, once: a look that fails. */
	existsRejects: string | null = null;
	override async exists(path: string): Promise<boolean> {
		if (this.halt(`exists ${path}`)) return NEVER;
		if (this.existsRejects === path) {
			this.existsRejects = null;
			throw new Error(`EIO look failed ${path}`);
		}
		return super.exists(path);
	}
	override async read(path: string): Promise<string> {
		return this.halt(`read ${path}`) ? NEVER : super.read(path);
	}
	override async write(path: string, data: string): Promise<void> {
		const first = this.stopped === null;
		if (!this.halt(`write ${path}`)) return super.write(path, data);
		if (first) this.externalWrite(path, data.slice(0, Math.floor(data.length / 2)));
		return NEVER;
	}
	override async rename(from: string, to: string): Promise<void> {
		return this.halt(`rename ${from} -> ${to}`) ? NEVER : super.rename(from, to);
	}
	override async remove(path: string): Promise<void> {
		return this.halt(`remove ${path}`) ? NEVER : super.remove(path);
	}
	override async mkdir(path: string): Promise<void> {
		return this.halt(`mkdir ${path}`) ? NEVER : super.mkdir(path);
	}
	/** The mobile host's stat: it rejects for a file that is not there, with no code. */
	statRejectsMissing = false;
	override async stat(path: string): Promise<{ mtime: number; size?: number } | null> {
		if (this.halt(`stat ${path}`)) return NEVER;
		if (this.statRejectsMissing && !this.files.has(path) && !this.dirs.has(path)) throw new Error(`${path} does not exist`);
		return super.stat(path);
	}
}

let fake: StopAdapter;

interface Device {
	store: PageStore;
	ink: InlineInkStore;
	/** What the panes were told arrived (onConflict). */
	conflicts: string[];
	/** What the kept-aside notice named (onFlushKeptAside). */
	keptAside: string[];
}

function device(): Device {
	const store = new PageStore({ vault: { adapter: fake } } as never, HOME, () => 5_000_000);
	const ink = new InlineInkStore();
	ink.attachHost({
		readPageId: (p: string) => (p === PATH ? ID : null),
		claimId: async (_p: string, proposed: string) => ({ pageId: proposed }),
		loadSidecar: (id: string) => store.load(id),
		scheduleSidecar: (id: string, p: unknown) => store.schedule(id, p as never),
		scheduleSidecarNow: (id: string, p: unknown) => store.saveNow(id, p as never),
		prepareExternalAdoption: (id: string, outgoing: unknown) => store.prepareExternalAdoption(id, outgoing as never),
		acceptExternalAdoption: (prepared: never) => store.acceptExternalAdoption(prepared),
		notify: () => {},
	} as never);
	const d: Device = { store, ink, conflicts: [], keptAside: [] };
	store.onConflict = (_id, path) => d.conflicts.push(path);
	store.onFlushKeptAside = (_id, path) => d.keptAside.push(path);
	return d;
}

async function drain(): Promise<void> {
	await vi.advanceTimersByTimeAsync(DEBOUNCE_MS + 50);
	for (let i = 0; i < 80; i++) await vi.advanceTimersByTimeAsync(0);
}

/** Past the 1.5 s wait before a retry, and every task after it. */
async function pastRetry(): Promise<void> {
	await vi.advanceTimersByTimeAsync(3000);
	for (let i = 0; i < 80; i++) await vi.advanceTimersByTimeAsync(0);
}

/** The strokes of a page file, or null when it does not read as a whole page. */
function inkOf(text: string | undefined): string[] | null {
	if (text === undefined) return null;
	const r = parsePage(text, ID);
	return r.damaged || r.recovered ? null : r.data.strokes.map((s) => s.id);
}

const show = (ids: string[] | null): string => (ids ?? ["(no page)"]).join();
const inkAt = (p: string): string => show(inkOf(fake.files.get(p)));
const inks = (paths: string[]): string[] => paths.map(inkAt).sort();

/** Every copy kept aside of the page under a name load lists. */
const keptCopies = (files: Map<string, string>): string[] => [...files.keys()].filter((p) => p.startsWith(KEPT));

/** The note read here with s1, the disk armed for nothing yet. */
async function readNote(): Promise<Device> {
	fake = new StopAdapter();
	fake.dirs.add(HOME);
	fake.files.set(LIVE, bytes(["s1"]));
	fake.mtimes.set(LIVE, ++fake.clock);
	const d = device();
	await d.ink.ensureLoaded(PATH);
	await drain();
	return d;
}

/** A fresh store over a copy of what the stop left on disk: what it loads, and the disk after the load. */
async function loadAfterStop(): Promise<{ ids: string[] | null; files: Map<string, string> }> {
	const disk = new FakeAdapter();
	disk.files = new Map(fake.files);
	disk.mtimes = new Map(fake.mtimes);
	disk.dirs = new Set(fake.dirs);
	disk.clock = fake.clock;
	const store = new PageStore({ vault: { adapter: disk } } as never, HOME, () => 5_000_000);
	const loading = store.load(ID);
	await drain();
	const r = await loading;
	return { ids: r === null || r.damaged === true ? null : r.data.strokes.map((s) => s.id), files: disk.files };
}

/**
 * After a stop: null when a fresh load gives every stroke of `ink`, or a copy kept under a name load lists holds them
 * all, or the load kept a flush carrier holding them as a flush-conflict copy; else what the stop left. A tmp alone never
 * counts: with a file at the live path, load does not read the tmp.
 */
async function lostAfterStop(ink: string): Promise<string | null> {
	const want = ink.split(",");
	const holdsAll = (ids: string[] | null): boolean => ids !== null && want.every((s) => ids.includes(s));
	const kept = keptCopies(fake.files).some((p) => holdsAll(inkOf(fake.files.get(p))));
	const inTmp = holdsAll(inkOf(fake.files.get(TMP)));
	const { ids, files } = await loadAfterStop();
	const flushKept = [...files.keys()]
		.filter((p) => p.startsWith(`${HOME}/${ID}.flush-conflict-`))
		.some((p) => holdsAll(inkOf(files.get(p))));
	if (holdsAll(ids) || kept || flushKept) return null;
	return `loaded ${show(ids)}, no kept copy or flush-conflict copy holds ${ink}, tmp holds it ${inTmp}`;
}

type End = "retry" | "hide" | "quit" | "backoff" | "pen";
/** Where the count of disk calls starts: the attempt that lands, or the first refused rename itself. */
type From = "landing" | "refusal";

/**
 * The note read here with s1; s2 drawn. Each of the first `refusals` renames onto the live path finds a synced file (s9,
 * then s10) landed there just before it, and is refused, as the desktop adapter refuses it; the save fails and retries.
 * With two refusals, s3 is drawn after the first. The disk is armed at the start of the attempt that lands, which runs
 * from its timer, or at once from a hide flush (its carrier written first) or a quit flush; or, `from` "refusal", at the
 * first refused rename. With "backoff" it returns in the wait before that attempt; with "pen", once that attempt is
 * parked for a pen in its serialization.
 */
async function refusedSave(stopAt: number, refusals = 1, end: End = "retry", from: From = "landing"): Promise<Device> {
	const d = await readNote();
	d.ink.applyAdd(PATH, [stroke("s2")]);
	fake.refuseRenameOntoFile = true;
	const synced = ["s9", "s10"].slice(0, refusals);
	const rename = fake.rename.bind(fake);
	fake.rename = async (f: string, to: string): Promise<void> => {
		const next = to === LIVE ? synced.shift() : undefined;
		if (next !== undefined) fake.externalWrite(LIVE, bytes([next]));
		if (next === "s9" && from === "refusal") fake.arm(stopAt);
		return rename(f, to);
	};
	await drain();
	// The new stroke's quiet timer replaces the retry's, so its save is the second attempt.
	if (refusals === 2) {
		d.ink.applyAdd(PATH, [stroke("s3")]);
		await drain();
	}
	expect(synced, "precondition: every refusal ran").toEqual([]);
	if (end === "backoff") return d;
	if (end === "pen") (d.store as unknown as { pensDown: Set<number> }).pensDown.add(7);
	if (from === "landing") fake.arm(stopAt);
	if (end === "hide") d.store.flushDispatch();
	if (end === "quit") void d.store.flush();
	await pastRetry();
	return d;
}

interface Lost {
	call: string;
	lost: string;
}

/** A road run whole to count its calls, then stopped at each call in turn: the calls, and each stop that lost the ink. */
async function eachStop(road: (stopAt: number) => Promise<unknown>, ink: string): Promise<{ calls: string[]; lost: Lost[] }> {
	await road(0);
	const calls = [...fake.calls];
	const live = inkOf(fake.files.get(LIVE)) ?? [];
	expect(ink.split(",").filter((s) => !live.includes(s)), "precondition: run whole, the attempt that lands puts this save's ink live").toEqual([]);
	expect(calls, "precondition: the attempt that lands writes its tmp").toContain(`write ${TMP}`);
	const lost: Lost[] = [];
	for (let stopAt = 1; stopAt <= calls.length; stopAt++) {
		await road(stopAt);
		expect(fake.stopped, `precondition: stop ${stopAt} reached`).toBe(calls[stopAt - 1]);
		const why = await lostAfterStop(ink);
		if (why !== null) lost.push({ call: calls[stopAt - 1] ?? "", lost: why });
	}
	return { calls, lost };
}

/** The calls from the first one to the rename that sets the tmp aside, which must be the window's last. */
function windowTo(calls: string[], first: number): string[] {
	const aside = calls.findIndex((c, i) => i >= first && c.startsWith(`rename ${TMP} -> ${KEPT}`));
	expect(aside, `precondition: the tmp is renamed aside; calls ${calls.join(" | ")}`).toBeGreaterThanOrEqual(first);
	return calls.slice(first, aside + 1);
}

beforeEach(() => {
	vi.useFakeTimers();
	(globalThis as { window?: unknown }).window = globalThis;
	fake = new StopAdapter();
});

afterEach(() => {
	vi.useRealTimers();
	delete (globalThis as { window?: unknown }).window;
});

describe("a save whose landing rename is refused keeps every stroke where load or the kept-copy list reads it till a save lands", () => {
	it("stopped at each call from the refused rename on: only the calls before its tmp is renamed aside lose the ink, all before the wait for the retry", async () => {
		const { calls, lost } = await eachStop((n) => refusedSave(n, 1, "retry", "refusal"), "s1,s2");
		const window = windowTo(calls, 0);
		const kept = (window[window.length - 1] ?? "").slice(`rename ${TMP} -> `.length);
		expect(window, "the refused rename, the look at the live path, the tmp's time, the free name, the rename aside").toEqual([
			`rename ${TMP} -> ${LIVE}`,
			`exists ${LIVE}`,
			`stat ${TMP}`,
			`exists ${kept}`,
			`rename ${TMP} -> ${kept}`,
		]);
		expect(lost.map((l) => l.call)).toEqual(window);
	});

	it("plain path: stopped at each call of the retry, a fresh load gives this save's ink, or a kept copy holds it", async () => {
		expect((await eachStop((n) => refusedSave(n), "s1,s2")).lost).toEqual([]);
	});

	it("refused twice, a stroke drawn between: stopped at each call of the attempt that lands, the newest save's ink is loaded or held whole", async () => {
		expect((await eachStop((n) => refusedSave(n, 2), "s1,s2,s3")).lost).toEqual([]);
	});

	it("stopped in the wait before the retry: after a reload, this save's ink is loaded or a kept copy holds it", async () => {
		await refusedSave(0, 1, "backoff");
		expect(inkAt(LIVE), "precondition: the retry has not run, the file that arrived is live").toBe("s9");
		expect(await lostAfterStop("s1,s2")).toBeNull();
	});

	it("stopped while the retry serializes, parked for a pen: after a reload, this save's ink is loaded or a kept copy holds it", async () => {
		const d = await refusedSave(0, 1, "pen");
		const parked = (d.store as unknown as { parked?: Set<unknown> }).parked;
		expect(parked?.size ?? 0, "precondition: the retry is parked for the pen in its serialization").toBe(1);
		expect(fake.calls, "precondition: the retry has not written its tmp").not.toContain(`write ${TMP}`);
		expect(await lostAfterStop("s1,s2")).toBeNull();
	});

	it("hide flush, then stopped at each call of its carrier write and of the retry: after a reload, this save's ink is loaded or held whole", async () => {
		const { calls, lost } = await eachStop((n) => refusedSave(n, 1, "hide"), "s1,s2");
		expect(calls[0], "precondition: the hide flush writes the carrier first").toBe(`write ${CARRIER}`);
		expect(lost).toEqual([]);
	});

	it("quit flush, then stopped at each call of the retry: after a reload, this save's ink is loaded or held whole", async () => {
		expect((await eachStop((n) => refusedSave(n, 1, "quit"), "s1,s2")).lost).toEqual([]);
	});

	it("hide flush, stopped after its carrier is written and before the retry's first call: after a reload, this save's ink is loaded or held whole", async () => {
		await refusedSave(0, 1, "hide");
		const calls = [...fake.calls];
		const next = calls.indexOf(`write ${CARRIER}`) + 2;
		expect(next, "precondition: the hide flush writes the carrier").toBeGreaterThan(1);
		expect(calls.length, "precondition: the retry calls the disk after it").toBeGreaterThanOrEqual(next);
		await refusedSave(next, 1, "hide");
		expect(fake.stopped, "precondition: stopped at the retry's first call").toBe(calls[next - 1]);
		const carried = (JSON.parse(fake.files.get(CARRIER) ?? "null") as { page?: unknown } | null)?.page;
		expect(show(inkOf(carried === undefined ? undefined : JSON.stringify(carried))), "precondition: the carrier is written whole").toBe("s1,s2");
		expect(await lostAfterStop("s1,s2")).toBeNull();
	});

	it("run whole: the panes hear only of the file that arrived, no notice names a kept copy, and no copy of this device's own tmp is left", async () => {
		const d = await refusedSave(0);
		expect(inkAt(LIVE)).toBe("s1,s2");
		expect(inks(d.conflicts)).toEqual(["s9"]);
		expect(d.keptAside).toEqual([]);
		expect(inks(keptCopies(fake.files))).toEqual(["s9"]);
		expect([...fake.files.keys()].filter((p) => p.startsWith(`${HOME}/`) && p !== LIVE && !keptCopies(fake.files).includes(p))).toEqual([]);
	});

	it("a stroke erased before the retry lands: the kept copy holds ink the landed page lacks, so it stays on disk and the notice names it once", async () => {
		const d = await readNote();
		d.ink.applyAdd(PATH, [stroke("s2")]);
		fake.refuseRenameOntoFile = true;
		let synced = false;
		const rename = fake.rename.bind(fake);
		fake.rename = async (f: string, to: string): Promise<void> => {
			if (to === LIVE && !synced) {
				synced = true;
				fake.externalWrite(LIVE, bytes(["s9"]));
			}
			return rename(f, to);
		};
		await drain();
		expect(synced, "precondition: the landing was refused").toBe(true);
		d.ink.applyRemove(PATH, ["s2"]);
		await drain();
		await pastRetry();
		expect(inkAt(LIVE), "precondition: the retry landed the page without s2").toBe("s1");
		const kept = keptCopies(fake.files).filter((p) => inkAt(p) === "s1,s2");
		expect(kept, "the refused save's copy stays").toHaveLength(1);
		expect(d.keptAside, "the notice names that copy").toEqual(kept);
		expect(inks(d.conflicts), "only the file that arrived is told as arrived").toEqual(["s9"]);
		d.ink.applyAdd(PATH, [stroke("s4")]);
		await drain();
		await pastRetry();
		expect(inkAt(LIVE), "precondition: a later save landed").toBe("s1,s4");
		expect(d.keptAside, "named once, not again at the later landing").toEqual(kept);
		expect(keptCopies(fake.files).filter((p) => inkAt(p) === "s1,s2"), "the copy still stays").toEqual(kept);
	});

	it("the rename that sets the tmp aside fails once while the tmp is there: stopped at each call of the retry, only the calls before its own aside rename lose the ink, never a write over it", async () => {
		const road = async (stopAt: number): Promise<Device> => {
			const d = await readNote();
			d.ink.applyAdd(PATH, [stroke("s2")]);
			fake.refuseRenameOntoFile = true;
			let synced = false;
			let asideFailed = false;
			const rename = fake.rename.bind(fake);
			fake.rename = async (f: string, to: string): Promise<void> => {
				if (to === LIVE && !synced) {
					synced = true;
					fake.externalWrite(LIVE, bytes(["s9"]));
				}
				if (f === TMP && to.startsWith(KEPT) && !asideFailed) {
					asideFailed = true;
					throw new Error("EBUSY injected: the aside rename");
				}
				return rename(f, to);
			};
			await drain();
			expect(synced, "precondition: the landing was refused").toBe(true);
			expect(asideFailed, "precondition: the catch tried the aside rename, and it failed").toBe(true);
			expect(inkAt(TMP), "precondition: the tmp is still whole").toBe("s1,s2");
			fake.arm(stopAt);
			await pastRetry();
			return d;
		};
		const { calls, lost } = await eachStop(road, "s1,s2");
		const window = windowTo(calls, 0);
		expect(window, "the retry sets the tmp aside before any write").not.toContain(`write ${TMP}`);
		expect(lost.map((l) => l.call)).toEqual(window);
	});
});

describe("a stop before the refused save's tmp is set aside, then a later session", () => {
	it("the next save of the page keeps that tmp as a copy and tells of it: every stroke of the stopped save is in that copy", async () => {
		await refusedSave(0, 1, "retry", "refusal");
		const window = windowTo([...fake.calls], 0);
		const wrong: string[] = [];
		for (let stopAt = 1; stopAt <= window.length; stopAt++) {
			await refusedSave(stopAt, 1, "retry", "refusal");
			expect(fake.stopped, `precondition: stop ${stopAt} reached`).toBe(window[stopAt - 1]);
			expect(inkAt(TMP), "precondition: the tmp holds the stopped save whole").toBe("s1,s2");
			// A later session over what the stop left: the page read, a stroke drawn, its save lands.
			const left = fake;
			fake = new StopAdapter();
			fake.files = new Map(left.files);
			fake.mtimes = new Map(left.mtimes);
			fake.dirs = new Set(left.dirs);
			fake.clock = left.clock;
			const d = device();
			await d.ink.ensureLoaded(PATH);
			await drain();
			d.ink.applyAdd(PATH, [stroke("s5")]);
			await drain();
			await pastRetry();
			const told = d.conflicts.filter((p) => inkAt(p) === "s1,s2");
			const kept = told.length === 1 && keptCopies(fake.files).includes(told[0] ?? "");
			if (inkAt(LIVE) !== "s9,s5" || !kept) wrong.push(`stop at ${window[stopAt - 1]}: live ${inkAt(LIVE)}, told ${inks(d.conflicts).join(" | ")}`);
		}
		expect(wrong).toEqual([]);
	});
});

describe("a refused landing while a newer save of the page waits its turn", () => {
	/**
	 * The note read here with s1; s2 drawn. Its landing rename waits; s3 is drawn and its quiet timer takes the newer
	 * batch, which waits behind this save. Then a synced file (s9) lands at the live path and the rename is refused: this
	 * save gives way to the newer one, which lands. The disk is armed at the refused rename.
	 */
	async function refusedWhileNewerWaits(stopAt: number): Promise<Device> {
		const d = await readNote();
		d.ink.applyAdd(PATH, [stroke("s2")]);
		fake.refuseRenameOntoFile = true;
		let release: () => void = () => {};
		const gate = new Promise<void>((resolve) => (release = resolve));
		let reached = false;
		const rename = fake.rename.bind(fake);
		fake.rename = async (f: string, to: string): Promise<void> => {
			if (to === LIVE && !reached) {
				reached = true;
				await gate;
				fake.externalWrite(LIVE, bytes(["s9"]));
				fake.arm(stopAt);
			}
			return rename(f, to);
		};
		await drain();
		expect(reached, "precondition: the save waits at its landing rename").toBe(true);
		d.ink.applyAdd(PATH, [stroke("s3")]);
		await drain();
		const store = d.store as unknown as { pending: Map<string, unknown> };
		expect(store.pending.has(ID), "precondition: the newer batch has left the queue and waits its turn").toBe(false);
		release();
		await pastRetry();
		return d;
	}

	it("stopped at each call from the refused rename on: the tmp is renamed aside before the save gives way, and only the calls before that lose its ink", async () => {
		const d = await refusedWhileNewerWaits(0);
		expect(inkAt(LIVE), "precondition: run whole, the newer save lands").toBe("s1,s2,s3");
		expect(d.conflicts.map(inkAt), "precondition: run whole, the file that arrived is told").toEqual(["s9"]);
		const { calls, lost } = await eachStop(refusedWhileNewerWaits, "s1,s2");
		expect(calls.filter((c) => c === `write ${TMP}`), "precondition: no retry, the newer save is the one write after").toHaveLength(1);
		const window = windowTo(calls, 0);
		expect(window, "the refused rename, the look at the live path, the tmp's time, then the free name and the rename aside").toEqual([
			`rename ${TMP} -> ${LIVE}`,
			`exists ${LIVE}`,
			`stat ${TMP}`,
			...window.slice(3),
		]);
		expect(window.slice(3), "the free name and the rename aside").toHaveLength(2);
		expect(lost.map((l) => l.call)).toEqual(window);
	});
});

describe("a save that fails after its tmp is whole while the live file is locked against moves", () => {
	it("one kept copy per save, not one per attempt, and a later save with a new stroke gets its own; stopped in the wait, each is held; once a save lands, the copies are removed unannounced", async () => {
		const d = await readNote();
		d.ink.applyAdd(PATH, [stroke("s2")]);
		let locked = true;
		const rename = fake.rename.bind(fake);
		fake.rename = async (f: string, to: string): Promise<void> => {
			if (locked && f === LIVE) throw new Error("EBUSY: file is locked");
			return rename(f, to);
		};
		await drain();
		for (let i = 0; i < 3; i++) await pastRetry();
		expect(inkAt(LIVE), "precondition: the live file stays as read").toBe("s1");
		expect(inks(keptCopies(fake.files)), "one kept copy holds the save").toEqual(["s1,s2"]);
		expect(await lostAfterStop("s1,s2")).toBeNull();
		d.ink.applyAdd(PATH, [stroke("s3")]);
		await drain();
		for (let i = 0; i < 3; i++) await pastRetry();
		expect(inkAt(LIVE), "precondition: still locked, the live file stays as read").toBe("s1");
		expect(inks(keptCopies(fake.files)), "the later save has a copy of its own").toEqual(["s1,s2", "s1,s2,s3"]);
		expect(await lostAfterStop("s1,s2,s3")).toBeNull();
		locked = false;
		d.ink.applyAdd(PATH, [stroke("s4")]);
		await drain();
		await pastRetry();
		expect(inkAt(LIVE), "precondition: once the lock lifts, a save lands").toBe("s1,s2,s3,s4");
		expect(keptCopies(fake.files), "the copies are removed").toEqual([]);
		expect(d.conflicts).toEqual([]);
		expect(d.keptAside).toEqual([]);
	});
});

describe("a landing rename that fails with no file at the live path", () => {
	/** The note read here with s1; s2 drawn; its landing rename fails once with nothing at the live path (EPERM). */
	async function failedNoLive(): Promise<Device> {
		const d = await readNote();
		d.ink.applyAdd(PATH, [stroke("s2")]);
		fake.failRenameWhen = (f, to) => f === TMP && to === LIVE;
		fake.failRenameTimes = 1;
		await drain();
		expect(fake.failRenameTimes, "precondition: the landing failed").toBe(0);
		expect(fake.files.has(LIVE), "precondition: nothing at the live path").toBe(false);
		return d;
	}

	it("stopped in the wait: the tmp stays where load reads it, and a reload gives this save's ink", async () => {
		await failedNoLive();
		expect(keptCopies(fake.files), "nothing renamed aside").toEqual([]);
		expect(inkAt(TMP), "the tmp stays whole").toBe("s1,s2");
		const { ids } = await loadAfterStop();
		expect(show(ids)).toBe("s1,s2");
	});

	it("run whole: the retry lands this save's ink, with no kept copy and no notice", async () => {
		const d = await failedNoLive();
		await pastRetry();
		expect(inkAt(LIVE)).toBe("s1,s2");
		expect(keptCopies(fake.files)).toEqual([]);
		expect(d.conflicts).toEqual([]);
		expect(d.keptAside).toEqual([]);
	});

	/** As failedNoLive, then a synced file (s9) lands at the live path in the wait; the disk is armed at the retry. */
	async function thenArrives(stopAt: number): Promise<Device> {
		const d = await failedNoLive();
		fake.externalWrite(LIVE, bytes(["s9"]));
		fake.arm(stopAt);
		await pastRetry();
		return d;
	}

	it("a file arrives in the wait: stopped at each call of the retry, only the calls before the tmp is renamed aside lose the ink, never a write over it", async () => {
		const { calls, lost } = await eachStop(thenArrives, "s1,s2");
		const window = windowTo(calls, 0);
		expect(window, "the retry looks at the live path and sets the tmp aside before any write").not.toContain(`write ${TMP}`);
		expect(window.slice(-4, -2), "the look at the live path, then the tmp's time").toEqual([`exists ${LIVE}`, `stat ${TMP}`]);
		expect(lost.map((l) => l.call)).toEqual(window);
	});

	it("a file arrives in the wait, run whole: the panes hear only of it, and the copy of this device's tmp is removed", async () => {
		const d = await thenArrives(0);
		expect(inkAt(LIVE)).toBe("s1,s2");
		expect(inks(d.conflicts)).toEqual(["s9"]);
		expect(d.keptAside).toEqual([]);
		expect(inks(keptCopies(fake.files))).toEqual(["s9"]);
	});

	it("a file arrives in the wait and the tmp is gone, on a host whose stat rejects for a missing file: the retry lands this save, the tmp is no longer held as whole, and the next save lands", async () => {
		const d = await failedNoLive();
		fake.externalWrite(LIVE, bytes(["s9"]));
		fake.files.delete(TMP);
		fake.mtimes.delete(TMP);
		fake.statRejectsMissing = true;
		await pastRetry();
		expect(inkAt(LIVE), "the retry lands this save").toBe("s1,s2");
		expect((d.store as unknown as { wholeTmp: Map<string, unknown> }).wholeTmp.has(TMP), "the gone tmp is no longer held as whole").toBe(false);
		d.ink.applyAdd(PATH, [stroke("s3")]);
		await drain();
		expect(inkAt(LIVE), "the next save lands").toBe("s1,s2,s3");
	});

	/**
	 * As failedNoLive, then a synced file (s9) lands at the live path in the wait. At the retry the rename that sets the
	 * tmp aside is refused once, and the look at the tmp after it rejects once, while the tmp is there. The disk is armed at
	 * the retry.
	 */
	async function asideGivesUp(stopAt: number): Promise<Device> {
		const d = await failedNoLive();
		fake.externalWrite(LIVE, bytes(["s9"]));
		fake.failRenameWhen = (f, to) => f === TMP && to.startsWith(KEPT);
		fake.failRenameTimes = 1;
		fake.existsRejects = TMP;
		fake.arm(stopAt);
		await pastRetry();
		return d;
	}

	it("the aside gives up on a tmp whose look fails while it is there: its bytes go to a kept copy before the retry writes, so a stop at that write loses nothing", async () => {
		await asideGivesUp(0);
		expect(fake.failRenameTimes, "precondition: the aside rename was refused").toBe(0);
		expect(fake.existsRejects, "precondition: the look at the tmp after it failed").toBeNull();
		expect(inkAt(LIVE), "the retry lands this save").toBe("s1,s2");
		expect(inks(keptCopies(fake.files)), "the tmp's bytes are kept, and so is the file that arrived").toEqual(["s1,s2", "s9"]);
		const write = fake.calls.indexOf(`write ${TMP}`) + 1;
		expect(write, "precondition: the retry writes its tmp").toBeGreaterThan(0);
		await asideGivesUp(write);
		expect(fake.stopped, "precondition: stopped at the retry's tmp write").toBe(`write ${TMP}`);
		expect(await lostAfterStop("s1,s2")).toBeNull();
	});
});

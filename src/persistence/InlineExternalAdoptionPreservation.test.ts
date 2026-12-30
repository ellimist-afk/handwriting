import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";

vi.mock("obsidian", () => ({
	normalizePath: (p: string) => p.replace(/\\/g, "/").replace(/\/+/g, "/"),
}));

import { PageStore, PageAdapterLike, contentStamp } from "./PageStore";
import { FakeAdapter, gate } from "./FakeAdapter";
import {
	ADOPTION_QUIET_MS,
	ADOPTION_STILL_FAILING,
	InlineInkStore,
} from "../inline/InlineInkStore";
import { PageData, emptyPage, parsePage, serializePage } from "../model/PageData";
import { InkStroke } from "../ink/Stroke";
import { installLiveReloadPoll } from "../testUtils/LiveReloadTestHarness";

const INK_FILE_MISSING_WORDS =
	"this note's ink file is missing.\n\nyour ink is still on screen. your next stroke saves it again.";
const DEBOUNCE_MS = 700;
const PATH = "note.md";
const PAGE_ID = "p1";
const LIVE = ".handwriting/p1.json";

const PAIR_NAME = /^\.handwriting\/p1\.conflict-external-[0-9a-f]{16}-(outgoing|incoming)\.json$/;

const EXACT_KEY = "handwriting:exactOutgoing";

function stroke(id: string): InkStroke {
	return {
		id,
		tool: "pen",
		color: "#4b7bec",
		width: 2.2,
		points: [
			{ x: 1, y: 2, pressure: 0.5, t: 0 },
			{ x: 11, y: 6, pressure: 0.5, t: 8 },
		],
		bbox: { x: 1, y: 2, width: 10, height: 4 },
		createdAt: 0,
	};
}

function page(strokeIds: string[], pageId = PAGE_ID): PageData {
	const p = emptyPage(pageId);
	p.surface = "inline";
	p.textBoxes = [{ id: "tb1", x: 12, y: 34, width: 200, z: 1 }];
	p.images = [{ id: "im1", x: 5, y: 6, width: 100, height: 80, z: 2 }];
	p.strokes = strokeIds.map(stroke);
	p.unknownTop = { futureTopField: { note: "written by a newer build" } };
	p.unknownByObject = {
		tb1: { futureBoxField: 11 },
		im1: { futureImageField: "keep me" },
		...Object.fromEntries(strokeIds.map((id) => [id, { futureStrokeField: `${id}-extra` }])),
	};
	return p;
}

function bytes(strokeIds: string[], pageId = PAGE_ID): string {
	return serializePage(page(strokeIds, pageId));
}

let fake: FakeAdapter;

interface Hooks {
	exists?: (path: string) => Promise<boolean | undefined> | boolean | undefined;
	failWrite?: (path: string) => boolean;
	failRead?: (path: string) => boolean;
	beforeWrite?: (path: string) => Promise<void> | void;
	afterWrite?: (path: string) => Promise<void> | void;
	beforeRead?: (path: string) => Promise<void> | void;
}

function hooked(base: FakeAdapter, hooks: Hooks): PageAdapterLike {
	return {
		async exists(p) {
			const override = await hooks.exists?.(p);
			return override === undefined ? base.exists(p) : override;
		},
		async read(p) {
			await hooks.beforeRead?.(p);
			if (hooks.failRead?.(p)) throw new Error(`EIO injected read ${p}`);
			return base.read(p);
		},
		async write(p, d) {
			await hooks.beforeWrite?.(p);
			if (hooks.failWrite?.(p)) throw new Error(`EIO injected write ${p}`);
			await base.write(p, d);
			await hooks.afterWrite?.(p);
		},
		rename: (a, b) => base.rename(a, b),
		remove: (p) => base.remove(p),
		mkdir: (p) => base.mkdir(p),
		stat: (p) => base.stat(p),
	};
}

interface Device {
	store: PageStore;
	ink: InlineInkStore;
	notices: string[];
	atAccept: Array<{
		outgoingOnDisk: string | undefined;
		incomingOnDisk: string | undefined;
		visibleIds: string[];
		noticesSoFar: number;
	}>;
	accepts: number;
}

function device(
	adapter: PageAdapterLike,
	route = true,
	pageIds: Record<string, string> = { [PATH]: PAGE_ID }
): Device {
	const store = new PageStore({ vault: { adapter } } as never, ".handwriting", () => 5_000_000);
	const ink = new InlineInkStore();
	const notices: string[] = [];
	const d: Device = { store, ink, notices, atAccept: [], accepts: 0 };
	ink.attachHost({
		readPageId: (p: string) => pageIds[p] ?? null,
		claimId: async (_p: string, proposed: string) => ({ pageId: proposed }),
		loadSidecar: (id: string) => store.load(id),
		scheduleSidecar: (id: string, p: PageData) => store.schedule(id, p),
		scheduleSidecarNow: (id: string, p: PageData) => store.saveNow(id, p),
		...(route
			? {
					prepareExternalAdoption: (id: string, outgoing: PageData) =>
						store.prepareExternalAdoption(id, outgoing),
					acceptExternalAdoption: (prepared: never) => {
						const p = prepared as unknown as {
							outgoingPath: string;
							incomingPath: string;
						};
						d.accepts++;
						d.atAccept.push({
							outgoingOnDisk: fake.files.get(p.outgoingPath),
							incomingOnDisk: fake.files.get(p.incomingPath),
							visibleIds: ink.strokes(PATH).map((s) => s.id),
							noticesSoFar: notices.length,
						});
						store.acceptExternalAdoption(prepared);
					},
				}
			: {}),
		notify: (m: string) => notices.push(m),
	} as never);
	return d;
}

function artifacts(): string[] {
	return [...fake.files.keys()].filter((k) => k.includes(".conflict-external-")).sort();
}

function legs(): { outgoing: string; incoming: string } {
	const found = artifacts();
	const outgoing = found.find((p) => p.endsWith("-outgoing.json"));
	const incoming = found.find((p) => p.endsWith("-incoming.json"));
	if (!outgoing || !incoming) throw new Error(`no artifact pair: ${found.join(", ")}`);
	return { outgoing, incoming };
}

async function drain(): Promise<void> {
	await vi.advanceTimersByTimeAsync(DEBOUNCE_MS + 50);
	for (let i = 0; i < 60; i++) await vi.advanceTimersByTimeAsync(0);
}

async function settledDeviceA(adapter: PageAdapterLike = fake): Promise<Device> {
	fake.files.set(LIVE, bytes(["a"]));
	fake.mtimes.set(LIVE, ++fake.clock);
	const a = device(adapter);
	await a.ink.ensureLoaded(PATH);
	a.ink.commit(PATH, stroke("local"));
	await drain();
	expect(a.ink.strokes(PATH).map((s) => s.id)).toEqual(["a", "local"]);
	expect(a.store.hasQueuedWrite(PAGE_ID)).toBe(false);
	expect(parsePage(fake.files.get(LIVE)!, PAGE_ID).data.strokes.map((s) => s.id)).toEqual([
		"a",
		"local",
	]);
	return a;
}

function externalReplacement(strokeIds: string[]): string {
	const text = bytes(strokeIds);
	fake.externalWrite(LIVE, text);
	return text;
}

function greenReplacement(path = LIVE, pageId = PAGE_ID, id = "green"): string {
	const incoming = page(["a", id], pageId);
	const green = incoming.strokes.find((s) => s.id === id)!;
	green.color = "#20a464";
	const text = serializePage(incoming);
	fake.externalWrite(path, text);
	return text;
}

function futureIncoming(): string {
	const raw = JSON.parse(bytes(["a", "future"])) as Record<string, unknown>;
	raw.schemaVersion = Number.MAX_SAFE_INTEGER;
	return JSON.stringify(raw);
}

function wrongSurfaceIncoming(): string {
	const incoming = page(["a", "wrong-surface"]);
	incoming.surface = "pdf";
	return serializePage(incoming);
}

function cleanEmptyIncoming(): string {
	const incoming = emptyPage(PAGE_ID);
	incoming.surface = "inline";
	return serializePage(incoming);
}

const INCOMPATIBLE_INCOMING = [
	{
		name: "malformed JSON",
		text: "{ this is not a page",
		firstLoadIds: [] as string[],
		damaged: true,
	},
	{
		name: "future-schema data",
		text: futureIncoming(),
		firstLoadIds: ["a", "future"],
		damaged: false,
	},
	{
		name: "a different surface",
		text: wrongSurfaceIncoming(),
		firstLoadIds: [] as string[],
		damaged: false,
	},
];

function missingAtPrepare(base: FakeAdapter, livePath = LIVE): {
	adapter: PageAdapterLike;
	arm(): void;
	fired(): boolean;
} {
	let armed = false;
	let liveExists = 0;
	let didFire = false;
	return {
		adapter: hooked(base, {
			exists: async (path) => {
				if (!armed || path !== livePath) return undefined;
				liveExists++;
				if (liveExists !== 3) return undefined;
				const text = base.files.get(path);
				const mtime = base.mtimes.get(path);
				if (text === undefined || mtime === undefined) {
					throw new Error(`race expected a live incoming file at ${path}`);
				}
				base.files.delete(path);
				base.mtimes.delete(path);
				const absent = await base.exists(path);
				base.files.set(path, text);
				base.mtimes.set(path, mtime);
				didFire = true;
				return absent;
			},
		}),
		arm: () => {
			armed = true;
			liveExists = 0;
		},
		fired: () => didFire,
	};
}

function persistentlyMissingAtPrepare(base: FakeAdapter): {
	adapter: PageAdapterLike;
	stop(): void;
} {
	let liveExists = 0;
	let active = true;
	return {
		adapter: hooked(base, {
			exists: async (path) => {
				if (!active || path !== LIVE || !base.files.has(path) || ++liveExists % 3 !== 0) return undefined;
				const text = base.files.get(path);
				const mtime = base.mtimes.get(path);
				if (text === undefined || mtime === undefined) {
					throw new Error(`persistent race expected a live incoming file at ${path}`);
				}
				base.files.delete(path);
				base.mtimes.delete(path);
				const absent = await base.exists(path);
				base.files.set(path, text);
				base.mtimes.set(path, mtime);
				return absent;
			},
		}),
		stop: () => {
			active = false;
		},
	};
}

function pollBridge(
	d: Device,
	paths: string[] = [PATH]
): { tick: () => Promise<void>; painted: string[] } {
	const painted: string[] = [];
	let fire!: () => void;
	let pending = Promise.resolve();
	const host = {
		store: d.store,
		pdfInk: new Map(),
		pdfIds: new Map(),
		pdfStore: { reloadExternal: async () => false },
		pollStats: { ticks: 0, hidden: 0, spaced: 0, checks: 0 },
		registerInterval: (h: number) => h,
	};
	installLiveReloadPoll.call(
		host,
		{
			setInterval(fn: () => void) {
				fire = fn;
				return 1;
			},
		},
		{ hidden: false },
		(promise: Promise<void>) => {
			pending = promise.catch(() => {});
		},
		() => paths,
		d.ink,
		(p: string) => painted.push(p),
		() => {},
		() => null,
		async () => false,
		{ error: () => {} },
		(p: string) => paths.includes(p) ? () => paths.includes(p) : null
	);
	return {
		painted,
		async tick() {
			fire();
			await pending;
			await drain();
		},
	};
}

beforeEach(() => {
	vi.useFakeTimers();
	(globalThis as { window?: unknown }).window = globalThis;
	fake = new FakeAdapter();
});

afterEach(() => {
	vi.useRealTimers();
});

describe("CALLER ADMISSION", () => {
	it.each([
		{ name: "missing", canAdopt: undefined },
		{ name: "false", canAdopt: () => false },
		{ name: "throwing", canAdopt: () => { throw new Error("pane is no longer available"); } },
	])("holds a $name predicate before preservation without changing ink, history or baseline", async ({ canAdopt }) => {
		const a = await settledDeviceA();
		const identity = a.ink.captureHistoryIdentity(PATH);
		const visible = a.ink.strokes(PATH);
		const incoming = greenReplacement();
		const writesBefore = fake.writeAttempts;
		const prepare = vi.spyOn(a.store, "prepareExternalAdoption");

		for (let attempt = 0; attempt < 2; attempt++) {
			const result = canAdopt === undefined
				? await a.ink.adoptExternal(PATH)
				: await a.ink.adoptExternal(PATH, canAdopt);
			expect(result, "unadmitted callers must hold before preservation").toEqual({
				outcome: "held",
				changed: false,
				reason: "admission-changed",
			});
			expect(prepare).not.toHaveBeenCalled();
			expect(fake.writeAttempts).toBe(writesBefore);
			expect(artifacts()).toEqual([]);
			expect(a.accepts).toBe(0);
			expect(a.atAccept).toEqual([]);
			expect(a.ink.strokes(PATH)).toBe(visible);
			expect(a.ink.strokes(PATH).map((s) => s.id)).toEqual(["a", "local"]);
			expect(a.ink.captureHistoryIdentity(PATH)).toBe(identity);
			expect(a.store.hasQueuedWrite(PAGE_ID)).toBe(false);
			expect(await a.store.externallyChanged(PAGE_ID)).toBe(true);
			expect(fake.files.get(LIVE)).toBe(incoming);
			expect(a.notices).toEqual([]);
			vi.setSystemTime(Date.now() + ADOPTION_QUIET_MS + 1);
		}
	});

	it("retains both artifacts when an uncommitted pane becomes busy during preservation, then adopts on a quiet retry", async () => {
		const reachedIncomingWrite = gate();
		const resumeIncomingWrite = gate();
		let paused = false;
		const adapter = hooked(fake, {
			beforeWrite: async (path) => {
				if (paused || !path.endsWith("-incoming.json")) return;
				paused = true;
				reachedIncomingWrite.release();
				await resumeIncomingWrite.promise;
			},
		});
		const a = await settledDeviceA(adapter);
		const identity = a.ink.captureHistoryIdentity(PATH);
		const visible = a.ink.strokes(PATH);
		const incoming = greenReplacement();
		let quiet = true;
		const canAdopt = vi.fn(() => quiet);
		const pending = a.ink.adoptExternal(PATH, canAdopt);

		await reachedIncomingWrite.promise;
		try {
			expect(artifacts()).toHaveLength(1);
			expect(a.accepts).toBe(0);
			quiet = false;
		} finally {
			resumeIncomingWrite.release();
		}
		const held = await pending;

		expect(held, "pane admission must be checked again after preservation I/O").toEqual({
			outcome: "held",
			changed: false,
			reason: "admission-changed",
		});
		expect(canAdopt).toHaveBeenCalledTimes(2);
		expect(a.accepts).toBe(0);
		expect(a.atAccept).toEqual([]);
		expect(a.ink.strokes(PATH)).toBe(visible);
		expect(a.ink.strokes(PATH).map((s) => s.id)).toEqual(["a", "local"]);
		expect(a.ink.captureHistoryIdentity(PATH)).toBe(identity);
		expect(a.store.hasQueuedWrite(PAGE_ID)).toBe(false);
		expect(await a.store.externallyChanged(PAGE_ID)).toBe(true);
		expect(fake.files.get(LIVE)).toBe(incoming);
		expect(a.notices).toEqual([]);
		const preserved = artifacts().map((path) => [path, fake.files.get(path)] as const);
		expect(preserved).toHaveLength(2);
		const pair = legs();
		expect(reopenExact(fake.files.get(pair.outgoing)!).strokes.map((s) => s.id)).toEqual(["a", "local"]);
		expect(fake.files.get(pair.incoming)).toBe(incoming);

		quiet = true;
		const adopted = await a.ink.adoptExternal(PATH, canAdopt);
		expect(adopted).toMatchObject({ outcome: "adopted", changed: true });
		expect(canAdopt).toHaveBeenCalledTimes(4);
		expect(a.accepts).toBe(1);
		expect(a.atAccept[0]!.visibleIds).toEqual(["a", "local"]);
		expect(a.ink.strokes(PATH).map((s) => s.id)).toEqual(["a", "green"]);
		expect(a.ink.captureHistoryIdentity(PATH)).toBe(identity);
		expect(a.store.hasQueuedWrite(PAGE_ID)).toBe(false);
		expect(await a.store.externallyChanged(PAGE_ID)).toBe(false);
		expect(fake.files.get(LIVE)).toBe(incoming);
		expect(a.notices).toEqual([]);
		for (const [path, text] of preserved) expect(fake.files.get(path)).toBe(text);
	});
});

describe("UNAVAILABLE PRESERVATION NEVER FALLS THROUGH TO PLAIN RELOAD", () => {
	it("keeps settled outgoing blue when the real prepare sees the live path absent", async () => {
		const race = missingAtPrepare(fake);
		const a = await settledDeviceA(race.adapter);
		greenReplacement();
		race.arm();
		const reload = vi.spyOn(a.ink, "reloadExternal");
		const poll = pollBridge(a);

		await poll.tick();

		expect(race.fired()).toBe(true);
		expect(a.ink.strokes(PATH).map((s) => s.id)).toEqual(["a", "local"]);
		expect(reload).not.toHaveBeenCalled();
		expect(a.accepts).toBe(0);
		expect(artifacts()).toEqual([]);
		expect(poll.painted).toEqual([]);
		expect(a.notices.filter((n) => n.includes("preserved both versions"))).toEqual([]);
		expect(await a.store.externallyChanged(PAGE_ID)).toBe(true);
	});

	it("retries the same green revision and adopts it only after a real pair exists", async () => {
		const race = missingAtPrepare(fake);
		const a = await settledDeviceA(race.adapter);
		const incoming = greenReplacement();
		race.arm();
		const reload = vi.spyOn(a.ink, "reloadExternal");
		const poll = pollBridge(a);

		await poll.tick();
		expect(race.fired()).toBe(true);
		await poll.tick();

		expect(artifacts()).toHaveLength(2);
		const { outgoing, incoming: incomingLeg } = legs();
		expect(parsePage(fake.files.get(outgoing)!, PAGE_ID).data.strokes.map((s) => s.id)).toEqual([
			"a",
			"local",
		]);
		expect(fake.files.get(incomingLeg)).toBe(incoming);
		expect(a.accepts).toBe(1);
		expect(reload).not.toHaveBeenCalled();
		expect(a.ink.strokes(PATH).map((s) => s.id)).toEqual(["a", "green"]);
	});

	it("keeps editing available after the hold and preserves green on the next save", async () => {
		const race = missingAtPrepare(fake);
		const a = await settledDeviceA(race.adapter);
		greenReplacement();
		race.arm();
		const reload = vi.spyOn(a.ink, "reloadExternal");
		const conflicts: string[] = [];
		a.store.onConflict = (_id, keptAs) => conflicts.push(keptAs);

		await pollBridge(a).tick();
		a.ink.commit(PATH, stroke("after-held"));
		expect(a.ink.strokes(PATH).some((s) => s.id === "after-held")).toBe(true);
		await drain();

		expect(conflicts).toHaveLength(1);
		expect(parsePage(fake.files.get(conflicts[0]!)!, PAGE_ID).data.strokes.map((s) => s.id)).toEqual([
			"a",
			"green",
		]);
		expect(parsePage(fake.files.get(LIVE)!, PAGE_ID).data.strokes.map((s) => s.id)).toEqual([
			"a",
			"local",
			"after-held",
		]);
		expect(reload).not.toHaveBeenCalled();
	});

	it("leaves ordinary first load on the existing loadRecord path", async () => {
		greenReplacement();
		const a = device(fake);
		await a.ink.ensureLoaded(PATH);
		expect(a.ink.strokes(PATH).map((s) => s.id)).toEqual(["a", "green"]);
		expect(a.accepts).toBe(0);
		expect(artifacts()).toEqual([]);
	});

	it("a held first note does not starve an eligible second candidate", async () => {
		const path2 = "other.md";
		const pageId2 = "p2";
		const live2 = ".handwriting/p2.json";
		fake.files.set(LIVE, bytes(["a"]));
		fake.mtimes.set(LIVE, ++fake.clock);
		fake.files.set(live2, bytes(["a"], pageId2));
		fake.mtimes.set(live2, ++fake.clock);
		const race = missingAtPrepare(fake);
		const a = device(race.adapter, true, { [PATH]: PAGE_ID, [path2]: pageId2 });
		await a.ink.ensureLoaded(PATH);
		await a.ink.ensureLoaded(path2);
		a.ink.commit(PATH, stroke("local"));
		a.ink.commit(path2, stroke("local-2"));
		await drain();
		greenReplacement();
		greenReplacement(live2, pageId2, "green-2");
		race.arm();

		await pollBridge(a, [PATH, path2]).tick();

		expect(race.fired()).toBe(true);
		expect(a.ink.strokes(path2).map((s) => s.id)).toEqual(["a", "green-2"]);
		expect(a.accepts).toBe(1);
		expect(artifacts().filter((p) => p.includes("p2.conflict-external-"))).toHaveLength(2);
	});

	it.each(INCOMPATIBLE_INCOMING)(
		"holds $name on an established record, then the guarded save preserves its exact bytes",
		async ({ text }) => {
			const a = await settledDeviceA();
			const identity = a.ink.captureHistoryIdentity(PATH);
			fake.externalWrite(LIVE, text);
			const reload = vi.spyOn(a.ink, "reloadExternal");
			const conflicts: string[] = [];
			a.store.onConflict = (_id, keptAs) => conflicts.push(keptAs);

			await pollBridge(a).tick();

			expect(reload).not.toHaveBeenCalled();
			expect(a.accepts).toBe(0);
			expect(artifacts()).toEqual([]);
			expect(a.ink.captureHistoryIdentity(PATH)).toBe(identity);
			expect(a.ink.strokes(PATH).map((s) => s.id)).toEqual(["a", "local"]);
			expect(await a.store.externallyChanged(PAGE_ID)).toBe(true);

			vi.setSystemTime(Date.now() + ADOPTION_QUIET_MS + 1);
			await pollBridge(a).tick();
			expect(a.notices).toEqual([ADOPTION_STILL_FAILING]);

			a.ink.commit(PATH, stroke("after-held"));
			await a.store.flush();

			expect(conflicts).toHaveLength(1);
			expect(fake.files.get(conflicts[0]!)).toBe(text);
			expect(parsePage(fake.files.get(LIVE)!, PAGE_ID).data.strokes.map((s) => s.id)).toEqual([
				"a",
				"local",
				"after-held",
			]);
			expect(a.store.hasQueuedWrite(PAGE_ID)).toBe(false);
		}
	);

	it("keeps incompatible incoming bytes and local ink pending when the save conflict rename fails", async () => {
		const a = await settledDeviceA();
		const incoming = futureIncoming();
		fake.externalWrite(LIVE, incoming);
		const reload = vi.spyOn(a.ink, "reloadExternal");
		const conflicts: string[] = [];
		a.store.onConflict = (_id, keptAs) => conflicts.push(keptAs);

		await pollBridge(a).tick();
		expect(reload).not.toHaveBeenCalled();
		a.ink.commit(PATH, stroke("after-held"));
		fake.failRenameTimes = 1;
		fake.failRenameWhen = (from, to) =>
			from === LIVE && to.includes(".conflict-") && !to.includes(".conflict-external-");

		await a.store.flush();

		expect(fake.files.get(LIVE)).toBe(incoming);
		expect(conflicts).toEqual([]);
		expect(a.ink.strokes(PATH).map((s) => s.id)).toEqual(["a", "local", "after-held"]);
		expect(a.store.hasQueuedWrite(PAGE_ID)).toBe(true);
	});

	it.each(INCOMPATIBLE_INCOMING)(
		"keeps the ordinary first-load lock for $name",
		async ({ text, firstLoadIds, damaged }) => {
			fake.externalWrite(LIVE, text);
			const a = device(fake);

			await a.ink.ensureLoaded(PATH);
			expect(a.ink.strokes(PATH).map((s) => s.id)).toEqual(firstLoadIds);
			expect(a.ink.isDamagedLocked(PATH)).toBe(damaged);

			a.ink.commit(PATH, stroke("first-load-local"));
			await a.store.flush();
			expect(fake.files.get(LIVE)).toBe(text);
			expect(a.ink.strokes(PATH).map((s) => s.id)).toEqual([
				...firstLoadIds,
				"first-load-local",
			]);
			expect(a.store.hasQueuedWrite(PAGE_ID)).toBe(false);
		}
	);

	it("reserves unavailable for no record and types an existing record without a snapshot as held", async () => {
		const a = device(fake, true, {});
		expect(await a.ink.adoptExternal(PATH, () => true)).toEqual({ outcome: "unavailable", changed: false });

		await a.ink.ensureLoaded(PATH);
		expect(await a.ink.adoptExternal(PATH, () => true)).toEqual({
			outcome: "held",
			changed: false,
			reason: "no-snapshot",
		});
	});

	it("announces a persistent missing-live hold once, without weakening later save preservation", async () => {
		const missing = persistentlyMissingAtPrepare(fake);
		const a = await settledDeviceA(missing.adapter);
		const incoming = greenReplacement();
		const conflicts: string[] = [];
		a.store.onConflict = (_id, keptAs) => conflicts.push(keptAs);
		const poll = pollBridge(a);

		await poll.tick();
		expect(a.notices).toEqual([]);
		expect(artifacts()).toEqual([]);
		expect(a.ink.strokes(PATH).map((s) => s.id)).toEqual(["a", "local"]);

		await vi.advanceTimersByTimeAsync(ADOPTION_QUIET_MS + 1_000);
		await poll.tick();
		expect(a.notices).toEqual([INK_FILE_MISSING_WORDS]);
		expect(artifacts()).toEqual([]);
		expect(a.accepts).toBe(0);

		await vi.advanceTimersByTimeAsync(ADOPTION_QUIET_MS + 1_000);
		await poll.tick();
		expect(a.notices).toEqual([INK_FILE_MISSING_WORDS]);

		missing.stop();
		a.ink.commit(PATH, stroke("after-notice"));
		await a.store.flush();
		expect(conflicts).toHaveLength(1);
		expect(fake.files.get(conflicts[0]!)).toBe(incoming);
		expect(parsePage(fake.files.get(LIVE)!, PAGE_ID).data.strokes.map((s) => s.id)).toEqual([
			"a",
			"local",
			"after-notice",
		]);
	});

	it("announces a continuously absent live sidecar once while retaining the settled record", async () => {
		const a = await settledDeviceA();
		const identity = a.ink.captureHistoryIdentity(PATH);
		const poll = pollBridge(a);
		fake.files.delete(LIVE);
		fake.mtimes.delete(LIVE);

		await poll.tick();
		expect(a.notices).toEqual([]);
		expect(a.ink.captureHistoryIdentity(PATH)).toBe(identity);
		expect(a.ink.strokes(PATH).map((s) => s.id)).toEqual(["a", "local"]);
		expect(a.accepts).toBe(0);
		expect(artifacts()).toEqual([]);

		await vi.advanceTimersByTimeAsync(ADOPTION_QUIET_MS + 1_000);
		await poll.tick();
		expect(a.notices).toEqual([INK_FILE_MISSING_WORDS]);
		expect(a.ink.captureHistoryIdentity(PATH)).toBe(identity);
		expect(a.ink.strokes(PATH).map((s) => s.id)).toEqual(["a", "local"]);
		expect(a.accepts).toBe(0);
		expect(artifacts()).toEqual([]);

		await vi.advanceTimersByTimeAsync(ADOPTION_QUIET_MS + 1_000);
		await poll.tick();
		expect(a.notices).toEqual([INK_FILE_MISSING_WORDS]);
		expect(fake.files.has(LIVE)).toBe(false);

		a.ink.save(PATH);
		await a.store.flush();
		const saved = parsePage(fake.files.get(LIVE)!, PAGE_ID).data;
		expect(saved.strokes.map((s) => s.id)).toEqual(["a", "local"]);
		expect(saved.textBoxes).toEqual(page([]).textBoxes);
		expect(saved.images).toEqual(page([]).images);
		expect(saved.unknownTop).toEqual(page([]).unknownTop);
		expect(artifacts()).toEqual([]);
	});
});

describe("CALIBRATION: the fixture really is a fork, and the codec really is lossless", () => {
	it("the two revisions each hold ink the other does not", () => {
		const out = parsePage(bytes(["a", "local"]), PAGE_ID).data.strokes.map((s) => s.id);
		const inc = parsePage(bytes(["a", "remote"]), PAGE_ID).data.strokes.map((s) => s.id);
		expect(out).toEqual(["a", "local"]);
		expect(inc).toEqual(["a", "remote"]);
		expect(out).not.toContain("remote");
		expect(inc).not.toContain("local");
	});

	it("one serialize/parse pass preserves every value the fidelity checks read", () => {
		const p = parsePage(bytes(["a"]), PAGE_ID).data;
		expect(p.strokes[0]!.points).toEqual([
			{ x: 1, y: 2, pressure: 0.5, t: 0 },
			{ x: 11, y: 6, pressure: 0.5, t: 8 },
		]);
		expect(p.textBoxes).toEqual([{ id: "tb1", x: 12, y: 34, width: 200, z: 1 }]);
		expect(p.images).toEqual([{ id: "im1", x: 5, y: 6, width: 100, height: 80, z: 2 }]);
		expect(p.unknownTop).toEqual({ futureTopField: { note: "written by a newer build" } });
		expect(p.unknownByObject.a).toEqual({ futureStrokeField: "a-extra" });
	});
});

describe("PRESERVATION HAPPENS BEFORE ADOPTION, through the real poll", () => {
	it("writes and verifies both revisions before the baseline moves, then adopts", async () => {
		const a = await settledDeviceA();
		const incoming = externalReplacement(["a", "remote"]);
		const poll = pollBridge(a);
		await poll.tick();

		expect(a.accepts).toBe(1);
		const at = a.atAccept[0]!;
		expect(at.outgoingOnDisk).toBeDefined();
		expect(reopenExact(at.outgoingOnDisk!).strokes.map((s) => s.id)).toEqual(["a", "local"]);
		expect(parsePage(at.outgoingOnDisk!, PAGE_ID).damaged).toBeFalsy();
		expect(at.incomingOnDisk).toBe(incoming);
		expect(at.visibleIds).toEqual(["a", "local"]);
		expect(at.noticesSoFar).toBe(0);

		expect(a.ink.strokes(PATH).map((s) => s.id)).toEqual(["a", "remote"]);
		expect(fake.files.get(LIVE)).toBe(incoming);
		expect(artifacts()).toHaveLength(2);
		for (const p of artifacts()) expect(p).toMatch(PAIR_NAME);
		expect(poll.painted).toEqual([PATH]);
	});

	it("adopting twice over does not re-announce or re-copy an unchanged pair", async () => {
		const a = await settledDeviceA();
		externalReplacement(["a", "remote"]);
		const poll = pollBridge(a);
		await poll.tick();
		const first = artifacts();
		const noticesAfterFirst = a.notices.length;
		expect(noticesAfterFirst).toBe(0);
		await poll.tick();
		await poll.tick();
		expect(artifacts()).toEqual(first);
		expect(a.notices).toHaveLength(noticesAfterFirst);
	});
});

describe("FULL FIDELITY: each artifact reopens alone", () => {
	it("the outgoing leg carries every id, point, box, image and unknown field", async () => {
		const a = await settledDeviceA();
		externalReplacement(["a", "remote"]);
		await pollBridge(a).tick();
		const { outgoing, incoming } = legs();

		const text = fake.files.get(outgoing)!;
		fake.files.delete(LIVE);
		fake.files.delete(incoming);

		const parsed = parsePage(text, PAGE_ID);
		expect(parsed.damaged).toBeFalsy();
		expect(parsed.data.pageId).toBe(PAGE_ID);
		expect(parsed.data.surface).toBe("inline");
		expect(parsed.data.strokes.map((s) => s.id)).toEqual(["a", "local"]);
		for (const s of parsed.data.strokes) {
			expect(s.points).toEqual([
				{ x: 1, y: 2, pressure: 0.5, t: 0 },
				{ x: 11, y: 6, pressure: 0.5, t: 8 },
			]);
			expect(s.color).toBe("#4b7bec");
			expect(s.width).toBe(2.2);
			expect(s.tool).toBe("pen");
		}
		expect(parsed.data.textBoxes).toEqual([{ id: "tb1", x: 12, y: 34, width: 200, z: 1 }]);
		expect(parsed.data.images).toEqual([
			{ id: "im1", x: 5, y: 6, width: 100, height: 80, z: 2 },
		]);
		expect(parsed.data.unknownTop.futureTopField).toEqual({
			note: "written by a newer build",
		});
		expect(parsed.data.unknownTop[EXACT_KEY]).toBeDefined();
		expect(parsed.data.unknownByObject.a).toEqual({ futureStrokeField: "a-extra" });
		expect(parsed.data.unknownByObject.tb1).toEqual({ futureBoxField: 11 });
		expect(parsed.data.unknownByObject.im1).toEqual({ futureImageField: "keep me" });
	});

	it("the incoming leg is the other device's EXACT bytes", async () => {
		const a = await settledDeviceA();
		const incomingText = externalReplacement(["a", "remote"]);
		await pollBridge(a).tick();
		const { outgoing, incoming } = legs();
		const text = fake.files.get(incoming)!;
		fake.files.delete(LIVE);
		fake.files.delete(outgoing);
		expect(text).toBe(incomingText);
		expect(parsePage(text, PAGE_ID).data.strokes.map((s) => s.id)).toEqual(["a", "remote"]);
	});

	it("an outgoing-only and an incoming-only addition survive as separate revisions", async () => {
		const a = await settledDeviceA();
		externalReplacement(["a", "remote"]);
		await pollBridge(a).tick();
		const { outgoing, incoming } = legs();
		const out = parsePage(fake.files.get(outgoing)!, PAGE_ID).data.strokes.map((s) => s.id);
		const inc = parsePage(fake.files.get(incoming)!, PAGE_ID).data.strokes.map((s) => s.id);
		expect(out).toEqual(["a", "local"]);
		expect(inc).toEqual(["a", "remote"]);
		expect(a.ink.strokes(PATH).map((s) => s.id)).toEqual(["a", "remote"]);
	});
});

describe("THE INTENTIONAL-DELETE CONTROL: the red against a blind union", () => {
	it("a clean empty incoming page adopts as empty without resurrecting outgoing ink", async () => {
		const a = await settledDeviceA();
		const empty = cleanEmptyIncoming();
		fake.externalWrite(LIVE, empty);

		await pollBridge(a).tick();

		expect(a.accepts).toBe(1);
		expect(a.ink.strokes(PATH)).toEqual([]);
		expect(fake.files.get(LIVE)).toBe(empty);
		const { outgoing, incoming } = legs();
		expect(parsePage(fake.files.get(outgoing)!, PAGE_ID).data.strokes.map((s) => s.id)).toEqual([
			"a",
			"local",
		]);
		expect(fake.files.get(incoming)).toBe(empty);
	});

	it("a stroke deleted on the other device stays deleted, and is still recoverable", async () => {
		fake.files.set(LIVE, bytes(["a", "local"]));
		fake.mtimes.set(LIVE, ++fake.clock);
		const a = device(fake);
		await a.ink.ensureLoaded(PATH);
		await drain();
		expect(a.ink.strokes(PATH).map((s) => s.id)).toEqual(["a", "local"]);

		externalReplacement(["a"]);
		await pollBridge(a).tick();

		expect(a.ink.strokes(PATH).map((s) => s.id)).toEqual(["a"]);
		expect(a.ink.strokes(PATH).map((s) => s.id)).not.toContain("local");
		const reopened = parsePage(fake.files.get(LIVE)!, PAGE_ID).data.strokes.map((s) => s.id);
		expect(reopened).toEqual(["a"]);
		const { outgoing } = legs();
		expect(parsePage(fake.files.get(outgoing)!, PAGE_ID).data.strokes.map((s) => s.id)).toEqual([
			"a",
			"local",
		]);
	});
});

describe("FAILURE INJECTION: every failure keeps the ink and moves no baseline", () => {
	async function expectHeld(a: Device, identityBefore: symbol): Promise<void> {
		expect(a.accepts).toBe(0);
		expect(a.ink.strokes(PATH).map((s) => s.id)).toEqual(["a", "local"]);
		expect(a.ink.captureHistoryIdentity(PATH)).toBe(identityBefore);
		expect(await a.store.externallyChanged(PAGE_ID)).toBe(true);
		expect(a.ink.isDamagedLocked(PATH)).toBe(false);
	}

	it("the FIRST preservation write failing keeps everything", async () => {
		const adapter = hooked(fake, { failWrite: (p) => p.endsWith("-outgoing.json") });
		const a = await settledDeviceA(adapter);
		const identity = a.ink.captureHistoryIdentity(PATH);
		externalReplacement(["a", "remote"]);
		const result = await a.ink.adoptExternal(PATH, () => true);
		expect(result.outcome).toBe("held");
		expect(artifacts()).toHaveLength(0);
		await expectHeld(a, identity);
		expect(a.notices).toEqual([]);
	});

	it("the SECOND preservation write failing keeps everything, and keeps the first artifact", async () => {
		const adapter = hooked(fake, { failWrite: (p) => p.endsWith("-incoming.json") });
		const a = await settledDeviceA(adapter);
		const identity = a.ink.captureHistoryIdentity(PATH);
		externalReplacement(["a", "remote"]);
		const result = await a.ink.adoptExternal(PATH, () => true);
		expect(result.outcome).toBe("held");
		const found = artifacts();
		expect(found).toHaveLength(1);
		expect(found[0]).toMatch(PAIR_NAME);
		expect(parsePage(fake.files.get(found[0]!)!, PAGE_ID).data.strokes.map((s) => s.id)).toEqual(
			["a", "local"]
		);
		await expectHeld(a, identity);
	});

	it("the incoming READ failing keeps everything", async () => {
		let armed = false;
		const adapter = hooked(fake, { failRead: (p) => armed && p === LIVE });
		const a = await settledDeviceA(adapter);
		const identity = a.ink.captureHistoryIdentity(PATH);
		externalReplacement(["a", "remote"]);
		armed = true;
		const result = await a.ink.adoptExternal(PATH, () => true);
		expect(result.outcome).toBe("held");
		expect(artifacts()).toHaveLength(0);
		armed = false;
		await expectHeld(a, identity);
	});

	it("an explicit reload of an incoming revision that will not parse still applies the damage lock", async () => {
		const a = await settledDeviceA();
		fake.externalWrite(LIVE, "{ this is not a page");
		const result = await a.ink.adoptExternal(PATH, () => true);
		expect(result).toMatchObject({ outcome: "held", reason: "preservation-unavailable" });
		expect(artifacts()).toHaveLength(0);
		expect(a.accepts).toBe(0);
		await a.ink.reloadExternal(PATH);
		expect(a.ink.strokes(PATH).map((s) => s.id)).toEqual(["a", "local"]);
		expect(a.ink.isDamagedLocked(PATH)).toBe(true);
		expect(await a.ink.adoptExternal(PATH, () => true)).toMatchObject({
			outcome: "held",
			reason: "existing-lock",
		});
	});

	it("the final REVALIDATION finding a newer revision refuses, keeps both artifacts, and stays detectable", async () => {
		let replaced = false;
		const adapter = hooked(fake, {
			afterWrite(p) {
				if (p.endsWith("-incoming.json") && !replaced) {
					replaced = true;
					fake.externalWrite(LIVE, bytes(["a", "newest"]));
				}
			},
		});
		const a = await settledDeviceA(adapter);
		const identity = a.ink.captureHistoryIdentity(PATH);
		externalReplacement(["a", "remote"]);
		const result = await a.ink.adoptExternal(PATH, () => true);
		expect(result.outcome).toBe("held");
		expect(artifacts()).toHaveLength(2);
		const { incoming } = legs();
		expect(parsePage(fake.files.get(incoming)!, PAGE_ID).data.strokes.map((s) => s.id)).toEqual([
			"a",
			"remote",
		]);
		await expectHeld(a, identity);
		const poll = pollBridge(a);
		await poll.tick();
		expect(a.ink.strokes(PATH).map((s) => s.id)).toEqual(["a", "newest"]);
		expect(a.notices.filter((n) => n.includes("could not safely load"))).toHaveLength(0);
	});
});

describe("A LOCAL MUTATION DURING PRESERVATION REJECTS THE PREPARATION", () => {
	async function mutateDuring(hooks: (commit: () => void) => Hooks): Promise<Device> {
		let committed = false;
		let a!: Device;
		const commit = (): void => {
			if (committed) return;
			committed = true;
			a.ink.commit(PATH, stroke("mid"));
		};
		const adapter = hooked(fake, hooks(commit));
		a = await settledDeviceA(adapter);
		externalReplacement(["a", "remote"]);
		const result = await a.ink.adoptExternal(PATH, () => true);
		expect(committed).toBe(true);
		expect(result.outcome).toBe("held");
		expect(a.accepts).toBe(0);
		expect(a.ink.strokes(PATH).map((s) => s.id)).toEqual(["a", "local", "mid"]);
		expect(a.store.hasQueuedWrite(PAGE_ID)).toBe(true);
		return a;
	}

	it("a stroke during the FIRST artifact write", async () => {
		const a = await mutateDuring((commit) => ({
			beforeWrite: (p) => {
				if (p.endsWith("-outgoing.json")) commit();
			},
		}));
		expect(artifacts().length).toBeGreaterThan(0);
	});

	it("a stroke during the SECOND artifact write", async () => {
		await mutateDuring((commit) => ({
			beforeWrite: (p) => {
				if (p.endsWith("-incoming.json")) commit();
			},
		}));
	});

	it("a stroke during the final revalidation read", async () => {
		let written = 0;
		await mutateDuring((commit) => ({
			afterWrite: (p) => {
				if (p.includes(".conflict-external-")) written++;
			},
			beforeRead: (p) => {
				if (p === LIVE && written === 2) commit();
			},
		}));
	});

	it("the ink added during a refused preparation still reaches disk", async () => {
		const a = await mutateDuring((commit) => ({
			beforeWrite: (p) => {
				if (p.endsWith("-outgoing.json")) commit();
			},
		}));
		await drain();
		expect(a.ink.strokes(PATH).map((s) => s.id)).toEqual(["a", "local", "mid"]);
		const live = parsePage(fake.files.get(LIVE)!, PAGE_ID).data.strokes.map((s) => s.id);
		expect(live).toContain("mid");
		const conflicts = [...fake.files.keys()].filter(
			(k) => k.includes(".conflict-") && !k.includes(".conflict-external-")
		);
		expect(conflicts).toHaveLength(1);
		expect(
			parsePage(fake.files.get(conflicts[0]!)!, PAGE_ID).data.strokes.map((s) => s.id)
		).toEqual(["a", "remote"]);
	});

	it("a remove-and-restore leaving IDENTICAL content is still rejected (only the counter sees this)", async () => {
		let once = false;
		const adapter = hooked(fake, {
			beforeWrite: (p) => {
				if (p.endsWith("-incoming.json") && !once) {
					once = true;
					const removed = a.ink.applyRemove(PATH, ["local"]);
					a.ink.applyAdd(
						PATH,
						removed.map((r) => r.stroke),
						removed.map((r) => r.index)
					);
				}
			},
		});
		const a = await settledDeviceA(adapter);
		externalReplacement(["a", "remote"]);
		const result = await a.ink.adoptExternal(PATH, () => true);
		expect(once).toBe(true);
		expect(a.ink.strokes(PATH).map((s) => s.id)).toEqual(["a", "local"]);
		expect(result.outcome).toBe("held");
		expect(a.accepts).toBe(0);
	});

	it("ink edited through a held reference, with no counted operation, is still rejected (only the comparison sees this)", async () => {
		let once = false;
		const adapter = hooked(fake, {
			beforeWrite: (p) => {
				if (p.endsWith("-incoming.json") && !once) {
					once = true;
					const live = a.ink.strokes(PATH) as InkStroke[];
					live[1]!.points[0]!.x = 999;
				}
			},
		});
		const a = await settledDeviceA(adapter);
		externalReplacement(["a", "remote"]);
		const result = await a.ink.adoptExternal(PATH, () => true);
		expect(once).toBe(true);
		expect(result.outcome).toBe("held");
		expect(a.accepts).toBe(0);
		expect(a.ink.strokes(PATH).find((s) => s.id === "local")!.points[0]!.x).toBe(999);
	});

	it("a stroke MOVED in place is caught even though the stroke list is unchanged", async () => {
		let moved = false;
		const adapter = hooked(fake, {
			beforeWrite: (p) => {
				if (p.endsWith("-incoming.json") && !moved) {
					moved = true;
					a.ink.moveStrokes(PATH, ["local"], 25, 25);
				}
			},
		});
		const a = await settledDeviceA(adapter);
		externalReplacement(["a", "remote"]);
		const result = await a.ink.adoptExternal(PATH, () => true);
		expect(moved).toBe(true);
		expect(result.outcome).toBe("held");
		expect(a.accepts).toBe(0);
		const local = a.ink.strokes(PATH).find((s) => s.id === "local")!;
		expect(local.points[0]).toMatchObject({ x: 26, y: 27 });
	});
});

describe("NAMING, COLLISION AND IDEMPOTENCE", () => {
	const realCrypto = globalThis.crypto;

	afterEach(() => {
		Object.defineProperty(globalThis, "crypto", {
			value: realCrypto,
			configurable: true,
			writable: true,
		});
	});

	function tokens(...values: number[]): void {
		let call = 0;
		Object.defineProperty(globalThis, "crypto", {
			value: {
				getRandomValues: (arr: Uint8Array) => {
					arr.fill(values[Math.min(call, values.length - 1)]!);
					call++;
					return arr;
				},
			},
			configurable: true,
			writable: true,
		});
	}

	it("names both legs with a random token, outside isLiveSidecarName", async () => {
		const a = await settledDeviceA();
		externalReplacement(["a", "remote"]);
		await a.ink.adoptExternal(PATH, () => true);
		const { outgoing, incoming } = legs();
		expect(outgoing).toMatch(PAIR_NAME);
		expect(incoming).toMatch(PAIR_NAME);
		const token = /-external-([0-9a-f]{16})-/.exec(outgoing)![1];
		expect(incoming).toContain(token);
		expect(outgoing).toContain(".conflict-");
		expect(incoming).toContain(".conflict-");
	});

	it("a taken name is never overwritten: both are probed and a fresh pair allocated", async () => {
		tokens(0x11, 0x22);
		const a = await settledDeviceA();
		const taken = `.handwriting/p1.conflict-external-${"11".repeat(8)}-outgoing.json`;
		fake.files.set(taken, "an earlier attempt's ink");
		fake.mtimes.set(taken, ++fake.clock);
		externalReplacement(["a", "remote"]);
		const result = await a.ink.adoptExternal(PATH, () => true);
		expect(result.outcome).toBe("adopted");
		expect(fake.files.get(taken)).toBe("an earlier attempt's ink");
		expect(result.outgoingPath).toContain("22".repeat(8));
		expect(result.incomingPath).toContain("22".repeat(8));
	});

	it("a taken INCOMING name is probed too, not just the outgoing one", async () => {
		tokens(0x33, 0x44);
		const a = await settledDeviceA();
		const taken = `.handwriting/p1.conflict-external-${"33".repeat(8)}-incoming.json`;
		fake.files.set(taken, "an earlier attempt's incoming bytes");
		fake.mtimes.set(taken, ++fake.clock);
		externalReplacement(["a", "remote"]);
		const result = await a.ink.adoptExternal(PATH, () => true);
		expect(result.outcome).toBe("adopted");
		expect(fake.files.get(taken)).toBe("an earlier attempt's incoming bytes");
		expect(result.outgoingPath).toContain("44".repeat(8));
		expect(result.incomingPath).toContain("44".repeat(8));
	});

	it("no secure random source REFUSES preservation rather than naming by time", async () => {
		const a = await settledDeviceA();
		externalReplacement(["a", "remote"]);
		Object.defineProperty(globalThis, "crypto", {
			value: undefined,
			configurable: true,
			writable: true,
		});
		const result = await a.ink.adoptExternal(PATH, () => true);
		expect(result.outcome).toBe("held");
		expect(artifacts()).toHaveLength(0);
		expect(a.accepts).toBe(0);
		expect(a.ink.strokes(PATH).map((s) => s.id)).toEqual(["a", "local"]);
	});

	it("an unchanged revision pair reuses its verified evidence instead of copying again", async () => {
		let once = false;
		const adapter = hooked(fake, {
			beforeWrite: (p) => {
				if (p.endsWith("-incoming.json") && !once) {
					once = true;
					a.ink.commit(PATH, stroke("mid"));
				}
			},
		});
		const a = await settledDeviceA(adapter);
		externalReplacement(["a", "remote"]);
		expect((await a.ink.adoptExternal(PATH, () => true)).outcome).toBe("held");
		const afterFirst = artifacts();
		expect(afterFirst).toHaveLength(2);
		a.ink.applyRemove(PATH, ["mid"]);
		const second = await a.ink.adoptExternal(PATH, () => true);
		expect(second.outcome).toBe("adopted");
		expect(artifacts()).toEqual(afterFirst);
		expect(second.outgoingPath).toBe(afterFirst.find((p) => p.endsWith("-outgoing.json")));
	});

	it("concurrent attempts do not double-copy or overwrite", async () => {
		const a = await settledDeviceA();
		externalReplacement(["a", "remote"]);
		const [first, second] = await Promise.all([
			a.ink.adoptExternal(PATH, () => true),
			a.ink.adoptExternal(PATH, () => true),
		]);
		const outcomes = [first.outcome, second.outcome].sort();
		expect(outcomes).toEqual(["adopted", "held"]);
		expect(artifacts()).toHaveLength(2);
		expect(a.accepts).toBe(1);
	});
});

describe("NOTIFICATION TIMING", () => {
	it("says NOTHING on success, and both artifacts still exist and parse", async () => {
		const a = await settledDeviceA();
		externalReplacement(["a", "remote"]);
		await pollBridge(a).tick();
		const { outgoing, incoming } = legs();
		expect(a.notices).toEqual([]);
		expect(parsePage(fake.files.get(outgoing)!, PAGE_ID).damaged).toBeFalsy();
		expect(parsePage(fake.files.get(incoming)!, PAGE_ID).damaged).toBeFalsy();
		expect(a.accepts).toBe(1);
	});

	it("says nothing on a refusal, a stale preparation or a partial attempt", async () => {
		const adapter = hooked(fake, { failWrite: (p) => p.endsWith("-incoming.json") });
		const a = await settledDeviceA(adapter);
		externalReplacement(["a", "remote"]);
		await a.ink.adoptExternal(PATH, () => true);
		expect(a.notices.filter((n) => n.includes("preserved both versions"))).toHaveLength(0);
	});

	it("stays quiet while it is still retrying, then speaks ONCE when it persists", async () => {
		const adapter = hooked(fake, { failWrite: (p) => p.endsWith("-outgoing.json") });
		const a = await settledDeviceA(adapter);
		externalReplacement(["a", "remote"]);

		await a.ink.adoptExternal(PATH, () => true);
		await a.ink.adoptExternal(PATH, () => true);
		await a.ink.adoptExternal(PATH, () => true);
		expect(a.notices).toEqual([]);

		vi.setSystemTime(Date.now() + 8_001);
		await a.ink.adoptExternal(PATH, () => true);
		await a.ink.adoptExternal(PATH, () => true);
		expect(a.notices).toHaveLength(1);
		expect(a.notices[0]).toBe(
			"ink not appearing on this device?\n\nyour ink is safe. still trying to load from your other device..."
		);
	});

	it("a success inside the window resets the patience rather than spending it", async () => {
		const failing = { on: true };
		const adapter = hooked(fake, {
			failWrite: (p) => failing.on && p.endsWith("-outgoing.json"),
		});
		const a = await settledDeviceA(adapter);
		externalReplacement(["a", "remote"]);
		await a.ink.adoptExternal(PATH, () => true);
		expect(a.notices).toEqual([]);

		vi.setSystemTime(Date.now() + 7_000);
		failing.on = false;
		externalReplacement(["a", "remote2"]);
		await a.ink.adoptExternal(PATH, () => true);
		expect(a.notices).toEqual([]);

		failing.on = true;
		externalReplacement(["a", "remote3"]);
		await a.ink.adoptExternal(PATH, () => true);
		vi.setSystemTime(Date.now() + 2_000);
		await a.ink.adoptExternal(PATH, () => true);
		expect(a.notices).toEqual([]);
	});

	it("a run that ends WITHOUT adopting still resets the patience, same as a success (audit 128)", async () => {
		const failing = { on: true };
		let committed = false;
		let a!: Device;
		const adapter = hooked(fake, {
			failWrite: (p) => failing.on && p.endsWith("-outgoing.json"),
			beforeWrite: (p) => {
				if (!committed && !failing.on && p.endsWith("-outgoing.json")) {
					committed = true;
					a.ink.commit(PATH, stroke("mid"));
				}
			},
		});
		a = await settledDeviceA(adapter);
		externalReplacement(["a", "remote"]);
		await a.ink.adoptExternal(PATH, () => true);
		expect(a.notices).toEqual([]);

		vi.setSystemTime(Date.now() + 7_000);
		failing.on = false;
		externalReplacement(["a", "remote2"]);
		const held = await a.ink.adoptExternal(PATH, () => true);
		expect(held.outcome).toBe("held");
		expect(committed).toBe(true);
		expect(a.notices).toEqual([]);

		failing.on = true;
		externalReplacement(["a", "remote3"]);
		await a.ink.adoptExternal(PATH, () => true);
		vi.setSystemTime(Date.now() + 2_000);
		await a.ink.adoptExternal(PATH, () => true);
		expect(a.notices).toEqual([]);
	});

	it("a failure run that ends in silence (unchanged polls) restarts the patience (audit 128)", async () => {
		const adapter = hooked(fake, { failWrite: (p) => p.endsWith("-outgoing.json") });
		const a = await settledDeviceA(adapter);
		externalReplacement(["a", "remote"]);
		await a.ink.adoptExternal(PATH, () => true);
		expect(a.notices).toEqual([]);

		vi.setSystemTime(Date.now() + 60_000);
		externalReplacement(["a", "remote2"]);
		await a.ink.adoptExternal(PATH, () => true);
		expect(a.notices).toEqual([]);

		vi.setSystemTime(Date.now() + 8_001);
		await a.ink.adoptExternal(PATH, () => true);
		expect(a.notices).toHaveLength(1);
	});

	it("a stale preparation resets the patience too", async () => {
		const failing = { on: true };
		let bump = false;
		const adapter = hooked(fake, {
			failWrite: (p) => failing.on && p.endsWith("-outgoing.json"),
			afterWrite: (p) => {
				if (bump && p.endsWith("-outgoing.json")) {
					bump = false;
					externalReplacement(["a", "newer"]);
				}
			},
		});
		const a = await settledDeviceA(adapter);
		externalReplacement(["a", "remote"]);
		await a.ink.adoptExternal(PATH, () => true);
		expect(a.notices).toEqual([]);

		vi.setSystemTime(Date.now() + 7_000);
		failing.on = false;
		bump = true;
		externalReplacement(["a", "remote2"]);
		const held = await a.ink.adoptExternal(PATH, () => true);
		expect(held.outcome).toBe("held");
		expect(bump).toBe(false);

		failing.on = true;
		externalReplacement(["a", "remote3"]);
		await a.ink.adoptExternal(PATH, () => true);
		vi.setSystemTime(Date.now() + 2_000);
		await a.ink.adoptExternal(PATH, () => true);
		expect(a.notices).toEqual([]);
	});
});

describe("MISSING CAPABILITY: external replacement never falls back to unpreserved reload", () => {
	it("holds the outgoing revision and leaves the incoming generation retryable", async () => {
		fake.files.set(LIVE, bytes(["a"]));
		fake.mtimes.set(LIVE, ++fake.clock);
		const a = device(fake, false);
		await a.ink.ensureLoaded(PATH);
		a.ink.commit(PATH, stroke("local"));
		await drain();
		expect(a.ink.strokes(PATH).map((s) => s.id)).toEqual(["a", "local"]);

		externalReplacement(["a", "remote"]);
		expect(await a.ink.adoptExternal(PATH, () => true)).toMatchObject({
			outcome: "held",
			reason: "missing-capability",
		});
		const poll = pollBridge(a);
		await poll.tick();

		expect(a.ink.strokes(PATH).map((s) => s.id)).toEqual(["a", "local"]);
		expect(artifacts()).toHaveLength(0);
		expect(await a.store.externallyChanged(PAGE_ID)).toBe(true);
	});

	it("and with the route enabled, the same sequence keeps it", async () => {
		const a = await settledDeviceA();
		externalReplacement(["a", "remote"]);
		await pollBridge(a).tick();
		const { outgoing } = legs();
		expect(fake.files.get(outgoing)).toContain('"id":"local"');
		expect(parsePage(fake.files.get(outgoing)!, PAGE_ID).data.strokes.map((s) => s.id)).toEqual([
			"a",
			"local",
		]);
	});
});

function preciseStroke(id: string): InkStroke {
	return {
		id,
		tool: "pen",
		color: "#4b7bec",
		width: 2.23456,
		points: [
			{ x: 1.234567, y: 2.345678, pressure: 0.123456, t: 9.876 },
			{ x: 11.987654, y: 6.543211, pressure: 0.987654, t: 21.499 },
		],
		bbox: { x: 1.234567, y: 2.345678, width: 10.753087, height: 4.197533 },
		createdAt: 0,
	};
}

function reopenExact(text: string): PageData {
	const parsed = parsePage(text, PAGE_ID).data;
	const exact = parsed.unknownTop?.[EXACT_KEY] as PageData | undefined;
	return exact ?? parsed;
}

async function settledPreciseA(adapter: PageAdapterLike = fake): Promise<Device> {
	fake.files.set(LIVE, bytes(["a"]));
	fake.mtimes.set(LIVE, ++fake.clock);
	const a = device(adapter);
	await a.ink.ensureLoaded(PATH);
	a.ink.commit(PATH, preciseStroke("local"));
	await drain();
	expect(a.store.hasQueuedWrite(PAGE_ID)).toBe(false);
	return a;
}

describe("LOSSLESS CAPTURE: the artifact must return what was captured", () => {
	it("the outgoing artifact reopens with EVERY captured value, not the rounded ones", async () => {
		const a = await settledPreciseA();
		const captured = a.ink.strokes(PATH).find((s) => s.id === "local")!;
		expect(captured.points[0]!.x).toBe(1.234567);

		externalReplacement(["a", "remote"]);
		await pollBridge(a).tick();
		const { outgoing } = legs();

		const recovered = reopenExact(fake.files.get(outgoing)!);
		const local = recovered.strokes.find((s) => s.id === "local")!;
		expect(local.points[0]!.x).toBe(1.234567);
		expect(local.points[0]!.y).toBe(2.345678);
		expect(local.points[0]!.pressure).toBe(0.123456);
		expect(local.points[0]!.t).toBe(9.876);
		expect(local.points[1]!.x).toBe(11.987654);
		expect(local.points[1]!.t).toBe(21.499);
		expect(local.width).toBe(2.23456);
	});

	it("a held-reference mutation BELOW persisted rounding is still rejected", async () => {
		let once = false;
		const adapter = hooked(fake, {
			beforeWrite: (p) => {
				if (p.endsWith("-incoming.json") && !once) {
					once = true;
					const live = a.ink.strokes(PATH) as InkStroke[];
					live.find((s) => s.id === "local")!.points[0]!.x += 0.0004;
				}
			},
		});
		const a = await settledPreciseA(adapter);
		externalReplacement(["a", "remote"]);
		const result = await a.ink.adoptExternal(PATH, () => true);
		expect(once).toBe(true);
		expect(result.outcome).toBe("held");
		expect(a.accepts).toBe(0);
		expect(a.ink.strokes(PATH).find((s) => s.id === "local")!.points[0]!.x).toBe(1.234967);
	});

	it("an ordinary settled save rounds identically, so the artifact never lost persistable ink", async () => {
		const a = await settledPreciseA();
		const live = parsePage(fake.files.get(LIVE)!, PAGE_ID).data;
		const saved = live.strokes.find((s) => s.id === "local")!;
		expect(saved.points[0]!.x).toBe(1.23);
		expect(saved.points[0]!.pressure).toBe(0.123);
		expect(saved.points[0]!.t).toBe(10);
		expect(saved.width).toBe(2.235);
		expect(a.ink.strokes(PATH).find((s) => s.id === "local")!.points[0]!.x).toBe(1.234567);
	});

	it("ordinary live-sidecar normalization is UNTOUCHED: the exact block is recovery-only", async () => {
		const a = await settledPreciseA();
		expect(fake.files.get(LIVE)).not.toContain(EXACT_KEY);

		const incoming = externalReplacement(["a", "remote"]);
		await pollBridge(a).tick();

		expect(fake.files.get(LIVE)).toBe(incoming);
		expect(fake.files.get(LIVE)).not.toContain(EXACT_KEY);
		const { incoming: incomingLeg, outgoing } = legs();
		expect(fake.files.get(incomingLeg)).toBe(incoming);
		expect(fake.files.get(incomingLeg)).not.toContain(EXACT_KEY);
		expect(fake.files.get(outgoing)).toContain(EXACT_KEY);
	});
});

describe("TWO REAL STORES: the incoming revision is composed by another device's own store", () => {
	it("adopts a revision a second PageStore wrote, and preserves this device's", async () => {
		const bFake = new FakeAdapter();
		bFake.files.set(LIVE, bytes(["a"]));
		bFake.mtimes.set(LIVE, ++bFake.clock);
		const b = device(bFake);
		await b.ink.ensureLoaded(PATH);
		b.ink.commit(PATH, stroke("remote"));
		await drain();
		const composedByB = bFake.files.get(LIVE)!;
		expect(parsePage(composedByB, PAGE_ID).data.strokes.map((s) => s.id)).toEqual([
			"a",
			"remote",
		]);

		const a = await settledDeviceA();
		fake.externalWrite(LIVE, composedByB);
		await pollBridge(a).tick();

		expect(a.ink.strokes(PATH).map((s) => s.id)).toEqual(["a", "remote"]);
		expect(fake.files.get(LIVE)).toBe(composedByB);
		const { outgoing, incoming } = legs();
		expect(parsePage(fake.files.get(outgoing)!, PAGE_ID).data.strokes.map((s) => s.id)).toEqual([
			"a",
			"local",
		]);
		expect(fake.files.get(incoming)).toBe(composedByB);
	});
});

describe("CLEAR PAGE ACROSS TWO REAL REPLICAS", () => {
	function seed(base: FakeAdapter, text: string): void {
		base.files.set(LIVE, text);
		base.mtimes.set(LIVE, ++base.clock);
	}

	async function open(base: FakeAdapter, adapter: PageAdapterLike = base): Promise<Device> {
		const d = device(adapter);
		await d.ink.ensureLoaded(PATH);
		return d;
	}

	async function clearWithStore(base: FakeAdapter, adapter: PageAdapterLike = base): Promise<{
		device: Device;
		bytes: string;
	}> {
		const d = await open(base, adapter);
		const ids = d.ink.strokes(PATH).map((s) => s.id);
		expect(ids.length, "the producer starts with real ink to remove").toBeGreaterThan(0);
		d.ink.applyRemove(PATH, ids);
		await d.store.flush();
		const text = base.files.get(LIVE);
		if (text === undefined) throw new Error("the producer did not publish a live sidecar");
		return { device: d, bytes: text };
	}

	it("holds through the missing interval, then adopts B's real empty file once, with both revisions recoverable", async () => {
		const common = bytes(["a", "shared"]);
		seed(fake, common);
		const a = await open(fake);
		const poll = pollBridge(a);

		const bFake = new FakeAdapter();
		seed(bFake, common);
		const produced = await clearWithStore(bFake);
		const producedPage = parsePage(produced.bytes, PAGE_ID).data;
		expect(producedPage.strokes).toEqual([]);
		expect(producedPage.textBoxes).toEqual(page([]).textBoxes);
		expect(producedPage.images).toEqual(page([]).images);
		expect(producedPage.unknownTop).toEqual(page([]).unknownTop);
		expect(producedPage.unknownByObject.tb1).toEqual({ futureBoxField: 11 });
		expect(producedPage.unknownByObject.im1).toEqual({ futureImageField: "keep me" });

		fake.files.delete(LIVE);
		fake.mtimes.delete(LIVE);
		await poll.tick();
		expect(a.ink.strokes(PATH).map((s) => s.id)).toEqual(["a", "shared"]);
		expect(a.accepts).toBe(0);
		expect(artifacts()).toEqual([]);

		fake.externalWrite(LIVE, produced.bytes);
		await poll.tick();

		expect(a.accepts).toBe(1);
		expect(a.ink.strokes(PATH)).toEqual([]);
		expect(fake.files.get(LIVE)).toBe(produced.bytes);
		const firstPair = artifacts();
		expect(firstPair).toHaveLength(2);
		const { outgoing, incoming } = legs();
		const outgoingPage = reopenExact(fake.files.get(outgoing)!);
		expect(outgoingPage.strokes.map((s) => s.id)).toEqual(["a", "shared"]);
		expect(outgoingPage.textBoxes).toEqual(page([]).textBoxes);
		expect(outgoingPage.images).toEqual(page([]).images);
		expect(outgoingPage.unknownTop.futureTopField).toEqual(page([]).unknownTop.futureTopField);
		expect(fake.files.get(incoming)).toBe(produced.bytes);

		fake.externalWrite(LIVE, produced.bytes);
		await poll.tick();
		expect(a.accepts).toBe(1);
		expect(artifacts()).toEqual(firstPair);

		a.ink.handleDelete(PATH);
		const reopened = await open(fake);
		expect(reopened.ink.strokes(PATH)).toEqual([]);
		expect(artifacts()).toEqual(firstPair);
	});

	it("an interrupted producer publication remains queued and a real retry emits the final empty JSON", async () => {
		const common = bytes(["a", "shared"]);
		const bFake = new FakeAdapter();
		seed(bFake, common);
		let failFirstTmp = true;
		const adapter = hooked(bFake, {
			failWrite: (path) => {
				if (!failFirstTmp || !path.endsWith(".tmp")) return false;
				failFirstTmp = false;
				return true;
			},
		});
		const b = await open(bFake, adapter);
		vi.spyOn(console, "error").mockImplementation(() => {});
		b.ink.applyRemove(PATH, ["a", "shared"]);

		await b.store.flush();
		expect(failFirstTmp).toBe(false);
		expect(b.store.hasQueuedWrite(PAGE_ID)).toBe(true);
		expect(parsePage(bFake.files.get(LIVE)!, PAGE_ID).data.strokes.map((s) => s.id)).toEqual([
			"a",
			"shared",
		]);

		await b.store.flush();
		expect(b.store.hasQueuedWrite(PAGE_ID)).toBe(false);
		const published = parsePage(bFake.files.get(LIVE)!, PAGE_ID).data;
		expect(published.strokes).toEqual([]);
		expect(published.textBoxes).toEqual(page([]).textBoxes);
		expect(published.images).toEqual(page([]).images);
		expect(published.unknownTop).toEqual(page([]).unknownTop);
	});

	it("a receiver that cannot complete the artifact pair holds A's ink and retries the same empty generation", async () => {
		const common = bytes(["a", "shared"]);
		const bFake = new FakeAdapter();
		seed(bFake, common);
		const produced = await clearWithStore(bFake);

		seed(fake, common);
		let refuseOutgoing = true;
		const adapter = hooked(fake, {
			failWrite: (path) => refuseOutgoing && path.endsWith("-outgoing.json"),
		});
		const a = await open(fake, adapter);
		vi.spyOn(console, "error").mockImplementation(() => {});
		fake.externalWrite(LIVE, produced.bytes);
		const poll = pollBridge(a);

		await poll.tick();
		expect(a.accepts).toBe(0);
		expect(a.ink.strokes(PATH).map((s) => s.id)).toEqual(["a", "shared"]);
		expect(artifacts()).toEqual([]);
		expect(await a.store.externallyChanged(PAGE_ID)).toBe(true);

		refuseOutgoing = false;
		await poll.tick();
		expect(a.accepts).toBe(1);
		expect(a.ink.strokes(PATH)).toEqual([]);
		expect(artifacts()).toHaveLength(2);
		expect(legs().incoming).toBeDefined();
		expect(fake.files.get(legs().incoming)).toBe(produced.bytes);
	});
});

describe("THE LIVE SIDECAR IS NEVER REWRITTEN BY CONTAINMENT", () => {
	it("byte-identical through a full adopt, and its stamp becomes the baseline", async () => {
		const a = await settledDeviceA();
		const incoming = externalReplacement(["a", "remote"]);
		await pollBridge(a).tick();
		expect(fake.files.get(LIVE)).toBe(incoming);
		expect(await a.store.externallyChanged(PAGE_ID)).toBe(false);
		expect(contentStamp(fake.files.get(LIVE)!)).toBe(contentStamp(incoming));
		expect(fake.log.filter((l) => l === `write ${LIVE}`)).toHaveLength(0);
	});
});

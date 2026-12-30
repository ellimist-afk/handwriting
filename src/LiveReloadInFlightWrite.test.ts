import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("obsidian", () => ({
	normalizePath: (p: string) => p.replace(/\\/g, "/").replace(/\/+/g, "/"),
	Notice: class {},
}));

import { installLiveReloadPoll } from "./testUtils/LiveReloadTestHarness";
import { PageStore, contentStamp, type PreparedExternalAdoption } from "./persistence/PageStore";
import { FakeAdapter, gate } from "./persistence/FakeAdapter";
import { InlineInkStore } from "./inline/InlineInkStore";
import { PageData, emptyPage, serializePage } from "./model/PageData";
import { InkStroke } from "./ink/Stroke";

const DEBOUNCE_MS = 700;
const PATH = "note.md";
const PAGE_ID = "p1";

function stroke(id: string): InkStroke {
	return {
		id,
		tool: "pen",
		color: "#4b7bec",
		width: 2.2,
		points: [
			{ x: 0, y: 0, pressure: 0.5, t: 0 },
			{ x: 10, y: 0, pressure: 0.5, t: 8 },
		],
		bbox: { x: 0, y: 0, width: 10, height: 0 },
		createdAt: 0,
	} as InkStroke;
}

function pageWith(...ids: string[]): PageData {
	const p = emptyPage(PAGE_ID);
	p.surface = "inline";
	p.strokes = ids.map(stroke);
	return p;
}

let fake: FakeAdapter;
let store: PageStore;
let inlineInk: InlineInkStore;
let fireTick!: () => void;
let pending: Promise<void> = Promise.resolve();
let pollErrors: unknown[][] = [];
let conflicts: Array<[string, string]> = [];
let conflictAtCallback: Array<{ copyExact: boolean; liveExists: boolean }> = [];
let writeErrors: unknown[][] = [];
let livePath!: string;

function otherDeviceWrites(...ids: string[]): void {
	fake.externalWrite(livePath, serializePage(pageWith(...ids)));
}

let externalExact = "";

function otherDeviceWritesDistinctive(): void {
	externalExact =
		'{\n  "version": 1,\n    "pageId": "' +
		PAGE_ID +
		'",\n\t"surface":   "inline",\n  "futureField": { "writtenBy": "other-device", "nested": { "keep": [1, 2, 3], "why": "unknown to this version" } },\n  "strokes": [\n    {\n      "id": "s3",\n      "tool": "pen",\n      "color":  "#e84118",\n      "width": 3.7,\n      "points": [ { "x": 41.5, "y": 17.25, "pressure": 0.8125, "t": 3 }, { "x": 63.75, "y": 29.5, "pressure": 0.4375, "t": 91 } ],\n      "createdAt": 1234567,\n      "deviceNote": { "pen": "other", "tiltUnknown": true }\n    }\n  ]\n}\n';
	fake.externalWrite(livePath, externalExact);
}

function contentWithoutBBox(strokes: readonly InkStroke[]): string {
	return JSON.stringify(
		strokes.map((s) => ({
			id: s.id,
			tool: s.tool,
			color: s.color,
			width: s.width,
			createdAt: s.createdAt,
			points: s.points.map((p) => ({ x: p.x, y: p.y, pressure: p.pressure, t: p.t })),
		}))
	);
}

function idsInSession(): string[] {
	return inlineInk.strokes(PATH).map((s) => s.id);
}

function conflictCopies(): string[] {
	return [...fake.files.keys()].filter(
		(k) => k !== livePath && k.includes(PAGE_ID) && !k.endsWith(".tmp")
	);
}

beforeEach(async () => {
	vi.useFakeTimers();
	(globalThis as { window?: unknown }).window = globalThis;
	fake = new FakeAdapter();
	pollErrors = [];
	conflicts = [];
	conflictAtCallback = [];
	externalExact = "";
	writeErrors = [];
	store = new PageStore({ vault: { adapter: fake } } as never, ".handwriting", () => 5_000_000);
	store.onConflict = (pageId, keptAs) => {
		conflicts.push([pageId, keptAs]);
		conflictAtCallback.push({
			copyExact: fake.files.get(keptAs) === externalExact,
			liveExists: fake.files.has(livePath),
		});
	};
	store.onWriteError = (...args: unknown[]) => writeErrors.push(args);
	inlineInk = new InlineInkStore();
	inlineInk.attachHost({
		readPageId: (path: string) => (path === PATH ? PAGE_ID : null),
		claimId: async (_path: string, proposedId: string) => ({ pageId: proposedId }),
		loadSidecar: (pageId: string) => store.load(pageId),
		scheduleSidecar: (pageId: string, page: PageData) => store.schedule(pageId, page),
		scheduleSidecarNow: (pageId: string, page: PageData) => store.saveNow(pageId, page),
		prepareExternalAdoption: (pageId: string, outgoing: PageData) =>
			store.prepareExternalAdoption(pageId, outgoing),
		acceptExternalAdoption: (prepared: PreparedExternalAdoption) =>
			store.acceptExternalAdoption(prepared),
		notify: () => {},
	} as never);

	const host = {
		store,
		pdfInk: new Map(),
		pdfIds: new Map(),
		pollStats: { ticks: 0, hidden: 0, spaced: 0, checks: 0 },
		registerInterval(handle: number) {
			return handle;
		},
	};
	installLiveReloadPoll.call(
		host,
		{
			setInterval(fn: () => void) {
				fireTick = fn;
				return 1;
			},
		},
		{ hidden: false },
		(promise: Promise<void>) => {
			pending = promise.catch((e: unknown) => {
				pollErrors.push([e]);
			});
		},
		() => [PATH],
		inlineInk,
		() => {},
		() => {},
		() => null,
		async () => false,
		{ error: (...args: unknown[]) => pollErrors.push(args) },
		() => () => true,
	);

	store.schedule(PAGE_ID, pageWith("s1"));
	await vi.runAllTimersAsync();
	livePath = [...fake.files.keys()].find(
		(k) => k.includes(PAGE_ID) && !k.endsWith(".tmp")
	)!;
	expect(livePath).toBeTruthy();
	await inlineInk.ensureLoaded(PATH);
	expect(idsInSession()).toEqual(["s1"]);
});

async function tick(): Promise<void> {
	fireTick();
	await pending;
	await vi.advanceTimersByTimeAsync(0);
}

type Stage = "queued" | "in flight";

async function drawAndHoldWrite(stage: Stage): Promise<() => void> {
	inlineInk.commit(PATH, stroke("s2"));
	expect(idsInSession()).toEqual(["s1", "s2"]);
	expect(store.hasQueuedWrite(PAGE_ID)).toBe(true);
	if (stage === "queued") return () => {};

	const g = gate();
	fake.writeGate = g.promise;
	await vi.advanceTimersByTimeAsync(DEBOUNCE_MS + 1);
	expect(fake.writeAttempts).toBeGreaterThan(1);
	return () => {
		fake.writeGate = null;
		g.release();
	};
}

describe("in-flight write + external sidecar + the real poll", () => {
	it.each<Stage>(["queued", "in flight"])(
		"%s: the write is visible to hasQueuedWrite and to busy",
		async (stage) => {
			const release = await drawAndHoldWrite(stage);
			expect(store.hasQueuedWrite(PAGE_ID)).toBe(true);
			expect(store.busy).toBe(true);
			release();
			await vi.runAllTimersAsync();
			expect(store.hasQueuedWrite(PAGE_ID)).toBe(false);
			expect(store.busy).toBe(false);
		}
	);

	it.each<Stage>(["queued", "in flight"])(
		"%s: the poll refuses, our stroke survives, and the external revision is preserved",
		async (stage) => {
			const release = await drawAndHoldWrite(stage);
			const localBefore = contentWithoutBBox(inlineInk.strokes(PATH));
			otherDeviceWritesDistinctive();

			await tick();

			expect(pollErrors).toEqual([]);
			expect(idsInSession()).toEqual(["s1", "s2"]);

			release();
			await vi.runAllTimersAsync();

			const live = fake.files.get(livePath) ?? "";
			expect(live).toContain('"s2"');

			const copies = conflictCopies();
			expect(copies).toHaveLength(1);
			expect(fake.files.get(copies[0]!)).toBe(externalExact);
			expect(contentStamp(fake.files.get(copies[0]!) ?? "")).toBe(contentStamp(externalExact));

			expect(conflicts).toEqual([[PAGE_ID, copies[0]!]]);
			expect(conflictAtCallback).toEqual([{ copyExact: true, liveExists: true }]);
			expect(writeErrors).toEqual([]);
			expect(pollErrors).toEqual([]);

			expect(contentWithoutBBox(inlineInk.strokes(PATH))).toBe(localBefore);

			const reopened = new PageStore(
				{ vault: { adapter: fake } } as never,
				".handwriting",
				() => 5_000_000
			);
			const back = await reopened.load(PAGE_ID);
			expect(back?.damaged ?? false).toBe(false);
			expect(contentWithoutBBox(back?.data.strokes ?? [])).toBe(localBefore);

			expect(inlineInk.applyRemove(PATH, ["s2"]).map((r) => r.stroke.id)).toEqual(["s2"]);
		}
	);

	it.each<Stage>(["queued", "in flight"])(
		"%s CALIBRATION: the same run adopts the copy once the write has landed",
		async (stage) => {
			const release = await drawAndHoldWrite(stage);
			release();
			await vi.runAllTimersAsync();
			expect(store.hasQueuedWrite(PAGE_ID)).toBe(false);

			otherDeviceWrites("s1", "s2", "s3");
			await tick();

			expect(pollErrors).toEqual([]);
			expect(idsInSession()).toContain("s3");
			expect(idsInSession()).toContain("s2");
		}
	);
});

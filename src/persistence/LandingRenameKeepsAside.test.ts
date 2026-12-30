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
const TMP = ".handwriting/p1+save-local.json.tmp";
const KEPT = `${HOME}/${ID}.conflict-`;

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

function bytes(ids: string[]): string {
	const p = emptyPage(ID);
	p.surface = "inline";
	p.strokes = ids.map(stroke);
	return serializePage(p);
}

class FaultAdapter extends FakeAdapter {
	mode: "none" | "vanish" | "busy" = "none";
	fired = false;
	override async read(path: string): Promise<string> {
		if (this.mode === "vanish" && !this.fired && path.startsWith(KEPT)) {
			this.fired = true;
			this.files.delete(TMP);
			this.mtimes.delete(TMP);
		}
		return super.read(path);
	}
	override async rename(from: string, to: string): Promise<void> {
		if (this.mode === "busy" && !this.fired && from === TMP && to === LIVE) {
			this.fired = true;
			throw Object.assign(new Error(`EBUSY rename ${from} -> ${to}`), { code: "EBUSY" });
		}
		return super.rename(from, to);
	}
}

let fake: FaultAdapter;

function device(): { store: PageStore; ink: InlineInkStore } {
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
	return { store, ink };
}

async function ticks(): Promise<void> {
	for (let i = 0; i < 80; i++) await vi.advanceTimersByTimeAsync(0);
}

async function drain(): Promise<void> {
	await vi.advanceTimersByTimeAsync(DEBOUNCE_MS + 50);
	await ticks();
}

function inkOf(text: string | undefined | null): string[] | null {
	if (text === undefined || text === null) return null;
	const r = parsePage(text, ID);
	return r.damaged || r.recovered ? null : r.data.strokes.map((s) => s.id);
}

async function coldReopen(): Promise<{ loaded: string[] | null; files: Map<string, string> }> {
	const disk = new FakeAdapter();
	disk.files = new Map(fake.files);
	disk.mtimes = new Map(fake.mtimes);
	disk.dirs = new Set(fake.dirs);
	disk.clock = fake.clock;
	const store = new PageStore({ vault: { adapter: disk } } as never, HOME, () => 5_000_000);
	const loading = store.load(ID);
	await drain();
	const r = await loading;
	return { loaded: r === null || r.damaged === true ? null : r.data.strokes.map((s) => s.id), files: disk.files };
}

async function whereAfterReopen(id: string): Promise<{ where: string | null; disk: string[] }> {
	const disk = [...fake.files.keys()].sort();
	const { loaded, files } = await coldReopen();
	if (loaded?.includes(id)) return { where: "loaded", disk };
	for (const [p, text] of files) {
		if (p === LIVE) continue;
		if (inkOf(text)?.includes(id)) return { where: `copy ${p}`, disk };
	}
	return { where: null, disk };
}

type End = "kill" | "retry" | "hide" | "quit";

async function road(mode: "vanish" | "busy", end: End): Promise<void> {
	fake = new FaultAdapter();
	fake.dirs.add(HOME);
	fake.files.set(LIVE, bytes(["s1"]));
	fake.mtimes.set(LIVE, ++fake.clock);
	const d = device();
	await d.ink.ensureLoaded(PATH);
	await drain();
	expect(inkOf(fake.files.get(LIVE)), "precondition: s1 saved").toEqual(["s1"]);
	fake.mode = mode;
	d.ink.applyAdd(PATH, [stroke("s2")]);
	await drain();
	expect(fake.fired, "precondition: the fault fired inside the save").toBe(true);
	if (end === "retry") {
		await vi.advanceTimersByTimeAsync(3000);
		await ticks();
	}
	if (end === "hide") {
		d.store.flushDispatch();
		await ticks();
	}
	if (end === "quit") {
		const done = d.store.flush();
		await ticks();
		await done;
	}
}

describe("a landing rename that fails after the saved file was moved aside", () => {
	beforeEach(() => {
		vi.useFakeTimers();
		(globalThis as { window?: unknown }).window = globalThis;
		vi.spyOn(console, "error").mockImplementation(() => {});
	});
	afterEach(() => {
		vi.useRealTimers();
		delete (globalThis as { window?: unknown }).window;
		vi.restoreAllMocks();
	});

	it("the tmp vanishes in the read of the aside, the process dies before the retry: saved s1 is in some file after a cold reopen", async () => {
		await road("vanish", "kill");
		const r = await whereAfterReopen("s1");
		expect(r.where, `saved s1 must survive; disk at kill ${JSON.stringify(r.disk)}`).not.toBeNull();
	});

	it("control: the landing rename throws EBUSY with the tmp in place, the process dies before the retry: s1 and s2 load", async () => {
		await road("busy", "kill");
		expect((await whereAfterReopen("s1")).where).not.toBeNull();
		expect((await whereAfterReopen("s2")).where).not.toBeNull();
	});

	it("the tmp vanishes, the retry runs: s1 and s2 land on the live file, and the moved-aside copy goes", async () => {
		await road("vanish", "retry");
		expect(inkOf(fake.files.get(LIVE))).toEqual(["s1", "s2"]);
		expect([...fake.files.keys()].filter((p) => p.startsWith(KEPT)), "the moved-aside copy, judged by the save that landed").toEqual([]);
	});

	it("the tmp vanishes, then a phone hide and freeze: s1 is in some file after a cold reopen", async () => {
		await road("vanish", "hide");
		expect((await whereAfterReopen("s1")).where).not.toBeNull();
	});

	it("the tmp vanishes, then a desktop quit flush: s1 and s2 on the live file", async () => {
		await road("vanish", "quit");
		expect(inkOf(fake.files.get(LIVE))).toEqual(["s1", "s2"]);
	});
});

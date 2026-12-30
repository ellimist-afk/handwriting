import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const notices = vi.hoisted(() => ({ list: [] as string[] }));
vi.mock("obsidian", async (importOriginal) => {
	const actual = (await importOriginal()) as Record<string, unknown>;
	return {
		...actual,
		normalizePath: (p: string) => p.replace(/\\/g, "/").replace(/\/+/g, "/"),
		Notice: class {
			constructor(message: string) {
				notices.list.push(message);
			}
			hide(): void {
			}
		},
	};
});

import HandwritingPlugin from "../main";
import { inlineInk } from "../inline/InkOverlay";
import { PageStore } from "../persistence/PageStore";
import { FakeAdapter } from "../persistence/FakeAdapter";
import { PageData, emptyPage, parsePage, serializePage } from "../model/PageData";
import type { InkStroke } from "../ink/Stroke";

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

function inlineBytes(id: string, ids: string[]): string {
	const p = emptyPage(id);
	p.surface = "inline";
	p.strokes = ids.map(stroke);
	return serializePage(p);
}

function note(id: string): string {
	return `---\nhandwriting-page-id: ${id}\n---\nbody text\n`;
}

class GatedAdapter extends FakeAdapter {
	gatePath: string | null = null;
	private gate: Promise<void> | null = null;
	release: () => void = () => {};
	armGate(path: string): void {
		this.gatePath = path;
		this.gate = new Promise<void>((r) => (this.release = r));
	}
	override async read(path: string): Promise<string> {
		if (this.gate && path === this.gatePath) {
			const g = this.gate;
			this.gate = null;
			await g;
		}
		return super.read(path);
	}
}

interface Rig {
	fake: GatedAdapter;
	store: PageStore;
	notes: Map<string, string>;
	indexed: Map<string, string | null>;
	resolve: (copyPath: string, id: string, ownerPath: string) => Promise<void>;
	sidecarIds: (id: string) => string[] | null;
}

function rig(): Rig {
	const fake = new GatedAdapter();
	const store = new PageStore({ vault: { adapter: fake } } as never, ".handwriting", () => 5_000_000);
	const notes = new Map<string, string>();
	const indexed = new Map<string, string | null>();
	inlineInk.attachHost({
		readPageId: (p: string) => indexed.get(p) ?? null,
		claimId: async (_p: string, proposed: string) => ({ pageId: proposed }),
		loadSidecar: (id: string) => store.load(id),
		scheduleSidecar: (id: string, p: PageData) => store.schedule(id, p),
		scheduleSidecarNow: (id: string, p: PageData) => store.saveNow(id, p),
		prepareExternalAdoption: (id: string, outgoing: PageData) =>
			store.prepareExternalAdoption(id, outgoing),
		acceptExternalAdoption: (prepared: never) => store.acceptExternalAdoption(prepared),
		notify: () => {},
	} as never);
	const file = (path: string) => ({ path, basename: path.replace(/\.md$/, "") });
	const self = Object.assign(Object.create(HandwritingPlugin.prototype) as object, {
		resolvingDuplicates: new Set<string>(),
		store,
		app: {
			vault: {
				getFileByPath: (p: string) => (notes.has(p) ? file(p) : null),
				process: async (f: { path: string }, fn: (data: string) => string) => {
					const next = fn(notes.get(f.path)!);
					notes.set(f.path, next);
					const m = /handwriting-page-id:\s*(\S+)/.exec(next);
					indexed.set(f.path, m ? m[1]! : null);
					return next;
				},
			},
		},
		pageIds: { register: () => ({ kind: "registered" }), snapshot: () => ({}), owner: () => undefined },
		settings: { cameras: {}, pageOwners: {} },
		settingsDirty: false,
		settingsTimer: null,
		flushSettings: async () => {},
	});
	const resolve = (copyPath: string, id: string, ownerPath: string): Promise<void> =>
		(
			HandwritingPlugin.prototype as unknown as {
				resolveDuplicate: (c: string, i: string, o: string) => Promise<void>;
			}
		).resolveDuplicate.call(self, copyPath, id, ownerPath);
	const sidecarIds = (id: string): string[] | null => {
		const text = fake.files.get(`.handwriting/${id}.json`);
		if (text === undefined) return null;
		return parsePage(text, id).data.strokes.map((s) => s.id);
	};
	return { fake, store, notes, indexed, resolve, sidecarIds };
}

async function drain(): Promise<void> {
	for (let i = 0; i < 6; i++) await vi.advanceTimersByTimeAsync(1000);
	for (let i = 0; i < 40; i++) await vi.advanceTimersByTimeAsync(0);
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.stubGlobal("window", globalThis);
	notices.list.length = 0;
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

describe("InlineStore-1: duplicate repair must not write an empty page over saved ink", () => {
	it("copy never loaded (census markDuplicateLocked record): the clone keeps the ink", async () => {
		const r = rig();
		const SHARED = "shared-a";
		r.fake.files.set(`.handwriting/${SHARED}.json`, inlineBytes(SHARED, ["orig-1", "orig-2"]));
		r.fake.mtimes.set(`.handwriting/${SHARED}.json`, 42);
		r.notes.set("orig-a.md", note(SHARED));
		r.notes.set("copy-a.md", note(SHARED));
		r.indexed.set("orig-a.md", SHARED);
		r.indexed.set("copy-a.md", SHARED);

		inlineInk.markDuplicateLocked("orig-a.md", "copy-a.md");
		inlineInk.markDuplicateLocked("copy-a.md", "orig-a.md");
		expect(inlineInk.isDuplicateLocked("copy-a.md")).toBe(true);
		expect(inlineInk.isLoaded("copy-a.md")).toBe(false);
		expect(inlineInk.pageIdOf("copy-a.md")).toBeNull();

		await r.resolve("copy-a.md", SHARED, "orig-a.md");
		const newId = r.indexed.get("copy-a.md")!;
		expect(newId).not.toBe(SHARED);
		expect(inlineInk.pageIdOf("copy-a.md")).toBe(newId);
		expect(r.sidecarIds(newId)).toEqual(["orig-1", "orig-2"]);
		expect(notices.list.some((n) => n.includes("an independent copy of the ink"))).toBe(true);

		await drain();

		expect(r.sidecarIds(newId)).toEqual(["orig-1", "orig-2"]);
		expect(r.sidecarIds(SHARED)).toEqual(["orig-1", "orig-2"]);
	});

	it("copy loaded before its metadata was indexed (load yes, pageId null): the clone keeps the ink", async () => {
		const r = rig();
		const SHARED = "shared-b";
		r.fake.files.set(`.handwriting/${SHARED}.json`, inlineBytes(SHARED, ["orig-1"]));
		r.fake.mtimes.set(`.handwriting/${SHARED}.json`, 42);
		r.notes.set("orig-b.md", note(SHARED));
		r.notes.set("copy-b.md", note(SHARED));
		r.indexed.set("orig-b.md", SHARED);
		r.indexed.set("copy-b.md", null);
		await inlineInk.ensureLoaded("copy-b.md");
		expect(inlineInk.isLoaded("copy-b.md")).toBe(true);
		expect(inlineInk.pageIdOf("copy-b.md")).toBeNull();
		r.indexed.set("copy-b.md", SHARED);

		await r.resolve("copy-b.md", SHARED, "orig-b.md");
		const newId = r.indexed.get("copy-b.md")!;
		expect(newId).not.toBe(SHARED);
		expect(r.sidecarIds(newId)).toEqual(["orig-1"]);

		await drain();

		expect(r.sidecarIds(newId)).toEqual(["orig-1"]);
	});

	it("owner mid-load when the repair runs: the ORIGINAL sidecar keeps its ink", async () => {
		const r = rig();
		const SHARED = "shared-c";
		const LIVE = `.handwriting/${SHARED}.json`;
		r.fake.files.set(LIVE, inlineBytes(SHARED, ["orig-1", "orig-2", "orig-3"]));
		r.fake.mtimes.set(LIVE, 42);
		r.notes.set("orig-c.md", note(SHARED));
		r.notes.set("copy-c.md", note(SHARED));
		r.indexed.set("orig-c.md", SHARED);
		r.indexed.set("copy-c.md", SHARED);

		r.fake.armGate(LIVE);
		const ownerLoad = inlineInk.ensureLoaded("orig-c.md");
		for (let i = 0; i < 10; i++) await vi.advanceTimersByTimeAsync(0);
		expect(inlineInk.pageIdOf("orig-c.md")).toBe(SHARED);
		expect(inlineInk.isLoaded("orig-c.md")).toBe(false);

		await r.resolve("copy-c.md", SHARED, "orig-c.md");
		const newId = r.indexed.get("copy-c.md")!;
		expect(r.sidecarIds(newId)).toEqual(["orig-1", "orig-2", "orig-3"]);

		r.fake.release();
		await ownerLoad;
		expect(inlineInk.strokes("orig-c.md").map((s) => s.id)).toEqual(["orig-1", "orig-2", "orig-3"]);

		await drain();

		console.log("[InlineStore-1 owner] files:", [...r.fake.files.keys()].sort().join(", "));
		expect(r.sidecarIds(SHARED)).toEqual(["orig-1", "orig-2", "orig-3"]);
	});
});

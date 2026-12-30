import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import HandwritingPlugin from "../main";
import { inlineInk } from "./InkOverlay";
import type { InlineInkHost } from "./InlineInkStore";
import { claimMarkdown } from "./InlineClaim";
import { parsePage } from "../model/PageData";
import { FakeAdapter } from "../persistence/FakeAdapter";
import { PageStore } from "../persistence/PageStore";
import type { InkStroke } from "../ink/Stroke";

const P = "Note.md";

function stroke(id: string, x: number, y: number): InkStroke {
	return {
		id, color: "#000", width: 2, tool: "pen",
		points: [
			{ x, y, pressure: 0.5, t: 0 },
			{ x: x + 10, y: y + 10, pressure: 0.5, t: 8 },
		],
		bbox: { x: x - 2, y: y - 2, width: 16, height: 16 },
		createdAt: 1,
	} as InkStroke;
}

function rig() {
	const fake = new FakeAdapter();
	const store = new PageStore({ vault: { adapter: fake } } as never);
	let text = "---\ntags: a\n---\nBody.\n";
	let cacheHasKey = true;
	const asked: string[] = [];
	const told: string[] = [];
	const host: InlineInkHost = {
		readPageId: () => null,
		claimId: async (_path, proposed) => {
			asked.push(proposed);
			const r = claimMarkdown(text, proposed, cacheHasKey);
			if (r.changed) text = r.content;
			return { pageId: r.pageId, futureVersion: r.futureVersion, content: r.content, written: r.changed } as never;
		},
		loadSidecar: async (pageId) => store.load(pageId),
		scheduleSidecar: (pageId, page) => store.schedule(pageId, page),
		scheduleSidecarNow: (pageId, page) => store.saveNow(pageId, page),
		notify: (message) => {
			told.push(message);
		},
	};
	inlineInk.attachHost(host);
	const plugin = Object.assign(Object.create(HandwritingPlugin.prototype) as object, {
		store,
		pdfStore: { parkedInk: () => false, settle: async () => true, owedAtExit: () => false, lockedWithUnsavedInk: () => [] },
		svgCopy: null,
		flushSettings: async () => undefined,
	}) as unknown as { flushOnQuit(tasks: { add(task: () => Promise<void>): void }): void };
	const pass = async (): Promise<void> => {
		for (let i = 0; i < 8; i++) await vi.advanceTimersByTimeAsync(2000);
	};
	const close = async (): Promise<number> => {
		const tasks: Array<() => Promise<void>> = [];
		plugin.flushOnQuit({ add: (task) => tasks.push(task) });
		const runs = tasks.map((task) => task());
		await pass();
		await Promise.all(runs);
		return tasks.length;
	};
	const onDisk = (): string[] =>
		[...fake.files.entries()]
			.filter(([path]) => path.startsWith(".handwriting/") && path.endsWith(".json"))
			.flatMap(([path, t]) => parsePage(t, path.slice(".handwriting/".length, -".json".length)).data.strokes.map((s) => s.id));
	const inkFiles = (): { id: string; strokes: string[] }[] =>
		[...fake.files.entries()].filter(([path]) => path.startsWith(".handwriting/")).map(([path, t]) => {
			const id = path.slice(".handwriting/".length, -".json".length);
			return { id, strokes: parsePage(t, id).data.strokes.map((s) => s.id) };
		});
	return {
		pass, close, onDisk, inkFiles, asked, told,
		text: () => text,
		cacheCatchesUp: (): void => {
			cacheHasKey = false;
		},
	};
}

beforeEach(() => {
	vi.stubGlobal("window", globalThis);
	vi.useFakeTimers();
});

afterEach(() => {
	vi.useRealTimers();
	inlineInk.handleDelete(P);
	(inlineInk as unknown as { host: InlineInkHost | null }).host = null;
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe("a claim refused on a stale cache, the cache catching up with the text unchanged, then the app closes", () => {
	it("the stroke drawn before the cache caught up is in the note's ink file after the close", async () => {
		const r = rig();
		await inlineInk.ensureLoaded(P);
		inlineInk.commit(P, stroke("s1", 60, 70));
		await r.pass();
		expect(r.asked.length, "precondition: the claim was asked once").toBe(1);
		expect(r.told.length, "precondition: refused, and the user told once").toBe(1);
		expect(r.onDisk(), "precondition: nothing written while refused").toEqual([]);
		r.cacheCatchesUp();
		inlineInk.retryRefusedClaim(P, () => Promise.resolve(r.text()), false);
		await r.pass();
		const claimsBeforeClose = r.asked.length;
		const tasks = await r.close();
		console.log(`[stale cache] claims before the close: ${claimsBeforeClose}; quit tasks: ${tasks}; claims after: ${r.asked.length}; on disk: ${JSON.stringify(r.onDisk())}; told: ${r.told.length}`);
		expect(r.onDisk(), "the stroke is in no ink file after the close: lost").toEqual(["s1"]);
	});

	it("control: the cache keeps the key (one only Obsidian reads): the close keeps the stroke, once, in one ink file no note names, the note's text is as it was, and the user was told once", async () => {
		const r = rig(), before = r.text();
		await inlineInk.ensureLoaded(P);
		inlineInk.commit(P, stroke("s1", 60, 70));
		await r.pass();
		expect(r.asked.length, "precondition: the claim was asked once").toBe(1);
		inlineInk.retryRefusedClaim(P, () => Promise.resolve(r.text()));
		await r.pass();
		inlineInk.retryRefusedClaim(P, () => Promise.resolve(r.text()));
		await r.pass();
		expect(r.inkFiles(), "precondition: nothing written while refused").toEqual([]);
		const tasks = await r.close();
		console.log(`[stale cache control] claims: ${r.asked.length}; quit tasks: ${tasks}; on disk: ${JSON.stringify(r.onDisk())}; told: ${r.told.length}`);
		const kept = r.inkFiles();
		expect(kept.map((f) => f.strokes), "one ink file, with this stroke once and no other").toEqual([["s1"]]);
		expect(r.asked, "its id is not one the note was to get").not.toContain(kept[0]!.id);
		expect(r.text(), "the note's text is as it was, with no id").toBe(before);
		expect(before).not.toContain("handwriting-page-id");
		expect(r.told.length, "told once, not at every retry").toBe(1);
	});
});

/**
 * A first-stroke page id claim that fails for a reason other than a refusal: vault.process rejects because another
 * program holds the note locked. The lock clears, no next stroke is drawn, and the app closes: the stroke is on disk.
 *
 * Scaffolding from RefusedClaimNoBlock.test.ts (the real claimNotePageId on a prototype-backed plugin, the real
 * inlineInk, the real PageStore over FakeAdapter, host shaped as main.ts) plus the plugin fields
 * finishPersistence reads (from UnloadFlushColdReopen.test.ts). The one fault: vault.process rejects with EBUSY
 * on the first call, then works.
 *
 * Controls: no lock (the stroke saves at close), and the lock then a second stroke (both save).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import HandwritingPlugin from "../main";
import { inlineInk } from "../inline/InkOverlay";
import type { InlineInkHost } from "../inline/InlineInkStore";
import { PageIdIndex } from "../model/PageIdIndex";
import { parseMarkdownPage } from "../model/MarkdownPage";
import { parsePage } from "../model/PageData";
import { FakeAdapter } from "../persistence/FakeAdapter";
import { PageStore } from "../persistence/PageStore";
import type { InkStroke } from "../ink/Stroke";

const NOTE = "budget.md";
const VALID = "---\ntitle: budget\n---\nBody text\n";

function stroke(id: string, x = 10): InkStroke {
	return {
		id,
		color: "#000",
		width: 2,
		tool: "pen",
		points: [
			{ x, y: 10, pressure: 0.5, t: 0 },
			{ x: x + 10, y: 20, pressure: 0.5, t: 8 },
		],
		bbox: { x: x - 2, y: 8, width: 16, height: 16 },
		createdAt: 1,
	} as InkStroke;
}

function obsidianCache(text: string): { frontmatter?: Record<string, string>; sections: Array<{ type: string }> } {
	const lines = text.replace(/\r\n/g, "\n").split("\n");
	const close = lines[0] === "---" ? lines.indexOf("---", 1) : -1;
	if (close < 0) return { sections: [{ type: "paragraph" }] };
	const frontmatter: Record<string, string> = {};
	for (const line of lines.slice(1, close)) {
		const i = line.indexOf(":");
		if (i > 0) frontmatter[line.slice(0, i)] = line.slice(i + 1).trim();
	}
	return { frontmatter, sections: [{ type: "yaml" }, { type: "paragraph" }] };
}

interface Rig {
	fake: FakeAdapter;
	store: PageStore;
	note: { text: string };
	/** vault.process calls still to reject as a locked file. */
	locks: { left: number };
	processCalls: number;
	plugin: {
		claimNotePageId(p: string, id: string): Promise<{ pageId: string }>;
		checkPageIdentity(p: string): void;
		finishPersistence(): Promise<void>;
	};
	notices: string[];
}

function rig(noteText: string, locked: number): Rig {
	const fake = new FakeAdapter();
	const store = new PageStore({ vault: { adapter: fake } } as never);
	const file = { path: NOTE, extension: "md", basename: "budget" };
	const note = { text: noteText };
	const r = { fake, store, note, locks: { left: locked }, processCalls: 0, notices: [] as string[] } as Rig;
	const plugin = Object.assign(Object.create(HandwritingPlugin.prototype) as object, {
		pageIdWatchReady: true,
		pageIds: new PageIdIndex(),
		ambiguousIds: new Map<string, string[]>(),
		declaimTimers: new Map<string, number>(),
		declaimedPaths: new Set<string>(),
		persistOwners: () => {},
		store,
		// finishPersistence and flushSettings
		settingsTimer: null,
		settingsDirty: false,
		settingsWriting: null,
		settingsWriteAgain: false,
		pdfStore: { settle: async () => true, parkedInk: () => false },
		app: {
			vault: {
				adapter: fake,
				getFileByPath: (p: string) => (p === NOTE ? file : null),
				getAbstractFileByPath: (p: string) => (p === NOTE ? file : null),
				getMarkdownFiles: () => [file],
				process: async (_f: unknown, fn: (data: string) => string) => {
					r.processCalls++;
					await Promise.resolve();
					if (r.locks.left > 0) {
						r.locks.left--;
						throw Object.assign(new Error("EBUSY: resource busy or locked, open 'budget.md'"), { code: "EBUSY" });
					}
					const before = note.text;
					const after = fn(before);
					note.text = after;
					if (after !== before) window.setTimeout(() => r.plugin.checkPageIdentity(NOTE), 20);
					return after;
				},
			},
			metadataCache: {
				getCache: (p: string) => (p === NOTE ? obsidianCache(note.text) : null),
				getFileCache: (f: unknown) => (f === file ? obsidianCache(note.text) : null),
			},
		},
	}) as unknown as Rig["plugin"];
	r.plugin = plugin;
	const host: InlineInkHost = {
		readPageId: (path) => (plugin as unknown as { notePageId(p: string): string | null }).notePageId(path),
		claimId: (path, proposedId) => plugin.claimNotePageId(path, proposedId),
		loadSidecar: (pageId) => store.load(pageId),
		scheduleSidecar: (pageId, page) => store.schedule(pageId, page),
		scheduleSidecarNow: (pageId, page) => store.saveNow(pageId, page),
		notify: (message) => void r.notices.push(message),
	};
	inlineInk.attachHost(host);
	return r;
}

function idInNoteText(r: Rig): string | null {
	return parseMarkdownPage(r.note.text).pageId ?? null;
}

function idsOnDisk(r: Rig, id: string | null): string[] | null {
	if (!id) return null;
	const text = r.fake.files.get(`.handwriting/${id}.json`);
	if (text === undefined) return null;
	return parsePage(text, id).data.strokes.map((s) => s.id);
}

async function coldIds(r: Rig, id: string | null): Promise<string[]> {
	if (!id) return [];
	const again = new PageStore({ vault: { adapter: r.fake } } as never);
	return (await again.load(id))?.data.strokes.map((s) => s.id) ?? [];
}

async function pastEveryTimer(): Promise<void> {
	for (let i = 0; i < 8; i++) await vi.advanceTimersByTimeAsync(2000);
}

/** The unload path: finishPersistence with the clock running, as at a real close. */
async function closeApp(r: Rig): Promise<void> {
	const done = r.plugin.finishPersistence();
	await vi.advanceTimersByTimeAsync(5000);
	await done;
}

const NOT_SAVING = "could not write the page id into this note";
let errors: unknown[][] = [];

beforeEach(() => {
	vi.stubGlobal("window", globalThis);
	vi.useFakeTimers();
	errors = [];
	vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => void errors.push(args));
});

afterEach(() => {
	vi.useRealTimers();
	inlineInk.handleDelete(NOTE);
	(inlineInk as unknown as { host: InlineInkHost | null }).host = null;
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe("day audit row 3 (a): a claim that fails on a locked note", () => {
	it("control: no lock; one stroke, the app closes: the stroke is on disk and a cold store reads it", async () => {
		const r = rig(VALID, 0);
		await inlineInk.ensureLoaded(NOTE);
		inlineInk.commit(NOTE, stroke("s1", 10));
		await pastEveryTimer();
		await closeApp(r);
		const id = idInNoteText(r);
		console.log(`[r5-claim-locked control-nolock] ${JSON.stringify({ id, onDisk: idsOnDisk(r, id), processCalls: r.processCalls, notices: r.notices })}`);
		expect(id).not.toBeNull();
		expect(idsOnDisk(r, id)).toEqual(["s1"]);
		expect(await coldIds(r, id)).toEqual(["s1"]);
	});

	it("control: locked at the first stroke, a second stroke after the lock clears: both strokes are on disk", async () => {
		const r = rig(VALID, 1);
		await inlineInk.ensureLoaded(NOTE);
		inlineInk.commit(NOTE, stroke("s1", 10));
		await pastEveryTimer();
		expect(idInNoteText(r), "precondition: the locked claim wrote no id").toBeNull();
		expect(r.notices.filter((n) => n.includes(NOT_SAVING)), "precondition: told once").toHaveLength(1);
		inlineInk.commit(NOTE, stroke("s2", 30));
		await pastEveryTimer();
		await closeApp(r);
		const id = idInNoteText(r);
		console.log(`[r5-claim-locked control-nextstroke] ${JSON.stringify({ id, onDisk: idsOnDisk(r, id), processCalls: r.processCalls, notices: r.notices })}`);
		expect(id).not.toBeNull();
		expect(idsOnDisk(r, id)).toEqual(["s1", "s2"]);
		expect(await coldIds(r, id)).toEqual(["s1", "s2"]);
	});

	it("locked at the first stroke, the lock clears, no next stroke, the app closes: the stroke is on disk", async () => {
		const r = rig(VALID, 1);
		await inlineInk.ensureLoaded(NOTE);
		inlineInk.commit(NOTE, stroke("s1", 10));
		await pastEveryTimer();
		// Preconditions: the claim met the lock and took the non-refusal path (InlineInkStorePersist.ts:1030, 1036).
		expect(r.processCalls, "precondition: one claim try").toBe(1);
		expect(idInNoteText(r), "precondition: the locked claim wrote no id").toBeNull();
		expect(r.notices.filter((n) => n.includes(NOT_SAVING)), "precondition: told once").toHaveLength(1);
		expect(errors.some((e) => e[0] === "[handwriting] inline claim failed"), "precondition: non-refusal catch").toBe(true);
		expect(r.locks.left, "precondition: the lock has cleared").toBe(0);
		// A minute with the lock gone and no stroke drawn.
		for (let i = 0; i < 4; i++) await pastEveryTimer();
		const parkedAtClose = inlineInk.parkedInk();
		await closeApp(r);
		const id = idInNoteText(r);
		console.log(
			`[r5-claim-locked red] ${JSON.stringify({
				id,
				onDisk: idsOnDisk(r, id),
				processCalls: r.processCalls,
				parkedAtClose,
				inMemory: inlineInk.strokes(NOTE).map((s) => s.id),
				sidecars: [...r.fake.files.keys()].filter((p) => p.startsWith(".handwriting/")),
				notices: r.notices,
			})}`
		);
		expect(id, "no claim was tried again after the lock cleared: s1 is only in memory at close").not.toBeNull();
		expect(idsOnDisk(r, id)).toEqual(["s1"]);
		expect(await coldIds(r, id)).toEqual(["s1"]);
	});
});

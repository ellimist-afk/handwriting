/**
 * A first-stroke page id write that fails because another program holds the note locked is tried again on a timer: three
 * more times, 30 s after each failure, and never while a pen is down on the note. At the close it is tried once more; ink
 * whose id is still not written counts as waiting, so the close's own notice shows. The page id notice shows once.
 *
 * The rig is FirstClaimLocked.test.ts's (the real claimNotePageId on a prototype-backed plugin, the real inlineInk, the
 * real PageStore over FakeAdapter, the real finishPersistence), plus a host that answers whether a pen is down on the
 * note, and the close notice caught from `Notice`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const signals = vi.hoisted(() => ({ closeNotices: [] as string[] }));
vi.mock("obsidian", async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	Notice: class {
		constructor(message: string) {
			signals.closeNotices.push(message);
		}
	},
}));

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
/** The stated count and spacing of the timed tries. */
const RETRIES = 3;
const SPACING_MS = 30_000;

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
	note: { text: string };
	/** vault.process calls still to reject as a locked file. */
	locks: { left: number };
	/** A pen down on the note, as the host's panesQuiet answers it. */
	pen: { down: boolean };
	/** Every vault.process call: the fake clock when it came and whether a pen was down then. */
	calls: Array<{ at: number; penDown: boolean }>;
	plugin: {
		claimNotePageId(p: string, id: string): Promise<{ pageId: string }>;
		checkPageIdentity(p: string): void;
		finishPersistence(): Promise<void>;
		flushOnQuit(tasks: { add(task: () => Promise<unknown>): void }): void;
	};
	notices: string[];
}

function rig(noteText: string, locked: number): Rig {
	const fake = new FakeAdapter();
	const store = new PageStore({ vault: { adapter: fake } } as never);
	const file = { path: NOTE, extension: "md", basename: "budget" };
	const note = { text: noteText };
	const r = { fake, note, locks: { left: locked }, pen: { down: false }, calls: [], notices: [] as string[] } as unknown as Rig;
	const plugin = Object.assign(Object.create(HandwritingPlugin.prototype) as object, {
		pageIdWatchReady: true,
		pageIds: new PageIdIndex(),
		ambiguousIds: new Map<string, string[]>(),
		declaimTimers: new Map<string, number>(),
		declaimedPaths: new Set<string>(),
		persistOwners: () => {},
		store,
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
					r.calls.push({ at: Date.now(), penDown: r.pen.down });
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
		panesQuiet: (path) => path !== NOTE || !r.pen.down,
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

/** The fake clock, in ms since the cell's first stroke. */
let start = 0;
const since = (): number => Date.now() - start;

/** Run the fake clock forward to `ms` after the first stroke. */
async function at(ms: number): Promise<void> {
	await vi.advanceTimersByTimeAsync(ms - since());
}

/** The unload path: finishPersistence with the clock running, as at a real close. */
async function closeApp(r: Rig): Promise<void> {
	const done = r.plugin.finishPersistence();
	await vi.advanceTimersByTimeAsync(5000);
	await done;
}

/** The tries, as ms after the first stroke. */
function triesAt(r: Rig): number[] {
	return r.calls.map((c) => c.at - start);
}

const NOT_SAVING = "could not write the page id into this note";
const CLOSE_NOTICE = "the newest ink may not have been saved";
let errors: unknown[][] = [];

beforeEach(() => {
	vi.stubGlobal("window", globalThis);
	vi.useFakeTimers();
	errors = [];
	signals.closeNotices.length = 0;
	vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => void errors.push(args));
});

afterEach(() => {
	vi.useRealTimers();
	inlineInk.handleDelete(NOTE);
	(inlineInk as unknown as { host: InlineInkHost | null }).host = null;
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

async function firstStroke(): Promise<void> {
	await inlineInk.ensureLoaded(NOTE);
	start = Date.now();
	inlineInk.commit(NOTE, stroke("s1", 10));
	await vi.advanceTimersByTimeAsync(1);
}

describe("a first page id write that fails on a locked note is tried again, a set number of times", () => {
	it("the note stays locked: tried at the stroke, then three more times 30 s apart, then never again; the notice once", async () => {
		const r = rig(VALID, 1000);
		await firstStroke();
		const seen: Array<[number, number]> = [];
		for (const t of [SPACING_MS - 1000, SPACING_MS + 1000, 2 * SPACING_MS - 1000, 2 * SPACING_MS + 1000,
			3 * SPACING_MS - 1000, 3 * SPACING_MS + 1000, 4 * SPACING_MS + 1000, 20 * 60_000]) {
			await at(t);
			seen.push([t, r.calls.length]);
		}
		console.log(`[row3a retry-count] ${JSON.stringify({ seen, triesAt: triesAt(r), notices: r.notices, parked: inlineInk.parkedInk() })}`);
		expect(seen.map(([, n]) => n), "tries counted at each mark").toEqual([1, 2, 2, 3, 3, 4, 4, 4]);
		expect(r.calls.length, "one try at the stroke and the stated count after it").toBe(1 + RETRIES);
		expect(idInNoteText(r)).toBeNull();
		expect(r.notices.filter((n) => n.includes(NOT_SAVING)), "the page id notice once").toHaveLength(1);
		expect(r.notices, "no other notice").toHaveLength(1);
		expect(errors.filter((e) => e[0] === "[handwriting] inline claim failed"), "each failed try logged").toHaveLength(1 + RETRIES);
		expect(inlineInk.strokes(NOTE).map((s) => s.id), "the stroke is still held").toEqual(["s1"]);
	});

	it("the lock clears before the second timed try: the id and the stroke are written with no next stroke and no close", async () => {
		const r = rig(VALID, 2);
		await firstStroke();
		await at(SPACING_MS + 1000);
		expect(idInNoteText(r), "precondition: the first timed try met the lock too").toBeNull();
		await at(2 * SPACING_MS + 1000);
		const id = idInNoteText(r);
		console.log(`[row3a retry-lands] ${JSON.stringify({ id, onDisk: idsOnDisk(r, id), triesAt: triesAt(r), notices: r.notices })}`);
		expect(id, "the second timed try wrote the id").not.toBeNull();
		expect(idsOnDisk(r, id), "the stroke is on disk before any close").toEqual(["s1"]);
		expect(inlineInk.parkedInk(), "nothing waits once it landed").toBe(false);
		expect(r.notices.filter((n) => n.includes(NOT_SAVING)), "the page id notice once").toHaveLength(1);
	});

	it("a pen down on the note when a try is due: no try starts until the pen is up, and no try is spent meanwhile", async () => {
		const r = rig(VALID, 1000);
		await firstStroke();
		await at(SPACING_MS - 10_000);
		r.pen.down = true;
		await at(2 * SPACING_MS + 10_000);
		const whileDown = r.calls.length;
		r.pen.down = false;
		await at(20 * 60_000);
		console.log(`[row3a pen-down] ${JSON.stringify({ whileDown, triesAt: triesAt(r), penDownAtTry: r.calls.map((c) => c.penDown) })}`);
		expect(whileDown, "no try while the pen was down").toBe(1);
		expect(r.calls.filter((c) => c.penDown), "no try started with a pen down on the note").toHaveLength(0);
		expect(r.calls.length, "the waits with the pen down spent no try").toBe(1 + RETRIES);
		expect(r.notices.filter((n) => n.includes(NOT_SAVING)), "the page id notice once").toHaveLength(1);
	});
});

describe("a page id write that never lands, at the close", () => {
	it("the note stays locked: the close tries once more, the ink counts as waiting, and the close notice shows once", async () => {
		const r = rig(VALID, 1000);
		await firstStroke();
		await at(20 * 60_000);
		const before = r.calls.length;
		const parkedBefore = inlineInk.parkedInk();
		await closeApp(r);
		console.log(`[row3a close-locked] ${JSON.stringify({ before, after: r.calls.length, parkedBefore, parkedAfter: inlineInk.parkedInk(), closeNotices: signals.closeNotices, notices: r.notices })}`);
		expect(before, "precondition: the timed tries are spent").toBe(1 + RETRIES);
		expect(r.calls.length - before, "the close tried once more").toBe(1);
		expect(parkedBefore, "the held ink counts as waiting").toBe(true);
		expect(inlineInk.parkedInk(), "still waiting after the close").toBe(true);
		expect(signals.closeNotices.filter((n) => n.includes(CLOSE_NOTICE)), "the close notice once").toHaveLength(1);
		expect(r.notices.filter((n) => n.includes(NOT_SAVING)), "the page id notice once").toHaveLength(1);
		expect(idInNoteText(r)).toBeNull();
	});

	it("the lock clears only at the close: the close's try writes the id and the stroke, and no close notice shows", async () => {
		const r = rig(VALID, 1 + RETRIES);
		await firstStroke();
		await at(20 * 60_000);
		expect(r.calls.length, "precondition: every timed try met the lock").toBe(1 + RETRIES);
		await closeApp(r);
		const id = idInNoteText(r);
		console.log(`[row3a close-lands] ${JSON.stringify({ id, onDisk: idsOnDisk(r, id), tries: r.calls.length, closeNotices: signals.closeNotices })}`);
		expect(id, "the close's try wrote the id").not.toBeNull();
		expect(idsOnDisk(r, id), "the stroke is on disk").toEqual(["s1"]);
		expect(inlineInk.parkedInk(), "nothing waits").toBe(false);
		expect(signals.closeNotices.filter((n) => n.includes(CLOSE_NOTICE)), "no close notice").toHaveLength(0);
	});

	it("a timed try still due at the close: the close tries once, and no timed try comes after it", async () => {
		const r = rig(VALID, 1000);
		await firstStroke();
		await at(SPACING_MS - 10_000);
		await closeApp(r);
		const atClose = r.calls.length;
		await at(20 * 60_000);
		console.log(`[row3a close-early] ${JSON.stringify({ atClose, after: r.calls.length, triesAt: triesAt(r), closeNotices: signals.closeNotices })}`);
		expect(atClose, "the stroke's try and the close's try").toBe(2);
		expect(r.calls.length, "no timed try after the close").toBe(2);
		expect(signals.closeNotices.filter((n) => n.includes(CLOSE_NOTICE)), "the close notice once").toHaveLength(1);
	});

	it("the desktop quit then the unload: the quit holds a task for the ink, tries once more, and the unload tries no more", async () => {
		const r = rig(VALID, 1000);
		await firstStroke();
		await at(20 * 60_000);
		const tasks: Array<() => Promise<unknown>> = [];
		r.plugin.flushOnQuit({ add: (task) => void tasks.push(task) });
		const ran = Promise.all(tasks.map((task) => task()));
		await vi.advanceTimersByTimeAsync(5000);
		await ran;
		const afterQuit = r.calls.length;
		await closeApp(r);
		console.log(`[row3a quit] ${JSON.stringify({ tasks: tasks.length, afterQuit, afterUnload: r.calls.length, closeNotices: signals.closeNotices })}`);
		expect(tasks.length, "the quit holds a task for the waiting ink").toBeGreaterThan(0);
		expect(afterQuit, "the quit tried once more").toBe(2 + RETRIES);
		expect(r.calls.length, "the unload after the quit tried no more").toBe(2 + RETRIES);
		expect(signals.closeNotices.filter((n) => n.includes(CLOSE_NOTICE)), "the close notice once").toHaveLength(1);
	});

	it("a pen down on the note at the close: no try starts, and the close notice shows", async () => {
		const r = rig(VALID, 1000);
		await firstStroke();
		await at(20 * 60_000);
		r.pen.down = true;
		await closeApp(r);
		console.log(`[row3a close-pen-down] ${JSON.stringify({ tries: r.calls.length, penDownAtTry: r.calls.map((c) => c.penDown), closeNotices: signals.closeNotices })}`);
		expect(r.calls.filter((c) => c.penDown), "no try started with a pen down on the note").toHaveLength(0);
		expect(signals.closeNotices.filter((n) => n.includes(CLOSE_NOTICE)), "the close notice once").toHaveLength(1);
	});
});

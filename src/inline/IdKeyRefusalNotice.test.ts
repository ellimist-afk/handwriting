/**
 * A note whose page id key Obsidian reads but the claim cannot swap (an escaped
 * key, a value in a flow list) refuses the claim. Obsidian reads that block, so
 * the notice says the id could not be written, not that the block is unreadable;
 * and a later metadata change or stroke with the same text does not try again or
 * say it again. The stroke stays in memory and nothing is written. Once the text
 * differs, the metadata change claims at once and the held stroke is saved.
 *
 * Rig copied from RefusedClaimNoBlock.test.ts (production HandwritingPlugin
 * methods on a prototype-backed object, the real inlineInk, the real PageStore
 * over FakeAdapter, the real claim), with Obsidian's read of the block given.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import HandwritingPlugin from "../main";
import { inlineInk } from "../inline/InkOverlay";
import type { InlineInkHost } from "../inline/InlineInkStore";
import { PageIdIndex } from "../model/PageIdIndex";
import { FakeAdapter } from "../persistence/FakeAdapter";
import { PageStore } from "../persistence/PageStore";
import type { InkStroke } from "../ink/Stroke";
import { replaceHostFor } from "../recover/ReplaceInkHost";

const NOTE = "budget.md";
const ID_NOT_WRITTEN = "could not write the page id into this note";
const UNREADABLE = "cannot read this note's frontmatter";
const ID_LINE = /^ *(?:"handwriting-page-id"|'handwriting-page-id'|handwriting-page-id) *:/gm;
type Reads = Record<string, unknown>;
const ESCAPED = `---\n"handwriting\\x2dpage-id": my page\n---\nBody text\n`;
const FLOW = `---\n"handwriting-page-id": [my page]\n---\nBody text\n`;
// Obsidian's YAML reads each block's key as the page id; the claim cannot swap it. Each form has
// a fix the claim can swap (the escaped key's fix reads the same to Obsidian) and another form it cannot.
const FORMS: [label: string, text: string, reads: Reads, fixed: [string, Reads], other: [string, Reads]][] = [
	[
		"escaped key",
		ESCAPED,
		{ "handwriting-page-id": "my page" },
		[`---\nhandwriting-page-id: my page\n---\nBody text\n`, { "handwriting-page-id": "my page" }],
		[FLOW, { "handwriting-page-id": ["my page"] }],
	],
	[
		"value in a flow list",
		FLOW,
		{ "handwriting-page-id": ["my page"] },
		[`---\n"handwriting-page-id": my page\n---\nBody text\n`, { "handwriting-page-id": "my page" }],
		[ESCAPED, { "handwriting-page-id": "my page" }],
	],
];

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

interface Rig {
	fake: FakeAdapter;
	note: { text: string };
	reads: { fm: Reads };
	plugin: {
		notePageId(p: string): string | null;
		claimNotePageId(p: string, id: string): Promise<{ pageId: string }>;
		checkPageIdentity(p: string): void;
		declaimTimers: Map<string, number>;
	};
	notices: string[];
}

function rig(noteText: string, reads: Reads): Rig {
	const fake = new FakeAdapter();
	const store = new PageStore({ vault: { adapter: fake } } as never);
	const file = { path: NOTE, extension: "md", basename: "budget" };
	const note = { text: noteText };
	const r = { fake, note, reads: { fm: reads }, notices: [] as string[] } as Rig;
	// The block parses: frontmatter as Obsidian reads it, first section yaml.
	const cache = () => ({ frontmatter: r.reads.fm, sections: [{ type: "yaml" }, { type: "paragraph" }] });
	const plugin = Object.assign(Object.create(HandwritingPlugin.prototype) as object, {
		pageIdWatchReady: true,
		pageIds: new PageIdIndex(),
		ambiguousIds: new Map<string, string[]>(),
		declaimTimers: new Map<string, number>(),
		declaimedPaths: new Set<string>(),
		badPageIds: new Set<string>(),
		persistOwners: () => {},
		store,
		app: {
			vault: {
				adapter: fake,
				getFileByPath: (p: string) => (p === NOTE ? file : null),
				getAbstractFileByPath: (p: string) => (p === NOTE ? file : null),
				getMarkdownFiles: () => [file],
				cachedRead: async (f: unknown) => (f === file ? note.text : ""),
				process: async (_f: unknown, fn: (data: string) => string) => {
					await Promise.resolve();
					const before = note.text;
					const after = fn(before);
					note.text = after;
					if (after !== before) window.setTimeout(() => r.plugin.checkPageIdentity(NOTE), 20);
					return after;
				},
			},
			metadataCache: {
				getCache: (p: string) => (p === NOTE ? cache() : null),
				getFileCache: (f: unknown) => (f === file ? cache() : null),
			},
		},
	}) as unknown as Rig["plugin"];
	r.plugin = plugin;
	const host: InlineInkHost = {
		readPageId: (path) => plugin.notePageId(path),
		claimId: (path, proposedId) => plugin.claimNotePageId(path, proposedId),
		loadSidecar: (pageId) => store.load(pageId),
		scheduleSidecar: (pageId, page) => store.schedule(pageId, page),
		scheduleSidecarNow: (pageId, page) => store.saveNow(pageId, page),
		notify: (message) => void r.notices.push(message),
	};
	inlineInk.attachHost(host);
	return r;
}

const sidecars = (r: Rig): string[] => [...r.fake.files.keys()].filter((k) => k.startsWith(".handwriting/"));
const saved = (r: Rig): string => sidecars(r).map((k) => r.fake.files.get(k) ?? "").join("\n");
const consoleLines = (): number => vi.mocked(console.error).mock.calls.length;

async function pastEveryTimer(): Promise<void> {
	for (let i = 0; i < 8; i++) await vi.advanceTimersByTimeAsync(2000);
}

/** The user rewrites the block; Obsidian reads it and its metadata change follows. */
function editBlock(r: Rig, [text, reads]: [string, Reads]): void {
	r.note.text = text;
	r.reads.fm = reads;
	r.plugin.checkPageIdentity(NOTE);
}

beforeEach(() => {
	vi.stubGlobal("window", globalThis);
	vi.useFakeTimers();
	vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
	vi.useRealTimers();
	inlineInk.handleDelete(NOTE);
	(inlineInk as unknown as { host: InlineInkHost | null }).host = null;
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe("a claim refused on an id key Obsidian reads", () => {
	for (const [form, text, reads, fixed, other] of FORMS) {
		it(`${form}: the notice says the page id could not be written, never that the block is unreadable`, async () => {
			const r = rig(text, reads);
			await inlineInk.ensureLoaded(NOTE);
			inlineInk.commit(NOTE, stroke("s1", 10));
			await pastEveryTimer();

			expect(r.notices.filter((n) => n.includes(ID_NOT_WRITTEN)), `notices: ${JSON.stringify(r.notices)}`).toHaveLength(1);
			expect(r.notices.filter((n) => n.includes(UNREADABLE)), "the block Obsidian reads was called unreadable").toHaveLength(0);
			expect(r.note.text, "the note was written").toBe(text);
			expect(sidecars(r), "ink was written").toEqual([]);
			expect(inlineInk.strokes(NOTE).map((s) => s.id), "the stroke was not held").toEqual(["s1"]);
		});

		it(`${form}: two metadata changes with the same frontmatter text, one after a body edit, bring no new claim and no second notice`, async () => {
			const r = rig(text, reads);
			const claims = vi.spyOn(r.plugin, "claimNotePageId");
			await inlineInk.ensureLoaded(NOTE);
			inlineInk.commit(NOTE, stroke("s1", 10));
			await pastEveryTimer();
			const before = claims.mock.calls.length;
			expect(before, "precondition: the stroke tried to claim").toBeGreaterThan(0);

			r.plugin.checkPageIdentity(NOTE);
			await pastEveryTimer();
			const edited = text.replace("Body text", "Body text, edited");
			editBlock(r, [edited, reads]);
			await pastEveryTimer();

			expect(r.notices, "the refusal was said more than once").toHaveLength(1);
			expect(claims.mock.calls.length, "a metadata change with the same frontmatter text claimed again").toBe(before);
			expect(r.note.text, "the note was written").toBe(edited);
			expect(sidecars(r), "ink was written").toEqual([]);
			expect(inlineInk.strokes(NOTE).map((s) => s.id), "the stroke was not held").toEqual(["s1"]);
		});

		it(`${form}: a new stroke with the same text brings no claim, no second notice and no console line`, async () => {
			const r = rig(text, reads);
			const claims = vi.spyOn(r.plugin, "claimNotePageId");
			await inlineInk.ensureLoaded(NOTE);
			inlineInk.commit(NOTE, stroke("s1", 10));
			await pastEveryTimer();
			expect(claims.mock.calls.length, "precondition: the stroke tried to claim once").toBe(1);
			const lines = consoleLines();

			inlineInk.commit(NOTE, stroke("s2", 40));
			await pastEveryTimer();

			expect(claims.mock.calls.length, "the new stroke claimed again").toBe(1);
			expect(consoleLines(), "the new stroke wrote a console line").toBe(lines);
			expect(r.notices, "the refusal was said more than once").toHaveLength(1);
			expect(r.note.text, "the note was written").toBe(text);
			expect(sidecars(r), "ink was written").toEqual([]);
			expect(inlineInk.strokes(NOTE).map((s) => s.id), "the strokes were not held").toEqual(["s1", "s2"]);
		});

		it(`${form}: the key made writable, its metadata change and no new stroke: the id is written and the held stroke saved`, async () => {
			const r = rig(text, reads);
			await inlineInk.ensureLoaded(NOTE);
			inlineInk.commit(NOTE, stroke("s1", 10));
			await pastEveryTimer();
			expect(sidecars(r), "premise: nothing saved before the fix").toEqual([]);

			editBlock(r, fixed);
			await pastEveryTimer();
			await inlineInk.settle();
			await pastEveryTimer();

			expect(saved(r), `held stroke not saved after the fix (note now:\n${r.note.text})`).toContain('"s1"');
			expect((r.note.text.match(ID_LINE) ?? []).length, `id lines:\n${r.note.text}`).toBe(1);
			expect(r.note.text, "the id was not written").not.toContain("my page");
			expect(r.notices, "the refusal was said again").toHaveLength(1);
		});

		it(`${form}: the key changed to a form the claim cannot change either: tried once on the new text and said once more`, async () => {
			const r = rig(text, reads);
			const claims = vi.spyOn(r.plugin, "claimNotePageId");
			await inlineInk.ensureLoaded(NOTE);
			inlineInk.commit(NOTE, stroke("s1", 10));
			await pastEveryTimer();

			editBlock(r, other);
			await pastEveryTimer();
			expect(claims.mock.calls.length, "the changed text was not tried").toBe(2);
			expect(r.notices.filter((n) => n.includes(ID_NOT_WRITTEN)), `notices: ${JSON.stringify(r.notices)}`).toHaveLength(2);

			r.plugin.checkPageIdentity(NOTE);
			await pastEveryTimer();
			expect(claims.mock.calls.length, "the same new text was tried again").toBe(2);
			expect(r.notices, "the refusal on the new text was said again").toHaveLength(2);
			expect(r.note.text, "the note was written").toBe(other[0]);
			expect(sidecars(r), "ink was written").toEqual([]);
			expect(inlineInk.strokes(NOTE).map((s) => s.id), "the stroke was not held").toEqual(["s1"]);
		});

		it(`${form}: with no ink, once its claim was refused, Replace's plan check says not finished and nothing is claimed again`, async () => {
			const r = rig(text, reads);
			const claims = vi.spyOn(r.plugin, "claimNotePageId");
			await inlineInk.ensureLoaded(NOTE);
			expect(await inlineInk.claimNoteId(NOTE), "the claim was not refused").toBeNull();
			expect(claims.mock.calls.length, "precondition: one claim tried").toBe(1);

			const host = replaceHostFor(r.plugin as never, { notesFor: () => [] } as never);
			expect(host.unclaimedNoteState?.(NOTE), "Replace's plan check").toBe("not-finished");
			expect(await inlineInk.claimNoteId(NOTE), "a second claim returned an id").toBeNull();
			expect(claims.mock.calls.length, "a second claim was tried").toBe(1);
			expect(r.note.text, "the note was written").toBe(text);
			expect(sidecars(r), "ink was written").toEqual([]);
		});
	}
});

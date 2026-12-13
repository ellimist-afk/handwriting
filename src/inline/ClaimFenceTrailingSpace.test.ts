/** A refused page id claim on a note whose fence line ends in a space runs again once the id key is fixed. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("obsidian", async (importOriginal) => {
	const actual = (await importOriginal()) as Record<string, unknown>;
	return {
		...actual,
		normalizePath: (p: string) => p.replace(/\\/g, "/").replace(/\/+/g, "/"),
		Notice: class {
			hide(): void {
				/* no-op */
			}
		},
	};
});

import HandwritingPlugin from "../main";
import { inlineInk } from "./InkOverlay";
import type { InlineInkHost } from "./InlineInkStore";
import { frontmatterBlockText } from "./InlineClaim";
import { FakeAdapter } from "../persistence/FakeAdapter";
import { PageStore } from "../persistence/PageStore";
import { parsePage } from "../model/PageData";
import type { InkStroke } from "../ink/Stroke";

const ID = "note-id";
const FILE = `.handwriting/${ID}.json`;

function stroke(id: string): InkStroke {
	return {
		id,
		tool: "pen",
		color: "#000000",
		width: 2,
		points: [
			{ x: 10, y: 10, pressure: 0.5, t: 0 },
			{ x: 40, y: 20, pressure: 0.5, t: 8 },
		],
		bbox: { x: 10, y: 10, width: 30, height: 10 },
		createdAt: 0,
	} as InkStroke;
}

function rig(path: string, fence: string) {
	const fake = new FakeAdapter();
	fake.dirs.add(".handwriting");
	const store = new PageStore({ vault: { adapter: fake } } as never);
	const notes = new Map([[path, `${fence}\n"handwriting-page-id": [${ID}]\n---\nbody text\n`]]);
	let reads: Record<string, unknown> = { "handwriting-page-id": [ID] };
	const file = { path, basename: path.replace(/\.md$/, "") };
	const plugin = Object.assign(Object.create(HandwritingPlugin.prototype) as object, {
		app: {
			vault: {
				getFileByPath: (p: string) => (notes.has(p) ? file : null),
				process: async (_f: unknown, fn: (data: string) => string) => {
					const next = fn(notes.get(path)!);
					notes.set(path, next);
					return next;
				},
			},
			metadataCache: { getFileCache: () => ({ frontmatter: reads }) },
		},
		pageIds: { register: () => ({ kind: "registered" }) },
		pageIdWatchReady: false,
		checkOwnClaimLater: vi.fn(),
		persistOwners: vi.fn(),
	});
	const claimNotePageId = (HandwritingPlugin.prototype as unknown as {
		claimNotePageId: (path: string, proposed: string) => Promise<{ pageId: string; futureVersion?: number }>;
	}).claimNotePageId;
	let claims = 0;
	const outcomes: string[] = [];
	const notices: string[] = [];
	const host: InlineInkHost = {
		readPageId: () => null,
		claimId: async (p: string, proposed: string) => {
			claims++;
			return claimNotePageId.call(plugin, p, proposed).then(
				(r) => {
					outcomes.push(`ok ${r.pageId}`);
					return r;
				},
				(err: unknown) => {
					outcomes.push(`refused ${(err as Error)?.constructor?.name}`);
					throw err;
				}
			);
		},
		loadSidecar: (pageId: string) => store.load(pageId),
		scheduleSidecar: (pageId: string, page) => store.schedule(pageId, page),
		scheduleSidecarNow: (pageId: string, page) => store.saveNow(pageId, page),
		notify: (m: string) => void notices.push(m),
	} as InlineInkHost;
	inlineInk.attachHost(host);
	const drain = async (): Promise<void> => {
		for (let i = 0; i < 6; i++) await vi.advanceTimersByTimeAsync(2000);
		await store.flush();
		for (let i = 0; i < 2; i++) await vi.advanceTimersByTimeAsync(2000);
	};
	return {
		drain,
		notes,
		notices,
		outcomes,
		claims: () => claims,
		onDisk: (): string[] => {
			const t = fake.files.get(FILE);
			return t === undefined ? [] : parsePage(t, ID).data.strokes.map((s) => s.id);
		},
		/** The user rewrites the id key as a plain value; Obsidian reads it. */
		fixKey: (): void => {
			notes.set(path, notes.get(path)!.replace(`"handwriting-page-id": [${ID}]`, `handwriting-page-id: ${ID}`));
			reads = { "handwriting-page-id": ID };
		},
		files: () => [...fake.files.keys()],
	};
}

async function refusedThenFixed(path: string, fence: string) {
	const r = rig(path, fence);
	await inlineInk.ensureLoaded(path);
	inlineInk.commit(path, stroke("s1"));
	await r.drain();
	console.log(`[fence space ${path} refused] ` + JSON.stringify({
		claims: r.claims(), outcomes: r.outcomes, notices: r.notices, blockText: frontmatterBlockText(r.notes.get(path)!),
		files: r.files(),
	}));
	expect(r.claims(), "premise: the claim was asked").toBe(1);
	expect(r.outcomes, "premise: the claim refused on the id key").toEqual(["refused IdKeyNotWritableError"]);
	expect(r.onDisk(), "premise: nothing written while refused").toEqual([]);
	r.fixKey();
	// The retry with the path and a read of the note.
	inlineInk.retryRefusedClaim(path, async () => r.notes.get(path)!);
	await r.drain();
	console.log(`[fence space ${path} after retry] ` + JSON.stringify({
		claims: r.claims(), outcomes: r.outcomes, notices: r.notices, blockText: frontmatterBlockText(r.notes.get(path)!),
		note: r.notes.get(path), files: r.files(), onDisk: r.onDisk(),
	}));
	return r;
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.stubGlobal("window", globalThis);
	vi.spyOn(console, "error").mockImplementation(() => {});
	vi.spyOn(console, "debug").mockImplementation(() => {});
});

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

describe("a refused page-id claim, the id key then fixed", () => {
	it("opening fence '--- ' (trailing space): the retry claims again and the stroke is written", async () => {
		const r = await refusedThenFixed("Space.md", "--- ");
		expect.soft(r.claims(), "the claim ran again").toBe(2);
		expect.soft(r.onDisk(), "the stroke drawn is written under the note's id").toEqual(["s1"]);
	});

	it("control, bare '---' fence: the retry claims again and the stroke is written", async () => {
		const r = await refusedThenFixed("Bare.md", "---");
		expect.soft(r.claims(), "the claim ran again").toBe(2);
		expect.soft(r.onDisk(), "the stroke drawn is written under the note's id").toEqual(["s1"]);
	});
});

/** A refused page id claim runs again from the frontmatter check only when the note's id key can now be written. */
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
import { FakeAdapter } from "../persistence/FakeAdapter";
import { PageStore } from "../persistence/PageStore";
import { parsePage } from "../model/PageData";
import type { InkStroke } from "../ink/Stroke";

const KEY = "handwriting-page-id";
const ID = "note-id";
/** An id key the claim cannot swap, and the same key as a plain value. */
const FLOW = `"${KEY}": [${ID}]`;
const PLAIN = `${KEY}: ${ID}`;
const used = new Set<string>();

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

function note(lines: string[], eol = "\n"): string {
	return [...lines, ""].join(eol);
}

/** One note and Obsidian's frontmatter for it, which the claim and the frontmatter check both read. */
function rig(path: string, text: string, reads: Record<string, unknown>) {
	used.add(path);
	const fake = new FakeAdapter();
	fake.dirs.add(".handwriting");
	const store = new PageStore({ vault: { adapter: fake } } as never);
	let current = text;
	let fm = reads;
	const file = { path, basename: path.replace(/\.md$/, "") };
	const plugin = Object.assign(Object.create(HandwritingPlugin.prototype) as object, {
		app: {
			vault: {
				getFileByPath: (p: string) => (p === path ? file : null),
				process: async (_f: unknown, fn: (data: string) => string) => {
					current = fn(current);
					return current;
				},
				cachedRead: async () => current,
			},
			metadataCache: {
				getFileCache: () => ({ frontmatter: fm }),
				getCache: () => ({ frontmatter: fm, sections: [{ type: "yaml" }] }),
			},
		},
		pageIds: { register: () => ({ kind: "registered" }) },
		pageIdWatchReady: false,
		checkOwnClaimLater: vi.fn(),
		persistOwners: vi.fn(),
		// The ownership half of the frontmatter check stays out of these tests.
		recentPageIdFor: () => null,
		declaimLater: vi.fn(),
	}) as unknown as {
		claimNotePageId(path: string, proposed: string): Promise<{ pageId: string; futureVersion?: number }>;
		checkPageIdentity(path: string): void;
	};
	let claims = 0;
	const notices: string[] = [];
	const host: InlineInkHost = {
		readPageId: () => null,
		claimId: async (p: string, proposed: string) => {
			claims++;
			return plugin.claimNotePageId(p, proposed);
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
		notices,
		claims: () => claims,
		text: () => current,
		/** Stroke ids in every ink file written. */
		onDisk: (): string[] =>
			[...fake.files.entries()]
				.filter(([p]) => p.startsWith(".handwriting/") && p.endsWith(".json"))
				.flatMap(([p, t]) => parsePage(t, p.slice(".handwriting/".length, -".json".length)).data.strokes.map((s) => s.id)),
		/** The note's text or Obsidian's read of it changed: the plugin's frontmatter check runs. */
		changed: (next: string, nextReads: Record<string, unknown>): void => {
			current = next;
			fm = nextReads;
			plugin.checkPageIdentity(path);
		},
	};
}

/** A stroke on the note; the claim refuses, the user is told once and nothing is written. */
async function refused(path: string, text: string, reads: Record<string, unknown>) {
	const r = rig(path, text, reads);
	await inlineInk.ensureLoaded(path);
	inlineInk.commit(path, stroke("s1"));
	await r.drain();
	expect(r.claims(), "premise: the claim was asked once").toBe(1);
	expect(r.notices.length, "premise: refused, and the user told once").toBe(1);
	expect(r.onDisk(), "premise: nothing written while refused").toEqual([]);
	return r;
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.stubGlobal("window", globalThis);
	vi.spyOn(console, "error").mockImplementation(() => {});
	vi.spyOn(console, "debug").mockImplementation(() => {});
});

afterEach(() => {
	for (const path of used) inlineInk.handleDelete(path);
	used.clear();
	(inlineInk as unknown as { host: InlineInkHost | null }).host = null;
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

describe("a fence written another way: the claim runs again once the id key is fixed", () => {
	const cases: Array<[string, string]> = [
		["a tab after the opening fence", note(["---\t", FLOW, "---", "body text"])],
		["spaces after the closing fence", note(["---", FLOW, "---  ", "body text"])],
		["CRLF line ends", note(["---", FLOW, "---", "body text"], "\r\n")],
		["a byte-order mark", "\uFEFF" + note(["---", FLOW, "---", "body text"])],
	];
	for (const [name, text] of cases) {
		it(name, async () => {
			const path = `${name.replace(/[^a-z]+/gi, "-")}.md`;
			const r = await refused(path, text, { [KEY]: [ID] });
			r.changed(text.replace(FLOW, PLAIN), { [KEY]: ID });
			await r.drain();
			expect.soft(r.claims(), "the claim ran again").toBe(2);
			expect.soft(r.onDisk(), "the stroke drawn is written under the note's id").toEqual(["s1"]);
		});
	}
});

describe("a refusal the note's text still holds waits", () => {
	it("a body-only edit with the key still unwritable: one claim, one notice, nothing written", async () => {
		const text = note(["---", FLOW, "---", "body text"]);
		const r = await refused("Body.md", text, { [KEY]: [ID] });
		r.changed(text.replace("body text", "body text, edited"), { [KEY]: [ID] });
		await r.drain();
		r.changed(text.replace("body text", "body text, edited twice"), { [KEY]: [ID] });
		await r.drain();
		expect.soft(r.claims(), "no claim while the block is the one refused").toBe(1);
		expect.soft(r.notices.length, "told once").toBe(1);
		expect.soft(r.onDisk(), "nothing written").toEqual([]);
	});

	it("a key in the text the claim cannot swap, with Obsidian's read missing it: no claim until the text changes", async () => {
		const text = note(["---", FLOW, "---", "body text"]);
		const r = await refused("Held.md", text, { [KEY]: [ID] });
		r.changed(text, {});
		await r.drain();
		expect.soft(r.claims(), "no claim while the text is the one refused").toBe(1);
		expect.soft(r.onDisk(), "nothing written while the text is the one refused").toEqual([]);
		r.changed(text.replace(FLOW, PLAIN), { [KEY]: ID });
		await r.drain();
		expect.soft(r.claims(), "the claim ran once the text changed").toBe(2);
		expect.soft(r.onDisk(), "the stroke drawn is written under the note's id").toEqual(["s1"]);
	});
});

describe("a key only Obsidian's cache held", () => {
	const text = note(["---", "tags: a", "---", "Body."]);

	it("the cache drops it with the text unchanged: the frontmatter check claims once and the stroke is written", async () => {
		const r = await refused("Stale.md", text, { tags: "a", [KEY]: ID });
		r.changed(text, { tags: "a" });
		await r.drain();
		expect.soft(r.claims(), "the claim ran again, once").toBe(2);
		expect.soft(r.onDisk(), "the stroke drawn is written").toEqual(["s1"]);
		expect.soft(r.text(), "the note now holds an id key").toContain(`${KEY}:`);
	});

	it("the cache keeps it: no claim at any check or on any timer, told once, nothing written", async () => {
		const r = await refused("Kept.md", text, { tags: "a", [KEY]: ID });
		for (let i = 0; i < 3; i++) {
			r.changed(text, { tags: "a", [KEY]: ID });
			await r.drain();
		}
		await vi.advanceTimersByTimeAsync(5 * 60_000);
		expect.soft(r.claims(), "no claim after the refused one").toBe(1);
		expect.soft(r.notices.length, "told once").toBe(1);
		expect.soft(r.onDisk(), "nothing written").toEqual([]);
	});
});

/** Obsidian's read of a block it cannot parse, and of one holding only blank and comment lines: no frontmatter. */
const NO_FRONTMATTER = undefined as unknown as Record<string, unknown>;

/** Counts the note reads the frontmatter check makes. */
function countReads(): () => number {
	let n = 0;
	const real = inlineInk.retryRefusedClaim.bind(inlineInk);
	vi.spyOn(inlineInk, "retryRefusedClaim").mockImplementation((...args: Parameters<typeof real>) => {
		const [p, read, ...rest] = args;
		return real(
			p,
			read &&
				(() => {
					n++;
					return read();
				}),
			...rest
		);
	});
	return () => n;
}

describe("a refused claim, then the block left empty or holding only comments: the next check claims once", () => {
	const empty = note(["---", "---", "Body."]);
	const comment = note(["---", "# note", "---", "Body."]);
	const cases: Array<[string, string, Record<string, unknown>, string]> = [
		["Obsidian cannot read the block, then it is emptied", note(["---", "tags: [a", "---", "Body."]), NO_FRONTMATTER, empty],
		["Obsidian cannot read the block, then only a comment is left", note(["---", "tags: [a", "---", "Body."]), NO_FRONTMATTER, comment],
		[
			"Obsidian cannot read the block, CRLF, then it is emptied",
			note(["---", "tags: [a", "---", "Body."], "\r\n"),
			NO_FRONTMATTER,
			note(["---", "---", "Body."], "\r\n"),
		],
		["an id key the claim cannot swap, then the key line is deleted", note(["---", FLOW, "---", "Body."]), { [KEY]: [ID] }, empty],
		[
			"an id key the claim cannot swap, a space after the fence, then the key line is deleted",
			note(["--- ", FLOW, "---", "Body."]),
			{ [KEY]: [ID] },
			note(["--- ", "---", "Body."]),
		],
		[
			"an id key the claim cannot swap, CRLF, then only a comment is left",
			note(["---", FLOW, "---", "Body."], "\r\n"),
			{ [KEY]: [ID] },
			note(["---", "# note", "---", "Body."], "\r\n"),
		],
		["a key only Obsidian's cache held, on an empty block", empty, { [KEY]: ID }, empty],
		["a key only Obsidian's cache held, on a block with only a comment", comment, { [KEY]: ID }, comment],
		["a key only Obsidian's cache held, a space after the fence", note(["--- ", "---", "Body."]), { [KEY]: ID }, note(["--- ", "---", "Body."])],
		["a key only Obsidian's cache held, then the block's one line is deleted", note(["---", "tags: a", "---", "Body."]), { tags: "a", [KEY]: ID }, empty],
	];
	cases.forEach(([name, before, reads, after], i) => {
		it(name, async () => {
			const r = await refused(`emptied-${i}.md`, before, reads);
			r.changed(after, NO_FRONTMATTER);
			await r.drain();
			expect.soft(r.claims(), "the next check claimed").toBe(2);
			expect.soft(r.onDisk(), "the stroke held is in the note's ink file").toEqual(["s1"]);
			expect.soft(r.text(), "the note now holds an id key").toContain(`${KEY}:`);
			r.changed(r.text(), NO_FRONTMATTER);
			await r.drain();
			expect.soft(r.claims(), "claimed once").toBe(2);
		});
	});
});

describe("a block Obsidian still cannot read, edited but not emptied: no claim and no second notice", () => {
	const cases: Array<[string, string, Record<string, unknown>, (i: number) => string]> = [
		["Obsidian cannot read the block", note(["---", "tags: [a", "---", "Body."]), NO_FRONTMATTER, (i) => note(["---", `tags: [a, ${i}`, "---", "Body."])],
		["an id key the claim cannot swap", note(["---", FLOW, "---", "Body."]), { [KEY]: [ID] }, (i) => note(["---", FLOW, `tags: [${i}`, "---", "Body."])],
		[
			"a key only Obsidian's cache held",
			note(["---", "tags: a", "---", "Body."]),
			{ tags: "a", [KEY]: ID },
			(i) => note(["---", `tags: [a, ${i}`, "---", "Body."]),
		],
	];
	cases.forEach(([name, before, reads, edit], i) => {
		it(name, async () => {
			const r = await refused(`broken-${i}.md`, before, reads);
			for (let n = 0; n < 3; n++) {
				r.changed(edit(n), NO_FRONTMATTER);
				await r.drain();
			}
			expect.soft(r.claims(), "no claim after the refused one").toBe(1);
			expect.soft(r.notices.length, "told once").toBe(1);
			expect.soft(r.onDisk(), "nothing written").toEqual([]);
		});
	});
});

describe("a closing fence ending in spaces, and a later --- line in the body", () => {
	const refusals: Array<[string, string, Record<string, unknown>]> = [
		["Obsidian cannot read the block", note(["---", "tags: [a", "---", "Body."]), NO_FRONTMATTER],
		["an id key the claim cannot swap", note(["---", FLOW, "---", "Body."]), { [KEY]: [ID] }],
		["a key only Obsidian's cache held", note(["---", "tags: a", "---", "Body."]), { tags: "a", [KEY]: ID }],
	];
	const blocks: Array<[string, string]> = [
		["nothing between the fences", note(["---", "---  ", "Body.", "---", "More."])],
		["a comment between the fences", note(["---", "# note", "---  ", "Body.", "---", "More."])],
		["a blank line between the fences", note(["---", "", "---  ", "Body.", "---", "More."])],
	];
	refusals.forEach(([name, before, reads], i) => {
		blocks.forEach(([block, after], j) => {
			it(`${name}, then ${block}: the claim would refuse again, so no claim and no second notice`, async () => {
				const r = await refused(`hr-${i}-${j}.md`, before, reads);
				for (let n = 0; n < 3; n++) {
					r.changed(after, NO_FRONTMATTER);
					await r.drain();
				}
				expect.soft(r.claims(), "no claim after the refused one").toBe(1);
				expect.soft(r.notices.length, "told once").toBe(1);
				expect.soft(r.onDisk(), "nothing written").toEqual([]);
			});
		});
	});

	it("with no later --- line the block is empty: the next check claims once", async () => {
		const r = await refused("hr-none.md", note(["---", FLOW, "---", "Body."]), { [KEY]: [ID] });
		r.changed(note(["---", "# note", "---  ", "Body."]), NO_FRONTMATTER);
		await r.drain();
		expect.soft(r.claims(), "the next check claimed").toBe(2);
		expect.soft(r.onDisk(), "the stroke held is in the note's ink file").toEqual(["s1"]);
	});
});

describe("a block left empty with no line between its fences, and a later fence line in the body: the next check claims once", () => {
	const refusals: Array<[string, string, Record<string, unknown>]> = [
		["Obsidian cannot read the block", note(["---", "tags: [a", "---", "Body."]), NO_FRONTMATTER],
		["an id key the claim cannot swap", note(["---", FLOW, "---", "Body."]), { [KEY]: [ID] }],
		["a key only Obsidian's cache held", note(["---", "tags: a", "---", "Body."]), { tags: "a", [KEY]: ID }],
	];
	const blocks: Array<[string, string]> = [
		["a space after the opening fence and a later --- line", note(["--- ", "---", "Body.", "---", "More."])],
		["a space after the opening fence and a later --- line, CRLF", note(["--- ", "---", "Body.", "---", "More."], "\r\n")],
		["plain fences and a later line of --- and spaces", note(["---", "---", "Body.", "---  ", "More."])],
	];
	refusals.forEach(([name, before, reads], i) => {
		blocks.forEach(([block, after], j) => {
			it(`${name}, then ${block}`, async () => {
				const r = await refused(`later-fence-${i}-${j}.md`, before, reads);
				r.changed(after, NO_FRONTMATTER);
				await r.drain();
				expect.soft(r.claims(), "the next check claimed").toBe(2);
				expect.soft(r.onDisk(), "the stroke held is in the note's ink file").toEqual(["s1"]);
				expect.soft(r.text(), "the note now holds an id key").toContain(`${KEY}:`);
				expect.soft(r.text(), "the body's later line is kept").toContain("More.");
				r.changed(r.text(), NO_FRONTMATTER);
				await r.drain();
				expect.soft(r.claims(), "claimed once").toBe(2);
				expect.soft(r.notices.length, "told once").toBe(1);
			});
		});
	});
});

describe("an empty block with no line between its fences, and a later --- line in the body", () => {
	const cases: Array<[string, string]> = [
		["LF", note(["---", "---", "Body.", "---", "More."])],
		["CRLF", note(["---", "---", "Body.", "---", "More."], "\r\n")],
	];
	for (const [name, text] of cases) {
		it(`the first stroke claims and is saved, ${name}`, async () => {
			const path = `empty-rule-${name}.md`;
			const r = rig(path, text, NO_FRONTMATTER);
			await inlineInk.ensureLoaded(path);
			inlineInk.commit(path, stroke("s1"));
			await r.drain();
			expect.soft(r.claims(), "one claim").toBe(1);
			expect.soft(r.notices, "no notice").toEqual([]);
			expect.soft(r.onDisk(), "the stroke is in the note's ink file").toEqual(["s1"]);
			expect.soft(r.text(), "the note now holds an id key").toContain(`${KEY}:`);
			expect.soft(r.text(), "the body's later line is kept").toContain("More.");
		});
	}

	it("a refused claim, then the block left that way: the next check claims once", async () => {
		const r = await refused("empty-rule-retry.md", note(["---", FLOW, "---", "Body.", "---", "More."]), { [KEY]: [ID] });
		r.changed(note(["---", "---", "Body.", "---", "More."]), NO_FRONTMATTER);
		await r.drain();
		expect.soft(r.claims(), "the next check claimed").toBe(2);
		expect.soft(r.onDisk(), "the stroke held is in the note's ink file").toEqual(["s1"]);
		r.changed(r.text(), NO_FRONTMATTER);
		await r.drain();
		expect.soft(r.claims(), "claimed once").toBe(2);
	});

	it("a block not empty that Obsidian cannot read, with a later --- line: refused and told once, the note untouched", async () => {
		const text = note(["---", "tags: [a", "---", "Body.", "---", "More."]);
		const r = await refused("broken-rule.md", text, NO_FRONTMATTER);
		expect(r.text(), "the note is as it was").toBe(text);
	});
});

describe("the frontmatter check reads a note only while its claim is refused", () => {
	it("a note whose claim went through: no read on any check", async () => {
		const text = note(["---", "tags: a", "---", "Body."]);
		const r = rig("Claimed.md", text, { tags: "a" });
		await inlineInk.ensureLoaded("Claimed.md");
		inlineInk.commit("Claimed.md", stroke("s1"));
		await r.drain();
		expect(r.claims(), "premise: the claim went through").toBe(1);
		expect(r.onDisk(), "premise: the stroke is written").toEqual(["s1"]);
		const reads = countReads();
		r.changed(r.text(), NO_FRONTMATTER);
		await r.drain();
		r.changed(r.text(), { tags: "a" });
		await r.drain();
		expect(reads(), "no read of the note's text").toBe(0);
	});
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("obsidian", async (importOriginal) => {
	const actual = (await importOriginal()) as Record<string, unknown>;
	return {
		...actual,
		normalizePath: (p: string) => p.replace(/\\/g, "/").replace(/\/+/g, "/"),
		Notice: class {
			hide(): void {
			}
		},
	};
});

import HandwritingPlugin from "../main";
import { inlineInk } from "../inline/InkOverlay";
import { PageStore } from "../persistence/PageStore";
import { FakeAdapter } from "../persistence/FakeAdapter";
import { isSafePageId, type PageData } from "../model/PageData";
import { parseMarkdownPage } from "../model/MarkdownPage";
import { reassignMarkdown } from "../inline/InlineClaim";
import { setDiagnosticsEnabled } from "./DiagSwitch";
import { clearInlinePenTrace, formatInlinePenTrace } from "../inline/InlinePenRouterTrace";

const ID = "a1b2c3d4-0000-4000-8000-0000000000c1";
const NEW = "a1b2c3d4-0000-4000-8000-0000000000d9";
const EOLS: [label: string, eol: string][] = [
	["LF", "\n"],
	["CRLF", "\r\n"],
];
const block = (eol: string, lines: string[]): string => ["---", ...lines, "---", "body text", ""].join(eol);
const note = (id: string): string => block("\n", [`handwriting-page-id: ${id}`]);
const FORMS: [label: string, lines: string[]][] = [
	["double-quoted key", ["title: A", `"handwriting-page-id": ${ID}`, "tags: [a, b]"]],
	["single-quoted key", ["title: A", `'handwriting-page-id': ${ID}`, "tags: [a, b]"]],
	["indented key", [`  handwriting-page-id: ${ID}`]],
	["indented block", ["  title: A", `  handwriting-page-id: ${ID}`, "  tags: [a, b]"]],
	["quoted key, quoted value, comment", [`"handwriting-page-id": "${ID}"   # kept`]],
	["space before the colon", ["title: A", `handwriting-page-id : ${ID}`]],
];
const HARD: [label: string, lines: string[]][] = [
	["escaped key", [`"handwriting\\x2dpage-id": ${ID}`]],
	["value in a flow list", [`"handwriting-page-id": [${ID}]`]],
];
const NOT_ID: [label: string, lines: string[]][] = [
	["nested under a parent", ["meta:", `  handwriting-page-id: ${ID}`]],
	["a comment", [`# handwriting-page-id: ${ID}`, "tags: a"]],
	["another key", [`"other-page-id": ${ID}`]],
];
const NEWER: [label: string, lines: string[]][] = [
	["quoted version, plain id", [`"handwriting-version": 99`, `handwriting-page-id: ${ID}`]],
	["quoted version, quoted id", [`'handwriting-version': 99`, `"handwriting-page-id": ${ID}`]],
	["indented version and id", ["  handwriting-version: 99", `  handwriting-page-id: ${ID}`]],
];
const KEY = /^\s*["']?handwriting-page-id["']?\s*:\s*["']?([^\s"']+)/m;

function rig() {
	const fake = new FakeAdapter();
	const store = new PageStore({ vault: { adapter: fake } } as never, ".handwriting", () => 5_000_000);
	const notes = new Map<string, string>();
	const indexed = new Map<string, string | null>();
	const pinned = new Map<string, string | null>();
	const readId = (path: string, text: string): string | null => (pinned.has(path) ? pinned.get(path)! : KEY.exec(text)?.[1] ?? null);
	inlineInk.attachHost({
		readPageId: (p: string) => indexed.get(p) ?? null,
		claimId: async (_p: string, proposed: string) => ({ pageId: proposed }),
		loadSidecar: (id: string) => store.load(id),
		scheduleSidecar: (id: string, p: PageData) => store.schedule(id, p),
		scheduleSidecarNow: (id: string, p: PageData) => store.saveNow(id, p),
		prepareExternalAdoption: (id: string, outgoing: PageData) => store.prepareExternalAdoption(id, outgoing),
		acceptExternalAdoption: (prepared: never) => store.acceptExternalAdoption(prepared),
		notify: () => {},
	} as never);
	const files = new Map<string, { path: string; basename: string }>();
	const file = (path: string) => {
		let f = files.get(path);
		if (!f) {
			f = { path, basename: path.replace(/\.md$/, "") };
			files.set(path, f);
		}
		return f;
	};
	const self = Object.assign(Object.create(HandwritingPlugin.prototype) as object, {
		resolvingDuplicates: new Set<string>(),
		store,
		app: {
			vault: {
				getFileByPath: (p: string) => (notes.has(p) ? file(p) : null),
				process: async (f: { path: string }, fn: (data: string) => string) => {
					if (!notes.has(f.path)) throw new Error(`ENOENT: no such file, open '${f.path}'`);
					const before = notes.get(f.path)!;
					const next = fn(before);
					notes.set(f.path, next);
					if (next !== before) pinned.delete(f.path);
					indexed.set(f.path, readId(f.path, next));
					return next;
				},
			},
			metadataCache: {
				getFileCache: (f: { path: string }) => ({ frontmatter: notes.get(f.path)?.startsWith("---") ? {} : undefined }),
				getCache: (p: string) => ({ frontmatter: indexed.get(p) ? { "handwriting-page-id": indexed.get(p) } : {} }),
			},
		},
		pageIds: { register: () => ({ kind: "registered" }), snapshot: () => ({}), owner: () => undefined, transfer: vi.fn() },
		declaimLater: vi.fn(),
		resolveDuplicate: vi.fn(async () => {}),
		pageIdWatchReady: false,
		settings: { cameras: {}, pageOwners: {} },
		settingsDirty: false,
		settingsTimer: null,
		flushSettings: async () => {},
	});
	const proto = HandwritingPlugin.prototype as unknown as {
		resolveDuplicate: (copy: string, id: string, owner: string) => Promise<void>;
	};
	return {
		notes,
		indexed,
		resolve: (copy: string, id: string, owner: string) => proto.resolveDuplicate.call(self, copy, id, owner),
		put: (path: string, text: string, obsidianReads?: string | null) => {
			notes.set(path, text);
			if (obsidianReads !== undefined) pinned.set(path, obsidianReads);
			indexed.set(path, readId(path, text));
		},
	};
}

const endRow = (): string =>
	formatInlinePenTrace()
		.split("\n")
		.map((line) => /ms {2}duplicate-repair .*\) {2}(.*)$/.exec(line)?.[1])
		.filter((s): s is string => s !== undefined)
		.at(-1) ?? "";

beforeEach(() => {
	vi.useFakeTimers();
	vi.stubGlobal("window", globalThis);
	setDiagnosticsEnabled(true);
	clearInlinePenTrace();
});
afterEach(() => {
	setDiagnosticsEnabled(false);
	clearInlinePenTrace();
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

describe("a copy whose id key is quoted or indented, given a new id", () => {
	for (const [form, lines] of FORMS) {
		for (const [eolLabel, eol] of EOLS) {
			const text = block(eol, lines);

			it(`${form}, ${eolLabel}: the id write swaps the id value and keeps every other byte`, () => {
				const r = reassignMarkdown(text, NEW);
				expect(r.changed, "the id write saw no id").toBe(true);
				expect(r.content, "bytes other than the id value changed").toBe(text.replace(ID, NEW));
			});

			it(`${form}, ${eolLabel}: the duplicate repair leaves the copy on its own id, every other byte equal`, async () => {
				const r = rig();
				const ORIG = `q/${form}.md`, COPY = `q/${form} 2.md`;
				r.put(ORIG, note(ID));
				r.put(COPY, text);
				expect(r.indexed.get(COPY), "premise: the id read sees the shared id").toBe(ID);
				await r.resolve(COPY, ID, ORIG);
				const copyId = r.indexed.get(COPY) ?? null;
				expect(copyId, `copy still on the original's ink file (end: ${endRow()})`).not.toBe(ID);
				expect(isSafePageId(copyId), "copy has no usable id").toBe(true);
				expect(r.notes.get(COPY), "bytes other than the id value changed").toBe(text.replace(ID, copyId!));
				expect(r.notes.get(ORIG), "the original was touched").toBe(note(ID));
				expect(inlineInk.isDuplicateLocked(COPY), "a repaired copy is locked").toBe(false);
			});
		}
	}

	for (const [form, lines] of HARD) {
		for (const [eolLabel, eol] of EOLS) {
			const text = block(eol, lines);
			it(`${form}, ${eolLabel}: the copy gets its own id with every other byte equal, or is locked untouched`, async () => {
				const r = rig();
				const ORIG = `h/${form}.md`, COPY = `h/${form} 2.md`;
				r.put(ORIG, note(ID));
				r.put(COPY, text, ID);
				await r.resolve(COPY, ID, ORIG);
				const after = r.notes.get(COPY)!;
				const end = endRow();
				if (after === text) {
					expect(end.startsWith("end: locked"), `copy left on the original's ink file, unlocked (end: ${end})`).toBe(true);
					expect(inlineInk.isDuplicateLocked(COPY), "the copy's record is not locked").toBe(true);
				} else {
					const at = text.indexOf(ID);
					const before = text.slice(0, at), rest = text.slice(at + ID.length);
					expect(after.startsWith(before) && after.endsWith(rest), "bytes other than the id value changed").toBe(true);
					const swapped = after.slice(before.length, after.length - rest.length);
					expect(swapped !== ID && isSafePageId(swapped), "the copy's id is not a new usable id").toBe(true);
					expect(inlineInk.isDuplicateLocked(COPY), "a repaired copy is locked").toBe(false);
				}
			});
		}
	}
});

describe("a copy whose plain id key puts a tag, anchor or alias before the shared id", () => {
	const VALUES: [label: string, lines: string[], value: string][] = [
		["a tag", [`handwriting-page-id: !!str ${ID}`], `!!str ${ID}`],
		["an anchor", [`handwriting-page-id: &a ${ID}   # kept`], `&a ${ID}`],
		["an alias", [`title: &a ${ID}`, "handwriting-page-id: *a"], "*a"],
	];
	for (const [form, lines, value] of VALUES) {
		for (const [eolLabel, eol] of EOLS) {
			it(`${form}, ${eolLabel}: the duplicate repair gives the copy its own id, every other byte equal`, async () => {
				const r = rig();
				const text = block(eol, lines);
				const ORIG = `t/${form}.md`, COPY = `t/${form} 2.md`;
				r.put(ORIG, note(ID));
				r.put(COPY, text, ID);
				await r.resolve(COPY, ID, ORIG);
				const after = r.notes.get(COPY)!;
				const copyId = parseMarkdownPage(after).pageId ?? null;
				expect(copyId, `copy still on the original's ink file (end: ${endRow()})`).not.toBe(ID);
				expect(isSafePageId(copyId), "copy has no usable id").toBe(true);
				const at = text.lastIndexOf(`handwriting-page-id: ${value}`) + "handwriting-page-id: ".length;
				expect(after, "bytes other than the id value changed").toBe(text.slice(0, at) + copyId + text.slice(at + value.length));
				expect(r.notes.get(ORIG), "the original was touched").toBe(note(ID));
				expect(inlineInk.isDuplicateLocked(COPY), "a repaired copy is locked").toBe(false);
			});
		}
	}
});

describe("a copy whose plain id key holds the shared id on later lines", () => {
	const SHAPES: [label: string, lines: string[]][] = [
		["folded block text", ["handwriting-page-id: >-", `  ${ID}`]],
		["literal block text", ["handwriting-page-id: |-   # kept short", `  ${ID}`]],
		["a value that starts on the next line", ["handwriting-page-id:", `  ${ID}`]],
		["a quoted value on the next line", ["handwriting-page-id:", "", `  "${ID}"`]],
		["a quote left open", [`handwriting-page-id: "${ID.slice(0, 8)}\\`, `  ${ID.slice(8)}"`]],
	];
	for (const [form, lines] of SHAPES) {
		for (const [eolLabel, eol] of EOLS) {
			const text = block(eol, ["title: A", ...lines, "# kept", "tags:", "  - a"]);
			const swapped = (id: string): string => block(eol, ["title: A", `handwriting-page-id: ${id}`, "# kept", "tags:", "  - a"]);

			it(`${form}, ${eolLabel}: the id write puts the new id on one line and keeps every other line`, () => {
				const r = reassignMarkdown(text, NEW);
				expect(r.changed, "the id write refused").toBe(true);
				expect(r.pageId).toBe(NEW);
				expect(r.content, "bytes outside that property's lines changed").toBe(swapped(NEW));
			});

			it(`${form}, ${eolLabel}: the duplicate repair gives the copy its own id, every other line equal`, async () => {
				const r = rig();
				const ORIG = `m/${form}.md`, COPY = `m/${form} 2.md`;
				r.put(ORIG, note(ID));
				r.put(COPY, text, ID);
				await r.resolve(COPY, ID, ORIG);
				const after = r.notes.get(COPY)!;
				const copyId = parseMarkdownPage(after).pageId ?? null;
				expect(copyId, `copy still on the original's ink file (end: ${endRow()})`).not.toBe(ID);
				expect(isSafePageId(copyId), "copy has no usable id").toBe(true);
				expect(after, "bytes outside that property's lines changed").toBe(swapped(copyId!));
				expect(r.indexed.get(COPY), "the id read after the repair").toBe(copyId);
				expect(r.notes.get(ORIG), "the original was touched").toBe(note(ID));
				expect(inlineInk.isDuplicateLocked(COPY), "a repaired copy is locked").toBe(false);
			});
		}
	}
});

describe("a copy with a newer handwriting-version in a quoted or indented key", () => {
	for (const [form, lines] of NEWER) {
		for (const [eolLabel, eol] of EOLS) {
			const text = block(eol, lines);

			it(`${form}, ${eolLabel}: the id write refuses and names the version`, () => {
				const r = reassignMarkdown(text, NEW);
				expect(r.changed, "the id write wrote a newer-format note").toBe(false);
				expect(r.futureVersion, "the newer version was not read").toBe(99);
				expect(r.content).toBe(text);
			});

			it(`${form}, ${eolLabel}: the duplicate repair locks the copy and leaves it byte-same`, async () => {
				const r = rig();
				const ORIG = `v/${form}.md`, COPY = `v/${form} 2.md`;
				r.put(ORIG, note(ID));
				r.put(COPY, text, ID);
				await r.resolve(COPY, ID, ORIG);
				expect(r.notes.get(COPY), "a newer-format note was written").toBe(text);
				expect(endRow(), "the copy was not locked as a newer format").toBe("end: locked: newer format");
				expect(inlineInk.isDuplicateLocked(COPY)).toBe(true);
			});
		}
	}
});

describe("a copy whose id Obsidian reads but the id write cannot change", () => {
	for (const [eolLabel, eol] of EOLS) {
		it(`escaped key, ${eolLabel}: the repair ends locked, naming the id not rewritten`, async () => {
			const r = rig();
			const text = block(eol, [`"handwriting\\x2dpage-id": ${ID}`]);
			r.put("t/escaped.md", note(ID));
			r.put("t/escaped 2.md", text, ID);
			await r.resolve("t/escaped 2.md", ID, "t/escaped.md");
			expect(r.notes.get("t/escaped 2.md"), "the copy was written").toBe(text);
			expect(endRow()).toBe("end: locked: id not rewritten");
			expect(inlineInk.isDuplicateLocked("t/escaped 2.md")).toBe(true);
		});
	}
});

describe("controls: a plain key, and lines that are not the page id", () => {
	for (const [eolLabel, eol] of EOLS) {
		it(`plain key, ${eolLabel}: the id write is byte-same as before`, () => {
			const text = block(eol, ["title: A", `handwriting-page-id: ${ID}`, "tags: [a, b]"]);
			const r = reassignMarkdown(text, NEW);
			expect(r.changed).toBe(true);
			expect(r.content).toBe(block(eol, ["title: A", `handwriting-page-id: ${NEW}`, "tags: [a, b]"]));
		});

		it(`plain key with a quoted value and a comment, ${eolLabel}: only the ID value changes`, () => {
			const text = block(eol, [`handwriting-page-id: "${ID}"   # kept`]);
			const r = reassignMarkdown(text, NEW);
			expect(r.changed).toBe(true);
			expect(r.content).toBe(text.replace(ID, NEW));
			expect(parseMarkdownPage(r.content).pageId).toBe(NEW);
		});

		it(`plain key after a byte-order mark, ${eolLabel}: only the ID value changes`, () => {
			const text = String.fromCharCode(0xfeff) + block(eol, [`handwriting-page-id: ${ID}`]);
			const r = reassignMarkdown(text, NEW);
			expect(r.changed).toBe(true);
			expect(r.content).toBe(text.replace(ID, NEW));
			expect(parseMarkdownPage(r.content).pageId).toBe(NEW);
		});

		it(`plain key, ${eolLabel}: the duplicate repair gives the copy its own id`, async () => {
			const r = rig();
			const text = block(eol, [`handwriting-page-id: ${ID}`]);
			r.put("p/plain.md", note(ID));
			r.put("p/plain 2.md", text);
			await r.resolve("p/plain 2.md", ID, "p/plain.md");
			const copyId = r.indexed.get("p/plain 2.md") ?? null;
			expect(copyId).not.toBe(ID);
			expect(isSafePageId(copyId)).toBe(true);
			expect(r.notes.get("p/plain 2.md")).toBe(text.replace(ID, copyId!));
		});

		it(`plain newer version, ${eolLabel}: the duplicate repair locks the copy as before`, async () => {
			const r = rig();
			const text = block(eol, ["handwriting-version: 99", `handwriting-page-id: ${ID}`]);
			r.put("p/newer.md", note(ID));
			r.put("p/newer 2.md", text);
			await r.resolve("p/newer 2.md", ID, "p/newer.md");
			expect(r.notes.get("p/newer 2.md")).toBe(text);
			expect(endRow()).toBe("end: locked: newer format");
		});

		for (const [form, lines] of NOT_ID) {
			it(`${form}, ${eolLabel}: the id write leaves the note alone`, () => {
				const text = block(eol, lines);
				const r = reassignMarkdown(text, NEW);
				expect(r.changed).toBe(false);
				expect(r.content).toBe(text);
			});
		}

		it(`an id key nested under a parent beside the top-level one, ${eolLabel}: only the top-level value is swapped`, async () => {
			const lines = ["meta:", `  handwriting-page-id: ${ID}`, `handwriting-page-id: ${ID}`];
			const text = block(eol, lines);
			const unit = reassignMarkdown(text, NEW);
			expect(unit.content).toBe(block(eol, ["meta:", `  handwriting-page-id: ${ID}`, `handwriting-page-id: ${NEW}`]));
			const r = rig();
			r.put("n/top.md", note(ID));
			r.put("n/top 2.md", text, ID);
			await r.resolve("n/top 2.md", ID, "n/top.md");
			const after = r.notes.get("n/top 2.md")!;
			const copyId = /^handwriting-page-id: (\S+)$/m.exec(after)?.[1] ?? null;
			expect(copyId).not.toBe(ID);
			expect(after).toBe(block(eol, ["meta:", `  handwriting-page-id: ${ID}`, `handwriting-page-id: ${copyId}`]));
			expect(inlineInk.isDuplicateLocked("n/top 2.md")).toBe(false);
		});

		it(`only a nested id key, Obsidian reading none, ${eolLabel}: no write and no lock`, async () => {
			const text = block(eol, ["meta:", `  handwriting-page-id: ${ID}`]);
			const r = rig();
			r.put("n/only.md", note(ID));
			r.put("n/only 2.md", text, null);
			await r.resolve("n/only 2.md", ID, "n/only.md");
			expect(r.notes.get("n/only 2.md")).toBe(text);
			expect(inlineInk.isDuplicateLocked("n/only 2.md")).toBe(false);
		});
	}
});

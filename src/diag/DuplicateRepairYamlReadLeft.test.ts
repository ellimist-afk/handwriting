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
import type { PageData } from "../model/PageData";
import { setDiagnosticsEnabled } from "./DiagSwitch";
import { clearInlinePenTrace, formatInlinePenTrace } from "../inline/InlinePenRouterTrace";

const ID = "a1b2c3d4-0000-4000-8000-0000000000c1";
const KEY = "handwriting-page-id";
const EOLS: [label: string, eol: string][] = [
	["LF", "\n"],
	["CRLF", "\r\n"],
];
const block = (eol: string, lines: string[]): string => ["---", ...lines, "---", "body text", ""].join(eol);
const note = (id: string): string => block("\n", [`${KEY}: ${id}`]);
const LEFT: [label: string, lines: string[]][] = [
	["an anchor a later line names", [`${KEY}: &a ${ID}`, "title: *a"]],
	["an alias whose anchor is set twice", [`title: &a ${ID}`, `other: &a ${ID}`, `${KEY}: *a`]],
	["an alias to an anchor on a list item", ["tags:", `  - &a ${ID}`, `${KEY}: *a`]],
	["a tag this read does not follow", [`${KEY}: !mine ${ID}`]],
	["a quote with an escape this read does not follow", [`${KEY}: "${ID.slice(0, 8)}\\x2d${ID.slice(9)}"`]],
	["a line that is no property after the value", [`${KEY}: !!str ${ID}`, "stray"]],
];

function rig() {
	const fake = new FakeAdapter();
	const store = new PageStore({ vault: { adapter: fake } } as never, ".handwriting", () => 5_000_000);
	const notes = new Map<string, string>();
	const indexed = new Map<string, string | null>();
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
					const next = fn(notes.get(f.path)!);
					notes.set(f.path, next);
					return next;
				},
			},
			metadataCache: {
				getFileCache: (f: { path: string }) => ({ frontmatter: notes.get(f.path)?.startsWith("---") ? {} : undefined }),
				getCache: (p: string) => ({ frontmatter: indexed.get(p) ? { [KEY]: indexed.get(p) } : {} }),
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
		resolve: (copy: string, id: string, owner: string) => proto.resolveDuplicate.call(self, copy, id, owner),
		put: (path: string, text: string, obsidianReads: string) => {
			notes.set(path, text);
			indexed.set(path, obsidianReads);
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

describe("a copy on the shared id in a shape its own bytes do not settle", () => {
	for (const [form, lines] of LEFT) {
		for (const [eolLabel, eol] of EOLS) {
			it(`${form}, ${eolLabel}: the duplicate repair writes nothing and locks the copy`, async () => {
				const r = rig();
				const text = block(eol, lines);
				const ORIG = `l/${form}.md`, COPY = `l/${form} 2.md`;
				r.put(ORIG, note(ID), ID);
				r.put(COPY, text, ID);
				await r.resolve(COPY, ID, ORIG);
				expect(r.notes.get(COPY), "the copy was written").toBe(text);
				expect(r.notes.get(ORIG), "the original was touched").toBe(note(ID));
				expect(endRow()).toBe("end: locked: id not rewritten");
				expect(inlineInk.isDuplicateLocked(COPY), "the copy is left unlocked on the original's ink").toBe(true);
			});
		}
	}
});

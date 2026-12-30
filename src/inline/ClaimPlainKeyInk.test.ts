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

import "../main";
import { parseMarkdownPage } from "../model/MarkdownPage";

const KEY = "handwriting-page-id";
const NOTE = "Synthetic.md";
const stroke = {
	id: "pen-one",
	tool: "pen",
	color: "#112244",
	width: 2,
	createdAt: 7,
	points: [
		{ x: 10, y: 10, pressure: 0.5, t: 0 },
		{ x: 40, y: 20, pressure: 0.75, t: 8 },
	],
	bbox: { x: 10, y: 10, width: 30, height: 10 },
};
type Kept = Pick<typeof stroke, "id" | "tool" | "color" | "width" | "points">;
const shape = (strokes: readonly Kept[]): Kept[] => strokes.map(({ id, tool, color, width, points }) => ({ id, tool, color, width, points }));
const drawn = shape([stroke]);

function readProperties(md: string): Record<string, unknown> | null {
	const rows = md.replace(/^\uFEFF/, "").split(/\r?\n/);
	if (rows[0]?.trimEnd() !== "---") return null;
	const out: Record<string, unknown> = {};
	let list: string[] | null = null;
	for (const row of rows.slice(1)) {
		if (row.trimEnd() === "---") return out;
		if (row.trim() === "" || row.trim().startsWith("#")) continue;
		const item = /^ +- (\S+)$/.exec(row);
		const property = /^([\w-]+):(?: +([\w-]+(?: [\w-]+)*))? *(?: #.*)?$/.exec(row);
		if (item && list) {
			list.push(item[1]!);
		} else if (property) {
			list = property[2] === undefined ? [] : null;
			out[property[1]!] = property[2] ?? list!;
		} else {
			return null;
		}
	}
	return null;
}

async function open(start: string, reads: Record<string, unknown> | null | undefined, files: [string, string][] = [], strict = false) {
	vi.resetModules();
	const { default: Plugin } = await import("../main");
	const { inlineInk } = await import("./InkOverlayRegistry");
	const { PageStore } = await import("../persistence/PageStore");
	const { FakeAdapter } = await import("../persistence/FakeAdapter");
	const { parsePage } = await import("../model/PageData");
	let text = start;
	const fake = new FakeAdapter();
	fake.dirs.add(".handwriting");
	fake.files = new Map(files);
	const store = new PageStore({ vault: { adapter: fake } } as never);
	const file = { path: NOTE, basename: "Synthetic", extension: "md" };
	const frontmatter = (): Record<string, unknown> | undefined => {
		if (text === start && reads !== undefined) return reads ?? undefined;
		if (strict) return readProperties(text) ?? undefined;
		const id = parseMarkdownPage(text).pageId;
		return id === undefined ? {} : { [KEY]: id };
	};
	const claims: string[] = [];
	const plugin = Object.assign(Object.create(Plugin.prototype) as object, {
		app: {
			vault: {
				adapter: fake,
				getFileByPath: (p: string) => (p === NOTE ? file : null),
				cachedRead: async () => text,
				process: async (_f: unknown, fn: (s: string) => string) => {
					text = fn(text);
					return text;
				},
			},
			metadataCache: {
				getFileCache: () => ({ frontmatter: frontmatter() }),
				getCache: () => ({ frontmatter: frontmatter(), sections: [{ type: "yaml" }] }),
			},
		},
		store,
		pdfStore: { parkedInk: () => false, settle: async () => true },
		flushSettings: async () => {},
		pageIds: { register: () => ({ kind: "registered" }) },
		pageIdWatchReady: false,
		badPageIds: new Set<string>(),
		checkOwnClaimLater: vi.fn(),
		persistOwners: vi.fn(),
		recentPageIdFor: () => null,
		declaimLater: vi.fn(),
	}) as unknown as {
		notePageId: (p: string) => unknown;
		claimNotePageId: (p: string, id: string) => Promise<unknown>;
		flushOnQuit: (q: { add: (fn: () => Promise<unknown>) => void }) => void;
		finishPersistence: () => Promise<void>;
	};
	inlineInk.attachHost({
		readPageId: (p: string) => plugin.notePageId(p),
		claimId: async (p: string, id: string) => {
			try {
				const r = await plugin.claimNotePageId(p, id);
				claims.push("ok");
				return r;
			} catch (err) {
				claims.push((err as Error).constructor.name);
				throw err;
			}
		},
		loadSidecar: (id: string) => store.load(id),
		scheduleSidecar: (id: string, page: never) => store.schedule(id, page),
		scheduleSidecarNow: (id: string, page: never) => store.saveNow(id, page),
		notify: () => {},
	} as never);
	const drain = async (): Promise<void> => {
		for (let i = 0; i < 6; i++) await vi.advanceTimersByTimeAsync(2000);
		await store.flush();
		for (let i = 0; i < 2; i++) await vi.advanceTimersByTimeAsync(2000);
	};
	expect(inlineInk.byPath.size).toBe(0);
	await inlineInk.ensureLoaded(NOTE);
	await drain();
	return {
		inlineInk,
		fake,
		claims,
		drain,
		text: () => text,
		read: () => shape([...inlineInk.strokes(NOTE)] as Kept[]),
		disk: () =>
			[...fake.files]
				.filter(([p]) => p.startsWith(".handwriting/") && p.endsWith(".json"))
				.flatMap(([p, v]) => shape(parsePage(v, p.slice(".handwriting/".length, -".json".length)).data.strokes as Kept[])),
		async quit(): Promise<void> {
			const tasks: Promise<unknown>[] = [];
			plugin.flushOnQuit({ add: (fn) => void tasks.push(fn()) });
			await vi.advanceTimersByTimeAsync(3100);
			await Promise.all(tasks);
			await plugin.finishPersistence();
		},
	};
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.stubGlobal("window", globalThis);
});
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

describe("the first stroke on a note whose plain id key holds a value that is not text", () => {
	const note = (line: string, title?: string): string => ["---", ...(title ? [title] : []), line, "---", "body", ""].join("\n");
	it.each([
		["a list", "[my page]", { [KEY]: ["my page"] }, undefined],
		["a map", "{a: b}", { [KEY]: { a: "b" } }, undefined],
		["an anchor", "&a my page", { [KEY]: "my page" }, undefined],
		["an alias", "*a", { title: "my page", [KEY]: "my page" }, "title: &a my page"],
		["a tag", "!!str my page", { [KEY]: "my page" }, undefined],
		["an empty block scalar", "|", { [KEY]: "" }, undefined],
		["an empty folded scalar", ">-", { [KEY]: "" }, undefined],
	])("%s: the id replaces only the value and the stroke is saved through quit and reopen", async (_name, value, reads, title) => {
		const before = note(`${KEY}: ${value}`, title);
		const a = await open(before, reads);
		expect(a.read()).toEqual([]);
		a.inlineInk.commit(NOTE, structuredClone(stroke) as never);
		await a.drain();
		expect(a.read(), "visible after drawing").toEqual(drawn);
		expect(a.claims, "the page id claim").toEqual(["ok"]);
		const id = parseMarkdownPage(a.text()).pageId!;
		expect(a.text(), "bytes other than the id value changed").toBe(note(`${KEY}: ${id}`, title));
		await a.quit();
		expect(a.disk(), "saved stroke at quit").toEqual(drawn);
		const b = await open(a.text(), undefined, [...a.fake.files]);
		expect(b.text(), "the note changed after reopen").toBe(note(`${KEY}: ${id}`, title));
		expect(b.claims, "a second claim after reopen").toEqual([]);
		expect(b.disk(), "saved stroke on disk after reopen").toEqual(drawn);
		expect(b.read(), "visible again after reopen").toEqual(drawn);
	});

	it("control: a note that already has a usable id is not written and its stroke is saved", async () => {
		const before = note(`${KEY}: safe-id-1`);
		const a = await open(before, { [KEY]: "safe-id-1" });
		a.inlineInk.commit(NOTE, structuredClone(stroke) as never);
		await a.drain();
		await a.quit();
		expect(a.claims).toEqual([]);
		expect(a.text()).toBe(before);
		expect(a.disk()).toEqual(drawn);
	});

	it("guard: a value Obsidian cannot read never reaches the id write, and the note is left as it was", async () => {
		const before = note(`${KEY}: @x`);
		const a = await open(before, null);
		a.inlineInk.commit(NOTE, structuredClone(stroke) as never);
		await a.drain();
		expect(a.claims.length).toBeGreaterThan(0);
		expect(a.claims.every((c) => c === "UnreadableFrontmatterError"), a.claims.join()).toBe(true);
		expect(a.text()).toBe(before);
	});
});

describe("the first stroke on a note whose plain id key holds a value that runs onto later lines", () => {
	const SHAPES: [name: string, lines: string[], reads: unknown][] = [
		["a list as the Properties editor writes it", [`${KEY}:`, "  - my page"], ["my page"]],
		["a list written at the key's own indent", [`${KEY}:`, "- my page"], ["my page"]],
		["literal block text", [`${KEY}: |`, "  my page"], "my page\n"],
		["folded block text", [`${KEY}: >-`, "  my", "  page"], "my page"],
		["block text with lines that read as comments", [`${KEY}: |`, "  # Title", "  my page", "  # end"], "# Title\nmy page\n# end\n"],
		["a list left open", [`${KEY}: [a,`, "  b]"], ["a", "b"]],
		["a list left open that goes on at the key's indent", [`${KEY}: [a,`, "b]"], ["a", "b"]],
		["a list left open before a comment", [`${KEY}: [a, # b`, "  c]"], ["a", "c"]],
		["a quote left open", [`${KEY}: "a`, '  b"'], "a b"],
		["plain text wrapped onto the next line", [`${KEY}: my page`, "  and more"], "my page and more"],
		["a value that starts on the next line", [`${KEY}:`, "  my page"], "my page"],
		["a map nested under the key", [`${KEY}:`, "  a: b"], { a: "b" }],
	];
	const ENDINGS: [name: string, eol: string][] = [
		["LF", "\n"],
		["CRLF", "\r\n"],
	];
	const page = (property: string[], eol: string): string => ["---", "title: tea", ...property, "tags:", "  - a", "---", "body", ""].join(eol);

	for (const [name, lines, value] of SHAPES) {
		for (const [ending, eol] of ENDINGS) {
			it(`${name}, ${ending}: the id line replaces that property's lines, Obsidian reads the id, and the stroke is saved through quit and reopen`, async () => {
				const before = page(lines, eol);
				const a = await open(before, { title: "tea", [KEY]: value, tags: ["a"] }, [], true);
				expect(a.read()).toEqual([]);
				a.inlineInk.commit(NOTE, structuredClone(stroke) as never);
				await a.drain();
				expect(a.read(), "visible after drawing").toEqual(drawn);
				expect(a.claims, "the page id claim").toEqual(["ok"]);
				const id = parseMarkdownPage(a.text()).pageId!;
				const after = page([`${KEY}: ${id}`], eol);
				expect(a.text(), "bytes outside that property's lines changed").toBe(after);
				expect(readProperties(a.text()), "what Obsidian reads after the write").toEqual({ title: "tea", [KEY]: id, tags: ["a"] });
				await a.quit();
				expect(a.disk(), "saved stroke at quit").toEqual(drawn);
				const b = await open(a.text(), undefined, [...a.fake.files], true);
				expect(b.text(), "the note changed after reopen").toBe(after);
				expect(b.claims, "a second claim after reopen").toEqual([]);
				expect(b.disk(), "saved stroke on disk after reopen").toEqual(drawn);
				expect(b.read(), "visible again after reopen").toEqual(drawn);
			});
		}
	}

	it("wrapped text whose first line is itself a usable id: that id is kept, the note is not written, and the stroke is saved under it, as before", async () => {
		const before = page([`${KEY}: my`, "  page"], "\n");
		const a = await open(before, { title: "tea", [KEY]: "my page", tags: ["a"] });
		a.inlineInk.commit(NOTE, structuredClone(stroke) as never);
		await a.drain();
		await a.quit();
		expect(a.claims).toEqual(["ok"]);
		expect(a.text()).toBe(before);
		expect([...a.fake.files.keys()]).toContain(".handwriting/my.json");
		expect(a.disk()).toEqual(drawn);
	});
});

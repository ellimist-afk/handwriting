// Recover ink lists a split note's hidden copy: the live file of a found note's page in an ink folder the store does not serve it from.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const seen = vi.hoisted(() => ({ opened: [] as unknown[], notices: [] as string[] }));
vi.mock("obsidian", async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	Modal: class {
		title = "";
		contentEl: unknown = null;
		constructor(readonly app: unknown) {}
		setTitle(text: string): this {
			this.title = text;
			return this;
		}
		open(): void {
			seen.opened.push(this);
		}
		close(): void {}
	},
	Notice: class {
		constructor(text: string) {
			seen.notices.push(text);
		}
	},
	Platform: { isDesktopApp: false, isMacOS: false },
}));
import { installFakeWindow } from "../../test/routerHarness";
import { ListingAdapter, listed, lookups, pageText, rowFor, runFind, snapshot, type FindInkLookups, type FindInkResult } from "../../test/recover/findHarness";
import { ReplaceDisk } from "../../test/recover/replaceHarness";
import { recoverRig, requireRecover } from "../../test/recover/recoverHarness";
import type { HandwritingPlugin } from "../main";
import { PageStore } from "../persistence/PageStore";
import { FakeDoc, FakeEl } from "../testUtils/fakeDom";
import { FindInkModal, openFindInk } from "./FindInkModal";

const F = ".handwriting";
const S = "handwriting";
const FOLDERS = [F, S];
const NOW = 9000;
const NOTE = "Lecture notes.md";

let undoWindow: () => void = () => {};
beforeEach(() => {
	undoWindow = installFakeWindow();
	vi.useFakeTimers();
	vi.spyOn(console, "warn").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
	seen.opened.length = 0;
	seen.notices.length = 0;
});
afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	undoWindow();
});

function replaceDisk(files: Record<string, string>): ReplaceDisk {
	const d = new ReplaceDisk();
	d.dirs.add(F);
	d.dirs.add(S);
	for (const [p, text] of Object.entries(files)) d.externalWrite(p, text);
	return d;
}

/** The plugin as openFindInk reads it: its vault over the disk, a real page store, the census naming the note's page id, nothing queued. */
function pluginOver(d: ReplaceDisk, store: PageStore, ids: Record<string, string>): HandwritingPlugin {
	const notes = Object.keys(ids).map((path) => ({ path, extension: "md", name: path, basename: path.replace(/\.md$/, "") }));
	return {
		app: {
			vault: { adapter: d, getMarkdownFiles: () => notes, getFileByPath: (p: string) => notes.find((n) => n.path === p) ?? null },
			loadLocalStorage: () => null,
			fileManager: { getNewFileParent: () => ({ path: "" }) },
			workspace: { getActiveFile: () => null },
		},
		store,
		pageIdWatchReady: true,
		recentPageIdFor: (file: { path: string }) => ids[file.path],
		pageIds: { owner: () => undefined, idsOf: (path: string) => (ids[path] !== undefined ? [ids[path]] : []) },
		pendingRecycle: new Set<string>(),
		declaimTimers: new Map<string, unknown>(),
		settings: { partDoneFollows: {} },
		pdfStore: { waitingDeletions: () => new Set<string>(), hasInk: () => false },
		pdfInk: new Map(),
		pdfIds: new Map(),
		pdfFiles: new Map(),
	} as unknown as HandwritingPlugin;
}

/** Runs openFindInk and draws the one list it opens: its rows' paths, buttons (Show file left out) and has-ink lines. */
async function openedList(plugin: HandwritingPlugin): Promise<{ rows: string[]; buttons: string[]; stops: string[] }> {
	await openFindInk(plugin);
	expect(seen.notices, "no notice: the census is ready").toEqual([]);
	expect(seen.opened, "one list opened").toHaveLength(1);
	const modal = seen.opened[0] as FindInkModal;
	expect(modal).toBeInstanceOf(FindInkModal);
	const content = new FakeEl("div", new FakeDoc());
	(modal as unknown as { contentEl: FakeEl }).contentEl = content;
	modal.onOpen();
	const all = (el: FakeEl): FakeEl[] => [...el.children].flatMap((c) => [c, ...all(c)]);
	return {
		rows: (modal as unknown as { result: FindInkResult }).result.rows.map((r) => r.path),
		buttons: all(content)
			.filter((e) => e.tagName === "button" && !e.classes.has("handwriting-recover-ink-show"))
			.map((b) => b.textContent),
		stops: all(content)
			.filter((e) => e.classes.has("handwriting-recover-ink-stop"))
			.map((e) => e.textContent),
	};
}

describe("a split note's hidden copy, through the plugin's own wiring", () => {
	it("two ink folders hold the note's page with different ink: one row, the copy the store does not serve, with the has-ink line and New note", async () => {
		const d = replaceDisk({ [`${F}/X.json`]: pageText("X", ["a1"]), [`${S}/X.json`]: pageText("X", ["b1"]) });
		const store = new PageStore({ vault: { adapter: d } } as never, F, () => NOW);
		const served = await store.resolvePath("X");
		expect(served, "precondition: the store serves the synced folder's copy of a real fork").toBe(`${S}/X.json`);
		const before = snapshot(d);
		const logAt = d.log.length;
		const screen = await openedList(pluginOver(d, store, { [NOTE]: "X" }));
		expect(screen.rows, "one row, the hidden copy; the served copy is never a row").toEqual([`${F}/X.json`]);
		expect(screen.stops, "the note has ink: his has-ink line").toEqual(["Lecture notes already has ink."]);
		expect(screen.buttons, "New note, no Restore").toEqual(["New note"]);
		expect(d.log.slice(logAt), "the list wrote, renamed or deleted nothing").toEqual([]);
		expect(snapshot(d), "the disk as it was").toEqual(before);
	});

	it("the page pinned to the other ink folder: the row is the configured folder's file, by the pin, not by the folder order", async () => {
		const d = replaceDisk({ [`${S}/X.json`]: pageText("X", ["b1"]) });
		const store = new PageStore({ vault: { adapter: d } } as never, F, () => NOW);
		expect(await store.resolvePath("X"), "precondition: the page is pinned to the other folder").toBe(`${S}/X.json`);
		d.externalWrite(`${F}/X.json`, pageText("X", ["b1", "f2"]));
		const fresh = new PageStore({ vault: { adapter: d } } as never, F, () => NOW);
		expect(await fresh.resolvePath("X"), "precondition: with no pin the configured folder's copy would be served").toBe(`${F}/X.json`);
		const before = snapshot(d);
		const screen = await openedList(pluginOver(d, store, { [NOTE]: "X" }));
		expect(screen.rows, "the configured folder's copy is the hidden one").toEqual([`${F}/X.json`]);
		expect(screen.stops).toEqual(["Lecture notes already has ink."]);
		expect(screen.buttons).toEqual(["New note"]);
		expect(snapshot(d), "the disk as it was").toEqual(before);
	});

	it("the served copy holds no ink: Restore shows beside New note, by the rule for every row", async () => {
		const d = replaceDisk({ [`${F}/X.json`]: pageText("X", []) });
		const store = new PageStore({ vault: { adapter: d } } as never, F, () => NOW);
		expect(await store.resolvePath("X"), "precondition: pinned to the empty copy").toBe(`${F}/X.json`);
		d.externalWrite(`${S}/X.json`, pageText("X", ["b1"]));
		const screen = await openedList(pluginOver(d, store, { [NOTE]: "X" }));
		expect(screen.rows).toEqual([`${S}/X.json`]);
		expect(screen.stops, "no has-ink line").toEqual([]);
		expect(screen.buttons).toEqual(["Restore", "New note"]);
	});
});

/** Lookups for note X found, the served copy given; `asked` collects the pages the find asked about. */
function servedLookups(served: string, pending: Record<string, "busy" | "wait"> = {}): FindInkLookups & { asked: string[] } {
	const asked: string[] = [];
	return {
		...lookups({ X: [NOTE] }, {}, pending),
		shownPath: async (id: string) => {
			asked.push(id);
			return served;
		},
		asked,
	} as FindInkLookups & { asked: string[] };
}

function listingDisk(files: Record<string, string>): ListingAdapter {
	const d = new ListingAdapter();
	d.dirs.add(F);
	d.dirs.add(S);
	for (const [p, text] of Object.entries(files)) d.externalWrite(p, text);
	return d;
}

describe("which hidden copies are rows", () => {
	const SERVED = pageText("X", ["a1"]);
	const cells: [what: string, hidden: string, pending: Record<string, "busy" | "wait">, row: boolean][] = [
		["holds ink the served copy does not", pageText("X", ["b1"]), {}, true],
		["is byte for byte the served copy", SERVED, {}, false],
		["holds no stroke, text box or picture", pageText("X", []), {}, false],
		["is held by a save", pageText("X", ["b1"]), { X: "busy" }, false],
		["is held by a wait", pageText("X", ["b1"]), { X: "wait" }, false],
	];
	it.each(cells)("a hidden copy that %s", async (what, hidden, pending, row) => {
		const d = listingDisk({ [`${F}/X.json`]: SERVED, [`${S}/X.json`]: hidden });
		const result = await runFind(d, FOLDERS, servedLookups(`${F}/X.json`, pending));
		expect(listed(result), what).toEqual(row ? [`${S}/X.json`] : []);
		if (row) {
			expect(rowFor(result, `${S}/X.json`), "a kept copy row of the note's page").toMatchObject({ where: "kept", kind: "split-copy", pageId: "X", notes: [NOTE], canPutBack: true, strokes: 1 });
		}
	});

	it("a page with one live file is not asked about, and is no row, as before", async () => {
		const d = listingDisk({ [`${S}/X.json`]: pageText("X", ["b1"]) });
		const look = servedLookups(`${F}/X.json`);
		expect(listed(await runFind(d, FOLDERS, look))).toEqual([]);
		expect(look.asked, "no store question for a page in one folder").toEqual([]);
	});
});

describe("New note on a hidden copy", () => {
	it("makes the new note from the hidden copy's ink and leaves both live files byte-same", async () => {
		const mod = await requireRecover();
		const d = listingDisk({ "A.md": "---\nhandwriting-page-id: X\n---\nwords\n", [`${F}/X.json`]: pageText("X", ["a1"]), [`${S}/X.json`]: pageText("X", ["h1", "h2"]) });
		const r = recoverRig(d, F, () => NOW, { notes: { X: ["A.md"] }, ids: ["page-n1"] });
		const pinned = await r.store.resolvePath("X");
		const hidden = pinned === `${F}/X.json` ? `${S}/X.json` : `${F}/X.json`;
		const look = { ...r.host.lookups, shownPath: (id: string) => r.store.resolvePath(id) } as FindInkLookups;
		const row = rowFor(await runFind(d, FOLDERS, look), hidden);
		expect(row, "precondition: the hidden copy's row").toMatchObject({ kind: "split-copy", notes: ["A.md"], canPutBack: true });
		const both = [`${F}/X.json`, `${S}/X.json`].map((p) => `${p} ${d.mtimes.get(p)} ${d.files.get(p)}`);
		const result = await mod.recoverRow(row, r.host);
		expect(result).toMatchObject({ recovered: true, path: "A.recover.md", pageId: "page-n1" });
		expect([`${F}/X.json`, `${S}/X.json`].map((p) => `${p} ${d.mtimes.get(p)} ${d.files.get(p)}`), "both live files byte-same").toEqual(both);
		const fresh = new PageStore({ vault: { adapter: d } }, F, () => NOW + 1000);
		expect((await fresh.load("page-n1"))?.data.strokes.map((s) => s.id), "the new note holds the hidden copy's ink").toEqual(JSON.parse(d.files.get(hidden) ?? "{}").strokes.map((s: { id: string }) => s.id));
	});
});

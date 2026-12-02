// The list openFindInk opens: no Restore on a row whose note holds ink; and Restore refuses when the note is renamed under its question.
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
import { deletedAskText, pageText, rowFor, runFind, snapshot } from "../../test/recover/findHarness";
import { ReplaceDisk, rig } from "../../test/recover/replaceHarness";
import type { HandwritingPlugin } from "../main";
import { PageStore } from "../persistence/PageStore";
import { FakeDoc, FakeEl } from "../testUtils/fakeDom";
import { FindInkModal, openFindInk } from "./FindInkModal";
import { replaceRow, type ReplaceHost } from "./ReplaceInk";

const F = ".handwriting";
const T = `${F}/trash`;
const FOLDERS = [F, "handwriting"];
const NOW = 9000;
const WIPE = `${T}/X-5000-wipe.json`;
const NOTE = "Lecture notes.md";
const BOX = { id: "t1", x: 1, y: 1, width: 100, z: 1 };
const CHANGED = "Ink has changed since you opened the list. Close and re-open the list to update.";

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

function disk(files: Record<string, string>): ReplaceDisk {
	const d = new ReplaceDisk();
	d.dirs.add(F);
	d.dirs.add(T);
	for (const [p, text] of Object.entries(files)) d.externalWrite(p, text);
	return d;
}

/** The plugin as openFindInk reads it: its vault over the disk, a real page store, the census naming the note's page id, nothing queued. */
function pluginOver(d: ReplaceDisk, ids: Record<string, string>): HandwritingPlugin {
	const notes = Object.keys(ids).map((path) => ({ path, extension: "md", name: path, basename: path.replace(/\.md$/, "") }));
	return {
		app: {
			vault: { adapter: d, getMarkdownFiles: () => notes, getFileByPath: (p: string) => notes.find((n) => n.path === p) ?? null },
			loadLocalStorage: () => null,
			fileManager: { getNewFileParent: () => ({ path: "" }) },
			workspace: { getActiveFile: () => null },
		},
		store: new PageStore({ vault: { adapter: d } } as never, F, () => NOW),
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

/** Runs openFindInk and draws the one list it opens: its rows' buttons (Show file left out) and has-ink lines. */
async function openedList(plugin: HandwritingPlugin): Promise<{ buttons: string[]; stops: string[] }> {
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
		buttons: all(content)
			.filter((e) => e.tagName === "button" && !e.classes.has("handwriting-recover-ink-show"))
			.map((b) => b.textContent),
		stops: all(content)
			.filter((e) => e.classes.has("handwriting-recover-ink-stop"))
			.map((e) => e.textContent),
	};
}

/** What the note's live page holds when the list opens, and whether Restore's rule counts it as ink. */
const STATES: [what: string, live: Record<string, string>, hasInk: boolean][] = [
	["strokes", { [`${F}/X.json`]: pageText("X", ["x1"]) }, true],
	["a text box", { [`${F}/X.json`]: pageText("X", [], { textBoxes: [BOX] } as never) }, true],
	["an unreadable page", { [`${F}/X.json`]: "{not a page" }, true],
	["an empty page", { [`${F}/X.json`]: pageText("X", []) }, false],
	["no page file yet", {}, false],
];

describe("openFindInk's has-ink check, through the plugin's own wiring", () => {
	it.each(STATES)("the note holds %s: the list it opens shows the has-ink line and hides Restore only when Restore would refuse", async (what, live, hasInk) => {
		const d = disk({ [WIPE]: pageText("X", ["a", "b"]), ...live });
		const before = snapshot(d);
		const logAt = d.log.length;
		const screen = await openedList(pluginOver(d, { [NOTE]: "X" }));
		expect(screen.stops, `${what}: the has-ink line`).toEqual(hasInk ? ["Lecture notes already has ink."] : []);
		expect(screen.buttons, `${what}: the buttons`).toEqual(hasInk ? ["New note"] : ["Restore", "New note"]);
		expect(d.log.slice(logAt), `${what}: the list wrote, renamed or deleted nothing`).toEqual([]);
		expect(snapshot(d), `${what}: the disk as it was`).toEqual(before);
	});
});

describe("Restore's question names the note", () => {
	it("the own note renamed while the question is up: Restore refuses with the changed line after the one question, writing nothing", async () => {
		const notes: Record<string, string[]> = { X: [NOTE] };
		const d = disk({ [WIPE]: pageText("X", ["a", "b"]), [`${F}/X.json`]: pageText("X", []) });
		const r = rig(d, F, () => NOW, {
			notes,
			answer: async () => {
				notes.X = ["Renamed.md"];
				return true;
			},
		});
		const row = rowFor(await runFind(d, FOLDERS, r.look), WIPE);
		const before = snapshot(d);
		const logAt = d.log.length;
		expect(await replaceRow(row, r.host as unknown as ReplaceHost)).toEqual({ replaced: false, reason: CHANGED });
		expect(r.asked, "one question, naming the note's old name").toEqual([deletedAskText(row.date, "Lecture notes")]);
		expect(d.log.slice(logAt), "nothing written, renamed or deleted").toEqual([]);
		expect(snapshot(d), "the disk as it was").toEqual(before);
	});
});

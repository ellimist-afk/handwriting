import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EditorState, type TransactionSpec } from "@codemirror/state";
import { history, undo } from "@codemirror/commands";
import { installFakeWindow } from "../../test/routerHarness";

const ui = vi.hoisted(() => {
	class El {
		text = "";
		cls = "";
		kids: El[] = [];
		onClick: (() => void) | null = null;
		focused = false;
		readonly win = { requestAnimationFrame: (): number => 0 };
		constructor(readonly tag: string, opts?: { text?: string; cls?: string }) {
			this.text = opts?.text ?? "";
			this.cls = opts?.cls ?? "";
		}
		createEl(tag: string, opts?: { text?: string; cls?: string }): El {
			const el = new El(tag, opts);
			this.kids.push(el);
			return el;
		}
		createDiv(opts?: { text?: string; cls?: string }): El {
			return this.createEl("div", opts);
		}
		setText(text: string): void {
			this.text = text;
		}
		empty(): void {
			this.kids = [];
		}
		addEventListener(type: string, fn: () => void): void {
			if (type === "click") this.onClick = fn;
		}
		focus(): void {
			this.focused = true;
		}
		all(tag: string): El[] {
			return this.kids.flatMap((k) => [...(k.tag === tag ? [k] : []), ...k.all(tag)]);
		}
	}
	const opened: Modal[] = [];
	class Modal {
		titleEl = new El("div");
		contentEl = new El("div");
		shown = false;
		constructor(readonly app: unknown) {}
		open(): void {
			this.shown = true;
			opened.push(this);
			this.onOpen();
		}
		close(): void {
			if (!this.shown) return;
			this.shown = false;
			this.onClose();
		}
		onOpen(): void {}
		onClose(): void {}
	}
	const notices: string[] = [];
	class Notice {
		constructor(text: string) {
			notices.push(text);
		}
	}
	return { El, Modal, opened, Notice, notices };
});

vi.mock("obsidian", async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	Modal: ui.Modal,
	Notice: ui.Notice,
}));

import { MarkdownView, Menu, TFile } from "obsidian";
import { BLOCK_INSERT_SEEN_KEY } from "./BlockInsertAsk";
import { canInsertBlock, insertHandwritingBlock, registerBlockMenu } from "./BlockInsert";
import { placeDraft } from "./BlockEmbedExtension";
import { clearDrafts } from "./BlockMake";
import type { HandwritingPlugin } from "../main";
import type { PageData } from "../model/PageData";
import { readSvgCopyMarker } from "../ink/SvgExport";
import { writeBlockPicturesOnSaves } from "./BlockSvgWiring";
import { BlockSvgWriter, type BlockSvgHost } from "./BlockSvgWriter";
import { inlineInk } from "../inline/InkOverlayRegistry";

const NOTE = "Notes/Note.md";
const BEFORE = "---\nhandwriting-page-id: nid\n---\nOne two\nthree\n\nAfter";

function fakeCm(doc: string, cursor: number) {
	const specs: TransactionSpec[] = [];
	const cm = {
		state: EditorState.create({ doc, extensions: [history()], selection: { anchor: cursor } }),
		specs,
		dispatch(spec: TransactionSpec) {
			specs.push(spec);
			cm.state = cm.state.update(spec).state;
		},
		contentDOM: { clientWidth: 640 },
		defaultLineHeight: 24,
		dom: { isConnected: true },
	};
	return cm;
}

class FakeView extends MarkdownView {
	constructor(
		public mode: "source" | "preview",
		public file: TFile | null,
		cm: ReturnType<typeof fakeCm> | null
	) {
		super(undefined as never);
		(this as unknown as { editor: unknown }).editor = cm ? { cm } : undefined;
	}
	getMode(): "source" | "preview" {
		return this.mode;
	}
}

function noteFile(path: string, extension = "md"): TFile {
	const f = new TFile() as unknown as { path: string; extension: string; name: string; parent: unknown };
	f.path = path;
	f.extension = extension;
	f.name = path.slice(path.lastIndexOf("/") + 1);
	f.parent = { children: [] };
	return f as unknown as TFile;
}

type Fail = "claim" | "save" | "picture" | "list" | null;

function blockIn(spec: TransactionSpec | undefined) {
	const effects = spec?.effects === undefined ? [] : [spec.effects].flat();
	return effects.find((e) => e.is(placeDraft))?.value as { pageId: string; from: number; page: PageData; draft: boolean } | undefined;
}

function fakePlugin(opts: { held?: string | null; fail?: Fail; seen?: boolean; ownerLag?: number } = {}) {
	const local = new Map<string, unknown>();
	if (opts.seen) local.set(BLOCK_INSERT_SEEN_KEY, true);
	const note = noteFile(NOTE);
	const files = new Map<string, string>();
	const calls: string[] = [];
	const menus: ((menu: Menu, editor: unknown, info: unknown) => void)[] = [];
	const owners = new Map<string, string>();
	if (opts.held) owners.set(opts.held, NOTE);
	let lag = 0;
	const saved = new Map<string, PageData>();
	const svgHost: BlockSvgHost = {
		noteForId: (noteId) => {
			if (lag === 0) return owners.get(noteId) ?? null;
			lag--;
			return null;
		},
		svgEmbedsOf: () => [],
		hasQueuedWrite: () => false,
		landedPage: (pageId) => (saved.has(pageId) ? { page: saved.get(pageId)!, stamp: "s1" } : null),
		exists: async (p) => files.has(p),
		read: async (p) => files.get(p) ?? "",
		stat: async (p) => (files.has(p) ? { mtime: 1, size: files.get(p)!.length } : null),
		create: async (p, text) => {
			calls.push(`picture ${p}`);
			if (opts.fail === "picture") throw new Error("planted picture");
			files.set(p, text);
		},
		modify: async (p, text) => void files.set(p, text),
	};
	const writer = new BlockSvgWriter(svgHost);
	const fileAt = (p: string): TFile | null => (p === NOTE ? note : files.has(p) ? noteFile(p, "svg") : null);
	const plugin = {
		app: {
			loadLocalStorage: (k: string) => (local.has(k) ? local.get(k) : null),
			saveLocalStorage: (k: string, v: unknown) => void local.set(k, v),
			workspace: {
				on: (name: string, fn: (menu: Menu, editor: unknown, info: unknown) => void) => {
					if (name === "editor-menu") menus.push(fn);
					return {};
				},
			},
			vault: {
				getFileByPath: fileAt,
				getAbstractFileByPath: fileAt,
				adapter: {
					list: async () => {
						if (opts.fail === "list") throw new Error("planted list");
						return { files: [], folders: [] };
					},
					exists: async () => opts.fail === "list",
				},
			},
			metadataCache: { fileToLinktext: (f: TFile & { path: string }) => f.path.slice(f.path.lastIndexOf("/") + 1) },
		},
		pageIds: {
			owner: (noteId: string) => {
				if (lag > 0) {
					lag--;
					return undefined;
				}
				return owners.get(noteId);
			},
		},
		store: {
			searchFolders: () => [".handwriting"],
			trashDirIn: (f: string) => `${f}/trash`,
			schedule: () => {
				throw new Error("Block insertion unexpectedly scheduled a write");
			},
			saveNow: async (pageId: string, page: PageData) => {
				calls.push(`save ${pageId}`);
				if (opts.fail === "save") throw new Error("planted save");
				saved.set(pageId, page);
			},
			hasQueuedWrite: () => false,
			latestUnlanded: () => null,
		},
		notePageId: () => opts.held ?? null,
		claimNotePageId: async (_path: string, proposed: string) => {
			calls.push(`claim ${proposed}`);
			if (opts.fail === "claim") throw new Error("planted claim");
			owners.set(proposed, NOTE);
			lag = opts.ownerLag ?? 0;
			return { pageId: proposed };
		},
		blockPictures: writer,
		registerEvent: () => {},
	};
	writeBlockPicturesOnSaves(plugin.store as never, writer, new Map());
	return { plugin: plugin as unknown as HandwritingPlugin, raw: plugin, local, calls, menus, note, files, writer, saved };
}

let restoreWindow: () => void;
let errors: unknown[][];
beforeEach(() => {
	restoreWindow = installFakeWindow();
	(globalThis as Record<string, unknown>).getComputedStyle = () => ({ paddingLeft: "0px", paddingRight: "0px", lineHeight: "24px" });
	ui.opened.length = 0;
	ui.notices.length = 0;
	errors = [];
	vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => void errors.push(args));
});
afterEach(() => {
	vi.restoreAllMocks();
	restoreWindow();
	clearDrafts();
});

function box() {
	const modal = ui.opened[ui.opened.length - 1]!;
	const buttons = modal.contentEl.all("button");
	return { modal, insert: buttons.find((b) => b.text === "Insert")!, cancel: buttons.find((b) => b.text === "Cancel")! };
}

function pinDraws(): void {
	let next = 0;
	vi.spyOn(globalThis.crypto, "getRandomValues").mockImplementation(((into: Uint32Array) => {
		into[0] = ++next;
		return into;
	}) as never);
}

const itemsOf = (menu: Menu): { title: string }[] => (menu as unknown as { items: { title: string }[] }).items;

describe("where it is offered", () => {
	it("Live Preview and Source offer it; Reading view, a non-Markdown file and no view do not", () => {
		const cm = fakeCm(BEFORE, 0);
		expect(canInsertBlock(new FakeView("source", noteFile(NOTE), cm))).toBe(true);
		expect(canInsertBlock(new FakeView("preview", noteFile(NOTE), cm))).toBe(false);
		expect(canInsertBlock(new FakeView("source", noteFile("Board.canvas", "canvas"), cm))).toBe(false);
		expect(canInsertBlock(new FakeView("source", null, cm))).toBe(false);
		expect(canInsertBlock({ getMode: () => "source", file: noteFile(NOTE), editor: { cm } })).toBe(false);
		expect(canInsertBlock(null)).toBe(false);
	});

	it("the right-click row is there in a Markdown editor, with those words, and only there", () => {
		const { plugin, menus } = fakePlugin({ seen: true });
		registerBlockMenu(plugin);
		expect(menus).toHaveLength(1);
		const cm = fakeCm(BEFORE, 0);
		const inEditor = new Menu();
		menus[0]!(inEditor, {}, new FakeView("source", noteFile(NOTE), cm));
		expect(itemsOf(inEditor).map((i) => i.title)).toEqual(["Insert handwriting block"]);
		for (const info of [new FakeView("preview", noteFile(NOTE), cm), { file: noteFile(NOTE) }, new FakeView("source", noteFile("x.canvas", "canvas"), cm)]) {
			const other = new Menu();
			menus[0]!(other, {}, info);
			expect(itemsOf(other)).toEqual([]);
		}
	});
});

describe("the first-time box", () => {
	it("opens on the first insert; Insert puts the block in, writes nothing and marks the vault's local storage", async () => {
		pinDraws();
		const { plugin, local, calls, files } = fakePlugin({ held: "nid" });
		const cm = fakeCm(BEFORE, BEFORE.indexOf("two"));
		const done = insertHandwritingBlock(plugin, new FakeView("source", noteFile(NOTE), cm));
		expect(ui.opened).toHaveLength(1);
		box().insert.onClick!();
		await done;
		expect(local.get(BLOCK_INSERT_SEEN_KEY)).toBe(true);
		expect(calls).toEqual([]);
		expect([...files.keys()]).toEqual([]);
		expect(cm.specs).toHaveLength(1);
		expect(blockIn(cm.specs[0])).toMatchObject({ pageId: "nid.block100001", from: BEFORE.indexOf("\nAfter"), draft: true });
		expect(cm.state.doc.toString()).toBe(BEFORE);
		expect(readSvgCopyMarker(files.get("Notes/Note.block100001.svg") ?? "")).toBeNull();
	});

	it.each(["Cancel", "close"] as const)("%s makes nothing: no page, no picture, no text, and the box shows next time", async (how) => {
		const { plugin, local, calls } = fakePlugin({ held: "nid" });
		const cm = fakeCm(BEFORE, 4);
		const done = insertHandwritingBlock(plugin, new FakeView("source", noteFile(NOTE), cm));
		if (how === "Cancel") box().cancel.onClick!();
		else box().modal.close();
		await done;
		expect(calls).toEqual([]);
		expect(cm.specs).toEqual([]);
		expect(local.has(BLOCK_INSERT_SEEN_KEY)).toBe(false);
		const again = insertHandwritingBlock(plugin, new FakeView("source", noteFile(NOTE), cm));
		expect(ui.opened).toHaveLength(2);
		box().modal.close();
		await again;
	});

	it("after an Insert the next insert has no box", async () => {
		const { plugin } = fakePlugin({ held: "nid", seen: true });
		await insertHandwritingBlock(plugin, new FakeView("source", noteFile(NOTE), fakeCm(BEFORE, 4)));
		expect(ui.opened).toHaveLength(0);
	});

	it("the mark is in the app's local storage only: window.localStorage and data.json are not touched", async () => {
		const winStore = { setItem: vi.fn(), getItem: vi.fn(() => null), removeItem: vi.fn() };
		(globalThis as Record<string, unknown>).localStorage = winStore;
		(window as unknown as Record<string, unknown>).localStorage = winStore;
		const { plugin, raw } = fakePlugin({ held: "nid" });
		const saveData = vi.fn();
		(raw as Record<string, unknown>).saveData = saveData;
		(raw as Record<string, unknown>).persistSettings = saveData;
		const done = insertHandwritingBlock(plugin, new FakeView("source", noteFile(NOTE), fakeCm(BEFORE, 4)));
		box().insert.onClick!();
		await done;
		expect(winStore.setItem).not.toHaveBeenCalled();
		expect(saveData).not.toHaveBeenCalled();
		delete (globalThis as Record<string, unknown>).localStorage;
	});

	it("title, one paragraph, the button row, Insert the call to action, Cancel focused, word for word", async () => {
		const { plugin } = fakePlugin({ held: "nid" });
		const done = insertHandwritingBlock(plugin, new FakeView("source", noteFile(NOTE), fakeCm(BEFORE, 4)));
		const { modal, insert, cancel } = box();
		expect(modal.titleEl.text).toBe("Insert handwriting block?");
		expect(modal.contentEl.all("p").map((p) => p.text)).toEqual([
			"Warning: inserting a handwriting block creates an SVG file in your vault for each block you insert.",
		]);
		expect(modal.contentEl.kids.filter((k) => k.cls === "modal-button-container")).toHaveLength(1);
		expect(insert.cls).toBe("mod-cta");
		expect(cancel.focused).toBe(true);
		expect(insert.focused).toBe(false);
		cancel.onClick!();
		await done;
	});

	it("a second ask while the box is open opens nothing", async () => {
		pinDraws();
		const { plugin, calls } = fakePlugin({ held: "asked-twice" });
		const one = fakeCm(BEFORE, 4);
		const two = fakeCm(BEFORE, 4);
		const first = insertHandwritingBlock(plugin, new FakeView("source", noteFile(NOTE), one));
		const second = insertHandwritingBlock(plugin, new FakeView("source", noteFile(NOTE), two));
		expect(ui.opened).toHaveLength(1);
		await second;
		box().insert.onClick!();
		await first;
		expect(one.specs.map((s) => blockIn(s)?.pageId)).toEqual(["asked-twice.block100001"]);
		expect(two.specs).toEqual([]);
		expect(calls).toEqual([]);
	});
});

describe("the step that puts the block in", () => {
	it("one step, kept apart in the history, with no change to the text: the note's text is the same bytes", async () => {
		pinDraws();
		const { plugin } = fakePlugin({ held: "one-step", seen: true });
		const cm = fakeCm(BEFORE, BEFORE.indexOf("three"));
		await insertHandwritingBlock(plugin, new FakeView("source", noteFile(NOTE), cm));
		expect(cm.specs).toHaveLength(1);
		expect(cm.specs[0]).not.toHaveProperty("changes");
		expect(cm.specs[0]).not.toHaveProperty("selection");
		expect(blockIn(cm.specs[0])?.pageId).toBe("one-step.block100001");
		expect(cm.state.doc.toString()).toBe(BEFORE);
		let state = cm.state;
		expect(undo({ state, dispatch: (tr) => (state = tr.state) })).toBe(false);
	});

	it("a second block in the same note takes the next number, with neither saved yet", async () => {
		pinDraws();
		const { plugin, calls } = fakePlugin({ held: "two-blocks", seen: true });
		const cm = fakeCm(BEFORE, 4);
		await insertHandwritingBlock(plugin, new FakeView("source", noteFile(NOTE), cm));
		await insertHandwritingBlock(plugin, new FakeView("source", noteFile(NOTE), cm));
		expect(cm.specs.map((s) => blockIn(s)?.pageId)).toEqual(["two-blocks.block100001", "two-blocks.block100002"]);
		expect(calls).toEqual([]);
	});
});

describe("a failed step", () => {
	it.each(["list", "size"] as const)("planted at %s: no block, no text, one console line naming the handwriting block, no notice", async (fail) => {
		const { plugin, writer } = fakePlugin({ held: "nid", fail: fail === "list" ? "list" : null, seen: true });
		const cm = fakeCm(BEFORE, 4);
		if (fail === "size") cm.contentDOM.clientWidth = 0;
		await insertHandwritingBlock(plugin, new FakeView("source", noteFile(NOTE), cm));
		await writer.idle();
		expect(cm.specs).toEqual([]);
		expect(cm.state.doc.toString()).toBe(BEFORE);
		expect(errors).toHaveLength(1);
		const line = String(errors[0]![0]);
		expect(line).toContain("handwriting block");
		expect(line).not.toContain("Error:");
		expect(ui.notices).toEqual([]);
	});
});

function claimShows(plugin: HandwritingPlugin, cm: ReturnType<typeof fakeCm>): void {
	const raw = plugin as unknown as { claimNotePageId: (p: string, id: string) => Promise<{ pageId: string }> };
	const claim = raw.claimNotePageId;
	raw.claimNotePageId = async (p, id) => {
		const r = await claim(p, id);
		cm.dispatch({ changes: { from: 0, insert: `---\nhandwriting-page-id: ${id}\n---\n` } });
		return r;
	};
}

describe("the block's size", () => {
	async function boxAfterInsert(fontRef: number | null, fontSize: string, lineHeight: string) {
		vi.spyOn(inlineInk, "fontRefPx").mockImplementation((path: string) => (path === NOTE ? fontRef : null));
		(globalThis as Record<string, unknown>).getComputedStyle = () => ({ paddingLeft: "0px", paddingRight: "0px", fontSize, lineHeight });
		const { plugin, saved } = fakePlugin({ held: "nid", seen: true });
		const cm = fakeCm("One\n", 0);
		await insertHandwritingBlock(plugin, new FakeView("source", noteFile(NOTE), cm));
		expect(saved.size, "nothing is saved by the insert").toBe(0);
		expect(cm.specs).toHaveLength(1);
		return blockIn(cm.specs[0])!.page.blockBox!;
	}

	const GOLD = (1 + Math.sqrt(5)) / 2;

	it("at font zoom 1.2 a new block still shows 3 rows at the full text width: its box is in note units", async () => {
		const box = await boxAfterInsert(16, "19.2px", "28.8px");
		expect(box.strip, "1.618 of the note's 24 px rows").toBeCloseTo(GOLD * 24, 6);
		expect(box.width - box.strip!).toBeCloseTo(640 / 1.2, 6);
		expect(box.height).toBeCloseTo(72, 6);
		expect((box.width - box.strip!) * 1.2).toBeCloseTo(640, 6);
		expect(box.height * 1.2).toBeCloseTo(3 * 28.8, 6);
	});

	it("a note that keeps no font size yet is at font zoom 1: the box is the strip and the editor's width by 3 of its rows", async () => {
		const box = await boxAfterInsert(null, "19.2px", "28.8px");
		expect(box.strip).toBeCloseTo(GOLD * 28.8, 6);
		expect(box.width - box.strip!).toBeCloseTo(640, 6);
		expect(box.height).toBeCloseTo(3 * 28.8, 6);
	});
});

describe("the note's id", () => {
	it("a note with no id is given none by the insert: no claim, no id line, and the block is numbered under an id of its own", async () => {
		pinDraws();
		const { plugin, calls } = fakePlugin({ held: null, seen: true });
		const cm = fakeCm("One\n", 0);
		claimShows(plugin, cm);
		await insertHandwritingBlock(plugin, new FakeView("source", noteFile(NOTE), cm));
		expect(errors).toEqual([]);
		expect(calls).toEqual([]);
		expect(cm.state.doc.toString()).toBe("One\n");
		expect(cm.specs).toHaveLength(1);
		expect(blockIn(cm.specs[0])!.pageId).toMatch(/^(?:[0-9a-f-]{36}|page-\d+-[a-z0-9]+)\.block100001$/);
	});

	it("a note whose frontmatter runs past 4096 characters gets its block under the frontmatter, with no id asked for", async () => {
		const { plugin, calls } = fakePlugin({ held: null, seen: true });
		const front = `---\nsummary: ${"x".repeat(5000)}\n---\n`;
		const cm = fakeCm(`${front}One\n`, 10);
		await insertHandwritingBlock(plugin, new FakeView("source", noteFile(NOTE), cm));
		expect(errors).toEqual([]);
		expect(calls).toEqual([]);
		expect(blockIn(cm.specs[0])!.from).toBe(front.length);
		expect(cm.state.doc.toString()).toBe(`${front}One\n`);
	});
});

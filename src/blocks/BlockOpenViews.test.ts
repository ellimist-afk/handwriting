import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HandwritingPlugin } from "../main";
import { inlineInk } from "../inline/InkOverlayRegistry";
import { registerPlacedBlockPictures } from "./BlockPlaceRead";

const NOTE = "Folder/Note.md", OTHER = "Folder/Other.md", ID = "n.block1", PICTURE = "Folder/Note.block1.svg";
const TEXT = "First paragraph.\n\nSecond paragraph.\n", SECOND = TEXT.indexOf("Second");

interface OpenView {
	view: { file: { path: string }; previewMode: { rerender: ReturnType<typeof vi.fn>; renderer?: { text: string; lastText: string | null } } };
	mode: "preview" | "source";
	shown: boolean;
	text: string;
	again(): number;
}

function vaultOf() {
	const places: Record<string, { pageId: string; from: number }[]> = { [NOTE]: [], [OTHER]: [] };
	const box = { width: 600, height: 72 }, events: Record<string, ((...args: never[]) => void)[]> = {}, unload: (() => void)[] = [], views: OpenView[] = [];
	const state = { picture: null as string | null, time: 1 }, images: { src: string }[] = [];
	let post: ((el: HTMLElement, ctx: unknown) => Promise<void>) | undefined, told: ((path: string) => void) | undefined;
	const on = (name: string, run: (...args: never[]) => void): void => void (events[name] ??= []).push(run);
	registerPlacedBlockPictures({
		registerMarkdownPostProcessor: (run: typeof post) => (post = run),
		register: (run: () => void) => void unload.push(run),
		registerEvent: () => {},
		store: { latestUnlanded: () => ({ blockBox: box }) },
		blockPlaced: {
			read: (path: string) => (places[path] ? { places: places[path], twice: [], unplaced: [] } : undefined),
			watch: (run: typeof told) => ((told = run), () => {}),
			ownPicture: async () => state.picture,
		},
		app: { workspace: { on, getLeavesOfType: () => views }, vault: { on, getFileByPath: (path: string) => (path === state.picture ? { path } : null), getResourcePath: (file: { path: string }) => `app://vault/${file.path}?${state.time}` }, metadataCache: {} },
	} as unknown as HandwritingPlugin);
	interface FakeImage { src: string; complete: boolean; naturalWidth: number; ownerDocument: unknown; setCssStyles(): void }
	const blank = (): FakeImage => ({ src: "", complete: true, naturalWidth: 600, ownerDocument: doc, setCssStyles: () => {} });
	const doc = { win: { createEl: blank } };
	const image = (src: string): { src: string } => {
		const img = { ...blank(), src };
		images.push(img);
		return img;
	};
	const draw = async (v: OpenView, sizer: object): Promise<void> => {
		for (const line of [0, 2]) {
			const holder = { createEl: (_tag: string, o: { attr: { src: string } }) => image(o.attr.src), appendChild: (img: { src: string }) => images.push(img) };
			const el = { isConnected: true, parentElement: null, firstChild: null, classList: { contains: () => false }, children: [], querySelector: () => null, createDiv: () => holder, insertBefore: () => {} };
			await post!(el as unknown as HTMLElement, { sourcePath: v.view.file.path, containerEl: sizer, getSectionInfo: () => ({ text: v.text, lineStart: line, lineEnd: line }) });
		}
	};
	return {
		box, state, images,
		open: async (path = NOTE): Promise<OpenView> => {
			const sizer = { closest: () => null, parentElement: null, children: [], ownerDocument: doc }, rerender = vi.fn(() => void draw(v, sizer));
			const v: OpenView = {
				view: { file: { path }, previewMode: { containerEl: { querySelector: () => sizer, isShown: () => v.shown }, rerender }, getMode: () => v.mode, getViewData: () => v.text } as unknown as OpenView["view"],
				mode: "preview", shown: true, text: TEXT, again: () => rerender.mock.calls.length,
			};
			views.push(v);
			await draw(v, sizer);
			return v;
		},
		place: (now: { pageId: string; from: number }[], path = NOTE): void => {
			places[path] = now;
			told?.(path);
		},
		emit: (name: string, ...args: unknown[]): void => (events[name] ?? []).forEach((run) => (run as (...a: unknown[]) => void)(...args)),
		unload: (): void => unload.forEach((run) => run()),
	};
}

const settle = (ms = 0): Promise<unknown> => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance", "Date"] });
	vi.stubGlobal("window", globalThis);
	vi.spyOn(inlineInk, "blockPlaces").mockReturnValue([]);
});
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe("a Reading view that shows is drawn again", () => {
	it("once, a second after a block goes in, after it moves in the same text, and after it goes out", async () => {
		const vault = vaultOf(), v = await vault.open();
		const counts: number[] = [];
		for (const now of [[{ pageId: ID, from: SECOND }], [{ pageId: ID, from: 0 }], []]) {
			vault.place(now);
			await settle(999);
			counts.push(v.again());
			await settle(1);
			counts.push(v.again());
			await settle(5000);
		}
		expect([counts, v.again()]).toEqual([[0, 1, 1, 2, 2, 3], 3]);
	});

	it("once, a second after the last change, when the block's height changes again and again", async () => {
		const vault = vaultOf(), v = await vault.open();
		vault.place([{ pageId: ID, from: SECOND }]);
		await settle(5000);
		expect(v.again()).toBe(1);
		const at: number[] = [];
		for (let ms = 0; ms < 2500; ms += 100) {
			vault.box.height += 24;
			vault.emit("modify", { path: PICTURE });
			await settle(100);
			at.push(v.again() - 1);
		}
		expect(at, "while it grows, for two and a half seconds").toEqual(at.map(() => 0));
		await settle(899);
		expect(v.again() - 1, "just before the second is over").toBe(0);
		await settle(1);
		expect(v.again() - 1, "a second after the last change").toBe(1);
		await settle(5000);
		expect(v.again() - 1, "and once only").toBe(1);
	});

	it("at once when the block's first picture is written, and a second after that picture is written again with another height", async () => {
		const vault = vaultOf(), v = await vault.open();
		vault.place([{ pageId: ID, from: SECOND }]);
		await settle(5000);
		expect(v.again(), "for the block").toBe(1);
		vault.state.picture = PICTURE;
		vault.emit("create", { path: PICTURE });
		await settle(300);
		expect(v.again(), "for its first picture").toBe(2);
		vault.box.height += 24;
		vault.emit("modify", { path: PICTURE });
		await settle(999);
		expect(v.again(), "just before the second is over").toBe(2);
		await settle(1);
		expect(v.again(), "for the next one").toBe(3);
	});

	it("a second after the block's first picture is written, when it is being drawn again just then", async () => {
		const vault = vaultOf(), v = await vault.open();
		vault.place([{ pageId: ID, from: SECOND }]);
		await settle(1000);
		expect(v.again(), "for the block").toBe(1);
		vault.state.picture = PICTURE;
		vault.emit("create", { path: PICTURE });
		await settle(999);
		expect(v.again(), "just before the second is over").toBe(1);
		await settle(1);
		expect(v.again(), "for its picture").toBe(2);
	});

	it("once it has drawn the note's text as it is now, which it keeps as parsed", async () => {
		const vault = vaultOf(), v = await vault.open(), renderer = { text: `Typed.\n\n${TEXT}`, lastText: TEXT as string | null };
		const { previewMode } = v.view, seen: (string | null)[] = [];
		previewMode.renderer = renderer;
		previewMode.rerender.mockImplementation(() => {
			seen.push(renderer.lastText);
			renderer.lastText = null;
		});
		vault.place([{ pageId: ID, from: SECOND }]);
		await settle(3000);
		expect(v.again(), "its sections are those of the text before").toBe(0);
		renderer.lastText = renderer.text;
		await settle(100);
		expect([v.again(), seen, renderer.lastText]).toEqual([1, [renderer.text], renderer.text]);
	});

	it("after the note was renamed too", async () => {
		const vault = vaultOf(), v = await vault.open();
		v.view.file.path = "Folder/New.md";
		vault.emit("rename", { path: "Folder/New.md" }, NOTE);
		vault.place([{ pageId: ID, from: SECOND }], "Folder/New.md");
		await settle(1000);
		expect(v.again()).toBe(1);
	});
});

describe("a Reading view that does not show is drawn again when it next does", () => {
	it.each([
		["the tab was turned to editing", "layout-change", (v: OpenView, on: boolean): void => void (v.mode = on ? "preview" : "source")],
		["another tab is over it", "active-leaf-change", (v: OpenView, on: boolean): void => void (v.shown = on)],
	] as const)("%s", async (_name, event, show) => {
		const vault = vaultOf(), v = await vault.open();
		show(v, false);
		vault.place([{ pageId: ID, from: SECOND }]);
		vault.box.height += 24;
		vault.emit("modify", { path: PICTURE });
		await settle(5000);
		expect(v.again(), "while it does not show").toBe(0);
		show(v, true);
		vault.emit(event);
		await settle();
		expect(v.again(), "once it does").toBe(1);
		vault.emit(event);
		await settle(5000);
		expect(v.again(), "and once only").toBe(1);
	});

	it("not before the second is over, when it shows sooner", async () => {
		const vault = vaultOf(), v = await vault.open();
		v.mode = "source";
		vault.place([{ pageId: ID, from: SECOND }]);
		await settle(400);
		v.mode = "preview";
		vault.emit("layout-change");
		await settle(599);
		expect(v.again()).toBe(0);
		await settle(1);
		expect(v.again()).toBe(1);
	});
});

describe("a view is left alone", () => {
	it("when an edit of the text moves the block with it", async () => {
		const vault = vaultOf();
		vault.place([{ pageId: ID, from: SECOND }]);
		const v = await vault.open();
		v.text = `Typed.\n\n${TEXT}`;
		vault.place([{ pageId: ID, from: v.text.indexOf("Second") }]);
		await settle(5000);
		expect(v.again()).toBe(0);
	});

	it("when the block's picture is written again at the same height: each image of it takes the new address in its place", async () => {
		const vault = vaultOf();
		vault.state.picture = PICTURE;
		vault.place([{ pageId: ID, from: SECOND }]);
		const v = await vault.open(), hidden = await vault.open();
		hidden.mode = "source";
		const at = (time: number): string[] => [1, 2].map(() => `app://vault/${PICTURE}?${time}`);
		expect(vault.images.map((img) => img.src), "premise: one in each view").toEqual(at(1));
		vault.state.time = 2;
		vault.emit("modify", { path: PICTURE });
		await settle(5000);
		expect(vault.images.map((img) => img.src)).toEqual(at(2));
		expect([v.again(), hidden.again()]).toEqual([0, 0]);
	});

	it("when its note was renamed and the block, whose picture went with it, is written in: each image takes the new file's address", async () => {
		const vault = vaultOf(), NEW = "Folder/New.md", MOVED = "Folder/New.block1.svg";
		vault.state.picture = PICTURE;
		vault.place([{ pageId: ID, from: SECOND }]);
		const v = await vault.open();
		vault.place([{ pageId: ID, from: SECOND }], NEW);
		v.view.file.path = NEW;
		vault.emit("rename", { path: NEW }, NOTE);
		vault.state.picture = MOVED;
		for (const time of [2, 3]) {
			vault.state.time = time;
			vault.emit("modify", { path: MOVED });
			await settle(5000);
			expect(vault.images.map((img) => img.src)).toEqual([`app://vault/${MOVED}?${time}`]);
		}
		expect(v.again()).toBe(0);
	});

	it("when it was drawn after the change, or shows another note", async () => {
		const vault = vaultOf(), first = await vault.open(), other = await vault.open(OTHER);
		first.mode = "source";
		vault.place([{ pageId: ID, from: SECOND }]);
		const later = await vault.open();
		vault.emit("layout-change");
		await settle(5000);
		expect([later.again(), other.again()]).toEqual([0, 0]);
	});

	it("until it has the text the block was placed in: an edit in another pane reaches it later", async () => {
		const vault = vaultOf(), v = await vault.open(), editor = await vault.open();
		editor.mode = "source";
		editor.text = `Typed.\n\n${TEXT}`;
		vault.place([{ pageId: ID, from: editor.text.indexOf("Second") }]);
		await settle(3000);
		expect(v.again(), "its text is the old one").toBe(0);
		v.text = editor.text;
		await settle(1000);
		expect(v.again(), "its text is the new one").toBe(1);
	});

	it("once the plugin is unloaded", async () => {
		const vault = vaultOf(), v = await vault.open();
		vault.place([{ pageId: ID, from: SECOND }]);
		vault.unload();
		await settle(5000);
		expect(v.again()).toBe(0);
	});
});

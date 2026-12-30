import { afterEach, describe, expect, it, vi } from "vitest";
import type { HandwritingPlugin } from "../main";
import { inlineInk } from "../inline/InkOverlayRegistry";
import { BLOCK_PICTURE_ATTR, placeAtSection, registerPlacedBlockPictures } from "./BlockPlaceRead";

const NOTE = "Folder/Note.md";
const ID = "note-1.block1";
const PICTURE = "Folder/Note.block1.svg";
const OTHER = "Folder/Drawing.svg";
const FILES = [PICTURE, OTHER];

type Saved = { places: { pageId: string; from: number }[]; twice: string[]; unplaced: string[] };
type Node = { tag: string; attrs: Record<string, string>; kids: Node[]; style: Record<string, string> };

function sectionEl(): { el: HTMLElement; root: Node } {
	const make = (tag: string, attrs: Record<string, string> = {}): Node & Record<string, unknown> => {
		const n: Node & Record<string, unknown> = { tag, attrs: { ...attrs }, kids: [], style: {} };
		n.createEl = (t: string, o?: { attr?: Record<string, string> }) => {
			const c = make(t, o?.attr);
			n.kids.push(c);
			return c;
		};
		n.createDiv = (o?: { attr?: Record<string, string> }) => (n.createEl as (t: string, o?: unknown) => Node)("div", o);
		n.setCssStyles = (s: Record<string, string>) => Object.assign(n.style, s);
		return n;
	};
	const root = make("div");
	const all = (n: Node): Node[] => n.kids.flatMap((k) => [k, ...all(k)]);
	Object.assign(root, {
		isConnected: true,
		parentElement: null,
		classList: { contains: () => false },
		get firstChild() {
			return root.kids[0] ?? null;
		},
		insertBefore(child: Node, before: Node | null) {
			if (child === before) return;
			root.kids.splice(root.kids.indexOf(child), 1);
			root.kids.splice(before === null ? root.kids.length : root.kids.indexOf(before), 0, child);
		},
		querySelector(sel: string) {
			const m = /^\[([^=]+)="(.*)"\]$/.exec(sel);
			return m ? (all(root).find((n) => n.attrs[m[1]!] === m[2]) ?? null) : null;
		},
	});
	return { el: root as unknown as HTMLElement, root };
}

function linkDest(link: string): { path: string; extension: string } | null {
	const path = FILES.find((f) => f === link || f.slice(f.lastIndexOf("/") + 1) === link);
	return path ? { path, extension: "svg" } : null;
}

function fakePlugin(saved: Saved): { plugin: HandwritingPlugin; post: () => (el: HTMLElement, ctx: unknown) => unknown } {
	let post: ((el: HTMLElement, ctx: unknown) => unknown) | undefined;
	const plugin = {
		registerMarkdownPostProcessor: (fn: typeof post) => (post = fn),
		blockPlaced: {
			read: (path: string) => (path === NOTE ? saved : undefined),
			ownPicture: async (path: string, pageId: string) => (path === NOTE && pageId === ID ? PICTURE : null),
		},
		app: {
			vault: {
				getFileByPath: (path: string) => (FILES.includes(path) ? { path, extension: "svg" } : null),
				getResourcePath: (file: { path: string }) => `app://vault/${file.path}`,
			},
			metadataCache: { getFirstLinkpathDest: (link: string) => linkDest(link) },
		},
	} as unknown as HandwritingPlugin;
	registerPlacedBlockPictures(plugin);
	return { plugin, post: () => post! };
}

function sectionsOf(lines: readonly string[]): { start: number; end: number; text: boolean }[] {
	const out: { start: number; end: number; text: boolean }[] = [];
	let i = 0;
	if (lines[0] === "---") {
		let end = 1;
		while (end < lines.length && lines[end] !== "---") end++;
		out.push({ start: 0, end, text: false });
		i = end + 1;
	}
	while (i < lines.length) {
		if (lines[i]!.trim() === "") {
			i++;
			continue;
		}
		if (lines[i]!.startsWith("```")) {
			let end = i + 1;
			while (end < lines.length && !lines[end]!.startsWith("```")) end++;
			out.push({ start: i, end, text: false });
			i = end + 1;
			continue;
		}
		let end = i;
		while (end + 1 < lines.length && lines[end + 1]!.trim() !== "" && !lines[end + 1]!.startsWith("```")) end++;
		out.push({ start: i, end, text: true });
		i = end + 1;
	}
	return out;
}

async function rendered(saved: Saved, text: string): Promise<string[][]> {
	const { post } = fakePlugin(saved);
	const lines = text.split("\n");
	const out: string[][] = [];
	for (const s of sectionsOf(lines)) {
		const { el, root } = sectionEl();
		if (s.text) {
			for (const m of lines.slice(s.start, s.end + 1).join("\n").matchAll(/!\[\[([^\]|#]+\.svg)[^\]]*\]\]/g)) {
				const dest = linkDest(m[1]!);
				const span = (el as unknown as { createEl(t: string, o?: unknown): Node }).createEl("span", { attr: { class: "internal-embed" } });
				if (dest) (span as unknown as { createEl(t: string, o?: unknown): Node }).createEl("img", { attr: { src: `app://vault/${dest.path}` } });
			}
		}
		await post()(el, { sourcePath: NOTE, getSectionInfo: () => ({ text, lineStart: s.start, lineEnd: s.end }) });
		const pictures: string[] = [];
		const walk = (n: Node, by: string): void => {
			for (const k of n.kids) {
				const who = k.attrs[BLOCK_PICTURE_ATTR] !== undefined ? `plugin ${k.attrs[BLOCK_PICTURE_ATTR]}` : k.attrs.class === "internal-embed" ? "obsidian" : by;
				if (k.tag === "img") pictures.push(`${by}: ${k.attrs.src!.replace("app://vault/", "")}`);
				walk(k, who);
			}
		};
		walk(root, "none");
		out.push(pictures);
	}
	return out;
}

function road(open: boolean): { loads: () => number } {
	vi.spyOn(inlineInk, "blockPlaces").mockReturnValue(open ? [] : undefined);
	const load = vi.spyOn(inlineInk, "ensureLoaded").mockResolvedValue(true);
	return { loads: () => load.mock.calls.length };
}

const BODY = "First paragraph.\n\nSecond paragraph.\n";
const lost = (state: "twice" | "unplaced"): Saved => ({ places: [], twice: state === "twice" ? [ID] : [], unplaced: state === "unplaced" ? [ID] : [] });

afterEach(() => {
	vi.restoreAllMocks();
});

describe("a block whose place is lost and that an embed line of its picture draws", () => {
	it.each([
		["unplaced", "the embed line in the middle of the note", `First paragraph.\n\n![[Note.block1.svg]]\n\nSecond paragraph.\n`],
		["twice", "the embed line, with a size, at the note's end", `${BODY}\n![[Folder/Note.block1.svg|300]]\n`],
	] as const)("%s, %s: one picture of it, Obsidian's on the line, and no picture of the plugin's", async (state, _where, text) => {
		road(true);
		const sections = await rendered(lost(state), text);
		const all = sections.flat();
		expect(all.filter((p) => p.endsWith(PICTURE)), "one picture of the block").toHaveLength(1);
		expect(all, "Obsidian's, on the embed line, and none of the plugin's").toEqual([`obsidian: ${PICTURE}`]);
	});

	it("an export, before the note's ink file is read: one picture of it, Obsidian's on the line", async () => {
		const { loads } = road(false);
		const sections = await rendered(lost("unplaced"), `First paragraph.\n\n![[Note.block1.svg]]\n\nSecond paragraph.\n`);
		expect(loads(), "precondition: the export waits for the read of the note's ink file").toBeGreaterThan(0);
		expect(sections.flat(), "one picture of the block, Obsidian's").toEqual([`obsidian: ${PICTURE}`]);
		const twice = await rendered(lost("twice"), `${BODY}\n![[Note.block1.svg]]\n`);
		expect(twice.flat(), "and so for a block with two places").toEqual([`obsidian: ${PICTURE}`]);
	});
});

describe("a section that Obsidian draws before it has parsed the note's text again: told its lines and an empty text", () => {
	async function drawnFor(saved: Saved, text: string, at: readonly number[]): Promise<number[]> {
		road(true);
		const { plugin, post } = fakePlugin(saved), { vault } = plugin.app as unknown as { vault: Record<string, unknown> }, picture = vault.getFileByPath as (path: string) => unknown;
		Object.assign(vault, { getFileByPath: (path: string) => (path === NOTE ? { path } : picture(path)), cachedRead: async () => text });
		const out: number[] = [];
		for (const line of at) {
			const { el, root } = sectionEl();
			await post()(el, { sourcePath: NOTE, getSectionInfo: () => ({ text: "", lineStart: line, lineEnd: line }) });
			out.push(root.kids.length);
		}
		return out;
	}

	it("the block's picture goes in the section it stands at, and in no other", async () => {
		const text = "First paragraph.\n\nSecond paragraph.\n\nThird paragraph.\n";
		expect(await drawnFor({ places: [{ pageId: ID, from: text.indexOf("Second") }], twice: [], unplaced: [] }, text, [0, 2, 4])).toEqual([0, 1, 0]);
		expect(await drawnFor(lost("unplaced"), text, [0, 2, 4]), "one with no place, at the note's end").toEqual([0, 0, 1]);
	});

	it("a section that starts past the text's last line holds no place", () => {
		expect(placeAtSection("", 400, 10, 10)).toBeNull();
		expect([placeAtSection("", 0, 0, 0), placeAtSection("one\n\ntwo", 5, 2, 2)], "control: its first and its last line").toEqual(["before", "before"]);
	});

	it("control: in a note that is empty the block's picture is drawn", async () => {
		expect(await drawnFor({ places: [{ pageId: ID, from: 0 }], twice: [], unplaced: [] }, "", [0])).toEqual([1]);
	});
});

describe("a place saved inside a table, a callout or a math block: the editor stands the block after it", () => {
	it.each([
		["a table", ["| a | b |", "| - | - |", "| 1 | 2 |", "| 3 | 4 |"]],
		["a callout", ["> [!note] Title", "> one", "> two", "> three"]],
		["a math block", ["$$", "a", "b", "$$"]],
	])("%s: its picture is the next section's, or goes after it when it ends the note", (_name, lines) => {
		const from = ["First.", "", ...lines.slice(0, 2), ""].join("\n").length;
		const at = (last: readonly string[], sections: [number, number][]) => sections.map(([a, b]) => placeAtSection(["First.", "", ...lines, ...last].join("\n"), from, a, b));
		expect(at(["", "Last."], [[0, 0], [2, 5], [7, 7]])).toEqual([null, null, "before"]);
		expect(at([], [[0, 0], [2, 5]])).toEqual([null, "after"]);
	});
});

describe("control, the same before and after", () => {
	it.each([true, false])("a block whose place is lost and that no embed line draws is drawn at the note's end (view open: %s)", async (open) => {
		road(open);
		for (const state of ["unplaced", "twice"] as const) {
			expect(await rendered(lost(state), BODY), state).toEqual([[], [`plugin ${ID}: ${PICTURE}`]]);
		}
	});

	it("the plugin's picture is a holder that names its block, with the picture's address and no words", async () => {
		road(true);
		const { post } = fakePlugin(lost("unplaced"));
		const { el, root } = sectionEl();
		await post()(el, { sourcePath: NOTE, getSectionInfo: () => ({ text: BODY, lineStart: 2, lineEnd: 2 }) });
		expect(JSON.parse(JSON.stringify(root.kids))).toEqual([
			{
				tag: "div",
				attrs: { [BLOCK_PICTURE_ATTR]: ID },
				style: {},
				kids: [{ tag: "img", attrs: { src: `app://vault/${PICTURE}`, alt: "" }, style: { display: "block", maxWidth: "100%", opacity: "1", pointerEvents: "none" }, kids: [] }],
			},
		]);
	});

	it("a block with its place and an embed line of it: its picture at its place, and Obsidian's on the line", async () => {
		road(true);
		const text = `${BODY}\n![[Note.block1.svg]]\n`;
		const placed: Saved = { places: [{ pageId: ID, from: text.indexOf("Second") }], twice: [], unplaced: [] };
		expect(await rendered(placed, text)).toEqual([[], [`plugin ${ID}: ${PICTURE}`], [`obsidian: ${PICTURE}`]]);
	});

	it("an embed of another picture leaves a lost block drawn at the note's end", async () => {
		road(true);
		const text = `${BODY}\n![[Drawing.svg]]\n`;
		for (const state of ["unplaced", "twice"] as const) {
			expect(await rendered(lost(state), text), state).toEqual([[], [], [`obsidian: ${OTHER}`, `plugin ${ID}: ${PICTURE}`]]);
		}
	});

	it("a plain link to the picture, with no !, leaves a lost block drawn at the note's end", async () => {
		road(true);
		const text = `${BODY}\nSee [[Note.block1.svg]].\n`;
		for (const state of ["unplaced", "twice"] as const) {
			expect(await rendered(lost(state), text), state).toEqual([[], [], [`plugin ${ID}: ${PICTURE}`]]);
		}
	});

	it.each([
		["a code fence", "First paragraph.\n\n```\n![[Note.block1.svg]]\n```\n\nSecond paragraph.\n", [[], [], [`plugin ${ID}: ${PICTURE}`]]],
		["the frontmatter", "---\ncover: \"![[Note.block1.svg]]\"\n---\nFirst paragraph.\n\nSecond paragraph.\n", [[], [], [`plugin ${ID}: ${PICTURE}`]]],
	] as const)("an embed written in %s is text Obsidian draws no picture for: a lost block is drawn at the note's end", async (_where, text, want) => {
		road(true);
		for (const state of ["unplaced", "twice"] as const) {
			expect(await rendered(lost(state), text), state).toEqual(want);
		}
	});
});

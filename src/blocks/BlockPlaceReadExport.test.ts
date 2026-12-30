import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HandwritingPlugin } from "../main";
import { inlineInk, instances } from "../inline/InkOverlayRegistry";
import { mapCachedSections } from "../inline/EmbedInkLines";
import { initEmbedInkCards } from "../inline/EmbedInkRoot";
import { BlockPlaceRunner, placesInEditor } from "./BlockEmbedExtension";
import { blockLineAfterEdit } from "./BlockPlace";
import { lineSources, measureSpans } from "../inline/EmbedInkMeasure";
import { BLOCK_PICTURE_ATTR, registerPlacedBlockPictures } from "./BlockPlaceRead";

vi.mock("../inline/EmbedInkRoot", async (original) => ({ ...(await original<object>()), embedInkAnchor: () => ({ left: 0, top: 0 }) }));

const told: { el: unknown; pageId: string }[] = [];
const toldTo = (el: unknown): string[] => told.filter((t) => t.el === el).map((t) => t.pageId);
vi.mock("../inline/EmbedInkMeasure", async (original) => {
	const real = await original<typeof import("../inline/EmbedInkMeasure")>();
	const tellPlacedBlock: typeof real.tellPlacedBlock = (el, block) => {
		told.push({ el, pageId: block.pageId });
		real.tellPlacedBlock(el, block);
	};
	return { ...real, tellPlacedBlock };
});
let size: { width: number; height: number } | null = null;
vi.mock("./BlockInkSession", async (original) => {
	const real = await original<typeof import("./BlockInkSession")>();
	return { ...real, liveBlockPage: (pageId: string) => (size ? { blockBox: size } : real.liveBlockPage(pageId)) };
});
function withSizes(): void {
	beforeEach(() => {
		size = { width: 300, height: 120 };
		told.length = 0;
	});
	afterEach(() => {
		size = null;
	});
}

const NOTE = "Folder/Note.md";
const ID = "note-1.block1";
const PICTURE = "Folder/Note.block1.svg";
const pictureOf = (pageId: string): string => `Folder/Note.${pageId.slice(pageId.indexOf(".") + 1)}.svg`;
const FILES = [PICTURE, pictureOf("note-1.block2"), pictureOf("note-1.block3")];

type Saved = { places: { pageId: string; from: number }[]; twice: string[]; unplaced: string[] };

class El {
	attrs: Record<string, string> = {};
	style: Record<string, string> = {};
	childNodes: El[] = [];
	parentElement: El | null = null;
	isConnected = true;
	ownerDocument: { body: El | null } = { body: null };
	readonly offsetParent: object = {};
	constructor(
		readonly tagName: string,
		public className = "",
		public text = ""
	) {}
	get classList(): { contains: (c: string) => boolean } {
		return { contains: (c) => this.className.split(" ").includes(c) };
	}
	get children(): El[] {
		return this.childNodes;
	}
	get firstChild(): El | null {
		return this.childNodes[0] ?? null;
	}
	get firstElementChild(): El | null {
		return this.childNodes[0] ?? null;
	}
	get nextSibling(): El | null {
		const p = this.parentElement;
		return p ? (p.childNodes[p.childNodes.indexOf(this) + 1] ?? null) : null;
	}
	get innerHTML(): string {
		return this.text + this.childNodes.map((c) => `<${c.tagName}>${c.innerHTML}</${c.tagName}>`).join("");
	}
	all(): El[] {
		return this.childNodes.flatMap((c) => [c, ...c.all()]);
	}
	querySelectorAll(sel: string): El[] {
		const m = /^\[([^=]+)="(.*)"\]$/.exec(sel), cls = /^(\.[\w-]+)+$/.test(sel) ? sel.slice(1).split(".") : null;
		return m ? this.all().filter((n) => n.attrs[m[1]!] === m[2]) : cls ? this.all().filter((n) => cls.every((c) => n.classList.contains(c))) : [];
	}
	querySelector(sel: string): El | null {
		return this.querySelectorAll(sel)[0] ?? null;
	}
	closest(sel: string): El | null {
		const names = sel.split(",").map((name) => name.trim().replace(/^\./, "")), attr = /^\[([\w-]+)\]$/.exec(sel)?.[1];
		return (attr ? attr in this.attrs : names.some((name) => this.classList.contains(name))) ? this : (this.parentElement?.closest(sel) ?? null);
	}
	getAttribute(name: string): string | null {
		return this.attrs[name] ?? null;
	}
	insertBefore(child: El, ref: El | null): El {
		const from = child.parentElement;
		if (from) from.childNodes.splice(from.childNodes.indexOf(child), 1);
		const at = ref ? this.childNodes.indexOf(ref) : -1;
		if (at < 0) this.childNodes.push(child);
		else this.childNodes.splice(at, 0, child);
		child.parentElement = this;
		return child;
	}
	createEl(tag: string, o?: { cls?: string; attr?: Record<string, string>; text?: string }): El {
		const c = new El(tag.toUpperCase(), o?.cls ?? "", o?.text ?? "");
		Object.assign(c.attrs, o?.attr ?? {});
		return this.insertBefore(c, null);
	}
	createDiv(o?: { cls?: string; attr?: Record<string, string> }): El {
		return this.createEl("div", o);
	}
	setCssStyles(s: Record<string, string>): void {
		Object.assign(this.style, s);
	}
}

const HEADING = /^ {0,3}#/;

function cachedSections(text: string): { type: string; position: { start: { line: number }; end: { line: number } } }[] {
	const lines = text.split("\n");
	const out: { type: string; position: { start: { line: number }; end: { line: number } } }[] = [];
	const push = (type: string, a: number, b: number) => out.push({ type, position: { start: { line: a }, end: { line: b } } });
	let i = 0;
	if (lines[0] === "---") {
		let end = 1;
		while (end < lines.length && lines[end] !== "---") end++;
		push("yaml", 0, end);
		i = end + 1;
	}
	while (i < lines.length) {
		const line = lines[i]!;
		if (line.trim() === "") i++;
		else if (line.startsWith("```")) {
			let end = i + 1;
			while (end < lines.length && !lines[end]!.startsWith("```")) end++;
			push("code", i, end);
			i = end + 1;
		} else if (HEADING.test(line)) push("heading", i, i++);
		else if (/^(=+|-+)$/.test(lines[i + 1] ?? "")) push("heading", i, (i += 2) - 1);
		else if (line === "---") push("thematicBreak", i, i++);
		else if (line.startsWith("%%")) push("comment", i, i++);
		else if (/^\[[^\]^]+\]: /.test(line)) push("definition", i, i++);
		else if (/^\[\^[^\]]+\]: /.test(line)) push("footnoteDefinition", i, i++);
		else {
			let end = i;
			while (end + 1 < lines.length && lines[end + 1]!.trim() !== "" && !HEADING.test(lines[end + 1]!) && !/^(```|---$)/.test(lines[end + 1]!)) end++;
			push(line.startsWith("- ") ? "list" : line.startsWith("|") ? "table" : /^<(?:!--|style|iframe)/.test(line) ? "html" : "paragraph", i, end);
			i = end + 1;
		}
	}
	return out;
}

function cachedHeadings(text: string): { heading: string; level: number; position: { start: { line: number }; end: { line: number } } }[] {
	const lines = text.split("\n");
	return cachedSections(text).filter((s) => s.type === "heading").map(({ position }) => {
		const [, marks, heading] = /^ *(#*) *(.*?)(?: +#+)?$/.exec(lines[position.start.line]!)!;
		return { heading: heading!, level: marks!.length || 1, position };
	});
}

function cachedBlocks(text: string): Record<string, { id: string; position: { start: { line: number }; end: { line: number } } }> {
	const lines = text.split("\n"), sections = cachedSections(text);
	return Object.fromEntries(sections.flatMap(({ position }, i) => {
		const m = /(?:^| )\^([\w-]+)$/.exec(lines[position.end.line]!);
		return m ? [[m[1]!, { id: m[1]!, position: m.index === 0 && i > 0 ? sections[i - 1]!.position : position }]] : [];
	}));
}

const WALKS: [string, string][] = [
	["headings under headings, one left out", "Before.\n\n# Day\n\nTea.\n\n## Noon\n\nSoup.\n\n#### Late\n\n\nBread.\n\n## Evening\n\nFish.\n\n# Night\n\nSleep.\n"],
	["no blank lines, and none at its end", "# Day\nTea.\n## Noon\n- soup\n- bread\n# Night\nSleep."],
	["properties, a table, code, a rule and a heading with nothing under it", "---\ntags: day\n---\n\n# Day\n\n| A | B |\n| - | - |\n| c | d |\n\n```js\nlet a = 1;\n# no heading\n```\n\n## Bare\n\n# Night\n\nSleep.\n\n---\n\nMore.\n\n"],
];
function headingsOf(text: string): { src: string; piece: string; of: (whole: readonly string[]) => string[] }[] {
	const all = cachedHeadings(text), lines = text.split("\n");
	return all.map((h, i) => {
		const next = all.slice(i + 1).find((n) => n.level <= h.level);
		return { src: `Note#${h.heading}`, piece: lines.slice(h.position.start.line, next?.position.start.line).join("\n"), of: (whole) => whole.slice(whole.indexOf(h.heading), next ? whole.indexOf(next.heading) : undefined) };
	});
}

function blockOf(type: string, lines: string[]): El {
	const tag = { heading: "H1", thematicBreak: "HR", code: "PRE", list: "UL", table: "TABLE" }[type] ?? "P";
	const words = type === "code" ? lines.slice(1, -1) : type === "thematicBreak" ? [] : lines.filter((l) => type !== "heading" || !/^(=+|-+)$/.test(l)).map((l) => l.replace(/^(?: {0,3}#+|-) /, ""));
	const b = new El(tag, "", words.join(" "));
	for (const m of lines.join("\n").matchAll(/!\[\[([^\]|#]+\.svg)[^\]]*\]\]/g)) {
		const path = FILES.find((f) => f === m[1] || f.endsWith("/" + m[1]));
		const span = b.createEl("span", { cls: "internal-embed", attr: { src: m[1]! } });
		if (path) span.createEl("img", { attr: { src: `app://vault/${path}` } });
	}
	return b;
}

function render(text: string, shape: "print" | "print with its title" | "embed"): El {
	const lines = text.split("\n");
	const root = new El("DIV", "markdown-preview-view markdown-rendered");
	if (shape === "embed") {
		const embed = new El("DIV", "internal-embed markdown-embed inline-embed is-loaded");
		embed.attrs.src = "Note";
		embed.createDiv({ cls: "embed-title markdown-embed-title" });
		embed.createDiv({ cls: "markdown-embed-content" }).insertBefore(root, null);
		embed.createDiv({ cls: "markdown-embed-content" });
	}
	if (shape === "print with its title") root.createEl("h1", { text: "Note" });
	for (const s of cachedSections(text)) {
		if (["yaml", "comment", "definition", "footnoteDefinition"].includes(s.type)) continue;
		const b = blockOf(s.type, lines.slice(s.position.start.line, s.position.end.line + 1));
		if (shape === "embed" || b.tagName === "HR") root.insertBefore(b, null);
		else root.createDiv().insertBefore(b, null);
	}
	return root;
}

function drawCodeBlocks(root: El, first: string): void {
	for (const pre of root.all().filter((n) => n.tagName === "PRE")) {
		const div = new El("DIV", "block-language-dataview"), parent = pre.parentElement!;
		div.createEl(first, { text: "result" });
		parent.insertBefore(div, pre);
		parent.childNodes.splice(parent.childNodes.indexOf(pre), 1);
	}
}

function fakePlugin(saved: Saved, text: string, cached: string | null = text, headings?: ReturnType<typeof cachedHeadings>) {
	const lists = cached === null ? null : { sections: cachedSections(cached), headings: headings ?? cachedHeadings(cached), blocks: cachedBlocks(cached) };
	let post: ((el: unknown, ctx: unknown) => unknown) | undefined;
	const reads = { cache: 0, text: 0 };
	const plugin = {
		registerMarkdownPostProcessor: (fn: typeof post) => (post = fn),
		blockPlaced: {
			read: (path: string) => (path === NOTE ? saved : undefined),
			ownPicture: async (path: string, pageId: string) => (path === NOTE && FILES.includes(pictureOf(pageId)) ? pictureOf(pageId) : null),
		},
		app: {
			vault: {
				getFileByPath: (path: string) => (path === NOTE || FILES.includes(path) ? { path, extension: path.slice(path.lastIndexOf(".") + 1) } : null),
				getResourcePath: (file: { path: string }) => `app://vault/${file.path}`,
				cachedRead: async (file: { path: string }) => {
					reads.text++;
					return file.path === NOTE ? text : "";
				},
			},
			metadataCache: {
				getFileCache: (file: { path: string }) => {
					reads.cache++;
					return file.path === NOTE ? lists : null;
				},
				getFirstLinkpathDest: (link: string) => {
					const path = FILES.find((f) => f === link || f.endsWith("/" + link));
					return path ? { path, extension: "svg" } : null;
				},
			},
		},
	} as unknown as HandwritingPlugin;
	registerPlacedBlockPictures(plugin);
	return { post: post!, reads };
}

async function postProcess(post: (el: unknown, ctx: unknown) => unknown, root: El, container = root): Promise<void> {
	const promises: unknown[] = [];
	const ctx = { docId: "d", sourcePath: NOTE, frontmatter: null, promises, addChild: () => undefined, getSectionInfo: () => null, replace: () => null, containerEl: container, el: root, displayMode: true };
	const out = post(root, ctx) as { then?: unknown } | undefined;
	if (out && typeof out.then === "function") promises.push(out);
	await Promise.all(promises);
}

function shown(root: El): string[] {
	const out: string[] = [];
	const walk = (n: El, by: string): void => {
		for (const c of n.childNodes) {
			const who = c.attrs[BLOCK_PICTURE_ATTR] !== undefined ? "plugin" : c.classList.contains("internal-embed") ? "obsidian" : by;
			if (c.tagName === "IMG") out.push(`${by} picture ${c.attrs.src!.replace("app://vault/", "")}`);
			else if (c.text && !c.classList.contains("internal-embed")) out.push(c.text);
			walk(c, who);
		}
	};
	walk(root, "none");
	return out;
}

function inkView(root: El, text: string) {
	const tags = root.childNodes.map((b) => [b.tagName, b.firstElementChild?.tagName ?? null] as const);
	const sections = cachedSections(text).map((s) => ({ type: s.type, lineStart: s.position.start.line, lineEnd: s.position.end.line }));
	return { children: [...root.childNodes], firsts: root.childNodes.map((c) => c.firstElementChild), mapped: mapCachedSections(sections, tags) };
}

function inkLines(view: El, text: string, shape: "print" | "embed"): { el: unknown; line: number }[] | null {
	const root = (shape === "print" ? view : view.parentElement) as unknown as HTMLElement;
	const sections = cachedSections(text).map((s) => ({ type: s.type, lineStart: s.position.start.line, lineEnd: s.position.end.line }));
	lineSources.set(root, new Map([[view as unknown as HTMLElement, { section: () => null, cached: () => ({ sections, text }) }]]));
	return measureSpans(root)?.blocks.map((b) => ({ el: b.node, line: b.lineStart })) ?? null;
}

function road(open: boolean): { loads: () => number } {
	vi.spyOn(inlineInk, "blockPlaces").mockReturnValue(open ? [] : undefined);
	const load = vi.spyOn(inlineInk, "ensureLoaded").mockResolvedValue(true);
	return { loads: () => load.mock.calls.length };
}

const TWO = "First paragraph.\n\nSecond paragraph.\n";
const placedAt = (text: string, word: string): Saved => ({ places: [{ pageId: ID, from: text.indexOf(word) }], twice: [], unplaced: [] });
const lost = (state: "twice" | "unplaced"): Saved => ({ places: [], twice: state === "twice" ? [ID] : [], unplaced: state === "unplaced" ? [ID] : [] });

afterEach(() => {
	vi.restoreAllMocks();
});

describe("a placed block in Export to PDF and in an embed of its note", () => {
	it("Export to PDF's call, once on the whole render with no section info, draws the block's picture once", async () => {
		road(true);
		const text = "# Title\n\nFirst paragraph\n\nSecond paragraph\n";
		const { post } = fakePlugin(placedAt(text, "Second"), text);
		const root = render(text, "print");
		await postProcess(post, root);
		expect(root.all().filter((n) => n.tagName === "IMG").map((n) => n.attrs.src)).toEqual([`app://vault/${PICTURE}`]);
	});

	it.each([
		["print", true],
		["print with its title", true],
		["print", false],
		["embed", true],
		["embed", false],
	] as const)("%s (note's ink file read: %s): a block between two paragraphs is drawn once, between them", async (shape, open) => {
		const { loads } = road(open);
		const { post } = fakePlugin(placedAt(TWO, "Second"), TWO);
		const root = render(TWO, shape);
		await postProcess(post, root);
		const title = shape === "print with its title" ? ["Note"] : [];
		expect(shown(root)).toEqual([...title, "First paragraph.", `plugin picture ${PICTURE}`, "Second paragraph."]);
		if (!open) expect(loads(), "the export waited for the read of the note's ink file").toBeGreaterThan(0);
	});

	it.each(["print", "embed"] as const)("%s: a block whose place is lost and that no embed line draws goes after the last block", async (shape) => {
		road(true);
		for (const state of ["unplaced", "twice"] as const) {
			const { post } = fakePlugin(lost(state), TWO);
			const root = render(TWO, shape);
			await postProcess(post, root);
			expect(shown(root), state).toEqual(["First paragraph.", "Second paragraph.", `plugin picture ${PICTURE}`]);
		}
	});

	it.each(["print", "embed"] as const)("%s: a block whose place is lost and that an embed line draws is drawn there alone", async (shape) => {
		road(true);
		const text = `${TWO}\n![[Note.block1.svg]]\n`;
		for (const state of ["unplaced", "twice"] as const) {
			const { post } = fakePlugin(lost(state), text);
			const root = render(text, shape);
			await postProcess(post, root);
			expect(shown(root).filter((s) => s.includes("picture")), state).toEqual([`obsidian picture ${PICTURE}`]);
		}
	});

	it.each([
		["a block under a list", "# Title\n\nFirst paragraph.\n\n- one\n- two\n\nLast.\n", "Last", ["Title", "First paragraph.", "one two", `plugin picture ${PICTURE}`, "Last."]],
		["a block whose place is lost, after a code block", "# Title\n\n```\ncode\n```\n\nLast.\n", null, ["Title", "code", "Last.", `plugin picture ${PICTURE}`]],
		["a block over the note's first heading: just under it, so the heading stays first in its div", "# Title\n\nFirst paragraph.\n", "# Title", ["Title", `plugin picture ${PICTURE}`, "First paragraph."]],
	] as const)("print, %s", async (_case, text, word, want) => {
		road(true);
		const { post } = fakePlugin(word === null ? lost("unplaced") : placedAt(text, word), text);
		const root = render(text, "print");
		await postProcess(post, root);
		expect(shown(root)).toEqual(want);
	});

	it.each([
		["print", "table"],
		["print with its title", "table"],
		["embed", "table"],
		["embed", "div"],
	] as const)("%s: a code block a plugin draws as a div, a %s first in it: the block under it is drawn once, at its place", async (shape, first) => {
		road(true);
		const text = "First paragraph.\n\n```dataview\nTABLE file.name\n```\n\nSecond paragraph.\n";
		const { post } = fakePlugin(placedAt(text, "Second"), text);
		const root = render(text, shape);
		drawCodeBlocks(root, first);
		await postProcess(post, root);
		const title = shape === "print with its title" ? ["Note"] : [];
		expect(shown(root)).toEqual([...title, "First paragraph.", "result", `plugin picture ${PICTURE}`, "Second paragraph."]);
		if (shape !== "print with its title") expect(inkLines(root, text, shape)?.map((b) => b.line), "the lines the note's ink goes by").toEqual([0, 2, 6]);
	});

	it.each(["print", "print with its title", "embed"] as const)("%s: a link definition line, which draws nothing: the block under it is drawn once, at its place", async (shape) => {
		road(true);
		const text = "First paragraph.\n\n[docs]: https://example.com\n\nSecond paragraph.\n";
		const { post } = fakePlugin(placedAt(text, "Second"), text);
		const root = render(text, shape);
		await postProcess(post, root);
		const title = shape === "print with its title" ? ["Note"] : [];
		expect(shown(root)).toEqual([...title, "First paragraph.", `plugin picture ${PICTURE}`, "Second paragraph."]);
		if (shape !== "print with its title") expect(inkLines(root, text, shape)?.map((b) => b.line), "the lines the note's ink goes by").toEqual([0, 4]);
	});

	it("a block is drawn once per render: the post-processor run twice on it draws nothing more", async () => {
		road(true);
		const { post } = fakePlugin(placedAt(TWO, "Second"), TWO);
		const root = render(TWO, "print");
		await postProcess(post, root);
		await postProcess(post, root);
		expect(shown(root)).toEqual(["First paragraph.", `plugin picture ${PICTURE}`, "Second paragraph."]);
	});
});

describe("blocks between the same two paragraphs stand as in the editor: by their place, and on one line in the order they were put in", () => {
	const GAP = "First paragraph.\n\n\n\n\nSecond paragraph.\n", id = (n: number): string => `note-1.block${n}`;
	const listed = (...at: [number, number][]): Saved => ({ places: at.map(([n, line]) => ({ pageId: id(n), from: GAP.split("\n").slice(0, line).join("\n").length + 1 })), twice: [], unplaced: [] });
	async function order(shape: "reading" | "print" | "embed", saved: Saved, again = false): Promise<string[]> {
		road(true);
		const { post } = fakePlugin(saved, GAP);
		if (shape !== "reading") {
			const root = render(GAP, shape);
			await postProcess(post, root);
			return shown(root);
		}
		const root = new El("DIV");
		for (const s of cachedSections(GAP)) {
			const el = root.createDiv(), { start, end } = s.position, draw = async (): Promise<void> => {
				el.insertBefore(blockOf(s.type, GAP.split("\n").slice(start.line, end.line + 1)), null);
				await post(el, { sourcePath: NOTE, getSectionInfo: () => ({ text: GAP, lineStart: start.line, lineEnd: end.line }), containerEl: root });
			};
			await draw();
			if (!again) continue;
			el.childNodes.length = 0;
			await draw();
		}
		return shown(root);
	}
	const want = (...n: number[]): string[] => ["First paragraph.", ...n.map((k) => `plugin picture ${pictureOf(id(k))}`), "Second paragraph."];

	it.each<[string, Saved, number[]]>([
		["the upper one put in first", listed([1, 2], [2, 4]), [1, 2]],
		["the lower one put in first", listed([1, 4], [2, 2]), [2, 1]],
		["three, the middle one put in last", listed([1, 4], [2, 2], [3, 3]), [2, 3, 1]],
		["two on one line, and one put in last over both", listed([1, 4], [2, 4], [3, 2]), [3, 1, 2]],
	])("%s", async (_name, saved, blocks) => {
		for (const shape of ["reading", "print", "embed"] as const) expect(await order(shape, saved), shape).toEqual(want(...blocks));
		expect(await order("reading", saved, true), "a section drawn again").toEqual(want(...blocks));
	});
});

async function linesAround(shape: "print" | "embed", text: string, saved: Saved) {
	road(true);
	const { post } = fakePlugin(saved, text);
	const view = render(text, shape);
	const before = inkLines(view, text, shape);
	expect(before, "precondition: the note ink has its lines before the block is drawn").not.toBeNull();
	await postProcess(post, view);
	expect(shown(view).filter((s) => s.startsWith("plugin")), "precondition: the block is drawn once").toHaveLength(1);
	return { before: before!, after: inkLines(view, text, shape) };
}

const same = (a: { el: unknown; line: number }[], b: { el: unknown; line: number }[] | null): boolean => b !== null && a.length === b.length && a.every((x, k) => x.el === b[k]!.el && x.line === b[k]!.line);

const RULE_LAST = "First paragraph.\n\nSecond paragraph.\n\n---\n";
const RULE_BETWEEN = "First paragraph.\n\n---\n\nSecond paragraph.\n";
const atEnd = (text: string): Saved => ({ places: [{ pageId: ID, from: text.length }], twice: [], unplaced: [] });

describe("the note's own ink beside a block's picture", () => {
	it.each([
		["print", "a note that ends in a rule, its block's place lost", RULE_LAST, lost("unplaced")],
		["print", "a note that ends in a rule, its block at the end", RULE_LAST, atEnd(RULE_LAST)],
		["embed", "a block between two paragraphs", TWO, placedAt(TWO, "Second")],
		["embed", "a block whose place is lost, after the last paragraph", TWO, lost("unplaced")],
	] as const)("%s, %s: the note's ink keeps its lines, on the same blocks", async (shape, _case, text, saved) => {
		const { before, after } = await linesAround(shape, text, saved);
		expect(after?.map((b) => b.line) ?? null, "the lines its blocks start at").toEqual(before.map((b) => b.line));
		expect(same(before, after), "on the same elements").toBe(true);
	});
});

describe("control, the same before and after", () => {
	it.each([
		["a block between two paragraphs", TWO, placedAt(TWO, "Second")],
		["a block whose place is lost, after a last paragraph", TWO, lost("unplaced")],
		["a block right under a rule", RULE_BETWEEN, placedAt(RULE_BETWEEN, "Second")],
	] as const)("print, %s, inside a wrapped block: the note's ink has the lines it had", async (_case, text, saved) => {
		const { before, after } = await linesAround("print", text, saved);
		expect(same(before, after)).toBe(true);
	});

	it("control: Reading view's call, one per section with its lines, draws the block's picture once", async () => {
		road(true);
		const text = "# Title\n\nFirst paragraph\n\nSecond paragraph\n";
		const { post } = fakePlugin(placedAt(text, "Second"), text);
		const root = new El("DIV");
		for (const s of cachedSections(text)) {
			const el = root.createDiv();
			el.insertBefore(blockOf(s.type, text.split("\n").slice(s.position.start.line, s.position.end.line + 1)), null);
			await post(el, { sourcePath: NOTE, getSectionInfo: () => ({ text, lineStart: s.position.start.line, lineEnd: s.position.end.line }), containerEl: root });
		}
		expect(shown(root)).toEqual(["Title", "First paragraph", `plugin picture ${PICTURE}`, "Second paragraph"]);
	});

	it.each(["print", "embed"] as const)("%s: a place inside a callout with only a comment under it, which no block of the render holds: after the callout", async (shape) => {
		road(true);
		const text = "First paragraph.\n\n> [!note] Title\n> one\n> two\n\n%%hidden%%\n";
		const { post } = fakePlugin(placedAt(text, "> two"), text);
		const root = render(text, shape);
		await postProcess(post, root);
		expect(shown(root)).toEqual(["First paragraph.", "> [!note] Title > one > two", `plugin picture ${PICTURE}`]);
	});

	it.each(["print", "embed"] as const)("%s: a note with no blocks is left as it was, and nothing is read for it", async (shape) => {
		road(true);
		const { post, reads } = fakePlugin({ places: [], twice: [], unplaced: [] }, TWO);
		const root = render(TWO, shape);
		const before = JSON.stringify(root, (k, v) => (k === "parentElement" ? undefined : v));
		await postProcess(post, root);
		expect(JSON.stringify(root, (k, v) => (k === "parentElement" ? undefined : v))).toBe(before);
		expect(reads).toEqual({ cache: 0, text: 0 });
	});

	it.each([
		["a block between two paragraphs", "# Title\n\nFirst paragraph.\n\nSecond paragraph.\n\n- one\n- two\n", placedAt("# Title\n\nFirst paragraph.\n\nSecond paragraph.\n\n- one\n- two\n", "Second")],
		["a block under a list", "# Title\n\nFirst paragraph.\n\n- one\n- two\n\nLast.\n", placedAt("# Title\n\nFirst paragraph.\n\n- one\n- two\n\nLast.\n", "Last")],
		["a lost block after the last block", "# Title\n\n```\ncode\n```\n\nLast.\n", lost("unplaced")],
		["a block over the note's first heading", "# Title\n\nFirst paragraph.\n", placedAt("# Title\n\nFirst paragraph.\n", "# Title")],
	] as const)("print, %s: the note ink lays its lines onto the same blocks, each with the same first element", async (_case, text, saved) => {
		road(true);
		const { post } = fakePlugin(saved, text);
		const root = render(text, "print");
		const before = inkView(root, text);
		expect(before.mapped, "precondition: the note ink's map of its lines holds").not.toBeNull();
		await postProcess(post, root);
		const after = inkView(root, text);
		expect(after.children.length === before.children.length && after.children.every((c, k) => c === before.children[k]), "the same top-level blocks, in the same order").toBe(true);
		expect(after.firsts.every((f, k) => f === before.firsts[k]), "each with the same first element").toBe(true);
		expect(after.mapped, "the same map of the note's lines onto them").toEqual(before.mapped);
	});
});

const topOf = (el: El): El => (el.parentElement ? topOf(el.parentElement) : el);

const FIELD = {} as never, FILE = { path: NOTE };
function noteOpen(text: string, at: readonly { pageId: string; from: number }[], mode: "source" | "preview" = "source"): BlockPlaceRunner {
	const state = { doc: { toString: () => text }, field: (field: unknown) => (field === FIELD ? { placed: at } : { file: FILE, getMode: () => mode }) };
	return new BlockPlaceRunner({ state, dispatch: () => undefined } as never, { places: { watch: () => () => undefined } } as never, FIELD);
}

function openEditor(path: string): El {
	const dom = new El("DIV", "cm-editor"), content = dom.createDiv({ cls: "cm-content" });
	instances.add({ view: { dom, contentDOM: content }, showsPath: (shows: string) => shows === path } as never);
	return content;
}
afterEach(() => instances.clear());

function inHover(text: string): El {
	const view = new El("DIV", "popover hover-popover").createDiv({ cls: "markdown-embed" }).createDiv({ cls: "markdown-embed-content" }).createDiv({ cls: "markdown-preview-view markdown-rendered" });
	view.createEl("p", { text });
	return view;
}

const inPage = (el: El): El => Object.assign(el, { ownerDocument: { body: topOf(el) } });

function inExport(root: El): El {
	new El("BODY").createDiv({ cls: "print" }).insertBefore(topOf(root), null);
	return inPage(root);
}

function boxTables(root: El): El {
	for (const table of root.all().filter((n) => n.tagName === "TABLE")) {
		const parent = table.parentElement!, box = new El("DIV", "table-box");
		parent.insertBefore(box, table);
		box.insertBefore(table, null);
	}
	return root;
}

describe("a print whose blocks do not pair with the note's cached sections: no block's picture is missing in it", () => {
	const TABLE = "First paragraph.\n\n| a | b |\n| - | - |\n| c | d |\n\nSecond paragraph.\n\nLast paragraph.\n";
	const WORDS = ["First paragraph.", "| a | b | | - | - | | c | d |", "Second paragraph.", "Last paragraph."];
	const id = (n: number): string => `note-1.block${n}`, drawn = (n: number): string => `plugin picture ${pictureOf(id(n))}`;
	const both: Saved = { places: [{ pageId: id(1), from: TABLE.indexOf("Last") }, { pageId: id(2), from: TABLE.indexOf("Second") }], twice: [], unplaced: [] };
	const older = TABLE.replace("\n\nLast paragraph.", "");
	const PRINTS: [string, (root: El) => El, string | null][] = [
		["the table in one more box", boxTables, TABLE],
		["the note not in the cache", (root) => root, null],
		["a paragraph the cache has not seen", (root) => root, older],
	];

	it.each(PRINTS)("%s: both blocks once, after the last block, in the order of the note", async (_case, page, cached) => {
		road(true);
		const { post } = fakePlugin(both, TABLE, cached);
		const root = inExport(page(render(TABLE, "print"))), blocks = [...root.childNodes], firsts = blocks.map((b) => b.firstElementChild);
		await postProcess(post, root);
		expect(shown(root)).toEqual([...WORDS, drawn(2), drawn(1)]);
		expect(root.childNodes.length === blocks.length && root.childNodes.every((b, k) => b === blocks[k] && b.firstElementChild === firsts[k]), "the page's own blocks as they were").toBe(true);
		await postProcess(post, root);
		expect(shown(root), "asked a second time").toEqual([...WORDS, drawn(2), drawn(1)]);
	});

	it.each(PRINTS)("%s: a block with no one place after those, and one an embed line of the note draws there alone", async (_case, page, cached) => {
		road(true);
		const text = `![[Note.block3.svg]]\n\n${TABLE}`, from = text.indexOf("Second");
		for (const lostOne of ["unplaced", "twice"] as const) {
			const saved: Saved = { places: [{ pageId: id(2), from }], twice: [], unplaced: [], [lostOne]: [id(3), id(1)] };
			const { post } = fakePlugin(saved, text, cached === TABLE ? text : cached);
			const root = inExport(page(render(text, "print")));
			await postProcess(post, root);
			expect(shown(root), lostOne).toEqual(["![[Note.block3.svg]]", `obsidian picture ${pictureOf(id(3))}`, ...WORDS, drawn(2), drawn(1)]);
		}
	});

	it("a rule last in the note, and the footnotes under it: after the rule, over the footnotes", async () => {
		road(true);
		const text = `${TABLE}\n---\n\n[^1]: The note.\n`;
		const { post } = fakePlugin(both, text, null);
		const root = inExport(render(text, "print"));
		root.createDiv().createEl("section", { cls: "footnotes", text: "The note." });
		await postProcess(post, root);
		expect(shown(root)).toEqual([...WORDS, drawn(2), drawn(1), "The note."]);
		expect(root.childNodes.map((n) => n.tagName).join(" "), "under the rule itself").toBe("DIV DIV DIV DIV HR DIV DIV DIV");
	});

	it("a note with no text, which the cache holds no sections of: its blocks are drawn", async () => {
		road(true);
		const { post } = fakePlugin(both, "", null);
		const root = inExport(render("", "print"));
		await postProcess(post, root);
		expect(shown(root).sort()).toEqual([drawn(1), drawn(2)]);
	});

	it("an embed of the note inside another note's print: after its last block", async () => {
		road(true);
		const { post } = fakePlugin(both, TABLE, older);
		const root = inExport(render(TABLE, "embed"));
		await postProcess(post, root);
		expect(shown(root)).toEqual([...WORDS, drawn(2), drawn(1)]);
	});

	it.each(PRINTS)("control, an embed of the note on the screen, %s: no picture, as before, so none stands at the end first and moves", async (_case, page, cached) => {
		road(true);
		const { post } = fakePlugin(both, TABLE, cached);
		const root = page(page(render(TABLE, "embed")));
		await postProcess(post, root);
		expect(shown(root)).toEqual(WORDS);
	});

	it.each([
		["the app's own table", TABLE, [WORDS[0], WORDS[1], drawn(2), WORDS[2], drawn(1), WORDS[3]]],
		["a comment over the last paragraph", TABLE.replace("Last", "%%hidden%%\n\nLast"), [WORDS[0], WORDS[1], drawn(2), WORDS[2], drawn(1), WORDS[3]]],
		["a footnote's text under it", `${TABLE}\n[^1]: The note.\n`, [WORDS[0], WORDS[1], drawn(2), WORDS[2], drawn(1), WORDS[3]]],
	])("control, a print that pairs, %s: each block at its own place", async (_case, text, want) => {
		road(true);
		const saved: Saved = { ...both, places: [{ pageId: id(1), from: text.indexOf("Last") }, { pageId: id(2), from: text.indexOf("Second") }] };
		const { post } = fakePlugin(saved, text);
		const root = inExport(render(text, "print"));
		await postProcess(post, root);
		expect(shown(root)).toEqual(want);
	});
});

describe("what else is rendered under the note's path inside an export's page: each copy of the whole note there has its blocks once, and nothing else has any", () => {
	const DAY = "# Morning\n\nTea at seven.\n\n# Noon\n\nSoup.\n\n# Night\n\nSleep.\n", OTHER = "Another note, which is exported.\n";
	const id = (n: number): string => `note-1.block${n}`, drawn = (n: number): string => `plugin picture ${pictureOf(id(n))}`;
	const both: Saved = { places: [{ pageId: id(1), from: DAY.indexOf("Sleep") }, { pageId: id(2), from: DAY.indexOf("Soup") }], twice: [], unplaced: [] };
	const AT_PLACES = ["Morning", "Tea at seven.", "Noon", drawn(2), "Soup.", "Night", drawn(1), "Sleep."];
	const AT_END = ["Morning", "Tea at seven.", "Noon", "Soup.", "Night", "Sleep.", drawn(2), drawn(1)];
	const CACHES: [string, string | null, string[]][] = [
		["the cache fits the page", DAY, AT_PLACES],
		["the note is not in the cache", null, AT_END],
		["the cache has not seen the last paragraph", DAY.replace("\n\nSleep.", ""), AT_END],
	];
	const PIECES: [string, string, string][] = [
		["a heading of it", "Note#Noon", "# Noon\n\nSoup.\n"],
		["one paragraph of it by its id", "Note#^soup", "Soup.\n"],
		["a heading of the note the line is in", "#Noon", "# Noon\n\nSoup.\n"],
	];
	function embedIn(into: El, src: string, text: string): El {
		const view = render(text, "embed"), embed = topOf(view);
		embed.attrs.src = src;
		into.createEl("p").insertBefore(embed, null);
		return inPage(view);
	}
	const after2 = (list: readonly string[], more: readonly string[]): string[] => [...list.slice(0, 2), ...more, ...list.slice(2)];
	const words = (text: string): string[] => shown(render(text, "print"));
	const pieceOf = (cached: string | null, src: string, text: string): string[] => (cached === DAY && src.endsWith("#Noon") ? ["Noon", drawn(2), "Soup."] : words(text));

	describe.each(CACHES)("%s", (_cache, cached, whole) => {
		it.each(PIECES)("an embed of %s in another note's export has a heading's own block, and no other", async (_piece, src, text) => {
			road(true);
			const { post } = fakePlugin(both, DAY, cached), page = inExport(render(OTHER, "print")), view = embedIn(page.childNodes[0]!, src, text);
			await postProcess(post, view);
			expect(shown(view)).toEqual(pieceOf(cached, src, text));
		});

		it.each(PIECES)("the exported note embeds %s: the page has its blocks once, the piece its own, whichever is drawn first, and both at once", async (_piece, src, text) => {
			for (const first of ["page", "piece", "page, and the piece at once", "piece, and the page at once"] as const) {
				road(true);
				const { post } = fakePlugin(both, DAY, cached), page = inExport(render(DAY, "print")), view = embedIn(page.childNodes[1]!, src, text), roots = first.startsWith("page") ? [page, view] : [view, page];
				if (first.endsWith("once")) await Promise.all(roots.map((root) => postProcess(post, root)));
				else for (const root of roots) await postProcess(post, root);
				expect(shown(page), `the ${first} first`).toEqual(after2(whole, pieceOf(cached, src, text)));
			}
		});

		it.each([
			["a value in a line, as Dataview", "span", ""],
			["the words of a callout, as Admonition", "div", "callout-content"],
			["a view with Obsidian's own class", "div", "markdown-preview-view markdown-rendered"],
		])("another plugin renders %s in the exported note and in an embed of it: no block in its words", async (_plugin, tag, cls) => {
			for (const first of ["the note", "the words"] as const) for (const shape of ["print", "embed"] as const) {
				road(true);
				const { post } = fakePlugin(both, DAY, cached), note = inExport(render(DAY, shape));
				const own = inPage(note.childNodes[1]!.createEl(tag, { cls }));
				own.createEl("p", { text: "42" });
				for (const root of first === "the note" ? [note, own] : [own, note]) await postProcess(post, root);
				expect(shown(own), `${shape}, ${first} first`).toEqual(["42"]);
				expect(shown(note), `${shape}, ${first} first`).toEqual(after2(whole, ["42"]));
			}
		});

		it("another plugin renders a line of its own beside the page, in the export's div: no block in it", async () => {
			road(true);
			const { post } = fakePlugin(both, DAY, cached), page = inExport(render(DAY, "print")), line = inPage(page.parentElement!.createDiv({ cls: "page-header" }));
			line.createEl("p", { text: "Page 1" });
			await postProcess(post, line);
			await postProcess(post, page);
			expect(shown(line)).toEqual(["Page 1"]);
			expect(shown(page)).toEqual(whole);
		});

		it("the whole note embedded twice on one page: each embed has its blocks once, one after the other and both at once", async () => {
			for (const atOnce of [false, true]) {
				road(true);
				const { post } = fakePlugin(both, DAY, cached), page = inExport(render(OTHER, "print")), views = [1, 2].map(() => embedIn(page.childNodes[0]!, "Note", DAY));
				if (atOnce) await Promise.all(views.map((view) => postProcess(post, view)));
				else for (const view of views) await postProcess(post, view);
				for (const view of views) expect(shown(view), `at once ${atOnce}`).toEqual(whole);
			}
		});

		it("a piece of the note and the whole note embedded on one page: the whole one has its blocks once, the piece its own", async () => {
			for (const wholeFirst of [false, true]) {
				road(true);
				const { post } = fakePlugin(both, DAY, cached), page = inExport(render(OTHER, "print")), into = page.childNodes[0]!;
				const piece = embedIn(into, "Note#Noon", PIECES[0]![2]), all = embedIn(into, "Note", DAY);
				for (const view of wholeFirst ? [all, piece] : [piece, all]) await postProcess(post, view);
				expect(shown(piece), `the whole one first ${wholeFirst}`).toEqual(pieceOf(cached, "Note#Noon", PIECES[0]![2]));
				expect(shown(all), `the whole one first ${wholeFirst}`).toEqual(whole);
			}
		});

		it("control: the whole note embedded in a callout, and in a piece of another note: its blocks once", async () => {
			road(true);
			const { post } = fakePlugin(both, DAY, cached), page = inExport(render(OTHER, "print")), into = page.childNodes[0]!;
			const views = [embedIn(into.createDiv({ cls: "callout" }).createDiv({ cls: "callout-content" }), "Note", DAY), embedIn(embedIn(into, "Other#Part", "A part.\n"), "Note", DAY)];
			for (const view of views) {
				await postProcess(post, view);
				expect(shown(view)).toEqual(whole);
			}
		});
	});

	async function exported(saved: Saved, text: string, src: string, piece: string): Promise<string[]> {
		road(true);
		const { post } = fakePlugin(saved, text), view = embedIn(inExport(render(OTHER, "print")).childNodes[0]!, src, piece);
		await postProcess(post, view);
		return shown(view);
	}
	const one = (from: number): Saved => ({ places: [{ pageId: id(1), from }], twice: [], unplaced: [] });

	it("an embed of a heading in an export: a block under each of the three others, none under it: none; one under it: that one once", async () => {
		const text = "# Left\n\nPara.\n\n# Bare\n\nKettle.\n\n# Right\n\nClock.\n\n# Tail\n", bare = "# Bare\n\nKettle.\n\n", at = (word: string): number => text.indexOf(word);
		const others = [{ pageId: id(1), from: at("Para.") + 6 }, { pageId: id(3), from: at("Clock.") + 7 }];
		expect(await exported({ places: others, twice: [], unplaced: [] }, text, "Note#Bare", bare)).toEqual(["Bare", "Kettle."]);
		expect(await exported({ places: [...others, { pageId: id(2), from: at("Kettle.") + 8 }], twice: [], unplaced: [] }, text, "Note#Bare", bare)).toEqual(["Bare", "Kettle.", drawn(2)]);
		expect(await exported({ places: [], twice: [id(1)], unplaced: [id(2)] }, text, "Note#Bare", bare), "with no one place").toEqual(["Bare", "Kettle."]);
	});

	it.each<[string, string, string, string, string[]]>([
		["right under the heading", "Soup", "Note#Noon", "# Noon\n\nSoup.\n\n", ["Noon", drawn(1), "Soup."]],
		["right over the next heading", "# Night", "Note#Noon", "# Noon\n\nSoup.\n\n", ["Noon", "Soup.", drawn(1)]],
		["right over the heading itself", "# Noon", "Note#Noon", "# Noon\n\nSoup.\n\n", ["Noon", "Soup."]],
		["at the note's end", "", "Note#Night", "# Night\n\nSleep.\n", ["Night", "Sleep.", drawn(1)]],
	])("an embed of a heading in an export, a block %s", async (_where, word, src, piece, want) => {
		expect(await exported(one(word === "" ? DAY.length : DAY.indexOf(word)), DAY, src, piece)).toEqual(want);
	});

	it.each(WALKS)("a block at every line of a note, %s: an embed of each heading in an export has it where an embed of the whole note there has it under that heading, or not at all", async (_note, text) => {
		for (let from = 0; from <= text.length; from = text.indexOf("\n", from) < 0 ? text.length + 1 : text.indexOf("\n", from) + 1) {
			road(true);
			const saved: Saved = { places: [{ pageId: id(1), from }, { pageId: id(3), from: text.length }], twice: [], unplaced: [] }, whole = await exported(saved, text, "Note", text);
			for (const { src, piece, of } of headingsOf(text)) expect(await exported(saved, text, src, piece), `${src}, at ${from}`).toEqual(of(whole));
		}
	});

	it.each([["between two others", "# Evening\n\nFish.\n"], ["the note's last", ""]])("an embed in an export of a heading with nothing but a block under it, %s: the block once, under the heading, and no other", async (_place, rest) => {
		const text = `# Noon\n\nSoup.\n\n# Sketch\n\n${rest}`, saved: Saved = { places: [{ pageId: id(1), from: text.indexOf("Soup.") + 6 }, { pageId: id(2), from: text.indexOf("# Sketch") + 9 }], twice: [], unplaced: [] };
		if (rest) saved.places.push({ pageId: id(3), from: text.length });
		expect(await exported(saved, text, "Note#Sketch", "# Sketch\n\n")).toEqual(["Sketch", drawn(2)]);
	});

	it("an embed of a heading in an export, with headings under it: their blocks too, to the next heading that is not under it", async () => {
		const text = "# Day\n\n## Noon\n\nSoup.\n\n### Later\n\nTea.\n\n## Night\n\nSleep.\n", noon = "## Noon\n\nSoup.\n\n### Later\n\nTea.\n\n";
		const saved: Saved = { places: ["Soup", "Tea", "Sleep"].map((word, k) => ({ pageId: id(k + 1), from: text.indexOf(word) })), twice: [], unplaced: [] };
		const plain = (list: string[]): string[] => list.map((line) => line.replace(/^#+ /, ""));
		for (const src of ["Note#Noon", "Note#Day#Noon", "#noon"]) expect(plain(await exported(saved, text, src, noon)), src).toEqual(["Noon", drawn(1), "Soup.", "Later", drawn(2), "Tea."]);
	});

	it("an embed of a heading in an export, its heading written with marks the link does not have: its block", async () => {
		const text = "# **Tea**: at [[Noon|noon]]\n\nGreen.\n\n# Night\n\nSleep.\n";
		expect(await exported(one(text.indexOf("Green")), text, "Note#Tea at Noon noon", "# **Tea**: at [[Noon|noon]]\n\nGreen.\n\n")).toEqual(["**Tea**: at [[Noon|noon]]", drawn(1), "Green."]);
	});

	it("an embed of a heading in an export that the note has twice: the link's path says which, and a path that names both the first, as Obsidian shows it; one the note has no more, or that shows other parts: none", async () => {
		const text = "# Monday\n\n## Tea\n\nGreen.\n\n# Friday\n\n## Tea\n\nBlack.\n", friday = "## Tea\n\nBlack.\n", monday = "## Tea\n\nGreen.\n\n", [first, last] = [one(text.indexOf("Green")), one(text.indexOf("Black"))];
		for (const src of ["Note#Tea", "Note#Monday#Tea"]) {
			expect(await exported(first, text, src, monday), src).toEqual(["Tea", drawn(1), "Green."]);
			expect(await exported(last, text, src, monday), src).toEqual(["Tea", "Green."]);
		}
		expect(await exported(last, text, "Note#Friday#Tea", friday)).toEqual(["Tea", drawn(1), "Black."]);
		expect(await exported(first, text, "Note#Friday#Tea", friday)).toEqual(["Tea", "Black."]);
		expect(await exported(last, text, "Note#Lunch", friday)).toEqual(["Tea", "Black."]);
		expect(await exported(last, text, "Note#Friday#Tea", `${friday}\nMilk.\n`)).toEqual(["Tea", "Black.", "Milk."]);
	});

	it("an embed of a heading in an export that differs from another by a sign alone, or is an emoji alone: a block of the one Obsidian shows", async () => {
		const text = "# \u2600\uFE0F\n\nTea.\n\n# \u{1F319}\n\nSleep.\n", signs = "# C\n\nTea.\n\n# C++\n\nSleep.\n";
		expect(await exported(one(text.indexOf("Sleep")), text, "Note#\u{1F319}", "# \u{1F319}\n\nSleep.\n")).toEqual(["\u{1F319}", drawn(1), "Sleep."]);
		expect(await exported(one(signs.indexOf("Tea")), signs, "Note#C", "# C\n\nTea.\n\n")).toEqual(["C", drawn(1), "Tea."]);
	});

	it.each([["a comment", "%%hidden%%"], ["a link's address", "[sea]: https://example.com/sea"], ["a footnote's text", "[^1]: Deep."]])("an embed in an export of the one heading a note has, %s over it: a block with no one place too, as before", async (_what, line) => {
		const text = `${line}\n\n# Day\n\nTea.\n`;
		expect(await exported({ places: [], twice: [id(1)], unplaced: [id(2)] }, text, "Note#Day", "# Day\n\nTea.\n")).toEqual(["Day", "Tea.", drawn(1), drawn(2)]);
	});

	async function late(saved: Saved, text: string, src: string, piece: string, o: { cached?: string; headings?: ReturnType<typeof cachedHeadings>; open?: [string, Saved["places"]] }): Promise<string[]> {
		road(true);
		const { post } = fakePlugin(saved, text, o.cached ?? text, o.headings), view = embedIn(inExport(render(OTHER, "print")).childNodes[0]!, src, piece), editor = o.open && noteOpen(...o.open);
		await postProcess(post, view);
		editor?.destroy();
		return shown(view);
	}

	it("an embed of a heading in an export, the list of parts with two names the other way round, or a line behind: no block of another heading, as before", async () => {
		const text = "# Day\n\nTea.\n\n# Night\n\nSleep.\n", night = "# Night\n\nSleep.\n", saved = one(text.indexOf("Tea."));
		expect(await late(saved, text, "Note#Night", night, { cached: "# Night\n\nTea.\n\n# Day\n\nSleep.\n" })).toEqual(["Night", "Sleep."]);
		expect(await late(one(text.indexOf("# Night")), text, "Note#Night", night, { cached: "# Day\n\n# Night\n\nTea.\n\nSleep.\n" })).toEqual(["Night", "Sleep."]);
		expect(await late(saved, text, "Note#Night", night, {}), "control").toEqual(["Night", "Sleep."]);
	});

	it("an embed of a heading in an export, the place not saved yet: where the open editor has it; the editor ahead of the file: none, as before", async () => {
		const text = "# Day\n\nMore tea.\n\nSoup.\n\n# Night\n\nSleep.\n", day = "# Day\n\nMore tea.\n\nSoup.\n\n", old = one(12), now = one(text.indexOf("Soup.")).places;
		expect(await late(old, text, "Note#Day", day, { open: [text, now] })).toEqual(["Day", "More tea.", drawn(1), "Soup."]);
		expect(await late(old, text, "Note#Day", day, { open: [text.replace("More", "Much more"), now] })).toEqual(["Day", "More tea.", "Soup."]);
		expect(await late(old, text, "Note#Day", day, {}), "the saved place in the middle of a line").toEqual(["Day", "More tea.", "Soup."]);
	});

	it.each([...WALKS, ["one letter each, no blank line under a heading", "x\n\n# A\np\n# B\nq"]])("a note with Windows line ends, a block at every line, %s: the export of the note and embeds of it and of each heading in one have it where they have it with plain ones", async (_note, text) => {
		let odd = false;
		const [windows, mixed] = [text.replace(/\n/g, "\r\n"), text.replace(/\n/g, () => ((odd = !odd) ? "\r\n" : "\n"))];
		for (let from = 0; from <= text.length; from = text.indexOf("\n", from) < 0 ? text.length + 1 : text.indexOf("\n", from) + 1) {
			const saved: Saved = { places: [{ pageId: id(1), from }, { pageId: id(3), from: text.length }], twice: [], unplaced: [] };
			for (const { src, piece } of [{ src: "Note", piece: text }, ...headingsOf(text)]) for (const file of [windows, mixed]) expect(await late(saved, file, src, piece, { cached: text }), `${src}, at ${from}, mixed ${file === mixed}`).toEqual(await exported(saved, text, src, piece));
			const pages = [text, windows, mixed].map((file) => ({ page: inExport(render(text, "print")), post: fakePlugin(saved, file, text).post }));
			for (const { page, post } of pages) await postProcess(post, page);
			for (const { page } of pages) expect(shown(page), `the note's own page, at ${from}`).toEqual(shown(pages[0]!.page));
		}
	});

	it("an embed of a heading in an export, the list of parts of a text in which that heading stood lower: a heading that only begins with its name does not pass for it", async () => {
		const text = "# A\np\n# AA\nq", saved = one(text.indexOf("q"));
		expect(await late(saved, text, "Note#A", "# A\np\n", { cached: "# B\np\n# A\nq" })).toEqual(["A", "p"]);
		expect(await late(saved, text, "Note#AA", "# AA\nq", {}), "control").toEqual(["AA", drawn(1), "q"]);
	});

	it("an embed in an export of the one heading a note has: its blocks and one with no one place, as before", async () => {
		for (const text of ["# Noon\n\nSoup.\n", "---\ntags: day\n---\n# Noon\n\nSoup.\n"]) expect(await exported({ ...one(text.indexOf("Soup")), twice: [id(2)] }, text, "Note#Noon", "# Noon\n\nSoup.\n")).toEqual(["Noon", drawn(1), "Soup.", drawn(2)]);
	});

	it("an embed of a heading in an export, a line just added to its last text that the list does not have: its blocks, as before", async () => {
		for (const text of ["# Noon\n\nSoup.\nBread.\n", "# Noon\n\nSoup.\nBread."]) {
			expect(await late({ ...one(text.indexOf("Soup.")), twice: [id(2)] }, text, "Note#Noon", text, { cached: "# Noon\n\nSoup.\n" })).toEqual(["Noon", drawn(1), "Soup. Bread.", drawn(2)]);
			expect(await late(one(text.length), text, "Note#Noon", text, { cached: "# Noon\n\nSoup.\n" })).toEqual(["Noon", "Soup. Bread.", drawn(1)]);
		}
	});

	it("an embed of a heading in an export that stands inside a quote, which is all the note has: its block, as before", async () => {
		const text = "> Day\n> # Noon\n> Soup.\n", heading = { heading: "Noon", level: 1, position: { start: { line: 1 }, end: { line: 1 } } };
		expect(await late(one(text.length), text, "Note#Noon", text, { headings: [heading] })).toEqual(["> Day > # Noon > Soup.", drawn(1)]);
	});

	it("an embed of a heading in an export, the list of parts longer than the note is now: none", async () => {
		road(true);
		const noon = "# Noon\n\nSoup.\n\n", { post } = fakePlugin(both, DAY, `# Dawn\n\nMilk.\n\n${DAY}`), view = embedIn(inExport(render(OTHER, "print")).childNodes[0]!, "Note#Noon", noon);
		await postProcess(post, view);
		expect(shown(view)).toEqual(["Noon", "Soup."]);
	});

	it.each([
		["the page of the export", "print"],
		["an embed of the note in one", "embed"],
	] as const)("%s drawn again beside its first drawing, the note not in the cache: each block once, one after the other and both at once", async (_copy, shape) => {
		for (const atOnce of [false, true]) {
			road(true);
			const { post } = fakePlugin(both, DAY, null), first = inExport(render(DAY, shape)), box = first.parentElement!;
			box.insertBefore(render(DAY, "print"), null);
			const second = inPage(box.childNodes[box.childNodes.length - 1]!);
			if (atOnce) await Promise.all([first, second].map((root) => postProcess(post, root)));
			else for (const root of [first, second]) await postProcess(post, root);
			expect(shown(box).filter((s) => s.startsWith("plugin")).sort(), `at once ${atOnce}`).toEqual([drawn(1), drawn(2)]);
		}
	});
});

describe("words another plugin draws under the note's path, as many of them as the note has parts: no block in them inside a copy of the note", () => {
	withSizes();
	const ONLY = "Only words.\n", one: Saved = { places: [{ pageId: ID, from: 0 }], twice: [], unplaced: [] }, NOTE_ONCE = [`plugin picture ${PICTURE}`, "Only words."];
	type Post = (el: unknown, ctx: unknown) => unknown;
	const SAYS = ["42", '<img src="boat.png">', "Only words."];
	function line(says = "42"): El {
		const own = new El("SPAN");
		own.createEl("p", { text: says });
		return Object.assign(own, { isConnected: false });
	}
	const put = (own: El, into: El): void => void Object.assign(into.insertBefore(own, null), { isConnected: true, ownerDocument: into.ownerDocument });
	function reading(post: Post): { copy: El; into: El; draw: () => Promise<void> } {
		const copy = new El("DIV", "markdown-preview-view markdown-rendered"), sizer = copy.createDiv({ cls: "markdown-preview-sizer markdown-preview-section" }), into = new El("DIV");
		into.insertBefore(blockOf("paragraph", ["Only words."]), null);
		return { copy, into, draw: async () => {
			const drawn = post(into, { sourcePath: NOTE, getSectionInfo: () => ({ text: ONLY, lineStart: 0, lineEnd: 0 }), containerEl: sizer });
			sizer.insertBefore(into, null);
			await drawn;
		} };
	}
	const whole = (root: El) => (post: Post): { copy: El; into: El; draw: () => Promise<void> } => ({ copy: root, into: root.childNodes[0]!, draw: () => postProcess(post, root) });
	const COPIES: [string, (post: Post) => { copy: El; into: El; draw: () => Promise<void> }][] = [
		["the page of an export", (post) => whole(inExport(render(ONLY, "print")))(post)],
		["an embed of the note in an export", (post) => whole(inExport(render(ONLY, "embed")))(post)],
		["an embed of the note on the screen", (post) => whole(render(ONLY, "embed"))(post)],
		["the note's own Reading view", reading],
	];
	describe.each(COPIES)("%s", (_copy, make) => {
		it.each(["the note", "the words"] as const)("drawn in it, %s first: the block stands in the note alone", async (first) => {
			for (const says of SAYS) {
				road(true);
				told.length = 0;
				const { post } = fakePlugin(one, ONLY), { copy, into, draw } = make(post), own = line(says);
				put(own, into);
				const calls = [draw, () => postProcess(post, own)];
				await Promise.all((first === "the note" ? calls : calls.reverse()).map((call) => call()));
				expect(shown(own)).toEqual([says]);
				expect(shown(copy)).toEqual([...NOTE_ONCE, says]);
				expect([toldTo(own), told.length], "to the ink: in the note alone").toEqual([[], 1]);
			}
		});

		it("put into it while they are drawn", async () => {
			for (const says of SAYS) {
				road(true);
				told.length = 0;
				const { post } = fakePlugin(one, ONLY), { copy, into, draw } = make(post), own = line(says);
				await draw();
				const drawn = postProcess(post, own);
				put(own, into);
				await drawn;
				expect(shown(copy)).toEqual([...NOTE_ONCE, says]);
				expect([toldTo(own), told.length], "to the ink: in the note alone").toEqual([[], 1]);
			}
		});

		it("put into it once they are drawn", async () => {
			for (const says of SAYS.slice(0, 2)) {
				road(true);
				told.length = 0;
				const { post } = fakePlugin(one, ONLY), { copy, into, draw } = make(post), own = line(says);
				await draw();
				await postProcess(post, own);
				put(own, into);
				expect(shown(copy)).toEqual([...NOTE_ONCE, says]);
				expect([toldTo(own), told.length], "to the ink: in the note alone").toEqual([[], 1]);
			}
		});
	});

	it.each(["before they are drawn", "while they are drawn", "once they are drawn"] as const)("a line in the note's editor, put there %s", async (when) => {
		for (const says of when.startsWith("once") ? SAYS.slice(0, 2) : SAYS) {
			road(true);
			const { post } = fakePlugin(one, ONLY), text = openEditor(NOTE).createDiv({ cls: "cm-line" }), own = line(says);
			if (when.startsWith("before")) put(own, text);
			const drawn = postProcess(post, own);
			if (when.startsWith("while")) put(own, text);
			await drawn;
			if (when.startsWith("once")) put(own, text);
			expect(shown(own)).toEqual([says]);
			expect(told).toEqual([]);
		}
	});

	it.each(["before it is drawn", "while it is drawn"] as const)("control: an embed of the note in the note's own editor, put there %s: its block at its place", async (when) => {
		road(true);
		const { post } = fakePlugin(one, ONLY), text = openEditor(NOTE), view = Object.assign(render(ONLY, "embed"), { isConnected: false });
		if (when.startsWith("before")) put(topOf(view), text);
		const drawn = postProcess(post, view);
		if (when.startsWith("while")) put(topOf(view), text);
		await drawn;
		expect(shown(view)).toEqual(NOTE_ONCE);
	});

	it.each([[ONLY, "one part"], ["# Day\n\nOnly words.\n", "two parts"]])("another plugin renders the whole note, %j, and puts it into another note's editor while it is drawn: its block; into the note's own: none", async (text) => {
		for (const [path, blocks] of [["Folder/Other.md", 1], [NOTE, 0]] as const) {
			road(true);
			const { post } = fakePlugin(one, text), own = Object.assign(render(text, "print"), { isConnected: false }), drawn = postProcess(post, own);
			put(own, openEditor(path));
			await drawn;
			expect(shown(own).filter((line) => line.startsWith("plugin")), path).toHaveLength(blocks);
		}
	});

	it.each(["at once", "once it is drawn"] as const)("control: another plugin renders the whole note in a pane of its own, put into the page %s: its block at its place", async (when) => {
		road(true);
		const { post } = fakePlugin(one, ONLY), pane = new El("DIV", "view-content"), own = Object.assign(render(ONLY, "print"), { isConnected: false });
		if (when === "at once") put(own, pane);
		await postProcess(post, own);
		if (when !== "at once") put(own, pane);
		expect(shown(own)).toEqual(NOTE_ONCE);
	});

	const WHOLE: [string, () => El][] = [
		["the page of an export", () => inExport(render(ONLY, "print"))],
		["an embed of the note", () => render(ONLY, "embed")],
		["a hover drawn whole", () => inHover("Only words.")],
		["the whole note in a pane of another plugin", () => {
			const own = new El("DIV", "workspace-leaf-content").createDiv({ cls: "view-content" }).createDiv();
			own.createEl("p", { text: "Only words." });
			return own;
		}],
	];
	describe.each(WHOLE)("%s, by what the call names as its container", (where, make) => {
		it.each([["itself", 0], ["what it stands in", 1], ["two above it", 2]] as const)("%s: its block once, and none in a line another plugin draws in it", async (_container, up) => {
			const above = (el: El): El => [0, 1].slice(0, up).reduce((at) => at.parentElement!, el);
			for (const says of where.startsWith("the whole note") ? SAYS.slice(0, 2) : SAYS) {
				road(true);
				told.length = 0;
				const { post } = fakePlugin(one, ONLY), root = make(), own = line(says);
				await postProcess(post, root, above(root));
				expect(shown(root)).toEqual(NOTE_ONCE);
				put(own, root.childNodes[root.childNodes.length - 1]!);
				await postProcess(post, own, above(own));
				expect(shown(root)).toEqual([...NOTE_ONCE, says]);
				expect([toldTo(root), toldTo(own)]).toEqual([[ID], []]);
			}
		});
	});

	it.each(COPIES)("a block left out in another plugin's words is told and remembered nowhere: %s", async (_copy, make) => {
		road(true);
		const { post } = fakePlugin(one, ONLY), { into, draw } = make(post), set = vi.spyOn(Map.prototype, "set"), taken = vi.spyOn(Map.prototype, "delete");
		const kept = (): unknown[] => [...set.mock.calls, ...taken.mock.calls].filter(([key]) => key === ID).map((call) => call[1] as unknown);
		await draw();
		expect(kept(), "control: the note's own block").not.toEqual([]);
		for (const says of SAYS) {
			set.mockClear();
			taken.mockClear();
			told.length = 0;
			const own = line(says);
			put(own, into);
			await postProcess(post, own);
			expect([kept(), told]).toEqual([[], []]);
		}
	});

	it("another plugin empties its pane and renders the whole note into it anew, into the same element or into one in it: its block each time", async () => {
		road(true);
		const { post } = fakePlugin(one, ONLY), pane = new El("DIV", "view-content");
		for (const inside of [false, false, true]) {
			pane.childNodes = [];
			const own = inside ? pane.createDiv() : pane;
			own.createEl("p", { text: "Only words." });
			await postProcess(post, own);
			expect(shown(pane)).toEqual(NOTE_ONCE);
		}
	});

	it("another plugin renders a line right into its pane, then the whole note into an element of that pane: the note has its block", async () => {
		road(true);
		const { post } = fakePlugin(one, ONLY), pane = new El("DIV", "view-content");
		pane.createEl("p", { text: "42" });
		await postProcess(post, pane);
		const own = pane.createDiv();
		own.createEl("p", { text: "Only words." });
		await postProcess(post, own);
		expect(shown(pane)).toEqual(["42", ...NOTE_ONCE]);
	});

	it.each(["print", "embed"] as const)("control, %s: the whole note embedded in itself, and in a callout there: each has its block", async (shape) => {
		road(true);
		const { post } = fakePlugin(one, ONLY), copy = shape === "print" ? inExport(render(ONLY, shape)) : render(ONLY, shape), into = copy.childNodes[0]!;
		const views = [into, into.createDiv({ cls: "callout" }).createDiv({ cls: "callout-content" })].map((at) => {
			const view = render(ONLY, "embed");
			at.insertBefore(topOf(view), null);
			return Object.assign(view, { ownerDocument: copy.ownerDocument });
		});
		await postProcess(post, copy);
		for (const view of views) await postProcess(post, view);
		for (const view of views) expect(shown(view)).toEqual(NOTE_ONCE);
		expect(shown(copy).filter((s) => s.startsWith("plugin"))).toHaveLength(3);
	});
});

describe("a piece of the note rendered under its path: no block in it that is not its own, but where the cache is older than the note", () => {
	withSizes();
	const DAY = "# Morning\n\nTea at seven.\n\n# Noon\n\nSoup.\n", NOON = "# Noon\n\nSoup.\n", OTHER = "Another note.\n";
	const saved: Saved = { places: [{ pageId: ID, from: DAY.indexOf("Soup") }], twice: [], unplaced: ["note-1.block2"] };
	const OLDER = "# Morning\n\nTea at seven.\n";
	const page = (where: string): { root: El; into: El } => {
		const root = where === "export" ? inExport(render(OTHER, "print")) : render(OTHER, "print");
		return { root, into: root.childNodes[0]! };
	};

	it.each([
		["right in the page", "", ""],
		["in an element with an embed's own class", "markdown-embed", ""],
		["in an embed of another whole note", "", "Other"],
	])("an export, a box with the class of an embed's content and no link, %s: no block of a piece in it", async (_where, cls, inside) => {
		for (const cached of [DAY, null]) {
			road(true);
			const { post } = fakePlugin(saved, DAY, cached);
			let { into } = page("export");
			if (inside) {
				const outer = render("Its words.\n", "embed");
				topOf(outer).attrs.src = inside;
				into.insertBefore(topOf(outer), null);
				into = outer.childNodes[0]!;
			}
			const view = render(NOON, "print");
			into.createDiv({ cls }).createDiv({ cls: "markdown-embed-content" }).insertBefore(view, null);
			await postProcess(post, inPage(view));
			expect(shown(view), cached === null ? "not in the cache" : "in the cache").toEqual(["Noon", "Soup."]);
			expect(told).toEqual([]);
		}
	});

	it.each([
		["the app's own shape", (view: El) => topOf(view)],
		["the link one element further out", (view: El) => {
			const link = new El("SPAN", "internal-embed is-loaded"), inner = topOf(view);
			link.attrs.src = inner.attrs.src!;
			delete inner.attrs.src;
			link.insertBefore(inner, null);
			return link;
		}],
	])("control, an export: an embed of the whole note, not in the cache, alone and inside an embed of another note, %s: its blocks once", async (_shape, linked) => {
		for (const inside of [false, true]) {
			road(true);
			const { post } = fakePlugin(saved, DAY, null), view = render(DAY, "embed");
			let { into } = page("export");
			if (inside) {
				const outer = render("Its words.\n", "embed");
				topOf(outer).attrs.src = "Other";
				into.insertBefore(topOf(outer), null);
				into = outer.childNodes[0]!;
			}
			into.insertBefore(linked(view), null);
			await postProcess(post, inPage(view));
			expect(shown(view)).toEqual(["Morning", "Tea at seven.", "Noon", "Soup.", `plugin picture ${PICTURE}`, `plugin picture ${pictureOf("note-1.block2")}`]);
		}
	});

	const AS_BEFORE = ["Noon", "Soup.", `plugin picture ${PICTURE}`, `plugin picture ${pictureOf("note-1.block2")}`];

	it.each(["export", "screen"])("%s: an embed of a heading of the note, as many parts as an older list of it has: the note's blocks, as before", async (where) => {
		road(true);
		const { post } = fakePlugin(saved, DAY, OLDER), view = render(NOON, "embed");
		topOf(view).attrs.src = "Note#Noon";
		page(where).into.insertBefore(topOf(view), null);
		await postProcess(post, where === "export" ? inPage(view) : view);
		expect(shown(view)).toEqual(AS_BEFORE);
	});

	it.each(["export", "screen"])("%s, an older list that fits the piece: another note with the whole note and the piece, whichever is first, has them in the piece as before", async (where) => {
		for (const wholeFirst of [true, false]) {
			road(true);
			const { post } = fakePlugin(saved, DAY, OLDER), { into } = page(where), at = (el: El): El => (where === "export" ? inPage(el) : el);
			const whole = render(DAY, "embed"), piece = render(NOON, "embed");
			topOf(piece).attrs.src = "Note#Noon";
			for (const view of [whole, piece]) into.insertBefore(topOf(view), null);
			for (const view of wholeFirst ? [whole, piece] : [piece, whole]) await postProcess(post, at(view));
			expect(shown(piece)).toEqual(AS_BEFORE);
			expect(shown(whole).filter((line) => line.startsWith("plugin"))).toHaveLength(where === "export" ? 2 : 0);
		}
	});

	it("an export of the note with a heading of it embedded in it, an older list that fits the piece: the page has its blocks once, the piece none", async () => {
		road(true);
		const { post } = fakePlugin(saved, DAY, OLDER), root = inExport(render(DAY, "print")), piece = render(NOON, "embed");
		topOf(piece).attrs.src = "Note#Noon";
		root.childNodes[1]!.insertBefore(topOf(piece), null);
		await postProcess(post, root);
		await postProcess(post, inPage(piece));
		expect(shown(piece)).toEqual(["Noon", "Soup."]);
		expect(shown(root).filter((line) => line.startsWith("plugin"))).toHaveLength(2);
	});

	it.each(["export", "screen"])("control, %s: an embed of the one paragraph a note has, by its id: its block, as before", async (where) => {
		road(true);
		const text = "Only words. ^only\n", { post } = fakePlugin({ places: [{ pageId: ID, from: 0 }], twice: [], unplaced: [] }, text), view = render(text, "embed");
		topOf(view).attrs.src = "Note#^only";
		page(where).into.insertBefore(topOf(view), null);
		await postProcess(post, where === "export" ? inPage(view) : view);
		expect(shown(view)).toEqual([`plugin picture ${PICTURE}`, "Only words. ^only"]);
	});
});

describe("a render under the note's path that stands in no copy of it, told by its words: another plugin's value has no block, the whole note in a pane of its own has them", () => {
	withSizes();
	const PIC = "![[boat.png]]", first: Saved = { places: [{ pageId: ID, from: 0 }], twice: [], unplaced: [] };
	const count = (root: El): number => root.all().filter((n) => n.attrs[BLOCK_PICTURE_ATTR] !== undefined).length;
	function box(blocks: readonly (readonly [string, string])[], pane: boolean): El {
		const own = new El("DIV");
		for (const [tag, html] of blocks) own.createEl(tag, { text: html });
		if (pane) new El("DIV", "view-content").insertBefore(own, null);
		return Object.assign(own, { isConnected: pane });
	}

	it.each([
		["a number", "Only words.", "42"],
		["a date", "Only words.", "26 December 2026"],
		["a date the paragraph has too", "Met on 2026-12-26 at noon.", "2026-12-26"],
		["the note's own name, in a paragraph that has that word", "This Note is about tea.", "Note"],
		["the first of three words", "Buy milk today", "Buy"],
		["one word of the paragraph, bold", "Only three words.", "<strong>words</strong>"],
		["several words", "Only words.", "Three tasks are open"],
		["several words of the paragraph, less than half", "Buy milk and bread today.", "and bread"],
		["the paragraph's one word and more", "Tasks", "Tasks: 5 open"],
		["the name behind a link's own text", "[[Boats and tides|here]]", "Boats and tides"],
		["a number, in a note that is one picture", PIC, "42"],
		["an empty one, shown as a dash", "Only words.", "-"],
		["nothing at all", "Only words.", ""],
		["an icon", "Only words.", '<svg class="svg-icon lucide-check" viewBox="0 0 24 24"><path d="M20 6 9 17l-5-5"></path></svg>'],
		["a tick box", "Only words.", '<input type="checkbox" checked="">'],
		["a bar", "Only words.", '<progress max="100" value="40"></progress>'],
		["a picture", "Only words.", '<img alt="A boat" src="boat.png">'],
	])("a value: %s: no block in it", async (_value, text, html) => {
		for (const pane of [false, true]) {
			road(true);
			const { post } = fakePlugin(first, `${text}\n`), own = box([["p", html]], pane);
			await postProcess(post, own);
			expect([count(own), toldTo(own)], pane ? "in a pane" : "in no page yet").toEqual([0, []]);
		}
	});

	it.each([
		["one word of a paragraph of two", "Buy milk", "Buy"],
	])("exactly half of the words, %s: taken for the note, its block", async (_value, text, html) => {
		for (const pane of [false, true]) {
			road(true);
			const { post } = fakePlugin(first, `${text}\n`), own = box([["p", html]], pane);
			await postProcess(post, own);
			expect([count(own), toldTo(own)], pane ? "in a pane" : "in no page yet").toEqual([1, [ID]]);
		}
	});

	const TASKS = "# Tasks\n\nOnly words.\n";
	it.each<[string, () => El]>([
		["the page of an export", () => inExport(render(TASKS, "print"))],
		["an embed on the screen", () => render(TASKS, "embed")],
	])("%s: another plugin's words of as many parts as the note has, there before they are drawn or put in meanwhile, have no block; the note has its own", async (_copy, make) => {
		for (const before of [true, false]) {
			road(true);
			const { post } = fakePlugin(first, TASKS), copy = make(), own = box([["h1", "Tasks"], ["p", "3 open"]], false);
			await postProcess(post, copy);
			const go = (): void => void Object.assign(copy.childNodes.at(-1)!.insertBefore(own, null), { isConnected: true, ownerDocument: copy.ownerDocument });
			if (before) go();
			const drawn = postProcess(post, own);
			if (!before) go();
			await drawn;
			expect([count(own), count(copy)], before ? "before" : "meanwhile").toEqual([0, 1]);
		}
	});

	it.each<[string, string, [string, string][]]>([
		["a table and three lines", "---\ntags: day\n---\n| One | Two |\n| --- | --- |\n| three | four |\n\nThe first words.\n\nThe words between.\n\nThe last words.", [["table", "<tr><th>A</th></tr><tr><td>b</td></tr>"], ["p", "Tothers others others."], ["p", "Tothers others others."], ["p", "Tothers others others."]]],
		["a heading and a list", "# Buy\n\n- milk\n- bread", [["h1", "Open"], ["ul", "<li>42</li><li>7</li>"]]],
		["a line and a table", "Boats by length.\n\n| Boat | Length |\n| - | - |\n| Tern | 7 |", [["p", "3 open"], ["table", "<tr><td>42</td><td>8</td></tr>"]]],
		["two lines", "One part.\n\nLast part.", [["p", "Something else"], ["p", "42"]]],
	])("another plugin's words of as many parts as the note has, %s, not one of them the note's: no block in a box of its own, nor in the note, put there once it is drawn", async (_parts, text, blocks) => {
		const last: Saved = { places: [{ pageId: ID, from: text.lastIndexOf("\n\n") + 2 }], twice: [], unplaced: [] };
		for (const where of ["in no page yet", "in a pane", "in the page of an export", "in an embed"]) {
			road(true);
			const { post } = fakePlugin(last, `${text}\n`), own = box(blocks, where === "in a pane");
			const copy = where.endsWith("export") ? inExport(render(`${text}\n`, "print")) : where.endsWith("embed") ? render(`${text}\n`, "embed") : null;
			if (copy) await postProcess(post, copy);
			await postProcess(post, own);
			copy?.childNodes.at(-1)!.insertBefore(own, null);
			expect([count(own), toldTo(own), copy ? count(copy) : 1], where).toEqual([0, [], 1]);
		}
	});

	it.each<[string, string, [string, string][], string?]>([
		["another plugin's own numbers in front of the headings", "# Sea\n\n# Boats\n\n# Tides", [["h1", "1 Sea"], ["h1", "2 Boats"], ["h1", "3 Tides"]]],
		["one heading, with a number of another plugin", "# Sea", [["h1", "1 Sea and more of it"]]],
		["a table with another plugin's numbers in it", "| A | B |\n| - | - |\n| x | y |", [["table", "<tr><td>1</td><td>A</td><td>1</td></tr><tr><td>2</td><td>x</td><td>22</td></tr>"]]],
		["a list another plugin has written over", "- one\n- two", [["ul", "<li>first of all</li><li>second of all</li>"]]],
		["two parts, one with other words now", "One part.\n\nLast part.", [["p", "One part."], ["p", "42"]]],
		["two parts, one word of them left, and in the other part", "One part.\n\nLast words.", [["p", "At last"], ["p", "42"]]],
		["a heading with another plugin's number and a list", "# Buy\n\n- milk\n- bread", [["h1", "1 Buy"], ["ul", "<li>milk</li><li>bread</li>"]]],
		["two tables of numbers alone", "| 1 | 2 |\n| - | - |\n| 3 | 4 |\n\n| 5 | 6 |\n| - | - |\n| 7 | 8 |", [["table", "<tr><td>1</td><td>2</td></tr><tr><td>3</td><td>4</td></tr>"], ["table", "<tr><td>5</td><td>6</td></tr><tr><td>7</td><td>8</td></tr>"]]],
		["two pictures alone, with another plugin's words under them", "![[boat.png]]\n\n![[sea.png]]", [["p", '<img src="boat.png">A tern'], ["p", '<img src="sea.png">A gull']]],
		["two code blocks alone, as they are", "```js\nlet a = 1;\n```\n\n```js\nlet b = 2;\n```", [["pre", "<code>let a = 1;</code>"], ["pre", "<code>let b = 2;</code>"]]],
		["two code blocks alone, both with another plugin's answer", "```dataview\nLIST\n```\n\n```tasks\nnot done\n```", [["div", "<ul><li>Tern</li></ul>"], ["div", "<ul><li>Paint her</li></ul>"]]],
		["a style of its own and a code block with another plugin's answer", "<style>.boat { color: red; }</style>\n\n```dataview\nLIST\n```", [["div", ""], ["div", "<ul><li>Tern</li></ul>"]]],
		["two parts that show no words yet", "One part.\n\nLast part.", [["p", '<span class="loading"></span>'], ["p", ""]]],
		["the list of its two parts older than its text, none of its words in the lines it has now", "New here.\n\nMore of it.\n\nOne part.\n\nLast part.", [["p", "One part."], ["p", "Last part."]], "One part.\n\nLast part."],
		["the list of its parts older than its text, which has words above now", "New words.\n\nOnly words.", [["p", "Only words."]], "Only words."],
		["the list of its parts older than its text, which had properties", "Only words.", [["p", "Only words."]], "---\ntags: day\n---\nOnly words."],
	])("the whole note, and it is not one plain paragraph, %s: its block, as before", async (_note, text, blocks, cached = text) => {
		for (const pane of [false, true]) {
			road(true);
			const { post } = fakePlugin(first, `${text}\n`, `${cached}\n`), own = box(blocks, pane);
			await postProcess(post, own);
			expect([count(own), toldTo(own)], pane ? "in a pane" : "in no page yet").toEqual([1, [ID]]);
		}
	});

	it.each<[string, string, [string, string][]]>([
		["plain words", "Only words, but some of them.", [["p", "Only words, but some of them."]]],
		["a paragraph of one word", "Tea", [["p", "Tea"]]],
		["a link with another text", "See [[Boats and tides of the north|this one]] first.", [["p", 'See <a class="internal-link" href="Boats and tides of the north">this one</a> first.']]],
		["a link alone, with another text", "[[Boats and tides|here]]", [["p", '<a class="internal-link" href="Boats and tides">here</a>']]],
		["a long web address behind a short word", "[docs](https://example.com/a/very/long/address?with=words&and=more)", [["p", '<a class="external-link" href="https://example.com/a/very/long/address?with=words&amp;and=more">docs</a>']]],
		["a web address with brackets in it, and words behind it", "[tides](https://example.com/sea_(north)/table/of/the/year) at seven", [["p", '<a class="external-link" href="https://example.com/sea_(north)/table/of/the/year">tides</a> at seven']]],
		["bold, code and a sign written as an entity", "Some **bold** and `code` & un**bro**ken.", [["p", "Some <strong>bold</strong> and <code>code</code> &amp; un<strong>bro</strong>ken."]]],
		["a tag", "A day at sea #boats/north", [["p", 'A day at sea <a class="tag" href="#boats/north">#boats/north</a>']]],
		["tasks, one done", "- [ ] buy milk\n- [x] call Tom", [["ul", '<li data-task=" "><input type="checkbox">buy milk</li><li data-task="x"><input type="checkbox">call Tom</li>']]],
		["a numbered list", "1. one thing\n2. another", [["ol", "<li>one thing</li><li>another</li>"]]],
		["a picture alone", PIC, [["p", '<span class="internal-embed" src="boat.png"></span>']]],
		["a picture and words", `Look: ${PIC}`, [["p", 'Look: <span class="internal-embed" src="boat.png"></span>']]],
		["a picture alone, by a name that stands below", "![A boat at sea][b]\n\n[b]: boat.png", [["p", '<img alt="A boat at sea" src="boat.png">']]],
		["a tag of HTML with its attributes", '<img alt="A boat at sea" title="Taken in May" width="200" src="boat.png">', [["p", '<img alt="A boat at sea" title="Taken in May" width="200" src="boat.png">']]],
		["a tag of HTML over two lines", '<iframe title="A boat at sea"\n  src="https://example.com/a/film"></iframe>', [["div", '<iframe title="A boat at sea" src="https://example.com/a/film"></iframe>']]],
		["a style of its own that is not shown", "<style>.boat { color: red; }</style>", [["div", ""]]],
		["a comment of HTML alone", "<!-- buy more tea -->", [["p", ""]]],
		["words, and a comment alone under them", "Tea at seven.\n\n%%buy more tea%%", [["p", "Tea at seven."]]],
		["a formula alone", "$$\\frac{a}{b}$$", [["p", '<span class="math math-block is-loaded"><mjx-container class="MathJax"></mjx-container></span>']]],
		["an embed of another note alone, not loaded yet", "![[Boats and tides#The north|the north]]", [["p", '<span class="internal-embed" src="Boats and tides#The north" alt="the north"></span>']]],
		["words, and an id on a line of its own", "Tea at seven.\n\n^tea-time", [["p", "Tea at seven."], ["p", ""]]],
		["a sign by its number", "&#8212;", [["p", "\u2014"]]],
		["a footnote written in its place", "Tea at seven.^[Green tea, from the north.]", [["p", 'Tea at seven.<sup class="footnote-ref" data-footnote-id="fnref-1"><a href="#fn-1">[1]</a></sup>']]],
		["code that is a tag, with its attributes", 'The `<div class="boat" data-length="12">`', [["p", 'The <code>&lt;div class="boat" data-length="12"&gt;</code>']]],
		["code with a type in it", "`Map<K, V>`", [["p", "<code>Map&lt;K, V&gt;</code>"]]],
		["a list of links, each of one letter", "- [A](https://example.com/a)\n- [B](https://example.com/b)", [["ul", '<li><a class="external-link" href="https://example.com/a">A</a></li><li><a class="external-link" href="https://example.com/b">B</a></li>']]],
		["an embed of another note alone, with its name in it", "![[Boats and tides]]", [["p", '<span class="internal-embed" src="Boats and tides">Boats and tides</span>']]],
		["a list of empty tasks", "- [ ]\n- [x]", [["ul", '<li data-task=" "><input type="checkbox"></li><li data-task="x"><input type="checkbox"></li>']]],
		["a value still as code", "Made `= this.file.name` today", [["p", "Made <code>= this.file.name</code> today"]]],
		["a paragraph with an id", "Only words. ^only", [["p", "Only words."]]],
		["a web address as it is, and one in brackets", "See https://example.com/a and <https://example.com/b>", [["p", 'See <a href="https://example.com/a">https://example.com/a</a> and <a href="https://example.com/b">https://example.com/b</a>']]],
		["code that shows a link's own marks", "Write `[[Boats|here]]` or `[a](b)`", [["p", "Write <code>[[Boats|here]]</code> or <code>[a](b)</code>"]]],
		["three parts, one of them drawn by another plugin", "One part.\n\n```dataview\nLIST\n```\n\nLast part.", [["p", "One part."], ["div", "<ul><li>Boats</li><li>Tides</li></ul>"], ["p", "Last part."]]],
		["a formula, drawn", "The area is $\\pi r^2$ of a circle, $5 or $6 each.", [["p", 'The area is <span class="math math-inline is-loaded"><mjx-container class="MathJax"><mjx-math><mjx-c class="mjx-c1D70B"></mjx-c></mjx-math></mjx-container></span> of a circle, $5 or $6 each.']]],
		["a formula, still as it is written", "The area is $\\pi r^2$ here.", [["p", 'The area is <span class="math math-inline">\\pi r^2</span> here.']]],
		["a callout with no title of its own", "> [!tip]\n> Drink water", [["div", '<div class="callout" data-callout="tip"><div class="callout-title"><div class="callout-title-inner">Tip</div></div><div class="callout-content"><p>Drink water</p></div></div>']]],
		["a callout with a title", "> [!tip]- For later\n> Drink water", [["div", '<div class="callout" data-callout="tip"><div class="callout-title"><div class="callout-title-inner">For later</div></div><div class="callout-content"><p>Drink water</p></div></div>']]],
		["words and a comment that is not shown", "Tea <!-- buy more of it soon --> at %%or after%% seven", [["p", "Tea  at  seven"]]],
		["a footnote with a name", "Tea at seven.[^note]\n\n[^note]: Green tea.", [["p", 'Tea at seven.<sup data-footnote-id="fnref-1" class="footnote-ref" id="fnref-1"><a href="#fn-1" class="footnote-link">[1]</a></sup>']]],
		["a link by a name that stands below", "See [the docs][d] first.\n\n[d]: https://example.com", [["p", 'See <a class="external-link" href="https://example.com">the docs</a> first.']]],
		["a query block with its answer", "```query\ntag:#boats\n```", [["div", '<div class="search-result-container">No matches found.</div>']]],
		["words and a query block with its answer", "All boats:\n\n```query\ntag:#boats\n```", [["p", "All boats:"], ["div", '<div class="search-result-container">No matches found.</div>']]],
		["a heading, words and two blocks other plugins have drawn", "# Boats\n\nBy length.\n\n```dataview\nLIST\n```\n\n```tasks\nnot done\n```", [["h1", "Boats"], ["p", "By length."], ["div", "<ul><li>Tern</li></ul>"], ["div", "<ul><li>Paint her</li></ul>"]]],
		["Chinese with bold in it", "\u4eca\u5929**\u51fa\u6d77**\u4e86\u3002\u5929\u6c14\u5f88\u597d", [["p", "\u4eca\u5929<strong>\u51fa\u6d77</strong>\u4e86\u3002\u5929\u6c14\u5f88\u597d"]]],
		["Japanese with bold and a link's own text", "\u6f6e\u306e**\u9752\u3044**\u6d77\u3067[[\u30dc\u30fc\u30c8|\u8239]]\u306b\u4e57\u308b", [["p", '\u6f6e\u306e<strong>\u9752\u3044</strong>\u6d77\u3067<a class="internal-link" href="\u30dc\u30fc\u30c8">\u8239</a>\u306b\u4e57\u308b']]],
		["a number and a point at its start, which are no list", "1986\\. A great year", [["p", "1986. A great year"]]],
		["a number and a point in its second line", "Born in\n1986. Then more.", [["p", "Born in<br>\n1986. Then more."]]],
		["code with a formula's marks in it", "`$HOME`, `$PATH`", [["p", "<code>$HOME</code>, <code>$PATH</code>"]]],
		["code with an entity in it", "`&nbsp;`", [["p", "<code>&amp;nbsp;</code>"]]],
		["code with a comment's marks in it", "`%%tea%%` and `<!-- tea -->`", [["p", "<code>%%tea%%</code> and <code>&lt;!-- tea --&gt;</code>"]]],
		["one word, and a long id on a line of its own", "Tea\n^a-long-id-of-it", [["p", "Tea"]]],
		["a tag written with entities", "&lt;b&gt;", [["p", "&lt;b&gt;"]]],
		["a year written with a sign's number", "&#49;986", [["p", "1986"]]],
		["marks that are escaped", "\\[tea\\](green) and \\$a\\$", [["p", "[tea](green) and $a$"]]],
		["another alphabet", "\u6f6e\u306e\u672c\u3002\u9752\u3044\u6d77", [["p", "\u6f6e\u306e\u672c\u3002\u9752\u3044\u6d77"]]],
		["several parts", "# Sea\n\nA [[Boats|boat]] today.\n\n```js\nlet a = 1;\n```\n\n- one\n- two", [["h1", "Sea"], ["p", 'A <a href="Boats">boat</a> today.'], ["pre", '<code class="language-js">let a = 1;</code>'], ["ul", "<li>one</li><li>two</li>"]]],
	])("the whole note, %s: its block", async (_note, text, blocks) => {
		for (const pane of [false, true]) {
			road(true);
			const { post } = fakePlugin(first, `${text}\n`), own = box(blocks, pane);
			await postProcess(post, own);
			expect([count(own), toldTo(own)], pane ? "in a pane" : "in no page yet").toEqual([1, [ID]]);
		}
	});

	it("a part of 20,000 words: the whole note has its block, as many other words have none", async () => {
		const many = (word: string): string => Array.from({ length: 20_000 }, (_, i) => word + i).join(" ");
		for (const [word, blocks] of [["sea", 1], ["boat", 0]] as const) {
			road(true);
			const { post } = fakePlugin(first, many("sea")), own = box([["p", many(word)]], true);
			await postProcess(post, own);
			expect(count(own), word).toBe(blocks);
		}
	});

	it.each([["the words are the note's at the call, other ones when the ink file is read", "Only words.", "Many other words of another plugin", 1], ["a value at the call, the note's words when the ink file is read", "42", "Only words.", 0]] as const)("%s: told by those at the call", async (_when, before, after, blocks) => {
		road(false);
		const { post } = fakePlugin(first, "Only words.\n"), own = box([["p", before]], true), drawn = postProcess(post, own);
		own.childNodes[0]!.text = after;
		await drawn;
		expect(count(own)).toBe(blocks);
	});

	it("the words are those the render was given: an embed's words and another plugin's that come in while the block is read do not count", async () => {
		road(true);
		const text = "Only words.", { post } = fakePlugin(first, text), own = box([["p", text]], true), drawn = postProcess(post, own);
		own.childNodes[0]!.createEl("span", { text: "Many other words, of a note that is embedded there." });
		await drawn;
		expect(count(own)).toBe(1);
	});

	it.each(["the page of an export", "an embed in an export", "an embed on the screen", "a hover drawn whole, its box with no link", "Reading view", "a hover", "the editor"])("Obsidian's own: %s is not asked for its words", async (where) => {
		road(true);
		const text = "Only words.\n", { post } = fakePlugin(first, text), asked: string[] = [];
		const ask = (el: El): El => {
			for (const one of [el, ...el.all()]) Object.defineProperty(one, "innerHTML", { get: () => (asked.push(where), "other words") });
			return el;
		};
		if (where === "Reading view" || where === "a hover") {
			const sizer = (where === "a hover" ? new El("DIV", "popover hover-popover").createDiv({ cls: "markdown-embed" }).createDiv({ cls: "markdown-embed-content" }) : new El("DIV", "view-content")).createDiv({ cls: "markdown-preview-view" }).createDiv({ cls: "markdown-preview-sizer" });
			const section = new El("DIV");
			section.insertBefore(blockOf("paragraph", ["Only words."]), null);
			ask(section);
			await post(section, { sourcePath: NOTE, getSectionInfo: () => ({ text, lineStart: 0, lineEnd: 0 }), containerEl: sizer });
			expect(count(section)).toBe(1);
		} else if (where === "the editor") {
			const own = new El("DIV", "cm-editor").createDiv({ cls: "cm-embed-block" }).createDiv();
			own.createEl("p", { text: "Only words." });
			ask(own);
			await postProcess(post, own);
			expect(count(own), "the editor draws the block itself").toBe(0);
		} else {
			const view = where.startsWith("a hover") ? inHover("Only words.") : render(text, where.startsWith("the page") ? "print" : "embed"), root = ask(where.endsWith("export") ? inExport(view) : view);
			await postProcess(post, root);
			expect(count(root)).toBe(1);
		}
		expect(asked).toEqual([]);
	});
});

describe("a part of the note in a view that gives its sections' lines, named by the link of its embed or its canvas card: the blocks that stand in it, each once at its place, and no other", () => {
	const DAY = "# Morning\n\nTea.\n\n# Noon\n\nSoup.\n\nBread. ^bread\n\n# Evening\n\nFish.\n\n- cheese\n- wine\n";
	const NOON = "# Noon\n\nSoup.\n\nBread. ^bread\n", at = (word: string, text = DAY): number => text.indexOf(word);
	const [ONE, OTHER, THIRD] = [ID, "note-1.block2", "note-1.block3"] as const;
	const pic = (id: string): string => `plugin picture ${pictureOf(id)}`;
	const places = (...from: [string, number][]): Saved => ({ places: from.map(([pageId, place]) => ({ pageId, from: place })), twice: [], unplaced: [] });
	const EACH = places([ONE, at("Tea.") + 5], [OTHER, at("Soup.") + 6], [THIRD, DAY.length]);
	const WHOLE = ["Morning", "Tea.", pic(ONE), "Noon", "Soup.", pic(OTHER), "Bread. ^bread", "Evening", "Fish.", "cheese wine", pic(THIRD)];
	type Where = "an embed" | "a hover" | "a canvas card" | "Reading view";
	let ask: (card: El) => string | null = (card) => card.attrs["data-part"] ?? "";
	beforeEach(() => {
		ask = (card) => card.attrs["data-part"] ?? "";
		initEmbedInkCards((el) => ask((el as unknown as El).closest(".canvas-node")!));
	});
	afterEach(() => initEmbedInkCards(null));

	async function view(saved: Saved, piece: string, o: { where?: Where; src?: string; text?: string; cached?: string | null; open?: [string, Saved["places"]]; late?: boolean; said?: string; titled?: boolean; again?: string; post?: ReturnType<typeof fakePlugin>["post"] } = {}): Promise<string[]> {
		road(true);
		const { where = "an embed", src = "Note#Noon", text = DAY, late = true } = o, post = o.post ?? fakePlugin(saved, text, o.cached === undefined ? text : o.cached).post;
		const editor = o.open && noteOpen(...o.open);
		const alone = (where === "a hover" || where === "a canvas card") && src.includes("#") && !src.includes("#^"), body = alone ? piece.replace(/^.*(\n(=+|-+)(?=\n))?\n?/, "") : piece, said = o.said ?? body;
		const box = where === "an embed" ? new El("SPAN", "internal-embed markdown-embed inline-embed is-loaded") : where === "a hover" ? new El("DIV", "popover hover-popover").createDiv({ cls: "markdown-embed is-loaded" }) : where === "a canvas card" ? new El("DIV", "canvas-node").createDiv({ cls: "canvas-node-content markdown-embed is-loaded" }) : new El("DIV", "view-content");
		if (where === "an embed") box.attrs.src = src;
		if (where === "a canvas card" && src.includes("#")) box.parentElement!.attrs["data-part"] = src.slice(src.indexOf("#"));
		const sizer = (where === "Reading view" ? box : box.createDiv({ cls: "markdown-embed-content" })).createDiv({ cls: "markdown-preview-view markdown-rendered" }).createDiv({ cls: "markdown-preview-sizer markdown-preview-section" });
		if (where === "an embed") box.createDiv({ cls: "markdown-embed-content" });
		const parts: El[] = [];
		const lines = body.split("\n"), waits: unknown[] = [], title = Object.assign(new El("DIV", "inline-title markdown-rendered"), { isConnected: false });
		if (alone) {
			const heading = Object.assign(title.createEl("h1", { text: piece.split("\n", 1)[0]!.replace(/^ *#+ /, "") }), { isConnected: false });
			waits.push(post(heading, { sourcePath: NOTE, getSectionInfo: () => null, containerEl: title }));
		}
		if (alone && o.titled) sizer.createDiv({ cls: "mod-header mod-ui" }).insertBefore(title, null);
		for (const { type, position } of cachedSections(body)) {
			const section = Object.assign(new El("DIV"), { isConnected: !late });
			section.insertBefore(blockOf(type, lines.slice(position.start.line, position.end.line + 1)), null);
			parts.push(section);
			if (!late) sizer.insertBefore(section, null);
			waits.push(post(section, { sourcePath: NOTE, getSectionInfo: () => ({ text: said, lineStart: position.start.line, lineEnd: position.end.line }), containerEl: sizer }));
			if (late) Object.assign(sizer.insertBefore(section, null), { isConnected: true });
		}
		await Promise.all(waits);
		if (alone && !o.titled) sizer.insertBefore(new El("DIV", "mod-header mod-ui"), sizer.firstChild).insertBefore(title, null);
		if (o.again !== undefined) {
			const now = body.replace(o.again, `${o.again}s`), k = cachedSections(body).findIndex(({ position }) => lines.slice(position.start.line, position.end.line + 1).join("\n").includes(o.again!)), { type, position } = cachedSections(now)[k]!;
			const typed = text.indexOf(o.again) + o.again.length, typing = noteOpen(`${text.slice(0, typed)}s${text.slice(typed)}`, saved.places.map((p) => ({ ...p, from: p.from > typed ? p.from + 1 : p.from })));
			const section = Object.assign(new El("DIV"), { isConnected: false });
			section.insertBefore(blockOf(type, now.split("\n").slice(position.start.line, position.end.line + 1)), null);
			const drawn = post(section, { sourcePath: NOTE, getSectionInfo: () => ({ text: now, lineStart: position.start.line, lineEnd: position.end.line }), containerEl: sizer });
			Object.assign(sizer.insertBefore(section, parts[k]!), { isConnected: true });
			Object.assign(new El("DIV").insertBefore(parts[k]!, null), { isConnected: false });
			await drawn;
			typing.destroy();
		}
		editor?.destroy();
		return shown(sizer);
	}
	const PIECES: Where[] = ["an embed", "a canvas card"];

	it.each(PIECES)("%s of a heading: its own block, not the one before it nor the one behind", async (where) => {
		for (const end of ["", "\n", "\n\n"]) for (const late of [true, false]) expect(await view(EACH, NOON.trimEnd() + end, { where, late })).toEqual(["Noon", "Soup.", pic(OTHER), "Bread. ^bread"]);
	});

	it.each(PIECES)("%s of a heading, a letter typed in it: the one section that is drawn anew beside the others has the blocks it had", async (where) => {
		const saved = places([ONE, at("Tea.") + 5], [OTHER, at("Soup.") + 6], [THIRD, at("# Evening")]), was = ["Noon", "Soup.", pic(OTHER), "Bread. ^bread", pic(THIRD)];
		for (const again of ["Soup", "Bread"]) for (const late of [true, false]) expect(await view(saved, NOON, { where, again, late })).toEqual(was.map((line) => line.replace(again, `${again}s`)));
	});

	it.each([["between two others", "# Evening\n\nFish.\n"], ["the note's last", ""]])("an embed of a heading with nothing but a block under it, %s: the block once, under the heading, and no other", async (_place, rest) => {
		const text = `# Noon\n\nSoup.\n\n# Sketch\n\n${rest}`, saved = places([ONE, at("Soup.", text) + 6], [OTHER, at("# Sketch", text) + 9], ...(rest ? [[THIRD, text.length] as [string, number]] : []));
		for (const told of ["# Sketch", "# Sketch\n", "# Sketch\n\n"]) for (const late of [true, false]) expect(await view(saved, told, { text, src: "Note#Sketch", late }), JSON.stringify(told)).toEqual(["Sketch", pic(OTHER)]);
	});

	it.each(PIECES)("%s of the heading between two that have a block each: none", async (where) => {
		expect(await view(places([ONE, at("Tea.") + 5], [THIRD, DAY.length]), NOON, { where })).toEqual(["Noon", "Soup.", "Bread. ^bread"]);
	});

	it.each(PIECES)("%s of a heading: a block right over the next one is under its last text, and is not in the next one's piece", async (where) => {
		const saved = places([ONE, at("# Noon")]);
		expect(await view(saved, "# Morning\n\nTea.\n", { where, src: "Note#Morning" })).toEqual(["Morning", "Tea.", pic(ONE)]);
		expect(await view(saved, NOON, { where })).toEqual(["Noon", "Soup.", "Bread. ^bread"]);
	});

	it.each(WALKS)("a block at every line of a note, %s: an embed and a canvas card of each heading have it where Reading view has it under that heading, or not at all", async (_note, text) => {
		for (let from = 0; from <= text.length; from = text.indexOf("\n", from) < 0 ? text.length + 1 : text.indexOf("\n", from) + 1) {
			const saved = places([ONE, from], [THIRD, text.length]), whole = await view(saved, text, { where: "Reading view", src: "Note", text });
			for (const { src, piece, of } of headingsOf(text)) for (const where of piece.trim().includes("\n") ? PIECES : PIECES.slice(0, 1)) for (const said of [undefined, ""]) expect(await view(saved, piece, { where, text, src, said }), `${where} ${src}, at ${from}, told ${said ?? "its text"}`).toEqual(of(whole));
		}
	});

	it.each(PIECES)("%s of the last heading: the block under the note's last text", async (where) => {
		expect(await view(EACH, "# Evening\n\nFish.\n\n- cheese\n- wine", { where, src: "Note#Evening" })).toEqual(["Evening", "Fish.", "cheese wine", pic(THIRD)]);
	});

	it.each(PIECES)("%s of a heading: a block anywhere between it and its first text stands over that text", async (where) => {
		for (const gap of ["", "\n", "\n\n", "\n\n\n"]) {
			const text = `# Morning\n\nTea.\n\n# Noon\n${gap}Soup.\n\n# Evening\n`, noon = `# Noon\n${gap}Soup.\n`;
			for (let k = 0; k <= gap.length; k++) expect(await view(places([ONE, at("# Noon", text) + 7 + k]), noon, { where, text }), `${gap.length} blank lines, in ${k}`).toEqual(["Noon", pic(ONE), "Soup."]);
		}
	});

	it.each(PIECES)("%s of a heading, no blank lines and no line break at the note's end: the block under its last text, not the next heading's", async (where) => {
		const text = "# Noon\nSoup.\n# Evening\nFish.", evening = "# Evening\nFish.", saved = places([ONE, at("# Evening", text)], [THIRD, text.length]);
		expect(await view(saved, "# Noon\nSoup.\n", { where, text })).toEqual(["Noon", "Soup.", pic(ONE)]);
		expect(await view(saved, evening, { where, text, src: "Note#Evening" })).toEqual(["Evening", "Fish.", pic(THIRD)]);
	});

	it.each(PIECES)("%s of a heading that stands in by up to three spaces, has marks behind it, or a line of = under it: the blocks over and under its text", async (where) => {
		for (const heading of [" # Noon", "  # Noon", "   # Noon", "# Noon ##", "Noon\n==="]) {
			const text = DAY.replace("# Noon", heading), saved = places([ONE, at("Soup.", text)], [OTHER, at("# Evening", text)]), want = [pic(ONE), "Soup.", "Bread. ^bread", pic(OTHER)];
			for (const told of [heading, heading.trimStart()]) expect((await view(saved, NOON.replace("# Noon", told), { where, text })).slice(1), JSON.stringify(told)).toEqual(want);
		}
	});

	it.each(PIECES)("%s of a heading with another right under it: a block between the two is the upper one's alone", async (where) => {
		const text = "# Day\n## Morning\n\nTea.\n\n# Night\n\nSleep.\n", saved = places([ONE, at("## Morning", text)]);
		expect(await view(saved, "# Day\n## Morning\n\nTea.\n", { where, text, src: "Note#Day" })).toEqual(["Day", pic(ONE), "Morning", "Tea."]);
		expect((await view(saved, "## Morning\n\nTea.\n", { where, text, src: "Note#Morning" })).slice(1)).toEqual(["Tea."]);
	});

	it.each(PIECES)("%s of a heading the note has twice, with the same text: the link's path says which, and a path that names both the first, as Obsidian shows it", async (where) => {
		const text = "# Monday\n\n## Tea\n\nGreen.\n\n# Friday\n\n## Tea\n\nGreen.\n", saved = places([ONE, at("Green", text)], [OTHER, text.lastIndexOf("Green")]), tea = "## Tea\n\nGreen.\n";
		for (const [src, id] of [["Note#Tea", ONE], ["Note#Monday#Tea", ONE], ["Note#Friday#Tea", OTHER]] as const) expect((await view(saved, tea, { where, text, src })).slice(1), src).toEqual([pic(id), "Green."]);
	});

	it.each(PIECES)("%s of a heading whose text stands elsewhere in the note too: its own block", async (where) => {
		const text = "TODO\n\n# Monday\n\nTODO\n\n# Friday\n\nTODO\n", saved = places([ONE, 5], [OTHER, at("# Friday", text)], [THIRD, text.length]);
		expect(await view(saved, "# Monday\n\nTODO\n", { where, text, src: "Note#Monday" })).toEqual(["Monday", "TODO", pic(OTHER)]);
		expect(await view(saved, "# Friday\n\nTODO\n", { where, text, src: "Note#Friday" })).toEqual(["Friday", "TODO", pic(THIRD)]);
	});

	it.each(PIECES)("%s of a heading that is an emoji alone: its own block", async (where) => {
		const text = "# \u2600\uFE0F\n\nTea.\n\n# \u{1F319}\n\nSleep.\n", saved = places([ONE, at("Tea", text)], [OTHER, at("Sleep", text)]);
		expect(await view(saved, "# \u{1F319}\n\nSleep.\n", { where, text, src: "Note#\u{1F319}" })).toEqual(["\u{1F319}", pic(OTHER), "Sleep."]);
	});

	it.each(PIECES)("%s of a heading, its text ahead of the file: its own block, whatever is typed in the open editor", async (where) => {
		const own = (told: string): Promise<string[]> => {
			const now = DAY.replace(NOON, told);
			return view(EACH, told, { where, open: [now, [{ pageId: ONE, from: at("Tea.") + 5 }, { pageId: OTHER, from: now.indexOf("Soup.") + now.slice(now.indexOf("Soup.")).indexOf("\n") + 1 }, { pageId: THIRD, from: now.length }]] });
		};
		expect(await own(NOON.replace("Bread.", "More bread."))).toEqual(["Noon", "Soup.", pic(OTHER), "More bread. ^bread"]);
		expect(await own(NOON.replace("Soup.", "Soup. "))).toEqual(["Noon", "Soup. ", pic(OTHER), "Bread. ^bread"]);
		expect(await own("# Noon\n\nSoup.\n")).toEqual(["Noon", "Soup.", pic(OTHER)]);
		expect(await own("# Noon\n\nMilk.\n\nSoup.\n\nBread. ^bread\n")).toEqual(["Noon", "Milk.", "Soup.", pic(OTHER), "Bread. ^bread"]);
	});

	it.each(PIECES)("%s of a heading, words typed that are not in the file yet, the block's place saved in them: under its text", async (where) => {
		const file = "# Noon\n\nSoup.\n\n# Night\n\nSleep.\n", now = file.replace("Soup.", "Soup and a lot of words."), at1 = now.indexOf("words.") + 7, noon = "# Noon\n\nSoup and a lot of words.\n\n", saved = places([ONE, at1]);
		for (const open of [[now, saved.places] as [string, Saved["places"]], undefined]) expect(await view(saved, noon, { where, text: file, open }), `open ${open !== undefined}`).toEqual(["Noon", "Soup and a lot of words.", pic(ONE)]);
	});

	it.each(PIECES)("%s of a heading that shows the file's text, the open editor ahead of it: each block at its text there, the text told or not", async (where) => {
		const file = "# Noon\n\nSoup.\n\nBread.\n\n# Night\n\nSleep.\n", noon = file.slice(0, file.indexOf("# Night")), night = file.slice(file.indexOf("# Night")), saved = places([ONE, file.indexOf("Bread.")], [OTHER, file.length]);
		for (const now of [file.replace("Bread.", "New.\n\nBread."), file.replace("Soup.", "Soup.x"), `Early.\n\n${file}`, file.replace("Sleep.\n", "")]) for (const said of [undefined, ""]) {
			const open: [string, Saved["places"]] = [now, [{ pageId: ONE, from: now.indexOf("Bread.") }, { pageId: OTHER, from: now.length }]];
			expect(await view(saved, noon, { where, text: file, open, said }), JSON.stringify([now, said])).toEqual(["Noon", "Soup.", pic(ONE), "Bread."]);
			expect(await view(saved, night, { where, text: file, src: "Note#Night", open, said }), JSON.stringify([now, said])).toEqual(["Night", "Sleep.", pic(OTHER)]);
		}
		const short = "# Noon\nSoup.\n# Night\nSleep.", gone = short.replace("Sleep.", "");
		expect(await view(places([ONE, short.length]), "# Night\nSleep.", { where, text: short, src: "Note#Night", open: [gone, [{ pageId: ONE, from: gone.length }]] }), "the last text gone").toEqual(["Night", "Sleep.", pic(ONE)]);
	});

	it.each(PIECES)("%s of a heading that shows the file's text, words typed on both sides of a block in the open editor: the blocks as before, none left out", async (where) => {
		const file = "# Noon\n\nSoup.\n\nBread.\n", now = file.replace("Soup.", "Soup.x").replace("Bread.", "Bread.x");
		const got = await view(places([ONE, file.indexOf("Bread.")]), file, { where: "an embed", text: file, open: [now, [{ pageId: ONE, from: now.indexOf("Bread.x") }]] });
		expect(got).toEqual(["Noon", "Soup.", pic(ONE), "Bread."]);
		expect((await view(places([ONE, file.indexOf("Bread.")]), file, { where, text: file, open: [now, [{ pageId: ONE, from: now.indexOf("Bread.x") }]] })).filter((line) => line === pic(ONE))).toHaveLength(1);
	});

	it.each(PIECES)("%s of a heading, Enter after its last text and a letter under the next heading, both not saved: the block over the next heading is under its text still", async (where) => {
		const file = "# Noon\n\nSoup.\n# Night\n\nSleep.\n", typed = file.replace("Soup.\n", "Soup.\n\n"), now = typed.replace("Sleep.", "Sleep.x"), place = (text: string): Saved => places([ONE, text.indexOf("# Night")]);
		for (const saved of [place(file), place(now)]) for (const told of ["# Noon\n\nSoup.\n", "# Noon\n\nSoup.\n\n"]) {
			expect(await view(saved, told, { where, text: file, open: [now, place(now).places] }), JSON.stringify([saved.places, told])).toEqual(["Noon", "Soup.", pic(ONE)]);
		}
		expect(await view(place(file), "# Noon\n\nSoup.\n", { where, text: file, open: [typed, place(typed).places] }), "control, Enter alone").toEqual(["Noon", "Soup.", pic(ONE)]);
	});

	it.each(PIECES)("%s of a heading, the next one an emoji alone, a line more over it than Obsidian's list has: the block over that one is under its text still", async (where) => {
		for (const next of ["\u{1F4A1}", "Night"]) {
			const cached = `# Noon\n\nSoup.\n# ${next}\n\nSleep.\n`, file = cached.replace("Soup.\n", "Soup.\n\n"), saved = places([ONE, file.indexOf(`# ${next}`)]), now = file.replace("Sleep.", "Sleep.x");
			for (const open of [undefined, [now, saved.places] as [string, Saved["places"]]]) expect(await view(saved, "# Noon\n\nSoup.\n\n", { where, text: file, cached, open }), `${next}, open ${open !== undefined}`).toEqual(["Noon", "Soup.", pic(ONE)]);
		}
	});

	it.each(["an embed", "a hover", "a canvas card", "Reading view"] as const)("a note with Windows line ends, or with both kinds, in %s, whole and one heading of it, a block at every line: where plain ones have it", async (where) => {
		let odd = false;
		const ends = [(text: string): string => text.replace(/\n/g, "\r\n"), (text: string): string => text.replace(/\n/g, () => ((odd = !odd) ? "\r\n" : "\n"))];
		for (const [, text] of WALKS) for (let from = 0; from <= text.length; from = text.indexOf("\n", from) < 0 ? text.length + 1 : text.indexOf("\n", from) + 1) {
			const saved = places([ONE, from], [THIRD, text.length]);
			for (const { src, piece } of [{ src: "Note", piece: text }, ...(where === "Reading view" ? [] : headingsOf(text).filter(({ piece }) => piece.trim().includes("\n")))]) {
				const body = where === "an embed" || src === "Note" ? piece : piece.replace(/^.*\n?/, "");
				for (const said of [body, ""]) {
					const plain = await view(saved, piece, { where, src, text, said });
					for (const [k, end] of ends.entries()) expect(await view(saved, piece, { where, src, text: end(text), cached: text, said: end(said) }), `${src}, at ${from}, mixed ${k === 1}, told ${said !== ""}`).toEqual(plain);
				}
			}
		}
	});

	it("a note open in Reading view, whose editor still has the text of before, and in an editor: the editor says where its blocks stand, and nothing does without it", () => {
		const left = noteOpen("Soup.\n", [{ pageId: ONE, from: 0 }], "preview"), open = noteOpen("New.\n\nSoup.\n", [{ pageId: ONE, from: 6 }]), both = [...placesInEditor(NOTE)];
		open.destroy();
		const alone = placesInEditor(NOTE).size;
		left.destroy();
		expect([both, alone]).toEqual([[[ONE, 6]], 0]);
	});

	it.each(PIECES)("%s of a heading, the note open in Reading view too, whose editor still has the text of before: the block as the file has it, and the editor beside it", async (where) => {
		const before = "# Noon\n\nSoup.\n\nBread.\n\n# Night\n\nSleep.\n", file = before.replace("Bread.", "New.\n\nBread."), piece = file.slice(0, file.indexOf("# Night")), want = ["Noon", "Soup.", pic(ONE), "New.", "Bread."];
		const saved = places([ONE, file.indexOf("New.")]), left = noteOpen(before, places([ONE, before.indexOf("Bread.")]).places, "preview");
		const got = [await view(saved, piece, { where, text: file }), await view(saved, piece, { where, text: file, open: [file, saved.places] })];
		left.destroy();
		expect(got).toEqual([want, want]);
	});

	it.each(PIECES)("%s of a paragraph by its id, Obsidian's list of the note a paragraph behind, no text told: the blocks as before", async (where) => {
		const text = "New.\n\nBread. ^bread\n";
		expect(await view(places([ONE, 0]), "Bread. ^bread", { where, text, cached: "Bread. ^bread\n", src: "Note#^bread", said: "" })).toEqual([pic(ONE), "Bread. ^bread"]);
		expect(await view(places([ONE, 0]), "Bread. ^bread", { where, text: "Bread. ^bread\n", src: "Note#^bread", said: "" }), "control").toEqual(["Bread. ^bread"]);
	});

	it.each(PIECES)("%s of a heading that still shows a text neither the file nor the open editor has: the blocks as before, none left out", async (where) => {
		const now = "# Noon\n\nSoup.\n\n# New\n\nBread.\n", at1 = [{ pageId: ONE, from: now.length }];
		for (const open of [[now, at1] as [string, Saved["places"]], undefined]) expect(await view(places([ONE, now.length]), now.replace("# New\n\n", ""), { where, text: now, open }), `open ${open !== undefined}`).toEqual(["Noon", "Soup.", "Bread.", pic(ONE)]);
	});

	it.each(PIECES)("%s of a heading, the file with the new words, the block's place not saved yet: under its text", async (where) => {
		const letter = "# Noon\n\nSoup.\n\n# Night\nSleep.x\n\nDream.\n", split = letter.replace("Sleep.x", "Sle\n\nep.");
		for (const [text, typed, back] of [[letter, "Sleep.x", ["Sleep.x"]], [split, "ep.", ["Sle", "ep."]]] as const) {
			const saved = places([ONE, letter.indexOf("Sleep.x") + 7]), now = [{ pageId: ONE, from: text.indexOf(`${typed}\n`) + typed.length + 1 }], piece = text.slice(text.indexOf("# Night"));
			expect(await view(saved, piece, { where, text, src: "Note#Night", open: [text, now] })).toEqual(["Night", ...back, pic(ONE), "Dream."]);
			expect(await view(saved, piece, { where, text, src: "Note#Night" }), "no editor open").toEqual(["Night", ...back, "Dream.", pic(ONE)]);
		}
	});

	it.each(PIECES)("%s of a heading, a paragraph typed between two: called alone it takes no block, and the list keeps its own", async (where) => {
		road(true);
		const file = "# Noon\n\nSoup.\n\n# Late\n\nBread.\n\n- a\n- b\n", now = file.replace("- a", "New.\n\n- a"), saved = places([ONE, file.length]), { post } = fakePlugin(saved, file), editor = noteOpen(now, [{ pageId: ONE, from: now.length }]);
		const box = where === "an embed" ? new El("SPAN", "internal-embed markdown-embed") : new El("DIV", "canvas-node").createDiv({ cls: "canvas-node-content markdown-embed" }), titled = where !== "an embed";
		if (titled) box.parentElement!.attrs["data-part"] = "#Late";
		else box.attrs.src = "Note#Late";
		const sizer = box.createDiv({ cls: "markdown-embed-content" }).createDiv({ cls: "markdown-preview-sizer" }), text = now.slice(now.indexOf(titled ? "\nBread." : "# Late")), lines = text.split("\n");
		const got: string[][] = [];
		for (const [from, to] of [["New.", "New."], ["- a", "- b"]] as const) {
			const section = sizer.createDiv();
			await post(section, { sourcePath: NOTE, getSectionInfo: () => ({ text, lineStart: lines.indexOf(from), lineEnd: lines.indexOf(to) }), containerEl: sizer });
			got.push(shown(section));
		}
		editor.destroy();
		expect(got).toEqual([[], [pic(ONE)]]);
	});

	it.each(PIECES)("%s of a heading, Obsidian's list of the note a line behind its text: the blocks as before", async (where) => {
		const text = "# Noon\nSoup.\n", piece = text, cached = `x\n${text}`;
		expect(await view(places([ONE, text.length]), piece, { where, text, cached })).toEqual(["Noon", "Soup.", pic(ONE)]);
		expect(await view(places([ONE, 7]), piece, { where: "an embed", text, cached })).toEqual(["Noon", pic(ONE), "Soup."]);
	});

	it.each(PIECES)("%s of a heading with a line of = or - under it, a block on that line: over its first text", async (where) => {
		for (const line of ["===", "---"]) {
			const text = `Noon\n${line}\n\nSoup.\n\nBread.\n`;
			expect(await view(places([ONE, 5]), text, { where, text })).toEqual(["Noon", pic(ONE), "Soup.", "Bread."]);
			expect(await view(places([ONE, 9]), text, { where, text })).toEqual(["Noon", pic(ONE), "Soup.", "Bread."]);
		}
	});

	const TYPED: [string, (line: string) => string][] = [["a letter", (line) => `${line}x`], ["Enter", (line) => `${line}\n`], ["Enter twice in the middle", (line) => `${line.slice(0, 2)}\n\n${line.slice(2)}`], ["a paragraph behind it", (line) => `${line}\n\nNew.`], ["the line gone", () => ""]];
	it.each(TYPED)("%s typed at every line of a note, a block at every line: an embed and a canvas card of each heading have it where Reading view of the new text has it, whichever of the file, the list and the saved place is behind", async (_what, typed) => {
		for (const [, text] of WALKS) {
			const lines = text.split("\n"), starts = lines.map((_, i) => lines.slice(0, i).reduce((sum, line) => sum + line.length + 1, 0));
			for (const [i, line] of lines.entries()) {
				if (!/^[A-Z- |]*[a-z]/i.test(line) || /^(#|tags|let|- [|-]|\|)/.test(line)) continue;
				const now = [...lines.slice(0, i), typed(line), ...lines.slice(i + 1)].join("\n"), end = starts[i]! + line.length, grown = now.length - text.length;
				for (const from of [...starts.filter((at) => at !== end || at === starts[i]), text.length]) {
					if (from > starts[i]! && from <= end && from !== text.length) continue;
					const live = from <= starts[i]! ? from : blockLineAfterEdit(now, from + grown), old = places([ONE, from]), moved = places([ONE, live]), whole = await view(moved, now, { where: "Reading view", src: "Note", text: now });
					for (const { src, piece, of } of headingsOf(now)) for (const where of piece.trim().includes("\n") ? PIECES : PIECES.slice(0, 1)) for (const [moment, saved, file, cached] of [["file and place behind", old, text, text], ["file behind", moved, text, text], ["place behind", old, now, now], ["none behind", moved, now, now]] as const) {
						expect(await view(saved, piece, { where, text: file, cached, src, open: [now, moved.places] }), `${where} ${src}, line ${i}, at ${from}, ${moment}`).toEqual(of(whole));
					}
				}
			}
		}
	});

	it.each(PIECES)("%s of the one heading a note has: the blocks under it and one with no one place, not one over it", async (where) => {
		const text = "\n# Noon\n\nSoup.\n", saved: Saved = { places: [{ pageId: ONE, from: 0 }, { pageId: OTHER, from: at("Soup", text) }], twice: [THIRD], unplaced: [] };
		expect(await view(saved, "# Noon\n\nSoup.\n", { where, text })).toEqual(["Noon", pic(OTHER), "Soup.", pic(THIRD)]);
	});

	it.each(PIECES)("%s of a heading: a block with no one place is under its last text, as before", async (where) => {
		expect(await view({ places: [], twice: [ONE], unplaced: [OTHER] }, NOON, { where })).toEqual(["Noon", "Soup.", "Bread. ^bread", pic(ONE), pic(OTHER)]);
	});

	it.each(PIECES)("%s of a heading, drawn again with no text told: its own block", async (where) => {
		expect(await view(EACH, NOON, { where, said: "" })).toEqual(["Noon", "Soup.", pic(OTHER), "Bread. ^bread"]);
		expect(await view(places([ONE, at("Tea.")]), "# Morning\n\nTea.\n", { where, src: "Note#Morning", said: "" })).toEqual(["Morning", pic(ONE), "Tea."]);
	});

	it.each(PIECES)("%s of a paragraph or a list by its id: a block beside it is not in it, one inside it is", async (where) => {
		const text = `${DAY}\n^list\n`, only = "Tea. ^tea\n";
		expect(await view(places([ONE, at("Bread.")], [OTHER, at("# Evening")]), "Bread. ^bread", { where, src: "Note#^bread" })).toEqual(["Bread. ^bread"]);
		expect(await view(places([ONE, at("- cheese")], [OTHER, at("- wine")], [THIRD, text.length]), "- cheese\n- wine", { where, text, src: "Note#^list" })).toEqual(["cheese wine", pic(OTHER)]);
		expect(await view(places([ONE, 0]), "Bread. ^bread", { where, src: "Note#^bread", said: "" }), "with no text told").toEqual(["Bread. ^bread"]);
		expect(await view(places([ONE, 0], [OTHER, only.length]), "Tea. ^tea", { where, text: only, src: "Note#^tea" }), "the one the note has").toEqual(["Tea. ^tea"]);
	});

	it.each(PIECES)("%s of a heading with 200 texts under it: the note's text and the one it is told are taken apart as often as for 3 texts, twice at most with the block at the end", async (where) => {
		const most = async (count: number, over: string): Promise<number> => {
			const texts = Array.from({ length: count }, (_, k) => `Text ${k} of ${count}, ${where}, ${over}.`), noon = `# Noon\n\n${texts.join("\n\n")}\n`, text = `# Day\n\nTea.\n\n${noon}`, saved = places([ONE, over === "" ? text.length : at(over, text)]);
			const box = where === "an embed" ? new El("SPAN", "internal-embed markdown-embed") : new El("DIV", "canvas-node").createDiv({ cls: "canvas-node-content markdown-embed" }), sizer = box.createDiv({ cls: "markdown-embed-content" }).createDiv({ cls: "markdown-preview-sizer" });
			if (where === "an embed") box.attrs.src = "Note#Noon";
			else box.parentElement!.attrs["data-part"] = "#Noon";
			road(true);
			const { post } = fakePlugin(saved, text), body = where === "an embed" ? noon : noon.replace("# Noon\n", ""), editor = noteOpen(text, saved.places), got: string[] = [], apart = new Map([[text, 0], [body, 0]]);
			const real = String.prototype.split, counted = function (this: string, ...by: [string]): string[] {
				const own = String(this), times = apart.get(own);
				if (times !== undefined) apart.set(own, times + 1);
				return Reflect.apply(real, own, by) as string[];
			};
			for (const { position } of cachedSections(body)) {
				const section = sizer.createDiv(), info = { text: body, lineStart: position.start.line, lineEnd: position.end.line }, spy = vi.spyOn(String.prototype, "split").mockImplementation(counted as never);
				await post(section, { sourcePath: NOTE, getSectionInfo: () => info, containerEl: sizer });
				spy.mockRestore();
				got.push(...shown(section));
			}
			editor.destroy();
			expect(got).toEqual([pic(ONE)]);
			return Math.max(...apart.values());
		};
		expect(await most(200, "")).toBeLessThanOrEqual(2);
		expect(await most(200, "Text 1 ")).toBe(await most(3, "Text 1 "));
	});

	it.each(PIECES)("%s whose link finds nothing, or a note whose headings are not known yet: every block of the note, as before", async (where) => {
		for (const o of [{ src: "Note#Lunch" }, { cached: null }, { cached: "Tea.\n" }]) expect((await view(EACH, NOON, { where, ...o })).filter((line) => line.startsWith("plugin")).sort(), JSON.stringify(o)).toEqual([pic(ONE), pic(OTHER), pic(THIRD)]);
	});

	it("a canvas card whose canvas gives no answer, or breaks: every block of the note, as before", async () => {
		for (const answer of [() => null, () => { throw new Error("no such card"); }]) {
			ask = answer;
			expect((await view(EACH, NOON, { where: "a canvas card" })).filter((line) => line.startsWith("plugin")).sort()).toEqual([pic(ONE), pic(OTHER), pic(THIRD)]);
		}
	});

	it("a canvas card of a heading with no text under it, drawn all the same: its block is not left out", async () => {
		road(true);
		const text = "# Sketch\n\n", { post } = fakePlugin(places([ONE, text.length]), text), card = new El("DIV", "canvas-node").createDiv({ cls: "canvas-node-content markdown-embed is-loaded" });
		card.parentElement!.attrs["data-part"] = "#Sketch";
		for (const told of ["", "\n"]) {
			const sizer = card.createDiv({ cls: "markdown-embed-content" }).createDiv({ cls: "markdown-preview-sizer" }), section = sizer.createDiv();
			await post(section, { sourcePath: NOTE, getSectionInfo: () => ({ text: told, lineStart: 0, lineEnd: 0 }), containerEl: sizer });
			expect(shown(section), JSON.stringify(told)).toEqual([pic(ONE)]);
		}
	});

	it("a canvas card of a heading with no text under it, another heading behind it, drawn all the same: as a view of the whole note, as before", async () => {
		road(true);
		const text = "# Sketch\n\n# Next\n\nTea.\n", { post } = fakePlugin(places([ONE, 9], [OTHER, text.length]), text), card = new El("DIV", "canvas-node").createDiv({ cls: "canvas-node-content markdown-embed is-loaded" });
		card.parentElement!.attrs["data-part"] = "#Sketch";
		for (const [told, want] of [["", []], ["\n", [pic(ONE), pic(OTHER)]]] as const) {
			const sizer = card.createDiv({ cls: "markdown-embed-content" }).createDiv({ cls: "markdown-preview-sizer" }), section = sizer.createDiv();
			await post(section, { sourcePath: NOTE, getSectionInfo: () => ({ text: told, lineStart: 0, lineEnd: 0 }), containerEl: sizer });
			expect(shown(section), JSON.stringify(told)).toEqual(want);
		}
	});

	it("a hover of a heading: every block of the note, as before; nothing in it says which heading", async () => {
		for (const titled of [false, true]) expect((await view(EACH, NOON, { where: "a hover", titled })).filter((line) => line.startsWith("plugin")).sort()).toEqual([pic(ONE), pic(OTHER), pic(THIRD)]);
	});

	it("two canvas cards of the note, one of a heading of it, and an embed of another, drawn at once: each has its own", async () => {
		const { post } = fakePlugin(EACH, DAY), noon = ["Noon", "Soup.", pic(OTHER), "Bread. ^bread"], card = { where: "a canvas card", post } as const;
		const all = await Promise.all([view(EACH, DAY, { ...card, src: "Note" }), view(EACH, NOON, card), view(EACH, DAY, { ...card, src: "Note" }), view(EACH, "# Morning\n\nTea.\n", { src: "Note#Morning", post })]);
		expect(all).toEqual([WHOLE, noon, WHOLE, ["Morning", "Tea.", pic(ONE)]]);
	});

	it("an embed of a heading in a canvas card, and a card on a canvas the note embeds: each by its own link", async () => {
		road(true);
		const { post } = fakePlugin(EACH, DAY), card = new El("DIV", "canvas-node"), content = card.createDiv({ cls: "canvas-node-content markdown-embed is-loaded" });
		card.attrs["data-part"] = "#Morning";
		const draw = async (into: El, text: string, line: number): Promise<string[]> => {
			const sizer = into.createDiv({ cls: "markdown-embed-content" }).createDiv({ cls: "markdown-preview-sizer" }), section = sizer.createDiv();
			await post(section, { sourcePath: NOTE, getSectionInfo: () => ({ text, lineStart: line, lineEnd: line }), containerEl: sizer });
			return shown(section);
		};
		expect(await draw(content.createEl("span", { cls: "internal-embed markdown-embed", attr: { src: "Note#Noon" } }), NOON, 4)).toEqual([pic(OTHER)]);
		new El("SPAN", "internal-embed canvas-embed").insertBefore(card, null).parentElement!.attrs.src = "Board.canvas";
		expect(await draw(content, "# Noon\n\nSoup.\n", 2), "as before").toEqual([pic(ONE), pic(OTHER), pic(THIRD)]);
	});

	it.each(["popover hover-popover", "canvas-node"])("the heading of a piece alone, in a call with no lines, in %s: no block in it, whatever it holds", async (cls) => {
		const alone = "# **Tea** at [[Noon]]\n", text = `${alone}\nSoup.\n`;
		for (const [note, cached] of [[text, text], [alone, alone], [text, "Soup.\n"], [alone, text], [text, text.slice(2)]] as const) for (const children of [[], ["strong"], ["strong", "a"]]) {
			road(true);
			const { post } = fakePlugin(places([ONE, 0], [OTHER, note.length]), note, cached), title = Object.assign(new El("DIV", "inline-title markdown-rendered"), { isConnected: false }), heading = Object.assign(title.createEl("h1", { text: "Tea at Noon" }), { isConnected: false });
			for (const tag of children) heading.createEl(tag, { text: "Tea" });
			const drawn = post(heading, { sourcePath: NOTE, getSectionInfo: () => null, containerEl: title });
			new El("DIV", cls).createDiv({ cls: "mod-header mod-ui" }).insertBefore(title, null);
			await drawn;
			expect(title.all().filter((n) => n.attrs[BLOCK_PICTURE_ATTR] !== undefined)).toEqual([]);
		}
	});

	it.each(["popover hover-popover", "canvas-node"])("the whole note embedded in a heading's own line, which is the title in %s: its block, with lines and without, as before", async (cls) => {
		road(true);
		const text = "Soup.\n", { post } = fakePlugin(places([ONE, text.length]), text, "\n\n\nSoup.\n"), box = new El("DIV", cls), heading = box.createDiv({ cls: "inline-title markdown-rendered" }).createEl("h2");
		box.attrs["data-part"] = "#Noon";
		const lined = heading.createEl("span", { cls: "internal-embed markdown-embed", attr: { src: "Note" } }).createDiv({ cls: "markdown-embed-content" }).createDiv({ cls: "markdown-preview-sizer" }), part = lined.createDiv(), bare = render(text, "embed");
		heading.insertBefore(topOf(bare), null);
		await post(part, { sourcePath: NOTE, getSectionInfo: () => ({ text, lineStart: 0, lineEnd: 0 }), containerEl: lined });
		await postProcess(post, bare);
		expect([shown(part), shown(bare).sort()]).toEqual([[pic(ONE)], ["Soup.", pic(ONE)]]);
	});

	it("a section of the note that shows a piece of the note: the block there and the one in the piece, whichever is drawn first", async () => {
		const text = "# Noon\n\nSoup.\n\n![[#Noon]]\n", saved = places([ONE, text.length]);
		for (const pieceFirst of [true, false]) {
			road(true);
			const { post } = fakePlugin(saved, text), section = new El("DIV"), embed = section.createEl("p").createEl("span", { cls: "internal-embed markdown-embed inline-embed is-loaded", attr: { src: "#Noon" } });
			const sizer = embed.createDiv({ cls: "markdown-embed-content" }).createDiv({ cls: "markdown-preview-sizer" }), part = sizer.createDiv();
			const draw = [[part, "# Noon\n\nSoup.\n\n![[#Noon]]", sizer, 4], [section, text, new El("DIV", "markdown-preview-sizer"), 4]] as const;
			for (const [el, said, containerEl, line] of pieceFirst ? draw : [...draw].reverse()) await post(el, { sourcePath: NOTE, getSectionInfo: () => ({ text: said, lineStart: line, lineEnd: line }), containerEl });
			expect([shown(part), shown(section)], `the piece first ${pieceFirst}`).toEqual([[pic(ONE)], [pic(ONE), pic(ONE)]]);
		}
	});

	it("an embed of a piece, in a note with properties", async () => {
		const text = `---\ntags: day\n---\n${DAY}`;
		expect(await view(places([OTHER, at("Soup.", text) + 6], [THIRD, text.length]), NOON, { text })).toEqual(["Noon", "Soup.", pic(OTHER), "Bread. ^bread"]);
	});

	const VIEWS: Where[] = ["an embed", "a hover", "a canvas card", "Reading view"];
	async function beside(where: Where, text: string, saved: Saved, more: (sizer: El, post: ReturnType<typeof fakePlugin>["post"]) => (() => Promise<unknown>)[], moreFirst: boolean): Promise<string[]> {
		road(true);
		const { post } = fakePlugin(saved, text), box = new El("DIV", { "an embed": "internal-embed markdown-embed", "a hover": "popover hover-popover", "a canvas card": "canvas-node", "Reading view": "view-content" }[where]);
		if (where === "an embed") box.attrs.src = "Note";
		const sizer = (where === "Reading view" ? box : box.createDiv({ cls: "markdown-embed is-loaded" }).createDiv({ cls: "markdown-embed-content" })).createDiv({ cls: "markdown-preview-view markdown-rendered" }).createDiv({ cls: "markdown-preview-sizer markdown-preview-section" });
		const section = Object.assign(new El("DIV"), { isConnected: false }), others = more(sizer, post);
		section.insertBefore(blockOf("paragraph", [text.trimEnd()]), null);
		const calls = [async () => {
			const drawn = post(section, { sourcePath: NOTE, getSectionInfo: () => ({ text, lineStart: 0, lineEnd: 0 }), containerEl: sizer });
			Object.assign(sizer.insertBefore(section, null), { isConnected: true });
			await drawn;
		}, ...others];
		await Promise.all((moreFirst ? calls.reverse() : calls).map((call) => call()));
		return shown(section);
	}

	it.each(VIEWS)("another plugin's words right beside the note's one section in %s, the note's own words too: the block stands in the note alone", async (where) => {
		const text = "Only words.\n";
		for (const says of ["42", '<img src="boat.png">', "Only words."]) for (const first of [false, true]) {
			let own = new El("SPAN");
			const note = await beside(where, text, places([ONE, text.length]), (sizer, post) => {
				own = sizer.createEl("span");
				own.createEl("p", { text: says });
				return [async () => {
					if (first) await Promise.resolve();
					await postProcess(post, own);
				}];
			}, first);
			expect([note, shown(own)], `${says}, first ${first}`).toEqual([["Only words.", pic(ONE)], [says]]);
		}
	});

	it("control: the note open twice in a split, and the whole note embedded in itself, with lines and without: its block in each", async () => {
		const text = "Only words.\n", saved = places([ONE, text.length]), want = ["Only words.", pic(ONE)];
		expect(await Promise.all(["Reading view", "Reading view"].map(() => beside("Reading view", text, saved, () => [], false)))).toEqual([want, want]);
		for (const first of [false, true]) for (const where of VIEWS) {
			const inner: El[] = [];
			const note = await beside(where, text, saved, (sizer, post) => {
				const bare = render(text, "embed"), lined = sizer.createEl("span", { cls: "internal-embed markdown-embed", attr: { src: "Note" } }).createDiv({ cls: "markdown-embed-content" }).createDiv({ cls: "markdown-preview-sizer" }), part = lined.createDiv();
				sizer.insertBefore(topOf(bare), null);
				part.insertBefore(blockOf("paragraph", ["Only words."]), null);
				inner.push(bare, part);
				return [() => postProcess(post, bare), async () => post(part, { sourcePath: NOTE, getSectionInfo: () => ({ text, lineStart: 0, lineEnd: 0 }), containerEl: lined })];
			}, first);
			expect([note, ...inner.map(shown)], `${where}, first ${first}`).toEqual([want, want, want]);
		}
	});

	it.each<[Where, string]>([["an embed", "Note"], ["a hover", "Note"], ["a canvas card", "Note"], ["Reading view", "Note"]])("control, the whole note in %s: every block at its place", async (where, src) => {
		for (const late of [true, false]) expect(await view(EACH, DAY, { where, src, late })).toEqual(WHOLE);
		expect(await view({ places: [], twice: [ONE], unplaced: [] }, DAY, { where, src })).toEqual([...WHOLE.filter((line) => !line.startsWith("plugin")), pic(ONE)]);
	});

	it.each(VIEWS)("the whole note in %s, its text ahead of the file or behind it: every block, one with no one place too, whatever is typed", async (where) => {
		const saved: Saved = { places: EACH.places.slice(0, 2), twice: [THIRD], unplaced: [] }, whole = { where, src: "Note" };
		for (const [was, is] of [["Tea.", "Tee."], ["wine", "wins"]] as const) expect(await view(saved, DAY.replace(was, is), whole)).toEqual(WHOLE.map((line) => line.replace(was, is)));
		expect(await view(saved, DAY.replace("Fish.", "Fish. "), whole)).toEqual(WHOLE.map((line) => line.replace("Fish.", "Fish. ")));
		expect(await view(saved, DAY, { ...whole, text: `${DAY}\nMilk.\n` })).toEqual(WHOLE);
		for (const told of [DAY.replace("# Morning\n\n", ""), DAY.replace("- cheese\n- wine\n", "")]) expect((await view(saved, told, whole)).filter((line) => line.startsWith("plugin")).sort(), told).toEqual([pic(ONE), pic(OTHER), pic(THIRD)]);
		expect(await view(saved, DAY, { ...whole, said: "" }), "not told").toEqual(WHOLE);
	});

	it.each(VIEWS)("the whole note in %s, which is one heading with its text: every block, one over the heading too", async (where) => {
		const text = "# Noon\n\nSoup.\n", saved: Saved = { places: [{ pageId: ONE, from: 0 }, { pageId: OTHER, from: text.length }], twice: [THIRD], unplaced: [] };
		for (const told of [text, text.replace("Soup.", "Soup!")]) expect((await view(saved, told, { where, src: "Note", text })).map((line) => line.replace("!", "."))).toEqual([pic(ONE), "Noon", "Soup.", pic(OTHER), pic(THIRD)]);
	});
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { InkStroke } from "../ink/Stroke";
import { bumpInkRevision } from "../ink/StrokeRev";
import type { HandwritingPlugin } from "../main";

type Told = { pageId: string; height(width: number, row: number): number | null };
const told = new Map<string, Told>();
let rule: (inside: string) => number = () => 640;
let text = 16, view = 16, vars: Record<string, string> = {};
vi.mock("../inline/EmbedInkMeasure", async (real) => ({ ...(await real<object>()), tellPlacedBlock: (_: unknown, b: Told) => void told.set(b.pageId, b), keepToldBlocks: () => {} }));
vi.mock("../inline/EmbedInk", async (real) => ({ ...(await real<object>()), inkZoomOf: () => view / 16 }));
vi.mock("../inline/ContentOrigin", async (real) => ({ ...(await real<object>()), textColumn: (el: Fake) => ({ width: Math.min(el.clientWidth, rule(el.inside())), left: 0, start: 0, centred: true, line: null }) }));
const { inlineInk, instances } = await import("../inline/InkOverlayRegistry");
const { lineKey } = await import("../inline/LineAnchor");
const { blockLayout } = await import("./BlockEmbed");
const { registerPlacedBlockPictures } = await import("./BlockPlaceRead");

const standing = new Set<Fake>();
let stood = 0, failAt = "";
class Fake {
	private wide = 0;
	constructor(readonly cls: string, readonly parentElement: Fake | null = null) {}
	readonly ownerDocument = { defaultView: null };
	get clientWidth(): number {
		return this.wide || (this.parentElement?.clientWidth ?? 0);
	}
	set clientWidth(px: number) {
		this.wide = px;
	}
	inside(): string {
		return `${this.parentElement ? `${this.parentElement.inside()} > ` : ""}${this.cls}`;
	}
	createDiv(o?: { cls?: string }): Fake {
		if (failAt && o?.cls?.startsWith(failAt)) throw new Error(`no ${failAt}`);
		const made = new Fake(o?.cls ?? "", this);
		if (this.cls === "a body") {
			standing.add(made);
			stood++;
		}
		return made;
	}
	createEl(): Fake {
		return new Fake("", this);
	}
	setCssStyles(s: { width?: string }): void {
		if (s.width?.endsWith("px")) this.wide = Number.parseFloat(s.width);
	}
	querySelector(): null {
		return null;
	}
	appendChild(): void {}
	remove(): void {
		standing.delete(this);
	}
}

type Box = { width: number; height: number; madeWidth?: number; strip?: number };
interface Mark {
	line: number;
	hang: number;
	from?: number;
	to?: number;
}
interface Note {
	lines: string[];
	tall?: Record<number, number>;
	row: number;
	content: number;
	font?: number;
	at: number;
	blocks: [number, Box][];
	marks: Mark[];
	classes?: string[];
	props?: Record<string, unknown> | null;
}

const height = (b: Box, column: number, row: number): number => blockLayout({ ...b, height: b.height - 0.02 }, column, row, 1, { room: column, infinite: true })!.cssHeight;
let serial = 0;
const inkOf = (n: Note): InkStroke[] => n.marks.map(({ line, hang, from = 40, to = 80 }) => {
	let top = 0;
	for (let i = 0; i < line; i++) top += n.tall?.[i] ?? n.row;
	const y = top + n.blocks.reduce((h, [at, b]) => (at <= line ? h + height(b, n.at, n.row) : h), 0) + hang;
	return { id: `s${serial++}`, tool: "pen", color: "#000", width: 1, createdAt: 0, points: [], bbox: { x: from, y, width: to - from, height: 3 }, lineAnchor: { line: line + 1, top, y, key: lineKey(n.lines[line]!), width: Math.round((n.content * (n.font ?? 16)) / 16), fontPx: n.font ?? 16 } } as unknown as InkStroke;
});

let heard: [string, () => void][] = [];
const appSays = (event: string): void => heard.forEach(([name, tell]) => name === event && tell());
let strokes: InkStroke[] = [], ties: { id: string; strokeIds: string[] }[] = [], notes = 0;
beforeEach(() => {
	rule = () => 640;
	text = view = 16;
	vars = {};
	standing.clear();
	stood = 0;
	failAt = "";
	ties = [];
	heard = [];
	vi.stubGlobal("getComputedStyle", () => ({ fontSize: `${text}px`, getPropertyValue: (name: string) => vars[name] ?? "" }));
	vi.spyOn(inlineInk, "strokes").mockImplementation(() => strokes);
	vi.spyOn(inlineInk, "attachments").mockImplementation(() => ties as never);
	vi.spyOn(inlineInk, "fontRefPx").mockImplementation(() => 16);
	vi.spyOn(inlineInk, "blockPlaces").mockImplementation(() => []);
});
afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	instances.clear();
	told.clear();
});

function other(wide: number, split = "mod-root"): void {
	const chain = [`workspace-split ${split}`, "workspace-leaf", "workspace-leaf-content", "view-content", "markdown-source-view cm-s-obsidian mod-cm6", "cm-editor", "cm-scroller", "cm-sizer", "cm-contentContainer", "cm-content"];
	const contentDOM = chain.reduce<Fake | null>((up, cls) => new Fake(cls, up), null)!;
	contentDOM.clientWidth = wide;
	instances.add({ view: { contentDOM }, showsPath: () => false } as never);
}
const alone = (): void => instances.clear();

function opened(n: Note): { body: { className: string }; look(now?: Partial<Note>, unread?: number): Promise<(number | null)[]> } {
	const path = `Note ${++notes}.md`, id = (k: number): string => `${path}.block${k + 1}`, body = Object.assign(new Fake("a body"), { className: "theme-light" });
	return {
		body,
		async look(now = {}, unread) {
			const m = { ...n, ...now }, words = m.lines.join("\n");
			let post: ((el: unknown, ctx: unknown) => unknown) | undefined;
			told.clear();
			registerPlacedBlockPictures({
				registerMarkdownPostProcessor: (f: typeof post) => (post = f),
				store: { latestUnlanded: (page: string) => { const k = m.blocks.findIndex((_, i) => id(i) === page); return k < 0 || k === unread ? null : { blockBox: m.blocks[k]![1] }; }, resolveFor: async () => ({ found: false }) },
				blockPlaced: { read: () => ({ places: m.blocks.map(([line], k) => ({ pageId: id(k), from: m.lines.slice(0, line).join("\n").length + (line ? 1 : 0) })), twice: [], unplaced: [] }), ownPicture: async () => null },
				registerEvent: () => {},
				app: { workspace: { on: (name: string, tell: () => void) => void heard.push([name, tell]) }, vault: { getFileByPath: (p: string) => ({ path: p }), getConfig: () => true }, metadataCache: { getFileCache: () => (m.props === null ? null : { frontmatter: m.props ?? (m.classes ? { cssclasses: m.classes } : {}) }) } },
			} as unknown as HandwritingPlugin);
			const el = Object.assign(new Fake("a section"), { ownerDocument: { body, defaultView: null } });
			await post!(el, { sourcePath: path, getSectionInfo: () => ({ text: words, lineStart: 0, lineEnd: m.lines.length - 1 }) });
			return m.blocks.map((_, k) => told.get(id(k))?.height(m.content, m.row) ?? null);
		},
	};
}

const WIDE: Box = { width: 1465.12, height: 108, strip: 29.12 };
const PLAIN = ["The first words.", "", "The paragraph.", "", "", "", "The last words."];
const wide = (o: Partial<Note> = {}): Note => ({ lines: PLAIN, row: 18, content: 1436, at: 640, blocks: [[3, WIDE]], marks: [{ line: 4, hang: 8 }], ...o });

describe("nothing on the screen, or only another note: the guess stands, whatever the ink under a block says", () => {
	const stands = async (n: Note, tall: number[]): Promise<void> => {
		strokes = inkOf(n);
		expect(await opened(n).look()).toEqual(tall);
		expect(stood, "unseen editors made").toBe(0);
	};
	it("a block as wide as the pane, its ink written beside lines of 640 px: as tall as beside the whole pane", () => stands(wide(), [108]));
	it("ink that says nothing: the same", () => stands(wide({ marks: [{ line: 4, hang: 8 }, { line: 4, hang: 30 }] }), [108]));
	it("two blocks, one over the other", () => stands(wide({ blocks: [[3, WIDE], [4, WIDE]], marks: [{ line: 5, hang: 8 }] }), [108, 108]));
	it("a note with a width of its own, nothing else on the screen", () => {
		rule = (inside) => (inside.includes("wide") ? 820 : 640);
		return stands(wide({ classes: ["wide"], at: 820 }), [108]);
	});
	it("a note with a width of its own, another note's editor on the screen: that one's column", () => {
		rule = (inside) => (inside.includes("wide") ? 820 : 640);
		other(1436);
		return stands(wide({ classes: ["wide"], at: 820 }), [54]);
	});
	it.each([[12, 16], [20, 16], [16, 12], [16, 16]])("the text written at %i and read at %i", (then, now) => {
		text = now;
		return stands(wide({ font: then, content: (1436 * 16) / then, at: (640 * 16) / then }), [height(WIDE, (1436 * 16) / then, 18)]);
	});
	it("another note's column is still known in a print, which hides that note", async () => {
		const n = wide(), note = opened(n);
		strokes = inkOf(n);
		other(1436);
		expect(await note.look()).toEqual([54]);
		alone();
		expect(await note.look()).toEqual([54]);
	});
	it("a block another device made a row or more taller: the right column is not left for one the ink fits by chance", async () => {
		const n = wide({ at: 1436 }), grown: Box = { ...WIDE, height: 216 };
		strokes = inkOf(n);
		expect([height(WIDE, 1436, 18), height(grown, 1436, 18), height(grown, 640, 18)], "premise").toEqual([108, 216, 108]);
		expect(await opened(n).look({ blocks: [[3, grown]] })).toEqual([216]);
		expect(stood, "unseen editors made").toBe(0);
	});
});

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import css from "../../styles.css?raw";
import type { InkOverBlockApi, Kind, Mount, Note, Seen } from "./inkOverBlockPage";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";
import { countInk, decodePng } from "./pngInk";

const here = (name: string): string => fileURLToPath(new URL(name, import.meta.url));
const APP_CSS = `*, *::before, *::after { box-sizing: border-box; }
body { margin: 0; background: #fff; --scrollbar-width: 12px; --font-text: 'Segoe UI', Arial; }
.view-content > .markdown-source-view.mod-cm6 > .cm-editor > .cm-scroller { padding: 32px; }
.cm-scroller::-webkit-scrollbar { width: 12px; }
.markdown-preview-view img { max-width: 100%; }
.handwriting-block-lock, .handwriting-block-bin, .handwriting-mobile-tools, .handwriting-note-viewport-controls { display: none !important; }
@media print { .workspace-leaf-content, .other-note { display: none !important; } }`;
const OVER = "body, .cm-line, p, h1 { color: transparent !important; } body, .markdown-source-view, .cm-editor, .markdown-preview-view, .popover, .canvas-node-content { background: #fff !important; }";

let script = "", browser: Browser;
beforeAll(async () => {
	script = (await build({ entryPoints: [here("./inkOverBlockPage.ts")], bundle: true, write: false, format: "iife", platform: "browser", target: "es2022", alias: { obsidian: here("./inkOverBlockObsidian.ts") } })).outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
}, 240_000);
afterAll(async () => void (await browser?.close()));

type Call = <A extends keyof InkOverBlockApi>(fn: A, ...args: Parameters<InkOverBlockApi[A]>) => Promise<Awaited<ReturnType<InkOverBlockApi[A]>>>;
type Theme = "Minimal" | "Obsidian's own theme";
interface Ink {
	red: number | null;
	blue: number | null;
	green: number | null;
	under: number;
	rows: number;
	tall: number[];
}
interface Tools {
	call: Call;
	editor(): Promise<Ink>;
	stand(kind: Kind, width?: number): Promise<Ink>;
	again(kind: Kind): Promise<Ink>;
	view(kind: Kind, width?: number): Promise<Ink>;
}

async function opened(theme: Theme, mount: Mount, steps: (tools: Tools) => Promise<void>): Promise<void> {
	const context = await browser.newContext({ viewport: { width: 1700, height: 2400 }, deviceScaleFactor: 2 });
	try {
		const page: Page = await context.newPage();
		await page.setContent(`<!doctype html><body class="theme-light${theme === "Minimal" ? " minimal-theme" : ""}${mount.phone ? " is-mobile is-phone" : ""}" style="--line-width: ${mount.line ?? 680}px"></body>`);
		await page.addStyleTag({ content: APP_CSS + REAL_OBSIDIAN_CSS + css + (theme === "Minimal" ? readFileSync(here("./fixtures/minimal-9.0.2-theme.css"), "utf8") : "") + OVER + (mount.css ?? "") });
		await page.evaluate((phone) => void Object.assign(window, { phone }), mount.phone === true);
		await page.addScriptTag({ content: script });
		await page.evaluate(() => void ((SVGElement.prototype as unknown as HTMLElement).setCssStyles ??= HTMLElement.prototype.setCssStyles));
		const call: Call = (fn, ...args) => page.evaluate(([f, a]) => (window as unknown as { note: Record<string, (...x: unknown[]) => unknown> }).note[f as string]!(...(a as unknown[])), [fn, args] as const) as never;
		const look = async (seen: Seen): Promise<Ink> => {
			const { x, y, width, height } = seen.view, unit = seen.font / mount.note.ref, d = decodePng(await page.screenshot({ clip: { x: Math.max(0, x), y: Math.max(0, y), width: Math.min(width, 1690 - x), height: Math.min(height, 2390 - y) } }));
			const at = (ink: "red" | "blue" | "green"): number | null => {
				const got = countInk(d, ink) as { n: number; y0: number; y1: number };
				return got.n ? ((got.y0 + got.y1 + 1) / 4 - seen.words[1]![0]) / seen.zoom / unit : null;
			};
			expect(seen.errors).toEqual([]);
			const [top, foot] = seen.words[2]!, [head, end] = seen.words[1]!, units = (px: number): number => px / seen.zoom / unit;
			return { red: at("red"), blue: at("blue"), green: at("green"), under: units((top + foot) / 2 - head), rows: Math.round((units(end - head) / mount.note.ref) / 1.5), tall: seen.blocks.map(([a, b]) => units(b - a)) };
		};
		await call("mount", mount);
		if (mount.pane && !mount.apart && !mount.unseen && mount.note.font === mount.font) expect(await call("content"), "premise: the pane's width").toBe(mount.note.width);
		await steps({
			call,
			editor: async () => look(await call("editor")),
			stand: async (kind, width) => look(await call("read", kind, width)),
			again: async (kind) => look(await call("seen", kind)),
			view: async (kind, width) => {
				const seen = await call("read", kind, width);
				if (kind === "print" && !mount.phone) {
					await page.emulateMedia({ media: "print" });
					await call("frames", 20);
				}
				const got = await look(kind === "print" ? await call("seen", kind) : seen);
				if (kind === "print") await page.emulateMedia({ media: null });
				await call("done", kind);
				return got;
			},
		});
	} finally {
		await context.close();
	}
}

const WORDS = "The words the ink is attached to.", LONG = "Some more words of a paragraph that goes on ".repeat(6).trim();
const MADE = { width: 478.5, height: 255, madeWidth: 424.27, strip: 24.27 }, NEW = { width: 424.27, height: 45, strip: 24.27 };
interface Column {
	width: number;
	column: number;
	font: number;
	ref: number;
}
const WIDE: Column = { width: 1385, column: 680, font: 17, ref: 10 }, NARROW: Column = { width: 584, column: 513.9, font: 17, ref: 10 }, OWN: Column = { width: 700, column: 700, font: 17, ref: 10 };
const one = (page: Column, more: Partial<Note> = {}): Note => ({ words: WORDS, blocks: [{ box: MADE, ink: page === NARROW ? 110 : 70 }], red: { block: 0 }, ...page, ...more });
type View = "print" | "Reading view" | "a Reading view 700 wide" | "a Reading view 500 wide" | "embed" | "a narrow embed" | "card" | "hover";
const VIEWS: Record<View, [Kind, number?]> = { print: ["print"], "Reading view": ["reading", 1449], "a Reading view 700 wide": ["reading", 700], "a Reading view 500 wide": ["reading", 500], embed: ["embed", 1100], "a narrow embed": ["embed", 560], card: ["card", 1100], hover: ["hover", 560] };
const ALL = Object.keys(VIEWS) as View[], FEW: View[] = ["print", "Reading view", "a narrow embed"];
const NEAR = 2.5;

const apart = ({ red, blue }: Ink): number => (red === null || blue === null ? Infinity : Math.abs(red - blue));

const beside = (name: string, theme: Theme, mount: Mount, views: View[] = ALL) => it(name, () => opened(theme, mount, async ({ call, editor, view }) => {
	if (mount.apart) expect(await call("elsewhere"), "premise: the editor is in the second window").toBe(true);
	const got: Record<string, Ink> = mount.pane && !mount.apart && !mount.unseen ? { editor: await editor() } : {};
	for (const as of views) got[as] = await view(...VIEWS[as]);
	for (const [as, ink] of Object.entries(got)) expect.soft(apart(ink), as).toBeLessThan(Math.max(NEAR, (2 * mount.note.ref) / mount.font));
}));

const two = (page: Column, words = WORDS): Note => one(page, { words, blocks: [{ box: MADE, ink: 30, held: 0 }, { box: NEW, down: 3 }] });
const near = (got: Record<string, Ink>): void => {
	for (const [as, ink] of Object.entries(got)) expect.soft(apart(ink), as).toBeLessThan(NEAR);
};

describe("written in the editor, turned to Reading view, and no other view asked before", () => {
	for (const [width, page, pane] of [["wide", WIDE, 1461], ["narrow", NARROW, 660]] as const) {
		const mount: Mount = { note: one(page, { blocks: [{ box: MADE, ink: 10, held: 0 }] }), pane, font: 17, readable: true };
		it(`a block put in over the line while the note is open, a ${width} pane`, () => opened("Minimal", mount, async ({ call, editor, stand, again, view }) => {
			await call("asFile");
			const got: Record<string, Ink> = { editor: await editor() };
			got["Reading view"] = await stand("reading");
			await call("frames", 130);
			got["two seconds later"] = await again("reading");
			got["the PDF from there"] = await view("print");
			near(got);
		}));
		it(`a block put in over the line while the note is open, a ${width} pane, straight into an export`, () => opened("Minimal", mount, async ({ call, view }) => {
			await call("asFile");
			near({ print: await view("print") });
		}));
	}
	const plain = (name: string, theme: Theme, mount: Mount) => it(name, () => opened(theme, mount, async ({ call, editor, stand, view }) => {
		const got: Record<string, Ink> = { editor: await editor() };
		got["Reading view"] = await stand("reading");
		got["the PDF from there"] = await view("print");
		await call("done", "reading");
		got["the editor again"] = await editor();
		got["Reading view again"] = await stand("reading");
		near(got);
	}));
	plain("two blocks put in after the ink, a wide pane", "Minimal", { note: two(WIDE), pane: 1461, font: 17, readable: true });
	plain("two blocks put in after the ink, a narrow pane", "Minimal", { note: two(NARROW), pane: 660, font: 17, readable: true });
	plain("a block there before the ink, a narrow pane", "Minimal", { note: one(NARROW), pane: 660, font: 17, readable: true });
	plain("Obsidian's own theme", "Obsidian's own theme", { note: one(OWN), pane: 1461, font: 17, readable: true });
	const mount: Mount = { note: two(WIDE), pane: 1461, font: 17, readable: true };
	it("a block put in after the ink: straight from the editor into an export", () => opened("Minimal", mount, async ({ view }) => near({ print: await view("print") })));
	it("a block put in after the ink: the pane made narrower, and the letters larger, while Reading view stands", () => opened("Minimal", mount, async ({ call, stand, view }) => {
		const got: Record<string, Ink> = { "Reading view": await stand("reading") };
		await call("room", 660);
		got["a Reading view 648 wide"] = await stand("reading", 648);
		expect(got["a Reading view 648 wide"].tall[0], "premise: a smaller picture").toBeLessThan(got["Reading view"]!.tall[0]! - 20);
		got["the PDF from there"] = await view("print");
		await call("letters", 22);
		got["letters of 22, Reading view"] = await stand("reading", 648);
		expect(got["letters of 22, Reading view"].tall[0], "premise: smaller again beside its letters").toBeLessThan(got["a Reading view 648 wide"].tall[0]! - 20);
		got["letters of 22, the PDF from there"] = await view("print");
		near(got);
	}));
	it("a block put in after the ink: the note in two panes, one of them behind another tab", () => opened("Minimal", mount, async ({ call, view }) => {
		await call("again", 660);
		const got: Record<string, Ink> = { "both panes shown": await view("print") };
		await call("behind", 0, true);
		got["the wide one behind"] = await view("print");
		await call("behind", 0, false);
		await call("behind", 1, true);
		got["the narrow one behind"] = await view("print");
		near(got);
	}));
});

describe("a word and a drawing of several strokes, a block put in over them while the note is open", () => {
	const down = ({ red, green }: Ink): number => (red === null || green === null ? Infinity : green - red);
	const word = { by: [13] }, drawing = { by: [15, 31, 46] };
	for (const [name, page, pane, more] of [
		["a word on two blank lines, a wide pane", WIDE, 1461, word],
		["a word on two blank lines, a narrow pane", NARROW, 660, word],
		["a drawing on four", WIDE, 1461, drawing],
		["the word in two pieces", WIDE, 1461, { ...word, own: true }],
		["the drawing in four pieces", NARROW, 660, { ...drawing, own: true }],
	] as const) it(name, () => opened("Minimal", { note: one(page, { blocks: [{ box: MADE, ink: 11, held: 0 }], more: { ...more, by: [...more.by] } }), pane, font: 17, readable: true }, async ({ call, editor, view }) => {
		await call("asFile");
		const there = await editor(), last = more.by.at(-1)!;
		expect(Math.abs(down(there) - last), "premise: the strokes' distance in the editor").toBeLessThan(0.6);
		for (const as of FEW) {
			const got = await view(...VIEWS[as]), scale = got.tall[0]! / there.tall[0]!;
			expect.soft(Math.abs(down(got) - last), `${as}: not torn`).toBeLessThan(0.6);
			expect.soft(Math.abs(got.red! + last / 2 - got.blue! - (last / 2) * scale), as).toBeLessThan(NEAR);
		}
	}));
	it("one stroke's top is of another state of the note: none of it goes", () => opened("Minimal", { note: one(WIDE, { blocks: [{ box: MADE, ink: 11, held: 0 }], more: { by: [13], kind: 17 } }), pane: 1461, font: 17, readable: true }, async ({ call, view }) => {
		await call("asFile");
		for (const as of FEW) {
			const got = await view(...VIEWS[as]);
			expect.soft(Math.abs(down(got) - 13), `${as}: not torn`).toBeLessThan(0.6);
			expect.soft(apart(got), as).toBeGreaterThan(10);
		}
	}));
	it("a piece tied to the words under the block: the editor takes it down with them, and it is beside them in every view", () => opened("Minimal", { note: one(WIDE, { blocks: [{ box: MADE, ink: 11, held: 0 }], more: { by: [40], under: true } }), pane: 1461, font: 17, readable: true }, async ({ call, editor, view }) => {
		const there = await editor(), over = there.under - there.green!;
		expect(there.green! - there.red!, "in the editor it stands under the block").toBeGreaterThan(MADE.height);
		expect(apart(there)).toBeLessThan(NEAR);
		for (const file of [false, true]) {
			if (file) await call("asFile");
			for (const as of FEW) {
				const got = await view(...VIEWS[as]);
				expect.soft(apart(got), `${as}: the piece on the block`).toBeLessThan(NEAR);
				expect.soft(Math.abs(got.under - got.green! - over), `${as}: the piece at the words`).toBeLessThan(NEAR);
			}
		}
	}));
});

describe("words on several rows in the editor, and a PDF whose text is wider", () => {
	const print = (name: string, theme: Theme, note: Note, old = false) => it(name, () => opened(theme, { note, pane: 1461, font: 17, readable: true }, async ({ call, editor, stand, view }) => {
		if (old) await call("asFile");
		const there = await editor(), got: Record<string, Ink> = { "the PDF straight from the editor": await view("print") };
		expect(there.rows, "premise: the rows in the editor").toBe(Math.ceil(note.cut!));
		got["Reading view"] = await stand("reading");
		got["the PDF from there"] = await view("print");
		near(got);
	}));
	const words = "Some more words of a paragraph that goes on ".repeat(10);
	const three: Mount = { note: one(NARROW, { words, cut: 2.4 }), pane: 660, font: 17, readable: true };
	beside("three rows, and the same yes in every view, however many rows they take there", "Minimal", three);
	it("three rows, held by the words over the block, the scene: it is right in the editor, and Reading view shows both lines", () => opened("Minimal", three, async ({ call, editor, view }) => {
		await call("byWords");
		expect(apart(await editor()), "editor").toBeLessThan(NEAR);
		expect(apart(await view(...VIEWS["Reading view"])), "both are seen").toBeLessThan(Infinity);
	}));
	it.fails("three rows, held by the words over the block: it stands on the block's ink in Reading view too", () => opened("Minimal", three, async ({ call, view }) => {
		await call("byWords");
		expect(apart(await view(...VIEWS["Reading view"]))).toBeLessThan(NEAR);
	}));
	beside("words that only just reach their last row, the block there before the ink", "Minimal", { note: one(WIDE, { words: LONG.repeat(2), cut: 2.02 }), pane: 1461, font: 17, readable: true });
	it("words that only just reach their last row, the block put in while the note is open", () => opened("Minimal", { note: one(WIDE, { words: LONG.repeat(2), cut: 2.02, blocks: [{ box: MADE, ink: 10, held: 0 }] }), pane: 1461, font: 17, readable: true }, async ({ call, view }) => {
		await call("asFile");
		const got: Record<string, Ink> = {};
		for (const as of FEW) got[as] = await view(...VIEWS[as]);
		near(got);
	}));
	for (const [theme, page] of [["Minimal", WIDE], ["Obsidian's own theme", OWN]] as const) {
		for (const cut of [1.5, 2.4, 3.4, 4.3]) {
			const rows = Math.ceil(cut);
			if (rows > 2 || page === OWN) print(`${theme}, ${rows} rows, the block there before the ink`, theme, one(page, { words, cut }));
			print(`${theme}, ${rows} rows, the block put in while the note is open`, theme, one(page, { words, cut, blocks: [{ box: MADE, ink: 10, held: 0 }] }), true);
		}
	}
});

describe("ink on a block's own ink stands on it in every view of the note", () => {
	const minimal = (note: Note, pane?: number): Mount => ({ note, pane, font: note.font, readable: true });
	beside("Minimal, a narrow pane", "Minimal", minimal(one(NARROW), 660));
	beside("Obsidian's own theme", "Obsidian's own theme", minimal(one(OWN), 1461));
	beside("words on two rows, a view no wider than the editor's text", "Minimal", minimal(one(NARROW, { words: LONG, cut: 1.3 }), 660), ["a Reading view 500 wide", "a narrow embed", "hover"]);
	beside("the second of two blocks", "Minimal", minimal(one(WIDE, { blocks: [{ box: { ...MADE, height: 90 } }, { box: MADE, ink: 60 }], red: { block: 1 } }), 1461), FEW);
	beside("letters smaller than the ink's", "Minimal", minimal(one({ ...WIDE, font: 10, ref: 17 }, { blocks: [{ box: MADE, ink: 10, held: 0 }] }), 1461), FEW);
	beside("the same letters, a block wider than the paper", "Obsidian's own theme", { note: one({ width: 1385, column: 1385, font: 17, ref: 17 }, { blocks: [{ box: { width: 1010, height: 255 }, ink: 60 }] }), pane: 1461, font: 17 }, FEW);
	for (const [name, note] of [["there before the ink", one(NARROW)], ["put in after the ink", one(NARROW, { blocks: [{ box: MADE, ink: 10, held: 0 }] })]] as const) beside(`on a phone, the block ${name}: Reading view and the phone's own export`, "Minimal", { ...minimal(note, 660), phone: true }, ["Reading view", "print"]);
	beside("its editor in a second window", "Minimal", { ...minimal(one(WIDE), 1461), apart: true }, ["print", "a narrow embed"]);
	it("not yet: letters larger than when the ink was saved, ink the editor holds by the words over the block stands off the block's ink by 11.4 units in a PDF and a narrow embed and by 16.8 in Reading view", () => opened("Minimal", minimal(one({ ...NARROW, font: 14 }, { blocks: [{ box: { width: 224.27, height: 150, strip: 24.27 }, ink: 100 }] }), 660), async ({ call, editor, view }) => {
		await call("byWords");
		const off = ({ red, blue }: Ink): number => (red === null || blue === null ? Infinity : red - blue);
		expect.soft(Math.abs(off(await editor())), "editor").toBeLessThan(NEAR);
		for (const [as, by] of [["print", 11.4], ["Reading view", -16.8], ["a narrow embed", 11.4]] as const) expect.soft(Math.abs(off(await view(...VIEWS[as])) - by), as).toBeLessThan(NEAR);
	}));
});

describe("ink that was there before the block under its words", () => {
	const put = (words: string): Note => one(WIDE, { words, blocks: [{ box: MADE, ink: 10, held: 0 }] });
	for (const [name, note, pane] of [["two blocks, a wide pane", two(WIDE), 1461], ["two blocks, a narrow pane", two(NARROW), 660], ["one block under a paragraph", put(WORDS), 1461], ["one block under a heading", put("# A heading the ink is attached to"), 1461]] as const) {
		const mount: Mount = { note, pane, font: 17, readable: true };
		beside(`${name}, the note opened in its editor since`, "Minimal", mount, [...FEW, "embed"]);
		it(`${name}, put in while the note is open in its editor`, () => opened("Minimal", mount, async ({ call, stand, view }) => {
			await call("asFile");
			const got: Record<string, Ink> = { "Reading view": await stand("reading") };
			for (const as of ["print", "a narrow embed", "embed"] as const) got[as] = await view(...VIEWS[as]);
			near(got);
		}));
		if (pane === 1461) {
			beside(`${name}, Obsidian started again and no editor open`, "Minimal", { note, font: 17, readable: true }, [...FEW, "embed", "card"]);
			beside(`${name}, the note opened straight in Reading view, its editor behind it never laid out`, "Minimal", { note, pane, unseen: true, font: 17, readable: true }, FEW);
		}
	}
});

describe("ink beside the words under a block stands beside them", () => {
	const PANE = { width: 1220.9, height: 90, strip: 24.27 }, MINIMAL: Column = { width: 1436, column: 640, font: 12, ref: 10 }, OPEN: View[] = ["print", "a narrow embed", "a Reading view 700 wide"];
	for (const [rows, words] of [["one row", WORDS], ["several rows", LONG]] as const) for (const [name, page, more, views, pane] of [
		["a narrow Reading view, no editor", MINIMAL, {}, ["a Reading view 700 wide", "a Reading view 500 wide"]],
		["no note on the screen", MINIMAL, {}, ["print", "a narrow embed", "card", "hover"]],
		["a note with a width of its own", { ...MINIMAL, column: 819.1 }, { classes: "wide" }, OPEN, 1512],
		["a note with a width of its own, no editor", { ...MINIMAL, column: 819.1 }, { classes: "wide" }, OPEN],
	] as [string, Column, Partial<Note>, View[], number?][]) {
		it(`${name}, words on ${rows}`, () => opened("Minimal", { note: one(page, { blocks: [{ box: PANE, ink: 30 }], red: "below", words, rows: words !== LONG ? 1 : page === MINIMAL ? 3 : 2, ...more }), pane, font: 12, readable: true, line: 640 }, async ({ editor, view }) => {
			const got: Record<string, Ink> = pane ? { editor: await editor() } : {};
			for (const as of views) got[as] = await view(...VIEWS[as]);
			for (const [as, ink] of Object.entries(got)) expect.soft(ink.red === null ? Infinity : Math.abs(ink.red - ink.under), as).toBeLessThan(NEAR);
		}));
	}
});

describe("ink on the words under a low block, tied to the last of several rows of words over it, stands beside them", () => {
	for (const [name, theme, page, pane, rows] of [["a wide pane", "Minimal", WIDE, 1461, 2.4], ["a narrow pane", "Minimal", NARROW, 660, 2.4], ["Obsidian's own theme", "Obsidian's own theme", OWN, 1461, 3.4]] as const) {
		it(name, () => opened(theme, { note: one(page, { words: LONG.repeat(2), cut: rows, last: true, blocks: [{ box: NEW, down: 4 }], red: "below" }), pane, font: 17, readable: true }, async ({ editor, view }) => {
			const inEditor = await editor(), got: Record<string, Ink> = { editor: inEditor };
			expect(inEditor.rows, "premise: the rows in the editor").toBe(Math.ceil(rows));
			for (const as of FEW) got[as] = await view(...VIEWS[as]);
			for (const [as, ink] of Object.entries(got)) expect.soft(ink.red === null ? Infinity : Math.abs(ink.red - ink.under), as).toBeLessThan(NEAR);
		}));
	}
});

describe("ink the file or the editor can not vouch for goes with its line, as before", () => {
	const SMALL = { width: 478.5, height: 45 }, mount = (note: Note, pane?: number): Mount => ({ note: { ...note, mark: true }, pane, font: 17, readable: true });
	const withLine = async ({ call, view }: Tools, views: View[]): Promise<void> => {
		const down = await call("apart");
		for (const as of views) {
			const { red, green } = await view(...VIEWS[as]);
			expect.soft(red === null || green === null ? Infinity : Math.abs(green - red - down), as).toBeLessThan(1);
		}
	};
	it.each<[string, Note]>([
		["the block still as saved, no editor open", one(WIDE)],
		["a block grown since", one(WIDE, { blocks: [{ box: MADE, ink: 60, held: 13 }] })],
		["a block emptied since", one(WIDE, { blocks: [{ box: SMALL, held: 16 }], red: { under: -90 } })],
		["a block taken out since", one(WIDE, { blocks: [], gone: 16, red: { under: -30 } })],
		["a block put in since, under words on several rows", one(WIDE, { words: LONG, blocks: [{ box: MADE, ink: 10, held: 0 }] })],
	])("Obsidian started again: %s", (_, note) => opened("Minimal", mount(note), (tools) => withLine(tools, FEW)));
	it.each<[string, Partial<Note>]>([
		["a block grown by three rows", { blocks: [{ box: MADE, ink: 60, held: 13 }] }],
		["a block emptied", { blocks: [{ box: SMALL, held: 16 }], red: { under: -90 } }],
		["a block emptied that was a row higher", { blocks: [{ box: SMALL, held: 4 }], red: { under: -30 } }],
		["a block taken out", { blocks: [], gone: 16, red: { under: -30 } }],
	])("changed from outside while the note was closed: %s", (_, more) => opened("Minimal", mount(one(WIDE, { words: LONG }), 1461), async (tools) => {
		await tools.view("embed", 560);
		await tools.call("close");
		await tools.call("outside", { ...one(WIDE, { words: LONG, ...more }), mark: true });
		await withLine(tools, ["print", "a narrow embed"]);
	}));
	it("changed from outside while the note was closed: a block put in, under words on several rows, and the ink is on it", () => opened("Minimal", mount(one(WIDE, { words: LONG }), 1461), async ({ call, view }) => {
		await view("embed", 560);
		await call("close");
		await call("outside", one(WIDE, { words: LONG, blocks: [{ box: MADE, ink: 10, held: 0 }] }));
		near({ print: await view("print"), "a narrow embed": await view("embed", 560) });
	}));
	it.each<[string, Partial<Note>]>([
		["a block grown", { blocks: [{ box: MADE, ink: 60, held: 13 }] }],
		["a block emptied", { blocks: [{ box: SMALL, held: 16 }], red: { under: -90 } }],
		["a block taken out", { blocks: [], gone: 16, red: { under: -30 } }],
	])("changed while the note is open in its editor, which did not follow it: %s", (_, more) => opened("Minimal", mount(one(WIDE, more), 1461), async (tools) => {
		await tools.call("asFile");
		await withLine(tools, FEW);
	}));
	it("a line with a long link, so more than one count of rows is possible", () => opened("Minimal", mount(one(WIDE, { words: `${WORDS} https://example.org/${"a-long-way-to-a-page/".repeat(8)}` }), 1461), async (tools) => {
		expect((await tools.editor()).rows, "premise: several rows").toBeGreaterThan(1);
		await withLine(tools, FEW);
	}));
	it.each<[string, Partial<Note>, string]>([
		["a border", {}, "border: 5px solid transparent"],
		["room inside", { blocks: [{ box: MADE, ink: 10, held: 0 }] }, "padding: 8px"],
	])("a theme draws %s round the block's picture", (_, more, css) => opened("Minimal", { ...mount(one(WIDE, more), 1461), css: `.handwriting-block-picture img { ${css} !important; }` }, async (tools) => {
		if (more.blocks) await tools.call("asFile");
		await withLine(tools, FEW);
	}));
	it("the note opened straight in Reading view, its editor behind it never laid out: as with no editor", () => opened("Minimal", { ...mount(one(WIDE), 1461), unseen: true }, async (tools) => {
		expect(await tools.call("told"), "it tells no width, and moves no line").toEqual([false, true]);
		await withLine(tools, FEW);
		expect(await tools.call("told")).toEqual([false, true]);
	}));
	it.each([60, 70])("a narrow pane, and a height at which the editor holds the ink by the words over the block, %s: it goes with them and stands off the block's ink", (ink) => opened("Minimal", mount(one(NARROW, { blocks: [{ box: MADE, ink }] }), 660), async ({ call, editor, view }) => {
		await call("byWords");
		expect(apart(await editor())).toBeLessThan(NEAR);
		for (const as of FEW) expect.soft(apart(await view(...VIEWS[as])), as).toBeGreaterThan(5);
	}));
	const other = "font-family: 'Courier New' !important";
	it.each<[string, string, View[]]>([
		["in the views", `.markdown-preview-view p { ${other}; }`, ["print", "Reading view", "embed", "card"]],
		["in the editor", `.cm-content { ${other}; }`, FEW],
		["in the print", `.print p { ${other}; }`, ["print"]],
	])("letters of another font %s, on the block", (_, css, views) => opened("Minimal", { ...mount(one(WIDE), 1461), css }, (tools) => withLine(tools, views)));
	it("letters of another font in the views, on the blank line under the block", () => opened("Minimal", { ...mount(one(WIDE, { words: LONG.repeat(2), cut: 1.9, blocks: [{ box: NEW }], red: { under: 5 } }), 1461), css: `.markdown-preview-view p { ${other}; }` }, async (tools) => {
		expect((await tools.editor()).rows, "premise: the rows in the editor").toBe(2);
		expect((await tools.view("print")).rows, "premise: more in the PDF").toBeGreaterThan(2);
		await withLine(tools, FEW);
	}));
	it("ink beside the block", () => opened("Minimal", mount(one(WIDE, { beside: true }), 1461), (tools) => withLine(tools, ["Reading view", "embed"])));
	it("the theme changed after the editor was closed", () => opened("Minimal", mount(one(NARROW), 660), async (tools) => {
		expect(apart(await tools.view("print")), "premise: it goes by the block").toBeLessThan(NEAR);
		await tools.call("close");
		await tools.call("says", "css-change");
		expect(apart(await tools.view("print"))).toBeGreaterThan(10);
	}));
	it("the editor closed before any view asked it", () => opened("Minimal", mount(one(WIDE), 1461), async (tools) => {
		await tools.call("close");
		await withLine(tools, ["print"]);
	}));
});

it("the same font under another name", () => opened("Minimal", { note: one(NARROW), pane: 660, font: 17, readable: true, css: ".markdown-preview-view p { font-family: 'No such font', 'Segoe UI', Arial !important; }" }, async ({ view }) => {
	const got: Record<string, Ink> = {};
	for (const as of FEW) got[as] = await view(...VIEWS[as]);
	near(got);
}));

it("a pane that shows another note and then its own again, no editor painted: its lines are its own note's alone", () => opened("Minimal", { note: one(NARROW), pane: 660, font: 17, readable: true }, async ({ call, view }) => {
	await call("behind", 0, true);
	const own = await call("turned", false);
	expect(own, "premise: told while it was painted").toBeGreaterThan(300);
	expect(await call("turned", true), "for the other note").toBeNull();
	expect(await call("turned", false), "its own again").toBe(own);
	expect(apart(await view("print"))).toBeLessThan(NEAR);
}));

it("the editor closed after a print: the next print knows its lines", () => opened("Minimal", { note: one(NARROW), pane: 660, font: 17, readable: true }, async ({ call, view }) => {
	await view("print");
	await call("close");
	expect(apart(await view("print"))).toBeLessThan(NEAR);
}));

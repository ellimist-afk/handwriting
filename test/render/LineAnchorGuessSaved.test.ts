import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import css from "../../styles.css?raw";

const PAGE = `
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { Platform } from "obsidian";
import * as Ink from "../../src/inline/InkOverlay";
import { setPenInk } from "../../src/inline/PenInk";
import { setTipMode } from "../../src/inline/TipMode";
import { computeBBox } from "../../src/ink/Stroke";
import { emptyPage, parsePage, serializePage } from "../../src/model/PageData";
import { installObsidianDom } from "./obsidianDom";
import { editorInfoField } from "./iphoneObsidianStub";

Object.assign(Platform, { isMobile: false, isDesktop: true, isIosApp: false, isDesktopApp: true, isMobileApp: false, isPhone: false, isWin: true });
installObsidianDom();
setPenInk(true); Ink.setScrollExpansionEnabled(true); Ink.setInlineTool("pen");
const PATH = "guess.md", ID = "guess-page", files = new Map();
const frame = () => new Promise(r => requestAnimationFrame(() => r())), settle = async (n = 12) => { for (let i = 0; i < n; i++) await frame(); };
const r2 = v => Math.round(v * 100) / 100, until = async is => { for (let i = 0; i < 300 && !is(); i++) await frame(); };
let writes = 0;
const put = async (id, page) => { files.set(id, serializePage(page)); writes++; }, written = async does => { const was = writes; does(); await until(() => writes > was); };
const WIDE = " WOMMOWWOMMOW MOWWOMMOWWOM".repeat(8), NARROW = " ill till lit fill jilt tilt".repeat(22);
const TEXT = Array.from({ length: 160 }, (_, i) => "Line " + (i + 1) + " words" + (i + 1 === 4 ? WIDE : i + 1 === 8 ? NARROW : i % 11 === 10 ? " some more words to make it wrap".repeat(5) : "")).join("\\n");
Ink.inlineInk.attachHost({ readPageId: () => ID, claimId: async () => ({ pageId: ID }), loadSidecar: async id => (files.has(id) ? parsePage(files.get(id), id) : null),
	scheduleSidecar: (id, page) => void put(id, page), scheduleSidecarNow: put, notify: () => {} });
let host, view;
const O = () => Ink.overlayForPath(PATH), px = () => O().cssScale * (O().fontZoom || 1), strokes = () => Ink.inlineInk.strokes(PATH);
const zero = () => view.contentDOM.getBoundingClientRect().top + parseFloat(getComputedStyle(view.contentDOM).paddingTop) * O().cssScale;
const tied = () => until(() => strokes().every(s => !s.id.startsWith("ink-") || s.lineAnchor) && !(O().lineAnchorPassTimer > 0));
const lines = () => [...view.contentDOM.querySelectorAll(".cm-line")].map(l => [Number(/^Line (\\d+) /.exec(l.textContent)?.[1]), (l.getBoundingClientRect().top - zero()) / px()]);

async function open(text) {
	host = document.body.appendChild(document.createElement("div")); host.className = "markdown-source-view mod-cm6";
	host.style.cssText = "position:absolute;left:20px;top:20px;width:640px;height:480px;overflow:hidden";
	view = new EditorView({ parent: host, state: EditorState.create({ doc: text, extensions: [EditorView.lineWrapping,
		editorInfoField.init(() => ({ app: { commands: { executeCommandById: () => false }, vault: { getConfig: () => false } }, file: { path: PATH }, editor: {} })), Ink.inkOverlayExtension(),
		EditorView.theme({ "&": { width: "100%", height: "100%" }, ".cm-scroller": { overflowY: "auto", overflowX: "hidden" }, ".cm-content": { fontFamily: "sans-serif", fontSize: "16px", lineHeight: "24px" } })] }) });
	const sizer = document.createElement("div"), container = document.createElement("div");
	sizer.className = "cm-sizer"; container.className = "cm-contentContainer";
	view.scrollDOM.insertBefore(sizer, view.contentDOM); sizer.appendChild(container); container.appendChild(view.contentDOM);
	for (let i = 0; i < 60 && !O(); i++) await frame();
	await settle(30);
}
async function through() {
	const s = view.scrollDOM;
	s.scrollLeft = 0; s.scrollTop = 0; await settle();
	for (let y = 0; y < 6000; y += 350) { s.scrollTop = y; await settle(4); }
	s.scrollTop = 0; await settle();
}
const moved = () => Object.fromEntries(strokes().filter(s => s.id !== "room").map(s => [s.id.startsWith("ink-") ? s.id : "new", r2(O().lineAnchorDy(s))]));
const beside = (held = false) => Object.fromEntries(strokes().filter(s => s.id.startsWith("ink-")).flatMap(s => {
	const n = Number(s.id.slice(4)), at = s.points[0].y + O().lineAnchorDy(s);
	if (!held) { const l = lines().find(l => l[0] === n); return l ? [[s.id, r2(at - l[1])]] : []; }
	for (let k = 1; k <= view.state.doc.lines; k++) if (view.state.doc.line(k).text.startsWith("Line " + n + " ")) return [[s.id, r2(at - view.lineBlockAt(view.state.doc.line(k).from).top / (view.scaleY * (O().fontZoom || 1)))]];
	return [];
}));
window.guess = {
	first: async () => {
		await open(TEXT); await through(); await through();
		const at = n => view.lineBlockAt(view.state.doc.line(n).from).top, stroke = (id, x, y) => { const points = Array.from({ length: 6 }, (_, i) => ({ x: x + i * 6, y: y + i % 2, pressure: .5, t: i * 8 })); return { id, tool: "pen", color: "#1a1a1a", width: 2, createdAt: 1, points, bbox: computeBBox(points, 2) }; };
		return { text: TEXT, file: serializePage({ ...emptyPage(ID), surface: "inline", fontRefPx: 16, strokes: [stroke("room", 3000, 6), ...[6, 12, 40, 110].map(n => stroke("ink-" + n, 300, at(n) + 9))] }) };
	},
	opened: async (text, file, y = -1) => {
		files.set(ID, file);
		await open(text);
		if (O().pinchScaleNow !== 1) { O().resetNoteZoom(); await settle(40); }
		view.scrollDOM.scrollLeft = 0; view.scrollDOM.scrollTop = Math.max(y, 0); await settle(30);
		if (y < 0) { await through(); await tied(); await settle(4); }
		return { moved: moved(), beside: beside(), top: view.scrollDOM.scrollTop };
	},
	leave: () => ({ text: view.state.doc.toString(), file: files.get(ID) }),
	zoom: async k => { if (k !== 1) { O().zoomNoteBy(k / O().pinchScaleNow); await settle(60); } return O().pinchScaleNow; },
	save: async () => { await written(() => Ink.inlineInk.save(PATH)); await settle(4); return Object.fromEntries(JSON.parse(files.get(ID)).strokes.map(s => [s.id, s.lineAnchor ? s.lineAnchor.line : null])); },
	side: async out => { view.scrollDOM.scrollLeft = out ? 1100 : 0; await settle(20); return view.inView; },
	scroll: async y => { view.scrollDOM.scrollTop = y; await settle(20); return lines().map(l => l[0]); },
	hide: async on => { host.style.display = on ? "none" : ""; view.requestMeasure(); await settle(12); return view.inView; },
	comes: async n => {
		view.dispatch({ changes: { from: view.state.doc.line(n).from, insert: "A line from outside\\n" } });
		await settle(20);
		const top = k => view.lineBlockAt(view.state.doc.line(k).from).top / (view.scaleY * (O().fontZoom || 1)), all = lines(), at = all.findIndex(l => l[0] === n);
		return { held: r2(top(n + 2) - top(n)), painted: at > 0 && all[at + 1] ? r2(all[at + 1][1] - all[at - 1][1]) : null, moved: moved(), beside: beside(true), inView: view.inView };
	},
	pen: async () => {
		setTipMode("nib");
		const r = view.scrollDOM.getBoundingClientRect(), x = r.left + 320, y = r.top + 200, before = strokes().length;
		const send = (type, px, buttons) => (document.elementFromPoint(px, y) ?? view.contentDOM).dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: "pen", pointerId: 901, isPrimary: true, clientX: px, clientY: y, buttons, pressure: buttons ? .5 : 0 }));
		send("pointermove", x, 0); await frame(); send("pointerdown", x, 1);
		for (let i = 1; i <= 8; i++) { send("pointermove", x + 6 * i, 1); await frame(); }
		await written(() => send("pointerup", x + 48, 0)); await settle(20);
		return { added: strokes().length - before, moved: moved(), beside: beside(true) };
	},
	look: async () => ({ y: Math.round(view.scrollDOM.scrollTop), first: lines()[0]?.[0], moved: moved(), beside: beside() }),
	up: async () => {
		const out = [], s = view.scrollDOM;
		for (;;) { out.push({ y: Math.round(s.scrollTop), beside: beside(), first: lines()[0]?.[0] }); if (s.scrollTop <= 0) return out; s.scrollTop = Math.max(0, s.scrollTop - 200); await settle(10); }
	},
	back: async () => { if (O().pinchScaleNow !== 1) { O().resetNoteZoom(); await settle(40); } await through(); await tied(); await settle(4); return { moved: moved(), beside: beside() }; },
};
`;

let browser: Browser, script = "";
beforeAll(async () => {
	const here = (f: string) => fileURLToPath(new URL(f, import.meta.url));
	const leaves = "if (!this.inView && !this.scrollTarget && !inWindow(view.dom))";
	const asObsidian = { name: "the editor as Obsidian has it", setup: (b: any) => b.onLoad({ filter: /@codemirror[\\/]view[\\/]dist[\\/]index\.js$/ }, (a: any) => {
		const s = readFileSync(a.path, "utf8");
		if (s.split(leaves).length !== 2) throw new Error("the editor leaves its measure elsewhere");
		return { contents: s.replace(leaves, "if (!this.inView)"), loader: "js", resolveDir: a.path.replace(/[\\/][^\\/]+$/, "") };
	}) };
	script = (await build({ stdin: { contents: PAGE, resolveDir: here("."), sourcefile: "lineAnchorGuessSavedPage.js", loader: "js" }, bundle: true, write: false, format: "iife", platform: "browser", logLevel: "error",
		alias: { obsidian: here("./iphoneObsidianStub.ts") }, plugins: [asObsidian] })).outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
}, 180_000);
afterAll(async () => { await browser?.close(); });

type Places = Record<string, number>;
type Ask = (m: string, ...a: unknown[]) => Promise<any>;
async function note(name: string, body: (ask: Ask, again: (y?: number, of?: { text: string; file: string }) => Promise<any>) => Promise<void>): Promise<void> {
	const errors: string[] = [];
	let page: Page | null = null;
	const ask: Ask = async (m, ...a) => {
		const r = await page!.evaluate(([m, a]) => (window as any).guess[m as string](...(a as unknown[])), [m, a] as const);
		if (m !== "first" && m !== "leave") console.log(`${name}: ${m} ${JSON.stringify(r)}`);
		return r;
	};
	const fresh = async (): Promise<void> => {
		await page?.close();
		page = await browser.newPage({ viewport: { width: 900, height: 700 } });
		page.on("pageerror", (e) => errors.push(e.message.slice(0, 200)));
		page.on("console", (m) => { if (/plugin crashed|isn't allowed during an update/.test(m.text())) errors.push(m.text().slice(0, 200)); });
		await page.setContent('<!doctype html><body class="theme-light" style="margin:0"></body>');
		await page.addStyleTag({ content: css });
		await page.addScriptTag({ content: script });
	};
	const again = async (y?: number, of?: { text: string; file: string }): Promise<any> => {
		const { text, file } = of ?? await ask("leave");
		await fresh();
		return ask("opened", text, file, y);
	};
	try {
		await fresh();
		const first = await again(undefined, await ask("first"));
		expect(first.moved, "premise: the ink stands at its place").toEqual({ "ink-6": 0, "ink-12": 0, "ink-40": 0, "ink-110": 0 });
		expect(await ask("save"), "premise: all of it on its line").toMatchObject({ "ink-6": 6, "ink-12": 12, "ink-40": 40, "ink-110": 110 });
		await body(ask, again);
		expect(errors).toEqual([]);
	} finally {
		await (page as Page | null)?.close();
	}
}
const AT = { "ink-6": 0, "ink-12": 0, "ink-40": 0, "ink-110": 0 };
const near = (want: Places) => Object.fromEntries(Object.entries(want).map(([id, v]) => [id, expect.closeTo(v, -0.3)]));

describe("saved while the text is out of the pane at its side", () => {
	it.each([
		["100 percent, over a paragraph guessed too low", 1, 4, 1, 1],
		["100 percent, over a paragraph guessed too high", 1, 8, -1, 1],
		["69 percent, over a paragraph guessed too low", 0.694, 4, 1, 1],
		["100 percent, over a paragraph guessed too low, and then a zoom to 69", 1, 4, 1, 0.694],
	] as [string, number, number, number, number][])("at %s: the ink keeps its place", async (name, k, line, low, then) => {
		await note(name, async (ask, again) => {
			await ask("zoom", k);
			expect(await ask("side", true), "premise: the text is out").toBe(false);
			const came = await ask("comes", line);
			expect.soft((came.painted - came.held) * low, "premise: guessed a row off or more").toBeGreaterThan(20);
			const drawn = (at: Places): Places => { const { "ink-110": _, ...near } = at; return k * then === 1 ? at : near; };
			expect.soft(drawn(came.moved), "the line came in").toEqual(near(drawn(AT)));
			await ask("zoom", then);
			const pen = await ask("pen");
			expect(pen.added, "premise: one stroke").toBe(1);
			expect.soft(drawn(pen.moved), "the pen wrote").toEqual(near(drawn({ ...AT, new: 0 })));
			expect.soft((await again()).moved, "opened again").toEqual(near({ ...AT, new: 0 }));
		});
	}, 120_000);

	it("the text comes back into the pane after the save: the ink keeps its place, and so it does opened again", async () => {
		await note("text back", async (ask, again) => {
			await ask("side", true);
			await ask("comes", 4);
			await ask("pen");
			expect.soft((await ask("back")).moved, "the text back").toEqual(near({ ...AT, new: 0 }));
			await ask("save");
			expect.soft((await again()).moved, "opened again").toEqual(near({ ...AT, new: 0 }));
		});
	}, 120_000);
});

describe("saved while nobody has painted the changed lines", () => {
	it.each([["behind another tab", true], ["far above the lines drawn", false]] as [string, boolean][])("the change %s: opened again, the ink stands where it stands in the same session once the lines are drawn", async (name, hidden) => {
		await note(name, async (ask, again) => {
			expect.soft(await ask("scroll", 2600), "premise: line 4 is not drawn").not.toContain(4);
			const was = await ask("look");
			expect.soft(was.beside, "premise: ink beside words in the pane").toHaveProperty("ink-110");
			if (hidden) expect.soft(await ask("hide", true), "premise: hidden").toBe(false);
			const came = await ask("comes", 4);
			expect.soft([came.inView, came.painted], "premise: the change is not painted").toEqual([!hidden, null]);
			await ask("save");
			const early = await ask("leave");
			if (hidden) await ask("hide", false);
			const atSave = await ask("look");
			const up = await ask("up");
			await ask("scroll", 2600);
			const drawn = await ask("look");
			await ask("save");
			const late = await ask("leave"), anew: Record<string, any> = {};
			for (const [when, file] of [["before", early], ["after", late]] as const) {
				await again(2600, file);
				const first = await ask("look"), stops = await ask("up");
				expect.soft(stops.at(-1).beside, "premise: the paragraph and the ink under it are drawn").toHaveProperty("ink-6");
				await ask("scroll", 2600);
				anew[when] = { first, stops, back: await ask("look") };
			}
			const far = (m: any): number => m.beside["ink-110"] ?? NaN, top = (s: any[]): Places => s.at(-1).beside;
			console.log(`${name}: ${JSON.stringify({ was: far(was), atSave: far(atSave), drawn: far(drawn), savedBefore: [far(anew.before.first), far(anew.before.back)], savedAfter: [far(anew.after.first), far(anew.after.back)],
				topSession: top(up), topBefore: top(anew.before.stops), topAfter: top(anew.after.stops) })}`);
			for (const m of ["first", "back"]) expect.soft(far(anew.before[m]), `ink-110 beside its words, opened anew, ${m}: as in the session once drawn`).toBeCloseTo(far(drawn), -0.3);
		});
	}, 170_000);
});

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import css from "../../styles.css?raw";

const PAGE = `
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { history, undo } from "@codemirror/commands";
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
setPenInk(true); Ink.setInlineTool("pen");
const PATH = "torn.md", ID = "torn-page", files = new Map();
const frame = () => new Promise(r => requestAnimationFrame(() => r())), settle = async (n = 12) => { for (let i = 0; i < n; i++) await frame(); };
const r1 = v => Math.round(v * 10) / 10, until = async is => { for (let i = 0; i < 300 && !is(); i++) await frame(); };
let writes = 0;
const put = async (id, page) => { files.set(id, serializePage(page)); writes++; }, written = async does => { const was = writes; does(); await until(() => writes > was); };
const COUNT = 45, WORDS = [" WE WARM MAMMOTHS AND WOMBATS WHO WANDER HOME AGAIN WHILE MORE WOMEN WATCH.", " it fills till its little list is still a bit ill if it sits still in its tiny little tin till it tilts a bit.", " This is filler text, plain prose with ordinary words, long enough to take several rows at this width."];
const TEXT = Array.from({ length: COUNT }, (_, i) => "Line " + (i + 1) + WORDS[i % 3].repeat(1 + (i * 7) % 4)).join("\\n\\n");
const canvasIs = on => { Ink.setScrollExpansionEnabled(on); Ink.setRegularNoteZoomEnabled?.(true); };
Ink.inlineInk.attachHost({ readPageId: () => ID, claimId: async () => ({ pageId: ID }), loadSidecar: async id => (files.has(id) ? parsePage(files.get(id), id) : null),
	scheduleSidecar: (id, page) => void put(id, page), scheduleSidecarNow: put, notify: () => {} });
let host, view;
const O = () => Ink.overlayForPath(PATH), strokes = () => Ink.inlineInk.strokes(PATH), letters = of => of.filter(s => s.id.includes(".")), scale = () => view.scaleY * (O().fontZoom || 1);
const tied = () => until(() => strokes().every(s => !s.id.includes(".") || s.lineAnchor) && !(O().lineAnchorPassTimer > 0));
const lineOf = n => { for (let k = 1; k <= view.state.doc.lines; k++) if (view.state.doc.line(k).text.startsWith("Line " + n + " ")) return k; return 0; };
const topOf = k => view.lineBlockAt(view.state.doc.line(k).from).top / scale();

async function open(text) {
	host?.remove();
	host = document.body.appendChild(document.createElement("div")); host.className = "markdown-source-view mod-cm6";
	host.style.cssText = "position:absolute;left:20px;top:20px;width:640px;height:480px;overflow:hidden";
	view = new EditorView({ parent: host, state: EditorState.create({ doc: text, extensions: [EditorView.lineWrapping, history(),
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
	for (let y = 0; y < topOf(view.state.doc.lines) + 600; y += 350) { s.scrollTop = y; await settle(4); }
	s.scrollTop = 0; await settle();
}
async function under() {
	const s = view.scrollDOM;
	for (let i = 0; i < 12; i++) {
		const by = view.documentTop + view.contentHeight * view.scaleY - (s.getBoundingClientRect().top - 40);
		if (Math.abs(by) < 2) break;
		s.scrollTop += by; await settle(6);
	}
	await settle(20);
}
let points = null;
function stand(of, shown) {
	const doc = view.state.doc, out = { letters: 0, bent: 0, untied: 0, wrong: 0, first: 0, by: {}, torn: 0 }, parts = {}, written = inFile(serializePage({ ...emptyPage(ID), strokes: [...of] }));
	out.bent = points ? letters(written).filter(s => JSON.stringify(JSON.parse(serializePage({ ...emptyPage(ID), strokes: [s] })).strokes[0].points) !== points.get(s.id)).length : 0;
	for (const s of letters(of)) {
		out.letters++;
		const n = s.id.split(".")[0], a = s.lineAnchor;
		if (!a) out.untied++;
		else if (!(a.line <= doc.lines && doc.line(a.line).text.startsWith("Line " + n + " "))) {
			out.wrong++;
			if (s.id.split(".")[1] === "0" && a.line === lineOf(n) - 1) out.first++;
		}
		if (!shown) continue;
		const by = Math.round(shown(s)) + 0;
		out.by[by] = (out.by[by] ?? 0) + 1; (parts[n] ??= new Set()).add(by);
	}
	out.torn = Object.values(parts).filter(p => p.size > 1).length;
	return out;
}
const dy = s => O().lineAnchorDy(s), inFile = file => parsePage(file, ID).data.strokes, memory = () => stand(inFile(serializePage({ ...emptyPage(ID), surface: "inline", strokes: [...strokes()] })));
const now = () => ({ zoom: r1(O().pinchScaleNow * 100), text: Math.round(view.contentHeight / scale()), drawn: view.viewport.from === 0 ? 1 : view.state.doc.lineAt(view.viewport.from).number });
window.torn = {
	first: async () => {
		canvasIs(true);
		await open(TEXT); await through(); await through();
		const stroke = (id, x, y) => { const points = Array.from({ length: 5 }, (_, i) => ({ x: x + i * 2, y: y + (i % 2) * 6, pressure: .5, t: i * 8 })); return { id, tool: "pen", color: "#1a1a1a", width: 2, createdAt: 1, points, bbox: computeBBox(points, 2) }; };
		const ink = Array.from({ length: COUNT }, (_, i) => { const k = lineOf(i + 1), b = view.lineBlockAt(view.state.doc.line(k).from), rows = Math.round(b.height / 24); return Array.from({ length: rows }, (_, r) => [0, 1, 2].map(l => stroke((i + 1) + "." + r + "." + l, 300 + l * 20, b.top + r * 24 + 5 + l * 3))).flat(); }).flat();
		return { text: TEXT, rows: [...new Set(ink.map(s => s.id.split(".")[1]))].length, file: serializePage({ ...emptyPage(ID), surface: "inline", fontRefPx: 16, strokes: [stroke("room", 3000, 6), stroke("deep", 300, topOf(view.state.doc.lines) + 4000), ...ink] }) };
	},
	opened: async (text, file, canvas = true) => {
		canvasIs(canvas);
		files.set(ID, file);
		points ??= new Map(letters(JSON.parse(file).strokes).map(s => [s.id, JSON.stringify(s.points)]));
		await open(text);
		if (O().pinchScaleNow !== 1) { O().resetNoteZoom(); await settle(40); }
		await through(); await tied(); await settle(4);
		return stand(strokes(), dy);
	},
	noteAgain: async () => { const text = view.state.doc.toString(); view.destroy(); await settle(6); await open(text); if (O().pinchScaleNow !== 1) { O().resetNoteZoom(); await settle(40); } await through(); await tied(); return stand(strokes(), dy); },
	file: () => ({ text: view.state.doc.toString(), file: files.get(ID) }),
	save: async () => { await written(() => Ink.inlineInk.save(PATH)); await settle(4); return stand(inFile(files.get(ID))); },
	under: async zooms => { const out = []; await under(); out.push(now()); for (const k of zooms) { if (!O().zoomNoteBy(k / O().pinchScaleNow)) return "no zoom here"; await settle(60); await under(); out.push(now()); } return out; },
	change: async what => {
		const doc = view.state.doc, paths = JSON.stringify(O().lineAnchors.changePaths);
		if (what === "typed") view.dispatch({ changes: { from: doc.line(7).to, insert: "\\na typed line" }, selection: { anchor: doc.line(7).to + 13 }, userEvent: "input.type", scrollIntoView: true });
		else if (what === "undo") undo(view);
		else view.dispatch({ changes: { from: doc.line(what === "outside" ? 9 : 8).from, insert: "a line from outside\\n" } });
		const at = memory();
		await settle(20);
		return { paths: [paths, JSON.stringify(O().lineAnchors.changePaths)], memory: at, later: memory(), now: now() };
	},
	back: async () => { if (O().pinchScaleNow !== 1) { O().resetNoteZoom(); await settle(40); } await through(); await settle(20); return stand(strokes(), dy); },
	pen: async () => {
		setTipMode("nib");
		const r = view.scrollDOM.getBoundingClientRect(), x = r.left + 320, y = r.top + 200, before = strokes().length;
		const send = (type, px, buttons) => (document.elementFromPoint(px, y) ?? view.contentDOM).dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: "pen", pointerId: 901, isPrimary: true, clientX: px, clientY: y, buttons, pressure: buttons ? .5 : 0 }));
		send("pointermove", x, 0); await frame(); send("pointerdown", x, 1);
		for (let i = 1; i <= 8; i++) { send("pointermove", x + 6 * i, 1); await frame(); }
		await written(() => send("pointerup", x + 48, 0)); await settle(20);
		return { added: strokes().length - before, file: stand(inFile(files.get(ID))) };
	},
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
	script = (await build({ stdin: { contents: PAGE, resolveDir: here("."), sourcefile: "lineAnchorTornInkPage.js", loader: "js" }, bundle: true, write: false, format: "iife", platform: "browser", logLevel: "error",
		alias: { obsidian: here("./iphoneObsidianStub.ts") }, plugins: [asObsidian] })).outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
}, 180_000);
afterAll(async () => { await browser?.close(); });

type Ask = (m: string, ...a: unknown[]) => Promise<any>;
interface Page0 { text: string; file: string }
let first: Page0 | null = null;
async function note(name: string, canvas: boolean, body: (ask: Ask, again: (of?: Page0) => Promise<any>, start: Page0) => Promise<void>): Promise<void> {
	const errors: string[] = [];
	let page: Page | null = null;
	const ask: Ask = async (m, ...a) => {
		const r = await page!.evaluate(([m, a]) => (window as any).torn[m as string](...(a as unknown[])), [m, a] as const);
		if (m !== "first" && m !== "file") console.log(`TORN ${name}: ${m} ${JSON.stringify(r)}`);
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
	const again = async (of?: Page0): Promise<any> => {
		const { text, file } = of ?? await ask("file");
		await fresh();
		return ask("opened", text, file, canvas);
	};
	try {
		await fresh();
		first ??= await ask("first");
		expect(await again(first!), "premise: every letter on its own line, at its place").toMatchObject({ untied: 0, wrong: 0, torn: 0, by: { 0: expect.any(Number) } });
		expect(await ask("save"), "premise: the file holds every tie").toMatchObject({ untied: 0, wrong: 0 });
		await body(ask, again, await ask("file"));
		expect(errors).toEqual([]);
	} finally {
		await (page as Page | null)?.close();
	}
}

const WALKS = [
	["zoomed in, Infinite canvas on", true, [1.33, 3.81]],
	["at 100 percent, an ordinary note", false, []],
	["zoomed in, an ordinary note", false, [3.81]],
] as [string, boolean, number[]][];
const whole = (r: any) => ({ bent: r.bent, wrong: r.wrong, untied: r.untied, torn: r.torn, ...(r.by ? { by: Object.keys(r.by) } : {}) });
const WHOLE = { bent: 0, wrong: 0, untied: 0, torn: 0 }, STANDS = { ...WHOLE, by: ["0"] };

describe.each(WALKS)("the text above the pane, %s", (walk, canvas, zooms) => {
	it.each(["typed", "outside"])("a line %s: every letter keeps its words, in memory, read again, in the file and opened again, and so it does taken back", async (what) => {
		await note(`${walk}, ${what}`, canvas, async (ask, again) => {
			const at = await ask("under", zooms);
			if (at === "no zoom here") return;
			const came = await ask("change", what === "outside" && zooms.length === 0 ? "outside, on the empty line" : what);
			expect(came.memory.letters, "premise: there is ink to look at").toBeGreaterThan(200);
			expect.soft(whole({ ...came.memory, by: undefined }), "in memory, right after").toEqual(WHOLE);
			expect.soft(whole(await ask("back")), "at 100 percent, the text read").toEqual(STANDS);
			expect.soft(whole({ ...(await ask("pen")).file, by: undefined }), "in the file after a pen stroke").toEqual(WHOLE);
			const torn = await ask("file");
			if (what === "typed") {
				await ask("change", "undo");
				expect.soft(whole(await ask("back")), "taken back, the text read").toEqual(STANDS);
				await ask("save");
				expect.soft(whole(await again()), "taken back, opened again").toEqual(STANDS);
			}
			expect.soft(whole(await again(torn)), "opened again").toEqual(STANDS);
		});
	}, 170_000);
});

describe("what a person can do who has not drawn since", () => {
	it("the app closed before any pen stroke: the file is as it was, and opened again every letter stands at its place, none torn; the note alone closed and opened is whole", async () => {
		await note("no pen stroke", true, async (ask, again, start) => {
			await ask("under", [1.33, 3.81]);
			await ask("change", "typed");
			const left = await ask("file");
			expect.soft(left.file === start.file, "the file is untouched").toBe(true);
			expect.soft(whole(await ask("noteAgain")), "only the note closed and opened").toEqual(STANDS);
			const anew = await again({ text: left.text, file: start.file });
			expect.soft(whole({ ...anew, wrong: 0 }), "the app closed and opened").toEqual(STANDS);
			expect.soft(anew.first, "tied elsewhere: first rows alone, to the line over their paragraph").toBe(anew.wrong);
			for (const what of ["typed", "outside"]) {
				await ask("change", what);
				expect.soft(whole({ ...(await ask("back")), wrong: 0 }), `a line more above, ${what}`).toEqual(STANDS);
			}
			await ask("save");
			expect.soft(whole({ ...(await again()), wrong: 0 }), "saved and opened again").toEqual(STANDS);
		});
	}, 170_000);

	it("taken back at once, still zoomed in, before any pen stroke", async () => {
		await note("taken back at once", true, async (ask, again) => {
			await ask("under", [1.33, 3.81]);
			await ask("change", "typed");
			const back = await ask("change", "undo");
			expect.soft(whole({ ...back.later, by: undefined }), "in memory").toEqual(WHOLE);
			expect.soft(whole(await ask("back")), "at 100 percent, the text read").toEqual(STANDS);
			await ask("pen");
			expect.soft(whole(await again()), "opened again").toEqual(STANDS);
		});
	}, 170_000);
});

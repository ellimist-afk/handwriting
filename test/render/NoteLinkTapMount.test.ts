import { beforeAll, afterAll, it, expect } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type CDPSession, type Page } from "playwright";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";
import { NOTE_LINK, targetAt } from "../../src/inline/InkAttachments";
import { linePoints, penStroke } from "./cdpPen";
import { OURS, TABLE_CELL_AND_MENU, type Over } from "./tableCellAndMenu";

const PAGE_ID = "note-link-tap-0001", PATH = "Note link tap.md", WIDE = 900;
const MARGIN = "Ink at the left edge. [[Margin Note]]", CALLOUT = "Under the callout. [[Callout Note]]";
const TEXT = "A first line of the note.\n\n" + MARGIN + "\n\nPlain words in between.\n\n" + CALLOUT + "\n\nA last line.";

const PAGE = `
import { EditorState, RangeSetBuilder, StateField } from "@codemirror/state";
import { Decoration, EditorView, WidgetType } from "@codemirror/view";
import { history, undoDepth } from "@codemirror/commands";
import { Platform } from "obsidian";
import { inlineInk, inkOverlayExtension, setScrollExpansionEnabled, setInlineTool, setInlineLassoMode } from "../../src/inline/InkOverlay";
import { instances } from "../../src/inline/InkOverlayRegistry";
import { setAutoAttach } from "../../src/inline/AutoAttach";
import { setPenInk } from "../../src/inline/PenInk";
import { setMouseInk } from "../../src/inline/MouseInk";
import { markPenHardwareSeen } from "../../src/inline/PenToolsMode";
import { installObsidianDom } from "./obsidianDom";
import { editorInfoField } from "./iphoneObsidianStub";
import { parsePage } from "../../src/model/PageData";

Object.assign(Platform, { isMobile: false, isDesktop: true, isIosApp: false, isAndroidApp: false, isDesktopApp: true, isMobileApp: false, isPhone: false, isTablet: false, isWin: true });
installObsidianDom();
markPenHardwareSeen();
const ids = new Map(), sidecars = new Map();
inlineInk.attachHost({ readPageId: p => ids.get(p) ?? null, claimId: async (p, id) => { ids.set(p, id); return { pageId: id }; },
	loadSidecar: async id => (sidecars.has(id) ? parsePage(sidecars.get(id), id) : null), scheduleSidecar: () => {}, scheduleSidecarNow: async () => {}, notify: () => {} });
const frame = () => new Promise(r => requestAnimationFrame(() => r()));
const settle = async (n = 8) => { for (let i = 0; i < n; i++) await frame(); };
const measured = view => new Promise(res => view.requestMeasure({ read: () => null, write: () => res() }));
const quiet = async view => { await settle(8); await measured(view); await settle(8); };
const path = ${JSON.stringify(PATH)};
const opened = [], heard = [];
const app = { commands: { executeCommandById: () => false }, vault: { getConfig: () => undefined },
	workspace: { openLinkText: (...a) => { opened.push(a); return Promise.resolve(); } }, metadataCache: { getFirstLinkpathDest: p => ({ path: p + ".md" }) } };

class Callout extends WidgetType {
	toDOM() {
		const el = document.createElement("div");
		el.className = "test-callout";
		el.style.cssText = "height:80px;background:#335";
		for (const type of ["mousedown", "click"]) el.addEventListener(type, () => heard.push(type));
		return el;
	}
}
const callout = at => StateField.define({
	create: () => { const b = new RangeSetBuilder(); b.add(at, at, Decoration.widget({ widget: new Callout(), block: true, side: -1 })); return b.finish(); },
	update: (v, tr) => v.map(tr.changes), provide: f => EditorView.decorations.from(f),
});

${TABLE_CELL_AND_MENU}
let p = null;
async function openPane(text, at) {
	const pane = document.body.appendChild(document.createElement("div"));
	pane.className = "markdown-source-view mod-cm6 is-readable-line-width";
	pane.style.cssText = "position:absolute;left:20px;top:40px;width:${WIDE}px;height:700px;overflow:hidden";
	const view = new EditorView({ parent: pane, state: EditorState.create({ doc: text, extensions: [history(), EditorView.lineWrapping, callout(at),
		editorInfoField.init(() => ({ app, file: { path }, editor: {} })), inkOverlayExtension(),
		EditorView.theme({ "&": { width: "100%", height: "700px" }, ".cm-scroller": { overflowY: "auto", overflowX: "hidden" } })] }) });
	const sizer = document.createElement("div"); sizer.className = "cm-sizer";
	const container = document.createElement("div"); container.className = "cm-contentContainer";
	view.contentDOM.parentElement.insertBefore(sizer, view.contentDOM); sizer.appendChild(container); container.appendChild(view.contentDOM);
	void view.scrollDOM.clientWidth;
	for (let i = 0; i < 200 && sidecars.size > 0 && inlineInk.strokes(path).length === 0; i++) await settle(2);
	await settle(12); await quiet(view);
	const overlay = [...instances].find(o => o.view === view);
	if (!overlay) throw new Error("no overlay for the pane");
	p = { view, overlay };
}
const toClient = w => {
	const o = p.overlay, s = o.camera.worldToScreen(w.x, w.y);
	o.router.refreshRect();
	return o.router.clientPointForSample({ x: s.x, y: s.y, pressure: 0.5, timestamp: 0, tiltX: 0, tiltY: 0 });
};

window.nlt = {
	async refs(text, at, froms) {
		setPenInk(true); setScrollExpansionEnabled(false); setInlineTool("pen"); setMouseInk(false);
		await openPane(text, at);
		const refs = [];
		for (const f of froms) refs.push(await new Promise(res => p.view.requestMeasure({ read: () => p.overlay.followRefAt(f), write: res })));
		const sig = p.overlay.lineAnchors.sig;
		return { refs, sig: { width: sig.width, fontPx: sig.fontPx } };
	},
	async open(sidecar, text, at, auto) {
		setPenInk(true); setScrollExpansionEnabled(false); setInlineTool("pen"); setMouseInk(false); setAutoAttach(!!auto);
		sidecars.set(${JSON.stringify(PAGE_ID)}, sidecar); ids.set(path, ${JSON.stringify(PAGE_ID)});
		await openPane(text, at);
		p.view.focus();
		await quiet(p.view);
		return this.read();
	},
	icon(prefix) {
		const o = p.overlay, ms = o.noteStrokes(path).filter(s => s.id.startsWith(prefix)), k = 9 / (o.camera.snapshot.zoom * o.cssScale);
		const x = Math.min(...ms.map(s => s.bbox.x)), y = Math.min(...ms.map(s => s.bbox.y)), c = toClient({ x: x - k, y: y - k });
		const under = document.elementFromPoint(c.x, c.y), cv = o.committedCanvas, cr = cv.getBoundingClientRect(), f = cv.width / cr.width;
		const img = cv.getContext("2d").getImageData(Math.round((c.x - 6 - cr.left) * f), Math.round((c.y - 6 - cr.top) * f), Math.round(12 * f), Math.round(12 * f)).data;
		let pixels = 0;
		for (let i = 3; i < img.length; i += 4) if (img[i] > 40) pixels++;
		return { x: c.x, y: c.y, inText: p.view.contentDOM.contains(under), inPane: p.view.scrollDOM.contains(under), onCallout: under.className === "test-callout", painted: pixels > 0 };
	},
	async lasso(mouse) { setInlineLassoMode(true); setMouseInk(!!mouse); await quiet(p.view); },
	tableUnder() { tableCell(document.querySelector(".test-callout")); openMenu(); },
	over() { return { ...over, keys: document.activeElement === p.view.contentDOM ? "the note" : document.activeElement.className }; },
	at(pos) { const r = p.view.coordsAtPos(pos); return { x: r.left + 1, y: (r.top + r.bottom) / 2 }; },
	callout() { const r = document.querySelector(".test-callout").getBoundingClientRect(); return { x: r.right - 40, y: r.top + 60 }; },
	idle() { const r = p.overlay.router; return r.activePenId == null && r.touchPos.size === 0 && !r.anyGateBlocksNewTouch(performance.now()); },
	async read() {
		await quiet(p.view);
		const sel = p.view.state.selection.main;
		return { opened: opened.slice(), heard: heard.slice(), text: p.view.state.doc.toString(), undo: undoDepth(p.view.state), caret: [sel.anchor, sel.head],
			strokes: inlineInk.strokes(path).length, saved: JSON.stringify([inlineInk.strokes(path).filter(s => /^(m|c)-/.test(s.id)), inlineInk.attachments(path)]), selected: [...p.overlay.selection.strokeIds] };
	},
};
`;

type Pt = { x: number; y: number };
type Icon = Pt & { inText: boolean; inPane: boolean; onCallout: boolean; painted: boolean };
type Read = { opened: unknown[][]; heard: string[]; text: string; undo: number; caret: number[]; strokes: number; saved: string; selected: string[] };

let browser: Browser, script: string, prep: { refs: Pt[]; sig: { width: number; fontPx: number } };
const call = <T>(page: Page, method: string, ...args: unknown[]): Promise<T> => page.evaluate(([m, a]) => (window as any).nlt[m](...a), [method, args] as const) as Promise<T>;

async function newPage(): Promise<{ page: Page; cdp: CDPSession; errors: string[]; close: () => Promise<void> }> {
	const context = await browser.newContext({ viewport: { width: 1200, height: 800 }, deviceScaleFactor: 2, hasTouch: true });
	const page = await context.newPage(), errors: string[] = [];
	page.on("pageerror", (e) => errors.push(String(e.message).slice(0, 200)));
	await page.setContent(`<!doctype html><body class="theme-dark" style="margin:0; --font-text-size:19px; --background-modifier-border:#777777"></body>`);
	await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS });
	await page.addScriptTag({ content: script });
	return { page, cdp: await context.newCDPSession(page), errors, close: () => context.close() };
}

beforeAll(async () => {
	const b = await build({ stdin: { contents: PAGE, resolveDir: fileURLToPath(new URL(".", import.meta.url)), loader: "ts", sourcefile: "noteLinkTapPage.ts" },
		bundle: true, write: false, format: "iife", platform: "browser", alias: { obsidian: fileURLToPath(new URL("./attachOrionObsidian.ts", import.meta.url)) } });
	script = b.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
	const { page, close } = await newPage();
	try { prep = await call(page, "refs", TEXT, TEXT.indexOf(CALLOUT), [TEXT.indexOf(MARGIN), TEXT.indexOf(CALLOUT)]); } finally { await close(); }
}, 180_000);
afterAll(async () => { await browser?.close(); });

const strokesAt = (prefix: string, at: Pt) => Array.from({ length: 4 }, (_, k) => {
	const pts: number[] = [];
	for (let i = 0; i <= 8; i++) pts.push(at.x + 22 * k + 2 * i, at.y + Math.sin(i) * 3, 0.5, i * 8);
	return { id: `${prefix}-${k}`, tool: "pen", color: "#ffffff", width: 3, createdAt: 1, pts };
});

function sidecar(): string {
	const groups = [
		{ id: "g-margin", line: MARGIN, ref: prep.refs[0]!, strokes: strokesAt("m", { x: prep.refs[0]!.x + 2, y: prep.refs[0]!.y + 12 }) },
		{ id: "g-callout", line: CALLOUT, ref: prep.refs[1]!, strokes: strokesAt("c", { x: prep.refs[1]!.x + 60, y: prep.refs[1]!.y - 30 }) },
	];
	const attachments = groups.map((g) => {
		const from = TEXT.indexOf(g.line), first = g.strokes[0]!;
		return { v: 1, id: g.id, strokeIds: g.strokes.map((s) => s.id), target: targetAt(TEXT, from, from + g.line.length, "paragraph"), ref: g.ref,
			layout: { width: prep.sig.width, font: prep.sig.fontPx }, probe: { id: first.id, x: first.pts[0]!, y: first.pts[1]! }, [NOTE_LINK]: 1 };
	});
	return JSON.stringify({ schemaVersion: 1, pageId: PAGE_ID, surface: "inline", strokes: groups.flatMap((g) => g.strokes), textBoxes: [], images: [], attachments });
}

async function onNote(auto: boolean, run: (page: Page, cdp: CDPSession) => Promise<void>): Promise<{ before: Read; after: Read }> {
	const { page, cdp, errors, close } = await newPage();
	try {
		const before = await call<Read>(page, "open", sidecar(), TEXT, TEXT.indexOf(CALLOUT), auto);
		expect([before.strokes, before.opened, before.selected], "premise: eight strokes, nothing opened, nothing selected").toEqual([8, [], []]);
		await run(page, cdp);
		const after = await call<Read>(page, "read");
		expect(errors, "page errors").toEqual([]);
		return { before, after };
	} finally { await close(); }
}

async function iconOf(page: Page, prefix: "m" | "c", shown = true): Promise<Icon> {
	const icon = await call<Icon>(page, "icon", prefix);
	expect([icon.painted, icon.inPane, icon.inText, icon.onCallout], `[the icon is painted, stands in the pane, in the text, over the callout] ${JSON.stringify(icon)}`)
		.toEqual([shown, true, prefix === "c", prefix === "c"]);
	return icon;
}

const untouched = (r: { before: Read; after: Read }) => {
	expect({ ...r.after, opened: [] }, "the note, its caret, its undo, its ink and its selection are as they were, and the callout heard nothing").toEqual(r.before);
};

it("a mouse click on the icon in the margin opens the note", async () => {
	const r = await onNote(false, async (page) => {
		const icon = await iconOf(page, "m");
		await page.mouse.click(icon.x, icon.y);
	});
	expect(r.after.opened).toEqual([["Margin Note", PATH, false]]);
	untouched(r);
}, 120_000);

it("a mouse click on the icon over a callout opens the note, and the callout does not hear it", async () => {
	const r = await onNote(false, async (page) => {
		const icon = await iconOf(page, "c");
		await page.mouse.click(icon.x, icon.y);
	});
	expect(r.after.opened).toEqual([["Callout Note", PATH, false]]);
	untouched(r);
}, 120_000);

it("the icon over a table cell: the cell hears no press, an open menu closes, and the next click in the text is the text's", async () => {
	const word = TEXT.indexOf("Plain") + 6;
	const r = await onNote(false, async (page) => {
		const icon = await iconOf(page, "c"), a = await call<Pt>(page, "at", word);
		await call(page, "tableUnder");
		await page.mouse.click(icon.x, icon.y);
		await page.waitForTimeout(60);
		expect([await call<Over>(page, "over"), (await call<Read>(page, "read")).opened], "[the cell and the menu, opened]").toEqual([{ ...OURS, keys: "the note" }, [["Callout Note", PATH, false]]]);
		await page.mouse.click(a.x, a.y);
		expect(await call<Over>(page, "over"), "after the next click in the text").toEqual({ ...OURS, keys: "the note" });
	});
	expect([r.after.caret, r.after.heard, r.after.opened.length], "[caret, the cell heard, opened]").toEqual([[word, word], [], 1]);
}, 120_000);

it("with automatic attach on the icon is hidden and a click there opens nothing; the lasso on, it shows and a finger tap opens the note", async () => {
	const r = await onNote(true, async (page, cdp) => {
		const hidden = await iconOf(page, "m", false);
		await page.mouse.click(hidden.x, hidden.y);
		expect((await call<Read>(page, "read")).opened, "hidden, it opens nothing").toEqual([]);
		await call(page, "lasso");
		const icon = await iconOf(page, "m");
		await page.waitForFunction(() => (window as any).nlt.idle(), undefined, { timeout: 8000 });
		await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: icon.x, y: icon.y, id: 1, radiusX: 4, radiusY: 4, force: 0.5 }] } as never);
		await page.waitForTimeout(60);
		await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] } as never);
		await page.waitForTimeout(700);
	});
	expect(r.after.opened).toEqual([["Margin Note", PATH, false]]);
	expect([r.after.text, r.after.undo, r.after.saved, r.after.selected], "nothing written, nothing selected").toEqual([r.before.text, r.before.undo, r.before.saved, []]);
}, 120_000);

it("with the lasso on and a mouse that draws, a click on the icon opens the note and a Ctrl click opens it in a new tab", async () => {
	const r = await onNote(false, async (page) => {
		await call(page, "lasso", true);
		const icon = await iconOf(page, "m");
		await page.mouse.click(icon.x, icon.y);
		await page.keyboard.down("Control");
		await page.mouse.click(icon.x, icon.y);
		await page.keyboard.up("Control");
	});
	expect(r.after.opened).toEqual([["Margin Note", PATH, false], ["Margin Note", PATH, "tab"]]);
	untouched(r);
}, 120_000);

it("a middle click and a Ctrl click open it in a new tab", async () => {
	const r = await onNote(false, async (page) => {
		const icon = await iconOf(page, "m");
		await page.mouse.click(icon.x, icon.y, { button: "middle" });
		await page.keyboard.down("Control");
		await page.mouse.click(icon.x, icon.y);
		await page.keyboard.up("Control");
	});
	expect(r.after.opened).toEqual([["Margin Note", PATH, "tab"], ["Margin Note", PATH, "tab"]]);
	untouched(r);
}, 120_000);

it.each(["on the text", "outside the pane"])("a press on the icon lifted %s opens nothing, and the next click sets the caret", async (where) => {
	const word = TEXT.indexOf("Plain") + 6;
	const r = await onNote(false, async (page) => {
		const icon = await iconOf(page, "m"), a = await call<Pt>(page, "at", word);
		await page.mouse.move(icon.x, icon.y);
		await page.mouse.down();
		await page.mouse.move(where === "on the text" ? a.x : 1150, where === "on the text" ? a.y : 400, { steps: 5 });
		await page.mouse.up();
		const lifted = await call<Read>(page, "read");
		expect([lifted.opened, lifted.caret], "[opened, caret] after the lift").toEqual([[], [0, 0]]);
		await page.waitForTimeout(600);
		await page.mouse.click(a.x, a.y);
	});
	expect([r.after.opened, r.after.caret], "[opened, caret]").toEqual([[], [word, word]]);
	untouched({ before: r.before, after: { ...r.after, caret: r.before.caret } });
}, 120_000);

it("a finger tap on either icon opens its note once", async () => {
	const r = await onNote(false, async (page, cdp) => {
		for (const prefix of ["m", "c"] as const) {
			const icon = await iconOf(page, prefix);
			await page.waitForFunction(() => (window as any).nlt.idle(), undefined, { timeout: 8000 });
			await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: icon.x, y: icon.y, id: 1, radiusX: 4, radiusY: 4, force: 0.5 }] } as never);
			await page.waitForTimeout(60);
			await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] } as never);
			await page.waitForTimeout(700);
		}
	});
	expect(r.after.opened).toEqual([["Margin Note", PATH, false], ["Callout Note", PATH, false]]);
	untouched(r);
}, 120_000);

it("a pen stroke that starts on the icon and goes across it is ink, and opens nothing", async () => {
	const r = await onNote(false, async (page, cdp) => {
		const icon = await iconOf(page, "m");
		await penStroke(cdp, linePoints({ x: icon.x, y: icon.y }, { x: icon.x - 40, y: icon.y + 30 }, 12));
	});
	expect([r.after.strokes, r.after.opened], "[strokes, opened]").toEqual([9, []]);
	expect(r.after.saved, "the linked ink is as it was").toBe(r.before.saved);
}, 120_000);

it("CONTROL: beside the icons all is as before: a click sets the caret, a drag selects words, the callout hears its own click", async () => {
	const word = TEXT.indexOf("Plain") + 6;
	const r = await onNote(false, async (page) => {
		const a = await call<Pt>(page, "at", word), b = await call<Pt>(page, "at", word + 5), c = await call<Pt>(page, "callout");
		await page.mouse.click(c.x, c.y);
		await page.mouse.click(a.x, a.y);
		expect((await call<Read>(page, "read")).caret, "the click set the caret").toEqual([word, word]);
		await page.waitForTimeout(600);
		await page.mouse.move(a.x, a.y);
		await page.mouse.down();
		await page.mouse.move(b.x, b.y, { steps: 5 });
		await page.mouse.up();
	});
	expect([r.after.caret, r.after.heard, r.after.opened], "[selected words, the callout's events, opened]").toEqual([[word, word + 5], ["mousedown", "click"], []]);
}, 120_000);

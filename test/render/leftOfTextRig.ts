import { expect } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type CDPSession, type Page } from "playwright";
import css from "../../styles.css?raw";
import { penMove, penPress, penRelease } from "./cdpPen";
import { decodePng } from "./pngInk";
import { BEHIND_PAGE } from "./noteImageBehindRig";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";

export const PIC = "a1a1a1a1-0000-4000-8000-00000000000a", INK = "ink-1", TALL = "ink-tall", FAR = "ink-far";
export const PANE = { left: 160, top: 40, height: 640 };
const TEXT = Array.from({ length: 90 }, (_, i) => `Line ${i + 1} of the note, some plain words to stand beside.`).join("\n");

export type Pt = { x: number; y: number };
export type Box = { x: number; y: number; width: number; height: number };
export interface Seen {
	zero: number; pane: number; paneRight: number; page: number | null; edge: number; px: number; k: number;
	scroll: { left: number; top: number; width: number; client: number };
	images: Record<string, Box>; strokes: Record<string, Box>; picked: string[]; ties: number; undo: number;
}
export interface Mount { canvas: boolean; zoomOn: boolean; paneW: number; penOnly?: boolean; pad?: number; numbers?: boolean; far?: boolean; saved?: string; vault?: VaultFile[] }
export type VaultFile = [string, string | number[]];

const PAGE_MORE = String.raw`
import { redo as historyRedo, undoDepth } from "@codemirror/commands";
import { lineNumbers } from "@codemirror/view";
import { setMouseInk } from "../../src/inline/MouseInk";
import { setPenOnly } from "../../src/inline/PenOnlyTouch";
import { markPenHardwareSeen } from "../../src/inline/PenToolsMode";
import { setRegularNoteZoomEnabled } from "../../src/inline/InkOverlay";
import { computeBBox } from "../../src/ink/Stroke";
import { attachButtonPoint, handlePoints } from "../../src/inline/LassoTransform";
const PAGE_ID = "5c1d2a47-0b6e-4f39-9a83-2e7f6c1b9d04";
function lineStroke(id, color, from, to) {
	const points = Array.from({ length: 24 }, (_, i) => ({ x: from.x + (to.x - from.x) * i / 23, y: from.y + (to.y - from.y) * i / 23, pressure: 0.5, t: i * 8 }));
	return { id, tool: "pen", color, width: 4, points, bbox: computeBBox(points, 8), createdAt: 0 };
}
const boxOf = (b) => ({ x: b.x, y: b.y, width: b.width, height: b.height });
Object.assign(window.B, {
	async leftMount(o, text) {
		setPenInk(true); setScrollExpansionEnabled(o.canvas); setRegularNoteZoomEnabled(o.zoomOn); setInlineTool("pen"); setMouseInk(false);
		setInlineLassoMode(false); setAutoAttach(false); setShapeSnap(false); setPenOnly(!!o.penOnly); markPenHardwareSeen();
		const path = noteFile.path, editor = {};
		ids.set(path, PAGE_ID);
		for (const [p, v] of o.vault ?? []) {
			files.set(p, typeof v === "string" ? v : new Uint8Array(v).buffer);
			for (let d = p.lastIndexOf("/"); d > 0; d = p.lastIndexOf("/", d - 1)) dirs.add(p.slice(0, d));
		}
		if (o.saved) sidecars.set(PAGE_ID, o.saved);
		else {
			const page = emptyPage(PAGE_ID);
			page.surface = "inline";
			if (o.far) page.strokes.push(lineStroke("ink-far", "#0000ff", { x: 1500, y: 60 }, { x: 1600, y: 90 }));
			sidecars.set(PAGE_ID, serializePage(page));
		}
		const pane = document.body.appendChild(document.createElement("div"));
		pane.className = "markdown-source-view mod-cm6 is-live-preview is-readable-line-width";
		pane.style.cssText = "position:absolute;left:160px;top:40px;width:" + o.paneW + "px;height:640px;overflow:hidden;background:#fff;color:#777";
		const view = new EditorView({ parent: pane, state: EditorState.create({ doc: text, extensions: [history(), EditorView.lineWrapping, o.numbers ? lineNumbers() : [],
			editorInfoField.init(() => ({ app, file: noteFile, editor })), inkOverlayExtension(),
			EditorView.theme({ "&": { width: "100%", height: "640px" }, ".cm-scroller": { overflowY: "auto", ...(o.pad ? { paddingLeft: o.pad + "px", paddingRight: o.pad + "px" } : {}) } })] }) });
		const sizer = document.createElement("div"); sizer.className = "cm-sizer";
		const container = document.createElement("div"); container.className = "cm-contentContainer";
		view.contentDOM.parentElement.insertBefore(sizer, view.contentDOM); sizer.appendChild(container); container.appendChild(view.contentDOM);
		await settle(12);
		const overlay = overlayForPath(path);
		if (!overlay) throw new Error("no overlay for " + path);
		for (let i = 0; i < 90 && !(inlineInk.isLoaded(path) && overlay.lineAnchors?.sig); i++) await frame();
		await settle(6);
		rig = { pane, view, overlay, path, pageId: PAGE_ID, editor };
		return this.seen();
	},
	async zoomTo(k) {
		const o = rig.overlay;
		if (Math.abs(o.pinchScaleNow - k) > 1e-6 && !o.zoomNoteBy(k / o.pinchScaleNow)) throw new Error("zoom refused " + k);
		await this.still();
		return this.seen();
	},
	async still() {
		await settle(30);
		await new Promise(r => setTimeout(r, 350));
		await settle(10);
	},
	async putInk(id, color, from, to) {
		const s = lineStroke(id, color, toWorld(from), toWorld(to));
		inlineInk.applyAdd(rig.path, [s]);
		inlineInk.save(rig.path);
		rig.overlay.updateExtent(true); rig.overlay.scheduleRepaint(); rig.overlay.repaintPath(rig.path);
		await settle(6);
	},
	async putPicture(id, color, at, w, h) {
		const a = toWorld(at), b = toWorld({ x: at.x + w, y: at.y + h });
		await this.picture({ id, color, x: a.x, y: a.y, w: b.x - a.x, h: b.y - a.y });
	},
	seen() {
		const { overlay, view, path } = rig, s = view.scrollDOM, r = s.getBoundingClientRect(), k = overlay.cssScale;
		const paper = s.querySelector(".handwriting-regular-page"), sel = this.selection();
		const zero = toScreen({ x: 0, y: 0 }).x, px = toScreen({ x: 1, y: 0 }).x - zero, pane = r.left + s.clientLeft * k;
		return { zero, pane, paneRight: pane + s.clientWidth * k, page: paper ? paper.getBoundingClientRect().left : null, edge: (pane - zero) / px, px, k: overlay.pinchScaleNow,
			scroll: { left: s.scrollLeft, top: s.scrollTop, width: s.scrollWidth, client: s.clientWidth },
			images: Object.fromEntries(inlineInk.images(path).map(i => [i.id, boxOf(i)])), strokes: Object.fromEntries(inlineInk.strokes(path).map(i => [i.id, boxOf(i.bbox)])),
			picked: [...sel.images, ...sel.strokes], ties: inlineInk.attachments(path).length, undo: undoDepth(view.state) };
	},
	vault() { return [...files].map(([p, v]) => [p, typeof v === "string" ? v : Array.from(new Uint8Array(v))]); },
	async redo() { const done = historyRedo(rig.view); await settle(8); return done; },
	mouseInk(on) { setMouseInk(on); },
	holds() {
		const o = rig.overlay, b = o.selectionBounds();
		if (!b) return null;
		const zoom = o.camera.snapshot.zoom, h = handlePoints(b, zoom, o.cssScale);
		return { box: b, middle: toScreen({ x: b.x + b.width / 2, y: b.y + b.height / 2 }), far: toScreen({ x: b.x + b.width, y: b.y }), foot: toScreen(h.sw), knob: toScreen(h.rotate),
			attach: o.attachButtonShownHere() ? toScreen(attachButtonPoint(b, zoom, o.cssScale)) : null };
	},
	async paneWidth(w) { rig.pane.style.width = w + "px"; await this.still(); return this.seen(); },
	fit() { return rig.overlay.fitHandwriting(); },
	copyPaste() { const n = rig.overlay.copySelectedInk(); return [n, rig.overlay.pasteInkHere()]; },
	inkBox(id) { const s = inlineInk.strokes(rig.path).find(i => i.id === id), at = s && (rig.overlay.lineAnchors.shownOne(s)?.bbox ?? s.bbox); return at ? { from: toScreen({ x: at.x, y: at.y }), to: toScreen({ x: at.x + at.width, y: at.y + at.height }) } : null; },
	row(y) {
		const v = rig.view, line = v.state.doc.lineAt(v.posAtCoords({ x: toScreen({ x: 4, y: 0 }).x, y }, false)), a = v.coordsAtPos(line.from), z = v.coordsAtPos(line.to);
		return { from: line.from, middle: (a.top + a.bottom) / 2, end: z.left };
	},
	async tieFrom(by) {
		inlineInk.setAttachments(rig.path, inlineInk.attachments(rig.path).map(t => ({ ...t, raw: { ...t.raw, ref: { ...t.raw.ref, x: t.raw.ref.x + by } } })), false);
		await settle(10);
	},
	async edit(from, cut, insert) { rig.view.dispatch({ changes: { from, to: from + cut, insert }, userEvent: "input.type" }); await settle(10); },
	idle() { const r = rig.overlay.router; return r.activePenId == null && r.touchPos.size === 0 && !r.anyGateBlocksNewTouch(performance.now()); },
});
`;

let browser: Browser, script = "";
export async function openBrowser(): Promise<void> {
	const b = await build({ stdin: { contents: BEHIND_PAGE + PAGE_MORE, resolveDir: fileURLToPath(new URL(".", import.meta.url)), loader: "ts", sourcefile: "leftOfTextPage.ts" },
		bundle: true, write: false, format: "iife", platform: "browser", alias: { obsidian: fileURLToPath(new URL("./iphoneObsidianStub.ts", import.meta.url)) } });
	script = b.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
}
export async function closeBrowser(): Promise<void> { await browser?.close(); }

export type Hand = "mouse" | "pen" | "finger";
export interface Holds { box: Box; middle: Pt; far: Pt; foot: Pt; knob: Pt; attach: Pt | null }
export interface Note {
	page: Page;
	cdp: CDPSession;
	call<T>(method: string, ...args: unknown[]): Promise<T>;
	seen(): Promise<Seen>;
	drag(hand: Hand, points: Pt[], held?: () => Promise<void>): Promise<void>;
	left(is: (r: number, g: number, b: number) => boolean, from?: number): Promise<number | null>;
}

export const RED = (r: number, g: number, b: number): boolean => r - g > 40 && r - b > 40;
export const MAGENTA = (r: number, g: number, b: number): boolean => r - g > 40 && b - g > 40 && Math.abs(r - b) < 30;
export const GREEN = (r: number, g: number, b: number): boolean => g - r > 40 && g - b > 40;

export const line = (a: Pt, b: Pt, n = 8): Pt[] => Array.from({ length: n + 1 }, (_, i) => ({ x: a.x + ((b.x - a.x) * i) / n, y: a.y + ((b.y - a.y) * i) / n }));

export async function onNote(o: Mount, run: (note: Note, first: Seen) => Promise<void>, scale = 1): Promise<void> {
	const context = await browser.newContext({ viewport: { width: 1500, height: 800 }, hasTouch: true, deviceScaleFactor: scale });
	try {
		const page = await context.newPage(), errors: string[] = [];
		page.on("pageerror", (e) => errors.push(String(e.message).slice(0, 200)));
		await page.setContent(`<!doctype html><body class="theme-light" style="margin:0"></body>`);
		await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS });
		await page.addScriptTag({ content: script });
		const cdp = await context.newCDPSession(page);
		const call = <T>(method: string, ...args: unknown[]): Promise<T> => page.evaluate(([m, a]) => (window as any).B[m](...a), [method, args] as const) as Promise<T>;
		const pause = () => page.waitForTimeout(16);
		const touch = (type: string, p: Pt | null) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: p ? [{ x: p.x, y: p.y, id: 1, radiusX: 4, radiusY: 4, force: 0.5 }] : [] } as never);
		const note: Note = {
			page, cdp, call, seen: () => call<Seen>("seen"),
			async drag(hand, points, held) {
				const [a, ...rest] = points, z = points[points.length - 1]!;
				if (hand === "mouse") { await page.mouse.move(a!.x, a!.y); await page.mouse.down(); }
				else if (hand === "pen") await penPress(cdp, a!.x, a!.y);
				else await touch("touchStart", a!);
				if (hand === "mouse") for (const d of [1, 0, 1, 0]) rest.push({ x: z.x, y: z.y + d });
				try {
					for (const p of rest) {
						await pause();
						if (hand === "mouse") await page.mouse.move(p.x, p.y);
						else if (hand === "pen") await penMove(cdp, p.x, p.y);
						else await touch("touchMove", p);
					}
					if (held) { await call("settle", 4); await held(); }
				} finally {
					if (hand === "mouse") await page.mouse.up();
					else if (hand === "pen") await penRelease(cdp, z.x, z.y);
					else await touch("touchEnd", null);
				}
				await call("settle", 10);
			},
			async left(is, from = 0) {
				const at = await call<Seen>("seen"), clip = { x: Math.max(0, Math.floor(at.pane) - 40), y: PANE.top, width: 1240, height: PANE.height };
				const d = decodePng(await page.screenshot({ clip }));
				for (let x = Math.max(0, Math.ceil((from - clip.x) * scale)); x < d.width; x++) for (let y = 0; y < d.height; y++) {
					const i = (y * d.width + x) * d.channels;
					if (is(d.px[i]!, d.px[i + 1]!, d.px[i + 2]!)) return clip.x + x / scale;
				}
				return null;
			},
		};
		await run(note, await call<Seen>("leftMount", o, TEXT));
		expect(errors, "page errors").toEqual([]);
	} finally { await context.close(); }
}

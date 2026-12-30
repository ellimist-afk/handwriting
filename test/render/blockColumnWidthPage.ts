import { EditorState, RangeSetBuilder, StateField, type Text as Doc } from "@codemirror/state";
import { Decoration, EditorView, WidgetType, type DecorationSet } from "@codemirror/view";
import { Platform, editorInfoField, editorLivePreviewField } from "obsidian";
import { blockEmbedExtension, placeDraft, type BlockEmbedHost } from "../../src/blocks/BlockEmbedExtension";
import { blockHitFor } from "../../src/blocks/BlockHits";
import { bindBlockPermission, forgetBlockPage, liveBlockPage, setBlockSaves } from "../../src/blocks/BlockInkSession";
import { measureBlockSize } from "../../src/blocks/BlockInsert";
import { newBlockPage } from "../../src/blocks/BlockMake";
import { computeBBox, type InkStroke } from "../../src/ink/Stroke";
import { contentOriginLeft } from "../../src/inline/ContentOrigin";
import { inkOverlayExtension, inlineInk, overlayForPath, pickStripColor, setInkSizeMult, setInlineTool, setRegularNoteZoomEnabled, setScrollExpansionEnabled } from "../../src/inline/InkOverlay";
import { setPenInk } from "../../src/inline/PenInk";
import { parsePage, serializePage, type PageData } from "../../src/model/PageData";
import { installObsidianDom } from "./obsidianDom";

Object.assign(Platform, { isMobile: false, isDesktop: true, isIosApp: false, isDesktopApp: true, isMobileApp: false, isPhone: false, isWin: true });
installObsidianDom();

const PATH = "notes/block-column.md";
const BLOCK = "11111111-2222-3333-4444-555555555555.block1";
const errors: string[] = [];
window.addEventListener("error", (e) => {
	if (!String(e.message).includes("ResizeObserver loop")) errors.push(String(e.message));
});
const frame = (): Promise<void> => new Promise((r) => requestAnimationFrame(() => r()));
const settle = async (n = 24): Promise<void> => {
	for (let i = 0; i < n; i++) await frame();
};

class Piece extends WidgetType {
	constructor(readonly kind: "table" | "picture") {
		super();
	}
	eq(o: Piece): boolean {
		return o.kind === this.kind;
	}
	toDOM(): HTMLElement {
		const el = document.createElement("div");
		if (this.kind === "table") {
			el.className = "cm-embed-block cm-table-widget markdown-rendered";
			el.innerHTML = "<table><tbody><tr><td>one</td><td>two</td></tr><tr><td>three</td><td>four</td></tr></tbody></table>";
		} else {
			el.className = "internal-embed media-embed image-embed is-loaded";
			const box = el.appendChild(document.createElement("div"));
			box.style.cssText = "width:100%;height:120px;background:#507090";
		}
		return el;
	}
}
const pieces = (doc: Doc): DecorationSet => {
	const b = new RangeSetBuilder<Decoration>();
	for (let n = 1; n <= doc.lines; n++) {
		const line = doc.line(n);
		const kind = line.text === "[table]" ? "table" : line.text === "[picture]" ? "picture" : null;
		if (kind !== null) b.add(line.from, line.to, Decoration.replace({ widget: new Piece(kind), block: true }));
		else if (line.text.startsWith("| ")) b.add(line.from, line.from, Decoration.line({ class: "HyperMD-table-row HyperMD-table-row-2" }));
	}
	return b.finish();
};
const pieceField = StateField.define<DecorationSet>({ create: (s) => pieces(s.doc), update: (v, tr) => (tr.docChanged ? pieces(tr.state.doc) : v), provide: (f) => EditorView.decorations.from(f) });

export interface Mount {
	text: string;
	readable: boolean;
	paneW: number;
	paneH?: number;
	noteClass?: string;
	infinite?: boolean;
	saved?: { bytes: string; from: number };
	noteSaved?: string;
	guide?: string;
}
type Box = { l: number; r: number; t: number; b: number };
export interface Look {
	k: number;
	frame: Box | null;
	dom: Box | null;
	text: Box | null;
	origin: number | null;
	content: Box;
	layout: { left: number; zoom: number; width: number; height: number; cap: number } | null;
	style: { width: string; left: string; maxWidth: string; cls: string } | null;
	box: PageData["blockBox"] | null;
	pane: Box;
	scrollWidth: number;
	clientWidth: number;
	errors: string[];
}

export interface Shot {
	k: number;
	scale: number;
	width: number;
	before: number;
	text: number;
}

let view: EditorView;
let host: HTMLElement;
let paneEl: HTMLElement;
let shown: PageData | null = null;
let last: Mount;
let pointer = 40;
let madeFrom = 0;
let stood: number | null = null;
let binAsked = 0;
const files: { note: string | null; blocks: Record<string, string>; saves: string[] } = { note: null, blocks: {}, saves: [] };
let also: ((id: string, page: PageData) => void) | null = null;
const saveNote = (id: string, page: PageData): void => { files.note = serializePage(page); files.saves.push(id); also?.(id, page); };

const boxOf = (el: Element): Box => {
	const r = el.getBoundingClientRect();
	return { l: r.left, r: r.right, t: r.top, b: r.bottom };
};
const pageNow = (): PageData | null => liveBlockPage(BLOCK) ?? shown;

function look(): Look {
	const overlay = overlayForPath(PATH)!;
	const hit = blockHitFor(view, BLOCK);
	const layout = hit?.layout() ?? null;
	const dom = hit ? boxOf(hit.wrap) : null;
	const scale = hit && hit.wrap.clientWidth > 0 ? hit.wrap.getBoundingClientRect().width / hit.wrap.clientWidth : 1;
	const line = Array.from(view.contentDOM.querySelectorAll(":scope > .cm-line:not(.HyperMD-table-row)")).find((l) => l.getBoundingClientRect().width > 0) ?? null;
	const s = view.scrollDOM;
	return {
		k: overlay.pinchScaleNow,
		dom,
		frame: dom && layout ? { l: dom.l, r: dom.l + layout.cssWidth * scale, t: dom.t, b: dom.t + layout.cssHeight * scale } : null,
		text: line ? boxOf(line) : null,
		origin: contentOriginLeft(view.contentDOM),
		content: boxOf(view.contentDOM),
		layout: layout ? { left: layout.left, zoom: layout.cam.zoom, width: layout.cssWidth, height: layout.cssHeight, cap: layout.cap } : null,
		style: hit ? { width: hit.wrap.style.width, left: hit.wrap.style.left, maxWidth: hit.wrap.style.maxWidth, cls: hit.wrap.className } : null,
		box: pageNow()?.blockBox ?? null,
		pane: boxOf(s),
		scrollWidth: s.scrollWidth,
		clientWidth: s.clientWidth,
		errors: errors.slice(),
	};
}

async function mount(o: Mount): Promise<Look> {
	last = o;
	setPenInk(true);
	setInlineTool("pen");
	setScrollExpansionEnabled(o.infinite === true);
	setRegularNoteZoomEnabled(true);
	pickStripColor("Red", "#ff0000");
	setInkSizeMult("pen", 2);
	bindBlockPermission(() => true);
	setBlockSaves({ schedule: (id, page) => { files.blocks[id] = serializePage(page); files.saves.push(id); also?.(id, page); } });
	const noteSaved = o.noteSaved ? parsePage(o.noteSaved, "block-column") : null;
	inlineInk.attachHost({ readPageId: () => "block-column", claimId: async () => ({ pageId: "block-column" }), loadSidecar: async () => noteSaved, scheduleSidecar: saveNote, scheduleSidecarNow: async (id: string, page: PageData) => saveNote(id, page), notify: () => {} } as never);
	const saved = o.saved ? parsePage(o.saved.bytes, BLOCK).data : null;
	shown = saved;
	if (o.saved) madeFrom = o.saved.from;
	host = document.body.appendChild(document.createElement("div"));
	host.className = "workspace-leaf-content";
	host.setAttribute("data-type", "markdown");
	const content = host.appendChild(document.createElement("div"));
	content.className = "view-content";
	const h = o.paneH ?? 800;
	paneEl = content.appendChild(document.createElement("div"));
	paneEl.className = `markdown-source-view cm-s-obsidian mod-cm6 is-live-preview${o.readable ? " is-readable-line-width" : ""}${o.noteClass ? ` ${o.noteClass}` : ""}`;
	paneEl.style.cssText = `position:relative;width:${o.paneW}px;height:${h}px;overflow:hidden`;
	const app = { commands: { executeCommandById: () => false }, vault: { getConfig: (key: string) => (key === "readableLineLength" ? o.readable : undefined) } };
	const blockHost = {
		noteFor: () => PATH,
		resolveSvg: () => null,
		stat: async () => null,
		read: async () => "",
		loadBlock: async () => saved,
		rowPx: (v: EditorView) => Number.parseFloat(getComputedStyle(v.contentDOM).lineHeight) || v.defaultLineHeight,
		guideColor: () => o.guide ?? "#999999",
		infiniteCanvas: () => overlayForPath(PATH)?.canvasMode === true,
		fontZoom: () => overlayForPath(PATH)?.fontZoom ?? 1,
		places: { read: () => ({ places: o.saved ? [{ pageId: BLOCK, from: o.saved.from }] : [], twice: [], unplaced: [] }), watch: () => () => {}, set: () => {}, move: () => {}, takeOut: () => {}, picture: () => null, ownPicture: async () => null, remove: async () => (binAsked++, false) },
	} as unknown as BlockEmbedHost;
	view = new EditorView({
		parent: paneEl,
		state: EditorState.create({
			doc: o.text,
			extensions: [
				EditorView.lineWrapping,
				(editorInfoField as unknown as { init(f: () => unknown): never }).init(() => ({ app, file: { path: PATH }, editor: {} })),
				editorLivePreviewField as never,
				pieceField,
				blockEmbedExtension(blockHost),
				inkOverlayExtension(),
				EditorView.theme({ "&": { width: "100%", height: `${h}px` }, ".cm-scroller": { overflowY: "auto", overflowX: "hidden" }, ".cm-content": { fontSize: "var(--page-font-size, 16px)", lineHeight: "1.5" } }),
			],
		}),
	});
	const sizer = document.createElement("div");
	sizer.className = "cm-sizer";
	const container = sizer.appendChild(document.createElement("div"));
	container.className = "cm-contentContainer";
	view.contentDOM.parentElement!.insertBefore(sizer, view.contentDOM);
	container.appendChild(view.contentDOM);
	stood = null;
	new MutationObserver((list) => {
		for (const n of list.flatMap((m) => Array.from(m.addedNodes))) if (n instanceof HTMLElement && n.classList.contains("handwriting-block")) stood ??= Number.parseFloat(n.style.height);
	}).observe(view.contentDOM, { childList: true });
	for (let i = 0; i < 60 && !overlayForPath(PATH); i++) await frame();
	await settle();
	return look();
}

async function pen(points: number[][]): Promise<{ strokes: number; screen: number[][]; look: Look }> {
	const before = pageNow()?.strokes.length ?? 0;
	const id = ++pointer;
	const send = (type: string, p: number[], buttons: number): void => {
		(document.elementFromPoint(p[0]!, p[1]!) ?? view.contentDOM).dispatchEvent(
			new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: "pen", pointerId: id, isPrimary: true, clientX: p[0], clientY: p[1], buttons, pressure: buttons ? 0.5 : 0 })
		);
	};
	send("pointermove", points[0]!, 0);
	await frame();
	send("pointerdown", points[0]!, 1);
	for (const p of points.slice(1)) {
		send("pointermove", p, 1);
		await frame();
	}
	send("pointerup", points[points.length - 1]!, 0);
	await settle();
	const now = look();
	const added = (pageNow()?.strokes ?? []).slice(before);
	const z = (now.layout?.zoom ?? 1) * now.k;
	return { strokes: added.length, screen: added.flatMap((s) => s.points.map((p) => [now.dom!.l + p.x * z, now.dom!.t + p.y * z])), look: now };
}

const api = {
	mount,
	look,
	pen,
	async settled(): Promise<Look> {
		await settle();
		return look();
	},
	async zoom(k: number): Promise<Look> {
		const overlay = overlayForPath(PATH)!;
		if (Math.abs(k - overlay.pinchScaleNow) > 1e-9 && !overlay.zoomNoteBy(k / overlay.pinchScaleNow)) throw new Error(`zoom refused ${k}`);
		await settle();
		return look();
	},
	async zoomFrames(k: number): Promise<{ start: number; width: number }[]> {
		const overlay = overlayForPath(PATH)!;
		if (!overlay.zoomNoteBy(k / overlay.pinchScaleNow)) throw new Error(`zoom refused ${k}`);
		const out: { start: number; width: number }[] = [];
		for (let i = 0; i < 12; i++) {
			await frame();
			const l = look();
			if (l.frame && l.text) out.push({ start: (l.text.l - l.frame.l) / l.k, width: (l.frame.r - l.frame.l) / l.k });
		}
		return out;
	},
	async farInk(): Promise<void> {
		const strokes = [60, 1200].map((y, n) => {
			const points = Array.from({ length: 9 }, (_, i) => ({ x: 40 + i * 15, y: y + i * 3, pressure: 0.5, t: i * 8 }));
			return { id: `far-${n}`, tool: "pen", color: "#0000ff", width: 2, createdAt: 1, points, bbox: computeBBox(points, 4) } as InkStroke;
		});
		inlineInk.applyAdd(PATH, strokes);
		(overlayForPath(PATH) as any).updateExtent(true);
		await settle();
	},
	async zoomByHand(way: "fingers" | "wheel" | "buttons" | "fit", to: number, x: number, y: number): Promise<{ frames: Shot[]; look: Look }> {
		const overlay = overlayForPath(PATH)! as any;
		const frames: Shot[] = [];
		const shoot = async (): Promise<void> => {
			await frame();
			const l = look();
			if (l.layout && l.dom && l.text) frames.push({ k: l.k, scale: l.layout.zoom, width: l.layout.width, before: (l.text.l - l.dom.l) / l.k, text: l.text.l - l.pane.l });
		};
		const from = overlay.pinchScaleNow as number;
		if (way === "fingers") {
			const router = overlay.router;
			const touch = (d: number): void => {
				router.touchPos.set(921, { x: x - d / 2, y });
				router.touchPos.set(922, { x: x + d / 2, y });
			};
			const ev = (type: string): PointerEvent => new PointerEvent(type, { pointerId: 922, pointerType: "touch" });
			touch(300);
			router.beginPinch(ev("pointerdown"));
			for (let i = 1; i <= 20; i++) {
				touch(300 + ((300 * to) / from - 300) * (i / 20));
				router.updatePinch(ev("pointermove"));
				await shoot();
			}
			router.endPinch(ev("pointerup"), { x, y });
			router.touchPos.clear();
		} else if (way === "wheel") {
			for (let i = 0; i < 12 && Math.abs(overlay.pinchScaleNow - to) > 1e-3; i++) {
				const step = Math.min(1.25, Math.max(0.8, to / overlay.pinchScaleNow));
				view.scrollDOM.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, ctrlKey: true, deltaY: -Math.log(step) / 0.002, deltaMode: 0, clientX: x, clientY: y }));
				await shoot();
			}
		} else {
			const press = (n: number): void => {
				const button = paneEl.querySelectorAll<HTMLButtonElement>(".handwriting-note-viewport-controls button")[n];
				if (!button) throw new Error("no zoom bar");
				for (const type of ["pointerdown", "pointerup"]) button.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: "mouse", isPrimary: true, buttons: type === "pointerdown" ? 1 : 0 }));
				button.click();
			};
			if (way === "fit") press(to < 1 ? 3 : 1);
			else for (let i = 0; i < 40 && (to < from ? overlay.pinchScaleNow > to + 1e-3 : overlay.pinchScaleNow < to - 1e-3); i++) {
				press(to < from ? 0 : 2);
				await shoot();
			}
		}
		for (let still = 0, n = 0; still < 30 && n < 400; n++) {
			const was = frames[frames.length - 1];
			await shoot();
			const now = frames[frames.length - 1];
			still = overlay.bounceState === null && was && now && was.k === now.k && Math.abs(was.text - now.text) < 0.01 ? still + 1 : 0;
		}
		return { frames, look: look() };
	},
	size: () => measureBlockSize(view, inlineInk.fontRefPx(PATH)),
	contentWidth(): number {
		const style = getComputedStyle(view.contentDOM);
		return view.contentDOM.clientWidth - (Number.parseFloat(style.paddingLeft) || 0) - (Number.parseFloat(style.paddingRight) || 0);
	},
	async insert(n: number): Promise<Look> {
		const page = newBlockPage(BLOCK, measureBlockSize(view, inlineInk.fontRefPx(PATH)));
		shown = page;
		madeFrom = view.state.doc.line(n).from;
		view.dispatch({ effects: placeDraft.of({ pageId: BLOCK, from: madeFrom, page, draft: true }) });
		await settle();
		return look();
	},
	files: () => ({ ...files }),
	forgetSaves: () => void (files.saves = []),
	savesTo: (to: typeof also) => void (also = to),
	async reopen(noteSaved?: string, blockSaved = serializePage(pageNow()!)): Promise<Look> {
		const bytes = blockSaved;
		const text = view.state.doc.toString();
		view.destroy();
		host.remove();
		forgetBlockPage(BLOCK);
		if (noteSaved) inlineInk.byPath.delete(PATH);
		return mount({ ...last, text, saved: { bytes, from: madeFrom }, noteSaved });
	},
	ink(): Box | null {
		const canvas = blockHitFor(view, BLOCK)?.wrap.querySelectorAll("canvas")[2];
		if (!canvas || !(canvas.width > 0) || !(canvas.height > 0)) return null;
		const { width: w, height: h } = canvas;
		const px = canvas.getContext("2d")!.getImageData(0, 0, w, h).data;
		let x0 = w, x1 = -1, y0 = h, y1 = -1;
		for (let y = 0; y < h; y++) {
			for (let x = 0; x < w; x++) {
				if (px[4 * (y * w + x) + 3]! < 60) continue;
				x0 = Math.min(x0, x);
				x1 = Math.max(x1, x);
				y0 = Math.min(y0, y);
				y1 = Math.max(y1, y);
			}
		}
		if (x1 < 0) return null;
		const r = canvas.getBoundingClientRect();
		return { l: r.left + (x0 * r.width) / w, r: r.left + ((x1 + 1) * r.width) / w, t: r.top + (y0 * r.height) / h, b: r.top + ((y1 + 1) * r.height) / h };
	},
	bytes: () => serializePage(pageNow()!),
	binAsked: () => binAsked,
	bytesOf: (box: NonNullable<PageData["blockBox"]>) => serializePage({ ...newBlockPage(BLOCK, { width: 1, rowPx: 1 }), blockBox: box }),
	heights: () => ({ first: stood, now: Number.parseFloat(view.contentDOM.querySelector<HTMLElement>(".handwriting-block")?.style.height ?? "") }),
	async paneWidth(w: number): Promise<Look> {
		paneEl.style.width = `${w}px`;
		await settle();
		return look();
	},
	async fontSize(px: number): Promise<{ line: number; fontZoom: number; look: Look }> {
		paneEl.style.setProperty("--page-font-size", `${px}px`);
		view.requestMeasure();
		await settle(40);
		const line = view.contentDOM.querySelector<HTMLElement>(":scope > .cm-line");
		return { line: line?.offsetWidth ?? 0, fontZoom: overlayForPath(PATH)!.fontZoom, look: look() };
	},
	async atRest(ms: number): Promise<{ measures: number; writes: number; frames: number }> {
		const ask = view.requestMeasure;
		const seen = { measures: 0, writes: 0, frames: 0 };
		const block = view.contentDOM.querySelector(".handwriting-block")!;
		const watch = new MutationObserver((list) => void (seen.writes += list.length));
		watch.observe(block, { attributes: true, attributeFilter: ["style"] });
		view.requestMeasure = function (this: EditorView, ...args: Parameters<typeof ask>): void {
			seen.measures++;
			ask.apply(this, args);
		} as typeof ask;
		for (const until = performance.now() + ms; performance.now() < until; seen.frames++) await frame();
		delete (view as { requestMeasure?: unknown }).requestMeasure;
		watch.disconnect();
		return seen;
	},
	async readable(on: boolean): Promise<Look> {
		paneEl.classList.toggle("is-readable-line-width", on);
		await settle();
		return look();
	},
	async noteClass(cls: string, on: boolean): Promise<Look> {
		paneEl.classList.toggle(cls, on);
		await settle();
		return look();
	},
	children: () => Array.from(view.contentDOM.parentElement!.children).map((c) => `${c.className}: ${Array.from(c.children).map((k) => k.className).join(" | ")}`),
};
export type BlockColumnApi = typeof api;
(window as unknown as { blockColumn: BlockColumnApi }).blockColumn = api;

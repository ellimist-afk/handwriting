import { EditorState, StateField } from "@codemirror/state";
import { Decoration, EditorView, WidgetType, type DecorationSet } from "@codemirror/view";
import * as Ink from "../../src/inline/InkOverlay";
import { noteCameras } from "../../src/inline/NoteCamera";
import { setPenInk } from "../../src/inline/PenInk";
import { surfaceExtents } from "../../src/inline/SurfaceExtent";
import { setTipMode } from "../../src/inline/TipMode";
import { nextZoomStep } from "../../src/inline/ZoomStep";
import { computeBBox, type InkStroke } from "../../src/ink/Stroke";
import { emptyPage, parsePage, serializePage } from "../../src/model/PageData";
import { installObsidianDom } from "./obsidianDom";
import { editorInfoField, Platform, setBrowserEditorInfo } from "./iphoneObsidianStub";

Object.assign(Platform, { isMobile: false, isDesktop: true, isIosApp: false, isDesktopApp: true, isMobileApp: false, isPhone: false, isWin: true });
installObsidianDom();

export type Mount = { text?: string; lines: number; inkTo: number; paneH: number; wide?: number; wrap?: boolean | number; picture?: number; empty?: boolean; blocks?: [number, BlockKind][]; every?: number; again?: { file: string; laid: Laid[] }; bar?: boolean; above?: number; backlinks?: boolean; canvas?: boolean; late?: boolean | number; camera?: { zoom: number; left: number; top: number } };
export type BlockKind = "picture" | "table" | "ink";
export type Laid = { id: string; spot: number; under: number };
export type Stray = { spot: number; off: number; seen: boolean; ink: number };
export type Read = {
	k: number; strokes: number;
	zoomed: boolean;
	grant: number;
	top: number; left: number; height: number; client: number;
	page: [number, number, number, number] | null;
	pane: [number, number, number, number];
	origin: [number, number]; px: number;
	text: number; across: number;
	typed: number;
};

const NAMES = ["notes/old note.md", "notes/other note.md"];
const files = new Map<string, string>();
const frame = () => new Promise<void>(r => requestAnimationFrame(() => r()));
const frames = async (n: number) => { for (let i = 0; i < n; i++) await frame(); };
const r2 = (v: number) => Math.round(v * 100) / 100;
let view: EditorView, pane: HTMLElement, path = NAMES[0]!, last: Mount;
let opening: Read[] = [];
let land = () => {};
const O = (): any => Ink.overlayForPath(path);
const idOf = (p: string) => `page-${NAMES.indexOf(p)}`;

class Block extends WidgetType {
	what: BlockKind;
	constructor(what: BlockKind) { super(); this.what = what; }
	eq(o: Block) { return o.what === this.what; }
	toDOM() {
		const el = document.createElement("div");
		if (this.what === "picture") {
			el.className = "internal-embed media-embed image-embed is-loaded";
			el.appendChild(document.createElement("div")).style.cssText = "width:400px;height:300px;background:#ddd";
			return el;
		}
		if (this.what === "ink") {
			el.className = "cm-embed-block cm-lang-handwriting";
			el.appendChild(document.createElement("div")).style.cssText = "height:240px;background:#eef";
			return el;
		}
		el.className = "cm-embed-block cm-table-widget markdown-rendered";
		const body = el.appendChild(document.createElement("table")).appendChild(document.createElement("tbody"));
		for (let i = 0; i < 8; i++) { const tr = body.appendChild(document.createElement("tr")); for (const c of [`crate ${i}`, "up the steps"]) tr.appendChild(document.createElement("td")).textContent = c; }
		return el;
	}
}
let laid: Laid[] = [];
const spotEl = (spot: number): HTMLElement | null => (spot < 1000 ? [...view.contentDOM.querySelectorAll<HTMLElement>(".cm-line")].find(l => view.state.doc.lineAt(view.posAtDOM(l)).number === spot)
	: view.contentDOM.querySelectorAll<HTMLElement>(".cm-table-widget tr")[spot / 1000 - 1]) ?? null;
function shownAt(id: string): [number, number] {
	const r = read(), s = (Ink.inlineInk.strokes(path) as InkStroke[]).find(s => s.id === id)!;
	return [r.origin[0] + s.points[0]!.x * r.px, r.origin[1] + (s.points[0]!.y + O().lineAnchorDy(s)) * r.px];
}
async function bring(spot: number, y: number): Promise<void> {
	for (let i = 0; i < 12; i++) {
		const el = spotEl(spot), s = view.scrollDOM, by = el ? (el.getBoundingClientRect().top - s.getBoundingClientRect().top - y) / O().cssScale : NaN, was = s.scrollTop;
		if (Math.abs(by) < 1) return;
		if (el) s.scrollTop += by;
		else s.scrollTop = view.lineBlockAt(view.state.doc.line(Math.min(spot, view.state.doc.lines)).from).top / (view.scaleY || 1);
		if (el && s.scrollTop === was) return;
		await frames(5);
	}
}

async function dab(spot: number, x: number, y: number, slow = false): Promise<void> {
	setTipMode("nib");
	const before = Ink.inlineInk.strokes(path).length;
	const send = (type: string, px: number, buttons: number) => (document.elementFromPoint(px, y) ?? view.contentDOM).dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: "pen", pointerId: 901, isPrimary: true, clientX: px, clientY: y, buttons, pressure: buttons ? .5 : 0 }));
	send("pointermove", x, 0); if (slow) await frame();
	send("pointerdown", x, 1);
	for (let i = 1; i <= 8; i++) { send("pointermove", x + 7 * i, 1); if (slow) await frame(); }
	send("pointerup", x + 56, 0);
	const all = Ink.inlineInk.strokes(path), el = spotEl(spot);
	if (all.length !== before + 1 || !el) throw new Error(`the stroke on spot ${spot}: ${all.length - before} made, ${el ? "its line is drawn" : "its line is not drawn"}`);
	const id = all.at(-1)!.id;
	laid.push({ id, spot, under: (shownAt(id)[1] - el.getBoundingClientRect().top) / O().cssScale });
}
function handwriting(to: number, right = 500, every = 40): InkStroke[] {
	const out: InkStroke[] = [];
	for (let y = to % every + every; y <= to; y += every) {
		const points = Array.from({ length: 46 }, (_, i) => ({ x: 40 + i * 10, y: y - 9 + 9 * Math.sin(i * 1.3 + y), pressure: .5, t: i * 8 }));
		points.push({ x: right, y, pressure: .5, t: 400 });
		out.push({ id: `line-${y}`, tool: "pen", color: "#1a1a1a", width: 2, createdAt: 1, points, bbox: computeBBox(points, 4) } as InkStroke);
	}
	return out;
}
function seed(p: string, strokes: InkStroke[], picture?: number): void {
	const images = picture ? [{ id: "picture-1", x: 60, y: picture - 200, width: 300, height: 200, z: 0 }] : [];
	files.set(idOf(p), serializePage({ ...emptyPage(idOf(p)), surface: "inline", strokes, images }));
}

function read(): Read {
	const o = O(), s = view.scrollDOM, sr = s.getBoundingClientRect(), k = o.cssScale as number, page = s.querySelector(".handwriting-regular-page")?.getBoundingClientRect();
	const origin = o.camera.worldToScreen(0, 0);
	return {
		k: o.pinchScaleNow, strokes: Ink.inlineInk.strokes(path).length, zoomed: !!o.viewportLayout, grant: surfaceExtents.get(path).y,
		top: r2(s.scrollTop), left: r2(s.scrollLeft), height: s.scrollHeight, client: s.clientHeight,
		page: page && page.width > 0 ? [r2(page.left), r2(page.top), r2(page.right), r2(page.bottom)] : null,
		pane: [r2(sr.left), r2(sr.top), r2(sr.left + s.clientWidth * k), r2(sr.top + s.clientHeight * k)],
		origin: [r2(o.lastSyncRectLeft + origin.x * k), r2(o.lastSyncRectTop + origin.y * k)], px: r2((o.fontZoom || 1) * k * 1000) / 1000,
		text: r2(view.contentDOM.getBoundingClientRect().top), across: r2(view.contentDOM.getBoundingClientRect().left), typed: r2(view.lineBlockAt(view.state.doc.length).bottom / (view.scaleY || 1)),
	};
}

const app = { commands: { executeCommandById: () => false }, vault: { getConfig: () => false } };
async function open(m: Mount): Promise<Read> {
	const text = m.text ?? Array.from({ length: m.lines }, (_, i) => `Typed line ${i + 1}${m.wrap && i % Number(m.wrap) === 0 ? ", and the crates come up the steps two at a time while somebody counts them aloud".repeat(1 + i % 4) : ""}`).join("\n");
	const content = document.body.appendChild(document.createElement("div")); content.className = "view-content";
	pane = content.appendChild(document.createElement("div")); pane.className = "markdown-source-view mod-cm6";
	pane.style.cssText = `position:absolute;left:20px;top:20px;width:900px;height:${m.paneH}px;overflow:hidden`;
	view = new EditorView({ parent: pane, state: EditorState.create({ doc: text, extensions: [EditorView.lineWrapping, editorInfoField.init(() => ({ app, file: { path }, editor: {} }) as any), Ink.inkOverlayExtension(),
		m.blocks ? StateField.define<DecorationSet>({ create: s => Decoration.set(m.blocks!.map(([n, what]) => { const l = s.doc.line(n); return Decoration.replace({ widget: new Block(what), block: true }).range(l.from, l.to); })), update: v => v, provide: f => EditorView.decorations.from(f) }) : [],
		EditorView.theme({ "&": { width: "100%", height: "100%" }, ".cm-scroller": { overflowY: "auto", overflowX: "hidden" }, ".cm-content": { fontSize: "16px", lineHeight: "24px" } })] }) });
	const sizer = document.createElement("div"), container = document.createElement("div");
	sizer.className = "cm-sizer"; container.className = "cm-contentContainer";
	view.scrollDOM.insertBefore(sizer, view.contentDOM); sizer.appendChild(container); container.appendChild(view.contentDOM);
	view.contentDOM.style.paddingBottom = m.backlinks ? "100px" : `${Math.round(m.paneH / 2)}px`;
	if (m.above) { const el = document.createElement("div"); el.className = "metadata-container"; el.style.height = `${m.above}px`; sizer.insertBefore(el, container); }
	if (m.backlinks) { const el = document.createElement("div"); el.className = "embedded-backlinks"; el.style.minHeight = `${m.paneH / 2 - 100}px`; sizer.appendChild(el); }
	if (m.bar) view.scrollDOM.style.setProperty("scrollbar-gutter", "auto");
	for (let i = 0; i < 60 && !O(); i++) await frame();
	if (!O()) throw new Error("no overlay");
	opening = [];
	for (let i = 0; i < 40; i++) { if (i === m.late) land(); opening.push(read()); await frame(); }
	return read();
}

async function mount(m: Mount): Promise<Read> {
	last = m;
	setPenInk(true); Ink.setScrollExpansionEnabled(!!m.canvas); (Ink as any).setRegularNoteZoomEnabled?.(true); Ink.setInlineTool("pen");
	if (m.inkTo > 0 || m.picture || m.empty) seed(NAMES[0]!, handwriting(m.inkTo, m.wide, m.every), m.picture);
	if (m.again) { files.set(idOf(NAMES[0]!), m.again.file); laid = m.again.laid; }
	seed(NAMES[1]!, handwriting(300));
	const landed = m.late ? new Promise<void>(done => { land = done; }) : null;
	Ink.inlineInk.attachHost({
		readPageId: (p: string) => (files.has(idOf(p)) ? idOf(p) : null), claimId: async () => ({ pageId: idOf(path) }),
		loadSidecar: async (id: string) => { await landed; return files.has(id) ? parsePage(files.get(id)!, id) : null; },
		scheduleSidecar: (id: string, page: any) => { files.set(id, serializePage(page)); }, scheduleSidecarNow: async (id: string, page: any) => { files.set(id, serializePage(page)); }, notify: () => {},
	} as any);
	if (m.camera) noteCameras.save(path, m.camera);
	return open(m);
}

async function pen(points: [number, number][], hover = true): Promise<{ added: number; bottom: number; first: number[]; places: number }> {
	const before = Ink.inlineInk.strokes(path).length, places = new Set<string>();
	const stands = () => { const r = view.contentDOM.getBoundingClientRect(); places.add(`${r2(r.left)},${r2(r.top)}`); };
	setTipMode("nib");
	const send = (type: string, [x, y]: [number, number], buttons: number) => (document.elementFromPoint(x, y) ?? view.contentDOM).dispatchEvent(new PointerEvent(type, {
		bubbles: true, cancelable: true, pointerType: "pen", pointerId: 901, isPrimary: true, clientX: x, clientY: y, buttons, pressure: buttons ? 0.5 : 0 }));
	if (hover) { send("pointermove", points[0]!, 0); await frame(); }
	stands();
	send("pointerdown", points[0]!, 1);
	for (const p of points.slice(1)) { send("pointermove", p, 1); await frame(); stands(); }
	send("pointerup", points.at(-1)!, 0);
	await frames(20);
	const all = Ink.inlineInk.strokes(path), s = all.at(-1);
	return { added: all.length - before, bottom: s ? Math.max(...s.points.map((p: any) => p.y)) : 0, first: s ? [s.points[0]!.x, s.points[0]!.y] : [], places: places.size };
}
function painted(x0: number, y0: number, x1: number, y1: number): number {
	const c = O().committedCanvas as HTMLCanvasElement, r = c.getBoundingClientRect(), sx = c.width / r.width, sy = c.height / r.height;
	const l = Math.max(0, Math.floor((x0 - r.left) * sx)), t = Math.max(0, Math.floor((y0 - r.top) * sy));
	const w = Math.min(c.width, Math.ceil((x1 - r.left) * sx)) - l, h = Math.min(c.height, Math.ceil((y1 - r.top) * sy)) - t;
	if (!(w > 0 && h > 0)) return 0;
	const d = c.getContext("2d")!.getImageData(l, t, w, h).data;
	let n = 0;
	for (let i = 3; i < d.length; i += 4) if (d[i]! > 40) n++;
	return n;
}

(window as any).room = {
	mount, read, pen, painted,
	lay: async (spots: number[], leave = false) => {
		for (const spot of spots) {
			await bring(spot, last.paneH / 2);
			const r = spotEl(spot)?.getBoundingClientRect();
			if (!r) throw new Error(`spot ${spot} is not drawn`);
			await dab(spot, Math.round(spot < 1000 ? r.left + 200 : r.right + 20), Math.round(r.top + r.height / 2), true);
			if (leave) view.scrollDOM.scrollTop = 1e6;
			await frames(20);
		}
		return read();
	},
	under: async (spot: number) => { const r = view.scrollDOM.getBoundingClientRect(); await dab(spot, Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2), true); await frames(20); return read(); },
	laid: () => laid,
	strays: (): Stray[] => laid.flatMap(({ id, spot, under }) => {
		const el = spotEl(spot);
		if (!el) return [];
		const r = el.getBoundingClientRect(), p = view.scrollDOM.getBoundingClientRect(), k = O().cssScale as number, [x, y] = shownAt(id), at = r.top + under * k, seen = r.top > p.top && r.bottom < p.bottom && at > p.top + 5 * k && at < p.bottom - 5 * k;
		return [{ spot, off: r2((y - r.top) / k - under), seen, ink: seen ? painted(x, at - 5 * k, x + 56 * k, at + 5 * k) : 0 }];
	}),
	bring: async (spot: number, y: number) => { await bring(spot, y); await frames(20); return read(); },
	stands: (spot: number): number => r2(spotEl(spot)!.getBoundingClientRect().top - view.scrollDOM.getBoundingClientRect().top),
	boxReads: (): number => O().lineAnchors.boxCounts.measures,
	scroll: async (y: number) => { view.scrollDOM.scrollTop = y; await frames(20); return read(); },
	bar: async (k: number) => {
		const o = O();
		if (Math.abs(k / o.pinchScaleNow - 1) > 1e-6 && !o.zoomNoteBy(k / o.pinchScaleNow)) throw new Error(`the zoom bar refused ${k}`);
		await frames(40);
		return read();
	},
	tap: async (what: "-" | "+" | "100") => {
		const o = O();
		if (!(what === "100" ? o.resetNoteZoom() : o.zoomNoteBy(nextZoomStep(o.pinchScaleNow, what === "+" ? 1 : -1, o.zoomFloor, 8) / o.pinchScaleNow))) throw new Error(`the zoom bar refused ${what}`);
		await frames(40);
		return read();
	},
	pinch: async (k: number, dx = 0, dy = 0, penAt = -1, penOf = 0) => {
		const o = O(), router = o.router, r = view.scrollDOM.getBoundingClientRect(), x = r.left + r.width / 2 + dx, y = r.top + r.height / 2 + dy, from = o.pinchScaleNow;
		const touch = (type: string) => new PointerEvent(type, { pointerType: "touch", pointerId: 782 });
		const spread = (half: number) => { router.touchPos.set(781, { x: x - half, y }); router.touchPos.set(782, { x: x + half, y }); };
		spread(100); router.beginPinch(touch("pointerdown"));
		for (let i = 1; i <= 16; i++) { spread(100 * (k / from) ** (i / 16)); router.updatePinch(touch("pointermove")); await frame(); }
		for (let i = 0; i < 30 && Math.abs(o.pinchScaleNow / k - 1) > 1e-9; i++) {
			const [a, b] = [router.touchPos.get(781), router.touchPos.get(782)];
			spread((b.x - a.x) / 2 * k / o.pinchScaleNow); router.updatePinch(touch("pointermove")); await frames(2);
		}
		await frames(3);
		const held = read();
		router.touchPos.delete(782); router.endPinch(touch("pointerup"), { x, y }); router.touchPos.clear(); router.cb.onAllContactsLifted();
		if (penAt >= 0) { await frames(penAt); await dab(penOf, Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)); }
		await frames(70);
		return { ...read(), held };
	},
	ctrlWheel: async (k: number, kind: "mouse" | "touchpad") => {
		const o = O(), r = view.scrollDOM.getBoundingClientRect(), gain = kind === "mouse" ? .002 : .005;
		const step = async (dy: number) => { o.wheelZoom(new WheelEvent("wheel", { ctrlKey: true, cancelable: true, deltaY: dy, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 })); await frames(2); };
		const all = -Math.log(k / o.pinchScaleNow) / gain, n = kind === "mouse" ? Math.max(1, Math.min(6, Math.floor(Math.abs(all) / 55))) : 40;
		for (let i = 0; i < n; i++) await step(all / n);
		for (let i = 0; i < 30 && Math.abs(o.pinchScaleNow / k - 1) > 1e-9; i++) await step(-Math.log(k / o.pinchScaleNow) / gain);
		await frames(90);
		return read();
	},
	reopen: async (gone = 10) => { view.destroy(); pane.parentElement!.remove(); await frames(gone); return open(last); },
	there: async () => {
		for (const name of [NAMES[1]!, NAMES[0]!]) { path = name; view.dispatch({ effects: setBrowserEditorInfo.of({ app, file: { path }, editor: {} } as any) }); await frames(30); }
		return read();
	},
	land: async () => {
		const out: number[] = [];
		land();
		for (let i = 0, rest = 30; i < 600 && rest > 0; i++) { await frame(); out.push(view.scrollDOM.scrollTop); if (read().strokes > 0) rest--; }
		return out;
	},
	file: () => files.get(idOf(path)),
	remembered: () => noteCameras.get(path),
	recover: async () => {
		const id = idOf(path), page = parsePage(files.get(id)!, id).data;
		Ink.inlineInk.applyRemove(path, Ink.inlineInk.strokes(path).map(s => s.id));
		O().scheduleRepaint();
		await frames(60);
		if (Ink.inlineInk.strokes(path).length) throw new Error("not erased");
		if ((await Ink.inlineInk.restoreRevision(id, page)) !== path) throw new Error("not put back");
		Ink.inkExternallyReloaded(path);
		await frames(30);
		return read();
	},
	jump: async (line: number) => { view.dispatch({ effects: EditorView.scrollIntoView(view.state.doc.line(line).from, { y: "start" }) }); await frames(40); return read(); },
	scrollbar: async (by: number) => {
		const s = view.scrollDOM, r = s.getBoundingClientRect(), at = { bubbles: true, cancelable: true, pointerType: "mouse", pointerId: 1, isPrimary: true, clientX: r.right - 3, clientY: r.top + 300 };
		s.dispatchEvent(new PointerEvent("pointerdown", { ...at, buttons: 1 }));
		s.scrollTop -= by; await frame();
		s.dispatchEvent(new PointerEvent("pointerup", { ...at, buttons: 0 }));
		await frames(60);
		return read();
	},
	opening: () => opening,
	type: async (n: number) => {
		const out: number[] = [];
		for (let i = 0; i < n; i++) { view.dispatch({ changes: { from: view.state.doc.length, insert: `\nMore ${i}` } }); await frame(); out.push(read().origin[1]); }
		await frames(20);
		return out;
	},
	wheel: async (dy: number, n: number) => {
		const r = view.scrollDOM.getBoundingClientRect(), x = r.left + 300, y = r.top + 300;
		for (let i = 0; i < n; i++) {
			const e = new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: dy, clientX: x, clientY: y });
			(document.elementFromPoint(x, y) ?? view.contentDOM).dispatchEvent(e);
			if (!e.defaultPrevented) view.scrollDOM.scrollTop += dy / O().cssScale;
			await frame();
		}
		await frames(60);
		return read();
	},
	rest: async (n = 90) => { await frames(n); return read(); },
	canvas: async (on: boolean) => { Ink.setScrollExpansionEnabled(on); await frames(60); return read(); },
	size: async (w: number, h: number) => {
		pane.style.width = `${w}px`; pane.style.height = `${h}px`; view.contentDOM.style.paddingBottom = `${Math.round(h / 2)}px`;
		view.requestMeasure(); await frames(60);
		return read();
	},
	fit: async () => { const done = O().fitHandwriting(); await frames(40); return { ...read(), done }; },
};

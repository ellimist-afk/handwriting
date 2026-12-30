import { history, undo } from "@codemirror/commands";
import { Compartment, EditorState, type Extension } from "@codemirror/state";
import { EditorView, gutters, lineNumbers } from "@codemirror/view";
import { Platform } from "obsidian";
import { setInkColorHex } from "../../src/ink/InkColor";
import { inlineInk, inkOverlayExtension, overlayForPath, setInkSizeMult, setInlineTool, setScrollExpansionEnabled } from "../../src/inline/InkOverlay";
import { columnCssChangeAll, paperCssChangeAll } from "../../src/inline/InkOverlayRegistry";
import { noteCameras, setNoteCameraStore } from "../../src/inline/NoteCamera";
import { setNoteZoomControlsMode, setRegularNoteZoomBarMode, setRegularNoteZoomOn } from "../../src/inline/NoteZoomControlsMode";
import { setPenInk } from "../../src/inline/PenInk";
import { setPenToolsMode } from "../../src/inline/PenToolsMode";
import { nextZoomStep } from "../../src/inline/ZoomStep";
import { parsePage, serializePage } from "../../src/model/PageData";
import { editorInfoField } from "./iphoneObsidianStub";
import { installObsidianDom } from "./obsidianDom";

export interface Saved { ids: [string, string][]; sidecars: [string, string][]; text: string }
export interface Mount { pane: number; numbers: boolean; readable: boolean; canvas?: boolean; saved?: Saved; zoom?: number; word?: string; font?: number }
export type Off = [number, number] | "away" | null;
export interface Look { k: number; column: number; rows: string; lefts: number[]; spare: number; circle: Off; line: Off }

const PATH = "trip.md", H = 600;
const TALK = "On Friday we meet Anna at the station and take the early train north with the blue folder the tickets and two coffees then we call the hotel before six and ask for the quiet room near the garden because the last one had a lift behind the wall and nobody slept until the kitchen closed";
const RED = "#ff0000", GREEN = "#00ff00";

Object.assign(Platform, { isMobile: false, isDesktop: true, isIosApp: false, isAndroidApp: false, isDesktopApp: true, isMobileApp: false, isPhone: false, isTablet: false, isWin: true });
installObsidianDom();
const ids = new Map<string, string>(), sidecars = new Map<string, string>(), disk = new Map<string, string>();
type Host = Parameters<typeof inlineInk.attachHost>[0];
const save = (id: string, page: Parameters<typeof serializePage>[0]): void => void sidecars.set(id, serializePage(page));
inlineInk.attachHost({
	readPageId: (p: string) => ids.get(p) ?? null,
	claimId: async (p: string, id: string) => { ids.set(p, id); return { pageId: id }; },
	loadSidecar: async (id: string) => (sidecars.has(id) ? parsePage(sidecars.get(id)!, id) : null),
	scheduleSidecar: save, scheduleSidecarNow: async (id: string, p: Parameters<typeof save>[1]) => save(id, p), notify: () => {},
} as unknown as Host);

const frame = (): Promise<void> => new Promise((r) => requestAnimationFrame(() => r()));
const quiet = async (ms = 420): Promise<void> => {
	for (let i = 0; i < 4; i++) await frame();
	for (const t = performance.now(); performance.now() - t < ms; ) await frame();
	for (let i = 0; i < 4; i++) await frame();
};

/* eslint-disable @typescript-eslint/no-explicit-any */
let pane: HTMLElement, view: EditorView, o: any, numbered = false, circled = "hotel", opened = "";
const numbers = new Compartment();
const gutter = (on: boolean): Extension => (on ? [gutters({ fixed: false }), lineNumbers()] : []);
const text = [`${TALK} ${TALK}`, "", ...Array.from({ length: 120 }, (_, i) => `Stop ${i + 1}: check the times.`)].join("\n");
const state = (path: string): EditorState => EditorState.create({ doc: opened, extensions: [
	history(), EditorView.lineWrapping, EditorView.theme({ "&": { width: "100%", height: `${H}px` } }),
	editorInfoField.init(() => ({ app: { commands: { executeCommandById: () => false } }, file: { path }, editor: {} }) as never),
	inkOverlayExtension(), numbers.of(gutter(numbered)),
] });
const paragraph = (): Text => document.createTreeWalker(Array.from(view.contentDOM.querySelectorAll(".cm-line")).find((l) => l.textContent!.startsWith(TALK))!, NodeFilter.SHOW_TEXT).nextNode() as Text;
const box = (word: string): DOMRect => {
	const node = paragraph(), at = node.data.indexOf(word), range = document.createRange();
	range.setStart(node, at);
	range.setEnd(node, at + word.length);
	return range.getBoundingClientRect();
};

function words(): { names: string[]; rows: string; lefts: number[]; room: number[]; width: number } {
	const line = paragraph().parentElement!.closest(".cm-line")!, edge = line.getBoundingClientRect(), k = o.pinchScaleNow, range = document.createRange();
	const pieces: Text[] = [], walk = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
	while (walk.nextNode()) pieces.push(walk.currentNode as Text);
	const all = pieces.map((p) => p.data).join(""), letter = (i: number): DOMRect => {
		let p = 0;
		for (; i >= pieces[p]!.length; p++) i -= pieces[p]!.length;
		range.setStart(pieces[p]!, i);
		range.setEnd(pieces[p]!, i + 1);
		return range.getClientRects()[0]!;
	};
	let row = -1, last = Number.NEGATIVE_INFINITY, rows = "";
	const names: string[] = [], lefts: number[] = [], room: number[] = [];
	for (const m of all.matchAll(/\S+/g)) {
		const r = letter(m.index);
		if (r.top > last + 6 * k) row++;
		last = r.top;
		rows += row.toString(36);
		names.push(m[0]);
		lefts.push((r.left - edge.left) / k);
		room.push((letter(Math.min(all.length - 1, m.index + m[0].length)).right - r.left) / k);
	}
	return { names, rows, lefts, room, width: edge.width / k };
}

function spare(room: number[], width: number): number {
	let x = 0, least = Number.POSITIVE_INFINITY;
	for (const r of room) {
		if (x + r > width) {
			least = Math.min(least, width - x, x + r - width);
			x = 0;
		}
		x += r;
	}
	return Math.min(least, width - x);
}

function off(word: string, green: boolean): Off {
	const w = box(word), k = o.pinchScaleNow, p = pane.getBoundingClientRect(), room = 8 * k;
	if (w.left < p.left + room || w.right > p.right - room || w.top < p.top + room || w.bottom > p.bottom - room) return "away";
	let b: number[] | null = null;
	for (const c of Array.from(pane.querySelectorAll("canvas"))) {
		const q = c.getBoundingClientRect();
		if (!c.width || !c.height || !q.width || getComputedStyle(c).display === "none") continue;
		const d = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data;
		for (let i = 0; i < d.length; i += 4) {
			if (d[i + 3]! < 90 || (green ? d[i + 1]! < d[i]! + 90 : d[i]! < d[i + 1]! + 90)) continue;
			const n = i / 4, x = q.left + ((n % c.width) * q.width) / c.width, y = q.top + (Math.floor(n / c.width) * q.height) / c.height;
			b = b ? [Math.min(b[0]!, x), Math.min(b[1]!, y), Math.max(b[2]!, x), Math.max(b[3]!, y)] : [x, y, x, y];
		}
	}
	if (!b) return null;
	return [Math.round((w.left + w.width / 2 - (b[0]! + b[2]!) / 2) / k), Math.round((w.top + w.height / 2 - (b[1]! + b[3]!) / 2) / k)];
}

const page = {
	async mount(a: Mount): Promise<void> {
		for (const [k, v] of a.saved?.ids ?? []) ids.set(k, v);
		for (const [k, v] of a.saved?.sidecars ?? []) sidecars.set(k, v);
		setNoteCameraStore({ load: (key: string) => disk.get(key), save: (key: string, v: unknown) => void disk.set(key, JSON.stringify(v)) } as Parameters<typeof setNoteCameraStore>[0]);
		if (a.zoom) noteCameras.save(PATH, { zoom: a.zoom, left: 0, top: 0 });
		if (a.font) document.documentElement.style.setProperty("--test-font", `${a.font}px`);
		setPenInk(true);
		setScrollExpansionEnabled(a.canvas === true);
		setRegularNoteZoomOn(true);
		setPenToolsMode("hide");
		setNoteZoomControlsMode("hide");
		setRegularNoteZoomBarMode("hide");
		setInlineTool("pen");
		setInkSizeMult("pen", 1);
		pane = document.body.appendChild(document.createElement("div"));
		pane.className = `markdown-source-view mod-cm6 is-live-preview${a.readable ? " is-readable-line-width" : ""}`;
		pane.style.cssText = `position:absolute;left:0;top:0;width:${a.pane}px;height:${H}px;overflow:hidden;display:flex;flex-direction:column`;
		numbered = a.numbers;
		circled = a.word ?? circled;
		opened = a.saved?.text ?? text;
		view = new EditorView({ parent: pane, state: EditorState.create({}) });
		const sizer = document.createElement("div"), inner = document.createElement("div"), title = document.createElement("div");
		sizer.className = "cm-sizer";
		inner.className = "cm-contentContainer";
		title.className = "inline-title";
		title.textContent = "Trip north";
		view.contentDOM.parentElement!.insertBefore(sizer, view.contentDOM);
		sizer.append(title, inner);
		inner.appendChild(view.contentDOM);
		const native = view.scrollDOM.insertBefore.bind(view.scrollDOM);
		view.scrollDOM.insertBefore = function <T extends Node>(n: T, before: Node | null): T {
			return n instanceof HTMLElement && n.classList.contains("cm-gutters") ? inner.insertBefore(n, view.contentDOM) : native(n, before);
		};
		await frame();
		await page.open(PATH);
	},
	async open(path: string): Promise<void> {
		view.setState(state(path));
		view.scrollDOM.scrollTop = 0;
		await quiet();
		o = overlayForPath(path);
		if (!o) throw new Error("no overlay");
	},
	letter(): number { return view.defaultCharacterWidth; },
	stored(): { note: number | null; strokes: (number | undefined)[]; sizes: (number | undefined)[] } {
		return { note: inlineInk.columnRefPx(PATH), strokes: inlineInk.strokes(PATH).map((s) => s.lineAnchor?.width), sizes: inlineInk.strokes(PATH).map((s) => s.lineAnchor?.fontPx) };
	},
	goesBy(): number | undefined { return o.lineAnchors.sig?.width; },
	look(): Look {
		const { rows, lefts, room, width } = words();
		return { k: +o.pinchScaleNow.toFixed(3), column: view.contentDOM.offsetWidth, rows, lefts, spare: +spare(room, width).toFixed(2), circle: off(circled, false), line: off("coffees", true) };
	},
	names: (): string[] => words().names,
	near(from: number, to: number, by: number): number[] {
		const { room } = words(), at = (w: number): number => spare(room, w);
		return Array.from({ length: to - from + 1 }, (_, i) => from + i).filter((w) => at(w) < by).sort((a, b) => at(a) - at(b));
	},
	left(): number { return Math.round((view.contentDOM.querySelector(".cm-line")!.getBoundingClientRect().left - pane.getBoundingClientRect().left) * 10) / 10; },
	box(word: string): number[] {
		const b = box(word);
		return [b.left, b.top, b.width, b.height];
	},
	async top(): Promise<void> { view.scrollDOM.scrollTop = 0; await quiet(); },
	async pick(): Promise<string> {
		await page.top();
		const p = pane.getBoundingClientRect(), far = (w: string): number => {
			const b = box(w);
			return Math.hypot(b.left + b.width / 2 - p.left - p.width / 2, b.top + b.height / 2 - p.top - p.height / 2);
		};
		const whole = [...new Set(TALK.split(" "))].filter((w) => w.length > 4 && TALK.indexOf(w) === ` ${TALK} `.indexOf(` ${w} `));
		return (circled = whole.reduce((a, b) => (far(b) < far(a) ? b : a)));
	},
	circled: (): string => circled,
	pen(green: boolean): void { setInkColorHex("pen", green ? GREEN : RED); },
	quiet,
	async pinch(to: number): Promise<void> {
		const router = o.router, p = pane.getBoundingClientRect(), x = p.left + p.width / 2, y = p.top + p.height / 2, ratio = to / o.pinchScaleNow;
		const set = (s: number): void => { router.touchPos.set(861, { x: x - s / 2, y }); router.touchPos.set(862, { x: x + s / 2, y }); };
		const ev = (t: string): PointerEvent => new PointerEvent(t, { pointerId: 862, pointerType: "touch" });
		set(300);
		router.beginPinch(ev("pointerdown"));
		for (let i = 1; i <= 12; i++) { set(300 + ((300 * ratio - 300) * i) / 12); router.updatePinch(ev("pointermove")); await frame(); }
		router.endPinch(ev("pointerup"), { x, y });
		router.touchPos.clear();
		for (let i = 0; i < 90 && o.pinchPreview; i++) await frame();
		await quiet();
	},
	async button(which: "+" | "-" | "100%" | "Fit"): Promise<void> {
		if (which === "100%") o.resetNoteZoom();
		else if (which === "Fit") o.fitHandwriting();
		else o.zoomNoteBy(nextZoomStep(o.pinchScaleNow, which === "+" ? 1 : -1, 0.1, 8) / o.pinchScaleNow);
		await quiet();
	},
	async width(px: number): Promise<void> { pane.style.width = `${px}px`; await quiet(); },
	async font(px: number): Promise<void> { document.documentElement.style.setProperty("--test-font", `${px}px`); view.requestMeasure(); await quiet(); await quiet(); },
	async dark(on: boolean): Promise<void> {
		document.body.classList.replace(on ? "theme-light" : "theme-dark", on ? "theme-dark" : "theme-light");
		paperCssChangeAll();
		columnCssChangeAll();
		await quiet();
	},
	async type(line: string | null): Promise<void> {
		if (line === null) undo(view);
		else view.dispatch({ changes: { from: 0, insert: `${line}\n` }, userEvent: "input.type" });
		await quiet(700);
	},
	async lineNumbers(on: boolean): Promise<void> { view.dispatch({ effects: numbers.reconfigure(gutter(on)) }); await quiet(); },
	async saved(): Promise<Saved> { await inlineInk.save(PATH); return { ids: [...ids], sidecars: [...sidecars], text: view.state.doc.toString() }; },
	meter(): void {
		const count = ((window as any).__count = { asked: 0, paneWrites: 0, natural: 0 });
		for (const [name, key] of [["applyColumnHold", "asked"], ["measureNaturalColumn", "natural"]] as const) {
			const own = o[name];
			o[name] = function (this: unknown, ...a: unknown[]) { count[key]++; return own.apply(this, a); };
		}
		new MutationObserver((l) => (count.paneWrites += l.length)).observe(pane, { attributes: true, attributeFilter: ["class", "style"] });
	},
	count(): { asked: number; paneWrites: number; natural: number } { return (window as any).__count; },
};
export type ZoomColumnPage = typeof page;
(window as any).zc = page;

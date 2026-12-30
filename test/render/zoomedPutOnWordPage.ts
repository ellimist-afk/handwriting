import { EditorState, RangeSetBuilder, StateField } from "@codemirror/state";
import { Decoration, EditorView, WidgetType, type DecorationSet } from "@codemirror/view";
import { computeBBox, type InkStroke } from "../../src/ink/Stroke";
import * as Ink from "../../src/inline/InkOverlay";
import { setPenInk } from "../../src/inline/PenInk";
import { setTipMode, type TipMode } from "../../src/inline/TipMode";
import { emptyPage, parsePage, serializePage } from "../../src/model/PageData";
import { editorInfoField, Platform } from "./iphoneObsidianStub";
import { installHostDom } from "./penMarks";

Object.assign(Platform, { isMobile: false, isDesktop: true, isIosApp: false, isDesktopApp: true, isMobileApp: false, isPhone: false, isWin: true });
installHostDom();
Object.defineProperty(Document.prototype, "win", { configurable: true, get(this: Document) { return this.defaultView; } });

export interface Mount { w: number; tables?: boolean; tall?: boolean; long?: number; stored?: string }
export interface Over { line: number; down: number; room: number; edge: number; x: number; y: number }

const PATH = "notes/long note.md", PAGE_ID = "long-note", LINES = 300, HEIGHT = 840;
const SAY = [
	"By eight the market is loud. Crates come up the steps two at a time, somebody counts them aloud, and the ice under the fish has already begun to run.",
	"A school class crosses the bridge in pairs. The teacher stops halfway to show them the tide marks on the pillar, and one boy writes the numbers down.",
	"At noon the wind drops and the flags hang straight down. The old men move their chairs into the shade of the net store, where the talk is slow.",
];
const say = (i: number): string => (i % 20 === 0 ? `Part ${i / 20 + 1}` : i % 2 ? "" : SAY[(i / 2) % 3]!);
function lineOf(m: Mount, i: number): string {
	if (m.tables && i % 20 === 11) return "|table|";
	if (i + 1 === m.long) return Array(3).fill(SAY.join(" ")).join(" ");
	const words = say(i);
	return m.tall && words.length > 20 ? `${words} ${SAY[(i / 2 + 1) % 3]!}` : words;
}

class Table extends WidgetType {
	override eq(): boolean { return true; }
	toDOM(): HTMLElement {
		const block = document.createElement("div"), table = block.appendChild(document.createElement("table")), row = table.appendChild(document.createElement("tbody")).appendChild(document.createElement("tr"));
		block.className = "cm-embed-block cm-table-widget markdown-rendered";
		table.style.cssText = "width:100%;table-layout:fixed;white-space:normal";
		for (let c = 0; c < 6; c++) row.appendChild(document.createElement("td")).textContent = SAY[c % 3]!;
		return block;
	}
}
const tables = StateField.define<DecorationSet>({
	create: (s) => {
		const b = new RangeSetBuilder<Decoration>();
		for (let n = 1; n <= s.doc.lines; n++) {
			const l = s.doc.line(n);
			if (l.text === "|table|") b.add(l.from, l.to, Decoration.replace({ widget: new Table(), block: true }));
		}
		return b.finish();
	},
	update: (v, tr) => v.map(tr.changes),
	provide: (f) => EditorView.decorations.from(f),
});

let view: EditorView, pane: HTMLElement, host: HTMLElement, mounted: Mount;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const O = (): any => [...Ink.instances].find((o) => o.view === view);
const frames = async (n: number): Promise<void> => { for (let i = 0; i < n; i++) await new Promise<void>((r) => requestAnimationFrame(() => r())); };

async function open(m: Mount): Promise<void> {
	mounted = m;
	pane = host.appendChild(document.createElement("div"));
	pane.className = "markdown-source-view mod-cm6 is-readable-line-width";
	pane.style.cssText = `position:absolute;left:0;top:40px;width:${m.w}px;height:${HEIGHT}px;overflow:hidden`;
	const app = { commands: { executeCommandById: () => false }, vault: { getConfig: (k: string) => (k === "readableLineLength" ? true : undefined) } };
	const doc = Array.from({ length: LINES }, (_, i) => lineOf(m, i)).join("\n");
	view = new EditorView({ parent: pane, state: EditorState.create({ doc, extensions: [
		EditorView.lineWrapping, tables, editorInfoField.init(() => ({ app, file: { path: PATH }, editor: {} }) as never), Ink.inkOverlayExtension(),
		EditorView.theme({ "&": { width: "100%", height: "100%" }, ".cm-scroller": { overflowY: "auto", overflowX: "hidden" }, ".cm-content": { fontSize: "16px", lineHeight: "1.5" } }),
	] }) });
	const sizer = document.createElement("div"), container = document.createElement("div");
	sizer.className = "cm-sizer";
	container.className = "cm-contentContainer";
	view.scrollDOM.insertBefore(sizer, view.contentDOM);
	sizer.appendChild(container);
	container.appendChild(view.contentDOM);
	for (let i = 0; i < 60 && !O(); i++) await frames(1);
	if (!O()) throw new Error("no overlay");
	await frames(20);
}

const word = (n: number): { x: number; y: number } | null => {
	const c = view.coordsAtPos(view.state.doc.line(n).from, 1);
	return c && { x: c.left, y: c.top };
};
async function scroll(dy: number): Promise<void> {
	view.scrollDOM.scrollTop += dy;
	await frames(41);
}
const inPlace = (y: number): boolean => Math.abs(y - 440) < 40 || (y < 440 && view.scrollDOM.scrollTop <= 0);
async function bring(n: number): Promise<{ x: number; y: number }> {
	const { from } = view.state.doc.line(n);
	for (let i = 0; i < 60; i++) {
		const at = word(n);
		if (at && inPlace(at.y)) return at;
		await scroll(at ? at.y - 440 : i < 5 ? view.lineBlockAt(from).top - view.scrollDOM.scrollTop - 400 : from < view.viewport.from ? -600 : 600);
	}
	throw new Error(`line ${n} does not come into the pane: ${JSON.stringify([word(n), view.scrollDOM.scrollTop, view.viewport, from])}`);
}
function shownAt(i: number): { x: number; y: number } {
	const o = O(), s = Ink.inlineInk.strokes(PATH)[i]!, scale = (o.fontZoom || 1) * o.cssScale;
	return { x: o.columnLeft() + s.points[0]!.x * scale, y: view.documentTop + (s.points[0]!.y + o.lineAnchorDy(s)) * scale };
}

const page = {
	async mount(m: Mount): Promise<void> {
		setPenInk(true);
		Ink.setScrollExpansionEnabled(false);
		Ink.setRegularNoteZoomEnabled(true);
		Ink.setInlineTool("pen");
		Ink.inlineInk.attachHost({
			readPageId: () => PAGE_ID, claimId: async () => ({ pageId: PAGE_ID }), loadSidecar: async () => (m.stored ? parsePage(m.stored, PAGE_ID) : null),
			scheduleSidecar: () => {}, scheduleSidecarNow: async () => {}, notify: () => {},
		} as never);
		host = document.body.appendChild(document.createElement("div"));
		host.className = "view-content";
		await open(m);
	},
	async reopen(w: number): Promise<void> {
		view.destroy();
		pane.remove();
		await frames(5);
		await open({ ...mounted, w });
	},
	async pane(w: number): Promise<void> { pane.style.width = `${w}px`; await frames(30); },
	async zoom(k: number): Promise<void> {
		const o = O();
		if (!o.zoomNoteBy(k / o.pinchScaleNow)) throw new Error(`the zoom bar refused ${k}`);
		await frames(20);
	},
	bring,
	async through(n: number): Promise<void> {
		view.scrollDOM.scrollTop = 0;
		for (let i = 0; i < 100 && (word(n)?.y ?? Infinity) > 440; i++) {
			view.scrollDOM.scrollTop += 400;
			await frames(2);
		}
		await bring(n);
	},
	wait: async (ms: number): Promise<void> => { await new Promise((r) => setTimeout(r, ms)); await frames(2); },
	k: (): number => O().pinchScaleNow,
	tip: (m: TipMode): void => setTipMode(m),
	letGo: async (): Promise<void> => { setTipMode("nib"); O().dissolveSelection(); await frames(30); },
	noteAt(n: number, right: number, down: number): [number, number] {
		const o = O(), s = (o.fontZoom || 1) * o.cssScale, at = word(n)!;
		return [(at.x + right - o.columnLeft()) / s, (at.y + down - view.documentTop) / s];
	},
	untied: (at: [number, number, number?][]): string => serializePage({ ...emptyPage(PAGE_ID), surface: "inline", fontRefPx: 16, strokes: at.map(([x, y, tall = 0], i) => {
		const points = Array.from({ length: 9 }, (_, j) => ({ x: x + (tall ? 2 : 5) * j, y: y + (j % 2) * tall, pressure: 0.5, t: j * 8 }));
		return { id: `old-${i}`, tool: "pen", color: "#000000", width: 3, createdAt: 1, points, bbox: computeBBox(points, 6) } as unknown as InkStroke;
	}) }),
	async over(i: number): Promise<Over> {
		for (let t = 0; t < 30 && !inPlace(shownAt(i).y); t++) await scroll(shownAt(i).y - 440);
		const at = shownAt(i), doc = view.state.doc, last = doc.lineAt(view.viewport.to).number;
		let line = 0;
		for (let n = doc.lineAt(view.viewport.from).number; n <= last; n++) {
			const w = word(n);
			if (w && w.y <= at.y) line = n;
		}
		if (line === 0 || !inPlace(at.y)) throw new Error(`stroke ${i} does not come into the pane`);
		const px = (y: number): number => Math.round(y / (O().cssScale as number) * 10) / 10;
		const s = Ink.inlineInk.strokes(PATH)[i]!, top = at.y + (s.bbox.y - s.points[0]!.y) * (O().fontZoom || 1) * O().cssScale, node = view.domAtPos(doc.line(line).from).node;
		const box = (node instanceof HTMLElement ? node : node.parentElement!).closest(".cm-line")?.getBoundingClientRect();
		return { line, down: px(at.y - word(line)!.y), room: px(word(line + 1)!.y - at.y), edge: px((box?.bottom ?? NaN) - top), ...at };
	},
	async under(i: number, n: number): Promise<number> {
		await bring(n);
		return Math.round((shownAt(i).y - word(n)!.y) / (O().cssScale as number) * 10) / 10;
	},
	async unders(i: number, count: number, n: number): Promise<number[]> {
		await bring(n);
		return Array.from({ length: count }, (_, j) => Math.round((shownAt(i + j).y - word(n)!.y) / (O().cssScale as number) * 10) / 10);
	},
};
export type ZoomedPutOnWordPage = typeof page;
(window as unknown as { zp: ZoomedPutOnWordPage }).zp = page;

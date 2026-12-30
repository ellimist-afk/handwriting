import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { history } from "@codemirror/commands";
import { Platform } from "obsidian";
import * as Ink from "../../src/inline/InkOverlay";
import { setInkSizeMult, setShapeSnap } from "../../src/inline/InkOverlayToolState";
import { setInkColorHex } from "../../src/ink/InkColor";
import { setPenInk } from "../../src/inline/PenInk";
import { installObsidianDom } from "./obsidianDom";
import { editorInfoField } from "./iphoneObsidianStub";

installObsidianDom();
Object.assign(Platform, { isMobile: false, isDesktop: true, isIosApp: false, isAndroidApp: false, isDesktopApp: true, isMobileApp: false, isPhone: false, isTablet: false, isWin: true });

export interface Mount { k: number; canvas: boolean; tool: "pen" | "highlighter"; top: number; dpr?: number }
export interface Now {
	k: number; canvasMode: boolean; top: number;
	page: number; layer: [number, number];
	points: number; wet: number;
}

const PATH = "Made up.md";
Ink.inlineInk.attachHost({ readPageId: () => "live-line", claimId: async () => ({ pageId: "live-line" }), loadSidecar: async () => null, scheduleSidecar: () => {}, scheduleSidecarNow: async () => {}, notify: () => {} } as never);

const frames = async (n: number): Promise<void> => { for (let i = 0; i < n; i++) await new Promise<void>((r) => requestAnimationFrame(() => r())); };
let view: EditorView, o: any;
let road: [number, number][] = [];
let shownTop = 0;
const watchFrames = (): void => { shownTop = view.documentTop; requestAnimationFrame(watchFrames); };

const onPage = (x: number, y: number): [number, number] => [(x - view.contentDOM.getBoundingClientRect().left) / o.cssScale, (y - shownTop) / o.cssScale];

async function mount(m: Mount): Promise<Now> {
	setPenInk(true); Ink.setScrollExpansionEnabled(m.canvas); (Ink as any).setRegularNoteZoomEnabled(true); Ink.setInlineTool(m.tool);
	setInkColorHex(m.tool, "#ff0000"); setInkSizeMult(m.tool, 3); setShapeSnap(false);
	const leaf = document.body.appendChild(document.createElement("div"));
	leaf.className = "view-content";
	leaf.style.cssText = "position:absolute;left:340px;top:80px;width:1100px;height:832px;overflow:hidden;padding:0";
	const pane = leaf.appendChild(document.createElement("div"));
	pane.className = "markdown-source-view mod-cm6";
	pane.style.cssText = "position:relative;width:100%;height:100%;overflow:hidden";
	view = new EditorView({ parent: pane, state: EditorState.create({ doc: Array.from({ length: 600 }, (_, i) => (i % 9 ? "" : `row ${i}`)).join("\n"), extensions: [history(), EditorView.lineWrapping,
		editorInfoField.init(() => ({ app: { commands: { executeCommandById: () => false } }, file: { path: PATH }, editor: {} }) as any), Ink.inkOverlayExtension(),
		EditorView.theme({ "&": { width: "100%", height: "100%" }, ".cm-scroller": { overflowY: "auto", overflowX: "hidden", lineHeight: "18px", fontSize: "12px" } })] }) });
	const sizer = document.createElement("div"), container = document.createElement("div");
	sizer.className = "cm-sizer"; container.className = "cm-contentContainer";
	view.contentDOM.parentElement!.insertBefore(sizer, view.contentDOM); sizer.appendChild(container); container.appendChild(view.contentDOM);
	await frames(20);
	o = Ink.overlayForPath(PATH);
	if (m.k !== 1) o.commitCameraScale(m.k, { left: 0, top: 0 });
	await frames(20);
	const reading = (e: PointerEvent): void => {
		if (e.pointerType !== "pen" || !(e.buttons & 1)) return;
		if (e.type === "pointerdown") road = [];
		road.push(onPage(e.clientX, e.clientY));
	};
	window.addEventListener("pointerdown", reading, true); window.addEventListener("pointermove", reading, true);
	watchFrames();
	return scrollTo(m.top);
}

async function scrollTo(top: number): Promise<Now> { view.scrollDOM.scrollTop = top; await frames(20); return now(); }

async function sizedAnew(): Promise<boolean> {
	const canvas = o.activeWet.canvas as HTMLCanvasElement, ctx = canvas.getContext("2d")!, corner = (): number => ctx.getImageData(0, 0, 1, 1).data[3]!;
	ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.fillRect(0, 0, 1, 1); ctx.restore();
	const marked = corner();
	canvas.dispatchEvent(new Event("contextrestored"));
	await frames(20);
	return marked > 0 && corner() === 0;
}

function wetPixels(): number {
	let n = 0;
	for (const c of [o.wetCanvas, o.highlightWetCanvas, o.wetTileCanvas, o.tailCanvas] as HTMLCanvasElement[]) {
		if (!(c.width > 0 && c.height > 0)) continue;
		const { data } = c.getContext("2d")!.getImageData(0, 0, c.width, c.height);
		for (let i = 3; i < data.length; i += 4) if (data[i]) n++;
	}
	return n;
}

function now(count = false): Now {
	const b = o.container.getBoundingClientRect();
	return { k: o.cssScale, canvasMode: !!o.canvasMode, top: view.scrollDOM.scrollTop, page: view.documentTop, layer: [b.top, b.bottom], points: o.builder?.pointCount ?? 0, wet: count ? wetPixels() : 0 };
}

function saved(): { lines: number; points: number; off: number } {
	const made = Ink.inlineInk.strokes(PATH), line = made[0]?.points.map((p) => [p.x, p.y + (Number(o.lineAnchors.dyOf(made[0])) || 0)] as [number, number]) ?? [];
	const far = (from: [number, number][], to: [number, number][]): number => Math.max(...from.map((p) => Math.min(...to.map((q) => Math.hypot(p[0] - q[0], p[1] - q[1])))));
	return { lines: made.length, points: line.length, off: line.length ? Math.max(far(line, road), far(road, line)) : Infinity };
}

const liveLine = { mount, frames, scrollTo, sizedAnew, now, saved };
export type LiveLineApi = typeof liveLine;
(window as unknown as { liveLine: LiveLineApi }).liveLine = liveLine;

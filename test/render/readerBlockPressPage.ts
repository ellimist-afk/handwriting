import { history, undo } from "@codemirror/commands";
import { StateEffect } from "@codemirror/state";
import { Decoration, EditorView, WidgetType } from "@codemirror/view";
import { Platform } from "obsidian";
import "./blockEraseEdgePage";
import type { At, BlockEraseApi, State } from "./blockEraseEdgePage";
import { blockHitFor } from "../../src/blocks/BlockHits";
import { bindBlockPermission, liveBlockPage, setBlockSaves } from "../../src/blocks/BlockInkSession";
import { inlineInk, instances, setInlineTool } from "../../src/inline/InkOverlay";
import { setEraserWholeStrokes } from "../../src/inline/InkOverlayToolState";
import { setTipMode, tipMode } from "../../src/inline/TipMode";
import type { BlockColumnApi } from "./blockColumnWidthPage";

export type Pick = "pen" | "highlighter" | "eraser" | "part eraser" | "lasso" | "space" | "pan";
export interface Full {
	locked: boolean;
	bin: number;
	block: { id: string; tool: string; points: At[] }[];
	note: { id: string; points: number }[];
	selected: string[];
	scroll: At;
	text: string;
	mode: string;
	held: string | null;
	ring: { x: number; y: number; wide: number } | null;
	clicks: { lock: number; bin: number };
	space: number | null;
	focused: boolean;
}

const BLOCK = "11111111-2222-3333-4444-555555555555.block1", PATH = "notes/block-column.md";
const column = (): BlockColumnApi => (window as unknown as { blockColumn: BlockColumnApi }).blockColumn;
const erase = (): BlockEraseApi => (window as unknown as { blockErase: BlockEraseApi }).blockErase;
const overlay = (): any => [...instances][0]!;
const view = (): EditorView => overlay().view;
const hit = () => blockHitFor(view(), BLOCK);
const frames = async (n: number): Promise<void> => {
	for (let i = 0; i < n; i++) await new Promise<void>((r) => requestAnimationFrame(() => r()));
};
const clicks = { lock: 0, bin: 0 };
const wired = new WeakSet<Element>();
function wire(): void {
	for (const [cls, key] of [[".handwriting-block-lock", "lock"], [".handwriting-block-bin", "bin"]] as const) {
		const el = hit()?.wrap.querySelector(cls);
		if (!el || wired.has(el)) continue;
		wired.add(el);
		el.addEventListener("click", () => void clicks[key]++);
	}
}
let picture: HTMLElement | null = null;
const seen: { type: string; pointer: string; trusted: boolean; t: number; x: number; y: number }[] = [];

const reader = {
	phone(): void {
		Object.assign(Platform, { isMobile: true, isDesktop: false, isIosApp: true, isDesktopApp: false, isMobileApp: true, isPhone: true, isWin: false });
	},
	async ready(): Promise<void> {
		view().dispatch({ effects: StateEffect.appendConfig.of(history()) });
		for (const type of ["pointerdown", "pointermove", "pointerup", "pointercancel", "lostpointercapture", "click", "contextmenu"])
			window.addEventListener(type, (e) => {
				const p = e as PointerEvent;
				seen.push({ type, pointer: p.pointerType, trusted: e.isTrusted, t: e.timeStamp, x: p.clientX, y: p.clientY });
			}, { capture: true });
		wire();
		await frames(4);
	},
	seen: () => seen.splice(0),
	pick(t: Pick): void {
		setInlineTool(t === "highlighter" ? "highlighter" : "pen");
		if (t === "part eraser" || t === "eraser") setEraserWholeStrokes(t === "eraser");
		setTipMode(t === "eraser" || t === "part eraser" ? "eraser" : t === "lasso" || t === "space" || t === "pan" ? t : "nib");
	},
	tip: () => tipMode(),
	full(): Full {
		wire();
		const h = hit(), s = view().scrollDOM, o = overlay();
		const page = h ? liveBlockPage(BLOCK) ?? h.pen!.page() : null;
		const l = h ? column().look() : null, k = l?.layout ? l.layout.zoom * l.k : 1;
		const el = o.eraserEl as HTMLElement | null, r = el && getComputedStyle(el).display !== "none" ? el.getBoundingClientRect() : null;
		return {
			locked: page?.blockBox?.locked === true,
			bin: column().binAsked(),
			block: (page?.strokes ?? []).map((q) => ({ id: q.id, tool: q.tool, points: q.points.map((p) => [l!.dom!.l + p.x * k, l!.dom!.t + p.y * k] as At) })),
			note: inlineInk.strokes(PATH).map((q) => ({ id: q.id, points: q.points.length })),
			selected: [...o.selection.strokeIds],
			scroll: [s.scrollLeft, s.scrollTop],
			text: view().state.doc.toString(),
			mode: o.mode,
			held: o.blockContact ? String(o.blockContact.constructor.name).replace(/^_/, "") + ":" + (o.blockContact.kind ?? "") : null,
			ring: r && r.width > 0 ? { x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2, wide: r.width } : null,
			clicks: { ...clicks },
			space: o.spacePlan ? o.spacePlan.y * o.scale : null,
			focused: view().hasFocus,
		};
	},
	async bring(): Promise<void> {
		const s = view().scrollDOM;
		for (let i = 0; i < 4; i++) {
			const { lock } = erase().buttons(), pane = s.getBoundingClientRect(), x = (lock.l + lock.r) / 2, y = (lock.t + lock.b) / 2;
			const wantX = Math.min(Math.max(x, pane.left + 330), pane.right - 170), wantY = pane.top + 260;
			s.scrollLeft += (x - wantX) / overlay().cssScale;
			s.scrollTop += (y - wantY) / overlay().cssScale;
			await frames(8);
		}
	},
	async undo(): Promise<boolean> {
		const did = undo(view());
		await frames(8);
		return did;
	},
	async wait(ms: number): Promise<void> {
		for (const until = performance.now() + ms; performance.now() < until; ) await frames(1);
	},
	clearSelection: (): void => { overlay().dissolveSelection(); },
	wet: () => column().ink(),
	slowSaves(ms: number): void {
		setBlockSaves({ schedule: () => { for (const t = performance.now(); performance.now() - t < ms; ); } });
	},
	loseCapture(): number | null {
		const s = view().scrollDOM, id = overlay().router.activePenId as number | null;
		if (id !== null && s.hasPointerCapture(id)) s.releasePointerCapture(id);
		return id;
	},
	blur(): void { window.dispatchEvent(new Event("blur")); },
	permit(on: boolean): void { bindBlockPermission(() => on); },
	async dropBlock(): Promise<void> {
		hit()!.wrap.remove();
		await frames(2);
	},
	async pictureOver(line: number): Promise<void> {
		const inner = (picture = document.createElement("div"));
		inner.style.height = "200px";
		class Picture extends WidgetType { toDOM(): HTMLElement { const wrap = document.createElement("div"); wrap.appendChild(inner); return wrap; } }
		view().dispatch({ effects: StateEffect.appendConfig.of(EditorView.decorations.of(Decoration.set(Decoration.widget({ widget: new Picture(), block: true, side: -1 }).range(view().state.doc.line(line).from)))) });
		await frames(20);
	},
	async higher(px: number): Promise<void> {
		picture!.style.height = `${Number.parseFloat(picture!.style.height) + px}px`;
		view().requestMeasure();
		await frames(6);
	},
	stands: () => { const l = column().look(); return { top: l.frame!.t, k: l.k }; },
	closeNote(): void { view().destroy(); },
	stroking: () => ({ active: overlay()?.router?.activePenId ?? null, locked: overlay()?.frame?.locked ?? null }),
	paneBox: () => { const r = view().scrollDOM.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom }; },
	state: (): State => erase().state(),
};
export type ReaderApi = typeof reader;
(window as unknown as { reader: ReaderApi }).reader = reader;

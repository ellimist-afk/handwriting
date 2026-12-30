import type { EditorView } from "@codemirror/view";
import "./blockColumnWidthPage";
import { blockHitFor } from "../../src/blocks/BlockHits";
import { blockContactDown, liveBlockPage } from "../../src/blocks/BlockInkSession";
import { setDiagnosticsEnabled } from "../../src/diag/DiagSwitch";
import { inlineInk, instances, setInlineTool } from "../../src/inline/InkOverlay";
import { clearInlinePenTrace, formatInlinePenTrace } from "../../src/inline/InlinePenRouterTrace";
import { setEraserRadiusPx, setEraserWholeStrokes } from "../../src/inline/InkOverlayToolState";
import { OWNERSHIP_TAIL_MS } from "../../src/inline/InlinePenRouter";
import { setMouseInk } from "../../src/inline/MouseInk";
import { setPenOnly } from "../../src/inline/PenOnlyTouch";
import { setTipMode } from "../../src/inline/TipMode";
import type { BlockColumnApi } from "./blockColumnWidthPage";

export type At = [number, number];
export type Tool = "pen" | "highlighter" | "eraser" | "side button" | "pan";
export interface Rect { l: number; t: number; r: number; b: number }
export interface Drawn { id: string; tool: string; from: At; to: At }
export interface State {
	locked: boolean;
	width: number;
	block: Drawn[];
	note: string[];
	binAsked: number;
	selected: string[];
}
export type Ring = { wide: number; off: number } | null;
export interface Took { before: State; after: State; ring: Ring; ringAfter: Ring }
export const WAYS = ["a tap", "a still pen", "a stroke", "a pan", "its capture taken", "taken by the system", "the window left", "a second pen", "the block out of sight", "the pane closed"] as const;
export type Way = (typeof WAYS)[number];

const BLOCK = "11111111-2222-3333-4444-555555555555.block1", PATH = "notes/block-column.md";
const column = (): BlockColumnApi => (window as unknown as { blockColumn: BlockColumnApi }).blockColumn;
const frames = async (n: number): Promise<void> => {
	for (let i = 0; i < n; i++) await new Promise<void>((r) => requestAnimationFrame(() => r()));
};
const overlay = (): any => [...instances][0]!;
const view = (): EditorView => overlay().view;
const hit = () => blockHitFor(view(), BLOCK)!;
const place = (): { l: number; t: number; k: number } => {
	const s = column().look();
	return { l: s.dom?.l ?? NaN, t: s.dom?.t ?? NaN, k: (s.layout?.zoom ?? NaN) * s.k };
};
const at = (u: number, v: number): At => { const p = place(); return [p.l + u * p.k, p.t + v * p.k]; };
function buttons(): { lock: Rect; bin: Rect; frame: Rect } {
	const of = (cls: string): Rect => {
		const r = hit().wrap.querySelector(cls)!.getBoundingClientRect(), pad = r.width / 8;
		return { l: r.left - pad, t: r.top - pad, r: r.right + pad, b: r.bottom + pad };
	};
	return { lock: of(".handwriting-block-lock"), bin: of(".handwriting-block-bin"), frame: column().look().frame! };
}
function state(): State {
	const page = liveBlockPage(BLOCK) ?? hit().pen!.page();
	return {
		locked: page.blockBox!.locked === true, width: page.blockBox!.width,
		block: page.strokes.map((s) => ({ id: s.id, tool: s.tool, from: at(s.points[0]!.x, s.points[0]!.y), to: at(s.points.at(-1)!.x, s.points.at(-1)!.y) })),
		note: inlineInk.strokes(PATH).map((s) => s.id), binAsked: column().binAsked(), selected: [...overlay().selection.strokeIds],
	};
}
const HELD: Record<Tool, [number, number]> = { pen: [1, 0], highlighter: [1, 0], "side button": [2, 2], eraser: [32, 5], pan: [1, 0] };

let pointer = 300, live: { id: number; last: At; tool: Tool; before: State } | null = null;
const send = (el: Element, type: string, [x, y]: At, buttonsHeld: number, button: number): void => void el.dispatchEvent(
	new PointerEvent(type, { bubbles: true, cancelable: true, composed: true, pointerType: "pen", pointerId: pointer, isPrimary: true, clientX: x, clientY: y, buttons: buttonsHeld, button, pressure: buttonsHeld ? 0.6 : 0 })
);
function ring(): Ring {
	const el = overlay().eraserEl as HTMLElement | null;
	if (!el || getComputedStyle(el).display === "none") return null;
	const r = el.getBoundingClientRect(), [x, y] = live?.last ?? [0, 0];
	return { wide: r.width, off: Math.hypot((r.left + r.right) / 2 - x, (r.top + r.bottom) / 2 - y) };
}
async function down(points: At[], tool: Tool, stay = 0): Promise<{ state: State; ring: Ring }> {
	const [held, button] = HELD[tool];
	setInlineTool(tool === "highlighter" ? "highlighter" : "pen");
	if (tool === "pan") setTipMode("pan");
	live = { id: ++pointer, last: points[0]!, tool, before: state() };
	const under = document.elementFromPoint(...points[0]!) ?? view().scrollDOM;
	send(under, "pointermove", points[0]!, 0, -1);
	await frames(1);
	send(under, "pointerdown", points[0]!, held, button);
	await on(points, stay);
	return { state: state(), ring: ring() };
}
async function on(points: At[], stay = 0): Promise<void> {
	const s = view().scrollDOM, [held] = HELD[live!.tool];
	for (let i = 1; i < points.length; i++) {
		const [ax, ay] = points[i - 1]!, [bx, by] = points[i]!, n = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / 4));
		for (let k = 1; k <= n; k++) {
			for (const t = performance.now(); performance.now() - t < 2; );
			live!.last = [ax + ((bx - ax) * k) / n, ay + ((by - ay) * k) / n];
			send(s, "pointermove", live!.last, held, -1);
			if (k % 3 === 0) await frames(1);
		}
	}
	for (const until = performance.now() + stay; performance.now() < until; ) await frames(1);
	await frames(2);
}
async function up(how: "pointerup" | "pointercancel" = "pointerup", rest = 20): Promise<Took> {
	const was = live!, ringBefore = ring();
	send(view().scrollDOM, how, was.last, 0, HELD[was.tool][1]);
	await frames(rest);
	const took = { before: was.before, after: state(), ring: ringBefore, ringAfter: ring() };
	live = null;
	setInlineTool("pen");
	return took;
}

const blockErase = {
	at, buttons, state, down, on, up,
	async contact(points: At[], tool: Tool, stay?: number): Promise<Took> { await down(points, tool, stay); return up(); },
	letter: (u0: number, u1: number, v0: number, v1: number): Promise<Took> =>
		blockErase.contact([at(u0, v0), at(u0 + (u1 - u0) / 3, v1), at(u0 + (2 * (u1 - u0)) / 3, v0), at(u1, v1)], "pen"),
	eraser: (o: { radius?: number; pixel?: boolean }): void => { if (o.radius) setEraserRadiusPx(o.radius); setEraserWholeStrokes(o.pixel !== true); },
	mouseInk: async (on: boolean): Promise<void> => {
		setMouseInk(on);
		for (const until = performance.now() + OWNERSHIP_TAIL_MS + 100; performance.now() < until; ) await frames(1);
	},
	record: (): void => { setDiagnosticsEnabled(true); clearInlinePenTrace(); },
	contactRows: (): string[] => formatInlinePenTrace().split("\n").flatMap((line) => / pen-contact .*?(took=.*)$/.exec(line)?.[1] ?? []),
	async scroll(by: number): Promise<void> { view().scrollDOM.scrollTop += by; await frames(12); },
	async higher(by: number): Promise<void> {
		const picture = view().contentDOM.querySelector<HTMLElement>(".image-embed > div")!;
		picture.style.height = `${Number.parseFloat(picture.style.height) + by}px`;
		view().requestMeasure();
		await frames(12);
	},
	opening: (): void => { overlay().noteCameraRestore = PATH; overlay().restoreWhenSized = true; },
	waits: (): boolean => overlay().noteCameraRestore !== null,
	ways: () => WAYS,
	async held(from: At, way: Way): Promise<[boolean, boolean]> {
		await down([from], way === "a pan" ? "pan" : "pen");
		const held = blockContactDown(BLOCK), first = live!, id = pointer, s = view().scrollDOM;
		if (way === "a still pen") await on([from], 560);
		else if (way === "a stroke" || way === "a pan") await on([from, [from[0] - 30, from[1] + 20]]);
		else if (way === "its capture taken") send(s, "lostpointercapture", from, 1, -1);
		else if (way === "the window left") window.dispatchEvent(new Event("blur"));
		else if (way === "a second pen") {
			await blockErase.contact([[from[0] - 140, from[1] + 60]], "pen");
			[pointer, live] = [id, first];
		} else if (way === "the block out of sight") {
			s.scrollTop += 4000;
			await frames(12);
			send(s, "pointerup", from, 0, 0);
			const over = blockContactDown(BLOCK);
			s.scrollTop -= 4000;
			await frames(20);
			return [held, over];
		} else if (way === "the pane closed") {
			view().destroy();
			const over = blockContactDown(BLOCK);
			await column().reopen();
			return [held, over];
		}
		if (way === "its capture taken" || way === "the window left") {
			const over = blockContactDown(BLOCK);
			await up();
			return [held, over];
		}
		await up(way === "taken by the system" ? "pointercancel" : "pointerup");
		return [held, blockContactDown(BLOCK)];
	},
	penOnly: async (on: boolean): Promise<void> => { setPenOnly(on); await frames(12); },
	select: (ids: string[]): void => overlay().selection.selectExactly(ids),
	settled: async (): Promise<State> => { await frames(20); return state(); },
};
export type BlockEraseApi = typeof blockErase;
(window as unknown as { blockErase: BlockEraseApi }).blockErase = blockErase;

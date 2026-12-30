import { EditorView } from "@codemirror/view";
import { liveBlockPage } from "../../src/blocks/BlockInkSession";
import { inlineInk, overlayForPath } from "../../src/inline/InkOverlay";
import { SELECTION_COLOR } from "../../src/inline/InkOverlayLassoSpace";
import type { BlockColumnApi } from "./blockColumnWidthPage";
import "./blockColumnWidthPage";

const PATH = "notes/block-column.md";
const BLOCK = "11111111-2222-3333-4444-555555555555.block1";

export type Edges = { l: number; r: number; t: number; b: number };
export interface Read {
	box: Edges | null;
	ink: Edges | null;
	scroll: number;
	pan: { x: number; y: number };
	layer: number;
	chosen: number;
	inBlock: number;
	onNote: number;
	errors: string[];
}

const column = (): BlockColumnApi => (window as unknown as { blockColumn: BlockColumnApi }).blockColumn;
const view = (): EditorView => EditorView.findFromDOM(document.querySelector<HTMLElement>(".cm-editor")!)!;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const overlay = (): any => overlayForPath(PATH)!;
const frame = (): Promise<void> => new Promise((r) => requestAnimationFrame(() => r()));

function paintedBox(): Edges | null {
	const canvas = overlay().tailCanvas as HTMLCanvasElement;
	const { width: w, height: h } = canvas;
	if (!(w > 0) || !(h > 0)) return null;
	const [red, green, blue] = [1, 3, 5].map((i) => Number.parseInt(SELECTION_COLOR.slice(i, i + 2), 16)) as [number, number, number];
	const px = canvas.getContext("2d")!.getImageData(0, 0, w, h).data;
	let x0 = w, x1 = -1, y0 = h, y1 = -1;
	for (let y = 0; y < h; y++) {
		for (let x = 0; x < w; x++) {
			const i = 4 * (y * w + x);
			if (px[i + 3]! < 100 || Math.abs(px[i]! - red) > 12 || Math.abs(px[i + 1]! - green) > 12 || Math.abs(px[i + 2]! - blue) > 12) continue;
			x0 = Math.min(x0, x);
			x1 = Math.max(x1, x);
			y0 = Math.min(y0, y);
			y1 = Math.max(y1, y);
		}
	}
	if (x1 < 0) return null;
	const r = canvas.getBoundingClientRect();
	return { l: r.left + (x0 * r.width) / w, r: r.left + ((x1 + 1) * r.width) / w, t: r.top + (y0 * r.height) / h, b: r.top + ((y1 + 1) * r.height) / h };
}

async function still(): Promise<Read> {
	const o = overlay(), s = view().scrollDOM;
	const now = (): string => [s.scrollTop, s.scrollLeft, o.viewportPan.x, o.viewportPan.y].join(" ");
	for (let was = now(), n = 0, all = 0; n < 20 && all < 600; all++) {
		await frame();
		n = now() === was ? n + 1 : 0;
		was = now();
	}
	const { errors } = await column().settled();
	return {
		box: paintedBox(),
		ink: column().ink(),
		scroll: s.scrollTop,
		pan: { x: o.viewportPan.x, y: o.viewportPan.y },
		layer: o.container.getBoundingClientRect().top - view().contentDOM.getBoundingClientRect().top,
		chosen: o.selection.strokeIds.length,
		inBlock: liveBlockPage(BLOCK)?.strokes.length ?? 0,
		onNote: inlineInk.strokes(PATH).length,
		errors,
	};
}

async function pan(x: number, y: number): Promise<Read> {
	const o = overlay();
	o.viewportPan.x = x;
	o.viewportPan.y = y;
	o.writeViewportPan();
	o.scheduleRepaint();
	return still();
}

async function loop(points: number[][]): Promise<void> {
	const send = (type: string, [x, y]: number[], buttons: number): void => {
		(document.elementFromPoint(x!, y!) ?? view().contentDOM).dispatchEvent(
			new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: "pen", pointerId: 801, isPrimary: true, clientX: x, clientY: y, button: type === "pointermove" ? -1 : 2, buttons, pressure: buttons ? 0.5 : 0 })
		);
	};
	send("pointermove", points[0]!, 0);
	await frame();
	send("pointerdown", points[0]!, 2);
	for (const p of points.slice(1)) {
		send("pointermove", p, 2);
		await frame();
	}
	send("pointerup", points.at(-1)!, 0);
}

const api = {
	async open(o: { infinite?: boolean; pan?: { x: number; y: number } }): Promise<Read> {
		const text = Array.from({ length: 160 }, (_, i) => `line ${i + 1} of the note`).join("\n");
		await column().mount({ text, readable: true, paneW: 900, paneH: 800, infinite: o.infinite });
		const { frame: at } = await column().insert(24);
		if (o.pan) await pan(o.pan.x, o.pan.y);
		const f = o.pan ? column().look().frame! : at!;
		const x = f.l + 260, y = f.t + 26;
		await column().pen(Array.from({ length: 13 }, (_, i) => [x + i * 6, y + (i % 2) * 14]));
		await loop([[x - 20, y - 14], [x + 92, y - 14], [x + 92, y + 30], [x - 20, y + 30], [x - 20, y - 10]]);
		return still();
	},
	still,
	frame,
	async handFree(): Promise<boolean> {
		const blocked = (): boolean => overlay().router.anyGateBlocksNewTouch(performance.now());
		for (let i = 0; i < 300 && blocked(); i++) await frame();
		return !blocked();
	},
	pan,
	async zoom(k: number): Promise<Read> {
		await column().zoom(k);
		return still();
	},
};
export type BlockSelectionScrollApi = typeof api;
(window as unknown as { blockSelectionScroll: BlockSelectionScrollApi }).blockSelectionScroll = api;

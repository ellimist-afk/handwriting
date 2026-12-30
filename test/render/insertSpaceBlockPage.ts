import { history, redo, undo } from "@codemirror/commands";
import { StateEffect } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { placeDraft } from "../../src/blocks/BlockEmbedExtension";
import { measureBlockSize } from "../../src/blocks/BlockInsert";
import { newBlockPage } from "../../src/blocks/BlockMake";
import { computeBBox, type InkStroke } from "../../src/ink/Stroke";
import { anchorTop } from "../../src/inline/DocumentTop";
import { inlineInk, overlayForPath, setInlineSpaceMode } from "../../src/inline/InkOverlay";
import type { BlockColumnApi } from "./blockColumnWidthPage";
import "./blockColumnWidthPage";

const PATH = "notes/block-column.md";
const SECOND = "11111111-2222-3333-4444-555555555555.block2";

export interface Place {
	text: string;
	row: number;
	lines: number[];
	blocks: { top: number; bottom: number }[];
	ink: Record<string, number>;
	errors: string[];
}
export interface Drag {
	seam: number | null;
	landing: number | null;
	moving: string[];
	after: Place;
}

const column = (): BlockColumnApi => (window as unknown as { blockColumn: BlockColumnApi }).blockColumn;
const view = (): EditorView => EditorView.findFromDOM(document.querySelector<HTMLElement>(".cm-editor")!)!;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const overlay = (): any => overlayForPath(PATH)!;
const frame = (): Promise<void> => new Promise((r) => requestAnimationFrame(() => r()));
const origin = (): number => anchorTop(view(), overlay().contentStyle?.paddingTop, overlay().cssScale);

function lineTop(n: number): number {
	const v = view(), node = v.domAtPos(v.state.doc.line(n).from).node;
	return (node instanceof Element ? node : node.parentElement!).closest(".cm-line")!.getBoundingClientRect().top - origin();
}

function look(errors: string[]): Place {
	const v = view(), o = overlay(), top = origin();
	const lines = Array.from({ length: v.state.doc.lines }, (_, i) => lineTop(i + 1));
	return {
		text: v.state.doc.toString(),
		row: v.contentDOM.querySelector(":scope > .cm-line")!.getBoundingClientRect().height,
		lines,
		blocks: Array.from(v.contentDOM.querySelectorAll(".handwriting-block"), (b) => b.getBoundingClientRect()).map((r) => ({ top: r.top - top, bottom: r.bottom - top })),
		ink: Object.fromEntries((o.strokesHere() as InkStroke[]).map((s) => [s.id, Math.min(...s.points.map((p) => p.y)) * o.scale])),
		errors,
	};
}
const settled = async (): Promise<Place> => look((await column().settled()).errors);

const api = {
	async open(o: { text: string; blocks: number[]; ink: Record<string, number>; zoom?: number; font?: number }): Promise<Place> {
		await column().mount({ text: o.text, readable: true, paneW: 900, paneH: 800 });
		view().dispatch({ effects: StateEffect.appendConfig.of(history()) });
		if (o.font) await column().fontSize(o.font);
		if (o.blocks[0]) await column().insert(o.blocks[0]);
		if (o.blocks[1]) {
			const v = view(), page = newBlockPage(SECOND, measureBlockSize(v, inlineInk.fontRefPx(PATH)));
			v.dispatch({ effects: placeDraft.of({ pageId: SECOND, from: v.state.doc.line(o.blocks[1]).from, page, draft: true }) });
			await column().settled();
		}
		inlineInk.applyAdd(PATH, Object.entries(o.ink).map(([id, n]) => {
			const top = lineTop(n) / overlay().scale + 5;
			const points = Array.from({ length: 8 }, (_, i) => ({ x: 40 + i * 8, y: top + (i % 2) * 8, pressure: 0.5, t: i * 8 }));
			return { id, tool: "pen", color: "#0000ff", width: 2, createdAt: 1, points, bbox: computeBBox(points, 4) } as InkStroke;
		}));
		overlay().updateExtent(true);
		if (o.zoom) await column().zoom(o.zoom);
		return settled();
	},
	async space(y: number, dy: number): Promise<Drag> {
		const v = view(), o = overlay(), labels: { y: number; text: string }[] = [];
		const label = o.tail.drawSpaceLabel;
		o.tail.drawSpaceLabel = function (this: unknown, cam: unknown, at: number, text: string, ...rest: unknown[]): unknown {
			labels.push({ y: at, text });
			return label.call(this, cam, at, text, ...rest);
		};
		setInlineSpaceMode(true);
		const x = v.contentDOM.getBoundingClientRect().left + 150, from = origin() + y;
		const send = (type: string, at: number, buttons: number): void => {
			(document.elementFromPoint(x, at) ?? v.contentDOM).dispatchEvent(
				new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: "pen", pointerId: 77, isPrimary: true, clientX: x, clientY: at, buttons, pressure: buttons ? 0.5 : 0 })
			);
		};
		send("pointermove", from, 0);
		await frame();
		send("pointerdown", from, 1);
		await frame();
		for (let i = 1; i <= 6; i++) {
			send("pointermove", from + (dy * i) / 6, 1);
			await frame();
		}
		const seam = o.spacePlan ? o.spacePlan.y * o.scale : null, moving = [...o.spaceIds] as string[];
		const release = labels.filter((l) => l.text.startsWith("Release")).at(-1);
		send("pointerup", from + dy, 0);
		o.tail.drawSpaceLabel = label;
		return { seam, landing: release ? release.y * o.scale : null, moving, after: await settled() };
	},
	async undo(): Promise<Place> {
		undo(view());
		return settled();
	},
	async redo(): Promise<Place> {
		redo(view());
		return settled();
	},
};
export type InsertSpaceBlockApi = typeof api;
(window as unknown as { spaceBlock: InsertSpaceBlockApi }).spaceBlock = api;

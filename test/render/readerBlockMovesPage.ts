import "./readerBlockPressPage";
import { blockHitFor } from "../../src/blocks/BlockHits";
import { changeBlockStrokes, liveBlockPage } from "../../src/blocks/BlockInkSession";
import { computeBBox, type InkStroke } from "../../src/ink/Stroke";
import { inlineInk, instances, setScrollExpansionEnabled } from "../../src/inline/InkOverlay";
import type { BlockColumnApi } from "./blockColumnWidthPage";
import type { At } from "./blockEraseEdgePage";
import type { ReaderApi } from "./readerBlockPressPage";

const BLOCK = "11111111-2222-3333-4444-555555555555.block1", PATH = "notes/block-column.md";
export const WHATS = ["nothing", "scrolled 30 down", "scrolled 56 up", "picture above 40 higher", "pane narrower", "text larger", "canvas switched", "scrolled out of sight", "ink of another pane widens it"] as const;
export type What = (typeof WHATS)[number];
export interface Raw {
	strokes: { id: string; tool: string; points: At[] }[];
	note: number;
	box: { width: number; height: number; locked: boolean };
	zoom: number;
	k: number;
	left: number;
	top: number;
	wide: number;
	drawn: boolean;
	bin: number;
	scroll: At;
	canvas: boolean;
}

const column = (): BlockColumnApi => (window as unknown as { blockColumn: BlockColumnApi }).blockColumn;
const reader = (): ReaderApi => (window as unknown as { reader: ReaderApi }).reader;
const overlay = (): any => [...instances][0]!;
const hit = () => blockHitFor(overlay().view, BLOCK);
const frames = async (n: number): Promise<void> => {
	for (let i = 0; i < n; i++) await new Promise<void>((r) => requestAnimationFrame(() => r()));
};
let last: Raw | null = null, scrolled = 0, canvas = false, far: string | null = null;

const moves = {
	raw(): Raw {
		const h = hit(), l = column().look(), page = liveBlockPage(BLOCK) ?? h!.pen!.page(), s = overlay().view.scrollDOM as HTMLElement;
		return (last = {
			strokes: page.strokes.map((q) => ({ id: q.id, tool: q.tool, points: q.points.map((p) => [p.x, p.y] as At) })),
			note: inlineInk.strokes(PATH).length,
			box: { width: page.blockBox!.width, height: page.blockBox!.height, locked: page.blockBox!.locked === true },
			zoom: l.layout?.zoom ?? last?.zoom ?? 1, k: l.k, left: l.dom?.l ?? NaN, top: l.dom?.t ?? NaN, wide: l.layout?.width ?? NaN,
			drawn: h !== null, bin: column().binAsked(), scroll: [s.scrollLeft, s.scrollTop], canvas: overlay().canvasMode === true,
		});
	},
	units([x, y]: At): At {
		const l = column().look(), k = l.layout!.zoom * l.k;
		return [(x - l.dom!.l) / k, (y - l.dom!.t) / k];
	},
	async happen(what: What): Promise<void> {
		const s = overlay().view.scrollDOM as HTMLElement;
		scrolled = s.scrollTop;
		if (what === "scrolled 30 down") s.scrollTop += 30;
		else if (what === "scrolled 56 up") s.scrollTop -= 56;
		else if (what === "scrolled out of sight") s.scrollTop += 4000;
		else if (what === "picture above 40 higher") await reader().higher(40);
		else if (what === "pane narrower") await column().paneWidth(560);
		else if (what === "text larger") await column().fontSize(20);
		else if (what === "canvas switched") {
			canvas = overlay().canvasMode === true;
			setScrollExpansionEnabled(!canvas);
		} else if (what === "ink of another pane widens it") {
			const h = hit()!, page = liveBlockPage(BLOCK) ?? h.pen!.page(), w = page.blockBox!.width;
			const points = Array.from({ length: 9 }, (_, i) => ({ x: w - 40 + i * 30, y: 150 + i, pressure: 0.5, t: i * 8 }));
			far = `far-${performance.now()}`;
			changeBlockStrokes(BLOCK, (list) => [...list, { id: far!, tool: "pen", color: "#0000ff", width: 2, createdAt: 1, points, bbox: computeBBox(points, 4) } as InkStroke], page, undefined, h.pen!.cap?.() ?? undefined, PATH);
		}
		await frames(6);
	},
	async back(what: What): Promise<void> {
		const s = overlay().view.scrollDOM as HTMLElement;
		if (what === "picture above 40 higher") await reader().higher(-40);
		else if (what === "pane narrower") await column().paneWidth(1400);
		else if (what === "text larger") await column().fontSize(16);
		else if (what === "canvas switched") setScrollExpansionEnabled(canvas);
		else if (what === "ink of another pane widens it" && far) {
			const id = far;
			changeBlockStrokes(BLOCK, (list) => list.filter((q) => q.id !== id), undefined, undefined, undefined, PATH);
			far = null;
		}
		s.scrollTop = scrolled;
		await frames(20);
	},
	far: () => far,
	shows(id: string): { painted: number; inPane: number; from: At; to: At; frame: number; pane: number } | null {
		const h = hit(), l = column().look(), q = (liveBlockPage(BLOCK) ?? h!.pen!.page()).strokes.find((w) => w.id === id);
		if (!h || !q || !l.layout || !l.dom) return null;
		const z = l.layout.zoom * l.k, all = Array.from(h.wrap.querySelectorAll("canvas")), at = q.points.map((v) => [l.dom!.l + v.x * z, l.dom!.t + v.y * z] as At);
		const painted = at.filter(([x, y]) => all.some((c) => {
			const r = c.getBoundingClientRect(), kx = c.width / r.width, ky = c.height / r.height, cx = Math.round((x - r.left) * kx), cy = Math.round((y - r.top) * ky);
			if (!(c.width > 0 && c.height > 0) || cx < 0 || cy < 0 || cx >= c.width || cy >= c.height) return false;
			const d = c.getContext("2d")!.getImageData(Math.max(0, cx - 2), Math.max(0, cy - 2), 5, 5).data;
			for (let i = 0; i < d.length; i += 4) if (d[i + 3]! > 60 && d[i]! > 150 && d[i + 1]! < 90) return true;
			return false;
		})).length;
		const inPane = at.filter(([x, y]) => x > l.pane.l && x < l.pane.r && y > l.pane.t && y < l.pane.b).length, whole = (v: At): At => [Math.round(v[0]), Math.round(v[1])];
		return { painted: +(painted / at.length).toFixed(2), inPane: +(inPane / at.length).toFixed(2), from: whole(at[0]!), to: whole(at.at(-1)!), frame: Math.round(l.frame!.r), pane: Math.round(l.pane.r) };
	},
	under: ([x, y]: At): string => document.elementsFromPoint(x, y).slice(0, 5).map((e) => `${e.tagName.toLowerCase()}.${String((e as HTMLElement).className).split(" ")[0]}`).join(" < "),
	now: () => ({ mode: overlay().mode as string, held: overlay().blockContact ? String(overlay().blockContact.constructor.name).replace(/^_/, "") : null, outside: overlay().outsidePage === true, active: overlay().router?.activePenId ?? null }),
};
export type MovesApi = typeof moves;
(window as unknown as { moves: MovesApi }).moves = moves;

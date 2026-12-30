import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { history, undo } from "@codemirror/commands";
import { Platform } from "obsidian";
import { getEraserRadiusPx, inlineInk, inkOverlayExtension, overlayForPath, setEraserWholeStrokes, setInlineEraserMode, setInlineTool, setScrollExpansionEnabled } from "../../src/inline/InkOverlay";
import { setPenInk } from "../../src/inline/PenInk";
import { installObsidianDom } from "./obsidianDom";
import { editorInfoField } from "./iphoneObsidianStub";
import { parsePage, serializePage } from "../../src/model/PageData";

/* eslint-disable @typescript-eslint/no-explicit-any */
installObsidianDom();
Object.assign(Platform, { isMobile: false, isDesktop: true, isIosApp: false, isAndroidApp: false, isDesktopApp: true, isMobileApp: false, isPhone: false, isTablet: false, isWin: true });

const PATH = "note.md", ids = new Map<string, string>(), files = new Map<string, string>();
const save = (id: string, page: any): void => void files.set(id, serializePage(page));
inlineInk.attachHost({
	readPageId: (p: string) => ids.get(p) ?? null,
	claimId: async (p: string, id: string) => { ids.set(p, id); return { pageId: id }; },
	loadSidecar: async (id: string) => (files.has(id) ? parsePage(files.get(id)!, id) : null),
	scheduleSidecar: save, scheduleSidecarNow: async (id: string, p: any) => save(id, p), notify: () => {},
} as any);

const frame = (): Promise<void> => new Promise(r => requestAnimationFrame(() => r()));
const frames = async (n: number): Promise<void> => { for (let i = 0; i < n; i++) await frame(); };
const pass = async (ms: number): Promise<void> => { for (const t = performance.now(); performance.now() - t < ms;) await frame(); };

let view: EditorView, o: any, start: { x: number; y: number; w: number; h: number }, target: any, wayOut: ReturnType<typeof outward> = null;
const all = (): any[] => [...inlineInk.strokes(PATH)];
const mark = (s: any): string => JSON.stringify([s.id, s.color, s.width, s.points.map((p: any) => [p.x, p.y])]);

const place = (w: { x: number; y: number }): { x: number; y: number } => {
	const c = o.container.getBoundingClientRect(), s = o.camera.worldToScreen(w.x, w.y);
	return { x: c.left + s.x * o.cssScale + o.inkInputPanX(), y: c.top + s.y * o.cssScale + o.inkInputPanY() };
};
function inkAt(at: { x: number; y: number }, r: number): number {
	let n = 0;
	for (const c of [o.committedCanvas, o.highlightCtx?.canvas, o.attachedLayer?.pen] as (HTMLCanvasElement | undefined)[]) {
		if (!c?.width || getComputedStyle(c).visibility === "hidden") continue;
		const b = c.getBoundingClientRect(), k = c.width / b.width, x0 = Math.max(0, Math.floor((at.x - r - b.left) * k)), y0 = Math.max(0, Math.floor((at.y - r - b.top) * k));
		const w = Math.min(c.width - x0, Math.ceil(2 * r * k)), h = Math.min(c.height - y0, Math.ceil(2 * r * k));
		if (!(w > 0 && h > 0)) continue;
		const d = c.getContext("2d")!.getImageData(x0, y0, w, h).data;
		for (let i = 3; i < d.length; i += 4) if (d[i]! > 0) n++;
	}
	return n;
}
function met(at: { x: number; y: number }): Map<string, boolean> {
	const out = new Map<string, boolean>(), r = place({ x: getEraserRadiusPx() / o.scale, y: 0 }).x - place({ x: 0, y: 0 }).x + 4;
	for (const s of all()) {
		const a = place(s.bbox), b = place({ x: s.bbox.x + s.bbox.width, y: s.bbox.y + s.bbox.height });
		if (a.x > at.x + r || b.x < at.x - r || a.y > at.y + r || b.y < at.y - r) continue;
		const line = s.points.map(place), inside: { x: number; y: number }[] = [];
		for (let i = 0; i < line.length; i++) {
			const p = line[i], q = line[i + 1] ?? p, n = Math.max(1, Math.ceil(Math.hypot(q.x - p.x, q.y - p.y)));
			for (let j = 0; j < n; j++) {
				const v = { x: p.x + (q.x - p.x) * j / n, y: p.y + (q.y - p.y) * j / n };
				if (Math.hypot(v.x - at.x, v.y - at.y) < r) inside.push(v);
			}
		}
		if (inside.length) out.set(s.id, inside.some(p => inkAt(p, 1.5) > 0));
	}
	return out;
}
const gap = (): boolean => !o.pinchPreview && !o.heldRaster && !!o.standIn && !o.extentRaster && inkAt(place(middle(target)), 40) === 0;
const middle = (s: any): { x: number; y: number } => s.points[Math.floor(s.points.length / 2)];
async function sharp(): Promise<void> { for (const t = performance.now(); (o.extentBuild || o.standIn || o.overscrollBounceReadout().active) && performance.now() - t < 30000;) await frame(); await frames(6); }

function pick(): any {
	const p = view.scrollDOM.getBoundingClientRect(), far = place({ x: start.x + start.w, y: start.y + start.h });
	return all().filter(s => s.tool === "pen").map(s => ({ s, a: place(s.bbox), b: place({ x: s.bbox.x + s.bbox.width, y: s.bbox.y + s.bbox.height }) }))
		.filter(({ a, b }) => (a.x > far.x + 50 || a.y > far.y + 50) && a.x > p.left + 60 && a.y > p.top + 60 && b.x < p.right - 220 && b.y < p.bottom - 60 && b.x - a.x > 25 && b.x - a.x < 160)
		.sort((q, r) => r.s.points.length - q.s.points.length || (q.s.id < r.s.id ? -1 : 1))[0]?.s;
}

function outward(): { from: { x: number; y: number }; step: { x: number; y: number } } | null {
	const e = { x: start.x + start.w, y: start.y + start.h }, p = view.scrollDOM.getBoundingClientRect(), ins: any[] = [], outs: any[] = [];
	for (const s of all()) if (s.tool === "pen") for (const q of s.points) {
		const past = Math.max(q.x - e.x, q.y - e.y), v = { x: q.x, y: q.y, id: s.id };
		if (past > -130 && past < -35 && q.x > start.x + 35 && q.y > start.y + 35) ins.push(v);
		else if (past > 30 && past < 110) outs.push(v);
	}
	const boxes = new Map<any, any[]>(), over = (a: any): any[] => {
		const r = getEraserRadiusPx() / o.scale + 4, m = 30;
		return boxes.get(a) ?? boxes.set(a, all().filter(s => s.points.some((q: any) => Math.hypot(q.x - a.x, q.y - a.y) < 2 * r)).map(s => ({ x0: s.bbox.x - m, y0: s.bbox.y - m, x1: s.bbox.x + s.bbox.width + m, y1: s.bbox.y + s.bbox.height + m }))).get(a)!;
	};
	let best: { from: any; step: any } | null = null, d = Infinity;
	for (const a of ins) for (const b of outs) {
		const step = { x: b.x - a.x, y: b.y - a.y }, l = Math.hypot(step.x, step.y), end = place({ x: a.x + 5 * step.x, y: a.y + 5 * step.y });
		if (a.id === b.id || l >= d || end.x > p.right - 60 || end.y > p.bottom - 60 || end.x < p.left + 60 || end.y < p.top + 60) continue;
		if (over(a).some(q => b.x > q.x0 && b.x < q.x1 && b.y > q.y0 && b.y < q.y1)) continue;
		d = l;
		best = { from: { x: a.x, y: a.y }, step };
	}
	return best;
}

async function fingers(from: number, to: number[], f: { x: number; y: number }): Promise<void> {
	o.pinch("start", 1, f);
	for (const z of to) { o.pinch("move", z / from, f); await frames(2); }
	await pass(100);
	o.pinch("end", to[to.length - 1]! / from, f);
}
const corner = (): { x: number; y: number } => { const r = view.scrollDOM.getBoundingClientRect(); return { x: r.left + 40, y: r.top + 40 }; };
const WALKS: Record<string, number[][]> = { fingers: [[0.89, 0.8, 0.57]], third: [[0.89, 0.8], [0.84, 0.9], [0.72, 0.57]] };

(window as any).rubber = {
	async mount(ink: string, id: string, w: number, h: number, text: string, whole: boolean, attach: boolean) {
		setPenInk(true); setScrollExpansionEnabled(true); setInlineTool("pen"); setEraserWholeStrokes(whole);
		files.set(id, ink); ids.set(PATH, id);
		const pane = document.body.appendChild(document.createElement("div"));
		pane.className = "markdown-source-view mod-cm6";
		pane.style.cssText = `position:relative;margin-left:300px;margin-top:20px;width:${w}px;height:${h}px;overflow:hidden`;
		view = new EditorView({ parent: pane, state: EditorState.create({ doc: text, extensions: [history(), EditorView.lineWrapping,
			(editorInfoField as any).init(() => ({ app: { commands: { executeCommandById: () => false } }, file: { path: PATH }, editor: {} })), inkOverlayExtension(),
			EditorView.theme({ "&": { width: `${w}px`, height: `${h}px` }, ".cm-scroller": { overflowY: "auto", overflowX: "hidden" } })] }) });
		const sizer = document.createElement("div"), holder = document.createElement("div");
		sizer.className = "cm-sizer"; holder.className = "cm-contentContainer";
		view.contentDOM.parentElement!.insertBefore(sizer, view.contentDOM); sizer.appendChild(holder); holder.appendChild(view.contentDOM);
		for (let i = 0; i < 200 && all().length === 0; i++) await frame();
		await frames(12);
		o = overlayForPath(PATH);
		o.updateExtent(true); await frames(12); await sharp();
		const cam = o.lastPaintCam;
		start = { x: cam.x, y: cam.y, w: o.cssWidth / cam.zoom, h: o.cssHeight / cam.zoom };
		await pass(1200);
		o.commitCameraScale(0.57, { left: 0, top: 0 }); await frames(12); await sharp(); await pass(1200);
		target = pick();
		wayOut = outward();
		let attached = 0;
		if (attach && target) {
			o.selection.selectExactly([target.id]); await frames(4);
			o.attachSelected();
			for (let i = 0; i < 60 && inlineInk.attachments(PATH).length === 0; i++) await frame();
			attached = inlineInk.attachments(PATH).length;
			o.selection.clear(); await frames(4);
		}
		o.commitCameraScale(1, { left: 0, top: 0 }); await frames(12); o.scheduleRepaint("other"); await frames(12); await sharp(); await pass(1200);
		setInlineEraserMode(true); await frames(8); await sharp();
		return { strokes: all().length, target: target?.id ?? null, attached, zoom: o.cssScale };
	},
	async rub(how: string, late: boolean, ms: number, out5: boolean) {
		if (how === "bar") o.zoomNoteBy(0.57);
		else {
			let from = 1;
			for (const to of WALKS[how]!) {
				if (from !== 1) await frame();
				await fingers(from, to, corner());
				from = to[to.length - 1]!;
			}
		}
		const lifted = performance.now();
		if (late) await pass(2500);
		else for (let i = 0, n = 0; i < 60 && n < 3; i++) { await frame(); n = gap() ? n + 1 : 0; }
		target = all().find(s => s.id === target.id);
		const way = out5 ? wayOut : null, at = place(way ? way.from : middle(target)), before = all().map(s => ({ id: s.id, mark: mark(s) }));
		const next = (i: number): { x: number; y: number } => (way ? place({ x: way.from.x + Math.min(i, 5) * way.step.x, y: way.from.y + Math.min(i, 5) * way.step.y }) : { x: at.x + 20 * Math.sin(i / 3), y: at.y });
		const out = { gap: gap(), way: way !== null, scale: o.dpr, shown: inkAt(at, 40), nextShown: inkAt(next(1), 12), began: Math.round(performance.now() - lifted), unseen: [] as string[], firstGone: null as number | null, inkBack: null as number | null, goneAtFirst: 0, taken: 0, up: 0, undone: false, missing: 0, changed: 0, added: 0 };
		const down = performance.now();
		const pen = (type: string, { x, y }: { x: number; y: number }, pressed: number): void => {
			const seen = met({ x, y }), had = all();
			(document.elementFromPoint(x, y) ?? view.scrollDOM).dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: "pen", pointerId: 932, isPrimary: true, clientX: x, clientY: y, buttons: pressed, button: type === "pointermove" ? -1 : 0, pressure: pressed ? 0.5 : 0 }));
			const now = new Set(all().map(s => s.id)), gone = had.filter(s => !now.has(s.id));
			if (type === "pointerdown") out.goneAtFirst = gone.length;
			if (gone.length && out.firstGone === null) out.firstGone = Math.round(performance.now() - down);
			for (const s of gone) if (seen.get(s.id) !== true) out.unseen.push(s.id);
		};
		pen("pointermove", at, 0);
		pen("pointerdown", at, 1);
		for (let i = 1; performance.now() - down < ms; i++) {
			await frame();
			if (out.inkBack === null && inkAt(place(middle(target)), 40) > 0) out.inkBack = Math.round(performance.now() - down);
			pen("pointermove", next(i), 1);
		}
		out.up = Math.round(performance.now() - down);
		pen("pointerup", next(1), 0);
		await frames(4);
		const left = new Set(all().map(s => s.id));
		out.taken = before.filter(s => !left.has(s.id)).length;
		await sharp();
		out.undone = undo(view);
		await frames(12);
		const now = new Map(all().map(s => [s.id, mark(s)]));
		out.missing = before.filter(s => !now.has(s.id)).length;
		out.changed = before.filter(s => now.has(s.id) && now.get(s.id) !== s.mark).length;
		out.added = now.size - before.length + out.missing;
		return out;
	},
};

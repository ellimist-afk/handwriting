import "./panBakeRepaintPage";
import { inlineInk, overlayForPath } from "../../src/inline/InkOverlay";
import { parsePage } from "../../src/model/PageData";

(window as any).panBake.boxAgree = () => {
	const o: any = overlayForPath("Untitled 1.md");
	const view = o.view, path = o.filePath(), doc = view.state.doc, layout = o.lineLayout();
	const src = inlineInk.strokes(path) as any[];
	const anchored = new Map<number, string[]>();
	for (const s of src) {
		const n = s.lineAnchor?.line;
		if (n === undefined) continue;
		const ids = anchored.get(n) ?? [];
		ids.push(s.id);
		anchored.set(n, ids);
	}
	const vp = view.viewport, first = doc.lineAt(vp.from).number, last = doc.lineAt(vp.to).number;
	const stored: Map<number, number> = o.lineAnchors.boxTops;
	const screen = o.cssScale * o.fontZoom;
	const lines = [...anchored.keys()].sort((a, b) => a - b).map(n => {
		const hm = layout ? layout.lineTop(n) / layout.pxPerWorld : NaN, box = stored.get(n);
		const strokes = anchored.get(n)!.map(id => src.find(s => s.id === id));
		const dys = strokes.map(s => o.lineAnchorDy(s) as number);
		const inkGap = box === undefined ? null : Math.max(...strokes.map((s, i) => Math.abs(s.lineAnchor.top + dys[i]! - box)));
		return { n, drawn: n >= first && n <= last, hm, box: box ?? null, gapPx: box === undefined ? null : (box - hm) * screen,
			dy: [Math.min(...dys), Math.max(...dys)], inkGap };
	});
	const content = view.contentDOM as HTMLElement, rect = content.getBoundingClientRect();
	return { cssScale: o.cssScale, scaleY: view.scaleY, fontZoom: o.fontZoom, boxH: rect.height, layoutH: content.offsetHeight,
		rendered: rect.height / content.offsetHeight, devicePerWorld: o.camera.snapshot.zoom * (o.committedBacking ?? 0),
		drawn: [first, last], docLines: doc.lines,
		anchored: [...anchored.values()].reduce((a, ids) => a + ids.length, 0), boxCounts: { ...o.lineAnchors.boxCounts }, lines };
};

const frames = async (n: number) => { for (let i = 0; i < n; i++) await new Promise<void>(r => requestAnimationFrame(() => r())); };

(window as any).panBake.down = async () => {
	const view = (overlayForPath("Untitled 1.md") as any).view, s = view.scrollDOM as HTMLElement;
	const there = () => { const c = view.coordsAtPos(view.state.doc.length), p = s.getBoundingClientRect(); return !!c && c.top >= p.top && c.bottom <= p.bottom; };
	let steps = 0;
	for (; steps < 60 && !there(); steps++) { s.scrollTop += 300; await frames(6); }
	return { steps, there: there() };
};
(window as any).panBake.up = async () => { (overlayForPath("Untitled 1.md") as any).view.scrollDOM.scrollTop = 0; await frames(12); };

(window as any).panBake.tied = (sidecar: string, pageId: string) => {
	const o: any = overlayForPath("Untitled 1.md"), layout = o.lineLayout(), rows = o.view.state.doc.lines as number;
	const tops = Array.from({ length: rows }, (_, i) => (layout.lineTop(i + 1) as number) / layout.pxPerWorld), end = 2 * tops[rows - 1]! - tops[rows - 2]!;
	const came = new Map((parsePage(sidecar, pageId).data.strokes as any[]).map(s => [s.id, JSON.stringify(s.points)]));
	const is = { end, over: 0, without: 0, other: 0, off: 0, moved: 0, under: 0, edge: 0, changed: 0, stuck: o.lineAnchors.stuck };
	const now = inlineInk.strokes(o.filePath()) as any[];
	for (const s of now) {
		if (came.get(s.id) !== JSON.stringify(s.points)) is.changed++;
		came.delete(s.id);
		const y = s.bbox.y as number, a = s.lineAnchor;
		if (Math.abs(y - end) <= 0.5) { is.edge++; continue; }
		if (y > end) { if (a) is.under++; continue; }
		is.over++;
		if (!a) { is.without++; continue; }
		const n = Math.max(1, tops.filter(t => t <= y).length), near = (m: number) => m >= 1 && m <= rows && a.line === m && Math.abs(tops[Math.max(n, m) - 1]! - y) <= 0.5;
		if (a.line !== n && !near(n - 1) && !near(n + 1)) is.other++;
		const dy = o.lineAnchorDy(s) as number;
		is.off = Math.max(is.off, Math.abs(a.top + dy - tops[a.line - 1]!)); is.moved = Math.max(is.moved, Math.abs(dy));
	}
	is.changed += came.size;
	return is;
};


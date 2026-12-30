import { emptyPage, parsePage, serializePage } from "../../src/model/PageData";
import { inlineInk, overlayForPath } from "../../src/inline/InkOverlay";
import "./zoomLiftPage";

const PATH = "notes/zoom-centre.md", ID = "0a1b2c3d-0000-4000-8000-0000000000aa", w = window as any;

w.openAnew = async (text: string, strokes: string, row: number, part: number): Promise<{ line: number | null; off: number | null }> => {
	await w.zc.mount({ text, theme: "stock", readable: false, gutter: false, blocks: true, paneX: 60, paneW: 1300, paneH: 840 });
	await w.zl.drawBlocks();
	const saved = parsePage(serializePage({ ...emptyPage(ID), surface: "inline", strokes: JSON.parse(strokes) }), ID).data.strokes, o = overlayForPath(PATH) as any, v = o.view;
	inlineInk.applyAdd(PATH, saved);
	o.scheduleRepaint();
	for (let i = 0; i < 4; i++) { v.scrollDOM.scrollTop = v.lineBlockAt(v.state.doc.line(row).from).top / v.scaleY - 200; await w.zc.quiet(); }
	const el = (Array.from(v.contentDOM.children) as HTMLElement[]).find((c) => !c.classList.contains("cm-gap") && v.state.doc.lineAt(v.posAtDOM(c)).number === row)!, r = el.getBoundingClientRect(), ink = w.zc.inkNear({ l: 0, t: 0, r: innerWidth, b: innerHeight }, 0);
	return { line: saved[0]?.lineAnchor?.line ?? null, off: ink ? (ink.t + ink.b) / 2 - r.top - part * r.height : null };
};

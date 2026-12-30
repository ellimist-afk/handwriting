import "./zoomLiftPage";
import { inlineInk, overlayForPath } from "../../src/inline/InkOverlay";
import { applyImageChange } from "../../src/images/NoteImageStore";

export type Frame = { t: number; across: number; top: number; foot: number; held: boolean; live: boolean; k: number; scroll: number; words: number | null; ink: number | null | undefined };
const PATH = "notes/zoom-centre.md";
const O = (): any => overlayForPath(PATH);
const pieces = (): HTMLElement[] => Array.from(O().view.contentDOM.children as HTMLCollectionOf<HTMLElement>);
let mark = -1, near = 0, begun = false, live = false;
function words(): number | null {
	const v = O().view;
	if (mark < 0) return null;
	const el = pieces().find(b => !b.classList.contains("cm-gap") && v.posAtDOM(b) === mark);
	return el ? el.getBoundingClientRect().top : v.documentTop + v.lineBlockAt(mark).top;
}
function ink(y: number, reach = 60): number | null {
	const pane = O().view.scrollDOM.getBoundingClientRect();
	let least = Infinity, most = -Infinity;
	for (const c of Array.from(document.querySelectorAll("canvas"))) {
		const r = c.getBoundingClientRect(), css = getComputedStyle(c);
		if (c.width < 2 || r.width < 2 || css.visibility === "hidden" || css.display === "none" || css.opacity !== "1") continue;
		const sx = c.width / r.width, sy = c.height / r.height, x0 = Math.max(0, Math.floor((pane.left - r.left) * sx)), y0 = Math.max(0, Math.floor((Math.max(pane.top, y - reach) - r.top) * sy));
		const w = Math.min(c.width, Math.ceil((pane.right - r.left) * sx)) - x0, h = Math.min(c.height, Math.ceil((Math.min(pane.bottom, y + reach) - r.top) * sy)) - y0;
		if (w < 1 || h < 1) continue;
		const d = c.getContext("2d")!.getImageData(x0, y0, w, h).data;
		for (let i = 0; i < d.length; i += 4) if (d[i + 3]! > 20 && d[i]! > 180 && d[i + 1]! < 60 && d[i + 2]! < 60) { const at = r.top + (y0 + Math.floor(i / 4 / w)) / sy; least = Math.min(least, at); most = Math.max(most, at + 1 / sy); }
	}
	return most > least ? (least + most) / 2 : null;
}
function now(): Frame {
	const o = O(), v = o.view, pane = v.scrollDOM.getBoundingClientRect(), text = v.contentDOM.getBoundingClientRect();
	const top = Math.max(pane.top, v.documentTop), foot = Math.min(pane.bottom, v.documentTop + v.lineBlockAt(v.state.doc.length).bottom), bare = [0, 0];
	for (const gap of pieces()) if (gap.classList.contains("cm-gap")) { const r = gap.getBoundingClientRect(); bare[r.top <= top ? 0 : 1]! += Math.max(0, Math.min(r.bottom, foot) - Math.max(r.top, top)); }
	const starts = !!o.pinchAnchor && !begun, landed = live && !o.pinchPreview;
	begun = !!o.pinchAnchor; live = !!o.pinchPreview;
	return {
		t: performance.now(), across: Math.max(0, Math.min(text.right, pane.right) - Math.max(text.left, pane.left)), top: Math.round(bare[0]!), foot: Math.round(bare[1]!),
		held: !!o.measureHold, live, k: o.pinchScaleNow, scroll: v.scrollDOM.scrollTop, words: words(), ink: near && (starts || landed) ? ink(near) : undefined,
	};
}
const frames: Frame[] = [], box = document.body.appendChild(document.createElement("div"));
box.style.cssText = "position:fixed;left:0;top:0;width:1px;height:1px;pointer-events:none";
let watching = false;
new ResizeObserver(() => { if (watching) frames.push(now()); }).observe(box);
const turn = () => { requestAnimationFrame(turn); if (watching) box.style.width = box.style.width === "1px" ? "2px" : "1px"; };
requestAnimationFrame(turn);

const looks: number[] = [];
(window as any).zb = {
	now, ink, looks,
	watch(on: boolean) { if (on) frames.length = 0; watching = on; },
	frames() { return frames; },
	countLooks() { const o = O(), was = o.measureOutOfPane; o.measureOutOfPane = function (...a: unknown[]) { const t = performance.now(), r = was.apply(this, a); if (a[1] === true) looks.push(performance.now() - t); return r; }; },
	inkBy(y: number) { near = y; },
	follow(y: number, attached = false) {
		const v = O().view, far = (el: HTMLElement) => { const r = el.getBoundingClientRect(); return Math.max(r.top - y, y - r.bottom, 0); };
		mark = attached ? v.state.doc.lineAt((inlineInk.attachments(PATH) as any[]).at(-1).target.from).from : v.posAtDOM(pieces().filter(b => b.classList.contains("cm-line") && b.textContent).sort((a, b) => far(a) - far(b))[0]!);
		return words()!;
	},
	putPicture() {
		if (!applyImageChange(inlineInk.record(PATH), { before: [], after: [{ id: "loose", x: 60, y: 40, width: 120, height: 90, z: 0 }] })) throw new Error("the picture was refused");
		O().updateExtent(true); O().scheduleRepaint();
	},
	scrolled(by: number) { O().view.scrollDOM.scrollTop += by; },
	saved() { return JSON.stringify([(inlineInk.strokes(PATH) as any[]).map(s => [s.id, s.points, s.width, s.color]), (inlineInk.attachments(PATH) as any[]).map(a => [a.strokeIds, a.target?.from])]); },
};

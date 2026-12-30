import "./zoomCentrePage";
import { overlayForPath } from "../../src/inline/InkOverlay";

const PATH = "notes/zoom-centre.md";
const frame = () => new Promise<void>(r => requestAnimationFrame(() => r()));
const O = (): any => overlayForPath(PATH);
type Op = { r?: number; dx?: number; dy?: number };
let pointer = 700;

function middleTop(el: HTMLElement): number {
	const box = el.getBoundingClientRect(), editor = O().view.dom;
	let slant = 0;
	for (let at: HTMLElement | null = el; at && at !== editor; at = at.parentElement) { const form = getComputedStyle(at).transform; if (form !== "none") slant += new DOMMatrix(form).b; }
	return box.top + Math.abs(slant) * box.width / 2;
}
function track(x: number, y: number): () => { x: number; y: number } {
	const content = O().view.contentDOM as HTMLElement, s = content.getBoundingClientRect();
	const u = (x - s.left) / s.width, v = (y - middleTop(content)) / s.width;
	return () => { const r = content.getBoundingClientRect(); return { x: r.left + u * r.width, y: middleTop(content) + v * r.width }; };
}
function trackLine(y: number): () => number | null {
	const content = O().view.contentDOM as HTMLElement, lines = () => Array.from(content.querySelectorAll<HTMLElement>(":scope > .cm-line"));
	let el = lines().find(l => { const r = l.getBoundingClientRect(); return !!l.textContent && y >= r.top && y < r.bottom; });
	const words = el?.textContent;
	return () => {
		if (!words) return null;
		if (!el?.isConnected || el.textContent !== words) el = lines().find(l => l.textContent === words);
		return el ? middleTop(el) : null;
	};
}

(window as any).zn = {
	async scroll(top: number, left?: number) {
		const s = O().view.scrollDOM as HTMLElement;
		s.scrollTop = top;
		if (left !== undefined) s.scrollLeft = Math.round((s.scrollWidth - s.clientWidth) * left);
		for (let i = 0; i < 20; i++) await frame();
		return [s.scrollLeft, s.scrollTop];
	},
	async run(kind: "wheel" | "touch", ops: Op[], x: number, y: number, rest = 60) {
		const o = O(), s = o.view.scrollDOM as HTMLElement, router = o.router, id = pointer += 2, rows: any[] = [];
		let at = track(x, y), line = trackLine(y), spread = 300, live = kind === "wheel";
		const read = (ph: string) => {
			const p = at(), page = s.querySelector(".handwriting-regular-page")?.getBoundingClientRect(), box = s.getBoundingClientRect(), g = o.dragGateReadout();
			rows.push({ ph, k: o.pinchScaleNow, f: [x, y], p: [p.x, p.y], line: line(), page: page ? [page.left, page.top, page.right, page.bottom] : null, pane: [box.left, box.top, box.left + s.clientWidth * o.cssScale, box.bottom],
				scroll: [s.scrollLeft, s.scrollTop], pan: [o.panX(), o.panY()], drag: g.dragFrame, bounce: !!o.bounceState });
		};
		const contacts = () => { router.touchPos.set(id, { x: x - spread / 2, y }); router.touchPos.set(id + 1, { x: x + spread / 2, y }); };
		const ev = (type: string) => new PointerEvent(type, { pointerId: id + 1, pointerType: "touch" });
		if (kind === "touch") { contacts(); router.beginPinch(ev("pointerdown")); }
		read("start");
		for (const op of ops) {
			x += op.dx ?? 0; y += op.dy ?? 0;
			if (kind === "wheel") {
				const r = op.r ?? 1;
				if (r !== 1) s.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, ctrlKey: true, deltaMode: 0, clientX: x, clientY: y,
					deltaY: -Math.log(r) / (Math.abs(Math.log(r)) >= 0.1 ? 0.002 : 0.005) }));
			} else {
				spread *= op.r ?? 1;
				contacts(); router.updatePinch(ev("pointermove"));
				if (!live) { live = !!router.pinchLive; at = track(x, y); line = trackLine(y); rows.length = 0; read("start"); }
			}
			await frame();
			if (live) read("live");
		}
		if (kind === "touch") {
			const last = rows.at(-1);
			requestAnimationFrame(() => { const p = at(); last.lifted = [p.x, p.y, line()]; });
			router.endPinch(ev("pointerup"), { x, y }); router.touchPos.clear();
		}
		for (let i = 0; i < rest; i++) { await frame(); read(o.pinchPreview ? "quiet" : "rest"); }
		return rows;
	},
};

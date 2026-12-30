import "./zoomCentrePage";
import { overlayForPath } from "../../src/inline/InkOverlay";

const frame = () => new Promise<void>(r => requestAnimationFrame(() => r()));
const O = (): any => overlayForPath("notes/zoom-centre.md");
type Step = { dx: number; dy: number };
let pointer = 1200;

(window as any).sg = {
	async run(kind: "wheel" | "finger", closing: number[], x: number, y: number, wait: number, steps: Step[], rest = 50) {
		const o = O(), s = o.view.scrollDOM as HTMLElement, router = o.router, id = pointer += 3, rows: any[] = [];
		const content = o.view.contentDOM as HTMLElement, asked = { x: 0, y: 0 };
		const read = (ph: string) => {
			const c = content.getBoundingClientRect(), box = s.getBoundingClientRect(), page = s.querySelector(".handwriting-regular-page")?.getBoundingClientRect();
			rows.push({ ph, k: o.pinchScaleNow, p: [c.left, c.top], f: [asked.x, asked.y], page: page ? [page.left, page.top, page.right, page.bottom] : null,
				pane: [box.left, box.top, box.left + s.clientWidth * o.cssScale, box.bottom], scroll: [s.scrollLeft, s.scrollTop], pan: [o.panX(), o.panY()], bounce: !!o.bounceState });
		};
		let spread = 300;
		const touch = (type: string, pointerId: number, at = { x, y }) => new PointerEvent(type, { pointerId, pointerType: "touch", clientX: at.x, clientY: at.y });
		const contacts = () => { router.touchPos.set(id, { x: x - spread / 2, y }); router.touchPos.set(id + 1, { x: x + spread / 2, y }); };
		contacts(); router.beginPinch(touch("pointerdown", id + 1));
		for (const r of closing) { spread *= r; contacts(); router.updatePinch(touch("pointermove", id + 1)); await frame(); }
		read("live");
		router.endPinch(touch("pointerup", id + 1), { x, y }); router.touchPos.clear();
		for (let i = 0; i < wait; i++) { await frame(); read("glide"); }
		if (kind === "wheel") {
			for (const { dx, dy } of steps) {
				asked.x += dx; asked.y += dy;
				s.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaMode: 0, deltaX: -dx, deltaY: -dy, clientX: x, clientY: y }));
				await frame(); read("scroll");
			}
		} else {
			const at = { x: 600, y: 400 }, move = () => router.assistMove(touch("pointermove", id + 2, at));
			router.beginAssist(touch("pointerdown", id + 2, at));
			for (const { dx, dy } of steps) { asked.x += dx; asked.y += dy; at.x += dx; at.y += dy; move(); await frame(); read("scroll"); }
			for (let i = 0; i < 14; i++) { move(); await frame(); read("held"); }
			router.endAssist(touch("pointerup", id + 2, at));
		}
		for (let i = 0; i < rest; i++) { await frame(); read("rest"); }
		return rows;
	},
};

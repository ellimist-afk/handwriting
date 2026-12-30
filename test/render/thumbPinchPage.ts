import "./zoomCentrePage";
import { overlayForPath } from "../../src/inline/InkOverlay";

const O = (): any => overlayForPath("notes/zoom-centre.md");
type Tape = { t0: number; penAgo: number; path: { t: number; id: number; x: number; y: number; down: boolean }[]; touches: { t: number; type: string; id: number; w: number; h: number; guard: string; action: string }[]; pinch: { t: number; phase: string; spread: number; k: number }[]; frames: { t: number; k: number; live: boolean; top: number }[] };
let tape: Tape = { t0: 0, penAgo: Infinity, path: [], touches: [], pinch: [], frames: [] }, live = false, hooked = false;
const down = new Map<number, { x: number; y: number }>();
const now = () => performance.now() - tape.t0;
const spread = () => { const [a, b] = [...down.values()]; return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0; };

(window as any).tp = {
	hook() {
		if (hooked) return;
		hooked = true;
		const o = O(), router = o.router, s = o.view.scrollDOM as HTMLElement;
		for (const type of ["pointerdown", "pointermove", "pointerup", "pointercancel"]) window.addEventListener(type, ev => {
			const e = ev as PointerEvent;
			if (e.pointerType !== "touch") return;
			if (type === "pointerdown" || type === "pointermove") {
				down.set(e.pointerId, { x: e.clientX, y: e.clientY });
				tape.path.push({ t: now(), id: e.pointerId, x: e.clientX, y: e.clientY, down: type === "pointerdown" });
			}
			if (type !== "pointermove") tape.touches.push({ t: now(), type, id: e.pointerId, w: e.width, h: e.height, guard: router.manip.current, action: getComputedStyle(s).touchAction });
			if (type === "pointerup" || type === "pointercancel") queueMicrotask(() => down.delete(e.pointerId));
		}, true);
		const said = router.cb.onPinch;
		router.cb.onPinch = (phase: string, ratio: number, c: unknown) => {
			live = phase !== "end";
			const last = tape.pinch.at(-1);
			if (phase === "move" && last?.phase === "move") Object.assign(last, { t: now(), spread: spread() });
			else tape.pinch.push({ t: now(), phase, spread: spread(), k: o.pinchScaleNow });
			said(phase, ratio, c);
		};
		const frame = () => { tape.frames.push({ t: now(), k: o.pinchScaleNow, live, top: s.scrollTop }); if (tape.frames.length > 2000) tape.frames.splice(0, 500); requestAnimationFrame(frame); };
		requestAnimationFrame(frame);
	},
	async place(k: number) {
		const o = O(), zc = (window as any).zc, s = o.view.scrollDOM as HTMLElement;
		if (Math.abs(o.pinchScaleNow - k) > 1e-6) await zc.zoom(k);
		s.scrollTop = Math.round((s.scrollHeight - s.clientHeight) * 0.4);
		await zc.quiet();
		return { k: o.pinchScaleNow as number, guard: o.router.manip.current as string };
	},
	async select(x: number, y: number) {
		const o = O(), zc = (window as any).zc, router = o.router;
		const { ids } = await zc.pen([[x - 60, y - 40], [x, y + 40], [x + 60, y - 40]]);
		o.selection.selectExactly(ids);
		o.redrawSelectionUI();
		await zc.quiet();
		router.refreshRect();
		return { count: ids.length as number, takes: !!router.cb.claimTouch(router.sampleFrom(new PointerEvent("pointerdown", { pointerType: "touch", clientX: x, clientY: y }))) };
	},
	ink() { const bytes = (window as any).zc.inkBytes() as string; return { bytes, points: (JSON.parse(bytes)[0]?.points ?? []).map((p: { x: number; y: number }) => [p.x, p.y]) as number[][] }; },
	start() { tape = { t0: performance.now(), penAgo: performance.now() - O().router.penHoverAt, path: [], touches: [], pinch: [], frames: [] }; live = false; down.clear(); },
	read() { const o = O(); return { ...tape, k: o.pinchScaleNow as number, top: o.view.scrollDOM.scrollTop as number, held: o.router.touchPos.size + o.router.guardTouches.size + o.router.swallowedTouches.size }; },
};

import "./scrollColumnAnchorPage";
import { overlayForPath, setScrollExpansionEnabled } from "../../src/inline/InkOverlay";
import { setCanvasNoteOverrideForTest, type CanvasNoteOverride } from "../../src/inline/CanvasNoteOverride";

const PATH = "scroll-anchor-tear.md";
const frame = () => new Promise<void>(r => requestAnimationFrame(() => r()));

type Read = { k: number; preview: boolean; busy: boolean; canvas: boolean; scrollLeft: number; scrollTop: number; allowance: number };

function overlay(): any {
	const o = overlayForPath(PATH) as any;
	if (!o) throw new Error("no overlay mounted at " + PATH);
	return o;
}

function read(): Read {
	const o = overlay();
	return { k: o.pinchScaleNow, preview: !!o.pinchPreview, busy: !!o.getNoteViewportState().busy, canvas: !!o.canvasModeOn?.(), scrollLeft: o.view.scrollDOM.scrollLeft, scrollTop: o.view.scrollDOM.scrollTop, allowance: o.router?.cb?.overscrollAllowancePx?.() ?? Number.NaN };
}

const overrides = new Map<string, boolean>();
const listeners = new Set<(path: string) => void>();
const fake = {
	canvasForNote: (path: string | null, globalDefault: boolean) => (path !== null && overrides.has(path) ? overrides.get(path)! : globalDefault),
	onChanged: (l: (path: string) => void) => { listeners.add(l); return () => { listeners.delete(l); }; },
};

async function pinchTo(to: number, steps: number, cx: number, cy: number): Promise<Read[]> {
	const o = overlay(), router = o.router, from = o.pinchScaleNow as number;
	const setTouch = (spread: number) => { router.touchPos.set(861, { x: cx - spread / 2, y: cy }); router.touchPos.set(862, { x: cx + spread / 2, y: cy }); };
	const ev = (type: string) => new PointerEvent(type, { pointerId: 862, pointerType: "touch" });
	const startSpread = 300, endSpread = startSpread * to / from;
	const rows: Read[] = [];
	setTouch(startSpread); router.beginPinch(ev("pointerdown"));
	for (let i = 1; i <= steps; i++) {
		setTouch(startSpread + (endSpread - startSpread) * i / steps);
		router.updatePinch(ev("pointermove"));
		await frame();
		rows.push(read());
	}
	router.endPinch(ev("pointerup"), { x: cx, y: cy });
	router.touchPos.clear();
	for (let j = 0; j < 40; j++) { await frame(); rows.push(read()); if (!rows[rows.length - 1]!.preview) break; }
	return rows;
}

function twoFingerContacts(cx: number, cy: number): { touches: number; guarded: number; watched: number; touchAction: string; pinchCalls: number } {
	const o = overlay(), router = o.router;
	const el: HTMLElement = router.scrollEl;
	let pinchCalls = 0;
	router.pinchStartSpread = 0;
	const realOnPinch = router.cb.onPinch;
	router.cb.onPinch = (...args: unknown[]) => { pinchCalls++; return realOnPinch.apply(router.cb, args); };
	try {
		const down = (pointerId: number, x: number) => el.dispatchEvent(new PointerEvent("pointerdown", {
			pointerId, pointerType: "touch", isPrimary: pointerId === 861, clientX: x, clientY: cy,
			bubbles: true, cancelable: true, pressure: 0,
		}));
		down(861, cx - 150);
		down(862, cx + 150);
		return {
			touches: router.touchPos.size, guarded: router.guardTouches.size,
			watched: router.pinchStartSpread, touchAction: el.style.touchAction, pinchCalls,
		};
	} finally {
		router.cb.onPinch = realOnPinch;
		router.touchPos.clear();
		router.guardTouches.clear();
	}
}


(window as any).canvasMode = {
	read,
	setGlobal(on: boolean) { setScrollExpansionEnabled(on); return read(); },
	install() { setCanvasNoteOverrideForTest(fake as unknown as CanvasNoteOverride); return true; },
	setOverride(choice: boolean | null) {
		if (choice === null) overrides.delete(PATH); else overrides.set(PATH, choice);
		for (const l of listeners) l(PATH);
		return read();
	},
	apply() { overlay().applyCanvasMode(); return read(); },
	pinchTo,
	twoFingerContacts,
	zoomBy(factor: number) { const accepted = overlay().zoomNoteBy(factor); return { accepted, after: read() }; },
	async settle(n: number) { for (let i = 0; i < n; i++) await frame(); return read(); },
};

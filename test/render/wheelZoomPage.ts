import "./scrollColumnAnchorPage";
import * as Overlay from "../../src/inline/InkOverlay";

const overlayForPath = Overlay.overlayForPath;
const setCanvas = (on: boolean): void => Overlay.setScrollExpansionEnabled(on);

const PATH = "scroll-anchor-tear.md";
const frame = () => new Promise<void>(r => requestAnimationFrame(() => r()));

type Rect = { left: number; top: number; width: number };
type Read = {
	k: number;
	preview: boolean;
	give: boolean;
	zoom: number;
	counter: string;
	fontPx: string;
	rect: Rect;
};

function overlay(): any {
	const o = overlayForPath(PATH) as any;
	if (!o) throw new Error("no overlay mounted at " + PATH);
	return o;
}

function rectOf(o: any): Rect {
	const r = (o.view.contentDOM as HTMLElement).getBoundingClientRect();
	return { left: r.left, top: r.top, width: r.width };
}

function read(): Read {
	const o = overlay();
	const zoom = o.getNoteViewportState().zoom as number;
	return {
		k: o.pinchScaleNow,
		preview: !!o.pinchPreview,
		give: !!o.pinchGive,
		zoom,
		counter: `${Number((zoom * 100).toPrecision(3))}%`,
		fontPx: getComputedStyle(o.view.contentDOM as HTMLElement).fontSize,
		rect: rectOf(o),
	};
}

function wheel(dy: number, cx: number, cy: number, deltaMode = 0): boolean {
	const o = overlay();
	const e = new WheelEvent("wheel", {
		bubbles: true,
		cancelable: true,
		ctrlKey: true,
		deltaY: dy,
		deltaMode,
		clientX: cx,
		clientY: cy,
	});
	(o.view.scrollDOM as HTMLElement).dispatchEvent(e);
	return e.defaultPrevented;
}

async function watch(maxFrames: number): Promise<Read[]> {
	const rows: Read[] = [];
	for (let j = 0; j < maxFrames; j++) {
		await frame();
		const r = read();
		rows.push(r);
		const easing = !!(overlay().overscrollBounceReadout && overlay().overscrollBounceReadout().active);
		if (!r.preview && !r.give && !easing) break;
	}
	return rows;
}

(window as any).wheelZoom = {
	read,
	setCanvas: (on: boolean) => setCanvas(on),

	async run(totalDy: number, steps: number, cx: number, cy: number, maxFrames = 200) {
		const before = read();
		const noteX = (cx - before.rect.left) / before.k;
		const noteY = (cy - before.rect.top) / before.k;
		const prevented: boolean[] = [];
		const live: Read[] = [];
		for (let i = 0; i < steps; i++) {
			prevented.push(wheel(totalDy / steps, cx, cy));
			await frame();
			live.push(read());
		}
		const rows = await watch(maxFrames);
		const final = read();
		const heldX = final.rect.left + noteX * final.k;
		const heldY = final.rect.top + noteY * final.k;
		return { before, prevented, live, rows, final, noteX, noteY, heldX, heldY, cursor: { x: cx, y: cy } };
	},

	async one(dy: number, cx: number, cy: number) {
		const before = read();
		const prevented = wheel(dy, cx, cy);
		for (let j = 0; j < 4; j++) await frame();
		return { before, prevented, after: read() };
	},

	async fingers(to: number, steps: number, cx: number, cy: number, maxFrames = 200) {
		const o = overlay(), router = o.router, from = o.pinchScaleNow as number;
		const before = read();
		const noteX = (cx - before.rect.left) / before.k;
		const noteY = (cy - before.rect.top) / before.k;
		const setTouch = (spread: number) => { router.touchPos.set(861, { x: cx - spread / 2, y: cy }); router.touchPos.set(862, { x: cx + spread / 2, y: cy }); };
		const ev = (type: string) => new PointerEvent(type, { pointerId: 862, pointerType: "touch" });
		const startSpread = 300, endSpread = startSpread * to / from;
		const live: Read[] = [];
		setTouch(startSpread); router.beginPinch(ev("pointerdown"));
		for (let i = 1; i <= steps; i++) {
			setTouch(startSpread + (endSpread - startSpread) * i / steps);
			router.updatePinch(ev("pointermove"));
			await frame();
			live.push(read());
		}
		router.endPinch(ev("pointerup"), { x: cx, y: cy });
		router.touchPos.clear();
		const rows = await watch(maxFrames);
		const final = read();
		return {
			before, live, rows, final, noteX, noteY,
			heldX: final.rect.left + noteX * final.k,
			heldY: final.rect.top + noteY * final.k,
			cursor: { x: cx, y: cy },
		};
	},

	async lines(totalLines: number, steps: number, cx: number, cy: number, maxFrames = 200) {
		const before = read();
		for (let i = 0; i < steps; i++) {
			wheel(totalLines / steps, cx, cy, 1);
			await frame();
		}
		const rows = await watch(maxFrames);
		return { before, rows, final: read() };
	},
};

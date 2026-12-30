import "./canvasModePage";
import { editorInfoField, setBrowserEditorInfo } from "./iphoneObsidianStub";
import { Platform } from "obsidian";
import { noteCameras, setNoteCameraStore } from "../../src/inline/NoteCamera";
import * as overlayModule from "../../src/inline/InkOverlay";
import * as zoomBarModule from "../../src/inline/NoteZoomControlsMode";
import * as penOnlyModule from "../../src/inline/PenOnlyTouch";
import { inlineInk, overlayForPath } from "../../src/inline/InkOverlay";
import { surfaceExtents } from "../../src/inline/SurfaceExtent";
import { setMouseInk } from "../../src/inline/MouseInk";
import { computeBBox, type InkStroke } from "../../src/ink/Stroke";

const PATH = "scroll-anchor-tear.md";
const frame = () => new Promise<void>(r => requestAnimationFrame(() => r()));

function finger(type: string, dx = 0, dy = 0) {
	return new PointerEvent(type, { pointerId: 763, pointerType: "touch", clientX: 700 + dx, clientY: 330 + dy });
}

function overlay(): any {
	const o = overlayForPath(PATH) as any;
	if (!o) throw new Error("no overlay mounted at " + PATH);
	return o;
}

const read = () => (window as any).canvasMode.read();

const pageInset = (o: any): number => (o.pinchScaleNow > 1 && o.regularPage ? -(Number.parseFloat(o.regularPage.el.style.left) || 0) * o.cssScale : 0);

(window as any).regularZoom = {
	gapRead() {
		const o = overlay(), s = o.view.scrollDOM as HTMLElement;
		const bounds = o.view.dom.parentElement.getBoundingClientRect();
		const layer = s.querySelector<HTMLElement>(".handwriting-regular-page")?.getBoundingClientRect();
		const inset = pageInset(o), x = o.panX() - (s.scrollLeft + (o.scrollResidual?.x ?? 0)) * o.cssScale - inset;
		const y = o.panY() - (s.scrollTop + (o.scrollResidual?.y ?? 0)) * o.cssScale;
		const right = Math.min(bounds.right, s.getBoundingClientRect().right - (s.offsetWidth - s.clientWidth) * o.cssScale);
		return { k: o.pinchScaleNow, x, y, inset, left: bounds.left, top: bounds.top, w: bounds.width, h: bounds.height,
			range: [s.scrollWidth - s.clientWidth, s.scrollHeight - s.clientHeight], bounce: !!o.bounceState, clock: o.bounceState?.startedAt,
			gaps: layer && [layer.left - bounds.left, layer.top - bounds.top, right - layer.right, bounds.bottom - layer.bottom] };
	},
	async ownRoom() {
		surfaceExtents.handleDelete(PATH);
		overlay().updateExtent(true);
		await (window as any).canvasMode.settle(4);
	},
	gapFlush() {
		const o = overlay(), inset = pageInset(o);
		if (inset) o.router.panRegularPage(inset, 0);
	},
	async gapPull(far: boolean) {
		const o = overlay(), router = o.router, s = o.view.scrollDOM as HTMLElement;
		if (far) {
			for (let pass = 0; pass < 3; pass++) {
				const layout = o.viewportLayout, pane = s.getBoundingClientRect();
				const width = layout.width - layout.gutterScreen / layout.externalScale;
				const height = Math.max(layout.height, o.paperOriginLayout + o.view.lineBlockAt(o.view.state.doc.length).bottom / o.view.scaleY);
				s.scrollLeft = Math.max(0, width - pane.width / o.cssScale);
				s.scrollTop = Math.max(0, height - pane.height / o.cssScale);
				o.view.requestMeasure();
				await (window as any).canvasMode.settle(4);
			}
			const edge = (window as any).regularZoom.clientEdge();
			o.viewportPan.x += edge.usableGap;
			o.writeViewportPan();
		}
		const bounds = s.getBoundingClientRect();
		const cx = bounds.left + bounds.width / 2, cy = bounds.top + bounds.height / 2;
		const set = (d: number, half = 80) => {
			router.touchPos.set(761, { x: cx - half + d, y: cy + d });
			router.touchPos.set(762, { x: cx + half + d, y: cy + d });
		};
		const touch = (event: string) => new PointerEvent(event, { pointerId: 762, pointerType: "touch" });
		const sample = () => (window as any).regularZoom.gapRead();
		set(0); router.beginPinch(touch("pointerdown"));
		set(0, 100);
		if (!router.updatePinch(touch("pointermove"))) throw Error("spread did not engage");
		set(0);
		router.updatePinch(touch("pointermove"));
		await frame();
		for (let i = 1; i <= 6; i++) {
			set((far ? -1 : 1) * i * 36);
			router.updatePinch(touch("pointermove"));
			await frame();
		}
		if (!o.pinchPreview) throw Error("missing pinch preview");
		const held = sample();
		const end = (far ? -1 : 1) * 216;
		router.endPinch(touch("pointerup"), { x: cx + end, y: cy + end });
		router.touchPos.clear();
		const lift = sample(), rows = [];
		for (let i = 0; i < 72; i++) { await frame(); rows.push(sample()); }
		return { held, lift, rows, rest: sample() };
	},
	gapSeed() {
		const o = overlay(), s = o.view.scrollDOM as HTMLElement;
		const r = s.getBoundingClientRect();
		if (s.scrollLeft || s.scrollTop || o.bounceState || o.pinchPreview) throw Error("expected a settled origin");
		o.viewportPan.x = Math.min(64, r.width / 12) + pageInset(o);
		o.viewportPan.y = Math.min(64, r.height / 12);
		o.writeViewportPan();
	},
	async returnHome() {
		const o = overlay(), router = o.router, api = (window as any).regularZoom;
		api.gapSeed();
		const touch = (type: string) => new PointerEvent(type, { pointerId: 862, pointerType: "touch" });
		const contacts = (half: number) => {
			router.touchPos.set(861, { x: 472 - half, y: 417 });
			router.touchPos.set(862, { x: 472 + half, y: 417 });
		};
		contacts(150);
		router.beginPinch(touch("pointerdown"));
		for (let i = 1; i <= 20; i++) {
			contacts(150 - 112.5 * i / 20);
			router.updatePinch(touch("pointermove"));
			await frame();
		}
		if (!o.pinchPreview) throw Error("no preview");
		const sample = () => {
			const { left, top } = o.view.contentDOM.getBoundingClientRect();
			return { ...api.gapRead(), text: [left, top], from: [o.bounceState?.fromX ?? 0, o.bounceState?.fromY ?? 0] };
		};
		const held = sample();
		router.endPinch(touch("pointerup"), { x: 472, y: 417 });
		router.touchPos.clear();
		const lift = sample(), rows = [];
		for (let i = 0; i < 72; i++) {
			const time = await new Promise<number>(resolve => requestAnimationFrame(resolve));
			const row = sample();
			const t = Math.min(1, Math.max(0, (time - lift.clock) / 500));
			const left = (1 - t) ** 3;
			const expected = document.createElement("div").style;
			if (left) expected.transform = 'translate(' + row.from[0] * left + 'px,' + row.from[1] * left + 'px)';
			rows.push({ ...row, time, expected: expected.transform, actual: o.panSizer().style.transform });
		}
		return { held, lift, rows };
	},
	async nativeGap() {
		const o = overlay(), s = o.view.scrollDOM;
		const api = (window as any).regularZoom;
		api.gapSeed();
		s.scrollLeft = 72 + pageInset(o) / o.cssScale;
		s.scrollTop = 72;
		await (window as any).canvasMode.settle(6);
		const mid = { x: o.panX(), y: o.panY(), screen: api.gapRead().gaps.slice(0, 2) }, inset = pageInset(o);
		s.scrollTop = s.scrollHeight;
		await (window as any).canvasMode.settle(6);
		const foot = api.gapRead().gaps[3];
		o.viewportPan.y -= Math.min(64, s.getBoundingClientRect().height / 12);
		o.writeViewportPan();
		const bottom = api.gapRead().gaps[3];
		const line = o.view.lineBlockAt;
		const height = o.regularPage.height;
		try {
			o.view.lineBlockAt = (pos: number) => pos === o.view.state.doc.length
				? { bottom: (height - 24 - o.paperOriginLayout) * o.view.scaleY }
				: line.call(o.view, pos);
			s.scrollTop -= 14;
			o.syncRegularPage();
			return { mid, inset, foot, bottom, change: o.regularPage.height - height, measured: api.gapRead().gaps[3] };
		} finally {
			o.view.lineBlockAt = line;
			o.syncRegularPage();
		}
	},
	assistInside() {
		const o = overlay(), router = o.router;
		router.beginAssist(finger("pointerdown"));
		router.assistMove(finger("pointermove", 28, 32));
		const sync = o.syncCamera;
		let synced = 0;
		o.syncCamera = () => { synced++; return sync.call(o); };
		try {
			if (!router.endAssist(finger("pointerup", 28, 32))) throw Error("no drag");
			return { lift: (window as any).regularZoom.gapRead(), synced };
		} finally { o.syncCamera = sync; }
	},
	async assistAcross() {
		const o = overlay(), router = o.router, api = (window as any).regularZoom;
		const s = o.view.scrollDOM;
		const probe = s.appendChild(document.createElement("div"));
		probe.style.cssText = "position:absolute;inset:0;pointer-events:none";
		const distance = o.regularPage.el.getBoundingClientRect().right - probe.getBoundingClientRect().right;
		probe.remove();
		router.beginAssist(finger("pointerdown"));
		for (let d = 40; d < distance; d += 40) router.assistMove(finger("pointermove", -d));
		router.assistMove(finger("pointermove", -distance));
		const edge = (window as any).regularZoom.clientEdge();
		router.assistMove(finger("pointermove", -distance - 240));
		const held = { ...api.gapRead(), ...api.clientEdge() };
		await (window as any).canvasMode.settle(12);
		if (!router.endAssist(finger("pointerup", -distance - 240))) throw Error("no drag");
		const lift = api.gapRead();
		await (window as any).canvasMode.settle(72);
		return { edge, held, lift, rest: api.clientEdge() };
	},
	async outTo100(edge: number | "right", middle: number, drag: number, wide: boolean) {
		const o = overlay(), router = o.router, s = o.view.scrollDOM as HTMLElement, from = o.pinchScaleNow, text = () => o.view.contentDOM.getBoundingClientRect().left;
		if (!wide) for (const el of Array.from(document.querySelectorAll<HTMLElement>(".hw-tear-text"))) el.style.display = "none";
		if (edge === "right") router.panRegularPage(-1e5, 0);
		else {
			const x = edge + pageInset(o);
			o.viewportPan.x = Math.max(0, x); o.writeViewportPan(); o.syncCamera();
			if (x < 0) s.scrollLeft = -x / o.cssScale;
		}
		await frame(); await frame();
		const touch = (type: string) => new PointerEvent(type, { pointerId: 862, pointerType: "touch" });
		const contacts = (half: number, x: number) => {
			router.touchPos.set(861, { x: x - half, y: 417 });
			router.touchPos.set(862, { x: x + half, y: 417 });
		};
		contacts(150, middle);
		router.beginPinch(touch("pointerdown"));
		for (let i = 1; i <= 20; i++) {
			contacts(150 - 150 * (1 - 1 / from) * i / 20, middle + drag * i / 20);
			router.updatePinch(touch("pointermove"));
			await frame();
		}
		const k = o.pinchScaleNow, live = text();
		router.endPinch(touch("pointerup"), { x: middle + drag, y: 417 });
		router.touchPos.clear();
		const after = [text()];
		for (let i = 0; i < 100; i++) { await frame(); after.push(text()); }
		const room = s.scrollWidth - s.clientWidth;
		s.scrollLeft = 200;
		await (window as any).canvasMode.settle(6);
		return { k, rest: o.pinchScaleNow, live, after, room, pushed: text() };
	},
	async shortNote(gap: boolean) {
		const o = overlay(), view = o.view, api = (window as any).regularZoom;
		view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: "Short" } });
		surfaceExtents.handleDelete(PATH);
		o.updateExtent(true);
		await (window as any).canvasMode.settle(12);
		await api.scaleTo(2);
		api.gapFlush();
		if (gap) api.gapSeed();
		return { lines: view.state.doc.lines, layer: api.layerCheck(), size: api.gapRead() };
	},
	async stranded(extra = 0) {
		const o = overlay();
		o.viewportPan.x += extra;
		o.viewportPan.y += extra;
		o.writeViewportPan();
		const start = (window as any).regularZoom.gapRead();
		const resumed = o.resumeStrandedPan(), lift = (window as any).regularZoom.gapRead();
		await (window as any).canvasMode.settle(72);
		return { start, resumed, lift, rest: (window as any).regularZoom.gapRead() };
	},

	async scaleTo(k: number) {
		const o = overlay();
		if (!o.commitCameraScale(k, { left: 0, top: 0 })) throw new Error("camera refused");
		await (window as any).canvasMode.settle(8);
	},
	pageBox() {
		const o = overlay(), layout = o.viewportLayout;
		const scroller = o.view.scrollDOM as HTMLElement;
		const s = scroller.getBoundingClientRect();
		const box = scroller.querySelector<HTMLElement>(".handwriting-regular-page");
		const r = box?.getBoundingClientRect();
		const width = layout ? (layout.width - layout.gutterScreen / layout.externalScale) * o.cssScale : null;
		const room = box?.parentElement?.getBoundingClientRect();
		return {
			width, x: s.left, y: s.top, scale: o.cssScale, pan: [o.panX(), o.panY()],
			box: r && { x: r.left, y: r.top, width: r.width, height: r.height }, room: room && { x: room.left, width: room.width },
			hidden: box?.getAttribute("aria-hidden"), events: box && getComputedStyle(box).pointerEvents,
		};
	},
	layerCheck() {
		const o = overlay(), s = o.view.scrollDOM as HTMLElement;
		const box = s.querySelector<HTMLElement>(".handwriting-regular-page");
		if (!box) return null;
		const size = () => [s.scrollWidth, s.scrollHeight];
		const edge = box.getBoundingClientRect().right;
		const hits = () => [edge - 120, edge, edge + 30].map(x => document.elementFromPoint(Math.min(innerWidth - 1, x), 220));
		const on = size(), before = hits();
		box.style.display = "none";
		try {
			const off = size(), after = hits();
			return { on, off, same: before.every((el, i) => !!el && el === after[i]) };
		} finally { box.style.removeProperty("display"); }
	},
	async contact(coords: number[][], tool: "pen" | "highlighter", pointerType: "mouse" | "pen",
		batch: "single" | "pointermove" | "pointerrawupdate", end: "pointerup" | "pointercancel" | "blur", pointerId: number) {
		const o = overlay(), router = o.router;
		setMouseInk(pointerType === "mouse");
		overlayModule.setInlineTool(tool);
		overlayModule.setInkSizeMult(tool, 1);
		const before = inlineInk.strokes(PATH).length;
		const [x, y] = coords[0]!;
		const target = document.elementFromPoint(x!, y!)!;
		const event = (type: string, pt: number[], tick: number, buttons = 1) => {
			const e = new PointerEvent(type, { pointerId, pointerType, isPrimary: true, bubbles: true, cancelable: true,
				clientX: pt[0], clientY: pt[1], buttons, pressure: buttons ? .5 : 0 });
			Object.defineProperty(e, "timeStamp", { value: start + tick * 5 });
			return e;
		};
		const start = performance.now();
		const down = event("pointerdown", coords[0]!, 0);
		const claimed = !target.dispatchEvent(down), built = !!o.builder;
		const origin = router.sampleAt(down), cam = o.camera.snapshot, scale = o.cssScale;
		const screen = (p: { x: number; y: number }) => [
			x! + ((p.x - cam.x) * cam.zoom - origin.x) * scale,
			y! + ((p.y - cam.y) * cam.zoom - origin.y) * scale,
		];
		const events = coords.slice(1).map((pt, i) => event(batch === "single" ? "pointermove" : batch, pt, i + 1));
		if (batch === "single") {
			for (const ev of events) target.dispatchEvent(ev);
		} else if (events.length) {
			const last = events.at(-1)!;
			Object.defineProperty(last, "getCoalescedEvents", { value: () => events });
			target.dispatchEvent(last);
			if (batch === "pointerrawupdate") {
				const move = event("pointermove", coords.at(-1)!, coords.length - 1);
				Object.defineProperty(move, "getCoalescedEvents", { value: () => events });
				target.dispatchEvent(move);
			}
		}
		const wet = o.builder?.snapshotReleaseFiltered().flatMap((stroke: InkStroke) => stroke.points.map(screen)) ?? [];
		if (end === "blur") router.finishActiveStroke();
		else target.dispatchEvent(event(end, coords.at(-1)!, coords.length, 0));
		o.updateExtent(true);
		await (window as any).canvasMode.settle(3);
		const added = inlineInk.strokes(PATH).slice(before);
		return { claimed, built, count: added.length, wet, width: (added[0]?.width ?? 0) * cam.zoom * scale,
			points: added.flatMap(stroke => stroke.points.map(screen)), busy: !!o.builder || router.activePenId !== null };
	},
	async nearBottom(on: boolean) {
		const o = overlay();
		for (let i = 0; i < 2; i++) {
			o.view.scrollDOM.scrollTop = on ? Math.max(0, o.regularPage.height - 700) : 0;
			await (window as any).canvasMode.settle(4);
		}
	},
	async landmark(pan: number, scroll: number) {
		const o = overlay(), s = o.view.scrollDOM as HTMLElement;
		s.scrollTop = scroll;
		o.viewportPan.x = pan;
		o.writeViewportPan(true);
		o.syncCamera();
		o.scheduleRepaint();
		await (window as any).canvasMode.settle(3);
		const page = o.regularPage.el.getBoundingClientRect();
		const line = o.view.contentDOM.querySelector(".cm-line").getBoundingClientRect();
		const scale = o.cssScale;
		const p = inlineInk.strokes(PATH)[0]!.points[0]!;
		const left = parseFloat(o.regularPage.el.style.left) || 0;
		return { x: page.left + (o.paperOriginLeft - left + p.x * o.fontZoom) * scale,
			y: page.top + (o.paperOriginLayout + p.y * o.fontZoom) * scale,
			text: line.left, edge: page.right, scroll: s.scrollTop, width: page.width,
			origin: o.paperOriginLeft, left, zoom: o.fontZoom, scale, check: (window as any).regularZoom.layerCheck() };
	},
	async drawAcross(xs: number[], y: number, id: number) {
		const o = overlay();
		const before = inlineInk.strokes(PATH).length;
		const el = document.elementFromPoint(xs[0]!, y)!;
		const send = (type: string, x: number, buttons: number) => el.dispatchEvent(new PointerEvent(type, {
			pointerId: id, pointerType: "pen", isPrimary: true, bubbles: true, cancelable: true,
			clientX: x, clientY: y, buttons, pressure: buttons ? .5 : 0,
		}));
		const claimed = !send("pointerdown", xs[0]!, 1);
		const built = !!o.builder;
		for (const x of xs.slice(1)) send("pointermove", x, 1);
		send("pointerup", xs.at(-1)!, 0);
		await (window as any).canvasMode.settle(3);
		const added = inlineInk.strokes(PATH).slice(before);
		return { claimed, built, count: added.length, points: added.flatMap(s => s.points.map(p => p.x)), busy: !!o.builder || o.router.activePenId !== null };
	},
	inkBytes() { return JSON.stringify(inlineInk.strokes(PATH)); },
	async takesLine() {
		const o = overlay(), stroke = () => inlineInk.strokes(PATH)[0]!, had = stroke().lineAnchor?.line ?? null;
		o.view.dispatch({ changes: { from: o.view.state.doc.line(9).from, insert: "x" } });
		for (let i = 0; i < 300 && !stroke().lineAnchor; i++) await frame();
		await (window as any).canvasMode.settle(3);
		return { had, line: stroke().lineAnchor?.line ?? null, moved: o.lineAnchorDy(stroke()) as number, block: (o.view.contentDOM.querySelector(".hw-tear-text") as HTMLElement).offsetHeight };
	},

	panCheck() {
		const o = overlay(), s = o.view.scrollDOM as HTMLElement;
		const box = s.querySelector<HTMLElement>(".handwriting-regular-page");
		if (!box) return null;
		const line = o.view.contentDOM.querySelector(".cm-line") as HTMLElement;
		const before = [box, line].map(el => el.getBoundingClientRect());
		const { x, y } = o.viewportPan;
		try {
			o.viewportPan.x -= 11.25;
			o.viewportPan.y -= 4.5;
			o.writeViewportPan(true);
			return [box, line].map((el, i) => {
				const r = el.getBoundingClientRect();
				return { x: r.x - before[i]!.x, y: r.y - before[i]!.y };
			});
		} finally {
			o.viewportPan.x = x;
			o.viewportPan.y = y;
			o.writeViewportPan();
		}
	},

	setEnabled(on: boolean): boolean {
		const set = (overlayModule as any).setRegularNoteZoomEnabled;
		if (typeof set !== "function") return false;
		set(on);
		return true;
	},
	setRow(mode: "auto" | "show" | "hide"): boolean {
		zoomBarModule.setNoteZoomControlsMode(mode);
		const regular = (zoomBarModule as any).setRegularNoteZoomBarMode;
		if (typeof regular === "function") regular(mode);
		return true;
	},
	owns(): boolean { return !!overlay().ownsNoteViewport(); },
	setBarCanvas(on: boolean) { zoomBarModule.setZoomBarCanvasEnabled(on); return true; },
	setCanvasBar(mode: "auto" | "show" | "hide") { zoomBarModule.setNoteZoomControlsMode(mode); return true; },
	palmAnswer(penWithinTail: boolean, penOnly: boolean): boolean | null {
		const cb = overlay().router?.cb;
		if (typeof cb?.touchJoinsNoPinch !== "function") return null;
		penOnlyModule.setPenOnly(penOnly);
		try { return cb.touchJoinsNoPinch(penWithinTail) === true; } finally { penOnlyModule.setPenOnly(false); }
	},
	room() {
		const o = overlay(), s = o.view.scrollDOM as HTMLElement, line = o.view.contentDOM.querySelector(".cm-line") as HTMLElement | null;
		return { sw: s.scrollWidth, cw: s.clientWidth, scrollLeft: s.scrollLeft, textX: line ? line.getBoundingClientRect().left : null, k: o.pinchScaleNow as number };
	},
	async roomFrames(n: number) {
		const out: { sw: number; cw: number; scrollLeft: number; textX: number | null; k: number }[] = [];
		for (let i = 0; i < n; i++) { await frame(); out.push((window as any).regularZoom.room()); }
		return out;
	},
	ink(fraction: number, y = 160): number {
		const o = overlay(), x = (o.view.scrollDOM as HTMLElement).clientWidth * fraction;
		const stroke = { id: `room-${x.toFixed(0)}`, tool: "pen", color: "#000000", width: 2, createdAt: 1,
			points: [{ x, y, pressure: .5, t: 0 }, { x: x + 40, y: y + 30, pressure: .5, t: 10 }], bbox: { x, y, width: 40, height: 30 } } as InkStroke;
		stroke.bbox = computeBBox(stroke.points, stroke.width * 2);
		inlineInk.applyAdd(PATH, [stroke]);
		o.updateExtent(true);
		o.scheduleRepaint();
		return x + 40;
	},
	reset(): boolean { return !!overlay().resetNoteZoom(); },
	bar(): { hidden: boolean; busy: boolean } | null {
		const o = overlay(), el = o.noteZoomControls?.element as HTMLElement | undefined;
		if (!el) return null;
		o.noteZoomControls.refresh();
		return { hidden: el.classList.contains("is-hidden"), busy: !!o.getNoteViewportState().busy };
	},
	async wheel(n: number, dy: number) {
		const o = overlay(), r = o.view.scrollDOM.getBoundingClientRect();
		let prevented = 0;
		const ev = { ctrlKey: true, metaKey: false, deltaY: dy, deltaMode: 0, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2,
			preventDefault() { prevented++; }, stopPropagation() {} };
		for (let i = 0; i < n; i++) o.wheelZoom(ev);
		if (o.wheelZoomRun?.isLive) o.endWheelZoomRun();
		for (let i = 0; i < 8; i++) await frame();
		return { prevented, after: read() };
	},
	async runs(count: number, n: number, dy: number) {
		const o = overlay(), r = o.view.scrollDOM.getBoundingClientRect(), ks: number[] = [];
		const ev = { ctrlKey: true, metaKey: false, deltaY: dy, deltaMode: 0, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2,
			preventDefault() {}, stopPropagation() {} };
		for (let i = 0; i < count; i++) {
			for (let j = 0; j < n; j++) o.wheelZoom(ev);
			if (!o.wheelZoomRun.isLive) throw new Error("no wheel run began");
			for (let f = 0; f < 600 && o.wheelZoomRun.isLive; f++) await frame();
			if (o.wheelZoomRun.isLive) throw new Error("the wheel run did not end by itself");
			for (let f = 0; f < 8; f++) await frame();
			ks.push(o.pinchScaleNow);
		}
		return { ks, page: !!o.view.scrollDOM.querySelector(".handwriting-regular-page") };
	},
};

(window as any).regularZoom.desktopBars = (styled: boolean) => {
	Object.assign(Platform, { isMobile: false, isDesktop: true, isIosApp: false, isAndroidApp: false, isDesktopApp: true, isMobileApp: false, isPhone: false, isWin: true });
	document.body.classList.toggle("styled-scrollbars", styled);
};

(window as any).regularZoom.clientEdge = () => {
	const o = overlay(), sc = o.view.scrollDOM as HTMLElement;
	const pane = o.view.dom.parentElement.getBoundingClientRect();
	const r = sc.getBoundingClientRect(), s = getComputedStyle(sc);
	const page = sc.querySelector<HTMLElement>(".handwriting-regular-page")?.getBoundingClientRect();
	const scale = r.width / sc.offsetWidth;
	const borderLeft = (Number.parseFloat(s.borderLeftWidth) || 0) * scale;
	const borderRight = (Number.parseFloat(s.borderRightWidth) || 0) * scale;
	const probe = sc.appendChild(document.createElement("div"));
	probe.style.cssText = "position:absolute;left:0;right:0;top:0;height:1px;pointer-events:none";
	const inner = probe.getBoundingClientRect().width, anchored = probe.offsetParent === sc;
	probe.remove();
	const clientRight = r.left + borderLeft + inner;
	const limit = Math.min(pane.right, clientRight, document.documentElement.clientWidth);
	return {
		k: o.pinchScaleNow, canvas: o.canvasMode, preview: o.pinchPreview, bounce: !!o.bounceState,
		viewport: document.documentElement.clientWidth, paneRight: pane.right, anchored,
		offsetWidth: sc.offsetWidth, clientWidth: sc.clientWidth, scrollHeight: sc.scrollHeight, clientHeight: sc.clientHeight,
		measuredBar: r.width - inner - borderLeft - borderRight, usableGap: page && limit - page.right,
	};
};

(window as any).regularZoom.departure = async function (
	start: "flush" | "seed" | "pull" | "far", route: "leave" | "switch"
) {
	const o = overlay(), view = o.view, info = view.state.field(editorInfoField);
	const api = (window as any).regularZoom, mode = (window as any).canvasMode;
	const rig = (window as any).scrollColumnAnchor;
	const next = { ...info, file: { path: "zoom-probe-second.md" } };
	const owner = (pane: any) => ({
		file: pane.filePath(), last: pane.lastPath, page: pane.regularPage?.path,
		canvas: pane.canvasMode, preview: pane.pinchPreview, k: pane.pinchScaleNow,
	});
	const measure = () => {
		const pane = overlay(), s = pane.view.scrollDOM;
		const line = pane.view.contentDOM.querySelectorAll(".cm-line");
		const last = line[line.length - 1];
		const rect = last.getBoundingClientRect();
		return { ...api.gapRead(), ...owner(pane), scale: pane.cssScale, pageHeight: pane.regularPage.height,
			end: { left: rect.left, top: rect.top, text: last.textContent, number: pane.view.posAtDOM(last) },
			native: [s.scrollLeft, s.scrollTop] };
	};
	const disk = new Map<string, string>();
	const store = {
		load(key: string) { return disk.get(key); },
		save(key: string, value: unknown) { disk.set(key, JSON.stringify(value)); },
	};
	setNoteCameraStore(store);
	mode.setOverride(false);
	await mode.settle(4);
	if (start === "seed") api.gapSeed();
	if (start === "pull" || start === "far") await api.gapPull(start === "far");
	if (start === "far") {
		view.requestMeasure();
		await mode.settle(8);
	}
	const before = measure();
	o.saveNoteCamera("rest");
	noteCameras.flush();
	const rest = noteCameras.get(PATH), prior = Object.fromEntries(disk);
	if (route === "switch") {
		view.dispatch({ effects: setBrowserEditorInfo.of(next) });
	} else {
		o.saveNoteCamera("leave");
	}
	const departure = { ...owner(o), destination: o.currentFile() === (route === "switch" ? next.file : info.file),
		old: noteCameras.get(PATH), other: noteCameras.get(next.file.path) };
	noteCameras.flush();

	if (route === "leave") {
		await rig.runTearTeardown();
	} else {

		for (let i = 0; i < 12; i++) await frame();
	}
	noteCameras.flush();

	noteCameras.clear();
	setNoteCameraStore(store);
	const reread = noteCameras.get(PATH);
	if (route === "switch") {
		view.dispatch({ effects: setBrowserEditorInfo.of(info) });
	} else {
		await rig.runTearMount(1, 0, { w: 945, h: 834 }, true, { fx: .5, fy: .5 });
	}
	await mode.settle(24);
	return { before, rest, prior, departure, reread,
		after: measure(), sameEditor: overlay().view === view };
};

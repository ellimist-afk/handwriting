import "./regularNoteZoomPage";
import { undo, undoDepth } from "@codemirror/commands";
import { editorInfoField, setBrowserEditorInfo } from "./iphoneObsidianStub";
import { committedFloorFor, inlineInk, overlayForPath } from "../../src/inline/InkOverlay";
import { noteCameras, setNoteCameraStore } from "../../src/inline/NoteCamera";
import { holdAnchorPass } from "./holdAnchorPass";

import * as reload from "../../src/inline/InkOverlayReload";
import { surfaceExtents } from "../../src/inline/SurfaceExtent";

const path = "scroll-anchor-tear.md";
const center = { x: 475, y: 355 };
const { canvasMode: mode, regularZoom: api, scrollColumnAnchor: rig } = window as any;
async function frames(n = 1) { for (let i = 0; i < n; i++) await new Promise<void>(r => requestAnimationFrame(() => r())); }
const requireThat = (ok: unknown, why: string, state?: unknown) => {
	if (!ok) throw Error(why + " " + JSON.stringify(state));
};
const ink = () => JSON.stringify(inlineInk.strokes(path));

function contacts(o: any) {
	const r = o.router;
	const touch = (type: string) => new PointerEvent(type, { pointerType: "touch", pointerId: 782 });
	function spread(ratio: number) {
		r.touchPos.set(781, { x: center.x - ratio * 80, y: center.y });
		r.touchPos.set(782, { x: center.x + ratio * 80, y: center.y });
	}
	return {
		start() { spread(1); r.beginPinch(touch("pointerdown")); },
		move(ratio: number) { spread(ratio); r.updatePinch(touch("pointermove")); },
		lift() {
			r.touchPos.delete(782);
			r.endPinch(touch("pointerup"), center);
			r.touchPos.clear();
			r.cb.onAllContactsLifted();
		},
	};
}

function wheel(o: any, factor: number) {
	o.wheelZoom(new WheelEvent("wheel", { ctrlKey: true, deltaY: -Math.log(factor) / .002, clientX: center.x, clientY: center.y }));
	o.flushPinch(false);
}

async function hold(o: any, ratio = 4.2, at = center) {
	o.pinch("start", 1, at);
	o.pinch("move", ratio, at);
	await frames(2);
	requireThat(o.pinchPreview, "pinch did not paint");
}
function lift(o: any, at = center) { o.pinch("end", 1, at); }
function pageAcross(o: any): number {
	const page = o.regularPage?.el as HTMLElement | undefined;
	return page ? Math.round(page.getBoundingClientRect().left - page.parentElement!.getBoundingClientRect().left) : 0;
}

function pen(across = 0) {
	const el = document.elementFromPoint(450 + across, 375)!;
	return (type: string, x: number) => el.dispatchEvent(new PointerEvent("pointer" + type, {
		pointerId: 881, pointerType: "pen", isPrimary: true, bubbles: true, cancelable: true,
		clientX: x + across, clientY: 375, buttons: type === "up" ? 0 : 1, pressure: type === "up" ? 0 : .5,
	}));
}

async function nextStroke() {
	const before = ink();
	const stroke = await api.drawAcross([420, 450, 480, 510], 375, 4723);
	requireThat(stroke.built && stroke.count === 1 && !stroke.busy, "one new stroke", stroke);
	requireThat(JSON.stringify(inlineInk.strokes(path).slice(0, -1)) === before, "previous ink changed");
}

function hide(o: any) {
	const el = o.view.dom;
	const display = el.style.display;
	el.style.setProperty("display", "none", "important");
	requireThat(el.clientWidth === 0, "tab remained visible");
	return () => { el.style.display = display; o.handleResize(); };
}

function watch(o: any) {
	const commits: number[] = [];
	const original = o.commitCameraScale.bind(o);
	o.commitCameraScale = (k: number, ...args: unknown[]) => {
		const ok = original(k, ...args);
		if (ok) commits.push(k);
		return ok;
	};
	return commits;
}

async function zoomOff(id: string, o: any) {
	const canvas = ["G2", "G3", "Z1l"].includes(id);
	if (canvas) {
		if (id !== "Z1l") api.setEnabled(false);
		if (id === "G2") mode.setOverride(true);
		else rig.setScrollExpansionEnabled(true);
		await frames(4);
	}
	const seed = await api.drawAcross([380, 400, 420], 250, 4811);
	requireThat(seed.built && seed.count === 1, "missing initial stroke", seed);
	await frames(4);
	const k = ["Z1i", "Z1j"].includes(id) ? 3 : ["G8", "G9", "G38", "Z1m"].includes(id) ? 1 : 2;
	if (k > 1) await api.scaleTo(k);
	const before = ink(), fingers = contacts(o), send = pen();
	const commits = watch(o);
	const off = () => {
		commits.length = 0;
		if (id === "G2") mode.setOverride(false);
		else if (id === "G3") rig.setScrollExpansionEnabled(false);
		else api.setEnabled(false);
	};
	let written = 0, expected = 1;
	if (id === "Z1m" || id === "G38") {
		api.setEnabled(false);
		noteCameras.save(path, { zoom: id === "G38" ? 1 : 3, top: 100, left: 0 });
		o.armNoteCameraRestore(path);
		await frames(6);
		if (id === "G38") requireThat(!o.viewportLayout && o.view.scrollDOM.scrollTop === 100, "native scroll and layout", [!!o.viewportLayout, o.view.scrollDOM.scrollTop]);
	} else if (id === "Z1j") {
		const show = hide(o);
		off();
		await frames(2);
		show();
	} else if (id === "Z1f" || id === "G2" || id === "G5-wheel") {
		wheel(o, id === "Z1f" ? 1.5 : 4.2);
		requireThat(o.wheelZoomRun.isLive && o.pinchScaleNow >= (id === "Z1f" ? 3 : 8.39), "live wheel", o.pinchScaleNow);
		off();
		if (id === "Z1f") for (let i = 0; i < 3; i++) wheel(o, 1.5);
	} else if (id === "Z1g" || id === "G11") {
		requireThat(o.zoomNoteBy(1.25), "bar step failed");
		if (id === "G11") send("down", 450);
		off();
		if (id === "G11") {
			requireThat(o.frame.locked && !o.panAnchorHold, "old settle still armed");
			send("move", 480); send("up", 480); written++;
		}
	} else if (id.startsWith("G6")) {
		const erase = id === "G6-undo";
		const ev = new PointerEvent("pointerdown", { pointerType: erase ? "pen" : "touch", clientX: 450, clientY: 375,
			pointerId: 588, buttons: erase ? 32 : 1, button: erase ? 5 : 0, pressure: .5 });
		const hit = o.selectionContactAt;
		if (id === "G6-cancel") o.selectionContactAt = () => ({ kind: "body" });
		o.beforePenDown();
		o.penDown(o.router.sampleFrom(ev), ev);
		o.selectionContactAt = hit;
		requireThat(o.frame.locked && (erase ? o.mode === "erase" : id === "G6-finger" ? o.builder : o.fingerOnSelection), "missing contact", o.mode);
		off();
		if (id === "G6-undo") o.endLiveGestureForHistory();
		else if (id === "G6-finger") o.router.cb.onFingerInkCancelled();
		else o.penUp(new PointerEvent("pointercancel", { pointerType: "touch" }));

	} else if (["G4", "Z1h", "Z1i", "G7"].includes(id)) {
		if (id === "Z1h") { await hold(o); lift(o); }
		if (id === "G4") wheel(o, 4.2);
		send("down", 450);
		requireThat(o.frame.locked && o.builder, "missing pen contact");
		if (id === "Z1h" || id === "G4") requireThat(o.pinchGive?.paused, "return did not pause");
		const pose = () => [o.pinchScaleNow, o.view.scrollDOM.scrollLeft, o.view.scrollDOM.scrollTop, o.panX(), o.panY()];
		const initial = pose(), scale = o.cssScale;
		off();
		send("move", 480);
		if (id === "G7") { api.setEnabled(true); expected = 2; }
		await frames(2);
		requireThat(JSON.stringify(pose()) === JSON.stringify(initial), "page moved under the nib", [initial, pose()]);
		send("move", 510); send("up", 510); written++;
		const points = inlineInk.strokes(path).at(-1)?.points;
		requireThat(points && Math.abs((points.at(-1)!.x - points[0]!.x) * scale - 60) < .01 &&
			points.every(p => p.y === points[0]!.y), "stroke no longer follows the nib", points);
		if (id === "G7") requireThat(o.regularPage?.path === path, "missing page on lift");
	} else if (["Z1a-touch", "Z1d", "Z1e", "G8", "G9"].includes(id)) {
		fingers.start();
		if (id === "G8") fingers.move(1.1);
		fingers.move(id === "G9" ? 1.01 : id === "G8" ? 3.3 : id === "Z1a-touch" ? 4.2 : 2);
		await frames(2);
		if (id !== "G9") requireThat(o.pinchPreview && (id !== "Z1a-touch" || o.pinchScaleNow > 8), "missing two-finger preview", o.pinchScaleNow);
		off();
		if (id === "Z1e" || id === "G8") api.setEnabled(true);
		fingers.move(3); await frames(2);
		requireThat(o.pinchScaleNow === 1 && !o.pinchPreview, "held fingers moved the page", o.pinchScaleNow);
		if (id === "G8") {
			o.router.touchPos.delete(782);
			o.router.endPinch(null, center);
			fingers.start(); fingers.move(1.2); fingers.move(2);
			await frames(2);
			requireThat(o.pinchScaleNow === 1 && !o.pinchPreview, "one held finger restarted a pinch", o.pinchScaleNow);
		}
		fingers.lift();
		if (id === "G9") requireThat(!o.router.pinchLive && !o.router.cb.pinchZoom(), "host touch stayed claimed");
	} else {
		await hold(o);
		requireThat(o.pinchScaleNow > 8, "missing 840% preview", o.pinchScaleNow);
		const lifted = ["Z1b", "Z1c", "G5-lift"].includes(id);
		if (lifted) { lift(o); requireThat(o.pinchGive, "no return"); }
		if (id === "Z1c") { await frames(45); requireThat(o.pinchScaleNow === 8, "return incomplete"); }
		off();
		if (id === "Z1l") {
			requireThat(o.canvasMode && o.pinchPreview && o.pinchScaleNow > 8 && !commits.length, "canvas changed");
			expected = 8;
		}
		if (id === "G1") {
			await frames(45);
			requireThat(o.pinchScaleNow === 1 && !o.pinchGive, "changed while held", commits);
		}
		if (!lifted) lift(o);
	}
	await frames(42);
	const state = [o.pinchScaleNow, commits, !!o.pinchGive, !!o.pinchPreview, o.canvasOffResetPending, o.wheelZoomTimer];
	requireThat(o.pinchScaleNow === expected && !state.slice(2).some(Boolean), "wrong rest", state);
	if (expected === 1 && k > 1) requireThat(commits.length === 1 && commits[0] === 1, "land once", commits);
	const all = inlineInk.strokes(path);
	requireThat(all.length === JSON.parse(before).length + written && JSON.stringify(all.slice(0, all.length - written)) === before, "ink changed", [before, ink(), written]);
	await nextStroke();
	if (["Z1n", "Z1e", "G8"].includes(id)) {
		api.setEnabled(true);
		fingers.start(); fingers.move(1.2); fingers.move(2); await frames(2); fingers.lift();
		requireThat(o.pinchScaleNow > 1, "fresh pinch ignored");
		if (id === "Z1n") {
			api.reset(); await frames(4);
			await api.wheel(5, -100);
			requireThat(o.pinchScaleNow > 1, "fresh wheel ignored");
			api.reset(); await frames(4);
			requireThat(o.zoomNoteBy(1.25) && o.pinchScaleNow > 1, "fresh bar ignored");
		}
	}
}

(window as any).transition = async (pane: object, id: string) => {
	mode.install();
	const disk = new Map<string, string>();
	setNoteCameraStore({ load: key => disk.get(key), save: (key, v) => { disk.set(key, JSON.stringify(v)); } });
	await rig.runTearMount(1, 0, pane, true, { fx: .5, fy: .5 });
	rig.setScrollExpansionEnabled(false);
	api.setEnabled(true);
	await frames(4);
	const o: any = overlayForPath(path);
	if (id.startsWith("B")) await followUp(id, o);
	else if (id.startsWith("Z1") || /^(G([1-9]|11|38))(-|$)/.test(id)) await zoomOff(id, o);
	else if (id.startsWith("Z3") || id === "G42") await picture(id, o);
	else await navigation(id, o);
};

async function navigation(id: string, o: any) {
	const view = o.view, s = view.scrollDOM, info = view.state.field(editorInfoField);
	const other = "second.md", next = { ...info, file: { path: other } };
	const switchTo = (dest = next) => view.dispatch({ effects: setBrowserEditorInfo.of(dest) });
	const save = (p: string, zoom = 2, left = 0, top = 80) => noteCameras.save(p, { zoom, left, top });
	const rename = () => {
		info.file.path = other;
		inlineInk.handleRename(path, other);
		surfaceExtents.handleRename(path, other);
		noteCameras.handleRename(path, other);
		(reload as any).renameOpenNote?.(path, other);
	};
	const pose = () => [s.scrollLeft, s.scrollTop, o.panX(), o.panY()];
	if (id === "G10") {
		o.router.syncRootTouchAction();
		const values = [s.style.touchAction];
		api.setEnabled(false); values.push(s.style.touchAction);
		api.setEnabled(true); values.push(s.style.touchAction);
		requireThat(values.join() === "none,pinch-zoom,none", "touch action", values);
		return;
	}
	if (id === "Z2c" || id === "Z2d" || id === "G29" || id.startsWith("G37")) {
		save(path);
		const show = hide(o);
		o.armNoteCameraRestore(path);
		await frames(2);
		o.restoreNoteCamera(path);
		requireThat(o.noteCameraRestore === path && o.pinchScaleNow === 1, "restore did not wait", o.noteCameraRestore);
		if (id === "Z2d") {
			save(path, 3);
			showWithoutResize(view);
			switchTo();
			requireThat(noteCameras.get(path)?.zoom === 3, "unrestored pane overwrote camera", noteCameras.get(path));
		} else if (id.startsWith("G37")) {
			showWithoutResize(view);
			o.scaleGeometryValid = true;
			if (id === "G37-pan") o.mode = "pan";
			if (id === "G37-wheel") wheel(o, 1.02);
			if (id === "G37-pinch") o.pinch("start", 1, center);
			o.restoreNoteCamera(path);
			requireThat(o.pinchScaleNow === 1 && o.noteCameraRestore === null, "restore interrupted input", [o.pinchScaleNow, o.noteCameraRestore]);
		} else {
			if (id === "G29") rename();
			show();
			await frames(8);
			requireThat(o.pinchScaleNow === 2 && s.scrollTop === 80, "hidden camera missed", [o.pinchScaleNow, s.scrollTop, o.noteCameraRestore]);
		}
		return;
	}
	if (id === "G16") {
		save(path, 2, -20, -20);
		o.armNoteCameraRestore(path);
		o.restoreNoteCamera(path);
		mode.setOverride(true);
		const start = pose();
		await frames(6);
		requireThat(JSON.stringify(start) === JSON.stringify(pose()), "delayed gap crossed mode", [start, pose()]);
		return;
	}
	if (id === "G14" || id === "G24") {
		mode.setOverride(true); await frames(4);
		mode.setOverride(false);
		requireThat(o.canvasOffKeepOwed() || !o.viewportLayout, "no pending return");
		if (id === "G24") { save(other); switchTo(); o.restoreNoteCamera(other); }
		else requireThat(o.zoomNoteBy(2), "immediate zoom refused");
		await frames(6);
		requireThat(o.pinchScaleNow === 2 && !o.canvasOffKeepOwed(), "stale scroll hold");
		api.setEnabled(false);
		await frames(20);
		requireThat(!o.canvasOffKeepOwed() && !surfaceExtents.owesShrinkX(o.filePath()), "room still owed");
		return;
	}
	if (id === "G32") {
		await api.scaleTo(2);
		const live = new Map<string, Set<unknown>>();
		const add = window.addEventListener.bind(window), remove = window.removeEventListener.bind(window);
		window.addEventListener = ((type: string, fn: EventListener, options: AddEventListenerOptions) => {
			if (options?.capture && options.passive) {
				if (!live.has(type)) live.set(type, new Set());
				live.get(type)!.add(fn);
			}
			add(type, fn, options);
		}) as typeof window.addEventListener;
		window.removeEventListener = ((type: string, fn: EventListener, options: EventListenerOptions) => {
			live.get(type)?.delete(fn); remove(type, fn, options);
		}) as typeof window.removeEventListener;
		api.setEnabled(false);
		o.retirePanSettle("input");
		const line = view.lineBlockAt.bind(view);
		view.lineBlockAt = (p: number) => p === view.state.doc.length ? { ...line(p), bottom: 0 } : line(p);
		o.landCanvasOff();
		requireThat(o.canvasOffHoldReport()?.outcome === "pending" && live.size >= 4, "hold not armed", [...live.keys()]);
		const own = [...live.get("keydown") ?? []];
		const left = (of?: unknown[]) => [...live].filter(([, set]) => [...set].some(fn => !of || of.includes(fn))).map(([type]) => type);
		requireThat(left(own).length === 4, "hold not on all four", left(own));
		view.destroy();
		requireThat(!left(own).length, "listeners of the hold left", left(own));
		await frames();
		requireThat(![...live.values()].some(set => set.size), "listeners left", left());
		return;
	}
	if (id.startsWith("G12") || id.startsWith("G13")) {
		mode.setOverride(true);
		await api.scaleTo(2);
		if (id.startsWith("G12")) {
			const f = contacts(o);
			if (id === "G12-wheel") wheel(o, 1.5);
			else { f.start(); f.move(id === "G12-held" ? 1.5 : 4.2); await frames(2); }
			const commits = watch(o);
			mode.setOverride(false);
			f.move(1.8); await frames(2); f.lift();
			const target = id === "G12-over" ? 8 : 3;
			requireThat(!o.pinchGive && !o.pinchPreview && commits.length === 1 && o.pinchScaleNow === target, "mode did not finish once", [o.pinchScaleNow, commits]);
			f.start(); f.move(.7); await frames(2); f.lift();
			requireThat(o.pinchScaleNow < target, "fresh pinch refused");
		} else {
			surfaceExtents.grow(path, { x: 4200, y: 0 });
			o.updateExtent(true);
			s.scrollLeft = 2400;
			requireThat(s.scrollLeft > 950, "did not reach empty canvas", s.scrollLeft);
			mode.setOverride(false);
			if (id === "G13-rest") await frames(6);
			const r = o.regularPage?.el.getBoundingClientRect();
			requireThat(o.pinchScaleNow === 2 && r && r.right >= 475 && r.left <= 475, "empty canvas stayed or page missing", [pose(), r?.right]);
			await nextStroke();
		}
		return;
	}
	if (id === "G20") {
		api.ink(.3); await frames(6);
		await inlineInk.ensureLoaded(other, true);
		inlineInk.applyAdd(other, [{ id: "other-mark", tool: "pen", color: "#000000", width: 3, createdAt: 2,
			points: [{ x: 84, y: 180, pressure: .5, t: 0 }, { x: 128, y: 182, pressure: .5, t: 10 }],
			bbox: { x: 80, y: 176, width: 52, height: 10 } } as import("../../src/ink/Stroke").InkStroke]);
		save(other);
	}
	await api.scaleTo(2);
	if (id === "G15") {
		api.gapSeed(); mode.setOverride(true);
		requireThat(!o.panX() && !o.panY() && !o.bounceState, "canvas kept gap", pose());
		await nextStroke();
		requireThat(!o.panX() && !o.panY(), "gap after lift");
	} else if (id === "G26" || id === "G27" || id === "G30") {
		if (id === "G30") {
			requireThat(o.commitCameraScale(2, { left: 0, top: 120 }), "commit refused");
			rename();
			view.dispatch({});
			let writes = 0;
			const scroll = o.setViewportScroll.bind(o);
			o.setViewportScroll = (...args: number[]) => { writes++; scroll(...args); };
			await frames(5);
			requireThat(writes > 0 && s.scrollTop === 120, "rename retired settle", [writes, pose()]);
		} else {
			o.noteCameraMoved(); rename();
			if (id === "G26") {
				const send = pen();
				send("down", 450);
				requireThat(o.builder && !o.outsidePage && o.regularPage.path === other, "renamed page rejected pen", o.regularPage?.path);
				send("move", 490); send("up", 490);
				requireThat(inlineInk.strokes(other).length === 1, "stroke missed renamed note");
			} else {
				await frames(40);
				requireThat(!noteCameras.get(path) && noteCameras.get(other)?.zoom === 2, "rest saved old name", [noteCameras.get(path), noteCameras.get(other)]);
			}
		}
	} else if (id === "G17") {
		const show = hide(o);
		requireThat(!o.commitCameraScale(1), "finish accepted");
		mode.setOverride(true);
		show(); switchTo(); await frames(6);
		o.retryCanvasOffReset();
		requireThat(!o.canvasOffResetPending && o.pinchScaleNow === 1 && !surfaceExtents.owesShrinkX(other), "old refusal reached new note");
	} else if (id === "G39b") {
		api.ink(1.7);
		s.scrollLeft = 300;
		requireThat(s.scrollLeft >= 290, "missing sideways room", pose());
		await hold(o, .5); lift(o);
		o.retirePanSettle("input");
		s.scrollLeft = 0;
		await frames(24);
		requireThat(o.pinchScaleNow === 1 && !surfaceExtents.owesShrinkX(path), "room left behind", pose());
	} else if (id === "G44") {
		await api.ownRoom();
		await api.gapPull(true);
		s.scrollTop -= 14;
		s.dispatchEvent(new Event("scroll"));
		const before = api.gapRead().gaps[3];
		const height = o.regularPage.height, line = view.lineBlockAt.bind(view);
		view.lineBlockAt = (p: number) => p === view.state.doc.length
			? { bottom: (height - 24 - o.paperOriginLayout) * view.scaleY } : line(p);
		o.syncRegularPage();
		const after = api.gapRead().gaps[3];
		requireThat(before > 0 && before < 64 && Math.abs(after - before) < .1, "stale bottom gap", [before, after]);
	} else if (id === "G22") {
		save(other, 3); o.noteCameraMoved(); switchTo();
		requireThat(o.noteCameraRestTimer == null, "old rest timer still armed");
		await frames(40);
		requireThat(noteCameras.get(other)?.zoom === 3 && o.pinchScaleNow === 3, "lost second camera");
	} else if (id === "G25") {
		api.setRow("show");
		o.noteZoomControls.refresh();
		const el = o.noteZoomControls.element;
		requireThat(el.textContent.includes("200%"), "missing 200% control", el.textContent);
		switchTo();
		requireThat(!o.regularPage && el.textContent.includes("100%"), "old page or bar", [o.regularPage?.path, el.textContent]);
	} else if (id.startsWith("G21")) {
		wheel(o, 1.5); switchTo();
		requireThat(!o.wheelZoomRun.isLive && !o.wheelZoomTimer, "old wheel still live");
		await frames(2);
		if (id === "G21-wheel") { wheel(o, 1.2); wheel(o, 1.5); o.endWheelZoomRun(); }
		if (id === "G21-bar") requireThat(o.zoomNoteBy(1.25), "bar blocked");
		if (id === "G21-pinch") { o.pinch("start", 1, center); o.pinch("move", 1.2, center); o.pinch("move", 2, center); }
		await frames(14);
		requireThat(o.pinchScaleNow > 1 && (id !== "G21-pinch" || o.pinchPreview), "old timer interrupted next zoom", o.pinchScaleNow);
	} else {
		if (id === "G23-wheel") wheel(o, 4.2);
		else { await hold(o); if (id !== "G23-hold") lift(o); }
		requireThat(o.pinchScaleNow > 8, "missing overshoot", o.pinchScaleNow);
		if (id === "G33") {
			const show = hide(o);
			await frames(40); show(); await frames(6);
			o.saveNoteCamera("rest");
			requireThat(o.pinchScaleNow === 8 && noteCameras.get(path)?.zoom === 8, "hidden finish lost", [o.pinchScaleNow, noteCameras.get(path)]);
		} else if (id === "Z2f" || id === "G23-close") {
			const commits = watch(o);
			view.destroy();
			commits.length = 0;
			const saved = JSON.stringify(noteCameras.get(path));
			await frames(40);
			requireThat(!commits.length && !o.pinchGive && JSON.stringify(noteCameras.get(path)) === saved, "late camera write", [commits, saved, noteCameras.get(path), !!o.container]);
			if (id === "G23-close") requireThat(noteCameras.get(path)?.zoom === 8, "closed camera not capped", saved);
		} else {
			switchTo();
			if (id === "G20") {
				for (let i = 0; i < 40; i++) {
					await frames();
					requireThat(!o.pinchGive && !o.measureHold && !o.heldRaster && !o.pinchPreview &&
						o.committedCanvas.style.visibility !== "hidden" && o.paintedPath === other &&
						o.freeStrokes(other).length === 1 && o.freeStrokes(other)[0].id === "other-mark", "stale picture", [i, o.paintedPath, !!o.pinchGive]);
				}
				requireThat(o.pinchScaleNow === 2 && !o.getNoteViewportState().busy, "new camera or bar blocked");
			} else {
				await frames(40);
				requireThat(o.pinchScaleNow === 1 && noteCameras.get(path)?.zoom === 8, "departure lost camera", [o.pinchScaleNow, noteCameras.get(path)]);
				switchTo(info); await frames(8);
				requireThat(o.pinchScaleNow === 8, "wrong reopened zoom", o.pinchScaleNow);
			}
		}
	}
}

function showWithoutResize(view: any) { view.dom.style.removeProperty("display"); }

async function picture(id: string, o: any) {
	if (id === "Z3d") mode.setOverride(true);
	o.armExtentBuild = () => {};
	o.extentHolds = () => false;
	await api.scaleTo(2);
	const write = async (x: number, y: number) => {
		const r = await api.drawAcross([x, x + 14, x + 28, x + 42], y, 2500 + x + y);
		requireThat(r.count === 1, "missing seed stroke", r);
	};
	await write(420, 240);
	await write(660, 460);
	const p = inlineInk.strokes(path)[0]!.points[0]!;
	const x = p.x + 8, y = p.y + o.view.scrollDOM.clientHeight / o.fontZoom + 10;
	if (id !== "Z3b") inlineInk.applyAdd(path, [{ id: "lower-mark", tool: "pen", color: "#000000", width: 3, createdAt: 3,
		points: [{ x, y, pressure: .5, t: 0 }, { x: x + 30, y: y + 4, pressure: .5, t: 10 }],
		bbox: { x: x - 4, y: y - 4, width: 38, height: 12 } } as import("../../src/ink/Stroke").InkStroke]);
	o.repaint();
	o.armOverviewBuild(o.lastPaintCam, o.freeStrokes(path));
	for (let n = 0; n < 90 && !(o.overview && o.overviewHolds(o.overview, o.freeStrokes(path))); n++) await frames();
	const prior = o.overview;
	requireThat(prior && prior.count === (id === "Z3b" ? 2 : 3), "missing initial picture", [prior?.count, !!o.overviewBuild]);
	if (id === "G42") {
		const original = o.heldRasterSource.bind(o);
		o.heldRasterSource = (...args: unknown[]) => {
			const p = original(...args);
			if (p) return p;
			o.standIn = prior;
			return { src: prior, f: 1, offX: 0, offY: 0, count: prior.count, generation: prior.generation,
				shownMoves: o.shownMoves, world: { x: 0, y: 0, width: 900, height: 800 }, clip: false };
		};
		await hold(o);
		requireThat(o.committedCanvas.style.visibility === "hidden", "stand-in did not cover ink");
		lift(o);
		const send = pen();
		send("down", 450); send("move", 480); send("up", 480);
		for (let n = 0; n < 40; n++) {
			requireThat(inlineInk.strokes(path).length === 4 && (o.committedCanvas.style.visibility !== "hidden" ||
				o.heldRaster?.count === 4), "new ink hidden", n);
			await frames();
		}
		return;
	}
	const inside = id === "Z3c";
	await write(inside || id === "Z3b" ? 540 : 820, id === "Z3b" ? 600 : 350);
	const added = inlineInk.strokes(path).at(-1)!;
	const fits = (p: any, b: any) => b.x >= p.at.x && b.y >= p.at.y && b.x + b.width <= p.at.x + p.pen.width / (p.backing * p.at.zoom)
		&& b.y + b.height <= p.at.y + p.pen.height / (p.backing * p.at.zoom);
	requireThat(fits(prior, added.bbox) === inside, "wrong premise", added.bbox);
	if (id === "Z3e") {
		await frames(12);
		inlineInk.applyRemove(path, [added.id]);
		o.scheduleRepaint();
	}
	await frames(35);
	const saved = ink();
	const releasePass = holdAnchorPass();
	o.pinch("start", 1, center);
	for (let n = 1; n <= 8; n++) {
		o.pinch("move", 1 - .06 * n, center);
		await frames();
		const p = o.heldRaster?.src;
		requireThat(p && p.pen.isConnected && p.count === inlineInk.strokes(path).length, "incomplete picture", [n, p?.count, o.overview?.count]);
		const painted = (point: { x: number; y: number }) => {
			const k = p.backing * p.at.zoom;
			const data = p.pen.getContext("2d").getImageData((point.x - p.at.x) * k - 3, (point.y - p.at.y) * k - 3, 7, 7).data;
			return data.some((a: number, i: number) => i % 4 === 3 && a > 0);
		};
		for (const stroke of inlineInk.strokes(path)) requireThat(painted(stroke.points[0]!), "missing stroke", [n, stroke.bbox]);
		if (id === "Z3e") requireThat(!painted(added.points[0]!), "erased stroke returned");
	}
	lift(o); await frames(6);
	requireThat(ink() === saved && !o.pinchPreview, "landing changed ink", [saved, ink(), !!o.pinchPreview]);
	releasePass();
}

async function followUp(id: string, o: any) {
	if (id === "B1") {
		await api.scaleTo(2);
		const seed = await api.drawAcross([360, 390, 410], 248, 7591);
		await frames(12);
		requireThat(seed.count === 1 && undoDepth(o.view.state) > 0 && o.pinchScaleNow === 2, "missing undo step", seed);
		const el = document.elementFromPoint(450, 375)!;
		const erase = (down: boolean) => el.dispatchEvent(new PointerEvent(down ? "pointerdown" : "pointerup", {
			pointerType: "pen", pointerId: 7592, isPrimary: true, bubbles: true, cancelable: true,
			clientX: 450, clientY: 375, button: 5, buttons: down ? 32 : 0, pressure: down ? .5 : 0,
		}));
		erase(true);
		requireThat(o.mode === "erase" && o.frame.locked && inlineInk.strokes(path).length === 1, "missing held eraser", o.mode);
		api.setEnabled(false);
		await frames(3);
		requireThat(o.canvasOffResetPending && undo(o.view) && !o.frame.locked && inlineInk.strokes(path).length === 0, "editor did not undo");
		erase(false);
		await frames(12);
		const rest = [o.pinchScaleNow, o.canvasOffResetPending];
		const stroke = await api.drawAcross([420, 450, 480, 510], 375, 7593);
		requireThat(rest[0] === 1 && !rest[1] && stroke.built && stroke.count === 1 && !stroke.busy, "first stroke after Undo", [rest, stroke]);
		return;
	}
	if (/^B[234]/.test(id)) return pictureFollowUp(id, o);
	return contactFollowUp(id, o);
}

async function contactFollowUp(id: string, o: any) {
	const view = o.view, s = view.scrollDOM;
	if (id === "B5") {
		mode.setOverride(true);
		await api.scaleTo(.75);
		surfaceExtents.grow(path, { x: 5200, y: 0 });
		o.updateExtent(true);
		s.scrollLeft = 2300;
		requireThat(o.pinchScaleNow === .75 && s.scrollLeft > 1400, "no empty space", [o.pinchScaleNow, s.scrollLeft]);
		mode.setOverride(false);
		await frames(5);
		const across = pageAcross(o), r = o.regularPage?.el.getBoundingClientRect();
		const stroke = await api.drawAcross([420, 450, 480].map(x => x + across), 375, 8200);
		requireThat(o.pinchScaleNow === .75 && r && r.left <= 420 + across && r.right >= 480 + across && stroke.count === 1, "paper stayed offscreen", [s.scrollLeft, across, r?.left, r?.right, stroke]);
		return;
	}
	if (id.startsWith("B6")) {
		const r = o.router, el = document.elementFromPoint(450, 375)!;
		const finger = (type: string, n: number, x: number) => el.dispatchEvent(new PointerEvent("pointer" + type, {
			pointerType: "touch", isPrimary: n !== 82, pointerId: n, bubbles: true, cancelable: true,
			clientX: x, clientY: 375, button: type === "move" ? -1 : 0, buttons: type === "up" ? 0 : 1, pressure: .5,
		}));
		const start = () => { finger("down", 81, 370); finger("down", 82, 530); };
		if (id === "B6-finger") {
			r.cb.fingerInk = () => true;
			finger("down", 80, 420); finger("move", 80, 450);
			requireThat(r.activeIsFinger && o.builder && r.touchPos.size === 1, "missing finger ink", [r.touchPos.size, r.activeIsFinger]);
			api.setEnabled(false);
			finger("up", 80, 450);
			r.cb.fingerInk = () => false;
		} else {
			start();
			requireThat(r.touchPos.size === 2, "missing held pair");
			api.setEnabled(false);
			r.retireAllContactsOnNativeEnd();
		}
		requireThat(!r.touchPos.size && !o.builder, "lift did not finish");
		api.setEnabled(true);
		start();
		finger("move", 82, 590); finger("move", 82, 730);
		await frames(2);
		const k = o.pinchScaleNow;
		finger("up", 82, 730); finger("up", 81, 370);
		requireThat(k > 1, "first pinch lost", [k, r.touchPos.size]);
		return;
	}
	await api.scaleTo(id === "B7" ? .75 : 2);
	if (id === "B7") {
		const across = pageAcross(o), at = { x: center.x + across, y: center.y };
		await hold(o, 11.2, at); lift(o, at);
		const send = pen(across);
		send("down", 450);
		const position = () => [o.inkLayer, view.contentDOM].flatMap(el => {
			const r = el.getBoundingClientRect();
			return [r.left, r.top];
		});
		const before = position();
		requireThat(o.pinchGive?.paused && o.builder && (o.previewInkOffset || o.previewInkOffsetY), "zero offset", [o.previewInkOffset, o.previewInkOffsetY, before]);
		mode.setOverride(true);
		send("move", 480);
		const now = position();
		await frames(2);
		const later = position();
		send("up", 510);
		requireThat([now, later].every(p => p.every((v, i) => Math.abs(before[i]! - v) < .01)), "page moved during stroke", [before, now, later]);
		await frames(42);
		requireThat(!o.pinchGive && !o.measureHold && !o.pinchPreview && o.pinchScaleNow === 8 && inlineInk.strokes(path).length === 1,
			"unfinished return after pen-up", [o.pinchScaleNow, !!o.pinchGive, !!o.measureHold, inlineInk.strokes(path).length]);
		return;
	}
	await api.ownRoom();
	const page = o.regularPage, scale = o.cssScale, layout = o.viewportLayout;
	const line = view.lineBlockAt.bind(view);
	const height = (1000 + layout.height * layout.externalScale) / scale;
	let h = height;
	view.lineBlockAt = (p: number) => p === view.state.doc.length
		? { bottom: (h - o.paperOriginLayout) * view.scaleY } : line(p);
	o.syncRegularPage();
	o.clearViewportPan();
	o.setViewportScroll(0, 530);
	s.scrollTop = 516;
	s.dispatchEvent(new Event("scroll"));
	const r = o.scrollResidual;
	const gap = () => s.scrollTop * scale - o.panY() - (page.height * scale - layout.height * layout.externalScale);
	const pre = [gap(), r.top, r.y, o.panY(), s.scrollTop];
	requireThat(scale === 2 && pre[0] === 32 && !r.y && !o.panY() && s.scrollTop === 516, "missing native scroll", pre);
	h -= 24;
	o.syncRegularPage();
	requireThat(Math.abs(gap() - 32) < .01, "stale native scroll", [pre, gap()]);
}

async function pictureFollowUp(id: string, o: any) {
	const small = id.startsWith("B3");
	if (id === "B3-canvas") mode.setOverride(true);
	await api.scaleTo(small ? .75 : 2);
	const s = o.view.scrollDOM;
	if (id === "B2") { s.scrollTop = 380; await frames(8); }
	const draw = async (x: number, y: number) => {
		const result = await api.drawAcross([x, x + 10, x + 20, x + 30], y, 9010 + x);
		requireThat(result.count === 1, "pen missed", [x, y, result]);
	};
	await draw(410 + (small ? pageAcross(o) : 0), 250);
	const first = inlineInk.strokes(path)[0]!.points[0]!;
	const mark = (name: string, x: number, y: number) => ({
		id: name, tool: "pen", color: "#000000", width: 3, createdAt: 4,
		points: [{ x, y, pressure: .5, t: 0 }, { x: x + 20, y: y + 4, pressure: .5, t: 10 }],
		bbox: { x: x - 4, y: y - 4, width: 28, height: 12 },
	} as import("../../src/ink/Stroke").InkStroke);
	const cam = o.lastPaintCam;
	const below = mark("lower", first.x, Math.max(first.y + s.clientHeight / o.fontZoom, cam.y + o.cssHeight / cam.zoom) + 15);
	const seeds = [below];
	if (id === "B2") seeds.push(mark("upper", first.x, 12));
	if (id === "B4-building") for (let i = 0; i < 600; i++) seeds.push(mark("seed-" + i, first.x + i % 8, first.y + 20 + i / 4));
	inlineInk.applyAdd(path, seeds);
	o.repaint();
	const strokes = () => o.committedStrokes(o.freeStrokes(path));
	o.repaintScrollOnly = false;
	if (small) o.armExtentBuild(o.lastPaintCam, strokes(), committedFloorFor(o.committedBacking, o.dpr));
	else o.armOverviewBuild(o.lastPaintCam, strokes());
	const ready = () => small ? o.extentRaster && o.extentHolds(o.extentRaster, o.lastPaintCam, strokes()) :
		o.overview && o.overviewHolds(o.overview, strokes());
	for (let n = 0; n < 120 && !ready(); n++) await frames();
	const prior = small ? o.extentRaster : o.overview;
	requireThat(ready() && (!small || !o.overview), "initial picture missing", [small, !!o.extentRaster, !!o.overview, !!o.extentBuild, !!o.overviewBuild, o.extentPieceAllowed(), below.bbox]);
	if (id === "B2") {
		s.scrollTop += 16;
		await frames(8);
		requireThat(o.repaintScrollOnly, "last paint was not scroll only");
	}
	const schedule = o.scheduleOverviewPiece;
	if (id === "B4-building") o.scheduleOverviewPiece = () => {};
	const x = small ? 600 : 790;
	await draw(x, 356);
	const word = inlineInk.strokes(path).at(-1)!;
	const right = small ? prior.world.x1 : prior.at.x + prior.pen.width / (prior.backing * prior.at.zoom);
	requireThat(word.bbox.x > right, "word did not reach margin", [word.bbox, right]);
	if (id === "B4-erase") {
		for (let n = 0; n < 100 && !ready(); n++) await frames();
		requireThat(ready(), "no margin picture before erase");
		const el = document.elementFromPoint(x, 356)!;
		for (const type of ["down", "move", "up"]) el.dispatchEvent(new PointerEvent("pointer" + type, {
			pointerType: "pen", pointerId: 9132, isPrimary: true, bubbles: true, cancelable: true, button: type === "move" ? -1 : 5,
			clientX: x + (type === "down" ? 0 : 12), clientY: 356, buttons: type === "up" ? 0 : 32, pressure: .5,
		}));
		requireThat(!inlineInk.strokes(path).some(t => t.id === word.id) && inlineInk.strokes(path).length === 2, "whole stroke not erased");
	}
	if (id === "B4-building") {
		o.scheduleOverviewPiece = schedule;
		requireThat(o.overviewBuild && !ready(), "missing pending replacement");
	} else {
		await frames(35);
		requireThat(ready() || (o.overview && o.overviewHolds(o.overview, strokes())), "picture not ready at rest", [!!o.overview, !!o.extentRaster]);
	}
	const saved = ink();
	const releasePass = holdAnchorPass();
	o.pinch("start", 1, center);
	for (let n = 1; n <= 10; n++) {
		o.pinch("move", 1 - n * .075, center);
		await frames();
		const src = o.heldRaster?.src;
		requireThat(src?.pen.isConnected && src.count === inlineInk.strokes(path).length, "ink missing in zoom", [n, src?.count, !!o.overviewBuild, !!o.extentRaster, o.pinchScaleNow]);
		const pixel = (point: {x: number; y: number}) => {
			const k = src.backing * src.at.zoom;
			const data = src.pen.getContext("2d").getImageData((point.x - src.at.x) * k - 4, (point.y - src.at.y) * k - 4, 9, 9).data;
			return data.some((a: number, i: number) => i % 4 === 3 && a > 0);
		};
		requireThat(pixel(first) && pixel(below.points[0]!) && pixel(word.points[0]!) === (id !== "B4-erase"), "missing or stale pixels", n);
	}
	lift(o); await frames(6);
	requireThat(ink() === saved && !o.pinchPreview, "landing changed ink", [saved, ink(), !!o.pinchPreview]);
	releasePass();
}

import { emptyPage, parsePage, serializePage } from "../../src/model/PageData";
import { setTipMode } from "../../src/inline/TipMode";

async function zoomExperiment(pane: object, name: string) {
	const events: { event: string; frame: number; detail: unknown }[] = [];
	(window as any).zoomEvents = events;
	let frame = 0;
	const tick = () => { frame++; requestAnimationFrame(tick); };
	requestAnimationFrame(tick);
	mode.install();
	const disk = new Map<string, string>();
	setNoteCameraStore({ load: key => disk.get(key), save: (key, value) => { disk.set(key, JSON.stringify(value)); } });
	await rig.runTearMount(1, 0, pane, true, { fx: .5, fy: .5 });
	rig.setScrollExpansionEnabled(false);
	api.setEnabled(true);
	await frames(4);
	const o: any = overlayForPath(path);
	requireThat(o && !o.canvasMode && o.noteZoomOn(), "regular note did not mount");
	const record = (event: string, detail?: unknown) => events.push({ event, frame, detail });
	const s: HTMLElement = o.view.scrollDOM;
	const pose = () => [o.pinchScaleNow, s.scrollLeft, s.scrollTop];
	for (const type of ["pointerdown", "pointermove", "pointerup", "wheel"]) {
		window.addEventListener(type, event => {
			const e = event as PointerEvent & WheelEvent;
			record(type, { id: e.pointerId, x: e.clientX, y: e.clientY, dy: e.deltaY, ctrl: e.ctrlKey, pose: pose() });
		}, true);
	}
	const ctx = { o, s, pose, record, frame: () => frame };
	if (name.startsWith("undo-")) return undoContact(ctx, name.slice(5));
	if (name.startsWith("navigate-")) return returnToTop(ctx, name.slice(9));
	if (name.startsWith("measure-")) return measureRename(ctx, name.slice(8));
	return openDuringRead(ctx, name);
}
(window as any).zoomExperiment = zoomExperiment;

type ZoomContext = {
	o: any; s: HTMLElement; pose: () => number[]; frame: () => number;
	record: (event: string, detail?: unknown) => void;
};

async function undoContact({ o, s, record, pose, frame }: ZoomContext, arm: string) {
	const canvas = arm.startsWith("canvas");
	const k = arm.endsWith("small") ? .75 : 2;
	if (canvas) mode.setOverride(true);
	await api.scaleTo(k);
	const seed = await api.drawAcross([360, 390, 410], 248, 7591);
	await frames(12);
	requireThat(seed.count === 1 && undoDepth(o.view.state) === 1 && o.pinchScaleNow === k, "missing Undo step", seed);
	if (canvas) {
		surfaceExtents.grow(path, { x: 5200, y: 0 });
		o.updateExtent(true);
		s.scrollLeft = 2400;
		requireThat(o.canvasMode && s.scrollLeft === 2400, "empty canvas not reached", pose());
	}
	const el = document.elementFromPoint(450, 375)!;
	const erase = (down: boolean) => el.dispatchEvent(new PointerEvent(down ? "pointerdown" : "pointerup", {
		pointerType: "pen", pointerId: 7592, isPrimary: true, bubbles: true, cancelable: true,
		clientX: 450, clientY: 375, button: 5, buttons: down ? 32 : 0, pressure: down ? .5 : 0,
	}));
	erase(true);
	requireThat(o.mode === "erase" && o.frame.locked && !o.builder && inlineInk.strokes(path).length === 1,
		"eraser did not lock on blank paper", o.mode);
	const commits = watch(o);
	const resize = o.handleResize.bind(o);
	let resizes = 0;
	o.handleResize = (...args: unknown[]) => { resizes++; record("resize"); return resize(...args); };
	const finish = o.endLiveGestureForHistory.bind(o);
	let unlocked = false;
	o.endLiveGestureForHistory = () => {
		finish();
		unlocked = o.inUpdate && !o.frame.locked;
		record("history unlock", [unlocked, pose()]);
	};
	const retry = o.retryCanvasOffReset.bind(o);
	let deferred = false;
	o.retryCanvasOffReset = (reason?: "input") => {
		if (o.inUpdate && !o.frame.locked) deferred = true;
		record("retry", [o.inUpdate, o.frame.locked, pose(), reason]);
		return retry(reason);
	};
	if (canvas) mode.setOverride(false);
	else { api.setEnabled(false); await frames(3); }
	requireThat(!o.canvasMode && !!o.canvasOffResetPending === !canvas && o.frame.locked &&
		o.pinchScaleNow === k && (!canvas || s.scrollLeft === 2400), "mode change moved the held eraser", pose());
	requireThat(undo(o.view) && !o.frame.locked && !inlineInk.strokes(path).length && unlocked && (canvas || deferred), "Undo did not defer placement");
	record("Undo", pose());
	erase(false);
	const lift = frame(), sizeAtLift = resizes;
	record("eraser lifted", pose());
	if (canvas && arm.includes("contact")) {
		const wait = arm.includes("delayed") ? 1 : 0;
		if (wait) await frames();
		const pane = s.getBoundingClientRect();
		const across = k < 1 ? Math.round(pane.left + pane.width / 2 - 465) : 0;
		record("contact across", across);
		const first = api.drawAcross([420, 450, 480, 510].map(x => x + across), 375, 7593);
		requireThat(frame() === lift + wait, "contact missed the selected frame");
		const stroke = await first;
		record("first contact", stroke);
		return { zoom: o.pinchScaleNow, k, onPage: stroke.built && stroke.count === 1 && !stroke.busy };
	}
	if (canvas) {
		await frames();
		const box = o.regularPage?.el.getBoundingClientRect();
		requireThat(box && frame() === lift + 1, "missing regular page on the next frame");
		const across = k < 1 ? pageAcross(o) : 0;
		record("first regular frame", [pose(), across, box.left, box.right, resizes - sizeAtLift]);
		return { zoom: o.pinchScaleNow, k, onPage: box.left <= 420 + across && box.right >= 510 + across };
	}
	if (arm.endsWith("late")) await frames(12);
	else requireThat(o.canvasOffResetPending && o.pinchScaleNow === 2 && resizes === sizeAtLift, "reset already ran");
	const gap = frame() - lift;
	requireThat(gap === (arm.endsWith("late") ? 12 : 0), "wrong frame gap", gap);
	if (arm.startsWith("wheel")) {
		const e = new WheelEvent("wheel", { deltaY: 45, bubbles: true, cancelable: true, clientX: 450, clientY: 375 });
		record("wheel target", [!!o.regularPage, o.router.isStroking, o.frame.locked, !!o.pinchPreview]);
		s.dispatchEvent(e);
		record("wheel returned", [pose(), e.defaultPrevented]);
		return { zoom: o.pinchScaleNow, pending: o.canvasOffResetPending, consumed: e.defaultPrevented, commits };
	}
	const sample = o.router.sampleFrom.bind(o.router);
	const mapped: number[][] = [];
	o.router.sampleFrom = (e: PointerEvent) => {
		if (e.pointerId === 7593) mapped.push([o.pinchScaleNow, +o.canvasOffResetPending, commits.length]);
		return sample(e);
	};
	const points = () => inlineInk.strokes(path).map(stroke => stroke.points.map(p => [p.x, p.y, p.pressure]));
	const drawing = api.drawAcross([420, 450, 480, 510], 375, 7593);
	const atLift = points();
	requireThat(frame() === lift + gap && mapped.length, "pen was not mapped synchronously", mapped);
	const stroke = await drawing;
	await frames(12);
	record("stroke settled", [pose(), mapped, stroke]);
	return { built: stroke.built, claimed: stroke.claimed, count: stroke.count, busy: stroke.busy,
		steps: undoDepth(o.view.state), first: mapped[0], atLift, settled: points(), commits, zoom: o.pinchScaleNow };
}

function refuseOpening({ o, record }: ZoomContext) {
	let held = true, refusals = 0;
	const commit = o.commitCameraScale.bind(o);
	o.commitCameraScale = (...args: unknown[]) => {
		const refuse = held && args[5] === true;
		const valid = o.scaleGeometryValid;
		if (refuse) o.scaleGeometryValid = false;
		try {
			const result = commit(...args);
			if (refuse && !result) refusals++;
			record("camera", [args[0], refuse, result]);
			return result;
		} finally { if (refuse) o.scaleGeometryValid = valid; }
	};
	return () => {
		requireThat(refusals > 0 && o.noteCameraRestore !== null, "opening never waited for geometry", [refusals, o.restoreWhenSized, o.noteCameraRestore]);
		held = false;
	};
}

async function returnToTop(ctx: ZoomContext, arm: string) {
	const { o, s, pose, record } = ctx;
	noteCameras.save(path, { zoom: 2, left: 0, top: 80 });
	const ready = refuseOpening(ctx);
	o.armNoteCameraRestore(path);
	await frames(4);
	requireThat(o.noteCameraRestore === path && pose().join() === "1,0,0", "camera not waiting at the top", pose());
	ready();
	const target = document.elementFromPoint(450, 375)!;
	const penPan = (type: string, y: number) => target.dispatchEvent(new PointerEvent("pointer" + type, {
		bubbles: true, cancelable: true, pointerType: "pen", isPrimary: true, pointerId: 310,
		clientX: 450, clientY: y, button: type === "move" ? -1 : 0, buttons: type === "up" ? 0 : 1, pressure: .5,
	}));
	const notch = (deltaY: number) => s.dispatchEvent(new WheelEvent("wheel", {
		ctrlKey: true, bubbles: true, cancelable: true, clientX: 450, clientY: 375, deltaY,
	}));
	if (arm === "drag" || arm === "release") {
		setTipMode("pan");
		penPan("down", 375);
		penPan("move", 330);
		await frames(2);
		record("away", pose());
		requireThat(o.mode === "pan" && s.scrollTop === 45, "pan did not move", pose());
		penPan("move", 375);
		await frames(2);
		if (arm === "release") penPan("up", 375);
	} else if (arm === "pinch") {
		const finger = (type: string, id: number, x: number) => target.dispatchEvent(new PointerEvent("pointer" + type, {
			pointerType: "touch", pointerId: id, isPrimary: id === 81, clientX: x, clientY: 375,
			button: type === "move" ? -1 : 0, buttons: type === "up" ? 0 : 1, bubbles: true, cancelable: true,
		}));
		finger("down", 81, 370); finger("down", 82, 530);
		finger("move", 82, 570);
		finger("move", 82, 574);
		o.flushPinch(false);
		requireThat(o.pinchRefScale === 1, "pinch not accepted", o.pinchRefScale);
		requireThat(o.pinchScaleNow > 1, "pinch never left 100%");
		record("pinch away", pose());
		finger("move", 82, 542.8);
		o.flushPinch(false);
		finger("up", 82, 542.8); finger("up", 81, 370);
	} else if (arm === "wheel") {
		notch(-100); notch(-100);
		o.flushPinch(false);
		record("wheel away", pose());
		requireThat(o.wheelZoomRun.isLive && o.pinchScaleNow > 1, "wheel did not zoom", pose());
		notch(100); notch(100);
		o.flushPinch(false);
		o.endWheelZoomRun();
	} else if (arm === "refused") {
		const state = o.getNoteViewportState;
		o.getNoteViewportState = () => ({ ...state.call(o), busy: true });
		try { requireThat(notch(-100) && !o.wheelZoomRun.isLive, "busy wheel was claimed"); }
		finally { o.getNoteViewportState = state; }
	} else requireThat(arm === "untouched", "unknown navigation", arm);
	record("before retry", [pose(), o.mode, o.noteCameraRestore, o.restoreWhenSized]);
	requireThat(pose().join() === "1,0,0" && (o.mode === "pan") === (arm === "drag") &&
		o.pinchRefScale == null && !o.wheelZoomRun.isLive, "gesture did not return to its opening pose", pose());
	const outcome = o.restoreNoteCamera(path);
	record("explicit retry", [outcome, pose()]);
	if (arm === "drag") penPan("up", 375);
	const poses = [pose()];
	for (let i = 0; i < 10; i++) { await frames(); poses.push(pose()); record("after retry", pose()); }
	return { poses, pending: o.noteCameraRestore, waiting: o.restoreWhenSized, outcome };
}

const movedPath = "renamed-note.md";
function moveRecords(from: string) {
	inlineInk.handleRename(from, movedPath);
	surfaceExtents.handleRename(from, movedPath);
	noteCameras.handleRename(from, movedPath);
	reload.renameOpenNote(from, movedPath);
}

async function measureRename({ o, pose, record }: ZoomContext, order: string) {
	const file = o.currentFile();
	const editor = () => { file.path = movedPath; o.view.dispatch({}); record("editor rename", o.lastPath); };
	const vault = () => { moveRecords(path); record("vault rename", o.lastPath); };
	noteCameras.save(path, { zoom: 2, left: 0, top: 80 });
	const restore = o.restoreNoteCamera.bind(o);
	const attempts: string[] = [];
	o.restoreNoteCamera = (p: string) => {
		const outcome = restore(p);
		attempts.push(outcome);
		record("camera attempt", [p, o.filePath(), outcome, pose()]);
		return outcome;
	};
	o.armNoteCameraRestore(path);
	requireThat(o.noteCameraRestore === path && !attempts.length, "missing pending camera measure");
	const vaultFirst = order.startsWith("vault"), split = !order.endsWith("together");
	const first = vaultFirst ? vault : editor, last = vaultFirst ? editor : vault;
	first();
	if (!split) last();
	await frames(3);
	requireThat(attempts.length && (!split || !noteCameras.get(o.filePath())), "no split measure", attempts);
	if (split) last();
	await frames(20);
	requireThat(o.currentFile() === file && o.lastPath === movedPath && noteCameras.get(movedPath)?.zoom === 2,
		"camera or file not transferred", [o.lastPath, noteCameras.get(movedPath)]);
	return { pose: pose(), pending: o.noteCameraRestore, restored: attempts.filter(x => x === "restored").length };
}

function samplePage(id: string) {
	const page = emptyPage(id);
	page.surface = "inline";
	for (const [index, color] of ["#ff00ff", "#165274"].entries()) {
		page.strokes.push({ id: "stroke-" + index, tool: "pen", color, width: 9, createdAt: index + 1,
			points: Array.from({ length: 16 }, (_, i) => ({
				x: 105 + i * 6, y: 128 + 55 * index + Math.sin(i) * 18, pressure: .8, t: i * 9,
			})), bbox: { x: 85, y: 90 + 55 * index, width: 130, height: 80 } });
	}
	return serializePage(page);
}

function paintGeometry(o: any, file: string) {
	const layer = o.committedCanvas as HTMLCanvasElement, rect = layer.getBoundingClientRect();
	const view = o.view.scrollDOM.getBoundingClientRect(), camera = o.camera.snapshot;
	const stroke = inlineInk.strokes(file)[0]!;
	const dy = o.lineAnchorDy(stroke);
	const points = stroke.points.map(p => [
		rect.left + (p.x - camera.x) * camera.zoom * o.cssScale,
		rect.top + (p.y + dy - camera.y) * camera.zoom * o.cssScale,
	] as const);
	const xs = points.map(p => p[0]), ys = points.map(p => p[1]);
	return {
		dy,
		bounds: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)],
		inView: points.every(([x, y]) => x >= Math.max(view.left, rect.left) && x < Math.min(rect.right, view.right)
			&& y >= Math.max(view.top, rect.top) && y < Math.min(rect.bottom, view.bottom)),
		visible: layer.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }),
	};
}

async function openDuringRead(ctx: ZoomContext, arm: string) {
	const { o, pose, record } = ctx;
	const initial = "opening.md", id = "saved-page";
	const info = o.view.state.field(editorInfoField), file = { path: initial };
	const open = (target: typeof file) => o.view.dispatch({ effects: setBrowserEditorInfo.of({ ...info, file: target }) });
	const bytes = samplePage(id);
	const host = inlineInk.host!, pageId = host.readPageId.bind(host), load = host.loadSidecar.bind(host);
	const cached = arm.includes("cached"), control = arm.startsWith("visible");
	let key = initial, reads = 0, resolved = false, asks = 0, changedResult: boolean | undefined;
	let release!: () => void, releaseSecond!: () => void, complete!: () => void;
	const completed = new Promise<void>(resolve => { complete = resolve; });
	const gate = new Promise<void>(resolve => { release = resolve; });
	const second = new Promise<void>(resolve => { releaseSecond = resolve; });
	host.readPageId = p => p === key ? id : pageId(p);
	host.loadSidecar = async p => {
		if (p !== id) return load(p);
		reads++;
		record("sidecar", p);
		if (!cached) await gate;
		return parsePage(bytes, id);
	};
	if (cached) {
		await inlineInk.ensureLoaded(initial, true);
		host.sidecarChanged = async () => { await gate; return false; };
	}
	const ensure = inlineInk.ensureLoaded.bind(inlineInk);
	inlineInk.ensureLoaded = async (p, ask) => {
		const first = p === initial && ask && ++asks === 1;
		const changed = await ensure(p, ask);
		if (first) {
			changedResult = changed;
			resolved = true;
			record("first result", changed);
			complete();
		} else if (arm === "remount" && p === initial && ask) await second;
		return changed;
	};
	const join = arm.includes("join") ? ensure(initial, true) : undefined;
	const ready = control ? null : refuseOpening(ctx);
	if (!control) noteCameras.save(initial, { zoom: 2, left: 0, top: 80 });
	open(file);
	await frames(14);
	const identity = inlineInk.captureHistoryIdentity(initial);
	const original = o.container;
	requireThat(reads === 1 && asks === 1 && !resolved && o.currentFile() === file && o.lastPath === initial &&
		pose().join() === "1,0,0" && (control || o.noteCameraRestore === initial),
		"first read did not wait at its opening pose", [reads, asks, resolved, pose(), o.noteCameraRestore]);
	const editor = () => {
		file.path = movedPath;
		o.view.dispatch({});
		record("editor rename", o.lastPath);
	};
	const vault = () => {
		key = movedPath;
		moveRecords(initial);
		record("vault rename", inlineInk.pathForHistoryIdentity(identity));
	};
	const renamed = ["rename", "cached-rename", "join", "reuse", "switch"].includes(arm);
	if (renamed) { file.path = movedPath; vault(); }
	if (arm === "editor-gap") editor();
	if (arm === "vault-gap") vault();
	if (renamed) requireThat(o.lastPath === movedPath && o.noteCameraRestore === movedPath &&
		o.currentFile() === file && inlineInk.pathForHistoryIdentity(identity) === movedPath, "unwitnessed rename");
	if (arm === "reuse" || arm === "switch") {
		const replacement = { path: arm === "reuse" ? initial : "elsewhere.md" };
		open(replacement);
		await frames(6);
		requireThat(o.currentFile() === replacement && o.lastPath === replacement.path &&
			inlineInk.captureHistoryIdentity(replacement.path) !== identity, "switch did not replace the file");
	} else if (arm === "remount") {
		o.unmount();
		requireThat(!o.container && o.retiring, "first mount survived");
		o.mount();
		await frames(6);
		requireThat(o.container && o.container !== original && o.currentFile() === file && Number(asks) === 2,
			"missing second mount", asks);
	}
	const stale = ["reuse", "switch", "remount"].includes(arm);
	if (!stale) ready?.();
	const calls: string[] = [], anchors: string[] = [], fonts: string[] = [];
	for (const name of ["adoptStoredFontRef", "applyColumnHold", "restoreNoteCamera", "scheduleRepaint",
		"updateHandwritingPageClass", "lineAnchorInkLoaded", "handleResize"]) {
		const fn = o[name].bind(o);
		o[name] = (...args: unknown[]) => {
			const target = typeof args[0] === "string" ? args[0] : "";
			calls.push(name);
			if (name === "lineAnchorInkLoaded") anchors.push(target);
			if (name === "adoptStoredFontRef") fonts.push(target);
			record(name, [target, o.filePath(), inlineInk.pathForHistoryIdentity(identity), o.inkPaintAwaitsMeasure]);
			return fn(...args);
		};
	}
	record("release", [o.filePath(), key, o.noteCameraRestore, pose()]);
	release();
	await completed;
	await Promise.resolve();
	const obsolete = calls.slice();
	await frames(2);
	requireThat(resolved && reads === 1 && changedResult === !cached, "held read did not finish once", [resolved, reads, changedResult]);
	const early = [...anchors];
	if (arm === "visible200") requireThat(o.commitCameraScale(2, { left: 0, top: 80 }), "reference did not zoom");
	if (arm === "editor-gap") vault();
	if (arm === "vault-gap") editor();
	await frames(18);
	if (join) requireThat(await join, "joining pane did not share the first read");
	requireThat(inlineInk.pathForHistoryIdentity(identity) === key && inlineInk.isLoaded(key) && reads === 1,
		"record missing or read twice", [key, reads]);
	const memory = inlineInk.strokes(key).map(({ id, points }) => ({ id, points }));
	const saved = parsePage(bytes, id).data.strokes.map(({ id, points }) => ({ id, points }));
	requireThat(JSON.stringify(memory) === JSON.stringify(saved), "loaded ink changed", { memory, saved });
	if (stale) {
		releaseSecond();
		if (arm === "remount") {
			await frames(3);
			requireThat(calls.length > obsolete.length && anchors.at(-1) === initial, "new mount did not finish its read");
		}
		return { obsolete, memory };
	}
	requireThat(o.currentFile() === file && o.lastPath === key && o.container === original && asks === 1,
		"owner changed during the read", [o.lastPath, key, asks]);
	const state = () => ({ pose: pose(), paint: paintGeometry(o, key) });
	(window as any).paintState = state;
	(window as any).settledPaintState = async () => { await frames(10); return state(); };
	return { pose: pose(), pending: o.noteCameraRestore, waiting: !!o.restoreWhenSized, anchors, fonts, early, calls,
		key, memory, paint: paintGeometry(o, key) };
}

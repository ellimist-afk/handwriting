import { EditorState, Compartment } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { history } from "@codemirror/commands";
import { inlineInk, inkOverlayExtension, overlayForPath, setScrollExpansionEnabled } from "../../src/inline/InkOverlay";
import { surfaceExtents } from "../../src/inline/SurfaceExtent";
import { setPenInk } from "../../src/inline/PenInk";
import { anchorRefusals, documentAnchorLadder, impliedDocumentTop, ladderShape, refuseDocumentAnchor, rungIndexFor, RUNG_SPACING } from "../../src/inline/DocumentAnchor";
import { anchorPaddingTop, anchorTop } from "../../src/inline/DocumentTop";
import { editorInfoField } from "./iphoneObsidianStub";
import { installObsidianDom } from "./obsidianDom";

installObsidianDom();

const PANE_W = 900, PANE_H = 700, HOST_LEFT = 300;

const settle = async (frames: number): Promise<void> => {
	for (let i = 0; i < frames; i++) await new Promise(r => requestAnimationFrame(() => r(null)));
};

function plantHeight(view: EditorView, px: number): HTMLElement | null {
	const host = view.contentDOM.parentElement;
	if (!host || host === view.scrollDOM) return null;
	const el = document.createElement("div");
	el.className = "handwriting-document-anchor-plant plant-height";
	el.style.cssText = `position:relative;width:0;height:${px}px;overflow:hidden;pointer-events:none`;
	host.insertBefore(el, host.firstChild);
	return el;
}

async function mount(tag: string, plant?: "height" | "heightBig", startScrollTop = 0, bare = false) {
	setPenInk(true);
	setScrollExpansionEnabled(true);
	const path = `document-anchor-${tag}.md`;
	const pane = document.body.appendChild(document.createElement("div"));
	pane.className = "markdown-source-view mod-cm6 is-readable-line-width";
	pane.style.cssText = `position:relative;margin-left:${HOST_LEFT}px;width:${PANE_W}px;height:${PANE_H}px;overflow:hidden`;
	const doc = Array.from({ length: 400 }, (_, i) => `line ${i} alpha beta gamma delta epsilon zeta`).join("\n");
	const overlayCompartment = new Compartment();
	const view = new EditorView({
		parent: pane,
		state: EditorState.create({
			doc,
			extensions: [
				history(), EditorView.lineWrapping,
				editorInfoField.init(() => ({ app: { commands: { executeCommandById: () => false } }, file: { path }, editor: {} })),
				bare ? [] : overlayCompartment.of(inkOverlayExtension() as never),
				EditorView.theme({
					"&": { width: `${PANE_W}px`, height: `${PANE_H}px` },
					".cm-scroller": { overflowY: "auto", overflowX: "hidden" },
					".cm-content": { fontFamily: "monospace", fontSize: "16px", lineHeight: "24px" },
				}),
			],
		}),
	});
	const sizer = document.createElement("div");
	sizer.className = "cm-sizer";
	const container = document.createElement("div");
	container.className = "cm-contentContainer";
	view.contentDOM.parentElement!.insertBefore(sizer, view.contentDOM);
	sizer.appendChild(container);
	container.appendChild(view.contentDOM);
	void view.scrollDOM.clientWidth;
	if (plant) plantHeight(view, plant === "heightBig" ? 200 : 1);
	if (startScrollTop) view.scrollDOM.scrollTop = startScrollTop;
	await settle(12);
	const overlay = bare ? null : (overlayForPath(path) as any);
	if (!bare && !overlay) throw new Error("no overlay for " + path);
	return { pane, view, overlay, path, overlayCompartment };
}

async function growSurface(rig: { overlay: any; path: string }, y: number): Promise<void> {
	surfaceExtents.grow(rig.path, { x: 4000, y });
	rig.overlay.updateExtent(true);
	await settle(8);
}

function watchContent(view: EditorView) {
	const records: { type: string; target: string; attr: string | null }[] = [];
	const observer = new MutationObserver(list => {
		for (const m of list) {
			const el = m.target instanceof Element ? m.target : (m.target.parentElement as Element | null);
			records.push({ type: m.type, target: el ? el.className || el.nodeName : "?", attr: m.attributeName });
		}
	});
	observer.observe(view.contentDOM, { attributes: true, childList: true, subtree: true, characterData: true });
	return { records, stop: () => { observer.takeRecords(); observer.disconnect(); } };
}

async function runScroll(opts: boolean | { plant?: boolean; surface?: number; noAnchor?: boolean }) {
	const plantStyleWrites = typeof opts === 'boolean' ? opts : !!opts.plant;
	const surface = typeof opts === 'boolean' ? 60000 : (opts.surface ?? 60000);
	const noAnchor = typeof opts === 'boolean' ? false : !!opts.noAnchor;
	const rig = await mount(`scroll-${plantStyleWrites}-${surface}-${noAnchor}`);
	if (noAnchor) refuseDocumentAnchor(rig.view, { implied: 0, shipped: 0, bar: 0, reason: "cost-control" });
	const { view, overlay } = rig;
	await growSurface(rig, surface);
	const scroller = view.scrollDOM;
	scroller.scrollTop = 20000;
	await settle(8);

	const proto = Object.getPrototypeOf(overlay);
	const realRepaint = proto.repaint, realSyncBand = proto.syncBand, realSync = proto.syncCamera;
	let repaints = 0, bandMoves = 0;
	let syncMs = 0, syncs = 0, rectReads = 0;
	const realRect = Element.prototype.getBoundingClientRect;
	(Element.prototype as { getBoundingClientRect: unknown }).getBoundingClientRect = function countedRect(this: Element) { rectReads++; return realRect.call(this); };
	proto.syncCamera = function timedSync(this: unknown, ...a: unknown[]) {
		const t0 = performance.now();
		try { return realSync.apply(this, a); } finally { syncMs += performance.now() - t0; syncs++; }
	};
	proto.syncBand = function patched(this: unknown, ...a: unknown[]) {
		const out = realSyncBand.apply(this, a);
		if (String(out) !== "none") bandMoves++;
		return out;
	};
	proto.repaint = function patched(this: unknown, ...a: unknown[]) { repaints++; return realRepaint.apply(this, a); };

	let plantProbe: HTMLElement | null = null;
	const watch = watchContent(view);
	const steps: { scrollTop: number; camY: number; rung: number; ladderLen: number; docTop: number; repaints: number }[] = [];
	const spacing = documentAnchorLadder(view)?.spacing ?? RUNG_SPACING;
	const sample = () => {
		const layout = overlay.anchorCameraYLayout as number;
		steps.push({
			scrollTop: scroller.scrollTop, camY: overlay.camera.snapshot.y,
			rung: Number.isFinite(layout) ? Math.round(layout / spacing) : -1,
			ladderLen: documentAnchorLadder(view)?.rungs.length ?? 0,
			docTop: overlay.lastSyncDocumentTop,
			repaints,
		});
	};
	sample();
	for (let i = 0; i < 12; i++) {
		scroller.scrollTop += 700;
		scroller.dispatchEvent(new Event("scroll", { bubbles: true }));
		await settle(2);
		if (plantStyleWrites) {
			if (!plantProbe) {
				plantProbe = document.createElement("div");
				(plantProbe as any).cmIgnore = true;
				plantProbe.style.cssText = "position:absolute;left:0;top:0;width:0;height:0;pointer-events:none";
				view.contentDOM.appendChild(plantProbe);
			}
			plantProbe.style.top = `${i}px`;
			await settle(1);
		}
		sample();
	}
	watch.stop();
	proto.repaint = realRepaint; proto.syncBand = realSyncBand; proto.syncCamera = realSync;
	(Element.prototype as { getBoundingClientRect: unknown }).getBoundingClientRect = realRect;

	const jumps: { i: number; expected: number; actual: number; error: number }[] = [];
	for (let i = 1; i < steps.length; i++) {
		const a = steps[i - 1]!, b = steps[i]!;
		const expected = (b.scrollTop - a.scrollTop) * overlay.cssScale / (overlay.cssScale * overlay.fontZoom);
		const actual = b.camY - a.camY;
		jumps.push({ i, expected, actual, error: Math.abs(actual - expected) });
	}
	const perStep = steps.slice(1).map((s, i) => ({
		switched: s.rung !== steps[i]!.rung, repaints: s.repaints - steps[i]!.repaints,
	}));
	const onSwitch = perStep.filter(x => x.switched).map(x => x.repaints);
	const onHold = perStep.filter(x => !x.switched).map(x => x.repaints);
	const switches = onSwitch.length;
	const result = {
		plantStyleWrites, surface, noAnchor, steps, switches, repaints, bandMoves,
		syncs, syncMs, msPerSync: syncs ? syncMs / syncs : -1, rectReads, rectReadsPerSync: syncs ? rectReads / syncs : -1,
		repaintsOnSwitchSteps: onSwitch, repaintsOnHoldSteps: onHold,
		maxRepaintsOnSwitch: onSwitch.length ? Math.max(...onSwitch) : -1,
		maxRepaintsOnHold: onHold.length ? Math.max(...onHold) : -1,
		contentMutations: watch.records.length,
		mutationSample: watch.records.slice(0, 6),
		maxCameraError: jumps.length ? Math.max(...jumps.map(j => j.error)) : -1,
		worstJump: jumps.slice().sort((x, y) => y.error - x.error)[0] ?? null,
		cssScale: overlay.cssScale, fontZoom: overlay.fontZoom,
		scrollTopStart: steps[0]!.scrollTop, scrollTopEnd: steps.at(-1)!.scrollTop,
		ladderLen: documentAnchorLadder(view)?.rungs.length ?? 0, spacing,
	};
	view.destroy(); rig.pane.remove();
	return result;
}

async function runInstall(mode: "shipped" | "control" | "plant" | "plantBig" = "shipped") {
	const target = 9000;
	const rig = await mount(`install-${mode}`, mode === "plant" ? "height" : mode === "plantBig" ? "heightBig" : undefined, target, mode === "control");
	const { view } = rig;
	const scroller = view.scrollDOM;
	const afterMount = scroller.scrollTop;
	view.requestMeasure();
	await settle(10);
	const afterMeasure = scroller.scrollTop;
	const held = documentAnchorLadder(view);
	const result = {
		mode, target, afterMount, afterMeasure,
		movedOnMount: Math.abs(afterMount - target), movedOnMeasure: Math.abs(afterMeasure - afterMount),
		scrollHeight: scroller.scrollHeight, docLength: view.state.doc.length,
		ladderLen: held?.rungs.length ?? 0,
		wrapperHeight: held ? held.wrapper.getBoundingClientRect().height : null,
		wrapperOverflow: held ? getComputedStyle(held.wrapper).overflow : null,
	};
	view.destroy(); rig.pane.remove();
	return result;
}

async function runExtent(plant?: "noOverflowHidden") {
	const rig = await mount(`extent-${plant ?? "shipped"}`);
	if (plant === "noOverflowHidden") documentAnchorLadder(rig.view)!.wrapper.style.overflow = "visible";
	const { view, overlay } = rig;
	const scroller = view.scrollDOM;
	await growSurface(rig, 8000);
	scroller.scrollTop = 5000;
	await settle(6);
	const before = {
		scrollTop: scroller.scrollTop, scrollHeight: scroller.scrollHeight,
		ladderLen: documentAnchorLadder(view)?.rungs.length ?? 0, camY: overlay.camera.snapshot.y,
		spacerTop: overlay.spacerTop,
	};
	await growSurface(rig, 60000);
	await settle(6);
	const after = {
		scrollTop: scroller.scrollTop, scrollHeight: scroller.scrollHeight,
		ladderLen: documentAnchorLadder(view)?.rungs.length ?? 0, camY: overlay.camera.snapshot.y,
		spacerTop: overlay.spacerTop,
	};
	const spacerDemand = overlay.spacerTop + 1;
	const plantWrapper = plant ? documentAnchorLadder(view)!.wrapper : null;
	const result = {
		plant: plant ?? null, before, after,
		appended: after.ladderLen - before.ladderLen,
		scrollMoved: Math.abs(after.scrollTop - before.scrollTop),
		cameraMoved: Math.abs(after.camY - before.camY),
		spacerDemand, scrollHeightOverSpacer: after.scrollHeight - spacerDemand,
		plantRungs: plantWrapper ? plantWrapper.childElementCount : 0,
		wrapperInContent: view.contentDOM.contains(documentAnchorLadder(view)?.wrapper ?? null),
		wrapperParent: documentAnchorLadder(view)?.wrapper.parentElement?.className ?? null,
		plantOverflow: plantWrapper ? getComputedStyle(plantWrapper).overflow : null,
		shippedLadderRungs: documentAnchorLadder(view)?.rungs.length ?? 0,
	};
	view.destroy(); rig.pane.remove();
	return result;
}

async function runParity(scrollTop: number) {
	const rig = await mount(`parity-${scrollTop}`);
	const { view, overlay } = rig;
	await growSurface(rig, 60000);
	view.scrollDOM.scrollTop = scrollTop;
	await settle(8);
	const ulp32 = (x: number) => { const a = Math.abs(x); return a > 0 ? 2 ** (Math.floor(Math.log2(a)) - 23) : 0; };
	const samples: { implied: number; shipped: number; error: number; plantError: number; bar: number; contentTop: number; rung: number; rungTop: number }[] = [];
	for (let i = 0; i < 6; i++) {
		view.scrollDOM.scrollTop += 137;
		view.scrollDOM.dispatchEvent(new Event("scroll", { bubbles: true }));
		await settle(2);
		const held = documentAnchorLadder(view);
		if (!held) break;
		const k = rungIndexFor(overlay.anchorCameraYLayout, held.spacing, held.rungs.length);
		const rungTop = k * held.spacing;
		const rungRectTop = held.rungs[k]!.getBoundingClientRect().top;
		const cssScale = overlay.cssScale as number;
		const pad = anchorPaddingTop(view as never, getComputedStyle(view.contentDOM).paddingTop, cssScale) ?? 0;
		const implied = impliedDocumentTop(rungTop, rungRectTop, cssScale, pad);
		const plant = impliedDocumentTop(rungTop + 1, rungRectTop, cssScale, pad);
		const shipped = anchorTop(view as never, getComputedStyle(view.contentDOM).paddingTop, cssScale);
		const contentTop = view.contentDOM.getBoundingClientRect().top;
		samples.push({
			implied, shipped, error: Math.abs(implied - shipped), plantError: Math.abs(plant - shipped),
			bar: 2.5e-5 + 2 * ulp32(contentTop) + ulp32(rungTop) * cssScale,
			contentTop, rung: k, rungTop,
		});
	}
	const result = {
		scrollTop, samples, cssScale: overlay.cssScale,
		maxError: samples.length ? Math.max(...samples.map(x => x.error)) : -1,
		minPlantError: samples.length ? Math.min(...samples.map(x => x.plantError)) : -1,
		bar: samples.length ? Math.max(...samples.map(x => x.bar)) : -1,
		ladderLen: documentAnchorLadder(view)?.rungs.length ?? 0,
	};
	view.destroy(); rig.pane.remove();
	return result;
}

async function runReflow() {
	const rig = await mount("reflow");
	const { view, overlay } = rig;
	await growSurface(rig, 60000);
	view.scrollDOM.scrollTop = 20000;
	await settle(8);
	const sizer = view.contentDOM.parentElement!.parentElement as HTMLElement;
	const held = documentAnchorLadder(view)!;
	const rd = () => {
		const k = rungIndexFor(overlay.anchorCameraYLayout, held.spacing, held.rungs.length);
		return { rung: held.rungs[k]!.getBoundingClientRect().top, content: view.contentDOM.getBoundingClientRect().top,
			docTop: overlay.lastSyncDocumentTop, scrollTop: view.scrollDOM.scrollTop, k };
	};
	const prior = sizer.style.marginTop;
	const at0 = rd();
	sizer.style.marginTop = "1px";
	view.requestMeasure();
	await settle(8);
	overlay.scheduleRepaint("scroll"); await settle(2);
	const at1 = rd();
	sizer.style.marginTop = prior;
	view.requestMeasure();
	await settle(8);
	overlay.scheduleRepaint("scroll"); await settle(2);
	const back = rd();
	const fix = (a: { scrollTop: number }, b: { scrollTop: number }, av: number, bv: number) =>
		av - bv + (a.scrollTop - b.scrollTop) * overlay.cssScale;
	const result = {
		at0, at1, back, cssScale: overlay.cssScale, expected: overlay.cssScale,
		rungMoved: fix(at1, at0, at1.rung, at0.rung),
		contentMoved: fix(at1, at0, at1.content, at0.content),
		docTopMoved: fix(at1, at0, at1.docTop, at0.docTop),
		rungRestored: Math.abs(fix(back, at0, back.rung, at0.rung)),
		live: { isConnected: held.wrapper.isConnected, nextIsContent: held.wrapper.nextSibling === view.contentDOM,
			sameParent: held.wrapper.parentNode === view.contentDOM.parentNode },
	};
	view.destroy(); rig.pane.remove();
	return result;
}

async function runTeardown(plant?: "staleBeforeRemount" | "staleAfterRemount") {
	const rig = await mount(`teardown-${plant ?? "shipped"}`);
	const { view } = rig;
	const host = view.contentDOM.parentElement!;
	const count = () => host.querySelectorAll(":scope > .handwriting-document-anchor").length;
	const staleWrapper = () => {
		const stale = document.createElement("div");
		stale.className = "handwriting-document-anchor";
		stale.style.cssText = "position:absolute;width:0;height:0;overflow:hidden";
		host.insertBefore(stale, view.contentDOM);
	};
	await growSurface(rig, 8000);
	await settle(4);
	const mounted = count();
	view.dispatch({ effects: rig.overlayCompartment.reconfigure([]) });
	await settle(6);
	const afterTeardown = count();
	const liveAfterTeardown = !!documentAnchorLadder(view);
	if (plant === "staleBeforeRemount") staleWrapper();
	view.dispatch({ effects: rig.overlayCompartment.reconfigure(inkOverlayExtension() as never) });
	await settle(12);
	const remounted = overlayForPath(rig.path) as any;
	if (remounted) await growSurface({ ...rig, overlay: remounted }, 8000);
	await settle(4);
	if (plant === "staleAfterRemount") staleWrapper();
	const afterRemount = count();
	const result = { plant: plant ?? null, mounted, afterTeardown, liveAfterTeardown, afterRemount, remountedOverlay: !!remounted,
		liveAfterRemount: !!documentAnchorLadder(view) };
	view.destroy(); rig.pane.remove();
	return result;
}

(window as unknown as Record<string, unknown>).documentAnchor = { runScroll, runInstall, runExtent, runParity, runReflow, runTeardown, inlineInk };

async function runE2(mode: "above" | "aboveTop0" | "center" | "unpinnable") {
	if (mode === "unpinnable") {
		const style = document.createElement("style");
		style.textContent = ".handwriting-document-anchor{align-self:center !important}";
		document.head.appendChild(style);
	}
	const before = { count: anchorRefusals.count };
	const rig = await mount(`e2-${mode}`);
	const { view, overlay } = rig;
	const container = view.contentDOM.parentElement as HTMLElement;
	if (mode === "center" || mode === "unpinnable") {
		container.style.display = "flex";
		container.style.flexDirection = mode === "unpinnable" ? "column" : "row";
		container.style.alignItems = "center";
		container.style.justifyContent = mode === "unpinnable" ? "center" : "flex-start";
	}
	if (mode === "above" || mode === "aboveTop0") {
		const title = document.createElement("div");
		title.className = "inline-title-stand-in";
		title.style.cssText = "height:37px;margin:0;padding:0";
		container.parentElement!.insertBefore(title, container);
	}
	await growSurface(rig, 60000);
	view.scrollDOM.scrollTop = 20000;
	await settle(8);
	const held0 = documentAnchorLadder(view);
	if (mode === "aboveTop0" && held0) { held0.wrapper.style.top = "0px"; await settle(6); }
	view.scrollDOM.scrollTop += 137;
	view.scrollDOM.dispatchEvent(new Event("scroll", { bubbles: true }));
	await settle(6);

	const held = documentAnchorLadder(view);
	const cssScale = overlay.cssScale as number;
	const shipped = anchorTop(view as never, getComputedStyle(view.contentDOM).paddingTop, cssScale);
	let implied = Number.NaN, rung = -1;
	if (held) {
		rung = rungIndexFor(overlay.anchorCameraYLayout, held.spacing, held.rungs.length);
		const pad = anchorPaddingTop(view as never, getComputedStyle(view.contentDOM).paddingTop, cssScale) ?? 0;
		implied = impliedDocumentTop(rung * held.spacing, held.rungs[rung]!.getBoundingClientRect().top, cssScale, pad);
	}
	const result = {
		mode, ladderUsed: !!held, rungs: held?.rungs.length ?? 0, rung,
		implied, shipped, parity: held ? Math.abs(implied - shipped) : null,
		cameraDocTop: overlay.lastSyncDocumentTop + overlay.panY(),
		cameraEqualsShipped: Math.abs((overlay.lastSyncDocumentTop + overlay.panY()) - shipped) === 0,
		refusalsAdded: anchorRefusals.count - before.count,
		refusal: anchorRefusals.last,
		containerDisplay: getComputedStyle(container).display,
		containerFlexDirection: getComputedStyle(container).flexDirection,
		containerAlignItems: getComputedStyle(container).alignItems,
		wrapperAlignSelf: held ? getComputedStyle(held.wrapper).alignSelf : null,
		contentTop: view.contentDOM.getBoundingClientRect().top,
		cssScale,
	};
	view.destroy(); rig.pane.remove();
	if (mode === "unpinnable") document.head.querySelectorAll("style").forEach(el => { if (el.textContent?.includes("handwriting-document-anchor")) el.remove(); });
	return result;
}

(window as unknown as Record<string, unknown>).documentAnchorE2 = { runE2 };

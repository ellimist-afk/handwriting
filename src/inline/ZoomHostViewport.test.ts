import { describe, expect, it, vi } from "vitest";
import { Platform } from "obsidian";

(globalThis as { window?: unknown }).window = globalThis;

import { InkOverlayPlugin } from "./InkOverlay";
import { TailRenderer } from "../ink/TailRenderer";

type Fields = Record<string, unknown>;
type Styles = Record<string, string>;

const dashed = (name: string): string => name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

function tokenList(classes: Set<string>, writes: string[]): Record<string, unknown> {
	return {
		add: (...tokens: string[]): void => {
			writes.push(`add:${tokens.join(" ")}`);
			for (const token of tokens) classes.add(token);
		},
		remove: (...tokens: string[]): void => {
			writes.push(`remove:${tokens.join(" ")}`);
			for (const token of tokens) classes.delete(token);
		},
		contains: (token: string): boolean => classes.has(token),
		toggle: (token: string, on?: boolean): boolean => {
			writes.push(`toggle:${token}`);
			const want = on ?? !classes.has(token);
			if (want) classes.add(token);
			else classes.delete(token);
			return want;
		},
	};
}

function element(extra: Fields = {}): Fields & { props: Styles; priorities: Styles; calls: Styles[]; classes: Set<string>; classWrites: string[] } {
	const classes = new Set<string>();
	const classWrites: string[] = [];
	const props: Styles = {};
	const priorities: Styles = {};
	const calls: Styles[] = [];
	return {
		props,
		priorities,
		calls,
		classes,
		classWrites,
		classList: tokenList(classes, classWrites),
		style: {
			setProperty(name: string, value: string, priority = ""): void {
				props[name] = value;
				priorities[name] = priority;
			},
			removeProperty(name: string): void {
				delete props[name];
				delete priorities[name];
			},
			getPropertyValue: (name: string): string => props[name] ?? "",
			getPropertyPriority: (name: string): string => priorities[name] ?? "",
		},
		setCssStyles(styles: Styles): void {
			calls.push({ ...styles });
			for (const [name, value] of Object.entries(styles)) {
				if (value === "") { delete props[dashed(name)]; delete priorities[dashed(name)]; }
				else { props[dashed(name)] = value; priorities[dashed(name)] = ""; }
			}
		},
		...extra,
	};
}

interface Rig {
	overlay: Fields;
	host: ReturnType<typeof element>;
	supports: ReturnType<typeof vi.fn>;
	canvases: ReturnType<typeof element>[];
}

function rig(supported: boolean | null, baseTransform = "none", themeZoom?: string, stuckZoom: boolean | string = false,
	report: (zoom: string | undefined) => string | undefined = zoom => zoom): Rig {
	const supports = vi.fn((property: string, value: string) => property === "zoom" && value === "0.5" && supported === true);
	const sheetImportant = stuckZoom === true ? themeZoom : (typeof stuckZoom === "string" ? stuckZoom : undefined);
	const cascadeZoom = (): string | undefined => {
		const value = host.props.zoom, priority = host.priorities.zoom ?? "";
		if (value && priority === "important") return value;
		if (sheetImportant !== undefined) return sheetImportant;
		return value ?? themeZoom;
	};
	const win: Fields = {
		CSS: supported === null ? undefined : { supports },
		getComputedStyle: (el?: unknown) => ({
			marginLeft: "24px", marginRight: "24px", transform: baseTransform, width: "640px", height: "480px",
			...(el === host && (themeZoom !== undefined || sheetImportant !== undefined) ? { zoom: report(cascadeZoom()) } : {}),
		}),
		cancelAnimationFrame: () => undefined,
	};
	const host = element({ clientWidth: 640, clientHeight: 480, ownerDocument: { defaultView: win } });
	const tailCtx = {
		setTransform: () => undefined, save: () => undefined, restore: () => undefined,
		clearRect: () => undefined, drawImage: () => undefined,
		getLineDash: () => [], setLineDash: () => undefined,
		lineCap: "butt", lineJoin: "miter", lineWidth: 1,
		strokeStyle: "#000", fillStyle: "#000", globalAlpha: 1,
		globalCompositeOperation: "source-over", lineDashOffset: 0,
		miterLimit: 10, filter: "none", imageSmoothingEnabled: true,
		shadowBlur: 0, shadowColor: "transparent", shadowOffsetX: 0, shadowOffsetY: 0,
		font: "10px sans-serif", textAlign: "start", textBaseline: "alphabetic",
	} as unknown as CanvasRenderingContext2D;
	const tailCanvas = element({
		width: 300, height: 150,
		ownerDocument: { defaultView: { devicePixelRatio: 1 } },
		getContext: () => tailCtx,
	});
	const tail = new TailRenderer(tailCanvas as unknown as HTMLCanvasElement);
	tail.configureInlineBacking(640, 480, 1, 1, true);
	tail.restoreFullSurface();
	const canvases = [element(), element(), tailCanvas, element(), element()];
	const pane = element({ scrollLeft: 0, scrollTop: 0, clientWidth: 640, clientHeight: 480 });
	(host as Fields).parentElement = pane;
	const overlay = Object.create(InkOverlayPlugin.prototype) as Fields;
	Object.assign(overlay, {
		view: {
			dom: host,
			contentDOM: { offsetWidth: 700 },
			scrollDOM: {
				scrollLeft: 0, scrollTop: 0,
				offsetWidth: 640, clientWidth: 640,
				getBoundingClientRect: () => ({ left: 0, top: 0, width: 640, height: 480 }),
			},
		},
		viewportPan: null,
		pinchScaleNow: 1,
		cssScale: 1,
		cssWidth: 0,
		cssHeight: 0,
		committedCanvas: canvases[0], wetCanvas: canvases[1], tailCanvas: canvases[2],
		highlightCanvas: canvases[3], highlightWetCanvas: canvases[4],
		tail,
		viewportGeneration: 0,
		viewportPaneObserver: null,
		viewportStyleObserver: null,
		viewportStyleDirty: null,
		viewportStyleFrame: 0,
		pinchPreview: false,
		paperSnapResidual: { x: 0, y: 0 },
		rasterColumnLocal: null,
		previewAnchorStale: false,
		viewportLayout: {
			parent: pane,
			paneWidth: 640,
			paneHeight: 480,
			externalScale: 1,
			baseTransform,
			baseZoom: 1,
			width: 640,
			height: 480,
			column: 700,
			left: "24px",
			right: "24px",
			columnLocal: 0,
			styles: new Map<string, { value: string; priority: string }>(),
		},
		columnLocalAt: () => null,
		measureNaturalColumn: () => ({ column: 700, left: "24px", right: "24px", columnLocal: null, columnAuto: null }),
		releaseMeasures: () => undefined,
		clearViewportPan: () => undefined,
		clearPreviewInkOffset: () => undefined,
		clearDeferredRepaint: () => undefined,
		writeViewportPan: () => undefined,
	});
	return { overlay, host, supports, canvases };
}

const apply = (overlay: Fields, next: number): void =>
	(overlay as { applyViewportBox(next: number): void }).applyViewportBox(next);

function prepare(overlay: Fields): void {
	overlay.viewportLayout = null;
	overlay.viewportPaneObserver = { disconnect: () => undefined };
	expect((overlay as { prepareViewportLayout(): boolean }).prepareViewportLayout()).toBe(true);
}
const layoutOf = (overlay: Fields): { baseZoom?: number; zoomVerified?: boolean; ownLines?: boolean; styles: Map<string, { value: string; priority: string }> } =>
	overlay.viewportLayout as { baseZoom?: number; zoomVerified?: boolean; ownLines?: boolean; styles: Map<string, { value: string; priority: string }> };
type Inline = { setProperty(n: string, v: string, p?: string): void; getPropertyPriority(n: string): string };
const inline = (host: ReturnType<typeof element>): Inline => host.style as Inline;
const supportedNow = (overlay: Fields): boolean => (overlay as { hostZoomSupported(): boolean }).hostZoomSupported();
const readsOf = (reads: { mock: { calls: unknown[][] } }, el: unknown): number =>
	reads.mock.calls.filter(call => call[0] === el).length;

describe("applyViewportBox: zoom where the engine has it", () => {
	it("writes the counter-sized box, `zoom`, and no scale transform when zoom is supported", () => {
		const { overlay, host } = rig(true);
		host.props.transform = "scale(0.5)";
		apply(overlay, 0.1);
		expect(host.calls.at(-1)).toEqual({ width: "6400px", height: "4800px", zoom: "0.1", transform: "", transformOrigin: "" });
		expect(host.props.zoom).toBe("0.1");
		expect(host.props.transform).toBeUndefined();
		expect(host.props["transform-origin"]).toBeUndefined();
	});

	it("keeps a theme's own transform, and only then an origin, under zoom", () => {
		const base = "matrix(1, 0, 0, 1, 5, 0)";
		const { overlay, host } = rig(true, base);
		apply(overlay, 0.25);
		expect(host.calls.at(-1)).toEqual({ width: "2560px", height: "1920px", zoom: "0.25", transform: base, transformOrigin: "0 0" });
		expect(host.props.transform).toBe(base);
		expect(host.props.transform).not.toMatch(/scale/);
	});

	it("writes exactly today's transform form when the engine has no standard zoom", () => {
		for (const supported of [false, null] as const) {
			const { overlay, host } = rig(supported);
			apply(overlay, 0.1);
			const call = host.calls.at(-1)!;
			expect({ width: call.width, height: call.height, transform: call.transform, transformOrigin: call.transformOrigin }, `supports=${supported}`)
				.toEqual({ width: "6400px", height: "4800px", transform: "scale(0.1)", transformOrigin: "0 0" });
			expect(call.zoom, `supports=${supported}: the other branch's property is cleared`).toBe("");
			expect(host.props.zoom, `supports=${supported}: no zoom left on the host`).toBeUndefined();
		}
	});

	it("the fallback branch clears a zoom the other branch left on the host", () => {
		const { overlay, host } = rig(true);
		apply(overlay, 0.1);
		expect(host.props.zoom, "the zoom branch wrote a zoom to clear").toBe("0.1");
		overlay.hostZoomSupport = false;
		apply(overlay, 0.1);
		expect(host.props.zoom, "a zoom survived the fallback write: the host is shrunk twice").toBeUndefined();
		expect(host.props.transform, "the fallback still writes its scale").toBe("scale(0.1)");
	});

	it("the zoom branch clears a transform the fallback left on the host", () => {
		const { overlay, host } = rig(false);
		apply(overlay, 0.1);
		expect(host.props.transform, "the fallback branch wrote a scale to clear").toBe("scale(0.1)");
		overlay.hostZoomSupport = true;
		apply(overlay, 0.1);
		expect(host.props.transform, "a scale survived the zoom write: the host is shrunk twice").toBeUndefined();
		expect(host.props.zoom, "the zoom branch still writes its zoom").toBe("0.1");
	});

	it("keeps the base transform in front of the scale on the fallback path", () => {
		const base = "matrix(1, 0, 0, 1, 5, 0)";
		const { overlay, host } = rig(false, base);
		apply(overlay, 0.1);
		expect(host.calls.at(-1)).toEqual({ width: "6400px", height: "4800px", zoom: "", transform: `${base} scale(0.1)`, transformOrigin: "0 0" });
	});

	it("asks the engine once, not once per frame", () => {
		const { overlay, supports } = rig(true);
		for (const k of [0.1, 0.2, 0.3, 0.4]) apply(overlay, k);
		expect(supports).toHaveBeenCalledTimes(1);
		expect(supports).toHaveBeenCalledWith("zoom", "0.5");
	});
});

describe("applyViewportBox: a zoom the host already had", () => {
	it("writes today's bytes when the host has no zoom of its own", () => {
		const { overlay, host } = rig(true);
		prepare(overlay);
		expect(layoutOf(overlay).baseZoom, "an unreadable zoom is a factor of 1").toBeCloseTo(1, 12);
		apply(overlay, 0.1);
		expect(host.calls.at(-1)).toEqual({ width: "6400px", height: "4800px", zoom: "0.1", transform: "", transformOrigin: "" });
	});

	it("multiplies the host's own zoom into the write instead of replacing it", () => {
		const { overlay, host } = rig(true, "none", "1.25");
		prepare(overlay);
		expect(layoutOf(overlay).baseZoom, "the host's own factor is captured").toBeCloseTo(1.25, 12);
		apply(overlay, 0.5);
		const call = host.calls.at(-1)!;
		expect(Number.parseFloat(call.zoom!), "1.25 * 0.5 on screen, not 0.5").toBeCloseTo(0.625, 12);
		expect({ width: call.width, height: call.height, transform: call.transform, transformOrigin: call.transformOrigin })
			.toEqual({ width: "1280px", height: "960px", transform: "", transformOrigin: "" });
	});

	it("re-captures the host's own zoom after a release, not the shrink it last wrote", () => {
		const { overlay, host } = rig(true, "none", "1.25");
		inline(host).setProperty("zoom", "1.25", "important");
		prepare(overlay);
		expect(layoutOf(overlay).styles.get("zoom")).toEqual({ value: "1.25", priority: "important" });
		apply(overlay, 0.5);
		expect(Number.parseFloat(host.props.zoom!), "the shrink is on the host while the overlay owns it").toBeCloseTo(0.625, 12);
		(overlay as { restoreViewportLayout(): void }).restoreViewportLayout();
		expect(host.props.zoom, "the host's own zoom came back").toBe("1.25");
		expect(inline(host).getPropertyPriority("zoom"), "with the priority it had").toBe("important");
		prepare(overlay);
		expect(layoutOf(overlay).baseZoom, "the second capture read the theme's factor, not 0.625 or 0.5").toBeCloseTo(1.25, 12);
	});

	it("falls back to the transform form on the same call when the zoom write did not take", () => {
		const { overlay, host } = rig(true, "none", "1.25", true);
		prepare(overlay);
		apply(overlay, 0.5);
		expect(host.calls.at(-1), "the call ends in the fallback form")
			.toEqual({ width: "1280px", height: "960px", zoom: "", transform: "scale(0.5)", transformOrigin: "0 0" });
		expect(host.props.zoom, "no zoom left on a host that ignores it").toBeUndefined();
		expect(supportedNow(overlay), "and the overlay stays on the fallback").toBe(false);
	});

	const sixDigits = (zoom: string | undefined): string | undefined => zoom === undefined ? zoom : String(Number(Number(zoom).toPrecision(6)));
	const readBackArms = [
		{ name: "desktop, host zoom 2, shrink to sqrt(0.5)", mobile: false, theme: "2", k: Math.SQRT1_2 },
		{ name: "desktop, host zoom 1.75, shrink to sqrt(0.5)", mobile: false, theme: "1.75", k: Math.SQRT1_2 },
		{ name: "mobile, host zoom 2, shrink to sqrt(0.5)", mobile: true, theme: "2", k: Math.SQRT1_2 },
	];
	for (const arm of readBackArms) it(`keeps the zoom form when the host reads the product back to six significant digits: ${arm.name}`, () => {
		const mobile = Platform.isMobileApp;
		Platform.isMobileApp = arm.mobile;
		try {
			const want = Number(arm.theme) * arm.k;
			expect(Math.abs(Number(sixDigits(String(want))) - want), `${want} reads back within 1e-6: not a product this cell can use`).toBeGreaterThan(1e-6);
			const { overlay, host } = rig(true, "none", arm.theme, false, sixDigits);
			prepare(overlay);
			apply(overlay, arm.k);
			expect(supportedNow(overlay), "the overlay kept the zoom form").toBe(true);
			expect(host.calls.at(-1)?.transform, "no scale transform was written").toBe("");
			expect(Number.parseFloat(host.props.zoom!), "the zoom is still on the host").toBeCloseTo(want, 12);
		} finally {
			Platform.isMobileApp = mobile;
		}
	});

	it("still falls back when the host reads back another factor, 1e-4 of the product off", () => {
		const off = (zoom: string | undefined): string | undefined => zoom === undefined || zoom === "1" ? zoom : String(Number(zoom) * (1 + 1e-4));
		const { overlay, host } = rig(true, "none", "1", false, off);
		prepare(overlay);
		apply(overlay, Math.SQRT1_2);
		expect(supportedNow(overlay), "the overlay moved to the transform form").toBe(false);
		expect(host.calls.at(-1), "the call ends in the fallback form").toEqual(expect.objectContaining({ zoom: "", transformOrigin: "0 0" }));
		expect(host.props.zoom, "no zoom left on the host").toBeUndefined();
	});

	it("reads the host's zoom back once per takeover, not once per frame", () => {
		const { overlay, host } = rig(true, "none", "1.25");
		const scroller = (overlay.view as { scrollDOM: unknown }).scrollDOM;
		const win = (host.ownerDocument as { defaultView: Fields }).defaultView;
		const real = win.getComputedStyle as (el?: unknown) => Record<string, string>;
		const reads = vi.fn(real);
		win.getComputedStyle = reads;
		prepare(overlay);
		const hostAfterCapture = readsOf(reads, host), scrollerAfterCapture = readsOf(reads, scroller);
		overlay.pinchPreview = true;
		for (const k of [0.5, 0.4, 0.3, 0.2, 0.1]) apply(overlay, k);
		overlay.pinchPreview = false;
		expect(readsOf(reads, host) - hostAfterCapture, "five frames, one verification read").toBe(1);
		expect(readsOf(reads, scroller) - scrollerAfterCapture, "no frame pays for the scrollbar measurement").toBe(0);
		const beforeSettle = readsOf(reads, scroller);
		apply(overlay, 0.1);
		expect(readsOf(reads, scroller) - beforeSettle, "the settle measures it exactly once").toBe(1);
	});
});

describe("applyViewportBox: the form per k", () => {
	it("writes the transform form above 1 and reads nothing back", () => {
		const { overlay, host } = rig(true, "none", "1");
		const win = (host.ownerDocument as { defaultView: Fields }).defaultView;
		const reads = vi.fn(win.getComputedStyle as (el?: unknown) => Record<string, string>);
		win.getComputedStyle = reads;
		prepare(overlay);
		const before = readsOf(reads, host);
		apply(overlay, 1.79);
		expect(host.calls.at(-1), "the scale transform, no zoom")
			.toEqual(expect.objectContaining({ zoom: "", transform: "scale(1.79)", transformOrigin: "0 0" }));
		expect(host.props.zoom, "no zoom on the host").toBeUndefined();
		expect(readsOf(reads, host) - before, "no read-back above 1").toBe(0);
		expect(supportedNow(overlay), "the engine's answer is kept").toBe(true);
		expect(layoutOf(overlay).zoomVerified, "nothing was certified").not.toBe(true);
	});

	it("writes the zoom form at 1 and below", () => {
		for (const k of [1, 0.999, 0.5, 0.1]) {
			const { overlay, host } = rig(true, "none", "1");
			prepare(overlay);
			apply(overlay, k);
			expect(host.calls.at(-1)?.transform, `${k}: no scale transform`).toBe("");
			expect(Number.parseFloat(host.props.zoom!), `${k}: the zoom on the host`).toBeCloseTo(k, 12);
		}
	});

	it("crosses at 1 in both directions, each write clearing the other form", () => {
		const { overlay, host } = rig(true, "none", "1");
		prepare(overlay);
		const forms: string[] = [];
		for (const k of [0.5, 1.5, 2.5, 0.8, 1, 1.2]) {
			apply(overlay, k);
			const call = host.calls.at(-1)!;
			forms.push(call.zoom !== "" && call.transform === "" ? `zoom ${call.zoom}` : call.zoom === "" && call.transform !== "" ? call.transform! : "both or neither");
		}
		expect(forms).toEqual(["zoom 0.5", "scale(1.5)", "scale(2.5)", "zoom 0.8", "zoom 1", "scale(1.2)"]);
	});

	it("writes the same forms on mobile: transform above 1, zoom at 1 and below", () => {
		const mobile = Platform.isMobileApp;
		Platform.isMobileApp = true;
		try {
			const { overlay, host } = rig(true, "none", "1");
			prepare(overlay);
			apply(overlay, 1.79);
			expect(host.calls.at(-1), "above 1: the scale transform, no zoom").toEqual(expect.objectContaining({ zoom: "", transform: "scale(1.79)", transformOrigin: "0 0" }));
			apply(overlay, 0.5);
			expect(host.calls.at(-1)?.transform, "below 1: no scale transform").toBe("");
			expect(Number.parseFloat(host.props.zoom!), "below 1: the zoom on the host").toBeCloseTo(0.5, 12);
		} finally {
			Platform.isMobileApp = mobile;
		}
	});

	it("writes the transform form at every k where the engine has no zoom", () => {
		for (const k of [0.5, 1.79]) {
			const { overlay, host } = rig(false, "none", "1");
			prepare(overlay);
			apply(overlay, k);
			expect(host.calls.at(-1), `${k}`).toEqual(expect.objectContaining({ zoom: "", transform: `scale(${k})`, transformOrigin: "0 0" }));
		}
	});

	it("re-places the canvases on the frame that crosses 1, and on no other", () => {
		const r = rig(true, "none", "1");
		Object.assign(r.overlay, { cssWidth: 1000, cssHeight: 800, cssScale: 0.5, pinchScaleNow: 0.5 });
		const tail = r.overlay.tail as TailRenderer;
		tail.configureInlineBacking(1000, 800, 1, 0.5, true);
		tail.restoreFullSurface();
		prepare(r.overlay);
		const at = (k: number) => { Object.assign(r.overlay, { cssScale: k, pinchScaleNow: k }); for (const c of r.canvases) c.calls.length = 0; apply(r.overlay, k); };
		const placed = () => r.canvases.filter((c, i) => i !== 2 && c.calls.length > 0).length;
		at(0.5);
		expect(placed(), "the first write records the form only").toBe(0);
		at(0.6);
		expect(placed(), "no crossing, no placement").toBe(0);
		at(1.5);
		expect(placed(), "the crossing up re-places the four canvases").toBe(4);
		at(1.6);
		expect(placed(), "no crossing, no placement").toBe(0);
		at(0.5);
		expect(placed(), "the crossing down re-places them again").toBe(4);
		expect(r.canvases[0]!.calls.at(-1), "placed for the zoom form below 1: the plain band box").toEqual({ width: "1000px", height: "800px", transform: "", transformOrigin: "" });
	});
});

describe("the viewport teardown", () => {
	it("saves `zoom` with the other box properties and clears it on release", () => {
		const { overlay, host } = rig(true);
		overlay.viewportLayout = null;
		overlay.viewportPaneObserver = { disconnect: () => undefined };
		expect((overlay as { prepareViewportLayout(): boolean }).prepareViewportLayout()).toBe(true);
		const layout = overlay.viewportLayout as { styles: Map<string, unknown> };
		expect([...layout.styles.keys()]).toContain("zoom");
		apply(overlay, 0.1);
		expect(host.props.zoom).toBe("0.1");
		(overlay as { restoreViewportLayout(): void }).restoreViewportLayout();
		expect(host.props.zoom, "the host kept a zoom after the overlay released it").toBeUndefined();
		expect(host.props.transform, "the host kept a transform after release").toBeUndefined();
	});
});

describe("preparePinchComposite: the placement refusal under both paths", () => {
	function compositeRig(transforms: string[]): { overlay: Fields; drawn: number } {
		let drawn = 0;
		const ctx = {
			save: () => undefined,
			restore: () => undefined,
			setTransform: () => undefined,
			drawImage: () => void drawn++,
			globalAlpha: 1,
			globalCompositeOperation: "source-over",
			filter: "none",
		};
		const style = (transform: string): Styles => ({
			filter: "none", mixBlendMode: "normal", clipPath: "none", opacity: "1",
			visibility: "visible", display: "block", width: "1323px", height: "1056px",
			left: "0px", top: "0px", transform, transformOrigin: "0px 0px",
			translate: "none", rotate: "none", scale: "none",
		});
		const canvases = transforms.map((transform, i) => element({
			width: 640, height: 480,
			transformArm: transform,
			getContext: () => (i === 4 ? ctx : null),
		}));
		const computed = new Map(canvases.map((c, i) => [c, style(transforms[i]!)]));
		const win = { getComputedStyle: (el: object) => computed.get(el as never) };
		const [highlight, highlightWet, committed, tail, wet] = canvases;
		const overlay = Object.create(InkOverlayPlugin.prototype) as Fields;
		Object.assign(overlay, {
			view: { dom: { ownerDocument: { defaultView: win } } },
			frame: { locked: false },
			builder: null,
			pinchComposite: false,
			pinchHiddenCanvases: new Map<object, string>(),
			highlightCanvas: highlight, highlightWetCanvas: highlightWet,
			committedCanvas: committed, tailCanvas: tail, wetCanvas: wet,
			highlightBlank: false, committedBlank: false,
			wet: { provenBlank: true, notePixelsChanged: () => undefined, beforeWrite: undefined },
			highlightWet: { provenBlank: true, beforeWrite: undefined },
			tail: { provenBlank: true, beforeWrite: undefined },
		});
		return { overlay, get drawn() { return drawn; } };
	}
	const run = (overlay: Fields): boolean => (overlay as { preparePinchComposite(): boolean }).preparePinchComposite();

	it("accepts the plain canvases the zoom path writes", () => {
		const { overlay } = compositeRig(["none", "none", "none", "none", "none"]);
		expect(run(overlay)).toBe(true);
	});

	it("accepts the counter-scaled canvases the fallback path writes", () => {
		const scaled = "matrix(10, 0, 0, 10, 0, 0)";
		const { overlay } = compositeRig([scaled, scaled, scaled, scaled, scaled]);
		expect(run(overlay)).toBe(true);
	});

	it("refuses a planted scale on one canvas under either path", () => {
		for (const path of ["none", "matrix(10, 0, 0, 10, 0, 0)"]) {
			const { overlay } = compositeRig([path, path, "matrix(1.5, 0, 0, 1.5, 0, 0)", path, path]);
			expect(run(overlay), `planted scale under ${path}`).toBe(false);
			expect(overlay.pinchComposite, `planted scale under ${path}: nothing composited`).toBe(false);
		}
	});
});

describe("the transform fallback and a zoom the host carried inline", () => {
	it("replays the saved inline zoom when the verification fails", () => {
		const { overlay, host } = rig(true, "none", "1.25", "1");
		inline(host).setProperty("zoom", "1.25");
		prepare(overlay);
		expect(layoutOf(overlay).baseZoom, "the sheet's important declaration is what the host is at").toBeCloseTo(1, 12);
		expect(layoutOf(overlay).styles.get("zoom"), "saved with its priority").toEqual({ value: "1.25", priority: "" });
		apply(overlay, 0.1);
		expect(supportedNow(overlay), "the write did not take, so the overlay took the transform form").toBe(false);
		expect(host.calls.at(-1)).toEqual({ width: "6400px", height: "4800px", zoom: "", transform: "scale(0.1)", transformOrigin: "0 0" });
		expect(host.props.zoom, "the host's own inline zoom survived the fallback").toBe("1.25");
		expect(inline(host).getPropertyPriority("zoom"), "with the priority it had").toBe("");
	});

	it("replays the saved inline zoom on an engine with no standard zoom", () => {
		for (const supported of [false, null] as const) {
			const { overlay, host } = rig(supported, "none", "1.25");
			inline(host).setProperty("zoom", "1.25", "important");
			prepare(overlay);
			apply(overlay, 0.1);
			expect(host.calls.at(-1), `supports=${supported}: today's bulk write`)
				.toEqual({ width: "6400px", height: "4800px", zoom: "", transform: "scale(0.1)", transformOrigin: "0 0" });
			expect(host.props.zoom, `supports=${supported}: the overlay took away a zoom it never gave`).toBe("1.25");
			expect(inline(host).getPropertyPriority("zoom"), `supports=${supported}: with its priority`).toBe("important");
		}
	});

	it("leaves a host with no inline zoom exactly as it wrote it before", () => {
		const { overlay, host } = rig(false);
		prepare(overlay);
		apply(overlay, 0.1);
		expect(host.calls, "one write, not a write and a restore").toHaveLength(1);
		expect(host.props.zoom, "nothing put back on a host that had nothing").toBeUndefined();
	});
});

describe("the canvas layer boxes after a mid-takeover flip", () => {
	it("does not rewrite unchanged tail placement on repeated preview frames", () => {
		const r = rig(false);
		const canvas = r.canvases[2] as Fields;
		const tail = r.overlay.tail as TailRenderer;
		tail.configureInlineBacking(640, 480, 1, 0.125, false);
		(tail as unknown as {
			resizeBacking(width: number, height: number, x: number, y: number, mode: "compact"): void;
		}).resizeBacking(128, 96, 40, 56, "compact");
		expect([canvas.width, canvas.height], "a live compact bitmap, not the full band").toEqual([128, 96]);
		const writes: string[] = [];
		canvas.style = new Proxy(canvas.style as object, {
			set(target, key, value) {
				writes.push(String(key));
				return Reflect.set(target, key, value);
			},
		});
		tail.placeInline(0.125, false);
		writes.length = 0;
		tail.placeInline(0.125, false);
		tail.placeInline(0.125, false);
		expect(writes, "unchanged layout must not mutate style on preview frames").toEqual([]);
	});

	it("does not rewrite unchanged full tail placement on repeated preview frames", () => {
		const r = rig(false);
		const canvas = r.canvases[2] as Fields;
		const tail = r.overlay.tail as TailRenderer;
		tail.configureInlineBacking(640, 480, 1, 0.125, false);
		tail.restoreFullSurface();
		expect([canvas.width, canvas.height], "a nonzero full backing").toEqual([640, 480]);
		const writes: string[] = [];
		canvas.style = new Proxy(canvas.style as object, {
			set(target, key, value) {
				writes.push(String(key));
				return Reflect.set(target, key, value);
			},
		});
		tail.placeInline(0.125, false);
		writes.length = 0;
		tail.placeInline(0.125, false);
		tail.placeInline(0.125, false);
		expect(writes, "unchanged full placement must not mutate style on preview frames").toEqual([]);
	});

	const flipRig = (stuck: boolean | string): Rig => {
		const r = rig(true, "none", "1.25", stuck);
		Object.assign(r.overlay, { cssWidth: 1000, cssHeight: 800, cssScale: 0.125, pinchScaleNow: 0.125 });
		const tail = r.overlay.tail as TailRenderer;
		tail.configureInlineBacking(1000, 800, 1, 0.125, true);
		tail.restoreFullSurface();
		return r;
	};

	it("re-places all five canvases for the transform form when the zoom write did not take", () => {
		const r = flipRig("1");
		inline(r.host).setProperty("zoom", "1.25");
		prepare(r.overlay);
		for (const c of r.canvases) c.calls.length = 0;
		apply(r.overlay, 0.1);
		expect(supportedNow(r.overlay), "the flip happened").toBe(false);
		for (const [i, c] of r.canvases.entries()) {
			if (i === 2) continue;
			expect(c.calls.at(-1), `canvas ${i} placed for the form the path wrote`)
				.toEqual({ width: "125px", height: "100px", transform: "scale(8)", transformOrigin: "0 0" });
		}
		const tailCanvas = r.canvases[2];
		if (!tailCanvas) throw new Error("expected a tail canvas at r.canvases[2]");
		const style = tailCanvas.style as Record<string, string>;
		expect([tailCanvas.width, tailCanvas.height], "full tail backing").toEqual([1000, 800]);
		expect({
			left: style.left, top: style.top, width: style.width, height: style.height,
			transform: style.transform, transformOrigin: style.transformOrigin,
		}, "tail canvas placed by TailRenderer").toEqual({
			left: "0px", top: "0px", width: "125px", height: "100px",
			transform: "scale(8)", transformOrigin: "0 0",
		});
	});

	it("leaves the canvases alone when the zoom write took", () => {
		const r = flipRig(false);
		prepare(r.overlay);
		for (const c of r.canvases) c.calls.length = 0;
		apply(r.overlay, 0.1);
		expect(supportedNow(r.overlay), "no flip").toBe(true);
		for (const [i, c] of r.canvases.entries()) expect(c.calls, `canvas ${i} untouched`).toHaveLength(0);
	});

	it("writes no placement when the band box is not known yet", () => {
		const r = rig(true, "none", "1.25", "1");
		Object.assign(r.overlay, { cssScale: 0.125 });
		inline(r.host).setProperty("zoom", "1.25");
		prepare(r.overlay);
		for (const c of r.canvases) c.calls.length = 0;
		apply(r.overlay, 0.1);
		expect(supportedNow(r.overlay), "the flip still happened").toBe(false);
		for (const [i, c] of r.canvases.entries()) expect(c.calls, `canvas ${i} has no box to be given`).toHaveLength(0);
	});
});

describe("verification waits for a shrink that means something", () => {
	it("verifies at the shrink, not at a unity write that preceded it", () => {
		const { overlay, host } = rig(true, "none", "1.25", true);
		prepare(overlay);
		apply(overlay, 1);
		expect(supportedNow(overlay), "nothing has been certified by a unity write").toBe(true);
		expect(layoutOf(overlay).zoomVerified, "and nothing recorded as verified").not.toBe(true);
		apply(overlay, 0.1);
		expect(supportedNow(overlay), "the shrink was read back and refused").toBe(false);
		expect(host.calls.at(-1), "the same call ends in the fallback form")
			.toEqual({ width: "6400px", height: "4800px", zoom: "", transform: "scale(0.1)", transformOrigin: "0 0" });
	});

	it("verifies at the first shrink when no unity write preceded it", () => {
		const { overlay, host } = rig(true, "none", "1.25", true);
		prepare(overlay);
		apply(overlay, 0.1);
		expect(supportedNow(overlay), "the shrink was read back and refused").toBe(false);
		expect(host.calls.at(-1))
			.toEqual({ width: "6400px", height: "4800px", zoom: "", transform: "scale(0.1)", transformOrigin: "0 0" });
	});

	it("reads the computed style exactly once across unity and preview writes", () => {
		const { overlay, host } = rig(true, "none", "1.25");
		const win = (host.ownerDocument as { defaultView: Fields }).defaultView;
		const real = win.getComputedStyle as (el?: unknown) => Record<string, string>;
		const reads = vi.fn(real);
		win.getComputedStyle = reads;
		prepare(overlay);
		const afterCapture = readsOf(reads, host);
		apply(overlay, 1);
		expect(readsOf(reads, host) - afterCapture, "a unity write costs no read").toBe(0);
		for (const k of [0.9, 0.5, 0.2, 0.1, 1, 0.3]) apply(overlay, k);
		expect(readsOf(reads, host) - afterCapture, "one real verification, then none").toBe(1);
	});
});

describe("a unity write and a host whose own zoom is inline and important", () => {
	const contested = (): Rig => {
		const r = rig(true, "none", "1.25", "1");
		inline(r.host).setProperty("zoom", "1.25", "important");
		Object.assign(r.overlay, { cssWidth: 1000, cssHeight: 800, cssScale: 0.125 });
		prepare(r.overlay);
		expect(layoutOf(r.overlay).baseZoom, "the inline important declaration is what the host is at").toBeCloseTo(1.25, 12);
		expect(layoutOf(r.overlay).styles.get("zoom")).toEqual({ value: "1.25", priority: "important" });
		return r;
	};
	const computedZoom = (host: ReturnType<typeof element>): string =>
		((host.ownerDocument as { defaultView: { getComputedStyle(el: unknown): { zoom?: string } } }).defaultView.getComputedStyle(host).zoom ?? "NaN");

	it("leaves the host at its own factor after a unity write", () => {
		const { overlay, host } = contested();
		apply(overlay, 1);
		expect(Number.parseFloat(computedZoom(host)), "the host is still at the factor it came with").toBeCloseTo(1.25, 12);
		expect(inline(host).getPropertyPriority("zoom"), "its declaration kept the priority that wins").toBe("important");
		expect(Number.parseFloat(host.props.zoom!), "and the value the unity product asked for").toBeCloseTo(1.25, 12);
	});

	it("then shrinks on the next real factor, reading it back exactly once", () => {
		const { overlay, host } = contested();
		const win = (host.ownerDocument as { defaultView: Fields }).defaultView;
		const reads = vi.fn(win.getComputedStyle as (el?: unknown) => Record<string, string>);
		win.getComputedStyle = reads;
		const before = readsOf(reads, host);
		apply(overlay, 1);
		expect(readsOf(reads, host) - before, "a unity write reads nothing").toBe(0);
		apply(overlay, 0.1);
		expect(readsOf(reads, host) - before, "one verification, at the shrink").toBe(1);
		expect(supportedNow(overlay), "no fallback: the write took").toBe(true);
		expect(Number.parseFloat(computedZoom(host)), "1.25 * 0.1 on screen").toBeCloseTo(0.125, 12);
		expect(inline(host).getPropertyPriority("zoom"), "written with the priority it inherited").toBe("important");
		expect(host.calls.at(-1), "the bulk write is still the zoom form").toEqual({ width: "6400px", height: "4800px", zoom: "0.125", transform: "", transformOrigin: "" });
	});

	it("still falls back at the shrink when the host had no inline zoom to inherit", () => {
		const r = rig(true, "none", undefined, "1");
		Object.assign(r.overlay, { cssWidth: 1000, cssHeight: 800, cssScale: 0.125 });
		const tail = r.overlay.tail as TailRenderer;
		tail.configureInlineBacking(1000, 800, 1, 0.125, true);
		tail.restoreFullSurface();
		prepare(r.overlay);
		apply(r.overlay, 1);
		expect(supportedNow(r.overlay), "a unity write certifies nothing").toBe(true);
		for (const c of r.canvases) c.calls.length = 0;
		apply(r.overlay, 0.1);
		expect(supportedNow(r.overlay), "the shrink was refused").toBe(false);
		expect(r.host.calls.at(-1)).toEqual({ width: "6400px", height: "4800px", zoom: "", transform: "scale(0.1)", transformOrigin: "0 0" });
		expect(r.host.props.zoom, "nothing to put back on a host that had nothing").toBeUndefined();
		for (const [i, c] of r.canvases.entries()) {
			if (i === 2) continue;
			expect(c.calls.at(-1), `canvas ${i} re-placed for the transform form`)
				.toEqual({ width: "125px", height: "100px", transform: "scale(8)", transformOrigin: "0 0" });
		}
		const tailCanvas = r.canvases[2];
		if (!tailCanvas) throw new Error("expected a tail canvas at r.canvases[2]");
		const style = tailCanvas.style as Record<string, string>;
		expect([tailCanvas.width, tailCanvas.height], "full tail backing").toEqual([1000, 800]);
		expect({
			left: style.left, top: style.top, width: style.width, height: style.height,
			transform: style.transform, transformOrigin: style.transformOrigin,
		}, "tail canvas re-placed by TailRenderer").toEqual({
			left: "0px", top: "0px", width: "125px", height: "100px",
			transform: "scale(8)", transformOrigin: "0 0",
		});
	});
});

describe("applyViewportBox: class writes only when the class changes", () => {
	it("writes each token once and leaves both alone on an unchanged second frame", () => {
		const { overlay, host } = rig(true);
		layoutOf(overlay).ownLines = true;

		apply(overlay, 0.5);
		expect(host.classWrites, "first frame writes each token once")
			.toEqual(["add:handwriting-note-viewport", "toggle:handwriting-note-viewport-own-lines", "add:handwriting-gutter-travel"]);
		expect(host.classes.has("handwriting-note-viewport")).toBe(true);
		expect(host.classes.has("handwriting-note-viewport-own-lines")).toBe(true);

		host.classWrites.length = 0;
		apply(overlay, 0.25);
		expect(host.classWrites, "second frame changes no class, so it writes none").toEqual([]);
		expect(host.props.zoom, "the frame did run").toBe("0.25");
		expect(host.classes.has("handwriting-note-viewport")).toBe(true);
		expect(host.classes.has("handwriting-note-viewport-own-lines")).toBe(true);
	});

	it("still toggles the own-lines token on the frame the layout's answer changes", () => {
		const { overlay, host } = rig(true);
		layoutOf(overlay).ownLines = false;
		apply(overlay, 0.5);
		expect(host.classes.has("handwriting-note-viewport-own-lines"), "false needs no token").toBe(false);

		host.classWrites.length = 0;
		layoutOf(overlay).ownLines = true;
		apply(overlay, 0.5);
		expect(host.classWrites, "the answer changed, so the toggle runs")
			.toEqual(["toggle:handwriting-note-viewport-own-lines"]);
		expect(host.classes.has("handwriting-note-viewport-own-lines")).toBe(true);
	});
});

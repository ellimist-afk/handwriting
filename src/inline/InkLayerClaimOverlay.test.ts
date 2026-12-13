/**
 * The overlay's half of the layer line: the ink layer is made with no hit test, and the router's claim callback
 * turns it on and off. The overlay is the real one, mounted up to the router (PenReticleOpacity.test.ts's scaffold).
 */
import { afterEach, describe, expect, it, vi } from "vitest";

(globalThis as { window?: unknown }).window = globalThis;

const SENTINEL = "stop mount after the canvas stack";
const captured = vi.hoisted(() => ({ cb: null as Record<string, unknown> | null }));

vi.mock("./InlinePenRouter", async (importOriginal) => {
	const actual = (await importOriginal()) as Record<string, unknown>;
	class InlinePenRouter {
		constructor(_scroll: unknown, _rect: unknown, cb: Record<string, unknown>) {
			captured.cb = cb;
			throw new Error("stop mount after the canvas stack");
		}
	}
	return { ...actual, InlinePenRouter };
});

import { InkOverlayPlugin, overlayForPath } from "./InkOverlay";

const PATH = "ink-layer-claim-overlay.md";

interface Paint {
	op: "fill" | "stroke";
	color: string;
	globalAlpha: number;
}

class RecCtx {
	paints: Paint[] = [];
	private state: Record<string, unknown> = { globalAlpha: 1, fillStyle: "#000000", strokeStyle: "#000000" };
	private stack: Record<string, unknown>[] = [];
	proxy: CanvasRenderingContext2D;
	constructor() {
		const self = this;
		this.proxy = new Proxy({} as Record<string, unknown>, {
			get(_t, prop) {
				if (typeof prop === "symbol") return undefined;
				switch (prop) {
					case "getContextAttributes":
						return () => ({ desynchronized: false });
					case "save":
						return () => void self.stack.push({ ...self.state });
					case "restore":
						return () => {
							const s = self.stack.pop();
							if (s) self.state = s;
						};
					case "fill":
						return () =>
							void self.paints.push({
								op: "fill",
								color: String(self.state.fillStyle),
								globalAlpha: Number(self.state.globalAlpha),
							});
					case "stroke":
						return () =>
							void self.paints.push({
								op: "stroke",
								color: String(self.state.strokeStyle),
								globalAlpha: Number(self.state.globalAlpha),
							});
					case "canvas":
						return undefined;
				}
				if (prop in self.state) return self.state[prop];
				// Every other member is a drawing method (beginPath, arc, moveTo, clearRect, ...).
				return () => undefined;
			},
			set(_t, prop, value) {
				if (typeof prop === "string") self.state[prop] = value;
				return true;
			},
		}) as unknown as CanvasRenderingContext2D;
	}
}

class FakeWin {
	devicePixelRatio = 1;
	frames: Array<(t: number) => void> = [];
	getComputedStyle(): { position: string } {
		return { position: "relative" };
	}
	requestAnimationFrame(cb: (t: number) => void): number {
		this.frames.push(cb);
		return this.frames.length;
	}
	cancelAnimationFrame(): void {}
	setTimeout(): number {
		return 1;
	}
	clearTimeout(): void {}
	matchMedia(): { matches: boolean; addEventListener: () => void; removeEventListener: () => void } {
		return { matches: false, addEventListener: () => {}, removeEventListener: () => {} };
	}
}

class FakeDocument {
	defaultView = new FakeWin();
	body: El;
	constructor() {
		this.body = new El("body", this);
	}
}

class El {
	children: El[] = [];
	parentElement: El | null = null;
	style: Record<string, string> = {};
	classes = new Set<string>();
	attrs = new Map<string, string>();
	isConnected = true;
	scrollLeft = 0;
	scrollTop = 0;
	rec: RecCtx | null = null;
	constructor(
		readonly tag: string,
		readonly ownerDocument: FakeDocument,
		cls?: string
	) {
		if (cls) for (const c of cls.split(" ")) this.classes.add(c);
	}
	createEl(tag: string, opts: { cls?: string } = {}): El {
		const e = new El(tag, this.ownerDocument, opts.cls);
		e.parentElement = this;
		this.children.push(e);
		return e;
	}
	createDiv(opts: { cls?: string } = {}): El {
		return this.createEl("div", opts);
	}
	setCssStyles(s: Record<string, string>): void {
		Object.assign(this.style, s);
	}
	setAttribute(k: string, v: string): void {
		this.attrs.set(k, v);
	}
	addClass(c: string): void {
		this.classes.add(c);
	}
	removeClass(c: string): void {
		this.classes.delete(c);
	}
	toggleClass(c: string, on: boolean): void {
		if (on) this.classes.add(c);
		else this.classes.delete(c);
	}
	get classList() {
		return {
			add: (c: string) => this.classes.add(c),
			remove: (c: string) => this.classes.delete(c),
			contains: (c: string) => this.classes.has(c),
			toggle: (c: string, on?: boolean) => this.toggleClass(c, on ?? !this.classes.has(c)),
		};
	}
	closest(sel: string): El | null {
		if (sel === ".markdown-source-view" && this.classes.has("markdown-source-view")) return this;
		return null;
	}
	querySelector(): El | null {
		return null;
	}
	contains(n: unknown): boolean {
		return n === this || this.children.some((c) => c.contains(n));
	}
	addEventListener(): void {}
	removeEventListener(): void {}
	getBoundingClientRect() {
		return { left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600, x: 0, y: 0 };
	}
	getContext(): CanvasRenderingContext2D {
		this.rec ??= new RecCtx();
		return this.rec.proxy;
	}
}

type O = Record<string, unknown>;

function build(path = PATH): { o: O; layer: El } {
	captured.cb = null;
	const doc = new FakeDocument();
	const root = new El("div", doc, "markdown-source-view cm-editor");
	const scrollDOM = root.createDiv({ cls: "cm-scroller" });
	const contentDOM = scrollDOM.createDiv({ cls: "cm-content" });
	const view = {
		dom: root,
		scrollDOM,
		contentDOM,
		hasFocus: true,
		focus: () => {},
		state: { field: () => ({ file: { path }, editor: {} }) },
	};
	let thrown: unknown = null;
	try {
		new InkOverlayPlugin(view as never);
	} catch (e) {
		thrown = e;
	}
	// mount() ran for real up to the router: the only permitted stop is our sentinel.
	expect((thrown as Error | null)?.message).toBe(SENTINEL);
	const o = overlayForPath(path) as unknown as O;
	expect(o).not.toBeNull();
	// No layout here: these two read DOM geometry / build chrome, neither paints ink.
	o.syncCamera = () => {};
	o.ensurePenTools = () => {};
	const container = scrollDOM.children.find((c) => c.classes.has("handwriting-ink-overlay"))!;
	const layer = container.children.find((c) => c.classes.has("handwriting-ink-layer"))!;
	return { o, layer };
}

describe("the overlay hands the router a claim callback that drives the layer's hit test", () => {
	it("the layer is made with no hit test", () => {
		const { layer } = build();
		expect(layer.style.pointerEvents).toBe("none");
	});

	it("the router's callbacks carry onPenClaim", () => {
		build();
		expect(captured.cb, "premise: the router was constructed").not.toBeNull();
		expect(captured.cb!.onPenClaim).toBeTypeOf("function");
	});

	it("onPenClaim(true) turns the layer's hit test on, onPenClaim(false) off", () => {
		const { layer } = build();
		const claim = captured.cb!.onPenClaim as (live: boolean) => void;
		expect(claim).toBeTypeOf("function");
		claim(true);
		expect(layer.style.pointerEvents).toBe("auto");
		claim(false);
		expect(layer.style.pointerEvents).toBe("none");
		claim(false);
		expect(layer.style.pointerEvents).toBe("none");
	});
});

interface HoverCb {
	onPenHover(s: unknown, pt?: string): void;
	onPenLeave(): void;
	onForeignPointer(): void;
	onPenClaim(live: boolean): void;
	onPenDown(s: unknown, ev: unknown): void;
}

let rigs = 0;

/** What is down in another pane: nothing, a claimed pen, or a finger or mouse stroke. */
type Elsewhere = "none" | "pen" | "other";

/** The real overlay's callbacks with the clock and the layer window's timers under the test's hand; the ring is recorded, not drawn. */
function hoverRig(): {
	cb: HoverCb;
	layer: El;
	ring: string[];
	writes: () => number;
	penDownElsewhere: (on: boolean) => void;
	downElsewhere: (what: Elsewhere) => void;
	downSaw: (string | undefined)[];
} {
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
	const { o, layer } = build(`ink-layer-hover-${++rigs}.md`);
	const win = layer.ownerDocument.defaultView as unknown as Record<string, unknown>;
	win.setTimeout = (fn: () => void, ms?: number) => globalThis.setTimeout(fn, ms);
	win.clearTimeout = (id: ReturnType<typeof setTimeout>) => globalThis.clearTimeout(id);
	const ring: string[] = [];
	o.showPenCursor = (_s: unknown, pt?: string) => ring.push(`show ${pt}`);
	o.attachHover = () => {};
	o.hidePenRing = () => ring.push("hide ring");
	o.hidePenCursor = () => ring.push("hide cursor");
	let down: Elsewhere = "none";
	o.router = { anyPenDown: () => down !== "none", anyPenClaimed: () => down === "pen" };
	const downSaw: (string | undefined)[] = [];
	o.penDown = () => downSaw.push(layer.style.pointerEvents);
	let n = 0;
	const set = layer.setCssStyles.bind(layer);
	layer.setCssStyles = (s: Record<string, string>) => {
		if ("pointerEvents" in s) n++;
		set(s);
	};
	return {
		cb: captured.cb as unknown as HoverCb,
		layer,
		ring,
		writes: () => n,
		penDownElsewhere: (on) => (down = on ? "pen" : "none"),
		downElsewhere: (what) => (down = what),
		downSaw,
	};
}

const SAMPLE = { x: 40, y: 40, pressure: 0 };

describe("a hovering pen gives the ink layer the hit test", () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	it("a pen hover sample turns the layer's hit test on, and the ring still gets the sample", () => {
		const { cb, layer, ring } = hoverRig();
		cb.onPenHover(SAMPLE, "pen");
		expect(layer.style.pointerEvents).toBe("auto");
		expect(ring).toEqual(["show pen"]);
	});

	it("the pen's leave turns it off at once, and the ring still hides", () => {
		const { cb, layer, ring } = hoverRig();
		cb.onPenHover(SAMPLE, "pen");
		expect(layer.style.pointerEvents, "premise: the hover turned it on").toBe("auto");
		vi.advanceTimersByTime(10);
		cb.onPenLeave();
		expect(layer.style.pointerEvents).toBe("none");
		expect(ring).toEqual(["show pen", "hide ring"]);
	});

	it("a foreign pointer turns it off at once, and the cursor still hides", () => {
		const { cb, layer, ring } = hoverRig();
		cb.onPenHover(SAMPLE, "pen");
		expect(layer.style.pointerEvents, "premise: the hover turned it on").toBe("auto");
		vi.advanceTimersByTime(10);
		cb.onForeignPointer();
		expect(layer.style.pointerEvents).toBe("none");
		expect(ring).toEqual(["show pen", "hide cursor"]);
	});

	it("it goes off 250 ms after the last pen hover sample, not before", () => {
		const { cb, layer } = hoverRig();
		cb.onPenHover(SAMPLE, "pen");
		vi.advanceTimersByTime(249);
		expect(layer.style.pointerEvents).toBe("auto");
		vi.advanceTimersByTime(1);
		expect(layer.style.pointerEvents).toBe("none");
	});

	it("each new pen sample moves the end to 250 ms after it", () => {
		const { cb, layer } = hoverRig();
		cb.onPenHover(SAMPLE, "pen");
		vi.advanceTimersByTime(100);
		cb.onPenHover(SAMPLE, "pen");
		vi.advanceTimersByTime(140);
		cb.onPenHover(SAMPLE, "pen");
		vi.advanceTimersByTime(249);
		expect(layer.style.pointerEvents).toBe("auto");
		vi.advanceTimersByTime(1);
		expect(layer.style.pointerEvents).toBe("none");
	});

	it("a hover sample from a mouse, or with no pointer type, never turns it on", () => {
		const { cb, layer, ring } = hoverRig();
		cb.onPenHover(SAMPLE, "mouse");
		cb.onPenHover(SAMPLE, undefined);
		expect(layer.style.pointerEvents).toBe("none");
		expect(ring, "premise: both samples reached the overlay").toEqual(["show mouse", "show undefined"]);
	});

	it("a claimed stroke holds it on past 250 ms; a lift with the last pen sample older than that turns it off at the lift", () => {
		const { cb, layer } = hoverRig();
		cb.onPenHover(SAMPLE, "pen");
		vi.advanceTimersByTime(10);
		cb.onPenClaim(true);
		vi.advanceTimersByTime(1090);
		expect(layer.style.pointerEvents).toBe("auto");
		cb.onPenClaim(false);
		expect(layer.style.pointerEvents).toBe("none");
	});

	it("a lift inside 250 ms of the last pen sample keeps it on till that sample's 250 ms", () => {
		const { cb, layer } = hoverRig();
		cb.onPenHover(SAMPLE, "pen");
		vi.advanceTimersByTime(50);
		cb.onPenClaim(true);
		vi.advanceTimersByTime(100);
		cb.onPenClaim(false);
		expect(layer.style.pointerEvents).toBe("auto");
		vi.advanceTimersByTime(99);
		expect(layer.style.pointerEvents).toBe("auto");
		vi.advanceTimersByTime(1);
		expect(layer.style.pointerEvents).toBe("none");
	});

	it("a claim with no hover still turns off at the lift", () => {
		const { cb, layer } = hoverRig();
		cb.onPenClaim(true);
		expect(layer.style.pointerEvents).toBe("auto");
		cb.onPenClaim(false);
		expect(layer.style.pointerEvents).toBe("none");
	});

	it("a pen down in another pane holds it on; it goes off within 50 ms of that pen coming up", () => {
		const { cb, layer, penDownElsewhere } = hoverRig();
		cb.onPenHover(SAMPLE, "pen");
		penDownElsewhere(true);
		vi.advanceTimersByTime(1000);
		expect(layer.style.pointerEvents).toBe("auto");
		penDownElsewhere(false);
		vi.advanceTimersByTime(50);
		expect(layer.style.pointerEvents).toBe("none");
	});

	it("a finger or mouse stroke down in another pane does not hold it past 250 ms", () => {
		const { cb, layer, downElsewhere } = hoverRig();
		cb.onPenHover(SAMPLE, "pen");
		downElsewhere("other");
		vi.advanceTimersByTime(249);
		expect(layer.style.pointerEvents).toBe("auto");
		vi.advanceTimersByTime(1);
		expect(layer.style.pointerEvents).toBe("none");
	});

	it("a down while the pen hovers runs its own hit tests with the layer off, and the hover holds it on after", () => {
		const { cb, layer, downSaw } = hoverRig();
		cb.onPenHover(SAMPLE, "pen");
		expect(layer.style.pointerEvents).toBe("auto");
		cb.onPenDown(SAMPLE, { pointerType: "pen" });
		expect(downSaw).toEqual(["none"]);
		expect(layer.style.pointerEvents).toBe("auto");
		vi.advanceTimersByTime(250);
		expect(layer.style.pointerEvents).toBe("none");
	});

	it("a run of pen hover samples writes the layer's style once, and the end once more", () => {
		const { cb, writes } = hoverRig();
		for (let i = 0; i < 50; i++) {
			cb.onPenHover(SAMPLE, "pen");
			vi.advanceTimersByTime(4);
		}
		expect(writes()).toBe(1);
		cb.onPenLeave();
		cb.onPenLeave();
		cb.onForeignPointer();
		expect(writes()).toBe(2);
	});

	it("a pen that comes back after the end turns it on again", () => {
		const { cb, layer } = hoverRig();
		cb.onPenHover(SAMPLE, "pen");
		cb.onPenLeave();
		expect(layer.style.pointerEvents).toBe("none");
		cb.onPenHover(SAMPLE, "pen");
		expect(layer.style.pointerEvents).toBe("auto");
		vi.advanceTimersByTime(250);
		expect(layer.style.pointerEvents).toBe("none");
	});
});

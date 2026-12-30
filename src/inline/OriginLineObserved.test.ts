import { describe, expect, it, vi } from "vitest";

(globalThis as { window?: unknown }).window = globalThis;

import { Camera } from "../camera/Camera";
import { contentOrigin, contentOriginLeft } from "./ContentOrigin";
import { InkOverlayPlugin } from "./InkOverlay";
import { type MountedOverlay, type RecordingObserver, type RigEl, mountOverlay, recordObservers } from "./mountRig.test.util";

interface MountedLine {
	el: RigEl;
	setLeft(left: number): void;
	reads(): number;
}

function addLine(m: MountedOverlay, left: number): MountedLine {
	const el = m.contentDOM.createDiv({ cls: "cm-line" });
	let x = left;
	let reads = 0;
	el.getBoundingClientRect = () => {
		reads++;
		return { left: x, top: 0, right: x + 400, bottom: 20, width: 400, height: 20, x, y: 0 };
	};
	return {
		el,
		setLeft(next: number) {
			x = next;
		},
		reads: () => reads,
	};
}

interface MountedWatch {
	m: MountedOverlay;
	o: Record<string, unknown> & { syncCamera(): void; scheduleRepaint(via?: string): void; originLine: unknown };
	lines: MountedLine[];
	mutation: RecordingObserver[];
	origin(): RecordingObserver;
	add(left: number): MountedLine;
	done(): void;
}

function mountWithLines(path: string, lefts: number[]): MountedWatch {
	const observers = recordObservers();
	let m: MountedOverlay;
	try {
		m = mountOverlay(path);
	} catch (e) {
		observers.restore();
		throw e;
	}
	const o = m.o as MountedWatch["o"];
	Object.assign(m.container, { offsetWidth: 800, offsetHeight: 600 });
	Object.assign(o.view as object, { scaleX: 1, scaleY: 1 });
	const lines = lefts.map((left) => addLine(m, left));
	return {
		m,
		o,
		lines,
		mutation: observers.mutation,
		origin() {
			expect(o.originLine, "the overlay records no watched line").toBeTruthy();
			const on = observers.resize.filter((r) => r.watches(o.originLine));
			expect(on, "no single ResizeObserver watches the line the overlay recorded").toHaveLength(1);
			return on[0]!;
		},
		add: (left: number) => addLine(m, left),
		done() {
			try {
				m.destroy();
			} finally {
				observers.restore();
			}
		},
	};
}

function spyCamera(w: MountedWatch) {
	const handleResize = vi.fn();
	w.o.handleResize = handleResize;
	return {
		syncCamera: vi.spyOn(w.o, "syncCamera"),
		scheduleRepaint: vi.spyOn(w.o, "scheduleRepaint").mockImplementation(() => {}),
		handleResize,
	};
}

describe("the origin-line resize observer", () => {
	it("watches the element the origin scan measured, not a fixed one", () => {
		const w = mountWithLines("origin-line-watches.md", [380, 451.5]);
		try {
			w.o.syncCamera();
			const picked = contentOrigin(w.m.contentDOM as unknown as HTMLElement).line;
			expect(picked, "precondition: the scan picks the rightmost line").toBe(w.lines[1]!.el);
			expect(w.o.originLine, "the overlay did not record the line the scan picked").toBe(picked);
			expect(w.origin().watches(picked), "the origin-line observer is not watching the line the scan picked").toBe(true);
		} finally {
			w.done();
		}
	});

	it("takes that element from the same scan syncCamera already ran", () => {
		const w = mountWithLines("origin-line-one-scan.md", [380, 451.5]);
		try {
			w.o.syncCamera();
			const before = w.lines.map((l) => l.reads());
			w.o.syncCamera();
			const during = w.lines.map((l, i) => l.reads() - before[i]!);
			expect(during, "syncCamera scanned the lines more than once").toEqual([1, 1]);
		} finally {
			w.done();
		}
	});

	it("has ONE scan rule: the left-only entry point answers what the scan answers", () => {
		for (const lefts of [[380, 451.5, 402], [380], []]) {
			const w = mountWithLines(`origin-line-rule-${lefts.length}.md`, lefts);
			try {
				const dom = w.m.contentDOM as unknown as HTMLElement;
				expect(contentOriginLeft(dom), `contentOriginLeft answered differently from contentOrigin for lines at [${lefts}]`).toBe(
					contentOrigin(dom).left
				);
			} finally {
				w.done();
			}
		}
	});

	it("re-arms on a reference compare, so a recycled line costs nothing", () => {
		const w = mountWithLines("origin-line-same.md", [380]);
		try {
			w.o.syncCamera();
			const origin = w.origin();
			const observed = origin.observed.length;
			const unobserved = origin.unobserved.length;
			w.lines[0]!.setLeft(451.5);
			w.o.syncCamera();
			expect(origin.observed.length, "re-pointed the watch at the line it was already watching").toBe(observed);
			expect(origin.unobserved.length, "released the line it was still watching").toBe(unobserved);
		} finally {
			w.done();
		}
	});

	it("releases the old line when the scan answers a new one", () => {
		const w = mountWithLines("origin-line-swap.md", [380]);
		try {
			w.o.syncCamera();
			const origin = w.origin();
			const first = w.lines[0]!.el;
			const moved = w.add(451.5);
			w.o.syncCamera();
			expect(w.o.originLine, "precondition: the scan moved to the new line").toBe(moved.el);
			expect(origin.unobserved, "the old line was left observed").toContain(first);
			expect(origin.watches(moved.el), "the new line is not watched").toBe(true);
		} finally {
			w.done();
		}
	});

	it("re-syncs the camera rather than routing through handleResize", () => {
		const w = mountWithLines("origin-line-fires.md", [380]);
		try {
			w.o.syncCamera();
			const origin = w.origin();
			const spy = spyCamera(w);
			w.lines[0]!.setLeft(451.5);
			origin.fire();
			expect(spy.syncCamera, "the origin-line callback did not re-sync the camera").toHaveBeenCalled();
			expect(spy.handleResize, "the origin-line callback went through handleResize").not.toHaveBeenCalled();
			expect(spy.scheduleRepaint, "a column that moved scheduled no content-resize repaint").toHaveBeenCalledWith("content-resize");
		} finally {
			w.done();
		}
	});

	it("holds its own frame guard, so a stroke in flight keeps its coordinates", () => {
		const w = mountWithLines("origin-line-locked.md", [380]);
		try {
			w.o.syncCamera();
			const origin = w.origin();
			const spy = spyCamera(w);
			const frame = w.o.frame as { begin(): void; end(): void; locked: boolean };
			frame.begin();
			w.lines[0]!.setLeft(451.5);
			origin.fire();
			frame.end();
			expect(spy.syncCamera, "a line resize mid-stroke moved the camera").not.toHaveBeenCalled();
			expect(spy.scheduleRepaint, "a line resize mid-stroke scheduled a repaint").not.toHaveBeenCalled();
		} finally {
			w.done();
		}
	});

	it("is disconnected on unmount, like the two observers beside it", () => {
		const w = mountWithLines("origin-line-unmount.md", [380]);
		let origin: RecordingObserver | undefined;
		try {
			w.o.syncCamera();
			origin = w.origin();
			expect(origin.disconnects, "precondition: still connected while mounted").toBe(0);
		} finally {
			w.done();
		}
		expect(origin?.disconnects, "unmount left the origin-line observer connected").toBeGreaterThan(0);
		expect(w.o.originLine, "unmount kept a reference to the watched line").toBeNull();
	});

	it("leaves the metadata observer's attributeFilter alone", () => {
		const w = mountWithLines("origin-line-metadata.md", []);
		try {
			const filtered = w.mutation.flatMap((r) =>
				r.observed.filter((o) => (o.options as { attributeFilter?: unknown } | undefined)?.attributeFilter !== undefined)
			);
			expect(filtered, "precondition: the mount registered one attribute-filtered observer").toHaveLength(1);
			const options = filtered[0]!.options as { attributeFilter: string[]; subtree?: boolean };
			expect(options.attributeFilter, "the metadata observer's attributeFilter changed").toEqual(["data-property-key"]);
			expect(options.attributeFilter).not.toContain("class");
		} finally {
			w.done();
		}
	});
});

type Fields = Record<string, unknown>;

interface Line {
	el: Fields;
	setLeft(left: number): void;
	detach(): void;
}

function fakeLine(left: number): Line {
	let x = left;
	let connected = true;
	const el: Fields = {
		classList: { contains: (c: string) => c === "cm-line" },
		children: [] as unknown[],
		querySelector: () => null,
		matches: () => false,
		getBoundingClientRect: () => ({ left: x, width: 400, height: 20 }),
	};
	Object.defineProperty(el, "isConnected", { get: () => connected });
	return {
		el,
		setLeft(next: number) {
			x = next;
		},
		detach() {
			connected = false;
		},
	};
}

interface ObserverRig {
	setLines(lines: Line[]): void;
	sync(): void;
	fire(): void;
	lock(locked: boolean): void;
	repaints(): string[];
	observed(): unknown[];
	unobserved(): unknown[];
	reset(): void;
}

function observerRig(lines: Line[]): ObserverRig {
	let children: Fields[] = lines.map((l) => l.el);
	const repaints: string[] = [];
	const observed: unknown[] = [];
	const unobserved: unknown[] = [];

	const container: Fields = {
		getBoundingClientRect: () => ({ left: 100, top: 50, width: 800, height: 600 }),
		offsetWidth: 800,
		offsetHeight: 600,
	};

	const o = Object.create(InkOverlayPlugin.prototype) as Fields;
 o.pinchScaleNow = 1;
	o.container = container;
	o.view = {
		contentDOM: {
			get children() {
				return children;
			},
			getBoundingClientRect: () => ({ left: 0, width: 800, height: 3000 }),
		},
		scrollDOM: { scrollLeft: 0, scrollTop: 0 },
		scaleX: 1,
		scaleY: 1,
		documentTop: 50,
	};
	o.camera = new Camera();
	o.frame = { locked: false };
	o.originLine = null;
	o.originLineObserver = {
		observe: (el: unknown) => observed.push(el),
		unobserve: (el: unknown) => unobserved.push(el),
		disconnect: () => undefined,
	};
	o.contentStyle = null;
	o.refFontPx = 16;
	o.cssScale = 1;
	o.fontZoom = 1;
	o.scale = 1;
	o.lastSyncRectLeft = 0;
	o.lastSyncRectTop = 0;
	o.lastSyncContentLeft = 0;
	o.lastSyncDocumentTop = 0;
	o.lastSyncScrollLeft = 0;
	o.lastSyncScrollTop = 0;
	o.lastGoodColumnLeft = null;
	o.scheduleRepaint = (via = "other") => {
		repaints.push(via);
	};

	const proto = InkOverlayPlugin.prototype as unknown as {
		syncCamera: () => void;
		originLineResized: () => void;
	};

	return {
		setLines(next: Line[]) {
			children = next.map((l) => l.el);
		},
		sync: () => proto.syncCamera.call(o),
		fire: () => proto.originLineResized.call(o),
		lock(locked: boolean) {
			(o.frame as { locked: boolean }).locked = locked;
		},
		repaints: () => [...repaints],
		observed: () => [...observed],
		unobserved: () => [...unobserved],
		reset() {
			repaints.length = 0;
			observed.length = 0;
			unobserved.length = 0;
		},
	};
}

describe("the origin-line observer's repaint decision", () => {
	it("schedules NO repaint when the column did not move", () => {
		const rig = observerRig([fakeLine(380)]);
		rig.sync();
		rig.reset();
		rig.fire();
		expect(rig.repaints()).not.toContain("content-resize");
		expect(rig.repaints()).toEqual([]);
	});

	it("schedules exactly one repaint when the column DID move", () => {
		const line = fakeLine(380);
		const rig = observerRig([line]);
		rig.sync();
		rig.reset();
		line.setLeft(451.5);
		rig.fire();
		expect(rig.repaints()).toEqual(["content-resize"]);
	});

	it("ignores sub-pixel rect wobble, the way handleResize's guard does", () => {
		const line = fakeLine(380);
		const rig = observerRig([line]);
		rig.sync();
		rig.reset();
		line.setLeft(380.4);
		rig.fire();
		expect(rig.repaints()).toEqual([]);
	});

	it("moves no camera while a stroke owns the frame", () => {
		const rig = observerRig([fakeLine(380)]);
		rig.sync();
		rig.reset();
		rig.lock(true);
		rig.fire();
		expect(rig.repaints()).toEqual([]);
	});
});

describe("re-arming the origin-line watch", () => {
	it("keeps the observation when CM swaps the line for one at the same left", () => {
		const first = fakeLine(380);
		const rig = observerRig([first]);
		rig.sync();
		expect(rig.observed()).toEqual([first.el]);
		rig.reset();
		rig.setLines([fakeLine(380)]);
		rig.sync();
		expect(rig.observed()).toEqual([]);
		expect(rig.unobserved()).toEqual([]);
	});

	it("re-points when the swapped-in line is at a DIFFERENT left", () => {
		const first = fakeLine(380);
		const rig = observerRig([first]);
		rig.sync();
		rig.reset();
		const moved = fakeLine(451.5);
		rig.setLines([moved]);
		rig.sync();
		expect(rig.unobserved()).toEqual([first.el]);
		expect(rig.observed()).toEqual([moved.el]);
	});

	it("re-points when the watched line has left the document", () => {
		const first = fakeLine(380);
		const rig = observerRig([first]);
		rig.sync();
		rig.reset();
		first.detach();
		const fresh = fakeLine(380);
		rig.setLines([fresh]);
		rig.sync();
		expect(rig.observed()).toEqual([fresh.el]);
	});
});

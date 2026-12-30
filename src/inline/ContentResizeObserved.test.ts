import { describe, expect, it, vi } from "vitest";

import { type MountedOverlay, type RecordingObserver, mountOverlay, recordObservers } from "./mountRig.test.util";

interface Watched {
	m: MountedOverlay;
	resize: RecordingObserver[];
	content(): RecordingObserver;
	done(): void;
}

function mountWatched(path: string): Watched {
	const observers = recordObservers();
	let m: MountedOverlay;
	try {
		m = mountOverlay(path);
	} catch (e) {
		observers.restore();
		throw e;
	}
	return {
		m,
		resize: observers.resize,
		content() {
			const on = observers.resize.filter((r) => r.watches(m.contentDOM));
			expect(on, "no ResizeObserver watches contentDOM, the element Readable line length resizes").toHaveLength(1);
			return on[0]!;
		},
		done() {
			try {
				m.destroy();
			} finally {
				observers.restore();
			}
		},
	};
}

function spyCamera(m: MountedOverlay) {
	const o = m.o as Record<string, unknown> & { syncCamera(): void; scheduleRepaint(via?: string): void };
	const handleResize = vi.fn();
	o.handleResize = handleResize;
	return {
		syncCamera: vi.spyOn(o, "syncCamera"),
		scheduleRepaint: vi.spyOn(o, "scheduleRepaint").mockImplementation(() => {}),
		handleResize,
	};
}

describe("the .cm-content resize observer", () => {
	it("observes contentDOM, the element Readable line length actually resizes", () => {
		const w = mountWatched("content-resize-observes.md");
		try {
			const content = w.content();
			expect(content.observed.map((o) => o.target), "the contentDOM observer watches something else as well").toEqual([w.m.contentDOM]);
		} finally {
			w.done();
		}
	});

	it("re-syncs the camera rather than routing through handleResize", () => {
		const w = mountWatched("content-resize-syncs.md");
		try {
			const content = w.content();
			const spy = spyCamera(w.m);
			content.fire();
			expect(spy.syncCamera, "the contentDOM callback did not re-sync the camera").toHaveBeenCalled();
			expect(spy.scheduleRepaint, "the contentDOM callback scheduled no repaint").toHaveBeenCalled();
			expect(spy.handleResize, "the contentDOM callback went through handleResize").not.toHaveBeenCalled();
		} finally {
			w.done();
		}
	});

	it("holds its own frame guard, so a stroke in flight keeps its coordinates", () => {
		const w = mountWatched("content-resize-locked.md");
		try {
			const content = w.content();
			const spy = spyCamera(w.m);
			const frame = w.m.o.frame as { begin(): void; end(): void; locked: boolean };
			frame.begin();
			expect(frame.locked, "precondition: a stroke owns the frame").toBe(true);
			content.fire();
			frame.end();
			expect(spy.syncCamera, "a content resize mid-stroke moved the camera").not.toHaveBeenCalled();
			expect(spy.scheduleRepaint, "a content resize mid-stroke scheduled a repaint").not.toHaveBeenCalled();
		} finally {
			w.done();
		}
	});

	it("is disconnected on unmount, like the observer beside it", () => {
		const w = mountWatched("content-resize-unmount.md");
		let content: RecordingObserver | undefined;
		try {
			content = w.content();
			expect(content.disconnects, "precondition: still connected while mounted").toBe(0);
		} finally {
			w.done();
		}
		expect(content?.disconnects, "unmount left the contentDOM observer connected").toBeGreaterThan(0);
	});
});

describe("a zoom has landed and a soft copy stands for the sharp picture", () => {
	const LANDED = 100_000;
	interface Landed {
		asked(): number;
		at(ms: number): void;
		box(by?: number): void;
		measured(also?: { docChanged?: boolean; viewportChanged?: boolean }): void;
		scroll(): void;
	}
	function landed(path: string, soft: boolean, oneForm: boolean, cell: (l: Landed) => void): void {
		const w = mountWatched(path);
		let now = LANDED;
		const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
		try {
			const o = w.m.o as Record<string, unknown> & { lastScrollAskAt: number; scrollFn(): void; updateInner(u: unknown): void };
			Object.assign(o, { standIn: soft ? {} : null, liveFormOff: oneForm, pinchScaleNow: 0.57, pinchScrollAt: LANDED, contentWidthSeen: 1170.15625,
				lastScrollAskAt: -Infinity, updateLineAnchors: () => {} });
			const doc = {};
			cell({
				asked: () => o.lastScrollAskAt - LANDED,
				at: (ms) => { now = LANDED + ms; },
				box: (by = 1 / 64) => w.content().fire([{ contentRect: { width: 1170.15625 + by } }]),
				measured: (also = {}) => o.updateInner({ transactions: [], docChanged: false, viewportChanged: false, geometryChanged: true, startState: { doc }, state: { doc }, ...also }),
				scroll: () => o.scrollFn(),
			});
		} finally {
			clock.mockRestore();
			w.done();
		}
	}

	it("the plugin's own watcher of the text's box starts no new wait: nobody scrolled", () => {
		landed("landed-box.md", true, false, (l) => {
			l.at(40);
			l.box();
			expect(l.asked(), "the text's own change was taken for a scroll").toBe(-Infinity);
		});
	});

	it("CodeMirror's late measure starts no new wait: nobody scrolled", () => {
		landed("landed-measure.md", true, false, (l) => {
			l.at(216);
			l.measured();
			expect(l.asked(), "the text's own change was taken for a scroll").toBe(-Infinity);
		});
	});

	it("600 ms after the landing both count as before", () => {
		landed("landed-late-box.md", true, false, (l) => { l.at(600); l.box(); expect(l.asked()).toBe(600); });
		landed("landed-late-measure.md", true, false, (l) => { l.at(600); l.measured(); expect(l.asked()).toBe(600); });
	});

	it("a pane edge dragged by 40 px, 600 ms after the landing, counts as before", () => {
		landed("landed-drag-box.md", true, false, (l) => { l.at(600); l.box(-40); expect(l.asked()).toBe(600); l.at(650); l.measured(); expect(l.asked()).toBe(650); });
	});

	it("typed text and other lines in view count as before", () => {
		landed("landed-typed.md", true, false, (l) => { l.at(150); l.measured({ docChanged: true }); expect(l.asked()).toBe(150); });
		landed("landed-lines.md", true, false, (l) => { l.at(150); l.measured({ viewportChanged: true }); expect(l.asked()).toBe(150); });
	});

	it("a real scroll starts the wait anew", () => {
		landed("landed-scroll.md", true, false, (l) => {
			l.at(130);
			l.scroll();
			expect(l.asked()).toBe(130);
		});
	});

	it("with no soft copy, and on an iPad or iPhone, both count as before", () => {
		for (const [name, soft, oneForm] of [["sharp", false, false], ["one-form", true, true]] as const) {
			landed(`landed-${name}-box.md`, soft, oneForm, (l) => { l.at(40); l.box(); expect(l.asked()).toBe(40); });
			landed(`landed-${name}-measure.md`, soft, oneForm, (l) => { l.at(150); l.measured(); expect(l.asked()).toBe(150); });
		}
	});
});

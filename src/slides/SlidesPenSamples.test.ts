import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { InkStroke } from "../ink/Stroke";
import { resetTipModeForTest, setTipMode } from "../inline/TipMode";
import { emptyPage, type PageData, type ParseResult } from "../model/PageData";
import { FakeDoc, FakeEl } from "../testUtils/fakeDom";
import { sectionHash, SlidesDeck, type SlidesInkHost, slidesSidecarId } from "./SlidesInkSurface";

type Fields = Record<string, unknown>;

const HOVER = { pressure: 0, buttons: 0 };

function fields(x: number, t: number, more: Fields = {}): Fields {
	return { pointerId: 1, pointerType: "pen", isPrimary: true, buttons: 1, button: 0, clientX: x, clientY: 200, pressure: 0.5, timeStamp: t, ...more };
}

function target(): InkStroke {
	return {
		id: "target",
		tool: "pen",
		color: "#000000",
		width: 2,
		page: 1,
		points: [
			{ x: 600, y: 330, pressure: 0.5, t: 0 },
			{ x: 600, y: 370, pressure: 0.5, t: 8 },
		],
		bbox: { x: 600, y: 330, width: 0, height: 40 },
		createdAt: 0,
	} as InkStroke;
}

interface Deck {
	deck: SlidesDeck;
	send(type: string, f: Fields, coalesced?: Fields[]): void;
	strokes(): InkStroke[];
	xs(): number[];
}

const open: SlidesDeck[] = [];

async function mountDeck(stored: InkStroke[] = []): Promise<Deck> {
	const doc = new FakeDoc();
	const container = new FakeEl("div", doc);
	const reveal = new FakeEl("div", doc);
	const slides = new FakeEl("div", doc);
	reveal.rect = { left: 0, top: 0, width: 1000, height: 800 };
	reveal.clientWidth = 1000;
	reveal.clientHeight = 800;
	slides.rect = { left: 20, top: 25, width: 480, height: 350 };
	slides.clientWidth = 960;
	slides.clientHeight = 700;
	const section = new FakeEl("section", doc);
	section.textContent = "slide 0";
	section.classes.add("present");
	slides.children.push(section);
	container.querySelector = (sel: string) => (sel === ".reveal" ? reveal : null);
	reveal.querySelector = (sel: string) => (sel === ".slides" ? slides : null);
	doc.container = container;
	const page: PageData = {
		...emptyPage(slidesSidecarId("note-1")),
		surface: "slides",
		coordSpace: "slide-logical",
		slides: [{ index: 0, hash: sectionHash("slide 0") }],
		strokes: stored,
	};
	const host: SlidesInkHost = {
		activeFilePath: () => "Deck.md",
		readSource: async () => "slide 0",
		readPageId: () => "note-1",
		claimId: async (_path, proposed) => ({ pageId: proposed }),
		newPageId: () => "note-1",
		loadSidecar: async (): Promise<ParseResult | null> => (stored.length > 0 ? { data: page, recovered: false } : null),
		scheduleSidecar: () => undefined,
		saveSidecarNow: async () => undefined,
		nib: () => ({ tool: "pen", color: "#123456", width: 2 }),
		eraserRadiusPx: () => 12,
		eraseWholeStrokes: () => true,
		notify: () => undefined,
		buildId: "slides-pen-samples",
	};
	const deck = new SlidesDeck(container as unknown as HTMLElement, reveal as unknown as HTMLElement, slides as unknown as HTMLElement, host);
	open.push(deck);
	for (let i = 0; i < 20; i++) await vi.advanceTimersByTimeAsync(0);
	const strokes = (): InkStroke[] => (deck as unknown as { strokes: Map<number, InkStroke[]> }).strokes.get(0) ?? [];
	return {
		deck,
		send: (type, f, coalesced) => {
			const e: Fields = { type, ...f, preventDefault: () => undefined, stopPropagation: () => undefined };
			if (coalesced) e.getCoalescedEvents = () => coalesced;
			reveal.dispatch(e);
			doc.flushFrames();
		},
		strokes,
		xs: () => strokes().flatMap((s) => s.points.map((p) => Math.round(p.x))),
	};
}

function shape(s: InkStroke): Record<string, unknown> {
	const { id: _id, createdAt: _createdAt, ...rest } = s as InkStroke & { createdAt?: unknown };
	return rest;
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.stubGlobal("window", globalThis);
	vi.stubGlobal("MutationObserver", class { observe() {} disconnect() {} });
	vi.spyOn(console, "error").mockImplementation(() => {});
	vi.spyOn(console, "debug").mockImplementation(() => {});
	resetTipModeForTest();
});

afterEach(() => {
	for (const d of open.splice(0)) d.dispose();
	resetTipModeForTest();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

describe("slide pen samples: a silent lift keeps the contact samples its own row carried", () => {
	it("a lift row (Surface Slim Pen, no pointerup) whose list holds contact samples before its hover one keeps them", async () => {
		const control = await mountDeck();
		control.send("pointerdown", fields(200, 100));
		control.send("pointermove", fields(260, 120), [fields(230, 110), fields(260, 120)]);
		control.send("pointermove", fields(320, 140), [fields(290, 130), fields(320, 140)]);
		control.send("pointerup", fields(320, 150, HOVER));
		expect(control.strokes(), "premise: the control saved one stroke").toHaveLength(1);
		expect(Math.max(...control.xs()), "premise: the control reaches deck x 600").toBe(600);

		const lift = await mountDeck();
		lift.send("pointerdown", fields(200, 100));
		lift.send("pointermove", fields(260, 120), [fields(230, 110), fields(260, 120)]);
		lift.send("pointermove", fields(400, 150, HOVER), [fields(290, 130), fields(320, 140), fields(400, 150, HOVER)]);
		expect(lift.strokes()).toHaveLength(1);
		expect(lift.xs(), "the lift row's contact samples are in the saved stroke, its hover sample is not").toEqual(control.xs());
	});

	it("an eraser's lift row erases at the contact samples it carried", async () => {
		setTipMode("eraser");
		const d = await mountDeck([target()]);
		expect(d.strokes().map((s) => s.id), "premise: the stroke is on the slide").toEqual(["target"]);
		d.send("pointerdown", fields(200, 100));
		d.send("pointermove", fields(260, 120), [fields(230, 110), fields(260, 120)]);
		d.send("pointermove", fields(400, 150, HOVER), [fields(290, 130), fields(320, 140), fields(400, 150, HOVER)]);
		expect(d.strokes().map((s) => s.id), "the stroke under the lift row's contact sample at screen x 320 is erased").toEqual([]);
	});

	it("control: an eraser whose lift row carries no contact sample at the stroke leaves it", async () => {
		setTipMode("eraser");
		const d = await mountDeck([target()]);
		d.send("pointerdown", fields(200, 100));
		d.send("pointermove", fields(260, 120), [fields(230, 110), fields(260, 120)]);
		d.send("pointermove", fields(400, 150, HOVER), [fields(290, 130), fields(400, 150, HOVER)]);
		expect(d.strokes().map((s) => s.id)).toEqual(["target"]);
	});

	it("a quick short stroke whose only moves come in its lift row is saved, as from a contact row and a pointerup", async () => {
		const control = await mountDeck();
		control.send("pointerdown", fields(200, 100));
		control.send("pointermove", fields(290, 112), [fields(230, 104), fields(260, 108), fields(290, 112)]);
		control.send("pointerup", fields(290, 120, HOVER));
		expect(control.strokes(), "premise: the control saved one stroke").toHaveLength(1);

		const quick = await mountDeck();
		quick.send("pointerdown", fields(200, 100));
		quick.send("pointermove", fields(400, 120, HOVER), [fields(230, 104), fields(260, 108), fields(290, 112), fields(400, 120, HOVER)]);
		expect(quick.strokes(), "the stroke is on the slide").toHaveLength(1);
		expect(quick.xs()).toEqual(control.xs());
	});

	it("a quick eraser swipe whose only moves come in its lift row erases from its down point on", async () => {
		setTipMode("eraser");
		const d = await mountDeck([target()]);
		d.send("pointerdown", fields(320, 100));
		d.send("pointermove", fields(420, 120, HOVER), [fields(350, 104), fields(380, 108), fields(420, 120, HOVER)]);
		expect(d.strokes(), "the stroke under the down point is erased").toEqual([]);
	});

	it("control: a tap whose lift row's contact samples stay under the tap's slop saves and erases nothing", async () => {
		const pen = await mountDeck();
		pen.send("pointerdown", fields(200, 100));
		pen.send("pointermove", fields(210, 120, HOVER), [fields(202, 104), fields(203, 108), fields(210, 120, HOVER)]);
		expect(pen.strokes()).toEqual([]);

		setTipMode("eraser");
		const eraser = await mountDeck([target()]);
		eraser.send("pointerdown", fields(320, 100));
		eraser.send("pointermove", fields(330, 120, HOVER), [fields(322, 104), fields(323, 108), fields(330, 120, HOVER)]);
		expect(eraser.strokes().map((s) => s.id)).toEqual(["target"]);
	});
});

describe("slide pen samples: a stamp floor at the pen-down", () => {
	it("samples stamped before the pointerdown in the first move's list (approach samples on an iPad) are not added after the down point", async () => {
		const control = await mountDeck();
		control.send("pointerdown", fields(220, 100));
		control.send("pointermove", fields(260, 108), [fields(240, 104), fields(260, 108)]);
		control.send("pointermove", fields(280, 112), [fields(280, 112)]);
		control.send("pointerup", fields(280, 116, HOVER));
		expect(control.strokes(), "premise: the control saved one stroke").toHaveLength(1);

		const approach = await mountDeck();
		approach.send("pointerdown", fields(220, 100));
		approach.send("pointermove", fields(260, 108), [fields(200, 92, HOVER), fields(210, 96, HOVER), fields(240, 104), fields(260, 108)]);
		approach.send("pointermove", fields(280, 112), [fields(280, 112)]);
		approach.send("pointerup", fields(280, 116, HOVER));
		expect(approach.strokes()).toHaveLength(1);
		expect(approach.xs(), "the saved stroke does not run back to where the pen hovered before it landed").toEqual(control.xs());
	});

	it("an eraser's first move erases nothing at the samples stamped before its pointerdown", async () => {
		setTipMode("eraser");
		const d = await mountDeck([target()]);
		d.send("pointerdown", fields(200, 100));
		d.send("pointermove", fields(260, 108), [fields(320, 92, HOVER), fields(230, 104), fields(260, 108)]);
		d.send("pointerup", fields(260, 112, HOVER));
		expect(d.strokes().map((s) => s.id), "the stroke the eraser only hovered over before it landed stays").toEqual(["target"]);
	});

	it("control: the same sample stamped after the pointerdown erases", async () => {
		setTipMode("eraser");
		const d = await mountDeck([target()]);
		d.send("pointerdown", fields(200, 100));
		d.send("pointermove", fields(260, 108), [fields(320, 102), fields(230, 104), fields(260, 108)]);
		d.send("pointerup", fields(260, 112, HOVER));
		expect(d.strokes()).toEqual([]);
	});
});

describe("slide pen samples: repeats dropped by stamp", () => {
	it("a move list delivered twice (the iPad trace) does not draw the stretch twice", async () => {
		const control = await mountDeck();
		control.send("pointerdown", fields(200, 100));
		control.send("pointermove", fields(290, 112), [fields(230, 104), fields(260, 108), fields(290, 112)]);
		control.send("pointermove", fields(320, 116), [fields(320, 116)]);
		control.send("pointerup", fields(320, 120, HOVER));
		expect(control.strokes(), "premise: the control saved one stroke").toHaveLength(1);

		const twice = await mountDeck();
		twice.send("pointerdown", fields(200, 100));
		const list = [fields(230, 104), fields(260, 108), fields(290, 112)];
		twice.send("pointermove", fields(290, 112), list);
		twice.send("pointermove", fields(290, 112), list);
		twice.send("pointermove", fields(320, 116), [fields(320, 116)]);
		twice.send("pointerup", fields(320, 120, HOVER));
		expect(twice.strokes()).toHaveLength(1);
		expect(twice.xs(), "the saved stroke does not go back over the repeated stretch").toEqual(control.xs());
	});
});

describe("slide pen samples: a plain stroke saves as it did before", () => {
	it("a plain stroke with coalesced lists and a pointerup saves the same stroke", async () => {
		const d = await mountDeck();
		d.send("pointerdown", fields(200, 1000, { pressure: 0.3 }));
		d.send("pointermove", fields(212, 1008, { pressure: 0.45, clientY: 204 }), [fields(206, 1004, { pressure: 0.4, clientY: 202 }), fields(212, 1008, { pressure: 0.45, clientY: 204 })]);
		d.send("pointermove", fields(226, 1016, { pressure: 0.6, clientY: 210 }), [fields(218, 1012, { pressure: 0.5, clientY: 206 }), fields(226, 1016, { pressure: 0.6, clientY: 210 })]);
		d.send("pointermove", fields(242, 1024, { pressure: 0.55, clientY: 218 }), [fields(234, 1020, { pressure: 0.6, clientY: 214 }), fields(242, 1024, { pressure: 0.55, clientY: 218 })]);
		d.send("pointermove", fields(250, 1028, { pressure: 0.5, clientY: 220 }));
		d.send("pointerup", fields(250, 1032, { ...HOVER, clientY: 220 }));
		expect(d.strokes()).toHaveLength(1);
		expect(JSON.stringify(shape(d.strokes()[0]!))).toBe(PLAIN_SLIDE_STROKE);
	});
});

const PLAIN_SLIDE_STROKE =
	'{"tool":"pen","color":"#123456","width":2,"points":[{"x":360,"y":350,"pressure":0.3,"t":0},{"x":366,"y":352,"pressure":0.4,"t":4},{"x":378,"y":356,"pressure":0.45,"t":8},{"x":390,"y":360,"pressure":0.5,"t":12},{"x":404,"y":366,"pressure":0.6,"t":16},{"x":420,"y":374,"pressure":0.6,"t":20},{"x":436,"y":382,"pressure":0.55,"t":24},{"x":452,"y":388,"pressure":0.5,"t":28},{"x":460,"y":390,"pressure":0.5,"t":28}],"bbox":{"x":356,"y":346,"width":108,"height":48},"pressureProfile":"exp7","pressureSensitivity":"on","gen":1,"page":1}';

import { ChangeSet, EditorSelection, Text } from "@codemirror/state";
import type { ViewUpdate } from "@codemirror/view";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { blockLayout } from "../blocks/BlockEmbed";
import { type BlockHit, BlockLockPress, listBlock } from "../blocks/BlockHits";
import { bindBlockPermission, liveBlockPage, setBlockSaves } from "../blocks/BlockInkSession";
import { BlockLassoContact } from "../blocks/BlockLassoContact";
import { BlockPenContact } from "../blocks/BlockPenContact";
import type { InkStroke } from "../ink/Stroke";
import { emptyPage } from "../model/PageData";
import { type InkOverlayPlugin, inlineInk, setShapeSnap } from "./InkOverlay";
import { deleteBlockSelection } from "./InkOverlayBlockLasso";
import { mountOverlay } from "./mountRig.test.util";
import { noteCameras } from "./NoteCamera";
import { heightsChanged, holdRow, rowHeld } from "./PageUnderPen";
import { bandFor } from "./ScrollBand";
import { resetTipModeForTest, setTipMode } from "./TipMode";

const LINES = 80, ROW = 24, PEN = 9;
const SCROLL = 20 * ROW, GLASS = 466;
const FAR = 10 * ROW;

let running: { end(): void } | null = null;

beforeEach(() => {
	vi.stubGlobal("DOMRect", class { constructor(readonly left: number, readonly top: number, readonly width: number, readonly height: number) {} });
	setShapeSnap(false);
	setTipMode("nib");
});
afterEach(() => {
	running?.end();
	running = null;
	setBlockSaves(null);
	resetTipModeForTest();
	setShapeSnap(true);
	noteCameras.clear();
	vi.unstubAllGlobals();
});

function pane(path: string) {
	const mounted = mountOverlay(path);
	const o = mounted.o as unknown as InkOverlayPlugin;
	const { scrollDOM, container } = mounted;
	const state = o.view.state, asked: { read(): void }[] = [];
	Object.assign(state, { doc: Text.of(Array.from({ length: LINES }, (_, i) => `line ${i + 1}`)), selection: EditorSelection.single(0) });
	scrollDOM.scrollHeight = 48000;
	scrollDOM.scrollTop = SCROLL;
	Object.assign(o.view, {
		posAtCoords: () => null, scaleY: 1, defaultLineHeight: ROW, inView: true, requestMeasure(ask?: { read(): void }) { if (ask?.read) asked.push(ask); }, contentHeight: LINES * ROW,
		lineBlockAt: (pos: number) => {
			const l = state.doc.lineAt(pos), top = (l.number - 1) * ROW;
			return { from: l.from, to: l.to, top, bottom: top + ROW, height: ROW, type: 0 };
		},
	});
	Object.defineProperties(o.view, {
		documentTop: { configurable: true, get: () => -scrollDOM.scrollTop },
		viewport: { configurable: true, get: () => ({ from: 0, to: state.doc.length }) },
	});
	const layerTop = () => o.band?.top ?? 0, layerLeft = () => o.band?.left ?? 0;
	container.getBoundingClientRect = () => {
		const x = layerLeft() - scrollDOM.scrollLeft, y = layerTop() - scrollDOM.scrollTop;
		return { left: x, top: y, right: x + 800, bottom: y + 600, width: 800, height: 600, x, y };
	};
	Object.assign(o, {
		fontZoom: 1, scale: 1,
		syncCamera(this: InkOverlayPlugin) { if (!this.frame.locked) this.camera.setState(layerLeft(), layerTop(), 1); },
		repaint() {}, updateExtent() {}, redrawSelectionUI() {},
	});
	o.lineAnchors.setSignature({ width: 800, fontPx: 16, charWidth: 8 });
	const router = o.router!;
	let t = 0;
	const pointer = (type: string, x: number, y: number) =>
		({ type, clientX: x, clientY: y, pointerType: "pen", pointerId: PEN, pressure: 0.5, buttons: 1, button: 0, timeStamp: (t += 8), tiltX: 0, tiltY: 0 }) as unknown as PointerEvent;
	const p = {
		o, scrollDOM,
		strokes: () => inlineInk.strokes(path),
		scroll(px: number, layerGoes = true, way: "scrollTop" | "scrollLeft" = "scrollTop") {
			scrollDOM[way] += px;
			(o.scrollFn as () => void)();
			expect(o.syncBand(), `precondition: the layer ${layerGoes ? "went after the page" : "stayed"}, the pen still down`).toBe(layerGoes ? "moved" : "none");
		},
		async grow(px: number, layerGoes = true, withText = false) {
			asked.length = 0;
			heightsChanged(o, { geometryChanged: true, transactions: withText ? [{}] : [] } as unknown as ViewUpdate);
			if (withText) {
				await Promise.resolve();
				for (const { read } of asked) read();
			}
			scrollDOM.scrollTop += px;
			await Promise.resolve();
			p.scroll(0, layerGoes);
		},
		hoverOff(x: number, y: number): number {
			const s = router.sampleFrom({ ...pointer("pointermove", x, y), buttons: 0, pressure: 0 } as PointerEvent);
			return layerTop() + s.y - (y + scrollDOM.scrollTop);
		},
		down(x: number, y: number) {
			router.activePenId = PEN;
			router.refreshRect();
			const ev = pointer("pointerdown", x, y);
			o.penDown(router.sampleFrom(ev), ev);
		},
		move(x: number, y: number) {
			const ev = pointer("pointermove", x, y);
			o.penRaw(router.smoothed([router.sampleFrom(ev)]), ev);
		},
		up(x: number, y: number) {
			o.penUp({ ...pointer("pointerup", x, y), buttons: 0, pressure: 0 } as PointerEvent);
			router.activePenId = null;
		},
	};
	running = {
		end() {
			mounted.destroy();
			inlineInk.handleDelete(path);
		},
	};
	o.syncCamera();
	return p;
}

type Pane = ReturnType<typeof pane>;

function spread(s: InkStroke): number {
	const ys = s.points.map((q) => q.y);
	return Math.max(...ys) - Math.min(...ys);
}

function layer(p: Pane, ago = 0) {
	const { scrollDOM: at } = p;
	const band = bandFor({ scrollLeft: 0, scrollTop: at.scrollTop - ago, clientWidth: at.clientWidth, clientHeight: at.clientHeight, scrollWidth: at.scrollWidth, scrollHeight: at.scrollHeight, scale: 1, pinch: 1 });
	Object.assign(p.o, { band, cssWidth: band.width, cssHeight: band.height, committedBacking: 1 });
	return band;
}

const BLOCK = "11111111-2222-3333-4444-888888888888.block1";
function blockUnderPen(p: Pane, lock?: BlockHit["lock"], went = (): number => 0): void {
	const page = Object.assign(emptyPage(BLOCK), { surface: "block", blockBox: { width: 600, height: 3 * ROW } });
	const layout = blockLayout(page.blockBox, 600, ROW)!;
	const left = 40, onPage = GLASS - 30 + p.scrollDOM.scrollTop;
	setBlockSaves({ schedule: () => {} });
	bindBlockPermission(() => true);
	listBlock(p.o.view, {
		pageId: BLOCK,
		wrap: {
			isConnected: true,
			getBoundingClientRect: () => {
				const top = onPage + went() - p.scrollDOM.scrollTop;
				return { left, top, right: left + layout.cssWidth, bottom: top + layout.cssHeight };
			},
		} as unknown as HTMLElement,
		layout: () => layout,
		...(lock ? { lock } : {}),
		pen: { page: () => liveBlockPage(BLOCK) ?? page, fontZoom: () => 1, dpr: () => 1, wet: () => null },
	});
}

describe("the page scrolls under a pen that writes in a handwriting block", () => {
	async function lineThrough(path: string, then: (p: Pane) => void | Promise<void>, went: number): Promise<InkStroke> {
		const p = pane(path);
		const before = layer(p, 50).top;
		blockUnderPen(p);
		p.down(60, GLASS);
		expect(p.o.blockContact instanceof BlockPenContact, "precondition: the pen writes in the block").toBe(true);
		for (let i = 1; i <= 3; i++) p.move(60 + i * 10, GLASS);
		await then(p);
		expect(p.o.band!.top - before, "precondition: how far the layer went").toBe(went);
		for (let i = 4; i <= 6; i++) p.move(60 + i * 10, GLASS);
		p.up(120, GLASS);
		const made = liveBlockPage(BLOCK)?.strokes ?? [];
		expect([made.length, p.strokes().length], "precondition: one stroke, saved in the block").toEqual([1, 0]);
		expect(made[0]!.points.at(-1)!.x, "the block's stroke ends where the pen did").toBeCloseTo(120 - 40, 3);
		return made[0]!;
	}
	const ends = (s: InkStroke): number[] => [s.points[0]!, s.points.at(-1)!].map((q) => Math.round(q.y));

	it.each([[FAR, FAR + 50], [60, 0], [-60, 0]])("the page scrolls %d px by hand: the stroke goes on under the pen, wherever the ink layer went", async (px, went) => {
		expect(ends(await lineThrough(`Pen/block-hand ${px}.md`, (p) => p.scroll(px, went !== 0), went))).toEqual([30, 30 + px]);
	});

	it.each([[FAR, FAR + 50, false], [60, 0, false], [-60, 0, false], [FAR, FAR + 50, true]])("a height above gets %d px higher: the stroke is one line, though the ink layer went %d px", async (px, went, withText) => {
		expect(spread(await lineThrough(`Pen/block-grown ${px} ${withText}.md`, (p) => p.grow(px, went !== 0, withText), went)), "TORN in the block").toBeLessThan(1);
	});

	it("a height above gets higher and then the page scrolls by hand: only the scroll by hand counts", async () => {
		const s = await lineThrough("Pen/block-both.md", async (p) => { await p.grow(FAR); p.scroll(60, false); }, FAR + 50);
		expect(ends(s)).toEqual([30, 90]);
	});

	function lineInBlock(p: Pane): void {
		layer(p, 50);
		blockUnderPen(p);
		p.down(100, GLASS);
		expect(p.o.blockContact, "precondition: the pen is down in the block").toBeTruthy();
		for (let i = 1; i <= 10; i++) p.move(100 + i * 20, GLASS);
		expect(p.hoverOff(300, GLASS), "precondition: nothing off before the page scrolls").toBe(0);
	}
	const BESIDE = "px down the page from the pen a hover is taken after it";

	it("after the lift a hover is taken where the pen points, though the ink layer went after the page", () => {
		const p = pane("Pen/hover-carry.md");
		lineInBlock(p);
		p.scroll(FAR);
		p.up(300, GLASS);
		expect(p.hoverOff(300, GLASS), BESIDE).toBe(0);
	});

	it("after the lift a hover is taken where the pen points, the page scrolled with the ink layer standing", () => {
		const p = pane("Pen/hover-short.md");
		lineInBlock(p);
		p.scroll(60, false);
		p.up(300, GLASS);
		expect(p.hoverOff(300, GLASS), BESIDE).toBe(0);
	});

	it("so it is when Undo ends an eraser in the block", () => {
		const p = pane("Pen/hover-undo.md");
		setTipMode("eraser");
		lineInBlock(p);
		p.scroll(FAR);
		p.o.endLiveGestureForHistory();
		expect(p.o.blockContact, "precondition: Undo ended the contact").toBeNull();
		expect(p.hoverOff(300, GLASS), BESIDE).toBe(0);
	});

	it("so it is when Delete takes the ink a pen is moving in the block", () => {
		const p = pane("Pen/hover-delete.md");
		lineInBlock(p);
		p.up(300, GLASS);
		setTipMode("lasso");
		p.down(80, GLASS - 20);
		for (const [x, y] of [[320, GLASS - 20], [320, GLASS + 20], [80, GLASS + 20]] as const) p.move(x, y);
		p.up(80, GLASS + 20);
		expect(p.o.selection.strokeIds, "precondition: the loop chose the line").toHaveLength(1);
		p.down(150, GLASS);
		expect(p.o.blockContact instanceof BlockLassoContact && !p.o.blockContact.isLoop, "precondition: the pen moves the line").toBe(true);
		p.move(160, GLASS + 4);
		p.scroll(FAR);
		expect(deleteBlockSelection(p.o)?.kind, "precondition: Delete took the line").toBe("deleted");
		p.up(160, GLASS + 4);
		expect(p.hoverOff(160, GLASS + 4), BESIDE).toBe(0);
	});
});

describe("the page scrolls under a pen that writes on the note", () => {
	async function lineThrough(path: string, then: (p: Pane) => void | Promise<void>): Promise<{ p: Pane; ends: number[] }> {
		const p = pane(path);
		layer(p);
		p.down(60, GLASS);
		expect(p.o.builder, "precondition: the pen writes on the note").toBeTruthy();
		for (let i = 1; i <= 3; i++) p.move(60 + i * 10, GLASS);
		await then(p);
		for (let i = 4; i <= 6; i++) p.move(60 + i * 10, GLASS);
		p.up(120, GLASS);
		expect(p.strokes(), "precondition: the lift saved one stroke").toHaveLength(1);
		return { p, ends: [p.strokes()[0]!.points[0]!, p.strokes()[0]!.points.at(-1)!].map((q) => Math.round(q.y) - GLASS - SCROLL) };
	}

	it.each([60, -60])("%d px by hand, the ink layer standing: the rest of the line lies under the pen", async (px) => {
		expect((await lineThrough(`Pen/paper-hand ${px}.md`, (p) => p.scroll(px, false))).ends).toEqual([0, px]);
	});

	it.each([[60, false], [-60, false], [60, true], [FAR, false], [FAR, true]])("a height above gets %d px higher, with the text: %s: the line is one piece, and a hover after it is taken where the pen points", async (px, withText) => {
		const { p, ends } = await lineThrough(`Pen/paper-grown ${px} ${withText}.md`, (at) => at.grow(px, px === FAR, withText));
		expect(ends, "TORN").toEqual([0, 0]);
		expect(p.hoverOff(120, GLASS), "px down the page from the pen a hover is taken after it").toBe(0);
	});

	it("a height above gets higher, then the page scrolls by hand, and once more both: only the scrolls by hand count", async () => {
		const { ends } = await lineThrough("Pen/paper-both.md", async (p) => {
			await p.grow(FAR);
			p.scroll(60, false);
			await p.grow(40, false, true);
			p.scroll(-20, false);
		});
		expect(ends).toEqual([0, 40]);
	});

	it("an eraser goes by the ink layer's own place, for the ink held still with its text", async () => {
		const p = pane("Pen/paper-eraser.md");
		setTipMode("eraser");
		layer(p);
		p.down(60, GLASS);
		expect(p.o.mode, "precondition: the eraser is down on the note").toBe("erase");
		await p.grow(60, false);
		expect(p.hoverOff(60, GLASS), "px down the page from the pen the eraser works").toBe(0);
		p.up(60, GLASS);
	});

	it("what the editor scrolled under one stroke says nothing to the next", async () => {
		const { p } = await lineThrough("Pen/paper-next.md", (at) => at.grow(60, false));
		layer(p);
		p.down(200, GLASS);
		p.move(210, GLASS);
		p.scroll(20, false);
		for (let i = 2; i <= 4; i++) p.move(200 + i * 10, GLASS);
		p.up(240, GLASS);
		const ys = p.strokes().at(-1)!.points.map((q) => Math.round(q.y));
		expect(ys.at(-1)! - ys[0]!).toBe(20);
	});

	it.each([[FAR, 48000, 0], [-FAR, 48000, 0], [FAR, SCROLL + FAR + 600, 30]])("the ink layer, short of the size it wants, goes along %d px at the size it has, inside the page's %d px", (px, height, narrower) => {
		const p = pane(`Pen/paper-short ${px} ${height}.md`), full = layer(p), at = p.scrollDOM;
		at.scrollHeight = height;
		const band = { ...full, width: full.width, height: full.height - 40 - narrower };
		Object.assign(p.o, { band, cssHeight: band.height });
		p.down(60, GLASS);
		p.scroll(px);
		const now = p.o.band!;
		expect([now.width, now.height], "the layer's size").toEqual([band.width, band.height]);
		expect(now.top, "over all the pane shows").toBeLessThanOrEqual(at.scrollTop);
		expect(now.top + now.height).toBeGreaterThanOrEqual(at.scrollTop + at.clientHeight);
		expect(now.top + now.height, "not past the page's scroll").toBeLessThanOrEqual(height);
		expect(p.o.bandSyncDeferred, "the other size is owed").toBe(true);
		p.up(60, GLASS);
	});
});

function heldAtTheFoot(p: Pane) {
	const on = { grown: 0, went: (): number => on.grown + p.o.viewportPan.y }, at = p.scrollDOM;
	let scroll = SCROLL;
	Object.defineProperty(at, "scrollTop", { configurable: true, get: () => scroll, set: (to: number) => { scroll = Math.min(to, SCROLL); } });
	const top = (): number => GLASS - 40 + SCROLL + on.went() - at.scrollTop;
	const el = { isConnected: true, classList: { contains: () => false }, getBoundingClientRect: () => ({ left: 40, right: 640, width: 600, top: top(), height: ROW, bottom: top() + ROW }) } as unknown as Element;
	Object.assign(p.o.view, { posAtDOM: () => 0, elementAtHeight: () => null });
	Object.assign(p.o, { setViewportScroll(_: number, to: number) { at.scrollTop = to; }, writeViewportPan() {}, startOverscrollBounce: () => false });
	return Object.assign(on, {
		hold(pos = 0) { holdRow(p.o, { pos, foot: false, el }, 3000); expect(rowHeld(p.o), "precondition: the row is held").toBe(true); },
		async grow(px: number, by: Partial<ViewUpdate> = {}) {
			on.grown += px;
			heightsChanged(p.o, { geometryChanged: true, transactions: [], ...by } as unknown as ViewUpdate);
			await Promise.resolve();
			expect([on.went(), p.o.viewportPan.y, at.scrollTop], "the row is back at its place, by the pan alone").toEqual([0, -on.grown, SCROLL]);
		},
	});
}

describe("the row under the pen is held, and the page cannot scroll", () => {
	it("a height above gets higher under a line in a handwriting block: the line is in one piece", async () => {
		const p = pane("Pen/held-block.md"), on = heldAtTheFoot(p);
		layer(p, 50);
		blockUnderPen(p, undefined, on.went);
		on.hold();
		p.down(60, GLASS);
		expect(p.o.blockContact instanceof BlockPenContact, "precondition: the pen writes in the block").toBe(true);
		for (let i = 1; i <= 3; i++) p.move(60 + i * 10, GLASS);
		await on.grow(60);
		for (let i = 4; i <= 6; i++) p.move(60 + i * 10, GLASS);
		p.up(120, GLASS);
		const made = liveBlockPage(BLOCK)?.strokes ?? [];
		expect(made.length, "precondition: one stroke, saved in the block").toBe(1);
		expect([made[0]!.points[0]!, made[0]!.points.at(-1)!].map((q) => Math.round(q.y)), "px down the block").toEqual([30, 30]);
	});

	const LETTER = "a letter from another device over the row", ID = "the rows of the page's id, 40 px high", SCROLLED = "these rows, made up for by the editor's own scroll, and 10 px more by the pan";
	it.each([[[]], [[LETTER]], [[ID]], [[ID, LETTER]], [[LETTER, ID]], [[SCROLLED]], [[SCROLLED, LETTER]]])("a height above gets 60 px higher under a line on the note, and then come %j: the line is saved on the words it stood on, and what came counts once", async (all) => {
		const p = pane(`Pen/held-then ${all.join()}.md`), on = heldAtTheFoot(p), { o } = p, state = o.view.state as unknown as { doc: Text };
		let pos = state.doc.line(20).from;
		Object.assign(o.view, { posAtDOM: () => pos });
		Object.defineProperty(o.view, "documentTop", { configurable: true, get: () => o.viewportPan.y - p.scrollDOM.scrollTop });
		const gets = (from: number, insert: string): Partial<ViewUpdate> => {
			const was = state.doc, changes = ChangeSet.of({ from, insert }, was.length);
			state.doc = changes.apply(was);
			pos += insert.length;
			return { docChanged: true, transactions: [{}], changes, startState: { doc: was }, state } as unknown as Partial<ViewUpdate>;
		};
		layer(p, 50);
		on.hold(pos);
		p.down(60, GLASS);
		for (let i = 1; i <= 3; i++) p.move(60 + i * 10, GLASS);
		await on.grow(60);
		p.move(100, GLASS);
		for (const what of all) {
			const held = rowHeld(o);
			if (what === LETTER) {
				heightsChanged(o, { geometryChanged: true, ...gets(state.doc.line(10).to, "x") } as unknown as ViewUpdate);
				await Promise.resolve();
				expect(rowHeld(o), "precondition: the row is let go by the text over it").toBe(false);
			} else {
				o.owedNoteMove = 40;
				const rows = gets(0, "---\nhandwriting-page-id: abcdefgh\n---\n");
				if (what === SCROLLED) {
					let scroll = SCROLL, owes = true;
					Object.defineProperty(p.scrollDOM, "scrollTop", { configurable: true, get: () => scroll, set: (to: number) => { scroll = Math.min(to, SCROLL + 40); } });
					Object.assign(o.view, { elementAtHeight: () => { if (owes) scroll += 40; owes = false; return null; } });
					on.grown += 40;
					heightsChanged(o, { geometryChanged: true, ...rows } as unknown as ViewUpdate);
					await Promise.resolve();
					expect([on.went(), o.viewportPan.y, scroll], "precondition: the editor's scroll alone").toEqual([40, -60, SCROLL + 40]);
					on.grown += 10;
					heightsChanged(o, { geometryChanged: true, transactions: [] } as unknown as ViewUpdate);
					await Promise.resolve();
					expect([on.went(), o.viewportPan.y, scroll], "precondition: and the pan").toEqual([40, -70, SCROLL + 40]);
				} else if (held) await on.grow(40, rows); else heightsChanged(o, { geometryChanged: true, ...rows } as unknown as ViewUpdate);
				expect(rowHeld(o), "precondition: the rows of the id let no row go").toBe(held);
			}
		}
		p.move(120, GLASS);
		p.up(120, GLASS);
		expect(p.strokes(), "precondition: one stroke").toHaveLength(1);
		const { points } = p.strokes()[0]!, down = GLASS + SCROLL + 60 + (all.includes(ID) ? 40 : all.includes(SCROLLED) ? 50 : 0);
		expect([points[0]!, points.at(-1)!].map((q) => Math.round(q.y)), "px down the note, where the row is now").toEqual([down, down]);
	});

	it.each<["nib" | "lasso", boolean]>([["nib", true], ["lasso", false]])("the pen lands on a block's size lock button and goes on from it, the %s: held as it starts: %s", (tip, still) => {
		const p = pane(`Pen/held-lock ${tip}.md`), on = heldAtTheFoot(p);
		layer(p, 50);
		blockUnderPen(p, { rect: () => ({ left: 50, top: GLASS - 10, right: 70, bottom: GLASS + 10 }), press: () => {} });
		setTipMode(tip);
		on.hold();
		p.down(60, GLASS);
		expect([p.o.blockContact instanceof BlockLockPress, rowHeld(p.o)], "precondition: the button has the pen, and the row is held").toEqual([true, true]);
		for (let i = 1; i <= 6; i++) p.move(60 + i * 10, GLASS);
		expect(p.o.blockContact instanceof BlockLockPress, "precondition: it was no press").toBe(false);
		expect(rowHeld(p.o)).toBe(still);
		p.up(120, GLASS);
	});
});

describe("a zoomed page scrolls under a pen that writes on the note, near an edge of the page", () => {
	type Step = number | { grown: number };
	async function contact(p: Pane, edges: { top?: number; foot?: number }, px: Step | Step[], ys: number[]): Promise<void> {
		p.down(60, GLASS);
		expect(p.o.builder, "precondition: the pen writes on the note").toBeTruthy();
		expect(p.o.pageContact, "precondition: nothing is left of a page an earlier contact kept").toBeUndefined();
		const reading = (y: number) => y + p.scrollDOM.scrollTop - p.o.band!.top;
		p.o.pageContact = { left: 0, top: reading(edges.top ?? -SCROLL), right: 800, bottom: reading(edges.foot ?? 5000), ended: false };
		for (let i = 1; i <= 3; i++) p.move(60 + i * 10, GLASS);
		for (const step of [px].flat()) if (typeof step === "number") p.scroll(step); else await p.grow(step.grown);
		for (const [i, y] of ys.entries()) p.move(100 + i * 10, y);
	}
	const lift = (p: Pane, ys: number[]): void => p.up(90 + ys.length * 10, ys.at(-1)!);
	async function stroke(path: string, edges: { top?: number; foot?: number }, px: Step | Step[], ys: number[]): Promise<InkStroke> {
		const p = pane(path);
		layer(p);
		await contact(p, edges, px, ys);
		lift(p, ys);
		expect(p.strokes(), "precondition: the lift saved one stroke").toHaveLength(1);
		return p.strokes()[0]!;
	}

	it("away from the top edge: the line goes on over the place the edge had at the landing", async () => {
		const s = await stroke("Pen/edge-away.md", { top: 50 }, FAR, [300, 160, 80, 40, 20]), end = s.points.at(-1)!;
		expect(end.x, "THE REST OF THE LINE IS GONE").toBeCloseTo(140, 0);
		expect(end.y, "px on the page").toBeCloseTo(20 + SCROLL + FAR, 0);
	});

	it("away from the page's foot: the line goes on below the place the foot had at the landing", async () => {
		const s = await stroke("Pen/foot-away.md", { foot: GLASS + 60 }, -FAR, [GLASS + 40, GLASS + 80, GLASS + 110, GLASS + 125]), end = s.points.at(-1)!;
		expect(end.x, "THE REST OF THE LINE IS GONE").toBeCloseTo(130, 0);
		expect(end.y, "px on the page").toBeCloseTo(GLASS + 125 + SCROLL - FAR, 0);
	});

	function thereAndBack(path: string, edge: "top" | "left"): { x: number; y: number } {
		const p = pane(path), way = edge === "top" ? "scrollTop" : "scrollLeft";
		Object.assign(p.scrollDOM, { scrollTop: 0, scrollWidth: 3000 });
		const at = layer(p);
		p.down(400, GLASS);
		expect(p.o.builder, "precondition: the pen writes on the note").toBeTruthy();
		p.o.pageContact = { left: (edge === "left" ? 50 : 0) - at.left, top: (edge === "top" ? 50 : 0) - at.top, right: 9000, bottom: 9000, ended: false };
		p.move(400, GLASS - 10);
		p.scroll(190, true, way);
		p.scroll(-150, false, way);
		const to = [300, 150, 40, 30, 20].map((v, i) => (edge === "top" ? [410 + i * 10, v] : [v, GLASS + i * 10]) as [number, number]);
		for (const [x, y] of to) p.move(x, y);
		p.up(...to.at(-1)!);
		expect(p.strokes(), "precondition: the lift saved one stroke").toHaveLength(1);
		return p.strokes()[0]!.points.at(-1)!;
	}

	it("away from the top edge and part of the way back: the line goes on into the gap the page had there", () => {
		expect(thereAndBack("Pen/back-top.md", "top").x, "THE REST OF THE LINE IS GONE").toBeCloseTo(450, 0);
	});

	it("away from the left edge and part of the way back: the line goes on into the gap the page had there", () => {
		expect(thereAndBack("Pen/back-left.md", "left").y, "THE REST OF THE LINE IS GONE").toBeCloseTo(GLASS + 40, 0);
	});

	const FOOT = { foot: GLASS + 60 };
	const OVER = [GLASS + 40, GLASS + 55, GLASS + 80, GLASS + 110];
	function endsAtThatFoot(s: InkStroke): void {
		const end = s.points.at(-1)!.x;
		expect(end, "INK UNDER THE PAGE").toBeLessThan(115);
		expect(end, "THE LINE ENDED EARLY").toBeGreaterThan(105);
	}
	const WAYS: [string, number[]][] = [
		["300 px up and back", [-300, 300]], ["300 px down and back", [300, -300]], ["300 px up and back, three times", [-300, 300, -300, 300, -300, 300]],
		["300 px up and 690 px down", [-300, 690]],
	];
	for (const [name, way] of WAYS) it(`${name} near the page's foot: the line ends where the foot was at the landing`, async () => {
		endsAtThatFoot(await stroke(`Pen/foot ${name}.md`, FOOT, way, OVER));
	});

	it("up, back and up again near the page's foot: the line goes on below that place", async () => {
		expect((await stroke("Pen/foot-up-again.md", FOOT, [-300, 300, -FAR], OVER)).points.at(-1)!.x, "THE REST OF THE LINE IS GONE").toBeCloseTo(130, 0);
	});

	it("the next stroke goes by the place of its own landing", async () => {
		const p = pane("Pen/foot-second.md");
		layer(p);
		await contact(p, FOOT, -300, [GLASS + 20]);
		lift(p, [GLASS + 20]);
		await contact(p, FOOT, 300, OVER);
		lift(p, OVER);
		expect(p.strokes(), "precondition: two lifts saved two strokes").toHaveLength(2);
		endsAtThatFoot(p.strokes()[1]!);
	});

	it("a stroke that is dropped leaves nothing of its landing to the next one", async () => {
		const p = pane("Pen/foot-dropped.md");
		layer(p);
		await contact(p, FOOT, -300, [GLASS + 20]);
		p.o.resetGestureState();
		expect(p.strokes(), "precondition: nothing of it is saved").toHaveLength(0);
		await contact(p, FOOT, 300, OVER);
		lift(p, OVER);
		expect(p.strokes(), "precondition: the lift saved one stroke").toHaveLength(1);
		endsAtThatFoot(p.strokes()[0]!);
	});

	it("over the page's foot, a height above grown by as much: the line goes on", async () => {
		const s = await stroke("Pen/foot-grown.md", FOOT, { grown: FAR }, [GLASS + 10, GLASS + 20, GLASS + 30]);
		expect(s.points.at(-1)!.x, "THE REST OF THE LINE IS GONE").toBeCloseTo(120, 0);
	});

	it("over the page's foot, a height above lower by as much: the line on the page is whole, and ends at the foot", async () => {
		const s = await stroke("Pen/foot-lower.md", FOOT, { grown: -FAR }, [GLASS + 10, GLASS + 40, GLASS + 55]);
		expect(s.points.at(-1)!.x, "THE REST OF THE LINE IS GONE").toBeCloseTo(120, 0);
		endsAtThatFoot(await stroke("Pen/foot-lower-over.md", FOOT, { grown: -FAR }, OVER));
	});

	it("over the page's foot, a height above grown by 300 px and then 240 px up: the line goes on below the place the foot had", async () => {
		const s = await stroke("Pen/foot-grown-up.md", FOOT, [{ grown: 300 }, -FAR], OVER);
		expect(s.points.at(-1)!.x, "THE REST OF THE LINE IS GONE").toBeCloseTo(130, 0);
	});

	it("towards the top edge, a height above grown before: no ink is saved over the page's top", async () => {
		const s = await stroke("Pen/edge-near-grown.md", { top: -FAR }, [{ grown: FAR }, -2 * FAR], [450, 400, 300, 160, 80, 20]), edge = SCROLL - FAR;
		expect(Math.min(...s.points.map((q) => q.y)), "INK PAST THE PAGE'S EDGE").toBeGreaterThanOrEqual(edge);
	});

	it("towards the top edge: the line ends where the pen leaves the page", async () => {
		const s = await stroke("Pen/edge-near.md", { top: -FAR }, -FAR, [300, 160, 80, 40, 20, -10, -30]), edge = SCROLL - FAR;
		expect(Math.min(...s.points.map((q) => q.y)), "INK PAST THE PAGE'S EDGE").toBeGreaterThanOrEqual(edge);
		expect(s.points.at(-1)!.y, "the line ended before the edge").toBeCloseTo(edge + 20, 0);
	});
});

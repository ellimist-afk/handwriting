import { describe, expect, it } from "vitest";
import { InkOverlayPlugin } from "./InkOverlay";

type Piece = [cls: string, pos: number];
async function ended(pieces: Piece[], chosen: { from: number; to: number }, o: { takes?: Piece[]; request?: object | null; retiring?: boolean; pen?: object } = {}) {
	const els = (of: Piece[]) => { const all = of.map(([cls, pos]) => ({ pos, classList: { contains: (c: string) => c === cls } })) as any[]; all.forEach((e, i) => { e.nextElementSibling = all[i + 1] ?? null; }); return all; };
	const asked: unknown[] = [], frames: (() => void)[] = [];
	let drawn = els(pieces);
	const overlay = Object.create(InkOverlayPlugin.prototype) as InkOverlayPlugin;
	Object.defineProperty(overlay, "winRef", { value: { requestAnimationFrame: (f: () => void) => frames.push(f) } });
	Object.assign(overlay, {
		retiring: o.retiring ?? false, panAnchorHold: { outcome: "converged", request: o.request === undefined ? {} : o.request },
		view: { scrollDOM: { scrollTop: 0 }, contentDOM: { get firstElementChild() { return drawn[0] ?? null; } }, viewport: chosen, state: { doc: { length: 1000 } }, posAtDOM: (e: any) => e.pos, dispatch: (t: unknown) => { asked.push(t); if (o.takes) drawn = els(o.takes); } },
	}, o.pen);
	overlay.retirePanSettle("test");
	const atOnce = asked.length;
	await Promise.resolve();
	const afterLoop = asked.length;
	let turns = 0;
	while (frames.length > 0 && turns < 50) { turns++; frames.shift()!(); await Promise.resolve(); }
	return { atOnce, afterLoop, inAll: asked.length, turns, asked, overlay };
}
const CHOSEN = { from: 400, to: 599 };
const DRAWN: Piece[] = [["cm-gap", 0], ["cm-line", 400], ["cm-line", 500], ["cm-gap", 600]];
const BEHIND: Piece[] = [["cm-gap", 0], ["cm-line", 100], ["cm-line", 200], ["cm-gap", 300]];

describe("lines the editor chose and has not drawn when a settle ends", () => {
	it("are asked for once the editor's measure is over, by an empty transaction, and not again when that drew them", async () => {
		const r = await ended(BEHIND, CHOSEN, { takes: DRAWN });
		expect(r).toMatchObject({ atOnce: 0, afterLoop: 1, inAll: 1, turns: 1 });
		expect(r.asked).toEqual([{}]);
	});
	it("that stay undrawn are asked for twice in all, and no frame is asked for after that", async () => {
		expect(await ended(BEHIND, CHOSEN)).toMatchObject({ atOnce: 0, afterLoop: 1, inAll: 2, turns: 1 });
	});
	it.each<[string, Piece[]]>([
		["just below what is drawn", [["cm-gap", 0], ["cm-line", 400], ["cm-gap", 500]]],
		["just above it", [["cm-gap", 0], ["cm-line", 500], ["cm-gap", 600]]],
		["all of them", [["cm-gap", 0]]],
	])("are seen where they are %s", async (_, pieces) => expect((await ended(pieces, CHOSEN, { takes: DRAWN })).inAll).toBe(1));
});

describe("under a pen nothing is asked, and once when the contact is over", () => {
	const PEN: [string, () => { frame: { locked: boolean }; router: { isStroking: boolean } }][] = [
		["the stroke's frame is frozen", () => ({ frame: { locked: true }, router: { isStroking: false } })],
		["the router holds the contact", () => ({ frame: { locked: false }, router: { isStroking: true } })],
	];
	it.each(PEN)("%s", async (_, down) => {
		const pen = down(), r = await ended(BEHIND, CHOSEN, { takes: DRAWN, pen });
		expect(r, "two looks, and no more frames asked for while it is down").toMatchObject({ inAll: 0, turns: 1 });
		pen.frame.locked = pen.router.isStroking = false;
		r.overlay.drawOwedLines();
		expect(r.asked.length, "not inside what ended the contact").toBe(0);
		await Promise.resolve();
		expect(r.asked).toEqual([{}]);
		r.overlay.drawOwedLines();
		await Promise.resolve();
		expect(r.asked.length, "the next lift owes nothing").toBe(1);
	});
	it("a contact that ends without a lift", async () => {
		const pen = PEN[0]![1](), r = await ended(BEHIND, CHOSEN, { takes: DRAWN, pen }), none = () => {};
		pen.frame.locked = false;
		Object.assign(r.overlay, { replayDeferredResize: none, scheduleCanvasOffLand: none, canvasOffResetPending: false, canvasMode: false, pinchGive: null, wet: { clear: none }, highlightWet: { clear: none }, highlightWetCanvas: { setCssStyles: none }, tail: { clearAll: none, prepareLive: none } });
		r.overlay.contactEndedWithoutLift(false);
		await Promise.resolve();
		expect(r.asked).toEqual([{}]);
	});
	it("a lift with nothing owed", async () => {
		const r = await ended(DRAWN, CHOSEN);
		r.overlay.drawOwedLines();
		await Promise.resolve();
		expect(r.asked).toEqual([]);
	});
});

describe("nothing is asked", () => {
	it.each<[string, Piece[], { from: number; to: number }, object]>([
		["where every chosen line is drawn", DRAWN, CHOSEN, {}],
		["where the whole note is drawn", [["cm-line", 0], ["cm-line", 500]], { from: 0, to: 1000 }, {}],
		["after a settle that never reached the editor", BEHIND, CHOSEN, { request: null }],
		["once the overlay is gone", BEHIND, CHOSEN, { retiring: true }],
		["in an editor that marks no room for what it has not drawn", BEHIND.map(([c, p]) => [c === "cm-gap" ? "room" : c, p]), CHOSEN, {}],
	])("%s", async (_, pieces, chosen, o) => expect((await ended(pieces, chosen, o)).inAll).toBe(0));
});

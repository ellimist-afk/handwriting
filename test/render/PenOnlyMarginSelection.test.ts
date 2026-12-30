import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { INK, PIC, closeBrowser, line, onNote, openBrowser, type Hand, type Holds, type Mount, type Note, type Pt, type Seen } from "./leftOfTextRig";

beforeAll(openBrowser, 120_000);
afterAll(closeBrowser);

const note = (penOnly: boolean): Mount => ({ canvas: false, zoomOn: true, paneW: 1000, penOnly });
type On = "the box" | "a corner" | "the turn knob" | "the Attach button" | "nothing picked";
const PLACES: On[] = ["the box", "a corner", "the turn knob", "the Attach button", "nothing picked"];

interface Did { moved: boolean; sized: boolean; turned: boolean; ties: number; scrolled: number; inked: number; left: boolean }

async function contact(n: Note, first: Seen, hand: Hand, on: On, tool: "pen" | "lasso", x = first.zero - 125): Promise<Did> {
	await n.call("putPicture", PIC, "#ff0000", { x, y: 260 }, 100, 60);
	await n.call("putInk", INK, "#ff00ff", { x: x + 5, y: 440 }, { x: x + 95, y: 460 });
	await n.call("tool", tool);
	const ink = on === "the turn knob";
	if (on !== "nothing picked") await n.call("pick", ink ? [INK] : [], ink ? [] : [PIC]);
	await n.call("settle", 6);
	const h = await n.call<Holds | null>("holds"), was = await n.seen(), at = { x: x + 50, y: 290 };
	let path: Pt[];
	if (!h) path = line(at, { x: at.x + 10, y: at.y - 120 }, 10);
	else if (on === "the box") path = line(h.middle, { x: h.middle.x + 10, y: h.middle.y - 120 }, 10);
	else if (on === "a corner") path = line(h.foot, { x: h.foot.x + 40, y: h.foot.y - 24 }, 8);
	else if (on === "the turn knob") path = line(h.knob, { x: h.middle.x + 60, y: h.middle.y - 20 }, 8);
	else path = [h.attach!, h.attach!];
	await n.drag(hand, path);
	await n.call("still");
	const s = await n.seen(), a = was.images[PIC]!, b = s.images[PIC]!, c = was.strokes[INK]!, d = s.strokes[INK]!;
	return { moved: Math.hypot(a.x - b.x, a.y - b.y) > 5 && Math.abs(a.width - b.width) < 0.1, sized: Math.abs(a.width - b.width) > 5, turned: Math.abs(c.height - d.height) > 5,
		ties: s.ties - was.ties, scrolled: Math.round(s.scroll.top - was.scroll.top), inked: Object.keys(s.strokes).length - Object.keys(was.strokes).length, left: b.x < 0 };
}

const STILL: Did = { moved: false, sized: false, turned: false, ties: 0, scrolled: 0, inked: 0, left: true };
const WORKED: Record<Exclude<On, "nothing picked">, Partial<Did>> = {
	"the box": { moved: true }, "a corner": { sized: true }, "the turn knob": { turned: true }, "the Attach button": { ties: 1 },
};

describe.each([["the nib", "pen"], ["the lasso", "lasso"]] as const)("in the margin of an ordinary note, %s in the hand", (_lit, tool) => {
	for (const penOnly of [true, false]) {
		it.each(PLACES)(`a pen on %s, Pen only ${penOnly ? "on" : "off"}`, async (on) => {
			await onNote(note(penOnly), async (n, first) => {
				const did = await contact(n, first, "pen", on, tool);
				if (on !== "nothing picked") expect(did, "it works what is picked, and nothing else").toEqual({ ...STILL, ...WORKED[on] });
				else if (penOnly && tool === "pen") {
					expect(did.scrolled, "it scrolls the note").toBeGreaterThan(80);
					expect({ ...did, scrolled: 0 }, "and does nothing else").toEqual(STILL);
				} else expect(did, "the nib writes, the lasso draws a loop, as anywhere").toEqual({ ...STILL, inked: tool === "pen" ? 1 : 0 });
			});
		});

		it.each(PLACES)(`a finger on %s, Pen only ${penOnly ? "on" : "off"}`, async (on) => {
			await onNote(note(penOnly), async (n, first) => {
				const did = await contact(n, first, "finger", on, tool);
				if (on !== "nothing picked" && !penOnly) return expect(did, "it works what is picked, and nothing else").toEqual({ ...STILL, ...WORKED[on] });
				if (on === "the box" || on === "nothing picked") expect(did.scrolled, "it scrolls the note").toBeGreaterThan(80);
				expect({ ...did, scrolled: 0 }, "and changes nothing in the note").toEqual(STILL);
			});
		});
	}
});

describe("on Infinite canvas with Pen only on", () => {
	const strip: Mount = { canvas: true, zoomOn: true, paneW: 1000, penOnly: true };
	it.each(["the box", "nothing picked"] as const)("a pen on the edge strip, on %s", async (on) => {
		await onNote(strip, async (n, first) => {
			const did = await contact(n, first, "pen", on, "pen", first.pane - 30);
			if (on === "the box") return expect(did, "it moves what is picked").toEqual({ ...STILL, moved: true });
			expect(did.scrolled, "it scrolls the note, as today").toBeGreaterThan(80);
			expect({ ...did, scrolled: 0 }).toEqual(STILL);
		});
	});
});

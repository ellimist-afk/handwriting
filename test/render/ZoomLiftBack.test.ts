import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Frame } from "./zoomLiftBackPage";
import { about, drag, looks, now, saved, start, stop, wheel, wheelDown, wheelToAttached, write, zoomedOut, type Editor, type Hand, type Scene, type Told } from "./zoomLiftBackRig";

beforeAll(start, 60_000);
afterAll(stop);

const SCENES: [string, Scene][] = [
	["both fingers up at once", { letter: 8, from: 0.34 }],
	["9 px off the line's middle, the lower finger up 40 ms later", { letter: 8, from: 0.34, off: 9, gap: 40 }],
];
const EDITORS: [string, Editor][] = [["the npm editor", "npm"], ["Obsidian's editor", "Obsidian"]];

async function empty(scene: Scene, editor: Editor, back: (hand: Hand) => Promise<Frame[]>): Promise<{ top: number; foot: number }> {
	return zoomedOut(scene, editor, async hand => {
		const rest = await now(hand);
		expect(rest.across, "premise: the zoom left no px of the text in the pane").toBe(0);
		const frames = (await back(hand)).filter(f => f.across >= 1), held = frames.filter(f => f.held);
		expect(held.length, "premise: the text came back while the editor's measures were held").toBeGreaterThan(9);
		const most = { top: Math.max(...frames.map(f => f.top)), foot: Math.max(...frames.map(f => f.foot)) };
		console.info(`BACK ${JSON.stringify({ ...scene, editor })} | at rest top ${rest.top} foot ${rest.foot}, scroll ${rest.scroll.toFixed(1)}, zoom ${rest.k.toFixed(4)} | with text ${frames.length} frames, ${held.length} held, for ${Math.round(frames.at(-1)!.t - frames[0]!.t)} ms: top ${most.top} foot ${most.foot}`);
		return most;
	});
}

describe.each(EDITORS)("no row is missing beside the text that comes back, with %s", (_, editor) => {
	it.each(SCENES)("two fingers drag it in after a zoom from 34 to 100 percent, %s", async (_, scene) => {
		expect(await empty(scene, editor, hand => drag(hand, 500))).toEqual({ top: 0, foot: 0 });
	}, 60_000);
	it.each(SCENES)("ctrl and the wheel zoom out until it is in after a zoom from 34 to 100 percent, %s", async (_, scene) => {
		expect(await empty(scene, editor, hand => wheel(hand, 0.8, 1100))).toEqual({ top: 0, foot: 0 });
	}, 60_000);
});

const TWO: Scene = SCENES[1]![1];
const px = (n: number | null) => (n === null ? "none" : n.toFixed(1)), far = (a: number | null, b: number | null) => (a === null || b === null ? Infinity : Math.abs(a - b));
function tell(name: string, t: Told, rest: Frame, ms: number[]) {
	const text = t.frames.filter(f => f.across >= 1), most = { top: Math.max(0, ...text.map(f => f.top)), foot: Math.max(0, ...text.map(f => f.foot)) };
	console.info(`QUICK ${name} | words with the fingers down ${px(t.held.words)}, at the lift ${px(t.lift.words)}, 1 s later ${px(t.end.words)} | painted ink before ${px(t.before.ink)}, first frame ${px(t.first.ink)}, fingers down ${px(t.held.ink)}, at the lift ${px(t.lift.ink)}, 1 s later ${px(t.end.ink)} | zoom ${t.before.k.toFixed(3)} to ${t.end.k.toFixed(3)} | missing at rest ${rest.top}/${rest.foot}, with text ${text.length} frames, top ${most.top} foot ${most.foot} | looks ${ms.map(m => m.toFixed(1)).join(" ") || "none"} ms`);
	return { text: text.length, most };
}

describe.each(EDITORS)("the page stays under two fingers that zoom out to 50 percent until the text is in, with %s", (_, editor) => {
	it.each<[string, Scene, number]>([["at once", TWO, 0], ["3,000 px further down by the wheel", TWO, 3000], ["after a pen ended the landing", { ...TWO, gap: 0, by: "a pen" }, 0], ["further down by the wheel, ink attached to its words by the fingers", { ...TWO, attach: 0.58 }, 0]])("%s", async (name, scene, by) => zoomedOut(scene, editor, async hand => {
		if (by) await wheelDown(hand, by);
		if (scene.attach === undefined) await write(hand, 420, 400);
		else console.info(`QUICK ${editor} | the wheel went ${(await wheelToAttached(hand, 400)).toFixed(0)} px to the attached ink`);
		const rest = await now(hand), was = await saved(hand);
		expect(rest.across, "premise: the zoom left no px of the text in the pane").toBe(0);
		const t = await about(hand, 500, 400, scene.attach !== undefined, 200), is = tell(`${editor} | ${name}`, t, rest, await looks(hand));
		expect(is.text, "premise: the text came back").toBeGreaterThan(9);
		expect(t.held.ink, "premise: the ink is by the fingers").not.toBeNull();
		for (const [when, at] of [["at the lift", t.lift], ["a second later", t.end]] as const) for (const what of ["words", "ink"] as const) expect.soft(far(at[what], t.held[what]), `px the ${what} went ${when}`).toBeLessThanOrEqual(2);
		if (scene.by !== "a pen") expect.soft(is.most, "px of the pane without a row").toEqual({ top: 0, foot: 0 });
		if (scene.attach !== undefined) {
			const from = (y: number | null, k: number) => (y === null ? null : 400 + (y - 400) * t.before.k / k), off = (at: Told["end"]) => (at.ink! - at.words!) / at.k - hand.gap;
			console.info(`QUICK ${editor} | the attached ink off its words, note px: before the touch ${t.before.ink === null ? "not in the pane" : off(t.before).toFixed(1)}, fingers down ${off(t.held).toFixed(1)}, at the lift ${off(t.lift).toFixed(1)}, 1 s later ${off(t.end).toFixed(1)} | the touch moved its words by ${(from(t.held.words, t.held.k)! - t.before.words!).toFixed(1)}, the ink by ${t.before.ink === null ? "more than the pane shows" : (from(t.held.ink, t.held.k)! - t.before.ink).toFixed(1)} px`);
			expect.soft(far(from(t.held.words, t.held.k), t.before.words), "px its words went at the touch").toBeLessThanOrEqual(1);
			for (const [when, at] of [["at the lift", t.lift], ["a second later", t.end]] as const) expect.soft(Math.abs(off(at)), `note px the ink is off its words ${when}`).toBeLessThanOrEqual(2 / at.k);
		}
		expect.soft(await saved(hand), "the saved ink").toBe(was);
	}), 60_000);

	it.each([["at once", 0], ["3,000 px further down by the wheel", 3000]])("the ink by them stands still at their first touch, %s", async (name, by) => zoomedOut(TWO, editor, async hand => {
		if (by) await wheelDown(hand, by);
		await write(hand, 420, 400);
		const rest = await now(hand), t = await about(hand, 500, 400, false, 440, 400);
		tell(`${editor} | first touch, ${name}`, t, rest, await looks(hand));
		expect(t.before.ink, "premise: the ink is by the fingers").not.toBeNull();
		for (const [when, at] of [["in the first frame", t.first], ["with the fingers still", t.held], ["at the lift", t.lift]] as const) expect.soft(far(at.ink, t.before.ink), `px the ink went ${when}`).toBeLessThanOrEqual(1);
	}), 60_000);
});

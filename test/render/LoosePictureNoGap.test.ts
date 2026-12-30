import { afterAll, beforeAll, expect, it } from "vitest";
import { pinch, start, stop, zoomedOut, type Editor, type Scene } from "./zoomLiftBackRig";

beforeAll(start, 60_000);
afterAll(stop);

const SCENES: [strip: number, Scene][] = [
	[180, { letter: 16, from: 0.34, share: 0.3, off: 9, gap: 40 }], [202, { letter: 16, from: 0.34, share: 0.5 }], [205, { letter: 8, from: 0.34, share: 0.4, off: 9, gap: 40 }],
	[161, { letter: 8, from: 0.6, share: 0.3 }], [138, { letter: 8, from: 0.6, share: 0.4 }],
];
const EDITORS: Editor[] = ["npm", "Obsidian"];
it.each(EDITORS.flatMap((editor) => SCENES.map(([strip, scene]): [Editor, number, Scene] => [editor, strip, scene])))("%s, once %i px empty: a zoom to 100 percent, then two fingers to half: %j", async (editor, _, scene) => {
	await zoomedOut({ ...scene, picture: true }, editor, async (hand) => {
		const frames = (await pinch(hand, 0.5)).filter((f) => f.across >= 1), most = { top: Math.max(...frames.map((f) => f.top)), foot: Math.max(...frames.map((f) => f.foot)) };
		console.info(`GAP ${editor} ${JSON.stringify(scene)} | with text ${frames.length} frames, ${frames.filter((f) => f.held).length} held: top ${most.top}, foot ${most.foot} px`);
		expect(frames.filter((f) => f.held).length, "premise: text was in the pane while the editor's measures were held").toBeGreaterThan(9);
		expect(most, "px of the pane that are empty").toEqual({ top: 0, foot: 0 });
	});
}, 90_000);

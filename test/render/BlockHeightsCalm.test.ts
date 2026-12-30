import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BLOCKS, closeBrowser, LAST, makeNote, open, startBrowser, widened, type Call, type Files, type Made } from "./blockHeightsFarRig";
import type { Look, Mount } from "./blockHeightsFarPage";

let five: Made, wide: Files;

beforeAll(async () => {
	await startBrowser();
	five = await makeNote(BLOCKS);
	wide = widened(five.files);
}, 300_000);
afterAll(closeBrowser);

const shown = (frames: readonly string[]): string[] => frames.map((f) => f.slice(f.indexOf(" ") + 1));
const drawnAt = (l: Look, n: number): number => l.lines.find((x) => x.n === n)?.top ?? Number.NaN;

describe.concurrent("the screen far under a note's handwriting blocks", () => {
	it.each([
		[150, "together", 0],
		[LAST, "together", 0],
		[150, "one by one", 500],
		[LAST, "one by one", 500],
	] as const)("a link to line %i: no word on the screen moves when the blocks are read %s, nor when they get lower in a narrower pane", async (line, _how, apart) => {
		await open({ files: wide, jump: line, late: 40, latePages: 400, apart }, async (call, first) => {
			expect((await call("wait", 800 + 5 * apart)).blocks, "premise: the blocks are in").toHaveLength(5);
			const landed = shown(await call("frames")).filter((f) => /^L\d/.test(f));
			expect(new Set(landed), "the frames of the opening").toEqual(new Set([landed[0]]));
			expect(first.lines.some((l) => l.n === line), "premise: the link's line is drawn").toBe(true);
			await call("width", 620);
			expect(new Set(shown(await call("frames")).filter((f) => /^L\d/.test(f))), "the frames after the pane got narrower").toEqual(new Set([landed[0]]));
		});
	}, 120_000);

	it("the scroll kept in the middle shows the line it was left at, start by start, the blocks read late", async () => {
		const camera: Mount["camera"] = { zoom: 1, left: 0, top: 4000 };
		const left = await open({ files: five.files, camera }, async (call) => (await call("wait", 500)).first);
		let kept = camera;
		for (let i = 0; i < 3; i++) {
			await open({ files: five.files, camera: kept, late: 40, latePages: 300 }, async (call) => {
				expect((await call("wait", 1500)).first, `the first line on the screen, start ${i + 1}`).toBe(left);
				kept = (await call("camera"))!;
			});
		}
	}, 120_000);

	it.each([
		["read at once", {}],
		["read late", { late: 40, latePages: 300 }],
		["in a tab shown later", { late: 40, hidden: true }],
		["read late at 200 percent", { late: 40, latePages: 300, camera: { zoom: 2, left: 30, top: 6191 } }],
	] as [string, Partial<Mount>][])("the scroll kept at the very end shows the end of the text, never an empty screen: %s", async (_name, how) => {
		await open({ files: five.files, camera: five.kept, ...how }, async (call) => {
			if (how.hidden) await call("show");
			const end = await call("wait", 1000), top = drawnAt(end, LAST) - drawnAt(end, end.first);
			expect(end.first, "a line is on the screen").toBeGreaterThan(0);
			expect(top, "px from the first line on the screen to the last of the text").toBeLessThan(700);
			expect((await call("frames")).at(-1)).toMatch(/ L\d/);
		});
	}, 120_000);

	const middle: Mount["camera"] = { zoom: 1, left: 0, top: 4000 };
	const words = async (call: Call): Promise<string> => shown(await call("frames")).at(-1)!;
	const since = async (call: Call, was: number): Promise<string[]> => [...new Set(shown((await call("frames")).slice(was)))];

	it("at the kept scroll no word moves when the file of a block that was missing comes in", async () => {
		const late = Object.keys(five.files).find((path) => /\.block\d+\.json$/.test(path))!, files = { ...five.files };
		delete files[late];
		await open({ files, camera: middle, late: 40 }, async (call) => {
			expect((await call("wait", 600)).blocks, "premise: one block is not in").toHaveLength(4);
			const at = await words(call), was = (await call("frames")).length;
			expect((await call("arrive", late, five.files[late]!)).blocks, "premise: it came").toHaveLength(5);
			expect(await since(call, was - 1)).toEqual([at]);
		});
	}, 120_000);

	it("no word moves under a pen that is down when the file of a block that was missing comes in, nor after the lift", async () => {
		const late = Object.keys(five.files).find((path) => /\.block\d+\.json$/.test(path))!, files = { ...five.files };
		delete files[late];
		await open({ files, camera: middle, late: 40 }, async (call) => {
			expect((await call("wait", 600)).blocks, "premise: one block is not in").toHaveLength(4);
			const at = await words(call), was = (await call("frames")).length;
			const { after, moved, wet } = await call("writeAcross", 150, { ms: 800, file: [late, five.files[late]!] });
			expect([moved, wet], "px the line went before the lift, the pen still inks").toEqual([0, true]);
			expect([after.blocks.length, after.strokes.length], "premise: the block came, the stroke is on the note").toEqual([5, 2]);
			expect(await since(call, was - 1)).toEqual([at]);
		});
	}, 120_000);

	it("at the kept scroll of a note opened again in its tab no word moves when the pane gets narrower", async () => {
		await open({ files: five.files, camera: middle, late: 40 }, async (call) => {
			await call("wait", 700);
			expect((await call("again")).scroll, "premise: at the kept scroll").toBe(4000);
			await call("wait", 700);
			const at = await words(call), was = (await call("frames")).length;
			const now = await call("width", 620);
			expect(now.blocks[0]!.counted, "premise: the blocks got lower").toBeLessThan(100);
			expect(await since(call, was - 1)).toEqual([at]);
		});
	}, 120_000);

	it("at the kept scroll no word moves when a block comes after more than three seconds, a word written meanwhile", async () => {
		await open({ files: five.files, camera: middle, late: 40, latePages: 5000 }, async (call) => {
			await call("wait", 2700);
			expect((await call("writeOn", 175)).strokes, "premise: the pen writes").toHaveLength(2);
			const at = await words(call), was = (await call("frames")).length;
			expect((await call("wait", 3500)).blocks, "premise: the blocks came").toHaveLength(5);
			expect(await since(call, was - 1)).toEqual([at]);
		});
	}, 120_000);

	it.each(["the pen", "a wheel", "a finger", "a key"])("%s on a note that opens at its kept scroll: from then on no word moves when the blocks come", async (what) => {
		await open({ files: five.files, camera: middle, late: 40, latePages: 2300 }, async (call, first, page) => {
			expect(first.blocks, "premise: no block is read").toEqual([]);
			if (what === "the pen") await call("writeOn", 175);
			else await page.evaluate((kind) => {
				const el = document.querySelector(".cm-content")!, all = { bubbles: true, cancelable: true, clientX: 300, clientY: 300 };
				const touch = new Touch({ identifier: 1, target: el, clientX: 300, clientY: 300 });
				if (kind === "a wheel") el.dispatchEvent(new WheelEvent("wheel", { ...all, deltaY: 0 }));
				if (kind === "a key") el.dispatchEvent(new KeyboardEvent("keydown", { ...all, key: "Shift" }));
				if (kind === "a finger") for (const type of ["touchstart", "touchend"]) el.dispatchEvent(new TouchEvent(type, { ...all, touches: type === "touchstart" ? [touch] : [], changedTouches: [touch] }));
			}, what);
			const at = await words(call), was = (await call("frames")).length;
			expect((await call("wait", 3000)).blocks, "premise: the blocks came").toHaveLength(5);
			expect(await since(call, was - 1)).toEqual([at]);
		});
	}, 120_000);

	it("the next note opens in the tab in the frame the last block of this one comes in: it shows, and keeps, its own kept scroll", async () => {
		const text = five.files["Note.md"]!.replace(/^handwriting-page-id: .*$/m, "handwriting-page-id: 0c5f6a7e-1111-4c1e-9d7e-3a0a5b6c7d8e"), own: Mount["camera"] = { zoom: 1, left: 0, top: 1000 };
		await open({ files: { ...five.files, "Other.md": text }, camera: middle, others: { "Other.md": own }, late: 40, latePages: 2300 }, async (call, first) => {
			expect([first.blocks, first.scroll], "premise: this note is at its kept scroll, no block read").toEqual([[], 4000]);
			const next = await call("nextAsBlocksCome", "Other.md", 5);
			expect([next.blocks, next.scroll], "no block, its own scroll").toEqual([[], 1000]);
			expect((await call("wait", 1200)).scroll).toBe(1000);
			expect((await call("camera", "Other.md"))!.top, "what this device keeps for it").toBe(1000);
		});
	}, 120_000);

	it.each([1, 4, 5])("a link to another line, followed in the frame block %i comes in, wins over the kept scroll", async (block) => {
		await open({ files: five.files, camera: middle, late: 40, latePages: 2300 }, async (call, first) => {
			expect([first.blocks, first.scroll], "premise: at the kept scroll, no block read").toEqual([[], 4000]);
			await call("goAsBlocksCome", 100, block);
			const there = await call("wait", 500);
			expect(there.blocks, "premise: every block is in").toHaveLength(5);
			expect(drawnAt(there, 100) - drawnAt(there, there.first), "px from the first line on the screen to the line he went to").toBeGreaterThan(200);
			expect(drawnAt(there, 100) - drawnAt(there, there.first)).toBeLessThan(500);
		});
	}, 120_000);

	it("a link to the last line of a note left a little above its end shows that line, the blocks read late", async () => {
		const camera: Mount["camera"] = { ...five.kept!, top: five.kept!.top - 650 };
		await open({ files: five.files, camera, jump: LAST, late: 40, latePages: 300 }, async (call) => {
			const end = await call("wait", 1500);
			expect(end.blocks, "premise: the blocks are in").toHaveLength(5);
			expect(drawnAt(end, LAST) - drawnAt(end, end.first), "px from the first line on the screen to the last of the text").toBeLessThan(700);
		});
	}, 120_000);
});

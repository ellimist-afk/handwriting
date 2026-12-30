import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium, type Browser, type Page } from "playwright";
import css from "../../styles.css?raw";
import { linePoints, penMove, penPress, penRelease } from "./cdpPen";

interface Read { scrollTop: number; scrolls: number[]; tableOnScreen: boolean; keys: string | null; opened: number; closed: number; cell: string | null; strokes: number }
interface Rig {
	setup(kind: "one" | "popout" | "two"): Promise<{ overlay: boolean; scrollerTop: number }>;
	scrollOn(): Promise<Read>;
	settled(): Promise<void>;
	read(): Read;
	giveNoteTheKeys(): void;
}
declare global { interface Window { __penNearTable: Rig } }

const AWAY = 2000;
let browser: Browser;
let pageJs: string;

beforeAll(async () => {
	const out = await build({
		entryPoints: [fileURLToPath(new URL("./penNearTablePage.ts", import.meta.url))],
		bundle: true,
		write: false,
		format: "iife",
		platform: "browser",
		target: "es2022",
		alias: { obsidian: fileURLToPath(new URL("./mouseUndoObsidianStub.ts", import.meta.url)) },
	});
	pageJs = out.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
}, 120_000);
afterAll(async () => {
	await browser?.close();
});

async function typedInCell(kind: "one" | "popout" | "two", run: (page: Page, scrollerTop: number) => Promise<void>): Promise<void> {
	const context = await browser.newContext({ viewport: { width: 1300, height: 800 } });
	try {
		const page = await context.newPage();
		await page.setContent("<!doctype html><body style='margin:0'></body>");
		await page.addStyleTag({ content: css });
		await page.addScriptTag({ content: pageJs });
		const setup = await page.evaluate((k) => window.__penNearTable.setup(k), kind);
		expect(setup.overlay, "premise: the real overlay is on the note").toBe(true);
		await page.keyboard.type("x");
		await page.evaluate(() => window.__penNearTable.settled());
		const typed = await page.evaluate(() => window.__penNearTable.read());
		expect(typed, "premise: the cell is open and has the keys").toMatchObject({ keys: "cell", cell: "alphax", opened: 1, closed: 0 });
		await run(page, setup.scrollerTop);
	} finally {
		await context.close();
	}
}

async function stroke(page: Page, y: number): Promise<{ before: Read; down: Read; lift: Read }> {
	const before = await page.evaluate(() => window.__penNearTable.scrollOn());
	const cdp = await page.context().newCDPSession(page);
	const points = linePoints({ x: 200, y }, { x: 300, y: y + 20 }, 10);
	await penPress(cdp, points[0]!.x, points[0]!.y);
	const settledRead = () => page.evaluate(() => window.__penNearTable.settled().then(() => window.__penNearTable.read()));
	const down = await settledRead();
	for (const p of points.slice(1)) await penMove(cdp, p.x, p.y);
	await penRelease(cdp, 300, y + 20);
	const lift = await settledRead();
	await cdp.detach();
	return { before, down, lift };
}

async function threeStrokes(page: Page, scrollerTop: number) {
	const rows = [];
	for (const y of [200, 300, 400]) rows.push(await stroke(page, scrollerTop + y));
	console.log(`PEN NEAR TABLE ${JSON.stringify(rows)}`);
	expect(rows.map((r) => [r.before.scrollTop, r.before.tableOnScreen]), "premise: the table is off the screen before each stroke").toEqual(rows.map(() => [AWAY, false]));
	expect(rows.map((r) => r.lift.strokes), "premise: each stroke is on the note").toEqual([1, 2, 3]);
	return rows;
}

describe("the pen writes while a table cell that is off the screen has the keys", () => {
	for (const kind of ["one", "popout"] as const) {
		it(`${kind === "one" ? "a note" : "a note in a window of its own"}: three strokes, the page stays and the cell keeps the keys`, async () => {
			await typedInCell(kind, async (page, scrollerTop) => {
				const rows = await threeStrokes(page, scrollerTop);
				expect(rows.map((r) => [r.down.scrollTop, r.lift.scrollTop]), "where the page stands with the pen down, and after its lift").toEqual(rows.map(() => [AWAY, AWAY]));
				expect(rows.flatMap((r) => r.lift.scrolls), "scrolls of the page during the strokes").toEqual([]);
				expect(rows.map((r) => [r.lift.keys, r.lift.opened, r.lift.closed]), "who has the keys, how often the cell opened and closed").toEqual(rows.map(() => ["cell", 1, 0]));
				await page.keyboard.type("y");
				expect((await page.evaluate(() => window.__penNearTable.read())).cell, "typing goes on in the cell").toBe("alphaxy");
			});
		}, 60_000);
	}

	it("this page does jump: the note's editor gets the keys, the cell closes, opens again and the pane goes to it", async () => {
		await typedInCell("one", async (page) => {
			await page.evaluate(() => window.__penNearTable.scrollOn());
			const r = await page.evaluate(() => {
				window.__penNearTable.giveNoteTheKeys();
				return window.__penNearTable.settled().then(() => window.__penNearTable.read());
			});
			expect(r).toMatchObject({ keys: "cell", opened: 2, closed: 1, tableOnScreen: true });
			expect(r.scrollTop).toBeLessThan(AWAY / 2);
		});
	}, 60_000);

	it("a cell of another note has the keys: the pen brings them to the note it writes on, and that page stays", async () => {
		await typedInCell("two", async (page, scrollerTop) => {
			const rows = await threeStrokes(page, scrollerTop);
			expect(rows.map((r) => r.down.keys), "who has the keys with the pen down").toEqual(["note", "note", "note"]);
			expect(rows.map((r) => [r.down.scrollTop, r.lift.scrollTop])).toEqual(rows.map(() => [AWAY, AWAY]));
		});
	}, 60_000);
});

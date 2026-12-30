import { afterAll, beforeAll, expect, it } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import type { Browser, CDPSession, Page } from "playwright";
import { launch, stylesCss } from "./harness";
import type { TipMode } from "../../src/inline/TipMode";
import type {} from "./pdfPageBoxPage";

let browser: Browser, bundle: string;
beforeAll(async () => {
	const result = await build({
		entryPoints: [fileURLToPath(new URL("./pdfPageBoxPage.ts", import.meta.url))],
		bundle: true,
		write: false,
		format: "iife",
		platform: "browser",
		target: "es2022",
		alias: { obsidian: fileURLToPath(new URL("../obsidian-stub.ts", import.meta.url)) },
	});
	bundle = result.outputFiles[0]!.text;
	browser = await launch();
}, 180_000);
afterAll(async () => {
	await browser?.close();
});

type Pt = { x: number; y: number };
type Ink = { id: string; page: number; x: number; y: number };
const TARGET = 4;
const AT = { x: 350, y: 300 };

class Rig {
	private constructor(readonly page: Page, readonly cdp: CDPSession, readonly errors: string[]) {}
	static async open(ink: Ink[], mode: TipMode): Promise<Rig> {
		const page = await browser.newPage({ viewport: { width: 760, height: 720 }, deviceScaleFactor: 1 });
		const errors: string[] = [];
		page.on("pageerror", (e) => errors.push(String(e.message).slice(0, 200)));
		await page.setContent("<!doctype html><html><body style='margin:0'></body></html>");
		await page.addStyleTag({ content: stylesCss() });
		await page.addScriptTag({ content: bundle });
		await page.evaluate(([i, m]) => window.pdfPageBox.open(i, m), [ink, mode] as [Ink[], TipMode]);
		return new Rig(page, await page.context().newCDPSession(page), errors);
	}
	read = () => this.page.evaluate(() => window.pdfPageBox.read());
	frames = (n: number) => this.page.evaluate((k) => window.pdfPageBox.frames(k), n);
	inked = (pts: Pt[]) => this.page.evaluate((p) => window.pdfPageBox.inked(p), pts);
	async typePage(n: number): Promise<void> {
		await this.clickBox();
		await this.page.keyboard.type(String(n));
		const r = await this.read();
		expect([r.boxHasKeys, r.boxValue, r.jumps, r.scrollTop], "premise: typed, not confirmed, still on page 1").toEqual([true, String(n), 0, 0]);
	}
	async clickBox(): Promise<void> {
		const at = await this.page.evaluate(() => window.pdfPageBox.boxAt());
		await this.page.mouse.click(at.x, at.y);
		expect((await this.read()).boxHasKeys, "premise: the box has the keys").toBe(true);
	}
	private pen(type: string, p: Pt, down: boolean): Promise<unknown> {
		return this.cdp.send("Input.dispatchMouseEvent", {
			type, x: p.x, y: p.y, buttons: down ? 1 : 0, pointerType: "pen", force: down ? 0.5 : 0,
			button: type === "mouseMoved" && !down ? "none" : "left", clickCount: type === "mouseMoved" ? 0 : 1,
		} as never);
	}
	async contact(path: Pt[], held?: (client: Pt[]) => Promise<void>): Promise<Pt[]> {
		const client = await this.page.evaluate((ps) => ps.map((p) => window.pdfPageBox.paneAt(p.x, p.y)), path);
		await this.pen("mouseMoved", { x: client[0]!.x - 4, y: client[0]!.y }, false);
		await this.pen("mousePressed", client[0]!, true);
		for (const p of client.slice(1)) {
			await this.pen("mouseMoved", p, true);
			await this.frames(1);
		}
		await this.frames(2);
		await held?.(client);
		await this.pen("mouseReleased", client[client.length - 1]!, false);
		await this.settled();
		return client;
	}
	async settled(): Promise<void> {
		await this.frames(2);
		await this.page.waitForFunction(() => window.pdfPageBox.viewDrawn());
		await this.frames(12);
	}
	async close(): Promise<void> {
		expect(this.errors, "no page errors").toEqual([]);
		await this.page.close();
	}
}

const across = (from: Pt, dx: number, dy: number, n = 12): Pt[] => Array.from({ length: n + 1 }, (_, i) => ({ x: from.x + (dx * i) / n, y: from.y + (dy * i) / n }));
type Read = Awaited<ReturnType<Rig["read"]>>;

function expectWhereThePenWas(r: Read, client: Pt[], onPage: number): void {
	expect(r.strokes.map((s) => s.page), "one stroke, on the page under the pen").toEqual([onPage]);
	const box = r.pages[onPage - 1]!;
	const pts = r.strokes[0]!.points.map((p) => ({ x: box.left + p.x, y: box.top + p.y }));
	const first = pts[0]!, last = pts[pts.length - 1]!, end = client[client.length - 1]!;
	const off = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);
	expect(off(first, client[0]!), `it begins where the pen came down: ${JSON.stringify([first, client[0]])}`).toBeLessThan(1);
	expect(off(last, end), `it ends where the pen lifted: ${JSON.stringify([last, end])}`).toBeLessThan(1);
	expect(Math.max(...pts.map((p) => p.y)) <= Math.max(...client.map((p) => p.y)) + 1, "no part of it runs off below").toBe(true);
}

it("the first stroke lands and shows on the page now under the pen, while it is written and after", async () => {
	const rig = await Rig.open([], "nib");
	await rig.typePage(TARGET);
	const client = await rig.contact(across(AT, 120, 24), async (pts) => {
		const r = await rig.read();
		expect([r.jumps, r.scrollTop > 2000, r.boxHasKeys], "premise: the touch took the keys and the viewer jumped").toEqual([1, true, false]);
		expect(await rig.inked(pts), "the line shows under the pen while the pen is down").toEqual(pts.map(() => true));
	});
	const r = await rig.read();
	expect(r.drawn[TARGET - 1], "premise: the viewer drew the page").toBe(true);
	expectWhereThePenWas(r, client, TARGET);
	expect(await rig.inked(client), "the line shows after the lift").toEqual(client.map(() => true));
	const next = await rig.contact(across({ x: AT.x, y: AT.y + 80 }, 120, 24));
	const after = await rig.read();
	expect(after.strokes.map((s) => s.page)).toEqual([TARGET, TARGET]);
	expect(await rig.inked([...client, ...next])).toEqual([...client, ...next].map(() => true));
	await rig.close();
}, 60_000);

it("a lasso loop takes the ink on the page now under the pen", async () => {
	const rig = await Rig.open([{ id: "there", page: TARGET, x: 300, y: 300 }], "lasso");
	await rig.typePage(TARGET);
	const c = [{ x: 260, y: 240 }, { x: 440, y: 240 }, { x: 440, y: 360 }, { x: 260, y: 360 }, { x: 262, y: 244 }];
	await rig.contact(c.slice(1).flatMap((p, i) => across(c[i]!, p.x - c[i]!.x, p.y - c[i]!.y, 6)));
	const r = await rig.read();
	expect([r.selectionPage, r.selected]).toEqual([TARGET, ["there"]]);
	await rig.close();
}, 60_000);

it("an eraser takes no ink in that contact, on either page; the next contact erases", async () => {
	const rig = await Rig.open([{ id: "here", page: 1, x: 300, y: 300 }, { id: "there", page: TARGET, x: 300, y: 300 }], "eraser");
	const before = (await rig.read()).strokes;
	await rig.typePage(TARGET);
	await rig.contact(across({ x: AT.x - 60, y: AT.y }, 120, 0));
	const r = await rig.read();
	expect(r.jumps, "premise: the viewer jumped").toBe(1);
	expect(r.strokes, "no ink the user did not see at the touch is gone").toEqual(before);
	expect(r.idle, "the contact is over").toBe(true);
	await rig.contact(across({ x: AT.x - 60, y: AT.y }, 120, 0));
	const after = (await rig.read()).strokes;
	expect(after.filter((s) => s.page === 1), "page 1's ink stands").toEqual(before.filter((s) => s.page === 1));
	expect(JSON.stringify(after.filter((s) => s.page === TARGET)), "the next contact erases what it is on").not.toBe(JSON.stringify(before.filter((s) => s.page === TARGET)));
	await rig.close();
}, 60_000);

it("Insert space moves no ink in that contact, on either page; the next contact moves it", async () => {
	const rig = await Rig.open([{ id: "here", page: 1, x: 300, y: 500 }, { id: "there", page: TARGET, x: 300, y: 500 }], "space");
	const before = (await rig.read()).strokes;
	await rig.typePage(TARGET);
	await rig.contact(across(AT, 0, 60));
	const r = await rig.read();
	expect(r.jumps, "premise: the viewer jumped").toBe(1);
	expect(r.strokes, "no ink moved").toEqual(before);
	await rig.contact(across(AT, 0, 60));
	const after = (await rig.read()).strokes;
	expect(after.find((s) => s.id === "here"), "page 1's ink stands").toEqual(before.find((s) => s.id === "here"));
	expect(after.find((s) => s.id === "there")!.points[0]!.y - 500, "the next contact makes the room it is drawn").toBeCloseTo(60, 0);
	await rig.close();
}, 60_000);

it("control: a number confirmed with Enter jumps at the Enter, and the stroke lands under the pen", async () => {
	const rig = await Rig.open([], "nib");
	await rig.typePage(TARGET);
	await rig.page.keyboard.press("Enter");
	await rig.settled();
	const jumped = await rig.read();
	expect([jumped.jumps, jumped.scrollTop > 2000], "premise: Enter jumped").toEqual([1, true]);
	const client = await rig.contact(across(AT, 120, 24));
	const r = await rig.read();
	expect([r.jumps, r.scrollTop], "the touch moved nothing").toEqual([1, jumped.scrollTop]);
	expectWhereThePenWas(r, client, TARGET);
	expect(await rig.inked(client)).toEqual(client.map(() => true));
	await rig.close();
}, 60_000);

it("control: a box clicked with nothing typed moves nothing, and the stroke lands on the page it touched", async () => {
	const rig = await Rig.open([], "nib");
	await rig.clickBox();
	const client = await rig.contact(across(AT, 120, 24));
	const r = await rig.read();
	expect([r.jumps, r.scrollTop, r.boxHasKeys]).toEqual([0, 0, false]);
	expectWhereThePenWas(r, client, 1);
	expect(await rig.inked(client)).toEqual(client.map(() => true));
	await rig.close();
}, 60_000);

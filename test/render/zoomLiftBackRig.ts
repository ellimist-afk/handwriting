import { build } from "esbuild";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type CDPSession, type Page } from "playwright";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";
import type { Frame } from "./zoomLiftBackPage";

const here = (f: string) => fileURLToPath(new URL(f, import.meta.url));
const OBSIDIANS: [string, string][] = [
	["if (!this.inView && !this.scrollTarget && !inWindow(view.dom))", "if (!this.inView)"],
	["let { scrollAnchorPos, scrollAnchorHeight } = this.viewState;", "let { scrollAnchorPos, scrollAnchorHeight, scaleY: anchorScale } = this.viewState;"],
	["scrollAnchorHeight = block.top;\n                    }", "scrollAnchorHeight = block.top;\n                    }\n                    anchorScale = this.scaleY;"],
	["let diff = newAnchorHeight - scrollAnchorHeight;", "let diff = newAnchorHeight - scrollAnchorHeight * this.scaleY / anchorScale;"],
	["sDOM.scrollTop = scrollTop / this.scaleY;", "sDOM.scrollTop += diff / this.scaleY; scrollTop = sDOM.scrollTop * this.scaleY;"],
];
const SAY = "words of a paragraph that runs over several rows of the page, so that its height is a guess until it is drawn, ";
const TEXT = Array.from({ length: 240 }, (_, i) => (i % 20 === 8 ? "![[pic.png]]" : i % 20 === 12 ? ["| part | what |", "| --- | --- |", ...Array.from({ length: 5 }, (_, r) => `| ${i}-${r} | cell |`)].join("\n")
	: i % 20 === 16 ? `> [!note] Callout ${i}\n> ${SAY.repeat(2)}` : i % 5 === 0 ? "" : `paragraph ${i}: ${SAY.repeat(1 + (i * 7) % 8)}`)).join("\n");
const EXTRA_CSS = `body { --size-4-8: 32px; --file-margins: 32px 32px; --file-folding-offset: 24px; margin: 0; background: #fff; }
.view-content>.markdown-source-view.mod-cm6>.cm-editor>.cm-scroller{padding:var(--file-margins)}
.markdown-source-view.mod-cm6 .cm-content>*{margin:0!important;display:block}
.markdown-source-view.mod-cm6 .cm-content>[contenteditable=false]{contain:paint!important}`;

export type Editor = "npm" | "Obsidian";
const script = {} as Record<Editor, string>;
let browser: Browser;
export async function start(): Promise<void> {
	for (const editor of ["npm", "Obsidian"] as const) script[editor] = (await build({ entryPoints: [here("./zoomLiftBackPage.ts")], bundle: true, write: false, format: "iife", platform: "browser", logLevel: "error",
		alias: { obsidian: here("./iphoneObsidianStub.ts") }, plugins: editor === "npm" ? [] : [{ name: "obsidians-editor", setup(b) {
			b.onLoad({ filter: /@codemirror[\\/]view[\\/]dist[\\/]index\.js$/ }, a => {
				let s = readFileSync(a.path, "utf8").replace(/\r\n/g, "\n");
				for (const [from, to] of OBSIDIANS) { if (s.split(from).length !== 2) throw new Error(`not once in the editor: ${from}`); s = s.replace(from, () => to); }
				return { contents: s, loader: "js", resolveDir: a.path.replace(/[\\/][^\\/]+$/, "") };
			});
		} }] })).outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true, ignoreDefaultArgs: ["--hide-scrollbars"] });
}
export async function stop(): Promise<void> { await browser?.close(); }

export type Scene = { letter: number; from: number; to?: number; share?: number; off?: number; gap?: number; by?: "fingers" | "buttons" | "a pen"; attach?: number; picture?: boolean };
export type Hand = { page: Page; cdp: CDPSession; gap: number };
type Finger = { id: number; x: number; y: number; radiusX: number; radiusY: number; force: number };
const touch = (cdp: CDPSession, type: "touchStart" | "touchMove" | "touchEnd", touchPoints: Finger[]) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints });
const pair = (x: number, y: number, apart: number): Finger[] => [-1, 1].map((side, i) => ({ id: i + 1, x: x + side * 0.4 * apart, y: y + side * 0.3 * apart, radiusX: 11, radiusY: 11, force: 1 }));

export async function zoomedOut<T>(scene: Scene, editor: Editor, then: (hand: Hand) => Promise<T>): Promise<T> {
	const context = await browser.newContext({ viewport: { width: 1440, height: 960 }, deviceScaleFactor: 2, hasTouch: true });
	try {
		const page = await context.newPage(), to = scene.to ?? 1;
		page.on("console", m => { if (m.type() === "error") console.info(`PAGE ${m.text().slice(0, 700)}`); }); page.on("pageerror", e => console.info(`PAGE ${String(e.stack).slice(0, 700)}`));
		await page.setContent('<!doctype html><body class="theme-light"></body>');
		await page.addStyleTag({ content: `${css}${REAL_OBSIDIAN_CSS}${EXTRA_CSS}.cm-line{letter-spacing:calc(${scene.letter / 16}em - 1ch)}` });
		await page.addScriptTag({ content: script[editor] });
		await page.evaluate(m => (window as any).zc.mount(m), { text: TEXT, theme: "stock", readable: false, gutter: false, blocks: true, history: false, paneX: 60, paneW: 1300, paneH: 840 });
		await page.evaluate(() => (window as any).zc.canvas(true));
		if (scene.picture) await page.evaluate(() => (window as any).zb.putPicture());
		await page.evaluate(k => (window as any).zc.zoom(k), scene.from);
		const cdp = await context.newCDPSession(page), put = (share = scene.share ?? 0.5) => page.evaluate(([share, off]) => (window as any).zl.aim(share, 0, off), [share, scene.off ?? 0] as const) as Promise<{ x: number; y: number }>;
		let aim = await put(), gap = 0;
		if (scene.attach !== undefined) {
			aim = await put(scene.attach);
			const tied = await page.evaluate(async ([x, y]) => { const ids: string[] = []; for (const by of [290, 100]) ids.push(...(await (window as any).zc.pen([[x! - by, y!], [x! - by + 2, y!], [x! - by + 4, y!]])).ids); return { ids, at: [x, y], under: document.elementsFromPoint(x! - 290, y!).slice(0, 6).map(e => `${e.className} ${e.textContent!.slice(0, 20)}`), ...(await (window as any).zc.attach(ids)) }; }, [aim.x, aim.y]);
			if (!tied.attached) throw new Error(`premise: the ink is attached to its words: ${JSON.stringify(tied)}`);
			gap = await page.evaluate(y => { const zb = (window as any).zb, word = zb.follow(y, true); return (zb.ink(y) - word) / zb.now().k; }, aim.y);
			aim = await put();
		}
		if (scene.by === "buttons") await page.evaluate(k => (window as any).zc.zoom(k), to);
		else {
			const apart = Math.round(412 * scene.from / to);
			await touch(cdp, "touchStart", pair(aim.x, aim.y, apart));
			for (let i = 1; i <= 24; i++) { await touch(cdp, "touchMove", pair(aim.x, aim.y, apart + (412 - apart) * i / 24)); await page.waitForTimeout(12); }
			if (scene.by === "a pen") await page.evaluate(([x, y]) => (window as any).zc.pen([[x! - 200, y! + 200], [x! - 190, y! + 200], [x! - 180, y! + 200]]), [aim.x, aim.y]);
			if (scene.gap) { await touch(cdp, "touchMove", [pair(aim.x, aim.y, 412)[1]!]); await page.waitForTimeout(scene.gap); }
			await touch(cdp, "touchEnd", []);
		}
		await page.waitForTimeout(scene.by === "a pen" ? 1500 : 700);
		await page.evaluate(() => (window as any).zb.countLooks());
		return await then({ page, cdp, gap });
	} finally { await context.close(); }
}
export const now = ({ page }: Hand): Promise<Frame> => page.evaluate(() => (window as any).zb.now());
async function seen({ page }: Hand, move: () => Promise<void>): Promise<Frame[]> {
	await page.evaluate(() => (window as any).zb.watch(true));
	await move();
	return page.evaluate(() => { (window as any).zb.watch(false); return (window as any).zb.frames(); });
}
const zb = <T>({ page }: Hand, what: string, ...a: unknown[]): Promise<T> => page.evaluate(([what, a]) => { const f = (window as any).zb[what]; return typeof f === "function" ? f(...a) : f; }, [what, a] as const) as Promise<T>;
export const looks = (hand: Hand): Promise<number[]> => zb(hand, "looks");
export const saved = (hand: Hand): Promise<string> => zb(hand, "saved");
export async function write({ page }: Hand, x: number, y: number): Promise<void> {
	await page.evaluate(([x, y]) => (window as any).zc.pen([[x!, y!], [x! + 6, y!], [x! + 12, y!]]), [x, y]);
	await page.waitForTimeout(1200);
}
export async function wheelDown({ page }: Hand, px: number): Promise<void> {
	await page.mouse.move(710, 460);
	for (let i = 0; i < px / 100; i++) { await page.mouse.wheel(0, 100); await page.waitForTimeout(16); }
	await page.waitForTimeout(400);
}
export async function wheelToAttached(hand: Hand, y: number): Promise<number> {
	const by = await zb<number>(hand, "follow", y, true) + hand.gap * (await now(hand)).k - y;
	await wheelDown(hand, Math.floor(by / 100) * 100);
	await zb(hand, "scrolled", by % 100);
	await hand.page.waitForTimeout(400);
	return by;
}
export type Told = Record<"before" | "first" | "held" | "lift" | "end", { words: number | null; ink: number | null; k: number }> & { frames: Frame[] };
export async function about(hand: Hand, x: number, inkAt: number, attached: boolean, ...then: number[]): Promise<Told> {
	const at = (d: number): Finger[] => [-1, 1].map((side, i) => ({ id: i + 1, x: x + side * d / 2, y: 400, radiusX: 11, radiusY: 11, force: 1 }));
	const read = async (words: number | null, reach = 60) => { const f = await now(hand); return { words: words ?? f.words, ink: await zb<number | null>(hand, "ink", inkAt, reach), k: f.k }; };
	await zb(hand, "inkBy", inkAt);
	if (attached) await zb(hand, "follow", 400, true);
	const before = await read(null, attached ? 900 : 60);
	let held = before;
	const frames = await seen(hand, async () => {
		await touch(hand.cdp, "touchStart", at(400));
		for (let from = 400, n = 0; n < then.length; from = then[n]!, n++) for (let i = 1; i <= 24; i++) { await touch(hand.cdp, "touchMove", at(from + (then[n]! - from) * i / 24)); await hand.page.waitForTimeout(12); }
		await hand.page.waitForTimeout(300);
		held = await read(await zb<number>(hand, "follow", 400, attached));
		await touch(hand.cdp, "touchEnd", []);
		await hand.page.waitForTimeout(1000);
	});
	const end = await read(null), of = (f: Frame | undefined) => ({ words: f?.words ?? null, ink: f?.ink ?? null, k: f?.k ?? 0 });
	return { before, first: of(frames.find(f => f.live)), held, lift: of(frames[frames.findLastIndex(f => f.live) + 1]), end, frames };
}
const fingers = (hand: Hand, way: (share: number) => Finger[]): Promise<Frame[]> => seen(hand, async () => {
	const at = (i: number) => way(i / 25);
	await touch(hand.cdp, "touchStart", at(0));
	for (let i = 1; i <= 25; i++) { await touch(hand.cdp, "touchMove", at(i)); await hand.page.waitForTimeout(16); }
	await hand.page.waitForTimeout(500);
	await touch(hand.cdp, "touchEnd", []);
	await hand.page.waitForTimeout(300);
});
export const drag = (hand: Hand, px: number): Promise<Frame[]> => fingers(hand, share => pair(260 + px * share, 460, 250));
export const pinch = (hand: Hand, to: number): Promise<Frame[]> => fingers(hand, share => pair(710, 460, 412 * (1 + (to - 1) * share)));
export const wheel = (hand: Hand, to: number, x: number): Promise<Frame[]> => seen(hand, async () => {
	await hand.page.mouse.move(x, 460);
	await hand.page.keyboard.down("Control");
	for (let i = 0; i < 5; i++) { await hand.page.mouse.wheel(0, -2 * Math.log(to) / 0.002 / 5); await hand.page.waitForTimeout(40); }
	await hand.page.keyboard.up("Control");
	await hand.page.waitForTimeout(500);
});

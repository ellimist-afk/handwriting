import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import css from "../../styles.css?raw";

const PANE = { paneW: 900, paneH: 700 };
const WORDS = "The ferry leaves at seven and the kitchen light is the only one on in the whole street. ";
const SECOND = "Someone has put the bread on the sill to cool and a cat sits under it and waits, which it does every morning.";
const NOTE = `${WORDS.repeat(6).trim()}\n\n${SECOND}\n`;
interface Shown { own?: boolean; mode?: "hidden" | "visible"; shape?: "broad" | "narrow"; hides?: "at once" | "a frame later"; canvas?: boolean; zoom?: number }
interface Read { strokes: { on: number }[]; idInEditor: boolean; idInFile: boolean; firstRows: number; savedStrokes: number }
interface Disk { file: string; sidecars: Record<string, string>; kept: Record<string, string> }

let browser: Browser, bundle = "";
beforeAll(async () => {
	const here = (f: string) => fileURLToPath(new URL(f, import.meta.url));
	const b = await build({ entryPoints: [here("./firstUndoInkPage.ts")], bundle: true, write: false, format: "iife", platform: "browser", target: "es2022",
		alias: { obsidian: here("./iphoneObsidianStub.ts") } });
	bundle = b.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
}, 180_000);
afterAll(async () => { await browser?.close(); });

async function road(name: string, text: string, shown: Shown) {
	const errors: string[] = [], drawn: { body: number }[] = [], ons: number[] = [], off: Record<string, number[]> = {};
	const o = { mode: "hidden", shape: "broad", hides: "at once", canvas: true, ...shown, ...PANE };
	let page: Page | null = null;
	const ask = async (fn: string, arg?: unknown): Promise<any> => page!.evaluate(([f, a]) => (window as unknown as Record<string, (x: unknown) => unknown>)[f as string]!(a), [fn, arg] as const);
	const mount = async (disk: Disk): Promise<void> => {
		await page?.close();
		page = await browser.newPage({ viewport: { width: PANE.paneW, height: PANE.paneH } });
		page.on("pageerror", (e) => errors.push(e.message.slice(0, 200)));
		await page.setContent("<!doctype html><html><body style='margin:0'></body></html>");
		await page.addStyleTag({ content: css });
		await page.addScriptTag({ content: bundle });
		expect(await ask("fuMount", { ...o, text: disk.file, sidecars: disk.sidecars, kept: disk.kept }), "premise: the note is open").toMatchObject({ overlay: true, zoom: shown.zoom ?? 1 });
	};
	const at = {
		ask,
		read: async (step: string): Promise<Read> => {
			const r = await ask("fuRead", drawn) as Read;
			off[step] = ons.map((on, i) => Math.round(((r.strokes[i]?.on ?? NaN) - on) * 10) / 10);
			return r;
		},
		draw: async (body: number, row: number, x: number, color: string): Promise<void> => {
			ons.push((await ask("fuDraw", { body, row, x, color })).on);
			drawn.push({ body });
			await ask("fuWait", 700);
			expect((await at.read(`stroke ${ons.length} drawn`)).savedStrokes, "premise: the ink file has the stroke").toBe(ons.length);
		},
		end: async (): Promise<void> => {
			await ask("fuOpenAgain", PANE);
			await at.read("closed and opened");
			await mount(await ask("fuDisk"));
			await ask("fuWait", 700);
			await at.read("a fresh start");
			await page!.close();
			console.log("FIRST-UNDO", name, JSON.stringify(off));
			expect(errors).toEqual([]);
			for (const [step, by] of Object.entries(off)) expect.soft(by.every((v) => Math.abs(v) <= 1), `${step}: each stroke's way from its place on its line, ${JSON.stringify(by)}`).toBe(true);
		},
	};
	await mount({ file: text, sidecars: {}, kept: {} });
	return at;
}

const STEPS = {
	"Undo": ["fuUndo", false],
	"Redo": ["fuRedo", true],
	"the lines back from the file": ["fuFileAgain", true],
	"saved without them and written back": ["fuWriteBack", true],
	"every property taken out in one change": ["fuNoFrontmatter", false],
	"that taken back": ["fuUndo", true],
	"a second stroke": [null, null],
} as const;
type Step = keyof typeof STEPS;
const BACK: Step[] = ["Undo", "saved without them and written back", "a second stroke"];
const ROADS: [string, Shown, Step[]][] = [
	["the lines written back and nothing drawn after, only what differs changed", { shape: "narrow" }, BACK.slice(0, 2)],
	["the lines written back and nothing drawn after, the whole text changed", {}, BACK.slice(0, 2)],
	["the lines written back, then a second stroke", {}, BACK],
	["the same, the Properties block shown", { mode: "visible" }, BACK],
	["the same, the reload changes only the lines that differ and the editor hides them a frame later", { shape: "narrow", hides: "a frame later" }, BACK],
	["a second stroke while the lines are away", { hides: "a frame later" }, ["Undo", "a second stroke", "saved without them and written back"]],
	["the lines back from the file at once, and both a second time, then Redo", {}, ["Undo", "the lines back from the file", "Undo", "the lines back from the file", "Redo", "a second stroke"]],
	["a note with a property of its own, all of them taken out and put back", { own: true }, ["every property taken out in one change", "that taken back", "a second stroke"]],
	...[true, false].flatMap((canvas) => [undefined, 1.5].map((zoom): [string, Shown, Step[]] => [`Redo and Undo again, Infinite canvas ${canvas ? "on" : "off"}, ${zoom ? "zoomed in" : "at 100 percent"}`, { canvas, zoom }, ["Undo", "Redo", ...BACK]])),
];

describe("the page id lines go out of a note, as at the first Undo, and come back", () => {
	it.each(ROADS)("%s: every stroke stands at its words", async (name, shown, steps) => {
		const at = await road(name, shown.own ? `---\ntags: draft\n---\n${NOTE}` : NOTE, shown);
		await at.draw(0, 1, 200, "#ff0000");
		const first = await at.read("at rest");
		expect(first, "premise: the lines are in the editor and in the file, and the first paragraph has more rows than they are lines").toMatchObject({ idInEditor: true, idInFile: true });
		expect(first.firstRows).toBeGreaterThan(3);
		let n = 0;
		for (const step of steps) {
			const [fn, lines] = STEPS[step];
			if (fn === null) {
				await at.draw(2, 0, 400, "#0000ff");
				continue;
			}
			if (fn === "fuWriteBack") await at.ask("fuSave");
			await at.ask(fn);
			await at.ask("fuWait", 500);
			expect((await at.read(`${++n} ${step}`)).idInEditor, `premise: ${step}`).toBe(lines);
		}
		await at.end();
	}, 60_000);
});

describe("another device's text in a note whose first line a theme hides", () => {
	const HIDDEN = "%% hidden by a theme", FIRST = WORDS.repeat(6).trim(), note = [HIDDEN, FIRST, "", SECOND, ""];
	const SYNCS: [string, (l: string[]) => string[]][] = [
		["the id lines go and the paragraph after that line has other words", (l) => l.slice(3).map((s) => (s === FIRST ? `It is quiet. ${WORDS.repeat(5)}`.trim() : s))],
		["the id lines go and so does the paragraph after that line", (l) => l.slice(3).filter((s) => s !== FIRST)],
	];
	for (const shape of ["broad", "narrow"] as const) it.each(SYNCS)(`%s, and all comes back, ${shape === "broad" ? "the whole text" : "only what differs"} changed: the stroke further down stands at its words`, async (name, sync) => {
		const at = await road(`${name} ${shape}`, note.join("\n"), { shape });
		await at.draw(3, 0, 200, "#ff0000");
		const { file } = await at.ask("fuDisk") as Disk;
		expect(file, "premise: the note has its id lines").toMatch(/^---\n.*\n---\n/);
		expect(await at.ask("fuSync", { text: sync(file.split("\n")).join("\n") }), "premise: the text is in").toBe(true);
		await at.ask("fuWait", 500);
		expect(await at.ask("fuSync", { text: file }), "premise: and back").toBe(true);
		await at.ask("fuWait", 500);
		await at.read("all of it back");
		await at.end();
	}, 60_000);
});

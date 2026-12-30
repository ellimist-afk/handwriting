import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build } from "esbuild";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Page } from "playwright";
import { BOX_SIZING_RESET, INJECTED, launch, stylesCss, type Browser } from "./harness";
import { CASES } from "./toolbarNotArrangedCases";
import expected from "./toolbarNotArranged.expected.json";

let browser: Browser;
let p: Page;
const errors: string[] = [];
const readings: Record<string, string> = {};
const writeTo = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env.HW_TOOLBAR_READINGS;

beforeAll(async () => {
	const out = await build({
		entryPoints: [fileURLToPath(new URL("./toolbarNotArrangedPage.ts", import.meta.url))],
		bundle: true,
		write: false,
		format: "iife",
		platform: "browser",
		target: "es2022",
		alias: { obsidian: fileURLToPath(new URL("../obsidian-stub.ts", import.meta.url)) },
	});
	browser = await launch();
	p = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
	p.on("pageerror", (e) => errors.push(e.message));
	const vars = Object.entries({ ...INJECTED.loadBearing, ...INJECTED.cosmetic })
		.map(([k, v]) => `${k}: ${v};`)
		.join("\n\t");
	await p.setContent("<!doctype html><meta charset=utf-8><title>a toolbar nobody arranged</title>");
	await p.addStyleTag({
		content: [BOX_SIZING_RESET, `:root {\n\t${vars}\n}`, "body { margin: 0; font-size: 16px; font-family: Arial, sans-serif; }"].join("\n"),
	});
	await p.addStyleTag({ content: stylesCss() });
	await p.addScriptTag({ content: out.outputFiles[0]!.text });
}, 180_000);

afterAll(async () => {
	if (writeTo) writeFileSync(writeTo, JSON.stringify(readings, null, "\t") + "\n");
	await browser?.close();
});

function oneMoreFits(before: string): string {
	const [face, more] = before.split("/") as [string, string];
	return `${face.replace("l", `l${more.slice(0, 1)}`)}/${more.slice(1)}`;
}

describe("a toolbar nobody has arranged", () => {
	it("covers every case there is a reading for", () => {
		expect(CASES.map((c) => c.name).sort()).toEqual(Object.keys(expected).sort());
	});

	it.each(CASES)("$name: the buttons as before, in the same order, the same ones behind More", async ({ name, opts }) => {
		const before = (expected as Record<string, string>)[name]!;
		const now = await p.evaluate((o) => window.__notArranged.read(o), opts);
		readings[name] = now;
		expect(now).toBe(opts.corner === "top-right" && opts.width === 390 ? oneMoreFits(before) : before);
		expect(errors).toEqual([]);
	}, 60_000);
});

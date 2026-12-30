import { beforeAll, afterAll, it, expect } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { chromium, type Browser, type Page } from "playwright";
import css from "../../styles.css?raw";

let browser: Browser, script: string;
const OBSIDIAN_CAMERA_CSS = readFileSync(fileURLToPath(new URL("./noteViewportCamera.css", import.meta.url)), "utf8");

beforeAll(async () => {
	const b = await build({
		entryPoints: [fileURLToPath(new URL("./noteViewportCameraPage.ts", import.meta.url))],
		bundle: true, write: false, format: "iife", platform: "browser",
		alias: { obsidian: fileURLToPath(new URL("./androidObsidianStub.ts", import.meta.url)) },
	});
	script = b.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
}, 180_000);

afterAll(async () => { await browser?.close(); });

async function mountNoteOverride(p: Page, globalKind: "lines" | "grid" | "dots", noteOverride: "lines" | "grid", cssText: string, id = "paper") {
	await p.setContent(`<!doctype html><body class="handwriting-paper-${globalKind}" style="margin:0; background:#ffffff; --background-modifier-border:#777777"></body>`);
	await p.addStyleTag({ content: cssText + OBSIDIAN_CAMERA_CSS });
	await p.addScriptTag({ content: script });
	await p.evaluate(id => (window as any).viewportFixture.setup(id, "far", 1, 1, ""), id);
	await p.evaluate(({ noteOverride }) => {
		const host = document.querySelector(".camera-proof") as HTMLElement;
		const wrapper = document.createElement("div");
		host.parentElement!.insertBefore(wrapper, host);
		wrapper.appendChild(host);
		wrapper.setAttribute("data-handwriting-paper", noteOverride);
	}, { noteOverride });
}

const readBackgroundSize = (p: Page): Promise<string> =>
	p.evaluate(() => getComputedStyle(document.querySelector(".cm-scroller")!).backgroundSize);

async function previewToTenPercentNoCommit(p: Page, id: string): Promise<void> {
	await p.evaluate(() => (window as any).edgeAudit.commit("paper", 1));
	await p.evaluate(async ({ id }) => {
		const cx = 300, cy = 250, baseSpread = 300;
		const send = (type: string, pid: number, x: number, y: number) => {
			const target = document.elementFromPoint(x, y);
			if (!target) throw new Error(`pinch point (${x},${y}) outside editor`);
			target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: "touch", pointerId: pid, isPrimary: pid === 701, clientX: x, clientY: y, buttons: type === "pointerup" ? 0 : 1, width: 8, height: 8 }));
		};
		const raf = () => new Promise<void>(r => requestAnimationFrame(() => r()));
		const ratios = Array.from({ length: 60 }, (_, i) => 0.1 ** (i / 59));
		const spreadAt = (ratio: number) => baseSpread * ratio;
		send("pointerdown", 701, cx - spreadAt(ratios[0]!) / 2, cy);
		send("pointerdown", 702, cx + spreadAt(ratios[0]!) / 2, cy);
		await raf();
		for (let i = 1; i < ratios.length; i++) {
			const s = spreadAt(ratios[i]!);
			send("pointermove", 701, cx - s / 2, cy);
			send("pointermove", 702, cx + s / 2, cy);
			await raf();
		}
		void id;
	}, { id });
}

const untiled = (size: string): boolean => size.split(", ").every(layer => layer === "auto");

it.each(["lines", "dots"] as const)("(a) note=grid under a global %s body: the grid stays untiled, mid-preview and after commit", async globalKind => {
	const p = await browser.newPage();
	try {
		await mountNoteOverride(p, globalKind, "grid", css);
		await previewToTenPercentNoCommit(p, "paper");
		const midPreview = await readBackgroundSize(p);
		expect(untiled(midPreview), `[global ${globalKind}] mid-preview backgroundSize is not untiled on every layer: got ${JSON.stringify(midPreview)}`).toBe(true);

		await p.evaluate(() => (window as any).edgeAudit.commit("paper", 0.1));
		const afterCommit = await readBackgroundSize(p);
		expect(untiled(afterCommit), `[global ${globalKind}] post-commit backgroundSize is not untiled on every layer at z 0.1: got ${JSON.stringify(afterCommit)}`).toBe(true);
	} finally {
		await p.close();
	}
});

it("(b) note=lines under a global grid body: the per-note reset undoes the inherited two-layer sizing", async () => {
	const p = await browser.newPage();
	try {
		await mountNoteOverride(p, "grid", "lines", css);
		await p.evaluate(() => (window as any).edgeAudit.commit("paper", 0.1));
		const size = await readBackgroundSize(p);
		expect(size, `expected plain "auto" (the per-note reset), got ${JSON.stringify(size)}`).toBe("auto");
	} finally {
		await p.close();
	}
});

it("PLANT: removing the grid rule's own untiled size breaks case (a) under a global dots body", async () => {
	const source = css.replace(/\r\n/g, "\n");
	const ruleHead = 'body [data-handwriting-paper][data-handwriting-paper="grid"] .markdown-source-view .cm-scroller {\n';
	expect(source.split(ruleHead).length, "the grid rule was not found exactly once").toBe(2);
	const ruleAt = source.indexOf(ruleHead);
	const ruleEnd = source.indexOf("\n}\n", ruleAt);
	expect(ruleEnd, "the grid rule has no closing line").toBeGreaterThan(ruleAt);
	const rule = source.slice(ruleAt, ruleEnd);
	const sizeLine = "\tbackground-size: auto;\n";
	expect(rule.split(sizeLine).length, "the grid rule's size line was not found exactly once").toBe(2);
	const planted = source.slice(0, ruleAt) + rule.replace(sizeLine, "") + source.slice(ruleEnd);
	const p = await browser.newPage();
	try {
		await mountNoteOverride(p, "dots", "grid", planted);
		await p.evaluate(() => (window as any).edgeAudit.commit("paper", 0.1));
		const size = await readBackgroundSize(p);
		expect(untiled(size), `plant did not redden case (a): backgroundSize is still ${JSON.stringify(size)} (expected the dots' tile on the grid's layers)`).toBe(false);
	} finally {
		await p.close();
	}
});

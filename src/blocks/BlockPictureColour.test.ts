import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { emptyPage, type PageData } from "../model/PageData";
import { inkSvgLayers, inkToSvgSliced } from "../ink/SvgExport";
import { inkExportReadabilityEnabled, resetInkTheme } from "../ink/InkTheme";
import { BlockSvgWriter, blockPictureFrame, type BlockSvgHost } from "./BlockSvgWriter";

const NOTE_ID = "9a9a9a9a-2222-3333-4444-555555555555";
const BLOCK = `${NOTE_ID}.block1`;
const WHITE_PEN = "#f4f4f2";

function writing(id: string, color: string): InkStroke {
	const points = Array.from({ length: 40 }, (_, i) => ({ x: 10 + i * 12, y: 40 + 6 * Math.sin(i / 3), pressure: 0.55, t: i * 8 }));
	return { id, tool: "pen", color, width: 2.2, points, bbox: computeBBox(points, 4.4), createdAt: 0, pressureProfile: "exp7", pressureSensitivity: "on", gen: 1 } as InkStroke;
}

function whiteBlock(): PageData {
	const page = emptyPage(BLOCK);
	page.surface = "block";
	page.blockBox = { width: 600, height: 72 };
	page.strokes = [writing("w", WHITE_PEN)];
	return page;
}

async function writtenPicture(page: PageData): Promise<string> {
	const files = new Map<string, string>();
	const host: BlockSvgHost = {
		noteForId: (id) => (id === NOTE_ID ? "Notes/n.md" : null),
		svgEmbedsOf: () => [],
		hasQueuedWrite: () => false,
		landedPage: () => ({ page, stamp: "st1" }),
		exists: async (p) => files.has(p),
		read: async (p) => files.get(p) ?? "",
		stat: async (p) => (files.has(p) ? { mtime: 1, size: files.get(p)!.length } : null),
		create: async (p, t) => void files.set(p, t),
		modify: async (p, t) => void files.set(p, t),
		now: () => 0,
	};
	await new BlockSvgWriter(host).saved(BLOCK, "Notes/n.md");
	return files.get("Notes/n.block1.svg") ?? "";
}

beforeEach(() => {
	resetInkTheme();
	vi.stubGlobal("window", globalThis);
});
afterEach(() => {
	resetInkTheme();
	vi.unstubAllGlobals();
});

describe("a block's picture and the export colour rule", () => {
	it("control: the note's print layer turns the white pen black for a white page", () => {
		expect(inkSvgLayers([writing("w", WHITE_PEN)], "#ffffff", { penPerStroke: true }).pen[0]!.color).toBe("#000000");
	});

	it.fails("the block's picture, which Reading view, print and Export to PDF show, keeps the white pen white", async () => {
		const page = whiteBlock();
		const svg = await inkToSvgSliced(page.strokes, { pageId: BLOCK }, async () => true, 4, () => 0, blockPictureFrame(page)!);
		expect(svg, "premise: a picture was written").toContain("<path");
		expect(svg, "the picture's fill on a white printed page").toContain('fill="#000000"');
	});

	it.fails("white pen: Export to PDF prints the block's ink in the exported colour", async () => {
		expect(inkExportReadabilityEnabled(), "premise: Ink color in exports is Automatic").toBe(true);
		const svg = await writtenPicture(whiteBlock());
		expect(svg, "premise: the writer wrote the picture").toContain("<path");
		expect(svg, "the block's ink as Export to PDF prints it on a white page").toContain('fill="#000000"');
		expect(svg).not.toContain(`fill="${WHITE_PEN}"`);
	});
});

import { createHash } from "node:crypto";
import { document, streamObject } from "../../test/pdf-fixture";
import { bytesOf } from "../pdf/PdfSyntax";
import { appendInkToPdf } from "../ink/InkPdfAppend";
import { afterEach, expect, it, vi } from "vitest";
import { installRegisterExportCommands } from "../commands/RegisterExportCommands";
import { svgCopyHost } from "../export/AutoSvgCopyHost";
import { inkToExportPdf } from "../ink/InkPdf";
import { inkToSvg, inkToSvgSliced } from "../ink/SvgExport";
import type { InkStroke } from "../ink/Stroke";
import type { HandwritingPlugin } from "../main";
import { InkOverlayPlugin, inlineInk } from "../inline/InkOverlay";
import { lineKey, shiftedStroke } from "../inline/LineAnchor";
import { shownStrokes, type LineSpans } from "../inline/EmbedInkLines";
import { targetAt, type AttachmentData } from "../inline/InkAttachments";
import { packed } from "./NoteImageFollow";

const place = { id: "photo", x: 10, y: 110, width: 80, height: 60, z: 0 };
const ride = (image = place.id) => packed({
	v: 3, id: "ride", strokeIds: ["s"], ref: { x: -10, y: 80 }, target: { kind: "image", image }, shown: { dx: 20, dy: 30 },
});
const lines = ["alpha", "", "", "", "omega"];
const spans: LineSpans = {
	lines, skip: [], blocks: [0, 4].map((i) => ({ lineStart: i, lineEnd: i,
		box: () => ({ top: i * 10, height: 24 }), lineHeight: () => 24 })),
};
function pen(id: string, x: number, y: number, line?: number): InkStroke {
	return { id, tool: "pen", width: 2, color: "#000000", createdAt: 1,
		points: [{ x: x + 1, y: y + 1, t: 0, pressure: 1 }, { x: x + 6, y: y + 3, t: 6, pressure: 1 }],
		bbox: { x, y, width: 8, height: 5 },
		lineAnchor: line ? { line, top: (line - 1) * 24, key: lineKey(lines[line - 1]!), y, width: 668, fontPx: 16 } : undefined,
	} as InkStroke;
}
let n = 0;
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
function note(list: AttachmentData[] = [ride()], strokes = [pen("s", 2, 84)]) {
	const path = "image-export-" + n++ + ".md";
	const rec = inlineInk.record(path);
	rec.images = [place];
	rec.attachments = list;
	inlineInk.applyAddLive(path, strokes);
	vi.spyOn(inlineInk, "isLoaded").mockReturnValue(true);
	const commands = new Map<string, { name: string; checkCallback: (checking: boolean) => boolean }>();
	const plugin = { app: { workspace: { getActiveFile: () => ({ path, extension: "md" }) } }, settings: {},
		addCommand: (cmd: { id: string; name: string; checkCallback: (checking: boolean) => boolean }) => commands.set(cmd.id, cmd),
	} as unknown as HandwritingPlugin;
	installRegisterExportCommands(plugin);
	plugin.registerExportSelectionCommands();
	return { plugin, commands, path, rec, strokes };
}

it("keeps a separate ink PDF free of image objects and shifts the pen once", () => {
	const { plugin, path, strokes, commands } = note();
	const pdf = inkToExportPdf(plugin.exportedStrokes(path), "white");
	expect(commands.get("export-ink-pdf")?.name).toBe("Export ink as a PDF (handwriting only)");
	expect(pdf).toContain("%PDF-");
	expect(pdf).not.toMatch(/\/Subtype\s*\/Image/);
	expect(pdf).toBe(inkToExportPdf([shiftedStroke(strokes[0]!, 30, 20)], "white"));
	expect(strokes[0]!.bbox.x).toBe(2);
});
it("keeps the manual SVG free of image resources at the displayed position", () => {
	const { plugin, path, strokes } = note();
	const svg = inkToSvg(plugin.exportedStrokes(path));
	expect(svg).toContain("<path");
	expect(svg).not.toMatch(/<image|data:image/);
	expect(svg).toBe(inkToSvg([shiftedStroke(strokes[0]!, 30, 20)]));
});
it("keeps the automatic SVG free of image resources at the displayed position", async () => {
	const { plugin, path, strokes } = note();
	const host = svgCopyHost(plugin, () => true), mark = { pageId: "p" };
	const svg = await inkToSvgSliced(host.strokes(path)!, mark, async () => true);
	expect(svg).toContain("<path");
	expect(svg).not.toMatch(/<image|data:image/);
	expect(svg).toBe(inkToSvg([shiftedStroke(strokes[0]!, 30, 20)], undefined, mark));
});
it("keeps missing and detached rides at the last visible position", () => {
	const { plugin, path, rec } = note([ride("")]);
	rec.images = [];
	expect(plugin.exportedStrokes(path)[0]!.bbox).toMatchObject({ x: 22, y: 114 });
	rec.attachments = [ride("gone")];
	expect(plugin.exportedStrokes(path)[0]!.bbox).toMatchObject({ x: 22, y: 114 });
});
it("keeps both standalone commands unavailable on an image alone", () => {
	const { commands } = note([], []);
	for (const id of ["export-ink-pdf", "export-ink-svg"]) expect(commands.get(id)!.checkCallback(true)).toBe(false);
});

async function projection(strokes: InkStroke[], list: AttachmentData[] = [], images = [place], view: LineSpans | null = spans) {
	const { projectImages } = await import("./NoteImagePrint");
	return projectImages(images, strokes, shownStrokes(strokes, view, 1, null, list), list, view, 1, null);
}
it("moves the picture by the nearest honoured fold and leaves loose ink in place", async () => {
	const strokes = [pen("above", 2, 98, 5), pen("on", 18, 114, 1), pen("beside", 95, 114, 1), pen("edge", 87, 114, 1)];
	const original = JSON.stringify(strokes);
	const result = await projection(strokes);
	expect(result.images[0]?.y).toBe(54);
	expect(result.strokes.map(s => s.bbox.y)).toEqual([42, 114, 114, 114]);
	expect(JSON.stringify(strokes)).toBe(original);
});
it("honours a zero correction and skips stale anchors", async () => {
	const at72 = (key: number) => {
		const s = pen("stale", 3, 98, 5);
		s.lineAnchor = { ...s.lineAnchor!, top: 72, key };
		return s;
	};
	const honoured = await projection([pen("zero", 1, 3, 1), at72(lineKey("omega")), pen("on", 18, 113)]);
	expect(honoured.images[0]?.y, "premise: the anchor honoured").toBe(78);
	const result = await projection([pen("zero", 1, 3, 1), at72(lineKey("other")), pen("on", 18, 113)]);
	expect(result.images[0]?.y).toBe(54);
	expect(result.strokes.at(-1)!.bbox.y).toBe(113);
});
const pin = packed({ v: 3, id: "pin", image: place.id, ref: { x: 0, y: 96 }, probe: { id: place.id, x: 10, y: 110 },
	layout: { width: 668, font: 16 }, target: targetAt(lines.join("\n"), 9, 14, "range"), shown: { dx: 5, dy: 12 } });
it("moves a pinned image and a distant rider by one line correction", async () => {
	const result = await projection([pen("s", 220, 84, 1), pen("above", 1, 98, 5)], [pin, ride()]);
	expect(result.images[0]).toMatchObject({ x: 15, y: 54 });
	expect(result.strokes[0]!.bbox).toMatchObject({ x: 240, y: 46 });
});
it("places a pinned image in a note with no strokes", async () => {
	const result = await projection([], [pin]);
	expect(result.images[0]).toMatchObject({ x: 15, y: 54 });
});
it("keeps a stored ride without line data and a detached ride without its image", async () => {
	for (const id of ["", "gone", place.id]) {
		const result = await projection([pen("s", 2, 84)], [ride(id)], id === place.id ? [place] : [], null);
		expect(result.strokes[0]!.bbox).toMatchObject({ x: 22, y: 114 });
	}
});
it("preserves old tail and line results and identities without an image", async () => {
	const ink = [pen("above", 1, 98, 5), pen("below", 2, 144), pen("early", 2, 1, 1)];
	const before = shownStrokes(ink, spans);
	const after = await projection(ink, [], []);
	expect(after.strokes.map(s => s.bbox.y)).toEqual([42, 88, 1]);
	after.strokes.forEach((s, i) => expect(s).toBe(before[i]));
});
it("leaves an existing line member on its own line over the image", async () => {
	const line = { v: 1 as const, id: "link", strokeIds: ["on"], ref: { x: 0, y: 0 },
		probe: { id: "on", x: 12, y: 112 }, layout: { width: 668, font: 16 }, target: targetAt(lines.join("\n"), 0, 5, "range") };
	const result = await projection([pen("above", 1, 98, 5), pen("on", 12, 112, 1)], [line]);
	expect(result.images[0]?.y).toBe(54);
	expect(result.strokes[1]!.bbox.y).toBe(112);
});

it("keeps an image and its ink out of a table cell move", async () => {
	const body = ["| A | B |", "| --- | --- |", "| cat | dog |"];
	const text = body.join("\n"), pos = text.indexOf("cat");
	const cell = { v: 1 as const, id: "cell", strokeIds: ["member"], ref: { x: 0, y: 0 },
		probe: { id: "member", x: 20, y: 114 }, layout: { width: 668, font: 16 }, target: targetAt(text, pos, pos + 3, "range") };
	const view: LineSpans = { lines: body, skip: [], blocks: [{ lineStart: 0, lineEnd: 2, lineHeight: () => 24,
		box: () => ({ top: 0, height: 60 }), table: () => ({ text: () => "cat", charAt: () => ({ left: 133, top: 247 }) }) }] };
	const member = pen("member", 20, 114, 1);
	member.lineAnchor!.key = lineKey(body[0]!);
	const strokes = [member, pen("on", 30, 119)];
	const result = await projection(strokes, [cell], [place], view);
	expect(result.strokes[0]!.bbox.x).toBe(153);
	expect(result.images[0]).toEqual(place);
	expect(result.strokes[1]).toBe(strokes[1]);
});

it("composites a cropped image before the two ink passes in a note snip", async () => {
	const { path, rec } = note([], []);
	const { initEmbedImages } = await import("../inline/EmbedInk");
	const { insertNoteImages } = await import("./NoteImageStore");
	const added = insertNoteImages(inlineInk, rec.historyIdentity, {} as never, [{
		image: { ...place, id: "second" }, bytes: new Uint8Array([17]).buffer,
	}], false);
	expect(added).toBeTruthy();
	rec.images = rec.images!.slice(1);
	const calls: unknown[][] = [];
	const ctx = new Proxy({} as Record<string, unknown>, {
		get: (target, k: string) => target[k] ?? ((...args: unknown[]) => calls.push([k, ...args])),
	});
	const canvas = { getContext: () => ctx, toBlob: (cb: (b: Blob) => void) => cb(new Blob(["crop"])) };
	const close = vi.fn();
	vi.stubGlobal("createImageBitmap", async () => ({ close }));
	vi.stubGlobal("createEl", () => canvas);
	vi.stubGlobal("document", { createElement: () => canvas, body: { classList: { contains: () => false } } });
	if (typeof initEmbedImages === "function") initEmbedImages({ app: {}, registerMarkdownPostProcessor: vi.fn() } as unknown as HandwritingPlugin, inlineInk);
	const overlay: InkOverlayPlugin = Object.assign(Object.create(InkOverlayPlugin.prototype, { winRef: { writable: true } }), {
		selection: { isEmpty: false }, filePath: () => path, winRef: { devicePixelRatio: 2 },
		selectionBounds: () => ({ x: 28, y: 122, width: 24, height: 10 }),
		strokesHere: () => [{ ...pen("h", 34, 122), tool: "highlighter" }, pen("p", 38, 122)],
	});
	const result = await overlay.snipSelection();
	expect(result.ok).toBe(true);
	const draw = calls.findIndex(c => c[0] === "drawImage");
	expect(draw).toBeGreaterThan(calls.findIndex(c => c[0] === "setTransform"));
	expect(calls[draw]!.slice(-4)).toEqual([20, 220, 160, 120]);
	expect(calls.slice(draw + 1).filter(c => c[0] === "beginPath").length).toBeGreaterThanOrEqual(2);
	expect(close).toHaveBeenCalledOnce();
});

it("F12 a picture pinned over a table and its rider keep their displayed offsets", async () => {
	const body = ["| A | B |", "| --- | --- |", "| cat | dog |"];
	const text = body.join("\n"), at = text.indexOf("cat");
	const fixed = packed({ v: 3, id: "pin", image: place.id, ref: { x: 0, y: 96 },
		target: targetAt(text, at, at + 3, "range"), probe: { id: place.id, x: 10, y: 110 },
		layout: { width: 668, font: 16 }, shown: { dx: 5, dy: 12 } });
	const view: LineSpans = { lines: body, skip: [], blocks: [{ lineStart: 0, lineEnd: 2, lineHeight: () => 24,
		box: () => ({ top: 0, height: 60 }), table: () => ({ text: () => "cat", charAt: () => ({ left: 133, top: 247 }) }) }] };
	const result = await projection([pen("s", 220, 84)], [fixed, ride()], [place], view);
	expect(result.images[0]).toMatchObject({ x: 15, y: 122 });
	expect(result.strokes[0]!.bbox).toMatchObject({ x: 240, y: 114 });
});

it("F12 flattening an annotated document preserves the reference PDF bytes", () => {
	const data = bytesOf(document(1, () => "/Contents 4 0 R ", "", [streamObject("BT /F1 12 Tf (hello) Tj ET")]));
	const stroke = { ...pen("s", 10, 10), page: 1 };
	const result = appendInkToPdf(data, [stroke, { ...stroke, id: "h", tool: "highlighter", color: "#ffd60a", width: 12 }]);
	if (!result.ok) throw Error(result.reason);
	expect(result.bytes.length).toBeGreaterThan(data.length);
	expect(createHash("sha256").update(result.bytes).digest("hex")).toBe("cb37d344172cc2c8edc581d67deb9f0c850cb6c74cd953abb18f74008142a7ee");
});

import { describe, expect, it, vi } from "vitest";
import leafSource from "./PdfInkNotReady.ts?raw";

const SPECIFIER = /^(?:import|export)\b(?:[^;]*?\bfrom)?\s*["']([^"']+)["']/gm;
const specifiers = (source: string) => [...source.matchAll(SPECIFIER)].map((m) => m[1]);

describe("the PDF not-ready words' file", () => {
	it("imports tl and nothing from src/pdf", () => {
		expect(specifiers(leafSource)).toEqual(["../i18n/tl"]);
	});

	const lines: [string, string, string[]][] = [
		["a bare import", 'import "./PdfInkBand";', ["./PdfInkBand"]],
		["a re-export", 'export { pdfInkNotReady } from "./PdfInkLink";', ["./PdfInkLink"]],
		["an export whose words hold a quote and no from", "export const words = (): string => tl(\"this PDF's ink\");", []],
	];
	it.each(lines)("the specifier reader on %s", (_case, line, want) => {
		expect(specifiers(line)).toEqual(want);
	});

	const entries: [string, () => Promise<unknown>][] = [
		["PdfInkBand", () => import("./PdfInkBand")],
		["PdfInkLink", () => import("./PdfInkLink")],
		["RegisterExportCommands", () => import("../commands/RegisterExportCommands")],
	];
	it.each(entries)("a fresh module graph entered at %s loads without a load-order loop", async (_name, load) => {
		vi.resetModules();
		await expect(load()).resolves.toBeDefined();
	});
});

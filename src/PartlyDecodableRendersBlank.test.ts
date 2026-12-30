import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InlineInkStore } from "./inline/InlineInkStore";
import { PdfInkStore } from "./pdf/PdfInkStore";
import { parsePage, type ParseResult } from "./model/PageData";
import persistenceSrc from "./slides/SlidesPersistence.ts?raw";

const PAGE_ID = "partly-decodable-blank";
const NOTE = "note.md";

type Raw = Record<string, unknown>;

const GOOD: Raw = { pts: [10, 20, 0.5, 0, 30, 40, 0.5, 8] };
const RUINED: Raw = { pts: ["10", "20", 0.5, 0, "30", "40", 0.5, 8] };

function sidecar(surface: "inline" | "pdf", strokes: Raw[], version = 1): string {
	return JSON.stringify({
		schemaVersion: version,
		pageId: PAGE_ID,
		surface,
		textBoxes: [],
		images: [],
		strokes: strokes.map((s, i) => ({
			id: `s${i}`,
			tool: "pen",
			color: "#4b7bec",
			width: 2,
			createdAt: 1,
			...(surface === "pdf" ? { page: 1 } : {}),
			...s,
		})),
	});
}

const partlyDecodable = (surface: "inline" | "pdf") => sidecar(surface, [GOOD, RUINED]);

async function inlineStrokes(bytes: string): Promise<readonly { id: string }[]> {
	const store = new InlineInkStore();
	store.attachHost({
		readPageId: (p: string) => (p === NOTE ? PAGE_ID : null),
		claimId: async (_p: string, proposed: string) => ({ pageId: proposed }),
		loadSidecar: async (): Promise<ParseResult> => parsePage(bytes, PAGE_ID),
		scheduleSidecar: () => {},
		notify() {},
	});
	await store.ensureLoaded(NOTE);
	return store.strokes(NOTE);
}

async function pdfStrokes(bytes: string): Promise<readonly { id: string }[]> {
	const store = new PdfInkStore();
	store.attachHost({
		load: async (): Promise<ParseResult> => parsePage(bytes, PAGE_ID),
		schedule: () => {},
		notice: () => {},
	});
	await store.ensureLoaded(PAGE_ID);
	return store.strokes(PAGE_ID);
}

beforeEach(() => vi.stubGlobal("window", globalThis));
afterEach(() => vi.unstubAllGlobals());

describe("a partly decodable sidecar renders blank where 1.4.12 rendered the rest", () => {
	it("the remnant is real and reachable: parsePage reports damage AND hands back the readable stroke", () => {
		const parsed = parsePage(partlyDecodable("inline"), PAGE_ID);
		expect(parsed.damaged).toBe(true);
		expect(parsed.data.strokes.map((s) => s.id)).toEqual(["s0"]);
	});

	it("control: inline renders a clean sidecar", async () => {
		expect((await inlineStrokes(sidecar("inline", [GOOD]))).map((s) => s.id)).toEqual(["s0"]);
	});

	it("control: pdf renders a clean sidecar", async () => {
		expect((await pdfStrokes(sidecar("pdf", [GOOD]))).map((s) => s.id)).toEqual(["s0"]);
	});

	it("inline renders ZERO strokes for a partly decodable sidecar", async () => {
		expect(await inlineStrokes(partlyDecodable("inline"))).toHaveLength(0);
	});

	it("pdf renders ZERO strokes for a partly decodable sidecar", async () => {
		expect(await pdfStrokes(partlyDecodable("pdf"))).toHaveLength(0);
	});

	it("but a future-version sidecar DOES render on both surfaces, which is the shape the fix already has", async () => {
		const future = (s: "inline" | "pdf") => sidecar(s, [GOOD], 999);
		expect((await inlineStrokes(future("inline"))).map((x) => x.id)).toEqual(["s0"]);
		expect((await pdfStrokes(future("pdf"))).map((x) => x.id)).toEqual(["s0"]);
	});
});

describe("slides refuses by returning, and its two locks differ only in that", () => {
	function between(start: string, end: string): string {
		const a = persistenceSrc.indexOf(start);
		expect(a, `anchor missing, this file is testing nothing: ${start}`).toBeGreaterThan(-1);
		const b = persistenceSrc.indexOf(end, a + 1);
		expect(b, `anchor missing, this file is testing nothing: ${end}`).toBeGreaterThan(a);
		return persistenceSrc.slice(a, b);
	}

	const DAMAGED = "if (result.damaged) {";
	const FUTURE = "if (result.futureVersion !== undefined) {";
	const AFTER = "\n\t\tif (replaceAdopted) {";

	it("arms the same read-only lock for both, so the write refusal is already identical", () => {
		expect(between(DAMAGED, FUTURE)).toContain("this.futureLocked = true;");
		expect(between(FUTURE, AFTER)).toContain("this.futureLocked = true;");
	});

	it("but returns out of the damaged branch and falls through the future one", () => {
		const code = (region: string) => region.split(String.fromCharCode(10)).map((l) => l.trim());
		expect(code(between(DAMAGED, FUTURE))).toContain("return null;");
		expect(code(between(FUTURE, AFTER)).some((l) => l.startsWith("return"))).toBe(false);
	});

	it("and the adopt loop that fills the slide lists is downstream of both", () => {
		const adopt = persistenceSrc.indexOf("this.strokes.set(index, list);");
		expect(adopt, "the adopt loop moved; re-derive this file").toBeGreaterThan(-1);
		expect(adopt).toBeGreaterThan(persistenceSrc.indexOf(FUTURE));
	});
});

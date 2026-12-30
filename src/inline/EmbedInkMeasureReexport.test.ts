import { describe, expect, it } from "vitest";

import { codeOnly } from "../CodeOnly";
import * as measure from "./EmbedInkMeasure";
import embedRaw from "./EmbedInk.ts?raw";
import measureRaw from "./EmbedInkMeasure.ts?raw";

const MOVED = [
	"EmbedInkLineSource",
	"lineSources",
	"lineMemos",
	"lastBlockBoxes",
	"recordLines",
	"topInRoot",
	"lineHeightOf",
	"ROW_HOST",
	"rowsOf",
	"NOT_LINES",
	"lineStarts",
	"textNodes",
	"charTop",
	"NOT_SECTION",
	"notSection",
	"topBlocks",
	"HeldTops",
	"measureSpans",
] as const;

const FROM_EMBED = ["isNotColumn", "queueReplace"];

const FROM_ROOT = ["embedInkAnchor"];

const FROM_MEASURE = ["HeldTops", "holdBlankRoom", "holdsBlankRoom", "leadRoomOf", "lineMemos", "lineSources", "measureSpans", "releaseBlankRoom"];

const embedSrc = embedRaw.replace(/\r\n/g, "\n");
const measureSrc = measureRaw.replace(/\r\n/g, "\n");

function declarations(source: string, name: string): number {
	return source.match(new RegExp(`^(?:export )?(?:async )?(?:function|const|let|interface|type) ${name}\\b`, "gm"))?.length ?? 0;
}

function importedNames(source: string, from: string): string[] {
	const found = [...codeOnly(source).matchAll(new RegExp(`^import\\s+(?:type\\s+)?\\{([^}]*)\\}\\s+from\\s+"${from}";`, "gm"))];
	return found
		.flatMap((m) => m[1]!.split(","))
		.map((n) => n.trim().replace(/^type\s+/, ""))
		.filter(Boolean)
		.sort();
}

const asEl = (n: unknown) => n as unknown as HTMLElement;

describe("line measure lives in EmbedInkMeasure.ts", () => {
	it("loads with the new file imported first, and has nothing to measure for a root with no source", () => {
		const root = asEl({});
		expect(measure.measureSpans(root)).toBeNull();
		measure.lineSources.set(root, new Map());
		expect(measure.measureSpans(root)).toBeNull();
	});

	it("remembers each section of a root with its source, in the one shared map", () => {
		const root = asEl({});
		const first = asEl({});
		const second = asEl({});
		const source = { section: () => null, cached: () => null };
		measure.recordLines(root, first, source);
		measure.recordLines(root, second, source);
		expect([...(measure.lineSources.get(root)?.keys() ?? [])]).toEqual([first, second]);
		expect(measure.lineSources.get(root)?.get(first)).toBe(source);
		expect(measure.lineMemos.get(root)).toBeUndefined();
	});
});

describe("no declaration is left behind in EmbedInk.ts", () => {
	it("declares each moved name once in the new file and never in EmbedInk.ts", () => {
		expect(MOVED).toHaveLength(18);
		for (const name of MOVED) {
			expect(declarations(measureSrc, name), `${name} in EmbedInkMeasure.ts`).toBe(1);
			expect(declarations(embedSrc, name), `${name} in EmbedInk.ts`).toBe(0);
		}
	});

	it("matches a name exactly, not as the start of a longer one", () => {
		const text = "export const lineSources2 = 1;\nfunction rowsOf() {\n}\nexport interface HeldTops {\n}\n";
		expect(declarations(text, "lineSources")).toBe(0);
		expect(declarations(text, "rowsOf")).toBe(1);
		expect(declarations(text, "HeldTops")).toBe(1);
	});

	it("re-exports its two types by name from the new file, never with a star", () => {
		const text = codeOnly(embedSrc);
		expect(text).toMatch(/^export type \{[^}]*EmbedInkLineSource[^}]*HeldTops[^}]*\} from "\.\/EmbedInkMeasure";/m);
		expect(text).not.toMatch(/export\s*\*\s*from\s*["']\.\/EmbedInkMeasure/);
	});
});

describe("one door each way", () => {
	it("EmbedInkMeasure.ts takes exactly two names from EmbedInk.ts and one from EmbedInkRoot.ts", () => {
		const fromEmbed = importedNames(measureSrc, "\\./EmbedInk");
		expect(fromEmbed).toEqual([...FROM_EMBED].sort());
		expect(fromEmbed).toHaveLength(2);
		expect(importedNames(measureSrc, "\\./EmbedInkRoot")).toEqual(FROM_ROOT);
	});

	it("EmbedInk.ts takes exactly eight names from EmbedInkMeasure.ts", () => {
		const names = importedNames(embedSrc, "\\./EmbedInkMeasure");
		expect(names).toEqual([...FROM_MEASURE].sort());
		expect(names).toHaveLength(8);
	});
});

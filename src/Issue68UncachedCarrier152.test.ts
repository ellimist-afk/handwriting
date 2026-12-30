import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { installStandInGlobals, runCell, withPageId, type Cell, type World } from "../test/issue68/standIn152";

declare const process: { env: Record<string, string | undefined> };

installStandInGlobals();

const N = "Journal/Closed.md";
const X = "81ccfddc-5d6d-487f-bf79-3c4a62f41fa5";
const Y = "5e0c7a41-9b2d-4c8e-a6f3-2d71c9e08b54";
const M = "Journal/Closed copy.md";
const mText = (yamlOk: boolean) => `---\nhandwriting-page-id: ${X}\ntags: [journal${yamlOk ? "]" : ""}\n---\n# Closed copy\n\nThe same page, from another device.\n`;

const nEdited = async (w: World) => { await w.outsideWrite(N, withPageId(w.disk.files.get(N) ?? "", Y)); };

const CELLS: Record<string, Cell> = {
	unindexed: {
		oldId: X,
		steps: [
			{ name: "n-edited", does: `N's id line X -> Y by an outside write; 1 s later M arrives carrying X, not indexed`, act: async (w) => { await nEdited(w); await w.advance(1000); await w.arrive(M, mText(true), false); } },
			{ name: "m-indexed", does: "the index reaches M", act: async (w) => { w.index(M); } },
		],
		opened: [N, M],
	},
	"unindexed-control": {
		oldId: X,
		steps: [
			{ name: "n-edited", does: `N's id line X -> Y by an outside write; 1 s later M arrives carrying X, indexed`, act: async (w) => { await nEdited(w); await w.advance(1000); await w.arrive(M, mText(true), true); } },
			{ name: "m-indexed", does: "the index reaches M again", act: async (w) => { w.index(M); } },
		],
		opened: [N, M],
	},
	badyaml: {
		oldId: X,
		preStart: { path: M, text: mText(false), does: `${M} on disk carrying X, its frontmatter not parseable (a list left open)` },
		steps: [
			{ name: "n-edited", does: `N's id line X -> Y by an outside write; M stays unparseable`, act: nEdited },
			{ name: "m-fixed", does: "M's frontmatter fixed by an outside write, still carrying X", act: async (w) => { await w.outsideWrite(M, mText(true)); } },
		],
		opened: [N, M],
	},
	"badyaml-control": {
		oldId: X,
		preStart: { path: M, text: mText(false), does: `${M} on disk carrying X, its frontmatter not parseable (a list left open)` },
		steps: [
			{ name: "n-edited", does: `N's id line X -> Y by an outside write; 1 s later M's frontmatter fixed by an outside write, still carrying X`, act: async (w) => { await nEdited(w); await w.advance(1000); await w.outsideWrite(M, mText(true)); } },
			{ name: "m-fixed", does: "nothing more", act: async () => {} },
		],
		opened: [N, M],
	},
};

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date("2026-11-26T12:00:00Z")); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const READS: Record<string, Record<string, number>> = Object.fromEntries(Object.keys(CELLS).map((c) => [c, { [N]: c === "badyaml" ? 4 : 0, [M]: 4 }]));

it.skipIf(!process.env.JA_OUT)("1.5.2: a note leaving its id keeps that id's ink file under it while another note carries the id on disk, indexed or not", async () => {
	const out = process.env.JA_OUT ?? "";
	expect(out, "set JA_OUT to the evidence folder").toBeTruthy();
	const name = process.env.JA_CELL ?? "";
	const cell = CELLS[name];
	expect(cell, `JA_CELL is one of ${Object.keys(CELLS).join(", ")}`).toBeTruthy();
	if (!cell) return;
	const { red, problems, strokes } = await runCell(`uncached-${name}`, cell, { out, dump: process.env.JA_DUMP || `${out}/dump-151`, selfCheck: process.env.JA_SELFCHECK === "1" });
	expect(problems, "the plugin used a part of the app this stand-in does not have").toEqual([]);
	expect.soft(red, "the old id's ink file under its name at every list; nothing else moved").toEqual([]);
	if (process.env.JA_SELFCHECK !== "1") expect.soft(strokes, "the strokes each opened note reads: N none (badyaml a copy's four), M the old id's four").toEqual(READS[name]);
});

// Issue 68, the late carrier: at 1.5.2 a note's id is changed on disk after the census, and another note carrying the old id arrives after the move, or before.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { installStandInGlobals, runCell, withPageId, type Cell, type World } from "../test/issue68/standIn152";

declare const process: { env: Record<string, string | undefined> };

installStandInGlobals();

// P: the dump's note that is never opened, so its ink is not loaded. A: its id, with an ink file. B: a fresh id, no file.
const P = "Journal/Closed.md";
const A = "81ccfddc-5d6d-487f-bf79-3c4a62f41fa5";
const B = "5e0c7a41-9b2d-4c8e-a6f3-2d71c9e08b54";
// Q: a note carrying A that a sync brings in, P's text as the dump has it.
const Q = "Inbox/Arrived.md";

const pEdited = async (w: World) => { await w.outsideWrite(P, withPageId(w.disk.files.get(P) ?? "", B)); };
const qArrives = async (w: World) => { await w.arrive(Q, withPageId(w.disk.files.get(P) ?? "", A), true); };

const CELLS: Record<string, Cell> = {
	// Q is not there when P's 5 s wait ends; it arrives after the move.
	late: {
		oldId: A,
		steps: [
			{ name: "p-edited", does: "P's id line A -> B by an outside write, P not open", act: pEdited },
			{ name: "q-arrives", does: "Q arrives carrying A, indexed", act: qArrives },
		],
		opened: [P, Q],
	},
	// The same with Q first.
	qfirst: {
		oldId: A,
		steps: [
			{ name: "q-arrives", does: "Q arrives carrying A, indexed", act: qArrives },
			{ name: "p-edited", does: "P's id line A -> B by an outside write, P not open", act: pEdited },
		],
		opened: [P, Q],
	},
};

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date("2026-11-26T12:00:00Z")); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

// What each opened note reads at the end: P a copy of the old id's four strokes, Q the old id's four (qfirst: its clone's).
const READS: Record<string, Record<string, number>> = { late: { [P]: 4, [Q]: 4 }, qfirst: { [P]: 4, [Q]: 4 } };

// The dump lives outside the repo: the cell runs only with JA_OUT set.
it.skipIf(!process.env.JA_OUT)("1.5.2: a note's id changed on disk after the census, another note carrying the old id after or before: the old id's ink file stays under it", async () => {
	const out = process.env.JA_OUT ?? "";
	expect(out, "set JA_OUT to the evidence folder").toBeTruthy();
	const name = process.env.JA_CELL ?? "";
	const cell = CELLS[name];
	expect(cell, `JA_CELL is one of ${Object.keys(CELLS).join(", ")}`).toBeTruthy();
	if (!cell) return;
	const { red, problems, strokes } = await runCell(`latecarrier-${name}`, cell, { out, dump: process.env.JA_DUMP || `${out}/dump-151`, selfCheck: process.env.JA_SELFCHECK === "1" });
	expect(problems, "the plugin used a part of the app this stand-in does not have").toEqual([]);
	expect.soft(red, "the old id's ink file under its name at every list; nothing else moved").toEqual([]);
	if (process.env.JA_SELFCHECK !== "1") expect.soft(strokes, "the strokes each opened note reads: P and Q four each").toEqual(READS[name]);
});

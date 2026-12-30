import { afterAll, beforeAll, expect, it } from "vitest";
import type { Exported } from "./attachedInkExportPage";
import { KEYS, NOTE, opened, r2, RIGHT, ROW, shown, start, stop, write, type Ids, type Key } from "./attachedInkExportCells";

let file = "", free = "", ids: Ids = {}, right: Partial<Record<Key, number | null>> = {};
const FREE: Key[] = ["free", "up", "down"];
beforeAll(async () => {
	await start(); ({ json: file, made: ids } = await write(NOTE));
	const kept = JSON.parse(file) as { strokes: { id: string }[]; attachments: unknown[] };
	free = JSON.stringify({ ...kept, strokes: kept.strokes.filter((s) => FREE.some((k) => ids[k] === s.id)), attachments: [] });
	const places = await opened(NOTE, file, async (_page, ask) => shown(ask, KEYS, ids));
	right = Object.fromEntries(KEYS.map((k, i) => [k, places[i]]));
}, 240_000);
afterAll(stop);

const WAYS: { name: string; set?: object; by?: number; halfway: boolean }[] = [
	{ name: "rows read by hand", by: 442, halfway: false }, { name: "an export", set: {}, halfway: false },
	{ name: "the first rows read by hand", by: 20, halfway: true }, { name: "an export that stops halfway", set: { slow: 400 }, halfway: true }, { name: "an export that fails", set: { breaks: 3 }, halfway: true },
];
it.each([["on the word", ROW, KEYS], ["at the note's top", 0, KEYS], ["on the word, free ink alone", ROW, FREE]] as const)("the pane %s; an export, whole, stopped halfway or failed; a stroke written then; the note opened again: every stroke stands where it stands after the same rows were read by hand", async (name, row, list) => {
	const keys: Key[] = [...list], json = list === FREE ? free : file, off: Record<string, number[]> = {};
	for (const way of WAYS) {
		let id = "";
		const kept = await opened(NOTE, json, async (page, ask) => {
			if (row) await ask("jump", row);
			if (way.by) { await ask("readPast", way.by); await ask("jump", row || 5); }
			else {
				await ask("set", way.set);
				const e = await ask<Exported>("export", "svg", keys.map((k) => ids[k]!));
				expect(e.said, `what the console says, ${way.name}`).toEqual([way.halfway ? expect.stringMatching(/: (it takes too long|an error)$/) : expect.stringMatching(/^Handwriting: the rows down to line \d+ were read/)]);
			}
			id = (await ask<string[]>("pen", row ? ROW + 6 : 12, 1000))[0]!;
			await page.waitForTimeout(3000);
			return (await ask<string | null>("close"))!;
		});
		await opened(NOTE, kept, async (_page, ask) => {
			const at = await shown(ask, keys, ids), [stroke] = await ask<(number | null)[]>("screen", [id]);
			off[way.name] = [...at.map((y, i) => r2(y! - right[keys[i]!]!)), stroke!];
		});
	}
	console.log(`LOOK after an export, the pane ${name} | ${keys} off the places they were written at, and where the new stroke stands, px | ${JSON.stringify(off)}`);
	for (const way of WAYS) {
		const hand = off[WAYS.find((w) => w.by && w.halfway === way.halfway)!.name]!;
		expect(off[way.name]!.every((y, i) => Math.abs(y - hand[i]!) <= RIGHT), `${way.name}: ${off[way.name]} for ${hand} by hand`).toBe(true);
	}
}, 300_000);

it.each([["with free ink alone", FREE], ["with attached ink too", KEYS]] as const)("the pen put down right after the export, %s: the stroke lies where the pen was", async (name, list) => {
	await opened(NOTE, list === FREE ? free : file, async (_page, ask) => {
		const is = await ask<{ id: string; off: number[]; said: string[] }>("penAfter", 12, 1000);
		console.log(`LOOK the pen right after an export, ${name} | ${JSON.stringify(is)}`);
		expect(is.said, "what the console says").toEqual([expect.stringMatching(/^Handwriting: the rows down to line \d+ were read/)]);
		expect(is.off.every((d) => Math.abs(d) <= RIGHT), `how far it stands off the pen, px of the screen, right after it and a second later: ${is.off}`).toBe(true);
	});
}, 90_000);

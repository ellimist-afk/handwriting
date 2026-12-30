import { afterAll, beforeAll, expect, it } from "vitest";
import { asItStood, MOVED, NOTE, ROW, start, stop, TOP, walked, type Call, type Walked, type Way } from "./movedLineRig";
import type { Disk } from "./movedLinePage";

beforeAll(start, 180_000);
afterAll(() => stop());

const typed = async (ml: Call): Promise<void> => { await ml("rest", 1500); await ml("jump", TOP); await ml("type", TOP, "\nA line more"); await ml("rest", 3000); };
const inkOf = (d: Disk, id: string): string => Object.keys(d.ink).find((k) => k.endsWith(`/${id}.json`))!;
const theirs = (d: Disk): Disk => {
	const at = inkOf(d, d.ids[NOTE]!), page = JSON.parse(d.ink[at]!), s = page.strokes[0];
	return { ...d, ink: { ...d.ink, [at]: JSON.stringify({ ...page, strokes: [...page.strokes, { ...s, id: "theirs", lineAnchor: { ...s.lineAnchor } }] }) } };
};
const textOf = (d: Disk, now: (text: string) => string): Disk => ({ ...d, texts: { ...d.texts, [NOTE]: now(d.texts[NOTE]!) } });
const COPY = "0a1b2c3d-0000-4000-8000-000000000003", DROPPED = ": the note is as without a record";
const BETWEEN: { name: string; between: (d: Disk) => Disk; opens?: string; strokes: number }[] = [
	{ name: "this device's storage is gone", between: (d) => ({ ...d, local: {} }), strokes: 1 },
	{ name: "another device's ink file is there", between: theirs, strokes: 2 },
	{ name: "a word was changed far above", between: (d) => textOf(d, (t) => t.replace("Row 9 of", "Row nine of")), strokes: 1 },
	{ name: "a letter was changed far below", between: (d) => textOf(d, (t) => t.replace("Row 801 of", "Row 80I of")), strokes: 1 },
	{ name: "the note is a copy with a page of its own", opens: MOVED, strokes: 1,
		between: (d) => { const at = inkOf(d, d.ids[NOTE]!); return { ...d, texts: { ...d.texts, [MOVED]: d.texts[NOTE]! }, ids: { ...d.ids, [MOVED]: COPY }, ink: { ...d.ink, [at.replace(d.ids[NOTE]!, COPY)]: d.ink[at]!.replace(d.ids[NOTE]!, COPY) } }; } },
];
const pairs = BETWEEN.map(({ strokes, ...b }) => ({ name: b.name, strokes, kept: { ...b, more: 1, act: typed } as Way, bare: { ...b, name: `${b.name}, nothing kept on the device`, more: 1, act: typed, keepsNothing: true } as Way }));
const RENAMED: Way = { name: "the note renamed while the app was closed", more: 1, writes: 1, act: typed, opens: MOVED,
	between: (d) => { const { [NOTE]: text, ...texts } = d.texts, { [NOTE]: id, ...ids } = d.ids; return { ...d, texts: { ...texts, [MOVED]: text! }, ids: { ...ids, [MOVED]: id! } }; } };
const NARROW: Way = { name: "the pane narrower at the next start", more: 1, act: typed, width: 620 };
const tenRows = async (ml: Call): Promise<void> => { await ml("rest", 1500); await ml("jump", TOP); await ml("type", TOP, "\nA line more".repeat(10)); await ml("rest", 3000); await ml("jump", ROW + 10); };
const inNarrow = (name: string, typedAt: number, after: (ml: Call) => Promise<unknown>): Way => ({ name: `ten rows typed ${name}`, typedAt, more: 10, act: (ml) => ml("rest", 1500), then: { more: 10, act: async (ml) => { await tenRows(ml); await after(ml); } } });
const TYPED_NARROW = [
	inNarrow("in the wide pane", 900, async () => {}),
	inNarrow("in a narrow pane", 620, async () => {}),
	inNarrow("in a narrow pane, and one more stroke there", 620, async (ml) => { await ml("pen", ROW + 16); await ml("rest", 1500); }),
	inNarrow("in a narrow pane, and the pane wide again", 620, (ml) => ml("wide", 900)),
];
const walk = walked([...pairs.flatMap((p) => [p.kept, p.bare]), RENAMED, NARROW]), narrowed = walked(TYPED_NARROW);

it.each(pairs)(`$name${DROPPED}`, async ({ kept, bare, strokes }) => {
	const seen = (w: Walked) => ({ end: w.end, opened: w.again.opened, scrolled: w.again.scrolled, read: w.again.read, file: w.again.file, strokes: w.again.strokes, untouched: w.again.untouched, writes: w.again.writes });
	const w = await walk(kept), without = await walk(bare);
	expect([w.records, without.records], "premise: a record on the one, none on the other").toEqual([1, 0]);
	expect.soft(seen(w)).toEqual(seen(without));
	expect.soft([w.again.strokes, w.again.untouched, w.again.writes], "every stroke is there, and opening and reading wrote nothing").toEqual([strokes + 1, true, 0]);
}, 220_000);

it("the note renamed while the app was closed: the stroke stands where it stood", async () => asItStood(await walk(RENAMED), RENAMED), 220_000);

it("the pane narrower at the next start: nothing is lost and nothing is written", async () => {
	const w = await walk(NARROW);
	expect([w.again.strokes, w.again.untouched, w.again.writes]).toEqual([2, true, 0]);
}, 220_000);

it.each(TYPED_NARROW)("$name: nothing is lost, and opening the note writes nothing", async (way) => {
	const w = await narrowed(way);
	expect([w.again.strokes, w.again.untouched, w.again.writes]).toEqual([way === TYPED_NARROW[2] ? 3 : 2, true, 0]);
}, 220_000);

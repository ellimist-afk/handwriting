import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PageStore, contentStamp } from "./PageStore";
import { FakeAdapter } from "./FakeAdapter";
import { resetForks } from "./ForkResolution";
import { computeBBox } from "../ink/Stroke";
import { emptyPage, parsePage, serializePage, type PageData } from "../model/PageData";
import { lookups, runFind } from "../../test/recover/findHarness";

const F = ".handwriting";
const T = F + "/trash";
const P = "11111111-2222-3333-4444-555555555555";
const file = (id: string) => F + "/" + id + ".json";
const LIVE = file(P);
const CARRIER = LIVE + ".flush";
const X: Record<string, number> = { base: 20, here: 50, landed: 140, other: 200, "peer-only": 290 };
const ink = (id: string) => {
	const x = X[id]!;
	const points = [
		{ x, y: 15, pressure: 0.5, t: 0 },
		{ x: x + 8, y: 23, pressure: 0.75, t: 16 },
	];
	return { id, points, bbox: computeBBox(points, 2), tool: "pen" as const, color: "#123456", width: 2, createdAt: 101 };
};
const note = (names: string[]): PageData => ({ ...emptyPage(P), surface: "inline" as const, strokes: names.map(ink) });
const ids = (xs: readonly { id: string }[] = []) => xs.map((x) => x.id);
const carrier = (base: string, page: PageData): string =>
	`{"flushBase":${JSON.stringify(contentStamp(base))},"flushInFlight":[],"page":${serializePage(page)}}`;
const A = serializePage(note(["base"]));
const THEIRS = carrier(serializePage(note(["other"])), note(["other", "peer-only"]));

class Disk extends FakeAdapter {
	onRename: ((from: string, to: string) => void) | null = null;
	onRenamed: ((from: string, to: string) => void) | null = null;
	constructor() {
		super();
		this.dirs.add(F);
		this.dirs.add(T);
		this.refuseRenameOntoFile = true;
	}
	async list(folder: string) {
		if (!(await this.exists(folder))) throw Object.assign(new Error("ENOENT " + folder), { code: "ENOENT" });
		return {
			files: [...this.files.keys()].filter((p) => p.slice(0, p.lastIndexOf("/")) === folder),
			folders: [...this.dirs].filter((p) => p.slice(0, p.lastIndexOf("/")) === folder),
		};
	}
	override async rename(from: string, to: string): Promise<void> {
		this.onRename?.(from, to);
		await super.rename(from, to);
		this.onRenamed?.(from, to);
	}
}
const store = (d: Disk) => new PageStore({ vault: { adapter: d } } as never, F, () => Date.now());
const hasPointAt = (d: Disk, x: number) =>
	[...d.files.values()].some((raw) => {
		const page = raw.startsWith('{"flushBase"') ? JSON.stringify((JSON.parse(raw) as { page: unknown }).page) : raw;
		return parsePage(page, P).data.strokes.some((s) => s.points[0]?.x === x);
	});
async function rows(d: Disk) {
	const result = await runFind(d as never, [F, "handwriting"], lookups({ [P]: ["Plans.md"] }));
	return result.rows.map((r) => ({ path: r.path, kind: r.kind, count: r.strokes }));
}
async function theirsKept(d: Disk) {
	expect(hasPointAt(d, X["peer-only"]!), "the incoming stroke is in some file").toBe(true);
	const holders = [...d.files].filter(([, raw]) => raw.includes('"peer-only"')).map(([p]) => p);
	expect((await rows(d)).some((r) => holders.includes(r.path)), "Recover ink lists a file holding the incoming stroke").toBe(true);
}

beforeEach(() => {
	vi.stubGlobal("window", globalThis);
	vi.useFakeTimers();
	vi.setSystemTime(1797818400000);
	resetForks();
	vi.spyOn(console, "warn").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
	resetForks();
	vi.clearAllTimers();
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

for (const what of ["another device's carrier", "nothing"] as const)
	it("a landed save that covers this session's carrier, with " + what + " arriving on the carrier's name, takes away only this session's", async () => {
		const d = new Disk();
		const pages = store(d);
		d.externalWrite(LIVE, A);
		await pages.load(P);
		pages.schedule(P, note(["base", "here"]));
		pages.flushDispatch();
		const ours = d.files.get(CARRIER);
		expect(ours, "premise: this session's carrier is on the disk").toBeDefined();
		let hits = 0;
		d.onRenamed = (a, b) => {
			if (what === "nothing" || b !== LIVE || !a.endsWith(".tmp")) return;
			hits++;
			d.externalWrite(CARRIER, THEIRS);
		};
		for (let i = 0; i < 20; i++) await vi.advanceTimersByTimeAsync(1);
		d.onRenamed = null;

		expect(ids(parsePage(d.files.get(LIVE)!, P).data.strokes), "premise: the save landed").toEqual(["base", "here"]);
		if (what === "nothing") {
			expect([...d.files.keys()], "this session's carrier goes, as before").toEqual([LIVE]);
			return;
		}
		expect(hits).toBe(1);
		expect(d.files.get(CARRIER), "the other device's carrier is on the disk byte for byte").toBe(THEIRS);
		await theirsKept(d);
		const named: string[] = [];
		const next = store(d);
		next.onFlushKeptAside = (_id, keptAs) => named.push(keptAs);
		expect(ids((await next.load(P))?.data.strokes), "the note's own ink").toEqual(["base", "here"]);
		expect(named, "the next open names the incoming carrier's page once").toHaveLength(1);
		await theirsKept(d);
	});

type Arm = { name: string; lay: (d: Disk) => void; live: string[] };
const arms: Arm[] = [
	{
		name: "the live file already holds the carrier's page",
		lay: (d) => {
			const page = note(["base", "here"]);
			d.externalWrite(LIVE, serializePage(parsePage(serializePage(page), P).data));
			d.externalWrite(CARRIER, carrier(A, page));
		},
		live: ["base", "here"],
	},
	{
		name: "the carrier was built on other bytes and is kept aside",
		lay: (d) => {
			d.externalWrite(LIVE, A);
			d.externalWrite(CARRIER, carrier(serializePage(note(["landed"])), note(["here"])));
		},
		live: ["base"],
	},
	{
		name: "a page lands at the live name during the promote and the carrier is kept aside",
		lay: (d) => {
			d.externalWrite(LIVE, A);
			d.externalWrite(CARRIER, carrier(A, note(["base", "here"])));
			let landed = false;
			d.onRename = (a, b) => {
				if (landed || b !== LIVE || !a.endsWith(".json.tmp")) return;
				landed = true;
				d.externalWrite(LIVE, serializePage(note(["landed"])));
			};
		},
		live: ["landed"],
	},
	{
		name: "the carrier's page is promoted",
		lay: (d) => {
			d.externalWrite(LIVE, A);
			d.externalWrite(CARRIER, carrier(A, note(["here"])));
		},
		live: ["here"],
	},
];

for (const arm of arms)
	for (const what of ["another device's carrier", "nothing"] as const)
		it("an open's flush recovery, " + arm.name + ", with " + what + " arriving after its read of the carrier", async () => {
			const d = new Disk();
			arm.lay(d);
			const pages = store(d);
			const read = d.files.get(CARRIER)!;
			let hits = 0;
			const parse = pages.parseCarrier.bind(pages);
			pages.parseCarrier = (text, pageId) => {
				const parsed = parse(text, pageId);
				if (what !== "nothing" && !hits && text === read) {
					hits++;
					d.externalWrite(CARRIER, THEIRS);
				}
				return parsed;
			};
			const loaded = await pages.load(P);
			d.onRename = null;

			expect(loaded?.damaged ?? false, "the open is not locked").toBe(false);
			expect(ids(parsePage(d.files.get(LIVE)!, P).data.strokes), "premise: the recovery ran as it does").toEqual(arm.live);
			expect(hasPointAt(d, X.here!), "the carrier's own stroke is in some file").toBe(true);
			if (what === "nothing") {
				expect(d.files.has(CARRIER), "the carrier this open read goes, as before").toBe(false);
				return;
			}
			expect(hits).toBe(1);
			expect(d.files.get(CARRIER), "the other device's carrier is on the disk byte for byte").toBe(THEIRS);
			await theirsKept(d);
		});

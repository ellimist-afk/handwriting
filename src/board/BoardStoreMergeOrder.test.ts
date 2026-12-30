import { describe, expect, it } from "vitest";
import { BoardStore, boardAlternates, unionPages, type BoardStoreHost } from "./BoardStore";
import { BoardInkHistory, recordCut } from "./BoardInkHistory";
import { parsePage, serializePage, type PageData } from "../model/PageData";
import type { InkStroke } from "../ink/Stroke";

const path = "B.canvas";

type Mode = "rows" | "whole" | "resave";
type Flip = { step: number; dev: string; pair: [string, string] };

function world(mode: Mode, idA: string, idB: string) {
	let clock = 0;
	const tick = () => ++clock;
	let sn = 0;
	let colour = 0x100000;
	const cloud = {
		files: new Map<string, { bytes: string | null; t: number }>(),
		rows: new Map<string, { v: string | null; t: number }>(),
		whole: { owners: {} as Record<string, string>, released: {} as Record<string, true>, t: 0 },
	};

	function device(name: string, idName: string) {
		const files = new Map<string, PageData>();
		const fileT = new Map<string, number>();
		const owners: Record<string, string> = {};
		const released: Record<string, true> = {};
		const rowT = new Map<string, number>();
		let snap = { owners: {} as Record<string, string>, released: {} as Record<string, true> };
		let settingsT = 0;
		let lastSync = 0;
		let made = 0;
		let handle = 0;
		const stampSettings = (real = true) => {
			if (mode !== "rows") {
				const differs = JSON.stringify(owners) !== JSON.stringify(snap.owners) || JSON.stringify(released) !== JSON.stringify(snap.released);
				if (real || differs) settingsT = tick();
			} else {
				for (const k of new Set([...Object.keys(owners), ...Object.keys(snap.owners)])) if (owners[k] !== snap.owners[k]) rowT.set("o:" + k, tick());
				for (const k of new Set([...Object.keys(released), ...Object.keys(snap.released)])) if (released[k] !== snap.released[k]) rowT.set("r:" + k, tick());
			}
			snap = { owners: { ...owners }, released: { ...released } };
		};
		const write = (id: string, page: PageData) => {
			files.set(id, page);
			fileT.set(id, tick());
		};
		const host: BoardStoreHost = {
			owners: () => owners,
			released: () => released,
			saveOwners: stampSettings,
			newId: () => `${idName}${made++ || ""}.board`,
			load: async (id) => {
				const data = files.get(id);
				return data ? { data } : null;
			},
			schedule: (id, page) => write(id, page),
			saveNow: async (id, page) => write(id, page),
			landed: () => true,
			listIds: async () => [...files.keys()],
			remove: async (id) => {
				const had = files.delete(id);
				if (had) fileT.set(id, tick());
				return had;
			},
			exists: (p) => p === path,
			setTimer: () => ++handle,
			clearTimer: () => undefined,
			notice: () => undefined,
		};
		const store = new BoardStore(host);
		const boardStub = { history: { data: [{}], current: 0 }, undo: () => undefined, redo: () => undefined };
		const apply = (next: readonly InkStroke[], removed: readonly string[]) => store.commit(path, next, removed);
		const current = () => store.strokes(path);
		const history = new BoardInkHistory(boardStub as never, apply, current, () => store.cuts(path));
		const ids = () => current().map((s) => s.id);

		function push() {
			stampSettings(mode === "resave");
			for (const [id, t] of fileT) {
				if (t <= lastSync) continue;
				const prior = cloud.files.get(id);
				if (prior && prior.t >= t) continue;
				const page = files.get(id);
				cloud.files.set(id, { bytes: page ? serializePage(page) : null, t });
			}
			if (mode === "rows") {
				for (const [k, t] of rowT) {
					if (t <= lastSync) continue;
					const prior = cloud.rows.get(k);
					if (prior && prior.t >= t) continue;
					const id = k.slice(2);
					cloud.rows.set(k, { v: k.startsWith("o:") ? owners[id] ?? null : released[id] ? "1" : null, t });
				}
			} else if (settingsT > lastSync && settingsT > cloud.whole.t) {
				cloud.whole = { owners: { ...owners }, released: { ...released }, t: settingsT };
			}
		}
		function pull() {
			for (const [id, e] of cloud.files) {
				if (e.t <= (fileT.get(id) ?? 0)) continue;
				if (e.bytes === null) files.delete(id);
				else files.set(id, parsePage(e.bytes, id).data);
				fileT.set(id, e.t);
			}
			if (mode === "rows") {
				for (const [k, e] of cloud.rows) {
					if (e.t <= (rowT.get(k) ?? 0)) continue;
					const id = k.slice(2);
					if (k.startsWith("o:")) {
						if (e.v === null) delete owners[id];
						else owners[id] = e.v;
					} else if (e.v === null) delete released[id];
					else released[id] = true;
					rowT.set(k, e.t);
				}
			} else if (cloud.whole.t > settingsT) {
				for (const k of Object.keys(owners)) delete owners[k];
				Object.assign(owners, cloud.whole.owners);
				for (const k of Object.keys(released)) delete released[k];
				Object.assign(released, cloud.whole.released);
				settingsT = cloud.whole.t;
			}
			snap = { owners: { ...owners }, released: { ...released } };
			lastSync = clock;
		}
		return { name, store, history, current, ids, apply, push, pull };
	}

	const stroke = (dev: string): InkStroke => {
		const n = ++sn;
		return { id: `${dev}${n}`, tool: "pen", color: "#000000", width: 2, createdAt: n, points: [{ x: n * 3, y: 0, pressure: 0.5, t: 0 }, { x: n * 3 + 10, y: 5, pressure: 0.5, t: 8 }] } as unknown as InkStroke;
	};
	return { A: device("A", idA), B: device("B", idB), stroke, nextColour: () => "#" + (++colour).toString(16) };
}

type Dev = ReturnType<typeof world>["A"];

async function run(mode: Mode, bLower: boolean, steps: readonly string[]) {
	const w = world(mode, bLower ? "z" : "a", bLower ? "a" : "z");
	const devs: Record<string, Dev> = { A: w.A, B: w.B };
	for (const d of Object.values(devs)) {
		await d.store.open(path);
		d.history.wrap();
	}
	const flips: Flip[] = [];
	const reopen = async (d: Dev, i: number, sync: boolean) => {
		await d.store.flush(path);
		const before = d.ids();
		d.store.close(path);
		if (sync) {
			d.push();
			d.pull();
		}
		await d.store.open(path);
		const pos = new Map(d.ids().map((id, k) => [id, k] as const));
		for (let x = 0; x < before.length; x++) {
			for (let y = x + 1; y < before.length; y++) {
				const p = pos.get(before[x]!);
				const q = pos.get(before[y]!);
				if (p !== undefined && q !== undefined && p > q) flips.push({ step: i, dev: d.name, pair: [before[x]!, before[y]!] });
			}
		}
	};
	for (const [i, step] of steps.entries()) {
		const [who, what] = step.split(":") as [string, string];
		const d = devs[who]!;
		const before = d.current().slice();
		const k = Number(what.replace(/\D/g, "") || "0");
		const target = before.length ? before[k % before.length]! : undefined;
		const edit = (after: InkStroke[], removed: string[]) => {
			if (d.store.locked(path)) return;
			d.apply(after, removed);
			if (d.current() !== before) d.history.record(before, d.current().slice());
		};
		if (what === "draw") edit([...before, w.stroke(who)], []);
		else if (what.startsWith("erase") && target) edit(before.filter((s) => s !== target), [target.id]);
		else if (what.startsWith("move") && target) edit(before.map((s) => (s === target ? { ...s, points: s.points.map((p) => ({ ...p, x: p.x + 1 })) } : s)), [target.id]);
		else if (what.startsWith("recolour") && target) edit(before.map((s) => (s === target ? { ...s, color: w.nextColour() } : s)), [target.id]);
		else if (what.startsWith("cut") && target) {
			const pieces = [{ ...target, id: `${target.id}L`, points: target.points.slice(0, 1) }, { ...target, id: `${target.id}R`, points: target.points.slice(1) }];
			if (!d.store.locked(path)) d.store.cuts(path).set(target.id, recordCut(target, pieces));
			edit(before.flatMap((s) => (s === target ? pieces : [s])), [target.id]);
		} else if (what === "undo") d.history.toolbar("undo");
		else if (what === "sync") await reopen(d, i, true);
		else if (what === "reopen") await reopen(d, i, false);
	}
	for (let r = 0; r < 4; r++) {
		await reopen(w.A, steps.length + r * 2, true);
		await reopen(w.B, steps.length + r * 2 + 1, true);
	}
	return { flips, a: w.A.ids(), b: w.B.ids() };
}

const LISTS: Record<string, readonly string[]> = {
	"a recoloured and moved stroke (seed1306)": ["A:draw", "B:draw", "A:draw", "B:draw", "B:draw", "B:draw", "A:recolour0", "B:sync", "B:recolour1", "B:move1", "A:sync", "A:undo"],
	"a cut stroke": ["A:draw", "B:draw", "A:draw", "B:draw", "B:draw", "B:draw", "A:recolour0", "B:sync", "B:cut1", "A:sync", "A:undo"],
	"an erase then undo": ["A:draw", "B:draw", "A:draw", "B:draw", "B:draw", "B:draw", "A:recolour0", "B:sync", "B:recolour1", "B:erase1", "B:undo", "A:sync", "A:undo"],
};

const cases = Object.keys(LISTS).flatMap((list) => (["resave", "rows", "whole"] as const).flatMap((mode) => [[list, mode, "A lower"], [list, mode, "B lower"]] as const));

describe("board merge order", () => {
	it.each(cases)("%s, settings %s, %s: every pair a device showed keeps its order, and both devices end alike", async (list, mode, ids) => {
		const r = await run(mode, ids === "B lower", LISTS[list]!);
		expect.soft(r.flips).toEqual([]);
		expect.soft(r.b).toEqual(r.a);
	});

	it.each([["x", "y"], ["y", "x"]])("two pages that hold one pair in different orders: the lower id's order wins (%s before %s)", (first, second) => {
		const page = (id: string, order: readonly string[]): PageData => parsePage(JSON.stringify({
			schemaVersion: 1, pageId: id, textBoxes: [], images: [],
			strokes: order.map((s) => ({ id: s, tool: "pen", color: "#000000", width: 2, createdAt: s.charCodeAt(0), points: [{ x: s.charCodeAt(0), y: 0, pressure: 0.5, t: 0 }, { x: s.charCodeAt(0) + 5, y: 5, pressure: 0.5, t: 8 }] })),
		}), id).data;
		const strokes = (pages: PageData[]) => unionPages(pages).strokes.map((s) => s.id);
		expect(strokes([page("a.board", [first, second]), page("z.board", [second, first])])).toEqual([first, second]);
	});

	it.each([["stale", "own"], ["own", "stale"]])("a conflict copy and its stale alias: the %s page at the lower id, the device's order stays", (lower) => {
		const stroke = (id: string, colour: string, x: number) => ({ id, tool: "pen", color: colour, width: 2, createdAt: x, points: [{ x, y: 0, pressure: 0.5, t: 0 }, { x: x + 5, y: 5, pressure: 0.5, t: 8 }] });
		const page = (id: string, strokes: readonly object[]): PageData =>
			parsePage(JSON.stringify({ schemaVersion: 1, pageId: id, textBoxes: [], images: [], strokes }), id).data;
		const [staleId, ownId] = lower === "stale" ? ["a.board", "z.board"] : ["z.board", "a.board"];
		const stale = page(staleId, [stroke("x", "#000007", 10), stroke("y", "#000000", 30)]);
		const copy = boardAlternates(stale.strokes[0]!)[0]!;
		const own = page(ownId, [stroke("x", "#000003", 10), stroke(copy, "#000007", 10), stroke("y", "#000000", 30)]);
		const pages = [stale, own].sort((p, q) => (p.pageId < q.pageId ? -1 : 1));
		expect(unionPages(pages).strokes.map((s) => s.id)).toEqual(["x", copy, "y"]);
	});
});

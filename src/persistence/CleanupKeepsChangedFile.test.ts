import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PageStore } from "./PageStore";
import { FakeAdapter } from "./FakeAdapter";
import { resetForks } from "./ForkResolution";
import { computeBBox } from "../ink/Stroke";
import { emptyPage, parsePage, serializePage } from "../model/PageData";
import { lookups, runFind } from "../../test/recover/findHarness";

const F = ".handwriting";
const T = F + "/trash";
const P = "11111111-2222-3333-4444-555555555555";
const file = (id: string) => F + "/" + id + ".json";
const X: Record<string, number> = { base: 20, here: 50, "other-device": 50, "peer-only": 290, newest: 360 };
const ink = (id: string) => {
	const x = X[id]!;
	const points = [
		{ x, y: 15, pressure: 0.5, t: 0 },
		{ x: x + 8, y: 23, pressure: 0.75, t: 16 },
	];
	return { id, points, bbox: computeBBox(points, 2), tool: "pen" as const, color: "#123456", width: 2, createdAt: 101 };
};
const note = (names: string[]) => ({ ...emptyPage(P), surface: "inline" as const, strokes: names.map(ink) });
const ids = (xs: readonly { id: string }[] = []) => xs.map((x) => x.id);

class Disk extends FakeAdapter {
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
}
const store = (d: Disk) => new PageStore({ vault: { adapter: d } } as never, F, () => Date.now());
const reopen = async (d: Disk) => (await store(d).load(P))?.data;
const pathsFor = (d: Disk, token: string) => [...d.files].filter(([, raw]) => raw.includes('"' + token + '"')).map(([p]) => p);
const hasPointAt = (d: Disk, x: number) =>
	[...d.files.values()].some((raw) => parsePage(raw, P).data.strokes.some((s) => s.points[0]?.x === x));
async function rows(d: Disk) {
	const result = await runFind(d as never, [F, "handwriting"], lookups({ [P]: ["Plans.md"] }));
	return result.rows.map((r) => ({ path: r.path, kind: r.kind, count: r.strokes }));
}

beforeEach(() => {
	vi.stubGlobal("window", globalThis);
	vi.useFakeTimers();
	vi.setSystemTime(1797818400000);
	resetForks();
});
afterEach(() => {
	resetForks();
	vi.clearAllTimers();
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

const stamp = 1797818312345;
async function fromPeer() {
	const peer = new Disk();
	const pages = store(peer);
	peer.externalWrite(file(P), serializePage(note(["base"])));
	await pages.load(P);
	peer.externalWrite(file(P), serializePage(note(["base", "peer-only"])));
	peer.mtimes.set(file(P), stamp);
	await pages.saveNow(P, note(["base", "other-device"]));
	const found = pathsFor(peer, "peer-only");
	expect(found).toHaveLength(1);
	const path = found[0]!;
	expect(path).toContain(".conflict-");
	const raw = peer.files.get(path)!;
	expect(ids(parsePage(raw, P).data.strokes)).toEqual(["base", "peer-only"]);
	return { path, raw };
}

for (const when of ["before", "during", "after"] as const)
	it("a conflict copy from another device that arrives " + when + " a note save is kept and listed", async () => {
		const peer = await fromPeer();
		const d = new Disk();
		const pages = store(d);
		d.externalWrite(file(P), serializePage(note(["base"])));
		d.mtimes.set(file(P), stamp);
		await pages.load(P);
		let hits = 0;
		const deliver = () => {
			hits++;
			d.externalWrite(peer.path, peer.raw);
			d.log.push("sync writes peer-only to " + peer.path);
			expect(pathsFor(d, "peer-only")).toEqual([peer.path]);
		};
		const rename = d.rename.bind(d);
		d.rename = async (a, b) => {
			await rename(a, b);
			if (when === "during" && b === file(P) && a.endsWith(".tmp")) deliver();
		};
		if (when === "before") deliver();
		await pages.saveNow(P, note(["base", "here"]));
		if (when === "after") deliver();

		const cold = await reopen(d);
		const listed = await rows(d);
		const holders = pathsFor(d, "peer-only");
		expect(hits).toBe(1);
		expect(ids(cold?.strokes)).toEqual(["base", "here"]);
		expect(hasPointAt(d, 290), "the incoming stroke is in some file").toBe(true);
		expect([...d.files.values()].includes(peer.raw), "the incoming copy is on the disk byte for byte").toBe(true);
		expect(listed.some((r) => holders.includes(r.path)), "Recover ink lists the file holding the incoming stroke").toBe(true);
	});

for (const when of ["before", "during", "after"] as const)
	it("an unfinished save that sync replaces " + when + " the note opens is kept and listed", async () => {
		const d = new Disk();
		const pages = store(d);
		const legacy = pages.tmpFor(file(P));
		const old = serializePage(note(["base"]));
		const fresh = serializePage(note(["base", "newest"]));
		d.externalWrite(file(P), old);
		d.externalWrite(legacy, old);
		let hits = 0;
		const deliver = (point: string) => {
			hits++;
			d.externalWrite(legacy, fresh);
			d.log.push("sync writes newest to " + legacy + " " + point);
			expect(pathsFor(d, "newest")).toEqual([legacy]);
		};
		const read = d.read.bind(d);
		d.read = async (path) => {
			const raw = await read(path);
			if (path === legacy && when === "during" && !hits && raw === old) deliver("as the read returns the old bytes");
			return raw;
		};
		if (when === "before") deliver("before the open");
		await pages.load(P);
		if (!hits) deliver("after the open");

		const again = await reopen(d);
		const listed = await rows(d);
		const holders = pathsFor(d, "newest");
		expect(hits).toBe(1);
		expect(hasPointAt(d, 360), "the incoming stroke is in some file").toBe(true);
		expect([...d.files.values()].includes(fresh), "the incoming save is on the disk byte for byte").toBe(true);
		const inPlace = ids(again?.strokes).includes("newest");
		expect(inPlace || listed.some((r) => holders.includes(r.path)), "the incoming stroke is in place or in a file Recover ink lists").toBe(true);
	});

it("a save with no file changed under it leaves the note's file and nothing else", async () => {
	const d = new Disk();
	const pages = store(d);
	d.externalWrite(file(P), serializePage(note(["base"])));
	await pages.load(P);
	await pages.saveNow(P, note(["base", "here"]));
	await pages.saveNow(P, note(["base", "here", "other-device"]));

	expect([...d.files.keys()]).toEqual([file(P)]);
	expect(ids((await reopen(d))?.strokes)).toEqual(["base", "here", "other-device"]);
	expect(d.log.filter((l) => l.startsWith("remove "))).toHaveLength(2);
});

it("an unfinished save equal to the note's ink is still settled on open, with no copy kept", async () => {
	const d = new Disk();
	const pages = store(d);
	const legacy = pages.tmpFor(file(P));
	const old = serializePage(note(["base"]));
	d.externalWrite(file(P), old);
	d.externalWrite(legacy, old);
	const loaded = await pages.load(P);

	expect(ids(loaded?.data.strokes)).toEqual(["base"]);
	expect([...d.files.keys()]).toEqual([file(P)]);
	expect(d.files.get(file(P))).toBe(old);
	expect(await rows(d)).toEqual([]);
});

for (const when of ["with no file arriving", "as another device's copy arrives under the same name"] as const)
	it("an id move " + when + " never takes away bytes it did not read", async () => {
		const OLD = "aaaaaaaa-2222-3333-4444-555555555555";
		const d = new Disk();
		const pages = store(d);
		const mine = serializePage({ ...note(["base", "here"]), pageId: OLD });
		const theirs = serializePage({ ...note(["base", "peer-only"]), pageId: OLD });
		d.externalWrite(file(OLD), mine);
		d.mtimes.set(file(OLD), stamp);
		const copy = F + "/" + P + ".conflict-" + stamp + ".json";
		let hits = 0;
		const rename = d.rename.bind(d);
		d.rename = async (a, b) => {
			await rename(a, b);
			if (when !== "with no file arriving" && b === file(P)) {
				hits++;
				expect(d.files.get(copy), "the move's own copy is under the shared name").toBe(mine);
				d.externalWrite(copy, theirs);
				d.log.push("sync writes peer-only to " + copy);
			}
		};
		const kept = await pages.keepAsideUnder(OLD, P);

		expect(kept.kind).toBe("moved");
		expect(ids((await reopen(d))?.strokes)).toEqual(["base", "here"]);
		if (when === "with no file arriving") {
			expect([...d.files.keys()]).toEqual([file(P)]);
			return;
		}
		expect(hits).toBe(1);
		expect(hasPointAt(d, 290), "the incoming stroke is in some file").toBe(true);
		expect(d.files.get(copy), "the incoming copy is on the disk byte for byte").toBe(theirs);
		const listed = await rows(d);
		expect(listed.some((r) => r.path === copy), "Recover ink lists the file holding the incoming stroke").toBe(true);
	});

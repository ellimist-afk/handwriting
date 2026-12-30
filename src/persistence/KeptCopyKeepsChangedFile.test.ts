import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PageStore, WRITE_RETRY_MS } from "./PageStore";
import { FakeAdapter } from "./FakeAdapter";
import { resetForks } from "./ForkResolution";
import { computeBBox } from "../ink/Stroke";
import { emptyPage, parsePage, serializePage, type PageData } from "../model/PageData";
import { lookups, runFind } from "../../test/recover/findHarness";

const F = ".handwriting";
const T = F + "/trash";
const P = "11111111-2222-3333-4444-555555555555";
const OLD = "aaaaaaaa-2222-3333-4444-555555555555";
const file = (id: string) => F + "/" + id + ".json";
const X: Record<string, number> = { base: 20, here: 50, landed: 140, "peer-only": 290 };
const ink = (id: string) => {
	const x = X[id]!;
	const points = [
		{ x, y: 15, pressure: 0.5, t: 0 },
		{ x: x + 8, y: 23, pressure: 0.75, t: 16 },
	];
	return { id, points, bbox: computeBBox(points, 2), tool: "pen" as const, color: "#123456", width: 2, createdAt: 101 };
};
const note = (names: string[]): PageData => ({ ...emptyPage(P), surface: "inline" as const, strokes: names.map(ink) });
const boxed = (names: string[], x = 10): PageData => ({ ...note(names), textBoxes: [{ id: "box-1", x, y: 40, width: 120, z: 1 }] });
const recoloured = (page: PageData, id: string): PageData => ({ ...page, strokes: page.strokes.map((s) => (s.id === id ? { ...s, color: "#cc0000" } : s)) });
const ids = (xs: readonly { id: string }[] = []) => xs.map((x) => x.id);

class Disk extends FakeAdapter {
	onRename: ((from: string, to: string) => void) | null = null;
	onRenamed: ((from: string, to: string) => void) | null = null;
	readFailsOnce = new Set<string>();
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
	override async read(path: string): Promise<string> {
		if (this.readFailsOnce.delete(path)) throw Object.assign(new Error("EBUSY injected read " + path), { code: "EBUSY" });
		return super.read(path);
	}
	override async rename(from: string, to: string): Promise<void> {
		this.onRename?.(from, to);
		await super.rename(from, to);
		this.onRenamed?.(from, to);
	}
}
const store = (d: Disk) => new PageStore({ vault: { adapter: d } } as never, F, () => Date.now());
const reopen = async (d: Disk) => (await store(d).load(P))?.data;
const pathsFor = (d: Disk, token: string) => [...d.files].filter(([, raw]) => raw.includes('"' + token + '"')).map(([p]) => p);
async function rows(d: Disk) {
	const result = await runFind(d as never, [F, "handwriting"], lookups({ [P]: ["Plans.md"] }));
	return result.rows.map((r) => ({ path: r.path, kind: r.kind, count: r.strokes }));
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

const stamp = 1797818312345;
const aside = F + "/" + P + ".conflict-" + stamp + ".json";

async function loaded(first: PageData) {
	const d = new Disk();
	const pages = store(d);
	d.externalWrite(file(P), serializePage(first));
	d.mtimes.set(file(P), stamp);
	await pages.load(P);
	return { d, pages };
}

const theirsF1: [string, () => PageData][] = [
	["a text box moved", () => boxed(["base"], 300)],
	["a stroke recoloured under the same id", () => recoloured(boxed(["base"]), "base")],
];
for (const [what, theirs] of [...theirsF1, ["nothing", null] as const])
	it("a save's own last bytes set aside when its new bytes did not read back, with " + what + " arriving under their name", async () => {
		const { d, pages } = await loaded(boxed(["base"]));
		d.onRenamed = (a, b) => {
			if (b === file(P) && a.endsWith(".tmp")) d.readFailsOnce.add(file(P));
		};
		await pages.saveNow(P, boxed(["base", "here"]));
		d.onRenamed = null;
		expect(d.files.get(aside), "premise: this session's last bytes wait under the conflict name").toBe(serializePage(boxed(["base"])));
		const raw = theirs === null ? null : serializePage(theirs());
		if (raw !== null) d.externalWrite(aside, raw);
		await vi.advanceTimersByTimeAsync(WRITE_RETRY_MS + 10);

		expect(ids(parsePage(d.files.get(file(P))!, P).data.strokes), "premise: the retry landed").toEqual(["base", "here"]);
		if (raw === null) {
			expect([...d.files.keys()], "nothing changed under the store: only the note's file is left").toEqual([file(P)]);
			return;
		}
		expect(d.files.get(aside), "the other device's copy is on the disk byte for byte").toBe(raw);
		expect((await rows(d)).some((r) => r.path === aside), "Recover ink lists it").toBe(true);
	});

for (const what of ["a stroke recoloured under the same id", "nothing"] as const)
	it("a copy of a save's whole scratch file, set aside when its landing was refused, with " + what + " arriving under its name", async () => {
		const { d, pages } = await loaded(note(["base"]));
		const mine = serializePage(note(["base", "here"]));
		let landed = 0;
		d.onRename = (a, b) => {
			if (b === file(P) && a.endsWith(".tmp") && !landed) {
				landed++;
				d.externalWrite(file(P), serializePage(note(["landed"])));
			}
		};
		await pages.saveNow(P, note(["base", "here"]));
		d.onRename = null;
		expect(landed, "premise: a file took the live name").toBe(1);
		const kept = [...d.files].filter(([p, raw]) => p.includes(".conflict-") && raw === mine).map(([p]) => p);
		expect(kept, "premise: the save's whole scratch file waits under a conflict name").toHaveLength(1);
		const keptAt = kept[0]!;
		const raw = what === "nothing" ? null : serializePage(recoloured(note(["base", "here"]), "here"));
		if (raw !== null) d.externalWrite(keptAt, raw);
		await vi.advanceTimersByTimeAsync(WRITE_RETRY_MS + 10);

		expect(ids(parsePage(d.files.get(file(P))!, P).data.strokes), "premise: the retry landed").toEqual(["base", "here"]);
		expect(pathsFor(d, "landed").length, "premise: the file that took the live name is kept").toBe(1);
		if (raw === null) {
			expect(d.files.has(keptAt), "nothing changed under the store: the copy goes").toBe(false);
			return;
		}
		expect(d.files.get(keptAt), "the other device's copy is on the disk byte for byte").toBe(raw);
		expect((await rows(d)).some((r) => r.path === keptAt), "Recover ink lists it").toBe(true);
	});

it("a save whose landing is refused keeps another device's copy that arrived where it moved the live file", async () => {
	const { d, pages } = await loaded(note(["base"]));
	const raw = serializePage(note(["base", "peer-only"]));
	let hits = 0;
	d.onRename = (a, b) => {
		if (b === file(P) && a.endsWith(".tmp") && !hits) {
			hits++;
			expect(d.files.get(aside), "premise: the live file is under the conflict name").toBe(serializePage(note(["base"])));
			d.externalWrite(aside, raw);
			d.externalWrite(file(P), serializePage(note(["landed"])));
		}
	};
	await pages.saveNow(P, note(["base", "here"]));
	d.onRename = null;
	expect(hits).toBe(1);
	expect(d.files.get(aside), "the other device's copy is on the disk byte for byte").toBe(raw);
	await vi.advanceTimersByTimeAsync(WRITE_RETRY_MS + 10);

	expect(ids(parsePage(d.files.get(file(P))!, P).data.strokes), "premise: the retry landed").toEqual(["base", "here"]);
	expect(d.files.get(aside), "still there after the retry lands").toBe(raw);
	expect((await rows(d)).some((r) => r.path === aside), "Recover ink lists it").toBe(true);
});

for (const how of ["moved", "copied"] as const)
	it("an id " + (how === "moved" ? "move" : "copy") + " whose last rename fails keeps another device's scratch file under the same name", async () => {
		const d = new Disk();
		const pages = store(d);
		const mine = serializePage({ ...note(["base", "here"]), pageId: OLD });
		const raw = serializePage({ ...note(["base", "peer-only"]), pageId: how === "moved" ? P : OLD });
		if (how === "copied") d.externalWrite(file(P), serializePage(note(["base"])));
		d.externalWrite(file(OLD), mine);
		d.mtimes.set(file(OLD), stamp);
		let tmp = "";
		d.onRename = (a, b) => {
			if (!tmp && a.includes("+from-" + OLD) && (how === "moved" ? b === file(P) : b.includes(".conflict-"))) {
				tmp = a;
				d.externalWrite(a, raw);
				throw Object.assign(new Error("EBUSY injected rename " + a), { code: "EBUSY" });
			}
		};
		await expect(pages.keepAsideUnder(OLD, P, undefined, undefined, how === "copied")).rejects.toThrow("EBUSY");
		d.onRename = null;

		expect(tmp, "premise: the move's scratch name was used").not.toBe("");
		expect(d.files.get(tmp), "the other device's scratch file is on the disk byte for byte").toBe(raw);
		expect(pathsFor(d, "here").length, "premise: this device's old ink is on the disk").toBeGreaterThan(0);
		expect((await rows(d)).some((r) => r.path === tmp), "Recover ink lists it").toBe(true);
	});

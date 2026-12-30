import { afterEach, beforeEach, expect, it } from "vitest";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { inlineInk } from "../inline/InkOverlay";
import { parsePage, type PageData } from "../model/PageData";
import { FakeAdapter } from "../persistence/FakeAdapter";
import { PageStore } from "../persistence/PageStore";
import { A, SHARED, pastEveryTimer, rig, setUpRig, tearDownRig, type Rig } from "./blockDuplicateMoveRig.test.util";

const NOTE_FILE = `.handwriting/${SHARED}.json`;

beforeEach(setUpRig);
afterEach(tearDownRig);

async function unread(): Promise<{ r: Rig; sample: InkStroke }> {
	const r = rig([A]);
	const sample = parsePage(r.fake.files.get(NOTE_FILE)!, SHARED).data.strokes[0]!;
	const read = r.fake.read.bind(r.fake);
	r.fake.read = async (path: string) => {
		if (path === NOTE_FILE) throw Object.assign(new Error(`EBUSY: resource busy or locked, open '${path}'`), { code: "EBUSY" });
		return read(path);
	};
	await inlineInk.ensureLoaded(A);
	return { r, sample };
}

function draw(sample: InkStroke, id: string, at: number): InkStroke {
	const points = sample.points.map((p) => ({ ...p, x: p.x + at }));
	const stroke = { ...sample, id, points, bbox: computeBBox(points, sample.width * 2) };
	inlineInk.commitGesture(A, [stroke]);
	expect(inlineInk.strokes(A), "precondition: the stroke is on the note").toContainEqual(stroke);
	return stroke;
}

function pageIn(text: string): PageData | null {
	let raw: unknown;
	try {
		raw = JSON.parse(text);
	} catch {
		return null;
	}
	const inner = raw && typeof raw === "object" && "flushBase" in raw ? (raw as Record<string, unknown>).page : raw;
	const id = (inner as { pageId?: unknown } | null)?.pageId;
	if (typeof id !== "string") return null;
	const parsed = parsePage(JSON.stringify(inner), id);
	return parsed.damaged ? null : parsed.data;
}

function hideThenFreeze(r: Rig): { disk: FakeAdapter; handed: Map<string, string> } {
	const before = new Map(r.fake.files);
	r.plugin.flushOnHide();
	const disk = new FakeAdapter();
	disk.dirs.add(".handwriting");
	const handed = new Map<string, string>();
	for (const [path, text] of r.fake.files) {
		disk.externalWrite(path, text);
		if (before.get(path) !== text) handed.set(path, text);
	}
	return { disk, handed };
}

function holding(handed: Map<string, string>, s: InkStroke): [string, string][] {
	return [...handed].filter(([, text]) => pageIn(text)?.strokes.some((t) => t.id === s.id));
}

it("a note whose ink file read throws: the stroke on it is written at the hide, before any wait, to a page of its own", async () => {
	const { r, sample } = await unread();
	const s = draw(sample, "unread-hide", 30);
	await pastEveryTimer();
	const bytes = r.fake.files.get(NOTE_FILE);
	expect([...r.fake.files.values()].filter((t) => t.includes(s.id)), "precondition: the stroke is in no file").toEqual([]);
	const { disk, handed } = hideThenFreeze(r);
	const kept = holding(handed, s);
	expect(kept.length, "a write handed over at the hide holds the stroke").toBeGreaterThan(0);
	expect(disk.files.get(NOTE_FILE), "the note's own page is not written by the hide").toBe(bytes);
	expect([...handed.keys()].filter((p) => p.startsWith(NOTE_FILE)), "nothing under the note's page name").toEqual([]);
	const id = pageIn(kept[0]![1])!.pageId;
	expect(id, "the stroke is under an id of its own").not.toBe(SHARED);
	const cold = await new PageStore({ vault: { adapter: disk } } as never).load(id);
	expect(cold?.data.strokes.map((t) => t.id) ?? [], "a cold read finds the stroke").toContain(s.id);
	await pastEveryTimer();
});

it("guard: a second hide with nothing drawn since hands over nothing more", async () => {
	const { r, sample } = await unread();
	draw(sample, "unread-once", 30);
	r.plugin.flushOnHide();
	await pastEveryTimer();
	const settled = new Map(r.fake.files);
	const { handed } = hideThenFreeze(r);
	expect([...handed.keys()], "nothing new to write").toEqual([]);
	expect(r.fake.files).toEqual(settled);
	await pastEveryTimer();
});

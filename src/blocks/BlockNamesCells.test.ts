import { afterEach, expect, it, vi } from "vitest";
import type { DeviceVault } from "./blockNamesDevice.test.util";

vi.mock("obsidian", async (original) => {
	const { StateField } = await import("@codemirror/state");
	return {
		...(await original<object>()),
		editorInfoField: StateField.define({ create: () => ({ file: { path: "Original.md" } }), update: (v) => v }),
		editorLivePreviewField: StateField.define({ create: () => true, update: (v) => v }),
	};
});

type Session = typeof import("./blockNamesDevice.test.util");

async function onDevice(opts: Parameters<Session["deviceSession"]>[0]): Promise<DeviceVault> {
	vi.resetModules();
	const { deviceSession } = await import("./blockNamesDevice.test.util");
	return deviceSession(opts);
}

afterEach(() => {
	vi.resetModules();
});

it("two devices that each add a block to one note before they sync get two ids, two pictures, and each place draws its own ink", async () => {
	const { NOTE_INK, markOf, placesIn, strokesIn, withPlaces } = await import("./blockNamesDevice.test.util");
	const before = await onDevice({});
	expect(before.drawn, "precondition: the note draws its two blocks").toHaveLength(2);
	expect(before.placed, "precondition: no block is placed").toEqual([]);

	const one = await onDevice({ stroke: "from-device-one" });
	const two = await onDevice({ stroke: "from-device-two" });
	expect(one.errors, "device one wrote no error").toEqual([]);
	expect(two.errors, "device two wrote no error").toEqual([]);
	const a = one.made!;
	const b = two.made!;
	expect(strokesIn(one.files, a.pageId), "precondition: device one's stroke is in its block").toEqual(["from-device-one"]);
	expect(strokesIn(two.files, b.pageId), "precondition: device two's stroke is in its block").toEqual(["from-device-two"]);
	expect(one.placed, "precondition: device one draws its block").toEqual([a.picture]);
	expect(two.placed, "precondition: device two draws its block").toEqual([b.picture]);
	const placeOfOne = placesIn(one.files).filter((x) => !x.out);
	expect(placeOfOne.map((x) => x.pageId), "precondition: device one's place is saved").toEqual([a.pageId]);

	const files = new Map(one.files);
	for (const [path, bytes] of two.files) files.set(path, bytes);
	files.set(NOTE_INK, withPlaces(two.files, placeOfOne.map(({ pageId, from }) => ({ pageId, from }))));

	expect(b.pageId, "two block ids").not.toBe(a.pageId);
	expect(b.picture, "two picture files").not.toBe(a.picture);
	expect(markOf(files, a.picture), "device one's picture names its own block").toBe(a.pageId);
	expect(markOf(files, b.picture), "device two's picture names its own block").toBe(b.pageId);
	expect(strokesIn(files, a.pageId), "device one's ink is kept").toEqual(["from-device-one"]);
	expect(strokesIn(files, b.pageId), "device two's ink is kept").toEqual(["from-device-two"]);

	const synced = await onDevice({ files, text: one.text });
	expect(synced.errors).toEqual([]);
	expect(synced.drawn, "the note's embed lines draw their blocks as before").toEqual(before.drawn);
	expect([...synced.placed].sort(), "each place draws its own picture").toEqual([a.picture, b.picture].sort());
	const ink = synced.placed.map((picture) => strokesIn(synced.files, markOf(synced.files, picture) ?? "")?.[0]).sort();
	expect(ink, "each place draws its own ink").toEqual(["from-device-one", "from-device-two"]);
	for (const id of before.drawn) expect(synced.files.get(`.handwriting/${id}.json`), `${id} keeps its bytes`).toBe(before.files.get(`.handwriting/${id}.json`));
}, 120_000);

async function threeBlocks(): Promise<{ files: Map<string, string>; text: string; ids: string[] }> {
	const base = await onDevice({});
	const [first, second] = base.drawn as [string, string];
	const third = second.replace(/\.block2$/, ".block3");
	expect(second.endsWith(".block2") && third.endsWith(".block3"), "precondition: the rig's blocks are block1 and block2").toBe(true);
	const files = new Map(base.files);
	files.set(`.handwriting/${third}.json`, base.files.get(`.handwriting/${second}.json`)!.split(second).join(third));
	files.set("Original.block3.svg", base.files.get("Original.block2.svg")!.split(second).join(third).replace("stamp-2", "stamp-3"));
	const text = `${base.text}\n![[Original.block3.svg]]\n`;
	return { files, text, ids: [first, second, third] };
}

it("a note with block1, block2 and block3 keeps every id, file and embed line when a block is added", async () => {
	const { strokesIn } = await import("./blockNamesDevice.test.util");
	const three = await threeBlocks();
	const { text, ids } = three;
	const before = await onDevice({ files: three.files, text, open: true });
	expect(before.errors).toEqual([]);
	expect(before.drawn, "precondition: the note draws its three blocks").toEqual(ids);
	const files = before.files;
	const old = new Map([...files].filter(([path]) => path.includes(".block")));
	expect(old.size, "precondition: three pages and three pictures").toBe(6);

	const after = await onDevice({ files, text, stroke: "new-block" });
	expect(after.errors).toEqual([]);
	const made = after.made!;
	expect(ids, "the new block takes an id of its own").not.toContain(made.pageId);
	for (const [path, bytes] of old) expect(after.files.get(path), `${path} keeps its bytes`).toBe(bytes);
	expect(after.text, "the note's text is the same bytes: the three embed lines are as they were").toBe(text);
	expect(after.drawn, "each embed line draws its own block").toEqual(ids);
	expect(after.placed, "the new block is drawn where it is placed").toEqual([made.picture]);
	expect(strokesIn(after.files, made.pageId)).toEqual(["new-block"]);
}, 120_000);

it("a new block in a note with block1, block2 and block3 takes a six-digit number", async () => {
	const { files, text, ids } = await threeBlocks();
	const after = await onDevice({ files, text, stroke: "new-block" });
	const made = after.made!;
	expect(ids).not.toContain(made.pageId);
	const n = Number(/\.block([0-9]+)$/.exec(made.pageId)?.[1]);
	expect(n, "six digits").toBeGreaterThanOrEqual(100000);
	expect(n, "six digits").toBeLessThanOrEqual(999999);
	expect(made.picture, "its picture is named for it, in today's shape").toBe(`Original.block${n}.svg`);
	expect(after.files.has(made.picture), "its picture is written").toBe(true);
}, 120_000);

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { inlineInk } from "../inline/InkOverlay";
import { UnreadableFrontmatterError } from "../inline/InlineClaim";
import { A, B, rig, setUpRig, tearDownRig, type Rig } from "../blocks/blockDuplicateMoveRig.test.util";
import { copySaveHold } from "./PageIdentity";

const TEXT = "First paragraph.\n\nSecond paragraph.\n";
const RENAMED = "Renamed.md";

type Answer = { pageId: string; written?: boolean };
let r: Rig;
let claim: (path: string, id: string, guard?: unknown) => Promise<Answer>;
let files: Map<string, { path: string; extension: string; basename: string }>;
let said: string[];
let old: boolean;

const stroke = (id: string): InkStroke => {
	const points = [{ x: 10, y: 10, pressure: 0.5, t: 0 }, { x: 20, y: 20, pressure: 0.5, t: 8 }];
	return { id, color: "#000", width: 2, tool: "pen", points, bbox: computeBBox(points, 4), createdAt: 1 } as InkStroke;
};
const tick = async (): Promise<void> => {
	for (let i = 0; i < 2000; i++) await Promise.resolve();
};

beforeEach(() => {
	setUpRig();
	r = rig([A, B]);
	r.texts.set(A, TEXT);
	r.texts.set(B, TEXT);
	files = new Map([A, B].map((path) => [path, { path, extension: "md", basename: path.slice(0, -3) }]));
	const vault = r.plugin.app.vault;
	vault.getFileByPath = vault.getAbstractFileByPath = (path: string) => files.get(path) ?? null;
	vault.getMarkdownFiles = () => [...files.values()];
	old = true;
	const cache = r.plugin.app.metadataCache;
	const before = { sections: [{ type: "paragraph" }] };
	const [byPath, byFile] = [cache.getCache, cache.getFileCache];
	cache.getCache = (path: string) => (old ? before : byPath(path));
	cache.getFileCache = (file: { path: string }) => (old ? before : byFile(file));
	said = [];
	(inlineInk as unknown as { host: { notify: (message: string) => void } }).host.notify = (message) => void said.push(message);
	claim = (path, id, guard) => r.plugin.claimNotePageId(path, id, guard);
	vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
	inlineInk.handleDelete(RENAMED);
	tearDownRig();
});

describe("a page id asked for again before the metadata shows the one just written", () => {
	it("the id already written is the answer, and nothing is written", async () => {
		expect(await claim(A, "first-id")).toMatchObject({ pageId: "first-id", written: true });
		const written = r.texts.get(A);
		expect(await claim(A, "second-id")).toMatchObject({ pageId: "first-id", written: false });
		expect(r.texts.get(A)).toBe(written);
	});

	it("two asks in one turn: one id line, both told the same id", async () => {
		const [one, two] = await Promise.all([claim(A, "first-id"), claim(A, "second-id")]);
		expect([one.pageId, two.pageId]).toEqual(["first-id", "first-id"]);
		expect(r.texts.get(A)!.split("handwriting-page-id").length - 1, "one id line").toBe(1);
	});

	it("text typed under the header since: still the same id", async () => {
		await claim(A, "first-id");
		r.texts.set(A, `${r.texts.get(A)}More.\n`);
		const now = r.texts.get(A);
		expect((await claim(A, "second-id")).pageId).toBe("first-id");
		expect(r.texts.get(A)).toBe(now);
	});

	it("the note renamed between the two asks: the same id", async () => {
		await claim(A, "first-id");
		const file = files.get(A)!;
		files.delete(A);
		file.path = RENAMED;
		file.basename = RENAMED.slice(0, -3);
		files.set(RENAMED, file);
		r.texts.set(RENAMED, r.texts.get(A)!);
		r.texts.delete(A);
		r.plugin.pageIds.handleRename(A, RENAMED);
		const now = r.texts.get(RENAMED);
		expect(await claim(RENAMED, "second-id")).toMatchObject({ pageId: "first-id", written: false });
		expect(r.texts.get(RENAMED)).toBe(now);
	});

	it.each([
		["one more line", (text: string) => text.replace("\n---\n", "\ntags: x\n---\n")],
		["a line that does not parse", (text: string) => text.replace("\n---\n", "\ntags: [x\n---\n")],
		["another id in its place", (text: string) => text.replace("first-id", "other-id")],
	] as const)("control, the header has %s since: refused, and nothing is written", async (_what, change) => {
		await claim(A, "first-id");
		const changed = change(r.texts.get(A)!);
		expect(changed, "precondition: the header changed").not.toBe(r.texts.get(A));
		r.texts.set(A, changed);
		await expect(claim(A, "second-id")).rejects.toBeInstanceOf(UnreadableFrontmatterError);
		expect(r.texts.get(A)).toBe(changed);
	});

	it("control, the header copied into another note: refused there, and nothing is written", async () => {
		await claim(A, "first-id");
		const copy = r.texts.get(A)!;
		r.texts.set(B, copy);
		await expect(claim(B, "second-id")).rejects.toBeInstanceOf(UnreadableFrontmatterError);
		expect(r.texts.get(B)).toBe(copy);
	});

	it("control, the id is known as this note's no more: refused, and nothing is written", async () => {
		await claim(A, "first-id");
		const written = r.texts.get(A);
		r.plugin.pageIds.release(A, "first-id");
		await expect(claim(A, "second-id")).rejects.toBeInstanceOf(UnreadableFrontmatterError);
		expect(r.texts.get(A)).toBe(written);
	});

	it("control, an ask that must find the note's text as it was: refused, as before", async () => {
		await claim(A, "first-id");
		const written = r.texts.get(A)!;
		await expect(claim(A, "second-id", { file: files.get(A), markdown: written, current: () => true })).rejects.toBeInstanceOf(UnreadableFrontmatterError);
		expect(r.texts.get(A)).toBe(written);
	});
});

describe("a save of a note's ink under an id line this session wrote, the metadata still old", () => {
	const held = (path: string, id: string, waiting = false) => copySaveHold(r.plugin, () => path, id, waiting);

	it("goes on, whatever in the note asked for the id", async () => {
		await claim(A, "first-id");
		expect(inlineInk.heldOwnClaim(A), "precondition: the note's ink did not ask for it").toBeNull();
		expect(held(A, "first-id")).toBeNull();
	});

	it("control, a copy of the note, another file with the same id line: held", async () => {
		await claim(A, "first-id");
		r.texts.set(B, r.texts.get(A)!);
		expect(held(B, "first-id")).toEqual({ used: false, owner: A });
	});

	it("control, the copy is known as the id's owner: held still, the line in its file is not this session's", async () => {
		await claim(A, "first-id");
		r.texts.set(B, r.texts.get(A)!);
		r.plugin.pageIds.register(B, "first-id", true);
		r.plugin.pageIds.transfer("first-id", B);
		expect(held(B, "first-id")).toEqual({ used: false });
	});

	it("control, ink that waits for the note's own id: held", async () => {
		await claim(A, "first-id");
		expect(held(A, "first-id", true)).toEqual({ used: false });
	});

	it("control, another id than the one written: held", async () => {
		await claim(A, "first-id");
		r.plugin.pageIds.register(A, "other-id", true);
		expect(held(A, "other-id")).toEqual({ used: false });
	});
});

describe("ink on a note whose id line something else just wrote, the metadata still old", () => {
	it("no notice, and the ink is saved under that id once the metadata comes", async () => {
		await inlineInk.ensureLoaded(A);
		await claim(A, "first-id");
		const written = r.texts.get(A);
		inlineInk.commitGesture(A, [stroke("on-the-note")]);
		await tick();
		expect(said).toEqual([]);
		old = false;
		r.plugin.checkPageIdentity(A);
		await vi.advanceTimersByTimeAsync(20_000);
		expect(r.onDisk("first-id")).toEqual(["on-the-note"]);
		expect(r.texts.get(A)).toBe(written);
		expect(said).toEqual([]);
	});

	it("control, the header got one more line since: the notice is shown, and nothing is written in the note", async () => {
		await inlineInk.ensureLoaded(A);
		await claim(A, "first-id");
		const changed = r.texts.get(A)!.replace("\n---\n", "\ntags: [x\n---\n");
		r.texts.set(A, changed);
		inlineInk.commitGesture(A, [stroke("on-the-note")]);
		await tick();
		expect(said).toHaveLength(1);
		expect(said[0]).toContain("cannot read this note's frontmatter");
		expect(r.texts.get(A)).toBe(changed);
		expect(r.onDisk("first-id")).toBeNull();
	});
});

describe("the user deletes the id line after the metadata showed it, and draws on the note before the id is given up", () => {
	const idIn = (path: string): string | null => /^handwriting-page-id: (.+)$/m.exec(r.texts.get(path) ?? "")?.[1] ?? null;
	const onNote = (): string[] => inlineInk.strokes(A).map((s) => s.id);
	const seen = async (): Promise<void> => {
		old = false;
		r.plugin.checkPageIdentity(A);
		await vi.advanceTimersByTimeAsync(20_000);
	};
	const deleteLineAndDraw = async (): Promise<void> => {
		r.texts.set(A, TEXT);
		r.plugin.checkPageIdentity(A);
		await vi.advanceTimersByTimeAsync(1000);
		inlineInk.commitGesture(A, [stroke("after-the-edit")]);
		await vi.advanceTimersByTimeAsync(32_000);
	};

	it.each([
		["ink on the note before", ["before"] as string[]],
		["no ink on the note before", [] as string[]],
	] as const)("the line was written for a block, %s: the ink stays on the note, under a new id", async (_what, before) => {
		await inlineInk.ensureLoaded(A);
		await claim(A, "first-id");
		await seen();
		if (before.length > 0) inlineInk.commitGesture(A, before.map((id) => stroke(id)));
		else await inlineInk.setBlockPlaces(A, () => [{ pageId: "first-id.block100001", from: 0 }]);
		await seen();
		expect(idIn(A), "precondition: the note holds the id written for the block").toBe("first-id");
		await deleteLineAndDraw();
		expect(onNote(), "on the screen").toEqual([...before, "after-the-edit"]);
		const now = idIn(A);
		expect(now, "a new id line").not.toBeNull();
		expect(now).not.toBe("first-id");
		expect(r.onDisk(now!)?.sort(), "and in its file").toEqual(["after-the-edit", ...before].sort());
		expect(said).toEqual([]);
	});

	it("control, the line was written for the note's own ink: it is written back, and the ink stays under it", async () => {
		await inlineInk.ensureLoaded(A);
		old = false;
		inlineInk.commitGesture(A, [stroke("before")]);
		await seen();
		const first = idIn(A);
		expect(first, "precondition: the note's ink wrote its id").not.toBeNull();
		await deleteLineAndDraw();
		expect(idIn(A), "the same id line is back").toBe(first);
		expect(onNote()).toEqual(["before", "after-the-edit"]);
		expect(r.onDisk(first!)).toEqual(["before", "after-the-edit"]);
	});
});

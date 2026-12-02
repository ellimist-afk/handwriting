/** An id move with no file and no pin under the new id keeps the ink in the folder the old file was found in. */
import { describe, expect, it, vi } from "vitest";

vi.mock("obsidian", () => ({
	normalizePath: (p: string) => p.replace(/\\/g, "/").replace(/\/+/g, "/"),
}));

import { PageStore } from "./PageStore";
import { FakeAdapter } from "./FakeAdapter";
import { type PageData, emptyPage, serializePage } from "../model/PageData";

const g = globalThis as { window?: unknown };
g.window ??= globalThis;

const OLD = "own-page-id";
const NEW = "edited-page-id";
const DOT = ".handwriting";
const PLAIN = "handwriting";
const CUSTOM = "Ink";
const at = (folder: string, id: string): string => `${folder}/${id}.json`;

function pageOf(id: string, ...strokeIds: string[]): PageData {
	const p = emptyPage(id);
	p.surface = "inline";
	p.strokes = strokeIds.map((sid, i) => ({
		id: sid,
		tool: "pen",
		color: "#4b7bec",
		width: 2.2,
		points: [
			{ x: i * 20, y: 0, pressure: 0.5, t: 0 },
			{ x: i * 20 + 10, y: 0, pressure: 0.5, t: 8 },
		],
		bbox: { x: i * 20, y: 0, width: 10, height: 0 },
		createdAt: i,
	})) as PageData["strokes"];
	return p;
}

/** A store configured for `folder` (`.handwriting` when omitted), that folder and both well-known ones present, `files` on disk. */
function setup(files: Record<string, string>, folder = DOT): { store: PageStore; fake: FakeAdapter } {
	const fake = new FakeAdapter();
	fake.dirs.add(DOT);
	fake.dirs.add(PLAIN);
	fake.dirs.add(folder);
	fake.refuseRenameOntoFile = true;
	for (const [path, text] of Object.entries(files)) fake.externalWrite(path, text);
	const store = new PageStore({ vault: { adapter: fake } } as never, folder, () => 5000);
	return { store, fake };
}

/** Every path on disk naming `id` (its live file, a copy, a tmp), in any folder. */
function namesOf(fake: FakeAdapter, id: string): string[] {
	return [...fake.files.keys()].filter((p) => p.slice(p.lastIndexOf("/") + 1).startsWith(`${id}.`) || p.includes(`/${id}+`)).sort();
}

function json(text: string): Record<string, unknown> {
	return JSON.parse(text) as Record<string, unknown>;
}

function withoutPageId(text: string): Record<string, unknown> {
	const raw = json(text);
	delete raw.pageId;
	return raw;
}

function strokeIds(text: string): string[] {
	return ((json(text).strokes as { id: string }[]) ?? []).map((s) => s.id).sort();
}

/** Paths on disk, in `folder` (or anywhere when omitted), that start with `<id>` and are not its live file. */
function copiesOf(fake: FakeAdapter, id: string, folder?: string): string[] {
	return [...fake.files.keys()].filter((p) => {
		const slash = p.lastIndexOf("/");
		const dir = slash < 0 ? "" : p.slice(0, slash);
		const name = p.slice(slash + 1);
		return (folder === undefined || dir === folder) && name.startsWith(`${id}.conflict-`);
	});
}

describe("an id move keeps the ink in the folder it was found in", () => {
	it("an id move with no new-id file lands beside the old file", async () => {
		const oldText = serializePage(pageOf(OLD, "s1"));
		const { store, fake } = setup({ [at(PLAIN, OLD)]: oldText });

		const kept = await store.keepAsideUnder(OLD, NEW);

		expect(fake.files.has(at(PLAIN, NEW)) && json(fake.files.get(at(PLAIN, NEW))!).pageId, "assert 1: handwriting/NEW.json exists and declares NEW").toBe(NEW);
		expect(fake.files.has(at(DOT, NEW)), "assert 2: .handwriting/NEW.json does not exist").toBe(false);
		expect([fake.files.has(at(PLAIN, OLD)), fake.files.has(at(DOT, OLD))], "assert 3: no old-id file in either folder").toEqual([false, false]);
		expect(
			[...fake.files.keys()].filter((p) => p.endsWith(".tmp") || copiesOf(fake, NEW).includes(p)),
			"assert 4: no tmp and no copy of the new id left anywhere"
		).toEqual([]);
		expect(withoutPageId(fake.files.get(at(PLAIN, NEW))!), "assert 5: the page, pageId aside, is the old file's").toEqual(withoutPageId(oldText));
		expect(kept, "assert 6: the move answers the live file").toEqual(expect.objectContaining({ kind: "moved", to: at(PLAIN, NEW) }));
	});

	it("control: an old file in the configured folder lands there, as before", async () => {
		const oldText = serializePage(pageOf(OLD, "s1"));
		const { store, fake } = setup({ [at(DOT, OLD)]: oldText });

		const kept = await store.keepAsideUnder(OLD, NEW);

		expect(fake.files.has(at(DOT, NEW)) && json(fake.files.get(at(DOT, NEW))!).pageId, "assert 1: .handwriting/NEW.json exists and declares NEW").toBe(NEW);
		expect(fake.files.has(at(PLAIN, NEW)), "assert 2: handwriting/NEW.json does not exist").toBe(false);
		expect(fake.files.has(at(DOT, OLD)), "assert 3: no old-id file left").toBe(false);
		expect(kept, "assert 4: the move answers the live file").toEqual(expect.objectContaining({ kind: "moved", to: at(DOT, NEW) }));
	});

	it("a revision of the old file landing while the move runs is kept beside the old file's folder", async () => {
		const first = serializePage(pageOf(OLD, "s1"));
		const late = serializePage(pageOf(OLD, "s1", "late"));
		const { store, fake } = setup({ [at(PLAIN, OLD)]: first });
		// One-shot: right after the old file is renamed away, a sync tool lands another revision at its path.
		const rename = fake.rename.bind(fake);
		let landed = false;
		fake.rename = async (from: string, to: string): Promise<void> => {
			await rename(from, to);
			if (!landed && from === at(PLAIN, OLD)) {
				landed = true;
				fake.externalWrite(at(PLAIN, OLD), late);
			}
		};

		await store.keepAsideUnder(OLD, NEW);

		expect(landed, "premise: the late revision landed").toBe(true);
		const plainCopies = copiesOf(fake, NEW, PLAIN);
		expect(plainCopies.length, "assert 1: exactly one copy of the new id in handwriting/").toBe(1);
		expect(fake.files.get(plainCopies[0] ?? ""), "assert 2: that copy holds the late revision").toBe(late);
		expect(copiesOf(fake, NEW, DOT), "assert 3: no copy of the new id in .handwriting/").toEqual([]);
	});

	it("bytes that do not parse stay as a copy beside the old file's folder", async () => {
		const broken = "{not json";
		const { store, fake } = setup({ [at(PLAIN, OLD)]: broken });
		const mtime = fake.mtimes.get(at(PLAIN, OLD))!;

		const kept = await store.keepAsideUnder(OLD, NEW);

		expect(kept, "assert 1: moved to a copy in handwriting/").toEqual({ kind: "moved", to: `${PLAIN}/${NEW}.conflict-${mtime}.json` });
		expect(fake.files.get(`${PLAIN}/${NEW}.conflict-${mtime}.json`), "assert 2: the same bytes").toBe(broken);
		expect([...fake.files.keys()].filter((p) => p.startsWith(`${DOT}/`)), "assert 3: nothing new in .handwriting/").toEqual([]);
	});

	it("a later round whose new-id file is its own lands where that file is", async () => {
		const { store, fake } = setup({ [at(PLAIN, OLD)]: serializePage(pageOf(OLD, "s1")) });
		const round1 = await store.keepAsideUnder(OLD, NEW);
		const stamp = round1.kind === "moved" ? round1.stamp : undefined;
		expect(stamp, "premise: round 1 made the new id's live file and answered its stamp").toBeTypeOf("string");
		// The note keeps saving under the old id between rounds.
		await store.saveNow(OLD, pageOf(OLD, "s1", "s2"));
		expect(fake.files.has(at(DOT, OLD)), "premise: the save under the old id landed in the configured folder").toBe(true);

		await store.keepAsideUnder(OLD, NEW, stamp);

		const live = fake.files.get(at(PLAIN, NEW));
		expect(live !== undefined && json(live).pageId === NEW && strokeIds(live).join(","), "assert 1: handwriting/NEW.json holds both strokes and declares NEW").toBe("s1,s2");
		expect(fake.files.has(at(DOT, NEW)), "assert 2: no .handwriting/NEW.json").toBe(false);
		expect(copiesOf(fake, NEW), "assert 3: no copy of the new id anywhere").toEqual([]);
	});

	it("control: a new id that has a file keeps it, the old file set beside it as before", async () => {
		const live = serializePage(pageOf(NEW, "other"));
		const oldText = serializePage(pageOf(OLD, "s1"));
		const { store, fake } = setup({ [at(DOT, NEW)]: live, [at(PLAIN, OLD)]: oldText });
		const mtime = fake.mtimes.get(at(PLAIN, OLD))!;

		const kept = await store.keepAsideUnder(OLD, NEW);

		expect(kept, "assert 1: the old file set beside the live one").toEqual({ kind: "moved", to: `${DOT}/${NEW}.conflict-${mtime}.json` });
		expect(fake.files.get(`${DOT}/${NEW}.conflict-${mtime}.json`), "assert 2: the old file's bytes").toBe(oldText);
		expect(fake.files.get(at(DOT, NEW)), "assert 3: the live file unchanged").toBe(live);
		expect(fake.files.has(at(PLAIN, OLD)), "assert 4: no old-id file left").toBe(false);
	});

	it("configured to the plain folder, ink in the dot folder: the move lands in the dot folder", async () => {
		const oldText = serializePage(pageOf(OLD, "s1"));
		const { store, fake } = setup({ [at(DOT, OLD)]: oldText }, PLAIN);

		const kept = await store.keepAsideUnder(OLD, NEW);

		expect(fake.files.has(at(DOT, NEW)) && json(fake.files.get(at(DOT, NEW))!).pageId, "assert 1: .handwriting/NEW.json exists and declares NEW").toBe(NEW);
		expect(namesOf(fake, NEW), "assert 2: nothing else names the new id, in any folder").toEqual([at(DOT, NEW)]);
		expect(namesOf(fake, OLD), "assert 3: no old-id file left").toEqual([]);
		expect(withoutPageId(fake.files.get(at(DOT, NEW))!), "assert 4: the page, pageId aside, is the old file's").toEqual(withoutPageId(oldText));
		expect(kept, "assert 5: the move answers the live file").toEqual(expect.objectContaining({ kind: "moved", to: at(DOT, NEW) }));
	});

	it("configured to a folder of its own, ink in a well-known folder: the move lands in the well-known folder", async () => {
		const oldText = serializePage(pageOf(OLD, "s1"));
		const { store, fake } = setup({ [at(PLAIN, OLD)]: oldText }, CUSTOM);

		const kept = await store.keepAsideUnder(OLD, NEW);

		expect(fake.files.has(at(PLAIN, NEW)) && json(fake.files.get(at(PLAIN, NEW))!).pageId, "assert 1: handwriting/NEW.json exists and declares NEW").toBe(NEW);
		expect(namesOf(fake, NEW), "assert 2: nothing else names the new id, in any folder").toEqual([at(PLAIN, NEW)]);
		expect(namesOf(fake, OLD), "assert 3: no old-id file left").toEqual([]);
		expect(withoutPageId(fake.files.get(at(PLAIN, NEW))!), "assert 4: the page, pageId aside, is the old file's").toEqual(withoutPageId(oldText));
		expect(kept, "assert 5: the move answers the live file").toEqual(expect.objectContaining({ kind: "moved", to: at(PLAIN, NEW) }));
	});

	it("control: a new id pinned to a file since gone lands at the pin, as before", async () => {
		const oldText = serializePage(pageOf(OLD, "s1"));
		// Three folders apart: configured `Ink`, the pin in `.handwriting`, the old file in `handwriting`.
		const { store, fake } = setup({ [at(PLAIN, OLD)]: oldText, [at(DOT, NEW)]: serializePage(pageOf(NEW, "gone")) }, CUSTOM);
		expect(await store.resolvePath(NEW), "premise: the new id resolves to its file in .handwriting/").toBe(at(DOT, NEW));
		await fake.remove(at(DOT, NEW));
		expect([store.resolved.get(NEW), fake.files.has(at(DOT, NEW))], "premise: the new id is pinned there and its file is gone").toEqual([at(DOT, NEW), false]);

		const kept = await store.keepAsideUnder(OLD, NEW);

		expect(fake.files.has(at(DOT, NEW)) && json(fake.files.get(at(DOT, NEW))!).pageId, "assert 1: .handwriting/NEW.json exists and declares NEW").toBe(NEW);
		expect(namesOf(fake, NEW), "assert 2: nothing else names the new id, in any folder").toEqual([at(DOT, NEW)]);
		expect(namesOf(fake, OLD), "assert 3: no old-id file left").toEqual([]);
		expect(withoutPageId(fake.files.get(at(DOT, NEW))!), "assert 4: the page, pageId aside, is the old file's").toEqual(withoutPageId(oldText));
		expect(kept, "assert 5: the move answers the live file").toEqual(expect.objectContaining({ kind: "moved", to: at(DOT, NEW) }));
	});
});

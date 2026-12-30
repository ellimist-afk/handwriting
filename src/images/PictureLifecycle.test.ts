import { afterEach, describe, expect, it, vi } from "vitest";
import { emptyPage, serializePage, type ImageData, type PageData } from "../model/PageData";
import { PageStore } from "../persistence/PageStore";
import { migrateInkFolder } from "../persistence/InkFolder";
import { carryImageFiles, readImageBytes } from "./NoteImageFiles";

const img = (id = "a", z = 0): ImageData => ({ id, x: 10.25, y: 27.52, width: 20, height: 15, z });
const sheet = (id: string, images: ImageData[]): PageData => ({ ...emptyPage(id), surface: "inline", images });
const bytes = (n: number) => new Uint8Array([9, n, 7]).buffer;

function vault(home = ".handwriting") {
	const dirs = new Set([home]);
	const files = new Map<string, string | ArrayBuffer>();
	const get = (p: string) => {
		const v = files.get(p);
		if (v === undefined) throw Object.assign(new Error("missing"), { code: "ENOENT" });
		return v;
	};
	const adapter = {
		async exists(p: string) { return files.has(p) || dirs.has(p); },
		async read(p: string) { const v = get(p); if (typeof v !== "string") throw Error("binary"); return v; },
		async readBinary(p: string) { const v = get(p); if (typeof v === "string") throw Error("text"); return v.slice(0); },
		async write(p: string, s: string) { files.set(p, s); },
		appendBinary: vi.fn(async (p: string, s: ArrayBuffer) => {
			if (get(p) !== "" || !p.includes("/+image-")) throw Error("not an empty scratch file");
			files.set(p, s.slice(0));
		}),
		async rename(p: string, q: string) { files.set(q, get(p)); files.delete(p); },
		remove: vi.fn(async (p: string) => { files.delete(p); }),
		async mkdir(p: string) { dirs.add(p); },
		async stat(p: string) { return files.has(p) || dirs.has(p) ? { mtime: 123 } : null; },
		async list(p: string) {
			const child = (s: string) => s.slice(0, s.lastIndexOf("/")) === p;
			return { files: [...files.keys()].filter(child), folders: [...dirs].filter(child) };
		},
	};
	const store = new PageStore({ vault: { adapter } }, home);
	return { store, adapter, files, dirs };
}

const pictureFiles = (files: Map<string, unknown>) => [...files.keys()].filter(p => p.endsWith(".hwi")).sort();
const removedPictures = (remove: ReturnType<typeof vi.fn>) => remove.mock.calls.map(c => String(c[0])).filter(p => p.endsWith(".hwi"));

describe("a picture taken off a note, an ink folder change, then Undo or Redo", () => {
	async function road(from: string, to: string) {
		const v = vault(from);
		const listed = serializePage(sheet("page", [img()]));
		v.files.set(from + "/page.json", listed);
		v.files.set(from + "/page+a.hwi", bytes(1));
		v.files.set(from + "/page+b.hwi", bytes(2));
		const result = await migrateInkFolder(v.adapter, from, to);
		v.store.useInkFolder(to);
		const moved = v.files.get(to + "/page.json");
		v.files.set(to + "/page.json", serializePage(sheet("page", [img(), img("b", 1)])));
		const a = await readImageBytes(v.store, "page", "a");
		const b = await readImageBytes(v.store, "page", "b");
		return { v, result, listed, moved, a, b, files: pictureFiles(v.files) };
	}

	it("from the default folder to the sync folder, the picture Undo brings back is found", async () => {
		const r = await road(".handwriting", "handwriting");
		expect(r.a).toStrictEqual(bytes(1));
		expect(r.b).toStrictEqual(bytes(2));
	});

	it("from a custom folder, the picture Undo brings back is found in the new folder", async () => {
		const r = await road("Ink", "Ink2");
		expect(r.result).toMatchObject({ moved: 1, skipped: 0 });
		expect(r.a).toStrictEqual(bytes(1));
		expect(r.b).toStrictEqual(bytes(2));
		expect(r.v.files.get("Ink2/page+b.hwi")).toStrictEqual(bytes(2));
	});

	it("the move keeps the page's bytes and deletes no picture file", async () => {
		const r = await road("Ink", "Ink2");
		expect(r.moved).toBe(r.listed);
		expect(r.files).toEqual(expect.arrayContaining(["Ink/page+a.hwi", "Ink/page+b.hwi"]));
		expect(removedPictures(r.v.adapter.remove)).toEqual([]);
	});

	it("a folder with no page to move copies no picture file", async () => {
		const v = vault("Ink");
		v.files.set("Ink/gone+b.hwi", bytes(2));
		await migrateInkFolder(v.adapter, "Ink", "Ink2");
		expect(pictureFiles(v.files)).toEqual(["Ink/gone+b.hwi"]);
	});
});

describe("a picture file that cannot be read or copied during an ink folder change", () => {
	afterEach(() => { vi.restoreAllMocks(); });

	function old() {
		const v = vault("Ink");
		const first = serializePage(sheet("first", [img("c")])), page = serializePage(sheet("page", [img()]));
		v.files.set("Ink/first.json", first);
		v.files.set("Ink/page.json", page);
		v.files.set("Ink/first+c.hwi", bytes(3));
		v.files.set("Ink/page+a.hwi", bytes(1));
		v.files.set("Ink/page+b.hwi", bytes(2));
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		return { v, first, page, warn };
	}
	function unreadable(v: ReturnType<typeof vault>, path: string) {
		const readBinary = v.adapter.readBinary;
		return vi.spyOn(v.adapter, "readBinary").mockImplementation(async p => {
			if (p === path) throw Object.assign(new Error("EPERM"), { code: "EPERM" });
			return readBinary(p);
		});
	}
	function movedWithout(o: ReturnType<typeof old>) {
		const { v } = o;
		expect(v.files.get("Ink2/first.json")).toBe(o.first);
		expect(v.files.get("Ink2/page.json")).toBe(o.page);
		expect(v.files.get("Ink2/first+c.hwi")).toStrictEqual(bytes(3));
		expect(v.files.get("Ink2/page+a.hwi")).toStrictEqual(bytes(1));
		expect(v.files.has("Ink2/page+b.hwi")).toBe(false);
		expect(v.files.get("Ink/page+b.hwi")).toStrictEqual(bytes(2));
		expect([...v.files.keys()].filter(p => p.endsWith(".tmp"))).toEqual([]);
		expect(o.warn.mock.calls.map(c => c[1])).toEqual(["Ink/page+b.hwi"]);
	}

	it("one no page lists cannot be read: it is logged and stays, and every page moves", async () => {
		const o = old();
		unreadable(o.v, "Ink/page+b.hwi");
		expect(await migrateInkFolder(o.v.adapter, "Ink", "Ink2")).toMatchObject({ moved: 2, skipped: 0 });
		movedWithout(o);
	});

	it("one no page lists cannot be copied: it is logged and stays, and every page moves", async () => {
		const o = old();
		const append = o.v.adapter.appendBinary.getMockImplementation()!;
		o.v.adapter.appendBinary.mockImplementation(async (p, s) => {
			if (new Uint8Array(s)[1] === 2) throw Object.assign(new Error("ENOSPC"), { code: "ENOSPC" });
			await append(p, s);
		});
		expect(await migrateInkFolder(o.v.adapter, "Ink", "Ink2")).toMatchObject({ moved: 2, skipped: 0 });
		movedWithout(o);
	});

	it("one a page lists cannot be read: that page stays with its picture, the page before it has moved, and a later try finishes", async () => {
		const o = old(), { v } = o;
		const fault = unreadable(v, "Ink/page+a.hwi");
		await expect(migrateInkFolder(v.adapter, "Ink", "Ink2")).rejects.toThrow("EPERM");
		expect(v.files.get("Ink/page.json")).toBe(o.page);
		expect(v.files.has("Ink2/page.json")).toBe(false);
		expect(v.files.get("Ink/page+a.hwi")).toStrictEqual(bytes(1));
		expect(v.files.get("Ink2/first.json")).toBe(o.first);
		expect(v.files.get("Ink2/first+c.hwi")).toStrictEqual(bytes(3));
		fault.mockRestore();
		expect(await migrateInkFolder(v.adapter, "Ink", "Ink2")).toMatchObject({ moved: 1, skipped: 0 });
		expect(v.files.get("Ink2/page.json")).toBe(o.page);
		expect(v.files.get("Ink2/page+a.hwi")).toStrictEqual(bytes(1));
	});

	it("one a page lists fails to copy a single time: that page still stays, and the page before it has moved", async () => {
		const o = old(), { v } = o;
		const append = v.adapter.appendBinary.getMockImplementation()!;
		let failures = 0;
		v.adapter.appendBinary.mockImplementation(async (p, s) => {
			if (new Uint8Array(s)[1] === 1 && !failures++) throw new Error("full");
			await append(p, s);
		});
		await expect(migrateInkFolder(v.adapter, "Ink", "Ink2")).rejects.toThrow("full");
		expect(v.files.get("Ink/page.json")).toBe(o.page);
		expect(v.files.has("Ink2/page.json")).toBe(false);
		expect(v.files.get("Ink2/first.json")).toBe(o.first);
		expect(await migrateInkFolder(v.adapter, "Ink", "Ink2")).toMatchObject({ moved: 1, skipped: 0 });
		expect(v.files.get("Ink2/page+a.hwi")).toStrictEqual(bytes(1));
	});

	it("one only a page's background flush lists cannot be read: page and flush stay together with it, and a later try moves all three", async () => {
		const v = vault("Ink");
		const page = serializePage(sheet("p1", []));
		const flush = `{"flushBase":null,"flushInFlight":[],"page":${serializePage(sheet("p1", [img()]))}}`;
		v.files.set("Ink/p1.json", page);
		v.files.set("Ink/p1.json.flush", flush);
		v.files.set("Ink/p1+a.hwi", bytes(1));
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const fault = unreadable(v, "Ink/p1+a.hwi");
		await expect(migrateInkFolder(v.adapter, "Ink", "New")).rejects.toThrow("EPERM");
		expect(v.files.get("Ink/p1.json")).toBe(page);
		expect(v.files.get("Ink/p1.json.flush")).toBe(flush);
		expect(v.files.get("Ink/p1+a.hwi")).toStrictEqual(bytes(1));
		expect([...v.files.keys()].filter(p => p.startsWith("New/"))).toEqual([]);
		fault.mockRestore();
		expect(await migrateInkFolder(v.adapter, "Ink", "New")).toMatchObject({ skipped: 0 });
		expect(v.files.get("New/p1.json")).toBe(page);
		expect(v.files.get("New/p1.json.flush")).toBe(flush);
		expect(v.files.get("New/p1+a.hwi")).toStrictEqual(bytes(1));
	});
});

describe("a picture taken off a note, a page id change, then Undo or Redo", () => {
	async function idRoad() {
		const v = vault();
		const listed = serializePage(sheet("page", [img()]));
		v.files.set(".handwriting/page.json", listed);
		v.files.set(".handwriting/page+a.hwi", bytes(1));
		v.files.set(".handwriting/page+b.hwi", bytes(2));
		const kept = await v.store.keepAsideUnder("page", "next");
		v.files.set(".handwriting/next.json", serializePage(sheet("next", [img(), img("b", 1)])));
		const a = await readImageBytes(v.store, "next", "a");
		const b = await readImageBytes(v.store, "next", "b");
		return { v, kept, a, b };
	}

	it("the listed picture is carried to the new id", async () => {
		const r = await idRoad();
		expect(r.kept.kind).toBe("moved");
		expect(r.a).toStrictEqual(bytes(1));
	});
});

describe("a note copied before its picture file has arrived", () => {
	async function road(arrivesFirst: boolean) {
		const v = vault();
		const original = serializePage(sheet("page", [img()]));
		v.files.set(".handwriting/page.json", original);
		if (arrivesFirst) v.files.set(".handwriting/page+a.hwi", bytes(1));
		expect(await v.store.clone("page", "next")).toBe("cloned");
		const copy = v.files.get(".handwriting/next.json");
		const early = await readImageBytes(v.store, "next", "a");
		const earlyFiles = pictureFiles(v.files);
		if (!arrivesFirst) v.files.set(".handwriting/page+a.hwi", bytes(1));
		return {
			v, original, copy, early, earlyFiles,
			originalRead: await readImageBytes(v.store, "page", "a"),
			copyRead: await readImageBytes(v.store, "next", "a"),
		};
	}

	it("the file is there at the copy, and the copy shows the picture", async () => {
		const r = await road(true);
		expect(r.originalRead).toStrictEqual(bytes(1));
		expect(r.copyRead).toStrictEqual(bytes(1));
	});

	it("before the original's file lands, the copy shows no picture and gets no file", async () => {
		const r = await road(false);
		expect(r.early).toBeNull();
		expect(r.earlyFiles).toEqual([]);
	});

	it("once the original's file lands, the copy gets its own file with the same bytes", async () => {
		const r = await road(false);
		expect(r.originalRead).toStrictEqual(bytes(1));
		expect(r.copyRead).toStrictEqual(bytes(1));
		expect(r.v.files.get(".handwriting/next+a.hwi")).toStrictEqual(bytes(1));
	});

	it("the copy keeps its picture after the original's picture file is removed", async () => {
		const r = await road(false);
		r.v.files.delete(".handwriting/page+a.hwi");
		expect(await readImageBytes(r.v.store, "next", "a")).toStrictEqual(bytes(1));
	});

	it("the pages stay byte-same and no picture file is deleted", async () => {
		const r = await road(false);
		expect(r.v.files.get(".handwriting/page.json")).toBe(r.original);
		expect(r.v.files.get(".handwriting/next.json")).toBe(r.copy);
		expect(removedPictures(r.v.adapter.remove)).toEqual([]);
	});

	it("on another device, which gets the copy's page and has the original's file, the copy gets its own file", async () => {
		const v = vault();
		v.files.set(".handwriting/page.json", serializePage(sheet("page", [img()])));
		v.files.set(".handwriting/page+a.hwi", bytes(1));
		v.files.set(".handwriting/next.json", serializePage(sheet("next", [img()])));
		expect(await readImageBytes(v.store, "next", "a")).toStrictEqual(bytes(1));
		expect(v.files.get(".handwriting/next+a.hwi")).toStrictEqual(bytes(1));
	});

	it("two different files under the same picture id are not guessed between", async () => {
		const v = vault();
		v.files.set(".handwriting/next.json", serializePage(sheet("next", [img()])));
		v.files.set(".handwriting/page.json", serializePage(sheet("page", [img()])));
		v.files.set(".handwriting/other.json", serializePage(sheet("other", [img()])));
		v.files.set(".handwriting/page+a.hwi", bytes(1));
		v.files.set(".handwriting/other+a.hwi", bytes(2));
		expect(await readImageBytes(v.store, "next", "a")).toBeNull();
		expect(v.files.has(".handwriting/next+a.hwi")).toBe(false);
	});

	it("a file whose page id has no live page placing that picture is no source", async () => {
		const v = vault();
		v.files.set(".handwriting/next.json", serializePage(sheet("next", [img()])));
		v.files.set(".handwriting/page.json", serializePage(sheet("page", [img("c")])));
		v.files.set(".handwriting/page+a.hwi", bytes(1));
		v.files.set(".handwriting/gone+a.hwi", bytes(1));
		v.files.set(".handwriting/next.conflict-1.json", serializePage(sheet("kept", [img()])));
		v.files.set(".handwriting/kept+a.hwi", bytes(1));
		expect(await readImageBytes(v.store, "next", "a")).toBeNull();
		expect(v.files.has(".handwriting/next+a.hwi")).toBe(false);
	});
});

describe("the folder listing behind a note's missing pictures", () => {
	afterEach(() => { vi.restoreAllMocks(); });

	const ids = ["a", "b", "c", "d", "e", "f"];
	function missing() {
		const v = vault();
		const images = ids.map((id, z) => img(id, z));
		v.files.set(".handwriting/page.json", serializePage(sheet("page", images)));
		v.files.set(".handwriting/next.json", serializePage(sheet("next", images)));
		const now = vi.spyOn(performance, "now").mockReturnValue(5000);
		const list = vi.spyOn(v.adapter, "list");
		const open = async () => {
			const first = await Promise.all(ids.slice(0, 4).map(id => readImageBytes(v.store, "next", id)));
			for (const id of ids.slice(4)) first.push(await readImageBytes(v.store, "next", id));
			return first;
		};
		return { v, now, list, open };
	}

	it("is read once for all of them at an open, and once more at the next, which finds the files that came in between", async () => {
		const m = missing();
		expect(await m.open()).toEqual(ids.map(() => null));
		expect(m.list).toHaveBeenCalledTimes(1);
		ids.forEach((id, n) => m.v.files.set(`.handwriting/page+${id}.hwi`, bytes(n)));
		expect(await m.open()).toStrictEqual(ids.map((_, n) => bytes(n)));
		expect(m.list).toHaveBeenCalledTimes(2);
		ids.forEach((id, n) => expect(m.v.files.get(`.handwriting/next+${id}.hwi`)).toStrictEqual(bytes(n)));
	});

	it("is read again for a picture first asked for more than a second later", async () => {
		const m = missing();
		expect(await readImageBytes(m.v.store, "next", "a")).toBeNull();
		m.v.files.set(".handwriting/page+b.hwi", bytes(2));
		m.now.mockReturnValue(6001);
		expect(await readImageBytes(m.v.store, "next", "b")).toStrictEqual(bytes(2));
		expect(m.list).toHaveBeenCalledTimes(2);
	});

	it("is not read for a picture whose own file is there", async () => {
		const m = missing();
		m.v.files.set(".handwriting/next+a.hwi", bytes(1));
		expect(await readImageBytes(m.v.store, "next", "a")).toStrictEqual(bytes(1));
		expect(m.list).not.toHaveBeenCalled();
	});
});

describe.each([[".handwriting", "handwriting"], ["handwriting", ".handwriting"]])("a note in %s whose picture file in %s is still empty", (own, other) => {
	const empty = () => new ArrayBuffer(0);
	const late = other + "/page+a.hwi";

	function waiting(file = empty()) {
		const v = vault(own);
		v.dirs.add(other);
		v.files.set(own + "/page.json", serializePage(sheet("page", [img()])));
		v.files.set(late, file);
		return v;
	}
	const scratch = (files: Map<string, unknown>) => [...files.keys()].filter(p => p.endsWith(".tmp"));

	it("the picture is not there yet, and nothing is copied from the empty file", async () => {
		const v = waiting();
		expect(await readImageBytes(v.store, "page", "a")).toBeNull();
		expect(pictureFiles(v.files)).toEqual([late]);
		expect(v.files.get(late)).toStrictEqual(empty());
		expect(v.adapter.appendBinary).not.toHaveBeenCalled();
	});

	it("once the bytes have arrived, the next read finds them and the note keeps its own file", async () => {
		const v = waiting();
		await readImageBytes(v.store, "page", "a");
		v.files.set(late, bytes(1));
		expect(await readImageBytes(v.store, "page", "a")).toStrictEqual(bytes(1));
		expect(v.files.get(own + "/page+a.hwi")).toStrictEqual(bytes(1));
		expect(v.files.get(late)).toStrictEqual(bytes(1));
		v.files.delete(late);
		expect(await readImageBytes(v.store, "page", "a")).toStrictEqual(bytes(1));
	});

	it("a file with bytes in it is found and kept at the first read", async () => {
		const v = waiting(bytes(1));
		expect(await readImageBytes(v.store, "page", "a")).toStrictEqual(bytes(1));
		expect(v.files.get(own + "/page+a.hwi")).toStrictEqual(bytes(1));
		expect(v.files.get(late)).toStrictEqual(bytes(1));
	});

	it("a copied note takes the picture from the original's file instead", async () => {
		const v = waiting();
		v.files.set(own + "/page+a.hwi", bytes(1));
		v.files.set(own + "/next.json", serializePage(sheet("next", [img()])));
		v.files.set(other + "/next+a.hwi", empty());
		expect(await readImageBytes(v.store, "next", "a")).toStrictEqual(bytes(1));
		expect(v.files.get(own + "/next+a.hwi")).toStrictEqual(bytes(1));
	});

	it("a move to a third folder takes no empty file along, and the picture is found there once its bytes arrive", async () => {
		const v = waiting();
		const page = v.files.get(own + "/page.json");
		expect(await migrateInkFolder(v.adapter, own, "Ink")).toMatchObject({ moved: 1, skipped: 0 });
		v.store.useInkFolder("Ink");
		expect(v.files.get("Ink/page.json")).toBe(page);
		expect(pictureFiles(v.files)).toEqual([late]);
		v.files.set(late, bytes(1));
		expect(await readImageBytes(v.store, "page", "a")).toStrictEqual(bytes(1));
		expect(v.files.get("Ink/page+a.hwi")).toStrictEqual(bytes(1));
	});

	it("the ink trash gets no empty file, and the note that comes back finds the picture once its bytes arrive", async () => {
		const v = waiting();
		expect(await v.store.remove("page")).toBe(true);
		expect(pictureFiles(v.files)).toEqual([late]);
		const again = new PageStore({ vault: { adapter: v.adapter } }, own);
		expect((await again.load("page"))?.data.images).toEqual([img()]);
		expect(pictureFiles(v.files)).toEqual([late]);
		v.files.set(late, bytes(1));
		expect(await readImageBytes(again, "page", "a")).toStrictEqual(bytes(1));
	});

	it("putting a page back under another id copies its other picture and nothing for the empty one", async () => {
		const v = waiting();
		const page = sheet("page", [img(), img("b", 1)]);
		v.files.set(own + "/page.json", serializePage(page));
		v.files.set(own + "/page+b.hwi", bytes(2));
		await carryImageFiles(v.adapter, own + "/page.json", own + "/next.json", page, "next", () => {});
		expect(pictureFiles(v.files)).toEqual([late, own + "/next+b.hwi", own + "/page+b.hwi"].sort());
		expect(v.files.get(own + "/next+b.hwi")).toStrictEqual(bytes(2));
		expect(v.files.get(own + "/page+b.hwi")).toStrictEqual(bytes(2));
		expect(v.files.get(late)).toStrictEqual(empty());
		expect(scratch(v.files)).toEqual([]);
	});

	it("putting a page back under another id copies a file with bytes in it to both names", async () => {
		const v = waiting(bytes(1));
		await carryImageFiles(v.adapter, own + "/page.json", own + "/next.json", sheet("page", [img()]), "next", () => {});
		for (const path of [late, own + "/page+a.hwi", own + "/next+a.hwi"]) expect(v.files.get(path)).toStrictEqual(bytes(1));
		expect(pictureFiles(v.files)).toHaveLength(3);
		expect(scratch(v.files)).toEqual([]);
	});

	async function choose(live: ImageData[]) {
		const v = waiting(), picked = own + "/page.conflict-1.json", to = own + "/page.json";
		const text = serializePage(sheet("old", [img()]));
		v.files.set(to, serializePage(sheet("page", live)));
		v.files.set(picked, text);
		v.files.set(own + "/old+a.hwi", bytes(1));
		await carryImageFiles(v.adapter, picked, to, text, "page", () => {}, "keep-served", undefined, async () => to);
		expect(v.files.get(own + "/old+a.hwi")).toStrictEqual(bytes(1));
		expect(v.files.get(late)).toStrictEqual(empty());
		expect(scratch(v.files)).toEqual([]);
		return v;
	}

	it("a picked page brings its picture along where the live page places none by that id", async () => {
		const v = await choose([]);
		expect(v.files.get(own + "/page+a.hwi")).toStrictEqual(bytes(1));
	});

	it("a picked page does not take the name of a picture the live page still waits for", async () => {
		const v = await choose([img()]);
		expect(v.files.has(own + "/page+a.hwi")).toBe(false);
		v.files.set(late, bytes(2));
		expect(await readImageBytes(v.store, "page", "a")).toStrictEqual(bytes(2));
	});
});

it("a note in a folder of its own looks past an empty picture file in one ink folder to the full one in the other", async () => {
	const v = vault("Ink");
	v.files.set("Ink/page.json", serializePage(sheet("page", [img()])));
	v.files.set(".handwriting/page+a.hwi", new ArrayBuffer(0));
	v.files.set("handwriting/page+a.hwi", bytes(1));
	expect(await readImageBytes(v.store, "page", "a")).toStrictEqual(bytes(1));
	expect(v.files.get("Ink/page+a.hwi")).toStrictEqual(bytes(1));
});

import { describe, expect, it } from "vitest";
import {
	DEFAULT_INK_FOLDER,
	FolderChangeSteps,
	MigrationAdapter,
	SYNCED_INK_FOLDER,
	adoptInkFolder,
	changeFolder,
	deviceNamePart,
	ensureFolder,
	baseName,
	inkFolderSyncs,
	isLiveSidecarName,
	isSidecarFile,
	migrateInkFolder,
	normalizeInkFolder,
	parseSaveTmpName,
	saveTmpFileName,
} from "./InkFolder";

describe("normalizeInkFolder", () => {
	it("keeps an ordinary folder name", () => {
		expect(normalizeInkFolder("handwriting")).toBe("handwriting");
		expect(normalizeInkFolder(".handwriting")).toBe(".handwriting");
		expect(normalizeInkFolder("assets/ink")).toBe("assets/ink");
	});

	it("tidies the shapes people actually type", () => {
		expect(normalizeInkFolder("  handwriting  ")).toBe("handwriting");
		expect(normalizeInkFolder("/handwriting/")).toBe("handwriting");
		expect(normalizeInkFolder("assets\\\\ink")).toBe("assets/ink");
		expect(normalizeInkFolder("./ink")).toBe("ink");
	});

	it("refuses anything that could write outside the vault", () => {
		expect(normalizeInkFolder("../../secrets")).toBe(DEFAULT_INK_FOLDER);
		expect(normalizeInkFolder("ink/../../..")).toBe(DEFAULT_INK_FOLDER);
		expect(normalizeInkFolder("C:/Windows")).toBe(DEFAULT_INK_FOLDER);
	});

	it("falls back to the default for empty or non-string input", () => {
		expect(normalizeInkFolder("")).toBe(DEFAULT_INK_FOLDER);
		expect(normalizeInkFolder("   ")).toBe(DEFAULT_INK_FOLDER);
		expect(normalizeInkFolder("/")).toBe(DEFAULT_INK_FOLDER);
		expect(normalizeInkFolder(undefined)).toBe(DEFAULT_INK_FOLDER);
		expect(normalizeInkFolder(42)).toBe(DEFAULT_INK_FOLDER);
	});
});

describe("inkFolderSyncs", () => {
	it("knows a dot-folder will not reach another device", () => {
		expect(inkFolderSyncs(".handwriting")).toBe(false);
		expect(inkFolderSyncs("assets/.ink")).toBe(false);
	});

	it("says yes for an ordinary folder", () => {
		expect(inkFolderSyncs("handwriting")).toBe(true);
		expect(inkFolderSyncs("assets/ink")).toBe(true);
	});
});

describe("isSidecarFile / baseName", () => {
	it("claims pages, interrupted writes and the recovery copies", () => {
		expect(isSidecarFile("abc.json")).toBe(true);
		expect(isSidecarFile("abc.json.tmp")).toBe(true);
		expect(isSidecarFile("abc.damaged-1700000000.json")).toBe(true);
		expect(isSidecarFile("abc.conflict-1700000000.json")).toBe(true);
		expect(isSidecarFile("abc.conflict-1700000000-2.json")).toBe(true);
	});

	it("claims nothing that is not ours", () => {
		expect(isSidecarFile("notes.md")).toBe(false);
		expect(isSidecarFile("README")).toBe(false);
		expect(isSidecarFile("foo.txt")).toBe(false);
	});

	it("takes the last segment of a path", () => {
		expect(baseName(".handwriting/abc.json")).toBe("abc.json");
		expect(baseName("abc.json")).toBe("abc.json");
	});
});

describe("isLiveSidecarName - a page, not the residue of an accident", () => {
	it("claims page files", () => {
		expect(isLiveSidecarName("abc.json")).toBe(true);
		expect(isLiveSidecarName("pdf-9f86d081-2.json")).toBe(true);
	});

	it("refuses the recovery copies and the interrupted write", () => {
		expect(isLiveSidecarName("abc.conflict-1700000000.json")).toBe(false);
		expect(isLiveSidecarName("abc.conflict-1700000000-2.json")).toBe(false);
		expect(isLiveSidecarName("abc.damaged-1700000000.json")).toBe(false);
		expect(isLiveSidecarName("abc.json.tmp")).toBe(false);
		expect(isLiveSidecarName("abc.json.flush")).toBe(false);
		expect(isLiveSidecarName("abc.superseded-1700000000.json")).toBe(false);
		expect(isLiveSidecarName("abc.flush-conflict-1700000000-2.json")).toBe(false);
	});

	it("and every one of those still travels when the folder changes", () => {
		for (const n of [
			"abc.conflict-1700000000.json",
			"abc.damaged-1700000000.json",
			"abc.json.tmp",
			"abc.json.flush",
			"abc.superseded-1700000000.json",
			"abc.flush-conflict-1700000000.json",
		]) {
			expect(isSidecarFile(n)).toBe(true);
		}
	});
});

function fakeAdapter(
	files: string[],
	existing: string[] = [],
	contents: Record<string, string> = {}
): {
	adapter: MigrationAdapter;
	renames: Array<[string, string]>;
	made: string[];
} {
	const present = new Set([...files, ...existing, ".handwriting"]);
	const renames: Array<[string, string]> = [];
	const made: string[] = [];
	return {
		renames,
		made,
		adapter: {
			exists: (p) => Promise.resolve(present.has(p)),
			mkdir: (p) => {
				made.push(p);
				present.add(p);
				return Promise.resolve();
			},
			rename: (from, to) => {
				renames.push([from, to]);
				present.delete(from);
				present.add(to);
				return Promise.resolve();
			},
			list: () => Promise.resolve({ files, folders: [".handwriting/trash"] }),
			...(Object.keys(contents).length > 0
				? { read: (p: string) => Promise.resolve(contents[p] ?? "") }
				: {}),
		},
	};
}

describe("migrateInkFolder", () => {
	it("moves every sidecar to the new folder", async () => {
		const { adapter, renames, made } = fakeAdapter([
			".handwriting/a.json",
			".handwriting/b.json",
			".handwriting/c.json.tmp",
		]);
		const r = await migrateInkFolder(adapter, ".handwriting", "handwriting");
		expect(r).toEqual({ moved: 3, skipped: 0, unsupported: false });
		expect(made).toContain("handwriting");
		expect(renames).toContainEqual([".handwriting/a.json", "handwriting/a.json"]);
		expect(renames).toContainEqual([".handwriting/c.json.tmp", "handwriting/c.json.tmp"]);
	});

	it("carries a background flush's carrier and the copies its recovery keeps", async () => {
		const { adapter, renames } = fakeAdapter([
			".handwriting/a.json",
			".handwriting/a.json.flush",
			".handwriting/a.superseded-1700000000.json",
			".handwriting/a.flush-conflict-1700000001.json",
		]);
		const r = await migrateInkFolder(adapter, ".handwriting", "handwriting");
		expect(r).toEqual({ moved: 4, skipped: 0, unsupported: false });
		expect(renames).toContainEqual([".handwriting/a.json.flush", "handwriting/a.json.flush"]);
		expect(renames).toContainEqual([
			".handwriting/a.superseded-1700000000.json",
			"handwriting/a.superseded-1700000000.json",
		]);
	});

	it("never overwrites a name already at the destination", async () => {
		const { adapter, renames } = fakeAdapter(
			[".handwriting/a.json", ".handwriting/b.json"],
			["handwriting/a.json"]
		);
		const r = await migrateInkFolder(adapter, ".handwriting", "handwriting");
		expect(r).toEqual({ moved: 1, skipped: 1, unsupported: false });
		expect(renames).toEqual([[".handwriting/b.json", "handwriting/b.json"]]);
	});

	it("leaves files it does not own alone, and takes the ones it does", async () => {
		const { adapter, renames } = fakeAdapter([
			".handwriting/a.json",
			".handwriting/README.md",
			".handwriting/old.damaged-99.json",
		]);
		const r = await migrateInkFolder(adapter, ".handwriting", "handwriting");
		expect(r.moved).toBe(2);
		expect(renames).toContainEqual([".handwriting/a.json", "handwriting/a.json"]);
		expect(renames).toContainEqual([
			".handwriting/old.damaged-99.json",
			"handwriting/old.damaged-99.json",
		]);
		expect(renames.flat()).not.toContain(".handwriting/README.md");
	});

	it("leaves a bare .json that is not one of our pages alone, when it can read to check", async () => {
		const { adapter, renames } = fakeAdapter([".handwriting/a.json", ".handwriting/notes.json"], [], {
			".handwriting/a.json": JSON.stringify({ schemaVersion: 3, pageId: "a", strokes: [] }),
			".handwriting/notes.json": JSON.stringify({ title: "shopping list", items: ["eggs"] }),
		});
		const r = await migrateInkFolder(adapter, ".handwriting", "handwriting");
		expect(r.moved).toBe(1);
		expect(renames).toContainEqual([".handwriting/a.json", "handwriting/a.json"]);
		expect(renames.flat()).not.toContain(".handwriting/notes.json");
	});

	it("moves a truncated page that kept its bare name, and still leaves parseable non-pages alone", async () => {
		const full = JSON.stringify({ schemaVersion: 3, pageId: "t", strokes: [{ id: "s" }] });
		const { adapter, renames } = fakeAdapter(
			[".handwriting/t.json", ".handwriting/notes.json"],
			[],
			{
				".handwriting/t.json": full.slice(0, full.length - 9),
				".handwriting/notes.json": JSON.stringify({ title: "shopping list" }),
			}
		);
		const r = await migrateInkFolder(adapter, ".handwriting", "handwriting");
		expect(r.moved).toBe(1);
		expect(renames).toContainEqual([".handwriting/t.json", "handwriting/t.json"]);
		expect(renames.flat()).not.toContain(".handwriting/notes.json");
	});

	it("still moves a bare .json when the adapter cannot read (old behaviour, degraded not broken)", async () => {
		const { adapter, renames } = fakeAdapter([".handwriting/a.json", ".handwriting/notes.json"]);
		const r = await migrateInkFolder(adapter, ".handwriting", "handwriting");
		expect(r.moved).toBe(2);
		expect(renames).toContainEqual([".handwriting/notes.json", "handwriting/notes.json"]);
	});

	it("creates a nested destination one segment at a time", async () => {
		const { adapter, made } = fakeAdapter([".handwriting/a.json"]);
		await migrateInkFolder(adapter, ".handwriting", "assets/ink");
		expect(made).toEqual(["assets", "assets/ink"]);
	});

	it("creates the destination even with nothing to move", async () => {
		const { adapter, made } = fakeAdapter([]);
		const r = await migrateInkFolder(adapter, ".handwriting", "handwriting");
		expect(r.moved).toBe(0);
		expect(made).toContain("handwriting");
	});

	it("does nothing when the folder has not changed", async () => {
		const { adapter, renames } = fakeAdapter([".handwriting/a.json"]);
		const r = await migrateInkFolder(adapter, ".handwriting", ".handwriting");
		expect(r).toEqual({ moved: 0, skipped: 0, unsupported: false });
		expect(renames).toEqual([]);
	});

	it("reports rather than guesses when it cannot enumerate", async () => {
		const { adapter } = fakeAdapter([".handwriting/a.json"]);
		delete (adapter as { list?: unknown }).list;
		const r = await migrateInkFolder(adapter, ".handwriting", "handwriting");
		expect(r.unsupported).toBe(true);
		expect(r.moved).toBe(0);
	});

	it("leaves every unmoved file in place when one rename fails", async () => {
		const { adapter } = fakeAdapter([".handwriting/a.json", ".handwriting/b.json"]);
		adapter.rename = () => Promise.reject(new Error("disk full"));
		await expect(migrateInkFolder(adapter, ".handwriting", "handwriting")).rejects.toThrow(
			"disk full"
		);
	});
});

function recordingSteps(over: Partial<FolderChangeSteps> = {}): {
	steps: FolderChangeSteps;
	order: string[];
} {
	const order: string[] = [];
	const steps: FolderChangeSteps = {
		settle: () => {
			order.push("settle");
			return Promise.resolve(true);
		},
		migrate: () => {
			order.push("migrate");
			return Promise.resolve({ moved: 2, skipped: 0, unsupported: false });
		},
		repoint: () => {
			order.push("repoint");
		},
		persist: () => {
			order.push("persist");
			return Promise.resolve();
		},
		...over,
	};
	return { steps, order };
}

describe("changeFolder (the ordering IS the safety story)", () => {
	it("settles, moves, repoints, then persists - in that order", async () => {
		const { steps, order } = recordingSteps();
		const out = await changeFolder(steps, ".handwriting", "handwriting");
		expect(out).toEqual({ kind: "moved", result: { moved: 2, skipped: 0, unsupported: false } });
		expect(order).toEqual(["settle", "migrate", "repoint", "persist"]);
	});

	it("holds writes across the move AND the repoint, and releases after", async () => {
		const { steps, order } = recordingSteps({
			holdWrites: () => order.push("hold"),
			releaseWrites: () => order.push("release"),
		});
		await changeFolder(steps, ".handwriting", "handwriting");
		expect(order).toEqual(["settle", "hold", "migrate", "repoint", "release", "persist"]);
	});

	it("releases the hold when the migration throws", async () => {
		const { steps, order } = recordingSteps({
			holdWrites: () => order.push("hold"),
			releaseWrites: () => order.push("release"),
			migrate: () => {
				order.push("migrate");
				return Promise.reject(new Error("disk full"));
			},
		});
		await expect(changeFolder(steps, ".handwriting", "handwriting")).rejects.toThrow("disk full");
		expect(order).toEqual(["settle", "hold", "migrate", "release"]);
	});

	it("releases the hold when the vault cannot enumerate", async () => {
		const { steps, order } = recordingSteps({
			holdWrites: () => order.push("hold"),
			releaseWrites: () => order.push("release"),
			migrate: () => {
				order.push("migrate");
				return Promise.resolve({ moved: 0, skipped: 0, unsupported: true });
			},
		});
		expect(await changeFolder(steps, ".handwriting", "handwriting")).toEqual({
			kind: "unsupported",
		});
		expect(order).toEqual(["settle", "hold", "migrate", "release"]);
	});

	it("does nothing at all when the folder has not changed", async () => {
		const { steps, order } = recordingSteps();
		expect(await changeFolder(steps, "ink", "ink")).toEqual({ kind: "unchanged" });
		expect(order).toEqual([]);
	});

	it("never moves a file while writes are still in flight", async () => {
		const { steps, order } = recordingSteps();
		steps.settle = () => {
			order.push("settle");
			return Promise.resolve(false);
		};
		expect(await changeFolder(steps, ".handwriting", "handwriting")).toEqual({ kind: "busy" });
		expect(order).toEqual(["settle"]);
	});

	it("does not repoint when the vault cannot enumerate", async () => {
		const { steps, order } = recordingSteps({
			migrate: () => {
				order.push("migrate");
				return Promise.resolve({ moved: 0, skipped: 0, unsupported: true });
			},
		});
		expect(await changeFolder(steps, ".handwriting", "handwriting")).toEqual({
			kind: "unsupported",
		});
		expect(order).toEqual(["settle", "migrate"]);
	});

	it("repoints before persisting, so a failed save cannot claim a move", async () => {
		const { steps, order } = recordingSteps({
			persist: () => {
				order.push("persist");
				return Promise.reject(new Error("disk full"));
			},
		});
		await expect(changeFolder(steps, ".handwriting", "handwriting")).rejects.toThrow("disk full");
		expect(order).toEqual(["settle", "migrate", "repoint", "persist"]);
	});
});

describe("ensureFolder raced by a concurrent creator", () => {
	it("treats a lost mkdir race as success when the folder exists after all", async () => {
		const dirs = new Set<string>();
		const adapter = {
			exists: async (p: string) => dirs.has(p),
			mkdir: async (p: string) => {
				if (dirs.has(p)) throw new Error("EEXIST: folder exists");
				dirs.add(p);
			},
			read: async () => "",
			write: async () => {},
			rename: async () => {},
			remove: async () => {},
			stat: async () => null,
		};
		let releaseExists!: () => void;
		const hold = new Promise<void>((r) => (releaseExists = r));
		const gated = {
			...adapter,
			exists: async (p: string) => {
				const had = dirs.has(p);
				await hold;
				return had;
			},
		};
		const a = ensureFolder(gated, ".handwriting");
		const b = ensureFolder(gated, ".handwriting");
		releaseExists();
		await expect(Promise.all([a, b])).resolves.toBeDefined();
		expect(dirs.has(".handwriting")).toBe(true);
	});
});

describe("adoptInkFolder (no data.json to ask)", () => {
	const fs = (...present: string[]) => ({
		exists: async (p: string) => present.includes(p),
	});

	it("takes the synced folder when that is the one with ink in it", async () => {
		expect(await adoptInkFolder(fs(SYNCED_INK_FOLDER))).toBe(SYNCED_INK_FOLDER);
	});

	it("takes the default when that is the one that exists", async () => {
		expect(await adoptInkFolder(fs(DEFAULT_INK_FOLDER))).toBe(DEFAULT_INK_FOLDER);
	});

	it("takes the default in a vault with neither - a genuinely new install", async () => {
		expect(await adoptInkFolder(fs())).toBe(DEFAULT_INK_FOLDER);
	});

	it("takes the default when both exist, and leaves the choice to the user", async () => {
		expect(await adoptInkFolder(fs(DEFAULT_INK_FOLDER, SYNCED_INK_FOLDER))).toBe(
			DEFAULT_INK_FOLDER
		);
	});

	const withFiles = (contents: Record<string, string[]>) => ({
		exists: async (p: string) => p in contents,
		list: async (p: string) => {
			const files = contents[p];
			if (files === undefined) throw new Error(`ENOENT ${p}`);
			return { files: files.map((f) => `${p}/${f}`), folders: [] };
		},
	});

	it("ignores an EMPTY .handwriting beside a populated handwriting/", async () => {
		expect(
			await adoptInkFolder(
				withFiles({ [DEFAULT_INK_FOLDER]: [], [SYNCED_INK_FOLDER]: ["page-1.json"] })
			)
		).toBe(SYNCED_INK_FOLDER);
	});

	it("ignores a .handwriting holding only non-sidecar files", async () => {
		expect(
			await adoptInkFolder(
				withFiles({
					[DEFAULT_INK_FOLDER]: ["ocr-model.bin", "notes.md"],
					[SYNCED_INK_FOLDER]: ["page-1.json"],
				})
			)
		).toBe(SYNCED_INK_FOLDER);
	});

	it("ignores a .handwriting holding only the wreckage of an earlier fork", async () => {
		expect(
			await adoptInkFolder(
				withFiles({
					[DEFAULT_INK_FOLDER]: ["page-1.conflict-1700000000.json"],
					[SYNCED_INK_FOLDER]: ["page-1.json", "page-2.json"],
				})
			)
		).toBe(SYNCED_INK_FOLDER);
	});

	it("ignores damaged copies and interrupted writes the same way", async () => {
		expect(
			await adoptInkFolder(
				withFiles({
					[DEFAULT_INK_FOLDER]: ["page-1.damaged-1700000000.json", "page-3.json.tmp"],
					[SYNCED_INK_FOLDER]: ["page-1.json"],
				})
			)
		).toBe(SYNCED_INK_FOLDER);
	});

	it("ignores a folder holding only a flush carrier and the copies its recovery keeps", async () => {
		expect(
			await adoptInkFolder(
				withFiles({
					[DEFAULT_INK_FOLDER]: [
						"page-1.json.flush",
						"page-1.superseded-1700000000.json",
						"page-1.flush-conflict-1700000001.json",
					],
					[SYNCED_INK_FOLDER]: ["page-1.json"],
				})
			)
		).toBe(SYNCED_INK_FOLDER);
	});

	it("a real page beside the wreckage still counts", async () => {
		expect(
			await adoptInkFolder(
				withFiles({
					[DEFAULT_INK_FOLDER]: ["page-1.conflict-1700000000.json", "page-9.json"],
					[SYNCED_INK_FOLDER]: ["page-1.json"],
				})
			)
		).toBe(DEFAULT_INK_FOLDER);
	});

	it("still prefers .handwriting when BOTH hold pages - unchanged on purpose", async () => {
		expect(
			await adoptInkFolder(
				withFiles({
					[DEFAULT_INK_FOLDER]: ["page-1.json"],
					[SYNCED_INK_FOLDER]: ["page-2.json"],
				})
			)
		).toBe(DEFAULT_INK_FOLDER);
	});

	it("falls back to existence when neither folder holds a page", async () => {
		expect(await adoptInkFolder(withFiles({ [DEFAULT_INK_FOLDER]: [] }))).toBe(
			DEFAULT_INK_FOLDER
		);
		expect(await adoptInkFolder(withFiles({ [SYNCED_INK_FOLDER]: [] }))).toBe(
			SYNCED_INK_FOLDER
		);
	});
});

describe("deviceNamePart - the device part of a save's scratch name", () => {
	it("two fallback install ids minted in the same second give two parts", () => {
		const a = deviceNamePart("page-1797151234567-k3x9q2");
		const b = deviceNamePart("page-1797151234890-p0w1za");
		expect(a, "two installs, two scratch names").not.toBe(b);
	});

	it("one id gives one part every time, letters and digits only; no id gives local", () => {
		for (const id of ["a1b2c3d4-0000-4000-8000-000000000001", "page-1797151234567-k3x9q2"]) {
			expect(deviceNamePart(id)).toBe(deviceNamePart(id));
			expect(deviceNamePart(id)).toMatch(/^[A-Za-z0-9]{1,16}$/);
			expect(parseSaveTmpName(saveTmpFileName({ pageId: "p1", device: deviceNamePart(id) }))?.device).toBe(deviceNamePart(id));
		}
		expect(deviceNamePart(null)).toBe("local");
		expect(deviceNamePart("")).toBe("local");
	});
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installFakeWindow } from "../../test/routerHarness";
import { pageText, rowFor, runFind } from "../../test/recover/findHarness";
import { recoverRig, requireRecover } from "../../test/recover/recoverHarness";
import { ReplaceDisk, requireReplace, rig } from "../../test/recover/replaceHarness";
import { PageStore } from "../persistence/PageStore";

const folder = ".handwriting", trash = folder + "/trash", source = trash + "/Z-5000.json";
const box = { id: "a", x: 4, y: 5, width: 20, height: 15, z: 0 };
const images = [box, { ...box, id: "b", z: 1 }];
const content = (n: number) => new Uint8Array([n, 12]).buffer;
const now = () => 9000;
let undoWindow: () => void;

describe("an image beside recovered ink", () => {
	beforeEach(() => {
		undoWindow = installFakeWindow();
		vi.useFakeTimers();
	});
	afterEach(() => { vi.useRealTimers(); undoWindow(); });

	for (const action of ["Recover", "Replace"]) {
		it.each(["present", "absent", "second copy fails"])(action + " with image files %s", async state => {
			const disk = new ReplaceDisk();
			disk.dirs.add(folder);
			disk.dirs.add(trash);
			const original = pageText("Z", ["s1"], { images });
			disk.externalWrite(source, original);
			const data = new Map<string, ArrayBuffer>();
			const exists = disk.exists.bind(disk);
			const rename = disk.rename.bind(disk);
			let copies = 0;
			if (state !== "absent") {
				data.set(trash + "/Z+a.hwi", content(3));
				data.set(trash + "/Z+b.hwi", content(5));
				Object.assign(disk, {
					exists: async (p: string) => data.has(p) || await exists(p),
					readBinary: async (p: string) => data.get(p)!.slice(0),
					appendBinary: async (p: string, b: ArrayBuffer) => {
						if (disk.files.get(p) !== "") throw Error("missing scratch file");
						if (++copies === 2 && state === "second copy fails") throw Error("full");
						data.set(p, b.slice(0));
					},
					rename: async (p: string, to: string) => {
						const bytes = data.get(p);
						if (!bytes) return rename(p, to);
						if (data.has(to)) throw Error("destination exists");
						data.set(to, bytes);
						data.delete(p);
						disk.files.delete(p);
					},
				});
			}
			const row = async (lookups: Parameters<typeof runFind>[2]) => rowFor(await runFind(disk, [folder, "handwriting"], lookups), source);
			const success = state !== "second copy fails";
			if (action === "Recover") {
				const r = recoverRig(disk, folder, now, { ids: ["M"] });
				const result = await (await requireRecover()).recoverRow(await row(r.host.lookups), r.host);
				expect(result.recovered).toBe(success);
			} else {
				const r = rig(disk, folder, now, { notes: { M: ["M.md"] }, open: { path: "M.md", pageId: "M" } });
				const result = await (await requireReplace()).replaceRow(await row(r.host.lookups), r.host);
				expect(result.replaced).toBe(success);
			}
			if (!success) {
				expect(disk.files.has(folder + "/M.json")).toBe(false);
				expect(disk.files.get(source)).toBe(original);
			} else {
				const next = await new PageStore({ vault: { adapter: disk } }, folder, now).load("M");
				expect(next?.data.images).toEqual(images);
				expect(next?.data.strokes.map(s => s.id)).toEqual(["s1"]);
			}
			if (state === "present") {
				expect(data.get(folder + "/M+a.hwi")).toEqual(content(3));
				expect(data.get(folder + "/M+b.hwi")).toEqual(content(5));
			}
			if (state !== "absent") {
				expect(data.get(trash + "/Z+a.hwi")).toEqual(content(3));
				expect(data.get(trash + "/Z+b.hwi")).toEqual(content(5));
			}
		});
	}
});

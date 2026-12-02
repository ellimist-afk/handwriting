// Show file on a found row: the desktop opens the file window on the row's own file; a phone shows and copies its path.
import { describe, expect, it } from "vitest";
import { ListingAdapter, lookups, pageText, requireFind, rowFor, runFind, snapshot, type ShowFileHost } from "../../test/recover/findHarness";

const F = ".handwriting";
const FOLDERS = [F, "handwriting"];

interface Calls { full: string[]; reveal: string[]; show: string[]; copy: string[] }

function host(isDesktopApp: boolean): { host: ShowFileHost; calls: Calls } {
	const calls: Calls = { full: [], reveal: [], show: [], copy: [] };
	return {
		calls,
		host: {
			isDesktopApp,
			getFullPath: (p) => {
				calls.full.push(p);
				return `C:\\Vault\\${p.split("/").join("\\")}`;
			},
			reveal: (p) => {
				calls.reveal.push(p);
			},
			show: (t) => {
				calls.show.push(t);
			},
			copy: (t) => {
				calls.copy.push(t);
				return Promise.resolve();
			},
		},
	};
}

/** Two trash rows; Show file runs on the second, so the path must be that row's own. */
async function showOnSecondRow(isDesktopApp: boolean): Promise<{ calls: Calls; disk: ListingAdapter; before: string[]; logAt: number }> {
	const disk = new ListingAdapter();
	disk.dirs.add(F);
	disk.dirs.add(`${F}/trash`);
	disk.externalWrite(`${F}/trash/X-5000.json`, pageText("X", ["a"]));
	disk.externalWrite(`${F}/trash/Y-6000.json`, pageText("Y", ["b"]));
	const result = await runFind(disk, FOLDERS, lookups());
	const row = rowFor(result, `${F}/trash/Y-6000.json`);
	const before = snapshot(disk);
	const logAt = disk.log.length;
	const mod = await requireFind();
	const { host: h, calls } = host(isDesktopApp);
	await mod.showFile(row, h);
	return { calls, disk, before, logAt };
}

const OWN = "C:\\Vault\\.handwriting\\trash\\Y-6000.json";

describe("Show file", () => {
	it("on the desktop opens the file window on the row's own file, from the adapter's full path, and changes no file", async () => {
		const { calls, disk, before, logAt } = await showOnSecondRow(true);
		expect(calls.full, "the full path asked of the adapter").toEqual([`${F}/trash/Y-6000.json`]);
		expect(calls.reveal).toEqual([OWN]);
		expect({ show: calls.show, copy: calls.copy }, "nothing shown or copied").toEqual({ show: [], copy: [] });
		expect(disk.log.slice(logAt), "no write, rename or delete").toEqual([]);
		expect(snapshot(disk), "no file changed").toEqual(before);
	});

	it("on a phone or tablet shows the full path and copies it, and does nothing else", async () => {
		const { calls, disk, before, logAt } = await showOnSecondRow(false);
		expect(calls.reveal, "no file window").toEqual([]);
		expect(calls.copy).toEqual([OWN]);
		expect(calls.show).toHaveLength(1);
		expect(calls.show[0], "the shown text holds the full path").toContain(OWN);
		expect(disk.log.slice(logAt), "no write, rename or delete").toEqual([]);
		expect(snapshot(disk), "no file changed").toEqual(before);
	});
});

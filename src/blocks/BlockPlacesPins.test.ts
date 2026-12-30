import { describe, expect, it, vi } from "vitest";

import type { HandwritingPlugin } from "../main";
import { installRecycleOnDelete } from "../ink/RecycleOnDelete";
import { pageIdForPath } from "../inline/NoteChoiceHint";
import { PageIdIndex } from "../model/PageIdIndex";

const NOTE_ID = "11111111-2222-3333-4444-555555555555";
const BLOCK_1 = `${NOTE_ID}.block1`;
const BLOCK_2 = `${NOTE_ID}.block2`;

describe("A1, pin, green at base: the note's page-id property", () => {
	it("reads the note's own id, never a block's, with block pages beside the note", () => {
		const file = { path: "n.md" };
		const app = {
			vault: { getAbstractFileByPath: (p: string) => (p === "n.md" ? file : null) },
			metadataCache: { getFileCache: () => ({ frontmatter: { "handwriting-page-id": NOTE_ID } }) },
		};
		expect(pageIdForPath(app as never, "n.md")).toBe(NOTE_ID);
	});
});

describe("A5 and A8, pin, green at base: a deleted note's recycle", () => {
	it("removes only the note's page and drops only its camera and owner; its block pages stay", async () => {
		const proto = {} as HandwritingPlugin;
		installRecycleOnDelete(proto);
		const remove = vi.fn(async (_id: string) => {});
		const plugin = {
			findOtherCarrier: () => null,
			stemTwinExists: () => false,
			store: { remove },
			settings: {
				cameras: { [NOTE_ID]: { x: 0, y: 0, zoom: 1 }, other: { x: 1, y: 1, zoom: 1 } },
				pageOwners: { [NOTE_ID]: "n.md", other: "o.md" },
			},
			settingsDirty: false,
			flushSettings: async () => {},
		};
		await (proto as unknown as { recycleIfStillGone(id: string, path: string): Promise<void> }).recycleIfStillGone.call(
			plugin,
			NOTE_ID,
			"n.md"
		);
		expect(remove.mock.calls.map((c) => c[0]), "the recycle removed a page other than the note's").toEqual([NOTE_ID]);
		expect(remove.mock.calls.some((c) => c[0] === BLOCK_1 || c[0] === BLOCK_2)).toBe(false);
		expect(Object.keys(plugin.settings.cameras)).toEqual(["other"]);
		expect(Object.keys(plugin.settings.pageOwners)).toEqual(["other"]);
	});
});

describe("A7, pin, green at base: a renamed note's id ledger", () => {
	it("moves the note's id to the new path and never holds a block id", () => {
		const ids = new PageIdIndex();
		ids.register("n.md", NOTE_ID);
		ids.register("o.md", "other");
		ids.handleRename("n.md", "Folder/n renamed.md");
		expect(ids.snapshot(), "the rename re-keyed an id other than the note's, or kept the old path").toEqual({
			[NOTE_ID]: "Folder/n renamed.md",
			other: "o.md",
		});
		expect(ids.owner(BLOCK_1)).toBeUndefined();
		expect(ids.owner(BLOCK_2)).toBeUndefined();
		expect(ids.idsOf("Folder/n renamed.md")).toEqual([NOTE_ID]);
	});
});

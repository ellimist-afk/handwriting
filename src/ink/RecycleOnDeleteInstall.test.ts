import { describe, expect, it, vi } from "vitest";

import { RECYCLE_GRACE_MS, installRecycleOnDelete } from "./RecycleOnDelete";
import { HandwritingPlugin } from "../main";

const MOVED = ["onFileDeleted", "scheduleRecycle", "recycleIfStillGone", "stemTwinExists", "onBoardRenamed", "onBoardCreated"] as const;

type BarePlugin = {
	app: { vault: { getFiles(): { path: string; extension: string }[] } };
	stemTwinExists(deletedPath: string): boolean;
};

function expectInstalled(proto: object): void {
	for (const name of MOVED) {
		const d = Object.getOwnPropertyDescriptor(proto, name);
		expect(d, `${name} is not on the prototype`).toBeDefined();
		expect(typeof d!.value, name).toBe("function");
		expect(
			{ writable: d!.writable, enumerable: d!.enumerable, configurable: d!.configurable },
			name
		).toEqual({ writable: true, enumerable: false, configurable: true });
	}
}

describe("delete and recycle methods on the plugin prototype", () => {
	it("load with the recycle file imported first, and a moved method runs on a bare plugin", () => {
		expect(typeof installRecycleOnDelete).toBe("function");
		expect(RECYCLE_GRACE_MS).toBe(10_000);
		const plugin = Object.create(HandwritingPlugin.prototype) as BarePlugin;
		plugin.app = { vault: { getFiles: () => [{ path: "Notes/Kept.mdenc", extension: "mdenc" }] } };
		expect(plugin.stemTwinExists("Notes/Kept.md")).toBe(true);
		expect(plugin.stemTwinExists("Notes/Gone.md")).toBe(false);
	});

	it("every moved name is a prototype method with a class method's descriptor", () => {
		expectInstalled(HandwritingPlugin.prototype);
	});

	it("load with main imported first in a fresh module graph, and the install is the same", async () => {
		vi.resetModules();
		const main = await import("../main");
		const moved = await import("./RecycleOnDelete");
		expect(typeof moved.installRecycleOnDelete).toBe("function");
		expect(main.HandwritingPlugin).not.toBe(HandwritingPlugin);
		expectInstalled(main.HandwritingPlugin.prototype);
	});
});

import { describe, expect, it, vi } from "vitest";

import { installHeaderActions } from "./HeaderActions";
import { HandwritingPlugin } from "../main";

const MOVED = ["refreshHeaderActions", "registerHeaderActions", "applyCanvasChoice"] as const;

type BarePlugin = { headerActionRefresh: (() => void) | null; refreshHeaderActions(): void };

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

describe("header action methods on the plugin prototype", () => {
	it("load with the header actions file imported first, and a moved method runs on a bare plugin", () => {
		expect(typeof installHeaderActions).toBe("function");
		const plugin = Object.create(HandwritingPlugin.prototype) as BarePlugin;
		let refreshed = 0;
		plugin.headerActionRefresh = null;
		plugin.refreshHeaderActions();
		plugin.headerActionRefresh = () => { refreshed++; };
		plugin.refreshHeaderActions();
		expect(refreshed).toBe(1);
	});

	it("every moved name is a prototype method with a class method's descriptor", () => {
		expectInstalled(HandwritingPlugin.prototype);
	});

	it("load with main imported first in a fresh module graph, and the install is the same", async () => {
		vi.resetModules();
		const main = await import("../main");
		const moved = await import("./HeaderActions");
		expect(typeof moved.installHeaderActions).toBe("function");
		expect(main.HandwritingPlugin).not.toBe(HandwritingPlugin);
		expectInstalled(main.HandwritingPlugin.prototype);
	});
});

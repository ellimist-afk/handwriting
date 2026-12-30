import { describe, expect, it, vi } from "vitest";

import { installRegisterCommands } from "./RegisterCommands";
import { HandwritingPlugin } from "../main";

type Deps = Parameters<HandwritingPlugin["registerCommands"]>[0];

type BarePlugin = {
	addCommand(command: { id: string }): unknown;
	settings: { colorSizeCommands: boolean; devDiagnostics: boolean };
	gatedCommandDefs: Map<string, unknown>;
	registerCommands(deps: Deps): void;
};

function expectInstalled(proto: object): void {
	const d = Object.getOwnPropertyDescriptor(proto, "registerCommands");
	expect(d, "registerCommands is not on the prototype").toBeDefined();
	expect(typeof d!.value).toBe("function");
	expect({ writable: d!.writable, enumerable: d!.enumerable, configurable: d!.configurable }).toEqual({
		writable: true,
		enumerable: false,
		configurable: true,
	});
}

describe("command registrations on the plugin prototype", () => {
	it("load with the commands file imported first, and the registrations run on a bare plugin", () => {
		expect(typeof installRegisterCommands).toBe("function");
		const plugin = Object.create(HandwritingPlugin.prototype) as BarePlugin;
		const ids: string[] = [];
		plugin.addCommand = (command) => {
			ids.push(command.id);
			return command;
		};
		plugin.settings = { colorSizeCommands: false, devDiagnostics: false };
		plugin.gatedCommandDefs = new Map();
		const quiet = (): void => {};
		plugin.registerCommands({
			TRACE_UPLOAD_URL: "",
			loadedBuild: (version) => ({ version, sourceCommit: "", sourceTree: "", dirtyStatus: "", verified: false }),
			penInkCommandHost: {} as Deps["penInkCommandHost"],
			penToggleNoticeText: (on) => String(on),
			platformOs: () => "",
			showPenToggleNotice: quiet,
			showEraserToggleNotice: quiet,
			showLassoToggleNotice: quiet,
			showSpaceToggleNotice: quiet,
			showPanToggleNotice: quiet,
			showMouseInkToggleNotice: quiet,
		});
		expect(ids[0]).toBe("inline-tool-pen");
		expect(ids).toContain("delete-all-ink");
		expect(ids).not.toContain("inline-tool-eraser");
		expect(plugin.gatedCommandDefs.has("inline-tool-eraser")).toBe(true);
		expect(ids).not.toContain("open-pen-diagnostics");
	});

	it("registerCommands is a prototype method with a class method's descriptor", () => {
		expectInstalled(HandwritingPlugin.prototype);
	});

	it("load with main imported first in a fresh module graph, and the install is the same", async () => {
		vi.resetModules();
		const main = await import("../main");
		const moved = await import("./RegisterCommands");
		expect(typeof moved.installRegisterCommands).toBe("function");
		expect(main.HandwritingPlugin).not.toBe(HandwritingPlugin);
		expectInstalled(main.HandwritingPlugin.prototype);
	});
});

import { describe, expect, it, vi } from "vitest";

import mainSource from "../main.ts?raw";
import { installRegisterExportCommands } from "./RegisterExportCommands";
import { HandwritingPlugin } from "../main";

type BarePlugin = {
	addCommand(command: { id: string; name: string }): unknown;
	settings: { devDiagnostics: boolean };
	registerExportSelectionCommands(): void;
};

const IDS_DEV_OFF = [
	"export-ink-svg",
	"export-ink-pdf",
	"flatten-pdf-ink",
	"snip-pdf-selection",
	"delete-all-pdf-ink",
	"highlight-pdf-text-selection",
	"delete-selected-ink",
	"copy-selected-ink",
	"cut-selected-ink",
	"paste-ink",
	"attach-ink-to-text",
	"detach-ink",
	"lasso-link-to-note",
	"delete-all-ink",
];

function registered(devDiagnostics: boolean): { id: string; name: string }[] {
	const plugin = Object.create(HandwritingPlugin.prototype) as BarePlugin;
	const commands: { id: string; name: string }[] = [];
	plugin.addCommand = (command) => {
		commands.push({ id: command.id, name: command.name });
		return command;
	};
	plugin.settings = { devDiagnostics };
	plugin.registerExportSelectionCommands();
	return commands;
}

function registeredIds(devDiagnostics: boolean): string[] {
	return registered(devDiagnostics).map((c) => c.id);
}

function expectInstalled(proto: object): void {
	const d = Object.getOwnPropertyDescriptor(proto, "registerExportSelectionCommands");
	expect(d, "registerExportSelectionCommands is not on the prototype").toBeDefined();
	expect(typeof d!.value).toBe("function");
	expect({ writable: d!.writable, enumerable: d!.enumerable, configurable: d!.configurable }).toEqual({
		writable: true,
		enumerable: false,
		configurable: true,
	});
}

describe("export and selection command registrations on the plugin prototype", () => {
	it("load with the export file imported first, and the registrations run on a bare plugin", () => {
		expect(typeof installRegisterExportCommands).toBe("function");
		expect(registeredIds(false)).toEqual(IDS_DEV_OFF);
	});

	it("the split-ink check is registered only while devDiagnostics is on", () => {
		expect(registeredIds(false)).not.toContain("check-split-ink");
		expect(registeredIds(true)).toEqual([...IDS_DEV_OFF, "check-split-ink"]);
	});

	it("with devDiagnostics on, the split-ink check is named as the diagnostics commands are", () => {
		const split = registered(true).filter((c) => c.id === "check-split-ink");
		expect(split).toEqual([{ id: "check-split-ink", name: "Diagnostics: check for ink split across folders" }]);
	});

	it("registerExportSelectionCommands is a prototype method with a class method's descriptor", () => {
		expectInstalled(HandwritingPlugin.prototype);
	});

	it("main.ts installs it once, after registerCommands", () => {
		const text = mainSource.replace(/\r\n/g, "\n");
		const call = "installRegisterExportCommands(HandwritingPlugin.prototype);";
		expect(text.split(call)).toHaveLength(2);
		expect(text.indexOf(call)).toBeGreaterThan(text.indexOf("installRegisterCommands(HandwritingPlugin.prototype);"));
	});

	it("load with main imported first in a fresh module graph, and the install is the same", async () => {
		vi.resetModules();
		const main = await import("../main");
		const moved = await import("./RegisterExportCommands");
		expect(typeof moved.installRegisterExportCommands).toBe("function");
		expect(main.HandwritingPlugin).not.toBe(HandwritingPlugin);
		expectInstalled(main.HandwritingPlugin.prototype);
	});
});

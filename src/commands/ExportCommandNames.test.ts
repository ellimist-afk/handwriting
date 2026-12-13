// The names the two drawing exports show in the command palette, read by id where they are registered and listed.
import { describe, expect, it } from "vitest";

import { installRegisterExportCommands } from "./RegisterExportCommands";
import { ALWAYS_COMMANDS } from "../CommandPaletteSplit";
import { HandwritingPlugin } from "../main";

type BarePlugin = {
	addCommand(command: { id: string; name: string }): unknown;
	registerExportSelectionCommands(): void;
};

describe("export command names", () => {
	it("the SVG export reads Export ink as an SVG (handwriting only), the PDF export Export ink as a PDF (handwriting only)", () => {
		expect(typeof installRegisterExportCommands).toBe("function");
		const plugin = Object.create(HandwritingPlugin.prototype) as BarePlugin;
		const registered = new Map<string, string>();
		plugin.addCommand = (command) => {
			registered.set(command.id, command.name);
			return command;
		};
		plugin.registerExportSelectionCommands();
		const listed = new Map(ALWAYS_COMMANDS.map((c) => [c.id, c.name]));
		expect({
			registeredSvg: registered.get("export-ink-svg"),
			registeredPdf: registered.get("export-ink-pdf"),
			listedSvg: listed.get("export-ink-svg"),
			listedPdf: listed.get("export-ink-pdf"),
		}).toEqual({
			registeredSvg: "Export ink as an SVG (handwriting only)",
			registeredPdf: "Export ink as a PDF (handwriting only)",
			listedSvg: "Export ink as an SVG (handwriting only)",
			listedPdf: "Export ink as a PDF (handwriting only)",
		});
	});
});

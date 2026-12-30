import { describe, expect, it } from "vitest";
import { codeOnly } from "./CodeOnly";
import { EN } from "./i18n/en";

const ALL_TS = import.meta.glob("/src/**/*.ts", {
	query: "?raw",
	eager: true,
	import: "default",
}) as Record<string, string>;

const MAIN = codeOnly([ALL_TS["/src/main.ts"] ?? "", ALL_TS["/src/commands/RegisterCommands.ts"] ?? "", ALL_TS["/src/commands/RegisterExportCommands.ts"] ?? "", ALL_TS["/src/commands/RegisterDiagCommands.ts"] ?? ""].join("\n"));

const RENAMED: [id: string, name: string][] = [
	["inline-tool-eraser", "Toggle eraser on / off"],
	["inline-tool-lasso", "Toggle lasso on / off"],
	["inline-tool-space", "Toggle insert space on / off"],
	["inline-tool-pan", "Toggle pan on / off"],
	["mouse-ink-toggle", "Mouse on / off"],
	["inline-tool-pen", "Keyboard on / off"],
	["delete-selected-ink", "Lasso: delete selection"],
	["copy-selected-ink", "Lasso: copy selection"],
	["cut-selected-ink", "Lasso: cut selection"],
	["paste-ink", "Lasso: paste"],
	["open-pen-diagnostics", "Diagnostics: open pen probe"],
];

const LEFT_ENGLISH = new Set(["open-pen-diagnostics"]);

describe("command palette: surviving ids carry the renamed labels", () => {
	it.each(RENAMED)("%s -> %j", (id, name) => {
		expect(MAIN).toMatch(idThenName(id, name, !LEFT_ENGLISH.has(id)));
	});
});

it("the commands taken out of the palette no longer have an addCommand block", () => {
	for (const id of [
		"inline-tool-toggle",
		"pressure-recalibrate",
		"ink-shaping-toggle",
		"pen-ink-toggle",
	]) {
		expect(MAIN).not.toContain(`id: "${id}"`);
	}
});

function idThenName(id: string, name: string, routed: boolean): RegExp {
	if (routed) expect(EN, `${name} is an English table entry`).toContain(name);
	const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const shown = routed ? `tl\\("${esc(name)}"\\)` : `"${esc(name)}"`;
	return new RegExp(`id:\\s*"${esc(id)}"\\s*,\\s*name:\\s*${shown}`);
}

import { describe, expect, it } from "vitest";
import mainSrc from "../main.ts?raw";
import commandsSrc from "../commands/RegisterCommands.ts?raw";
import {
	PRESET_COMMANDS,
	type PresetCommand,
	registerInkPresetCommands,
} from "./InkPresetCommands";
import { MAX_PRESETS_PER_TOOL } from "./InkPresets";

const registered = (): Array<{ id: string; name: string; callback: () => void }> => {
	const out: Array<{ id: string; name: string; callback: () => void }> = [];
	registerInkPresetCommands({ addCommand: (c) => void out.push(c) });
	return out;
};

describe("PRESET_COMMANDS — the table registration and the settings list share", () => {
	it("is two groups per tool: one to wear a slot, one to save into it", () => {
		expect(PRESET_COMMANDS).toHaveLength(MAX_PRESETS_PER_TOOL * 4);
		const count = (kind: PresetCommand["kind"], tool: string): number =>
			PRESET_COMMANDS.filter((c) => c.kind === kind && c.tool === tool).length;
		expect(count("apply", "pen")).toBe(MAX_PRESETS_PER_TOOL);
		expect(count("save", "pen")).toBe(MAX_PRESETS_PER_TOOL);
		expect(count("apply", "highlighter")).toBe(MAX_PRESETS_PER_TOOL);
		expect(count("save", "highlighter")).toBe(MAX_PRESETS_PER_TOOL);
	});

	it("names them the way design §10 wrote them", () => {
		const names = PRESET_COMMANDS.map((c) => c.name);
		expect(names).toContain("Pen preset 1");
		expect(names).toContain("Pen preset 4");
		expect(names).toContain("Highlighter preset 1");
		expect(names).toContain("Highlighter preset 4");
		expect(names).toContain("Save current pen as preset 1");
		expect(names).toContain("Save current highlighter as preset 4");
		expect(names).not.toContain("Pen preset 0");
	});

	it("has unique ids, and names nobody else in the palette has taken", () => {
		const ids = PRESET_COMMANDS.map((c) => c.id);
		expect(new Set(ids).size).toBe(ids.length);
		const names = PRESET_COMMANDS.map((c) => c.name);
		expect(new Set(names).size).toBe(names.length);
		for (const id of ids) expect(mainSrc.includes(`id: "${id}"`)).toBe(false);
	});

	it("indexes from zero into the slot its name counts from one", () => {
		const first = PRESET_COMMANDS.find((c) => c.name === "Pen preset 1");
		const last = PRESET_COMMANDS.find((c) => c.name === "Pen preset 4");
		expect(first?.index).toBe(0);
		expect(last?.index).toBe(MAX_PRESETS_PER_TOOL - 1);
	});
});

describe("registerInkPresetCommands", () => {
	it("registers every table entry, once, id and name intact", () => {
		const cmds = registered();
		expect(cmds.map((c) => c.id)).toEqual(PRESET_COMMANDS.map((c) => c.id));
		expect(cmds.map((c) => c.name)).toEqual(PRESET_COMMANDS.map((c) => c.name));
	});

	it("gives every entry a callback that does not throw with no actions registered", () => {
		for (const cmd of registered()) expect(() => cmd.callback()).not.toThrow();
	});
});

describe("main.ts registers them behind the extra-commands switch", () => {
	const code = [mainSrc, commandsSrc].join("\n").replace(/\r\n/g, "\n");

	const GATE = "const addGatedCommand = (cmd: Command): void => {";
	const CALL = "registerInkPresetCommands({ addCommand: addGatedCommand })";

	it("calls the registrar exactly once, through the gated adder", () => {
		expect(code).toContain(CALL);
		expect(code.split(CALL).length - 1).toBe(1);
		expect(code).not.toContain("registerInkPresetCommands(this)");
	});

	it("the adder it registers through is the one the switch gates", () => {
		const imported = code.indexOf('from "../ink/InkPresetCommands"');
		expect(imported, "main no longer imports the registrar").toBeGreaterThan(-1);
		const from = code.indexOf(GATE);
		expect(from, "main no longer defines addGatedCommand").toBeGreaterThan(-1);
		const end = code.indexOf("};", from);
		expect(end, "addGatedCommand's body has no end").toBeGreaterThan(from);
		const body = code.slice(from + GATE.length, end);
		expect(body).toContain("if (this.settings.colorSizeCommands) this.addCommand(cmd);");
		expect(body).not.toMatch(/^\s*this\.addCommand\(cmd\);/m);
		const call = code.indexOf(CALL);
		expect(call, "the registrar is not called from main").toBeGreaterThan(from);
	});
});

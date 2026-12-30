import { beforeEach, describe, expect, it } from "vitest";
import mainSrc from "./main.ts?raw";
import commandsSrc from "./commands/RegisterCommands.ts?raw";
import exportCommandsSrc from "./commands/RegisterExportCommands.ts?raw";
import applySrc from "./PluginApply.ts?raw";
import tabSrc from "./settings/HandwritingSettingTab.ts?raw";
import { gatedCommandGroups } from "./main";
import { codeOnly } from "./CodeOnly";
import { EN } from "./i18n/en";
import {
	ALWAYS_COMMANDS,
	GATED_FIXED_COMMANDS,
	GatedCommandPlan,
	clearGatedCommandAction,
	clearGatedCommandActions,
	gatedCommandActionIds,
	gatedCommandNames,
	gatedCommands,
	gatedGeneratedCommands,
	gatedPresetCommands,
	inkColorNames,
	planGatedCommands,
	runGatedCommand,
	setGatedCommandAction,
} from "./CommandPaletteSplit";
import { HIGHLIGHTER_COLORS, PEN_COLORS } from "./ink/InkColor";
import { INK_SIZE_STEPS } from "./ink/InkSize";
import { PRESET_COMMANDS } from "./ink/InkPresetCommands";

const MAIN = codeOnly([mainSrc, commandsSrc, exportCommandsSrc, applySrc].join("\n").replace(/\r\n/g, "\n"));
const TAB = codeOnly(tabSrc.replace(/\r\n/g, "\n"));

function gatedBlocks(): string[] {
	const out: string[] = [];
	const marker = "addGatedCommand({";
	for (let at = MAIN.indexOf(marker); at > -1; at = MAIN.indexOf(marker, at + 1)) {
		let depth = 0;
		let i = at + marker.length - 1;
		for (; i < MAIN.length; i++) {
			if (MAIN[i] === "{") depth++;
			else if (MAIN[i] === "}" && --depth === 0) break;
		}
		out.push(MAIN.slice(at, i + 1));
	}
	return out;
}

function idThenName(id: string, name: string): RegExp {
	expect(EN, `${name} is an English table entry`).toContain(name);
	const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	return new RegExp(`id:\\s*"${esc(id)}"\\s*,\\s*name:\\s*tl\\("${esc(name)}"\\)`);
}

describe("the gated set: table and registration agree", () => {
	it.each(GATED_FIXED_COMMANDS.map((c) => [c.id, c.name] as const))(
		"%s registers as %j",
		(id, name) => {
			expect(MAIN).toMatch(idThenName(id, name));
		}
	);

	it.each(GATED_FIXED_COMMANDS.map((c) => [c.id] as const))(
		"%s registers through addGatedCommand, not this.addCommand",
		(id) => {
			const at = MAIN.indexOf(`id: "${id}"`);
			expect(at, id).toBeGreaterThan(-1);
			const before = MAIN.slice(0, at);
			const gated = before.lastIndexOf("addGatedCommand({");
			const plain = before.lastIndexOf("this.addCommand({");
			expect(gated, `${id} is not registered by addGatedCommand`).toBeGreaterThan(plain);
		}
	);

	it("generates per-size and per-colour entries exactly as main.ts does", () => {
		expect(gatedGeneratedCommands()).toEqual([
			...INK_SIZE_STEPS.map((s) => ({ id: `ink-size-${s.name}`, name: `Ink size: ${s.name}` })),
			...inkColorNames().map((n) => ({ id: `ink-color-${n}`, name: `Ink color: ${n}` })),
			...HIGHLIGHTER_COLORS.map((c) => ({
				id: `highlighter-color-${c.name}`,
				name: `Highlighter color: ${c.name}`,
			})),
		]);
		expect(inkColorNames()).toEqual([
			...new Set([...PEN_COLORS, ...HIGHLIGHTER_COLORS].map((c) => c.name)),
		]);
	});

	it("registers the generated ones from the same three constants", () => {
		for (const needle of [
			"id: `ink-size-${step.name}`",
			'name: tl("Ink size: {name}", { name: step.name })',
			"id: `ink-color-${name}`",
			'name: tl("Ink color: {inkColorCommandLabel}", { inkColorCommandLabel: inkColorCommandLabel(name) })',
			"id: `highlighter-color-${c.name}`",
			'name: tl("Highlighter color: {inkColorLabel}", { inkColorLabel: inkColorLabel("highlighter", i) })',
		]) {
			expect(MAIN, needle).toContain(needle);
		}
		expect(MAIN).toContain("const names = inkColorNames();");
	});

	it("retires the toolbar command with its settings row", () => {
		expect(GATED_FIXED_COMMANDS.map((c) => c.id)).not.toContain("pen-tools-cycle");
		expect(ALWAYS_COMMANDS.map((c) => c.id)).not.toContain("pen-tools-cycle");
		expect(MAIN).not.toContain('id: "pen-tools-cycle"');
		expect(ALWAYS_COMMANDS).toHaveLength(20);
	});
});

describe("the gated set includes quick pens' preset commands", () => {
	it("borrows the preset table rather than restating it", () => {
		expect(gatedPresetCommands()).toEqual(
			PRESET_COMMANDS.map((c) => ({ id: c.id, name: c.name }))
		);
		expect(gatedPresetCommands()).toHaveLength(16);
	});

	it("puts every one of them in gatedCommands(), last", () => {
		const all = gatedCommands();
		const tail = all.slice(all.length - PRESET_COMMANDS.length);
		expect(tail.map((c) => c.id)).toEqual(PRESET_COMMANDS.map((c) => c.id));
	});

	it("so the settings list prints all sixteen names", () => {
		const names = gatedCommandNames();
		for (const c of PRESET_COMMANDS) expect(names, c.id).toContain(c.name);
	});

	it("registers them through the gated adder, from the table", () => {
		const call = MAIN.indexOf("registerInkPresetCommands({ addCommand: addGatedCommand })");
		expect(call, "main.ts does not register the preset table through addGatedCommand").toBeGreaterThan(-1);
		const gate = MAIN.indexOf("const addGatedCommand = (cmd: Command): void => {");
		expect(gate, "main.ts no longer defines addGatedCommand").toBeGreaterThan(-1);
		expect(call, "the call must sit after the helper it names").toBeGreaterThan(gate);
		expect(MAIN).not.toContain("registerInkPresetCommands(this)");
	});
});

describe("the always set stays registered outright", () => {
	it.each(ALWAYS_COMMANDS.map((c) => [c.id, c.name] as const))("%s -> %j", (id, name) => {
		expect(MAIN).toMatch(idThenName(id, name));
		const at = MAIN.indexOf(`id: "${id}"`);
		const before = MAIN.slice(0, at);
		expect(
			before.lastIndexOf("this.addCommand({"),
			`${id} must not be behind the setting`
		).toBeGreaterThan(before.lastIndexOf("addGatedCommand({"));
	});
});

describe("the settings row prints the shared table", () => {
	const OPEN = 'name: tl("Extra commands for hotkeys")';
	const CLOSE = 'heading: tl("Developer")';

	function row(): string {
		const from = TAB.indexOf(OPEN);
		const to = TAB.indexOf(CLOSE);
		expect(from, `anchor ${OPEN} in the settings tab`).toBeGreaterThan(-1);
		expect(to, `anchor ${CLOSE} in the settings tab`).toBeGreaterThan(-1);
		expect(to).toBeGreaterThan(from);
		const slice = TAB.slice(from, to);
		expect(slice.length).toBeLessThan(4000);
		return slice;
	}

	it("keeps the old label searchable", () => {
		expect(row()).toContain('"Hotkeys for colors and sizes"');
	});

	function renderer(): string {
		const from = TAB.indexOf("private renderGatedCommands(setting: Setting): void {");
		expect(from, "the settings tab no longer defines renderGatedCommands").toBeGreaterThan(-1);
		const to = TAB.indexOf("private renderSupport(", from);
		expect(to, "anchor private renderSupport( after renderGatedCommands").toBeGreaterThan(from);
		const slice = TAB.slice(from, to);
		expect(slice.length).toBeLessThan(2000);
		return slice;
	}

	it("renders the list from the shared table, not a copy", () => {
		const slice = row();
		expect(slice).toContain("this.renderGatedCommands(setting)");
		const draw = renderer();
		expect(draw).toContain("gatedCommandGroups()");
		for (const name of gatedCommandNames()) {
			expect(slice, `${name} is spelled out beside the switch`).not.toContain(`"${name}"`);
			expect(draw, `${name} is spelled out in the renderer`).not.toContain(`"${name}"`);
		}
	});

	it("still gates on the 1.4.6 key, so data.json survives the rename", () => {
		expect(row()).toContain('key: "colorSizeCommands"');
	});

	it("stops promising a reload for a switch that is live", () => {
		const slice = row();
		expect(slice).not.toContain(
			"crowded out the export and flatten commands. Takes effect after the plugin reloads."
		);
		expect(slice).toContain("this.plugin.gatedCommandRemovalAvailable()");
		expect(slice).toContain("Turning it off takes effect after the plugin reloads.");
	});
});

describe("the settings row groups the gated commands", () => {
	it("puts every gated id on exactly one line", () => {
		const seen = gatedCommandGroups().flatMap((g) => g.ids);
		expect(new Set(seen).size, "an id is on two lines").toBe(seen.length);
		expect([...seen].sort()).toEqual([...gatedCommands().map((c) => c.id)].sort());
	});

	it("counts the same names out as gatedCommandNames() prints", () => {
		const printed = gatedCommandGroups().reduce((n, g) => n + g.names.length, 0);
		expect(printed).toBe(gatedCommandNames().length);
	});

	it("has no leftovers: every id matches a rule", () => {
		const other = gatedCommandGroups().find((g) => g.label === "Other");
		expect(other?.ids ?? [], `unrecognised ids: ${(other?.ids ?? []).join(", ")}`).toEqual([]);
	});

	it("catches an id no rule claims rather than dropping it", () => {
		const groups = gatedCommandGroups([{ id: "brand-new-thing", name: "Brand new thing" }]);
		expect(groups).toEqual([
			{ label: "Other", ids: ["brand-new-thing"], names: ["Brand new thing"] },
		]);
	});

	it("reads as nine short lines", () => {
		const lines = gatedCommandGroups().map((g) => `${g.label}: ${g.names.join(", ")}`);
		expect(lines).toEqual([
			"Tool toggles: eraser, lasso, insert space, pan",
			"Cycles: Ink color, Pen color, Highlighter color, Ink size, Eraser size",
			`Ink size: ${INK_SIZE_STEPS.map((s) => s.name).join(", ")}`,
			`Ink color: ${inkColorNames().join(", ")}`,
			`Highlighter color: ${HIGHLIGHTER_COLORS.map((c) => c.name).join(", ")}`,
			"Pen preset: 1, 2, 3, 4",
			"Save current pen as preset: 1, 2, 3, 4",
			"Highlighter preset: 1, 2, 3, 4",
			"Save current highlighter as preset: 1, 2, 3, 4",
		]);
	});

	it("keeps every line short enough to read on a phone", () => {
		for (const line of gatedCommandGroups().map((g) => `${g.label}: ${g.names.join(", ")}`)) {
			expect(line.length, line).toBeLessThanOrEqual(90);
		}
	});

	it("shortens a name only by wording its own label carries", () => {
		const byId = new Map(gatedCommands().map((c) => [c.id, c.name]));
		for (const group of gatedCommandGroups()) {
			group.ids.forEach((id, i) => {
				const full = byId.get(id) ?? "";
				expect(full, id).not.toBe("");
				expect(full, `${id} prints as ${group.names[i]}`).toContain(group.names[i] ?? "");
			});
		}
	});

	it("leaves a group of one alone", () => {
		expect(gatedCommandGroups([{ id: "inline-tool-eraser", name: "Toggle eraser on / off" }])).toEqual([
			{ label: "Tool toggles", ids: ["inline-tool-eraser"], names: ["Toggle eraser on / off"] },
		]);
	});

	it("cuts at a word boundary, never inside one", () => {
		const groups = gatedCommandGroups([
			{ id: "ink-color-blue", name: "Ink color: blue" },
			{ id: "ink-color-black", name: "Ink color: black" },
		]);
		expect(groups[0]?.names).toEqual(["blue", "black"]);
	});

	it("claims the cycles before the per-value ids they look like", () => {
		const groups = gatedCommandGroups([
			{ id: "ink-size-cycle", name: "Ink size: next" },
			{ id: "ink-size-fine", name: "Ink size: fine" },
		]);
		expect(groups.map((g) => g.label)).toEqual(["Cycles", "Ink size"]);
		expect(groups[0]?.ids).toEqual(["ink-size-cycle"]);
	});
});

describe("the table itself", () => {
	it("has no id in both sets", () => {
		const gated = new Set(gatedCommands().map((c) => c.id));
		for (const c of ALWAYS_COMMANDS) expect(gated.has(c.id), c.id).toBe(false);
	});

	it("names every gated command exactly once", () => {
		const names = gatedCommandNames();
		expect(new Set(names).size).toBe(names.length);
	});
});

describe("the strip's fallback actions", () => {
	beforeEach(() => clearGatedCommandActions());

	it("runs a filed action by its bare id and by its prefixed one", () => {
		let ran = 0;
		setGatedCommandAction("inline-tool-eraser", () => ran++);
		expect(runGatedCommand("inline-tool-eraser")).toBe(true);
		expect(runGatedCommand("handwriting:inline-tool-eraser")).toBe(true);
		expect(ran).toBe(2);
	});

	it("answers false for an id it was not given, so the caller can fall through", () => {
		setGatedCommandAction("inline-tool-eraser", () => undefined);
		expect(runGatedCommand("inline-tool-lasso")).toBe(false);
		expect(runGatedCommand("handwriting:export-ink-svg")).toBe(false);
		expect(runGatedCommand("")).toBe(false);
	});

	it("clears the lot, and reports what it is holding", () => {
		setGatedCommandAction("inline-tool-eraser", () => undefined);
		setGatedCommandAction("inline-tool-pan", () => undefined);
		expect(gatedCommandActionIds().sort()).toEqual(["inline-tool-eraser", "inline-tool-pan"]);
		clearGatedCommandActions();
		expect(gatedCommandActionIds()).toEqual([]);
		expect(runGatedCommand("inline-tool-eraser")).toBe(false);
	});

	it("drops one without touching the rest", () => {
		setGatedCommandAction("inline-tool-eraser", () => undefined);
		setGatedCommandAction("inline-tool-pan", () => undefined);
		clearGatedCommandAction("inline-tool-eraser");
		expect(runGatedCommand("inline-tool-eraser")).toBe(false);
		expect(runGatedCommand("inline-tool-pan")).toBe(true);
		expect(gatedCommandActionIds()).toEqual(["inline-tool-pan"]);
	});
});

describe("planning a flip of Extra commands for hotkeys", () => {
	const ALL = gatedCommands().map((c) => c.id);

	interface Halves {
		registered: Set<string>;
		mirrored: Set<string>;
	}

	function loaded(want: boolean): Halves {
		return want
			? { registered: new Set(ALL), mirrored: new Set<string>() }
			: { registered: new Set<string>(), mirrored: new Set(ALL) };
	}

	function apply(state: Halves, plan: GatedCommandPlan): void {
		for (const id of plan.toRegister) state.registered.add(id);
		for (const id of plan.toMirror) state.mirrored.add(id);
		for (const id of plan.toUnmirror) state.mirrored.delete(id);
		for (const id of plan.toRemove) state.registered.delete(id);
	}

	function flip(state: Halves, want: boolean, canRemove = true): GatedCommandPlan {
		const plan = planGatedCommands({
			registered: state.registered,
			mirrored: state.mirrored,
			want,
			canRemove,
			ids: ALL,
		});
		apply(state, plan);
		return plan;
	}

	function exactlyOneRoute(state: Halves): void {
		for (const id of ALL) {
			const routes = (state.registered.has(id) ? 1 : 0) + (state.mirrored.has(id) ? 1 : 0);
			expect(routes, id + " answers through " + routes + " routes, not 1").toBe(1);
		}
	}

	function empty(plan: GatedCommandPlan): void {
		expect({
			toRegister: plan.toRegister,
			toRemove: plan.toRemove,
			toMirror: plan.toMirror,
			toUnmirror: plan.toUnmirror,
		}).toEqual({ toRegister: [], toRemove: [], toMirror: [], toUnmirror: [] });
	}

	it("turning it ON registers every gated id and unfiles every fallback", () => {
		const state = loaded(false);
		const plan = flip(state, true);
		expect(plan.toRegister).toEqual(ALL);
		expect(plan.toUnmirror).toEqual(ALL);
		expect(plan.toRemove).toEqual([]);
		expect(plan.toMirror).toEqual([]);
		expect([...state.registered]).toEqual(ALL);
		expect([...state.mirrored]).toEqual([]);
	});

	it("turning it OFF files every fallback and un-registers every id", () => {
		const state = loaded(true);
		const plan = flip(state, false);
		expect(plan.toMirror).toEqual(ALL);
		expect(plan.toRemove).toEqual(ALL);
		expect(plan.toRegister).toEqual([]);
		expect(plan.toUnmirror).toEqual([]);
		expect([...state.mirrored]).toEqual(ALL);
		expect([...state.registered]).toEqual([]);
	});

	it("plans quick pens' sixteen too, not just the fixed nine", () => {
		const plan = flip(loaded(false), true);
		for (const c of gatedPresetCommands()) expect(plan.toRegister, c.id).toContain(c.id);
		for (const c of GATED_FIXED_COMMANDS) expect(plan.toRegister, c.id).toContain(c.id);
		expect(plan.toRegister).toHaveLength(gatedCommands().length);
	});

	it("is idempotent: toggling on twice registers once", () => {
		const state = loaded(false);
		flip(state, true);
		empty(flip(state, true));
		empty(flip(state, true));
		expect([...state.registered]).toEqual(ALL);
	});

	it("is idempotent the other way too", () => {
		const state = loaded(true);
		flip(state, false);
		empty(flip(state, false));
		expect([...state.mirrored]).toEqual(ALL);
	});

	it("asks for nothing when the plugin loaded in the state the switch names", () => {
		empty(flip(loaded(true), true));
		empty(flip(loaded(false), false));
	});

	it("keeps exactly one route per id across a whole on/off cycle", () => {
		const state = loaded(false);
		exactlyOneRoute(state);
		for (const want of [true, false, true, true, false]) {
			flip(state, want);
			exactlyOneRoute(state);
		}
	});

	it("moves only the ids that are on the wrong side", () => {
		const half = Math.floor(ALL.length / 2);
		const state: Halves = {
			registered: new Set(ALL.slice(0, half)),
			mirrored: new Set(ALL.slice(half)),
		};
		const plan = flip(state, true);
		expect(plan.toRegister).toEqual(ALL.slice(half));
		expect(plan.toUnmirror).toEqual(ALL.slice(half));
		exactlyOneRoute(state);
	});

	it("with no way to un-register, OFF changes nothing rather than double-routing", () => {
		const state = loaded(true);
		empty(flip(state, false, false));
		expect([...state.registered]).toEqual(ALL);
		expect([...state.mirrored]).toEqual([]);
		exactlyOneRoute(state);
	});

	it("with no way to un-register, turning it ON is still live", () => {
		const state = loaded(false);
		const plan = flip(state, true, false);
		expect(plan.toRegister).toEqual(ALL);
		expect(plan.toUnmirror).toEqual(ALL);
		exactlyOneRoute(state);
	});

	it("takes an id out of the palette even after it has left the table", () => {
		const plan = planGatedCommands({
			registered: ["retired-command"],
			mirrored: [],
			want: false,
			canRemove: true,
			ids: [],
		});
		expect(plan.toRemove).toEqual(["retired-command"]);
		expect(plan.toMirror).toEqual(["retired-command"]);
	});

	it("defaults to the shared table when the caller names no ids", () => {
		const plan = planGatedCommands({ registered: [], mirrored: [], want: true, canRemove: true });
		expect(plan.toRegister).toEqual(ALL);
	});
});

describe("the settings handler applies the plan instead of waiting for a reload", () => {
	const OPEN = 'case "colorSizeCommands":';
	const CLOSE = 'case "devDiagnostics":';

	function handler(): string {
		const from = TAB.indexOf(OPEN);
		const to = TAB.indexOf(CLOSE);
		expect(from, "anchor " + OPEN + " in the settings tab").toBeGreaterThan(-1);
		expect(to, "anchor " + CLOSE + " in the settings tab").toBeGreaterThan(-1);
		expect(to).toBeGreaterThan(from);
		const slice = TAB.slice(from, to);
		expect(slice.length).toBeLessThan(1500);
		return slice;
	}

	it("calls the executor when the switch moves", () => {
		expect(handler()).toContain("this.plugin.applyGatedCommandRegistration();");
	});

	it("applies the plan adds-first, so no id is left without a route", () => {
		const from = MAIN.indexOf("applyGatedCommandRegistration(this: HandwritingPlugin): void {");
		expect(from, "main.ts no longer defines the executor").toBeGreaterThan(-1);
		const end = MAIN.indexOf("\n\t}", from);
		expect(end, "the executor has no end").toBeGreaterThan(from);
		const body = MAIN.slice(from, end);
		expect(body.length).toBeLessThan(2000);
		for (const half of ["plan.toRegister", "plan.toRemove", "plan.toMirror", "plan.toUnmirror"]) {
			expect(body, half).toContain(half);
		}
		expect(body.indexOf("plan.toRegister")).toBeLessThan(body.indexOf("plan.toUnmirror"));
		expect(body.indexOf("plan.toMirror")).toBeLessThan(body.indexOf("plan.toRemove"));
	});

	it("guards the un-registration route rather than assuming it", () => {
		expect(MAIN).toContain('typeof this.removeCommand === "function"');
		expect(MAIN).toContain("gatedCommandRemovalAvailable()");
		expect(TAB).toContain("Turning it off takes effect after the plugin reloads.");
	});

	it("gives every gated command a callback, so the mirror can hold all of them", () => {
		const blocks = gatedBlocks();
		expect(blocks.length, "no addGatedCommand blocks found in main.ts").toBeGreaterThanOrEqual(12);
		for (const body of blocks) {
			expect(body, "a gated command with no callback: " + body.slice(0, 60)).toMatch(/\bcallback:/);
			expect(body, "a gated command using checkCallback: " + body.slice(0, 60)).not.toMatch(
				/\bcheckCallback:/
			);
		}
	});
});

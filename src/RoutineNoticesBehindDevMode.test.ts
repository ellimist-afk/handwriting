import { beforeEach, describe, expect, it, vi } from "vitest";

const notices = vi.hoisted(() => ({ said: [] as string[] }));

vi.mock("obsidian", async (importOriginal) => {
	const actual = (await importOriginal()) as Record<string, unknown>;
	return {
		...actual,
		Notice: class {
			constructor(message: string) {
				notices.said.push(message);
			}
			hide(): void {}
			setMessage(): void {}
		},
	};
});

import HandwritingPlugin from "./main";
import { routineNoticesVisible, setRoutineNoticesVisible } from "./diag/RoutineNotices";

function pluginStub(): Record<string, unknown> {
	const plugin = Object.create(HandwritingPlugin.prototype) as Record<string, unknown>;
	plugin.settings = {
		inkColors: {} as Record<string, string>,
		inkSizes: {} as Record<string, number>,
		eraserRadiusPx: 12,
	};
	plugin.persistSettings = (): Promise<void> => Promise.resolve();
	return plugin;
}

describe("routine toasts are hidden unless the developer switch was on at load", () => {
	beforeEach(() => {
		notices.said = [];
		setRoutineNoticesVisible(false);
	});

	it("defaults to hidden, so an ordinary user gets no routine toast", () => {
		expect(routineNoticesVisible()).toBe(false);
	});

	it("says the colour only with the switch on", async () => {
		const plugin = pluginStub();
		const setInkColor = plugin.setInkColor as (t: string, h: string, n: string) => Promise<void>;

		await setInkColor.call(plugin, "pen", "#112233", "blue");
		expect(notices.said).toEqual([]);

		setRoutineNoticesVisible(true);
		await setInkColor.call(plugin, "pen", "#112233", "blue");
		expect(notices.said).toEqual(["Handwriting: pen blue"]);
	});

	it("says the ink size only with the switch on", async () => {
		const plugin = pluginStub();
		const setInkSize = plugin.setInkSize as (m: number, n: string) => Promise<void>;

		await setInkSize.call(plugin, 1, "medium");
		expect(notices.said).toEqual([]);

		setRoutineNoticesVisible(true);
		await setInkSize.call(plugin, 1, "medium");
		expect(notices.said).toEqual(["Handwriting: pen size medium"]);
	});

	it("says the eraser size only with the switch on", async () => {
		const plugin = pluginStub();
		const setEraserSize = plugin.setEraserSize as (r: number, n: string) => Promise<void>;

		await setEraserSize.call(plugin, 12, "medium");
		expect(notices.said).toEqual([]);

		setRoutineNoticesVisible(true);
		await setEraserSize.call(plugin, 12, "medium");
		expect(notices.said).toEqual(["Handwriting: eraser medium"]);
	});
});

describe("the switch is a load-time snapshot, because its settings row promises a reload", () => {
	it("does not read the live setting - only the pushed value moves it", () => {
		setRoutineNoticesVisible(false);
		expect(routineNoticesVisible()).toBe(false);
		setRoutineNoticesVisible(true);
		expect(routineNoticesVisible()).toBe(true);
	});
});

describe("main.ts wiring, so the gate cannot be quietly unwired", () => {
	const MAIN = [
		import.meta.glob("./main.ts", { query: "?raw", import: "default", eager: true })["./main.ts"] as string,
		import.meta.glob("./commands/RegisterCommands.ts", { query: "?raw", import: "default", eager: true })[
			"./commands/RegisterCommands.ts"
		] as string,
	].join("\n");
	const SETTINGS = import.meta.glob("./settings/PluginSettings.ts", { query: "?raw", import: "default", eager: true })[
		"./settings/PluginSettings.ts"
	] as string;

	it("was actually read", () => {
		expect(MAIN.length).toBeGreaterThan(1000);
	});

	it("primes the switch from devDiagnostics at load", () => {
		expect(SETTINGS).toContain("setRoutineNoticesVisible(this.settings.devDiagnostics)");
	});

	it("never gates the pen toggle's own state change", () => {
		expect(MAIN).toContain("const on = penOnOff(penInkCommandHost);");
		expect(MAIN).toContain("const on = togglePenInput(penInkCommandHost);");
		expect(MAIN).not.toContain("if (routineNoticesVisible()) showPenToggleNotice(penToggleNoticeText(penOnOff(");
		expect(MAIN).not.toContain(
			"if (routineNoticesVisible()) showPenToggleNotice(penToggleNoticeText(togglePenInput("
		);
	});

	it("does not gate the session diagnostics switch instead of the setting", () => {
		expect(MAIN).not.toContain("if (diagnosticsEnabled()) new Notice(`Handwriting: ${tool}");
	});
});

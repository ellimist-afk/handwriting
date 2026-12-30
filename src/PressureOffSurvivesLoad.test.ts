import { describe, expect, it } from "vitest";
import HandwritingPlugin from "./main";
import { EXP7_PEN, setPressureSensitivity } from "./ink/PenStyle";
import { shapedHalfWidths } from "./ink/InkShape";
import type { InkPoint } from "./ink/Stroke";

function ensureDocument(): void {
	const g = globalThis as unknown as { document?: unknown };
	g.document ??= {
		body: { classList: { add: () => {}, toggle: () => {}, contains: () => false } },
	};
}

type Plugin = { settings: Record<string, unknown> };

function fakePlugin(raw: unknown): Plugin {
	const plugin = Object.create(HandwritingPlugin.prototype) as Record<string, unknown>;
	plugin.loadData = (): Promise<unknown> => Promise.resolve(raw);
	plugin.saveData = (): Promise<void> => Promise.resolve();
	plugin.settingsTimer = null;
	plugin.settingsDirty = false;
	plugin.settingsWriting = null;
	plugin.settingsWriteAgain = false;
	plugin.store = { useInkFolder: () => {}, load: () => null, schedule: () => {} };
	plugin.pdfStore = { attachHost: () => {} };
	plugin.app = { workspace: { onLayoutReady: () => {} }, vault: { adapter: { exists: async () => false, list: async () => ({ files: [], folders: [] }) } } };
	plugin.applyPaperTo = (): void => {};
	plugin.applyBooxMode = (): void => {};
	plugin.manifest = { version: "1.4.20" };
	return plugin as unknown as Plugin;
}

function sample(pressure: number): InkPoint[] {
	return [{ x: 0, y: 0, t: 0, pressure }];
}

describe("pressure-off survives a save/load round trip", () => {
	it("an exp7 stroke's firm samples redraw wider under ON than the OFF law that saved them, and a stored OFF must survive load", () => {
		const firmSamples = [0.75, 1.0];
		const expectedOff = 2.188058154088379 / 2;
		const expectedOn = [
			5.168545490797855 / 2,
			7.04 / 2,
		];

		try {
			setPressureSensitivity(false);
			for (const p of firmSamples) {
				expect(shapedHalfWidths(sample(p), EXP7_PEN)[0], `off at p ${p}`).toBeCloseTo(
					expectedOff,
					12
				);
			}

			setPressureSensitivity(true);
			firmSamples.forEach((p, i) => {
				expect(shapedHalfWidths(sample(p), EXP7_PEN)[0], `on at p ${p}`).toBeCloseTo(
					expectedOn[i]!,
					12
				);
			});

			firmSamples.forEach((p, i) => {
				expect(expectedOn[i]!).toBeGreaterThan(expectedOff);
			});
		} finally {
			setPressureSensitivity(true);
		}

		const proto = HandwritingPlugin.prototype as unknown as {
			loadSettings(this: unknown): Promise<void>;
		};
		ensureDocument();
		const plugin = fakePlugin({ pressureSensitivity: false });
		return proto.loadSettings.call(plugin).then(() => {
			expect(plugin.settings.pressureSensitivity).toBe(false);
		});
	});
});

import { describe, expect, it } from "vitest";
import { codeOnly } from "../CodeOnly";
import { surfaceFiles } from "./surfaceFiles.testutil";

const ALL_TS = import.meta.glob("/src/**/*.ts", {
	query: "?raw",
	eager: true,
	import: "default",
}) as Record<string, string>;

function rawSetMouseInkImporters(): string[] {
	const out: string[] = [];
	for (const [path, raw] of Object.entries(ALL_TS)) {
		if (path.endsWith(".test.ts") || path.endsWith(".d.ts")) continue;
		const code = codeOnly(raw);
		if (/import\s*\*\s*as\s+\w+\s*from\s*"[^"]*MouseInk"/.test(code)) {
			out.push(path);
			continue;
		}
		const re = /import\s*\{([^}]*)\}\s*from\s*"([^"]*MouseInk)"/g;
		for (let m = re.exec(code); m; m = re.exec(code)) {
			const names = m[1]!.split(",").map((n) => n.trim());
			if (names.includes("setMouseInk")) {
				out.push(path);
				break;
			}
		}
	}
	return out.sort();
}

describe("mouse-ink writer invariant: only the command imports the raw setter", () => {
	it("the raw setMouseInk is imported by exactly one module", () => {
		expect(rawSetMouseInkImporters()).toEqual(["/src/commands/RegisterCommands.ts", "/src/settings/PluginSettings.ts"]);
	});

	it("neither ink surface nor the strip imports it", () => {
		const importers = rawSetMouseInkImporters();
		for (const surface of [
			...surfaceFiles("note"),
			...surfaceFiles("pdf"),
			"/src/inline/MobileTools.ts",
			"/src/inline/MobileToolsBuild.ts",
			"/src/inline/MobileToolsDrag.ts",
			"/src/inline/MobileToolsPaint.ts",
			"/src/inline/MobileToolsLayout.ts",
			"/src/inline/MobileToolsBuildRest.ts",
			"/src/inline/MobileToolsHost.ts",
			"/src/inline/NoteZoomControls.ts",
		]) {
			expect(importers, `${surface} imports the raw setMouseInk`).not.toContain(surface);
		}
	});

	it("the scan can see a real import (it is not matching nothing)", () => {
		expect(rawSetMouseInkImporters()).toContain("/src/commands/RegisterCommands.ts");
	});
});

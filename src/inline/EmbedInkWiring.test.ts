import { describe, expect, it } from "vitest";
import mainSource from "../main.ts?raw";
import onloadSource from "../PluginOnload.ts?raw";
import tabSource from "../settings/HandwritingSettingTab.ts?raw";
import settingsSource from "../settings/PluginSettings.ts?raw";

const src = [mainSource, onloadSource].join("\n").replace(/\r\n/g, "\n");
const tab = tabSource.replace(/\r\n/g, "\n");

function caseBody(name: string): string {
	const at = tab.indexOf(`case "${name}":`);
	expect(at).toBeGreaterThan(0);
	const next = tab.indexOf("\n\t\t\tcase ", at + 10);
	return tab.slice(at, next);
}

describe("main.ts calls the embed-ink hooks", () => {
	it.each(["inkSmoothing", "booxMode"])("the %s setting repaints reading-view and embedded ink (audit 25)", (name) => {
		expect(caseBody(name)).toContain("embedInkRepaintAll();");
	});

	it("the pressureSensitivity setting repaints reading-view and embedded ink while unmarked ink follows it (audit 25)", () => {
		expect(caseBody("pressureSensitivity")).toContain("this.plugin.setPressureSwitch(on);");
		const settings = settingsSource.replace(/\r\n/g, "\n");
		const at = settings.indexOf("function setPressureSwitch(");
		expect(at, "premise: setPressureSwitch found").toBeGreaterThan(0);
		const body = settings.slice(at, settings.indexOf("\n\t}\n", at));
		expect(body).toContain("repaintAllInkOverlays();");
		expect(body).toContain("embedInkRepaintAll();");
	});

	it("a note rename re-keys embed layers right after the ink store moves (audit 118)", () => {
		expect(src).toMatch(/inlineInk\.handleRename\(oldPath, file\.path\);\n\s*embedInkRenamed\(oldPath, file\.path\);/);
	});

	it("opening a file reconciles the active view's reading-view layer (audit 119)", () => {
		expect(src).toMatch(/workspace\.on\("file-open", \(file\) => \{\n\s*if \(file\) embedInkFileOpened\(/);
	});
});

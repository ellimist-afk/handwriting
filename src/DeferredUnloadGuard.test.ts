import { describe, expect, it } from "vitest";
import mainSrc from "./main.ts?raw";
import settingsSrc from "./settings/PluginSettings.ts?raw";
import onloadSrc from "./PluginOnload.ts?raw";
import { codeOnly } from "./CodeOnly";

const DEFER = "this.app.workspace.onLayoutReady(() => {";

const mainCode = codeOnly(mainSrc) + "\n" + codeOnly(settingsSrc) + "\n" + codeOnly(onloadSrc);

function occurrences(src: string, needle: string): number {
	return src.split(needle).length - 1;
}

function guardedDeferrals(src: string): number {
	return (
		codeOnly(src).match(
			/this\.app\.workspace\.onLayoutReady\(\(\) => \{\r?\n\s*if \(this\.unloaded\) return;/g
		)?.length ?? 0
	);
}

describe("deferred onLayoutReady callbacks check unloaded", () => {
	it("main.ts still registers its callbacks in the one recognised form", () => {
		expect(occurrences(mainCode, "onLayoutReady(")).toBe(occurrences(mainCode, DEFER));
		expect(occurrences(mainCode, DEFER)).toBe(6);
	});

	it("every deferred callback opens with the unloaded guard", () => {
		expect(guardedDeferrals(mainSrc) + guardedDeferrals(settingsSrc) + guardedDeferrals(onloadSrc)).toBe(occurrences(mainCode, DEFER));
	});
});

describe("the counters read registrations, not sentences", () => {
	const SITE = "\t\tthis.app.workspace.onLayoutReady(() => {\r\n\t\t\tif (this.unloaded) return;\r\n\t\t\tdoIt();\r\n\t\t});\r\n";
	const UNGUARDED = "\t\tthis.app.workspace.onLayoutReady(() => {\r\n\t\t\tdoIt();\r\n\t\t});\r\n";

	it("counts a real registration, guarded", () => {
		expect(occurrences(codeOnly(SITE), DEFER)).toBe(1);
		expect(guardedDeferrals(SITE)).toBe(1);
	});

	it("counts a real registration that lost its guard, and does not count it as guarded", () => {
		expect(occurrences(codeOnly(UNGUARDED), DEFER)).toBe(1);
		expect(guardedDeferrals(UNGUARDED)).toBe(0);
	});

	it("does NOT count a registration that has been commented out", () => {
		const retired = `\t\t/*\r\n${SITE}\t\t*/\r\n`;
		expect(occurrences(codeOnly(retired), DEFER)).toBe(0);
		expect(guardedDeferrals(retired)).toBe(0);
	});

	it("does NOT let prose that spells the guarded form pad either side", () => {
		const explained = `\t\t/*\r\n\t\t * Every deferral takes this shape:\r\n${SITE}\t\t */\r\n${UNGUARDED}`;
		expect(occurrences(codeOnly(explained), DEFER)).toBe(1);
		expect(guardedDeferrals(explained)).toBe(0);
	});
});

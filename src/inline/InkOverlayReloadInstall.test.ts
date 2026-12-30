import { describe, expect, it } from "vitest";

import { installReload } from "./InkOverlayReload";
import { InkOverlayPlugin } from "./InkOverlay";

const MOVED = [
	"showsPath",
	"ownsActiveEditor",
	"filePath",
	"ownsMarkdownEditorRoot",
	"update",
	"updateInner",
	"noteExternallyReloaded",
	"renamedFrom",
	"invalidateReloadBindings",
	"reloadBinding",
	"reloadCandidatePath",
	"setCanvasMomentumDisabled",
] as const;

describe("reload and identity methods on the overlay prototype", () => {
	it("load with the reload file imported first, and a moved method runs on a bare overlay", () => {
		expect(typeof installReload).toBe("function");
		const overlay = Object.create(InkOverlayPlugin.prototype) as InkOverlayPlugin;
		expect(overlay.reloadCandidatePath()).toBeNull();
	});

	it("every moved name is a prototype method with a class method's descriptor", () => {
		for (const name of MOVED) {
			const d = Object.getOwnPropertyDescriptor(InkOverlayPlugin.prototype, name);
			expect(d, `${name} is not on the prototype`).toBeDefined();
			expect(typeof d!.value, name).toBe("function");
			expect(
				{ writable: d!.writable, enumerable: d!.enumerable, configurable: d!.configurable },
				name
			).toEqual({ writable: true, enumerable: false, configurable: true });
		}
	});
});

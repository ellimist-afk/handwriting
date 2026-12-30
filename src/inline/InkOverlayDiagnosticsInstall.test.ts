import { describe, expect, it } from "vitest";

import { installDiagnostics } from "./InkOverlayDiagnostics";
import { InkOverlayPlugin } from "./InkOverlay";

const MOVED = [
	"zoomReport",
	"routerCounters",
	"latencyReport",
	"currentTargetBox",
	"censusReport",
	"presentationReport",
	"recordCommitDiagnostics",
	"probeStrokeLayers",
	"strokeScreenSample",
	"topElementAtStroke",
	"captureProbeGeometry",
	"surfaceReport",
] as const;

describe("diagnostics methods on the overlay prototype", () => {
	it("load with the diagnostics file imported first, and a moved method runs on a bare overlay", () => {
		expect(typeof installDiagnostics).toBe("function");
		const overlay = Object.create(InkOverlayPlugin.prototype) as InkOverlayPlugin;
		expect(overlay.routerCounters()).toEqual({ downs: 0, ups: 0, backstops: 0, silentLifts: 0, palms: 0 });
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

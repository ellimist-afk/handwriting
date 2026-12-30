import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
	hostFixture,
	launch,
	openMobileChrome,
	type Browser,
	type BrowserEngine,
} from "./harness";

describe.each(["chromium", "webkit"] satisfies BrowserEngine[])(
	"the mobile toolbar when its stylesheet arrives after construction in %s",
	(engine) => {
		let browser: Browser;

		beforeAll(async () => {
			browser = await launch(engine);
		}, 120_000);

		afterAll(async () => {
			await browser?.close();
		});

		it("replans from the host-sized label box to five square phone columns", async () => {
			const mobile = await openMobileChrome(browser, {
				platform: "ios",
				width: 393,
				height: 852,
				latePluginCss: true,
				hostCss: hostFixture("obsidian-1.13.7-mobile-button.css"),
			});
			try {
				const probe = await mobile.probeCurrent();
				expect(probe.viewport).toEqual({ width: 393, height: 852, dpr: 3 });
				expect(probe.grid.startupButtonWidth).toBeGreaterThan(100);
				expect(probe.grid.startupCell).toBe(
					`${Math.round(probe.grid.startupButtonWidth ?? 0)}px`
				);
				expect(probe.grid.startupColumns).toBe("2");
				expect(probe.grid.buttonWidth).toBeCloseTo(40, 1);
				expect(probe.grid.buttonHeight).toBeCloseTo(40, 1);
				expect(probe.grid.cell).toBe("40px");
				expect(probe.grid.columns).toBe("5");
				expect(probe.strip.right - probe.strip.left).toBeCloseTo(218, 1);
			} finally {
				await mobile.close();
			}
		}, 120_000);
	}
);

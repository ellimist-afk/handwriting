import { describe, expect, it } from "vitest";

import { PointerRouter } from "./PointerRouter";

describe("PointerRouter.rawUpdatesSupported", () => {
	it("is true on an engine that exposes the handler (Chromium)", () => {
		const chromium = { onpointerrawupdate: null } as unknown as Window;
		expect(PointerRouter.rawUpdatesSupported(chromium)).toBe(true);
	});

	it("is false on one that does not (WebKit: every iPad and iPhone)", () => {
		const webkit = {} as unknown as Window;
		expect(PointerRouter.rawUpdatesSupported(webkit)).toBe(false);
	});

	it("tests presence, not truthiness - the handler is null until one is set", () => {
		const chromium = { onpointerrawupdate: null } as unknown as Window;
		expect((chromium as unknown as Record<string, unknown>).onpointerrawupdate).toBeNull();
		expect(PointerRouter.rawUpdatesSupported(chromium)).toBe(true);
	});
});

import { describe, expect, it } from "vitest";

import { inkRefusal } from "./PageDocument";

const ready = { loaded: true, spatialFutureVersion: undefined, spatialDamaged: false };

describe("inkRefusal", () => {
	it("allows ink on a loaded, readable, current page", () => {
		expect(inkRefusal(ready)).toBeNull();
	});

	it("refuses while the sidecar is still loading", () => {
		expect(inkRefusal({ ...ready, loaded: false })).toMatch(/still loading/);
	});

	it("refuses on a page a newer Handwriting wrote", () => {
		expect(inkRefusal({ ...ready, spatialFutureVersion: 3 })).toMatch(/newer version/);
	});

	it("refuses on a page whose sidecar could not be read", () => {
		expect(inkRefusal({ ...ready, spatialDamaged: true })).toMatch(/cannot be read/);
	});

	it("names the newer version first when a page is both", () => {
		const both = { loaded: true, spatialFutureVersion: 3, spatialDamaged: true };
		expect(inkRefusal(both)).toMatch(/newer version/);
	});

	it("says loading before anything else, because the verdict is not in yet", () => {
		const loading = { loaded: false, spatialFutureVersion: 3, spatialDamaged: true };
		expect(inkRefusal(loading)).toMatch(/still loading/);
	});

	it("gives every state a distinct message, so one cause cannot silence another", () => {
		const messages = [
			inkRefusal({ ...ready, loaded: false }),
			inkRefusal({ ...ready, spatialFutureVersion: 3 }),
			inkRefusal({ ...ready, spatialDamaged: true }),
		];
		expect(new Set(messages).size).toBe(3);
	});
});

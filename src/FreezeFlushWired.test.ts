import { describe, expect, it } from "vitest";

import { codeOnly } from "./CodeOnly";

const ALL_TS = import.meta.glob("./**/*.ts", { query: "?raw", import: "default", eager: true }) as Record<
	string,
	string
>;

const MAIN = codeOnly([ALL_TS["./main.ts"] ?? "", ALL_TS["./PluginLifecycle.ts"] ?? "", ALL_TS["./PluginOnload.ts"] ?? ""].join("\n"));

describe("the background-freeze flush is wired to the events that mean 'frozen'", () => {
	it("visibilitychange drains on hidden", () => {
		expect(MAIN, "main.ts no longer registers visibilitychange").toContain(
			'this.registerDomEvent(document, "visibilitychange"'
		);
		const at = MAIN.indexOf('this.registerDomEvent(document, "visibilitychange"');
		const end = MAIN.indexOf("});", at);
		expect(end, "the visibilitychange handler has no end in main.ts any more").toBeGreaterThan(at);
		const body = MAIN.slice(at, end);
		expect(body, "the handler must ask whether the page is hidden").toContain(
			'document.visibilityState === "hidden"'
		);
		expect(body, "the handler must drain on the way out").toContain("this.flushOnHide()");
	});

	it("pagehide drains too", () => {
		expect(MAIN, "main.ts no longer registers pagehide").toContain(
			'this.registerDomEvent(window, "pagehide", () => this.flushOnHide());'
		);
	});

	it("and what they call still dispatches the pending writes", () => {
		const at = MAIN.indexOf("function flushOnHide(this: HandwritingPlugin): void {");
		expect(at, "flushOnHide is gone from main.ts").toBeGreaterThan(-1);
		const end = MAIN.indexOf("\n\t}", at);
		expect(end, "flushOnHide has no end in main.ts any more").toBeGreaterThan(at);
		expect(MAIN.slice(at, end), "the drain must reach the store").toContain(
			"this.store.flushDispatch()"
		);
	});
});

import { describe, expect, it } from "vitest";

import type { MobileToolsHost as FromHostFile } from "./MobileToolsHost";
import type { MobileToolsHost as FromStrip } from "./MobileTools";
import hostRaw from "./MobileToolsHost.ts?raw";
import stripRaw from "./MobileTools.ts?raw";

const hostSrc = hostRaw.replace(/\r\n/g, "\n");
const stripSrc = stripRaw.replace(/\r\n/g, "\n");

type SameType = [FromHostFile] extends [FromStrip] ? ([FromStrip] extends [FromHostFile] ? true : never) : never;
const sameType: SameType = true;

describe("the strip host type lives in MobileToolsHost.ts", () => {
	it("is the same type under both names", () => {
		expect(sameType).toBe(true);
	});

	it("the host file declares the interface once and is the only place that does", () => {
		expect(hostSrc.match(/export interface MobileToolsHost \{/g)).toHaveLength(1);
		expect(stripSrc).not.toMatch(/interface MobileToolsHost\b/);
	});

	it("the host file imports nothing from the strip", () => {
		const imports = hostSrc.match(/^import .*$/gm) ?? [];
		expect(imports.length).toBeGreaterThan(0);
		for (const line of imports) expect(line, line).not.toMatch(/MobileTools["']|MobileToolsBuild|MobileToolsDrag/);
		expect(hostSrc).not.toMatch(/from "\.\/MobileTools"/);
	});

	it("MobileTools.ts re-exports the type and imports it for its own uses", () => {
		expect(stripSrc).toContain('export type { MobileToolsHost } from "./MobileToolsHost";');
		expect(stripSrc).toContain('import type { MobileToolsHost } from "./MobileToolsHost";');
	});
});

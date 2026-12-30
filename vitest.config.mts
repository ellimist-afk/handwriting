import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
	resolve: {
		alias: {
			obsidian: fileURLToPath(new URL("./test/obsidian-stub.ts", import.meta.url)),
		},
	},
	test: {
		include: ["src/**/*.test.ts", "test/CiTimingBounds.test.ts", "test/ArchitectureDoc.test.ts", "test/IndexIdleSchedule.test.ts", "test/ObsidianStubExports.test.ts", "test/blocks/BlockEmbedStateReads.test.ts"],
		css: { include: [/styles[.]css[?]raw$/] },
		maxWorkers: 4,
		testTimeout: 20000,
	},
});

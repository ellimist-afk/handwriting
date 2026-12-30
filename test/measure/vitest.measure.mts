import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
	resolve: {
		alias: {
			obsidian: fileURLToPath(new URL("../obsidian-stub.ts", import.meta.url)),
		},
	},
	test: {
		root: fileURLToPath(new URL(".", import.meta.url)),
		include: ["**/*.test.ts"],
		testTimeout: 600_000,
		hookTimeout: 600_000,
	},
});

import { defineConfig } from "vitest/config";

export default defineConfig({
	test: { include: ["test/block-place/placement.test.ts"], maxWorkers: 1 },
});

import { fileURLToPath } from "node:url";
import { configDefaults, defineConfig } from "vitest/config";
import { CI_TIMING_RENDER_FILES } from "./test/ciBounds";

const timing = CI_TIMING_RENDER_FILES.map(f => `test/render/${f}`);
const set = process.env.HW_RENDER_SET;
const include = set === "timing" ? timing : ["test/render/**/*.test.ts"];
const exclude = set === "geometry" ? timing : [];

export default defineConfig({
	resolve: {
		alias: {
			obsidian: fileURLToPath(new URL("./test/obsidian-stub.ts", import.meta.url)),
		},
	},
	test: {
		include,
		exclude: [...configDefaults.exclude, ...exclude],
		css: { include: [/styles[.]css[?]raw$/] },
		testTimeout: 120_000,
		hookTimeout: 120_000,
	},
});

import esbuild from "esbuild";
import { pathToFileURL } from "node:url";

export const siteBuildOptions = {
	entryPoints: ["src/site/DemoInk.ts"],
	bundle: true,
	minify: true,
	format: "iife",
	target: "es2018",
	legalComments: "none",
};

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
	await esbuild.build({
		...siteBuildOptions,
		outfile: "docs/demo.js",
		logLevel: "info",
	});
}

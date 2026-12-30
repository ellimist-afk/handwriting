import { readFileSync } from "node:fs";
import type { Plugin } from "esbuild";

export const OTHER_NAME: readonly [from: string, to: string][] = [["\n    refresh(whiteSpace, ", "\n    stillCount(whiteSpace, "], ["oracle.refresh(whiteSpace, ", "oracle.stillCount(whiteSpace, "]];
export const guessing: Plugin = { name: "an editor that guesses its heights anew", setup(b) {
	b.onLoad({ filter: /@codemirror[\\/]view[\\/]dist[\\/]index\.js$/ }, (a) => {
		let contents = readFileSync(a.path, "utf8").replace(/\r\n/g, "\n");
		for (const [from, to] of OTHER_NAME) {
			if (contents.split(from).length !== 2) throw new Error(`not once in the editor: ${from}`);
			contents = contents.replace(from, () => to);
		}
		return { contents, loader: "js", resolveDir: a.path.replace(/[\\/][^\\/]+$/, "") };
	});
} };

import { describe, expect, it } from "vitest";
import { allSurfaceFiles } from "./inline/surfaceFiles.testutil";

const ALL_TS = import.meta.glob("/src/**/*.ts", {
	query: "?raw",
	eager: true,
	import: "default",
}) as Record<string, string>;

function isScannedSource(path: string): boolean {
	return !path.endsWith(".test.ts") && !path.endsWith(".d.ts");
}

const SOURCES: ReadonlyArray<readonly [string, string]> = Object.entries(ALL_TS)
	.filter(([path]) => isScannedSource(path))
	.sort(([a], [b]) => a.localeCompare(b));

const MEMBER_DOC_OPEN = /^\t+\/\*\*/;

export function orphanedDocs(text: string): string[] {
	const lines = text.split(/\r?\n/);
	const at = (n: number): string => lines[n] ?? "";
	const found: string[] = [];
	for (let i = 0; i < lines.length; i++) {
		const open = at(i);
		if (!MEMBER_DOC_OPEN.test(open)) continue;
		let end = i;
		if (!open.slice(open.indexOf("/**") + 3).includes("*/")) {
			end = i + 1;
			while (end < lines.length && !at(end).includes("*/")) end++;
			if (end >= lines.length) break;
		}
		let next = end + 1;
		while (next < lines.length && at(next).trim() === "") next++;
		if (next < lines.length && MEMBER_DOC_OPEN.test(at(next))) {
			const head = open.slice(open.indexOf("/**") + 3).trim() || at(i + 1).trim();
			const opener = head
				.replace(/^\*+\s*/, "")
				.replace(/\s*\*\/\s*$/, "")
				.slice(0, 72);
			found.push(`${i + 1}: ${opener}`);
		}
		i = end;
	}
	return found;
}

type Exemption = { readonly why: string };
const STACKED_DOCS_ALLOWED: Readonly<Record<string, Exemption>> = {};

describe("doc comments are attached to the symbol they describe", () => {
	it("the scan actually reads the source tree", () => {
		expect(SOURCES.length).toBeGreaterThan(100);
		const paths = SOURCES.map(([path]) => path);
		const surfaces = allSurfaceFiles();
		expect(surfaces.length, "precondition: the ledger names the surfaces' files").toBeGreaterThanOrEqual(2);
		for (const file of surfaces) expect(paths, `the scan does not read ${file}`).toContain(file);
		expect(paths).toContain("/src/main.ts");
		expect(paths.filter((p) => p.endsWith(".test.ts"))).toEqual([]);
		expect(Object.keys(ALL_TS).length).toBeGreaterThan(SOURCES.length);
	});

	it("the detector detects, on both spellings of a block", () => {
		const multi = ["\t/**", "\t * stranded", "\t */", "\t/** attached */", "\tband = null;"].join("\n");
		expect(orphanedDocs(multi)).toEqual(["1: stranded"]);
		const oneLiner = ["\t/** stranded */", "\t/**", "\t * attached", "\t */", "\tband = null;"].join("\n");
		expect(orphanedDocs(oneLiner)).toEqual(["1: stranded"]);
		expect(orphanedDocs(["\t/** stranded */", "", "\t/** attached */", "\tband = null;"].join("\n"))).toEqual([
			"1: stranded",
		]);
		expect(orphanedDocs("\t/** stranded */\r\n\t/** attached */\r\n\tband = null;\r\n")).toEqual(["1: stranded"]);
	});

	it("the detector does not flag the ordinary shapes", () => {
		expect(orphanedDocs(["/**", " * file header", " */", "", "/** the class */", "export class X {}"].join("\n"))).toEqual(
			[]
		);
		expect(orphanedDocs(["\t/** attached */", "\tband = null;"].join("\n"))).toEqual([]);
		expect(
			orphanedDocs(["\t/** first */", "\ta = 1;", "\t/** second */", "\tb = 2;"].join("\n"))
		).toEqual([]);
		expect(orphanedDocs(["\t/** attached */", "\t// an aside", "\ta = 1;"].join("\n"))).toEqual([]);
	});

	it("every allowlist entry names a file that is still in the tree", () => {
		const known = new Set(SOURCES.map(([path]) => path));
		const stale = Object.keys(STACKED_DOCS_ALLOWED).filter((p) => !known.has(p));
		expect(stale).toEqual([]);
	});

	it("the allowlist is empty", () => {
		expect(Object.keys(STACKED_DOCS_ALLOWED)).toEqual([]);
	});

	it("no doc comment in the tree is stranded above another doc comment", () => {
		const stranded: string[] = [];
		for (const [path, text] of SOURCES) {
			if (STACKED_DOCS_ALLOWED[path]) continue;
			for (const hit of orphanedDocs(text)) stranded.push(`${path}:${hit}`);
		}
		expect(stranded).toEqual([]);
	});
});

import { describe, expect, it } from "vitest";
import { transformSync } from "esbuild";
import { readdirSync, readFileSync } from "node:fs";

const BANNED = /ink[\s-]*block/i;

function literals(code: string): string[] {
	const out: string[] = [];
	let i = 0;
	const quoted = (q: string): void => {
		let s = "";
		while (i < code.length && code[i] !== q) {
			if (code[i] === "\\") {
				s += code.slice(i, i + 2);
				i += 2;
			} else s += code[i++];
		}
		i++;
		out.push(s);
	};
	const template = (): void => {
		let s = "";
		while (i < code.length) {
			const c = code[i];
			if (c === "\\") {
				s += code.slice(i, i + 2);
				i += 2;
			} else if (c === "`") {
				i++;
				out.push(s);
				return;
			} else if (c === "$" && code[i + 1] === "{") {
				i += 2;
				scan(1);
				s += "${}";
			} else {
				s += c;
				i++;
			}
		}
		out.push(s);
	};
	const scan = (depth: number): void => {
		while (i < code.length) {
			const c = code[i];
			if (c === "/" && code[i + 1] === "/") {
				const end = code.indexOf("\n", i + 2);
				i = end < 0 ? code.length : end + 1;
				continue;
			}
			if (c === "/" && code[i + 1] === "*") {
				const end = code.indexOf("*/", i + 2);
				i = end < 0 ? code.length : end + 2;
				continue;
			}
			if (c === '"' || c === "'") {
				i++;
				quoted(c);
				continue;
			}
			if (c === "`") {
				i++;
				template();
				continue;
			}
			if (depth > 0 && c === "{") depth++;
			if (depth > 0 && c === "}" && --depth === 0) {
				i++;
				return;
			}
			i++;
		}
	};
	scan(0);
	return out;
}

const compiled = (path: string): string =>
	transformSync(readFileSync(path, "utf8"), { loader: "ts", format: "esm", legalComments: "none" }).code;

const files = readdirSync("src/blocks")
	.filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
	.map((f) => `src/blocks/${f}`);

describe("handwriting block words a user can read", () => {
	it("the literal reader finds the old words when they are there", () => {
		const sample =
			'console.error("[handwriting] the ink block\'s picture could not be written", e);' +
			"w.className = 'handwriting-ink-block';" +
			"throw new Error(`no free name for the Ink Block's picture beside ${note}`);";
		const old = literals(transformSync(sample, { loader: "ts", format: "esm", legalComments: "none" }).code);
		expect(old.filter((s) => BANNED.test(s))).toHaveLength(3);
	});

	it("ignores quotes in comments and reads nested templates and the words after a comment", () => {
		const sample = [
			"// the note's picture",
			"console.log(`outer ${`ink block ${id}`}`);",
			"/* the block's picture */ throw new Error('ink-block');",
		].join("\n");
		expect(literals(sample)).toEqual(["ink block ${}", "outer ${}", "ink-block"]);
		expect(literals(sample).filter((s) => BANNED.test(s))).toHaveLength(2);
	});

	it("reads every block source file and finds the words it must find", () => {
		expect(files.length).toBeGreaterThan(0);
		const all = files.flatMap((f) => literals(compiled(f)));
		expect(all).toContain("handwriting-block");
		const writer = literals(compiled("src/blocks/BlockSvgWriter.ts"));
		const wiring = literals(compiled("src/blocks/BlockSvgWiring.ts"));
		const diagnostic = "[handwriting] the handwriting block's picture could not be written";
		expect(writer).toContain(diagnostic);
		expect(writer).toContain("no free name for the handwriting block's picture beside ${}");
		expect(wiring).toContain(diagnostic);
	});

	it("no string in src/blocks says ink block", () => {
		const hits = files.flatMap((f) => literals(compiled(f)).filter((s) => BANNED.test(s)).map((s) => `${f}: ${s}`));
		expect(hits).toEqual([]);
	});

	it("the styles never say ink block", () => {
		expect(readFileSync("styles.css", "utf8")).not.toMatch(BANNED);
	});
});

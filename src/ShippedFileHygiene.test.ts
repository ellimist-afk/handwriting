import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

const NAMES_B64 = "Y2xhdWRlfGFudGhyb3BpY3xjb2RleHxvcHVzfHNvbm5ldHxmYWJsZXxhc3RyYXxsdW5hfGdwdA==";
const PHRASES_B64 = "XC5jbGF1ZGUvfGxlYWQtZW5naW5lZXJ8bWFpbGJveHxxdWV1ZVwubWR8Y28tYXV0aG9yZWQ=";
const POSITIVE_B64 =
	"Ly8gYXBwcm92ZWQgYnkgQXN0cmEgYXQgMTc6MjIKc2VlIH4vLmNsYXVkZS9tYWlsYm94L3F1ZXVlLm1kCkNvLUF1dGhvcmVkLUJ5OiBzb21lb25l";

const CO_AUTHORED_B64 = "Q28tQXV0aG9yZWQtQnk=";
const GPT_B64 = "R1BU";

declare const atob: (data: string) => string;
const decode = (b64: string): string => atob(b64);

const PATTERN = new RegExp(`\\b(${decode(NAMES_B64)})\\b|${decode(PHRASES_B64)}`, "i");
const PHRASE_PATTERN = new RegExp(decode(PHRASES_B64), "i");

const isBinary = (text: string): boolean => text.slice(0, 8000).includes(String.fromCharCode(0));
const patternFor = (text: string): RegExp => (isBinary(text) ? PHRASE_PATTERN : PATTERN);

const CARVE_OUTS: Record<string, string> = {
	"docs/demo.js": "generated bundle, its sources are scanned",
	"package-lock.json": "generated, third-party package names",
};

function trackedFiles(): string[] {
	const out = execFileSync("git", ["ls-files"], { cwd: ROOT, encoding: "utf8" });
	return out
		.split(String.fromCharCode(10))
		.map(l => l.trim())
		.filter(l => l.length > 0 && !(l in CARVE_OUTS));
}

const WALK_LIMIT_MS = 60_000;

describe("nothing shipped names how it was built", () => {
	it("no tracked source, doc or manifest mentions the tooling or the coordination files", () => {
		const files = trackedFiles();
		expect(files.length, "the tracked-file walk found nothing").toBeGreaterThan(0);
		expect(files.some(f => f.endsWith("ShippedFileHygiene.test.ts"))).toBe(true);

		const hits: string[] = [];
		for (const rel of files) {
			let text: string;
			try {
				text = readFileSync(`${ROOT}/${rel}`, "utf8");
			} catch {
				continue;
			}
			const pattern = patternFor(text);
			text.split(/\r?\n/).forEach((line, i) => {
				if (pattern.test(line)) hits.push(`${rel}:${i + 1}  ${line.trim().slice(0, 110)}`);
			});
		}
		expect(
			hits,
			`${hits.length} line(s) name the tooling or a coordination file:\n${hits.join("\n")}`
		).toEqual([]);
	}, WALK_LIMIT_MS);

	it("the pattern is live: it catches what it is for, and not ordinary code", () => {
		for (const line of decode(POSITIVE_B64).split("\n")) {
			expect(PATTERN.test(line), `missed: ${line}`).toBe(true);
		}
		expect(PATTERN.test("const contrastRatio = fg / bg;")).toBe(false);
		expect(PATTERN.test("computeContrastRatio(a, b)")).toBe(false);
	});

	it("a binary file is checked for the phrases only: a phrase inside one is caught, a bare name is not", () => {
		const NUL = String.fromCharCode(0);
		const phraseInBinary = `${NUL}${NUL}${decode(CO_AUTHORED_B64)}${NUL}`;
		const nameInBinary = `${NUL}${NUL}${decode(GPT_B64)}${NUL}`;
		expect(isBinary(phraseInBinary)).toBe(true);
		expect(patternFor(phraseInBinary).test(phraseInBinary), "a phrase inside a binary was missed").toBe(true);
		expect(patternFor(nameInBinary).test(nameInBinary), "a bare name inside a binary was checked").toBe(false);
	});
});

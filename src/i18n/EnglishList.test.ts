import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EN } from "./en";
import { tl } from "./tl";

// Every routed screen string shows the English it showed before the table: english-base.txt lists each site's text, expressions as {}.

const SLOT = /\{[A-Za-z_][A-Za-z0-9_]*\}/g;
const IMPORT = /import \{ tl(?: as ([A-Za-z_$][\w$]*))? \} from "(?:\.\.?\/)+(?:i18n\/)?tl";/;

function sources(dir: string, out: string[] = []): string[] {
	for (const e of readdirSync(dir, { withFileTypes: true })) {
		const path = join(dir, e.name);
		if (e.isDirectory()) sources(path, out);
		else if (/\.ts$/.test(e.name) && !/\.(test|d|fixture|testutil)\.ts$/.test(e.name)) out.push(path.split("\\").join("/"));
	}
	return out;
}

/** Each tl() call in src as file + key; key null when the call does not open with a string literal. */
function calls(): { file: string; key: string | null }[] {
	const out: { file: string; key: string | null }[] = [];
	for (const file of sources("src")) {
		if (file.startsWith("src/i18n/")) continue;
		const code = readFileSync(file, "utf8");
		const m = IMPORT.exec(code);
		if (!m) continue;
		const call = new RegExp(`(?<![\\w$.])${m[1] ?? "tl"}\\(\\s*("(?:[^"\\\\\\r\\n]|\\\\.)*")?`, "g");
		for (const c of code.matchAll(call)) out.push({ file, key: c[1] === undefined ? null : (JSON.parse(c[1]) as string) });
	}
	return out;
}

const base = readFileSync("src/i18n/english-base.txt", "utf8").split("\n").filter((l) => l && !l.startsWith("#"));
const all = calls();
const found = all.filter((c): c is { file: string; key: string } => c.key !== null);
const line = (file: string, text: string) => file + "\t" + JSON.stringify(text);
const sorted = (xs: string[]) => [...xs].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

describe("English list", () => {
	it("base list is whole", () => {
		expect(base.length).toBe(654);
	});

	it("every call names its key as a string literal", () => {
		expect(all.filter((c) => c.key === null).map((c) => c.file)).toEqual([]);
	});

	it("each site's English, expressions as {}, matches the base list", () => {
		expect(sorted(found.map((c) => line(c.file, c.key.replace(SLOT, "{}"))))).toEqual(sorted(base));
	});

	it("the table holds exactly the keys the sites call, once each", () => {
		expect(new Set(EN).size).toBe(EN.length);
		expect(sorted([...new Set(found.map((c) => c.key))])).toEqual(sorted([...EN]));
	});

	it("English shows each key's own bytes with its slots filled", () => {
		for (const key of EN) {
			const slots = Object.fromEntries([...key.matchAll(SLOT)].map((s) => [s[0].slice(1, -1), "\u0001" + s[0] + "\u0001"]));
			expect((tl as (k: string, s?: object) => string)(key, slots)).toBe(key.replace(SLOT, (s) => "\u0001" + s + "\u0001"));
		}
	});
});

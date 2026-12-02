import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { parseAst } from "rolldown/parseAst";
import { describe, expect, it } from "vitest";

// No raw words anywhere in src outside tl(): each wordy string is routed, or a row in raw-text-allowlist.txt says why not.

type N = { type: string; start: number; end: number; parent: N | null; [k: string]: unknown };

const PASS_THROUGH = new Set(["ParenthesizedExpression", "TSAsExpression", "TSSatisfiesExpression", "TSNonNullExpression", "LogicalExpression"]);
const COMPARE = new Set(["===", "!==", "==", "!=", "in", "instanceof", "<", ">", "<=", ">="]);
const CONSOLE = new Set(["log", "warn", "error", "info", "debug", "trace", "group", "groupCollapsed"]);

function sources(dir: string, out: string[] = []): string[] {
	for (const e of readdirSync(dir, { withFileTypes: true })) {
		const path = join(dir, e.name);
		if (e.isDirectory()) sources(path, out);
		else if (/\.ts$/.test(e.name) && !/\.(test|d|fixture|testutil)\.ts$/.test(e.name)) out.push(path.split("\\").join("/"));
	}
	return out;
}

function kids(n: N): N[] {
	const out: N[] = [];
	for (const [k, v] of Object.entries(n)) {
		if (k === "parent") continue;
		for (const x of Array.isArray(v) ? v : [v]) if (x && typeof x === "object" && typeof (x as N).type === "string") out.push(x as N);
	}
	return out;
}

const isStr = (n: N | null) => !!n && n.type === "Literal" && typeof n.value === "string";
const isTpl = (n: N | null) => !!n && n.type === "TemplateLiteral" && n.parent?.type !== "TaggedTemplateExpression";
const isPlus = (n: N | null) => !!n && n.type === "BinaryExpression" && n.operator === "+";
const leaves = (n: N): N[] => (isPlus(n) ? [...leaves(n.left as N), n.right as N] : [n]);
const nameOf = (c: N) => (c.type === "Identifier" ? (c.name as string) : c.type === "MemberExpression" && !c.computed ? ((c.property as N).name as string) : null);

/** The text a string-like node shows, each expression written {}; null when it holds no string. */
function textOf(n: N): string | null {
	const parts = leaves(n);
	if (!parts.some((p) => isStr(p) || isTpl(p))) return null;
	return parts
		.map((p) => {
			if (isStr(p)) return p.value as string;
			if (!isTpl(p)) return "{}";
			const qs = p.quasis as N[];
			return qs.map((q, i) => (q.value as { cooked: string }).cooked + (i < qs.length - 1 ? "{}" : "")).join("");
		})
		.join("");
}

/** Two letter-words (a mark like ":" may follow the first), or one capitalised word (with an optional ": {}" after it); a list of hyphenated class names is not words. */
export function wordy(text: string): boolean {
	if (text.trim().split(/\s+/).every((t) => /^[a-z][a-z0-9]*(-[a-z0-9]+)+$/.test(t))) return false;
	return /[A-Za-z]{2,}[:;,.!?]?[ ]+[A-Za-z]{2,}/.test(text) || /^[A-Z][a-z]{2,}(: \{\})?$/.test(text);
}

/** Spots that hold a value, never words: module paths, keys, comparisons, case labels, types, index keys, console lines. */
function neverWords(n: N): boolean {
	let x = n, p = n.parent;
	while (p && (PASS_THROUGH.has(p.type) || (p.type === "ConditionalExpression" && x !== p.test))) [x, p] = [p, p.parent];
	if (!p) return false;
	if (p.type.startsWith("Import") || p.type.startsWith("Export") || p.type.startsWith("TS")) return true;
	if ((p.type === "Property" || p.type === "PropertyDefinition") && x === p.key) return true;
	if (p.type === "BinaryExpression" && COMPARE.has(p.operator as string)) return true;
	if (p.type === "SwitchCase" && x === p.test) return true;
	if (p.type === "MemberExpression" && x === p.property) return true;
	if (p.type === "CallExpression") {
		const c = p.callee as N;
		return c.type === "MemberExpression" && (c.object as N).type === "Identifier" && (c.object as N).name === "console" && CONSOLE.has(nameOf(c) ?? "");
	}
	return false;
}

function inTl(n: N): boolean {
	for (let x = n, p = n.parent; p; x = p, p = p.parent) {
		if (p.type === "CallExpression" && ["tl", "tlText"].includes(nameOf(p.callee as N) ?? "") && (p.arguments as N[])[0] === x) return true;
	}
	return false;
}

/** Wordy raw strings in one file's code outside a tl() key, as file + JSON text. */
function rawWordsIn(file: string, code: string): string[] {
	const out: string[] = [];
	const root = parseAst(code, { lang: "ts" }, file) as unknown as N;
	const visit = (n: N, parent: N | null) => {
		n.parent = parent;
		for (const c of kids(n)) visit(c, n);
		const top = (isPlus(n) && !isPlus(parent)) || ((isStr(n) || isTpl(n)) && !isPlus(parent));
		if (!top) return;
		const text = textOf(n);
		if (text !== null && wordy(text) && !neverWords(n) && !inTl(n)) out.push(file + "\t" + JSON.stringify(text));
	};
	visit(root, null);
	return out;
}

/** Wordy raw strings in src outside a tl() key, as file + JSON text. */
function rawWords(): string[] {
	const out: string[] = [];
	for (const file of sources("src")) {
		if (file.startsWith("src/i18n/") || file.startsWith("src/site/")) continue;
		for (const row of rawWordsIn(file, readFileSync(file, "utf8"))) out.push(row);
	}
	return out;
}

const allow = readFileSync("src/i18n/raw-text-allowlist.txt", "utf8")
	.split("\n")
	.filter((l) => l && !l.startsWith("#"))
	.map((l) => {
		const [file = "", text = "", why = ""] = l.split("\t");
		return { file, text, why };
	});
const covers = (row: { file: string; text: string }, found: string) => {
	const [file, text] = found.split("\t");
	return row.file === file && (row.text === "*" || row.text === text);
};

describe("raw words", () => {
	const found = rawWords();

	it("every allowlist row gives a reason", () => {
		expect(allow.filter((r) => !r.why.trim())).toEqual([]);
	});

	it("every wordy raw string is routed or has an allowlist row", () => {
		expect(found.filter((f) => !allow.some((r) => covers(r, f)))).toEqual([]);
	});

	it("every allowlist row still matches a string", () => {
		expect(allow.filter((r) => !found.some((f) => covers(r, f))).map((r) => `${r.file}\t${r.text}`)).toEqual([]);
	});

	it("the filter reads words, not values", () => {
		expect(["Match theme", "White", "Undo: {}", "page {} has resources this writer cannot read", "Handwriting: eraser"].map(wordy)).toEqual([true, true, true, true, true]);
		const values = ["handwriting-fold-fixed-btn", "pointerdown", "ink-size-fine", "M 0 0 L 1 1", "x", "handwriting-mobile-tools handwriting-fold-fixed-bar"];
		expect(values.map(wordy)).toEqual(values.map(() => false));
	});

	it("a slot value is read: only the key of a tl() call is routed text", () => {
		const at = (code: string) => rawWordsIn("src/x.ts", code);
		expect(at('new Notice(tl("Handwriting: {x}", { x: "raw words in a slot" }));')).toEqual(['src/x.ts\t"raw words in a slot"']);
		expect(at('new Notice(tl("Handwriting: {x}", { x: ok ? tl(" and more words") : "." }));')).toEqual([]);
		expect(at('new Notice(tlText("Two words"));')).toEqual([]);
	});
});

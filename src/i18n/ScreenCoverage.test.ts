import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { parseAst } from "rolldown/parseAst";
import { describe, expect, it } from "vitest";

// No raw English at a screen position: each holds tl(), or a row in screen-allowlist.txt says why not.

type N = { type: string; start: number; end: number; parent: N | null; [k: string]: unknown };

const CALLS = new Map<string, readonly number[]>([
	["Notice", [0]], ["setName", [0]], ["setDesc", [0]], ["setTitle", [0]], ["setPlaceholder", [0]], ["setButtonText", [0]],
	["setTooltip", [0]], ["setText", [0]], ["setHeading", [0]], ["addOption", [1]], ["appendText", [0]], ["setWarning", [0]],
	["displayTooltip", [1]], ["showMouseInkToggleNotice", [0]], ["showEraserToggleNotice", [0]], ["showLassoToggleNotice", [0]],
	["showSpaceToggleNotice", [0]], ["showPanToggleNotice", [0]], ["sayPreset", [0]], ["say", [0]], ["toast", [0]], ["notify", [0]],
	["blockNotice", [0]], ["dropSlider", [0]], ["drawSpaceLabel", [2]], ["copyToClipboard", [2]], ["DiagnosticTextModal", [1]], ["addAction", [1]],
]);
const PROPS = new Set(["text", "title", "placeholder", "aria-label", "name", "desc", "description", "label", "tooltip", "ariaLabel", "heading"]);
const ASSIGNS = new Set(["textContent", "innerText", "title", "placeholder", "ariaLabel", "nodeValue"]);
const ATTRS = new Set(["aria-label", "title", "placeholder"]);
const PASS_THROUGH = new Set(["ParenthesizedExpression", "TSAsExpression", "TSSatisfiesExpression", "TSNonNullExpression", "LogicalExpression"]);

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

function onScreen(n: N): boolean {
	let x = n, p = n.parent;
	while (p && (PASS_THROUGH.has(p.type) || (p.type === "ConditionalExpression" && x !== p.test))) [x, p] = [p, p.parent];
	if (!p) return false;
	if (p.type === "CallExpression" || p.type === "NewExpression") {
		const name = nameOf(p.callee as N), args = p.arguments as N[], i = args.indexOf(x);
		if (name && CALLS.get(name)?.includes(i)) return true;
		return name === "setAttribute" && i === 1 && isStr(args[0]!) && ATTRS.has(args[0]!.value as string);
	}
	if (p.type === "Property" && x === p.value && !p.computed) {
		const key = (k: N) => (k.type === "Identifier" ? k.name : k.value) as string;
		if (PROPS.has(key(p.key as N))) return true;
		// a dropdown's labels: each value of an `options: { ... }` object
		const holder = p.parent?.parent;
		return holder?.type === "Property" && holder.value === p.parent && !holder.computed && key(holder.key as N) === "options";
	}
	if (p.type === "AssignmentExpression" && x === p.right) {
		const l = p.left as N;
		return l.type === "MemberExpression" && !l.computed && ASSIGNS.has((l.property as N).name as string);
	}
	return false;
}

/** Raw English at screen positions in src, as file + JSON text. */
function rawAtScreen(): string[] {
	const out: string[] = [];
	for (const file of sources("src")) {
		if (file.startsWith("src/i18n/") || file.startsWith("src/site/")) continue;
		const root = parseAst(readFileSync(file, "utf8"), { lang: "ts" }, file) as unknown as N;
		const visit = (n: N, parent: N | null) => {
			n.parent = parent;
			for (const c of kids(n)) visit(c, n);
			const top = (isPlus(n) && !isPlus(parent)) || ((isStr(n) || isTpl(n)) && !isPlus(parent));
			if (!top) return;
			const text = textOf(n);
			if (text !== null && /[A-Za-z][A-Za-z]/.test(text) && onScreen(n)) out.push(file + "\t" + JSON.stringify(text));
		};
		visit(root, null);
	}
	return out;
}

const allow = readFileSync("src/i18n/screen-allowlist.txt", "utf8").split("\n").filter((l) => l && !l.startsWith("#"));
const sorted = (xs: string[]) => [...xs].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

describe("screen coverage", () => {
	it("every allowlist row gives a reason", () => {
		expect(allow.filter((l) => !(l.split("\t")[2] ?? "").trim())).toEqual([]);
	});

	it("raw English at screen positions is exactly the allowlist", () => {
		expect(sorted(rawAtScreen())).toEqual(sorted(allow.map((l) => l.split("\t").slice(0, 2).join("\t"))));
	});
});

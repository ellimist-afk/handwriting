export const FM_MARKER = "handwriting";
export const FM_MARKER_VALUE = "page";
export const FM_VERSION = "handwriting-version";
export const FM_PAGE_ID = "handwriting-page-id";
export const MD_VERSION = 1;

const OPEN_RE = /^<!--\s*handwriting:textbox\s+id=([A-Za-z0-9_-]+)\s*-->$/;
const CLOSE_RE = /^<!--\s*\/handwriting:textbox\s*-->$/;
const IMG_OPEN_RE = /^<!--\s*handwriting:image\s+id=([A-Za-z0-9_-]+)\s*-->$/;
const IMG_CLOSE_RE = /^<!--\s*\/handwriting:image\s*-->$/;
const EMBED_RE = /!\[\[([^\]]+)\]\]|!\[[^\]]*\]\(([^)]+)\)/;

export interface MarkdownBlock {
	id: string;
	text: string;
}

export interface MarkdownImage {
	id: string;
	target: string;
}

export interface ParsedMarkdownPage {
	frontmatter: string[];
	pageId: string | undefined;
	version: number | undefined;
	isHandwritingPage: boolean;
	blocks: MarkdownBlock[];
	images: MarkdownImage[];
	extra: string;
	rawBody: string;
	eol: "\r\n" | "\n";
}

function splitLines(text: string): string[] {
	return text.replace(/\r\n/g, "\n").split("\n");
}

function frontmatterValue(lines: string[], key: string): string | undefined {
	const prefix = `${key}:`;
	for (const line of lines) {
		if (line.startsWith(prefix)) return line.slice(prefix.length).trim();
	}
	return undefined;
}

interface KeyLine {
	index: number;
	valueStart: number;
	value: string;
	runsOn: boolean;
}

function indentOf(line: string): number {
	return /^ */.exec(line)![0].length;
}

function blockIndent(lines: string[]): number {
	for (const line of lines) {
		const t = line.trim();
		if (t !== "" && !t.startsWith("#")) return indentOf(line);
	}
	return 0;
}

function topLevelKeyLines(lines: string[], key: string, indent = blockIndent(lines)): KeyLine[] {
	const k = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const re = new RegExp(`^ {${indent}}(?:${k}|"${k}"|'${k}')[ \\t]*:(?=[ \\t]|$)`);
	const out: KeyLine[] = [];
	for (let i = 0; i < lines.length; i++) {
		const m = re.exec(lines[i]!);
		if (!m) continue;
		const next = lines.slice(i + 1).find((l) => l.trim() !== "" && !l.trim().startsWith("#"));
		out.push({ index: i, valueStart: m[0].length, value: lines[i]!.slice(m[0].length), runsOn: next !== undefined && indentOf(next) > indent });
	}
	return out;
}

function keyValue(lines: string[], key: string): string | undefined {
	const plain = frontmatterValue(lines, key);
	if (plain !== undefined) return plain;
	const found = topLevelKeyLines(lines, key);
	return found.length === 1 && !found[0]!.runsOn ? found[0]!.value.trim() : undefined;
}

function valueSpan(value: string, anyValue = false): { start: number; end: number; lead: string } | null {
	const s = value.length - value.trimStart().length;
	const v = value.slice(s);
	if (v === "" || v.startsWith("#")) return { start: 0, end: 0, lead: " " };
	const tail = (rest: string): boolean => /^(?:[ \t]+#.*)?[ \t]*$/.test(rest);
	const whole = (): { start: number; end: number; lead: string } | null => {
		const end = anyValue ? lineValueEnd(value, s) : null;
		return end === null ? null : { start: s, end, lead: "" };
	};
	if (v.startsWith('"') || v.startsWith("'")) {
		const q = v.startsWith('"') ? /^"((?:[^"\\]|\\.)*)"/.exec(v) : /^'((?:[^']|'')*)'/.exec(v);
		return q && tail(v.slice(q[0].length)) ? { start: s + 1, end: s + 1 + q[1]!.length, lead: "" } : whole();
	}
	const token = /^\{\{[\w.-]+\}\}/.exec(v);
	if (token && tail(v.slice(token[0].length))) return { start: s, end: s + token[0].length, lead: "" };
	if (/^(?:[[\]{},&*!|>%@`]|[-?:](?:[ \t]|$))/.test(v)) return whole();
	const comment = v.search(/[ \t]+#/);
	return { start: s, end: s + (comment < 0 ? v : v.slice(0, comment)).trimEnd().length, lead: "" };
}

interface ValueScan {
	depth: number;
	quote: string;
	atNode: boolean;
	closed: boolean;
}

const VALUE_START: ValueScan = { depth: 0, quote: "", atNode: true, closed: false };

function scanValueLine(text: string, from: number, scan: ValueScan, toClose = false): number {
	let end = from;
	for (let i = from; i < text.length; i++) {
		const c = text[i]!;
		if (scan.quote) {
			if (scan.quote === '"' ? c === "\\" : c === "'" && text[i + 1] === "'") i++;
			else if (c === scan.quote) {
				scan.quote = "";
				scan.closed = true;
			}
			end = Math.min(i + 1, text.length);
			if (toClose && !scan.quote && scan.depth === 0) return end;
			continue;
		}
		if (c === " " || c === "\t") continue;
		if (c === "#" && (i === 0 || /[ \t]/.test(text[i - 1]!))) break;
		const wasClosed = scan.closed;
		scan.closed = false;
		if (scan.atNode && (c === '"' || c === "'")) {
			scan.quote = c;
			scan.atNode = false;
		} else if (scan.atNode && (c === "&" || c === "!")) {
			while (i + 1 < text.length && !/[ \t]/.test(text[i + 1]!) && !(scan.depth > 0 && /[,[\]{}]/.test(text[i + 1]!))) i++;
		} else if ((c === "[" || c === "{") && (scan.atNode || scan.depth > 0)) {
			scan.depth++;
			scan.atNode = true;
		} else if ((c === "]" || c === "}") && scan.depth > 0) {
			scan.depth--;
			scan.atNode = false;
			scan.closed = true;
			if (toClose && scan.depth === 0) return i + 1;
		} else {
			const apart = i + 1 >= text.length || /[ \t,[\]{}]/.test(text[i + 1]!);
			scan.atNode = scan.depth > 0 && (c === "," || (c === ":" && wasClosed) || ((c === ":" || c === "?") && apart));
		}
		end = i + 1;
	}
	return end;
}

function lineValueEnd(value: string, s: number): number | null {
	const scan = { ...VALUE_START };
	const end = scanValueLine(value, s, scan);
	return scan.quote || scan.depth > 0 ? null : end;
}

function valueEndLine(lines: string[], key: KeyLine): number {
	const top = blockIndent(lines);
	const v = key.value.trim();
	const empty = v === "" || v.startsWith("#");
	const blockText = /^[|>]/.test(v);
	let last = key.index;
	if (!empty) {
		const scan = { ...VALUE_START };
		scanValueLine(key.value, key.value.length - key.value.trimStart().length, scan);
		for (let i = key.index + 1; i < lines.length && (scan.quote || scan.depth > 0); i++) {
			const end = scanValueLine(lines[i]!, 0, scan, true);
			if (!scan.quote && scan.depth === 0 && /^(?:[ \t]+#.*)?[ \t]*$/.test(lines[i]!.slice(end))) last = i;
		}
	}
	for (let i = last + 1; i < lines.length; i++) {
		const line = lines[i]!;
		const t = line.trim();
		const deeper = indentOf(line) > top;
		if (t === "" || (t.startsWith("#") && !(blockText && deeper))) continue;
		const entry = empty && top === 0 && /^-(?:[ \t]|$)/.test(line);
		if (!deeper && !entry) break;
		last = i;
	}
	return last;
}

function lineStart(md: string, index: number): number {
	let at = 0;
	for (let i = 0; i < index; i++) at = md.indexOf("\n", at) + 1;
	return at;
}

function insertPageId(md: string, fm: string[] | undefined, pageId: string): string {
	const property = `${FM_PAGE_ID}: ${pageId}`;
	if (!fm) {
		const start = md.startsWith("\uFEFF") ? 1 : 0;
		const eol = /\r?\n/.exec(md)?.[0] ?? "\n";
		const header = `---${eol}${property}${eol}---${eol}`;
		return md.slice(0, start) + header + md.slice(start);
	}

	const end = fm.findIndex((line) => /^\.\.\.(?:[ \t]|$)/.test(line));
	const at = lineStart(md, 1 + (end < 0 ? fm.length : end));
	const eol = md[at - 2] === "\r" ? "\r\n" : "\n";
	return md.slice(0, at) + " ".repeat(blockIndent(fm)) + property + eol + md.slice(at);
}

export type PageIdWrite = "none" | "cannot" | { content: string; ranOn?: boolean };

export function writePageIdValue(md: string, newId: string, addIfMissing = false): PageIdWrite {
	const fm = readFrontmatter(splitLines(md));
	const found = fm ? topLevelKeyLines(fm, FM_PAGE_ID) : [];
	if (fm && blockIndent(fm) > 0 && frontmatterValue(fm, FM_PAGE_ID) !== undefined) {
		found.push(...topLevelKeyLines(fm, FM_PAGE_ID, 0));
	}
	if (found.length === 0) {
		if (fm && frontmatterValue(fm, FM_PAGE_ID) !== undefined) return "cannot";
		return addIfMissing ? { content: insertPageId(md, fm, newId) } : "none";
	}
	if (found.length !== 1) return "cannot";
	const line = found[0]!;
	const plainKey = fm![line.index]!.startsWith(`${FM_PAGE_ID}:`);
	const last = plainKey ? valueEndLine(fm!, line) : line.index;
	const span = (plainKey ? last === line.index : !line.runsOn) ? valueSpan(line.value, plainKey) : null;
	const from = lineStart(md, line.index + 1);
	if (span) {
		const at = from + line.valueStart;
		return { content: md.slice(0, at + span.start) + span.lead + newId + md.slice(at + span.end) };
	}
	if (!plainKey) return "cannot";
	const eol = md[lineStart(md, line.index + 2) - 2] === "\r" ? "\r\n" : "\n";
	return { content: md.slice(0, from) + `${FM_PAGE_ID}: ${newId}` + eol + md.slice(lineStart(md, last + 2)), ranOn: last > line.index };
}

const YAML_NOT_TEXT = [
	/^[0-9]+(?:\.[0-9]*)?(?:[eE][-+]?[0-9]+)?$/,
	/^0o[0-7]+$/,
	/^0x[0-9a-fA-F]+$/,
	/^(?:true|True|TRUE|false|False|FALSE)$/,
	/^(?:null|Null|NULL)$/,
];

function pageIdValue(lines: string[]): string | undefined {
	const raw = keyValue(lines, FM_PAGE_ID);
	if (raw === undefined) return undefined;
	const double = /^"((?:[^"\\]|\\.)*)"\s*(?:#.*)?$/.exec(raw);
	if (double) return double[1];
	const single = /^'((?:[^']|'')*)'\s*(?:#.*)?$/.exec(raw);
	if (single) return single[1]!.replace(/''/g, "'");
	const plain = raw.replace(/\s+#.*$/, "");
	return YAML_NOT_TEXT.some((re) => re.test(plain)) ? undefined : plain;
}

interface TextValue {
	text?: string;
	anchor?: string;
	alias?: string;
}

const VALUE_TAIL = /^(?:[ \t]+#.*)?[ \t]*$/;

const PROPERTY_LINE = /^(?:[^\s\-?:,[\]{}#&*!|>'"%@`][^:#]*?|-[^\s:#][^:#]*?|"[^"\\]*"|'[^']*')[ \t]*:(?=[ \t]|$)/;

function mentions(lines: string[], mark: string): number {
	let count = 0;
	for (const line of lines) {
		for (let at = line.indexOf(mark); at >= 0; at = line.indexOf(mark, at + 1)) {
			const next = line[at + mark.length];
			if (next === undefined || !/[\w-]/.test(next)) count++;
		}
	}
	return count;
}

function textValue(lines: string[], key: KeyLine): TextValue | undefined {
	const last = valueEndLine(lines, key);
	let at = key.index;
	let rest = key.value;
	let anchor: string | undefined;
	let tagged = false;
	const leaders = (): boolean => {
		for (;;) {
			rest = rest.replace(/^[ \t]+/, "");
			const lead = /^&([\w-]+)(?=[ \t]|$)/.exec(rest) ?? /^(?:!!str|!)(?=[ \t]|$)/.exec(rest);
			if (!lead) return !/^[&!]/.test(rest);
			if (lead[1] === undefined ? tagged : anchor !== undefined) return false;
			if (lead[1] === undefined) tagged = true;
			else anchor = lead[1];
			rest = rest.slice(lead[0].length);
		}
	};
	if (!leaders()) return undefined;
	if (rest === "" || rest.startsWith("#")) {
		at++;
		while (at <= last && /^[ \t]*(?:#.*)?$/.test(lines[at]!)) at++;
		if (at > last || !/^ +[^ \t]/.test(lines[at]!)) return undefined;
		rest = lines[at]!;
		if (!leaders() || rest === "" || rest.startsWith("#")) return undefined;
	}
	const alias = /^\*([\w-]+)(.*)$/.exec(rest);
	if (alias) return anchor === undefined && !tagged && at === last && VALUE_TAIL.test(alias[2]!) ? { alias: alias[1] } : undefined;
	let text: string;
	if (/^[|>]/.test(rest)) {
		const line = lines[at + 1];
		if (!/^[|>]-/.test(rest) || !VALUE_TAIL.test(rest.slice(2)) || at !== key.index || last !== at + 1 || line === undefined || !/^ +[^ \t]/.test(line)) return undefined;
		const indent = indentOf(line);
		for (let i = at + 2; i < lines.length; i++) {
			const more = lines[i]!;
			if (more.trim() !== "" && /^[^ \t]/.test(more)) break;
			if (more.trim() !== "" || more.length > indent || more.includes("\t")) return undefined;
		}
		text = line.slice(indent);
	} else if (rest.startsWith('"')) {
		text = "";
		rest = rest.slice(1);
		for (;;) {
			const close = /^([^"\\]*)"(.*)$/.exec(rest);
			if (close) {
				if (at !== last || !VALUE_TAIL.test(close[2]!)) return undefined;
				text += close[1]!;
				break;
			}
			const carried = /^([^"\\]*)\\$/.exec(rest);
			const next = lines[at + 1];
			if (!carried || at >= last || next === undefined || indentOf(next) === 0 || next.trim() === "") return undefined;
			text += carried[1]!;
			rest = next.replace(/^[ \t]+/, "");
			at++;
		}
	} else if (rest.startsWith("'")) {
		const quoted = /^'((?:[^']|'')*)'(.*)$/.exec(rest);
		if (!quoted || at !== last || !VALUE_TAIL.test(quoted[2]!)) return undefined;
		text = quoted[1]!.replace(/''/g, "'");
	} else {
		if (at !== last || !/^[A-Za-z0-9]/.test(rest)) return undefined;
		text = rest.replace(/[ \t]+#.*$/, "").trimEnd();
		if (text.endsWith(":") || YAML_NOT_TEXT.some((re) => re.test(text))) return undefined;
	}
	return text === "" || /\s/.test(text) ? undefined : { text, anchor };
}

export function pageIdYamlReads(md: string): string | undefined {
	const fm = readFrontmatter(splitLines(md));
	if (!fm || blockIndent(fm) !== 0 || topLevelKeyLines(fm, FM_PAGE_ID).length !== 1) return undefined;
	const above: KeyLine[] = [];
	for (let i = 0; i < fm.length; i++) {
		const line = fm[i]!;
		if (/^[ \t]*(?:#.*)?$/.test(line)) continue;
		const name = PROPERTY_LINE.exec(line);
		if (!name) return undefined;
		const key: KeyLine = { index: i, valueStart: name[0].length, value: line.slice(name[0].length), runsOn: false };
		if (line.startsWith(`${FM_PAGE_ID}:`)) {
			const own = textValue(fm, key);
			const next = fm.slice(valueEndLine(fm, key) + 1).find((l) => !/^[ \t]*(?:#.*)?$/.test(l));
			if (!own || (next !== undefined && !PROPERTY_LINE.test(next))) return undefined;
			if (own.alias === undefined) return own.anchor !== undefined && mentions(fm, `*${own.anchor}`) > 0 ? undefined : own.text;
			if (mentions(fm, `&${own.alias}`) !== 1) return undefined;
			return above.map((k) => textValue(fm, k)).find((v) => v?.anchor === own.alias)?.text;
		}
		above.push(key);
		i = valueEndLine(fm, key);
	}
	return undefined;
}

function isFence(line: string | undefined, first = false): boolean {
	if (line === undefined) return false;
	return (first ? line.replace(/^\uFEFF/, "") : line).trimEnd() === "---";
}

function makeIdUniquifier(): (id: string) => string {
	const seen = new Set<string>();
	return (id: string): string => {
		if (!seen.has(id)) {
			seen.add(id);
			return id;
		}
		let n = 2;
		while (seen.has(`${id}-${n}`)) n++;
		const fresh = `${id}-${n}`;
		seen.add(fresh);
		return fresh;
	};
}

function readFrontmatter(lines: string[]): string[] | undefined {
	if (!isFence(lines[0], true)) return undefined;
	for (let i = 1; i < lines.length; i++) {
		if (isFence(lines[i])) return lines.slice(1, i);
	}
	return undefined;
}

export function parseMarkdownPage(md: string): ParsedMarkdownPage {
	const eol: "\r\n" | "\n" = md.includes("\r\n") ? "\r\n" : "\n";
	const lines = splitLines(md);
	const fm = readFrontmatter(lines);
	const frontmatter = fm ?? [];
	let i = fm ? fm.length + 2 : 0;
	const uniqueId = makeIdUniquifier();
	const rawBody = lines.slice(i).join(eol);

	const blocks: MarkdownBlock[] = [];
	const images: MarkdownImage[] = [];
	const extraLines: string[] = [];
	while (i < lines.length) {
		const line = lines[i]!;
		const imgOpen = IMG_OPEN_RE.exec(line.trim());
		if (imgOpen) {
			const id = imgOpen[1]!;
			const body: string[] = [];
			i++;
			while (i < lines.length && !IMG_CLOSE_RE.test(lines[i]!.trim())) {
				body.push(lines[i]!);
				i++;
			}
			i++;
			const embedLine = body.findIndex((l) => EMBED_RE.test(l));
			const embed = embedLine >= 0 ? EMBED_RE.exec(body[embedLine]!) : null;
			const target = embed?.[1] ?? embed?.[2];
			if (target) {
				images.push({ id: uniqueId(id), target: target.trim() });
				for (let k = 0; k < body.length; k++) {
					if (k !== embedLine) extraLines.push(body[k]!);
				}
			} else extraLines.push(...body);
			continue;
		}
		const open = OPEN_RE.exec(line.trim());
		if (open) {
			const id = open[1]!;
			const body: string[] = [];
			i++;
			while (i < lines.length && !CLOSE_RE.test(lines[i]!.trim())) {
				body.push(lines[i]!);
				i++;
			}
			i++;
			blocks.push({ id: uniqueId(id), text: trimBlank(body).join("\n") });
			continue;
		}
		extraLines.push(line);
		i++;
	}

	const marker = frontmatterValue(frontmatter, FM_MARKER);
	const rawVersion = keyValue(frontmatter, FM_VERSION);
	const version = rawVersion === undefined ? undefined : Number.parseInt(rawVersion, 10);
	return {
		frontmatter,
		pageId: pageIdValue(frontmatter),
		version: version !== undefined && Number.isFinite(version) ? version : undefined,
		isHandwritingPage: marker === FM_MARKER_VALUE || marker === "true",
		blocks,
		images,
		extra: trimBlank(extraLines).join("\n"),
		rawBody,
		eol,
	};
}

function trimBlank(lines: string[]): string[] {
	let start = 0;
	let end = lines.length;
	while (start < end && lines[start]!.trim() === "") start++;
	while (end > start && lines[end - 1]!.trim() === "") end--;
	return lines.slice(start, end);
}

export function updateFrontmatter(
	existing: string[],
	pageId: string,
	opts: { version?: boolean } = {}
): string[] {
	const ours = new Map<string, string>();
	if (opts.version !== false) ours.set(FM_VERSION, String(MD_VERSION));
	ours.set(FM_PAGE_ID, pageId);
	const indent = blockIndent(existing);
	const pad = " ".repeat(indent);
	const keyAt = new Map<number, string>();
	if (indent > 0) {
		for (const key of ours.keys()) for (const line of topLevelKeyLines(existing, key)) keyAt.set(line.index, key);
	}
	const out: string[] = [];
	const seen = new Set<string>();
	for (let i = 0; i < existing.length; i++) {
		const line = existing[i]!;
		const key = keyAt.get(i) ?? line.slice(0, line.indexOf(":"));
		if (ours.has(key)) {
			if (seen.has(key)) continue;
			out.push(`${pad}${key}: ${ours.get(key)!}`);
			seen.add(key);
		} else {
			out.push(line);
		}
	}
	const add: string[] = [];
	for (const [key, value] of ours) {
		if (!seen.has(key)) add.push(`${pad}${key}: ${value}`);
	}
	const end = out.findIndex((line) => /^\.\.\.(?:[ \t]|$)/.test(line));
	out.splice(end < 0 ? out.length : end, 0, ...add);
	return out;
}

export interface ComposeInput {
	pageId: string;
	frontmatter?: string[];
	blocks: MarkdownBlock[];
	images?: MarkdownImage[];
	extra?: string;
	eol?: "\r\n" | "\n";
}

export function composeMarkdownPage(input: ComposeInput): string {
	const eol = input.eol ?? "\n";
	const fm = updateFrontmatter(input.frontmatter ?? [], input.pageId);
	const parts: string[] = ["---", ...fm, "---", ""];
	for (const block of input.blocks) {
		parts.push(`<!-- handwriting:textbox id=${block.id} -->`);
		if (block.text.length > 0) parts.push(block.text);
		parts.push("<!-- /handwriting:textbox -->", "");
	}
	for (const image of input.images ?? []) {
		parts.push(
			`<!-- handwriting:image id=${image.id} -->`,
			`![[${image.target}]]`,
			"<!-- /handwriting:image -->",
			""
		);
	}
	const extra = (input.extra ?? "").trim();
	if (extra.length > 0) parts.push(extra, "");
	return parts.join(eol);
}

export function newPageMarkdown(pageId: string): string {
	return composeMarkdownPage({
		pageId,
		frontmatter: [`${FM_MARKER}: ${FM_MARKER_VALUE}`],
		blocks: [],
	});
}

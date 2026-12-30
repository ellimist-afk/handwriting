import { svgEmbedsIn } from "./BlockEmbed";

export interface BlockPlacement {
	from: number;
	to: number;
	insert: string;
}

const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})/;
const HEADING = /^ {0,3}#{1,6}(?:\s|$)/;

function isBlank(line: string): boolean {
	return line.trim() === "";
}

function isEmbedLine(line: string): boolean {
	const trimmed = line.trim();
	const found = svgEmbedsIn(trimmed);
	return found.length === 1 && found[0]!.from === 0 && found[0]!.to === trimmed.length;
}

function frontmatterEnd(lines: readonly string[]): number {
	if (lines.length === 0 || lines[0]!.trimEnd() !== "---") return -1;
	for (let i = 1; i < lines.length; i++) if (lines[i]!.trimEnd() === "---") return i;
	return -1;
}

function fences(lines: readonly string[], from: number): { openLine: number; closeLine: number }[] {
	const out: { openLine: number; closeLine: number }[] = [];
	for (let i = from; i < lines.length; i++) {
		const m = FENCE_OPEN.exec(lines[i]!);
		if (!m) continue;
		const mark = m[1]!;
		if (mark[0] === "`" && lines[i]!.slice(m[0].length).includes("`")) continue;
		const closes = new RegExp(`^ {0,3}${mark[0] === "`" ? "`" : "~"}{${mark.length},}\\s*$`);
		let close = -1;
		for (let j = i + 1; j < lines.length; j++) {
			if (closes.test(lines[j]!)) {
				close = j;
				break;
			}
		}
		if (close === -1) {
			close = lines.length - 1;
			while (close > i && isBlank(lines[close]!)) close--;
		}
		out.push({ openLine: i, closeLine: close });
		i = close;
	}
	return out;
}

export function blockPlacement(text: string, cursor: number, embed: string): BlockPlacement {
	const lines = text.split("\n");
	const starts: number[] = [];
	let at = 0;
	for (const line of lines) {
		starts.push(at);
		at += line.length + 1;
	}
	const pos = Math.max(0, Math.min(cursor, text.length));
	let c = 0;
	while (c + 1 < lines.length && starts[c + 1]! <= pos) c++;

	const after = (end: number): BlockPlacement => {
		const to = starts[end]! + lines[end]!.length;
		const below = end + 1 < lines.length && !isBlank(lines[end + 1]!) ? "\n" : "";
		return { from: to, to, insert: `\n\n${embed}${below}` };
	};

	const fm = frontmatterEnd(lines);
	if (fm !== -1 && c <= fm) return after(fm);
	const fenced = fences(lines, fm + 1);
	const inFence = fenced.find((f) => c >= f.openLine && c <= f.closeLine);
	if (inFence) return after(inFence.closeLine);

	if (isBlank(lines[c]!)) {
		const above = c > 0 && !isBlank(lines[c - 1]!) ? "\n" : "";
		const below = c + 1 < lines.length && !isBlank(lines[c + 1]!) ? "\n" : "";
		return { from: starts[c]!, to: starts[c]! + lines[c]!.length, insert: `${above}${embed}${below}` };
	}

	const single = (i: number): boolean => HEADING.test(lines[i]!) || isEmbedLine(lines[i]!);
	if (single(c)) return after(c);
	let end = c;
	while (end + 1 < lines.length && !isBlank(lines[end + 1]!) && !single(end + 1) && !fenced.some((f) => f.openLine === end + 1)) end++;
	return after(end);
}

function linesAt(text: string, pos: number): { lines: string[]; starts: number[]; line: number } {
	const lines = text.split("\n");
	const starts: number[] = [];
	let at = 0;
	for (const line of lines) {
		starts.push(at);
		at += line.length + 1;
	}
	let line = 0;
	while (line + 1 < lines.length && starts[line + 1]! <= pos) line++;
	return { lines, starts, line };
}

export function blockPlaceStart(text: string, pos: number): number {
	if (!(pos < text.length)) return text.length;
	const { lines, starts, line } = linesAt(text, Math.max(0, pos));
	const startAfter = (i: number): number => (i + 1 < lines.length ? starts[i + 1]! : text.length);
	const fm = frontmatterEnd([lines[0]!.replace(/^\uFEFF/, ""), ...lines.slice(1)]);
	if (fm !== -1 && line <= fm) return startAfter(fm);
	const inFence = fences(lines, fm + 1).find((f) => line > f.openLine && line <= f.closeLine);
	if (inFence) return startAfter(inFence.closeLine);
	return starts[line]!;
}

export function blockLineAfterEdit(text: string, pos: number): number {
	if (pos <= 0) return 0;
	if (pos >= text.length) return text.length;
	if (text.charCodeAt(pos - 1) === 10) return pos;
	const end = text.indexOf("\n", pos);
	return end === -1 ? text.length : end + 1;
}

const QUOTE = /^\s*(?:>\s*)+/;
const LIST_MARK = /^(?:[-*+]|\d+[.)])\s+/;
const RULE_LINE = /^([-*_])(?:\s*\1){2,}\s*$/;
const CALLOUT = /^\s*(?:(?:[-*+]|\d+[.)])\s+)*>\s*\[![^\]]+\][+-]?(?:\s|$)/;
const SETEXT = /^ {0,3}(?:=+|-{2,})\s*$/;
const PIPED = /^\|(?:[^|]+\|)+\s*$/;
const TABLE_RULE = /^\s*:?\s*-+\s*:?\s*$/;
const FENCE_MARK = /^(`{3,}|~{3,})[^`]*$/;
const DEFINITION = /^\[(?:[^\]\\]|\\.)*\]:/;

const IN_TEXT = /\\.|`+|\^\[|!?\[\[.*?\]\]|\[(?:\\.|[^\]\\])*(?:\](?:\((?:\\.|\([^()]*\)|[^()\\])*\))?|$)|\b(?:[a-z]+:\/\/|www\.)[^\s()<>]+|<!--|<[a-z][a-z0-9-]*(?:\s+[a-z_:.-]+)*(?:\s*=[^>]+)?\s*(?:>|$)|\$\$?/gi;
const IN_MATH = /\\[$&%#{}_,;!/]|%.*|\$\$?/g;
const HTML_ALONE = /^<(?:area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)\b|\/>$/i;

function dollarOpens(line: string, at: number): boolean {
	const close = /[^\\]\$(?:.|$)/.exec(line.slice(at));
	return /[^\s$]/.test(line.charAt(at)) && close !== null && /^\S\$(?:\D|$)/.test(close[0]);
}

function readLine(line: string, at: number, open: string, quoted: boolean): { open: string; closed: boolean } {
	let closed = false;
	const next = (marks: RegExp): string | undefined => {
		marks.lastIndex = at;
		const mark = marks.exec(line)?.[0];
		if (mark !== undefined) at = marks.lastIndex;
		return mark;
	};
	for (;;) {
		if (open === "") {
			const mark = next(IN_TEXT);
			if (mark === undefined) return { open, closed };
			if (mark.startsWith("`")) open = quoted && mark.length > 1 ? "" : mark;
			else if (mark === "$$" || (mark === "$" && dollarOpens(line, at))) open = mark;
			else if (mark === "<!--") open = "-->";
			else if (mark.startsWith("<") && !HTML_ALONE.test(mark)) open = `</${/\w[\w-]*/.exec(mark)![0].toLowerCase()}`;
			continue;
		}
		if (open.startsWith("$") || open.startsWith("`")) {
			const mark = next(open.startsWith("$") ? IN_MATH : /`+/g);
			if (mark === undefined) return { open: /^``?$/.test(open) ? "" : open, closed };
			if (mark !== open && !(open === "$" && mark === "$$")) continue;
			if (mark !== open) at--;
		} else {
			const end = line.toLowerCase().indexOf(open, at);
			if (end === -1) return { open, closed };
			at = end + open.length;
		}
		open = "";
		closed = true;
	}
}

function indentOf(line: string): number {
	return /^\s*/.exec(line)![0].replace(/\t/g, "    ").length;
}

function fenceClose(lines: readonly string[], i: number, mark: string, least: number, most: number): number {
	const closes = new RegExp(`^\\s*${mark}${mark[0]}* *$`);
	for (let j = i + 1; j < lines.length; j++) {
		if (closes.test(lines[j]!) && indentOf(lines[j]!) >= least && indentOf(lines[j]!) <= most) return j;
	}
	return -1;
}

function openRow(line: string): boolean {
	return !line.startsWith("|") && line.indexOf("|", 1) > 0;
}

function tableEnd(lines: readonly string[], i: number): number {
	const line = lines[i]!;
	const rule = lines[i + 1];
	if (rule === undefined || !line.includes("|") || !rule.includes("-")) return i;
	const piped = line.startsWith("|");
	const fits = (l: string): boolean => (piped ? PIPED.test(l) : openRow(l) && !l.endsWith("|"));
	if (!fits(line) || !fits(rule)) return i;
	if (!(piped ? rule.trim().slice(1, -1) : rule).split("|").every((cell) => TABLE_RULE.test(cell))) return i;
	let end = i + 1;
	while (end + 1 < lines.length && (piped ? lines[end + 1]!.startsWith("|") : openRow(lines[end + 1]!) && !isBlank(lines[end + 1]!))) end++;
	return end;
}

export interface BlockStructure {
	inner: number;
	after: number;
}

export function blockStructures(text: string): BlockStructure[] {
	const { lines, starts } = linesAt(text, 0);
	const fm = frontmatterEnd([lines[0]!.replace(/^\uFEFF/, ""), ...lines.slice(1)]);
	const out: BlockStructure[] = [];
	const add = (first: number, last: number): void => {
		if (first !== -1 && last > first) out.push({ inner: starts[first + 1]!, after: last + 1 < lines.length ? starts[last + 1]! : text.length });
	};
	let open = "";
	const never = new Set<string>();
	const closesBelow = (i: number): boolean => {
		if (never.has(open)) return false;
		for (let j = i + 1; j < lines.length; j++) if (readLine(lines[j]!, 0, open, false).closed) return true;
		never.add(open);
		return false;
	};
	let math = -1;
	let callout = -1;
	const endCallout = (last: number): void => {
		add(callout, last);
		callout = -1;
	};
	let quoted = false;
	const items: number[] = [];
	let definition = false;
	let mayBeCode = true;
	let underCode = false;
	for (let i = fm + 1; i < lines.length; i++) {
		const line = lines[i]!;
		if (isBlank(line)) {
			endCallout(i - 1);
			if (!open.startsWith("$")) {
				quoted = false;
				mayBeCode = true;
			}
			underCode = false;
			continue;
		}
		const inHtml = /^[<-]/.test(open);
		if (!quoted || inHtml) endCallout(i - 1);
		let from = 0;
		if (inHtml) mayBeCode = false;
		else if (!open.startsWith("$")) {
			const indent = indentOf(line);
			while (items.length > 0 && indent < items[items.length - 1]!) items.pop();
			const column = items.length > 0 ? items[items.length - 1]! : 0;
			definition = DEFINITION.test(line) || (definition && indent > 0 && indent % 4 === 0);
			if (mayBeCode && !definition && indent - column >= 4) {
				underCode = true;
				continue;
			}
			const shallow = indent <= column + 3;
			let words = line.trimStart();
			if (underCode && /^[$a-z]/i.test(words)) from = line.length - words.length + 1;
			underCode = false;
			const heading = shallow && /^#{1,6}(?: |$)/.test(words);
			const item = shallow && !RULE_LINE.test(words) ? LIST_MARK.exec(words) : null;
			if (item) {
				items.push(indent + item[0].length);
				words = words.slice(item[0].length);
				open = "";
			}
			const fence = shallow ? FENCE_MARK.exec(words) : null;
			if (heading || item || fence) {
				if (indent === 0) endCallout(i - 1);
				quoted = false;
			}
			if (fence) {
				open = "";
				endCallout(i);
				i = fenceClose(lines, i, fence[1]!, indent, item ? items.length * 4 : indent);
				if (i === -1) return out;
				mayBeCode = true;
				continue;
			}
			const above = i > fm + 1 ? lines[i - 1]! : "";
			mayBeCode = heading || (SETEXT.test(line) && !isBlank(above));
			const quote = shallow ? QUOTE.exec(line) : null;
			if (!quoted && shallow && CALLOUT.test(line)) {
				endCallout(i - 1);
				callout = i;
			}
			if (quote || callout === i) quoted = true;
			if (!quoted && (isBlank(above) || HEADING.test(above) || SETEXT.test(above))) {
				const end = tableEnd(lines, i);
				add(i, end);
				if (end > i) {
					i = end;
					continue;
				}
			}
			if (quote && FENCE_MARK.test(line.slice(quote[0].length))) {
				open = open === "```" ? "" : "```";
				continue;
			}
		}
		if (open === "" && !/[$`<]/.test(line)) continue;
		const was = open;
		const end = readLine(line, from, open, quoted);
		if (was !== "" && !end.closed) continue;
		open = end.open;
		if (open !== "" && !open.startsWith("`") && !closesBelow(i)) open = "";
		if (!open.startsWith("$")) {
			add(math, i);
			math = -1;
		} else if (math === -1 && callout === -1) math = i;
	}
	endCallout(lines.length - 1);
	return out;
}

export function placeOutside(structures: readonly BlockStructure[], pos: number): number {
	for (const s of structures) {
		if (pos < s.inner) break;
		if (pos < s.after) return s.after;
	}
	return pos;
}

export function blockInsertPoint(text: string, cursor: number): number {
	const { lines, starts, line: c } = linesAt(text, Math.max(0, Math.min(cursor, text.length)));
	const startAfter = (i: number): number => (i + 1 < lines.length ? starts[i + 1]! : text.length);
	const fm = frontmatterEnd([lines[0]!.replace(/^\uFEFF/, ""), ...lines.slice(1)]);
	if (fm !== -1 && c <= fm) return startAfter(fm);
	const fenced = fences(lines, fm + 1);
	const inFence = fenced.find((f) => c >= f.openLine && c <= f.closeLine);
	if (inFence) return startAfter(inFence.closeLine);
	const outside = (pos: number): number => placeOutside(blockStructures(text), pos);
	if (isBlank(lines[c]!)) return outside(starts[c]!);
	const single = (i: number): boolean => HEADING.test(lines[i]!) || isEmbedLine(lines[i]!);
	if (single(c)) return outside(startAfter(c));
	let end = c;
	while (end + 1 < lines.length && !isBlank(lines[end + 1]!) && !single(end + 1) && !fenced.some((f) => f.openLine === end + 1)) end++;
	return outside(startAfter(end));
}

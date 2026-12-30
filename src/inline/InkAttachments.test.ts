import { afterEach, describe, expect, it } from "vitest";
import { AttachFollow } from "./AttachFollow";
import { ChangeSet, Text } from "@codemirror/state";
import {
	alignShown,
	applyAttachStep,
	attachGroup,
	attachmentMembership,
	attachmentSelection,
	detachGroup,
	followOffset,
	hiddenInCell,
	insertSpaceMembers,
	invertAttachStep,
	liveAttachments,
	mapAttachments,
	mapTarget,
	readAttachment,
	refreshTarget,
	replaceMembers,
	resolveAttachments,
	resolveTarget,
	setLinkLookup,
	targetAt,
	targetsNote,
	type AttachmentData,
	type AttachmentRecord,
} from "./InkAttachments";
import { isSafePageId } from "../model/PageData";
import { clearInkClipboard, copyInk, inkClipboardMarker, markerIsCurrent, pasteInk } from "./InkClipboard";
import type { InkStroke } from "../ink/Stroke";
import { appendFileSync } from "node:fs";

declare module "node:fs" { export function appendFileSync(path: string, data: string): void; }
declare const process: { env: Record<string, string | undefined> };
const OUT = process.env.HW_TABLE_ATTACH_OUT ?? "";

const DOC = "Intro line here.\nThe word benzene sits in this line.\nLast line of the note.\n";
const at = (doc: string, word: string) => { const from = doc.indexOf(word); return { from, to: from + word.length }; };
const record = (doc = DOC, word = "benzene", id = "att-1", strokeIds = ["s1", "s2"]): AttachmentRecord => {
	const { from, to } = at(doc, word);
	return { v: 1, id, strokeIds, target: targetAt(doc, from, to, "range"), ref: { x: 0, y: 40 }, layout: { width: 672, font: 19 }, probe: { id: strokeIds[0]!, x: 101.25, y: 52.5 } };
};
const insert = (doc: string, pos: number, text: string) => ChangeSet.of([{ from: pos, insert: text }], doc.length);
const apply = (doc: string, cs: ChangeSet) => cs.apply(Text.of(doc.split("\n"))).toString();

describe("A1 attach", () => {
	it("records the group, moves no point, one history step; the follow offset at the recorded ref is zero", () => {
		const r = record();
		const { list, step } = attachGroup([], r);
		expect(list).toEqual([r]);
		expect(step).toEqual({ type: "attach", id: "att-1", before: null, after: r });
		expect(followOffset(list[0] as AttachmentRecord, { x: 0, y: 40 })).toEqual({ dx: 0, dy: 0 });
		expect(followOffset(r, { x: 0, y: 64 })).toEqual({ dx: 0, dy: 24 });
		expect(followOffset(r, null)).toBeNull();
	});
});

describe("A3 mixed selections (model half)", () => {
	const two: AttachmentData[] = [record(DOC, "benzene", "g1", ["a", "b"]), record(DOC, "Last", "g2", ["c"])];
	it("one group: Detach on; group plus free: Attach gives the union, Detach off; two groups: Attach on, Detach on", () => {
		expect(attachmentSelection(two, ["a"])).toMatchObject({ attach: true, detach: true, groupIds: ["g1"], expandedIds: ["a", "b"] });
		expect(attachmentSelection(two, ["a", "free"])).toMatchObject({ attach: true, detach: false, groupIds: ["g1"] });
		expect(attachmentSelection(two, ["a", "c"])).toMatchObject({ attach: true, detach: true, groupIds: ["g1", "g2"] });
		expect(attachmentSelection(two, ["a", "c", "free"]), "loose ink in the lasso").toMatchObject({ attach: true, detach: true, groupIds: ["g1", "g2"] });
		expect(attachmentSelection(two, ["free"])).toMatchObject({ attach: true, detach: false, groupIds: [] });
	});
	it("Detach removes only the chosen group's record, whatever is selected", () => {
		const { list, step } = detachGroup(two, "g1");
		expect(list).toEqual([two[1]]);
		expect(step?.before).toEqual(two[0]);
	});
	it("a stroke belongs to one group: an attach reaching another group's stroke is refused, no step", () => {
		const { list, step } = attachGroup(two, { ...record(DOC, "Last", "g2"), strokeIds: ["c", "b"] });
		expect(step).toBeNull();
		expect(list).toEqual(two);
		expect(attachmentMembership(list).get("b")).toBe("g1");
	});
	it("the union of a group and free ink, under the group's id, still attaches", () => {
		const { list, step } = attachGroup(two, record(DOC, "benzene", "g1", ["a", "b", "free"]));
		expect(step?.before).toEqual(two[0]);
		expect((list.find((g) => g.id === "g1") as AttachmentRecord).strokeIds).toEqual(["a", "b", "free"]);
	});
	it("an attach that reaches another group's strokes, then undo: every group is as it was, including one the attach would empty", () => {
		const one: AttachmentData[] = [record(DOC, "benzene", "g1", ["a"]), record(DOC, "Last", "g2", ["c"])];
		for (const [before, taken] of [[two, "b"], [one, "a"]] as const) {
			const { list, step } = attachGroup(before, record(DOC, "Last", "g2", ["c", taken]));
			expect(step, `no step for attaching ${taken} to g2`).toBeNull();
			const undone = step ? applyAttachStep(list, invertAttachStep(step)) : list;
			expect(undone, `undo after attaching ${taken} to g2`).toEqual(before);
		}
	});
});

describe("A5 edits inside the target", () => {
	const r = record();
	it("insertion at from and at to stays outside; inside grows the range", () => {
		const { from, to } = r.target;
		expect(mapTarget(r.target, insert(DOC, from, "XX"))).toMatchObject({ from: from + 2, to: to + 2 });
		expect(mapTarget(r.target, insert(DOC, to, "XX"))).toMatchObject({ from, to });
		expect(mapTarget(r.target, insert(DOC, from + 3, "XX"))).toMatchObject({ from, to: to + 2 });
	});
	it("text typed above maps the target down; paragraph split keeps the range; a merge maps", () => {
		expect(mapTarget(r.target, insert(DOC, 0, "New line\n"))).toMatchObject({ from: r.target.from + 9, to: r.target.to + 9 });
		const p = { ...r.target, kind: "paragraph" as const, from: DOC.indexOf("The"), to: DOC.indexOf("\nLast") };
		const split = mapTarget(p, insert(DOC, DOC.indexOf(" sits"), "\n"));
		expect(split).toMatchObject({ from: p.from, to: p.to + 1 });
		const merge = mapTarget(p, ChangeSet.of([{ from: p.from - 1, to: p.from }], DOC.length));
		expect(merge).toMatchObject({ from: p.from - 1, to: p.to - 1 });
	});
	it("an edit elsewhere returns the record list unchanged by identity", () => {
		const list = [r];
		expect(mapAttachments(list, insert(DOC, DOC.length, "tail"))).toBe(list);
	});
});

describe("A7 deletion and restoration (model half)", () => {
	const r = record();
	it("deleting the target collapses it: needs reattachment, ref untouched; undo resolves without a move", () => {
		const del = ChangeSet.of([{ from: r.target.from, to: r.target.to }], DOC.length);
		const after = apply(DOC, del);
		const mapped = mapAttachments([r], del);
		const gone = resolveAttachments(mapped, after);
		expect(gone.status.get("att-1")).toBe("needs-reattachment");
		expect((gone.list[0] as AttachmentRecord).ref).toEqual(r.ref);
		const undo = del.invert(Text.of(DOC.split("\n")));
		const back = resolveAttachments(mapAttachments(gone.list, undo), apply(after, undo));
		expect(back.status.get("att-1")).toBe("resolved");
		expect((back.list[0] as AttachmentRecord).target).toMatchObject({ from: r.target.from, to: r.target.to });
		expect((back.list[0] as AttachmentRecord).ref).toEqual(r.ref);
	});
	it("delete and retype the same text with the same context twice elsewhere: still needs reattachment", () => {
		const rule = `\n${"-".repeat(40)}\n`, line = "The word benzene sits in this line.";
		const doc = `${rule}${line}${rule}`, own = record(doc);
		const del = ChangeSet.of([{ from: own.target.from, to: own.target.to }], doc.length);
		const after = apply(doc, del) + `${line}${rule}${line}${rule}`;
		expect(resolveAttachments(mapAttachments([own], del), after).status.get("att-1")).toBe("needs-reattachment");
	});
});

describe("A8 undo and redo", () => {
	it("attach, change attachment and detach are one step each and invert exactly", () => {
		const r = record(), changed = { ...r, strokeIds: ["s1"] };
		const a = attachGroup([], r), c = attachGroup(a.list, changed), d = detachGroup(c.list, r.id);
		expect([a.step!.before, c.step!.before, d.step!.before]).toEqual([null, r, changed]);
		expect(applyAttachStep(d.list, invertAttachStep(d.step!))).toEqual(c.list);
		expect(applyAttachStep(c.list, invertAttachStep(c.step!))).toEqual(a.list);
		expect(applyAttachStep(a.list, invertAttachStep(a.step!))).toEqual([]);
		expect(applyAttachStep([], a.step!)).toEqual(a.list);
	});
	it("undo of a text edit maps the target back; no step carries a move", () => {
		const r = record(), cs = insert(DOC, 0, "Three\nnew\nlines\n");
		const down = mapAttachments([r], cs);
		const back = mapAttachments(down, cs.invert(Text.of(DOC.split("\n"))));
		expect((back[0] as AttachmentRecord).target).toEqual(r.target);
		expect((back[0] as AttachmentRecord).ref).toEqual(r.ref);
	});
});

describe("A9 reopen (model half)", () => {
	it("targets at their offsets: resolved, list returned as is (no write)", () => {
		const list = [record()];
		const out = resolveAttachments(list, DOC);
		expect(out.list).toBe(list);
		expect(out.status.get("att-1")).toBe("resolved");
	});
	it("text shifted by an external edit: resolved by text and context, offsets rewritten, ref untouched", () => {
		const r = record(), doc = "Added by another device.\n" + DOC;
		const out = resolveAttachments([r], doc);
		expect((out.list[0] as AttachmentRecord).target.from).toBe(doc.indexOf("benzene"));
		expect((out.list[0] as AttachmentRecord).ref).toEqual(r.ref);
	});
	it("text gone: needs reattachment, never another state", () => {
		expect(resolveAttachments([record()], DOC.replace("benzene", "toluene")).status.get("att-1")).toBe("needs-reattachment");
	});
});

describe("A10 sync", () => {
	it("adopting a sidecar whose ink and refs moved together computes no move", () => {
		const r = record(), moved = { ...r, ref: { x: 0, y: 88 } };
		const out = resolveAttachments([moved], DOC);
		expect((out.list[0] as AttachmentRecord).ref).toEqual({ x: 0, y: 88 });
		expect(followOffset(out.list[0] as AttachmentRecord, { x: 0, y: 88 })).toEqual({ dx: 0, dy: 0 });
	});
	it("text arrives without its sidecar: resolve only, the record's ref and probe stay", () => {
		const r = record(), doc = "Synced text above.\n" + DOC;
		const out = resolveAttachments([r], doc).list[0] as AttachmentRecord;
		expect(out.ref).toEqual(r.ref);
		expect(out.probe).toEqual(r.probe);
	});
});

describe("A11 duplicate paragraphs", () => {
	const para = "Same paragraph text.";
	const rule = `\n${"-".repeat(40)}\n`;
	const doc = `${rule}${para}${rule}${para}${rule}`;
	const secondFrom = 2 * rule.length + para.length;
	const second = (): AttachmentRecord => ({ ...record(doc, para), target: targetAt(doc, secondFrom, secondFrom + para.length, "paragraph") });
	it("attached to the second of two identical paragraphs: resolved at the stored offset", () => {
		expect(resolveTarget(second().target, doc)).toEqual(second().target);
	});
	it("second moved above the first by a local cut and paste: needs reattachment", () => {
		const r = second();
		const cut = ChangeSet.of([{ from: r.target.from, to: r.target.to + rule.length }], doc.length);
		const cutDoc = apply(doc, cut);
		const paste = ChangeSet.of([{ from: rule.length, insert: para + rule }], cutDoc.length);
		const list = mapAttachments(mapAttachments([r], cut), paste);
		expect(resolveAttachments(list, apply(cutDoc, paste)).status.get(r.id)).toBe("needs-reattachment");
	});
});

describe("A13 detach", () => {
	it("record removed, one step, undo restores it", () => {
		const r = record();
		const { list, step } = detachGroup([r], r.id);
		expect(list).toEqual([]);
		expect(step).toEqual({ type: "attach", id: r.id, before: r, after: null });
		expect(applyAttachStep(list, invertAttachStep(step!))).toEqual([r]);
		expect(detachGroup(list, r.id).step).toBeNull();
	});
});

describe("A14 older and newer records", () => {
	it("a v 2 record is kept opaque, needs reattachment and is untouched by mapping", () => {
		const raw = { v: 2, id: "att-9", strokeIds: ["s1"], shape: { anything: [1, 2] } };
		const a = readAttachment(raw, isSafePageId)!;
		expect(a).toEqual({ opaque: true, id: "att-9", raw });
		expect(resolveAttachments([a], DOC).status.get("att-9")).toBe("needs-reattachment");
		const list = [a];
		expect(mapAttachments(list, insert(DOC, 0, "x"))).toBe(list);
	});
	it("a v 1 record with a bad field or an unsafe id is dropped (null)", () => {
		expect(readAttachment({ ...record(), ref: { x: "0", y: 1 } } as unknown as Record<string, unknown>, isSafePageId)).toBeNull();
		expect(readAttachment({ ...record(), id: "__proto__" } as unknown as Record<string, unknown>, isSafePageId)).toBeNull();
	});
});

describe("A15 erase", () => {
	it("partial erase: pieces stay in the group; full erase: one fewer; empty group survives until load", () => {
		const r = record(DOC, "benzene", "g", ["s1", "s2"]);
		const partial = replaceMembers([r], new Map([["s1", ["s1a", "s1b"]]]));
		expect((partial[0] as AttachmentRecord).strokeIds).toEqual(["s1a", "s1b", "s2"]);
		const full = replaceMembers(partial, new Map([["s2", []]]));
		expect((full[0] as AttachmentRecord).strokeIds).toEqual(["s1a", "s1b"]);
		const empty = replaceMembers(full, new Map([["s1a", []], ["s1b", []]]));
		expect(empty).toHaveLength(1);
		expect(liveAttachments(empty, new Set(["free"]))).toEqual([]);
		expect(liveAttachments(full, new Set(["s1a", "free"]))).toEqual([{ ...full[0], strokeIds: ["s1a"] }]);
	});
});

describe("Insert Space membership rule", () => {
	it("a group moves whole by its target's first line, never in part", () => {
		const g = record(DOC, "benzene", "g", ["above", "below"]);
		expect(insertSpaceMembers([g], 30, new Map([["g", 40]])).move).toEqual(new Set(["above", "below"]));
		expect(insertSpaceMembers([g], 50, new Map([["g", 40]])).hold).toEqual(new Set(["above", "below"]));
	});
});

describe("refresh at save", () => {
	it("a resolved target's text and context follow the document", () => {
		const r = record(), doc = DOC.replace("sits", "rests");
		expect(refreshTarget(r.target, doc).after.startsWith(" rests in this line. Last")).toBe(true);
		expect(refreshTarget(r.target, DOC)).toBe(r.target);
	});
});

describe("A12 copy and paste", () => {
	const stroke = (id: string): InkStroke => ({ id, tool: "pen", color: "#000000", width: 2, points: [{ x: 10, y: 20, pressure: 0.5, t: 0 }, { x: 20, y: 30, pressure: 0.5, t: 8 }], bbox: { x: 9, y: 19, width: 12, height: 12 }, createdAt: 0 });
	it("pasted ink, in the same note and in another, joins no group; the marker carries no attachment", () => {
		clearInkClipboard();
		const g = record(DOC, "benzene", "g", ["s1", "s2"]);
		copyInk([stroke("s1"), stroke("s2")], "a.md");
		const marker = inkClipboardMarker();
		const pasted = [...pasteInk("a.md"), ...pasteInk("b.md")];
		const members = attachmentMembership([g]);
		expect(pasted).toHaveLength(4);
		expect(pasted.every((s) => !members.has(s.id))).toBe(true);
		expect(marker !== null && markerIsCurrent(marker)).toBe(true);
		expect(marker).toMatch(/^handwriting-ink\/v1 \S+ \(2 strokes\)$/);
		clearInkClipboard();
	});
});

describe("a table cell's source matched to the text the cell draws", () => {
	const log = (line: string) => {
		console.log(line);
		if (OUT) appendFileSync(OUT, line + "\n");
	};
	const TAIL = " and the rest of the cell is plain text";
	const CASES: [string, string, number][] = [
		["beta<br>{bob}", "betabob", 4],
		["x<br>{rb}", "xrb", 1],
		['[a](u "t") {t}', "a t", 2],
		["{bob}<br>x", "bobx", 0],
		["a<br>{b}<br>c", "abc", 1],
		["1<br>{r}<br>2", "1r2", 1],
		["x<br>{br}<br>y", "xbry", 1],
		["to oa<br>b<br>{rlu}", "to oabrlu", 6],
		["<b>{bold}</b> b", "bold b", 0],
		["[[bob\\|al]] {b}", "al b", 3],
		['[x](b "b") {b}', "x b", 2],
		["beta<br>{gamma}", "betagamma", 4],
		["**b** {bold}", "b bold", 2],
		["[[alpha\\|al]] {x}", "al x", 3],
		["plain {words}", "plain words", 6],
		["<https://a> {b}", "https://a b", 10],
		["x<br><https://a> {b}", "xhttps://a b", 11],
		["a &lt; {b}", "a < b", 4],
		["a&nbsp;{b}", "a\u00a0b", 2],
		["[[n#h]] {b}", "n > h b", 6],
		["<https://a> {b}" + TAIL, "https://a b" + TAIL, 10],
		["x<br><https://a> {b}" + TAIL, "xhttps://a b" + TAIL, 11],
		["a &lt; {b}" + TAIL, "a < b" + TAIL, 4],
		["a&nbsp;{b}" + TAIL, "a\u00a0b" + TAIL, 2],
		["[[n#h]] {b}" + TAIL, "n > h b" + TAIL, 6],
		["&amp;<br>{amp}", "&amp", 1],
		["%%b%%<br>{b}", "b", 0],
		["%%s%%<br>{s}<br>x", "sx", 0],
	];
	for (const [marked, shown, first] of CASES) {
		const at = marked.indexOf("{"), word = marked.slice(at + 1, marked.indexOf("}")), src = marked.replace(/[{}]/g, "");
		it(`${JSON.stringify(src)} drawn ${JSON.stringify(shown)}: ${word} reads its own drawn letters`, () => {
			const map = alignShown(src, shown);
			expect(Array.from({ length: word.length }, (_, k) => map[at + k]!)).toEqual(Array.from({ length: word.length }, (_, k) => first + k));
		});
	}

	const rng = (seed: number) => {
		let a = seed >>> 0;
		return () => {
			a = (a + 0x6d2b79f5) >>> 0;
			let t = a;
			t = Math.imul(t ^ (t >>> 15), t | 1);
			t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
			return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
		};
	};
	const fuzzCell = (r: () => number) => {
		const ALPHA = "abrtoul";
		const word = () => Array.from({ length: 1 + Math.floor(r() * 4) }, () => ALPHA[Math.floor(r() * ALPHA.length)]!).join("");
		let src = "", shown = "";
		const truth: number[] = [], words: { from: number; to: number }[] = [];
		const hidden = (s: string) => { for (const _ of s) truth.push(-1); src += s; };
		const drawn = (s: string) => { for (const ch of s) { truth.push(shown.length); src += ch; shown += ch; } };
		const n = 1 + Math.floor(r() * 5);
		for (let k = 0; k < n; k++) {
			if (k > 0) {
				const sep = r();
				if (sep < 0.5) drawn(" ");
				else if (sep < 0.8) hidden("<br>");
				else { drawn(" "); hidden("<br>"); }
			}
			const kind = r();
			if (kind < 0.45) { const from = src.length; drawn(word()); words.push({ from, to: src.length }); }
			else if (kind < 0.6) { hidden("**"); drawn(word()); hidden("**"); }
			else if (kind < 0.75) { hidden("["); drawn(word()); hidden(`](${word()})`); }
			else if (kind < 0.88) { hidden("["); drawn(word()); hidden(`](${word()} "${word()}")`); }
			else { drawn(word()); truth.push(shown.length, shown.length); src += "\\|"; shown += "|"; drawn(word()); }
		}
		return { src, shown, truth, words };
	};

	it("20000 seeded cells with markup: every plain word reads its own first and last drawn letter, every letter matched", () => {
		const r = rng(20261117);
		let cells = 0, words = 0, wrong = 0;
		const ex: string[] = [];
		for (let c = 0; c < 20000; c++) {
			const cell = fuzzCell(r);
			if (cell.src === cell.shown) continue;
			cells++;
			const map = alignShown(cell.src, cell.shown);
			for (const w of cell.words) {
				words++;
				let bad = map[w.from] !== cell.truth[w.from] || map[w.to - 1] !== cell.truth[w.to - 1];
				for (let i = w.from; i < w.to; i++) if (map[i]! < 0) bad = true;
				if (bad) { wrong++; if (ex.length < 5) ex.push(`${JSON.stringify(cell.src)} word ${JSON.stringify(cell.src.slice(w.from, w.to))}@${w.from}`); }
			}
		}
		log(`ALIGN fuzz: ${cells} cells, ${words} plain words, ${wrong} wrong ${ex.join(" | ")}`);
		expect(wrong).toBe(0);
	});

	const fuzzCell2 = (r: () => number) => {
		const ALPHA = "abrtoulmpshin";
		const word = () => Array.from({ length: 1 + Math.floor(r() * 4) }, () => ALPHA[Math.floor(r() * ALPHA.length)]!).join("");
		const pick = <T,>(l: readonly T[]) => l[Math.floor(r() * l.length)]!;
		let src = "", shown = "";
		const truth: number[] = [], words: { from: number; to: number }[] = [];
		const hidden = (s: string) => { for (const _ of s) truth.push(-1); src += s; };
		const drawn = (s: string) => { for (const ch of s) { truth.push(shown.length); src += ch; shown += ch; } };
		const n = 1 + Math.floor(r() * 5);
		for (let k = 0; k < n; k++) {
			if (k > 0) {
				const sep = r();
				if (sep < 0.5) drawn(" ");
				else if (sep < 0.8) hidden("<br>");
				else { drawn(" "); hidden("<br>"); }
			}
			const kind = pick(["word", "word", "word", "bold", "ital", "hl", "strike", "code", "html", "link", "title", "wiki", "alias", "head", "ent", "comment", "auto", "pipe"] as const);
			if (kind === "word") { const from = src.length; drawn(word()); words.push({ from, to: src.length }); }
			else if (kind === "bold" || kind === "ital" || kind === "hl" || kind === "strike" || kind === "code") {
				const m = { bold: "**", ital: "*", hl: "==", strike: "~~", code: "`" }[kind];
				hidden(m); drawn(word()); hidden(m);
			}
			else if (kind === "html") { const tag = pick(["b", "i", "span", "u"]); hidden(`<${tag}>`); drawn(word()); hidden(`</${tag}>`); }
			else if (kind === "link") { hidden("["); drawn(word()); hidden(`](${word()})`); }
			else if (kind === "title") { hidden("["); drawn(word()); hidden(`](${word()} "${word()}")`); }
			else if (kind === "wiki") { hidden("[["); drawn(word()); hidden("]]"); }
			else if (kind === "alias") { hidden(`[[${word()}\\|`); drawn(word()); hidden("]]"); }
			else if (kind === "head") { hidden("[["); drawn(word()); hidden("#"); shown += " > "; drawn(word()); hidden("]]"); }
			else if (kind === "ent") { const [name, ch] = pick([["amp", "&"], ["lt", "<"], ["nbsp", "\u00a0"], ["#38", "&"], ["#x3C", "<"]] as const); truth.push(shown.length); src += "&"; shown += ch; hidden(`${name};`); }
			else if (kind === "comment") hidden(`%%${word()}%%`);
			else if (kind === "auto") { hidden("<"); drawn(`https://${word()}`); hidden(">"); }
			else { drawn(word()); truth.push(shown.length, shown.length); src += "\\|"; shown += "|"; drawn(word()); }
		}
		return { src, shown, truth, words };
	};

	it("20000 seeded cells of more markup: every plain word reads its own first and last drawn letter, every letter matched", () => {
		const r = rng(2026111703);
		let cells = 0, words = 0, wrong = 0;
		const ex: string[] = [];
		for (let c = 0; c < 20000; c++) {
			const cell = fuzzCell2(r);
			if (cell.src === cell.shown) continue;
			cells++;
			const map = alignShown(cell.src, cell.shown);
			for (const w of cell.words) {
				words++;
				let bad = map[w.from] !== cell.truth[w.from] || map[w.to - 1] !== cell.truth[w.to - 1];
				for (let i = w.from; i < w.to; i++) if (map[i]! < 0) bad = true;
				if (bad) { wrong++; if (ex.length < 5) ex.push(`${JSON.stringify(cell.src)} word ${JSON.stringify(cell.src.slice(w.from, w.to))}@${w.from}: ${JSON.stringify(Array.from(map.slice(w.from, w.to)))}`); }
			}
		}
		log(`ALIGN fuzz 2: ${cells} cells, ${words} plain words, ${wrong} wrong ${ex.join(" | ")}`);
		expect(wrong).toBe(0);
	});

	it("the same source and drawn text twice: the one map, not aligned again", () => {
		const a = alignShown("beta<br>bob", "betabob"), b = alignShown("beta<br>bob", "betabob");
		expect(b).toBe(a);
		expect(alignShown("beta<br>bob", "betab")).not.toBe(a);
	});

	it("an escaped pipe: both its characters read the one pipe drawn, the letters after it their own", () => {
		expect(Array.from(alignShown("al\\|pha", "al|pha"))).toEqual([0, 1, 2, 2, 3, 4, 5]);
	});

	it("an escaped pipe in a cell with bold: both its characters read the one pipe drawn, its word's letters their own", () => {
		expect(Array.from(alignShown("**x** a\\|b", "x a|b").slice(6, 10))).toEqual([2, 3, 3, 4]);
	});

	const longCell = (k: number, p: string) => {
		let src = "", shown = "";
		const places: [number, number][] = [];
		for (let i = 0; i < k; i++) {
			if (i) { src += " "; shown += " "; }
			places.push([src.length, shown.length]);
			src += `${p}${i}<br>**`;
			shown += `${p}${i}`;
			places.push([src.length, shown.length]);
			src += `b${i}**`;
			shown += `b${i}`;
		}
		return { src, shown, places };
	};
	for (const [k, label] of [[60, "879 x 399"], [600, "9979 x 5179"]] as const) {
		it(`a long cell with markup through it (${label} characters): every word read right, within 50 ms`, () => {
			const warm = longCell(k, "v"), cell = longCell(k, "w");
			alignShown(warm.src, warm.shown);
			const t = performance.now(), map = alignShown(cell.src, cell.shown), ms = performance.now() - t;
			log(`ALIGN long cell: ${cell.src.length} x ${cell.shown.length} in ${ms.toFixed(2)} ms`);
			expect(`${cell.src.length} x ${cell.shown.length}`, "premise").toBe(label);
			expect(cell.places.filter(([s, d]) => map[s] !== d), "words read off their drawn letter").toEqual([]);
			expect(ms).toBeLessThan(50);
		});
	}
});

describe("a table cell's entities: the characters its drawing hides", () => {
	const PINS: [string, string][] = [
		["&amp;", "01111"],
		["&#38;x", "011110"],
		["\\&amp;", "100000"],
		["\\\\&amp;", "1000000"],
		["&amp;&lt;", "011110111"],
		["a\\&amp;&lt;", "01000000111"],
	];
	for (const [src, hidden] of PINS) {
		it(`${JSON.stringify(src)} hides ${hidden}`, () => {
			expect(Array.from(hiddenInCell(src)).join("")).toBe(hidden);
		});
	}
});

describe("mapping cost", () => {
	it("50 groups mapped through one change within 5 ms of no groups", () => {
		const doc = DOC.repeat(2000);
		const groups: AttachmentData[] = Array.from({ length: 50 }, (_, i) => record(doc, "benzene", `g${i}`, [`s${i}`]));
		const cs = insert(doc, 0, "typed above\n");
		const median = (list: AttachmentData[]): number => {
			const times: number[] = [];
			for (let i = 0; i < 101; i++) { const t = performance.now(); mapAttachments(list, cs); times.push(performance.now() - t); }
			return times.sort((a, b) => a - b)[50]!;
		};
		median(groups); median([]);
		const control = median([]), arm = median(groups);
		expect(arm - control).toBeLessThan(5);
	});
});

describe("a link renamed while the note was closed (resolveTarget's second pass)", () => {
	const lineTarget = (doc: string, line: string) => { const from = doc.indexOf(line); return targetAt(doc, from, from + line.length, "paragraph"); };
	const movedTo = (t: AttachmentRecord["target"], next: string, line: string) => { const from = next.indexOf(line); return { ...t, from, to: from + line.length }; };

	const mark = "See [[Alpha]]", beta = "See [[Beta]]";
	const home = "Home projects for the living room (ready)\nSee [[Beta]]\n";
	const work = "Work orders for the new factory (open)";
	const suffix = "[please contact the purchasing department]\n\n";
	const survivor = beta + "\n[home]\n";
	const gap = "a   long sequence of words\n";
	for (const [name, doc, next, expected] of [
		["head punctuation", home + "\n" + work + "\n" + mark + "\n", home, null],
		["head plain", home + "\n" + work.slice(0, -1) + "\n" + mark + "\n", home, null],
		["tail bracket", mark + "\n" + suffix + survivor, survivor, null],
		["tail plain", mark + "\n" + suffix.slice(1) + survivor, survivor, null],
		["ordinary close", "work]\n" + mark, "home]\n" + beta, null],
		["unmatched open", mark + " [work", beta + " [home", null],
		["unrelated link", "[[Alpha]]" + gap + mark, "[[Other]]" + gap + beta, null],
		["intervening words", "[[Alpha]]" + gap + mark, "[[Beta]] extra)" + gap + beta, null],
		["true rename", "Work\n" + mark + "\nDone\n", "Work\nSee [[Renamed]]\nDone\n", "See [[Renamed]]"],
		["exact", "Work\n" + mark + "\nDone\n", "Work\n" + mark + "\nDone\n", mark],
		["literal punctuation", "work]\n" + mark + " [open", "work]\n" + beta + " [open", beta],
		["equal context limit", ".".repeat(40) + mark + ".".repeat(40) + beta + ".".repeat(40), ".".repeat(40) + beta + ".".repeat(40), beta],
	] as const) {
		it("reopen edge: " + name, () => {
			const target = lineTarget(doc, mark);
			const a = { ...record(doc, mark), target, shown: { dx: 7, dy: -11 } };
			const saved = structuredClone(a);
			const place = resolveTarget(target, next);
			const { list, status } = resolveAttachments([a], next);
			expect(a).toEqual(saved);
			if (expected !== null) {
				const moved = movedTo(target, next, expected);
				expect(place).toEqual(moved);
				expect(list).toEqual([{ ...saved, target: moved }]);
				expect(status.get(a.id)).toBe("resolved");
				if (name === "exact") expect(place).toBe(target);
				return;
			}
			expect.soft(place).toBeNull();
			expect.soft(status.get(a.id)).toBe("needs-reattachment");
			expect.soft(list).toEqual([saved]);
			const follow = new AttachFollow();
			follow.setList(list, status);
			const reads: number[] = [];
			follow.measure({ inView: () => true, blockTop: () => 0, refAt: (pos) => {
				reads.push(pos);
				return { x: 0, y: 200 };
			} });
			expect.soft(reads).toEqual([]);
			for (const id of a.strokeIds) expect.soft(follow.offsetOf(id)).toEqual(saved.shown);
			expect(a).toEqual(saved);
		});
	}

	const checkHeld = (target: AttachmentRecord["target"], next: string) => {
		const strokes: InkStroke[] = ["s1", "s2"].map((id, i) => ({
			id, tool: "pen", color: "#000000", width: 2, createdAt: 0,
			points: [{ x: 10 + i, y: 20, pressure: 0.5, t: 0 }], bbox: { x: 9 + i, y: 19, width: 2, height: 2 },
		}));
		const ink = JSON.stringify(strokes);
		const results = [];
		for (const shown of [{ dx: 7, dy: -11 }, undefined]) {
			const raw = { ...record(), target, probe: { id: "s1", x: 10, y: 20 }, ...(shown ? { shown } : {}) };
			const decoded = readAttachment(JSON.parse(JSON.stringify(raw)) as Record<string, unknown>, isSafePageId);
			if (!decoded || "opaque" in decoded) throw new Error("Expected a readable group");
			expect(decoded).toEqual(raw);
			const bytes = JSON.stringify(decoded);
			results.push({ encoded: JSON.stringify(raw), bytes, decoded, ink, next });
			const list = [decoded];
			const resolved = resolveAttachments(list, next);
			expect.soft(resolveTarget(decoded.target, next)).toBeNull();
			expect.soft(resolved.status.get(decoded.id)).toBe("needs-reattachment");
			expect.soft(resolved.list).toBe(list);
			expect.soft(resolved.list[0]).toBe(decoded);
			for (const live of [false, true]) {
				const follow = new AttachFollow();
				if (live) {
					follow.setList(list);
					follow.measure({ inView: () => true, blockTop: () => 0, refAt: () => ({ x: 9, y: 45 }) });
					expect(follow.offsetOf("s1")).toEqual({ dx: 9, dy: 5 });
					follow.setList(list, new Map([[decoded.id, "needs-reattachment"]]));
				}
				follow.setList(resolved.list, resolved.status);
				const reads: number[] = [];
				follow.measure({
					inView: () => true,
					blockTop: (pos) => { reads.push(pos); return 0; },
					refAt: (pos) => { reads.push(pos); return { x: 0, y: 200 }; },
				});
				expect.soft(reads).toEqual([]);
				const offset = live ? { dx: 9, dy: 5 } : shown ?? { dx: 0, dy: 0 };
				for (const stroke of strokes) {
					expect.soft(follow.offsetOf(stroke.id)).toEqual(offset);
					const point = stroke.points[0]!;
					expect.soft(follow.shown(stroke)?.points[0]).toMatchObject({ x: point.x + offset.dx, y: point.y + offset.dy });
				}
			}
			expect(JSON.stringify(decoded)).toBe(bytes);
			expect(JSON.stringify(strokes)).toBe(ink);
		}
		return results;
	};

	for (const [oldLink, newLink] of [["[[Alpha]]", "[[Longer name]]"], ["[Alpha](Alpha.md)", "[Longer name](Longer%20name.md)"]] as const) {
		for (const left of [true, false]) {
			it("reopen edge: clipped " + oldLink + (left ? " left" : " right"), () => {
				const line = "See " + oldLink;
				const doc = left ? oldLink + gap + line : line + gap + oldLink;
				const t = lineTarget(doc, line);
				expect(left ? t.before : t.after).toBe(left ? oldLink.slice(-5) + "a long sequence of words " : "a long sequence of words " + oldLink.slice(0, 5));
				const next = doc.replaceAll(oldLink, newLink);
				checkHeld(t, next);
			});
		}
		const line = "See " + oldLink;
		const wiki = oldLink.startsWith("[[");
		const literal = oldLink.slice(0, 5);
		it("right proof: literal cut " + oldLink, () => {
			const replacement = wiki ? "[[Alpha 2]]" : "[Alpha 2](Alpha%202.md)";
			const doc = line + gap + oldLink, next = doc.replaceAll(oldLink, replacement);
			expect(gap.length + literal.length).toBe(32);
			expect(oldLink.length).toBeGreaterThan(literal.length);
			expect(replacement.slice(0, 5)).toBe(literal);
			const t = lineTarget(doc, line);
			expect(t.after).toBe("a long sequence of words " + literal);
			const moved = movedTo(t, next, "See " + replacement);
			expect(resolveTarget(t, next)).toEqual(moved);
			const a = { ...record(doc, line), target: t };
			const resolved = resolveAttachments([a], next);
			expect(resolved.status.get(a.id)).toBe("resolved");
			expect(resolved.list).toEqual([{ ...a, target: moved }]);
			checkFound(t, next, "See " + replacement);
		});

		for (const kind of ["paragraph", "range"] as const) {
			for (const paste of [false, true]) {
				it("right proof: " + oldLink + " " + kind + (paste ? " paste" : " creation"), () => {
					const space = paste ? gap : "\na  long sequence of words\n";
					const next = "See " + newLink + space + newLink;
					const endings = [space + literal, space + oldLink];
					if (paste) endings.unshift("a long sequence of words\n" + literal);
					const full = wiki ? 36 : 44;
					expect(endings.map((s) => s.length)).toEqual(paste ? [30, 32, full] : [32, full]);
					const histories = endings.map((ending) => {
						const doc = line + ending;
						const direct = targetAt(doc, 0, line.length, kind);
						const target = paste
							? refreshTarget(mapTarget(targetAt(line, 0, line.length, kind), insert(line, line.length, ending)), doc)
							: direct;
						expect(target).toEqual(direct);
						expect(target.after).toBe((paste ? "" : " ") + "a long sequence of words " + literal);
						return checkHeld(target, next);
					});
					for (const history of histories) expect(history).toEqual(histories[0]);
				});
			}
		}
	}

	const checkEnd = "\nA recurring checklist with identical steps.\n";
	const md = "See [Note](Alpha.md)", mdNext = "See [Note](Beta.md)";
	const mdHome = "[Note](Beta.md)\n" + mdNext + checkEnd;
	const wikiHome = "[[Beta]]\n" + beta + checkEnd;
	const dots = "\n" + ".".repeat(34) + "\n";
	const workHome = "[Home](Home.md)\nSee [Home](Home.md)" + dots;
	const pad = ".".repeat(27) + "\n";
	for (const [name, prefix, line, end, next, from, deleted, expected] of [
		["Work deleted", "(Work.md)\n", "See [Work](Work.md)", dots, workHome, 10, true, null],
		["Markdown prose", "(Alpha.md)\n", md, checkEnd + "\n", mdHome, 11, true, null],
		["wiki prose", "ha]]\n", mark, checkEnd + "\n", wikiHome, 5, true, null],
		["exact boundary", "ha]]" + pad, mark, checkEnd + "\n", "[[Beta]]" + pad + beta + checkEnd, 32, true, null],
		["collapsed boundary", "ha]]" + " ".repeat(27) + "\n", mark, checkEnd + "\n", wikiHome, 32, true, null],
		["literal rename", "(Alpha.md)\n", md, checkEnd, "(Alpha.md)\n" + mdNext + checkEnd, 11, false, mdNext],
		["Markdown cut", "[Note](Alpha.md)" + " ".repeat(21) + "\n", md, checkEnd, mdHome, 38, false, null],
		["collapsed wiki cut", "[[Alpha]]" + " ".repeat(27) + "\n", mark, checkEnd, wikiHome, 37, false, null],
	] as const) {
		it("saved prefix: " + name, () => {
			const doc = prefix + line + end + (deleted ? next : "");
			const target = lineTarget(doc, line);
			expect(target.from).toBe(from);
			if (name.startsWith("collapsed")) expect(target.before).toBe("ha]] ");
			if (expected === null) checkHeld(target, next);
			else checkFound(target, next, expected);
		});
	}

	const longer = "[[Longer name]]", renamed = "See " + longer;
	const suffix31 = ".".repeat(26) + "[[Alp";
	for (const [name, line, after, next, expected] of [
		["wiki literal", mark, "[[Alp", renamed + longer, null],
		["Markdown literal", md, "[Note](Alp", mdNext + "[Note](Beta.md)", null],
		["31 units", mark, suffix31, renamed + ".".repeat(26) + longer, null],
		["trailing target space", mark + " ", suffix31, renamed + " " + ".".repeat(26) + longer, null],
		["unchanged punctuation", mark, "[[Alp", renamed + "[[Alp", renamed],
		["complete links", mark, "[[Alpha]]", renamed + longer, renamed],
		["empty", mark, "", renamed, renamed],
		["exact", mark, "[[Alp", mark + "[[Alp", mark],
		["duplicate", mark, "[[Alp", renamed + longer + "\n" + renamed + "[[Alp", null],
		["overlap", "[[Alpha]][[Alpha]]", "[[Alp", longer.repeat(3) + "[[Alp", null],
	] as const) {
		it("saved suffix: " + name, () => {
			const doc = line + after;
			const target = targetAt(doc, 0, line.length, "range");
			expect(target.after).toBe(after);
			const a = { ...record(doc, line), target, shown: { dx: 7, dy: -11 } };
			const bytes = JSON.stringify(a);
			const place = resolveTarget(target, next);
			const { list, status } = resolveAttachments([a], next);
			expect(JSON.stringify(a)).toBe(bytes);
			if (expected !== null) {
				const moved = movedTo(target, next, expected);
				expect(place).toEqual(moved);
				expect(list).toEqual([{ ...a, target: moved }]);
				expect(status.get(a.id)).toBe("resolved");
				if (name === "exact") expect(place).toBe(target);
				return;
			}
			expect.soft(place).toBeNull();
			expect.soft(status.get(a.id)).toBe("needs-reattachment");
			expect.soft(JSON.stringify(list[0])).toBe(bytes);
			const follow = new AttachFollow();
			follow.setList(list, status);
			const reads: number[] = [];
			follow.measure({ inView: () => true, blockTop: () => 0, refAt: (pos) => {
				reads.push(pos);
				return { x: 0, y: 200 };
			} });
			expect.soft(reads).toEqual([]);
			for (const id of a.strokeIds) expect.soft(follow.offsetOf(id)).toEqual({ dx: 7, dy: -11 });
			expect(JSON.stringify(a)).toBe(bytes);
		});
	}

	it("saved suffix: complete and clipped endings can decode identically", () => {
		const literal = "a long sequence of words\n[[Alp";
		const endings = [literal, gap + "[[Alp", gap + "[[Alpha]]"];
		expect(endings.map((s) => s.length)).toEqual([30, 32, 36]);
		const inputs = endings.map((ending) => {
			const doc = mark + ending;
			const a = { ...record(doc, mark), target: lineTarget(doc, mark), shown: { dx: 7, dy: -11 } };
			const decoded = readAttachment(JSON.parse(JSON.stringify(a)) as Record<string, unknown>, isSafePageId);
			expect(decoded).toEqual(a);
			return { decoded, next: renamed + gap + longer };
		});
		expect(inputs[0]).toEqual(inputs[2]);
		expect(inputs[1]).toEqual(inputs[2]);
	});

	const checkFound = (target: AttachmentRecord["target"], next: string, line: string) => {
		const raw = { ...record(), target, shown: { dx: 7, dy: -11 } };
		const a = readAttachment(JSON.parse(JSON.stringify(raw)) as Record<string, unknown>, isSafePageId);
		if (!a || "opaque" in a) throw new Error("Expected a readable group");
		const bytes = JSON.stringify(a), moved = movedTo(target, next, line);
		expect(resolveTarget(a.target, next)).toEqual(moved);
		const { list, status } = resolveAttachments([a], next);
		expect(status.get(a.id)).toBe("resolved");
		expect(list).toEqual([{ ...a, target: moved }]);
		const follow = new AttachFollow(), reads: number[] = [];
		follow.setList([a]);
		follow.setList(list, status);
		follow.measure({ inView: () => true, blockTop: () => 0, refAt: (pos) => {
			reads.push(pos);
			return { x: 0, y: 200 };
		} });
		expect(reads).toEqual([moved.from]);
		for (const id of a.strokeIds) expect(follow.offsetOf(id)).toEqual({ dx: 0, dy: 160 });
		expect(JSON.stringify(a)).toBe(bytes);
	};

	for (const kind of ["range", "paragraph"] as const) {
		for (const [old, current, fragment, space] of [
			["[Note](Work.md)", "[Note](Home.md)", "(Work.md)", " in the project files.\n"],
			["[[Work]]", "[[Home]]", "ork]]", gap],
		] as const) {
			const line = "See " + old, replacement = "See " + current;
			const end = "\nThe following checklist applies to all records in this note.\n";
			const next = current + space + replacement + end;
			const title = "left offset: " + kind + " " + old;
			const need = old.length - fragment.length;
			for (let outside = 0; outside < need; outside++) {
				it(title + " deletion at " + (32 + outside), () => {
					const prefix = (outside === 1 ? " " : ".".repeat(outside)) + fragment + space;
					const doc = prefix + line + end + next;
					expect(prefix.length).toBe(32 + outside);
					const target = targetAt(doc, prefix.length, prefix.length + line.length, kind);
					expect(target.before.startsWith(fragment)).toBe(true);
					checkHeld(target, next);
				});
			}
			it(title + " exact fit", () => {
				const prefix = old + space;
				expect(prefix.length).toBe(32 + need);
				checkHeld(targetAt(prefix + line + end, prefix.length, prefix.length + line.length, kind), next);
			});
			it(title + " changed right", () => {
				checkHeld(targetAt(line + space + old, 0, line.length, kind), replacement + space + current);
			});
			it(title + " exact", () => {
				checkFound(targetAt(line + end, 0, line.length, kind), line + end, line);
			});
			it(title + " complete rename", () => {
				checkFound(targetAt(line + end, 0, line.length, kind), replacement + end, replacement);
			});
			it(title + " duplicate", () => {
				checkHeld(targetAt(line + end, 0, line.length, kind), (replacement + end).repeat(2));
			});
		}

		for (const [start, fragment, missing, prose, join, old, current] of [
			["1", "(Alpha.md)", "[Note]", "Source", "\nReview the work log.\n", "[Note](Alpha.md)", "[Note](Beta.md)"],
			["x", "Alpha]]", "[[", "id", "\nRead the attached note.\n", "[[Alpha]]", "[[Beta]]"],
		] as const) {
			const title = "left offset: " + kind + " " + old;
			const line = "See " + old, replacement = "See " + current;
			const next = current + join + replacement + checkEnd;
			const before = start + fragment + join;
			it(title + " deletion at 33", () => {
				expect(before.length).toBe(33);
				const doc = before + line + checkEnd + "\n" + next;
				checkHeld(targetAt(doc, 33, 33 + line.length, kind), next);
			});
			it(title + " unchanged literal", () => {
				const target = targetAt(before + line + checkEnd, 33, 33 + line.length, kind);
				checkFound(target, before + replacement + checkEnd, replacement);
			});
			it(title + " exact fit and indistinguishable prose", () => {
				const prefix = missing + fragment + join, from = prefix.length;
				expect(from).toBe(32 + missing.length);
				const genuine = targetAt(prefix + line + checkEnd, from, from + line.length, kind);
				const original = prefix + line + checkEnd;
				const removed = prose + fragment + join + line + checkEnd + "\n";
				const deleted = removed + next;
				const survivor = deleted.slice(removed.length);
				const renamedDoc = original.replaceAll("Alpha", "Beta");
				const other = targetAt(deleted, from, from + line.length, kind);
				expect(other).toEqual(genuine);
				expect(survivor).toBe(renamedDoc);
				expect(checkHeld(other, survivor)).toEqual(checkHeld(genuine, renamedDoc));
			});
		}

		it("left offset: " + kind + " overlapping literal and changed matches", () => {
			const line = "[[Work]] [[Work]]", prefix = "xork]]" + " ".repeat(27);
			const target = targetAt(prefix + line, prefix.length, prefix.length + line.length, kind);
			expect(target.before).toBe("ork]] ");
			checkHeld(target, "ork]] [[Home]] [[Home]] [[Home]]");
		});
	}

	it("C3a: [[Target]] renamed [[Target 2]]: the linked line is found at its new place", () => {
		const doc = "Intro words here.\nI met [[Target]] at noon today.\nLast line of the note here.\n";
		const t = lineTarget(doc, "I met [[Target]] at noon today.");
		const next = doc.replace("[[Target]]", "[[Target 2]]");
		expect(resolveTarget(t, next)).toEqual(movedTo(t, next, "I met [[Target 2]] at noon today."));
	});

	it("C3b: a markdown link [Target](Target.md) renamed [Target 2](Target%202.md): found", () => {
		const doc = "Intro words here.\nI met [Target](Target.md) at noon today.\nLast line of the note here.\n";
		const t = lineTarget(doc, "I met [Target](Target.md) at noon today.");
		const next = doc.replace("[Target](Target.md)", "[Target 2](Target%202.md)");
		expect(resolveTarget(t, next)).toEqual(movedTo(t, next, "I met [Target 2](Target%202.md) at noon today."));
	});

	it("C3c: a neighbour group whose context holds the renamed link, its own text none: needs reattachment", () => {
		const doc = "Intro words here.\nRing [[Target]] back soon.\nLast line of the note here.\n";
		const from = doc.indexOf("back"), t = targetAt(doc, from, from + 4, "range");
		const next = doc.replace("[[Target]]", "[[Target 2]]");
		expect(next.slice(from + 2, from + 6), "premise: the word moved by the rename, so the stored offsets miss").toBe("back");
		expect(resolveTarget(t, next)).toBeNull();
	});

	it("C3d: an alias, [[Target|shown]] renamed [[Target 2|shown]]: found", () => {
		const doc = "Intro words here.\nI met [[Target|shown]] at noon today.\nLast line of the note here.\n";
		const t = lineTarget(doc, "I met [[Target|shown]] at noon today.");
		const next = doc.replace("[[Target|shown]]", "[[Target 2|shown]]");
		expect(resolveTarget(t, next)).toEqual(movedTo(t, next, "I met [[Target 2|shown]] at noon today."));
	});

	it("C3e: a changed left fragment cannot distinguish a rename from a deleted entry", () => {
		const doc = "Meet [[Target]] and some more words here.\nRing [[Target]] back soon.\nLast line of the note here.\n";
		const line = "Ring [[Target]] back soon.";
		const next = doc.replaceAll("[[Target]]", "[[Target 2]]");
		const removed = doc.replace("[[Target]]", "[[Budget]]") + "\n".repeat(3);
		const deleted = removed + next, survivor = deleted.slice(100);
		expect(removed.length).toBe(100);
		expect(survivor).toBe(next);
		expect(next.slice(44, 72)).toBe("Ring [[Target 2]] back soon.");
		for (const kind of ["paragraph", "range"] as const) {
			const genuine = targetAt(doc, 42, 68, kind), other = targetAt(deleted, 42, 68, kind);
			expect(genuine.text).toBe(line);
			expect(genuine.before).toBe("get]] and some more words here. ");
			expect(other).toEqual(genuine);
			expect(checkHeld(genuine, next)).toEqual(checkHeld(other, survivor));
		}
	});

	for (const [old, replacement] of [["[[Target]]", "[[New Target]]"], ["[Target](Target.md)", "[New Target](New%20Target.md)"]] as const) {
		it("literal left cut: " + old, () => {
			const line = "Ring " + old + " back soon.";
			const doc = "Meet " + old + " and some more words here.\n" + line + "\nLast line of the note here.\n";
			const next = doc.replaceAll(old, replacement);
			const target = lineTarget(doc, line);
			expect(target.before).toBe(old.slice(-5) + " and some more words here. ");
			expect(replacement.slice(-5)).toBe(old.slice(-5));
			checkFound(target, next, "Ring " + replacement + " back soon.");
		});
	}

	it("C3f: two paragraphs that differ only by their link, in the same surroundings, the target's link renamed: needs reattachment", () => {
		const rule = `\n${"-".repeat(40)}\n`;
		const doc = `${rule}Ring [[Target]] back soon.${rule}Ring [[Other]] back soon.${rule}`;
		const t = lineTarget(doc, "Ring [[Target]] back soon.");
		expect(resolveTarget(t, doc.replace("[[Target]]", "[[Target 2]]"))).toBeNull();
	});

	it("C3g: a target with no link, its text edited: needs reattachment", () => {
		const t = lineTarget(DOC, "The word benzene sits in this line.");
		expect(resolveTarget(t, DOC.replace("benzene", "toluene"))).toBeNull();
	});

	it("C3h: a word next to links in a list, its line deleted while the note was closed: needs reattachment", () => {
		const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
		const doc = `# Week\n${days.map((d) => `- [[${d}]] gym\n`).join("")}Done\n`;
		const from = doc.indexOf("[[Tue]] gym") + "[[Tue]] ".length, t = targetAt(doc, from, from + 3, "range");
		expect(resolveTarget(t, doc.replace("- [[Tue]] gym\n", ""))).toBeNull();
	});

	it("C3i: a whole line in a list of links, deleted while the note was closed: needs reattachment, though the next line alone matches with links ignored", () => {
		const names = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
		const doc = `${names.map((d) => `- gym [[${d} log]]\n`).join("")}Done\n`;
		const t = lineTarget(doc, "- gym [[Wed log]]");
		const next = doc.replace("- gym [[Wed log]]\n", "");
		const mask = (s: string) => s.replace(/\[\[[^\]]*\]\]/g, "[[L]]").replace(/\[\[[^\]]*$/, "");
		const masked = mask(next);
		const anyLink = resolveTarget({ ...t, text: mask(t.text), before: mask(t.before).replace(/^[^[]*\]\]/, ""), after: mask(t.after) }, masked);
		expect(anyLink && masked.slice(0, anyLink.from).split("\n").length, "premise: links ignored, one match, on the third line left").toBe(3);
		expect(next.split("\n")[2], "premise: that line is Thu's").toBe("- gym [[Thu log]]");
		expect(resolveTarget(t, next)).toBeNull();
	});

	it("C3j: an embed line, the picture renamed pic.png to pic-2.png while the note was closed: found", () => {
		const doc = "Intro words here.\nPhoto of the day ![[pic.png]] by the lake.\nLast line of the note here.\n";
		const t = lineTarget(doc, "Photo of the day ![[pic.png]] by the lake.");
		const next = doc.replace("![[pic.png]]", "![[pic-2.png]]");
		expect(resolveTarget(t, next)).toEqual(movedTo(t, next, "Photo of the day ![[pic-2.png]] by the lake."));
	});

	const lineOf = (doc: string, at: number) => doc.slice(doc.lastIndexOf("\n", at - 1) + 1, doc.indexOf("\n", at) === -1 ? doc.length : doc.indexOf("\n", at));

	it("C3k: a contents list of heading links into one note, the Methods line deleted while the note was closed: needs reattachment, not the Results line", () => {
		const doc = "# Plan notes\n\n## Contents\n- [[Plan#Intro]]\n- [[Plan#Methods]]\n- [[Plan#Results]]\n- [[Plan#Discussion]]\n- [[Plan#Summary]]\n\nBody text starts here.\n";
		const t = lineTarget(doc, "- [[Plan#Methods]]");
		const next = doc.replace("- [[Plan#Methods]]\n", "");
		expect(next.includes(t.text), "premise: the stored text is gone").toBe(false);
		const got = resolveTarget(t, next);
		expect(got && lineOf(next, got.from), "the deleted line's ink needs reattachment").toBeNull();
	});

	it("C3n: that contents list, its note renamed Plan to Plan 2 and the Methods line deleted while the note was closed: needs reattachment, not the Results line", () => {
		const doc = "# Plan notes\n\n## Contents\n- [[Plan#Intro]]\n- [[Plan#Methods]]\n- [[Plan#Results]]\n- [[Plan#Discussion]]\n- [[Plan#Summary]]\n\nBody text starts here.\n";
		const t = lineTarget(doc, "- [[Plan#Methods]]");
		const next = doc.replace("- [[Plan#Methods]]\n", "").replaceAll("[[Plan#", "[[Plan 2#");
		expect(next.includes("[[Plan#"), "premise: every link renamed").toBe(false);
		const got = resolveTarget(t, next);
		expect(got && lineOf(next, got.from), "the deleted line's ink needs reattachment").toBeNull();
	});

	it("C3l: aliases into one note, the middle line deleted while the note was closed: needs reattachment", () => {
		const doc = "Reading list\n- [[Book|Part one]]\n- [[Book|Part two]]\n- [[Book|Part three]]\n- [[Book|Part four]]\nEnd of list here.\n";
		const t = lineTarget(doc, "- [[Book|Part two]]");
		const next = doc.replace("- [[Book|Part two]]\n", "");
		expect(next.includes(t.text), "premise: the stored text is gone").toBe(false);
		const got = resolveTarget(t, next);
		expect(got && lineOf(next, got.from), "the deleted line's ink needs reattachment").toBeNull();
	});

	it("C3m: beside C3k, a true rename on one line is still found", () => {
		const doc = "Intro words here.\nI met [[Target]] at noon today.\nLast line of the note here.\n";
		const t = lineTarget(doc, "I met [[Target]] at noon today.");
		const next = doc.replace("[[Target]]", "[[Target 2]]");
		const got = resolveTarget(t, next);
		expect(got && lineOf(next, got.from), "the renamed line is found").toBe("I met [[Target 2]] at noon today.");
	});

	const rewritten = (link: string, now: string, left: string) => {
		const doc = `Intro words here.\nAsk ${link} at noon.\nLast line of the note here.\n`, t = lineTarget(doc, `Ask ${link} at noon.`), next = `${doc.replace(link, now)}${left}\n`;
		const got = resolveTarget(t, next);
		return got && next.slice(got.from, got.to);
	};

	it.each([
		"[[Jo]]", "[[Jo|him]]", "[[Jo#Notes]]", "[[Jo#Notes|him]]", "[[People/Jo]]", "[[People/Jo.md|him]]", "[Jo](Jo.md)", "[him](People/Jo.md#Notes)", "![[Jo]]", "[[jo]]", "[[PEOPLE/JO]]", "| [[Jo\\|him]] | noon |", "| [[People/Jo.md\\|him]] | noon |",
	])("a row's link [[Jo]] is another one, and %s still stands in the text: needs reattachment", (left) => {
		expect(rewritten("[[Jo]]", "[[Bo]]", left)).toBeNull();
	});

	it.each([
		["with a path", "[[People/Jo]]", "[[People/Bo]]", "[[Jo]]"], ["in a table, with other words shown", "[[Jo\\|him]]", "[[Bo\\|him]]", "[[Jo]]"], ["as a markdown link", "[him](Jo.md)", "[him](Bo.md)", "[[Jo]]"],
		["as a web address", "[map](https://a.org/1)", "[map](https://a.org/2)", "[map](https://a.org/1)"],
		["with a path, to a note of the same name in another folder", "[[People/Jo]]", "[[Archive/Jo]]", "[[People/Jo]]"],
	])("a row's link written %s is another one, and the old one still stands in the text: needs reattachment", (_how, link, now, left) => {
		expect(rewritten(link, now, left)).toBeNull();
	});

	it.each([
		["no link left", "[[Jo]]", "[[Joanna]]", "Jo is not in."], ["links to notes with a like name", "[[Jo]]", "[[Joanna]]", "[[Jo Smith]], [[Banjo]] and [[Jo/Plans]]"], ["in a table, with other words shown", "[[Jo\\|him]]", "[[Joanna\\|him]]", "[[Joanna]]"],
		["in the case of its letters alone", "[[jo]]", "[[Jo]]", "[[Jo|him]]"], ["a web address that ends in its old name left", "[[Berlin]]", "[[Berlin 2027]]", "[Berlin](https://en.wikipedia.org/wiki/Berlin)"],
		["its folder renamed, a note of the same name in another folder left", "[[House/Index]]", "[[Home/Index]]", "[[Boat/Index]]"],
		["moved to another folder", "[[People/Jo]]", "[[Archive/Jo]]", "[[Archive/Jo|him]]"], ["moved to another folder, in a table", "[[People/Jo\\|him]]", "[[Archive/Jo\\|him]]", "[[Archive/Jo]] and ![[Archive/Jo.md]]"],
	])("a true rename, %s: the row is found", (_what, link, now, left) => {
		expect(rewritten(link, now, left)).toBe(`Ask ${now} at noon.`);
	});

	const vault = (...notes: string[]) => setLinkLookup((name) => notes.find((n) => `/${n}`.toLowerCase().endsWith(`/${name}`.toLowerCase())) ?? null);
	afterEach(() => setLinkLookup(null));

	it.each([
		["both notes are there", "[[Jo]]", "[[Bo]]", ["Jo", "Bo"]], ["both notes are there, the links in a table with other words shown", "[[Jo\\|him]]", "[[Bo\\|him]]", ["Jo", "Bo"]],
		["the two links lead to one note", "[[Jo]]", "[[People/Jo]]", ["People/Jo"]], ["the note of the new link is not there", "[[Jo]]", "[[Joanna]]", ["Banjo"]],
		["the links are web addresses, the old one nowhere left", "[map](https://a.org/1)", "[map](https://a.org/2)", ["Jo", "Bo"]],
	])("the row gone and a like row with another link in the text, %s: needs reattachment", (_what, link, now, notes) => {
		vault(...notes);
		expect(rewritten(link, now, "No link here.")).toBeNull();
	});

	it.each([
		["the old note gone and the new one there", "[[Jo]]", "[[Joanna]]", ["Joanna"]], ["the same in a table, with other words shown", "[[Jo\\|him]]", "[[Joanna\\|him]]", ["Joanna"]],
		["its capitals changed alone", "[[jo]]", "[[Jo]]", ["Jo"]], ["moved to another folder", "[[People/Jo]]", "[[Archive/Jo]]", ["Archive/Jo"]],
	])("a true rename in the vault, %s: the row is found", (_what, link, now, notes) => {
		vault(...notes);
		expect(rewritten(link, now, "No link here.")).toBe(`Ask ${now} at noon.`);
	});

	it("C3o: links to one note in two forms, the first line deleted while the note was closed: needs reattachment, not the next line", () => {
		const doc = "Reading list\n- [[Plan]]\n- [[Plan.md]]\n- [[Plan.md]]\n- [[Plan.md]]\n- [[Plan.md]]\nEnd of list here.\n";
		const t = lineTarget(doc, "- [[Plan]]");
		const next = doc.replace("- [[Plan]]\n", "");
		expect(next.includes(t.text), "premise: the stored text is gone").toBe(false);
		const got = resolveTarget(t, next);
		expect(got && lineOf(next, got.from), "the deleted line's ink needs reattachment").toBeNull();
	});
});

describe("targetsNote: a written .md names a note even when the name ends like a file", () => {
	it.each([
		["[[Dr.png.md]]", true],
		["[Scan](Dr.png.md)", true],
		["[[Dr.png]]", false],
	])("a hand-tied range of exactly %j shows the link symbol: %s", (text, want) => {
		const a: AttachmentRecord = {
			v: 1, id: "g", strokeIds: ["s"],
			target: { kind: "range", from: 10, to: 10 + text.length, text, before: "", after: "" },
			ref: { x: 0, y: 0 }, layout: { width: 600, font: 16 }, probe: { id: "s", x: 0, y: 0 },
		};
		expect(targetsNote(a)).toBe(want);
	});
});

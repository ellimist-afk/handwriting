import { invertedEffects, undo } from "@codemirror/commands";
import { Annotation, StateEffect, StateField, Transaction, type ChangeSpec, type EditorState, type Extension, type Text } from "@codemirror/state";
import { editorInfoField } from "obsidian";
import type { SvgCopyMarker } from "../ink/SvgExport";
import { FM_PAGE_ID } from "../model/MarkdownPage";
import { isSafePageId } from "../model/PageData";
import { svgEmbedsIn, type SvgEmbedAt } from "./BlockEmbed";
import { isBlockPageId, noteIdOfBlock } from "./BlockIdentity";
import { blockLinkNumber, type BlockCame, type BlockKeeper } from "./BlockKeep";

export const keepOwn = Annotation.define<boolean>();

export const keepDone = StateEffect.define<number>();

export interface KeepChange {
	was: string;
	now: string;
}

export const keepUndone = StateEffect.define<KeepChange>();

function keepChanges(tr: Transaction): StateEffect<KeepChange>[] {
	const out: StateEffect<KeepChange>[] = [];
	tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
		out.push(keepUndone.of({ was: tr.startState.doc.sliceString(fromA, toA), now: inserted.toString() }));
	});
	return out;
}

export const keepHistory: Extension = invertedEffects.of((tr) => (tr.annotation(keepOwn) === true && tr.docChanged ? keepChanges(tr) : []));

export interface KeepWait {
	id: number;
	from: number;
	to: number;
	time: number;
	byHistory: boolean;
}

const USER_EDITS = ["input", "delete", "move", "undo", "redo"];
const MAX_KEEP_STEPS = 16;
const CLAIM_LINES_WAIT_MS = 3000;
const CLAIM_LINES_POLL_MS = 50;

export function isUserEdit(tr: Transaction): boolean {
	return tr.annotation(keepOwn) !== true && USER_EDITS.some((e) => tr.isUserEvent(e));
}

const ID_LINE = new RegExp(`^${FM_PAGE_ID}:[ \\t]*["']?([^"'\\s]+)["']?[ \\t]*$`);

export function idLinesTakenOut(text: string, noteId: string): string[] {
	const bom = text.startsWith("\uFEFF") ? 1 : 0;
	if (!text.startsWith("---\n", bom)) return [];
	let at = bom + 4;
	let idLine: { from: number; to: number } | null = null;
	let filled = 0;
	while (at < text.length) {
		const nl = text.indexOf("\n", at);
		const to = nl === -1 ? text.length : nl + 1;
		const line = text.slice(at, nl === -1 ? text.length : nl);
		if (line.trimEnd() === "---") {
			if (idLine === null) return [];
			const lineOut = text.slice(0, idLine.from) + text.slice(idLine.to);
			return filled === 1 ? [lineOut, text.slice(0, bom) + text.slice(to)] : [lineOut];
		}
		if (idLine === null && line.match(ID_LINE)?.[1] === noteId) idLine = { from: at, to };
		if (line.trim() !== "") filled++;
		at = to;
	}
	return [];
}

export function shownNoteId(doc: Text): string | null {
	if (doc.lines < 2 || doc.line(1).text.replace(/^\uFEFF/, "").trimEnd() !== "---") return null;
	for (let i = 2; i <= doc.lines; i++) {
		const text = doc.line(i).text;
		if (text.trimEnd() === "---") return null;
		const id = text.match(ID_LINE)?.[1];
		if (id !== undefined) return isSafePageId(id) ? id : null;
	}
	return null;
}

export function takesBackKeepOnly(tr: Transaction, claimed: (noteId: string) => boolean = () => false): boolean {
	if (!tr.docChanged || !tr.isUserEvent("undo")) return false;
	const kept = tr.effects.flatMap((e) => (e.is(keepUndone) ? [e.value] : []));
	const links: { from: number; to: number; back: string }[] = [];
	let rest = false;
	tr.changes.iterChanges((fromA, toA, fromB, toB) => {
		const out = tr.startState.doc.sliceString(fromA, toA);
		const back = tr.state.doc.sliceString(fromB, toB);
		if (kept.some((k) => k.now === out && k.was === back)) links.push({ from: fromA, to: toA, back });
		else rest = true;
	}, true);
	if (!rest) return true;
	const id = shownNoteId(tr.startState.doc);
	if (id === null || !claimed(id)) return false;
	const was = tr.startState.doc.toString();
	const now = tr.state.doc.toString();
	return idLinesTakenOut(was, id).some((cut) => {
		const shift = was.length - cut.length;
		let text = cut;
		for (const l of [...links].sort((a, b) => b.from - a.from)) {
			if (l.from - shift < 0) return false;
			text = text.slice(0, l.from - shift) + l.back + text.slice(l.to - shift);
		}
		return text === now || (!text.startsWith("\uFEFF") && `\uFEFF${text}` === now);
	});
}

export function notePathOf(state: EditorState): string | null {
	return state.field(editorInfoField, false)?.file?.path ?? null;
}

function sameNote(tr: Transaction): string | null {
	const path = notePathOf(tr.state);
	return path !== null && path === notePathOf(tr.startState) ? path : null;
}

function lineSpans(doc: Text, ranges: readonly { from: number; to: number }[]): { from: number; to: number }[] {
	const out: { from: number; to: number }[] = [];
	for (const r of ranges) {
		const from = doc.lineAt(r.from).from;
		const to = doc.lineAt(r.to).to;
		const last = out[out.length - 1];
		if (last && from <= last.to) last.to = Math.max(last.to, to);
		else out.push({ from, to });
	}
	return out;
}

export function embedEdits(tr: Transaction): { left: SvgEmbedAt[]; came: SvgEmbedAt[] } {
	const a: { from: number; to: number }[] = [];
	const b: { from: number; to: number }[] = [];
	tr.changes.iterChangedRanges((fromA, toA, fromB, toB) => {
		a.push({ from: fromA, to: toA });
		b.push({ from: fromB, to: toB });
	});
	const read = (doc: Text, spans: { from: number; to: number }[]): SvgEmbedAt[] =>
		spans.flatMap((s) => svgEmbedsIn(doc.sliceString(s.from, s.to), s.from));
	const before = read(tr.startState.doc, lineSpans(tr.startState.doc, a));
	const after = read(tr.state.doc, lineSpans(tr.state.doc, b));
	const count = new Map<string, number>();
	for (const e of before) count.set(e.link, (count.get(e.link) ?? 0) + 1);
	const came: SvgEmbedAt[] = [];
	for (const e of after) {
		const n = count.get(e.link) ?? 0;
		if (n > 0) count.set(e.link, n - 1);
		else came.push(e);
	}
	const left: SvgEmbedAt[] = [];
	for (const e of before) {
		const n = count.get(e.link) ?? 0;
		if (n > 0) {
			count.set(e.link, n - 1);
			left.push(e);
		}
	}
	return { left, came };
}

export interface KeepReads {
	keeper: BlockKeeper;
	peek(path: string): SvgCopyMarker | null | undefined;
}

export function mustWait(state: EditorState, e: SvgEmbedAt, reads: KeepReads): boolean {
	const notePath = notePathOf(state);
	if (notePath === null) return false;
	const host = reads.keeper.host;
	const path = host.resolveSvg(e.link, notePath);
	if (path === null) return blockLinkNumber(e.link) !== null;
	const mark = reads.peek(path);
	if (mark === undefined) return true;
	if (mark === null || !isBlockPageId(mark.pageId)) return false;
	if (noteIdOfBlock(mark.pageId) !== host.noteId(notePath)) return true;
	if (host.shownElsewhere(path, notePath)) return true;
	for (const o of svgEmbedsIn(state.doc.toString())) {
		if (o.from === e.from) continue;
		const at = host.resolveSvg(o.link, notePath);
		if (at !== null && (at === path || reads.peek(at)?.pageId === mark.pageId)) return true;
	}
	return false;
}

export function keepWaitField(reads: KeepReads): StateField<readonly KeepWait[]> {
	let next = 0;
	return StateField.define<readonly KeepWait[]>({
		create: () => [],
		update: (list, tr) => {
			let out = list;
			if (out.length > 0 && tr.docChanged) {
				out = out.map((w) => ({ ...w, from: tr.changes.mapPos(w.from, 1), to: tr.changes.mapPos(w.to, -1) })).filter((w) => w.from < w.to);
			}
			for (const e of tr.effects) if (e.is(keepDone)) out = out.filter((w) => w.id !== e.value);
			if (tr.docChanged && isUserEdit(tr) && sameNote(tr) !== null) {
				const waiting = embedEdits(tr).came.filter((e) => mustWait(tr.state, e, reads));
				const time = tr.annotation(Transaction.time) ?? Date.now();
				const byHistory = tr.isUserEvent("undo") || tr.isUserEvent("redo");
				if (waiting.length > 0) out = [...out, ...waiting.map((e) => ({ id: ++next, from: e.from, to: e.to, time, byHistory }))];
			}
			return out;
		},
	});
}

export function waitsAt(list: readonly KeepWait[] | undefined, from: number, to: number): boolean {
	return list !== undefined && list.some((w) => w.from <= to && w.to >= from);
}

export interface KeepView {
	readonly state: EditorState;
	dispatch(spec: { changes?: ChangeSpec; effects?: StateEffect<number>; annotations?: readonly Annotation<unknown>[] }): void;
	dispatch(tr: Transaction): void;
}

export class BlockKeepRunner {
	private readonly started = new Set<number>();
	private destroyed = false;
	private goingOn = false;
	private readonly claimed = (noteId: string): boolean => this.reads.keeper.claimedId(noteId);

	constructor(
		private readonly reads: KeepReads,
		private readonly waits: StateField<readonly KeepWait[]>
	) {}

	update(view: KeepView, transactions: readonly Transaction[]): void {
		const { keeper } = this.reads;
		let goOn = false;
		for (const tr of transactions) {
			if (!tr.docChanged || !isUserEdit(tr)) continue;
			const notePath = sameNote(tr);
			if (notePath === null) continue;
			if (!this.goingOn && takesBackKeepOnly(tr, this.claimed)) goOn = true;
			const { came } = embedEdits(tr);
			const waiting = tr.state.field(this.waits, false) ?? [];
			for (const e of came) {
				if (waiting.some((w) => w.from === e.from)) continue;
				const path = keeper.host.resolveSvg(e.link, notePath);
				const mark = path === null ? undefined : this.reads.peek(path);
				if (mark && isBlockPageId(mark.pageId)) keeper.back(mark.pageId);
			}
		}
		if (goOn) queueMicrotask(() => this.undoOn(view));
		for (const w of view.state.field(this.waits, false) ?? []) {
			if (this.started.has(w.id)) continue;
			this.started.add(w.id);
			void this.run(view, w.id);
		}
	}

	destroy(): void {
		this.destroyed = true;
	}

	private undoOn(view: KeepView): void {
		if (this.destroyed) return;
		this.goingOn = true;
		try {
			for (let i = 0; i < MAX_KEEP_STEPS; i++) {
				const last: { tr: Transaction | null } = { tr: null };
				undo({
					state: view.state,
					dispatch: (t) => {
						last.tr = t;
						view.dispatch(t);
					},
				});
				if (last.tr === null || this.destroyed || !takesBackKeepOnly(last.tr, this.claimed)) break;
			}
		} finally {
			this.goingOn = false;
		}
	}

	private async dropClaim(view: KeepView, noteId: string): Promise<void> {
		const host = this.reads.keeper.host;
		for (let waited = 0; shownNoteId(view.state.doc) !== noteId; waited += CLAIM_LINES_POLL_MS) {
			if (this.destroyed || waited >= CLAIM_LINES_WAIT_MS) return;
			await new Promise<void>((resolve) => host.setTimeout(resolve, CLAIM_LINES_POLL_MS));
		}
		const notePath = notePathOf(view.state);
		if (this.destroyed || notePath === null) return;
		for (const e of svgEmbedsIn(view.state.doc.toString())) {
			const path = host.resolveSvg(e.link, notePath);
			const mark = path === null ? null : this.reads.peek(path);
			if (mark === undefined || (mark && isBlockPageId(mark.pageId) && noteIdOfBlock(mark.pageId) === noteId)) return;
		}
		const top: { tr: Transaction | null } = { tr: null };
		undo({
			state: view.state,
			dispatch: (t) => {
				top.tr = t;
			},
		});
		if (top.tr === null || top.tr.effects.some((e) => e.is(keepUndone)) || !takesBackKeepOnly(top.tr, this.claimed)) return;
		view.dispatch({ changes: top.tr.changes, annotations: [keepOwn.of(true), Transaction.addToHistory.of(false)] });
	}

	private now(view: KeepView, id: number): { wait: KeepWait; embed: SvgEmbedAt; others: string[] } | null {
		const wait = (view.state.field(this.waits, false) ?? []).find((w) => w.id === id);
		if (wait === undefined) return null;
		const all = svgEmbedsIn(view.state.doc.toString());
		const embed = all.find((e) => e.from === wait.from && e.to === wait.to);
		if (embed === undefined) return null;
		return { wait, embed, others: all.filter((e) => e !== embed).map((e) => e.link) };
	}

	private async run(view: KeepView, id: number): Promise<void> {
		await Promise.resolve();
		const notePath = notePathOf(view.state);
		let asked: { embed: SvgEmbedAt } | null = null;
		const came: BlockCame =
			notePath === null
				? { kind: "none" }
				: await this.reads.keeper
						.came(
							notePath,
							() => {
								const at = this.destroyed ? null : this.now(view, id);
								asked = at;
								return at && { link: at.embed.link, others: at.others, byHistory: at.wait.byHistory, noteId: shownNoteId(view.state.doc) };
							},
							view
						)
						.catch((err: unknown) => {
							console.error("[handwriting] a handwriting block embed could not be kept", err);
							return { kind: "none" } as const;
						});
		const at = this.destroyed ? null : this.now(view, id);
		if (came.kind === "copied") {
			const was = (asked as { embed: SvgEmbedAt } | null)?.embed;
			if (at === null || was === undefined || at.embed.link !== was.link) {
				this.reads.keeper.dropCopy(came);
				if (!this.destroyed) view.dispatch({ effects: keepDone.of(id) });
				if (came.claimed !== undefined) await this.dropClaim(view, came.claimed);
				return;
			}
			const text = view.state.doc.sliceString(at.embed.from, at.embed.to);
			const linkAt = at.embed.from + text.indexOf(at.embed.link, 3);
			view.dispatch({
				changes: { from: linkAt, to: linkAt + at.embed.link.length, insert: came.link },
				effects: keepDone.of(id),
				annotations: [keepOwn.of(true), Transaction.time.of(at.wait.time)],
			});
			return;
		}
		if (!this.destroyed) view.dispatch({ effects: keepDone.of(id) });
	}
}

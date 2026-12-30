import type { TFile } from "obsidian";
import { diagnosticsEnabled } from "./DiagSwitch";
import { tr } from "../inline/InlinePenRouterTrace";

export const NOTE_OPEN_ROW = "note-open";
export const CAMERA_RESTORE_ROW = "camera-restore";
export const PAGE_ID_WRITE_ROW = "page-id-write";
export const DUPLICATE_SEEN_ROW = "duplicate-seen";
export const DUPLICATE_REPAIR_ROW = "duplicate-repair";
export const INK_RELOAD_ROW = "ink-reload";
export const INK_DROPPED_ROW = "ink-dropped";
export const HELD_READ_ROW = "held-read";
export const FONT_REF_TAKEN_ROW = "font-ref-taken";

export type CameraRestoreOutcome =
	| "skipped"
	| "restored"
	| "refused"
	| "dropped: no camera"
	| "dropped: zoomed already"
	| "dropped: scrolled already"
	| "dropped: canvas off, zoomed camera";

const yn = (b: boolean): string => (b ? "yes" : "no");

function row(type: string, note: string): void {
	try {
		tr(type, null, note);
	} catch {
		/* empty */
	}
}

export function traceNoteOpen(via: "switch" | "mount", cameraRemembered: boolean, editorFocused: boolean): void {
	if (!diagnosticsEnabled()) return;
	row(NOTE_OPEN_ROW, `via ${via}: camera remembered=${yn(cameraRemembered)}, editor focused=${yn(editorFocused)}`);
}

export function traceCameraRestore(caller: "measure" | "ink read", outcome: CameraRestoreOutcome): void {
	if (!diagnosticsEnabled()) return;
	const what = outcome === "refused" ? "refused, still armed" : outcome.startsWith("dropped: ") ? `dropped (${outcome.slice(9)})` : outcome;
	row(CAMERA_RESTORE_ROW, `from ${caller}: ${what}`);
}

export function tracePageIdWrite(kind: "claim" | "reassign", changed: boolean): void {
	if (!diagnosticsEnabled()) return;
	row(PAGE_ID_WRITE_ROW, `${kind}, changed=${yn(changed)}`);
}

export type DuplicateSeenThen = "repair" | "transfer" | "wait for owner";

export interface DuplicateSeenHost {
	readonly app: {
		readonly workspace?: { getLastOpenFiles(): string[] };
		readonly vault: { getFileByPath(path: string): TFile | null };
	};
	recentPageIdFor(file: TFile): string | undefined;
}

export function traceDuplicateSeen(then: DuplicateSeenThen, copyPath: string, id: string, host: DuplicateSeenHost): void {
	if (!diagnosticsEnabled()) return;
	let same = "?";
	try {
		const ws = host.app.workspace;
		for (const p of ws ? ws.getLastOpenFiles() : []) {
			if (p === copyPath) continue;
			const f = host.app.vault.getFileByPath(p);
			if (!f) continue;
			same = yn(host.recentPageIdFor(f) === id);
			break;
		}
	} catch {
		/* empty */
	}
	row(DUPLICATE_SEEN_ROW, `seen: same id as the note open before=${same}, then ${then}`);
}

export type DuplicateRepairEnd =
	| "repaired"
	| "id line gone"
	| "threw"
	| "locked: save not flushed"
	| "locked: slides clone exists"
	| "locked: slides clone unreadable"
	| "locked: flush or clone threw"
	| "locked: clone exists"
	| "locked: newer format"
	| "locked: id not rewritten";

export const DUPLICATE_ID_NOT_REWRITTEN: DuplicateRepairEnd = "locked: id not rewritten";

export function traceDuplicateRepairStart(
	copyPath: string,
	app: { readonly workspace?: { getActiveFile(): { path: string } | null } },
	ink: { isDuplicateLocked(path: string): boolean }
): void {
	if (!diagnosticsEnabled()) return;
	let active = "?";
	let locked = "?";
	try {
		const ws = app.workspace;
		if (ws) active = yn(ws.getActiveFile()?.path === copyPath);
	} catch {
		/* empty */
	}
	try {
		locked = yn(ink.isDuplicateLocked(copyPath));
	} catch {
		/* empty */
	}
	row(DUPLICATE_REPAIR_ROW, `start: copy active=${active}, copy locked=${locked}`);
}

export function traceDuplicateRewrite(): void {
	if (!diagnosticsEnabled()) return;
	row(DUPLICATE_REPAIR_ROW, "rewriting the copy's id line");
}

export function traceDuplicateRepairEnd(how: DuplicateRepairEnd): void {
	if (!diagnosticsEnabled()) return;
	row(DUPLICATE_REPAIR_ROW, `end: ${how}`);
}

export function traceInkReload(strokesChanged: boolean): void {
	if (!diagnosticsEnabled()) return;
	row(INK_RELOAD_ROW, `ink reread from disk, strokes changed=${yn(strokesChanged)}`);
}

export function traceInkDropped(duplicateLocked: boolean): void {
	if (!diagnosticsEnabled()) return;
	row(INK_DROPPED_ROW, `ink record dropped (page id gone), duplicate locked=${yn(duplicateLocked)}`);
}

const refText = (px: number | null): string => (px === null || px === 0 ? "none" : String(px));

export function traceHeldRead(
	stillHeld: boolean,
	strokesChanged: boolean,
	refBefore: number | null,
	refAfter: number | null,
	told: { ink: boolean; reread: boolean }
): void {
	if (!diagnosticsEnabled()) return;
	row(
		HELD_READ_ROW,
		`held note read again: still held=${yn(stillHeld)}, strokes changed=${yn(strokesChanged)}, reference ${refText(refBefore)} -> ${refText(refAfter)}, panes told ink=${yn(told.ink)} reread=${yn(told.reread)}`
	);
}

export type FontRefTakenVia = "ink change" | "reread" | "lift";

export function traceFontRefTaken(via: FontRefTakenVia, held: boolean, from: number, to: number | null): void {
	if (!diagnosticsEnabled()) return;
	row(FONT_REF_TAKEN_ROW, `${held ? "held for the contact" : "taken"} via ${via}, reference ${refText(from)} -> ${refText(to)}`);
}

export interface CaretView {
	readonly state?: { selection: { main: { head: number } }; doc: { lineAt(pos: number): { number: number } } };
	lineBlockAt?(pos: number): { top: number };
	readonly documentTop?: number;
}

export function caretNote(view: CaretView, scroller: { scrollTop: number; getBoundingClientRect?(): { top: number } } | null): string {
	let line = "?";
	let top = "?";
	try {
		const state = view.state;
		if (!state) return `line=${line} top=${top}`;
		const head = state.selection.main.head;
		line = String(state.doc.lineAt(head).number);
		if (scroller?.getBoundingClientRect && view.lineBlockAt) {
			const docTop = view.documentTop;
			const at = view.lineBlockAt(head).top + (docTop ?? Number.NaN) - scroller.getBoundingClientRect().top + scroller.scrollTop;
			if (Number.isFinite(at)) top = String(Math.round(at));
		}
	} catch {
		/* empty */
	}
	return `line=${line} top=${top}`;
}

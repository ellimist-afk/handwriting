import type { App } from "obsidian";
import type { NotePaperKind } from "../model/PageData";

export type NoteChoiceKind = "canvas" | "paper";

export interface NoteChoices {
	known: boolean;
	canvas?: boolean;
	paper?: NotePaperKind;
}

export interface NoteChoiceSource {
	noteChoices(path: string): NoteChoices;
	setNoteChoice(path: string, kind: NoteChoiceKind, value: boolean | NotePaperKind | "default"): Promise<boolean>;
	onNoteChoicesChanged(listener: (path: string) => void): () => void;
	hasHost(): boolean;
}

let source: NoteChoiceSource | null = null;

export function setNoteChoiceSource(next: NoteChoiceSource | null): void {
	source = next;
}

export function noteChoiceSource(): NoteChoiceSource | null {
	return source && source.hasHost() ? source : null;
}

export const NOTE_CHOICE_HINT_KEY = "handwriting-note-choices";
const PAGE_ID_KEY = "handwriting-page-id";

type Hint = Record<string, { c?: boolean; p?: string }>;

function readHints(app: App): Hint {
	try {
		const raw = app.loadLocalStorage(NOTE_CHOICE_HINT_KEY) as unknown;
		const parsed = typeof raw === "string" ? (JSON.parse(raw) as unknown) : raw;
		return parsed && typeof parsed === "object" ? (parsed as Hint) : {};
	} catch {
		return {};
	}
}

export function pageIdForPath(app: App, path: string): string | null {
	const file = app.vault.getAbstractFileByPath(path);
	if (!file) return null;
	const id = app.metadataCache.getFileCache(file as never)?.frontmatter?.[PAGE_ID_KEY] as unknown;
	return typeof id === "string" && id !== "" ? id : null;
}

export function readHint(app: App, pageId: string): { c?: boolean; p?: string } | null {
	return readHints(app)[pageId] ?? null;
}

export function writeHint(app: App, path: string, choices: NoteChoices): void {
	if (!choices.known) return;
	const pageId = pageIdForPath(app, path);
	if (!pageId) return;
	const hints = readHints(app);
	const entry = {
		...(choices.canvas !== undefined ? { c: choices.canvas } : {}),
		...(choices.paper !== undefined ? { p: choices.paper } : {}),
	};
	const had = JSON.stringify(hints[pageId] ?? null);
	if (Object.keys(entry).length === 0) delete hints[pageId];
	else hints[pageId] = entry;
	if (JSON.stringify(hints[pageId] ?? null) === had) return;
	try {
		app.saveLocalStorage(NOTE_CHOICE_HINT_KEY, JSON.stringify(hints));
	} catch {
		/* empty */
	}
}

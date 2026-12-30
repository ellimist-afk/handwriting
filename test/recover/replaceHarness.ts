import { expect, vi } from "vitest";
import { PageStore } from "../../src/persistence/PageStore";
import type { ForkHostSources } from "../../src/persistence/ForkResolution";
import type { PageData } from "../../src/model/PageData";
import { ListingAdapter, lookups, snapshot, type FindInkLookups, type FoundRow } from "./findHarness";

export interface OpenNote {
	path: string;
	pageId: string | null;
	presentation?: boolean;
}

export type UnclaimedNoteState = "ready" | "two-notes" | "has-ink" | "not-finished";

export interface OpenPdf {
	path: string;
	pageId: string;
}

export interface ReplaceHost extends ForkHostSources {
	adapter: ForkHostSources["adapter"] & { rename(from: string, to: string): Promise<void> };
	lookups: FindInkLookups;
	openNote(): OpenNote | null;
	openPdf(): OpenPdf | null;
	confirm(question: string): Promise<boolean>;
	endGestures(pageId: string): Promise<void>;
	pdfPaneUnsettled?(pdfPath: string): boolean;
	pdfPaneBusy?(pageId: string): boolean;
	noteHasMemoryInk?(pageId: string): boolean;
	unclaimedNoteState?(path: string): UnclaimedNoteState;
	claimNoteId?(path: string): Promise<string | null>;
}

export type ReplaceResult = { replaced: true; pageId: string; kept: string | null } | { replaced: false; reason: string | null };

export type ReplaceWordKey =
	| "slidesNoNote"
	| "noteHasInk"
	| "pdfHasInk"
	| "pdfGone"
	| "noteNotFound"
	| "presentationOpen"
	| "pdfOpening"
	| "pdfBusy"
	| "notFinished";

export interface ReplaceModule {
	replaceRow(row: FoundRow, host: ReplaceHost): Promise<ReplaceResult>;
	holdsAnything(host: ReplaceHost, pageId: string): Promise<boolean>;
	REPLACE_WORDS: Readonly<Record<ReplaceWordKey, string>>;
}

const REPLACE_MODULE = "/src/recover/ReplaceInk.ts";
let loadError = "";

export async function requireReplace(): Promise<ReplaceModule> {
	let mod: ReplaceModule | null = null;
	try {
		mod = await vi.importActual<ReplaceModule>(REPLACE_MODULE);
	} catch (e) {
		loadError = e instanceof Error ? e.message : String(e);
	}
	expect(mod, `the replace command is built (src/recover/ReplaceInk.ts): ${loadError}`).not.toBeNull();
	if (!mod) throw new Error("the replace command is not built");
	return mod;
}

export class ReplaceDisk extends ListingAdapter {
	afterLand: (path: string) => void = () => {};
	override async write(path: string, data: string): Promise<void> {
		await super.write(path, data);
		this.afterLand(path);
	}
	override async rename(from: string, to: string): Promise<void> {
		await super.rename(from, to);
		this.afterLand(to);
	}
}

export interface RigOptions {
	notes?: Record<string, string[]>;
	pdfs?: Record<string, Uint8Array>;
	pending?: Record<string, "busy" | "wait">;
	open?: OpenNote | null;
	openPdf?: OpenPdf | null;
	paneHolds?: PageData;
	answer?: boolean | ((question: string) => Promise<boolean>);
	decks?: Set<string>;
	duplicateLocked?: Set<string>;
	unsettledPdfs?: Set<string>;
	busyPdfIds?: Set<string>;
	onEndGestures?: (pageId: string) => Promise<void>;
	memoryInkIds?: Set<string>;
	unclaimedState?: (path: string) => UnclaimedNoteState;
	claimNote?: (path: string) => Promise<string | null>;
}

export interface Rig {
	disk: ReplaceDisk;
	store: PageStore;
	host: ReplaceHost;
	asked: string[];
	calls: string[];
	look: ReturnType<typeof lookups>;
	paneSave(): Promise<void>;
}

export function rig(disk: ReplaceDisk, folder: string, now: () => number, opts: RigOptions = {}): Rig {
	const store = new PageStore({ vault: { adapter: disk } }, folder, now);
	const asked: string[] = [];
	const calls: string[] = [];
	const look = lookups(opts.notes ?? {}, opts.pdfs ?? {}, {});
	const pending = opts.pending ?? {};
	look.pending = (id) => pending[id] ?? null;
	const open = opts.open ?? null;
	const openPdf = opts.openPdf ?? null;
	let paneHolds = opts.paneHolds ?? null;
	let claimedId: string | null = null;
	const host: ReplaceHost = {
		adapter: disk,
		store,
		lookups: look,
		openNote: () => open,
		openPdf: () => openPdf,
		confirm: async (q) => {
			asked.push(q);
			calls.push(`confirm @${disk.log.length}`);
			const a = opts.answer ?? true;
			return typeof a === "function" ? a(q) : a;
		},
		endGestures: async (id) => {
			calls.push(`end ${id} @${disk.log.length}`);
			await opts.onEndGestures?.(id);
		},
		restoreOpen: async (id: string, data: PageData) => {
			if (openPdf && openPdf.pageId === id) {
				calls.push(`pane ${id} @${disk.log.length}`);
				paneHolds = { ...(paneHolds ?? data), strokes: data.strokes.slice() };
				return false;
			}
			if (!open || (open.pageId ?? claimedId) !== id) return false;
			calls.push(`open ${id} @${disk.log.length}`);
			await store.saveNow(id, data);
			return true;
		},
		pathForNote: (id) => (opts.notes?.[id] ?? [])[0] ?? null,
		deckHolds: (id) => opts.decks?.has(id) ?? false,
		duplicateLocked: (id) => opts.duplicateLocked?.has(id) ?? false,
		pdfPaneUnsettled: (p) => opts.unsettledPdfs?.has(p) ?? false,
		pdfPaneBusy: (id) => opts.busyPdfIds?.has(id) ?? false,
		noteHasMemoryInk: (id) => opts.memoryInkIds?.has(id) ?? false,
		unclaimedNoteState: (p) => opts.unclaimedState?.(p) ?? "ready",
		claimNoteId: async (p) => {
			calls.push(`claim ${p} @${disk.log.length}`);
			const id = opts.claimNote ? await opts.claimNote(p) : null;
			if (id !== null) claimedId = id;
			return id;
		},
	};
	const paneSave = async (): Promise<void> => {
		if (openPdf && paneHolds) await store.saveNow(openPdf.pageId, paneHolds);
	};
	return { disk, store, host, asked, calls, look, paneSave };
}

export async function replaceWritesNothing(mod: ReplaceModule, row: FoundRow, r: Rig): Promise<ReplaceResult> {
	const before = snapshot(r.disk);
	const logAt = r.disk.log.length;
	const result = await mod.replaceRow(row, r.host);
	expect(result.replaced, "refused").toBe(false);
	expect(r.disk.log.slice(logAt), "nothing written, renamed or deleted").toEqual([]);
	expect(snapshot(r.disk), "the disk is as it was").toEqual(before);
	return result;
}

export interface FileSays {
	pageId?: string;
	strokes?: { id: string }[];
	textBoxes?: { id: string }[];
	images?: { id: string }[];
	pdfPaths?: string[];
}

export function pageIn(disk: ReplaceDisk, path: string): FileSays {
	const text = disk.files.get(path);
	expect(text, `a file at ${path}`).toBeDefined();
	return JSON.parse(text ?? "{}") as FileSays;
}

export function strokesIn(disk: ReplaceDisk, path: string): string[] {
	return (pageIn(disk, path).strokes ?? []).map((s) => s.id);
}

export function idIn(disk: ReplaceDisk, path: string): string {
	return pageIn(disk, path).pageId ?? "";
}

export function added(disk: ReplaceDisk, before: string[]): string[] {
	return [...disk.files.keys()].filter((p) => !before.includes(p)).sort();
}

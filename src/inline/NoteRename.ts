import type { InkOverlayPlugin } from "./InkOverlay";
import type { InlineInkStore } from "./InlineInkStore";

interface NoteIndex {
	handleRename(from: string, to: string): void;
}

const pending = new WeakMap<NoteIndex, Map<string, string>>();

function expectCallback(index: NoteIndex, from: string, to: string): void {
	let moves = pending.get(index);
	if (!moves) pending.set(index, moves = new Map<string, string>());
	moves.set(to, from);
}

export function moveBeforeVault(from: string, to: string, ...indices: NoteIndex[]): void {
	for (const index of indices) {
		index.handleRename(from, to);
		expectCallback(index, from, to);
	}
}

type LivePanes = ReadonlySet<InkOverlayPlugin>;
const owners = new WeakMap<NoteIndex, { panes: LivePanes; views: NoteIndex[] }>();

export function watchNoteOwners(store: NoteIndex, panes: LivePanes, room: NoteIndex, cameras: NoteIndex): void {
	if (!owners.has(store)) owners.set(store, { panes, views: [room, cameras] });
}

export function stillOccupied(store: NoteIndex, from: string, to: string, identity: symbol): boolean {
	const live = owners.get(store);
	if (!live) return false;
	for (const pane of live.panes) {
		const opening = pane.inkOpening;
		if (!pane.container || pane.retiring || opening?.identity !== identity) continue;
		const original = opening.file;
		const current = pane.currentFile();
		if (original && typeof original === "object" && "path" in original && original.path === to &&
			current != null && current !== original && pane.filePath() === from) {
			for (const index of live.views) expectCallback(index, from, to);
			return true;
		}
	}
	return false;
}

export function unownedStrokeNames(pane: InkOverlayPlugin, store: InlineInkStore): string[] | null {
	const opening = pane.inkOpening;
	const file = opening?.file as { path?: string } | null | undefined;
	if (!opening || !file?.path || !store.host?.prepareExternalAdoption) return null;
	const shown = pane.currentFile(), old = pane.filePath();
	if (shown == null || shown === file || !old) return null;
	const own = store.pathForHistoryIdentity(opening.identity);
	const record = own === null ? undefined : store.byPath.get(own);
	if (!record || record.pageId || record.claimInFlight) return null;
	const there = store.byPath.get(file.path);
	if (!there || there === record || !there.pageId) return null;
	return [file.path, old];
}

export function alreadyMoved(index: NoteIndex, from: string, to: string): boolean {
	const moves = pending.get(index);
	if (!moves || moves.get(to) !== from) return false;
	moves.delete(to);
	return true;
}

const departures = new WeakMap<object, { from: string; identity: symbol }>();

export function rememberDeparture(file: object, from: string, identity: symbol): void {
	departures.set(file, { from, identity });
}

export function acknowledgeDeparture(file: object, from: string, current?: symbol): boolean {
	const left = departures.get(file);
	if (!left || left.from !== from) return false;
	departures.delete(file);
	return left.identity !== current;
}

export function forgetMove(index: NoteIndex, path?: string): void {
	if (path === undefined) pending.delete(index);
	else pending.get(index)?.delete(path);
}

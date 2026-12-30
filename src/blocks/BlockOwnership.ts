import type { StateCommand, StateEffectType } from "@codemirror/state";
import type { InkOp } from "../inline/InkHistory";
import { noteIdOfBlock } from "./BlockIdentity";

export interface BlockOwners {
	censusDone(): boolean;
	noteIdOf(notePath: string): string | null;
	knownOwner(noteId: string, notePath: string): boolean;
	duplicateLocked(notePath: string): boolean;
	onChange(run: () => void): () => void;
	noteUnread?(notePath: string): boolean;
	onNoteRead?(run: (notePath: string) => void): () => void;
}

export function blockHeldAway(
	pageId: string,
	sourcePath: string,
	noteFor: ((noteId: string) => string | null) | undefined,
	owners: BlockOwners | undefined
): boolean {
	const id = noteIdOfBlock(pageId);
	return id === null || !holdsBlocks(id, sourcePath, noteFor, owners);
}

export function holdsBlocks(
	id: string,
	sourcePath: string,
	noteFor: ((noteId: string) => string | null) | undefined,
	owners: BlockOwners | undefined
): boolean {
	if (!sourcePath || owners?.duplicateLocked(sourcePath)) return false;
	if (owners) {
		const current = owners.noteIdOf(sourcePath);
		if (current !== id) return false;
		if (!owners.censusDone()) return current === id && owners.knownOwner(id, sourcePath);
	}
	return noteFor?.(id) === sourcePath;
}

export function ledgerAlone(sourcePath: string, owners: BlockOwners | undefined): boolean {
	return !!owners?.censusDone() && owners.noteUnread?.(sourcePath) === true && owners.noteIdOf(sourcePath) === null;
}

export function blockDrawnAway(
	pageId: string,
	sourcePath: string,
	noteFor: ((noteId: string) => string | null) | undefined,
	owners: BlockOwners | undefined
): boolean {
	if (!blockHeldAway(pageId, sourcePath, noteFor, owners)) return false;
	const id = noteIdOfBlock(pageId);
	return id === null || !ledgerAlone(sourcePath, owners) || owners?.duplicateLocked(sourcePath) !== false || noteFor?.(id) !== sourcePath;
}

type BlockPermission = (pageId: string, sourcePath: string | undefined) => boolean;
let permission: BlockPermission | undefined;
let waitForBlock: ((op: InkOp) => boolean) | undefined;
let hasNote: ((path: string) => boolean) | undefined;

export function canTakeNoteInk(path: string): boolean {
	return hasNote?.(path) ?? true;
}

export function runBlockHistory(
	view: Parameters<StateCommand>[0],
	command: StateCommand,
	effect: StateEffectType<InkOp>,
	keyboard = false
): boolean {
	let handled = false;
	command({
		state: view.state,
		dispatch(tr) {
			const blocks = tr.effects.flatMap(e => e.is(effect) && e.value.path === e.value.pageId &&
				noteIdOfBlock(e.value.path) ? [e.value] : []);
			if (keyboard && !blocks.length) return;
			handled = true;
			if (blocks.some(op => waitForBlock?.(op))) return;
			view.dispatch(tr);
		},
	});
	return handled;
}

export function bindBlockPermission(
	check: BlockPermission,
	wait?: (op: InkOp) => boolean,
	present?: (path: string) => boolean,
	unread?: (pageId: string, sourcePath: string) => boolean
): () => void {
	permission = check;
	waitForBlock = wait;
	hasNote = present;
	ownerUnread = unread;
	return () => {
		if (permission === check) clearBlockPermission();
	};
}

export function mayWriteBlock(pageId: string, sourcePath: string | undefined): boolean {
	return permission?.(pageId, sourcePath) === true;
}

let ownerUnread: ((pageId: string, sourcePath: string) => boolean) | undefined;

export function blockOwnerUnread(pageId: string, sourcePath: string | undefined): boolean {
	return sourcePath !== undefined && ownerUnread?.(pageId, sourcePath) === true;
}

export function clearBlockPermission(): void {
	permission = undefined;
	waitForBlock = undefined;
	hasNote = undefined;
	ownerUnread = undefined;
}

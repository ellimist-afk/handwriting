import { Notice, Platform, TFile, type WorkspaceLeaf } from "obsidian";
import { runGatedCommand } from "../CommandPaletteSplit";
import { installMethods } from "../inline/InstallMethods";
import { RECYCLE_GRACE_MS } from "../ink/RecycleOnDelete";
import type { InkStroke } from "../ink/Stroke";
import type { PdfRestoreGuard } from "../persistence/ForkResolution";
import { emptyPage, parsePage, serializePage, type PageData } from "../model/PageData";
import { InkFolderListingFailed } from "../persistence/InkFolder";
import { calibrationStrokes } from "./PdfCalibration";
import { readPdfHead, type HeadSource, type RangedHandle } from "./PdfHead";
import { chooseInstance, familiesToReadForOpen, familyOf, followsAfterWait, mayPairOnOpen, nextInstanceId, pdfInkIdFromHead, type FreshPaths, type InstanceClaim, type WaitingDeletion } from "./PdfIdentity";
import { takeBack, type TakeBackPlaces, type TakeBackSession } from "./PdfTakeBack";
import { setViewTurnSource } from "./PdfInkBand";
import { readPdfPageText, setPdfTextSource } from "./PdfTextHighlight";
import { PdfInkController } from "./PdfInkController";
import { holdHistory, releaseHistory } from "./PdfInkCommit";
import { applyOp } from "./PdfInkHistory";
import type { LeaveTie, PdfDeleteContext } from "./PdfInkStore";
import { readPdfPageSize, readViewTurn } from "./PdfViewerProbe";
import { landWaitingPastes, setPdfPageSizeSource } from "./PdfInkSelection";
import { runDetached } from "../util/Detached";
import type { HandwritingPlugin } from "../main";
import { tl } from "../i18n/tl";

declare module "../main" {
	interface HandwritingPlugin {
		syncPdfControllers(): void;
		releasePdfId(id: string): void;
		schedulePdfModified(path: string, panes?: ReadonlySet<HTMLElement>): void;
		movePdfModifiedOnRename(oldPath: string, newPath: string): void;
		onPdfModified(path: string, panes?: ReadonlySet<HTMLElement> | null): Promise<void>;
		resolvePdfId(leaf: WorkspaceLeaf, root: HTMLElement, controller: PdfInkController, carryOld?: boolean, chain?: readonly string[]): Promise<void>;
		carryFromOldContent(family: string, path: string, now: string, current: () => boolean, skip?: readonly string[]): Promise<boolean | "kept" | "none" | "unlisted" | "refused">;
		pdfCarryOwed?: Set<string>;
		pdfOpeningCarry?: Map<string, Promise<void>>;
		pdfHeadSource(file: TFile): HeadSource;
		movePdfClaimOnRename(file: TFile, oldPath: string): Promise<void>;
		movePdfClaimsBesidePane(file: TFile, oldPath: string, atRename: object | undefined, owed?: ReadonlySet<string>): Promise<void>;
		pdfRenamedWithPane(file: TFile, oldPath: string, atRename: object | undefined): void;
		notePdfPaneRenamed(root: HTMLElement, oldPath: string, deletion: object | undefined, moved: string | undefined): void;
		pdfIdForPath(path: string): string | null;
		pdfPaneHoldsClaim(path: string): boolean;
		pdfInkSnapshot(id: string): string | null;
		pdfInkOwedWith(path: string, id: string): { id: string; keep: string[] | null; reachedIf?: (claims: readonly string[]) => boolean }[];
		pdfControllerWithSelection(path: string): PdfInkController | null;
		pdfDeleteContext(): PdfDeleteContext;
		attachPdfPendingDeletes(): void;
		moveBlankPanes(path: string, id: string): void;
		pdfRestoreGuard(id: string, chosen: PageData, livePath: string): Promise<PdfRestoreGuard | undefined>;
		pairedInkLeaves(id: string, path: string, from: string): Promise<void>;
		pdfOwedFirst?(path: string, root: HTMLElement, family: string, candidates: InstanceClaim[]): void;
		pdfLeaving?(id: string): boolean;
		pdfLeftForTrash?(id: string): boolean;
		pdfTakeBackOnOpen?(root: HTMLElement, path: string, family: string, fresh: string, candidates: readonly InstanceClaim[], current: () => boolean, hold: { id: string; path: string }, byteLength?: number): Promise<{ id: string; taken: boolean; from?: readonly string[] } | undefined>;
		pdfTakeBackWait?(path: string): Promise<string[]> | undefined;
		pdfHearTakeBacks?(root: HTMLElement, path: string | null): void;
		pdfHeardTakeBacks?(root: HTMLElement, path: string): string[];
	}
}

const PDF_PENDING_DELETES_KEY = "handwriting-pdf-pending-deletes";
const PDF_OWED_LEAVES_KEY = "handwriting-pdf-owed-leaves";

const PDF_MODIFY_SETTLE_MS = 1_000;
const CARRIED_NOTICE = tl("Handwriting: this PDF changed on disk. Your ink was carried over to its new version.");
const KEPT_NOTICE = tl("Handwriting: this PDF changed on disk. Ink drawn before the change is kept in its old ink file; new ink goes to a new one.");
const carriedInto = new WeakMap<HandwritingPlugin, Map<string, Set<string>>>();
const carriedLinks = new WeakMap<HandwritingPlugin, Map<string, Set<string>>>();
interface Identifying { opening: boolean; fresh?: string; chain?: readonly string[]; said?: boolean; renamed?: PaneRenamed }
interface PaneRenamed { from: string; deletion: object | undefined; moved: Set<string> }
const identifying = new WeakMap<HTMLElement, Identifying>();
interface Carry { was: string; strokes: readonly InkStroke[]; from: PageData | null; sound: boolean }
interface Handed { carries: readonly Carry[]; token: object | undefined }
const handedOn = new WeakMap<HandwritingPlugin, WeakMap<HTMLElement, Handed>>();
const noFileAt = new WeakMap<HTMLElement, string>();
const pairMoves = new WeakMap<HandwritingPlugin, Map<string, Map<HTMLElement, { from: string; to: string }>>>();
const changeOwed = new WeakMap<HandwritingPlugin, Map<string, Set<HTMLElement>>>();
interface OwedLeave {
	path: string;
	from: string;
	had?: string[];
	delivered?: string[];
	deliveredLinks?: string[];
	was?: string[];
	keptPaths?: string[];
	foundPaths?: string[];
}

function wasName(
	plugin: HandwritingPlugin,
	id: string,
	leave: OwedLeave | undefined,
	claims: readonly string[]
): { name: string; sure: boolean } | undefined {
	const name = leave?.was?.find((w) => claims.includes(w) && !plugin.pdfStore.claimHeldByDeletion(id, w, leave.path));
	if (leave === undefined || name === undefined) return undefined;
	const vault = plugin.app.vault;
	return { name, sure: vault.getFileByPath(name) === null || vault.getFileByPath(leave.path) !== null };
}
const hadReads = new WeakMap<OwedLeave, Promise<void>>();

async function baseAtLoad(plugin: HandwritingPlugin, id: string, leave: OwedLeave): Promise<string[] | null> {
	for (let pass = 0; pass < 8; pass++) {
		if (plugin.unloaded || plugin.pdfStore.inkReady(id)) break;
		const drained = await plugin.pdfStore.settle();
		if (drained || owedLeaveOf(plugin, id, leave.path, leave.from) !== leave) break;
	}
	if (plugin.unloaded || !plugin.pdfStore.inkReady(id)) return null;
	return (plugin.pdfStore.carrySource(id)?.strokes ?? []).map((s) => s.id);
}

function strokeEntriesOf(plugin: HandwritingPlugin, id: string): PageData | null {
	const base = plugin.pdfStore.carrySource(id);
	if (!base) return null;
	const source = emptyPage(id);
	source.unknownByObject = base.unknownByObject;
	if (base.pdfLinks) source.pdfLinks = base.pdfLinks;
	if (Object.hasOwn(base.unknownTop, "pdfLinks")) source.unknownTop.pdfLinks = base.unknownTop.pdfLinks;
	return source;
}

function owedSource(from: PageData | null, drawn: readonly InkStroke[], delivered?: ReadonlySet<string>, linked?: ReadonlySet<string>): PageData | null {
	if (!from?.pdfLinks) return drawn.length ? from : null;
	const ids = new Set(drawn.map((s) => s.id));
	const pdfLinks = from.pdfLinks.flatMap((link) => {
		if (linked?.has(link.id)) return [];
		const strokeIds = link.strokeIds.filter((id) => ids.has(id) || delivered?.has(id));
		return strokeIds.length ? [{ ...link, strokeIds }] : [];
	});
	return drawn.length || pdfLinks.length ? { ...from, pdfLinks } : null;
}

function hadOnDisk(plugin: HandwritingPlugin, id: string, leave: OwedLeave): void {
	const before = plugin.pdfStore.strokes(id).map((s) => s.id);
	const disk = (async (): Promise<string[] | null> => {
		try {
			const adapter = plugin.app.vault.adapter;
			const final = await plugin.store.resolvePath(id);
			if (!(await adapter.exists(final))) return null;
			const page = parsePage(await adapter.read(final), id);
			return page.damaged ? null : page.data.strokes.map((s) => s.id);
		} catch {
			return null;
		}
	})();
	const read = (async () => {
		const base = await baseAtLoad(plugin, id, leave);
		const held = base ?? (await disk);
		if (held === null || leave.had !== undefined || plugin.unloaded) return;
		leave.had = [...new Set([...held, ...before])];
		if (owedLeaveOf(plugin, id, leave.path, leave.from) === leave) saveOwedLeaves(plugin);
	})();
	hadReads.set(leave, read);
}
const leaveWhenLetGo = new WeakMap<HandwritingPlugin, Map<string, OwedLeave[]>>();
const leavesGone = new WeakMap<HandwritingPlugin, Map<string, OwedLeave[]>>();
const leavesRunning = new WeakMap<HandwritingPlugin, Set<string>>();
const leftForTrash = new WeakMap<HandwritingPlugin, Set<string>>();
const letGoWhileRunning = new WeakMap<HandwritingPlugin, Set<string>>();
const keepFound = new WeakMap<HTMLElement, { id: string; token: object | undefined }>();

const claimMovesWaiting = new WeakMap<HandwritingPlugin, Set<ClaimMove>>();

interface ClaimMove {
	file: TFile;
	oldPath: string;
	family?: string;
	deletionAtRename?: object;
	besidePane?: ReadonlySet<string>;
}

const besidePaneWaiting = new WeakMap<HandwritingPlugin, Map<TFile, { oldPath: string; atRename: object | undefined; owed: ReadonlySet<string> }[]>>();

function owedLeaveInksOff(plugin: HandwritingPlugin, path: string): Set<string> {
	const ids = new Set<string>();
	for (const [found, list] of leaveWhenLetGo.get(plugin) ?? []) {
		for (const o of list) {
			if (o.path !== path) continue;
			ids.add(found);
			ids.add(o.from);
		}
	}
	return ids;
}

function renamedFromWaiting(plugin: HandwritingPlugin, path: string, at: string): boolean {
	for (const move of claimMovesWaiting.get(plugin) ?? []) if (move.oldPath === path && move.file.path === at) return true;
	return false;
}

function movesOnto(plugin: HandwritingPlugin, path: string): { oldPath: string; family: string }[] {
	const out: { oldPath: string; family: string }[] = [];
	for (const move of claimMovesWaiting.get(plugin) ?? []) {
		if (move.file.path === path && move.oldPath !== path && move.family !== undefined) out.push({ oldPath: move.oldPath, family: move.family });
	}
	return out;
}

const owedMovesWaiting = new WeakMap<HandwritingPlugin, Set<{ oldPath: string; at: string; families: readonly string[] }>>();

function owedFamiliesRenamedOff(plugin: HandwritingPlugin, path: string, except?: string): string[] {
	const out: string[] = [];
	for (const move of owedMovesWaiting.get(plugin) ?? []) {
		if (move.oldPath !== path || move.at === path || move.at === except) continue;
		if (plugin.app.vault.getFileByPath(move.at)) out.push(...move.families);
	}
	return out;
}

function familiesRenamedOff(plugin: HandwritingPlugin, path: string, except?: string): string[] {
	const out: string[] = [];
	for (const move of claimMovesWaiting.get(plugin) ?? []) {
		if (move.oldPath !== path || move.family === undefined || move.file.path === path || move.file.path === except) continue;
		if (plugin.app.vault.getFileByPath(move.file.path)) out.push(move.family);
	}
	return [...out, ...owedFamiliesRenamedOff(plugin, path, except)];
}

function owedInksAt(plugin: HandwritingPlugin, path: string, family: string): string[] {
	const ids: string[] = [];
	for (const byId of [leaveWhenLetGo.get(plugin), leavesGone.get(plugin)]) {
		for (const [found, list] of byId ?? []) {
			for (const o of list) if (o.path === path) ids.push(found, o.from);
		}
	}
	return ids.filter((id) => familyOf(id) === family);
}

async function copyInVault(plugin: HandwritingPlugin, file: TFile, family: string, byteLength: number): Promise<boolean> {
	for (const other of plugin.app.vault.getFiles()) {
		if (other.extension !== "pdf" || other.path === file.path) continue;
		const size = (other as { stat?: { size?: number } }).stat?.size;
		if (typeof size === "number" && size !== byteLength) continue;
		try {
			const read = await readPdfHead(plugin.pdfHeadSource(other));
			if ((await pdfInkIdFromHead(read.head, read.byteLength, window.crypto)) === family) return true;
		} catch {
			return true;
		}
	}
	return false;
}

function showsInk(plugin: HandwritingPlugin, id: string): boolean {
	if ([...plugin.pdfIds.values()].includes(id)) return true;
	for (const root of plugin.pdfFiles.keys()) if (keepFound.get(root)?.id === id) return true;
	return false;
}

function saveOwedLeaves(plugin: HandwritingPlugin): void {
	const saved = [...(leaveWhenLetGo.get(plugin) ?? [])].flatMap(([id, list]) =>
		list.map((o) => ({
			id,
			path: o.path,
			from: o.from,
			...(o.had !== undefined ? { had: [...o.had] } : {}),
			...(o.delivered?.length ? { delivered: [...o.delivered] } : {}),
			...(o.deliveredLinks?.length ? { deliveredLinks: [...o.deliveredLinks] } : {}),
			...(o.was !== undefined && o.was.length > 0 ? { was: [...o.was] } : {}),
			...(o.keptPaths !== undefined ? { keptPaths: [...o.keptPaths] } : {}),
			...(o.foundPaths !== undefined ? { foundPaths: [...o.foundPaths] } : {}),
		}))
	);
	plugin.app.saveLocalStorage(PDF_OWED_LEAVES_KEY, saved.length > 0 ? JSON.stringify(saved) : null);
}

function owedLeaveOf(plugin: HandwritingPlugin, id: string, path: string, from: string): OwedLeave | undefined {
	return leaveWhenLetGo.get(plugin)?.get(id)?.find((o) => o.path === path && o.from === from);
}

function leaveRunMoves(plugin: HandwritingPlugin, id: string, name: string): boolean {
	if (plugin.pdfLeaving?.(id) !== true) return false;
	return (leaveWhenLetGo.get(plugin)?.get(id) ?? []).some((o) => o.path === name || o.was?.includes(name) === true);
}

function forgetOwedLeave(plugin: HandwritingPlugin, id: string, path: string, from: string): void {
	const byId = leaveWhenLetGo.get(plugin);
	const list = byId?.get(id);
	if (!byId || !list) return;
	const left = list.filter((o) => !(o.path === path && o.from === from));
	if (left.length === list.length) return;
	if (left.length > 0) byId.set(id, left);
	else byId.delete(id);
	let gone = leavesGone.get(plugin);
	if (!gone) leavesGone.set(plugin, (gone = new Map<string, OwedLeave[]>()));
	gone.set(id, [...(gone.get(id) ?? []).filter((o) => !(o.path === path && o.from === from)), { path, from }]);
	saveOwedLeaves(plugin);
}

function owedLeaveTies(plugin: HandwritingPlugin, id: string, path: string): LeaveTie[] {
	const ties: LeaveTie[] = [];
	for (const [found, list] of leaveWhenLetGo.get(plugin) ?? []) {
		for (const o of list) {
			if (o.path !== path || o.was === undefined || o.was.length === 0) continue;
			if (found === id || o.from === id) ties.push({ found, kept: o.from, was: [...o.was] });
		}
	}
	return ties;
}

function moveLeavesBack(plugin: HandwritingPlugin, id: string, path: string, next: string): void {
	let moved = false;
	for (const [found, list] of leaveWhenLetGo.get(plugin) ?? []) {
		for (const o of list) {
			if (o.path !== path || (found !== id && o.from !== id) || o.was?.includes(next) !== true) continue;
			o.was = [...o.was.filter((p) => p !== path && p !== next), path];
			o.path = next;
			if (o.keptPaths !== undefined) o.keptPaths = o.keptPaths.map((p) => (p === path ? next : p));
			if (o.foundPaths !== undefined) o.foundPaths = o.foundPaths.map((p) => (p === path ? next : p));
			moved = true;
		}
	}
	if (moved) saveOwedLeaves(plugin);
}

function owedLeavesOff(plugin: HandwritingPlugin, path: string): { found: string; kept: string }[] {
	const out: { found: string; kept: string }[] = [];
	for (const [found, list] of leaveWhenLetGo.get(plugin) ?? []) for (const o of list) if (o.path === path) out.push({ found, kept: o.from });
	return out;
}

function leaveFollowedOnto(plugin: HandwritingPlugin, found: string, kept: string, path: string, next: string): void {
	const o = owedLeaveOf(plugin, found, path, kept);
	if (o === undefined || owedLeaveOf(plugin, found, next, kept) !== undefined) return;
	o.was = [...(o.was ?? []).filter((p) => p !== path && p !== next), path];
	o.path = next;
	if (o.keptPaths !== undefined) o.keptPaths = o.keptPaths.map((p) => (p === path ? next : p));
	if (o.foundPaths !== undefined) o.foundPaths = o.foundPaths.map((p) => (p === path ? next : p));
	saveOwedLeaves(plugin);
	let followed = followedOnto.get(plugin);
	if (!followed) followedOnto.set(plugin, (followed = new Set<string>()));
	followed.add(found);
}

const followedOnto = new WeakMap<HandwritingPlugin, Set<string>>();

function foundLeavingWith(plugin: HandwritingPlugin, kept: string): string[] {
	const waiting = plugin.pdfStore.pendingClaims();
	const ids: string[] = [];
	for (const [found, list] of leaveWhenLetGo.get(plugin) ?? []) {
		if (found !== kept && list.some((o) => o.from === kept && waiting.has(o.path))) ids.push(found);
	}
	return ids;
}

function restoreOwedLeaves(plugin: HandwritingPlugin): void {
	let raw = plugin.app.loadLocalStorage(PDF_OWED_LEAVES_KEY) as unknown;
	try {
		if (typeof raw === "string") raw = JSON.parse(raw);
	} catch {
		raw = null;
	}
	if (!Array.isArray(raw)) return;
	let byId = leaveWhenLetGo.get(plugin);
	for (const entry of raw as unknown[]) {
		const e = entry as Partial<Record<keyof OwedLeave | "id", unknown>> | null;
		if (typeof e?.id !== "string" || typeof e.path !== "string" || typeof e.from !== "string") continue;
		if (!byId) leaveWhenLetGo.set(plugin, (byId = new Map<string, OwedLeave[]>()));
		const list = byId.get(e.id) ?? [];
		if (list.some((o) => o.path === e.path && o.from === e.from)) continue;
		const strings = (a: unknown): string[] | undefined => (Array.isArray(a) ? a.filter((s): s is string => typeof s === "string") : undefined);
		const had = strings(e.had);
		const excluded = new Set(had);
		const delivered = strings(e.delivered)?.filter(id => excluded.has(id));
		const deliveredLinks = strings(e.deliveredLinks);
		const was = strings(e.was) ?? [];
		const keptPaths = strings(e.keptPaths);
		const foundPaths = strings(e.foundPaths);
		list.push({
			path: e.path,
			from: e.from,
			...(had !== undefined ? { had } : {}),
			...(delivered?.length ? { delivered } : {}),
			...(deliveredLinks?.length ? { deliveredLinks } : {}),
			...(was.length > 0 ? { was } : {}),
			...(keptPaths !== undefined ? { keptPaths } : {}),
			...(foundPaths !== undefined ? { foundPaths } : {}),
		});
		byId.set(e.id, list);
	}
	for (const id of [...(byId?.keys() ?? [])]) plugin.releasePdfId(id);
}

const letGoAtLayout = new WeakMap<HandwritingPlugin, Set<string>>();

function waitedForLayout(plugin: HandwritingPlugin, id: string): boolean {
	if (!plugin.pdfStore.waitsForLayout() || plugin.app.workspace.layoutReady) return false;
	const ids = letGoAtLayout.get(plugin);
	if (ids) {
		ids.add(id);
		return true;
	}
	const waiting = new Set<string>([id]);
	letGoAtLayout.set(plugin, waiting);
	plugin.pdfStore.whenLayoutReady(() => {
		letGoAtLayout.delete(plugin);
		if (plugin.unloaded) return;
		for (const each of waiting) plugin.releasePdfId(each);
	});
	return true;
}

function takeBackPlaces(plugin: HandwritingPlugin): TakeBackPlaces {
	return { folders: plugin.store.inkFolders(), trashDirIn: (f) => plugin.store.trashDirIn(f), pathIn: (f, id) => plugin.store.pathIn(f, id) };
}

function takeBackSession(
	plugin: HandwritingPlugin,
	root: HTMLElement,
	path: string,
	fresh: string,
	ready: () => boolean,
	family: string,
	ends: (() => void)[],
	candidates: readonly InstanceClaim[],
	byteLength?: number
): TakeBackSession {
	const resolving = (plugin.pdfResolving ??= new Map<HTMLElement, { id: string; path: string }>());
	const mine = new Set<HTMLElement>([root]);
	const opened = plugin.app.vault.getFileByPath(path);
	return {
		held: (id) =>
			[...plugin.pdfFiles].some(([r, at]) => r !== root && at === path && (plugin.pdfIds.has(r) || identifying.get(r)?.opening === false)) ||
			[...plugin.pdfIds].some(([r, i]) => r !== root && (i === id || i === fresh)) ||
			[...resolving].some(([r, v]) => !mine.has(r) && (v.id === id || v.id === fresh || (plugin.pdfFiles.get(r) ?? v.path) === path)) ||
			plugin.pdfStore.claimedInstances((i) => i === id).some((c) => c.paths.some((p) => p !== path)),
		leftThisSession: (id) => plugin.pdfLeftForTrash?.(id) === true || plugin.pdfLeaving?.(id) === true,
		heldElsewhere: (id, paths) => {
			const held = plugin.pdfStore.claimedInstances((i) => i !== id);
			const ids = new Set(held.map((c) => c.id));
			const listed = candidates.filter((c) => c.id !== id && !ids.has(c.id));
			return paths.filter((p) => p !== path && (held.some((c) => c.paths.includes(p)) || listed.some((c) => c.paths.includes(p))));
		},
		reserve: (id) => {
			const key = {} as HTMLElement;
			const entry = { id, path };
			mine.add(key);
			resolving.set(key, entry);
			ends.push(() => {
				if (resolving.get(key) === entry) resolving.delete(key);
				mine.delete(key);
			});
			return () => {};
		},
		ready,
		newNameFor: (id, claims) =>
			followsAfterWait(
				id,
				claims,
				plugin.pdfFiles.get(root) ?? path,
				(p) => plugin.app.vault.getFileByPath(p) !== null,
				plugin.pdfStore.endedDeletions(),
				(p) => plugin.pdfStore.deletionAt(p) !== undefined
			),
		copies: async () => {
			if (!opened || byteLength === undefined) return () => true;
			const statOf = (f: TFile) => (f as { stat?: { size?: number; mtime?: number } }).stat;
			const mayBe = (f: TFile) => {
				const size = statOf(f)?.size;
				return f.extension === "pdf" && f !== opened && (typeof size !== "number" || size === byteLength);
			};
			const seen = new Map<TFile, number | undefined>();
			for (const f of plugin.app.vault.getFiles()) if (mayBe(f)) seen.set(f, statOf(f)?.mtime);
			if (await copyInVault(plugin, opened, family, byteLength)) return () => true;
			return () => plugin.app.vault.getFiles().some((f) => mayBe(f) && (!seen.has(f) || seen.get(f) !== statOf(f)?.mtime));
		},
	};
}

const takingBack = new WeakMap<HandwritingPlugin, Map<string, Promise<string[]>>>();

const hearingTakeBacks = new WeakMap<HTMLElement, { path: string; ids: string[] }>();

function takeBackRuns(plugin: HandwritingPlugin, path: string): (taken?: string) => void {
	let byPath = takingBack.get(plugin);
	if (!byPath) takingBack.set(plugin, (byPath = new Map<string, Promise<string[]>>()));
	let end: (ids: string[]) => void = () => {};
	const mine = new Promise<string[]>((done) => (end = done));
	const before = byPath.get(path);
	const all = before ? Promise.all([before, mine]).then(([a, b]) => [...a, ...b]) : mine;
	byPath.set(path, all);
	return (taken) => {
		end(taken === undefined ? [] : [taken]);
		if (byPath.get(path) === all) byPath.delete(path);
		if (taken === undefined) return;
		for (const [root, at] of plugin.pdfFiles) {
			const heard = hearingTakeBacks.get(root);
			if (at === path && heard?.path === path) heard.ids.push(taken);
		}
	};
}

function takenIds(plugin: HandwritingPlugin, root: HTMLElement, family: string, candidates: readonly InstanceClaim[], live: string): string[] {
	const opening = [...(plugin.pdfResolving ?? [])].filter(([r, v]) => r !== root && familyOf(v.id) === family).map(([, v]) => v.id);
	return [...candidates.map((c) => c.id), ...plugin.pdfStore.claimedInstances((i) => familyOf(i) === family).map((c) => c.id), ...opening, live];
}

const claimMoves = new WeakMap<HandwritingPlugin, { tail: Promise<unknown>; waiting: number; release: Set<string> }>();

function moveOwedClaims(
	plugin: HandwritingPlugin,
	leaves: readonly { id: string; from: string }[],
	oldPath: string,
	newPath: string,
	atRename: object | undefined
): Promise<void> {
	let line = claimMoves.get(plugin);
	if (!line) claimMoves.set(plugin, (line = { tail: Promise.resolve(), waiting: 0, release: new Set<string>() }));
	const mine = line;
	mine.waiting++;
	const owed = owedMovesWaiting.get(plugin) ?? new Set();
	owedMovesWaiting.set(plugin, owed);
	const waits = { oldPath, at: newPath, families: [...new Set(leaves.flatMap((l) => [familyOf(l.from), familyOf(l.id)]))] };
	owed.add(waits);
	const run = mine.tail
		.then(() => moveClaimsOnce(plugin, leaves, oldPath, newPath, mine.release, atRename))
		.finally(() => {
			owed.delete(waits);
			if (--mine.waiting > 0 || plugin.unloaded) return;
			const ids = [...mine.release];
			mine.release.clear();
			for (const id of ids) plugin.releasePdfId(id);
		});
	mine.tail = run.catch(() => undefined);
	return run;
}

async function moveClaimsOnce(
	plugin: HandwritingPlugin,
	leaves: readonly { id: string; from: string }[],
	oldPath: string,
	newPath: string,
	release: Set<string>,
	atRename: object | undefined
): Promise<void> {
	const heldPaths = (id: string) => plugin.pdfStore.claimedInstances((i) => i === id)[0]?.paths;
	const later = (): boolean => {
		const now = plugin.pdfStore.deletionAt(oldPath);
		return now !== undefined && now !== atRename;
	};
	try {
		for (const id of new Set(leaves.flatMap((l) => [l.from, l.id]))) {
			const claimed = heldPaths(id) ?? (await plugin.store.readPdfPaths(id));
			if (plugin.unloaded) return;
			if (!claimed?.includes(oldPath)) continue;
			if (plugin.pdfStore.claimHeldByDeletion(id, oldPath, newPath)) continue;
			release.add(id);
			if (!(await readied(plugin, id))) continue;
			if (heldPaths(id)?.includes(oldPath)) plugin.pdfStore.renamePath(id, oldPath, newPath, later());
		}
	} finally {
		for (const l of leaves) release.add(l.id);
	}
}

async function readied(plugin: HandwritingPlugin, id: string): Promise<boolean> {
	await plugin.pdfStore.ensureLoaded(id);
	if (!plugin.pdfStore.inkReady(id) && !plugin.unloaded) await plugin.pdfStore.settle();
	return !plugin.unloaded && plugin.pdfStore.inkReady(id);
}

function leaveMovedTo(
	plugin: HandwritingPlugin,
	leave: OwedLeave,
	path: string,
	keptNow: readonly string[],
	foundNow: readonly string[]
): { to: string } | "gone" | "unsure" {
	const keptLeft = !keptNow.includes(path);
	const foundLeft = !foundNow.includes(path);
	const atOwe = new Set([...(leave.keptPaths ?? []), ...(leave.foundPaths ?? [])]);
	const fresh = (now: readonly string[]) => now.filter((p) => !atOwe.has(p));
	const isFile = (p: string) => plugin.app.vault.getFileByPath(p) !== null;
	const pathThere = isFile(path);
	const one = (moved: readonly string[]): { to: string } | "unsure" => {
		const to = moved[0];
		return moved.length === 1 && to !== undefined && isFile(to) ? { to } : "unsure";
	};
	if (!keptLeft) {
		if (pathThere || leave.foundPaths === undefined) return "gone";
		const moved = fresh(foundNow);
		return moved.length === 0 ? "gone" : one(moved);
	}
	if (leave.keptPaths === undefined || pathThere) return "unsure";
	const keptMoved = fresh(keptNow);
	if (!foundLeft) return one(keptMoved);
	if (leave.foundPaths === undefined) return "unsure";
	const foundMoved = fresh(foundNow);
	if (keptMoved.length === 0 && foundMoved.length === 0) return "gone";
	if (keptMoved.length !== 1 || foundMoved.length !== 1 || keptMoved[0] !== foundMoved[0]) return "unsure";
	return one(keptMoved);
}

function leaveRunMovesTo(
	plugin: HandwritingPlugin,
	found: string,
	o: OwedLeave,
	keptNow: readonly string[],
	foundNow: readonly string[]
): string | undefined {
	const movedOnto = (claims: readonly string[], name: string): string[] => [...claims.filter((p) => p !== name && p !== o.path), o.path];
	let kept: readonly string[] = keptNow;
	const was = wasName(plugin, o.from, o, kept);
	if (was !== undefined && !was.sure && !kept.includes(o.path)) return undefined;
	if (was?.sure === true) kept = movedOnto(kept, was.name);
	if (!kept.includes(o.path) && o.keptPaths === undefined) return undefined;
	let foundAt: readonly string[] = foundNow;
	const idWas = foundAt.includes(o.path) ? undefined : wasName(plugin, found, o, foundAt);
	if (idWas !== undefined && !idWas.sure) return undefined;
	if (idWas !== undefined) foundAt = movedOnto(foundAt, idWas.name);
	if (kept.includes(o.path) && foundAt.includes(o.path)) return undefined;
	const moved = leaveMovedTo(plugin, o, o.path, kept, foundAt);
	return typeof moved === "object" ? moved.to : undefined;
}

function withClaims(claims: ReadonlyMap<string, readonly string[]>, candidates: readonly InstanceClaim[]): Map<string, string[]> {
	const out = new Map([...claims].map(([id, paths]) => [id, [...paths]]));
	for (const c of candidates) out.set(c.id, [...new Set([...(out.get(c.id) ?? []), ...c.paths])]);
	return out;
}

interface NodeFileHandle {
	read(
		buffer: Uint8Array,
		offset: number,
		length: number,
		position: number
	): Promise<{ bytesRead: number }>;
	stat(): Promise<{ size: number }>;
	close(): Promise<void>;
}

async function openRangedFile(fullPath: string): Promise<RangedHandle> {
	const w = window as { require?: (mod: string) => unknown };
	if (typeof w.require !== "function") throw new Error("no require: not an Electron renderer");
	const fs = w.require("fs") as { promises: { open(p: string, flags: string): Promise<NodeFileHandle> } };
	const handle = await fs.promises.open(fullPath, "r");
	return {
		read: async (into, at) => (await handle.read(into, 0, into.length, at)).bytesRead,
		size: async () => Number((await handle.stat()).size),
		close: () => handle.close(),
	};
}

	function syncPdfControllers(this: HandwritingPlugin): void {
		const seen = new Set<HTMLElement>();
		for (const leaf of this.app.workspace.getLeavesOfType("pdf")) {
			const root = (leaf.view as unknown as { containerEl?: HTMLElement }).containerEl;
			if (!root) continue;
			seen.add(root);
			const path = (leaf.view as unknown as { file?: TFile }).file?.path ?? "";
			const existing = this.pdfInk.get(root);
			if (existing) {
				if (path !== "" && noFileAt.get(root) === path && this.pdfFiles.get(root) === path) {
					noFileAt.delete(root);
					this.schedulePdfModified(path, new Set([root]));
				}
				if (path !== "" && this.pdfFiles.get(root) !== path) {
					noFileAt.delete(root);
					landWaitingPastes(existing, false);
					this.pdfFiles.set(root, path);
					const was = this.pdfIds.get(root);
					this.pdfIds.delete(root);
					existing.forgetHistory();
					releaseHistory(existing);
					if (was) this.releasePdfId(was);
					runDetached(this.resolvePdfId(leaf, root, existing), "identify a pdf for ink", () =>
						new Notice(tl("Handwriting: could not identify this PDF - ink is disabled for it. Reopening the file retries."))
					);
				}
				continue;
			}
			this.pdfFiles.set(root, path);
			const win = root.ownerDocument.defaultView ?? window;
			const controller: PdfInkController = new PdfInkController(
				root,
				win,
				(page) => {
					if (this.pdfCalibration) return calibrationStrokes(page);
					const id = this.pdfIds.get(root);
					return id ? this.pdfStore.strokesOnPage(id, page) : [];
				},
				() => this.pdfIds.get(root) ?? null,
				() => {
					if (this.pdfCalibration) return [];
					const id = this.pdfIds.get(root);
					return id ? this.pdfStore.strokes(id) : [];
				},
				(op, mode, sources) => {
					const id = op.path;
					if (!id) return;
					if (mode === "live-page") {
						this.pdfStore.applyLivePage(id, op, sources);
						return;
					}
					const next = applyOp(this.pdfStore.strokes(id), op);
					if (mode === "live") {
						this.pdfStore.replaceAllLive(id, next);
						return;
					}
					this.pdfStore.trackLinkOp(op);
					this.pdfStore.replaceAll(id, next);
					for (const [otherRoot, other] of this.pdfInk) {
						if (otherRoot === root) continue;
						if (this.pdfIds.get(otherRoot) !== id) continue;
						if (!other.idle) continue;
						other.refresh();
					}
				},
				(commandId) => {
					if (runGatedCommand(commandId)) return;
					const commands = (this.app as unknown as {
						commands?: { executeCommandById(id: string): void };
					}).commands;
					if (typeof commands?.executeCommandById === "function") {
						commands.executeCommandById(commandId);
					}
				},
				(message) => {
					new Notice(message);
				},
				(id) => {
					this.pdfStore.save(id);
					if (this.pdfInk.size < 2) return;
					for (const [otherRoot, other] of this.pdfInk) {
						if (otherRoot === root || this.pdfIds.get(otherRoot) !== id || !other.idle) continue;
						other.refresh();
					}
				},
				() => this.pdfCalibration,
				() => this.settings.inkPdfColorMode,
				() => {
					const id = this.pdfIds.get(root);
					return id !== undefined && this.pdfStore.inkReady(id);
				},
				() => {
					const here = this.pdfFiles.get(root);
					if (here === undefined) return false;
					for (const [other, at] of this.pdfFiles) {
						const mark = at === here ? identifying.get(other) : undefined;
						if (mark?.opening === true && mark.fresh !== undefined) return true;
					}
					return false;
				},
				() => this.pdfFiles.get(root) || null,
				() => {
					if (this.unloaded || this.pdfInk.get(root) !== controller) return null;
					return {
						app: this.app,
						store: this.pdfStore,
						renames: this.settings.linkRenames,
						refreshPeers: (id) => {
							for (const [pane, peer] of this.pdfInk) {
								if (pane !== root && this.pdfIds.get(pane) === id && peer.idle) peer.refresh();
							}
						},
					};
				}
			);
			setViewTurnSource(controller, () => readViewTurn(leaf.view, root));
			setPdfTextSource(controller, (page) => readPdfPageText(leaf.view, root, page));
			setPdfPageSizeSource(controller, (page) => readPdfPageSize(leaf.view, root, page));
			controller.unknownTool = (sid) => {
				const id = this.pdfIds.get(root);
				return id !== undefined && this.pdfStore.carrySource(id)?.unknownByObject?.[sid]?.tool !== undefined;
			};
			controller.mount();
			this.pdfInk.set(root, controller);
			if ("onWindowMigrated" in root) controller.disposers.push(root.onWindowMigrated((to) => controller.follow(to)));
			runDetached(this.resolvePdfId(leaf, root, controller), "identify a pdf for ink", () =>
				new Notice(tl("Handwriting: could not identify this PDF - ink is disabled for it. Reopening the file retries."))
			);
		}
		for (const [root, controller] of [...this.pdfInk]) {
			if (seen.has(root) && root.isConnected) continue;
			controller.unmount();
			const was = this.pdfIds.get(root);
			this.pdfInk.delete(root);
			this.pdfIds.delete(root);
			this.pdfFiles.delete(root);
			if (was) this.releasePdfId(was);
		}
	}

	function releasePdfId(this: HandwritingPlugin, id: string): void {
		if (showsInk(this, id)) return;
		let running = leavesRunning.get(this);
		if (running?.has(id)) {
			let again = letGoWhileRunning.get(this);
			if (!again) letGoWhileRunning.set(this, (again = new Set()));
			again.add(id);
			return;
		}
		const owed = leaveWhenLetGo.get(this)?.get(id);
		if (owed !== undefined && owed.length > 0) {
			if (waitedForLayout(this, id)) return;
			if (!running) leavesRunning.set(this, (running = new Set()));
			running.add(id);
			const mine = running;
			runDetached(
				(async () => {
					try {
						for (const o of [...owed]) {
							if (this.unloaded) return;
							try {
								await this.pairedInkLeaves(id, o.path, o.from);
							} catch (err) {
								console.error(`[handwriting] ${id} could not leave ${o.path} yet; it is tried again later`, err);
							}
						}
					} finally {
						mine.delete(id);
					}
					if (this.unloaded) return;
					if (letGoWhileRunning.get(this)?.delete(id) === true) return this.releasePdfId(id);
					releaseRecord(this, id);
				})(),
				`take ${id} off the paths it was to leave, no pane showing it`
			);
			return;
		}
		releaseRecord(this, id);
	}

	function releaseRecord(plugin: HandwritingPlugin, id: string): void {
		if ([...plugin.pdfIds.values()].includes(id)) return;
		const generation = plugin.pdfStore.generation(id);
		if (generation === null) return;
		runDetached(
			(async () => {
				await plugin.pdfStore.settle();
				if (!(await plugin.store.flushPage(id))) return;
				if ([...plugin.pdfIds.values()].includes(id)) return;
				plugin.pdfStore.forgetIfUnchanged(id, generation);
			})(),
			"forget a closed pdf's ink record"
		);
	}

	function schedulePdfModified(this: HandwritingPlugin, path: string, panes?: ReadonlySet<HTMLElement>): void {
		const timers = (this.pdfModifyTimers ??= new Map<string, { timer: number; panes: Set<HTMLElement> | null }>());
		const pending = timers.get(path);
		if (pending !== undefined) window.clearTimeout(pending.timer);
		let waiting: Set<HTMLElement> | null = null;
		if (panes && pending?.panes !== null) waiting = new Set([...(pending?.panes ?? []), ...panes]);
		timers.set(path, {
			timer: window.setTimeout(() => {
				timers.delete(path);
				runDetached(this.onPdfModified(path, waiting), `identify ${path} again after it changed`);
			}, PDF_MODIFY_SETTLE_MS),
			panes: waiting,
		});
	}

	function movePdfModifiedOnRename(this: HandwritingPlugin, oldPath: string, newPath: string): void {
		for (const move of owedMovesWaiting.get(this) ?? []) if (move.at === oldPath) move.at = newPath;
		const renamed: { id: string; from: string }[] = [];
		let claimsMoved = false;
		for (const [id, list] of leaveWhenLetGo.get(this) ?? []) {
			for (const o of list) {
				for (const key of ["keptPaths", "foundPaths"] as const) {
					const paths = o[key];
					if (paths === undefined || !paths.includes(oldPath)) continue;
					o[key] = paths.map((p) => (p === oldPath ? newPath : p));
					claimsMoved = true;
				}
				if (o.path !== oldPath) continue;
				o.was = [...(o.was ?? []).filter((p) => p !== oldPath && p !== newPath), oldPath];
				o.path = newPath;
				renamed.push({ id, from: o.from });
			}
		}
		if (renamed.length > 0 || claimsMoved) saveOwedLeaves(this);
		if (renamed.length > 0 && this.pdfPaneHoldsClaim(newPath)) {
			const atRename = this.pdfStore.deletionAt(oldPath);
			runDetached(moveOwedClaims(this, renamed, oldPath, newPath, atRename), `move the claims of the leaves owed off ${oldPath} to ${newPath}`);
		}
		const moves = pairMoves.get(this);
		const movesThere = moves?.get(oldPath);
		if (moves !== undefined && movesThere !== undefined) {
			moves.delete(oldPath);
			moves.set(newPath, new Map([...(moves.get(newPath) ?? []), ...movesThere]));
		}
		const owed = changeOwed.get(this);
		const owedThere = owed?.get(oldPath);
		if (owed !== undefined && owedThere !== undefined) {
			owed.delete(oldPath);
			owed.set(newPath, new Set([...(owed.get(newPath) ?? []), ...owedThere]));
		}
		const pending = this.pdfModifyTimers?.get(oldPath);
		if (pending === undefined) return;
		window.clearTimeout(pending.timer);
		this.pdfModifyTimers?.delete(oldPath);
		this.schedulePdfModified(newPath, pending.panes ?? undefined);
	}

	async function onPdfModified(this: HandwritingPlugin, path: string, panes?: ReadonlySet<HTMLElement> | null): Promise<void> {
		const resolutions: Promise<void>[] = [];
		const held = new Set<HTMLElement>();
		const again = new Set<HTMLElement>();
		const openings: Identifying[] = [];
		const inked: { root: HTMLElement; mine: Handed }[] = [];
		type OwedCarry = Carry & { owed?: {
			leave: OwedLeave;
			had: readonly string[] | undefined;
			delivered: ReadonlySet<string>;
			deliveredLinks: ReadonlySet<string>;
		} };
		const moves = pairMoves.get(this)?.get(path);
		const owedChange = changeOwed.get(this)?.get(path);
		const changedAgain = new Set<HTMLElement>();
		const leaving = new Set<string>();
		const leave = (move: { from: string; to: string }): void => {
			if (leaving.has(move.to)) return;
			leaving.add(move.to);
			runDetached(this.pairedInkLeaves(move.to, path, move.from), `take ${move.to} off ${path}, drawn on before it moved`);
		};
		let handed = handedOn.get(this);
		if (!handed) handedOn.set(this, (handed = new WeakMap<HTMLElement, Handed>()));
		for (const [root, controller] of this.pdfInk) {
			if (this.pdfFiles.get(root) === path && (!panes || panes.has(root)) && controller.idle) landWaitingPastes(controller, false);
		}
		for (const leaf of this.app.workspace.getLeavesOfType("pdf")) {
			const root = (leaf.view as unknown as { containerEl?: HTMLElement }).containerEl;
			if (!root || this.pdfFiles.get(root) !== path || (panes && !panes.has(root)) || !this.pdfInk.has(root)) continue;
			if (!(leaf.view as unknown as { file?: TFile }).file) continue;
			const move = moves?.get(root);
			if (move !== undefined && move.from === this.pdfIds.get(root) && !this.pdfStore.isEarlyBlank(move.from)) leave(move);
		}
		for (const leaf of this.app.workspace.getLeavesOfType("pdf")) {
			const root = (leaf.view as unknown as { containerEl?: HTMLElement }).containerEl;
			if (!root || this.pdfFiles.get(root) !== path) continue;
			if (panes && !panes.has(root)) continue;
			const controller = this.pdfInk.get(root);
			if (!controller) continue;
			const changed = !panes || owedChange?.delete(root) === true;
			if (!controller.idle) {
				held.add(root);
				again.add(root);
				if (changed) changedAgain.add(root);
				continue;
			}
			if (!(leaf.view as unknown as { file?: TFile }).file) {
				held.add(root);
				if (noFileAt.get(root) !== path) {
					noFileAt.set(root, path);
					again.add(root);
					if (changed) changedAgain.add(root);
				}
				continue;
			}
			noFileAt.delete(root);
			const move = moves?.get(root);
			moves?.delete(root);
			if (move !== undefined && move.from === this.pdfIds.get(root) && !this.pdfStore.isEarlyBlank(move.from)) {
				leave(move);
				if (!changed) continue;
			}
			const mark = identifying.get(root);
			const opening = mark?.opening === true;
			const was = this.pdfIds.get(root);
			const earlier = handed.get(root);
			const carries: OwedCarry[] = earlier !== undefined && earlier.token === this.pdfResolveTokens?.get(root) ? [...earlier.carries] : [];
			const owedHere = was === undefined ? undefined : leaveWhenLetGo.get(this)?.get(was)?.find((o) => o.path === path);
			if (was && this.pdfStore.hasInk(was)) {
				const sound = this.pdfStore.inkReady(was);
				if (owedHere === undefined) carries.push({ was, strokes: this.pdfStore.strokes(was), from: this.pdfStore.carrySource(was), sound });
				else {
					const owed = {
						leave: owedHere,
						had: owedHere.had?.slice(),
						delivered: new Set(owedHere.delivered),
						deliveredLinks: new Set(owedHere.deliveredLinks),
					};
					carries.push({ was, strokes: this.pdfStore.strokes(was), from: strokeEntriesOf(this, was), sound, owed });
				}
			}
			const keeps = owedHere !== undefined;
			if (keeps && was !== undefined) keepFound.set(root, { id: was, token: undefined });
			this.pdfIds.delete(root);
			controller.forgetHistory();
			releaseHistory(controller);
			if (was) this.releasePdfId(was);
			let resolved: Promise<void> = this.resolvePdfId(leaf, root, controller, opening, opening ? [...(mark?.chain ?? []), ...(mark?.fresh !== undefined ? [mark.fresh] : [])] : undefined).catch(() => {
				new Notice(tl("Handwriting: could not identify this PDF - ink is disabled for it. Reopening the file retries."));
			});
			if (keeps && was !== undefined) {
				const kept = { id: was, token: this.pdfResolveTokens?.get(root) };
				keepFound.set(root, kept);
				resolved = resolved.finally(() => {
					if (keepFound.get(root) !== kept) return;
					keepFound.delete(root);
					if (!this.unloaded) this.releasePdfId(kept.id);
				});
			}
			resolutions.push(resolved);
			const started = opening ? identifying.get(root) : undefined;
			if (started) openings.push(started);
			if (carries.length === 0) continue;
			const mine: Handed = { carries, token: this.pdfResolveTokens?.get(root) };
			handed.set(root, mine);
			inked.push({ root, mine });
		}
		for (const [root, move] of moves ?? []) {
			if (root.isConnected && this.pdfFiles.get(root) === path) continue;
			moves?.delete(root);
			leave(move);
		}
		if (moves?.size === 0) pairMoves.get(this)?.delete(path);
		const owedNow = new Set([...(owedChange ?? []), ...changedAgain].filter((root) => root.isConnected && this.pdfFiles.get(root) === path));
		let owedByPath = changeOwed.get(this);
		if (owedNow.size > 0) {
			if (!owedByPath) changeOwed.set(this, (owedByPath = new Map<string, Set<HTMLElement>>()));
			owedByPath.set(path, owedNow);
		} else owedByPath?.delete(path);
		if (again.size > 0) this.schedulePdfModified(path, again);
		if (held.size > 0 && inked.length > 0) {
			const taken = new Set(inked.flatMap(({ mine }) => mine.carries.map((c) => c.was)));
			for (const root of held) {
				const id = this.pdfIds.get(root);
				const controller = this.pdfInk.get(root);
				if (id !== undefined && controller !== undefined && taken.has(id)) holdHistory(controller, id);
			}
		}
		await Promise.all(resolutions);
		const owedCarries = inked
			.filter(({ root, mine }) => handed.get(root) === mine)
			.flatMap(({ mine }) => (mine.carries as readonly OwedCarry[]).flatMap((c) => (c.owed !== undefined ? [c.owed] : [])));
		const keptOnItsOwn = async (id: string): Promise<PageData | null> => {
			const held = this.store.latestUnlanded(id);
			if (held !== null) return { ...held, textBoxes: held.textBoxes.map((t) => ({ ...t })), images: held.images.map((i) => ({ ...i })), strokes: held.strokes.map((s) => ({ ...s, points: s.points.map((p) => ({ ...p })) })) };
			try {
				const adapter = this.app.vault.adapter;
				const final = await this.store.resolvePath(id);
				if (!(await adapter.exists(final))) return null;
				const page = parsePage(await adapter.read(final), id);
				return page.damaged || page.futureVersion !== undefined ? null : page.data;
			} catch {
				return null;
			}
		};
		const keptPages = new Map<string, PageData>();
		for (const { leave } of owedCarries) {
			const reading = hadReads.get(leave);
			if (reading !== undefined) await reading;
		}
		for (const from of new Set(owedCarries.map((o) => o.leave.from))) {
			if (!this.pdfStore.inkReady(from) && this.pdfStore.generation(from) !== null) await this.pdfStore.settle();
			if (this.pdfStore.inkReady(from)) continue;
			const page = await keptOnItsOwn(from);
			if (page !== null) keptPages.set(from, page);
		}
		if (owedCarries.length > 0 && this.unloaded) return;
		const inkBefore = new Map<HTMLElement, { now: string; ink: boolean }>();
		for (const { root, mine } of inked) {
			if (handed.get(root) !== mine) continue;
			const now = this.pdfIds.get(root);
			if (now === undefined || this.pdfResolveTokens?.get(root) !== mine.token) continue;
			inkBefore.set(root, { now, ink: this.pdfStore.hasInk(now) });
		}
		let kept = false, carried = false;
		for (const { root, mine } of inked) {
			if (handed.get(root) !== mine) continue;
			handed.delete(root);
			const now = this.pdfIds.get(root);
			if (now === undefined || this.pdfResolveTokens?.get(root) !== mine.token) continue;
			const carries = mine.carries as readonly OwedCarry[];
			const before = inkBefore.get(root);
			const deliver = (strokes: readonly InkStroke[], source: PageData | null): void => {
				const result = carryInk(this, now, strokes, source);
				if (result === null) kept = true;
				else if (result) carried = true;
			};
			for (const c of carries) {
				const { was, strokes, from, sound, owed } = c;
				if (now === was) continue;
				const carryTarget = !(before?.now === now ? before.ink : this.pdfStore.hasInk(now)) || carriedInto.get(this)?.has(now) === true;
				if (!sound || !this.pdfStore.inkReady(now) || !carryTarget) {
					kept = true;
					continue;
				}
				if (owed === undefined) {
					deliver(strokes, from);
					continue;
				}
				const keptInk = owed.leave.from;
				if (now !== keptInk) {
					const page = keptPages.get(keptInk);
					if (this.pdfStore.inkReady(keptInk)) deliver(this.pdfStore.strokes(keptInk), this.pdfStore.carrySource(keptInk));
					else if (page !== undefined) deliver(page.strokes.filter((s) => typeof s.page === "number"), page);
					else kept = true;
				}
				const had = new Set(owed.had ?? owed.leave.had ?? strokes.map((s) => s.id));
				const drawn = strokes.filter((s) => !had.has(s.id));
				deliver(drawn, owedSource(from, drawn, owed.delivered, owed.deliveredLinks));
			}
		}
		if (carried) {
			if (!openings.some((m) => m.said === true)) new Notice(CARRIED_NOTICE);
		} else if (kept) new Notice(KEPT_NOTICE);
	}

	function carryInk(plugin: HandwritingPlugin, now: string, strokes: readonly InkStroke[], from: PageData | null): boolean | null {
		const store = plugin.pdfStore;
		const given = carriedInto.get(plugin)?.get(now) ?? new Set<string>();
		const linked = carriedLinks.get(plugin)?.get(now) ?? new Set<string>();
		const present = new Map(store.strokes(now).map((s) => [s.id, s.page]));
		const added = strokes.filter((s) => !present.has(s.id) && !given.has(s.id));
		for (const s of added) present.set(s.id, s.page);
		const links = from?.pdfLinks?.filter((link) =>
			!linked.has(link.id) && link.strokeIds.some((id) => present.get(id) === link.page));
		const source = from && links ? { ...from, pdfLinks: links } : from;
		let changed = added.length > 0;
		if (changed) {
			if (!store.carryInto(now, added, source)) return null;
		} else if (links?.length && from) {
			const target = store.carrySource(now);
			if (!store.inkReady(now) || (target && Object.hasOwn(target.unknownTop, "pdfLinks"))) return null;
			if (target?.pdfLinks?.length === 0) return false;
			if (target?.pdfLinks) {
				const paths = store.claimedInstances(id => id === from.pageId || id === now);
				const owed = leaveWhenLetGo.get(plugin)?.get(from.pageId)?.filter(leave =>
					leave.from === now && paths.length === 2 && paths.every(p => p.paths.includes(leave.path)));
				if (owed?.length !== 1) return null;
				const delivery = owed[0]!;
				const taken = new Set(target.pdfLinks.flatMap(link => link.strokeIds));
				const delivered = new Set(delivery.delivered);
				for (const link of links) {
					if (delivery.deliveredLinks?.includes(link.id) || target.pdfLinks.some(l => l.id === link.id) ||
						!link.strokeIds.some(id => !taken.has(id)) ||
						link.strokeIds.some(id => !delivered.has(id) || present.get(id) !== link.page)) return null;
				}
			}
			const before = store.generation(now);
			if (!store.carryLinksInto(now, source)) return null;
			changed = before !== store.generation(now);
		}
		for (const s of strokes) given.add(s.id);
		if (!carriedInto.has(plugin)) carriedInto.set(plugin, new Map());
		carriedInto.get(plugin)!.set(now, given);
		if (links?.length) {
			for (const link of links) linked.add(link.id);
			if (!carriedLinks.has(plugin)) carriedLinks.set(plugin, new Map());
			carriedLinks.get(plugin)!.set(now, linked);
		}
		if (changed) {
			for (const [pane, id] of plugin.pdfIds) if (id === now) plugin.pdfInk.get(pane)?.refresh();
		}
		return changed;
	}

	const keptSaid = new WeakMap<HandwritingPlugin, Set<string>>();

	async function carryFromOldContent(this: HandwritingPlugin, family: string, path: string, now: string,
		current: () => boolean, skip?: readonly string[]): Promise<boolean | "kept" | "none" | "unlisted" | "refused"> {
		let listed: string[];
		try {
			listed = await this.store.listIds("pdf-");
		} catch (e) {
			if (e instanceof InkFolderListingFailed) return "unlisted";
			throw e;
		}
		const others = listed.filter((id) => familyOf(id) !== family && skip?.includes(id) !== true);
		if (others.length === 0) return "none";
		const claimants: { id: string; mtime: number }[] = [];
		const renamedOnto = movesOnto(this, path);
		const deletedOff = new Set([...this.pdfStore.waitingOldNames().values()].flatMap((names) => names.filter((o) => o.path === path).map((o) => o.family)));
		const familyAt = (p: string) => (this.app.vault.getFileByPath(p) === null ? Promise.resolve(null) : this.pdfDeleteContext().familyForPath(p));
		for (const id of others) {
			const movingAtRead = this.pdfStore.claimMovedOff(id) !== null;
			let claim = await this.store.readPdfClaim(id);
			const claimsHere = (p: string) => p === path || renamedOnto.some((m) => m.oldPath === p && m.family === familyOf(id));
			if (!claim?.paths?.some(claimsHere)) continue;
			let counted = await this.pdfStore.claimsLessMovedOff(id, claim.paths, new Set(), familyAt);
			if (movingAtRead && this.pdfStore.claimMovedOff(id) === null) {
				claim = await this.store.readPdfClaim(id);
				if (!claim?.paths?.some(claimsHere)) continue;
				counted = await this.pdfStore.claimsLessMovedOff(id, claim.paths, new Set(), familyAt);
			}
			if (!current()) return false;
			if (!counted.some(claimsHere)) continue;
			if (this.pdfStore.claimTakenByRename(id, path)) continue;
			if (familiesRenamedOff(this, path).includes(familyOf(id))) continue;
			if (deletedOff.has(familyOf(id))) continue;
			claimants.push({ id, mtime: claim.mtime });
		}
		if (claimants.length === 0) return "none";
		if (!current()) return false;
		const newest = Math.max(...claimants.map((c) => c.mtime));
		const tied = claimants.filter((c) => c.mtime === newest).map((c) => c.id);
		const loaded: string[] = [];
		try {
			for (const id of tied) {
				await this.pdfStore.ensureLoaded(id);
				loaded.push(id);
				if (!current()) return false;
			}
			if (!tied.every((id) => this.pdfStore.inkReady(id))) {
				await this.pdfStore.settle();
				if (!current()) return false;
			}
			const keptOnce = (): false | "kept" => {
				const key = [path, ...[...tied].sort()].join("\n");
				let said = keptSaid.get(this);
				if (!said) keptSaid.set(this, (said = new Set()));
				if (said.has(key)) return false;
				said.add(key);
				return "kept";
			};
			if (!tied.every((id) => this.pdfStore.inkReady(id))) return keptOnce();
			const source = [...tied].sort((a, b) =>
				this.pdfStore.strokes(b).length - this.pdfStore.strokes(a).length || (a < b ? -1 : a > b ? 1 : 0))[0]!;
			const strokes = this.pdfStore.strokes(source);
			const from = this.pdfStore.carrySource(source);
			return carryInk(this, now, strokes, from) ?? "refused";
		} finally {
			for (const id of loaded) this.releasePdfId(id);
		}
	}

	async function markPdfIdentification(this: HandwritingPlugin,
		leaf: WorkspaceLeaf,
		root: HTMLElement,
		controller: PdfInkController,
		carryOld = true,
		chain?: readonly string[]
	): Promise<void> {
		const file = (leaf.view as unknown as { file?: TFile }).file;
		const mark: Identifying = { opening: carryOld, chain };
		identifying.set(root, mark);
		try {
			await resolvePdfId.call(this, leaf, root, controller, carryOld, mark);
		} finally {
			if (identifying.get(root) === mark) identifying.delete(root);
			startClaimMovesBesidePane(this, file, this.pdfFiles.get(root));
		}
	}

	function startClaimMovesBesidePane(plugin: HandwritingPlugin, file: TFile | undefined, at: string | undefined): void {
		const byFile = besidePaneWaiting.get(plugin);
		if (!byFile || plugin.unloaded) return;
		for (const [waiting, moves] of [...byFile]) {
			if (waiting !== file && waiting.path !== at) continue;
			if (paneIdentifying(plugin, waiting.path)) continue;
			byFile.delete(waiting);
			for (const { oldPath, atRename, owed } of moves) {
				runDetached(plugin.movePdfClaimsBesidePane(waiting, oldPath, atRename, owed), `move the other ink claims of ${oldPath} to ${waiting.path}`);
			}
		}
	}

	async function resolvePdfId(this: HandwritingPlugin,
		leaf: WorkspaceLeaf,
		root: HTMLElement,
		controller: PdfInkController,
		carryOld = true,
		mark?: Identifying
	): Promise<void> {
		const file = (leaf.view as unknown as { file?: TFile }).file;
		if (!file) return;
		const started = file.path;
		const token = {};
		const tokens = (this.pdfResolveTokens ??= new WeakMap<HTMLElement, object>());
		tokens.set(root, token);
		const current = () => !this.unloaded && root.isConnected && this.pdfFiles.get(root) === file.path && tokens.get(root) === token;
		const { head, byteLength } = await readPdfHead(this.pdfHeadSource(file));
		if (!current()) return;
		const family = await pdfInkIdFromHead(head, byteLength, window.crypto);
		if (!current()) return;
		const candidates: InstanceClaim[] = [];
		let unlisted: InkFolderListingFailed | undefined;
		let familyOnDisk = false;
		let listed: string[];
		const cut = new Set<string>();
		this.pdfHearTakeBacks?.(root, file.path);
		try {
			listed = await this.store.listIds(family, cut);
		} catch (e) {
			if (!(e instanceof InkFolderListingFailed)) throw e;
			unlisted = e;
			listed = [];
			for (let n = 1; ; n++) {
				const id = n === 1 ? family : `${family}-${n}`;
				const there = (await this.store.findSidecar(id)).found;
				if (!current()) return;
				if (there) listed.push(id);
				else if (n > 1) break;
			}
			for (const id of new Set(owedInksAt(this, file.path, family))) {
				if (listed.includes(id)) continue;
				const there = (await this.store.findSidecar(id)).found;
				if (!current()) return;
				if (there) listed.push(id);
			}
			familyOnDisk = listed.includes(family);
		}
		const unlistedNow = new Set<string>();
		const familyAt = (p: string) => (this.app.vault.getFileByPath(p) === null ? Promise.resolve(null) : this.pdfDeleteContext().familyForPath(p));
		for (const cid of listed.filter((i) => familyOf(i) === family)) {
			const paths = (await this.store.readPdfPaths(cid));
			if (paths === null && (this.pdfLeaving?.(cid) === true || this.pdfLeftForTrash?.(cid) === true)) continue;
			if (paths === null) throw new Error(`could not read PDF ink claims for ${cid}`);
			const counted = await this.pdfStore.claimsLessMovedOff(cid, paths, unlistedNow, familyAt);
			if (!current()) return;
			candidates.push({ id: cid, paths: counted });
		}
		const cutSaves: InstanceClaim[] = [];
		if (!unlisted) {
			for (const cid of cut) {
				if (familyOf(cid) !== family || listed.includes(cid)) continue;
				const paths = await this.store.readCutSavePaths(cid);
				if (paths !== null) cutSaves.push({ id: cid, paths });
			}
			if (!current()) return;
		}
		let copyHere: boolean | undefined;
		if (unlisted && !candidates.some((c) => c.paths.includes(file.path) || c.paths.some((p) => renamedFromWaiting(this, p, file.path)))
			&& candidates.some((c) => c.paths.every((p) => this.app.vault.getFileByPath(p) === null))) {
			copyHere = await copyInVault(this, file, family, byteLength);
			if (!current()) return;
		}
		const otherAtOld = new Set<string>();
		const readAtOld = new Set<string>();
		for (const names of this.pdfStore.waitingOldNames().values()) {
			for (const old of names) {
				if (old.family !== family || readAtOld.has(old.path) || this.app.vault.getFileByPath(old.path) === null) continue;
				readAtOld.add(old.path);
				let there: string | null | undefined;
				try { there = await this.pdfDeleteContext().familyForPath(old.path); }
				catch { there = undefined; }
				if (!current()) return;
				if (typeof there === "string" && there !== family) otherAtOld.add(old.path);
			}
		}
		const tookBack = (ids: readonly string[]): void => {
			for (const id of ids) if (!candidates.some((c) => c.id === id)) candidates.push({ id, paths: [file.path] });
		};
		for (let running = this.pdfTakeBackWait?.(file.path); running; running = this.pdfTakeBackWait?.(file.path)) {
			tookBack(await running);
			if (!current()) return;
		}
		tookBack(this.pdfHeardTakeBacks?.(root, file.path) ?? []);
		const freedOld = new Set<string>();
		for (const held of this.pdfStore.claimedInstances((i) => familyOf(i) === family)) {
			const known = candidates.find((c) => c.id === held.id);
			if (known) known.paths = [...new Set([...known.paths, ...held.paths])];
			else candidates.push(held);
		}
		const resolving = (this.pdfResolving ??= new Map<HTMLElement, { id: string; path: string }>());
		for (const [other, inFlight] of resolving) {
			if (other === root || familyOf(inFlight.id) !== family) continue;
			const path = this.pdfFiles.get(other) ?? inFlight.path;
			const known = candidates.find((c) => c.id === inFlight.id);
			if (known) known.paths = [...new Set([...known.paths, path])];
			else candidates.push({ id: inFlight.id, paths: [path] });
		}
		if (!current()) return;
		const exists = (p: string) =>
			unlistedNow.has(p) ||
			(this.app.vault.getFileByPath(p) !== null && !freedOld.has(p)) ||
			(familiesRenamedOff(this, p).includes(family) && !renamedFromWaiting(this, p, file.path));
		let fresh: FreshPaths | undefined;
		const waitingNow = this.pdfStore.waitingDeletions();
		if (waitingNow.size > 0 && mayPairOnOpen(family, candidates, waitingNow)) {
			const deleteContext = this.pdfDeleteContext();
			const paths = deleteContext.listPdfPaths();
			const read = await this.pdfStore.inkClaims(this.store);
			if (!current()) return;
			const toRead = familiesToReadForOpen(
				family,
				file.path,
				candidates,
				this.pdfStore.waitingDeletions(),
				paths,
				withClaims(read, candidates)
			);
			const families = new Map<string, string | null>();
			for (const q of toRead) {
				try { families.set(q, await deleteContext.familyForPath(q)); }
				catch { families.delete(q); }
			}
			if (!current()) return;
			for (let running = this.pdfTakeBackWait?.(file.path); running; running = this.pdfTakeBackWait?.(file.path)) {
				tookBack(await running);
				if (!current()) return;
			}
			tookBack(this.pdfHeardTakeBacks?.(root, file.path) ?? []);
			for (const late of this.pdfStore.claimedInstances((i) => familyOf(i) === family)) {
				const known = candidates.find((c) => c.id === late.id);
				if (known) known.paths = [...new Set([...known.paths, ...late.paths])];
				else candidates.push(late);
			}
			for (const [other, lateChoice] of resolving) {
				if (other === root || familyOf(lateChoice.id) !== family) continue;
				const path = this.pdfFiles.get(other) ?? lateChoice.path;
				const known = candidates.find((c) => c.id === lateChoice.id);
				if (known) known.paths = [...new Set([...known.paths, path])];
				else candidates.push({ id: lateChoice.id, paths: [path] });
			}
			fresh = { paths, families, claims: withClaims(read, candidates) };
		}
		const renamedHere = unlisted ? candidates.filter((c) => c.paths.some((p) => renamedFromWaiting(this, p, file.path))) : [];
		for (const c of renamedHere) if (!c.paths.includes(file.path)) c.paths = [...c.paths, file.path];
		if (renamedHere.length > 0) {
			const others = candidates.filter((c) => !renamedHere.includes(c));
			candidates.splice(0, candidates.length, ...renamedHere, ...others);
		}
		this.pdfOwedFirst?.(file.path, root, family, candidates);
		const waiting = this.pdfStore.waitingDeletions();
		const oldNames = new Map<string, WaitingDeletion>();
		for (const [deleted, names] of this.pdfStore.waitingOldNames()) {
			const w = waiting.get(deleted);
			if (!w) continue;
			for (const old of names) {
				if (old.family !== family || waiting.has(old.path)) continue;
				if (otherAtOld.has(old.path)) freedOld.add(old.path);
				if (this.app.vault.getFileByPath(old.path) === null || freedOld.has(old.path)) oldNames.set(old.path, w);
			}
		}
		const all = cutSaves.length === 0 ? candidates : [
			...candidates.map((c) => {
				const s = cutSaves.find((x) => x.id === c.id);
				return s ? { ...c, paths: [...new Set([...c.paths, ...s.paths])] } : c;
			}),
			...cutSaves.filter((s) => !candidates.some((c) => c.id === s.id)),
		];
		let choice = chooseInstance(family, file.path, all, exists, waiting, fresh, oldNames);
		if (all !== candidates && waiting.size > 0 && !(choice.action === "use" && all.find((c) => c.id === choice.id)?.beforeList !== true)) {
			const inWait = (c: InstanceClaim) => c.paths.some((p) => waiting.has(p) || oldNames.has(p));
			const counted = [...candidates, ...cutSaves.filter((s) => !inWait(s) && !candidates.some((c) => c.id === s.id))];
			choice = chooseInstance(family, file.path, counted, exists, waiting, fresh, oldNames);
		}
		if (unlisted) {
			const chosen = candidates.find((c) => c.id === choice.id);
			const own = chosen !== undefined && chosen.paths.includes(file.path);
			const blankOnFamily = choice.id === family && !familyOnDisk && chosen === undefined;
			const unclaimed = chosen !== undefined && choice.action === "adopt" && chosen.paths.every((p) => !exists(p) && !waiting.has(p) && !oldNames.has(p));
			if (!own && !blankOnFamily && !(unclaimed && copyHere === false)) throw unlisted;
		}
		this.pdfHearTakeBacks?.(root, null);
		let tookFrom: readonly string[] = [];
		if (choice.action === "fresh" && !unlisted && !choice.heldFor?.length && !choice.pairedOver?.length) {
			const pick = { id: choice.id, path: file.path };
			resolving.set(root, pick);
			let back: { id: string; taken: boolean; from?: readonly string[] } | undefined;
			try {
				back = await this.pdfTakeBackOnOpen?.(root, file.path, family, choice.id, all, current, pick, byteLength);
			} finally {
				if (resolving.get(root) === pick) resolving.delete(root);
			}
			if (!current()) return;
			if (back?.taken) choice = { id: back.id, action: "use" };
			else if (back) choice = { ...choice, id: back.id };
			tookFrom = back?.taken ? back.from ?? [] : [];
		}
		if (choice.action !== "use" && choice.pairedOver) this.pdfStore.markPaired(choice.pairedOver);
		this.pdfStore.noteArrived(file.path, choice.id);
		if (choice.action === "fresh" && choice.heldFor) this.pdfStore.holdTiedPath(file.path, choice.heldFor);
		const resumed = mark?.chain?.includes(choice.id) === true || (carryOld && this.pdfCarryOwed?.has(choice.id) === true);
		const freshHere = choice.action === "fresh" || resumed;
		if (mark && freshHere) mark.fresh = choice.id;
		this.pdfIds.set(root, choice.id);
		(this.pdfPathById ??= new Map()).set(choice.id, file.path);
		if (carryOld && choice.action === "fresh") (this.pdfCarryOwed ??= new Set()).add(choice.id);
		let ended: () => void = () => {};
		const opening = new Promise<void>((done) => (ended = done));
		const carries = (this.pdfOpeningCarry ??= new Map<string, Promise<void>>());
		if (carryOld && freshHere && !carries.has(choice.id)) carries.set(choice.id, opening);
		try {
			const mine = { id: choice.id, path: file.path };
			resolving.set(root, mine);
			try {
				await this.pdfStore.ensureLoaded(choice.id);
			} finally {
				if (resolving.get(root) === mine) resolving.delete(root);
			}
			if (!current()) return;
			const lateMove = (): void => {
				const renamed = mark?.renamed?.from === started ? mark.renamed : undefined;
				const now = this.pdfStore.deletionAt(started);
				const missed = renamed !== undefined && (renamed.moved.has(choice.id) || (now !== undefined && now !== renamed.deletion));
				for (const old of tookFrom) this.pdfStore.renamePath(choice.id, old, file.path, true);
				this.pdfStore.renamePath(choice.id, started, file.path, missed);
			};
			if (file.path !== started && choice.action !== "adopt") lateMove();
			else {
				const followers = choice.action === "adopt" ? foundLeavingWith(this, choice.id) : [];
				for (const f of followers) await this.pdfStore.ensureLoaded(f);
				const letGo = (): void => {
					for (const f of followers) if (!showsInk(this, f)) this.releasePdfId(f);
				};
				if (!current()) return letGo();
				for (const old of tookFrom) this.pdfStore.renamePath(choice.id, old, file.path, true);
				if (file.path !== started) lateMove();
				if (choice.action === "adopt") this.pdfStore.claimPath(choice.id, file.path, freedOld, true);
				else this.pdfStore.claimPath(choice.id, file.path, freedOld);
				letGo();
			}
			if (this.pdfStore.hasEarlyBlanks() && !this.pdfStore.isEarlyBlank(choice.id)) this.moveBlankPanes(file.path, choice.id);
			if (carryOld && freshHere) {
				for (let other = carries.get(choice.id); other !== undefined && other !== opening; other = carries.get(choice.id)) {
					await other;
					if (!current()) return;
				}
				if (!carries.has(choice.id)) carries.set(choice.id, opening);
			}
			const owed = mark?.chain?.includes(choice.id) === true || this.pdfCarryOwed?.has(choice.id) === true;
			if (carryOld && freshHere && owed && this.pdfStore.inkReady(choice.id) && (resumed || !this.pdfStore.hasInk(choice.id))) {
				const carried = await this.carryFromOldContent(family, file.path, choice.id, current, mark?.chain);
				if (carried === true || carried === "none" || (current() && carried !== "unlisted" && carried !== "refused")) {
					this.pdfCarryOwed?.delete(choice.id);
				}
				if (carried === true) {
					new Notice(CARRIED_NOTICE);
					if (mark) mark.said = true;
				} else if (carried === "kept") new Notice(KEPT_NOTICE);
				if (!current()) return;
			}
			controller.refresh();
			controller.refreshStrip();
		} finally {
			ended();
			if (carries.get(choice.id) === opening) carries.delete(choice.id);
		}
	}

	function pdfHeadSource(this: HandwritingPlugin, file: TFile): HeadSource {
		const whole = () => this.app.vault.readBinary(file);
		if (!Platform.isDesktopApp) return { whole };
		const adapter = this.app.vault.adapter as unknown as {
			getFullPath?: (path: string) => string;
		};
		if (typeof adapter.getFullPath !== "function") return { whole };
		const full = adapter.getFullPath(file.path);
		if (typeof full !== "string" || full.length === 0) return { whole };
		return { openRanged: () => openRangedFile(full), whole };
	}

	async function movePdfClaimOnRename(this: HandwritingPlugin, file: TFile, oldPath: string): Promise<void> {
		let waiting = claimMovesWaiting.get(this);
		if (!waiting) claimMovesWaiting.set(this, (waiting = new Set()));
		const atRename = this.pdfStore.deletionAt(oldPath);
		const move: ClaimMove = { file, oldPath, ...(atRename ? { deletionAtRename: atRename } : {}) };
		waiting.add(move);
		return moveClaimTrying(this, move, 0);
	}

	async function movePdfClaimsBesidePane(
		this: HandwritingPlugin,
		file: TFile,
		oldPath: string,
		atRename: object | undefined,
		owed: ReadonlySet<string> = owedLeaveInksOff(this, file.path)
	): Promise<void> {
		if (paneIdentifying(this, file.path)) {
			let byFile = besidePaneWaiting.get(this);
			if (!byFile) besidePaneWaiting.set(this, (byFile = new Map<TFile, { oldPath: string; atRename: object | undefined; owed: ReadonlySet<string> }[]>()));
			const moves = byFile.get(file) ?? [];
			if (!moves.some((m) => m.oldPath === oldPath)) moves.push({ oldPath, atRename, owed });
			byFile.set(file, moves);
			return;
		}
		const move: ClaimMove = { file, oldPath, besidePane: owed, ...(atRename ? { deletionAtRename: atRename } : {}) };
		return moveClaimTrying(this, move, 0);
	}

	function pdfRenamedWithPane(this: HandwritingPlugin, file: TFile, oldPath: string, atRename: object | undefined): void {
		runDetached(this.movePdfClaimsBesidePane(file, oldPath, atRename), `move the other ink claims of ${oldPath} to ${file.path}`);
	}

	const RENAME_RETRY_FIRST_MS = 10_000;
	const RENAME_RETRY_MOST_MS = 5 * 60_000;

	async function moveClaimTrying(plugin: HandwritingPlugin, move: ClaimMove, waited: number): Promise<void> {
		try {
			await moveClaimOnce.call(plugin, move);
		} catch (e) {
			if (!(e instanceof InkFolderListingFailed) || plugin.unloaded) {
				claimMovesWaiting.get(plugin)?.delete(move);
				throw e;
			}
			const wait = Math.min(waited > 0 ? waited * 2 : RENAME_RETRY_FIRST_MS, RENAME_RETRY_MOST_MS);
			window.setTimeout(() => {
				if (!plugin.unloaded) runDetached(moveClaimTrying(plugin, move, wait), "move a PDF ink claim on rename");
			}, wait);
			return;
		}
		claimMovesWaiting.get(plugin)?.delete(move);
	}

	async function moveClaimOnce(this: HandwritingPlugin, move: ClaimMove): Promise<void> {
		const { file, oldPath } = move;
		const { head, byteLength } = await readPdfHead(this.pdfHeadSource(file));
		if (this.unloaded) return;
		const family = move.family ?? (await pdfInkIdFromHead(head, byteLength, window.crypto));
		if (this.unloaded) return;
		move.family = family;
		const heldPaths = (id: string) => this.pdfStore.claimedInstances((i) => i === id)[0]?.paths;
		const ids = new Set((await this.store.listIds(family)).filter((i) => familyOf(i) === family));
		if (this.unloaded) return;
		for (const held of this.pdfStore.claimedInstances((i) => familyOf(i) === family)) ids.add(held.id);
		const loaded: string[] = [];
		const later = (): boolean => {
			const now = this.pdfStore.deletionAt(oldPath);
			return now !== undefined && now !== move.deletionAtRename;
		};
		const passOver = move.besidePane;
		const reading: string[] = [];
		try {
			for (const id of ids) {
				if (passOver?.has(id)) continue;
				const claimed = heldPaths(id) ?? (await this.store.readPdfPaths(id));
				if (this.unloaded) return;
				if (!claimed?.includes(oldPath)) continue;
				if (passOver !== undefined && move.deletionAtRename !== undefined && this.pdfStore.deletionAt(oldPath) !== move.deletionAtRename) return;
				if (this.pdfStore.claimHeldByDeletion(id, oldPath, file.path)) continue;
				loaded.push(id);
				if (passOver !== undefined) {
					if (!(await readied(this, id))) continue;
				} else {
					await this.pdfStore.ensureLoaded(id);
					if (this.pdfStore.readOut(id) && !leaveRunMoves(this, id, oldPath)) {
						reading.push(id);
						continue;
					}
				}
				if (!this.unloaded && heldPaths(id)?.includes(oldPath)) this.pdfStore.renamePath(id, oldPath, file.path, later());
			}
			for (const id of reading) {
				await this.pdfStore.readLanded(id);
				if (this.unloaded) return;
				if (this.pdfStore.claimHeldByDeletion(id, oldPath, file.path)) continue;
				if (heldPaths(id)?.includes(oldPath)) this.pdfStore.renamePath(id, oldPath, file.path, later());
			}
		} finally {
			if (!this.unloaded) for (const id of loaded) this.releasePdfId(id);
		}
	}

	function pdfIdForPath(this: HandwritingPlugin, path: string): string | null {
		for (const [root, at] of this.pdfFiles) {
			const mark = at === path ? identifying.get(root) : undefined;
			if (mark?.opening === true && mark.fresh !== undefined) return null;
		}
		for (const [root, at] of this.pdfFiles) {
			if (at === path) return this.pdfIds.get(root) ?? null;
		}
		return null;
	}

	function notePdfPaneRenamed(this: HandwritingPlugin, root: HTMLElement, oldPath: string, deletion: object | undefined, moved: string | undefined): void {
		const mark = identifying.get(root);
		if (!mark) return;
		const renamed = (mark.renamed ??= { from: oldPath, deletion, moved: new Set() });
		if (moved !== undefined && renamed.from === oldPath) renamed.moved.add(moved);
	}

	function pdfPaneHoldsClaim(this: HandwritingPlugin, path: string): boolean {
		for (const [root, at] of this.pdfFiles) {
			if (at === path && (this.pdfIds.has(root) || identifying.has(root))) return true;
		}
		return false;
	}

	function paneIdentifying(plugin: HandwritingPlugin, path: string): boolean {
		for (const [root, at] of plugin.pdfFiles) {
			if (at === path && identifying.has(root)) return true;
		}
		return false;
	}

	function pdfInkSnapshot(this: HandwritingPlugin, id: string): string | null {
		try {
			return JSON.stringify(this.pdfStore.strokes(id));
		} catch (err) {
			console.error("[handwriting] delete-all-pdf-ink could not read current ink", err);
			return null;
		}
	}

	function pdfInkOwedWith(
		this: HandwritingPlugin,
		path: string,
		id: string
	): { id: string; keep: string[] | null; reachedIf?: (claims: readonly string[]) => boolean }[] {
		const out = new Map<string, string[] | null>();
		const reach = (ink: string, keep: readonly string[] | null): void => {
			if (ink === id) return;
			const was = out.get(ink);
			if (!out.has(ink)) out.set(ink, keep === null ? null : [...keep]);
			else if (was !== null && was !== undefined) out.set(ink, keep === null ? null : was.filter((s) => keep.includes(s)));
		};
		const claimsOf = (ink: string): readonly string[] | undefined =>
			this.pdfStore.inkReady(ink) ? (this.pdfStore.claimedInstances((i) => i === ink)[0]?.paths ?? []) : undefined;
		const unread: { id: string; keep: string[] | null; reachedIf: (claims: readonly string[]) => boolean }[] = [];
		for (const [found, list] of leaveWhenLetGo.get(this) ?? []) {
			for (const o of list) {
				if (o.path === path) {
					reach(o.from, null);
					if (o.had !== undefined) reach(found, o.had);
					continue;
				}
				if (id !== found && id !== o.from) continue;
				const other = id === found ? o.from : found;
				const keep = other === o.from ? null : o.had;
				if (keep === undefined) continue;
				const mine = claimsOf(id);
				if (mine === undefined) continue;
				const at = (theirs: readonly string[]): boolean => {
					const to = leaveRunMovesTo(this, found, o, id === o.from ? mine : theirs, id === o.from ? theirs : mine);
					return o.path === path || to === path;
				};
				const theirs = claimsOf(other);
				if (theirs === undefined) unread.push({ id: other, keep: keep === null ? null : [...keep], reachedIf: at });
				else if (at(theirs)) reach(other, keep);
			}
		}
		return [...[...out].map(([ink, keep]) => ({ id: ink, keep })), ...unread];
	}

	function pdfControllerWithSelection(this: HandwritingPlugin, path: string): PdfInkController | null {
		for (const [root, at] of this.pdfFiles) {
			if (at !== path) continue;
			const c = this.pdfInk.get(root);
			if (c?.hasSelection) return c;
		}
		return null;
	}

	function pdfDeleteContext(this: HandwritingPlugin): PdfDeleteContext {
		return {
			store: this.store,
			listPdfPaths: () => this.app.vault.getFiles().filter((f) => f.extension === "pdf").map((f) => f.path),
			familyForPath: async (path) => {
				const found = this.app.vault.getFileByPath(path);
				if (!found || found.extension !== "pdf") return null;
				const { head, byteLength } = await readPdfHead(this.pdfHeadSource(found));
				return pdfInkIdFromHead(head, byteLength, window.crypto);
			},
			graceMs: RECYCLE_GRACE_MS,
			release: (id) => this.releasePdfId(id),
			inkPairedOnto: (path, id) => this.moveBlankPanes(path, id),
			leaveTies: (id, path) => owedLeaveTies(this, id, path),
			leaveMovedBack: (id, path, next) => moveLeavesBack(this, id, path, next),
			leavesOff: (path) => owedLeavesOff(this, path),
			leaveFollowed: (found, kept, path, next) => leaveFollowedOnto(this, found, kept, path, next),
			renamedFrom: (path) => {
				const out: { path: string; family: string }[] = [];
				for (const move of claimMovesWaiting.get(this) ?? []) {
					if (move.file.path === path && move.family !== undefined) out.push({ path: move.oldPath, family: move.family });
				}
				return out;
			},
			keptFor: (path) => familiesRenamedOff(this, path),
			renamedOffStanding: (oldPath, deletedPath) => familiesRenamedOff(this, oldPath, deletedPath),
		};
	}

	function moveBlankPanes(this: HandwritingPlugin, path: string, id: string): void {
		const panes = new Set<HTMLElement>();
		let byPath = pairMoves.get(this);
		for (const [root, at] of this.pdfFiles) {
			if (at !== path) continue;
			const was = this.pdfIds.get(root);
			if (was === undefined || was === id || !this.pdfStore.isEarlyBlank(was)) continue;
			if (!byPath) pairMoves.set(this, (byPath = new Map<string, Map<HTMLElement, { from: string; to: string }>>()));
			let moves = byPath.get(path);
			if (!moves) byPath.set(path, (moves = new Map<HTMLElement, { from: string; to: string }>()));
			moves.set(root, { from: was, to: id });
			panes.add(root);
		}
		if (panes.size > 0) this.schedulePdfModified(path, panes);
	}

	async function pairedInkLeaves(this: HandwritingPlugin, id: string, path: string, from: string): Promise<void> {
		if (this.pdfStore.isEarlyBlank(from)) return forgetOwedLeave(this, id, path, from);
		const owe = (): void => {
			if (owedLeaveOf(this, id, path, from) !== undefined) return;
			let byId = leaveWhenLetGo.get(this);
			if (!byId) leaveWhenLetGo.set(this, (byId = new Map<string, OwedLeave[]>()));
			const ready = this.pdfStore.inkReady(id);
			const had = ready ? this.pdfStore.strokes(id).map((s) => s.id) : undefined;
			const keptPaths = claims !== null ? [...claims] : undefined;
			const foundPaths = ready ? [...(this.pdfStore.claimedInstances((i) => i === id)[0]?.paths ?? [])] : undefined;
			const entry: OwedLeave = {
				path,
				from,
				...(had !== undefined ? { had } : {}),
				...(keptPaths !== undefined ? { keptPaths } : {}),
				...(foundPaths !== undefined ? { foundPaths } : {}),
			};
			byId.set(id, [...(byId.get(id) ?? []), entry]);
			saveOwedLeaves(this);
			if (had === undefined) hadOnDisk(this, id, entry);
		};
		const begun = owedLeaveOf(this, id, path, from);
		const renamed = (): boolean => begun !== undefined && begun.path !== path;
		let claims = this.pdfStore.claimedInstances((i) => i === from)[0]?.paths ?? (await this.store.readPdfPaths(from));
		if (this.unloaded || renamed()) return;
		if (this.pdfStore.restoredClaimWaits(id) || this.pdfStore.restoredClaimWaits(from)) {
			owe();
			this.pdfStore.releaseAfterClaimWaits(id, [id, from], (i) => this.releasePdfId(i));
			return;
		}
		if (claims === null) {
			const claim = await this.store.readPdfClaim(from);
			if (this.unloaded || renamed()) return;
			if (claim === null) return forgetOwedLeave(this, id, path, from);
			if (claim.paths === null) return owe();
			claims = claim.paths;
		}
		const was = wasName(this, from, begun, claims);
		if (was !== undefined && !was.sure && !claims.includes(path)) return;
		if (was?.sure === true) {
			if (!(await readied(this, from)) || renamed()) return;
			const held = this.pdfStore.claimedInstances((i) => i === from)[0]?.paths ?? [];
			if (held.includes(was.name)) this.pdfStore.renamePath(from, was.name, path, true);
			claims = this.pdfStore.claimedInstances((i) => i === from)[0]?.paths ?? claims;
			if (!showsInk(this, from)) this.releasePdfId(from);
		}
		if (!claims.includes(path)) {
			if (begun === undefined) return forgetOwedLeave(this, id, path, from);
			if (begun.keptPaths === undefined) return;
		}
		if (showsInk(this, id)) return owe();
		if (!(await readied(this, id)) || renamed()) return;
		if (showsInk(this, id)) return owe();
		if (!this.pdfStore.inkReady(id)) return owe();
		const idClaims = this.pdfStore.claimedInstances((i) => i === id)[0]?.paths ?? [];
		const idWas = idClaims.includes(path) ? undefined : wasName(this, id, begun, idClaims);
		if (idWas !== undefined && !idWas.sure) return;
		if (idWas !== undefined) this.pdfStore.renamePath(id, idWas.name, path, true);
		const foundNow = this.pdfStore.claimedInstances((i) => i === id)[0]?.paths ?? [];
		if (!claims.includes(path) || !foundNow.includes(path)) {
			const moved = begun === undefined ? "gone" : leaveMovedTo(this, begun, path, claims, foundNow);
			if (moved === "unsure") return;
			if (moved === "gone") {
				forgetOwedLeave(this, id, path, from);
				this.releasePdfId(id);
				return;
			}
			return movedLeave(this, id, path, from, moved.to, claims.includes(path) ? from : foundNow.includes(path) ? id : null);
		}
		owe();
		const leave = owedLeaveOf(this, id, path, from);
		if (leave === undefined) return;
		const reading = hadReads.get(leave);
		if (reading !== undefined) {
			await reading;
			if (this.unloaded || showsInk(this, id) || owedLeaveOf(this, id, path, from) !== leave) return;
		}
		if (leave.had === undefined) {
			leave.had = this.pdfStore.strokes(id).map((s) => s.id);
			saveOwedLeaves(this);
		}
		const had = new Set(leave.had);
		const delivered = new Set(leave.delivered);
		const linked = new Set(leave.deliveredLinks);
		const sourceFor = (drawn: readonly InkStroke[]) => owedSource(strokeEntriesOf(this, id), drawn, delivered, linked);
		if (this.pdfStore.strokes(id).some(s => !had.has(s.id)) || (delivered.size && sourceFor([]))) {
			if (!(await readied(this, from)) || showsInk(this, id)) return;
			const strokes = this.pdfStore.strokes(id);
			const drawn = strokes.filter(s => !had.has(s.id));
			const source = sourceFor(drawn);
			const present = (includeDrawn: boolean) => {
				const pages = new Map(this.pdfStore.strokes(from).map(s => [s.id, s.page]));
				if (includeDrawn && !drawn.every(s => s.page !== undefined && pages.get(s.id) === s.page)) return false;
				return !source?.pdfLinks?.some(link => link.strokeIds.some(member =>
					(includeDrawn || delivered.has(member)) && pages.get(member) !== link.page));
			};
			if (!present(false)) return;
			if (carryInk(this, from, drawn, source) === null || !present(true)) return;
			if (!(await this.store.flushPage(from)) || this.unloaded) return;
			if (!present(true) || owedLeaveOf(this, id, path, from) !== leave) return;
			for (const stroke of drawn) delivered.add(stroke.id);
			for (const link of source?.pdfLinks ?? []) {
				if (carriedLinks.get(this)?.get(from)?.has(link.id)) linked.add(link.id);
			}
			leave.delivered = [...delivered];
			leave.deliveredLinks = [...linked];
			leave.had = [...leave.had, ...drawn.map((s) => s.id)];
			saveOwedLeaves(this);
			if (!showsInk(this, from)) this.releasePdfId(from);
			if (showsInk(this, id)) return;
		}
		const followed = followedOnto.get(this);
		if (followed?.has(id) === true && this.store.hasQueuedWrite(id)) {
			if (!(await this.store.flushPage(id)) || this.unloaded || showsInk(this, id)) return;
			followed.delete(id);
		}
		const left = this.pdfStore.dropClaim(id, path);
		if (left === null) return;
		if (left.length > 0) {
			if (!(await this.store.flushPage(id)) || this.unloaded) return;
			forgetOwedLeave(this, id, path, from);
			this.releasePdfId(id);
			return;
		}
		const generation = this.pdfStore.generation(id);
		if (!(await this.store.remove(id))) {
			this.pdfStore.restoreClaim(id, path);
			return;
		}
		let trashed = leftForTrash.get(this);
		if (!trashed) leftForTrash.set(this, (trashed = new Set<string>()));
		trashed.add(id);
		if (this.unloaded) return;
		forgetOwedLeave(this, id, path, from);
		if (!showsInk(this, id) && generation !== null) this.pdfStore.forgetIfUnchanged(id, generation);
	}

	async function movedLeave(
		plugin: HandwritingPlugin,
		id: string,
		path: string,
		from: string,
		to: string,
		lagging: string | null
	): Promise<void> {
		const leave = owedLeaveOf(plugin, id, path, from);
		if (leave === undefined || owedLeaveOf(plugin, id, to, from) !== undefined) return;
		if (lagging !== null) {
			if (!(await readied(plugin, lagging)) || owedLeaveOf(plugin, id, path, from) !== leave) return;
			if (plugin.pdfStore.claimedInstances((i) => i === lagging)[0]?.paths.includes(path)) plugin.pdfStore.renamePath(lagging, path, to, true);
			if (!(await plugin.store.flushPage(lagging)) || plugin.unloaded || owedLeaveOf(plugin, id, path, from) !== leave) return;
			if (lagging === from && !showsInk(plugin, from)) plugin.releasePdfId(from);
		}
		leave.path = to;
		if (leave.keptPaths !== undefined) leave.keptPaths = leave.keptPaths.map((p) => (p === path ? to : p));
		if (leave.foundPaths !== undefined) leave.foundPaths = leave.foundPaths.map((p) => (p === path ? to : p));
		saveOwedLeaves(plugin);
		return plugin.pairedInkLeaves(id, to, from);
	}

	function pdfLeaving(this: HandwritingPlugin, id: string): boolean {
		return leavesRunning.get(this)?.has(id) === true;
	}

	function pdfLeftForTrash(this: HandwritingPlugin, id: string): boolean {
		return leftForTrash.get(this)?.has(id) === true;
	}

	async function pdfTakeBackOnOpen(
		this: HandwritingPlugin,
		root: HTMLElement,
		path: string,
		family: string,
		fresh: string,
		candidates: readonly InstanceClaim[],
		current: () => boolean,
		hold: { id: string; path: string },
		byteLength?: number
	): Promise<{ id: string; taken: boolean; from?: readonly string[] } | undefined> {
		if (this.pdfStore.waitsForLayout() && !this.app.workspace.layoutReady) return undefined;
		const done = takeBackRuns(this, path);
		const ends: (() => void)[] = [];
		let taken: string | undefined;
		try {
			const back = await takeBack(this.app.vault.adapter, takeBackPlaces(this), takeBackSession(this, root, path, fresh, current, family, ends, candidates, byteLength), family, path);
			if ("taken" in back) taken = back.taken;
			if (!current()) return undefined;
			const id = "taken" in back ? back.taken : "blocked" in back && back.live === fresh ? nextInstanceId(family, takenIds(this, root, family, candidates, fresh)) : fresh;
			hold.id = id;
			return { id, taken: "taken" in back, ...("taken" in back && back.from ? { from: back.from } : {}) };
		} finally {
			for (const end of ends) end();
			done(taken);
		}
	}

	function pdfTakeBackWait(this: HandwritingPlugin, path: string): Promise<string[]> | undefined {
		return takingBack.get(this)?.get(path);
	}

	function pdfHearTakeBacks(this: HandwritingPlugin, root: HTMLElement, path: string | null): void {
		if (path === null) hearingTakeBacks.delete(root);
		else hearingTakeBacks.set(root, { path, ids: [] });
	}

	function pdfHeardTakeBacks(this: HandwritingPlugin, root: HTMLElement, path: string): string[] {
		const heard = hearingTakeBacks.get(root);
		if (heard?.path !== path) return [];
		return heard.ids.splice(0).filter((id) => this.pdfLeaving?.(id) !== true && this.pdfLeftForTrash?.(id) !== true);
	}

	function pdfOwedFirst(this: HandwritingPlugin, path: string, root: HTMLElement, family: string, candidates: InstanceClaim[]): void {
		const first = (id: string): void => {
			const at = candidates.findIndex((c) => c.id === id);
			if (at > 0) candidates.unshift(...candidates.splice(at, 1));
		};
		const keep = keepFound.get(root);
		if (keep !== undefined && keep.token === this.pdfResolveTokens?.get(root) && familyOf(keep.id) === family) {
			if (candidates.some((c) => c.id === keep.id && c.paths.includes(path))) return first(keep.id);
		}
		for (const byId of [leaveWhenLetGo.get(this), leavesGone.get(this)]) {
			for (const [id, list] of byId ?? []) {
				if (familyOf(id) !== family) continue;
				for (const o of list) {
					if (o.path !== path) continue;
					const behind = candidates.find((c) => c.id === o.from && !c.paths.includes(path));
					if (behind !== undefined && wasName(this, o.from, o, behind.paths)?.sure === true) behind.paths = [...behind.paths, path];
					const kept = candidates.findIndex((c) => c.id === o.from && c.paths.includes(path));
					const found = candidates.findIndex((c) => c.id === id);
					if (kept > found && found >= 0) candidates.splice(found, 0, ...candidates.splice(kept, 1));
				}
			}
		}
	}

	function attachPdfPendingDeletes(this: HandwritingPlugin): void {
		this.pdfStore.attachPendingDeletes({
			load: () => this.app.loadLocalStorage(PDF_PENDING_DELETES_KEY) as unknown,
			save: (saved) => this.app.saveLocalStorage(PDF_PENDING_DELETES_KEY, saved),
			context: () => this.pdfDeleteContext(),
		});
		restoreOwedLeaves(this);
	}

async function pdfRestoreGuard(
	this: HandwritingPlugin, id: string, chosen: PageData, livePath: string
): Promise<PdfRestoreGuard | undefined> {
	const ink = this.pdfStore, store = this.store, adapter = this.app.vault.adapter;
	const rows = (table: typeof leaveWhenLetGo) => [...(table.get(this) ?? [])].flatMap(([source, list]) =>
		list.filter(o => o.from === id).map(leave => ({ source, leave })));
	const carried = carriedLinks.get(this)?.get(id);
	const pending = rows(leaveWhenLetGo), gone = rows(leavesGone);
	if (!pending.length && !(gone.length && carried?.size)) return;

	function requireProof(ok: unknown): asserts ok {
		if (!ok) throw new Error("PDF_LINK_DELIVERY_UNCONFIRMED");
	}
	const isRecord = (value: unknown): value is Record<string, unknown> =>
		typeof value === "object" && value !== null && !Array.isArray(value);
	const isList = (value: unknown): value is readonly unknown[] => Array.isArray(value);
	const read = async (file: string, expected: string) => {
		const text = await adapter.read(file);
		const parsed = parsePage(text, expected);
		const raw: unknown = JSON.parse(text.replace(/^\uFEFF/, ""));
		requireProof(!parsed.damaged && !parsed.futureVersion && parsed.data.surface === "pdf" &&
			parsed.data.pageId === expected && isRecord(raw) && raw.pageId === expected);
		return { text, page: parsed.data };
	};
	const open = (key: string): PageData | undefined => {
		if (ink.generation(key) === null) return;
		return {
			...(ink.carrySource(key) ?? emptyPage(key)), strokes: [...ink.strokes(key)],
			pdfLinks: [...ink.links(key)], pdfPaths: ink.claimedInstances(i => i === key)[0]?.paths,
		};
	};
	const group = (page: PageData, key: string, include?: (member: string) => boolean, absent?: ReadonlySet<string>) => {
		const links = page.pdfLinks?.filter(l => l.id === key);
		if (!links?.length) return;
		const link = links[0]!;
		requireProof(links.length === 1 && !Object.hasOwn(page.unknownTop, "pdfLinks") &&
			link.strokeIds.length && new Set(link.strokeIds).size === link.strokeIds.length);
		const strokeIds = include ? link.strokeIds.filter(include) : link.strokeIds;
		const strokes = strokeIds.flatMap(member => {
			const found = page.strokes.filter(s => s.id === member);
			if (absent?.has(member)) requireProof(!found.length);
			else requireProof(found.length === 1 && found[0]!.page === link.page);
			return found;
		});
		return serializePage({ ...emptyPage(id), surface: "pdf", pdfLinks: [{ ...link, strokeIds }], strokes, unknownByObject: page.unknownByObject });
	};
	const revision = (key: string) => ({
		generation: ink.generation(key), file: store.pinnedPath(key), mark: store.fileMark(key),
		asked: store.scheduled.get(key) ?? 0,
	});
	const bindings = (key: string) => [...this.pdfIds].filter(([, value]) => value === key)
		.map(([root]) => ({ root, file: this.pdfFiles.get(root), pane: this.pdfInk.get(root) }));
	const watch = (key: string, paths: readonly string[]) => {
		const bound = bindings(key);
		return () => {
			const now = bindings(key);
			requireProof(now.length === bound.length && bound.every(({ root, file, pane }) =>
				file && paths.includes(file) && this.pdfIds.get(root) === key && this.pdfFiles.get(root) === file &&
				this.pdfInk.get(root) === pane && (!pane || pane.idle)));
		};
	};
	const before = revision(id);
	const versions = new Map([...pending, ...gone].map(r => [r.source, revision(r.source)]));
	const live = await read(livePath, id);
	const held = open(id);
	const links = [...(live.page.pdfLinks ?? []), ...(held?.pdfLinks ?? [])];
	const changes = new Map<string, string>();
	const sources = new Map<string, PageData>();
	const present = new Set(held?.strokes.map(st => st.id));
	for (const link of links) {
		if (held && link.strokeIds.some(m => !present.has(m)) && link.strokeIds.some(m => present.has(m)) &&
			!carried?.has(link.id) && ink.linksFit(id, [link]) && !pending.some(({ leave, source }) =>
				leave.deliveredLinks?.includes(link.id) || link.strokeIds.some(m => leave.delivered?.includes(m)) ||
				ink.links(source).some(l => l.id === link.id))) {
			const absent = new Set(link.strokeIds.filter(m => !present.has(m)));
			const same = (page: PageData) => group(page, link.id, undefined, absent);
			const visible = same(held);
			if (visible && visible === same(live.page) && visible === same(chosen)) {
				for (const { source } of pending) {
					if (!sources.has(source)) sources.set(source, (await read(store.pinnedPath(source), source)).page);
					const page = sources.get(source)!;
					requireProof(!Object.hasOwn(page.unknownTop, "pdfLinks") && !page.pdfLinks?.some(l => l.id === link.id));
				}
				continue;
			}
		}
		const saved = group(live.page, link.id), visible = held ? group(held, link.id) : saved;
		if (saved === visible && saved === group(chosen, link.id)) continue;
		for (const { source, leave } of pending) {
			if (leave.deliveredLinks?.includes(link.id)) continue;
			const owed = (member: string) => !leave.had?.includes(member) || leave.delivered?.includes(member);
			if (!link.strokeIds.some(owed)) continue;
			const holds = (page?: PageData) => page?.pdfLinks?.some(l => l.id === link.id && l.strokeIds.some(owed));
			requireProof(!holds(open(source)));
			if (!sources.has(source)) sources.set(source, (await read(store.pinnedPath(source), source)).page);
			const page = sources.get(source)!;
			requireProof(!Object.hasOwn(page.unknownTop, "pdfLinks") && !holds(page));
		}
		if (!carried?.has(link.id) && !pending.some(({ leave }) => leave.deliveredLinks?.includes(link.id))) continue;
		requireProof(saved && visible === saved);
		changes.set(link.id, saved);
	}
	if (!changes.size) return;

	const checks: (() => void)[] = [];
	const files = new Map<string, string | null>();
	checks.push(watch(id, live.page.pdfPaths ?? []));
	for (const [key, value] of changes) {
		const link = live.page.pdfLinks!.find(l => l.id === key)!;
		const covers = ({ deliveredLinks, delivered }: { deliveredLinks?: unknown; delivered?: unknown }) => {
			requireProof(deliveredLinks === undefined || isList(deliveredLinks));
			requireProof(delivered === undefined || isList(delivered));
			return deliveredLinks?.includes(key) || link.strokeIds.some(m => delivered?.includes(m));
		};
		const matches = () => rows(leaveWhenLetGo).filter(r => covers(r.leave) ||
			ink.links(r.source).some(l => l.id === key));
		const active = matches();
		const retired = !active.length;
		const possible = retired ? gone.filter(r => live.page.pdfPaths?.includes(r.leave.path)) : active;
		requireProof(possible.length === 1);
		const { source, leave } = possible[0]!;
		const taken = new Set(live.page.pdfLinks!.filter(l => l.id !== key).flatMap(l => l.strokeIds));
		const included = (member: string) => retired ? link.strokeIds.includes(member) :
			leave.delivered?.includes(member) === true && !taken.has(member);
		const { path } = leave, version = versions.get(source);
		requireProof(source !== id && version && live.page.pdfPaths?.includes(path) && chosen.pdfPaths?.includes(path));
		const trashed = retired && leftForTrash.get(this)?.has(source);
		if (trashed) {
			requireProof(version.generation === null);
			files.set(version.file, null);
			checks.push(watch(source, []));
		} else {
			const original = await read(version.file, source);
			files.set(version.file, original.text);
			requireProof(original.page.pdfPaths?.includes(path) === !retired && group(original.page, key, included) === value);
			checks.push(watch(source, original.page.pdfPaths ?? []));
		}
		const signature = JSON.stringify(leave);
		checks.push(() => {
			const current = matches(), found = open(source);
			requireProof(ink.generation(source) === version.generation && store.pinnedPath(source) === version.file &&
				store.fileMark(source) === version.mark && !store.hasQueuedWrite(source) && !ink.claimWaiting(source) &&
				!leavesRunning.get(this)?.has(source) && JSON.stringify(leave) === signature &&
				this.app.vault.getFileByPath(path) && chosen.pdfPaths?.includes(path));
			if (found) requireProof(ink.inkReady(source) && found.pdfPaths?.includes(path) === !retired && group(found, key, included) === value);
			const raw: unknown = this.app.loadLocalStorage(PDF_OWED_LEAVES_KEY);
			requireProof(raw === null || typeof raw === "string");
			const entries: unknown = raw === null ? [] : JSON.parse(raw);
			requireProof(isList(entries));
			const recorded = entries.filter((r): r is Record<string, unknown> => {
				requireProof(isRecord(r));
				return r.from === id && (r.path === path || covers(r));
			});
			if (retired) {
				requireProof(!current.length && !recorded.length &&
					rows(leavesGone).some(r => r.source === source && r.leave === leave));
				return;
			}
			requireProof(current.length === 1 && current[0]!.source === source && current[0]!.leave === leave &&
				leave.deliveredLinks?.includes(key) && link.strokeIds.every(m => leave.delivered?.includes(m) && leave.had?.includes(m)) &&
				leave.keptPaths?.includes(path) && leave.foundPaths?.includes(path) && recorded.length === 1);
			const row = recorded[0]!;
			requireProof(row.id === source && row.path === path && row.from === id &&
				(["had", "delivered", "deliveredLinks", "keptPaths", "foundPaths", "was"] as const).every(field =>
					JSON.stringify(row[field]) === JSON.stringify(leave[field])));
		});
	}

	const check = (written = false) => {
		const page = open(id);
		requireProof(!this.unloaded && before.file === livePath && store.pinnedPath(id) === livePath &&
			!ink.claimWaiting(id) && !store.hasQueuedWrite(id) &&
			ink.generation(id) === (written && before.generation !== null ? before.generation + 1 : before.generation) &&
			(written ? store.hasLanded(chosen) && store.scheduled.get(id) === before.asked + 1 : store.fileMark(id) === before.mark));
		if (page) {
			requireProof(ink.inkReady(id) && JSON.stringify(page.pdfPaths) === JSON.stringify(live.page.pdfPaths));
			for (const [key, value] of changes) requireProof(group(page, key) === (written ? group(chosen, key) : value));
		}
		for (const confirm of checks) confirm();
	};
	const verify = async (written = false) => {
		check(written);
		for (const [file, text] of files) {
			requireProof(text === null ? !(await adapter.exists(file)) : await adapter.read(file) === text);
		}
		requireProof(await adapter.read(livePath) === (written ? serializePage(chosen) : live.text));
		check(written);
	};
	await verify();
	return { check, verify };
}

export function installPdfClaims(proto: HandwritingPlugin): void {
	installMethods(proto, {
		syncPdfControllers,
		releasePdfId,
		schedulePdfModified,
		movePdfModifiedOnRename,
		onPdfModified,
		resolvePdfId: markPdfIdentification,
		carryFromOldContent,
		pdfHeadSource,
		movePdfClaimOnRename,
		movePdfClaimsBesidePane,
		pdfRenamedWithPane,
		notePdfPaneRenamed,
		pdfIdForPath,
		pdfPaneHoldsClaim,
		pdfInkSnapshot,
		pdfInkOwedWith,
		pdfControllerWithSelection,
		pdfDeleteContext,
		attachPdfPendingDeletes,
		moveBlankPanes,
		pdfRestoreGuard,
		pairedInkLeaves,
		pdfOwedFirst,
		pdfLeaving,
		pdfLeftForTrash,
		pdfTakeBackOnOpen,
		pdfTakeBackWait,
		pdfHearTakeBacks,
		pdfHeardTakeBacks,
	});
}

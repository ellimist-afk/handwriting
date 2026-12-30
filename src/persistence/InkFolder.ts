import { carryFolderImages, carryImageFiles, carryPageImages, hasImageFiles, isImageFile } from "../images/NoteImageFiles";
import { isSyncToolCopyName } from "./SyncToolCopies";

export const DEFAULT_INK_FOLDER = ".handwriting";

export const SYNCED_INK_FOLDER = "handwriting";

export class InkFolderListingFailed extends Error {
	constructor(readonly folder: string, cause: unknown) {
		super(`could not list the ink folder ${folder}: ${cause instanceof Error ? cause.message : String(cause)}`);
		this.name = "InkFolderListingFailed";
	}
}

export function normalizeInkFolder(raw: unknown): string {
	if (typeof raw !== "string") return DEFAULT_INK_FOLDER;
	const cleaned = raw.trim().replace(/\\/g, "/");
	if (cleaned === "") return DEFAULT_INK_FOLDER;
	if (/^[a-zA-Z]:/.test(cleaned)) return DEFAULT_INK_FOLDER;
	const parts = cleaned.split("/").filter((p) => p !== "" && p !== ".");
	if (parts.length === 0) return DEFAULT_INK_FOLDER;
	if (parts.some((p) => p === "..")) return DEFAULT_INK_FOLDER;
	return parts.join("/");
}

export async function adoptInkFolder(
	adapter: Pick<MigrationAdapter, "exists" | "list">
): Promise<string> {
	if (await holdsSidecars(adapter, DEFAULT_INK_FOLDER)) return DEFAULT_INK_FOLDER;
	if (await holdsSidecars(adapter, SYNCED_INK_FOLDER)) return SYNCED_INK_FOLDER;
	if (await adapter.exists(DEFAULT_INK_FOLDER)) return DEFAULT_INK_FOLDER;
	if (await adapter.exists(SYNCED_INK_FOLDER)) return SYNCED_INK_FOLDER;
	return DEFAULT_INK_FOLDER;
}

export function isLiveSidecarName(name: string): boolean {
	return (
		name.endsWith(".json") &&
		!name.includes(".conflict-") &&
		!name.includes(".damaged-") &&
		!name.includes(".superseded-") &&
		!name.includes(".flush-conflict-") &&
		!name.includes(".sync-conflict-") &&
		!isSyncToolCopyName(name)
	);
}

async function holdsSidecars(
	adapter: Pick<MigrationAdapter, "exists" | "list">,
	folder: string
): Promise<boolean> {
	if (!(await adapter.exists(folder))) return false;
	if (!adapter.list) return true;
	try {
		const listing = await adapter.list(folder);
		return listing.files.some((f) => isLiveSidecarName(baseName(f)));
	} catch {
		return true;
	}
}

export function inkFolderSyncs(folder: string): boolean {
	return !folder.split("/").some((p) => p.startsWith("."));
}

export function isSidecarFile(name: string): boolean {
	return name.endsWith(".json") || name.endsWith(".json.tmp") || name.endsWith(".json.flush");
}

export interface SaveTmpName {
	pageId: string;
	device: string;
}

const SAVE_TMP = /^([A-Za-z0-9][A-Za-z0-9._-]{0,127})\+save-([A-Za-z0-9]{1,16})\.json\.tmp$/;

export function saveTmpFileName(name: SaveTmpName): string {
	return `${name.pageId}+save-${name.device}.json.tmp`;
}

export function parseSaveTmpName(name: string): SaveTmpName | null {
	const m = SAVE_TMP.exec(name);
	if (!m || m[1]!.includes("..")) return null;
	return { pageId: m[1]!, device: m[2]! };
}

export function tmpPageId(name: string): string | null {
	const save = parseSaveTmpName(name);
	if (save) return save.pageId;
	return name.endsWith(".json.tmp") ? name.slice(0, -".json.tmp".length) : null;
}

function fnv1aHex(text: string): string {
	let h = 0x811c9dc5;
	for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
	return h.toString(16).padStart(8, "0");
}

export function deviceNamePart(installId: string | null): string {
	if (!installId) return "local";
	return fnv1aHex(installId) + fnv1aHex([...installId].reverse().join(""));
}

export async function ensureFolder(adapter: MigrationAdapter, folder: string): Promise<void> {
	const parts = folder.split("/").filter((p) => p !== "");
	let sofar = "";
	for (const part of parts) {
		sofar = sofar === "" ? part : `${sofar}/${part}`;
		if (!(await adapter.exists(sofar))) {
			try {
				await adapter.mkdir(sofar);
			} catch (err) {
				if (!(await adapter.exists(sofar))) throw err;
			}
		}
	}
}

export function baseName(path: string): string {
	const parts = path.replace(/\\/g, "/").split("/");
	return parts[parts.length - 1] ?? path;
}

export interface MigrationAdapter {
	exists(path: string): Promise<boolean>;
	mkdir(path: string): Promise<void>;
	rename(from: string, to: string): Promise<void>;
	list?(path: string): Promise<{ files: string[]; folders: string[] }>;
	read?(path: string): Promise<string>;
}

export function looksLikeOurPage(text: string): boolean {
	let raw: unknown;
	try {
		raw = JSON.parse(text);
	} catch {
		return false;
	}
	if (!raw || typeof raw !== "object") return false;
	const o = raw as Record<string, unknown>;
	if (typeof o.schemaVersion === "number" && typeof o.pageId === "string") return true;
	if ("flushBase" in o && o.page && typeof o.page === "object") {
		const inner = o.page as Record<string, unknown>;
		return typeof inner.schemaVersion === "number" && typeof inner.pageId === "string";
	}
	return false;
}

const MINTED_ID = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|page-\d+-[0-9a-z]+|pdf-[0-9a-f]+(?:-\d+)?)$/;

function isMintedIdName(name: string): boolean {
	if (!name.endsWith(".json")) return false;
	const id = name.slice(0, -".json".length);
	const tail = /\.(?:slides|board)$/.exec(id);
	return MINTED_ID.test(tail ? id.slice(0, tail.index) : id);
}

const PAGE_OPENING = /^\uFEFF?[ \t\r\n]*\{"/;
const SCHEMA_KEY = /"schemaVersion":\d+[,}]/;
const PAGE_ID_KEY = /"pageId":"/;

function holdsPageKeys(text: string): boolean {
	return PAGE_OPENING.test(text) && SCHEMA_KEY.test(text) && PAGE_ID_KEY.test(text);
}

function parsesAsJson(text: string): boolean {
	try {
		JSON.parse(text);
		return true;
	} catch {
		return false;
	}
}

function hasRecoveryMarker(name: string): boolean {
	return (
		name.includes(".damaged-") ||
		name.includes(".conflict-") ||
		name.includes(".superseded-") ||
		name.includes(".flush-conflict-")
	);
}

export interface MigrationResult {
	moved: number;
	skipped: number;
	unsupported: boolean;
	preserved?: number;
}

interface MoveInFlight {
	from: string;
	to: string;
	atOld: Set<string>;
	sent: Set<string>;
	done: boolean;
	written: Map<string, Promise<void>[]>;
}

const movesInFlight = new WeakMap<object, MoveInFlight>();

function parentOf(path: string): string {
	return path.slice(0, Math.max(0, path.lastIndexOf("/")));
}

export function pagePathDuringMove(adapter: object, pinned: string): string | null {
	const move = movesInFlight.get(adapter);
	if (move === undefined || parentOf(pinned) !== move.from) return null;
	if (move.sent.has(pinned) || (move.done && !move.atOld.has(pinned))) return `${move.to}/${baseName(pinned)}`;
	return null;
}

export function noteCarrierDuringMove(adapter: object, carrier: string, written: Promise<void>): void {
	const move = movesInFlight.get(adapter);
	if (move === undefined || move.done || parentOf(carrier) !== move.from) return;
	const settled = written.then(
		() => undefined,
		() => undefined
	);
	const writes = move.written.get(carrier);
	if (writes === undefined) move.written.set(carrier, [settled]);
	else writes.push(settled);
}

async function sameBytes(adapter: MigrationAdapter, a: string, b: string): Promise<boolean> {
	if (!adapter.read) return false;
	try {
		return (await adapter.read(a)) === (await adapter.read(b));
	} catch {
		return false;
	}
}

export async function migrateInkFolder(
	adapter: MigrationAdapter,
	from: string,
	to: string,
	options: { preserveCollisions?: boolean } = {}
): Promise<MigrationResult> {
	const idle: MigrationResult = { moved: 0, skipped: 0, unsupported: false };
	if (from === to) return idle;
	if (!adapter.list) return { ...idle, unsupported: true };
	const move: MoveInFlight = { from, to, atOld: new Set(), sent: new Set(), done: false, written: new Map() };
	movesInFlight.set(adapter, move);
	if (!(await adapter.exists(from))) return idle;
	const listing = await adapter.list(from);
	for (const f of listing.files) if (isLiveSidecarName(baseName(f))) move.atOld.add(f);
	const withImages = await hasImageFiles(adapter, from, listing.files);
	const sidecars: string[] = [];
	for (const f of listing.files) {
		const name = baseName(f);
		if (!isSidecarFile(name)) continue;
		const bare = name.endsWith(".json") && !name.endsWith(".json.tmp") && !hasRecoveryMarker(name);
		if (bare && adapter.read) {
			let text: string;
			try {
				text = await adapter.read(f);
			} catch {
				continue;
			}
			if (parsesAsJson(text)) {
				if (!looksLikeOurPage(text)) continue;
			} else if (!isMintedIdName(name) && !holdsPageKeys(text)) {
				continue;
			}
		}
		sidecars.push(f);
	}
	await ensureFolder(adapter, to);
	const failed = withImages && sidecars.length ? await carryFolderImages(adapter, listing.files, to) : new Map<string, unknown>();
	let moved = 0;
	let skipped = 0;
	let preserved = 0;
	const inListing = new Set(sidecars);
	const carried = new Set<string>();
	const send = async (page: string, pageTarget: string, withFile: boolean): Promise<boolean> => {
		const carrier = `${page}.flush`;
		const carrierTarget = `${pageTarget}.flush`;
		const look = async (): Promise<{ here: boolean; taken: boolean }> => {
			for (;;) {
				const writes = move.written.get(carrier);
				move.written.delete(carrier);
				if (writes !== undefined) await Promise.all(writes);
				const found = { here: await adapter.exists(carrier), taken: await adapter.exists(carrierTarget) };
				if (!move.written.has(carrier)) return found;
			}
		};
		let found = await look();
		if (withFile) {
			if (withImages && inListing.has(carrier)) await carryPageImages(adapter, carrier, carrierTarget, failed);
			await adapter.rename(page, pageTarget);
			if (move.written.has(carrier)) found = await look();
		}
		if (found.taken) {
			move.atOld.add(page);
			return false;
		}
		move.atOld.delete(page);
		move.sent.add(page);
		if (!found.here) return false;
		try {
			await adapter.rename(carrier, carrierTarget);
		} catch (err) {
			move.sent.delete(page);
			if (withFile && !(await adapter.exists(carrierTarget))) {
				move.atOld.add(page);
				await adapter.rename(pageTarget, page).catch(() => undefined);
			}
			throw err;
		}
		carried.add(carrier);
		return true;
	};
	const moveOne = async (file: string): Promise<void> => {
		const target = `${to}/${baseName(file)}`;
		const save = parseSaveTmpName(baseName(file));
		const liveOfTmp = save ? `${to}/${save.pageId}.json` : target.endsWith(".json.tmp") ? target.slice(0, -4) : null;
		if (await adapter.exists(target) || (options.preserveCollisions && liveOfTmp !== null && await adapter.exists(liveOfTmp))) {
			if (options.preserveCollisions) {
				const base = `${save ? `${to}/${save.pageId}` : target.replace(/\.json(?:\.tmp)?$/, "")}.conflict-migration-${Date.now()}`;
				let recovery = `${base}.json`, n = 1;
				while (await adapter.exists(recovery)) recovery = `${base}-${n++}.json`;
				if (withImages) await carryPageImages(adapter, file, recovery, failed);
				await adapter.rename(file, recovery);
				preserved++;
				return;
			}
			if (move.atOld.has(file) && (await sameBytes(adapter, file, target))) move.atOld.delete(file);
			skipped++;
			return;
		}
		if (withImages) await carryPageImages(adapter, file, target, failed);
		if (move.atOld.has(file)) {
			if ((await send(file, target, true)) && inListing.has(`${file}.flush`)) moved++;
		} else {
			await adapter.rename(file, target);
		}
		moved++;
	};
	const waiting: string[] = [];
	for (const file of sidecars) {
		if (carried.has(file)) continue;
		if (file.endsWith(".json.flush") && move.atOld.has(file.slice(0, -".flush".length))) waiting.push(file);
		else await moveOne(file);
	}
	for (const file of waiting) if (!carried.has(file)) await moveOne(file);
	const trash = `${from}/trash`;
	if (listing.folders.includes(trash) && (await adapter.exists(trash))) {
		const inTrash = await adapter.list(trash);
		const trashImages = await hasImageFiles(adapter, trash, inTrash.files);
		if (inTrash.files.length > 0) {
			await ensureFolder(adapter, `${to}/trash`);
			for (const file of inTrash.files) {
				if (isImageFile(file)) continue;
				const target = `${to}/trash/${baseName(file)}`;
				if (await adapter.exists(target)) {
					skipped++;
					continue;
				}
				if (trashImages) await carryImageFiles(adapter, file, target);
				await adapter.rename(file, target);
				moved++;
			}
		}
	}
	const pageOf = (carrier: string) => carrier.slice(0, -".flush".length);
	for (;;) {
		const left = [...move.written.keys()].filter((c) => !move.atOld.has(pageOf(c)) && !move.sent.has(pageOf(c)));
		if (left.length === 0) break;
		for (const carrier of left) {
			await send(pageOf(carrier), `${to}/${baseName(pageOf(carrier))}`, false).catch((err: unknown) =>
				console.error("[handwriting] a background flush could not be moved to the new ink folder", carrier, err)
			);
		}
	}
	move.done = true;
	return { moved, skipped, unsupported: false, ...(preserved > 0 ? { preserved } : {}) };
}

export interface FolderChangeSteps {
	settle(): Promise<boolean>;
	holdWrites?(): void;
	releaseWrites?(): void;
	migrate(from: string, to: string): Promise<MigrationResult>;
	repoint(to: string): void;
	persist(to: string): Promise<void>;
}

export type FolderChangeOutcome =
	| { kind: "unchanged" }
	| { kind: "busy" }
	| { kind: "unsupported" }
	| { kind: "moved"; result: MigrationResult };

export async function changeFolder(
	steps: FolderChangeSteps,
	from: string,
	to: string
): Promise<FolderChangeOutcome> {
	if (from === to) return { kind: "unchanged" };
	if (!(await steps.settle())) return { kind: "busy" };
	steps.holdWrites?.();
	let result: MigrationResult;
	try {
		result = await steps.migrate(from, to);
		if (result.unsupported) return { kind: "unsupported" };
		steps.repoint(to);
	} finally {
		steps.releaseWrites?.();
	}
	await steps.persist(to);
	return { kind: "moved", result };
}

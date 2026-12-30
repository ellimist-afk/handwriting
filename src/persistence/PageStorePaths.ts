import { normalizePath } from "obsidian";
import {
	DEFAULT_INK_FOLDER,
	InkFolderListingFailed,
	isLiveSidecarName,
	parseSaveTmpName,
	saveTmpFileName,
	SYNCED_INK_FOLDER,
	tmpPageId,
} from "./InkFolder";
import { isSafePageId, parsePage } from "../model/PageData";
import { installMethods } from "../inline/InstallMethods";
import { contentStamp, folderOf, type PageStore } from "./PageStore";
import { tl } from "../i18n/tl";
import { isPdfCopyId } from "./SyncToolCopies";

declare module "./PageStore" {
	interface PageStore {
		pathIn(folder: string, pageId: string): string;
		path(pageId: string): string;
		searchFolders(): string[];
		listIds(prefix: string, cut?: Set<string>, together?: boolean): Promise<string[]>;
		inkFolder(): string;
		inkFolders(): string[];
		holdWrites(): void;
		releaseWrites(): void;
		useInkFolder(folder: string): void;
		findSidecar(pageId: string): Promise<{ path: string; found: boolean }>;
		chooseBetweenFolders(pageId: string, primary: string, second: string): Promise<{ path: string; found: true }>;
		preserveTwoFolderFork(pageId: string, final: string, winnerText: string): Promise<void>;
		resolvePath(pageId: string): Promise<string>;
		resolveFor(pageId: string): Promise<{ path: string; found: boolean }>;
		findElsewhere(pageId: string, not: string): Promise<string | null>;
		pinnedPath(pageId: string): string;
		tmpFor(final: string): string;
		saveTmpFor(final: string): string;
		otherSaveTmps(pageId: string, final: string): Promise<string[]>;
		trashDirIn(folder: string): string;
		trashDirOf(final: string): string;
		trashFolderFor(pageId: string): Promise<string>;
		freeTrashPath(pageId: string, folder: string, tag?: string): Promise<string>;
	}
}

type Adapter = PageStore["app"]["vault"]["adapter"];
type Listing = ReturnType<NonNullable<Adapter["list"]>>;
const listings = new WeakMap<Adapter, Map<string, { runs: Listing; next?: Listing }>>();

export function listTogether(adapter: Adapter, folder: string): Listing {
	const all = listings.get(adapter) ?? new Map<string, { runs: Listing; next?: Listing }>(), now = all.get(folder);
	const ask = (): Listing => listTogether(adapter, folder), ended = (): void => void all.delete(folder);
	if (now) return (now.next ??= now.runs.then(ask, ask));
	const runs = adapter.list!(folder);
	listings.set(adapter, all.set(folder, { runs }));
	void runs.then(ended, ended);
	return runs;
}


	function pathIn(this: PageStore, folder: string, pageId: string): string {
		if (!isSafePageId(pageId)) {
			throw new Error(tl("Handwriting: refusing to build a sidecar path for {stringify}", { stringify: JSON.stringify(pageId) }));
		}
		return normalizePath(`${folder}/${pageId}.json`);
	}

	function path(this: PageStore, pageId: string): string {
		return this.pathIn(this.folder, pageId);
	}

	function searchFolders(this: PageStore): string[] {
		return [
			this.folder,
			...[DEFAULT_INK_FOLDER, SYNCED_INK_FOLDER].filter((f) => f !== this.folder),
		];
	}

	async function listIds(this: PageStore, prefix: string, cut?: Set<string>, together = false): Promise<string[]> {
		const adapter = this.app.vault.adapter;
		if (typeof adapter.list !== "function") return [];
		const list = together ? (folder: string) => listTogether(adapter, folder) : adapter.list.bind(adapter);
		const look = async (folder: string): Promise<"there" | "absent" | "unseen"> => {
			try {
				return (await adapter.stat(folder)) ? "there" : "absent";
			} catch (err) {
				const code = (err as { code?: unknown } | null)?.code;
				return typeof code !== "string" || code === "ENOENT" ? "absent" : "unseen";
			}
		};
		const listedByParent = async (folder: string): Promise<boolean> => {
			const name = normalizePath(folder);
			const cut = name.lastIndexOf("/");
			const parent = cut === -1 ? "" : name.slice(0, cut);
			let listed: { files: string[]; folders: string[] };
			try {
				listed = await list(parent);
			} catch (err) {
				throw new InkFolderListingFailed(folder, err);
			}
			const key = name.toLowerCase();
			return [...listed.folders, ...listed.files].some((n) => n.toLowerCase() === key);
		};
		const folders = this.searchFolders();
		const seen = new Set<string>();
		const ids: string[] = [];
		for (const folder of folders) {
			let files: string[];
			try {
				files = (await list(folder)).files;
			} catch {
				const found = await look(folder);
				if (found === "absent") continue;
				if (found === "unseen" && !(await listedByParent(folder))) continue;
				try {
					files = (await list(folder)).files;
				} catch (again) {
					throw new InkFolderListingFailed(folder, again);
				}
			}
			listingsOf(this).set(folder, Promise.resolve(saveTmpNames(files)));
			for (const file of files) {
				const n = file.split("/").pop() ?? "";
				if (!n.startsWith(prefix)) continue;
				const cutId = tmpPageId(n) ?? (n.endsWith(".json.flush") ? n.slice(0, -".json.flush".length) : null);
				if (cut && cutId !== null) cut.add(cutId);
				if (!isLiveSidecarName(n)) continue;
				const id = n.slice(0, -".json".length);
				if (isPdfCopyId(id)) continue;
				if (seen.has(id)) continue;
				seen.add(id);
				ids.push(id);
			}
		}
		return ids;
	}

	function inkFolder(this: PageStore): string {
		return this.folder;
	}

	function inkFolders(this: PageStore): string[] {
		return this.searchFolders();
	}

	function holdWrites(this: PageStore): void {
		this.migrating = true;
	}

	function releaseWrites(this: PageStore): void {
		this.migrating = false;
	}

	function useInkFolder(this: PageStore, folder: string): void {
		this.contentCheckedAt.clear();
		this.folder = folder;
		this.resolved.clear();
		this.provisional.clear();
		this.displacedProvisional.clear();
	}

	async function findSidecar(this: PageStore, pageId: string): Promise<{ path: string; found: boolean }> {
		const primary = this.path(pageId);
		const others = [DEFAULT_INK_FOLDER, SYNCED_INK_FOLDER].filter((f) => f !== this.folder);
		const adapter = this.app.vault.adapter;
		if (await adapter.exists(primary)) {
			for (const folder of others) {
				const second = normalizePath(`${folder}/${pageId}.json`);
				if (await adapter.exists(second)) return this.chooseBetweenFolders(pageId, primary, second);
			}
			return { path: primary, found: true };
		}
		for (const folder of others) {
			const fallback = normalizePath(`${folder}/${pageId}.json`);
			if (await adapter.exists(fallback)) return { path: fallback, found: true };
		}
		return { path: primary, found: false };
	}

	async function chooseBetweenFolders(this: PageStore,
		pageId: string,
		primary: string,
		second: string
	): Promise<{ path: string; found: true }> {
		const adapter = this.app.vault.adapter;
		let a: string;
		let b: string;
		try {
			[a, b] = await Promise.all([adapter.read(primary), adapter.read(second)]);
		} catch {
			return { path: primary, found: true };
		}
		if (a === b) return { path: primary, found: true };
		const pa = parsePage(a, pageId);
		const pb = parsePage(b, pageId);
		if (pa.damaged || pb.damaged) return { path: primary, found: true };
		const idsA = new Set(pa.data.strokes.map((s) => s.id));
		const idsB = new Set(pb.data.strokes.map((s) => s.id));
		const aHoldsB = [...idsB].every((id) => idsA.has(id));
		const bHoldsA = [...idsA].every((id) => idsB.has(id));
		let winner = primary;
		let loser = second;
		if (!aHoldsB && bHoldsA) [winner, loser] = [second, primary];
		if (!aHoldsB && !bHoldsA) {
			if (folderOf(second) === SYNCED_INK_FOLDER) [winner, loser] = [second, primary];
			this.twoFolderForks.set(pageId, loser);
		}
		this.displacedProvisional.set(pageId, loser);
		return { path: winner, found: true };
	}

	async function preserveTwoFolderFork(this: PageStore, pageId: string, final: string, winnerText: string): Promise<void> {
		const loser = this.twoFolderForks.get(pageId);
		if (loser === undefined) return;
		this.twoFolderForks.delete(pageId);
		try {
			await this.chain(pageId, async () => {
				const text = await this.app.vault.adapter.read(loser);
				const parsed = parsePage(text, pageId);
				if (parsed.damaged) return;
				await this.preserveAdoptionPair(pageId, final, parsed.data, contentStamp(winnerText), winnerText);
			});
		} catch (err) {
			console.error("[handwriting] could not preserve a copy of this page from another folder", pageId, err);
		}
	}

	async function resolvePath(this: PageStore, pageId: string): Promise<string> {
		return (await this.resolveFor(pageId)).path;
	}

	async function resolveFor(this: PageStore, pageId: string): Promise<{ path: string; found: boolean }> {
		const pinned = this.resolved.get(pageId);
		if (pinned !== undefined && (await this.app.vault.adapter.exists(pinned))) {
			if (!this.provisional.has(pageId)) return { path: pinned, found: true };
			const arrived = await this.findElsewhere(pageId, pinned);
			if (arrived === null) return { path: pinned, found: true };
			this.resolved.set(pageId, arrived);
			this.provisional.delete(pageId);
			this.displacedProvisional.set(pageId, pinned);
			return { path: arrived, found: true };
		}
		const { path, found } = await this.findSidecar(pageId);
		if (found) {
			this.resolved.set(pageId, path);
			this.provisional.delete(pageId);
			return { path, found: true };
		}
		return { path: pinned ?? path, found: false };
	}

	async function findElsewhere(this: PageStore, pageId: string, not: string): Promise<string | null> {
		const home = folderOf(not);
		const adapter = this.app.vault.adapter;
		for (const folder of this.searchFolders()) {
			if (folder === home) continue;
			const candidate = this.pathIn(folder, pageId);
			if (await adapter.exists(candidate)) return candidate;
		}
		return null;
	}

	function pinnedPath(this: PageStore, pageId: string): string {
		return this.resolved.get(pageId) ?? this.path(pageId);
	}

	function tmpFor(this: PageStore, final: string): string {
		return `${final}.tmp`;
	}

	function saveTmpFor(this: PageStore, final: string): string {
		const cut = final.lastIndexOf("/") + 1;
		const pageId = final.slice(cut).replace(/\.json$/, "");
		return `${final.slice(0, cut)}${saveTmpFileName({ pageId, device: this.tmpDevicePart() })}`;
	}

	const scratchListings = new WeakMap<PageStore, Map<string, Promise<string[]>>>();

	function folderReadNotFound(err: unknown): boolean {
		const e = err as { code?: unknown; syscall?: unknown; message?: unknown } | null;
		if (e?.code !== "ENOENT") return false;
		return e.syscall === "scandir" || (typeof e.message === "string" && /\bscandir\b/.test(e.message));
	}

	async function listSaveTmps(adapter: PageStore["app"]["vault"]["adapter"], folder: string): Promise<{ names: string[]; keep: boolean }> {
		const list = adapter.list!.bind(adapter);
		try {
			return { names: saveTmpNames((await list(folder)).files), keep: true };
		} catch (err) {
			if (folderReadNotFound(err)) return { names: [], keep: true };
			try {
				if ((await adapter.stat(folder)) === null) return { names: [], keep: true };
			} catch (err) {
				const code = (err as { code?: unknown } | null)?.code;
				if (typeof code !== "string" || code === "ENOENT") return { names: [], keep: false };
			}
			try {
				return { names: saveTmpNames((await list(folder)).files), keep: true };
			} catch (again) {
				throw new InkFolderListingFailed(folder, again);
			}
		}
	}

	function listingsOf(store: PageStore): Map<string, Promise<string[]>> {
		let listings = scratchListings.get(store);
		if (listings === undefined) {
			listings = new Map();
			scratchListings.set(store, listings);
		}
		return listings;
	}

	function saveTmpNames(files: string[]): string[] {
		return files.map((f) => f.slice(f.lastIndexOf("/") + 1)).filter((name) => parseSaveTmpName(name) !== null);
	}

	async function otherSaveTmps(this: PageStore, pageId: string, final: string): Promise<string[]> {
		const adapter = this.app.vault.adapter;
		if (typeof adapter.list !== "function") return [];
		const folder = folderOf(final);
		const listings = listingsOf(this);
		let listing = listings.get(folder);
		if (listing === undefined) {
			const asked = listSaveTmps(adapter, folder);
			const names = asked.then((listed) => listed.names);
			listing = names;
			listings.set(folder, names);
			const drop = (): void => {
				if (listings.get(folder) === names) listings.delete(folder);
			};
			asked.then((listed) => {
				if (!listed.keep) drop();
			}, drop);
		}
		const own = this.tmpDevicePart();
		const dir = final.slice(0, final.lastIndexOf("/") + 1);
		const found: Array<{ path: string; mtime: number }> = [];
		for (const name of await listing) {
			const save = parseSaveTmpName(name);
			if (save === null || save.pageId !== pageId || save.device === own) continue;
			const path = `${dir}${name}`;
			const st = await adapter.stat(path).catch(() => undefined);
			if (st === null) continue;
			found.push({ path, mtime: st?.mtime ?? 0 });
		}
		found.sort((a, b) => b.mtime - a.mtime || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
		return found.map((f) => f.path);
	}

	function trashDirIn(this: PageStore, folder: string): string {
		return normalizePath(`${folder}/trash`);
	}

	function trashDirOf(this: PageStore, final: string): string {
		return this.trashDirIn(folderOf(final));
	}

	async function trashFolderFor(this: PageStore, pageId: string): Promise<string> {
		return this.trashDirOf(await this.resolvePath(pageId));
	}

	async function freeTrashPath(this: PageStore, pageId: string, folder: string, tag?: string): Promise<string> {
		const adapter = this.app.vault.adapter;
		const suffix = tag ? `-${tag}` : "";
		const base = `${this.trashDirIn(folder)}/${pageId}-${this.now()}`;
		let candidate = normalizePath(`${base}${suffix}.json`);
		for (let n = 2; await adapter.exists(candidate); n++) {
			candidate = normalizePath(`${base}-${n}${suffix}.json`);
		}
		return candidate;
	}

export function installPageStorePaths(proto: PageStore): void {
	installMethods(proto, {
		pathIn,
		path,
		searchFolders,
		listIds,
		inkFolder,
		inkFolders,
		holdWrites,
		releaseWrites,
		useInkFolder,
		findSidecar,
		chooseBetweenFolders,
		preserveTwoFolderFork,
		resolvePath,
		resolveFor,
		findElsewhere,
		pinnedPath,
		tmpFor,
		saveTmpFor,
		otherSaveTmps,
		trashDirIn,
		trashDirOf,
		trashFolderFor,
		freeTrashPath,
	});
}

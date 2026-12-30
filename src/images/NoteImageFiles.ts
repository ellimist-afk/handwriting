import { isSafePageId, newPageId, parsePage, serializePage, type PageData } from "../model/PageData";
import type { PageStore } from "../persistence/PageStore";
import { DEFAULT_INK_FOLDER, SYNCED_INK_FOLDER, ensureFolder } from "../persistence/InkFolder";

export class ImageFileError extends Error {
	constructor(readonly path: string, readonly detail: string) {
		super(path);
	}
	override toString(): string { return this.path; }
}

const stores = new WeakMap<object, PageStore>();

export function registerImageStore(store: PageStore): void {
	stores.set(store.app, store);
}

export function imageStore(app: object): PageStore | undefined {
	return stores.get(app);
}

interface Files {
	read?(path: string): Promise<string>;
	list?(path: string): Promise<{ files: string[] }>;
	exists?(path: string): Promise<boolean>;
	stat?(path: string): Promise<unknown>;
	readBinary?(path: string): Promise<ArrayBuffer>;
	write?(path: string, text: string): Promise<void>;
	appendBinary?(path: string, data: ArrayBuffer): Promise<void>;
	rename?(from: string, to: string): Promise<void>;
	remove?(path: string): Promise<void>;
}

const home = (path: string) => path.slice(0, path.lastIndexOf("/"));

export function imagePath(folder: string, pageId: string, id: string): string {
	if (!isSafePageId(pageId) || !isSafePageId(id)) throw new ImageFileError(folder, "Invalid image identity");
	return folder + "/" + pageId + "+" + id + ".hwi";
}

export function isImageFile(path: string): boolean {
	const name = path.slice(path.lastIndexOf("/") + 1);
	const ids = name.slice(0, -4).split("+");
	return name.endsWith(".hwi") && ids.length === 2 && ids.every(isSafePageId);
}

export async function hasImageFiles(files: Files, source: string, listed: readonly string[]): Promise<boolean> {
	if (listed.some(isImageFile)) return true;
	if (!files.list || !files.exists) return true;
	const suffix = source.endsWith("/trash") ? "/trash" : "";
	for (const folder of [DEFAULT_INK_FOLDER, SYNCED_INK_FOLDER]) {
		const other = folder + suffix;
		if (other === source || !await files.exists(other)) continue;
		if ((await files.list(other)).files.some(isImageFile)) return true;
	}
	return false;
}

async function read(files: Files, path: string, forWrite = false): Promise<ArrayBuffer | null> {
	const absent = files.exists ? !await files.exists(path) : files.stat && !await files.stat(path);
	if (absent && !forWrite) return null;
	if (!files.readBinary) throw new ImageFileError(path, "Binary read unavailable");
	if (absent) return null;
	return files.readBinary(path);
}

function same(a: ArrayBuffer, b: ArrayBuffer): boolean {
	if (a.byteLength !== b.byteLength) return false;
	const left = new Uint8Array(a), right = new Uint8Array(b);
	for (let i = 0; i < left.length; i++) if (left[i] !== right[i]) return false;
	return true;
}

type PictureGuards = ReadonlyMap<string, () => Promise<boolean>>;

async function createImage(files: Files, images: ReadonlyMap<string, ArrayBuffer>, check?: () => void, publishingName?: (path: string | null) => void, guards?: PictureGuards): Promise<void> {
	const scratch = new Map<string, string>();
	const protectedNames = new Set<string>();
	try {
		for (const [path, bytes] of images) {
			const found = await read(files, path, true);
			if (found) {
				if (guards?.has(path) && !same(found, bytes)) { protectedNames.add(path); continue; }
				if (!same(found, bytes)) throw new ImageFileError(path, "Image copy differs");
				continue;
			}
			if (!isImageFile(path)) throw new ImageFileError(home(path), "Invalid image identity");
			if (!files.write || !files.appendBinary || !files.rename || !files.exists)
				throw new ImageFileError(path, "Binary write unavailable");
			const temp = home(path) + "/+image-" + newPageId() + ".tmp";
			if (await files.exists(temp)) throw new ImageFileError(path, "Image copy differs");
			const arrived = await read(files, path, true);
			if (arrived) {
				if (guards?.has(path) && !same(arrived, bytes)) { protectedNames.add(path); continue; }
				if (!same(arrived, bytes)) throw new ImageFileError(path, "Image copy differs");
				continue;
			}
			check?.();
			await files.write(temp, "");
			scratch.set(path, temp);
			check?.();
			await files.appendBinary(temp, bytes);
			const copy = await read(files, temp);
			if (!copy || !same(copy, bytes)) throw new ImageFileError(path, "Image copy differs");
		}
		check?.();
		for (const [path, temp] of scratch) {
			if (guards?.has(path)) {
				const verified = await read(files, temp);
				if (!verified || !same(verified, images.get(path)!)) throw new ImageFileError(path, "Image copy differs");
			}
			const occupied = await files.exists!(path);
			const compatible = guards?.get(path);
			if (compatible && !await compatible()) {
				protectedNames.add(path);
				continue;
			}
			if (occupied) continue;
			check?.();
			publishingName?.(path);
			try {
				await files.rename!(temp, path);
				scratch.delete(path);
			} finally {
				publishingName?.(null);
			}
			if (publishingName) check?.();
		}
		for (const [path, bytes] of images) {
			if (protectedNames.has(path)) continue;
			const found = await read(files, path);
			if (!found || !same(found, bytes)) throw new ImageFileError(path, "Image copy differs");
		}
	} finally {
		for (const temp of scratch.values()) {
			try { await files.remove?.(temp); } catch { /* empty */ }
		}
	}
}

const writes = new WeakMap<Files, Map<string, Promise<void>>>();
async function keepAll(files: Files, images: ReadonlyMap<string, ArrayBuffer>, check?: () => void, expiry?: AbortSignal, guards?: PictureGuards): Promise<void> {
	const pending = writes.get(files) ?? new Map<string, Promise<void>>();
	writes.set(files, pending);
	const prior = new Set<Promise<void>>();
	for (const path of images.keys()) {
		const writing = pending.get(path);
		if (writing) prior.add(writing);
	}
	if (expiry) {
		const releases = new Map<string, () => void>();
		let publishing: string | null = null;
		for (const path of images.keys()) {
			const earlier = pending.get(path);
			const turn = new Promise<void>(done => {
				releases.set(path, () => done(earlier?.catch(() => undefined)));
			});
			pending.set(path, turn);
			void turn.then(() => {
				if (pending.get(path) === turn) pending.delete(path);
			});
		}
		const release = () => {
			for (const [path, done] of releases) {
				if (path === publishing) continue;
				releases.delete(path);
				done();
			}
		};
		const publishingName = (path: string | null) => {
			publishing = path;
			if (path === null && expiry.aborted) release();
		};
		const guard = () => {
			check?.();
			if (expiry.aborted) throw new Error("busy");
		};
		expiry.addEventListener("abort", release, { once: true });
		try {
			if (expiry.aborted) throw new Error("busy");
			if (prior.size) await Promise.allSettled(prior);
			guard();
			await createImage(files, images, guard, publishingName, guards);
		} finally {
			expiry.removeEventListener("abort", release);
			release();
		}
		return;
	}
	const work = (async () => {
		if (prior.size) await Promise.allSettled(prior);
		await createImage(files, images, check, undefined, guards);
	})();
	for (const path of images.keys()) pending.set(path, work);
	try { await work; }
	finally {
		for (const path of images.keys()) if (pending.get(path) === work) pending.delete(path);
	}
}

function keep(files: Files, path: string, bytes: ArrayBuffer): Promise<void> {
	return keepAll(files, new Map([[path, bytes]]));
}

export async function writeImageBytes(store: PageStore, pageId: string, id: string, bytes: ArrayBuffer): Promise<void> {
	if (!isSafePageId(pageId) || !isSafePageId(id)) throw new ImageFileError(store.folder, "Invalid image identity");
	const folder = home(await store.resolvePath(pageId));
	const path = imagePath(folder, pageId, id);
	await ensureFolder(store.app.vault.adapter, folder);
	await keep(store.app.vault.adapter, path, bytes);
	if (home(await store.resolvePath(pageId)) !== folder) throw new ImageFileError(path, path);
}

type StagedImage = { path: string; bytes: ArrayBuffer };

async function find(files: Files, folder: string, pageId: string, id: string, staged?: StagedImage[]): Promise<ArrayBuffer | null> {
	const path = imagePath(folder, pageId, id);
	const bytes = await read(files, path);
	if (bytes) return bytes;
	const suffix = folder.endsWith("/trash") ? "/trash" : "";
	for (const other of [DEFAULT_INK_FOLDER, SYNCED_INK_FOLDER]) {
		if (folder === other + suffix) continue;
		const left = await read(files, imagePath(other + suffix, pageId, id));
		if (left?.byteLength) {
			if (staged) staged.push({ path, bytes: left });
			else await keep(files, path, left);
			return left;
		}
	}
	return null;
}

export async function readImageBytes(store: PageStore, pageId: string, id: string): Promise<ArrayBuffer | null> {
	const files = store.app.vault.adapter, folder = home(await store.resolvePath(pageId));
	return await find(files, folder, pageId, id) ?? await underOtherId(files, folder, pageId, id);
}

type Look = { folder: string; asked: Set<string>; until: number; names: Promise<ReadonlySet<string>> };
const looks = new WeakMap<Files, Look>();
function namesFor(files: Files, folder: string, path: string): Promise<ReadonlySet<string>> {
	let look = looks.get(files);
	if (!look || look.folder !== folder || look.asked.has(path) || performance.now() > look.until) {
		const next: Look = { folder, asked: new Set(), until: Infinity, names: files.list!(folder).then(l => new Set(l.files), () => new Set<string>()) };
		void next.names.then(() => { next.until = performance.now() + 1000; });
		looks.set(files, look = next);
	}
	look.asked.add(path);
	return look.names;
}

async function underOtherId(files: Files, folder: string, pageId: string, id: string): Promise<ArrayBuffer | null> {
	if (!files.list || !files.read) return null;
	const path = imagePath(folder, pageId, id), name = "+" + id + ".hwi";
	const names = await namesFor(files, folder, path);
	let found: ArrayBuffer | null = null;
	for (const other of names) {
		if (other === path || !other.endsWith(name) || !isImageFile(other) || home(other) !== folder) continue;
		const owner = other.slice(folder.length + 1, -name.length), page = folder + "/" + owner + ".json";
		if (!names.has(page)) continue;
		const placed = ownerOf(await files.read(page).catch(() => ""));
		if (placed?.pageId !== owner || !placed.images?.some(image => image.id === id)) continue;
		const bytes = await read(files, other);
		if (!bytes?.byteLength) continue;
		if (found && !same(found, bytes)) return null;
		found = bytes;
	}
	if (!found) return null;
	try {
		await keep(files, path, found);
	} catch {
		return null;
	}
	return found;
}

export async function carryFolderImages(files: Files, listed: readonly string[], to: string): Promise<ReadonlyMap<string, unknown>> {
	const failed = new Map<string, unknown>();
	for (const path of listed) {
		if (!isImageFile(path)) continue;
		const target = to + path.slice(path.lastIndexOf("/"));
		try {
			if (!files.exists || await files.exists(target)) continue;
			const bytes = await read(files, path);
			if (bytes) await keep(files, target, bytes);
		} catch (err) {
			failed.set(path, err);
			console.warn("[handwriting] could not copy a picture file to the new ink folder; left it in the old one", path, err);
		}
	}
	return failed;
}

export async function carryPageImages(files: Files, from: string, to: string, failed: ReadonlyMap<string, unknown>): Promise<void> {
	const owner = failed.size && files.read ? ownerOf(await files.read(from)) : null;
	if (owner?.images) for (const { id } of owner.images) {
		const path = imagePath(home(from), owner.pageId, id);
		if (failed.has(path)) throw failed.get(path);
	}
	await carryImageFiles(files, from, to);
}

type Owner = { pageId: string; images?: readonly { id: string }[] };
function ownerOf(text: string): Owner | null {
	let value: unknown;
	try { value = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text); } catch { return null; }
	if (!value || typeof value !== "object") return null;
	const top = "schemaVersion" in value && "pageId" in value;
	const raw = !top && "flushBase" in value && "page" in value ? value.page : value;
	if (!raw || typeof raw !== "object" || !("schemaVersion" in raw) ||
		!("images" in raw) || !Array.isArray(raw.images) || !("pageId" in raw) || !isSafePageId(raw.pageId)) return null;
	const images = (raw.images as unknown[]).filter((entry): entry is { id: string } =>
		typeof entry === "object" && entry !== null && "id" in entry && isSafePageId(entry.id));
	return { pageId: raw.pageId, images };
}

export function displacedPictures(files: Files, from: string, to: string, pageId: string) {
	const folders = new Set([home(from), home(to), DEFAULT_INK_FOLDER, SYNCED_INK_FOLDER]);
	const originals = new Map<string, ArrayBuffer | null>();
	let live: string | null | undefined;
	const fail = (): never => { throw new ImageFileError(from, "Image copy differs"); };
	const present = async (path: string) => {
		if (!files.stat) return fail();
		const found = !!await files.stat(path);
		if (files.exists && await files.exists(path) !== found) fail();
		return found;
	};
	return async (text: string, written?: PageData) => {
		if (!files.read || !files.readBinary) return fail();
		const parsed = parsePage(text, pageId);
		if (parsed.data.pageId !== pageId || parsed.damaged || parsed.recovered || parsed.futureVersion !== undefined || !parsed.data.images.length) fail();
		for (const { id } of parsed.data.images) {
			let selected: ArrayBuffer | null = null;
			for (const folder of folders) {
				const path = imagePath(folder, pageId, id);
				const bytes = await present(path) ? await files.readBinary(path) : null;
				const previous = originals.get(path);
				if (previous !== undefined && (bytes && previous ? !same(previous, bytes) : previous !== bytes)) fail();
				if (bytes && (!bytes.byteLength || (selected && !same(selected, bytes)))) fail();
				if (bytes) selected = bytes;
				if (previous === undefined) originals.set(path, bytes?.slice(0) ?? null);
			}
			if (!selected) fail();
		}
		for (const folder of folders) {
			const path = folder + "/" + pageId + ".json";
			if (path !== to && await present(path)) fail();
		}
		const current = await present(to) ? await files.read(to) : null;
		if (current !== null) {
			const page = parsePage(current, pageId);
			if (page.data.pageId !== pageId || page.damaged || page.recovered || page.futureVersion !== undefined) fail();
		}
		if (written) {
			if (current === null || live === undefined) return fail();
			const disk = parsePage(current, pageId).data;
			const wanted = parsePage(serializePage(written), pageId).data;
			const content = (page: PageData) => JSON.stringify([page.strokes, page.textBoxes, page.images, page.attachments ?? []]);
			if (content(disk) !== content(wanted)) fail();
		} else {
			if (live !== undefined && current !== live) fail();
			live = current;
		}
		if (await files.read(from) !== text) fail();
	};
}

export async function carryImageFiles(files: Files, from: string, to: string, data?: Owner | string, newId?: string, check?: () => void, policy?: "keep-served", expiry?: AbortSignal, served?: () => Promise<string>): Promise<void> {
	const source = home(from), target = home(to);
	if (source === target && newId === undefined) return;
	if (data === undefined) {
		if (!files.read) return;
		if (target === source + "/trash" && files.list && !await hasImageFiles(files, source, (await files.list(source)).files)) return;
		data = await files.read(from);
	}
	const owner = typeof data === "string" ? ownerOf(data) : data;
	if (!owner?.images?.length) return;
	const staged: StagedImage[] | undefined = check ? [] : undefined;
	const protectedPage = policy === "keep-served" && newId !== undefined && served;
	const destination = async () => {
		if (!served || !files.stat || !files.read || await served() !== to) throw new ImageFileError(to, "Image copy differs");
		const exists = !!await files.stat(to);
		if (files.exists && await files.exists(to) !== exists) throw new ImageFileError(to, "Image copy differs");
		return exists ? files.read(to) : null;
	};
	const live = protectedPage ? await destination() : null;
	const current = live === null ? null : parsePage(live, newId!);
	if (current && (current.damaged || current.recovered || current.futureVersion !== undefined || current.data.pageId !== newId))
		throw new ImageFileError(to, "Image copy differs");
	const placed = new Set(current?.data.images.map(image => image.id));
	const original = protectedPage && files.read ? await files.read(from).catch(() => null) : null;
	const selected = original === null ? null : parsePage(original, owner.pageId);
	const chosen = selected && !selected.damaged && !selected.recovered && selected.futureVersion === undefined &&
		selected.data.pageId === owner.pageId ? serializePage({ ...selected.data, pageId: newId! }) : null;
	const guards = new Map<string, () => Promise<boolean>>();
	for (const { id } of owner.images) {
		const path = imagePath(target, newId ?? owner.pageId, id);
		const bytes = await find(files, source, owner.pageId, id, staged);
		check?.();
		if (!bytes) continue;
		if (policy === "keep-served" && newId !== undefined && staged) {
			let absent = false;
			const compatible = async (publishing = false) => {
				try {
					if (publishing && protectedPage) {
						const now = await destination();
						if (now !== live && (placed.has(id) || !chosen || now !== chosen || !selected?.data.images.some(image => image.id === id))) return false;
					}
					const prior: StagedImage[] = [];
					const served = await find(files, target, newId, id, prior);
					if (placed.has(id)) {
						if (publishing && (absent || !served)) return false;
						absent = served === null;
					}
					return served === null || (prior.length > 0 && same(served, bytes));
				} catch {
					return false;
				}
			};
			const allowed = await compatible();
			check?.();
			if (!allowed) continue;
			guards.set(path, () => compatible(true));
		}
		if (staged) staged.push({ path, bytes });
		else await keep(files, path, bytes);
	}
	if (staged) {
		const images = new Map<string, ArrayBuffer>();
		for (const { path, bytes } of staged) {
			const other = images.get(path);
			if (other && !same(other, bytes)) throw new ImageFileError(path, "Image copy differs");
			images.set(path, bytes);
		}
		await keepAll(files, images, check, expiry, guards);
	}
}

import { carryImageFiles } from "../images/NoteImageFiles";
import { INK_FOLDER_MOVING_TEXT } from "../util/DeleteAllBackupNotice";
import { ensureFolder } from "./InkFolder";
import { PageData, parsePage, serializePage } from "../model/PageData";
import { installMethods } from "../inline/InstallMethods";
import { ADOPTED_BY_KEY, contentStamp, EXACT_OUTGOING_KEY, type ExternalAdoptionPrep, folderOf, outgoingDiverges, type PreparedExternalAdoption, stripJson, type PageStore } from "./PageStore";
import { endReadMarks, forgetUnverified, oweReloadRead, ownWriteStampOf } from "./PageStoreWrite";

declare module "./PageStore" {
	interface PageStore {
		preserve(pageId: string, tag?: PreserveTag): Promise<string | null>;
		prepareExternalAdoption(pageId: string, outgoing: PageData, expectedSurface?: "inline" | "pdf" | "slides", again?: boolean): Promise<ExternalAdoptionPrep>;
		acceptExternalAdoption(prepared: PreparedExternalAdoption): void;
		preserveAdoptionPair(pageId: string, final: string, outgoing: PageData, incomingStamp: string, incomingText: string): Promise<{ outgoingPath: string; incomingPath: string; reused: boolean }>;
		reuseAdoptionPair(pageId: string, key: string, outgoingText: string, incomingText: string): Promise<{ outgoingPath: string; incomingPath: string; reused: true } | null>;
		writeAdoptionPair(pageId: string, final: string, key: string, outgoingText: string, incomingText: string, outgoing: PageData): Promise<{ outgoingPath: string; incomingPath: string; reused: false }>;
	}
	interface PreparedExternalAdoption {
		readonly futureVersion?: number;
	}
}

export type PreserveTag = "wipe" | "restore";

export type Baseline = { readonly mtime: number | undefined; readonly hash: string | undefined; readonly own?: string | undefined };
export function baselineOf(store: PageStore, pageId: string): Baseline {
	return { mtime: store.knownMtime.get(pageId), hash: store.knownHash.get(pageId), own: ownWriteStampOf(store, pageId) };
}
export function noteTook(store: PageStore, pageId: string, file?: Baseline): void {
	if (file) putBaseline(store, pageId, file);
	const adds = store.adds?.get(pageId);
	if (adds) adds.note = baselineOf(store, pageId);
}
const heldBaselines = new WeakMap<PageStore, Map<string, Baseline>>();
function holdBaseline(store: PageStore, pageId: string): void {
	let held = heldBaselines.get(store);
	if (!held) heldBaselines.set(store, (held = new Map<string, Baseline>()));
	held.set(pageId, { mtime: store.knownMtime.get(pageId), hash: store.knownHash.get(pageId) });
}
function takeHeldBaseline(store: PageStore, pageId: string): Baseline | undefined {
	const held = heldBaselines.get(store)?.get(pageId);
	heldBaselines.get(store)?.delete(pageId);
	return held;
}
export function putBaseline(store: PageStore, pageId: string, b: Baseline): void {
	if (b.mtime === undefined) store.knownMtime.delete(pageId);
	else store.knownMtime.set(pageId, b.mtime);
	if (b.hash === undefined) store.knownHash.delete(pageId);
	else store.knownHash.set(pageId, b.hash);
}

function serializeExactOutgoing(outgoing: PageData, adoptedBy: string | null): string {
	return serializePage({
		...outgoing,
		unknownTop: {
			...outgoing.unknownTop,
			[EXACT_OUTGOING_KEY]: outgoing,
			...(adoptedBy ? { [ADOPTED_BY_KEY]: adoptedBy } : {}),
		},
	});
}

function adoptionToken(): string {
	const source = typeof crypto === "undefined" ? undefined : crypto;
	if (!source || typeof source.getRandomValues !== "function") {
		throw new Error("Handwriting: no secure random source for the recovery copies");
	}
	const bytes = new Uint8Array(8);
	source.getRandomValues(bytes);
	return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}


	async function preserve(this: PageStore, pageId: string, tag: PreserveTag = "wipe"): Promise<string | null> {
		this.clearTimers(pageId);
		await this.writePending(pageId);
		if (this.pending.has(pageId)) {
			throw new Error(
				this.migrating
					? INK_FOLDER_MOVING_TEXT
					: "Handwriting: the newest ink could not be written to disk"
			);
		}
		const adapter = this.app.vault.adapter;
		let dest: string | null = null;
		const run = async (): Promise<void> => {
			const queued = this.pending.get(pageId);
			if (queued !== undefined) {
				const final = await this.resolvePath(pageId);
				await ensureFolder(adapter, this.trashDirOf(final));
				const to = await this.freeTrashPath(pageId, folderOf(final), tag);
				if (queued.images.length) await carryImageFiles(adapter, final, to, queued);
				await adapter.write(to, serializePage(queued));
				const flushed = this.flushToDisk(to);
				if (flushed) await flushed;
				dest = to;
				return;
			}
			const final = await this.resolvePath(pageId);
			if (!(await adapter.exists(final))) return;
			const trashDir = this.trashDirOf(final);
			await ensureFolder(adapter, trashDir);
			const text = await adapter.read(final);
			const to = await this.freeTrashPath(pageId, folderOf(final), tag);
			await carryImageFiles(adapter, final, to, text);
			await adapter.write(to, text);
			const flushed = this.flushToDisk(to);
			if (flushed) await flushed;
			dest = to;
		};
		const chained = this.chain(pageId, run);
		await chained;
		return dest;
	}

	async function prepareExternalAdoption(this: PageStore,
		pageId: string,
		outgoing: PageData,
		expectedSurface: "inline" | "pdf" | "slides" = "inline",
		again = false
	): Promise<ExternalAdoptionPrep> {
		const adapter = this.app.vault.adapter;
		return await this.chain(pageId, async (): Promise<ExternalAdoptionPrep> => {
			const before = expectedSurface === "slides" ? takeHeldBaseline(this, pageId) : undefined;
			const held = <T>(prep: T): T => {
				if (expectedSurface !== "slides") return prep;
				if (!again) {
					holdBaseline(this, pageId);
					oweReloadRead(this, pageId);
					return prep;
				}
				if (before) putBaseline(this, pageId, before);
				return prep;
			};
			const final = await this.resolvePath(pageId);
			if (!(await adapter.exists(final))) {
				return held({ kind: "unavailable", why: "no live sidecar", reason: "no-live-sidecar" });
			}
			const st = await adapter.stat(final).catch(() => null);
			let incomingText: string;
			try {
				incomingText = await adapter.read(final);
			} catch (err) {
				if (expectedSurface !== "slides") throw err;
				return held({ kind: "unavailable", why: "the incoming revision could not be read", reason: "incoming-unusable" });
			}
			const incomingStamp = contentStamp(incomingText);
			const parsed = parsePage(incomingText, pageId);
			const surfaceMatches = parsed.data.surface === expectedSurface;
			const newerKept = expectedSurface === "slides" && parsed.futureVersion !== undefined;
			if (
				parsed.damaged ||
				(parsed.futureVersion !== undefined && !newerKept) ||
				!surfaceMatches
			) {
				return held({
					kind: "unavailable",
					why: "the incoming revision is not a clean inline page",
					reason: "incoming-unusable",
				});
			}
			let pair: { outgoingPath: string; incomingPath: string; reused: boolean } | null = null;
			try {
				if (outgoingDiverges(outgoing, parsed.data)) pair = await this.preserveAdoptionPair(pageId, final, outgoing, incomingStamp, incomingText);
			} catch (err) {
				throw held(err);
			}
			const after = await adapter.read(final).catch(() => null);
			if (after === null || contentStamp(after) !== incomingStamp) {
				return held({ kind: "stale", why: "a newer external revision arrived during preservation" });
			}
			await this.absorbProvisional(pageId, final);
			return {
				kind: "prepared",
				prepared: {
					pageId,
					data: parsed.data,
					outgoingPath: pair?.outgoingPath,
					incomingPath: pair?.incomingPath,
					reused: pair?.reused ?? false,
					mtime: st?.mtime ?? 0,
					stamp: incomingStamp,
					...(newerKept ? { futureVersion: parsed.futureVersion } : {}),
				},
			};
		});
	}

	function acceptExternalAdoption(this: PageStore, prepared: PreparedExternalAdoption): void {
		takeHeldBaseline(this, prepared.pageId);
		endReadMarks(this, prepared.pageId);
		forgetUnverified(this, prepared.pageId);
		this.knownMtime.set(prepared.pageId, prepared.mtime);
		this.knownHash.set(prepared.pageId, prepared.stamp);
		noteTook(this, prepared.pageId);
		this.lastWriter.delete(prepared.pageId);
	}

	async function preserveAdoptionPair(this: PageStore,
		pageId: string,
		final: string,
		outgoing: PageData,
		incomingStamp: string,
		incomingText: string
	): Promise<{ outgoingPath: string; incomingPath: string; reused: boolean }> {
		const outgoingText = serializeExactOutgoing(outgoing, this.deviceId);
		const key = `${contentStamp(outgoingText)}|${incomingStamp}`;
		return (
			(await this.reuseAdoptionPair(pageId, key, outgoingText, incomingText)) ??
			(await this.writeAdoptionPair(pageId, final, key, outgoingText, incomingText, outgoing))
		);
	}

	async function reuseAdoptionPair(this: PageStore,
		pageId: string,
		key: string,
		outgoingText: string,
		incomingText: string
	): Promise<{ outgoingPath: string; incomingPath: string; reused: true } | null> {
		const seen = this.preservedAdoptions.get(pageId);
		if (!seen || seen.key !== key) return null;
		const adapter = this.app.vault.adapter;
		const o = await adapter.read(seen.outgoingPath).catch(() => null);
		const i = await adapter.read(seen.incomingPath).catch(() => null);
		if (o !== outgoingText || i !== incomingText) return null;
		return { outgoingPath: seen.outgoingPath, incomingPath: seen.incomingPath, reused: true };
	}

	async function writeAdoptionPair(this: PageStore,
		pageId: string,
		final: string,
		key: string,
		outgoingText: string,
		incomingText: string,
		outgoing: PageData
	): Promise<{ outgoingPath: string; incomingPath: string; reused: false }> {
		const adapter = this.app.vault.adapter;
		const base = stripJson(final);
		let outgoingPath = "";
		let incomingPath = "";
		for (let attempt = 0; attempt < 8 && outgoingPath === ""; attempt++) {
			const token = adoptionToken();
			const o = `${base}.conflict-external-${token}-outgoing.json`;
			const i = `${base}.conflict-external-${token}-incoming.json`;
			if (await adapter.exists(o)) continue;
			if (await adapter.exists(i)) continue;
			outgoingPath = o;
			incomingPath = i;
		}
		if (outgoingPath === "") {
			throw new Error("Handwriting: could not allocate a free pair of recovery copies");
		}
		await ensureFolder(adapter, folderOf(final));
		await this.writeVerified(pageId, outgoingPath, outgoingText, outgoing);
		await this.writeVerified(pageId, incomingPath, incomingText);
		this.preservedAdoptions.set(pageId, { key, outgoingPath, incomingPath });
		return { outgoingPath, incomingPath, reused: false };
	}

export function installPageStoreAdopt(proto: PageStore): void {
	installMethods(proto, {
		preserve,
		prepareExternalAdoption,
		acceptExternalAdoption,
		preserveAdoptionPair,
		reuseAdoptionPair,
		writeAdoptionPair,
	});
}

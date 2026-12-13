// A PDF that opens blank at its path takes back its own ink from trash/: the newest plain copy that claims the path.
import { parsePage } from "../model/PageData";
import { familyOf } from "./PdfIdentity";

// The adapter calls the take-back makes.
export interface TakeBackDisk {
	list(path: string): Promise<{ files: string[]; folders: string[] }>;
	read(path: string): Promise<string>;
	stat(path: string): Promise<unknown>;
	rename(from: string, to: string): Promise<void>;
	write(path: string, data: string): Promise<void>;
}

// Every ink folder, configured one first, with its trash and an id's live name in it.
export interface TakeBackPlaces {
	folders: readonly string[];
	trashDirIn(folder: string): string;
	pathIn(folder: string, id: string): string;
}

// What the open knows of an id: held by another file or pane, or left by a leave in this session.
export interface TakeBackSession {
	// True when another pane on the path has an id or opens, another pane holds or opens this id or the open's own id,
	// or a claim holds the id elsewhere.
	held(id: string): boolean;
	leftThisSession(id: string): boolean;
	// Holds the id for this open; the plugin's session lets it go when the take-back ends, and the returned call does nothing.
	reserve(id: string): () => void;
	// Still the same open, asked just before the rename.
	ready(): boolean;
	// Whether ink `id` claiming `paths` would have followed its file to the opened path in a wait this session saw end.
	newNameFor?(id: string, paths: readonly string[]): boolean;
	// Reads the vault for another PDF of the opened file's bytes; the call it gives says, with no await, whether one stands now.
	copies?(): Promise<() => boolean>;
	// The claims among `paths` a live ink other than `id` holds; never the opened path.
	heldElsewhere?(id: string, paths: readonly string[]): string[];
}

// `left`: the trash copy a trimmed take-back could not set aside; it still claims what it did.
export type TakeBack = { taken: string; to: string; from?: readonly string[]; left?: string } | { blocked: string; live?: string } | { none: true };

// One way a trash name reads: the id, the sort key (stamp, counter) and the tag.
export interface TrashReading {
	id: string;
	key: number;
	tag: string;
}

const STAMPED = /^(\d+)(?:-(\d+))?(?:-([a-z]+))?\.json$/;

// The tags of a cut-off save, a carrier, a file from elsewhere and a save set aside for a queued state: copies a restore never opens.
const LEFTOVER = new Set(["tmp", "flush", "external", "superseded"]);

// The tags of a Delete all copy and a restore's copy: each blocks a take-back of older ink.
const BLOCKING = new Set(["wipe", "restore"]);

function stamped(id: string, rest: string): TrashReading | null {
	const m = STAMPED.exec(rest);
	return m ? { id, key: Number(m[1]) * 1000 + Number(m[2] ?? 1), tag: m[3] ?? "" } : null;
}

// Every reading of a trash file name as a generation of an instance of `family`.
export function trashReadings(name: string, family: string): TrashReading[] {
	if (!name.startsWith(`${family}-`)) return [];
	const rest = name.slice(family.length + 1);
	const out: TrashReading[] = [];
	const own = stamped(family, rest);
	if (own) out.push(own);
	const inst = /^(\d+)-(.+)$/.exec(rest);
	const other = inst && Number(inst[1]) >= 2 ? stamped(`${family}-${inst[1]}`, inst[2]!) : null;
	if (other) out.push(other);
	return out;
}

// True when nothing is at `path`; a thrown stat reads as nothing there only when its code is ENOENT.
async function absent(disk: TakeBackDisk, path: string): Promise<boolean> {
	try {
		return (await disk.stat(path)) === null;
	} catch (err) {
		return (err as { code?: unknown } | null)?.code === "ENOENT";
	}
}

// The id and claims a trash file holds, read up to twice; null when both reads fail or parse damaged, undefined when
// the open moved on before a read.
async function readTwice(disk: TakeBackDisk, file: string, session: TakeBackSession): Promise<{ id: string; paths: string[]; text: string } | null | undefined> {
	for (let attempt = 0; attempt < 2; attempt++) {
		if (!session.ready()) return undefined;
		let text: string;
		try {
			text = await disk.read(file);
		} catch {
			continue;
		}
		const parsed = parsePage(text, "unnamed");
		if (!parsed.damaged) return { id: parsed.data.pageId, paths: parsed.data.pdfPaths ?? [], text };
	}
	return null;
}

// Find the copy to take back for `path`, check what blocks it, and rename it to its live name; its bytes are never written.
export async function takeBack(disk: TakeBackDisk, places: TakeBackPlaces, session: TakeBackSession, family: string, path: string): Promise<TakeBack> {
	const found: { file: string; home: string; order: number; newest: number; readings: TrashReading[] }[] = [];
	for (const [order, home] of places.folders.entries()) {
		const trash = places.trashDirIn(home);
		let files: string[];
		if (!session.ready()) return { blocked: "the open moved on" };
		try {
			files = (await disk.list(trash)).files;
		} catch {
			if (await absent(disk, trash)) continue;
			if (!session.ready()) return { blocked: "the open moved on" };
			try {
				files = (await disk.list(trash)).files;
			} catch {
				return { blocked: `${trash} would not list` };
			}
		}
		for (const file of files) {
			const readings = trashReadings(file.split("/").pop() ?? "", family);
			if (readings.length > 0) found.push({ file, home, order, newest: Math.max(...readings.map((r) => r.key)), readings });
		}
	}
	found.sort((a, b) => b.newest - a.newest || a.order - b.order);
	let pick: Pick | undefined;
	let wipes: Wipe[] = [];
	const pages = new Map<string, { id: string; paths: string[] }>();
	for (const f of found) {
		// A leftover is never read: never taken, never the end of the take-back, never an id's newest after the wait.
		if (f.readings.every((r) => LEFTOVER.has(r.tag))) continue;
		// Past the pick only a -wipe or -restore copy can block it.
		if (pick && !f.readings.some((r) => BLOCKING.has(r.tag))) continue;
		const page = await readTwice(disk, f.file, session);
		if (page === undefined) return { blocked: "the open moved on" };
		if (page === null) return { blocked: `${f.file} could not be read` };
		pages.set(f.file, { id: page.id, paths: page.paths });
		const own = f.readings.find((r) => r.id === page.id);
		if (!own || familyOf(page.id) !== family || !page.paths.includes(path)) continue;
		if (BLOCKING.has(own.tag)) wipes.push({ file: f.file, id: own.id, key: own.key });
		else if (own.tag === "" && !pick) pick = { file: f.file, home: f.home, id: own.id, key: own.key };
	}
	// No copy claims the path: one the wait would have let follow the file here, from the copies read above.
	let from: readonly string[] | undefined;
	let copyStands: (() => boolean) | undefined;
	if (!pick && wipes.length === 0) {
		const late = afterWait(found, pages, family, session);
		if (!("pick" in late)) return late;
		({ pick, wipes, from } = late);
		copyStands = await session.copies?.();
		if (!session.ready()) return { blocked: "the open moved on" };
		if (!copyStands || copyStands()) return { blocked: "another PDF of these bytes stands" };
	}
	if (!pick) return wipes.length > 0 ? { blocked: `${wipes[0]!.file} is a Delete all copy` } : { none: true };
	const chosen = pick;
	const wipe = wipes.find((w) => w.key > chosen.key || w.id !== chosen.id);
	if (wipe) return { blocked: `${wipe.file} is a Delete all copy ${wipe.id !== chosen.id ? "of another id" : "newer than the pick"}` };
	const release = session.reserve(chosen.id);
	try {
		for (const folder of places.folders) {
			if (!(await absent(disk, places.pathIn(folder, chosen.id)))) return { blocked: `${chosen.id} has a live file`, live: chosen.id };
		}
		// Claims a live ink holds stay with it: the copy comes back without them from a new trash file; its own bytes are never written.
		const kept = await dropHeld(disk, session, chosen, pages.get(chosen.file)?.paths ?? [], path, from !== undefined);
		if ("blocked" in kept) return kept;
		// What blocks the rename; asked with no await between it and the step it guards.
		const block = (): { blocked: string } | undefined => {
			if (session.held(chosen.id)) return { blocked: `${chosen.id} or ${path} is held` };
			if (session.leftThisSession(chosen.id)) return { blocked: `${chosen.id} left this path in this session` };
			if ((session.heldElsewhere?.(chosen.id, kept.paths).length ?? 0) > 0) return { blocked: `a claim of ${chosen.id} was taken while it came back` };
			if (!session.ready()) return { blocked: "the open moved on" };
			if (from && (!session.newNameFor?.(chosen.id, from) || copyStands?.() !== false)) return { blocked: `${chosen.id} would no longer follow the file here` };
			return undefined;
		};
		let source = chosen.file;
		if (kept.text !== undefined) {
			// A block already true writes nothing in trash/.
			const early = block();
			if (early) return early;
			const free = await freeName(disk, places.trashDirIn(chosen.home), chosen.id, "tmp", session);
			if (!free) return { blocked: session.ready() ? `${chosen.file} could not be trimmed` : "the open moved on" };
			try {
				await disk.write(free, kept.text);
			} catch {
				return { blocked: `${chosen.file} could not be trimmed` };
			}
			source = free;
		}
		// The last look: no await from here to the rename's start.
		const late = block();
		if (late) return late;
		const to = places.pathIn(chosen.home, chosen.id);
		try {
			await disk.rename(source, to);
		} catch {
			return { blocked: `${source} could not be moved` };
		}
		// Trimmed: the trash copy still claims what a live ink holds, so it is set aside under a name a take-back never reads.
		let left: string | undefined;
		if (source !== chosen.file) {
			const aside = await freeName(disk, places.trashDirIn(chosen.home), chosen.id, "superseded");
			left = chosen.file;
			try {
				if (aside) {
					await disk.rename(chosen.file, aside);
					left = undefined;
				}
			} catch {
				// Recorded in `left`, not a block: the ink is live and whole.
			}
		}
		return { taken: chosen.id, to, ...(from ? { from: from.filter((p) => kept.paths.includes(p)) } : {}), ...(left ? { left } : {}) };
	} finally {
		release();
	}
}

type Pick = { file: string; home: string; id: string; key: number };
type Wipe = { file: string; id: string; key: number };

// `text` with its claims set to `paths`, in the writer's own shape; one leading byte-order mark dropped, as parsePage drops it.
function withPaths(text: string, paths: readonly string[]): string {
	const bare = text.startsWith("\uFEFF") ? text.slice(1) : text;
	const obj = JSON.parse(bare) as Record<string, unknown>;
	const shapes = [(o: unknown) => JSON.stringify(o), (o: unknown) => JSON.stringify(o, null, 2), (o: unknown) => JSON.stringify(o, null, "\t")];
	return (shapes.find((f) => f(obj) === bare) ?? shapes[0]!)({ ...obj, pdfPaths: [...paths] });
}

// The pick's claims with those a live ink holds dropped, and the text to write when any were; or why it cannot come back.
// Under a new name a held claim comes back as the opened path, once.
async function dropHeld(disk: TakeBackDisk, session: TakeBackSession, pick: Pick, paths: readonly string[], path: string, newName: boolean): Promise<{ paths: readonly string[]; text?: string } | { blocked: string }> {
	if (!session.heldElsewhere || session.heldElsewhere(pick.id, paths).length === 0) return { paths };
	const page = await readTwice(disk, pick.file, session);
	if (page === undefined) return { blocked: "the open moved on" };
	if (page === null || page.id !== pick.id || (!newName && !page.paths.includes(path))) return { blocked: `${pick.file} could not be read` };
	const held = session.heldElsewhere(pick.id, page.paths);
	if (held.length === 0) return { paths: page.paths };
	const left = [...new Set(page.paths.map((p) => (held.includes(p) && newName ? path : p)).filter((p) => !held.includes(p)))];
	try {
		return { paths: left, text: withPaths(page.text, left) };
	} catch {
		return { blocked: `${pick.file} could not be read` };
	}
}

// A name in `dir` for `id` with `tag` that no file holds, as the store names its trash; null when none is free or the open moved on.
async function freeName(disk: TakeBackDisk, dir: string, id: string, tag: string, session?: TakeBackSession): Promise<string | null> {
	const base = `${dir}/${id}-${Date.now()}`;
	for (let n = 1; n <= 100; n++) {
		if (session && !session.ready()) return null;
		const name = `${base}${n > 1 ? `-${n}` : ""}-${tag}.json`;
		if (await absent(disk, name)) return name;
	}
	return null;
}

// The copy the wait would have let follow the file to the opened path: each id's newest generation only, the pick of one id only.
function afterWait(
	found: readonly { file: string; home: string; readings: TrashReading[] }[],
	pages: ReadonlyMap<string, { id: string; paths: string[] }>,
	family: string,
	session: TakeBackSession
): { pick: Pick; wipes: Wipe[]; from: readonly string[] } | { blocked: string } | { none: true } {
	if (!session.newNameFor || !session.copies) return { none: true };
	const newest = new Map<string, { file: string; home: string; own: TrashReading; paths: string[] }>();
	for (const f of found) {
		const page = pages.get(f.file);
		const own = page && f.readings.find((r) => r.id === page.id);
		if (!page || !own || familyOf(page.id) !== family) continue;
		const best = newest.get(own.id);
		if (!best || own.key > best.own.key) newest.set(own.id, { file: f.file, home: f.home, own, paths: page.paths });
	}
	let pick: (Pick & { from: readonly string[] }) | undefined;
	const wipes: Wipe[] = [];
	const ids: string[] = [];
	for (const { file, home, own, paths } of newest.values()) {
		if (!session.newNameFor(own.id, paths)) continue;
		if (BLOCKING.has(own.tag)) wipes.push({ file, id: own.id, key: own.key });
		else if (own.tag === "") {
			ids.push(own.id);
			pick ??= { file, home, id: own.id, key: own.key, from: paths };
		}
	}
	if (ids.length > 1) return { blocked: `${ids.join(" and ")} could each follow the file` };
	if (!pick) return wipes.length > 0 ? { blocked: `${wipes[0]!.file} is a Delete all copy` } : { none: true };
	const { from, ...chosen } = pick;
	return { pick: chosen, wipes, from };
}

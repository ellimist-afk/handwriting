import { sha256 } from "./Sha256";
export const HEAD_BYTES = 64 * 1024;

export const ID_HEX_CHARS = 32;

export function idInput(head: Uint8Array, byteLength: number): Uint8Array {
	const suffix = new TextEncoder().encode(`:${byteLength}`);
	const out = new Uint8Array(head.length + suffix.length);
	out.set(head, 0);
	out.set(suffix, head.length);
	return out;
}

export function headOf(bytes: ArrayBuffer | Uint8Array): Uint8Array {
	const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
	return view.subarray(0, Math.min(HEAD_BYTES, view.length));
}

export function toHex(digest: ArrayBuffer): string {
	const bytes = new Uint8Array(digest);
	let out = "";
	for (const b of bytes) out += b.toString(16).padStart(2, "0");
	return out;
}

export function idFromDigest(digest: ArrayBuffer): string {
	return `pdf-${toHex(digest).slice(0, ID_HEX_CHARS)}`;
}

export async function pdfInkIdFromHead(
	head: Uint8Array,
	byteLength: number,
	crypto?: Crypto
): Promise<string> {
	const input = idInput(headOf(head), byteLength);
	if (typeof crypto?.subtle?.digest === "function") {
		try {
			const digest = await crypto.subtle.digest("SHA-256", input.slice().buffer);
			return idFromDigest(digest);
		} catch {
			/* empty */
		}
	}
	return idFromDigest(sha256(input).buffer as ArrayBuffer);
}

export async function pdfInkId(bytes: ArrayBuffer | Uint8Array, crypto?: Crypto): Promise<string> {
	const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
	return pdfInkIdFromHead(headOf(view), view.length, crypto);
}

const INSTANCE = /^(pdf-[0-9a-f]+)(?:-(\d+))?$/;

export function isPdfInkId(id: string): boolean {
	return INSTANCE.test(id);
}

export function familyOf(id: string): string {
	const m = INSTANCE.exec(id);
	return m ? m[1]! : id;
}

export function nextInstanceId(family: string, taken: Iterable<string>): string {
	const used = new Set<number>();
	for (const id of taken) {
		const m = INSTANCE.exec(id);
		if (!m || m[1] !== family) continue;
		used.add(m[2] === undefined ? 1 : Number(m[2]));
	}
	for (let n = 1; ; n++) {
		if (!used.has(n)) return n === 1 ? family : `${family}-${n}`;
	}
}

export interface InstanceClaim {
	id: string;
	paths: string[];
	beforeList?: boolean;
}

export type InstanceChoice =
	| { id: string; action: "use" }
	| { id: string; action: "adopt"; pairedOver?: readonly string[] }
	| { id: string; action: "fresh"; heldFor?: readonly string[]; pairedOver?: readonly string[] };

export function trailingPartsShared(a: string, b: string): number {
	const x = a.split("/");
	const y = b.split("/");
	let n = 0;
	while (n < x.length && n < y.length && x[x.length - 1 - n] === y[y.length - 1 - n]) n++;
	return n;
}

export interface DeletedClaim {
	key: string;
	deleted: string;
	fresh: readonly string[];
	holdsAll?: boolean;
}

export function pairDeletedClaims(claims: readonly DeletedClaim[]): Map<string, string> {
	const pairs = claims.flatMap((c) =>
		[...new Set(c.fresh)].map((path) => ({ key: c.key, path, score: trailingPartsShared(c.deleted, path) }))
	);
	const scores = [...new Set(pairs.map((p) => p.score))].sort((a, b) => b - a);
	const paired = new Map<string, string>();
	const doneKeys = new Set<string>();
	const donePaths = new Set<string>();
	for (const score of scores) {
		const open = pairs.filter((p) => p.score === score && !doneKeys.has(p.key) && !donePaths.has(p.path));
		for (const p of open) {
			const keyAlone = open.filter((q) => q.key === p.key).length === 1;
			const pathAlone = open.filter((q) => q.path === p.path).length === 1;
			if (keyAlone && pathAlone) paired.set(p.key, p.path);
		}
		for (const p of open) {
			doneKeys.add(p.key);
			donePaths.add(p.path);
		}
	}
	return paired;
}

export interface WaitingDeletion {
	existing: ReadonlySet<string>;
	held: ReadonlySet<string>;
	paired: boolean;
	arrived: ReadonlySet<string>;
	ontoFamily?: string;
	cameWithInk?: true;
	newAtDefer?: ReadonlySet<string>;
	beforeList?: boolean;
	leaving?: ReadonlyMap<string, readonly string[]>;
}

export function isLeavingClaim(
	w: WaitingDeletion,
	deleted: string,
	id: string,
	claimsOf: (id: string) => readonly string[] | undefined
): boolean {
	const kept = w.leaving?.get(id);
	return kept !== undefined && kept.some((k) => k !== id && isDeletedClaim(w, k) && claimsOf(k)?.includes(deleted) === true);
}

export function isNewFor(w: { existing: ReadonlySet<string>; newAtDefer?: ReadonlySet<string> | undefined }, path: string): boolean {
	return !w.existing.has(path) && (w.newAtDefer === undefined || w.newAtDefer.has(path));
}

export function isDeletedClaim(w: WaitingDeletion, id: string): boolean {
	return !w.arrived.has(id) && (w.ontoFamily === undefined || familyOf(id) !== w.ontoFamily);
}

export interface WaitingClaim {
	id: string;
	deleted: string;
}

export function waitingKey(c: WaitingClaim): string {
	return `${c.id}\n${c.deleted}`;
}

export function waitingClaims(
	family: string,
	claims: Iterable<readonly [string, readonly string[]]>,
	waiting: ReadonlyMap<string, WaitingDeletion>,
	counted?: string
): WaitingClaim[] {
	const all = [...claims];
	const byId = new Map(all);
	const out: WaitingClaim[] = [];
	for (const [id, paths] of all) {
		if (familyOf(id) !== family) continue;
		for (const deleted of new Set(paths)) {
			const w = waiting.get(deleted);
			if (!w || !isDeletedClaim(w, id)) continue;
			if (id !== counted && isLeavingClaim(w, deleted, id, (k) => byId.get(k))) continue;
			out.push({ id, deleted });
		}
	}
	return out;
}

export function pairsByName(claims: readonly WaitingClaim[], waiting: ReadonlyMap<string, WaitingDeletion>): boolean {
	return claims.length >= 2 || claims.some((c) => waiting.get(c.deleted)?.paired === true);
}

export function offeredPaths(
	claims: readonly WaitingClaim[],
	now: readonly string[],
	inkClaims: ReadonlyMap<string, readonly string[]>,
	waiting: ReadonlyMap<string, WaitingDeletion>
): DeletedClaim[] {
	const claimers = new Map<string, Set<string>>();
	for (const [id, paths] of inkClaims) {
		for (const p of paths) {
			let ids = claimers.get(p);
			if (!ids) claimers.set(p, (ids = new Set()));
			ids.add(id);
		}
	}
	const claimedByOther = (id: string, q: string) => [...(claimers.get(q) ?? [])].some((other) => other !== id);
	const listed = new Set(now);
	return claims.map((c) => {
		const w = waiting.get(c.deleted)!;
		const holdsAll = [...w.held].some((q) => !listed.has(q));
		return {
			key: waitingKey(c),
			deleted: c.deleted,
			fresh: now.filter((q) => isNewFor(w, q) && (!claimedByOther(c.id, q) || w.held.has(q))),
			...(holdsAll ? { holdsAll: true } : {}),
		};
	});
}

export function pairWaiting(
	offered: readonly DeletedClaim[],
	isFamily: (path: string) => boolean,
	waiting: ReadonlyMap<string, WaitingDeletion>
): Map<string, string> {
	const pairs = pairDeletedClaims(offered.map((o) => ({ ...o, fresh: o.fresh.filter(isFamily) })));
	for (const o of offered) {
		const q = pairs.get(o.key);
		if (q !== undefined && (o.holdsAll === true || waiting.get(o.deleted)?.held.has(q))) pairs.delete(o.key);
	}
	return pairs;
}

export interface FreshPaths {
	paths: readonly string[];
	families: ReadonlyMap<string, string | null>;
	claims: ReadonlyMap<string, readonly string[]>;
}

function adoptsPending(
	c: InstanceClaim,
	path: string,
	exists: (path: string) => boolean,
	waiting: ReadonlyMap<string, WaitingDeletion>,
	claimsOf: (id: string) => readonly string[] | undefined
): boolean {
	const gone = (p: string) => {
		const w = waiting.get(p);
		return !exists(p) || (w !== undefined && w.existing.has(p) && isDeletedClaim(w, c.id));
	};
	return (
		c.paths.every(gone) &&
		c.paths.some((p) => {
			const w = waiting.get(p);
			return w !== undefined && isDeletedClaim(w, c.id) && isNewFor(w, path) && !isLeavingClaim(w, p, c.id, claimsOf);
		})
	);
}

export function followsAfterWait(
	id: string,
	paths: readonly string[],
	path: string,
	exists: (path: string) => boolean,
	ended: ReadonlyMap<string, WaitingDeletion | null>,
	waitingNow: (path: string) => boolean
): boolean {
	const done = new Map<string, WaitingDeletion>();
	for (const p of paths) {
		const w = ended.get(p);
		if (w === null || waitingNow(p)) return false;
		if (w !== undefined && (w.paired || w.held.has(path))) return false;
		if (w !== undefined) done.set(p, w);
	}
	return adoptsPending({ id, paths: [...paths] }, path, exists, done, () => undefined);
}

function waitingAtOpen(
	family: string,
	candidates: readonly InstanceClaim[],
	waiting: ReadonlyMap<string, WaitingDeletion>
): WaitingClaim[] {
	return waitingClaims(family, candidates.map((c) => [c.id, c.paths] as const), waiting);
}

export function mayPairOnOpen(
	family: string,
	candidates: readonly InstanceClaim[],
	waiting: ReadonlyMap<string, WaitingDeletion>
): boolean {
	return pairsByName(waitingAtOpen(family, candidates, waiting), waiting);
}

export function familiesToReadForOpen(
	family: string,
	path: string,
	candidates: readonly InstanceClaim[],
	waiting: ReadonlyMap<string, WaitingDeletion>,
	now: readonly string[],
	inkClaims: ReadonlyMap<string, readonly string[]>
): string[] {
	const claims = waitingAtOpen(family, candidates, waiting);
	if (!pairsByName(claims, waiting)) return [];
	const offered = offeredPaths(claims, now, claimsNamingInk(inkClaims, candidates), waiting);
	return [...new Set(offered.flatMap((o) => o.fresh))].filter((q) => q !== path);
}

function claimsNamingInk(
	claims: ReadonlyMap<string, readonly string[]>,
	candidates: readonly InstanceClaim[]
): ReadonlyMap<string, readonly string[]> {
	const early = new Set(candidates.filter((c) => c.beforeList === true).map((c) => c.id));
	if (early.size === 0) return claims;
	return new Map([...claims].filter(([id]) => !early.has(id)));
}

const MOST_UNREAD_TRIED = 6;

function namedForOpen(
	family: string,
	path: string,
	claims: readonly WaitingClaim[],
	waiting: ReadonlyMap<string, WaitingDeletion>,
	fresh: FreshPaths
): { decided: boolean; id?: string; heldFor?: string[] } {
	const offered = offeredPaths(claims, fresh.paths, fresh.claims, waiting);
	const idOf = new Map(claims.map((c) => [waitingKey(c), c.id]));
	const unread = [...new Set(offered.flatMap((o) => o.fresh))].filter((q) => q !== path && !fresh.families.has(q));
	if (unread.length > MOST_UNREAD_TRIED) return { decided: false };
	let answer: string | null | undefined;
	for (let mask = 0; mask < 1 << unread.length; mask++) {
		const assumed = new Set(unread.filter((_, i) => (mask >> i) & 1));
		const isFamily = (q: string) => q === path || fresh.families.get(q) === family || assumed.has(q);
		const pairs = pairWaiting(offered, isFamily, waiting);
		const key = offered.find((o) => pairs.get(o.key) === path)?.key;
		const id = key === undefined ? null : idOf.get(key)!;
		if (answer !== undefined && answer !== id) return { decided: false };
		answer = id;
	}
	if (answer) return { decided: true, id: answer };
	return { decided: true, heldFor: [...new Set(offered.filter((o) => o.fresh.includes(path)).map((o) => o.deleted))] };
}

function goneNearest(gone: readonly InstanceClaim[], path: string): InstanceClaim | undefined {
	if (gone.length === 0) return undefined;
	const scores = gone.map((c) => Math.max(...c.paths.map((p) => trailingPartsShared(p, path))));
	const top = Math.max(...scores);
	return gone[scores.indexOf(top)];
}

export function chooseInstance(
	family: string,
	path: string,
	candidates: readonly InstanceClaim[],
	exists: (path: string) => boolean,
	waiting: ReadonlyMap<string, WaitingDeletion> = new Map(),
	fresh?: FreshPaths,
	oldNames: ReadonlyMap<string, WaitingDeletion> = new Map()
): InstanceChoice {
	const known = waiting.get(path);
	const renamedOnto = known?.existing.has(path) === true;
	if (renamedOnto && known.cameWithInk !== true && known.ontoFamily !== family) {
		waiting = new Map(waiting).set(path, { ...known, ontoFamily: family });
	}
	const here = waiting.get(path);
	const adoptWaiting = oldNames.size === 0 ? waiting : new Map([...oldNames, ...waiting]);
	const claimsHere = (c: InstanceClaim) => c.paths.includes(path) && (!renamedOnto || (here !== undefined && !isDeletedClaim(here, c.id)));
	for (const c of candidates) {
		if (c.beforeList !== true && claimsHere(c)) return { id: c.id, action: "use" };
	}
	const claims = waitingAtOpen(family, candidates, waiting);
	let heldFor: string[] | undefined;
	let marks: { pairedOver?: readonly string[] } = {};
	if (!pairsByName(claims, waiting)) {
		const claimsOf = (id: string) => candidates.find((c) => c.id === id)?.paths;
		const adopter = candidates.find((c) => adoptsPending(c, path, exists, adoptWaiting, claimsOf));
		if (adopter) return { id: adopter.id, action: "adopt" };
	} else {
		marks = { pairedOver: [...new Set(claims.map((c) => c.deleted))] };
		const listFull = !claims.some((c) => waiting.get(c.deleted)?.beforeList === true);
		const named: { decided: boolean; id?: string; heldFor?: string[] } =
			fresh && listFull
				? namedForOpen(family, path, claims, waiting, { ...fresh, claims: claimsNamingInk(fresh.claims, candidates) })
				: { decided: false };
		if (named.id !== undefined) return { id: named.id, action: "adopt", ...marks };
		if (named.decided) heldFor = named.heldFor;
	}
	const early = candidates.find((c) => c.beforeList === true && claimsHere(c));
	if (early) return { id: early.id, action: "use" };
	for (const c of candidates) {
		if (c.paths.length === 0) return { id: c.id, action: "adopt", ...marks };
	}
	const gone = goneNearest(
		candidates.filter((c) => c.paths.every((p) => !exists(p) && !adoptWaiting.has(p))),
		path
	);
	if (gone) return { id: gone.id, action: "adopt", ...marks };
	return {
		id: nextInstanceId(
			family,
			candidates.map((c) => c.id)
		),
		action: "fresh",
		...(heldFor && heldFor.length > 0 ? { heldFor } : {}),
		...marks,
	};
}

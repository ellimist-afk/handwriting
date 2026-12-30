import { tl } from "../i18n/tl";
import type { InkStroke } from "../ink/Stroke";
import { strokeRev } from "../ink/StrokeRev";
import { cardAttachmentData, readCardAttachment, type AttachmentData, type CardAttachment } from "../inline/InkAttachments";
import { emptyPage, parsePage, serializePage, type PageData } from "../model/PageData";
import { contentStamp } from "../persistence/PageStore";
import { boardSaves } from "../persistence/PageStoreWrite";
import type { BoardDeleted } from "../settings/SettingsModel";
import { isBoardInkId, isBoardPath } from "./BoardId";

export { BOARD_ID_SUFFIX, isBoardInkId, newBoardInkId } from "./BoardId";

export interface BoardFileStat {
	mtime: number;
	size: number;
}

function canonical(value: unknown): string {
	if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
	if (value !== null && typeof value === "object") {
		const record = value as Record<string, unknown>;
		return `{${Object.keys(record).sort().filter((k) => record[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonical(record[k])}`).join(",")}}`;
	}
	return JSON.stringify(value) ?? "null";
}

function savedForm(s: InkStroke, extra: Record<string, unknown> | undefined): string {
	const rev = strokeRev(s);
	const known = forms.get(s);
	if (known && known.extra === extra && known.rev === rev) return known.form;
	const page = emptyPage("saved-form");
	page.strokes = [s];
	if (extra) page.unknownByObject[s.id] = extra;
	const record = (JSON.parse(serializePage(page)) as { strokes: Array<Record<string, unknown>> }).strokes[0] ?? {};
	delete record.id;
	const form = canonical(record);
	forms.set(s, { extra, rev, form });
	return form;
}

type Fields = Record<string, unknown> | undefined;
const forms = new WeakMap<InkStroke, { extra: Fields; rev: number; form: string }>();
const extras = new WeakMap<InkStroke, Record<string, unknown>>();
const twins = new WeakMap<InkStroke, { stroke: InkStroke; extra: Fields; rev: number; likeExtra: Fields; likeRev: number }>();

function sameData(a: unknown, b: unknown): boolean {
	if (a === b) return true;
	if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
	if (Array.isArray(a) || Array.isArray(b)) {
		if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
		for (let i = 0; i < a.length; i++) if (!sameData(a[i], b[i])) return false;
		return true;
	}
	const x = a as Record<string, unknown>;
	const y = b as Record<string, unknown>;
	const keys = Object.keys(x);
	if (keys.length !== Object.keys(y).length) return false;
	for (const k of keys) if (!Object.prototype.hasOwnProperty.call(y, k) || !sameData(x[k], y[k])) return false;
	return true;
}

function formLike(s: InkStroke, extra: Fields, like: InkStroke | undefined): string {
	if (!like || like === s || s.lineAnchor || like.lineAnchor) return savedForm(s, extra);
	const likeExtra = extras.get(like);
	const twin = twins.get(like);
	const asTwin = twin !== undefined && twin.likeExtra === likeExtra && twin.likeRev === strokeRev(like) && twin.rev === strokeRev(twin.stroke) &&
		sameData(extra, twin.extra) && sameData(s, twin.stroke);
	if (asTwin || (sameData(extra, likeExtra) && sameData(s, like))) {
		const form = savedForm(like, likeExtra);
		forms.set(s, { extra, rev: strokeRev(s), form });
		return form;
	}
	const form = savedForm(s, extra);
	if (form === savedForm(like, likeExtra)) twins.set(like, { stroke: s, extra, rev: strokeRev(s), likeExtra, likeRev: strokeRev(like) });
	return form;
}

export function sameBoardStroke(a: InkStroke, b: InkStroke): boolean {
	return a === b || (a.id === b.id && savedForm(a, extras.get(a)) === savedForm(b, extras.get(b)));
}

function rememberExtras(page: PageData, strokes: readonly InkStroke[]): void {
	for (const s of strokes) {
		const extra = page.unknownByObject[s.id];
		if (extra) extras.set(s, extra);
		else extras.delete(s);
	}
}

export function boardAlternates(s: InkStroke, record = savedForm(s, extras.get(s))): string[] {
	const derive = (id: string) => id + "-" + contentStamp(id + "|" + record).replace(/:/g, "-");
	const parent = s.id.replace(/-\d+-\d+-\d+$/, "");
	const ids = [derive(s.id)];
	if (parent !== s.id && derive(parent) === s.id) ids.push(parent);
	return ids;
}

export function displacedBoardStroke(s: InkStroke): InkStroke {
	const copy = { ...s, id: boardAlternates(s)[0]! };
	const extra = extras.get(s);
	if (extra) extras.set(copy, extra);
	return copy;
}

export function matchesBoardAlias(s: InkStroke, candidate: InkStroke): boolean {
	const record = savedForm(s, extras.get(s));
	return boardAlternates(s, record).includes(candidate.id) && savedForm(candidate, extras.get(candidate)) === record;
}

type Mark = NonNullable<PageData["gone"]>[number];

function topMarks(lists: readonly (readonly Mark[] | undefined)[]): Map<string, Mark> {
	const top = new Map<string, Mark>();
	for (const list of lists) {
		for (const entry of list ?? []) {
			const key = entry.id + "|" + entry.form;
			const prior = top.get(key);
			if (!prior || entry.n > prior.n || (entry.n === prior.n && entry.live)) top.set(key, entry);
		}
	}
	return top;
}

function strokeDecision(s: InkStroke, record: string, marks: ReadonlyMap<string, Mark>, resolved = s.id): {
	id: string; form: string; n: number; live: boolean;
} {
	const form = contentStamp(s.id + "|" + record);
	const exact = marks.get(s.id + "|" + form);
	const alternatives = new Set(boardAlternates(s, record));
	if (resolved !== s.id) alternatives.add(resolved);
	const matches: Mark[] = [];
	for (const id of alternatives) {
		const other = marks.get(id + "|" + contentStamp(id + "|" + record));
		if (other) matches.push(other);
	}
	const alternate = matches.length === 1 ? matches[0] : undefined;
	const target = exact ?? alternate;
	const winner = alternate && (!exact || alternate.n > exact.n || (alternate.n === exact.n && alternate.live))
		? alternate : exact;
	return { id: target?.id ?? s.id, form: target?.form ?? form, n: winner?.n ?? 0, live: winner?.live ?? true };
}

function applyAction(board: OpenBoard, strokes: readonly InkStroke[], removed: readonly string[]): void {
	const named = new Set(removed);
	const next = strokes.slice();
	const incoming = new Map(next.map((s) => [s.id, s]));
	const marks = topMarks([board.gone]);
	if (board.base) {
		const fields = board.base.unknownByObject;
		let updated: PageData["unknownByObject"] | undefined;
		for (const s of strokes) {
			const own = extras.get(s);
			if (fields[s.id] === own) continue;
			updated ??= Object.assign(Object.create(null) as PageData["unknownByObject"], fields);
			if (own) updated[s.id] = own;
			else delete updated[s.id];
		}
		if (updated) board.base = { ...board.base, unknownByObject: updated };
	}
	const formOf = (s: InkStroke) => contentStamp(s.id + "|" + savedForm(s, extras.get(s)));
	for (const [i, old] of board.strokes.entries()) {
		const replacement = incoming.get(old.id);
		if (!named.has(old.id)) {
			if (!replacement) next.splice(i, 0, old);
			continue;
		}
		const { id, form, n } = strokeDecision(old, savedForm(old, extras.get(old)), marks);
		if (replacement && formOf(replacement) === formOf(old)) continue;
		const key = id + "|" + form;
		marks.set(key, { id, form, n: n + 1, live: false });
	}
	if (marks.size) {
		const prior = new Map(board.strokes.map((s) => [s.id, s]));
		for (const s of strokes) {
			const old = prior.get(s.id);
			if (old && (old === s || formOf(old) === formOf(s))) continue;
			const { id, form, n } = strokeDecision(s, savedForm(s, extras.get(s)), marks);
			if (n) marks.set(id + "|" + form, { id, form, n: n + 1, live: true });
		}
	}
	if (board.lentInk.size > 0) {
		const before = new Map(board.strokes.map((s) => [s.id, s]));
		for (const s of strokes) {
			const old = before.get(s.id);
			if (old && board.lentInk.has(s.id) && !sameBoardStroke(old, s)) board.lentInk.delete(s.id);
		}
	}
	board.gone = [...marks.values()];
	board.strokes = next;
}

function markErased(board: OpenBoard, s: InkStroke): void {
	const marks = topMarks([board.gone]);
	const { id, form, n } = strokeDecision(s, savedForm(s, extras.get(s)), marks);
	marks.set(id + "|" + form, { id, form, n: n + 1, live: false });
	board.gone = [...marks.values()];
}

export function unionPages(
	pages: readonly PageData[],
	memory: readonly InkStroke[] = [],
	marks = topMarks(pages.map((page) => page.gone))
): { strokes: InkStroke[]; unknown: Record<string, Record<string, unknown>>; members: Array<Map<string, string>> } {
	const held = new Map(memory.map((s) => [s.id, s] as const));
	const kept = new Map<string, string>();
	const placed = new Map<string, InkStroke>();
	const lists = pages.map(() => [] as string[]);
	const unknown = Object.create(null) as Record<string, Record<string, unknown>>;
	const aliases = new Map<string, Set<string>>();
	for (const page of pages) {
		for (const s of page.strokes) {
			if (!/-\d+-\d+-\d+$/.test(s.id)) continue;
			let forms = aliases.get(s.id);
			if (!forms) {
				forms = new Set<string>();
				aliases.set(s.id, forms);
			}
			forms.add(savedForm(s, page.unknownByObject[s.id]));
		}
	}
	const members = pages.map(() => new Map<string, string>());
	for (const [i, page] of pages.entries()) {
		for (const s of page.strokes) {
			const extra = page.unknownByObject[s.id];
			const record = formLike(s, extra, held.get(s.id));
			const resolve = (id: string) => s.id + "-" + contentStamp(id + "|" + record).replace(/:/g, "-");
			const alias = resolve(s.id);
			let id = aliases.get(alias)?.has(record) ? alias : s.id;
			while (kept.has(id) && kept.get(id) !== record) id = resolve(id);
			if (marks.size && !strokeDecision(s, record, marks, id).live) continue;
			members[i]!.set(s.id, id);
			lists[i]!.push(id);
			if (kept.has(id)) continue;
			kept.set(id, record);
			const mine = held.get(id);
			placed.set(id, mine && savedForm(mine, extras.get(mine)) === record ? mine : id === s.id ? s : { ...s, id });
			if (extra) unknown[id] = extra;
		}
	}
	return { strokes: mergeOrder(lists, (id) => placed.get(id)!.createdAt).map((id) => placed.get(id)!), unknown, members };
}

function mergeOrder(lists: readonly (readonly string[])[], drawn: (id: string) => number): string[] {
	const links = new Map<string, { prev: string | null; next: string | null }>();
	const ends = { head: null as string | null, tail: null as string | null };
	const put = (run: readonly string[], before: string | null): void => {
		for (const id of run) {
			const prev = before === null ? ends.tail : links.get(before)!.prev;
			links.set(id, { prev, next: before });
			if (prev === null) ends.head = id;
			else links.get(prev)!.next = id;
			if (before === null) ends.tail = id;
			else links.get(before)!.prev = id;
		}
	};
	for (const order of lists) {
		const run: string[] = [];
		const waiting = new Set<string>();
		let last: string | null = null;
		const at = new Map<string, number>();
		for (let id = ends.head; id !== null; id = links.get(id)!.next) at.set(id, at.size);
		const place = (bound: string | null): void => {
			if (run.length === 0) return;
			const between = last !== null && bound !== null;
			let before = last === null ? ends.head : links.get(last)!.next;
			if (between && !(at.get(last!)! < at.get(bound)!)) {
				put(run.splice(0), before);
				return;
			}
			const rest = new Map<string, number>();
			let least = Infinity;
			for (let id = bound === null ? ends.tail : links.get(bound)!.prev; id !== null && id !== last; id = links.get(id)!.prev) rest.set(id, (least = Math.min(least, drawn(id))));
			const passes = (id: string, by: number): boolean => (between ? rest.get(id)! < by : !(rest.get(id)! > by));
			for (const id of run.splice(0)) {
				while (before !== null && before !== bound && passes(before, drawn(id))) before = links.get(before)!.next;
				put([id], before);
			}
		};
		for (const id of order) {
			if (!links.has(id)) {
				if (!waiting.has(id)) run.push(id);
				waiting.add(id);
				continue;
			}
			place(id);
			last = id;
		}
		place(null);
	}
	const out: string[] = [];
	for (let id = ends.head; id !== null; id = links.get(id)!.next) out.push(id);
	return out;
}

export function liveMembers(ids: readonly string[], live: ReadonlySet<string>, cuts: ReadonlyMap<string, readonly InkStroke[]>): string[] {
	const out: string[] = [];
	const seen = new Set<string>();
	const walk = (id: string): void => {
		if (seen.has(id)) return;
		seen.add(id);
		if (live.has(id)) out.push(id);
		else for (const p of cuts.get(id) ?? []) walk(p.id);
	};
	for (const id of ids) walk(id);
	return out;
}

function memberIn(id: string, i: number, pages: readonly PageData[], members: ReadonlyArray<ReadonlyMap<string, string>>, live: ReadonlySet<string>): string[] {
	const own = members[i];
	if (!own) return live.has(id) ? [id] : [];
	const at = own.get(id);
	if (at !== undefined) return [at];
	if (pages[i]!.strokes.some((s) => s.id === id)) return [];
	const from = members.find((m) => m.has(id))?.get(id);
	if (from !== undefined) return [from];
	return live.has(id) ? [id] : [];
}

const MERGE_ROUNDS = 3;

export const BOARD_DELETE_GRACE_MS = 10_000;

export const BOARD_RESTORED_TIME_SLACK_MS = 2000;

export interface BoardRead {
	data: PageData;
	damaged?: boolean;
	futureVersion?: number;
}

export interface BoardStoreHost {
	settingsReadFailed?(): boolean;
	owners(): Record<string, string>;
	released?(): Record<string, true>;
	deleted?(): Record<string, BoardDeleted>;
	fileTime?(path: string): number | null;
	fileStat?(path: string): BoardFileStat | null;
	trashHolds?(ids: readonly string[]): Promise<Set<string>>;
	inTrash?: { paths(id: string): Promise<string[]>; read(path: string): Promise<string> };
	saveOwners(): void;
	newId(): string;
	load(id: string): Promise<BoardRead | null>;
	schedule(id: string, page: PageData): void;
	saveNow(id: string, page: PageData): Promise<void>;
	landed(page: PageData): boolean;
	listIds?(cut: Set<string>): Promise<string[]>;
	remove(id: string): Promise<boolean>;
	exists(path: string): boolean;
	setTimer(fn: () => void, ms: number): number;
	clearTimer(handle: number): void;
	notice(text: string): void;
	now?(): number;
}

const BOARD_QUIET_MS = 1500;

const BOARD_EXIT_LOOK_MS = 1000;

interface OpenBoard {
	path: string;
	id: string | null;
	base: PageData | null;
	readBase?: PageData;
	clash?: boolean;
	gone?: Mark[];
	strokes: InkStroke[];
	count: number;
	loading: boolean;
	loaded: Promise<void>;
	locked: boolean;
	unread: string[];
	beside: Map<string, PageData>;
	fromFiles: Set<string>;
	lent: Map<string, readonly string[]>;
	lentInk: Map<string, readonly string[]>;
	behind: Map<string, BoardRead>;
	catching?: Promise<void>;
	sent?: PageData;
	passed: Set<string>;
	taken: Set<string>;
	built: number;
	penAt: number;
	looking?: boolean;
	spare?: string;
	kept?: Set<string>;
	everKept?: Set<string>;
	early?: Map<object, readonly InkStroke[]>;
	cuts: Map<string, readonly InkStroke[]>;
	cards: CardAttachment[];
	others: AttachmentData[];
	unsaved?: boolean;
}

function blankCopy(path: string, id: string | null, count: number, loading: boolean): OpenBoard {
	return {
		path, id, base: null, strokes: [], count, loading, loaded: Promise.resolve(), locked: false, unread: [], cuts: new Map(), cards: [], others: [],
		beside: new Map(), fromFiles: new Set(), lent: new Map(), lentInk: new Map(), behind: new Map(), passed: new Set(), taken: new Set(), built: 0, penAt: 0,
	};
}

export interface BoardEarlyInk {
	hold(strokes: readonly InkStroke[]): void;
	done(): boolean;
}

function earlyStrokes(board: OpenBoard): InkStroke[] {
	return [...(board.early?.values() ?? [])].flat();
}

export interface BoardInkFiles {
	externallyChanged(id: string, includeUntracked?: boolean): Promise<boolean>;
	hasQueuedWrite(id: string): boolean;
	resolveFor(id: string): Promise<{ path: string; found: boolean }>;
	readText(path: string): Promise<string>;
}

interface BoardReloadProbe {
	present: (id: string) => Promise<boolean>;
	changed: (id: string, unseen?: boolean) => Promise<boolean>;
	queued: (id: string) => boolean;
	list: boolean;
}

interface Leave {
	board: OpenBoard;
	handed: Promise<void>;
}

interface PendingDelete {
	path: string;
	timer: number;
	taken: boolean;
	at: number;
	stat?: BoardFileStat;
	early?: boolean;
	held?: boolean;
}

interface RecentCreate {
	path: string;
	at: number;
	stat?: BoardFileStat;
}

type Found = { kind: "one"; to: string } | { kind: "two" } | null;

export class BoardStore {
	private readonly boards = new Map<string, OpenBoard>();
	private readonly pendingDeletes = new Map<string, PendingDelete>();
	private readonly recentCreates: RecentCreate[] = [];
	private startList: Map<string, BoardFileStat> | null = null;
	private startListRead = false;
	private listingWatched = false;
	private readonly retiring = new Map<string, PendingDelete | null>();
	private readonly renameListeners = new Set<(oldPath: string, newPath: string) => void>();
	private readonly commitListeners = new Set<(path: string) => void>();
	private readonly lockListeners = new Set<(path: string) => void>();
	private readonly leaving = new Set<Leave>();
	private files: BoardInkFiles | null = null;
	private locking: OpenBoard | null = null;
	private readonly leftAsFound = new Map<string, string>();

	constructor(private readonly host: BoardStoreHost) {}

	idForPath(path: string): string | null {
		return this.idsForPath(path)[0] ?? null;
	}

	private idsForPath(path: string): string[] {
		const owners = this.host.owners();
		return Object.keys(owners).filter((id) => owners[id] === path && !this.pendingDeletes.get(id)?.taken);
	}

	private settingsUnread(): boolean {
		return this.host.settingsReadFailed?.() === true;
	}

	private noticeLocked(): void {
		this.host.notice(tl("Handwriting: this board's ink file could not be read so new ink is not being saved."));
	}

	async open(path: string): Promise<InkStroke[]> {
		let board = this.boards.get(path);
		if (board) board.count++;
		else {
			board = blankCopy(path, this.idForPath(path), 1, true);
			this.boards.set(path, board);
			board.loaded = this.read(board);
		}
		await board.loaded;
		return board.strokes.slice();
	}

	locked(path: string): boolean {
		return this.boards.get(path)?.locked === true;
	}

	private async read(board: OpenBoard): Promise<void> {
		try {
			for (const leave of [...this.leaving]) if (leave.board !== board && leave.board.path === board.path) await leave.handed;
			if (this.keepsDeleted()) await this.takeBackDeleted(board.path);
			const ids = this.idsForPath(board.path).filter((id) => id !== board.spare);
			const reads: Array<{ id: string; read: BoardRead }> = [];
			for (const id of ids) {
				const read = await this.load(id, board);
				if (read && this.host.owners()[id] === board.path) {
					reads.push({ id, read });
					board.taken.add(id);
				}
			}
			if (this.host.listIds) {
				for (const found of await this.reclaim(board.path)) {
					if (ids.includes(found.id)) continue;
					ids.push(found.id);
					reads.push(found);
					board.taken.add(found.id);
				}
			}
			this.dropMoved(board, reads, null);
			reads.sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
			const pages = reads.filter(({ read }) => read.damaged !== true).map(({ read }) => read.data);
			const fileLocked = reads.some(({ read }) => read.damaged === true || read.futureVersion !== undefined);
			board.locked = fileLocked || this.settingsUnread();
			board.id = reads[0]?.id ?? null;
			board.readBase = reads[0]?.read.data;
			board.unread = ids.filter((id) => !reads.some((r) => r.id === id) && this.host.owners()[id] === board.path);
			for (const page of pages) this.noteRead(board, page);
			this.takeUnion(board, pages);
			this.noteRead(board, board);
			board.unsaved = board.id !== null && !(board.base?.boardPaths ?? []).includes(board.path);
			const live = this.boards.get(board.path) === board;
			if (fileLocked && live) this.noticeLocked();
			this.lockClash(board);
			if (!board.locked && live && reads.length > 1) await this.merge(board, reads.map(({ id, read }) => ({ id, data: read.data })));
		} catch (err) {
			if (this.boards.get(board.path) === board) this.boards.delete(board.path);
			board.locked = true;
			throw err;
		} finally {
			board.loading = false;
			if (board.locked) this.keepDrawn(board);
		}
	}

	earlyInk(path: string): BoardEarlyInk | null {
		const board = this.boards.get(path);
		if (!board) return null;
		const early = (board.early ??= new Map<object, readonly InkStroke[]>());
		const pane = {};
		return {
			hold: (strokes) => {
				const now = new Set(strokes.map((s) => s.id));
				const erased = (early.get(pane) ?? []).filter((s) => !now.has(s.id) && board.everKept?.has(s.id));
				for (const s of erased) markErased(board, s);
				if (erased.length > 0) board.strokes = board.strokes.filter((s) => !erased.some((e) => e.id === s.id));
				early.set(pane, strokes);
				if (board.locked || erased.length > 0) this.keepDrawn(board, erased.length > 0);
			},
			done: () => {
				if (!early.delete(pane)) return false;
				if (early.size === 0) {
					board.spare = undefined;
					board.kept = undefined;
				}
				return true;
			},
		};
	}

	keepEarlyAtTurnOff(): void {
		for (const board of [...this.boards.values()]) {
			if (!board.loading || earlyStrokes(board).length === 0) continue;
			this.keepDrawn(board);
			board.early?.clear();
			this.boards.delete(board.path);
		}
	}

	private dropMoved(board: OpenBoard, reads: Array<{ id: string; read: BoardRead }>, own: string | null): void {
		const owners = this.host.owners();
		for (let i = reads.length - 1; i >= 0; i--) {
			const id = reads[i]!.id;
			if (owners[id] === board.path) continue;
			reads.splice(i, 1);
			if (id !== own) board.taken.delete(id);
		}
	}

	began(path: string): void {
		const board = this.boards.get(path);
		if (board) board.penAt = this.now();
	}

	private now(): number {
		return this.host.now?.() ?? Date.now();
	}

	private noteRead(board: OpenBoard, page: { strokes: readonly InkStroke[] }): void {
		for (const s of page.strokes) board.fromFiles.add(s.id);
	}

	private async load(id: string, reader?: OpenBoard): Promise<BoardRead | null> {
		const read = await this.host.load(id);
		if (!read || read.damaged === true) return read;
		for (const board of [...this.boards.values()]) {
			if (board.spare === id) {
				board.spare = undefined;
				board.kept = undefined;
			}
			if (board === reader || !board.taken.has(id)) continue;
			board.behind.set(id, read);
			const stands = !board.loading && !board.locked && !this.settingsUnread() && this.host.owners()[id] === board.path;
			if (stands && read.futureVersion === undefined) this.takeReads(board, [{ id, read }], false, board.built);
		}
		return read;
	}

	private catchUp(board: OpenBoard): Promise<void> {
		const id = board.id;
		if (board.catching || !id || !board.behind.has(id)) return board.catching ?? Promise.resolve();
		const run = async (): Promise<void> => {
			const built = board.built;
			let read: BoardRead | null = null;
			try {
				read = await this.load(id, board);
			} catch (err) {
				console.error("[handwriting] a board's ink file could not be read again before its save", err);
			}
			if (board.id !== id || board.locked) return;
			if (this.unclaimed(board)) {
				this.keepDrawn(board);
				return;
			}
			if (!read || read.damaged === true) this.takeKept(board);
			else this.takeReads(board, [{ id, read }], read.futureVersion !== undefined, built, undefined, false);
		};
		const catching = run().finally(() => {
			if (board.catching === catching) board.catching = undefined;
		});
		board.catching = catching;
		return catching;
	}

	private takeKept(board: OpenBoard): void {
		const id = board.id;
		const read = id === null ? undefined : board.behind.get(id);
		if (!id || !read || board.locked || this.host.owners()[id] !== board.path) return;
		if (!this.takeReads(board, [{ id, read }], read.futureVersion !== undefined, board.built, undefined, false, false)) return;
		void Promise.resolve().then(() => {
			if (this.boards.get(board.path) !== board) return;
			for (const fn of [...this.commitListeners]) fn(board.path);
		});
	}

	private save(board: OpenBoard): void {
		if (!board.id) return;
		if (!board.behind.has(board.id)) {
			this.send(board);
			return;
		}
		this.catchUp(board)
			.then(() => {
				if (this.boards.get(board.path) === board && board.id && board.unsaved && !board.loading && !board.locked && !this.settingsUnread() && !this.unclaimed(board)) this.send(board);
			})
			.catch((err: unknown) => console.error("[handwriting] a board's ink file could not be read again before its save", err));
	}

	private sendWaiting(board: OpenBoard): void {
		if (!board.catching || !board.id || !board.unsaved || board.loading || board.locked || this.settingsUnread() || this.unclaimed(board)) return;
		this.takeKept(board);
		if (board.locked) return;
		this.send(board);
	}

	private send(board: OpenBoard): void {
		const page = this.page(board);
		board.sent = page;
		this.host.schedule(board.id as string, page);
	}

	async reloadOpen(files: BoardInkFiles, list: boolean): Promise<boolean> {
		this.files = files;
		if (this.boards.size === 0) return false;
		const probe: BoardReloadProbe = {
			present: async (id) => (await files.resolveFor(id)).found,
			changed: (id, unseen) => this.arrived(files, id, unseen),
			queued: (id) => files.hasQueuedWrite(id),
			list,
		};
		let took = false;
		for (const board of [...this.boards.values()]) {
			if (board.looking) continue;
			board.looking = true;
			try {
				if (await this.reload(board, probe)) took = true;
			} catch (err) {
				console.error("[handwriting] live-reload poll failed for a board", err);
			} finally {
				board.looking = false;
			}
		}
		return took;
	}

	private async arrived(files: BoardInkFiles, id: string, unseen = false): Promise<boolean> {
		if (!(await files.externallyChanged(id, true)) && !unseen) return false;
		const at = await files.resolveFor(id);
		if (!at.found) return false;
		const text = await files.readText(at.path);
		const stamp = contentStamp(text);
		if (this.leftAsFound.get(id) === stamp) return false;
		const read = parsePage(text, id);
		if (read.damaged || read.futureVersion !== undefined) {
			this.leftAsFound.set(id, stamp);
			return false;
		}
		this.leftAsFound.delete(id);
		return !files.hasQueuedWrite(id);
	}

	private async reload(board: OpenBoard, probe: BoardReloadProbe): Promise<boolean> {
		const stands = (): boolean => this.boards.get(board.path) === board && !board.loading && !board.locked && !this.settingsUnread();
		if (!stands()) return false;
		const up = this.now() - board.penAt;
		if (up >= 0 && up < BOARD_QUIET_MS) return false;
		let changed = this.dropMovedInk(board);
		if (board.id && !probe.queued(board.id)) {
			const gone = async (): Promise<Set<string>> => {
				const away = new Set<string>();
				for (const id of this.lenders(board)) if (!probe.queued(id) && !(await probe.present(id))) away.add(id);
				return away;
			};
			if (await this.takeBack(board, gone, () => stands() && !this.unclaimed(board), true)) changed = true;
			if (!stands()) return changed;
		}
		const due: string[] = [];
		for (const id of this.idsForPath(board.path)) {
			if (probe.queued(id)) continue;
			if (await probe.changed(id, !board.taken.has(id) || board.behind.has(id))) due.push(id);
			if (!stands()) return changed;
		}
		const found = probe.list ? await this.reclaim(board.path, board.passed, probe.changed) : [];
		return (await this.takeIn(board, due, found, probe.queued)) || changed;
	}

	private async takeIn(board: OpenBoard, ids: readonly string[], found: ReadonlyArray<{ id: string; read: BoardRead }> = [], queued?: (id: string) => boolean): Promise<boolean> {
		const stands = (): boolean => this.boards.get(board.path) === board && !board.loading && !board.locked;
		const sound = (read: BoardRead): boolean => read.damaged !== true && read.futureVersion === undefined;
		const built = board.built;
		const reads = found.filter(({ read }) => sound(read));
		let newer = false;
		for (const id of ids) {
			if (!stands()) return false;
			if (this.host.owners()[id] !== board.path || reads.some((r) => r.id === id) || queued?.(id)) continue;
			const read = await this.load(id, board);
			if (!read || this.host.owners()[id] !== board.path) continue;
			if (sound(read)) reads.push({ id, read });
			else if (id === board.id && read.futureVersion !== undefined) newer = true;
		}
		if (!stands()) return false;
		this.dropMoved(board, reads, board.id);
		return this.takeReads(board, reads, newer, built, queued);
	}

	private takeReads(board: OpenBoard, reads: Array<{ id: string; read: BoardRead }>, newer: boolean, built: number, queued?: (id: string) => boolean, send = true, tell = true): boolean {
		for (const { id } of reads) {
			board.taken.add(id);
			board.behind.delete(id);
		}
		if (newer) {
			this.lockOpen(board);
			return true;
		}
		if (reads.length === 0) return false;
		reads.sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
		const had = board.id !== null;
		const own = board.id ?? reads[0]!.id;
		const before = this.holding(board);
		const owned = this.holding(board, true);
		const drawn = new Set(board.strokes.map((s) => s.id));
		const fresh = reads.find((r) => r.id === own)?.read.data;
		if (fresh) board.readBase = fresh;
		for (const { id, read } of reads) {
			this.noteRead(board, read.data);
			if (id !== own) board.beside.set(id, read.data);
		}
		for (const id of [...board.beside.keys()]) if (this.host.owners()[id] !== board.path) board.beside.delete(id);
		const raced = had && (board.built !== built || queued?.(own) === true || (board.sent !== undefined && !this.host.landed(board.sent)));
		const mine = [...(had ? [this.page(board, true)] : []), ...(fresh ? [fresh] : [])];
		board.id = own;
		board.unread = board.unread.filter((id) => !reads.some((r) => r.id === id));
		const beside = [...board.beside.keys()].sort();
		const pages = [...mine, ...beside.map((id) => board.beside.get(id)!)];
		const members = this.takeUnion(board, pages, { held: had ? 1 : 0, own: mine.length, beside });
		board.lentInk = this.lentAfter(board, members, had ? 1 : 0, mine.length, beside);
		for (const s of board.strokes) if (!drawn.has(s.id)) board.fromFiles.add(s.id);
		if (!had) {
			board.unsaved = !(board.base?.boardPaths ?? []).includes(board.path);
		} else if (fresh) {
			if (!(fresh.boardPaths ?? []).includes(board.path)) board.unsaved = true;
			if (raced || this.holdsMore(board, fresh)) {
				board.unsaved = true;
				if (send && !this.unclaimed(board)) this.save(board);
			}
		} else if (this.holding(board, true) !== owned) {
			board.unsaved = true;
		}
		if (this.holding(board) === before) return false;
		if (tell) for (const fn of [...this.commitListeners]) fn(board.path);
		return true;
	}

	private lentAfter(board: OpenBoard, members: ReadonlyArray<ReadonlyMap<string, string>>, held: number, own: number, beside: readonly string[]): Map<string, readonly string[]> {
		const lent = new Map<string, string[]>();
		const add = (id: string, from: string): void => {
			const by = lent.get(id);
			if (!by) lent.set(id, [from]);
			else if (!by.includes(from)) by.push(from);
		};
		const filed = new Set<string>();
		for (let i = held; i < own && i < members.length; i++) for (const id of members[i]!.values()) filed.add(id);
		const stood: Iterable<readonly [string, string]> = held === 0 ? [] : members[0] ?? board.strokes.map((s) => [s.id, s.id] as const);
		const mine = new Set<string>();
		const was: Array<readonly [string, readonly string[]]> = [];
		for (const [from, id] of stood) {
			const by = board.lentInk.get(from);
			if (by) was.push([id, by]);
			else mine.add(id);
		}
		for (let i = own; i < members.length; i++) for (const id of members[i]!.values()) if (!mine.has(id) && !filed.has(id)) add(id, beside[i - own]!);
		for (const [id, by] of was) {
			if (mine.has(id) || filed.has(id)) continue;
			if (!lent.has(id)) lent.set(id, []);
			for (const from of by) if (!board.beside.has(from)) add(id, from);
		}
		return lent;
	}

	private lends(board: OpenBoard): boolean {
		return board.lentInk.size > 0 || board.lent.size > 0;
	}

	private lenders(board: OpenBoard): Set<string> {
		return new Set([...board.lentInk.values(), ...board.lent.values()].flat());
	}

	private elsewhere(board: OpenBoard, id: string): boolean {
		const at = this.host.owners()[id];
		return at !== undefined && at !== board.path;
	}

	private letGo(id: string): boolean {
		return this.host.owners()[id] === undefined && this.wasReleased(id);
	}

	private async takeBack(board: OpenBoard, gone: () => Promise<ReadonlySet<string>>, stands: () => boolean, send: boolean): Promise<boolean> {
		if (!this.lends(board)) return false;
		const away = await gone();
		const over = new Set([...this.lenders(board)].filter((id) => away.has(id) || this.letGo(id)));
		if (!stands() || ![...board.lentInk.values(), ...board.lent.values()].some((from) => this.ended(board, from, over))) return false;
		const own = await this.ownTaken(board, stands, send);
		if (own === null || !stands() || !this.takeBackLent(board, over)) return own === true;
		board.unsaved = true;
		if (send) this.save(board);
		return true;
	}

	private ended(board: OpenBoard, from: readonly string[], over: ReadonlySet<string>): boolean {
		const ours = from.filter((id) => !this.elsewhere(board, id));
		return from.length === 0 || (ours.length > 0 && ours.every((id) => over.has(id)));
	}

	private takeBackLent(board: OpenBoard, over: ReadonlySet<string>): boolean {
		let back = false;
		for (const [id, from] of [...board.lentInk]) {
			if (!this.ended(board, from, over)) continue;
			board.lentInk.delete(id);
			if (board.strokes.some((s) => s.id === id)) back = true;
		}
		for (const [id, from] of [...board.lent]) {
			if (!this.ended(board, from, over)) continue;
			board.lent.delete(id);
			if (board.cards.some((c) => c.id === id) || board.others.some((a) => a.id === id)) back = true;
		}
		return back;
	}

	private async ownTaken(board: OpenBoard, stands: () => boolean, send: boolean): Promise<boolean | null> {
		const id = board.id;
		const files = this.files;
		if (!id || !files) return null;
		try {
			const at = await files.resolveFor(id);
			if (!at.found) {
				const cut = new Set<string>();
				if (files.hasQueuedWrite(id) || !(await this.host.listIds?.(cut))?.includes(id)) return false;
				return null;
			}
			const built = board.built;
			const text = await files.readText(at.path);
			const stamp = contentStamp(text);
			if (this.leftAsFound.get(id) === stamp) return null;
			const disk = parsePage(text, id);
			if (disk.damaged || disk.futureVersion !== undefined) {
				this.leftAsFound.set(id, stamp);
				return null;
			}
			this.leftAsFound.delete(id);
			if (!stands()) return null;
			let read: BoardRead | null = files.hasQueuedWrite(id) ? null : await this.load(id, board);
			const held = files.hasQueuedWrite(id);
			if (held) read = { data: disk.data };
			if (!read || read.damaged === true || read.futureVersion !== undefined || !stands()) return null;
			const base = board.readBase;
			const took = this.takeReads(board, [{ id, read }], false, built, (x) => files.hasQueuedWrite(x), send);
			if (held) board.readBase = base;
			return took;
		} catch (err) {
			if (files.hasQueuedWrite(id)) return false;
			console.error("[handwriting] a board's ink file could not be read before ink under another id went into it", err);
			return null;
		}
	}

	private dropMovedInk(board: OpenBoard): boolean {
		if (this.unclaimed(board)) return false;
		const moved = [...this.lenders(board)].filter((id) => this.elsewhere(board, id));
		if (moved.length === 0) return false;
		for (const id of moved) {
			board.beside.delete(id);
			board.taken.delete(id);
			board.behind.delete(id);
		}
		const before = this.holding(board);
		const theirs = (loans: Map<string, readonly string[]>): Set<string> => {
			const ids = [...loans].filter(([, from]) => from.length > 0 && from.every((id) => this.elsewhere(board, id))).map(([id]) => id);
			for (const id of ids) loans.delete(id);
			return new Set(ids);
		};
		const ink = theirs(board.lentInk);
		const records = theirs(board.lent);
		board.strokes = board.strokes.filter((s) => !ink.has(s.id));
		const live = new Set(board.strokes.map((s) => s.id));
		const stays = (c: CardAttachment): boolean => liveMembers(c.strokeIds, live, board.cuts).length > 0;
		board.cards = board.cards.filter((c) => !records.has(c.id) || stays(c));
		for (const c of board.cards) if (records.has(c.id)) board.lent.set(c.id, []);
		board.others = board.others.filter((a) => !records.has(a.id));
		if (this.holding(board) === before) return false;
		for (const fn of [...this.commitListeners]) fn(board.path);
		return true;
	}

	private async goneLenders(board: OpenBoard): Promise<Set<string>> {
		const gone = this.lenders(board);
		try {
			const cut = new Set<string>();
			for (const id of (await this.host.listIds?.(cut)) ?? gone) gone.delete(id);
			for (const id of cut) gone.delete(id);
			return gone;
		} catch (err) {
			console.error("[handwriting] the ink folder could not be listed for a board's ink under another id", err);
			return new Set();
		}
	}

	private holding(board: OpenBoard, owned = false): string {
		const strokes = board.strokes.filter((s) => !owned || !board.lentInk.has(s.id)).map((s) => s.id);
		const marks = [...topMarks([board.gone]).values()].map((m) => `${m.id}|${m.form}|${m.n}|${m.live}`).sort();
		const records = [...board.cards.map((c) => canonical({ ...c, strokeIds: [...c.strokeIds].sort() })), ...board.others.map(canonical)].sort();
		return canonical([strokes, marks, records]);
	}

	private holdsMore(board: OpenBoard, file: PageData): boolean {
		const filed = new Map(file.strokes.map((s) => [s.id, savedForm(s, file.unknownByObject[s.id])] as const));
		for (const s of board.strokes) if (!board.lentInk.has(s.id) && filed.get(s.id) !== savedForm(s, extras.get(s))) return true;
		if (!Object.hasOwn(file.unknownTop, "gone")) {
			const marked = topMarks([file.gone]);
			for (const [key, m] of topMarks([board.gone])) {
				const f = marked.get(key);
				if (!f || f.n < m.n || (f.n === m.n && m.live && !f.live)) return true;
			}
		}
		const sorted = (a: AttachmentData): string => {
			const card = readCardAttachment(a);
			return card ? canonical({ ...card, strokeIds: [...card.strokeIds].sort() }) : canonical(a);
		};
		const records = new Set((file.attachments ?? []).map(sorted));
		return this.records(board).some((a) => !records.has(sorted(a)));
	}

	private async takeBackDeleted(path: string): Promise<void> {
		const deleted = this.host.deleted?.();
		if (!deleted || !this.host.trashHolds || !this.keepsDeleted()) return;
		const free = (id: string): boolean => this.host.deleted?.()[id] !== undefined && !Object.prototype.hasOwnProperty.call(this.host.owners(), id);
		const stat = this.standing(path);
		if (!stat) return;
		const bare = this.idsForPath(path).length === 0;
		const exact = new Map<number, string[]>();
		const loose = new Map<number, string[]>();
		for (const [id, entry] of Object.entries(deleted)) {
			if (entry.path !== path || !free(id)) continue;
			if (entry.mtime !== undefined && entry.size !== undefined) {
				if (entry.reused === true && !bare) continue;
				if (entry.mtime !== stat.mtime || (stat.size !== undefined && entry.size !== stat.size)) continue;
				exact.set(entry.deletedAt, [...(exact.get(entry.deletedAt) ?? []), id]);
			} else if (bare && entry.reused !== true && stat.mtime < entry.deletedAt) {
				loose.set(entry.deletedAt, [...(loose.get(entry.deletedAt) ?? []), id]);
			}
		}
		let fits = exact.size > 0 ? exact : loose;
		if (fits.size === 0 && bare) {
			const aged = this.byAge(path, stat, free);
			if (aged) fits = new Map([[0, aged]]);
		}
		if (fits.size !== 1) return;
		const ids = [...fits.values()][0]!;
		let held: Map<string, PageData | null>;
		try {
			held = await this.inkThere(ids, deleted);
		} catch (err) {
			console.error("[handwriting] the ink trash or the ink folder could not be listed for a deleted board's ink", err);
			return;
		}
		let changed = false;
		for (const id of ids) {
			if (!held.has(id) || !free(id)) continue;
			this.host.owners()[id] = path;
			const back = held.get(id);
			if (back) {
				try {
					await this.host.saveNow(id, back);
				} catch (err) {
					console.error("[handwriting] a deleted board's ink could not be written back from the ink trash", err);
					const owners = this.host.owners();
					if (owners[id] === path) delete owners[id];
					continue;
				}
			}
			const entries = this.host.deleted?.();
			if (entries) delete entries[id];
			changed = true;
		}
		if (changed) this.host.saveOwners();
	}

	private byAge(path: string, stat: { mtime: number; size?: number }, free: (id: string) => boolean): string[] | null {
		if (stat.size === undefined) return null;
		const deleted = this.host.deleted?.() ?? {};
		const here = new Map<number, string[]>();
		for (const [id, entry] of Object.entries(deleted)) {
			if (entry.path !== path || !free(id)) continue;
			here.set(entry.deletedAt, [...(here.get(entry.deletedAt) ?? []), id]);
		}
		if (here.size !== 1) return null;
		const ids = [...here.values()][0]!;
		const fits = (entry: BoardDeleted): boolean =>
			entry.mtime !== undefined &&
			entry.size !== undefined &&
			entry.size === stat.size &&
			Number.isFinite(stat.mtime) &&
			Math.abs(stat.mtime - entry.mtime) < BOARD_RESTORED_TIME_SLACK_MS &&
			entry.reused !== true &&
			stat.mtime < entry.deletedAt;
		return ids.every((id) => fits(deleted[id]!)) ? ids : null;
	}

	private standing(path: string): { mtime: number; size?: number } | null {
		const stat = this.host.fileStat?.(path);
		if (stat) return { mtime: stat.mtime, size: stat.size };
		const mtime = this.host.fileTime?.(path) ?? null;
		return mtime === null ? null : { mtime };
	}

	private async inkThere(ids: readonly string[], deleted: Record<string, BoardDeleted>): Promise<Map<string, PageData | null>> {
		const held = new Map<string, PageData | null>();
		const trashed = await this.host.trashHolds!(ids);
		for (const id of ids) {
			if (!trashed.has(id)) continue;
			const stamp = deleted[id]?.ink;
			if (stamp === undefined || !this.host.inTrash) {
				held.set(id, null);
				continue;
			}
			for (const [i, at] of (await this.host.inTrash.paths(id)).entries()) {
				let text: string;
				try {
					text = await this.host.inTrash.read(at);
				} catch {
					continue;
				}
				if (contentStamp(text) !== stamp) continue;
				const read = parsePage(text, id);
				if (read.damaged === true || read.data.pageId !== id) break;
				if (i === 0) held.set(id, null);
				else if (read.futureVersion === undefined && read.data.images.length === 0) held.set(id, read.data);
				break;
			}
		}
		if (this.host.listIds && ids.some((id) => !held.has(id) && !trashed.has(id))) {
			const cut = new Set<string>();
			const listed = new Set([...(await this.host.listIds(cut)), ...cut]);
			for (const id of ids) if (!trashed.has(id) && listed.has(id)) held.set(id, null);
		}
		return held;
	}

	private checksStamps(): boolean {
		return this.host.inTrash !== undefined && this.host.trashHolds !== undefined && (this.host.fileStat !== undefined || this.host.fileTime !== undefined);
	}

	private keepsDeleted(): boolean {
		const deleted = this.host.deleted?.();
		return deleted !== undefined && this.host.trashHolds !== undefined && !this.settingsUnread() && Object.keys(deleted).length > 0;
	}

	private markReused(path: string, inked: boolean): boolean {
		const deleted = this.host.deleted?.();
		const stat = inked ? null : this.standing(path);
		const agedLike = (entry: BoardDeleted): boolean =>
			stat !== null && stat.mtime < entry.deletedAt && (entry.mtime !== stat.mtime || (stat.size !== undefined && entry.size !== stat.size));
		let marked = false;
		for (const entry of Object.values(deleted ?? {})) {
			if (entry.path !== path || entry.reused === true) continue;
			if (!inked && entry.mtime !== undefined && entry.size !== undefined && !agedLike(entry)) continue;
			entry.reused = true;
			marked = true;
		}
		return marked;
	}

	cuts(path: string): Map<string, readonly InkStroke[]> {
		return this.boards.get(path)?.cuts ?? new Map<string, readonly InkStroke[]>();
	}

	private async reclaim(path: string, passed?: Set<string>, changed?: (id: string) => Promise<boolean>): Promise<Array<{ id: string; read: BoardRead }>> {
		if (!this.host.listIds || this.settingsUnread()) return [];
		let all: string[];
		try {
			const cut = new Set<string>();
			all = [...new Set([...(await this.host.listIds(cut)), ...cut])];
		} catch (err) {
			console.error("[handwriting] the ink folder could not be listed for board ink with no owner", err);
			return [];
		}
		const claimed = (id: string): boolean => Object.prototype.hasOwnProperty.call(this.host.owners(), id);
		const found: Array<{ id: string; read: BoardRead }> = [];
		for (const id of all) {
			if (!isBoardInkId(id) || claimed(id) || this.pendingDeletes.has(id) || this.wasReleased(id)) continue;
			if (passed?.has(id) && !(await changed?.(id))) continue;
			const read = await this.load(id, this.boards.get(path));
			if (!read || read.damaged === true || read.data.surface !== "canvas-board" || !read.data.boardPaths?.includes(path)) {
				passed?.add(id);
				continue;
			}
			if (claimed(id) || this.wasReleased(id)) continue;
			this.host.owners()[id] = path;
			found.push({ id, read });
		}
		if (found.length > 0) this.host.saveOwners();
		return found;
	}

	strokes(path: string): readonly InkStroke[] {
		const board = this.boards.get(path);
		if (!board?.locked || !board.early?.size) return board?.strokes ?? [];
		const held = new Set(board.strokes.map((s) => s.id));
		return [...board.strokes, ...earlyStrokes(board).filter((s) => board.everKept?.has(s.id) && !held.has(s.id))];
	}

	cardGroups(path: string): readonly CardAttachment[] {
		return this.boards.get(path)?.cards ?? [];
	}

	members(path: string, group: CardAttachment): string[] {
		const board = this.boards.get(path);
		if (!board) return [];
		return liveMembers(group.strokeIds, new Set(board.strokes.map((s) => s.id)), board.cuts);
	}

	setCards(path: string, changes: ReadonlyArray<{ id: string; after: CardAttachment | null }>): boolean {
		const board = this.boards.get(path);
		if (!board?.id || board.loading || board.locked || this.settingsUnread() || this.unclaimed(board)) return false;
		for (const { id, after } of changes) {
			const at = board.cards.findIndex((c) => c.id === id);
			if (after && at >= 0) board.cards[at] = after;
			else if (after) board.cards.push(after);
			else if (at >= 0) board.cards.splice(at, 1);
		}
		board.unsaved = true;
		this.save(board);
		for (const fn of [...this.commitListeners]) fn(path);
		return true;
	}

	cardGone(path: string): void {
		const board = this.boards.get(path);
		if (!board?.id || board.loading || board.locked || this.settingsUnread() || this.unclaimed(board)) return;
		board.unsaved = true;
		this.save(board);
	}

	showAt(path: string, id: string, dx: number, dy: number): void {
		const board = this.boards.get(path);
		const at = board ? board.cards.findIndex((c) => c.id === id) : -1;
		if (!board || at < 0) return;
		const { shown, ...rest } = board.cards[at]!;
		if ((shown?.dx ?? 0) === dx && (shown?.dy ?? 0) === dy) return;
		board.cards[at] = dx === 0 && dy === 0 ? rest : { ...rest, shown: { dx, dy } };
		if (board.id && !board.loading && !board.locked) board.unsaved = true;
	}

	copyStrokeFields(path: string, source: InkStroke, copy: InkStroke): void {
		const board = this.boards.get(path);
		const extra = board?.base?.unknownByObject[source.id];
		if (!board?.base || !extra) return;
		const unknownByObject = Object.assign(Object.create(null) as PageData["unknownByObject"], board.base.unknownByObject, { [copy.id]: extra });
		board.base = { ...board.base, unknownByObject };
		extras.set(copy, extra);
	}

	commit(path: string, strokes: readonly InkStroke[], removed: readonly string[] = [], acceptCut?: () => CardAttachment[]): void {
		const open = this.boards.get(path);
		if (open) open.penAt = this.now();
		if (open && this.locking === open) {
			if (removed.length === 0) applyAction(open, strokes, removed);
			return;
		}
		if (open?.loading || open?.locked || this.settingsUnread()) return;
		if (open && this.unclaimed(open)) {
			if (removed.length === 0) applyAction(open, strokes, removed);
			this.lockOpen(open);
			return;
		}
		const board: OpenBoard = open ?? blankCopy(path, this.idForPath(path), 0, false);
		this.boards.set(path, board);
		if (!open && board.id) board.taken.add(board.id);
		if (acceptCut) board.cards = acceptCut();
		applyAction(board, strokes, removed);
		if (!board.id && board.strokes.length > 0) {
			const beside = open ? this.idsForPath(path) : [];
			board.id = this.host.newId();
			board.taken.add(board.id);
			this.host.owners()[board.id] = path;
			this.host.saveOwners();
			if (beside.length > 0) this.takeIn(board, beside).catch((err: unknown) => console.error("[handwriting] board ink under another id could not be read beside a first stroke", err));
		}
		if (board.id) {
			board.unsaved = true;
			this.save(board);
		}
		for (const fn of [...this.commitListeners]) fn(path);
	}

	private unclaimed(board: OpenBoard): boolean {
		return board.id !== null && this.host.owners()[board.id] !== board.path;
	}

	private lockOpen(board: OpenBoard): void {
		board.locked = true;
		this.noticeLocked();
		this.locking = board;
		try {
			for (const fn of [...this.lockListeners]) fn(board.path);
		} finally {
			this.locking = null;
			this.keepDrawn(board);
		}
	}

	private lockClash(board: OpenBoard): void {
		if (!board.clash || board.locked) return;
		if (this.boards.get(board.path) === board) this.lockOpen(board);
		else board.locked = true;
	}

	private owesDrawn(board: OpenBoard): boolean {
		return board.id !== null && (this.host.owners()[board.id] === undefined || (board.catching !== undefined && this.unclaimed(board)));
	}

	private keepDrawn(board: OpenBoard, erased = false): void {
		if (this.settingsUnread()) return;
		const drawn = [...board.strokes.filter((s) => !board.fromFiles.has(s.id)), ...earlyStrokes(board)];
		if (!erased && drawn.every((s) => board.kept?.has(s.id))) return;
		if (!board.spare || this.host.owners()[board.spare] === undefined) {
			board.spare = this.host.newId();
			this.host.owners()[board.spare] = board.path;
			this.shareDelete(board.path, board.spare);
			this.host.saveOwners();
		}
		const page: PageData = { ...emptyPage(board.spare), surface: "canvas-board", boardPaths: [board.path], strokes: drawn };
		for (const s of drawn) {
			const extra = extras.get(s);
			if (extra) page.unknownByObject[s.id] = extra;
		}
		if (board.gone?.length && !(board.base && Object.hasOwn(board.base.unknownTop, "gone"))) page.gone = board.gone;
		board.kept = new Set(drawn.map((s) => s.id));
		board.everKept = new Set([...(board.everKept ?? []), ...board.kept]);
		boardSaves.set(page, {});
		this.host.schedule(board.spare, page);
	}

	private shareDelete(path: string, id: string): void {
		const pending = [...this.pendingDeletes.values()].find((p) => p.path === path && !p.taken);
		if (!pending) return;
		this.pendingDeletes.set(id, { ...pending, timer: this.host.setTimer(() => void this.retire(path, id), BOARD_DELETE_GRACE_MS) });
	}

	onLocked(fn: (path: string) => void): () => void {
		this.lockListeners.add(fn);
		return () => void this.lockListeners.delete(fn);
	}

	onCommitted(fn: (path: string) => void): () => void {
		this.commitListeners.add(fn);
		return () => void this.commitListeners.delete(fn);
	}

	async flush(path: string): Promise<void> {
		const board = this.boards.get(path);
		if (board && !board.loading && !board.locked && this.owesDrawn(board)) this.keepDrawn(board);
		if (!board?.id || board.loading || board.locked || this.unclaimed(board)) return;
		const behind = board.unsaved === true && (board.behind.has(board.id) || board.catching !== undefined);
		const lent = this.lends(board);
		if (!behind && !lent) return this.writeOwn(board);
		let handed = (): void => undefined;
		const leave: Leave = { board, handed: new Promise<void>((resolve) => (handed = resolve)) };
		this.leaving.add(leave);
		const writes = (): boolean => board.id !== null && !board.locked && !this.settingsUnread() && !this.unclaimed(board);
		const sent: Array<Promise<void>> = [];
		const send = async (): Promise<void> => {
			if (board.unsaved) await this.catchUp(board);
			if (!writes()) return;
			const own = this.writeOwn(board);
			own.catch(() => undefined);
			sent.push(own);
		};
		try {
			await send();
			if (lent) {
				await this.takeBack(board, () => this.goneLenders(board), writes, false);
				if (writes() && board.unsaved) await send();
			}
		} finally {
			this.leaving.delete(leave);
			handed();
		}
		await Promise.all(sent);
	}

	private async writeOwn(board: OpenBoard): Promise<void> {
		if (!board.id || !board.unsaved) return;
		board.unsaved = false;
		try {
			const page = this.page(board);
			board.sent = page;
			await this.host.saveNow(board.id, page);
		} catch (err) {
			board.unsaved = true;
			throw err;
		}
	}

	keepDrawnOnLeaving(): void {
		for (const board of this.copies()) {
			if (earlyStrokes(board).length > 0) this.keepDrawn(board);
			if (!board.id || board.loading || board.locked) continue;
			if (this.owesDrawn(board)) {
				this.keepDrawn(board);
				continue;
			}
			if (this.settingsUnread() || this.unclaimed(board)) continue;
			this.sendWaiting(board);
		}
	}

	showsLent(): boolean {
		return this.copies().some((board) => this.lends(board));
	}

	async takeBackAtExit(): Promise<void> {
		const look = async (board: OpenBoard): Promise<void> => {
			const stands = (): boolean => board.id !== null && !board.loading && !board.locked && !this.settingsUnread() && !this.unclaimed(board);
			if (!stands()) return;
			await this.takeBack(board, () => this.goneLenders(board), stands, true);
			this.sendWaiting(board);
		};
		let timer = 0;
		const late = new Promise<void>((resolve) => {
			timer = this.host.setTimer(resolve, BOARD_EXIT_LOOK_MS);
		});
		const looks = Promise.all(this.copies().filter((board) => this.lends(board)).map(look)).then(
			() => undefined,
			(err: unknown) => console.error("[handwriting] a board's ink from another file could not be looked for", err)
		);
		await Promise.race([looks, late]);
		this.host.clearTimer(timer);
	}

	private copies(): OpenBoard[] {
		return [...new Set([...this.boards.values(), ...[...this.leaving].map((leave) => leave.board)])];
	}

	close(path: string): void {
		const board = this.boards.get(path);
		if (!board) return;
		board.count--;
		if (board.count <= 0) this.boards.delete(path);
	}

	onRenamed(fn: (oldPath: string, newPath: string) => void): () => void {
		this.renameListeners.add(fn);
		return () => void this.renameListeners.delete(fn);
	}

	renamed(oldPath: string, newPath: string): void {
		this.cancelDelete(oldPath);
		for (const pending of this.pendingDeletes.values()) if (pending.path === newPath && !pending.taken) pending.taken = true;
		const board = this.boards.get(oldPath);
		if (board) {
			this.boards.delete(oldPath);
			board.path = newPath;
			this.boards.set(newPath, board);
		}
		for (const leave of this.leaving) if (leave.board.path === oldPath) leave.board.path = newPath;
		const ids = this.idsForPath(oldPath);
		const marked = this.markReused(newPath, ids.length > 0);
		if (ids.length === 0 && marked) this.host.saveOwners();
		if (ids.length > 0) {
			for (const id of ids) this.host.owners()[id] = newPath;
			this.host.saveOwners();
			if (board?.id && !board.loading && !board.locked && !this.unclaimed(board)) {
				board.unsaved = true;
				this.save(board);
			}
		}
		for (const pending of this.pendingDeletes.values()) if (pending.path === oldPath) pending.taken = false;
		for (const made of this.recentCreates) if (made.path === oldPath) made.path = newPath;
		for (const fn of [...this.renameListeners]) fn(oldPath, newPath);
	}

	deleted(path: string, stat?: BoardFileStat, inListing = false): void {
		const at = Date.now();
		const early = inListing && !this.startListRead;
		for (const id of this.idsForPath(path)) {
			if (this.pendingDeletes.has(id)) continue;
			const timer = this.host.setTimer(() => void this.retire(path, id), BOARD_DELETE_GRACE_MS);
			this.pendingDeletes.set(id, { path, timer, taken: false, at, ...(early ? { early } : {}), ...(stat ? { stat: { mtime: stat.mtime, size: stat.size } } : {}) });
		}
	}

	created(path: string, stat?: BoardFileStat): void {
		this.cancelDelete(path);
		const now = Date.now();
		this.dropOldCreates(now);
		this.recentCreates.push({ path, at: now, ...(stat ? { stat: { mtime: stat.mtime, size: stat.size } } : {}) });
		if (this.idsForPath(path).length > 0) {
			if (this.markReused(path, true)) this.host.saveOwners();
		} else if (stat) {
			this.claimDeletedMatch(path, stat);
		}
		this.dropStartList();
	}

	listed(path: string, stat?: BoardFileStat): void {
		this.cancelDelete(path);
		if (stat && !this.startListRead) (this.startList ??= new Map()).set(path, { mtime: stat.mtime, size: stat.size });
	}

	listingBegan(): boolean {
		if (this.listingWatched || this.startListRead) return false;
		this.listingWatched = true;
		return true;
	}

	listingRead(): void {
		if (this.startListRead) return;
		this.startListRead = true;
		for (const [id, pending] of [...this.pendingDeletes]) if (pending.held) void this.retire(pending.path, id);
		this.dropStartList();
	}

	private dropStartList(): void {
		if (!this.startList || !this.startListRead) return;
		for (const pending of [...this.pendingDeletes.values(), ...this.retiring.values()]) if (pending?.early) return;
		this.startList = null;
	}

	private dropOldCreates(now: number): void {
		while (this.recentCreates.length > 0 && this.recentCreates[0]!.at < now - 3 * BOARD_DELETE_GRACE_MS) this.recentCreates.shift();
	}

	private claimDeletedMatch(path: string, stat: BoardFileStat): void {
		const deleted = this.host.deleted?.();
		if (!deleted || this.settingsUnread() || this.idsForPath(path).length > 0) return;
		const owners = this.host.owners();
		const same = (s: BoardFileStat | undefined): boolean => s !== undefined && s.mtime === stat.mtime && s.size === stat.size;
		const byDelete = new Map<string, string[]>();
		for (const [id, entry] of Object.entries(deleted)) {
			if (entry.mtime !== stat.mtime || entry.size !== stat.size || Object.prototype.hasOwnProperty.call(owners, id)) continue;
			const key = `${entry.deletedAt}|${entry.path}`;
			byDelete.set(key, [...(byDelete.get(key) ?? []), id]);
		}
		const waiting = new Set<string>();
		for (const pending of [...this.pendingDeletes.values(), ...this.retiring.values()]) {
			if (!pending || !same(pending.stat)) continue;
			const key = `${pending.at}|${pending.path}`;
			waiting.add(key);
			if (!byDelete.has(key)) byDelete.set(key, []);
		}
		if (byDelete.size === 0) {
			const aged = this.byAge(path, stat, (id) => !Object.prototype.hasOwnProperty.call(owners, id));
			if (!aged || this.checksStamps()) return;
			for (const id of aged) {
				owners[id] = path;
				delete deleted[id];
			}
			this.host.saveOwners();
			return;
		}
		if (byDelete.size !== 1) return;
		const [key, ids] = [...byDelete][0]!;
		if (waiting.has(key) || ids.length === 0) return;
		if (this.checksStamps()) {
			for (const id of ids) {
				deleted[id]!.path = path;
				delete deleted[id]!.reused;
			}
			this.markReused(path, false);
			this.host.saveOwners();
			return;
		}
		for (const id of ids) {
			owners[id] = path;
			delete deleted[id];
		}
		this.markReused(path, true);
		this.host.saveOwners();
	}

	cancelPendingDeletes(): void {
		const dropped = this.dropTakenClaims();
		for (const pending of this.pendingDeletes.values()) this.host.clearTimer(pending.timer);
		this.pendingDeletes.clear();
		this.recentCreates.length = 0;
		this.startList = null;
		if (dropped) this.host.saveOwners();
	}

	dropTakenClaims(): boolean {
		const owners = this.host.owners();
		let dropped = false;
		for (const [id, pending] of this.pendingDeletes) {
			if (!pending.taken) continue;
			this.host.clearTimer(pending.timer);
			this.pendingDeletes.delete(id);
			if (owners[id] !== pending.path) continue;
			delete owners[id];
			this.release(id);
			dropped = true;
		}
		return dropped;
	}

	private cancelDelete(path: string): void {
		for (const [id, pending] of this.pendingDeletes) {
			if (pending.path !== path || pending.taken) continue;
			this.host.clearTimer(pending.timer);
			this.pendingDeletes.delete(id);
		}
	}

	private async retire(path: string, id: string): Promise<void> {
		const pending = this.pendingDeletes.get(id);
		if (pending?.early && !this.startListRead) {
			pending.held = true;
			return;
		}
		const taken = pending?.taken === true;
		this.pendingDeletes.delete(id);
		if (this.host.owners()[id] !== path) return;
		if (!taken && this.host.exists(path)) return;
		if (this.retiring.has(id)) return;
		const ids = [id];
		if (pending) {
			for (const [other, p] of [...this.pendingDeletes]) {
				if (p.path !== path || p.at !== pending.at || p.taken !== taken || this.host.owners()[other] !== path) continue;
				this.host.clearTimer(p.timer);
				this.pendingDeletes.delete(other);
				ids.push(other);
			}
		}
		for (const x of ids) this.retiring.set(x, pending ?? null);
		try {
			const named = await this.namedPaths(ids);
			if (!taken && this.host.exists(path)) return;
			const left = ids.filter((x) => this.host.owners()[x] === path);
			if (left.length === 0) return;
			const found = this.foundElsewhere(path, named, pending);
			if (found?.kind === "one") {
				this.follow(path, left, found.to);
				return;
			}
			const stat = pending?.stat;
			const kept: BoardDeleted | undefined = taken ? undefined : { path, deletedAt: pending?.at ?? Date.now(), ...(stat ? { mtime: stat.mtime, size: stat.size } : {}) };
			if (found?.kind === "two") {
				this.keepTied(path, left, kept);
				return;
			}
			for (const x of left) {
				if (this.host.owners()[x] !== path || (!taken && this.host.exists(path))) continue;
				if ((await this.retireInk(x, kept)) === false) continue;
				if (this.boards.get(path)?.id === x && this.host.owners()[x] !== path) this.boards.delete(path);
			}
		} finally {
			for (const x of ids) this.retiring.delete(x);
			this.dropStartList();
		}
	}

	private async namedPaths(ids: readonly string[]): Promise<string[]> {
		const named: string[] = [];
		for (const id of ids) {
			try {
				const read = await this.host.load(id);
				if (read && read.damaged !== true) named.push(...(read.data.boardPaths ?? []));
			} catch (err) {
				console.error("[handwriting] a deleted board's ink file could not be read for the path it names", err);
			}
		}
		return named;
	}

	private foundElsewhere(path: string, named: readonly string[], pending: PendingDelete | undefined): Found {
		if (!pending) return null;
		this.dropOldCreates(Date.now());
		const near = this.recentCreates.filter((made) => Math.abs(made.at - pending.at) <= BOARD_DELETE_GRACE_MS && made.path !== path && isBoardPath(made.path) && this.host.exists(made.path));
		const byFile = [...new Set(named)].filter((p) => near.some((made) => made.path === p));
		if (byFile.length === 1) return { kind: "one", to: byFile[0]! };
		const stat = pending.stat;
		const matched = new Set(stat ? near.filter((made) => made.stat?.mtime === stat.mtime && made.stat.size === stat.size).map((made) => made.path) : []);
		if (stat && pending.early) {
			for (const [listed, s] of this.startList ?? []) {
				if (listed !== path && s.mtime === stat.mtime && s.size === stat.size && isBoardPath(listed) && this.host.exists(listed)) matched.add(listed);
			}
		}
		if (matched.size === 1) return { kind: "one", to: [...matched][0]! };
		return matched.size > 1 || byFile.length > 1 ? { kind: "two" } : null;
	}

	private follow(from: string, ids: readonly string[], to: string): void {
		const owners = this.host.owners();
		for (const id of ids) owners[id] = to;
		this.markReused(to, true);
		this.host.saveOwners();
		const old = this.boards.get(from);
		if (old?.id && ids.includes(old.id)) this.boards.delete(from);
		const open = this.boards.get(to);
		if (open) {
			this.join(open, ids).catch((err: unknown) => console.error("[handwriting] a renamed board's ink could not join its open copy", err));
		}
	}

	private async join(board: OpenBoard, ids: readonly string[]): Promise<void> {
		await board.loaded;
		if (this.boards.get(board.path) !== board || board.locked) return;
		const owners = this.host.owners();
		const moved = ids.filter((id) => owners[id] === board.path && id !== board.id);
		if (moved.length === 0) return;
		for (const id of moved) if (!board.unread.includes(id)) board.unread.push(id);
		const built = board.built;
		const reads: Array<{ id: string; read: BoardRead }> = [];
		for (const id of moved) {
			const read = await this.load(id, board);
			if (read && read.damaged !== true && read.futureVersion === undefined && this.host.owners()[id] === board.path) reads.push({ id, read });
		}
		if (this.boards.get(board.path) !== board || board.locked) return;
		this.dropMoved(board, reads, board.id);
		if (reads.length === 0) return;
		this.takeReads(board, reads, false, built);
	}

	private keepTied(path: string, ids: readonly string[], kept: BoardDeleted | undefined): void {
		const owners = this.host.owners();
		const deleted = kept ? this.host.deleted?.() : undefined;
		for (const id of ids) {
			if (owners[id] !== path) continue;
			delete owners[id];
			this.release(id);
			if (kept && deleted) deleted[id] = { ...kept };
		}
		this.host.saveOwners();
		const old = this.boards.get(path);
		if (old?.id && ids.includes(old.id)) this.boards.delete(path);
	}

	private async retireInk(id: string, kept?: BoardDeleted, at?: string): Promise<string | null | false> {
		const before = this.host.inTrash ? await this.trashPaths(id) : null;
		if (at !== undefined && this.host.owners()[id] !== at) return false;
		let gone: boolean;
		try {
			gone = await this.host.remove(id);
		} catch (err) {
			console.error("[handwriting] board ink could not go to the ink trash", err);
			return false;
		}
		if (!gone) return false;
		const deleted = kept ? this.host.deleted?.() : undefined;
		const entry: BoardDeleted | undefined = kept && deleted
			? { path: kept.path, deletedAt: kept.deletedAt, ...(kept.mtime !== undefined && kept.size !== undefined ? { mtime: kept.mtime, size: kept.size } : {}) }
			: undefined;
		delete this.host.owners()[id];
		this.release(id);
		if (entry) deleted![id] = entry;
		const text = before === null ? null : await this.trashedText(id, before);
		if (entry && text !== null && deleted![id] === entry) entry.ink = contentStamp(text);
		this.host.saveOwners();
		return text;
	}

	private async trashPaths(id: string): Promise<string[] | null> {
		if (!this.host.inTrash) return null;
		try {
			return await this.host.inTrash.paths(id);
		} catch (err) {
			console.error("[handwriting] the ink trash could not be listed for board ink", err);
			return null;
		}
	}

	private async trashedText(id: string, before: readonly string[]): Promise<string | null> {
		const now = await this.trashPaths(id);
		const moved = now?.find((p) => !before.includes(p));
		if (moved === undefined) return null;
		try {
			return await this.host.inTrash!.read(moved);
		} catch (err) {
			console.error("[handwriting] board ink could not be read back from the ink trash", err);
			return null;
		}
	}

	private release(id: string): void {
		const released = this.host.released?.();
		if (released) released[id] = true;
	}

	private wasReleased(id: string): boolean {
		return this.host.released?.()[id] === true;
	}

	private takeUnion(board: OpenBoard, pages: readonly PageData[], into?: { held: number; own: number; beside: readonly string[] }): ReadonlyArray<ReadonlyMap<string, string>> {
		const first = pages[0];
		const marks = topMarks([board.gone, ...pages.map((p) => p.gone)]);
		board.gone = [...marks.values()];
		if (!first || (pages.length === 1 && !marks.size)) {
			board.base = first ?? null;
			board.strokes = first?.strokes.slice() ?? [];
			if (first) rememberExtras(first, board.strokes);
			if (into) this.joinRecords(board, pages, [], into);
			else this.takeRecords(board, pages, []);
			return [];
		}
		const { strokes, unknown, members } = unionPages(pages, board.strokes, marks);
		const fields = Object.assign(Object.create(null) as PageData["unknownByObject"], first.unknownByObject, unknown);
		for (const s of strokes) {
			if (!unknown[s.id]) delete fields[s.id];
		}
		board.base = { ...first, unknownByObject: fields };
		const opaque = pages.find((p) => Object.hasOwn(p.unknownTop, "gone"));
		if (opaque && !marks.size) board.base.unknownTop = { ...first.unknownTop, gone: opaque.unknownTop.gone };
		rememberExtras(board.base, strokes);
		board.strokes = strokes;
		if (into) this.joinRecords(board, pages, members, into);
		else this.takeRecords(board, pages, members);
		return members;
	}

	private takeRecords(board: OpenBoard, pages: readonly PageData[], members: ReadonlyArray<ReadonlyMap<string, string>>): void {
		const live = new Set(board.strokes.map((s) => s.id));
		const seen = new Map<string, { signature: string; group?: CardAttachment }>();
		board.cards = [];
		board.others = [];
		board.clash = false;
		for (const [i, page] of pages.entries()) {
			for (const a of page.attachments ?? []) {
				const card = readCardAttachment(a);
				const ids = card?.strokeIds.flatMap((id) => memberIn(id, i, pages, members, live));
				if (card && !ids?.length) continue;
				const signature = card ? canonical({ ...card, strokeIds: [], shown: undefined }) : canonical(a);
				const prior = seen.get(a.id);
				if (prior) {
					if (prior.signature !== signature) {
						board.clash = true;
						continue;
					}
					if (prior.group && ids) prior.group.strokeIds = [...new Set([...prior.group.strokeIds, ...ids])];
					continue;
				}
				if (card && ids) {
					const group = { ...card, strokeIds: [...new Set(ids)] };
					board.cards.push(group);
					seen.set(a.id, { signature, group });
				} else {
					board.others.push(a);
					seen.set(a.id, { signature });
				}
			}
		}
	}

	private joinRecords(board: OpenBoard, pages: readonly PageData[], members: ReadonlyArray<ReadonlyMap<string, string>>, into: { held: number; own: number; beside: readonly string[] }): void {
		const live = new Set(board.strokes.map((s) => s.id));
		const cards: CardAttachment[] = [];
		const others: AttachmentData[] = [];
		const lent = new Map<string, string[]>();
		const carried = (id: string): void => {
			const by = board.lent.get(id);
			if (by) lent.set(id, by.filter((from) => !into.beside.includes(from)));
		};
		const at = new Map<string, { card: number } | { other: number }>();
		if (into.held > 0) {
			const follow = members[0];
			for (const c of board.cards) {
				at.set(c.id, { card: cards.length });
				cards.push({ ...c, strokeIds: [...new Set(c.strokeIds.map((id) => follow?.get(id) ?? id))] });
				carried(c.id);
			}
			for (const a of board.others) {
				at.set(a.id, { other: others.length });
				others.push(a);
				carried(a.id);
			}
		}
		for (let i = into.held; i < pages.length; i++) {
			const mine = i < into.own;
			const from = mine ? null : into.beside[i - into.own]!;
			for (const a of pages[i]!.attachments ?? []) {
				const card = readCardAttachment(a);
				const ids = card?.strokeIds.flatMap((id) => memberIn(id, i, pages, members, live));
				const by = from === null ? undefined : lent.get(a.id);
				if (by && from !== null && !by.includes(from)) by.push(from);
				if (card && !ids?.length) continue;
				const prior = at.get(a.id);
				if (!prior) {
					if (from !== null) lent.set(a.id, [from]);
					if (card && ids) {
						at.set(a.id, { card: cards.length });
						cards.push({ ...card, strokeIds: [...new Set(ids)] });
					} else {
						at.set(a.id, { other: others.length });
						others.push(a);
					}
					continue;
				}
				if (mine) lent.delete(a.id);
				if ("card" in prior && card && ids) {
					const was = cards[prior.card]!;
					const strokeIds = [...new Set([...was.strokeIds, ...ids])];
					cards[prior.card] = mine ? { ...card, strokeIds } : { ...was, strokeIds };
				} else if ("other" in prior && !card && mine) {
					others[prior.other] = a;
				}
			}
		}
		board.cards = cards;
		board.others = others;
		board.lent = lent;
	}

	private records(board: OpenBoard): AttachmentData[] {
		const live = new Set(board.strokes.map((s) => s.id));
		const out: AttachmentData[] = [];
		for (const c of board.cards) {
			const ids = liveMembers(c.strokeIds, live, board.cuts);
			if (board.lent.has(c.id) && ids.every((id) => c.strokeIds.includes(id))) continue;
			if (ids.length > 0) out.push(cardAttachmentData({ ...c, strokeIds: ids }));
		}
		return [...out, ...board.others.filter((a) => !board.lent.has(a.id))];
	}

	private async merge(board: OpenBoard, first: ReadonlyArray<{ id: string; data: PageData }>): Promise<void> {
		const own = first[0]!.id;
		const sources = new Map(first.map(({ id, data }) => [id, data] as const));
		const retired = new Set<string>();
		let owed: { unsaved: boolean | undefined } | null = null;
		for (let round = 0; round < MERGE_ROUNDS || owed; round++) {
			if (board.locked || this.host.owners()[own] !== board.path) return;
			const page = this.page(board);
			try {
				await this.host.saveNow(own, page);
			} catch (err) {
				console.error("[handwriting] board ink under two ids could not be written to one", err);
				return;
			}
			if (!this.host.landed(page) || this.host.owners()[own] !== board.path) return;
			if (owed) {
				board.unsaved = owed.unsaved;
				owed = null;
			}
			let moved = false;
			for (const [id, data] of [...sources]) {
				if (id === own || retired.has(id)) continue;
				const now = this.host.owners()[id] === board.path ? await this.host.load(id) : null;
				if (this.host.owners()[id] !== board.path) {
					sources.delete(id);
					moved = true;
				} else if (!now || now.damaged === true || now.futureVersion !== undefined) {
					return;
				} else if (canonical(now.data) !== canonical(data)) {
					sources.set(id, now.data);
					this.noteRead(board, now.data);
					moved = true;
				} else if (Object.hasOwn(data.unknownTop, "gone") && JSON.stringify(page.unknownTop.gone) !== JSON.stringify(data.unknownTop.gone)) {
					continue;
				} else if (data.gone?.length && !page.gone) {
					continue;
				} else if (!moved) {
					const went = await this.retireInk(id, undefined, board.path);
					if (went === false) continue;
					retired.add(id);
					const late = went === null ? null : parsePage(went, id);
					if (!late || late.damaged === true || late.futureVersion !== undefined || canonical(late.data) === canonical(data)) continue;
					sources.set(id, late.data);
					this.noteRead(board, late.data);
					owed ??= { unsaved: board.unsaved };
					board.unsaved = true;
					moved = true;
				}
			}
			if (!moved) return;
			this.takeUnion(board, [...sources.keys()].sort().map((id) => sources.get(id)!));
			this.noteRead(board, board);
			this.lockClash(board);
		}
	}

	private page(board: OpenBoard, all = false): PageData {
		const id = board.id as string;
		board.built++;
		const page: PageData = {
			...(board.base ?? emptyPage(id)),
			pageId: id,
			surface: "canvas-board",
			boardPaths: [board.path],
			strokes: all || board.lentInk.size === 0 ? board.strokes.slice() : board.strokes.filter((s) => !board.lentInk.has(s.id)),
		};
		if (board.gone?.length && !Object.hasOwn(page.unknownTop, "gone")) page.gone = board.gone;
		else delete page.gone;
		const records = this.records(board);
		if (records.length > 0) page.attachments = records;
		else delete page.attachments;
		const read = board.readBase;
		if (!all) boardSaves.set(page, { shown: (read && boardSaves.get(read)?.shown) ?? read, waiting: board.catching });
		return page;
	}
}

interface TrashLister {
	list(path: string): Promise<{ files: string[] }>;
	exists(path: string): Promise<boolean>;
}

const TRASH_GENERATION = /^(\d+)(?:-(\d+))?(-external)?\.json$/;

async function trashFiles(adapter: TrashLister, dir: string): Promise<string[]> {
	try {
		return (await adapter.list(dir)).files;
	} catch {
		try {
			return (await adapter.list(dir)).files;
		} catch (err) {
			if (await adapter.exists(dir)) throw err;
			return [];
		}
	}
}

export async function boardTrashHolds(adapter: TrashLister, trashDirs: readonly string[], ids: readonly string[]): Promise<Set<string>> {
	const held = new Set<string>();
	for (const dir of trashDirs) {
		for (const file of await trashFiles(adapter, dir)) {
			const name = file.split("/").pop() ?? "";
			for (const id of ids) if (name.startsWith(`${id}-`) && TRASH_GENERATION.test(name.slice(id.length + 1))) held.add(id);
		}
	}
	return held;
}

export async function boardTrashPaths(adapter: TrashLister, trashDirs: readonly string[], id: string): Promise<string[]> {
	const found: Array<{ path: string; stamp: number; n: number; external: boolean }> = [];
	for (const dir of trashDirs) {
		for (const file of await trashFiles(adapter, dir)) {
			const name = file.split("/").pop() ?? "";
			const m = name.startsWith(`${id}-`) ? TRASH_GENERATION.exec(name.slice(id.length + 1)) : null;
			if (m) found.push({ path: file, stamp: Number(m[1]), n: Number(m[2] ?? 1), external: m[3] !== undefined });
		}
	}
	found.sort((a, b) => Number(a.external) - Number(b.external) || b.stamp - a.stamp || b.n - a.n);
	return found.map((f) => f.path);
}

import type { InkStroke } from "../ink/Stroke";
import type { StoredSlide } from "./SlidesSections";

export interface SlideInkState {
	sections: string[];
	visualSlots: [number, number][];
	retained: StoredSlide[];
	size: { width: number; height: number } | null;
	loaded: boolean;
	ink: [number, InkStroke[]][];
	order: string[];
}

export interface SlideEdit {
	origin: string;
	sourceId: string;
	selected: boolean;
	operation: "draw" | "erase" | "undo" | "redo" | "clear" | "clear-all";
	visual: number;
	before: SlideInkState;
	after: SlideInkState;
}

interface Device {
	loadLocalStorage(key: string): unknown;
	saveLocalStorage(key: string, value: string): void;
}

interface Entry {
	version: 1;
	device: string;
	branch: string;
	generation: number;
	parent: string | null;
	token: string;
	edit: SlideEdit;
}
export type SlideRecord = Entry & { digest: string };
export interface SlideBranch {
	branch: string;
	records: SlideRecord[];
	current: SlideRecord | null;
}
export interface SlideRecorder {
	record(edit: SlideEdit): Promise<boolean>;
}
export interface SlideRecovery {
	begin(): SlideRecorder;
	discover(): Promise<SlideBranch[]>;
}

const storeName = "edits";
const prefix = "handwriting-slides-recovery-v1-";

function canonical(x: unknown): string {
	if (x === undefined) return "u";
	if (x === null || typeof x === "boolean" || typeof x === "string") return JSON.stringify(x);
	if (typeof x === "number" && Number.isFinite(x)) return Object.is(x, -0) ? "-0" : JSON.stringify(x);
	if (Array.isArray(x)) {
		if (Reflect.ownKeys(x).length !== x.length + 1) throw new Error("slides-recovery-array-incomplete");
		const fields: string[] = [];
		for (let i = 0; i < x.length; i++) {
			if (!Object.hasOwn(x, i)) throw new Error("slides-recovery-sample-missing");
			fields.push(canonical(x[i]));
		}
		return "[" + fields.join(",") + "]";
	}
	if (!x || typeof x !== "object" || Object.getPrototypeOf(x) !== Object.prototype ||
		Reflect.ownKeys(x).length !== Object.keys(x).length) throw new Error("slides-recovery-unsupported-edit");
	return "{" + Object.keys(x).sort().map(k => JSON.stringify(k) + ":" + canonical((x as Record<string, unknown>)[k])).join(",") + "}";
}

async function fingerprint(entry: Entry): Promise<string> {
	const bytes = new TextEncoder().encode(canonical(entry));
	const hash = await crypto.subtle.digest("SHA-256", bytes);
	return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, "0")).join("");
}

async function verified(value: SlideRecord, device: string): Promise<boolean> {
	try {
		const { digest, ...body } = value;
		return body.version === 1 && body.device === device && Number.isSafeInteger(body.generation) &&
			body.generation > 0 && !!body.branch && !!body.token && digest === await fingerprint(body);
	} catch { return false; }
}

const bindingStore = "binding";
function open(factory: IDBFactory, device: string, vault: Device, check: () => void): Promise<IDBDatabase> {
	return new Promise((resolve, reject) => {
		const request = factory.open(prefix + device, 1);
		request.onupgradeneeded = () => {
			try {
				check();
				const key = prefix + "origin-" + device;
				if (vault.loadLocalStorage(key) != null) throw new Error("slides-recovery-database-missing");
				const nonce = crypto.randomUUID();
				vault.saveLocalStorage(key, nonce);
				if (vault.loadLocalStorage(key) !== nonce) throw new Error("slides-recovery-origin-unverified");
				request.result.createObjectStore(bindingStore).add(nonce, "origin");
				request.result.createObjectStore(storeName, { keyPath: ["branch", "generation"] });
			} catch { request.transaction!.abort(); }
		};
		request.onsuccess = () => {
			const db = request.result;
			db.onversionchange = () => db.close();
			resolve(db);
		};
		request.onerror = () => reject(request.error ?? new Error("slides-recovery-open-failed"));
	});
}

function transaction<T>(db: IDBDatabase, mode: "readonly" | "readwrite",
	issue: (store: IDBObjectStore) => IDBRequest<T>, name = storeName): Promise<T> {
	return new Promise((resolve, reject) => {
		const tx = db.transaction(name === storeName ? [storeName, bindingStore] : [name], mode, { durability: "strict" });
		tx.onabort = () => reject(tx.error ?? new Error("slides-recovery-transaction-aborted"));
		if (mode === "readwrite" && tx.durability !== "strict") {
			tx.abort();
			return;
		}
		try {
			const request = issue(tx.objectStore(name));
			tx.oncomplete = () => resolve(request.result);
		} catch (error) {
			tx.abort();
			reject(error instanceof Error ? error : new Error("slides-recovery-request-failed", { cause: error }));
		}
	});
}

export function slideRecovery(device: Device, id: string | null, backend?: IDBFactory): SlideRecovery | null {
	const matches = () => {
		try { return !!id && device.loadLocalStorage("handwriting-install-id") === id; }
		catch { return false; }
	};
	let factory: IDBFactory;
	let secure: Crypto | undefined;
	try {
		factory = backend ?? indexedDB;
		secure = crypto;
	} catch { return null; }
	if (!id || !matches() || !factory || !secure?.subtle || !secure.randomUUID) return null;
	const identity = id;
	const check = () => { if (!matches()) throw new Error("slides-recovery-unbound"); };

	const key = prefix + "origin-" + identity;
	function requireBinding(nonce: string): void {
		check();
		if (!nonce || device.loadLocalStorage(key) !== nonce) throw new Error("slides-recovery-origin-unknown");
	}

	async function binding(db: IDBDatabase): Promise<string> {
		const nonce = await transaction<string>(db, "readonly", store => store.get("origin") as IDBRequest<string>, bindingStore);
		requireBinding(nonce);
		return nonce;
	}

	async function save(entry: Entry): Promise<string> {
		const digest = await fingerprint(entry);
		check();
		const db = await open(factory, identity, device, check);
		try {
			check();
			const nonce = await binding(db);
			requireBinding(nonce);
			await transaction(db, "readwrite", store => {
				if (entry.generation === 1) store.transaction.objectStore(bindingStore).add(true, ["branch", entry.branch]);
				return store.add({ ...entry, digest });
			});
			check();
			const read = await transaction<SlideRecord>(db, "readonly", store => store.get([entry.branch, entry.generation]) as IDBRequest<SlideRecord>);
			if (!read || read.digest !== digest || !(await verified(read, identity))) throw new Error("slides-recovery-record-unverified");
			check();
			requireBinding(nonce);
			return digest;
		} finally { db.close(); }
	}

	function begin(): SlideRecorder {
		const branch = crypto.randomUUID();
		const witness = prefix + branch;
		let generation = 0;
		let continuous = true;
		let tail: Promise<string | null> = Promise.resolve(null);
		return {
			record(edit) {
				const sequence = ++generation;
				let frozen: SlideEdit;
				let token: string;
				let witnessed = false;
				try {
					check();
					token = crypto.randomUUID();
					try {
						device.saveLocalStorage(witness, token);
						witnessed = device.loadLocalStorage(witness) === token;
					} catch { /* empty */ }
					frozen = structuredClone(edit);
				} catch {
					tail = tail.then(() => null);
					return Promise.resolve(false);
				}
				tail = tail.then(parent => {
					if (sequence > 1 && parent === null) continuous = false;
					return save({ version: 1, device: identity, branch, generation: sequence,
						parent, token, edit: frozen });
				}).catch(() => null);
				return tail.then(digest => continuous && witnessed && digest !== null);
			},
		};
	}

	async function discover(): Promise<SlideBranch[]> {
		check();
		const db = await open(factory, identity, device, check);
		try {
			check();
			const nonce = await binding(db);
			requireBinding(nonce);
			let markers!: IDBRequest<IDBValidKey[]>;
			const rows = await transaction<SlideRecord[]>(db, "readonly", store => {
				markers = store.transaction.objectStore(bindingStore).getAllKeys();
				return store.getAll() as IDBRequest<SlideRecord[]>;
			});
			const groups = new Map<string, SlideRecord[]>();
			for (const key of markers.result) {
				if (Array.isArray(key) && key[0] === "branch" && typeof key[1] === "string") groups.set(key[1], []);
			}
			const known = new Set(groups.keys());
			for (const row of rows) {
				const group = groups.get(row.branch) ?? [];
				group.push(row);
				groups.set(row.branch, group);
			}
			const results: SlideBranch[] = [];
			for (const [branch, values] of groups) {
				const records: SlideRecord[] = [];
				let chain = known.has(branch);
				for (const row of values) {
					if (!await verified(row, identity)) { chain = false; continue; }
					if (row.generation !== records.length + 1 || row.parent !== (records.at(-1)?.digest ?? null)) chain = false;
					records.push(row);
				}
				const last = records.at(-1);
				let intent: unknown;
				try { intent = device.loadLocalStorage(prefix + branch); } catch { chain = false; }
				results.push({ branch, records, current: chain && last && last.token === intent ? last : null });
			}
			check();
			for (const result of results) {
				const head = result.current;
				if (!head) continue;
				try {
					if (device.loadLocalStorage(prefix + result.branch) !== head.token) result.current = null;
				} catch { result.current = null; }
			}
			requireBinding(nonce);
			return results;
		} finally { db.close(); }
	}

	return { begin, discover };
}

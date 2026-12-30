export type RegisterVerdict =
	| { kind: "registered" }
	| { kind: "same" }
	| { kind: "duplicate"; ownerPath: string };

export interface RebuildResult {
	registered: number;
	collisions: Map<string, string[]>;
}

export class PageIdIndex {
	private byId = new Map<string, string>();
	private renamed = new Map<string, string>();
	private minted = new Map<string, string>();
	private listeners = new Set<() => void>();

	owner(id: string): string | undefined {
		return this.byId.get(id);
	}

	onChange(run: () => void): () => void {
		this.listeners.add(run);
		return () => this.listeners.delete(run);
	}

	refreshHolders(): void {
		this.changed();
	}

	private changed(): void {
		for (const run of [...this.listeners]) run();
	}

	renamedId(path: string, current: string | null): string | null {
		const remembered = this.renamed.get(path);
		if (current !== null && remembered !== current) this.renamed.delete(path);
		return current ?? (remembered && this.byId.get(remembered) === path ? remembered : null);
	}

	mintedBy(id: string, path: string): boolean {
		return this.minted.get(id) === path;
	}

	snapshot(): Record<string, string> {
		return Object.fromEntries(this.byId);
	}

	rebuild(entries: Iterable<{ path: string; id: string }>): RebuildResult {
		this.byId.clear();
		this.renamed.clear();
		const seen = new Map<string, string[]>();
		for (const { path, id } of entries) {
			const paths = seen.get(id);
			if (paths) paths.push(path);
			else seen.set(id, [path]);
		}
		const collisions = new Map<string, string[]>();
		let registered = 0;
		for (const [id, paths] of seen) {
			if (paths.length === 1) {
				this.byId.set(id, paths[0]!);
				registered++;
			} else {
				collisions.set(id, paths);
			}
		}
		this.changed();
		return { registered, collisions };
	}

	register(path: string, id: string, minted = false): RegisterVerdict {
		if (minted) this.minted.set(id, path);
		const owner = this.byId.get(id);
		if (owner === undefined) {
			this.byId.set(id, path);
			this.changed();
			return { kind: "registered" };
		}
		if (owner === path) return { kind: "same" };
		return { kind: "duplicate", ownerPath: owner };
	}

	transfer(id: string, toPath: string): void {
		this.byId.set(id, toPath);
		this.changed();
	}

	claimOwnership(id: string, ownerPath: string): void {
		this.byId.set(id, ownerPath);
		this.changed();
	}

	handleRename(oldPath: string, newPath: string): void {
		let moved = false;
		for (const [id, path] of this.byId) {
			if (path === oldPath) {
				this.byId.set(id, newPath);
				this.renamed.delete(oldPath);
				this.renamed.set(newPath, id);
				moved = true;
			}
		}
		for (const [id, path] of this.minted) if (path === oldPath) this.minted.set(id, newPath);
		if (moved) this.changed();
	}

	handleDelete(path: string): string[] {
		this.renamed.delete(path);
		for (const [id, p] of this.minted) if (p === path) this.minted.delete(id);
		const freed: string[] = [];
		for (const [id, owner] of this.byId) {
			if (owner === path) {
				this.byId.delete(id);
				freed.push(id);
			}
		}
		if (freed.length > 0) this.changed();
		return freed;
	}

	idsOf(path: string): string[] {
		const out: string[] = [];
		for (const [id, owner] of this.byId) {
			if (owner === path) out.push(id);
		}
		return out;
	}

	release(path: string, id: string): void {
		if (this.minted.get(id) === path) this.minted.delete(id);
		if (this.renamed.get(path) === id) this.renamed.delete(path);
		if (this.byId.get(id) !== path) return;
		this.byId.delete(id);
		this.changed();
	}
}

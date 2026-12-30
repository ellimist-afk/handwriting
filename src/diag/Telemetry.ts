export class Telemetry {
	private counters = new Map<string, number>();
	viewInstances = 0;
	lastError = "";
	lastErrorAt = 0;
	errors = 0;

	bump(key: string, n = 1): void {
		this.counters.set(key, (this.counters.get(key) ?? 0) + n);
	}

	get(key: string): number {
		return this.counters.get(key) ?? 0;
	}

	fail(where: string, err: unknown): void {
		this.errors++;
		this.lastError = `${where}: ${String(err)}`;
		this.lastErrorAt = performance.now();
		console.error(`[handwriting] ${where}`, err);
	}

	guard<T>(where: string, fn: () => T): T | undefined {
		try {
			return fn();
		} catch (err) {
			this.fail(where, err);
			return undefined;
		}
	}

	reset(): void {
		this.counters.clear();
		this.errors = 0;
		this.lastError = "";
	}

	panelText(): string {
		const g = (k: string) => this.get(k);
		const lines = [
			`evt  down ${g("router.penDown")}  up ${g("router.penUp")}` +
				` (backstop ${g("router.penUp.backstop")})  raw ${g("router.rawUpdate")}` +
				`  move ${g("router.penMove")}`,
			`ink  strokesBegun ${g("view.strokeBegin")}  strokesEnded ${g("view.strokeEnd")}` +
				`  batches ${g("view.inkBatch")}  segments ${g("view.segment")}` +
				`  views ${this.viewInstances}`,
		];
		if (this.errors > 0) lines.push(`ERR ${this.errors}: ${this.lastError.slice(0, 90)}`);
		return lines.join("\n");
	}

	dump(): Record<string, number> {
		const out: Record<string, number> = {};
		for (const [k, v] of [...this.counters.entries()].sort()) out[k] = v;
		return out;
	}
}

export const telemetry = new Telemetry();

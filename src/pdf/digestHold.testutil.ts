/** The digest a PDF id is hashed with, held in a test: a held digest starts only once the test awaits work that needs it. */
import { vi } from "vitest";

export type DigestHold = {
	/** Awaits `work` with digests running, the held ones started first. */
	landing<T>(work: Promise<T>): Promise<T>;
	/** Awaits `work` with its own digests running, the held ones still held. */
	passing<T>(work: Promise<T>): Promise<T>;
	/** Stops holding and starts every held digest. */
	free(): void;
};

let active: DigestHold | undefined;

/** Holds every window.crypto.subtle digest from now; vi.restoreAllMocks ends the spy. */
export function holdDigests(): DigestHold {
	const subtle = window.crypto.subtle;
	const real = subtle.digest.bind(subtle);
	const parked: (() => void)[] = [];
	let open = 0;
	let freed = false;
	const land = () => {
		for (const go of parked.splice(0)) go();
	};
	vi.spyOn(subtle, "digest").mockImplementation((algorithm, data) =>
		freed || open > 0
			? real(algorithm, data)
			: new Promise<ArrayBuffer>((resolve, reject) => parked.push(() => void real(algorithm, data).then(resolve, reject)))
	);
	async function through<T>(work: Promise<T>, first: boolean): Promise<T> {
		open++;
		if (first) land();
		try {
			return await work;
		} finally {
			open--;
		}
	}
	const hold: DigestHold = {
		landing: (work) => through(work, true),
		passing: (work) => through(work, false),
		free() {
			freed = true;
			if (active === hold) active = undefined;
			land();
		},
	};
	active = hold;
	return hold;
}

/** Awaits work the test waits for: under a hold, its held digests start first. */
export function awaitWork<T>(work: Promise<T>): Promise<T> {
	return active ? active.landing(work) : work;
}

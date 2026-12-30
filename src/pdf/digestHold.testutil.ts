import { vi } from "vitest";

export type DigestHold = {
	landing<T>(work: Promise<T>): Promise<T>;
	passing<T>(work: Promise<T>): Promise<T>;
	free(): void;
};

let active: DigestHold | undefined;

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

export function awaitWork<T>(work: Promise<T>): Promise<T> {
	return active ? active.landing(work) : work;
}

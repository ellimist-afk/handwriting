let turn: Promise<void> = Promise.resolve();

export async function createFreshFile<T>(
	choose: () => Promise<string>,
	create: (path: string) => Promise<T>,
	attempts = 8
): Promise<{ path: string; result: T }> {
	const run = async (): Promise<{ path: string; result: T }> => {
		for (let attempt = 1; ; attempt++) {
			const path = await choose();
			try {
				const result = await create(path);
				return { path, result };
			} catch (error) {
				if (attempt >= attempts) throw error;
			}
		}
	};
	const mine = turn.then(run, run);
	turn = mine.then(
		() => undefined,
		() => undefined
	);
	return mine;
}

export async function stillReads(adapter: { read(path: string): Promise<string> }, path: string, expected: string | null): Promise<boolean> {
	if (expected === null) return false;
	const now = await adapter.read(path).catch(() => null);
	return now === expected;
}

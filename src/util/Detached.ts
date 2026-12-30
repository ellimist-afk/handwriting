export function runDetached(
	work: Promise<unknown>,
	context: string,
	onFailure?: (error: unknown) => void
): void {
	void work.catch((error: unknown) => {
		console.error(`[handwriting] ${context}`, error);
		if (!onFailure) return;
		try {
			onFailure(error);
		} catch (reportError) {
			console.error(`[handwriting] ${context}: failure reporter threw`, reportError);
		}
	});
}

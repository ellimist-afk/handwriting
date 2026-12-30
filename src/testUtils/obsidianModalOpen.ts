export function openAsObsidianDoes<R>(modal: { onOpen(): R }, firstButton: () => { focus(): void } | null | undefined): R {
	const result = modal.onOpen();
	firstButton()?.focus();
	return result;
}

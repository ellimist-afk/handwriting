export * from "./iphoneObsidianStub";

export function displayTooltip(_el: HTMLElement, _text: string, _opts?: unknown): void {
	const w = window as unknown as { __tooltipCalls?: number };
	w.__tooltipCalls = (w.__tooltipCalls ?? 0) + 1;
}

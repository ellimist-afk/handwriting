export type StripEscapeVerdict = "ignore" | "close" | "close-consume";

export function stripEscapeVerdict(input: {
	key: string;
	defaultPrevented: boolean;
	anyOpen: boolean;
	ownsTarget: boolean;
}): StripEscapeVerdict {
	if (input.key !== "Escape" || input.defaultPrevented) return "ignore";
	if (!input.anyOpen) return "ignore";
	return input.ownsTarget ? "close-consume" : "close";
}

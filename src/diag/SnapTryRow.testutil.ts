import { formatInlinePenTrace } from "../inline/InlinePenRouterTrace";

export function snapRows(): string[] {
	return formatInlinePenTrace()
		.split("\n")
		.flatMap((line) => {
			const m = /ms {2}snap +id=.*?\) {2}(.*)$/.exec(line);
			return m ? [m[1]!] : [];
		});
}

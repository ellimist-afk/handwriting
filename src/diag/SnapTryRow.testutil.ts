import { formatInlinePenTrace } from "../inline/InlinePenRouterTrace";

/** The notes of the record's snap rows, oldest first. */
export function snapRows(): string[] {
	return formatInlinePenTrace()
		.split("\n")
		.flatMap((line) => {
			const m = /ms {2}snap +id=.*?\) {2}(.*)$/.exec(line);
			return m ? [m[1]!] : [];
		});
}

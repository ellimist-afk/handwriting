export * from "./fingerArmObsidian";

export class Notice {
	constructor(message: string) {
		const w = window as unknown as { __notices?: string[] };
		(w.__notices ??= []).push(String(message));
	}
}

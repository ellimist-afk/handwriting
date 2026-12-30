import { Notice } from "obsidian";

export function noticeBlocks(message: string): string[] {
	return message.split(/\n\s*\n/).filter((s) => s.length > 0);
}

export function blockNotice(message: string, durationMs?: number): Notice {
	const blocks = noticeBlocks(message);
	if (blocks.length < 2) return new Notice(message, durationMs);
	return new Notice(
		createFragment((f) => {
			for (const block of blocks) f.createDiv({ text: block });
		}),
		durationMs
	);
}

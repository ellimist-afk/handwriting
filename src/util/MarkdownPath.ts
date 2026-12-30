const MARKDOWN_EXTENSION = /\.md$/i;

export function isMarkdownPath(path: string): boolean {
	return MARKDOWN_EXTENSION.test(path);
}

export function stripMarkdownExtension(path: string): string {
	return path.replace(MARKDOWN_EXTENSION, "");
}

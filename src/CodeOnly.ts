export function codeOnly(src: string): string {
	const blank = (m: string): string => m.replace(/[^\r\n]/g, " ");
	return src.replace(/\/\*[\s\S]*?\*\//g, blank).replace(/\/\/[^\r\n]*/g, blank);
}

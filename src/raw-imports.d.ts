declare module "*?raw" {
	const content: string;
	export default content;
}

interface ImportMeta {
	glob(
		pattern: string,
		options: { readonly query: "?raw"; readonly eager: true; readonly import: "default" }
	): Record<string, string>;
}

export * from "./paperPickerObsidian";
export class TextFileView {
	app: any;
	leaf: any;
	constructor(leaf: any) { this.leaf = leaf; this.app = leaf.app; }
}

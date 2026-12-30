import { NOTE_CANVAS_KEY } from "./CanvasNoteOverride";

export const ID_ONLY_METADATA_CLASS = "handwriting-metadata-id-only";

function metadataRoot(root: ParentNode): ParentNode {
	const element = root as Element;
	return typeof element.closest === "function"
		? element.closest(".view-content") ?? root
		: root;
}

function isInternalProperty(key: string | null): boolean {
	return key === "handwriting-page-id" || key === "handwriting-paper" || key === NOTE_CANVAS_KEY;
}

export function frontmatterPropertyKeys(text: string): string[] | null {
	if (!text.startsWith("---\n") && !text.startsWith("---\r\n")) return null;
	const lines = text.split(/\r?\n/);
	const keys: string[] = [];
	for (let i = 1; i < lines.length; i++) {
		const line = lines[i]!;
		if (line === "---") return keys;
		const match = /^([^\s:][^:]*):/.exec(line);
		if (match) keys.push(match[1]!.trim());
	}
	return null;
}

export function updateMetadataVisibility(
	root: ParentNode,
	frontmatterKeys?: () => readonly string[] | null
): void {
	for (const container of metadataRoot(root).querySelectorAll<HTMLElement>(".metadata-container")) {
		const rows = Array.from(
			container.querySelectorAll<HTMLElement>(".metadata-property")
		);
		let idOnly: boolean;
		if (rows.length > 0) {
			idOnly = rows.every(
				(row) => isInternalProperty(row.getAttribute("data-property-key"))
			);
		} else {
			const keys = frontmatterKeys ? frontmatterKeys() : null;
			idOnly =
				keys !== null &&
				keys.length > 0 &&
				keys.every(isInternalProperty);
		}
		container.classList.toggle(ID_ONLY_METADATA_CLASS, idOnly);
	}
}

const METADATA_CONTAINER = ".metadata-container";

function elementFor(node: Node | null): Element | null {
	if (!node) return null;
	if (node.nodeType === 1) return node as Element;
	return node.parentElement;
}

function touchesContainer(nodes: ArrayLike<Node>): boolean {
	for (let i = 0; i < nodes.length; i++) {
		const node = nodes[i];
		if (!node || node.nodeType !== 1) continue;
		const el = node as Element;
		if (el.matches(METADATA_CONTAINER)) return true;
		if (el.querySelector(METADATA_CONTAINER)) return true;
	}
	return false;
}

export function isMetadataMutation(record: MutationRecord): boolean {
	if (elementFor(record.target)?.closest(METADATA_CONTAINER)) return true;
	return touchesContainer(record.addedNodes) || touchesContainer(record.removedNodes);
}

export function clearMetadataVisibility(root: ParentNode): void {
	for (const container of metadataRoot(root).querySelectorAll<HTMLElement>(".metadata-container")) {
		container.classList.remove(ID_ONLY_METADATA_CLASS);
	}
}

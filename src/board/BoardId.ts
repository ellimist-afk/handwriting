import { newPageId, type PageData } from "../model/PageData";

export const BOARD_ID_SUFFIX = ".board";

export function isBoardPath(path: string): boolean {
	return path.toLowerCase().endsWith(".canvas");
}

export function isBoardInkId(id: string | null | undefined): boolean {
	return typeof id === "string" && id.endsWith(BOARD_ID_SUFFIX);
}

export function newBoardInkId(): string {
	return `${newPageId()}${BOARD_ID_SUFFIX}`;
}

export function isBoardInk(id: string | null | undefined, page?: Pick<PageData, "surface"> | null): boolean {
	return isBoardInkId(id) || page?.surface === "canvas-board";
}

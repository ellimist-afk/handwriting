import type { InkOp } from "../inline/InkHistory";
import { isSafePageId } from "../model/PageData";

export const BLOCK_ID_SUFFIX = ".block";

const BLOCK_ID = /^(.+)\.block([1-9][0-9]*)$/;

export function isBlockPageId(id: unknown): id is string {
	return isSafePageId(id) && BLOCK_ID.test(id);
}

export function blockPageId(noteId: string, n: number): string | null {
	if (!Number.isInteger(n) || n < 1) return null;
	const id = `${noteId}${BLOCK_ID_SUFFIX}${n}`;
	return isBlockPageId(id) ? id : null;
}

export function noteIdOfBlock(id: string): string | null {
	if (!isBlockPageId(id)) return null;
	return BLOCK_ID.exec(id)?.[1] ?? null;
}

export function isBlockInkOp(op: InkOp): boolean {
	return op.pageId !== undefined && op.path === op.pageId && isBlockPageId(op.pageId);
}

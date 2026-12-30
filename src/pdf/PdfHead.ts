import { HEAD_BYTES, headOf } from "./PdfIdentity";

export interface PdfHead {
	head: Uint8Array;
	byteLength: number;
}

export interface RangedHandle {
	read(into: Uint8Array, at: number): Promise<number>;
	size(): Promise<number>;
	close(): Promise<void>;
}

export interface HeadSource {
	openRanged?: () => Promise<RangedHandle>;
	whole: () => Promise<ArrayBuffer | Uint8Array>;
}

function wholeHead(bytes: ArrayBuffer | Uint8Array): PdfHead {
	const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
	return { head: headOf(view), byteLength: view.length };
}

async function readRanged(handle: RangedHandle): Promise<PdfHead> {
	try {
		const byteLength = await handle.size();
		const want = Math.min(HEAD_BYTES, Math.max(0, byteLength));
		const buf = new Uint8Array(want);
		let got = 0;
		while (got < want) {
			const n = await handle.read(buf.subarray(got), got);
			if (n <= 0) break;
			got += n;
		}
		if (got < want) throw new Error(`pdf head read stopped at ${got} of ${want} bytes`);
		return { head: headOf(buf.subarray(0, got)), byteLength };
	} finally {
		try {
			await handle.close();
		} catch {
			/* empty */
		}
	}
}

export async function readPdfHead(src: HeadSource): Promise<PdfHead> {
	if (src.openRanged) {
		try {
			return await readRanged(await src.openRanged());
		} catch {
			/* empty */
		}
	}
	return wholeHead(await src.whole());
}

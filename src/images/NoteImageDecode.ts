export function decodeSize(box: { width: number; height: number }, zoom: number, dpr: number) {
	const width = Math.max(1, Math.floor(box.width * zoom * dpr));
	const height = Math.max(1, Math.floor(box.height * zoom * dpr));
	const scale = Math.min(1, 8192 / Math.max(width, height), Math.sqrt(12_000_000 / (width * height)));
	return { width: Math.max(1, Math.floor(width * scale)), height: Math.max(1, Math.floor(height * scale)) };
}

export function steppedDecodeSize(saved: { width: number; height: number }, box: { width: number; height: number }, zoom: number, dpr: number) {
	const need = decodeSize(box, zoom, dpr);
	if (!(saved.width > 0 && saved.height > 0)) return need;
	const scale = Math.max(need.width / saved.width, need.height / saved.height);
	const up = decodeSize(saved, 2 ** Math.ceil(Math.log2(scale)), 1);
	return {
		width: Math.min(2 * need.width, Math.max(need.width, up.width)),
		height: Math.min(2 * need.height, Math.max(need.height, up.height)),
	};
}

export async function decodeImage(bytes: ArrayBuffer, size: { width: number; height: number }): Promise<ImageBitmap> {
	return createImageBitmap(new Blob([bytes]), {
		resizeWidth: size.width, resizeHeight: size.height, resizeQuality: "high",
	});
}

export function canvasFile(canvas: HTMLCanvasElement): Promise<Blob | null> {
	return new Promise(resolve => {
		try {
			canvas.toBlob(resolve, "image/png");
		} catch {
			resolve(null);
		}
	});
}

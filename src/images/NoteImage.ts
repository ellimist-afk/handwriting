import type { ImageData } from "../model/PageData";

export type ImageCamera = { x: number; y: number; zoom: number };

export function isBehind(image: Pick<ImageData, "z">): boolean {
	return image.z < 0;
}

export const BEHIND_ALPHA = 0.5;

export const BEHIND_CLASS = "handwriting-picture-behind";

export function depthBehind(z: number, behind: boolean): number {
	if (z < 0 === behind) return z;
	return behind ? -1 - z : Math.max(0, -1 - z);
}

export function nextDepth(images: readonly Pick<ImageData, "z">[]): number {
	return images.reduce((v, i) => Math.max(v, i.z + 1), 0);
}

export function orderedImages(images: readonly ImageData[]): ImageData[] {
	return [...images].sort((a, b) => a.z - b.z || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

export function imageBox(image: ImageData, cam: ImageCamera) {
	return {
		x: (image.x - cam.x) * cam.zoom, y: (image.y - cam.y) * cam.zoom,
		width: image.width * cam.zoom, height: image.height * cam.zoom,
	};
}

export function placed(image: ImageData): ImageData {
	const round = (n: number) => Math.round(n * 100) / 100;
	return { ...image, x: round(image.x), y: round(image.y), width: round(image.width), height: round(image.height) };
}

export function imageFrontier(frontier: { x: number; y: number }, images: readonly ImageData[]) {
	let { x, y } = frontier;
	for (const image of images) {
		x = Math.max(x, image.x + image.width);
		y = Math.max(y, image.y + image.height);
	}
	return x === frontier.x && y === frontier.y ? frontier : { x, y };
}

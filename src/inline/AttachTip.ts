import { ATTACH_STRINGS } from "./AttachDecoration";

type AttachTip = { owner: object; el: HTMLElement; arrow: HTMLElement; at: string; word: string; box: readonly [left: number, top: number, size: number] };
const attachTips = new WeakMap<HTMLElement, AttachTip>();
const attachTipBodies = new WeakMap<object, HTMLElement>();
const ATTACH_TIP_GAP_PX = 8;

const ATTACH_TIP_ARROW_FROM_RIGHT = "hw-attach-tip-arrow-from-right";
const ATTACH_TIP_ARROW_FROM_LEFT = "hw-attach-tip-arrow-from-left";

function placeAttachTip(tip: AttachTip, body: HTMLElement, left: number, top: number, size: number): void {
	const { el, arrow } = tip, g = ATTACH_TIP_GAP_PX;
	for (const p of ["top", "left", "width", "height"]) el.style.removeProperty(p);
	for (const p of ["left", "right"]) arrow.style.removeProperty(p);
	arrow.removeClass(ATTACH_TIP_ARROW_FROM_RIGHT, ATTACH_TIP_ARROW_FROM_LEFT);
	const box = el.getBoundingClientRect(), half = box.width / 2;
	let y = top + size + g, x = left + size / 2;
	if (y + box.height > body.clientHeight) y = body.clientHeight - box.height - g;
	y = Math.max(y, g);
	if (x + half > body.clientWidth) {
		const d = x + half + g - body.clientWidth;
		x -= d;
		arrow.addClass(ATTACH_TIP_ARROW_FROM_RIGHT);
		arrow.style.right = `${half - d - g / 2}px`;
	} else if (x - g - half < 0) {
		const d = g + half - x;
		x += d;
		arrow.addClass(ATTACH_TIP_ARROW_FROM_LEFT);
		arrow.style.left = `${half - d - g / 2}px`;
	}
	x = Math.max(x, g);
	el.style.top = `${y}px`;
	el.style.left = `${x}px`;
	el.style.width = `${box.width}px`;
	el.style.height = `${box.height}px`;
}

const attachWord = (detaches: boolean): string => (detaches ? ATTACH_STRINGS.detach : ATTACH_STRINGS.button);

export function showAttachTip(owner: object, body: HTMLElement, left: number, top: number, size: number, detaches: boolean): void {
	const at = `${left},${top},${size}`, word = attachWord(detaches);
	let tip = attachTips.get(body);
	if (tip && !tip.el.isConnected) tip = undefined;
	if (tip && tip.word !== word) {
		tip.el.remove();
		tip = undefined;
	}
	if (!tip) {
		const el = body.createDiv({ cls: ["tooltip", "hw-attach-tip"], text: word });
		tip = { owner, el, arrow: el.createDiv({ cls: "tooltip-arrow" }), at: "", word, box: [left, top, size] };
		attachTips.set(body, tip);
	}
	tip.owner = owner;
	attachTipBodies.set(owner, body);
	if (tip.at === at) return;
	tip.at = at;
	tip.box = [left, top, size];
	placeAttachTip(tip, body, left, top, size);
}

export function rewordAttachTip(owner: object, detaches: boolean): void {
	const body = attachTipBodies.get(owner);
	const tip = body && attachTips.get(body);
	if (!body || !tip || tip.owner !== owner || !tip.el.isConnected || tip.word === attachWord(detaches)) return;
	const [left, top, size] = tip.box;
	showAttachTip(owner, body, left, top, size, detaches);
}

export function hideAttachTip(owner: object): void {
	const body = attachTipBodies.get(owner);
	if (!body) return;
	attachTipBodies.delete(owner);
	const tip = attachTips.get(body);
	if (!tip || tip.owner !== owner) return;
	attachTips.delete(body);
	tip.el.remove();
}

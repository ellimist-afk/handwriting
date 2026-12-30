export function frameClock(): void {
	const step = 1000 / 60;
	const now = performance.now.bind(performance), frame = window.requestAnimationFrame.bind(window);
	let at = now(), drawn = at;
	const tick = () => {
		at += step;
		drawn = now();
		frame(tick);
	};
	frame(tick);
	performance.now = () => at + Math.min(step - 1, Math.max(0, now() - drawn));
	window.requestAnimationFrame = (cb) => frame(() => cb(at));
}

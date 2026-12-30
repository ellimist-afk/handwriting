export const TABLE_CELL_AND_MENU = String.raw`
const over = { cell: 0, waiting: 0, swallowed: 0, menus: 0 };
function tableCell(el) {
	el.tabIndex = -1;
	el.addEventListener("pointerdown", (a) => {
		if (!a.isPrimary || a.button !== 0 || a.defaultPrevented) return;
		over.cell++; over.waiting++;
		let timer = 0;
		const next = (e) => {
			window.removeEventListener("click", next); clearTimeout(timer); over.waiting--;
			if (e.defaultPrevented) return;
			e.preventDefault(); over.swallowed++; el.focus();
		};
		window.addEventListener("click", next);
		window.addEventListener("pointerup", () => { timer = setTimeout(() => el.focus(), 10); }, { once: true });
	});
}
function openMenu() {
	const menu = document.body.appendChild(document.createElement("div"));
	menu.className = "menu"; menu.style.cssText = "position:fixed;right:0;bottom:0;width:60px;height:60px";
	over.menus++;
	const outside = (e) => {
		if (!(e.target instanceof Node) || menu.contains(e.target)) return;
		for (const type of ["mousedown", "click"]) window.removeEventListener(type, outside);
		menu.remove(); over.menus--;
	};
	for (const type of ["mousedown", "click"]) window.addEventListener(type, outside);
}
`;

export type Over = { cell: number; waiting: number; swallowed: number; menus: number };
export const OURS: Over = { cell: 0, waiting: 0, swallowed: 0, menus: 0 };

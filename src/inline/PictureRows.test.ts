import { afterEach, beforeEach, expect, it, vi } from "vitest";
(globalThis as any).window ??= globalThis;
await import("./InkOverlay");
const { heldImage, vaultRoot } = await import("./RowsAboveRead");

let made: string[] = [];
beforeEach(() => { made = []; vi.stubGlobal("Image", class { set src(address: string) { made.push(address); } }); });
afterEach(() => vi.unstubAllGlobals());
const NOTE = "notes/a b/one.md", PICTURE = "pictures/made up.png";
const asks = (root: string, src: string, currentSrc = ""): boolean => heldImage(new Map(), root, { currentSrc, src }) !== null;

it.each([
	["a computer", "app://0a1b2c/C:/vaults/mine/", "?1735000000000"],
	["an iPhone or iPad", "capacitor://localhost/_capacitor_file_/var/mobile/mine/", "?1735000000000"],
	["Android", "http://localhost/_capacitor_file_/storage/emulated/0/mine/", "?1735000000000"],
])("%s: a file of the vault is asked for once, by the address the app's image has, and one beside the vault is not", (_, root, stamp) => {
	const at = vaultRoot(encodeURI(root + NOTE) + stamp, NOTE), held = new Map(), address = encodeURI(root + PICTURE) + stamp;
	expect(at).toBe(encodeURI(root));
	const first = heldImage(held, at, { currentSrc: "", src: address });
	expect([first !== null, heldImage(held, at, { currentSrc: address, src: address }) === first, made]).toEqual([true, true, [address]]);
	expect(asks(at, encodeURI(root.replace("mine", "other") + PICTURE))).toBe(false);
});

it.each(["https://example.com/pictures/made-up.png", "http://example.com/_capacitor_file_/made-up.png", "http://localhost/made-up.png", "http://localhost:8080/_capacitor_file_/x.png", "http://localhost.example.com/_capacitor_file_/x.png", "data:image/png;base64,AAAA", "blob:app://0a1b2c/1", ""])("%j makes no image of the plugin's own, whichever device it is", (address) => {
	for (const root of ["app://0a1b2c/C:/vaults/mine/", "capacitor://localhost/_capacitor_file_/var/mobile/mine/", "http://localhost/_capacitor_file_/storage/emulated/0/mine/"]) expect([asks(root, address), asks(root, `${root}x.png`, address || `${root}x.png`)]).toEqual([false, !address]);
	expect(made.length, "asked for only where the app's image had a file of the vault").toBe(address ? 0 : 3);
});

it.each(["https://example.com/vault/notes/a b/one.md", "http://example.com/_capacitor_file_/notes/a b/one.md", "http://localhost/notes/a b/one.md", "http://localhost:8080/_capacitor_file_/notes/a b/one.md", "http://localhost.example.com/_capacitor_file_/notes/a b/one.md", ""])("an app that gives the note itself the address %j: nothing is asked for at all", (address) => {
	expect(vaultRoot(address, NOTE)).toBe("");
	expect([asks("", "app://0a1b2c/C:/x.png"), asks("", ""), made]).toEqual([false, false, []]);
});

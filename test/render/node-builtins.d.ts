declare module "node:url" {
	export function fileURLToPath(url: string | URL): string;
}

declare module "node:fs" {
	export function readFileSync(path: string, encoding: "utf8"): string;
	export function writeFileSync(path: string, data: string | Uint8Array): void;
	export function mkdirSync(path: string, options?: { recursive?: boolean }): void;
	export function existsSync(path: string): boolean;
	export function readdirSync(path: string): string[];
	export function statSync(path: string): { isDirectory(): boolean };
}

declare module "node:child_process" {
	export function execFileSync(command: string, args: string[], options: { cwd: string; encoding: "utf8" }): string;
}

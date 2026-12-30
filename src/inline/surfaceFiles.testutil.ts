import { codeOnly } from "../CodeOnly";
import { INK_SURFACES, inkSurface, type InkSurfaceId } from "./InkSurfaces";

export function surfaceFiles(id: InkSurfaceId): string[] {
	const surface = inkSurface(id);
	return [surface.file, ...(surface.parts ?? [])];
}

export function allSurfaceFiles(): string[] {
	return INK_SURFACES.flatMap((s) => surfaceFiles(s.id));
}

export function surfaceCode(id: InkSurfaceId, scan: Readonly<Record<string, string>>): string {
	return surfaceFiles(id)
		.map((file) => {
			const text = scan[file];
			if (text === undefined) throw new Error(`${id} surface file not in the source scan: ${file}`);
			return codeOnly(text.replace(/\r\n/g, "\n"));
		})
		.join("\n");
}

function normalizePath(path: string): string {
	const out: string[] = [];
	for (const seg of path.split("/")) {
		if (seg === "" || seg === ".") continue;
		if (seg === "..") out.pop();
		else out.push(seg);
	}
	return "/" + out.join("/");
}

export function installedParts(code: string, file: string): string[] {
	const dir = file.slice(0, file.lastIndexOf("/"));
	const imported = new Map<string, string>();
	for (const m of code.matchAll(/import\s*(?:type\s*)?\{([^}]*)\}\s*from\s*"(\.{1,2}\/[^"]+)"/g)) {
		for (const item of m[1]!.split(",")) {
			const local = item.trim().replace(/^type\s+/, "").split(/\s+as\s+/).pop()!.trim();
			if (local) imported.set(local, m[2]!);
		}
	}
	const parts = new Set<string>();
	for (const m of code.matchAll(/\b(install\w*)\(\s*\w+\.prototype\s*[,)]/g)) {
		const spec = imported.get(m[1]!);
		if (spec === undefined) throw new Error(`${file}: ${m[1]}(...prototype) is not imported from a relative path`);
		parts.add(normalizePath(`${dir}/${spec}`.replace(/\.ts$/, "") + ".ts"));
	}
	return [...parts].sort();
}

export function ledgerDiff(
	derived: readonly string[],
	parts: readonly string[],
	exceptions: Readonly<Record<string, string>> = {}
): { missing: string[]; ghost: string[] } {
	return {
		missing: derived.filter((f) => !parts.includes(f)).sort(),
		ghost: parts.filter((f) => !derived.includes(f) && !(f in exceptions)).sort(),
	};
}

export function unlistedSiblings(tree: readonly string[], listed: readonly string[], file: string): string[] {
	const dir = file.slice(0, file.lastIndexOf("/") + 1);
	const stem = file.slice(dir.length).replace(/\.ts$/, "");
	return tree
		.filter((f) => f.startsWith(dir + stem) && /^[A-Za-z0-9]*\.ts$/.test(f.slice(dir.length + stem.length)))
		.filter((f) => !f.slice(dir.length).includes("/") && !listed.includes(f))
		.sort();
}

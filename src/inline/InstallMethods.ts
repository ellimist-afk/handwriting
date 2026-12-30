export function installMethods(proto: object, methods: Record<string, (...args: never[]) => unknown>): void {
	for (const [name, value] of Object.entries(methods))
		Object.defineProperty(proto, name, { value, writable: true, enumerable: false, configurable: true });
}

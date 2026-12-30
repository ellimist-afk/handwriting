declare module "node:http" {
	interface Reply { writeHead(status: number, headers: Record<string, string>): Reply; end(body: string | Uint8Array): Reply }
	export interface Server { listen(port: number, host: string, ready: () => void): void; address(): { port: number }; closeAllConnections(): void; close(done: () => void): void }
	export function createServer(answers: (ask: { url?: string }, reply: Reply) => void): Server;
}

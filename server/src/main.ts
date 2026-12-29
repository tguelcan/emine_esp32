import { join } from 'node:path';
import { createApp } from './app.ts';
import { Store } from './store.ts';

/** `APP_KEYS` holds one or more `name:key` pairs, separated by commas. */
function readApps(value = ''): Map<string, string> {
	const apps = new Map<string, string>();
	for (const pair of value.split(',').filter(Boolean)) {
		const at = pair.indexOf(':');
		const name = pair.slice(0, at).trim();
		const key = pair.slice(at + 1).trim();
		if (at < 1 || key.length < 32)
			throw new Error('APP_KEYS needs name:key pairs with keys of at least 32 characters');
		apps.set(name, key);
	}
	return apps;
}

const store = new Store(join(process.env.DATA_DIR ?? '.', 'devices.db'));
const app = createApp({
	store,
	apps: readApps(process.env.APP_KEYS),
	pairHint: process.env.PAIR_HINT,
	addressHeader: process.env.ADDRESS_HEADER
});
const server = Bun.serve({
	port: Number(process.env.PORT ?? 3000),
	maxRequestBodySize: 256 * 1024,
	// Longer than an app may wait for a press.
	idleTimeout: 60,
	fetch: (request, server) => app(request, server.requestIP(request)?.address)
});
console.log(`listening on ${server.port}`);

process.on('SIGTERM', async () => {
	await server.stop();
	store.close();
	process.exit(0);
});

import { timingSafeEqual } from 'node:crypto';
import { type Card, InvalidCard, parseCard } from './card.ts';
import { Limit } from './limit.ts';
import { renderFrames } from './render.ts';
import { createSetup, type FetchFile } from './setup.ts';
import { CODE_MINUTES, type Device, type Store } from './store.ts';

export interface Options {
	store: Store;
	/** App name to key. Without an entry nobody can claim a device. */
	apps: Map<string, string>;
	/** Shown below the pairing code, e.g. where to type it in. */
	pairHint?: string;
	/** Header a trusted proxy writes the caller's address to. */
	addressHeader?: string;
	/** Reads the released firmware, replaced in tests. */
	fetchFile?: FetchFile;
}

const MAX_BODY = 128 * 1024;
const MAX_WAIT_SECONDS = 25;

class HttpError extends Error {
	constructor(
		readonly status: number,
		message: string
	) {
		super(message);
	}
}

const json = (body: unknown, status = 200) => Response.json(body, { status });
const digest = (value: string) => new Bun.CryptoHasher('sha256').update(value).digest();

function same(a: string, b: string): boolean {
	return timingSafeEqual(digest(a), digest(b));
}

function bearer(request: Request): string {
	const match = /^Bearer (\S+)$/.exec(request.headers.get('authorization') ?? '');
	if (!match?.[1]) throw new HttpError(401, 'missing key');
	return match[1];
}

async function body(request: Request): Promise<Record<string, unknown>> {
	const raw = await request.text();
	if (raw.length > MAX_BODY) throw new HttpError(413, 'request is too large');
	try {
		const value = JSON.parse(raw);
		if (typeof value === 'object' && value !== null && !Array.isArray(value)) return value;
	} catch {
		// Falls through to the same answer as a wrong shape.
	}
	throw new HttpError(400, 'body must be a JSON object');
}

function side(value: unknown, name: string): number {
	if (!Number.isInteger(value) || (value as number) < 64 || (value as number) > 1200)
		throw new HttpError(400, `${name} must be between 64 and 1200`);
	return value as number;
}

function whole(url: URL, name: string, max: number): number {
	const value = Number(url.searchParams.get(name) ?? 0);
	if (!Number.isSafeInteger(value) || value < 0 || value > max)
		throw new HttpError(400, `${name} must be a whole number up to ${max}`);
	return value;
}

export function createApp({ store, apps, pairHint, addressHeader, fetchFile }: Options) {
	const setup = createSetup(fetchFile);
	const registrations = new Limit(20, 60 * 60_000);
	const wrongCodes = new Limit(50, 10 * 60_000);
	const wrongKeys = new Limit(100, 10 * 60_000);

	function appOf(request: Request, address: string): string {
		const key = bearer(request);
		for (const [name, expected] of apps) if (same(key, expected)) return name;
		if (!wrongKeys.allows(address)) throw new HttpError(429, 'too many tries');
		throw new HttpError(401, 'unknown key');
	}

	function deviceOf(request: Request): Device {
		const device = store.byToken(bearer(request));
		if (!device) throw new HttpError(401, 'unknown device');
		return device;
	}

	/** A device that lost its app gets a fresh code here. A 401 makes it register again. */
	function showing(request: Request, address: string): Device {
		const token = bearer(request);
		const device = store.byToken(token);
		if (device) return device;
		if (!registrations.allows(address)) throw new HttpError(429, 'too many devices');
		if (!store.renew(token)) throw new HttpError(401, 'unknown device');
		return deviceOf(request);
	}

	function owned(request: Request, id: string, address: string): Device {
		const device = store.owned(id, appOf(request, address));
		if (!device) throw new HttpError(404, 'unknown device');
		return device;
	}

	function pairingCard(code: string): Card {
		return {
			id: 'pair',
			eyebrow: 'Code',
			headline: `${code.slice(0, 3)} ${code.slice(3)}`,
			lines: pairHint ? [pairHint] : [],
			choices: [],
			focus: 0,
			pages: []
		};
	}

	async function frame(request: Request, url: URL, address: string): Promise<Response> {
		const wait = whole(url, 'wait', MAX_WAIT_SECONDS);
		const device = showing(request, address);
		const known = request.headers.get('if-none-match');
		const answer = await picture(device, known);
		if (!wait || answer.status !== 304) return answer;
		await store.nextCard(device.id, wait * 1000, request.signal);
		return picture(showing(request, address), known);
	}

	async function picture(device: Device, known: string | null): Promise<Response> {
		const card = device.code ? pairingCard(device.code) : store.card(device.id);
		if (!card) return new Response(null, { status: 204 });
		const frames = await renderFrames(card, device);
		const bytes = Buffer.concat(frames);
		const etag = `"${new Bun.CryptoHasher('sha256').update(`${card.id}\0${card.focus}\0`).update(bytes).digest('hex').slice(0, 32)}"`;
		const headers = { etag, 'cache-control': 'no-store' };
		if (known === etag) return new Response(null, { status: 304, headers });
		return new Response(bytes, {
			headers: {
				...headers,
				'content-type': 'application/octet-stream',
				'x-card': encodeURIComponent(card.id),
				'x-frames': String(frames.length),
				'x-focus': String(card.focus)
			}
		});
	}

	async function input(request: Request): Promise<Response> {
		const device = deviceOf(request);
		if (!device.app) throw new HttpError(409, 'device is not paired');
		const data = await body(request);
		const card = store.card(device.id);
		if (data.kind === 'menu' || data.kind === 'exit') {
			store.addInput(device, { kind: data.kind, card: card?.id ?? null });
			return new Response(null, { status: 204 });
		}
		if (data.kind !== 'choice') throw new HttpError(400, 'kind must be choice, menu or exit');
		// Someone may press just as the card changes. A press only counts for the card it was meant for.
		if (!card || data.card !== encodeURIComponent(card.id))
			throw new HttpError(409, 'card has changed');
		// Nothing to choose. The device then fetches the picture again and is back on the first page.
		if (!card.choices.length) throw new HttpError(409, 'card has no choices');
		const choice = card.choices[Number.isInteger(data.index) ? (data.index as number) : -1];
		if (!choice) throw new HttpError(400, 'index must be the index of a choice');
		store.addInput(device, { kind: 'choice', card: card.id, choice: choice.id });
		return new Response(null, { status: 204 });
	}

	async function route(request: Request, address: string): Promise<Response> {
		const url = new URL(request.url);
		const at = `${request.method} ${url.pathname}`;
		switch (at) {
			case 'GET /':
				return Response.redirect('/setup', 302);
			case 'GET /health':
				return store.ready() ? json({ ok: true }) : json({ ok: false }, 503);
			case 'POST /v1/devices': {
				if (!registrations.allows(address)) throw new HttpError(429, 'too many devices');
				const data = await body(request);
				const made = store.register({
					width: side(data.width, 'width'),
					height: side(data.height, 'height')
				});
				if (!made) throw new HttpError(503, 'too many devices are waiting');
				return json({ ...made, minutes: CODE_MINUTES }, 201);
			}
			case 'GET /v1/frame':
				return frame(request, url, address);
			case 'POST /v1/input':
				return input(request);
			case 'GET /v1/inputs': {
				const app = appOf(request, address);
				const after = whole(url, 'after', Number.MAX_SAFE_INTEGER);
				const wait = whole(url, 'wait', MAX_WAIT_SECONDS);
				let inputs = store.inputsAfter(app, after);
				if (!inputs.length && wait) {
					await store.nextInput(app, wait * 1000, request.signal);
					inputs = store.inputsAfter(app, after);
				}
				return json({ run: store.run, inputs });
			}
			case 'POST /v1/claims': {
				const app = appOf(request, address);
				const { code } = await body(request);
				const device = typeof code === 'string' ? store.claim(code.replace(/\s/g, ''), app) : null;
				if (device) return json({ id: device.id, width: device.width, height: device.height }, 201);
				if (!wrongCodes.allows(app)) throw new HttpError(429, 'too many tries');
				throw new HttpError(404, 'unknown or expired code');
			}
		}
		const match = /^(\S+) \/v1\/devices\/([\w-]+)(?:\/(card))?$/.exec(at);
		if (match?.[2]) {
			const [, method, id, part] = match;
			const device = owned(request, id, address);
			if (method === 'PUT' && part === 'card') {
				const card = parseCard(await body(request));
				// Drawn once here, so a broken picture fails for the app and not on the device.
				await renderFrames(card, device).catch(() => {
					throw new HttpError(400, 'image cannot be read');
				});
				store.show(device.id, card);
				return new Response(null, { status: 204 });
			}
			if (method === 'DELETE' && part === 'card') {
				store.clear(device.id);
				return new Response(null, { status: 204 });
			}
			if (method === 'DELETE' && !part) {
				store.remove(device.id);
				return new Response(null, { status: 204 });
			}
		}
		const page = request.method === 'GET' ? await setup(url.pathname) : null;
		if (page) return page;
		throw new HttpError(404, 'not found');
	}

	return async (request: Request, socketAddress = 'unknown'): Promise<Response> => {
		const address = (addressHeader && request.headers.get(addressHeader)) || socketAddress;
		try {
			return await route(request, address);
		} catch (error) {
			if (error instanceof HttpError) return json({ error: error.message }, error.status);
			if (error instanceof InvalidCard) return json({ error: error.message }, 400);
			console.error('request failed', error);
			return json({ error: 'something went wrong' }, 500);
		}
	};
}

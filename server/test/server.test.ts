import { beforeEach, describe, expect, test } from 'bun:test';
import { createCanvas } from '@napi-rs/canvas';
import { createApp } from '../src/app.ts';
import { parseCard } from '../src/card.ts';
import { pack, renderFrames } from '../src/render.ts';
import { Store } from '../src/store.ts';

const KEY = 'k'.repeat(40);
const OTHER = 'o'.repeat(40);
const screen = { width: 250, height: 122 };
const FRAME = 4000;
const card = {
	id: 'table',
	headline: 'Book a table?',
	choices: [
		{ id: 'yes', label: 'Yes' },
		{ id: 'later', label: 'Later' }
	],
	focus: 1
};

let time: number;
let app: ReturnType<typeof createApp>;
let fetched: string[];

const call = (method: string, path: string, key?: string, data?: unknown, headers = {}) =>
	app(
		new Request(`http://paper${path}`, {
			method,
			headers: { ...(key && { authorization: `Bearer ${key}` }), ...headers },
			body: data === undefined ? undefined : JSON.stringify(data)
		})
	);

async function register() {
	const response = await call('POST', '/v1/devices', undefined, screen);
	expect(response.status).toBe(201);
	return (await response.json()) as { id: string; token: string; code: string };
}

async function pair() {
	const device = await register();
	expect((await call('POST', '/v1/claims', KEY, { code: device.code })).status).toBe(201);
	return device;
}

beforeEach(() => {
	time = 1_800_000_000_000;
	fetched = [];
	app = createApp({
		store: new Store(':memory:', () => time),
		apps: new Map([
			['one', KEY],
			['two', OTHER]
		]),
		pairHint: 'example.com/pair',
		fetchFile: async (url) => {
			fetched.push(url);
			return url.endsWith('version.txt') ? new Response('1.2.3\n') : new Response('bytes');
		}
	});
});

describe('pairing', () => {
	test('a new device shows its code until an app claims it', async () => {
		const device = await register();
		expect(device.code).toMatch(/^\d{6}$/);
		const frame = await call('GET', '/v1/frame', device.token);
		expect((await frame.arrayBuffer()).byteLength).toBe(FRAME);
		const spaced = `${device.code.slice(0, 3)} ${device.code.slice(3)}`;
		expect((await call('POST', '/v1/claims', KEY, { code: spaced })).status).toBe(201);
		expect((await call('GET', '/v1/frame', device.token)).status).toBe(204);
	});
	test('a code works once', async () => {
		const device = await pair();
		expect((await call('POST', '/v1/claims', OTHER, { code: device.code })).status).toBe(404);
	});
	test('a code ends after ten minutes and the device shows a fresh one', async () => {
		const device = await register();
		time += 10 * 60_000;
		expect((await call('POST', '/v1/claims', KEY, { code: device.code })).status).toBe(404);
		const frame = await call('GET', '/v1/frame', device.token);
		expect(frame.headers.get('x-card')).toBe('pair');
	});
	test('a device this server does not know waits with a code, a made-up key does not', async () => {
		const frame = await call('GET', '/v1/frame', 'a'.repeat(43));
		expect(frame.headers.get('x-card')).toBe('pair');
		expect((await call('GET', '/v1/frame', 'short')).status).toBe(401);
	});
	test('fresh codes are limited like new devices', async () => {
		for (let i = 10; i < 30; i++)
			expect((await call('GET', '/v1/frame', `${i}`.padEnd(43, 'a'))).status).toBe(200);
		expect((await call('GET', '/v1/frame', 'b'.repeat(43))).status).toBe(429);
	});
	test('guessing codes stops', async () => {
		const device = await register();
		const wrong = device.code === '000000' ? '000001' : '000000';
		for (let i = 0; i < 50; i++)
			expect((await call('POST', '/v1/claims', KEY, { code: wrong })).status).toBe(404);
		expect((await call('POST', '/v1/claims', KEY, { code: wrong })).status).toBe(429);
	});
	test('claiming needs a known app key', async () => {
		const { code } = await register();
		expect((await call('POST', '/v1/claims', undefined, { code })).status).toBe(401);
		expect((await call('POST', '/v1/claims', 'x'.repeat(40), { code })).status).toBe(401);
	});
});

describe('cards', () => {
	test('sends one frame per choice and answers 304 when nothing changed', async () => {
		const device = await pair();
		expect((await call('PUT', `/v1/devices/${device.id}/card`, KEY, card)).status).toBe(204);
		const frame = await call('GET', '/v1/frame', device.token);
		expect(frame.headers.get('x-frames')).toBe('2');
		expect(frame.headers.get('x-focus')).toBe('1');
		const bytes = Buffer.from(await frame.arrayBuffer());
		expect(bytes.length).toBe(2 * FRAME);
		expect(bytes.subarray(0, FRAME).equals(bytes.subarray(FRAME))).toBe(false);
		const etag = frame.headers.get('etag') ?? '';
		const again = await call('GET', '/v1/frame', device.token, undefined, {
			'if-none-match': etag
		});
		expect(again.status).toBe(304);
	});
	test('a device that waits gets the next card right away', async () => {
		const device = await pair();
		await call('PUT', `/v1/devices/${device.id}/card`, KEY, card);
		const etag = (await call('GET', '/v1/frame', device.token)).headers.get('etag') ?? '';
		const known = { 'if-none-match': etag };
		const waiting = call('GET', '/v1/frame?wait=25', device.token, undefined, known);
		await Bun.sleep(5);
		await call('PUT', `/v1/devices/${device.id}/card`, KEY, { ...card, id: 'next' });
		expect((await waiting).headers.get('x-card')).toBe('next');
	});
	test('another app can neither see nor change the device', async () => {
		const { id } = await pair();
		expect((await call('PUT', `/v1/devices/${id}/card`, OTHER, card)).status).toBe(404);
		expect((await call('DELETE', `/v1/devices/${id}`, OTHER)).status).toBe(404);
	});
	test('a removed device loses its card and waits with a fresh code', async () => {
		const device = await pair();
		await call('PUT', `/v1/devices/${device.id}/card`, KEY, card);
		expect((await call('DELETE', `/v1/devices/${device.id}`, KEY)).status).toBe(204);
		expect((await call('POST', '/v1/input', device.token, { kind: 'menu' })).status).toBe(401);
		const frame = await call('GET', '/v1/frame', device.token);
		expect(frame.headers.get('x-card')).toBe('pair');
		expect((await call('PUT', `/v1/devices/${device.id}/card`, KEY, card)).status).toBe(404);
	});
	test('a device key does not work as an app key', async () => {
		const device = await pair();
		expect((await call('PUT', `/v1/devices/${device.id}/card`, device.token, card)).status).toBe(
			401
		);
	});
	test('the dial turns pages, pressing goes back to the first one', async () => {
		const device = await pair();
		const put = (data: unknown) => call('PUT', `/v1/devices/${device.id}/card`, KEY, data);
		const day = {
			id: 'day',
			headline: 'Today',
			pages: [{ headline: 'Tomorrow' }, { lines: ['Later'] }]
		};
		expect((await put(day)).status).toBe(204);
		const frame = await call('GET', '/v1/frame', device.token);
		expect(frame.headers.get('x-frames')).toBe('3');
		expect(frame.headers.get('x-focus')).toBe('0');
		const bytes = Buffer.from(await frame.arrayBuffer());
		const pages = [0, 1, 2].map((i) => bytes.subarray(i * FRAME, (i + 1) * FRAME).toString('hex'));
		expect(new Set(pages).size).toBe(3);
		const press = { kind: 'choice', card: 'day', index: 1 };
		expect((await call('POST', '/v1/input', device.token, press)).status).toBe(409);
		expect((await (await call('GET', '/v1/inputs', KEY)).json()).inputs).toEqual([]);
		expect((await put({ ...day, choices: card.choices })).status).toBe(400);
		expect((await put({ ...day, pages: [{}] })).status).toBe(400);
		expect((await put({ ...day, pages: [1, 2, 3].map(() => ({ headline: 'x' })) })).status).toBe(
			400
		);
	});
	test('explains what is wrong with a card', async () => {
		const { id } = await pair();
		const put = (data: unknown) => call('PUT', `/v1/devices/${id}/card`, KEY, data);
		expect(await (await put({ id: 'a' })).json()).toEqual({ error: 'card has nothing to show' });
		expect((await put({ ...card, focus: 2 })).status).toBe(400);
		expect((await put({ ...card, image: 'aGVsbG8=' })).status).toBe(400);
		const png = createCanvas(8, 8).toBuffer('image/png');
		expect((await put({ ...card, image: png.subarray(0, 30).toString('base64') })).status).toBe(
			400
		);
		png.writeUInt32BE(50_000, 16);
		expect((await put({ ...card, image: png.toString('base64') })).status).toBe(400);
	});
});

describe('inputs', () => {
	test('a press reaches the app once', async () => {
		const device = await pair();
		await call('PUT', `/v1/devices/${device.id}/card`, KEY, card);
		const press = { kind: 'choice', card: 'table', index: 0 };
		expect((await call('POST', '/v1/input', device.token, press)).status).toBe(204);
		const read = async (after = 0) =>
			(await (await call('GET', `/v1/inputs?after=${after}`, KEY)).json()).inputs as {
				seq: number;
				device: string;
				choice: string;
			}[];
		expect((await (await call('GET', '/v1/inputs', OTHER)).json()).inputs).toEqual([]);
		const [first] = await read();
		expect(first).toMatchObject({ device: device.id, choice: 'yes' });
		expect(await read(first?.seq)).toEqual([]);
	});
	test('an app that waits hears of a press right away', async () => {
		const device = await pair();
		const waiting = call('GET', '/v1/inputs?wait=25', KEY);
		await Bun.sleep(5);
		await call('POST', '/v1/input', device.token, { kind: 'menu' });
		expect((await (await waiting).json()).inputs).toMatchObject([{ kind: 'menu' }]);
	});
	test('nobody waits forever', async () => {
		expect((await call('GET', '/v1/inputs?wait=26', KEY)).status).toBe(400);
	});
	test('a press for a card that is gone does not count', async () => {
		const device = await pair();
		await call('PUT', `/v1/devices/${device.id}/card`, KEY, { ...card, id: 'new' });
		const press = { kind: 'choice', card: 'table', index: 0 };
		expect((await call('POST', '/v1/input', device.token, press)).status).toBe(409);
	});
});

describe('drawing', () => {
	test('the top left dot is the first bit', () => {
		const black = new Uint8Array(screen.width * screen.height);
		black[0] = 1;
		const bytes = pack(black, screen);
		expect(bytes[0]).toBe(0x7f);
		expect(bytes.subarray(1).every((byte) => byte === 0xff)).toBe(true);
	});
	test('text that is too long never reaches the button labels', async () => {
		const corners = async (input: object) => {
			const [bytes] = await renderFrames(
				parseCard({ id: 'l', menu: 'Menu', exit: 'Back', ...input }),
				screen
			);
			// Panel lines are screen columns: the last 26 of them, without the middle of the screen.
			return Array.from({ length: 26 }, (_, i) => {
				const at = (screen.width - 26 + i) * 16;
				return [
					...(bytes?.subarray(at, at + 2) ?? []),
					...(bytes?.subarray(at + 13, at + 15) ?? [])
				];
			});
		};
		const long = {
			headline: 'Wort '.repeat(20),
			lines: ['Zeile '.repeat(12), 'Zeile '.repeat(12), 'Zeile '.repeat(12)]
		};
		expect(await corners(long)).toEqual(await corners({ headline: '.' }));
	});
	test('a card that is too full gives up its image and lines, never a choice', async () => {
		const png = createCanvas(62, 122);
		png.getContext('2d').fillRect(0, 0, 62, 122);
		const choices = ['Yes, book it for all of us', 'No', 'Later'].map((label, i) => ({
			id: `${i}`,
			label
		}));
		const full = {
			id: 'f',
			headline: 'Wort '.repeat(20).trim(),
			lines: ['One', 'Two', 'Three'],
			choices
		};
		const { image, lines, ...bare } = {
			...full,
			image: png.toBuffer('image/png').toString('base64')
		};
		expect(await renderFrames(parseCard({ ...bare, lines, image }), screen)).toEqual(
			await renderFrames(parseCard(bare), screen)
		);
	});
});

test('an answer names the card just as the device received it', async () => {
	const device = await pair();
	const odd = { ...card, id: 'tisch "für 2"/ä' };
	expect((await call('PUT', `/v1/devices/${device.id}/card`, KEY, odd)).status).toBe(204);
	const received = (await call('GET', '/v1/frame', device.token)).headers.get('x-card');
	const press = { kind: 'choice', card: received, index: 1 };
	expect((await call('POST', '/v1/input', device.token, press)).status).toBe(204);
	const inputs = await (await call('GET', '/v1/inputs', KEY)).json();
	expect(JSON.stringify(inputs)).toContain(JSON.stringify(odd.id));
});

describe('setup page', () => {
	test('offers every part of the released firmware once', async () => {
		const manifest = await (await call('GET', '/setup/manifest.json')).json();
		expect(manifest.version).toBe('1.2.3');
		const parts = manifest.builds[0].parts as { path: string; offset: number }[];
		expect(parts.map((part) => part.offset)).toEqual([0, 0x8000, 0xd000, 0x10000]);
		for (const { path } of [...parts, ...parts]) {
			const file = await call('GET', path);
			expect(await file.text()).toBe('bytes');
		}
		expect(fetched).toHaveLength(5);
	});
	test('loads its script from this server and nothing else', async () => {
		const page = await call('GET', '/setup');
		expect(page.headers.get('content-security-policy')).toContain("script-src 'self'");
		const script = /src="([^"]+)"/.exec(await page.text())?.[1] ?? '';
		const loaded = await call('GET', script);
		expect(loaded.headers.get('content-type')).toContain('text/javascript');
		const installer = /import '([^']+)'/.exec(await loaded.text())?.[1] ?? '';
		expect((await call('GET', installer)).status).toBe(200);
	});
	test('serves no other files', async () => {
		for (const path of [
			'/setup/tools/../setup.ts',
			'/setup/tools/package.json',
			'/setup/firmware/evil.bin',
			'/setup/x'
		])
			expect((await call('GET', path)).status).toBe(404);
	});
});

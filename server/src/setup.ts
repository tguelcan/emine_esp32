/** The page that installs the firmware over USB and sets up Wi-Fi, all inside the browser. */
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

/** The workflow puts each build of `main` here, see `.github/workflows/ci.yml`. */
const RELEASE = 'https://github.com/tguelcan/emine_esp32/releases/download/firmware';
const CACHE_MS = 10 * 60_000;
const TOOLS = join(import.meta.dir, '../node_modules/esp-web-tools/dist/web');

/** File and address on the device. Settings live between the parts, so an update keeps Wi-Fi and pairing. */
const PARTS: [string, number][] = [
	['bootloader.bin', 0x0],
	['partition-table.bin', 0x8000],
	['ota_data_initial.bin', 0xd000],
	['emine_esp32.bin', 0x10000]
];

/**
 * Some computers list no serial port for the device, because no driver for its USB chip (CH340) is installed.
 * The installer brings its own driver over WebUSB, but only uses it in browsers without Web Serial, so the
 * second button hides Web Serial from it. WebUSB is no replacement for the first button: where a driver is
 * installed, that driver holds the device.
 */
const SCRIPT = `import '/setup/tools/install-button.js';
const direct = document.querySelector('#direct');
const connect = document.querySelector('esp-web-install-button > button');
const serial = Object.getOwnPropertyDescriptor(Navigator.prototype, 'serial');
if (serial && navigator.usb && !/Android/.test(navigator.userAgent)) direct.hidden = false;
connect.addEventListener('click', (event) => {
	if (event.isTrusted && serial) Object.defineProperty(Navigator.prototype, 'serial', serial);
}, true);
direct.querySelector('button').addEventListener('click', () => {
	delete Navigator.prototype.serial;
	connect.click();
});
`;

const PAGE = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Set up your desk card</title>
<script type="module" src="/setup/page.js"></script>
<style>
	:root { color-scheme: light dark; --paper: #faf8f4; --ink: #1c1b19; --quiet: #6b675f; --accent: #3d4a8a; --on-accent: #fff }
	@media (prefers-color-scheme: dark) { :root { --paper: #1a1917; --ink: #f1eee8; --quiet: #a5a097; --accent: #aab4ea; --on-accent: #1a1917 } }
	body { margin: 0; background: var(--paper); color: var(--ink); font: 1.0625rem/1.55 system-ui, sans-serif }
	main { max-width: 32rem; margin: 0 auto; padding: 4rem 1.5rem }
	h1 { font-size: 1.75rem; line-height: 1.2; margin: 0 0 2rem }
	ol { margin: 0 0 2rem; padding-left: 1.25rem }
	li { margin-bottom: .75rem; padding-left: .25rem }
	button { font: inherit; font-weight: 600; border: 0; border-radius: 99px; padding: .75rem 1.5rem; background: var(--accent); color: var(--on-accent); cursor: pointer }
	button.second { background: none; color: inherit; box-shadow: inset 0 0 0 1.5px currentColor; margin-top: .75rem }
	p { color: var(--quiet); margin: 1.5rem 0 0 }
	a { color: inherit }
</style>
<main>
	<h1>Set up your desk card</h1>
	<ol>
		<li>Connect the device to this computer with a USB cable that carries data.</li>
		<li>Press the button and pick the device, usually named “USB Serial”.</li>
		<li>Install the software, then choose your Wi-Fi.</li>
		<li>The device shows a six-digit code. Enter it in your app.</li>
	</ol>
	<esp-web-install-button manifest="/setup/manifest.json">
		<button slot="activate">Connect</button>
		<p slot="unsupported">This browser cannot talk to USB devices. Please open this page in Chrome or Edge on a computer.</p>
		<p slot="not-allowed">This page needs a secure address that starts with https.</p>
	</esp-web-install-button>
	<div id="direct" hidden>
		<p>No “USB Serial” in the list? Then this computer has no driver for the device. Cancel and connect without one:</p>
		<button class="second">Connect without a driver</button>
	</div>
	<p>Your Wi-Fi password goes straight to the device over the cable, never to this server.</p>
	<p><a href="https://github.com/tguelcan/emine_esp32">Source code</a></p>
</main>
</html>
`;

const HEADERS = {
	'content-security-policy':
		"default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
	'x-content-type-options': 'nosniff',
	'referrer-policy': 'no-referrer'
};

export type FetchFile = (url: string) => Promise<Response>;

/** Answers `/setup` and what the page needs. `null` for every other path. */
export function createSetup(fetchFile: FetchFile = (url) => fetch(url)) {
	const tools = new Set(readdirSync(TOOLS));
	const cache = new Map<string, { until: number; bytes: Promise<ArrayBuffer> }>();

	/** Browsers may not read release files from GitHub directly, so they pass through here. */
	function released(name: string): Promise<ArrayBuffer> {
		const known = cache.get(name);
		if (known && known.until > Date.now()) return known.bytes;
		const bytes = fetchFile(`${RELEASE}/${name}`).then((response) => {
			if (!response.ok) throw new Error(`${name}: ${response.status}`);
			return response.arrayBuffer();
		});
		cache.set(name, { until: Date.now() + CACHE_MS, bytes });
		bytes.catch(() => cache.delete(name));
		return bytes;
	}

	return async (path: string): Promise<Response | null> => {
		if (path === '/setup')
			return new Response(PAGE, {
				headers: { ...HEADERS, 'content-type': 'text/html; charset=utf-8' }
			});
		if (path === '/setup/page.js')
			return new Response(SCRIPT, {
				headers: { ...HEADERS, 'content-type': 'text/javascript; charset=utf-8' }
			});
		if (path === '/setup/manifest.json') {
			const version = new TextDecoder().decode(await released('version.txt')).trim();
			return Response.json({
				name: 'Desk card',
				version,
				new_install_prompt_erase: true,
				new_install_improv_wait_time: 20,
				builds: [
					{
						chipFamily: 'ESP32-S3',
						parts: PARTS.map(([name, offset]) => ({ path: `/setup/firmware/${name}`, offset }))
					}
				]
			});
		}
		const [, folder, name = ''] = /^\/setup\/(tools|firmware)\/([\w.-]+)$/.exec(path) ?? [];
		if (folder === 'tools' && tools.has(name))
			return new Response(Bun.file(join(TOOLS, name)), { headers: HEADERS });
		if (folder === 'firmware' && PARTS.some(([part]) => part === name))
			return new Response(await released(name), {
				headers: { ...HEADERS, 'content-type': 'application/octet-stream' }
			});
		return null;
	};
}

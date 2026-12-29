/** Draws the sample cards: `samples/*.png` to look at, `../firmware/main/frames.bin` for the demo. */
import { mkdir, writeFile } from 'node:fs/promises';
import { parseCard } from '../src/card.ts';
import { renderFrames, renderPng } from '../src/render.ts';
import { SAMPLES } from './sample-cards.ts';

const screen = { width: 250, height: 122 };
await mkdir('samples', { recursive: true });
const frames: Uint8Array[] = [];
for (const [name, input] of Object.entries(SAMPLES)) {
	const card = parseCard({ id: name, ...input });
	await writeFile(`samples/${name}.png`, await renderPng(card, screen));
	const frame = (await renderFrames(card, screen))[card.focus];
	if (frame) frames.push(frame);
}
await writeFile('../firmware/main/frames.bin', Buffer.concat(frames));
console.log(`${frames.length} cards drawn`);

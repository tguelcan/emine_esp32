/** Draws the pictures the firmware brings along (`../firmware/main/*.bin`) and the sample cards (`samples/*.png`). */
import { mkdir, writeFile } from 'node:fs/promises';
import { parseCard } from '../src/card.ts';
import { renderFrames, renderPng } from '../src/render.ts';
import { BUILT_IN, SAMPLES } from './sample-cards.ts';

const screen = { width: 250, height: 122 };
await mkdir('samples', { recursive: true });
for (const [name, input] of Object.entries({ ...SAMPLES, ...BUILT_IN })) {
	const card = parseCard({ id: name, ...input });
	await writeFile(`samples/${name}.png`, await renderPng(card, screen));
	const [frame] = await renderFrames(card, screen);
	if (name in BUILT_IN && frame) await writeFile(`../firmware/main/${name}.bin`, frame);
}

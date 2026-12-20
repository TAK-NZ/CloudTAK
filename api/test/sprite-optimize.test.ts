import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs/promises';
import Sharp from 'sharp';
import { optimizeSpriteImage } from '../stateless/lib/sprite-optimize.js';

const ICONS = new URL('../icons/', import.meta.url);

type Rect = { x: number; y: number; width: number; height: number };

async function pixels(image: Buffer): Promise<{ data: Buffer; width: number; height: number }> {
    const { data, info } = await Sharp(image).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    return { data, width: info.width, height: info.height };
}

// Largest per-channel difference of a pixel once it is drawn on a white and on a dark background
function difference(a: Buffer, b: Buffer, i: number): number {
    const alphaA = a[i + 3] / 255;
    const alphaB = b[i + 3] / 255;
    let worst = 0;
    for (const background of [255, 40]) {
        for (let c = 0; c < 3; c++) {
            const drawnA = a[i + c] * alphaA + background * (1 - alphaA);
            const drawnB = b[i + c] * alphaB + background * (1 - alphaB);
            worst = Math.max(worst, Math.abs(drawnA - drawnB));
        }
    }
    return worst;
}

test('optimizeSpriteImage: the default sheet shrinks by more than 80% with the same size and icons', async () => {
    const original = await fs.readFile(new URL('generator.png', ICONS));
    const coordinates = JSON.parse(String(await fs.readFile(new URL('generator.json', ICONS)))) as Record<string, Rect>;

    const optimized = await optimizeSpriteImage(original);

    assert.ok(optimized.length < original.length * 0.2, `${optimized.length} bytes is not under 20% of ${original.length}`);
    assert.deepEqual([...optimized.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 'still a PNG');

    const before = await pixels(original);
    const after = await pixels(optimized);
    assert.equal(after.width, before.width);
    assert.equal(after.height, before.height);

    // No icon may be visibly damaged: judge each icon rectangle on its own
    const means: number[] = [];
    for (const [id, rect] of Object.entries(coordinates)) {
        let sum = 0;
        let bad = 0;
        let count = 0;
        for (let y = rect.y; y < rect.y + rect.height; y++) {
            for (let x = rect.x; x < rect.x + rect.width; x++) {
                const d = difference(before.data, after.data, (y * before.width + x) * 4);
                sum += d;
                count++;
                if (d > 24) bad++;
            }
        }
        means.push(sum / count);
        assert.ok(bad / count < 0.2, `${id}: ${(100 * bad / count).toFixed(1)}% of its pixels changed by more than 24 levels`);
    }

    means.sort((a, b) => a - b);
    assert.ok(means[Math.floor(means.length / 2)] < 2, 'typical icon changes by less than 2 levels');
    assert.ok(means[Math.floor(means.length * 0.95)] < 4, '95% of icons change by less than 4 levels');
});

test('optimizeSpriteImage: input that is not an image is returned unchanged', async () => {
    const junk = Buffer.from('not a png');
    const origError = console.error;
    console.error = () => undefined;
    try {
        assert.strictEqual(await optimizeSpriteImage(junk), junk);
    } finally {
        console.error = origError;
    }
});

test('optimizeSpriteImage: an image that would not get smaller is returned unchanged', async () => {
    const tiny = await Sharp({ create: { width: 1, height: 1, channels: 4, background: { r: 1, g: 2, b: 3, alpha: 1 } } }).png({ palette: true }).toBuffer();
    assert.strictEqual(await optimizeSpriteImage(tiny), tiny);
});

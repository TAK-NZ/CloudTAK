import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs/promises';
import Sharp from 'sharp';
import { optimizeSpriteImage } from '../stateless/lib/sprite-optimize.js';

const ICONS = new URL('../icons/', import.meta.url);

async function pixels(image: Buffer): Promise<{ data: Buffer; width: number; height: number; channels: number }> {
    const { data, info } = await Sharp(image).raw().toBuffer({ resolveWithObject: true });
    return { data, width: info.width, height: info.height, channels: info.channels };
}

test('optimizeSpriteImage: the default sheet shrinks by more than half and every pixel is identical', async () => {
    const original = await fs.readFile(new URL('generator.png', ICONS));

    const optimized = await optimizeSpriteImage(original);

    assert.ok(optimized.length < original.length * 0.5, `${optimized.length} bytes is not under half of ${original.length}`);
    assert.deepEqual([...optimized.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 'still a PNG');

    const before = await pixels(original);
    const after = await pixels(optimized);
    assert.equal(after.width, before.width);
    assert.equal(after.height, before.height);
    assert.equal(after.channels, before.channels);
    // Not "close enough": the sprite JSON points at pixel rectangles, so keep every RGBA value as it was
    assert.ok(Buffer.compare(before.data, after.data) === 0, 'decoded pixels are identical');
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
    const tiny = await Sharp({ create: { width: 1, height: 1, channels: 4, background: { r: 1, g: 2, b: 3, alpha: 1 } } }).png({ compressionLevel: 9 }).toBuffer();
    assert.strictEqual(await optimizeSpriteImage(tiny), tiny);
});

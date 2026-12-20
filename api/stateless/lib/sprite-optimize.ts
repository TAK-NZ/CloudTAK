import Sharp from 'sharp';

/**
 * Re-encode a spritesheet PNG with maximum deflate compression. The pixels are not changed at all.
 *
 * The built-in `default` sheet (`icons/generator.png`, 3,280 icons) is written by spritesmith with weak
 * compression and is 5.2 MB. Every app downloads it on a first launch, which on a slow link is the
 * largest single cost of starting up. Re-encoded it is about 2.0 MB. The pixel rectangles do not move
 * and every RGBA value is identical, so the matching sprite JSON stays valid.
 *
 * Never throws: if the re-encode fails or does not save space, the original image is returned.
 */
export async function optimizeSpriteImage(image: Buffer): Promise<Buffer> {
    try {
        const optimized = await Sharp(image)
            .png({ compressionLevel: 9 })
            .toBuffer();

        return optimized.length < image.length ? optimized : image;
    } catch (err) {
        console.error('not ok - failed to optimize the default spritesheet, serving it as generated', err);
        return image;
    }
}

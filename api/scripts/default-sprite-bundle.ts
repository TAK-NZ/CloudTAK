/*
* Writes the default sprite sheet into the app, so a first launch does not download it (TAK-NZ/CloudTAK#350).
*
*     cd api && npm run sprite:bundle
*
* The sheet is the one the API serves for the `default` iconset: icons/generator.png, losslessly re-compressed
* (stateless/lib/sprite-optimize.ts). The app keeps it in app/public/sprite/ with a manifest: the sha256 of the PNG the server
* sends (the strong ETag of /api/iconset/default/sprite.png) and the sha256 of the two sources. The JSON (20 KB compressed) is not
* bundled, the app always asks the server for it. The app uses its copy of the PNG only when the server's ETag is the same, and
* app/src/test/default-sprite-bundle.spec.ts fails when the sources change without this being run again.
*/
import fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { optimizeSpriteImage } from '../stateless/lib/sprite-optimize.js';
const sha256 = (data: Buffer | string): string => createHash('sha256').update(data).digest('hex');
const source = {
    png: await fs.readFile(new URL('../icons/generator.png', import.meta.url)),
    json: await fs.readFile(new URL('../icons/generator.json', import.meta.url)),
};
const png = await optimizeSpriteImage(source.png);
const out = new URL('../../app/public/sprite/', import.meta.url);
await fs.mkdir(out, { recursive: true });
await fs.writeFile(new URL('default.png', out), png);
await fs.writeFile(new URL('default.manifest.json', out), JSON.stringify({
    sha256: sha256(png),
    bytes: png.length,
    source: { png: sha256(source.png), json: sha256(source.json) },
}, null, 2) + '\n');
console.log(`ok - default sprite bundled: ${png.length} bytes, sha256 ${sha256(png)}`);

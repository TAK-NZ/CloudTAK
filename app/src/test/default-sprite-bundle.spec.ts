import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
const sha256 = (data: Buffer): string => createHash('sha256').update(data).digest('hex');
const read = (path: string): Buffer => fs.readFileSync(new URL(path, import.meta.url));
const manifest = JSON.parse(String(read('../../public/sprite/default.manifest.json'))) as {
    sha256: string; bytes: number; source: { png: string; json: string };
};
describe('the default sprite sheet bundled in the app (TAK-NZ/CloudTAK#350)', () => {
    it('is the file the manifest describes', () => {
        const png = read('../../public/sprite/default.png');
        expect(png.length).toBe(manifest.bytes);
        expect(sha256(png)).toBe(manifest.sha256);
    });
    it('was made from the sheet the API is built with: run `npm run sprite:bundle` in api/ after changing icons/generator.*', () => {
        expect(sha256(read('../../../api/icons/generator.png'))).toBe(manifest.source.png);
        expect(sha256(read('../../../api/icons/generator.json'))).toBe(manifest.source.json);
    });
});

/*
* The default sprite sheet inside the app (TAK-NZ/CloudTAK#350, #391).
*
* A first launch downloaded the 2 MB default sheet before the map could draw anything: 83 s at 250 kbps and 347 s at 80 kbps
* even with everything else out of the way. The native apps carry a copy in app/public/sprite/, written by `npm run
* sprite:bundle` in api/ from the same file and the same re-compression the API uses, so it is the same bytes for every
* instance of the same version of CloudTAK. It is only a copy to save the download, never the source of truth:
*
* - the app asks the server for the hash of its sheet first (the strong ETag of /api/iconset/default/sprite.png, a HEAD);
* - the copy is used only if that hash is the one in its manifest AND the bytes of the copy hash to it. Any other server
*   (another version, an instance that serves another sheet) or any trouble with the copy, and the sheet is downloaded as before;
* - the web app does not use it: it is served by the same server, so a copy would save nothing.
*/
import { isNativePlatform } from './capacitor.ts';
/** Iconsets whose sheet is bundled, by id, and where in the app */
const BUNDLED: Readonly<Record<string, string>> = { default: 'sprite/default' };
export interface BundledManifest {
    sha256: string;
    bytes: number;
}
export function isBundledSprite(id: string): boolean {
    return isNativePlatform() && id in BUNDLED;
}
/** `"abc"`, `W/"abc"` and `abc` are all `abc` */
export function etagHash(etag: string | null): string | undefined {
    if (!etag) return undefined;
    // A weak ETag says nothing about the bytes
    if (etag.startsWith('W/')) return undefined;
    return etag.replace(/^"|"$/g, '');
}
async function sha256Hex(bytes: ArrayBuffer): Promise<string> {
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
function assetUrl(path: string): string {
    return `${import.meta.env.BASE_URL}${path}`;
}
/**
 * The bundled sheet of `id`, when the server's ETag for it is the hash of the copy and the copy is intact.
 * Resolves to undefined in every other case, never rejects
 */
export async function bundledSpriteImage(id: string, serverEtag: string | null): Promise<ArrayBuffer | undefined> {
    const base = BUNDLED[id];
    const wanted = etagHash(serverEtag);
    if (!base || !wanted || !isNativePlatform()) return undefined;
    try {
        const manifestRes = await fetch(assetUrl(`${base}.manifest.json`));
        if (!manifestRes.ok) return undefined;
        const manifest = await manifestRes.json() as BundledManifest;
        if (manifest.sha256 !== wanted) return undefined;
        const imageRes = await fetch(assetUrl(`${base}.png`));
        if (!imageRes.ok) return undefined;
        const image = await imageRes.arrayBuffer();
        if (image.byteLength !== manifest.bytes || await sha256Hex(image) !== wanted) return undefined;
        return image;
    } catch (err) {
        console.warn(`The bundled sprite sheet '${id}' could not be used`, err);
        return undefined;
    }
}

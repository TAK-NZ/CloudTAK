import { db, type DBSprite } from '../database.ts';
import { stdurl, getRuntimeToken } from '../std.ts';
import { exclusive } from '../utils/async.ts';
import { bundledSpriteImage, isBundledSprite } from '../utils/bundled-sprite.ts';

const inflight = new Map<string, Promise<DBSprite>>();

export default class Sprite {
    /** Return a built-in spritesheet from Dexie, fetching it from the API when it isn't cached */
    static async get(id: string): Promise<DBSprite> {
        const cached = await db.sprite.get(id);
        if (cached) return await Sprite.bytes(cached);

        let pending = inflight.get(id);
        if (!pending) {
            pending = Sprite.load(id).finally(() => inflight.delete(id));
            inflight.set(id, pending);
        }

        return await pending;
    }

    /** The map (main thread) and the icon sync (worker) both ask on a first launch, so the fetch is serialized across contexts */
    private static async load(id: string): Promise<DBSprite> {
        return await exclusive(`cloudtak-sprite-${id}`, async () => {
            const cached = await db.sprite.get(id);
            return cached ? await Sprite.bytes(cached) : await Sprite.refresh(id);
        });
    }

    /** Rewrite a spritesheet cached as a Blob as bytes */
    private static async bytes(row: DBSprite): Promise<DBSprite> {
        const image: ArrayBuffer | Blob = row.image;
        if (!(image instanceof Blob)) return row;

        const converted: DBSprite = { ...row, image: await image.arrayBuffer() };
        await db.sprite.put(converted);

        return converted;
    }

    static async refresh(id: string): Promise<DBSprite> {
        const token = await getRuntimeToken();
        const headers = token ? { Authorization: `Bearer ${token}` } : undefined;

        const jsonReq = fetch(stdurl(`/api/iconset/${id}/sprite.json`), { headers });

        // TAK.NZ: the native apps carry the default sheet. The server is asked for its hash, a HEAD, and the copy is used only
        // when the two are the same (utils/bundled-sprite.ts); any other answer and the sheet is downloaded as before
        let image: ArrayBuffer | undefined;
        if (isBundledSprite(id)) {
            const head = await fetch(stdurl(`/api/iconset/${id}/sprite.png`), { method: 'HEAD', headers }).catch(() => undefined);
            if (head?.ok) image = await bundledSpriteImage(id, head.headers.get('ETag'));
        }
        const pngReq = image ? undefined : fetch(stdurl(`/api/iconset/${id}/sprite.png`), { headers });

        const [jsonRes, pngRes] = await Promise.all([jsonReq, pngReq]);

        if (!jsonRes.ok) throw new Error(`Failed to load sprite '${id}' json (${jsonRes.status})`);
        if (pngRes && !pngRes.ok) throw new Error(`Failed to load sprite '${id}' png (${pngRes.status})`);

        const row: DBSprite = {
            id,
            updated: Date.now(),
            json: await jsonRes.json() as Record<string, unknown>,
            image: image ?? await pngRes!.arrayBuffer()
        };

        await db.sprite.put(row);

        return row;
    }
}

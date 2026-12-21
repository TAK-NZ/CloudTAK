import { zxyToTileId } from 'pmtiles';

export type FakeTile = { z: number; x: number; y: number; data: Uint8Array };

function varint(value: number): Array<number> {
    const out: Array<number> = [];
    let rest = value;
    while (rest >= 0x80) {
        out.push((rest % 0x80) | 0x80);
        rest = Math.floor(rest / 0x80);
    }
    out.push(rest);
    return out;
}

/**
 * A small valid PMTiles archive: the 127 byte header, one uncompressed root directory, empty metadata, then the tiles.
 * Enough for PMTiles.getZxy to find a tile through a byte source.
 */
export function makePMTilesWithTiles(tiles: Array<FakeTile>, opts: { tileType?: number; minzoom?: number; maxzoom?: number } = {}): Uint8Array {
    const entries = tiles
        .map((tile) => ({ id: zxyToTileId(tile.z, tile.x, tile.y), data: tile.data }))
        .sort((a, b) => a.id - b.id);
    let offset = 0;
    const placed = entries.map((entry) => {
        const at = offset;
        offset += entry.data.length;
        return { ...entry, at };
    });
    const dir: Array<number> = [...varint(placed.length)];
    let last = 0;
    for (const entry of placed) {
        dir.push(...varint(entry.id - last));
        last = entry.id;
    }
    for (let i = 0; i < placed.length; i++) dir.push(1);
    for (const entry of placed) dir.push(...varint(entry.data.length));
    for (const entry of placed) dir.push(...varint(entry.at + 1));
    const metadata = new TextEncoder().encode('{}');
    const rootOffset = 127;
    const metadataOffset = rootOffset + dir.length;
    const dataOffset = metadataOffset + metadata.length;
    const out = new Uint8Array(dataOffset + offset);
    const view = new DataView(out.buffer);
    out.set(new TextEncoder().encode('PMTiles'), 0);
    out[7] = 3;
    view.setBigUint64(8, BigInt(rootOffset), true);
    view.setBigUint64(16, BigInt(dir.length), true);
    view.setBigUint64(24, BigInt(metadataOffset), true);
    view.setBigUint64(32, BigInt(metadata.length), true);
    view.setBigUint64(40, 0n, true);
    view.setBigUint64(48, 0n, true);
    view.setBigUint64(56, BigInt(dataOffset), true);
    view.setBigUint64(64, BigInt(offset), true);
    view.setBigUint64(72, BigInt(placed.length), true);
    view.setBigUint64(80, BigInt(placed.length), true);
    view.setBigUint64(88, BigInt(placed.length), true);
    out[96] = 1;
    out[97] = 1;
    out[98] = 1;
    out[99] = opts.tileType ?? 1;
    out[100] = opts.minzoom ?? 0;
    out[101] = opts.maxzoom ?? 15;
    out.set(dir, rootOffset);
    out.set(metadata, metadataOffset);
    for (const entry of placed) out.set(entry.data, dataOffset + entry.at);
    return out;
}

export function toBase64(bytes: Uint8Array): string {
    let binary = '';
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary);
}

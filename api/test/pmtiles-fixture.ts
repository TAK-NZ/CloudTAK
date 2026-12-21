import zlib from 'node:zlib';

export type FakePackOptions = {
    tileType?: number;
    minzoom?: number;
    maxzoom?: number;
    /** [west, south, east, north] */
    bounds?: [number, number, number, number];
    layers?: Array<string>;
    /** 1 none, 2 gzip */
    internalCompression?: number;
};

/**
 * The first bytes of a PMTiles file: the 127 byte header followed by the metadata JSON.
 * The server only reads these, so there is no directory or tile data
 */
export function makePMTiles(opts: FakePackOptions = {}): Buffer {
    const internalCompression = opts.internalCompression ?? 2;
    const metadata = Buffer.from(JSON.stringify({
        name: 'fake pack',
        vector_layers: (opts.layers ?? ['water', 'road']).map((id) => ({ id })),
    }));
    const body = internalCompression === 2 ? zlib.gzipSync(metadata) : metadata;
    const header = Buffer.alloc(127);
    header.write('PMTiles', 0, 'latin1');
    header.writeUInt8(3, 7);
    header.writeBigUInt64LE(127n, 8);
    header.writeBigUInt64LE(0n, 16);
    header.writeBigUInt64LE(127n, 24);
    header.writeBigUInt64LE(BigInt(body.length), 32);
    header.writeUInt8(internalCompression, 97);
    header.writeUInt8(2, 98);
    header.writeUInt8(opts.tileType ?? 1, 99);
    header.writeUInt8(opts.minzoom ?? 0, 100);
    header.writeUInt8(opts.maxzoom ?? 15, 101);
    const [west, south, east, north] = opts.bounds ?? [172.5, -41.8, 178.9, -34.2];
    header.writeInt32LE(Math.round(west * 1e7), 102);
    header.writeInt32LE(Math.round(south * 1e7), 106);
    header.writeInt32LE(Math.round(east * 1e7), 110);
    header.writeInt32LE(Math.round(north * 1e7), 114);
    return Buffer.concat([header, body]);
}

export type FakeObject = {
    body: Buffer;
    /** Total size to report, when larger than the stored bytes */
    size?: number;
    metadata?: Record<string, string>;
    lastModified?: Date;
};

/** A stand-in for S3Client.send over a few objects, understanding HeadObject and ranged GetObject */
export function fakeS3(objects: Map<string, FakeObject>) {
    return async (command: { constructor: { name: string }; input: { Key?: string; Range?: string } }): Promise<unknown> => {
        const name = command.constructor.name;
        const object = objects.get(command.input.Key ?? '');
        if (!object) {
            const err = new Error('NotFound') as Error & { $metadata: { httpStatusCode: number } };
            err.name = 'NotFound';
            err.$metadata = { httpStatusCode: 404 };
            throw err;
        }
        if (name === 'HeadObjectCommand') {
            return {
                ContentLength: object.size ?? object.body.length,
                LastModified: object.lastModified ?? new Date('2026-12-01T18:59:34.000Z'),
                Metadata: object.metadata ?? {},
            };
        }
        if (name === 'GetObjectCommand') {
            const match = /^bytes=(\d+)-(\d+)$/.exec(command.input.Range ?? '');
            const slice = match ? object.body.subarray(Number(match[1]), Number(match[2]) + 1) : object.body;
            return { Body: { transformToByteArray: async () => new Uint8Array(slice) } };
        }
        throw new Error(`Unexpected S3 command ${name}`);
    };
}

import { afterEach, describe, expect, it, vi } from 'vitest';
import { photoLocation } from './photo-location.ts';

vi.mock('../std.ts', () => ({
    stdurl: (url: string | URL) => new URL(url, 'https://tak.example.com'),
    bearer: (token: string) => ({ Authorization: `Bearer ${token}` }),
    getRuntimeToken: async () => 'session-token',
}));

/** The start of a JPEG whose EXIF says it was taken at 36° 30' S, 174° 45' E */
function jpegWithGPS(): ArrayBuffer {
    const tiff = new DataView(new ArrayBuffer(128));
    const entry = (at: number, tag: number, type: number, count: number, value: number | string) => {
        tiff.setUint16(at, tag, true);
        tiff.setUint16(at + 2, type, true);
        tiff.setUint32(at + 4, count, true);
        if (typeof value === 'string') tiff.setUint8(at + 8, value.charCodeAt(0));
        else tiff.setUint32(at + 8, value, true);
    };
    const degrees = (at: number, parts: number[]) => parts.forEach((part, i) => {
        tiff.setUint32(at + i * 8, part, true);
        tiff.setUint32(at + i * 8 + 4, 1, true);
    });

    // Little endian TIFF header, then IFD0 with only the pointer to the GPS IFD
    tiff.setUint16(0, 0x4949);
    tiff.setUint16(2, 42, true);
    tiff.setUint32(4, 8, true);
    tiff.setUint16(8, 1, true);
    entry(10, 0x8825, 4, 1, 26);

    tiff.setUint16(26, 4, true);
    entry(28, 1, 2, 2, 'S');
    entry(40, 2, 5, 3, 80);
    entry(52, 3, 2, 2, 'E');
    entry(64, 4, 5, 3, 104);
    degrees(80, [36, 30, 0]);
    degrees(104, [174, 45, 0]);

    const head = [0xff, 0xd8, 0xff, 0xe1, 0x00, 2 + 6 + 128, 0x45, 0x78, 0x69, 0x66, 0x00, 0x00];
    return new Uint8Array([...head, ...new Uint8Array(tiff.buffer), 0xff, 0xd9]).buffer;
}

afterEach(() => vi.unstubAllGlobals());

describe('photoLocation', () => {
    it('requests the photo with the token in a header and reads where it was taken', async () => {
        const request = vi.fn<(url: URL, init?: RequestInit) => Promise<unknown>>(async () => ({
            ok: true,
            blob: async () => ({ arrayBuffer: async () => jpegWithGPS() }),
        }));
        vi.stubGlobal('fetch', request);

        const location = await photoLocation('hash-1', 'https://tak.example.com/api/marti/api/files/hash-1');

        expect(location).toEqual({ lat: -36.5, lng: 174.75 });
        const [url, init] = request.mock.calls[0];
        expect(url.search).toBe('');
        expect(init?.headers).toEqual({ Authorization: 'Bearer session-token' });
    });

    it('tries a photo again after a refused request', async () => {
        const request = vi.fn(async () => ({ ok: false, status: 401 }));
        vi.stubGlobal('fetch', request);

        expect(await photoLocation('hash-2', 'https://tak.example.com/api/marti/api/files/hash-2')).toBeNull();
        expect(await photoLocation('hash-2', 'https://tak.example.com/api/marti/api/files/hash-2')).toBeNull();

        expect(request).toHaveBeenCalledTimes(2);
    });
});

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { COORD_MODES, formatCoordPair, parseCoordPair, setCoordinateSystems, validateCoordPair, wrapLongitude } from './coordinateFormat.ts';

describe('coordinateFormat', () => {
    const lat = 39.739236;
    const lng = -104.990251;

    it('supports all configured coordinate modes', () => {
        expect(COORD_MODES.map((mode) => mode.value)).toEqual(['dd', 'dm', 'dms', 'mgrs', 'utm']);
    });

    it.each(COORD_MODES.map((mode) => mode.value))('round-trips %s coordinates', (mode) => {
        const formatted = formatCoordPair(lat, lng, mode);
        const parsed = parseCoordPair(formatted, mode);

        expect(parsed[0]).toBeCloseTo(lat, mode === 'mgrs' ? 3 : 4);
        expect(parsed[1]).toBeCloseTo(lng, mode === 'mgrs' ? 3 : 4);
        expect(validateCoordPair(formatted, mode)).toBe('');
    });

    it('parses signed decimal coordinate pairs', () => {
        expect(parseCoordPair('39.135606, -110.0', 'dd')).toEqual([39.135606, -110]);
        expect(validateCoordPair('39.135606, -110.0', 'dd')).toBe('');
    });

    it.each([
        ['13T DE 78 27', 40.0005, -105.25],
        ['13T DE', 40.0005, -105.25],
        ['55H BR 48132 69183', -39.99, 144.05],
        ['47E PJ', -63.9967, 101.9691],
    ])('parses %s in a grid square that crosses the edge of a latitude band', (text, expectedLat, expectedLng) => {
        expect(text.startsWith(formatCoordPair(expectedLat, expectedLng, 'mgrs').slice(0, 6))).toBe(true);

        const parsed = parseCoordPair(text, 'mgrs');
        expect(Math.abs(parsed[0] - expectedLat)).toBeLessThan(1);
        expect(Math.abs(parsed[1] - expectedLng)).toBeLessThan(2);
    });

    function metres(a: [number, number], b: [number, number]): number {
        const rad = (deg: number): number => deg * Math.PI / 180;
        const dLat = rad(b[0] - a[0]);
        const dLng = rad(b[1] - a[1]);
        const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(dLng / 2) ** 2;
        return 6371000 * 2 * Math.asin(Math.sqrt(h));
    }

    function mgrsRoundTripFailures(points: Array<[number, number]>): string[] {
        const failures: string[] = [];

        for (const point of points) {
            const [zone, square, easting, northing] = formatCoordPair(point[0], point[1], 'mgrs').split(' ');

            for (const precision of [0, 1, 2, 3, 4, 5]) {
                const text = `${zone} ${square} ${easting.slice(0, precision)} ${northing.slice(0, precision)}`.trim();
                const cell = 100000 / 10 ** precision;
                const distance = metres(parseCoordPair(text, 'mgrs'), point);

                if (!(distance <= cell * 1.5 + 5)) {
                    failures.push(`${text} from ${point[0]}, ${point[1]} is ${Math.round(distance)} m away`);
                }
            }
        }

        return failures;
    }

    it('round-trips MGRS at every precision across the globe', () => {
        const points: Array<[number, number]> = [];

        for (let y = -79.63; y < 84; y += 1) {
            for (let x = -179.71; x < 180; x += 1) {
                points.push([y, x]);
            }
        }

        expect(mgrsRoundTripFailures(points)).toEqual([]);
    });

    it('round-trips MGRS on both sides of every latitude band edge in every zone', () => {
        const points: Array<[number, number]> = [];

        for (let zone = 1; zone <= 60; zone++) {
            const central = (zone - 1) * 6 - 177;

            for (let edge = -80; edge <= 72; edge += 8) {
                for (const y of [edge + 0.001, edge + 0.2, edge - 0.001, edge - 0.2]) {
                    if (y < -80) continue;

                    for (const x of [central - 2.999, central - 1.5, central, central + 1.5, central + 2.999]) {
                        points.push([y, x]);
                    }
                }
            }
        }

        expect(mgrsRoundTripFailures(points)).toEqual([]);
    });

    it.each([
        ['32V', 60.39, 5.32],
        ['32V', 58.97, 3.01],
        ['31V', 60.5, 2.5],
        ['31X', 78.5, 8.99],
        ['33X', 78.22, 15.65],
        ['33X', 72.01, 9.01],
        ['35X', 79.9, 21.01],
        ['37X', 80.1, 33.01],
        ['37X', 83.99, 41.99],
    ])('round-trips MGRS in the widened zone %s', (zone, expectedLat, expectedLng) => {
        expect(formatCoordPair(expectedLat, expectedLng, 'mgrs').startsWith(zone)).toBe(true);
        expect(mgrsRoundTripFailures([[expectedLat, expectedLng]])).toEqual([]);
    });

    it.each([
        ['London', 51.5074, -0.1276],
        ['south of the equator', -0.25, 36.8],
        ['south-west of the origin', -0.5, -0.5],
        ['Sydney', -33.87, 151.21],
        ['Buenos Aires', -34.6, -58.38],
    ])('keeps the sign of DM and DMS coordinates at %s', (_name, expectedLat, expectedLng) => {
        for (const mode of ['dm', 'dms'] as const) {
            const parsed = parseCoordPair(formatCoordPair(expectedLat, expectedLng, mode), mode);
            expect(parsed[0]).toBeCloseTo(expectedLat, 4);
            expect(parsed[1]).toBeCloseTo(expectedLng, 4);
        }
    });

    it.each([
        ['39.7N 104.9W'],
        ['N 39.7 W 104.9'],
        ['N39.7 W104.9'],
        ['39.7 N, 104.9 W'],
        ['39.7°N 104.9°W'],
        ['39.70N 104.90W'],
        ['104.9W 39.7N'],
        ['39.7; -104.9'],
        ['39° 42\' N, 104° 54\' W'],
        ['39° 42\' 0" N 104° 54\' 0" W'],
        ['39 42 0 -104 54 0'],
        ['39°42′0″N 104°54′0″W'],
    ])('reads %s as 39.7, -104.9', (text) => {
        const parsed = parseCoordPair(text, 'dd');
        expect(parsed[0]).toBeCloseTo(39.7, 9);
        expect(parsed[1]).toBeCloseTo(-104.9, 9);
    });

    it.each([
        ['39° 60\', -104° 54\''],
        ['39° 42\' 60", -104° 54\' 0"'],
        ['39.5° 42\', -104° 54\''],
    ])('rejects %s', (text) => {
        expect(validateCoordPair(text, 'dms')).not.toBe('');
    });

    it('shows a typed coordinate unchanged in every mode', () => {
        const typed: Array<[string, 'dd' | 'dm' | 'dms' | 'mgrs' | 'utm']> = [
            ['13S EC 12345 67890', 'mgrs'],
            ['55H BR 48132 69183', 'mgrs'],
            ['13S 512345 4267890', 'utm'],
            ['56H 334786 6252070', 'utm'],
            ['39° 44\' 21", -104° 59\' 24"', 'dms'],
            ['-33° 52\' 12.34", 151° 12\' 36.56"', 'dms'],
            ['39° 44.5\', -104° 59.25\'', 'dm'],
            ['-0° 7.656\', -0° 30\'', 'dm'],
            ['39.739236, -104.990251', 'dd'],
        ];

        for (const [text, mode] of typed) {
            const parsed = parseCoordPair(text, mode);
            expect(formatCoordPair(parsed[0], parsed[1], mode)).toBe(text);
        }
    });

    it('formats the same text again after a round trip across the globe', () => {
        const failures: string[] = [];

        for (let y = -79.63; y < 84; y += 3) {
            for (let x = -179.71; x < 180; x += 3) {
                for (const mode of ['dd', 'dm', 'dms', 'utm', 'mgrs'] as const) {
                    const text = formatCoordPair(y, x, mode);
                    const parsed = parseCoordPair(text, mode);
                    const again = formatCoordPair(parsed[0], parsed[1], mode);

                    if (again !== text || metres(parsed, [y, x]) > 2) {
                        failures.push(`${mode} "${text}" from ${y}, ${x} became "${again}"`);
                    }
                }
            }
        }

        expect(failures).toEqual([]);
    });

    it('formats whole minutes and seconds without a negative or 60 second remainder', () => {
        const failures: string[] = [];

        for (let degrees = -89; degrees <= 89; degrees++) {
            for (let minutes = 0; minutes < 60; minutes++) {
                const dd = degrees + Math.sign(degrees || 1) * minutes / 60;
                const sign = degrees < 0 ? '-' : '';

                const dm = formatCoordPair(dd, dd, 'dm');
                const dms = formatCoordPair(dd, dd, 'dms');

                if (dm !== `${sign}${Math.abs(degrees)}° ${minutes}', ${sign}${Math.abs(degrees)}° ${minutes}'`) failures.push(dm);
                if (dms !== `${sign}${Math.abs(degrees)}° ${minutes}' 0", ${sign}${Math.abs(degrees)}° ${minutes}' 0"`) failures.push(dms);
            }
        }

        expect(failures).toEqual([]);
    });

    it('formats decimal degrees without an exponent or a truncation error', () => {
        expect(formatCoordPair(0.0000001, -0.0000005, 'dd')).toBe('0.0000001, -0.0000005');
        expect(validateCoordPair(formatCoordPair(0.0000001, -0.0000005, 'dd'), 'dd')).toBe('');

        expect(formatCoordPair(8.7, 4.35, 'dd', 2)).toBe('8.7, 4.35');
        expect(formatCoordPair(-64.834246, 129.046069, 'dd', 6)).toBe('-64.834246, 129.046069');
        expect(formatCoordPair(-39.123456789, -104.987654321, 'dd', 6)).toBe('-39.123456, -104.987654');
    });

    it('formats a position on the antimeridian in zone 1', () => {
        expect(formatCoordPair(10, 180, 'utm')).toBe(formatCoordPair(10, -180, 'utm'));
        expect(formatCoordPair(10, 180, 'mgrs')).toBe(formatCoordPair(10, -180, 'mgrs'));
        expect(formatCoordPair(10, 180, 'utm').startsWith('1P ')).toBe(true);
    });

    it('reports a position beyond the UTM latitudes', () => {
        expect(formatCoordPair(85, 10, 'utm')).toBe('Too far North');
        expect(formatCoordPair(-81, 10, 'utm')).toBe('Too far South');
    });

    it.each([
        ['13S 5000000 4400000', 'utm'],
        ['13S 50000 4400000', 'utm'],
        ['13S 500000 44000000', 'utm'],
        ['13X DE 12345 67890', 'mgrs'],
        ['13C DE 12345 67890', 'mgrs'],
        ['13S AA', 'mgrs'],
        ['13S HA 12345 67890', 'mgrs'],
        ['32X MH 12345 67890', 'mgrs'],
        ['34X MH', 'mgrs'],
        ['36X MH', 'mgrs'],
    ] as const)('rejects %s, which is not on the %s grid', (text, mode) => {
        expect(validateCoordPair(text, mode)).not.toBe('');
    });
});

describe('coordinateFormat - NZTM', () => {
    const nztm = {
        name: 'NZTM',
        title: 'New Zealand Transverse Mercator',
        epsg: 2193,
        proj4: '+proj=tmerc +lat_0=0 +lon_0=173 +k=0.9996 +x_0=1600000 +y_0=10000000 +ellps=GRS80 +units=m +no_defs',
        bounds: { minLongitude: 160.6, minLatitude: -55.95, maxLongitude: -171.2, maxLatitude: -25.88 },
    };
    // Wellington
    const lat = -41.2865;
    const lng = 174.7762;

    beforeAll(() => setCoordinateSystems([nztm]));
    afterAll(() => setCoordinateSystems([]));

    it('lists the system after the built-in modes', () => {
        expect(COORD_MODES.map((mode) => mode.value)).toEqual(['dd', 'dm', 'dms', 'mgrs', 'utm', 'NZTM']);
        expect(COORD_MODES.at(-1)).toEqual({ value: 'NZTM', label: 'NZTM', title: 'New Zealand Transverse Mercator (NZTM)' });
    });

    it('puts the central meridian at the false easting', () => {
        // On the central meridian (173E) easting is the false easting and
        // northing is the false northing plus the scaled meridian arc. The arc is
        // computed here with the GRS80 series, independent of proj4.
        const e2 = 0.00669438002290;
        const a = 6378137;
        const phi = -41 * Math.PI / 180;
        const arc = a * (
            (1 - e2 / 4 - 3 * e2 ** 2 / 64 - 5 * e2 ** 3 / 256) * phi
            - (3 * e2 / 8 + 3 * e2 ** 2 / 32 + 45 * e2 ** 3 / 1024) * Math.sin(2 * phi)
            + (15 * e2 ** 2 / 256 + 45 * e2 ** 3 / 1024) * Math.sin(4 * phi)
            - (35 * e2 ** 3 / 3072) * Math.sin(6 * phi)
        );

        expect(formatCoordPair(-41, 173, 'NZTM')).toBe(`E 1600000  N ${Math.round(10000000 + 0.9996 * arc)}`);
    });

    it('formats easting and northing in whole metres', () => {
        expect(formatCoordPair(lat, lng, 'NZTM')).toMatch(/^E 17\d{5} {2}N 54\d{5}$/);
    });

    it('round-trips within a metre', () => {
        const [parsedLat, parsedLng] = parseCoordPair(formatCoordPair(lat, lng, 'NZTM'), 'NZTM');
        expect(parsedLat).toBeCloseTo(lat, 4);
        expect(parsedLng).toBeCloseTo(lng, 4);
        expect(validateCoordPair(formatCoordPair(lat, lng, 'NZTM'), 'NZTM')).toBe('');
    });

    it.each([
        'E 1748500 N 5427000',
        'e 1748500 n 5427000',
        '1748500E 5427000N',
        '1748500 E, 5427000 N',
        '1748500 5427000',
        '1748500, 5427000',
        'N 5427000 E 1748500',
        '5427000N 1748500E',
    ])('parses "%s"', (text) => {
        const [parsedLat, parsedLng] = parseCoordPair(text, 'NZTM');
        expect(parsedLat).toBeCloseTo(parseCoordPair('E 1748500 N 5427000', 'NZTM')[0], 8);
        expect(parsedLng).toBeCloseTo(parseCoordPair('E 1748500 N 5427000', 'NZTM')[1], 8);
        expect(parsedLat).toBeLessThan(-40);
        expect(parsedLng).toBeGreaterThan(170);
    });

    it.each([
        '',
        'E 1748500',
        'E 1748500 E 5427000',
        '1 2 3',
        'hello',
    ])('rejects "%s"', (text) => {
        expect(validateCoordPair(text, 'NZTM')).not.toBe('');
    });

    it('explains the expected format', () => {
        expect(validateCoordPair('hello', 'NZTM')).toMatch(/^Expected NZTM coordinates like "E \d+ {2}N \d+"$/);
    });

    it('rejects an easting and northing outside the area of use', () => {
        expect(validateCoordPair('E 100 N 100', 'NZTM')).toBe('Coordinates are outside the area covered by NZTM');
    });

    it('covers the Chatham Islands across the antimeridian', () => {
        const formatted = formatCoordPair(-43.9, -176.5, 'NZTM');
        expect(formatted).toMatch(/^E \d+ {2}N \d+$/);
        expect(parseCoordPair(formatted, 'NZTM')[1]).toBeCloseTo(-176.5, 4);
    });

    it('shows -- outside the area of use', () => {
        // Denver
        expect(formatCoordPair(39.739236, -104.990251, 'NZTM')).toBe('--');
        expect(validateCoordPair('--', 'NZTM')).not.toBe('');
    });

    it('formats as degrees when the server stops offering the system', () => {
        setCoordinateSystems([]);
        expect(formatCoordPair(lat, lng, 'NZTM')).toBe(`${lat}, ${lng}`);
        setCoordinateSystems([nztm]);
    });

    it('ignores a system whose definition cannot be loaded', () => {
        setCoordinateSystems([{ ...nztm, name: 'Broken', proj4: '+proj=nonsense' }]);
        expect(COORD_MODES.map((mode) => mode.value)).toEqual(['dd', 'dm', 'dms', 'mgrs', 'utm']);
        setCoordinateSystems([nztm]);
    });
});

describe('wrapLongitude', () => {
    it('leaves in-range longitudes exactly untouched', () => {
        // Exact equality, not toBeCloseTo: the modulo arithmetic used for
        // out-of-range values perturbs these by floating point error, and the
        // result is displayed in the UI and written back into the URL.
        expect(wrapLongitude(174.7633)).toBe(174.7633);
        expect(wrapLongitude(-176.5597)).toBe(-176.5597);
        expect(wrapLongitude(0)).toBe(0);
        expect(wrapLongitude(180)).toBe(180);
        expect(wrapLongitude(-180)).toBe(-180);
    });

    it('normalises longitudes from east of the antimeridian', () => {
        // The value from the reported Query panel crash: MapLibre reported a
        // click near the Chathams as longitude 204 after panning east.
        expect(wrapLongitude(204.08162859110183)).toBeCloseTo(-155.91837140889817, 10);

        // Chatham Islands reached by panning east rather than west.
        expect(wrapLongitude(-176.5597 + 360)).toBeCloseTo(-176.5597, 10);

        // Auckland, two world copies east.
        expect(wrapLongitude(174.7633 + 720)).toBeCloseTo(174.7633, 10);
    });

    it('normalises longitudes from west of the antimeridian', () => {
        expect(wrapLongitude(-190)).toBe(170);
        expect(wrapLongitude(-360)).toBe(0);
    });

    it('passes non-finite values through for the caller to reject', () => {
        expect(wrapLongitude(NaN)).toBeNaN();
        expect(wrapLongitude(Infinity)).toBe(Infinity);
    });
});

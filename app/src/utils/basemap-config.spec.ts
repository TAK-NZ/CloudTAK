import { describe, it, expect } from 'vitest';
import {
    activeTerrainId,
    canEditSprite,
    isTileJSONUrl,
    readSpriteFields,
    spriteFieldsError,
    spriteFromTileJSON,
    terrainBasemapOfTileJSONId,
    terrainIdForBasemap,
    terrainTileJSONId,
    withTerrain,
    writeSpriteFields,
} from './basemap-config.ts';

const SPRITE = 'https://maps.example.com/sprites/sprites';

describe('spriteFromTileJSON', () => {
    it('returns the sprite when both fields are present', () => {
        expect(spriteFromTileJSON({ sprite: SPRITE, spriteId: 'aws-standard-light' }))
            .toEqual({ id: 'aws-standard-light', url: SPRITE });
    });

    it('ignores TileJSON without a usable sprite', () => {
        expect(spriteFromTileJSON(null)).toBeNull();
        expect(spriteFromTileJSON({})).toBeNull();
        expect(spriteFromTileJSON({ sprite: SPRITE })).toBeNull();
        expect(spriteFromTileJSON({ spriteId: 'x' })).toBeNull();
        expect(spriteFromTileJSON({ sprite: SPRITE, spriteId: 'Bad Id' })).toBeNull();
        expect(spriteFromTileJSON({ sprite: 5, spriteId: 'ok' })).toBeNull();
    });
});

describe('sprite fields in the tilejson value', () => {
    it('reads them back out', () => {
        const value = JSON.stringify({ sprite: SPRITE, spriteId: 'a-b' });
        expect(readSpriteFields(value)).toEqual({ sprite: SPRITE, spriteId: 'a-b' });
        expect(readSpriteFields('')).toEqual({ sprite: '', spriteId: '' });
        expect(readSpriteFields(null)).toEqual({ sprite: '', spriteId: '' });
        expect(readSpriteFields('https://example.com/tilejson')).toEqual({ sprite: '', spriteId: '' });
    });

    it('writes them into an empty value', () => {
        expect(JSON.parse(writeSpriteFields('', SPRITE, 'a-b'))).toEqual({ sprite: SPRITE, spriteId: 'a-b' });
    });

    it('keeps other fields and trims input', () => {
        const next = writeSpriteFields(JSON.stringify({ glyphs: 'g', sprite: 'old', spriteId: 'old' }), ` ${SPRITE} `, ' a-b ');
        expect(JSON.parse(next)).toEqual({ glyphs: 'g', sprite: SPRITE, spriteId: 'a-b' });
    });

    it('clears them, leaving an empty string when nothing else remains', () => {
        expect(writeSpriteFields(JSON.stringify({ sprite: SPRITE, spriteId: 'a-b' }), '', '')).toBe('');
        expect(JSON.parse(writeSpriteFields(JSON.stringify({ sprite: SPRITE, spriteId: 'a-b', glyphs: 'g' }), '', ''))).toEqual({ glyphs: 'g' });
    });

    it('knows when the value cannot hold a sprite', () => {
        expect(isTileJSONUrl('https://example.com/tilejson')).toBe(true);
        expect(isTileJSONUrl('{}')).toBe(false);
        expect(canEditSprite('')).toBe(true);
        expect(canEditSprite('{"glyphs":"g"}')).toBe(true);
        expect(canEditSprite('https://example.com/tilejson')).toBe(false);
        expect(canEditSprite('not json')).toBe(false);
    });
});

describe('spriteFieldsError', () => {
    it('accepts empty and valid fields', () => {
        expect(spriteFieldsError('', '')).toBeNull();
        expect(spriteFieldsError(SPRITE, 'aws-standard-light')).toBeNull();
    });

    it('requires both fields together', () => {
        expect(spriteFieldsError(SPRITE, '')).toMatch(/Sprite ID is required/);
        expect(spriteFieldsError('', 'a')).toMatch(/Sprite URL is required/);
    });

    it('rejects bad values', () => {
        expect(spriteFieldsError(SPRITE, 'Bad Id')).toMatch(/lowercase/);
        expect(spriteFieldsError(SPRITE, 'default')).toMatch(/reserved/);
        expect(spriteFieldsError('nope', 'a')).toMatch(/valid URL/);
        expect(spriteFieldsError('http://maps.example.com/s', 'a')).toMatch(/https/);
        expect(spriteFieldsError(`${SPRITE}?key=1`, 'a')).toMatch(/query/);
    });
});

describe('terrain TileJSON entries', () => {
    it('gives each terrain basemap an entry id of its own, and finds the basemap again', () => {
        expect(terrainBasemapOfTileJSONId(terrainTileJSONId(37))).toBe(37);
        expect(terrainBasemapOfTileJSONId(terrainTileJSONId(1))).toBe(1);
    });
    it('does not take a profile overlay or an internal overlay for a terrain basemap', () => {
        for (const id of [1, 56, 0, -1, -2, -999_999, -1_000_000]) expect(terrainBasemapOfTileJSONId(id)).toBeUndefined();
    });
});
describe('terrain by basemap', () => {
    const terrain = { '3': 7, '4': 8 };

    it('looks up the terrain of a basemap', () => {
        expect(terrainIdForBasemap(terrain, '3')).toBe(7);
        expect(terrainIdForBasemap(terrain, 4)).toBe(8);
        expect(terrainIdForBasemap(terrain, 9)).toBeNull();
        expect(terrainIdForBasemap(null, 3)).toBeNull();
        expect(terrainIdForBasemap(terrain, null)).toBeNull();
        expect(terrainIdForBasemap({ '3': 0 }, 3)).toBeNull();
    });

    it('picks the first visible basemap that has a terrain', () => {
        expect(activeTerrainId(terrain, ['1', '4', '3'])).toBe(8);
        expect(activeTerrainId(terrain, ['1', '2'])).toBeNull();
        expect(activeTerrainId(terrain, [])).toBeNull();
        expect(activeTerrainId(terrain, [null, undefined, 3])).toBe(7);
    });

    it('sets and removes assignments without changing the original', () => {
        const added = withTerrain(terrain, 5, 9);
        expect(added).toEqual({ '3': 7, '4': 8, '5': 9 });
        expect(terrain).toEqual({ '3': 7, '4': 8 });
        expect(withTerrain(terrain, '3', null)).toEqual({ '4': 8 });
        expect(withTerrain(null, 1, 2)).toEqual({ '1': 2 });
    });
});

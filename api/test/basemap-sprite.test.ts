import test from 'node:test';
import assert from 'node:assert';
import { parseSpriteConfig, validateSpriteConfig } from '../stateless/lib/basemap-sprite.js';

const SPRITE = 'https://maps.example.com/v2/styles/Standard/Light/sprites/sprites';
const blob = (extra: Record<string, unknown> = {}) => JSON.stringify({ sprite: SPRITE, spriteId: 'aws-standard-light', ...extra });
const trusted = new Set(['maps.example.com']);

function rejects(tilejson: string, message: RegExp, opts: Partial<Parameters<typeof validateSpriteConfig>[1]> = {}) {
    assert.throws(
        () => validateSpriteConfig(tilejson, { admin: true, trustedHostnames: trusted, ...opts }),
        (err: Error) => {
            assert.match(err.message, message);
            return true;
        },
    );
}

test('parseSpriteConfig - reads the sprite fields of a JSON blob', () => {
    assert.deepEqual(parseSpriteConfig(blob()), { sprite: SPRITE, spriteId: 'aws-standard-light' });
});

test('parseSpriteConfig - ignores URLs, empty values and invalid JSON', () => {
    assert.deepEqual(parseSpriteConfig('https://example.com/tilejson.json'), {});
    assert.deepEqual(parseSpriteConfig(null), {});
    assert.deepEqual(parseSpriteConfig(''), {});
    assert.deepEqual(parseSpriteConfig('{not json'), {});
    assert.deepEqual(parseSpriteConfig('[1,2]'), {});
});

test('validateSpriteConfig - accepts a valid sprite from an admin', () => {
    assert.doesNotThrow(() => validateSpriteConfig(blob(), { admin: true, trustedHostnames: trusted }));
});

test('validateSpriteConfig - leaves values without sprite fields alone', () => {
    const opts = { admin: false, trustedHostnames: trusted };
    assert.doesNotThrow(() => validateSpriteConfig(undefined, opts));
    assert.doesNotThrow(() => validateSpriteConfig('https://example.com/tilejson.json', opts));
    assert.doesNotThrow(() => validateSpriteConfig('not json at all', opts));
    assert.doesNotThrow(() => validateSpriteConfig(JSON.stringify({ glyphs: 'https://example.com/{fontstack}/{range}.pbf' }), opts));
});

test('validateSpriteConfig - a non-admin cannot set or change a sprite', () => {
    rejects(blob(), /Only System Admin/, { admin: false });
    rejects(blob({ sprite: 'https://maps.example.com/other' }), /Only System Admin/, { admin: false, existing: blob() });
});

test('validateSpriteConfig - a non-admin can save a basemap whose sprite is unchanged', () => {
    assert.doesNotThrow(() => validateSpriteConfig(blob(), { admin: false, existing: blob(), trustedHostnames: trusted }));
});

test('validateSpriteConfig - requires both a sprite and a sprite ID', () => {
    rejects(JSON.stringify({ spriteId: 'aws-standard-light' }), /sprite URL is required/);
    rejects(JSON.stringify({ sprite: SPRITE }), /sprite ID/);
});

test('validateSpriteConfig - rejects bad sprite IDs', () => {
    rejects(blob({ spriteId: 'Has Spaces' }), /sprite ID/);
    rejects(blob({ spriteId: 'UPPER' }), /sprite ID/);
    rejects(blob({ spriteId: 'a:b' }), /sprite ID/);
    rejects(blob({ spriteId: 'x'.repeat(41) }), /sprite ID/);
    rejects(blob({ spriteId: 'default' }), /reserved/);
});

test('validateSpriteConfig - rejects bad sprite URLs', () => {
    rejects(blob({ sprite: 'http://maps.example.com/sprites' }), /https/);
    rejects(blob({ sprite: 'not a url' }), /not a valid URL/);
    rejects(blob({ sprite: 'https://user:pass@maps.example.com/sprites' }), /credentials/);
    rejects(blob({ sprite: `${SPRITE}?key=abc` }), /query or fragment/);
    rejects(blob({ sprite: `${SPRITE}#frag` }), /query or fragment/);
    rejects(blob({ sprite: `https://maps.example.com/${'a'.repeat(2100)}` }), /too long/);
});

test('validateSpriteConfig - the sprite host must be a trusted tile origin', () => {
    rejects(blob({ sprite: 'https://elsewhere.example.org/sprites' }), /CLOUDTAK_TILE_ORIGINS/);
    assert.doesNotThrow(() => validateSpriteConfig(blob({ sprite: 'https://elsewhere.example.org/sprites' }), { admin: true, trustedHostnames: null }));
});

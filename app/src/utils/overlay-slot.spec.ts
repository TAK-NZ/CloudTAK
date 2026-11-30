import { describe, expect, it } from 'vitest';
import { placeOf, slotAnchor, slotPlaced, slotRef } from './overlay-slot.ts';

const basemap = [
    { id: 'land', type: 'fill' },
    { id: 'water', type: 'fill', metadata: { 'cloudtak:slot': 'ocean', 'cloudtak:slot-position': 'above' } },
    { id: 'roads', type: 'line' },
];

describe('placeOf', () => {
    it('reads the slot an overlay asks for from its first tagged layer', () => {
        expect(placeOf([{ id: 'a' }, { id: 'b', metadata: { 'cloudtak:place': 'ocean' } }])).toBe('ocean');
    });
    it('is null for an ordinary overlay or a malformed style', () => {
        expect(placeOf([{ id: 'a' }, { id: 'b', metadata: {} }])).toBeNull();
        expect(placeOf([{ id: 'a', metadata: { 'cloudtak:place': 3 } }])).toBeNull();
        expect(placeOf(undefined)).toBeNull();
        expect(placeOf('nope')).toBeNull();
        expect(placeOf([null, 4])).toBeNull();
    });
});

describe('slotAnchor', () => {
    it('finds the tagged layer and its side', () => {
        expect(slotAnchor(basemap, 'ocean')).toEqual({ layerId: 'water', position: 'above' });
    });
    it('reads a below position and treats any other value as above', () => {
        expect(slotAnchor([{ id: 'x', metadata: { 'cloudtak:slot': 'ocean', 'cloudtak:slot-position': 'below' } }], 'ocean'))
            .toEqual({ layerId: 'x', position: 'below' });
        expect(slotAnchor([{ id: 'x', metadata: { 'cloudtak:slot': 'ocean', 'cloudtak:slot-position': 'sideways' } }], 'ocean'))
            .toEqual({ layerId: 'x', position: 'above' });
    });
    it('is null when the basemap has no such slot', () => {
        expect(slotAnchor(basemap, 'land')).toBeNull();
        expect(slotAnchor(undefined, 'ocean')).toBeNull();
    });
});

describe('slotRef', () => {
    const order = ['background', 'land', 'water', 'roads', 'labels'];
    it('is the layer after the anchor for an above slot', () => {
        expect(slotRef(order, { layerId: 'water', position: 'above' }, new Set())).toBe('roads');
    });
    it('skips the slotted layers that are already there', () => {
        expect(slotRef(['land', 'water', 's1', 's2', 'roads'], { layerId: 'water', position: 'above' }, new Set(['s1', 's2']))).toBe('roads');
    });
    it('is null when nothing is above the anchor', () => {
        expect(slotRef(['land', 'water'], { layerId: 'water', position: 'above' }, new Set())).toBeNull();
        expect(slotRef(['land', 'water', 's1'], { layerId: 'water', position: 'above' }, new Set(['s1']))).toBeNull();
    });
    it('is the anchor itself for a below slot', () => {
        expect(slotRef(order, { layerId: 'land', position: 'below' }, new Set())).toBe('land');
    });
    it('is undefined when the anchor is not on the map', () => {
        expect(slotRef(order, { layerId: 'gone', position: 'above' }, new Set())).toBeUndefined();
    });
});

describe('slotPlaced', () => {
    it('is true when the slotted layers sit together, in order, directly below the ref', () => {
        expect(slotPlaced(['land', 'water', 's1', 's2', 'roads'], ['s1', 's2'], 'roads')).toBe(true);
        expect(slotPlaced(['land', 'water', 's1', 's2'], ['s1', 's2'], null)).toBe(true);
    });
    it('is false when they are apart, in the wrong order, or elsewhere', () => {
        expect(slotPlaced(['s1', 'land', 's2', 'roads'], ['s1', 's2'], 'roads')).toBe(false);
        expect(slotPlaced(['land', 's2', 's1', 'roads'], ['s1', 's2'], 'roads')).toBe(false);
        expect(slotPlaced(['land', 'roads', 's1', 's2'], ['s1', 's2'], 'roads')).toBe(false);
        expect(slotPlaced(['land', 'roads'], ['s1'], 'gone')).toBe(false);
    });
    it('is true when there is nothing to place', () => {
        expect(slotPlaced(['land'], [], 'land')).toBe(true);
    });
});

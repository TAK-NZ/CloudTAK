import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import StandardItemBasemap from './StandardItemBasemap.vue';
import type { Basemap } from '../../../types.ts';

const basemap = { id: 49, name: 'LINZ Topographic Vector', type: 'vector', url: 'https://example.com/{z}/{x}/{y}', username: null, hidden: false } as unknown as Basemap;

describe('StandardItemBasemap', () => {
    it('shows an Offline badge when packs of the basemap are on this device', () => {
        expect(mount(StandardItemBasemap, { props: { basemap, offline: true } }).text()).toContain('Offline');
    });

    it('shows no badge otherwise', () => {
        expect(mount(StandardItemBasemap, { props: { basemap } }).text()).not.toContain('Offline');
        expect(mount(StandardItemBasemap, { props: { basemap, offline: false } }).text()).not.toContain('Offline');
    });
});

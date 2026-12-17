import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EventTabManager, extensionEvent } from './event-tabs.ts';
import { EventCardRowManager } from './event-card-rows.ts';

const Part = { render: () => null };
const event = { id: 'e1', name: 'Flood', active: true, metadata: {}, missions: [] };

describe('EventTabManager', () => {
    let tabs: EventTabManager;

    beforeEach(() => {
        tabs = new EventTabManager();
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    });

    it('offers a tab for every Event unless it matches', () => {
        tabs.add({ key: 'checklists', label: 'Checklists', component: Part });
        tabs.add({ key: 'active-only', label: 'Active', component: Part, match: (e) => e.active });
        expect(tabs.forEvent(event).map((t) => t.key)).toEqual(['checklists', 'active-only']);
        expect(tabs.forEvent({ ...event, active: false }).map((t) => t.key)).toEqual(['checklists']);
    });

    it('replaces a tab with the same key and removes one', () => {
        tabs.add({ key: 'checklists', label: 'One', component: Part });
        tabs.add({ key: 'checklists', label: 'Two', component: Part });
        expect(tabs.tabs.value.map((t) => t.label)).toEqual(['Two']);
        tabs.remove('checklists');
        expect(tabs.tabs.value).toEqual([]);
    });

    it('refuses the keys of the tabs of the app and keys that are not safe in a URL', () => {
        for (const key of ['details', 'timeline', 'channels', 'assignments', 'forms', 'Bad Key', '', '-x', 'a/b']) {
            tabs.add({ key, label: 'No', component: Part });
        }
        expect(tabs.tabs.value).toEqual([]);
    });

    it('leaves a tab out when its match throws, and keeps the others', () => {
        tabs.add({ key: 'broken', label: 'Broken', component: Part, match: () => { throw new Error('boom'); } });
        tabs.add({ key: 'fine', label: 'Fine', component: Part });
        expect(tabs.forEvent(event).map((t) => t.key)).toEqual(['fine']);
    });
});

describe('EventCardRowManager', () => {
    let rows: EventCardRowManager;

    beforeEach(() => {
        rows = new EventCardRowManager();
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    });

    it('offers a row for every card unless it matches, replaces a row with the same key and removes one', () => {
        rows.add({ key: 'checklists', component: Part });
        rows.add({ key: 'checklists', component: Part, match: (e) => e.active });
        expect(rows.rows.value).toHaveLength(1);
        expect(rows.forEvent(event).map((r) => r.key)).toEqual(['checklists']);
        expect(rows.forEvent({ ...event, active: false })).toEqual([]);
        rows.remove('checklists');
        expect(rows.rows.value).toEqual([]);
    });

    it('refuses a row without a key and leaves out a row whose match throws', () => {
        rows.add({ key: '', component: Part });
        rows.add({ key: 'broken', component: Part, match: () => { throw new Error('boom'); } });
        expect(rows.rows.value.map((r) => r.key)).toEqual(['broken']);
        expect(rows.forEvent(event)).toEqual([]);
    });
});

describe('extensionEvent', () => {
    it('gives a plugin the name and GUID of each Data Sync of the Event, and nothing else of them', () => {
        const mission = { name: 'NEL-USAR-1', guid: '11111111-1111-4111-8111-111111111111', extra: 'x' };
        expect(extensionEvent({ id: 'e1', name: 'Flood', active: true, metadata: { a: 1 }, missions: [mission], remarks: 'ignored' } as never)).toEqual({
            id: 'e1',
            name: 'Flood',
            active: true,
            metadata: { a: 1 },
            missions: [{ name: 'NEL-USAR-1', guid: '11111111-1111-4111-8111-111111111111' }],
        });
    });
    it('gives an empty list for an Event that has no Data Syncs or comes without the list', () => {
        expect(extensionEvent({ id: 'e1', name: 'Flood', active: true, metadata: {} }).missions).toEqual([]);
    });
});

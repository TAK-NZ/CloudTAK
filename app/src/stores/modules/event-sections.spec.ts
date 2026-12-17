import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EventSectionManager } from './event-sections.ts';
const Part = { render: () => null };
const event = { id: 'e1', name: 'Flood', active: true, metadata: {}, missions: [] };
describe('EventSectionManager', () => {
    let sections: EventSectionManager;
    beforeEach(() => {
        sections = new EventSectionManager();
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    });
    it('offers a section for every Event unless it matches, in the order they were added', () => {
        sections.add({ key: 'checklists', component: Part });
        sections.add({ key: 'active-only', component: Part, match: (e) => e.active });
        expect(sections.forEvent(event).map((s) => s.key)).toEqual(['checklists', 'active-only']);
        expect(sections.forEvent({ ...event, active: false }).map((s) => s.key)).toEqual(['checklists']);
    });
    it('replaces a section with the same key and removes one', () => {
        sections.add({ key: 'checklists', component: Part, match: () => false });
        sections.add({ key: 'checklists', component: Part });
        expect(sections.sections.value).toHaveLength(1);
        expect(sections.forEvent(event)).toHaveLength(1);
        sections.remove('checklists');
        expect(sections.sections.value).toEqual([]);
    });
    it('refuses a section with no key', () => {
        sections.add({ key: '', component: Part });
        expect(sections.sections.value).toEqual([]);
    });
    it('leaves a section out when its match throws, and keeps the others', () => {
        sections.add({ key: 'broken', component: Part, match: () => { throw new Error('boom'); } });
        sections.add({ key: 'fine', component: Part });
        expect(sections.forEvent(event).map((s) => s.key)).toEqual(['fine']);
    });
});

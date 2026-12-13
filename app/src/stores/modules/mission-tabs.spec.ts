import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MissionTabManager } from './mission-tabs.ts';

const Tab = { render: () => null };
const mission = { guid: 'g1', name: 'Op Kauri', tool: 'public' };

describe('MissionTabManager', () => {
    let tabs: MissionTabManager;

    beforeEach(() => {
        tabs = new MissionTabManager();
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    });

    it('offers a tab for every Data Sync unless it matches', () => {
        tabs.add({ key: 'checklists', label: 'Checklists', component: Tab });
        tabs.add({ key: 'only-excheck', label: 'Only', component: Tab, match: (m) => m.tool === 'ExCheck' });
        expect(tabs.forMission(mission).map((t) => t.key)).toEqual(['checklists']);
        expect(tabs.forMission({ ...mission, tool: 'ExCheck' }).map((t) => t.key)).toEqual(['checklists', 'only-excheck']);
    });

    it('replaces a tab with the same key and removes one', () => {
        tabs.add({ key: 'checklists', label: 'One', component: Tab });
        tabs.add({ key: 'checklists', label: 'Two', component: Tab });
        expect(tabs.tabs.value.map((t) => t.label)).toEqual(['Two']);
        tabs.remove('checklists');
        expect(tabs.tabs.value).toEqual([]);
    });

    it('refuses the keys of the tabs of the app and keys that are not safe in a URL', () => {
        for (const key of ['info', 'users', 'layers', 'contents', 'changes', 'logs', 'chats', 'ext', 'Bad Key', '', '-x', 'a/b']) {
            tabs.add({ key, label: 'No', component: Tab });
        }
        expect(tabs.tabs.value).toEqual([]);
    });

    it('leaves a tab out when its match throws, and keeps the others', () => {
        tabs.add({ key: 'broken', label: 'Broken', component: Tab, match: () => { throw new Error('boom'); } });
        tabs.add({ key: 'fine', label: 'Fine', component: Tab });
        expect(tabs.forMission(mission).map((t) => t.key)).toEqual(['fine']);
    });
});

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BoardColumnRuleManager } from './board-column-rules.ts';
import type { ColumnRuleContext } from './board-column-rules.ts';

const Part = { render: () => null };
const event = { id: 'e1', name: 'Flood', active: true, metadata: {}, missions: [] };
const to = { id: 'c2', name: 'Closed', metadata: { gate: { on: true } } as Record<string, unknown> };
const from = { id: 'c1', name: 'Active' };

describe('BoardColumnRuleManager', () => {
    let rules: BoardColumnRuleManager;

    beforeEach(() => {
        rules = new BoardColumnRuleManager();
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    });

    it('asks a rule only for a Column that has a setting for it, and hands it the setting', async () => {
        const check = vi.fn(async () => undefined);
        rules.add({ key: 'gate', settings: Part, check });
        await rules.check({ id: 'c3', name: 'Active', metadata: {} }, event, from);
        await rules.check({ id: 'c3', name: 'Active' }, event, from);
        await rules.check({ id: 'c3', name: 'Active', metadata: { gate: null } }, event, from);
        expect(check).not.toHaveBeenCalled();
        await rules.check(to, event, from);
        expect(check).toHaveBeenCalledWith({ event, from, to: { id: 'c2', name: 'Closed' }, setting: { on: true } });
    });

    it('hands a rule only the id and name of the Columns, not the Events in them', async () => {
        const check = vi.fn<(context: ColumnRuleContext) => Promise<undefined>>(async () => undefined);
        rules.add({ key: 'gate', settings: Part, check });
        await rules.check({ ...to, events: [event] } as typeof to, event, { ...from, events: [event] } as typeof from);
        expect(check.mock.calls[0][0]).toEqual({ event, from, to: { id: 'c2', name: 'Closed' }, setting: { on: true } });
    });

    it('allows a move when no rule refuses it, and gives the block of the first rule that does', async () => {
        const block = { title: 'Finish the checklist first', component: Part };
        rules.add({ key: 'allow', settings: Part, check: async () => undefined });
        expect(await rules.check({ ...to, metadata: { allow: 1 } }, event, from)).toBeUndefined();
        rules.add({ key: 'gate', settings: Part, check: async () => block });
        rules.add({ key: 'later', settings: Part, check: async () => ({ title: 'No', component: Part }) });
        expect(await rules.check({ ...to, metadata: { allow: 1, gate: true, later: true } }, event, from)).toBe(block);
    });

    it('allows a move when a rule throws, and still asks the rules after it', async () => {
        rules.add({ key: 'broken', settings: Part, check: async () => { throw new Error('boom'); } });
        const block = { title: 'No', component: Part };
        rules.add({ key: 'gate', settings: Part, check: async () => block });
        expect(await rules.check({ ...to, metadata: { broken: 1 } }, event, from)).toBeUndefined();
        expect(await rules.check({ ...to, metadata: { broken: 1, gate: 1 } }, event, from)).toBe(block);
    });

    it('replaces a rule with the same key, removes one and refuses a key that is not safe', () => {
        rules.add({ key: 'gate', settings: Part, check: async () => undefined });
        rules.add({ key: 'gate', settings: Part, check: async () => undefined });
        for (const key of ['', 'Bad Key', '-x', 'a/b']) rules.add({ key, settings: Part, check: async () => undefined });
        expect(rules.rules.value.map((r) => r.key)).toEqual(['gate']);
        rules.remove('gate');
        expect(rules.rules.value).toEqual([]);
    });
});

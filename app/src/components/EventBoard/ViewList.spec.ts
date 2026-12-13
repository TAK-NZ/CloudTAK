/* eslint-disable vue/one-component-per-file */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { defineComponent, h } from 'vue';

const server = vi.hoisted(() => ({
    PATCH: vi.fn(async () => ({ data: {} })),
}));

vi.mock('../../std.ts', () => ({ server }));
vi.mock('../../utils/column-forms.ts', () => ({ missingRequiredForms: vi.fn(async () => []) }));
vi.mock('../CloudTAK/util/FormWizard.vue', () => ({
    default: defineComponent({ name: 'FormWizard', setup: () => () => h('div') }),
}));
// The select only reads its model on mount: a button that picks the Column named in `data-to` is enough here
vi.mock('@tak-ps/vue-tabler', async (original) => ({
    ...(await original<Record<string, unknown>>()),
    TablerSelect: defineComponent({
        name: 'TablerSelect',
        props: { modelValue: { type: String, default: '' }, options: { type: Array, default: () => [] } },
        emits: ['update:modelValue'],
        setup: (props, { emit }) => () => h('button', { class: 'pick-closed', onClick: () => emit('update:modelValue', 'Closed') }, props.modelValue),
    }),
}));

import ViewList from './ViewList.vue';
import { boardColumnRules } from '../../stores/modules/board-column-rules.ts';
import type { BoardColumn } from './types.ts';

const Why = defineComponent({
    name: 'Why',
    props: { event: { type: Object, default: undefined }, column: { type: Object, default: undefined }, from: { type: Object, default: undefined } },
    emits: ['close'],
    setup: (props, { emit }) => () => h('div', { class: 'why' }, [
        `${(props.event as { name: string }).name} to ${(props.column as { name: string }).name} from ${(props.from as { name: string }).name}`,
        h('button', { class: 'dismiss', onClick: () => emit('close') }, 'Dismiss'),
    ]),
});

const placement = {
    id: 'p1', column: 'c1', position: 0, created: '2026-12-12T09:00:00.000Z', updated: '2026-12-12T09:00:00.000Z',
    event: { id: 'e1', name: 'Waimakariri flooding', active: true, priority: 'high', location: '', username: 'alex', connection: null, created: '2026-12-12T09:00:00.000Z', metadata: { excheck: { checklists: ['x'] } } },
};

function columns(closedMetadata: Record<string, unknown>): BoardColumn[] {
    return [
        { id: 'c1', board: 'b1', name: 'Active', description: '', color: '', type: 'custom', position: 0, metadata: {}, events: [placement] },
        { id: 'c2', board: 'b1', name: 'Closed', description: '', color: '', type: 'custom', position: 1, metadata: closedMetadata, events: [] },
    ] as unknown as BoardColumn[];
}

beforeEach(() => server.PATCH.mockClear());
afterEach(() => {
    boardColumnRules.remove('gate');
    document.body.innerHTML = '';
});

async function move(closedMetadata: Record<string, unknown>) {
    const w = mount(ViewList, { props: { columns: columns(closedMetadata) }, attachTo: document.body });
    await w.find('.pick-closed').trigger('click');
    await flushPromises();
    return w;
}

describe('moving an Event in the list of the Event Board, with a rule of a plugin', () => {
    it('is refused when the rule of the Column says so, with the dialog of the rule, and nothing is saved', async () => {
        const check = vi.fn(async () => ({ title: 'Finish the checklist first', component: Why }));
        boardColumnRules.add({ key: 'gate', settings: Why, check });
        const w = await move({ gate: { complete: true } });
        expect(check).toHaveBeenCalledWith(expect.objectContaining({
            event: expect.objectContaining({ id: 'e1', metadata: { excheck: { checklists: ['x'] } } }),
            from: { id: 'c1', name: 'Active' },
            to: { id: 'c2', name: 'Closed' },
            setting: { complete: true },
        }));
        expect(document.body.textContent).toContain('Finish the checklist first');
        expect(document.body.querySelector('.why')?.textContent).toContain('Waimakariri flooding to Closed from Active');
        expect(server.PATCH).not.toHaveBeenCalled();
        (document.body.querySelector('.dismiss') as HTMLButtonElement).click();
        await flushPromises();
        expect(document.body.querySelector('.why')).toBeNull();
        w.unmount();
    });

    it('goes ahead when the Column has no setting for the rule, or the rule allows it', async () => {
        const check = vi.fn(async () => undefined);
        boardColumnRules.add({ key: 'gate', settings: Why, check });
        let w = await move({});
        expect(check).not.toHaveBeenCalled();
        expect(server.PATCH).toHaveBeenCalledTimes(1);
        w.unmount();
        w = await move({ gate: { complete: true } });
        expect(check).toHaveBeenCalledTimes(1);
        expect(server.PATCH).toHaveBeenCalledTimes(2);
        w.unmount();
    });
});

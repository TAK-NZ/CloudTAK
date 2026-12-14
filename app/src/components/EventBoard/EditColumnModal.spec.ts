/* eslint-disable vue/one-component-per-file */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { defineComponent, h } from 'vue';

vi.mock('../../std.ts', () => ({
    server: { GET: vi.fn(async () => ({ data: { items: [] } })) },
}));
vi.mock('../../utils/capacitor.ts', () => ({ openSecondaryView: vi.fn() }));
vi.mock('../CloudTAK/util/FormSelect.vue', () => ({
    default: defineComponent({ name: 'FormSelect', setup: () => () => h('div') }),
}));

import EditColumnModal from './EditColumnModal.vue';
import { boardColumnRules } from '../../stores/modules/board-column-rules.ts';
import type { CoreEntityBoardColumn } from '../../types.ts';

/** The setting of a rule: a checkbox */
const Setting = defineComponent({
    name: 'GateSetting',
    props: { modelValue: { type: Object, default: undefined } },
    emits: ['update:modelValue'],
    setup: (props, { emit }) => () => h('label', [
        h('input', {
            type: 'checkbox',
            class: 'gate',
            checked: !!props.modelValue,
            onChange: (e: Event) => emit('update:modelValue', (e.target as HTMLInputElement).checked ? { on: true } : undefined),
        }),
        'Gate',
    ]),
});

const column = (metadata: Record<string, unknown>) => ({
    id: 'c1', board: 'b1', name: 'Closed', description: '', color: '', type: 'custom', position: 1, metadata,
    created: '2026-12-12T09:00:00.000Z', updated: '2026-12-12T09:00:00.000Z',
}) as unknown as CoreEntityBoardColumn;

beforeEach(() => boardColumnRules.add({ key: 'gate', settings: Setting, check: async () => undefined }));
afterEach(() => boardColumnRules.remove('gate'));

async function mountModal(metadata: Record<string, unknown>) {
    const w = mount(EditColumnModal, { props: { column: column(metadata) }, attachTo: document.body });
    await flushPromises();
    return w;
}

const saveButton = () => [...document.body.querySelectorAll('button')].find(b => b.textContent?.trim() === 'Save') as HTMLButtonElement;

describe('the editor of a Column, with a rule of a plugin', () => {
    afterEach(() => { document.body.innerHTML = ''; });

    it('shows the setting of the rule as the Column has it', async () => {
        const w = await mountModal({ gate: { on: true } });
        expect((document.body.querySelector('input.gate') as HTMLInputElement).checked).toBe(true);
        w.unmount();
    });

    it('does not send the metadata when no setting was changed', async () => {
        const w = await mountModal({ gate: { on: true }, other: 1 });
        saveButton().click();
        await flushPromises();
        expect(w.emitted('save')?.[0][0]).not.toHaveProperty('metadata');
        w.unmount();
    });

    it('sends the metadata of the Column with the setting changed, and the other keys kept', async () => {
        const w = await mountModal({ other: 1 });
        const box = document.body.querySelector('input.gate') as HTMLInputElement;
        box.checked = true;
        box.dispatchEvent(new Event('change'));
        saveButton().click();
        await flushPromises();
        expect(w.emitted('save')?.[0][0]).toMatchObject({ metadata: { other: 1, gate: { on: true } } });
        w.unmount();
    });

    it('takes the key off the metadata when the setting is removed', async () => {
        const w = await mountModal({ gate: { on: true }, other: 1 });
        const box = document.body.querySelector('input.gate') as HTMLInputElement;
        box.checked = false;
        box.dispatchEvent(new Event('change'));
        saveButton().click();
        await flushPromises();
        expect(w.emitted('save')?.[0][0]).toMatchObject({ metadata: { other: 1 } });
        expect((w.emitted('save')?.[0][0] as { metadata: Record<string, unknown> }).metadata).not.toHaveProperty('gate');
        w.unmount();
    });
});

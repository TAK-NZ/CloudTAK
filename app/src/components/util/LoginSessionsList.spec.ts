import { flushPromises, mount } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { h } from 'vue';

const server = vi.hoisted(() => ({
    GET: vi.fn(),
    DELETE: vi.fn(),
}));

vi.mock('../../std.ts', () => ({ server }));
vi.mock('@tak-ps/vue-tabler', () => ({
    TablerNone: { name: 'TablerNone', render: () => h('div') },
    TablerLoading: { name: 'TablerLoading', render: () => h('div') },
    TablerAlert: { name: 'TablerAlert', render: () => h('div') },
    TablerTableFooter: { name: 'TablerTableFooter', props: ['page'], emits: ['page'], render: () => h('div') },
}));

import LoginSessionsList from './LoginSessionsList.vue';

describe('LoginSessionsList', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        server.GET.mockResolvedValue({ data: { total: 0, items: [] } });
    });

    // A session opened every day should not sink below sessions that were made and forgotten
    it('lists the sessions by when they were last used, newest first', async () => {
        mount(LoginSessionsList, {
            props: { username: 'me@example.com' },
            global: { stubs: { StandardItemProfileSession: true } },
        });
        await flushPromises();

        expect(server.GET).toHaveBeenCalledWith('/api/user/{:username}/session', {
            params: {
                path: { ':username': 'me@example.com' },
                query: { limit: 10, page: 0, sort: 'last_used', order: 'desc' },
            },
        });
    });
});

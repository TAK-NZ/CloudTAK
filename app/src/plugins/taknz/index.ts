import { IconDeviceTv, IconLayoutKanban } from '@tabler/icons-vue';
import type { CorePlugin } from '../types.ts';

/**
 * TAK.NZ menu entries for pages that open in their own tab.
 *
 * Upstream surfaces the Video Wall and the Event Board from the Application
 * Switcher in MainMenuContents.vue. This fork drops that switcher, which removed
 * the only direct link to them, so each is a normal menu entry here instead.
 * That also gives them the reorder and visibility handling the switcher never had.
 * Kept in its own file so it cannot conflict with upstream's plugins on a sync.
 */
export default {
    install(api) {
        api.menu.add({
            key: 'videowall',
            order: 850,
            label: 'Video Wall',
            route: '/video',
            routeExternal: true,
            tooltip: 'Video Wall',
            description: 'Grid of video streams pushed from the map',
            icon: IconDeviceTv,
            requiresMedia: true,
        });

        // Ungated, matching upstream: it is neither media- nor admin-scoped
        api.menu.add({
            key: 'eventboard',
            order: 860,
            label: 'Event Board',
            route: '/board',
            routeExternal: true,
            tooltip: 'Event Board',
            description: 'Track and triage Core Events on a board',
            icon: IconLayoutKanban,
        });
    }
} satisfies CorePlugin;

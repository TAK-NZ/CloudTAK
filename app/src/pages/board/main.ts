import { createApp } from 'vue'
import * as VueRouter from 'vue-router'
import { createPinia } from 'pinia'
import { initServiceWorker } from '../../utils/service-worker.ts';
import { initGlobalErrorReporting, vueErrorHandler } from '../../lib/reporting/index.ts';

import App from '../../App.vue'
import { startBoardPlugins } from '../../plugin-board.ts';
import type { BoardEntries } from '../../plugin-board.ts';
initServiceWorker();
initGlobalErrorReporting();

const router = VueRouter.createRouter({
    history: VueRouter.createWebHistory(),
    routes: [
        {
            path: '/board',
            name: 'home',
            component: () => import('../../components/EventBoard.vue'),
            children: []
        }
    ]
});

const app = createApp(App);
const pinia = createPinia()
app.config.errorHandler = vueErrorHandler;
app.use(router);
app.use(pinia);
// The plugins that take part in the Event Board, which have a board entry. A page without any does not load the plugin API
const boardEntries = import.meta.glob(['../../../plugins/*/board.ts']) as BoardEntries;
void startBoardPlugins(app, router, pinia, boardEntries);
app.mount('#app');

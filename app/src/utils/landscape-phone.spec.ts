import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h } from 'vue';
import { isLandscapePhone, LANDSCAPE_PHONE_QUERY, useLandscapePhone } from './landscape-phone.ts';

function stubMatchMedia(matches: boolean) {
    const listeners = new Set<(event: { matches: boolean }) => void>();
    const query = {
        matches,
        addEventListener: (_: string, fn: (event: { matches: boolean }) => void) => listeners.add(fn),
        removeEventListener: (_: string, fn: (event: { matches: boolean }) => void) => listeners.delete(fn),
    };
    const matchMedia = vi.fn(() => query);
    vi.stubGlobal('matchMedia', matchMedia);
    return { matchMedia, listeners, rotate: (next: boolean) => listeners.forEach((fn) => fn({ matches: next })) };
}

afterEach(() => {
    vi.unstubAllGlobals();
});

describe('landscape phone', () => {
    it('asks the same media query the landscape tokens in style.scss are declared under', () => {
        const { matchMedia } = stubMatchMedia(true);
        expect(isLandscapePhone()).toBe(true);
        expect(matchMedia).toHaveBeenCalledWith(LANDSCAPE_PHONE_QUERY);
        expect(LANDSCAPE_PHONE_QUERY).toBe('(orientation: landscape) and (max-height: 500px)');
    });

    it('is false where there is no matchMedia', () => {
        vi.stubGlobal('matchMedia', undefined);
        expect(isLandscapePhone()).toBe(false);
    });

    it('follows a rotation and stops listening on unmount', async () => {
        const media = stubMatchMedia(false);
        let state: { value: boolean } | undefined;
        const Probe = defineComponent({
            setup() {
                state = useLandscapePhone();
                return () => h('div');
            }
        });
        const app = createApp(Probe);
        app.mount(document.createElement('div'));

        expect(state?.value).toBe(false);
        media.rotate(true);
        expect(state?.value).toBe(true);
        media.rotate(false);
        expect(state?.value).toBe(false);

        expect(media.listeners.size).toBe(1);
        app.unmount();
        expect(media.listeners.size).toBe(0);
    });
});

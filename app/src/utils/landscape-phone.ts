import { onBeforeUnmount, ref, type Ref } from 'vue';

/**
 * A phone held sideways: wide, but only a few hundred pixels tall. Must match the
 * media query the landscape tokens in style.scss are declared under.
 */
export const LANDSCAPE_PHONE_QUERY = '(orientation: landscape) and (max-height: 500px)';

export function isLandscapePhone(): boolean {
    return typeof window !== 'undefined'
        && typeof window.matchMedia === 'function'
        && window.matchMedia(LANDSCAPE_PHONE_QUERY).matches;
}

/** Whether the screen is a landscape phone right now, tracking rotation */
export function useLandscapePhone(): Ref<boolean> {
    const landscape = ref(isLandscapePhone());

    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return landscape;

    const query = window.matchMedia(LANDSCAPE_PHONE_QUERY);
    const update = (event: MediaQueryListEvent): void => {
        landscape.value = event.matches;
    };

    query.addEventListener('change', update);
    onBeforeUnmount(() => query.removeEventListener('change', update));

    return landscape;
}

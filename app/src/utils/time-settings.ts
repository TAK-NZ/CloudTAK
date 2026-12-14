import { ref } from 'vue';
import type { Ref } from 'vue';
import { db, liveQuery } from '../database.ts';
import { DEVICE_TIME_ZONE, formatTime } from '../time.ts';
import type { ClockSetting, TimeInput, TimeStyle } from '../time.ts';

const timeZone = ref<string>(DEVICE_TIME_ZONE);
const clock = ref<ClockSetting>('Device Default');
let started = false;

/**
 * The time zone and clock the user's profile says: the user's own choice, or the organisation's default
 * that the server puts in the profile when the user chose none. They follow the profile as it is stored on
 * the device, so a change on the Display settings page, or one made on another device, shows at once.
 */
export function useTimeSettings(): { timeZone: Ref<string>; clock: Ref<ClockSetting> } {
    if (!started) {
        started = true;
        liveQuery(() => db.profile.bulkGet(['display_time_zone', 'display_clock'])).subscribe(([zone, hours]) => {
            timeZone.value = typeof zone?.value === 'string' && zone.value ? zone.value : DEVICE_TIME_ZONE;
            clock.value = (hours?.value as ClockSetting | undefined) ?? 'Device Default';
        });
    }
    return { timeZone, clock };
}

/**
 * A moment as text in the zone and on the clock the settings say. It reads the settings when it is called, so
 * a template or a `computed` that calls it shows the new setting as soon as the user changes it
 */
export function formatWithSettings(input: TimeInput, format: TimeStyle = 'full'): string {
    const { timeZone, clock } = useTimeSettings();
    return formatTime(input, { style: format, timeZone: timeZone.value, clock: clock.value });
}

/** `formatWithSettings`, for a component that wants a time as text, for a tooltip or a sentence */
export function useFormatTime(): (input: TimeInput, format?: TimeStyle) => string {
    useTimeSettings();
    return formatWithSettings;
}

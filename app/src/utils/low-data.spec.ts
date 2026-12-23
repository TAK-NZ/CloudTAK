import { describe, it, expect } from 'vitest';
import {
    isLowData,
    lowDataReason,
    lowDataReasonText,
    parseLowDataSetting,
    positionIntervalMs,
    selfStaleMs,
    shouldDeferTransfer,
    LOW_DATA_MIN_POSITION_INTERVAL_MS,
    MIN_SELF_STALE_MS,
} from './low-data.ts';

const none = { constrained: null, ultraConstrained: null };

describe('isLowData', () => {
    it('follows the constrained signals in auto', () => {
        expect(isLowData('auto', none)).toBe(false);
        expect(isLowData('auto', { constrained: false, ultraConstrained: false })).toBe(false);
        expect(isLowData('auto', { constrained: true, ultraConstrained: false })).toBe(true);
        expect(isLowData('auto', { constrained: false, ultraConstrained: true })).toBe(true);
        expect(isLowData('auto', { constrained: null, ultraConstrained: true })).toBe(true);
    });

    it('ignores the signals when the user has chosen', () => {
        expect(isLowData('always', none)).toBe(true);
        expect(isLowData('never', { constrained: true, ultraConstrained: true })).toBe(false);
    });
});

describe('parseLowDataSetting', () => {
    it('accepts the three values and falls back to auto', () => {
        expect(parseLowDataSetting('always')).toBe('always');
        expect(parseLowDataSetting('never')).toBe('never');
        expect(parseLowDataSetting('auto')).toBe('auto');
        expect(parseLowDataSetting(null)).toBe('auto');
        expect(parseLowDataSetting('on')).toBe('auto');
    });
});

describe('positionIntervalMs', () => {
    it('uses the user choice, or 5 s, when not in low-data mode', () => {
        expect(positionIntervalMs(undefined, false)).toBe(5000);
        expect(positionIntervalMs(NaN, false)).toBe(5000);
        expect(positionIntervalMs(0, false)).toBe(5000);
        expect(positionIntervalMs(2000, false)).toBe(2000);
    });

    it('never goes below the floor in low-data mode, and never overrides a slower choice', () => {
        expect(positionIntervalMs(undefined, true)).toBe(LOW_DATA_MIN_POSITION_INTERVAL_MS);
        expect(positionIntervalMs(2000, true)).toBe(LOW_DATA_MIN_POSITION_INTERVAL_MS);
        expect(positionIntervalMs(120_000, true)).toBe(120_000);
    });
});

describe('selfStaleMs', () => {
    it('keeps the 60 s minimum and covers three intervals', () => {
        expect(selfStaleMs(5000)).toBe(MIN_SELF_STALE_MS);
        expect(selfStaleMs(20_000)).toBe(MIN_SELF_STALE_MS);
        expect(selfStaleMs(30_000)).toBe(90_000);
        expect(selfStaleMs(120_000)).toBe(360_000);
    });
});

describe('lowDataReason', () => {
    it('names the signal that turned it on, the satellite one first', () => {
        expect(lowDataReason('auto', none)).toBeNull();
        expect(lowDataReason('auto', { constrained: true, ultraConstrained: null })).toBe('constrained');
        expect(lowDataReason('auto', { constrained: true, ultraConstrained: true })).toBe('ultra');
        expect(lowDataReason('auto', { constrained: false, ultraConstrained: true })).toBe('ultra');
    });

    it('says "setting" only when the user turned it on and the network does not say why', () => {
        expect(lowDataReason('always', none)).toBe('setting');
        expect(lowDataReason('always', { constrained: false, ultraConstrained: false })).toBe('setting');
        expect(lowDataReason('always', { constrained: null, ultraConstrained: true })).toBe('ultra');
    });

    it('is nothing when the user turned it off', () => {
        expect(lowDataReason('never', { constrained: true, ultraConstrained: true })).toBeNull();
    });

    it('has a sentence for every reason', () => {
        expect(lowDataReasonText('ultra')).toContain('satellite');
        expect(lowDataReasonText('constrained')).toContain('Data Saver');
        expect(lowDataReasonText('setting')).toContain('Settings');
    });
});

describe('shouldDeferTransfer', () => {
    it('holds back what nobody asked for in low-data mode', () => {
        expect(shouldDeferTransfer(true, false)).toBe(true);
    });
    it('never holds back what the user asked for', () => {
        expect(shouldDeferTransfer(true, true)).toBe(false);
    });
    it('holds nothing back when low-data mode is off', () => {
        expect(shouldDeferTransfer(false, false)).toBe(false);
        expect(shouldDeferTransfer(false, true)).toBe(false);
    });
});

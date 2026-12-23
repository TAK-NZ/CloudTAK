import { afterEach, describe, expect, it, vi } from 'vitest';
import { currentLowData, onLowDataState, setLowDataState } from './low-data-state.ts';

const stops: Array<() => void> = [];
afterEach(() => {
    stops.splice(0).forEach((stop) => stop());
    setLowDataState(false);
    vi.restoreAllMocks();
});

describe('low-data state', () => {
    it('starts off and follows the decision', () => {
        expect(currentLowData()).toBe(false);
        setLowDataState(true);
        expect(currentLowData()).toBe(true);
    });

    it('tells listeners only when it changes, until they stop', () => {
        const listener = vi.fn();
        const stop = onLowDataState(listener);
        setLowDataState(true);
        setLowDataState(true);
        setLowDataState(false);
        expect(listener.mock.calls).toEqual([[true], [false]]);
        stop();
        setLowDataState(true);
        expect(listener).toHaveBeenCalledTimes(2);
    });

    it('keeps telling the others when one listener throws', () => {
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const other = vi.fn();
        stops.push(onLowDataState(() => { throw new Error('boom'); }));
        stops.push(onLowDataState(other));
        setLowDataState(true);
        expect(other).toHaveBeenCalledWith(true);
    });
});

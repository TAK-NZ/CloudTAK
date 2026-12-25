import { describe, expect, it } from 'vitest';
import { isNetworkTrouble, shouldStayQuiet } from './network-errors.ts';
describe('network errors nobody asked to see (TAK-NZ/CloudTAK#352)', () => {
    it('recognises the messages of the app and of the browser', () => {
        for (const message of [
            'The request timed out - check your connection and try again',
            'Configuration request timed out',
            'Unable to reach the server - check your network connection',
            'You appear to be offline - check your network connection',
            'Failed to fetch',
            'NetworkError when attempting to fetch resource.',
            'Load failed',
        ]) expect(isNetworkTrouble(new Error(message)), message).toBe(true);
        expect(isNetworkTrouble(new Error('Validation Error'))).toBe(false);
        expect(isNetworkTrouble(new Error('401'))).toBe(false);
        expect(isNetworkTrouble('timed out')).toBe(false);
    });
    it('stays quiet only with data saver on or offline', () => {
        const timeout = new Error('The request timed out');
        expect(shouldStayQuiet(timeout, { lowData: true, online: true })).toBe(true);
        expect(shouldStayQuiet(timeout, { lowData: false, online: false })).toBe(true);
        expect(shouldStayQuiet(timeout, { lowData: false, online: true })).toBe(false);
    });
    it('never hides an error that is not network trouble', () => {
        expect(shouldStayQuiet(new Error('The server said no'), { lowData: true, online: false })).toBe(false);
    });
});

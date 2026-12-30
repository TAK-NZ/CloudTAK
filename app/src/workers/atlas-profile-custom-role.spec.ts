import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../std.ts', () => ({ server: { GET: vi.fn() }, bearer: () => undefined, stdurl: (url: string) => url }));

import AtlasProfile from './atlas-profile.ts';

function selfGroup(values: Record<string, string>) {
    const profile = new AtlasProfile({ lowData: false, conn: {}, db: {} } as never);
    Object.assign(profile, { server: { version: '14' }, username: 'me@example.com' });
    for (const [key, value] of Object.entries(values)) {
        Object.assign(profile, { [key]: { value } });
    }
    return (profile.selfFeature([174.7, -41.3]).properties as { group: unknown }).group;
}

describe('AtlasProfile: custom role in the own position', () => {
    it('sends the fallback role with the custom role and its letters', () => {
        expect(selfGroup({
            profile_group: 'Red',
            profile_role: 'HQ',
            profile_custom_role: 'Safety',
            profile_custom_role_abbreviation: 'SO'
        })).toEqual({ name: 'Red', role: 'HQ', customRole: 'Safety', customRoleAbbreviation: 'SO' });
    });

    it('sends only the role for a built-in one', () => {
        expect(selfGroup({
            profile_group: 'Red',
            profile_role: 'Medic',
            profile_custom_role: '',
            profile_custom_role_abbreviation: ''
        })).toEqual({ name: 'Red', role: 'Medic' });
    });
});

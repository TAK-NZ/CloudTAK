/**
 * Roles offered next to the built-in TAK roles, in the format of an ATAK role file
 *
 * ATAK shows a custom role's abbreviation in the team dot and sends it as
 * `<__group role="<fallback>" customRole="<name>" customRoleAbbreviation="<abbreviation>"/>`,
 * so a client without the file still shows the fallback built-in role.
 *
 * The default file is `api/config/roles.json`, set CLOUDTAK_ROLES_FILE to use a different one.
 * A copy of the file that ATAK devices receive in their device profile.
 */
import fs from 'node:fs';
import { Type, type Static } from '@sinclair/typebox';
import { TypeCompiler } from '@sinclair/typebox/compiler';
import Err from '@openaddresses/batch-error';
import { TAKRole } from '@tak-ps/node-tak/lib/api/types';

export const CustomRole = Type.Object({
    name: Type.String({ minLength: 1, maxLength: 64 }),
    abbreviation: Type.String({ minLength: 1, maxLength: 3, description: 'Letters shown in the team dot' }),
    fallback: Type.Enum(TAKRole, { description: 'Built-in role shown by clients that do not know the custom role' }),
});

export type CustomRoleType = Static<typeof CustomRole>;

export const CustomRoles = Type.Object({
    name: Type.String({ description: 'Name of the set of roles, such as CIMS' }),
    roles: Type.Array(CustomRole),
});

export type CustomRolesType = Static<typeof CustomRoles>;

const validateFile = TypeCompiler.Compile(Type.Object({
    name: Type.String({ minLength: 1 }),
    roles: Type.Array(Type.Unknown()),
}));
const validateRole = TypeCompiler.Compile(CustomRole);

const BUILTIN_NAMES = new Set<string>(Object.values(TAKRole).map((role) => role.toLowerCase()));

/**
 * Parse and validate a role file. Invalid entries are skipped and logged so a
 * bad file can never take the settings pages down.
 */
export function parseCustomRoles(raw: string): CustomRolesType {
    const parsed: unknown = JSON.parse(raw);
    if (!validateFile.Check(parsed)) {
        throw new Error(`Invalid role file: ${JSON.stringify(validateFile.Errors(parsed).First())}`);
    }

    const roles: CustomRoleType[] = [];
    const seen = new Set<string>();

    for (const role of parsed.roles) {
        if (!validateRole.Check(role)) {
            console.error(`Ignoring custom role ${JSON.stringify(role)}: ${validateRole.Errors(role).First()?.message}`);
            continue;
        }

        const key = role.name.toLowerCase();
        if (BUILTIN_NAMES.has(key) || seen.has(key)) {
            console.error(`Ignoring custom role "${role.name}": the name is already used`);
            continue;
        }

        seen.add(key);
        roles.push({ name: role.name, abbreviation: role.abbreviation, fallback: role.fallback });
    }

    return { name: parsed.name, roles };
}

let cached: CustomRolesType | undefined;

/** Custom roles from the configured file, loaded once per process */
export function customRoles(): CustomRolesType {
    if (cached) return cached;

    const file = process.env.CLOUDTAK_ROLES_FILE || new URL('../config/roles.json', import.meta.url);
    try {
        cached = parseCustomRoles(String(fs.readFileSync(file)));
    } catch (err) {
        console.error(`Unable to load custom roles from ${file}: ${err instanceof Error ? err.message : String(err)}`);
        cached = { name: 'Custom', roles: [] };
    }

    return cached;
}

/** For tests, so a different file can be picked up */
export function resetCustomRoles(): void {
    cached = undefined;
}

export function findCustomRole(name: unknown): CustomRoleType | undefined {
    return customRoles().roles.find((role) => role.name === name);
}

/**
 * Keep `tak_role` and `tak_custom_role` consistent in a profile update
 *
 * A custom role brings its fallback as the built-in role. Choosing a built-in
 * role on its own, as older clients and the admin pages do, drops the custom one.
 */
export function withRoleChange<T extends { tak_role?: TAKRole; tak_custom_role?: string }>(body: T): T {
    if (body.tak_custom_role) {
        const role = findCustomRole(body.tak_custom_role);
        if (!role) throw new Err(400, null, `Unknown role: ${body.tak_custom_role}`);
        return { ...body, tak_role: role.fallback };
    }

    if (body.tak_role !== undefined && body.tak_custom_role === undefined) {
        return { ...body, tak_custom_role: '' };
    }

    return body;
}

<template>
    <span
        v-if='badge'
        class='own-role-badge flex-shrink-0'
        role='img'
        :aria-label='badge.title'
        :title='badge.title'
        :style='{ backgroundColor: badge.fill, borderColor: badge.stroke, color: badge.text }'
        :class='{ "own-role-badge--long": badge.letters.length > 2 }'
        data-test='own-role'
    >{{ badge.letters }}</span>
</template>

<script setup lang='ts'>
/**
 * TAK.NZ: your own team colour and role, drawn as your dot looks to others (TAK-NZ/CloudTAK#449). Your own position is a
 * light blue arrow, and the app showed your role nowhere
 */
import { computed, onBeforeUnmount, ref } from 'vue';
import { db, liveQuery } from '../../../database.ts';
import { roleLabel, roleName } from '../../../utils/role-label.ts';
import { TEAM_COLORS, strokeColorFor, textColorFor } from '../../../utils/team-colors.ts';

const own = ref<{ group?: string; role?: string; custom?: string; abbreviation?: string }>({});

// Follows the profile as it is stored on the device, so a change of team or role shows at once
const subscription = liveQuery(() => db.profile.bulkGet(['tak_group', 'tak_role', 'tak_custom_role', 'tak_custom_role_abbreviation']))
    .subscribe(([group, role, custom, abbreviation]) => {
        const text = (entry?: { value: unknown }): string | undefined => typeof entry?.value === 'string' && entry.value ? entry.value : undefined;
        own.value = { group: text(group), role: text(role), custom: text(custom), abbreviation: text(abbreviation) };
    });

onBeforeUnmount(() => subscription.unsubscribe());

const badge = computed(() => {
    const { group, role, custom, abbreviation } = own.value;
    if (!group) return null;

    // A custom role counts only with both its name and its letters, as in the position which is sent
    const values = custom && abbreviation ? { role, exrole: custom, abbr: abbreviation } : { role };
    const fill = TEAM_COLORS[group] ?? '#ffffff';

    return {
        letters: roleLabel(values),
        title: `${roleName(values) ?? 'Team Member'}, ${group} team`,
        fill,
        stroke: strokeColorFor(fill),
        text: textColorFor(fill)
    };
});
</script>

<style scoped>
.own-role-badge {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 18px;
    height: 18px;
    border: 1.5px solid;
    border-radius: 50%;
    font-size: 10px;
    font-weight: 700;
    line-height: 1;
}

.own-role-badge--long {
    font-size: 8px;
}
</style>

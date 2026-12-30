<template>
    <div class='d-flex align-items-center gap-3'>
        <ContactPuck
            v-if='props.team'
            class='flex-shrink-0'
            :team='props.team'
            :label='letters'
            :size='36'
        />
        <select
            class='form-select'
            aria-label='User Role'
            :value='selected'
            @change='choose'
        >
            <optgroup
                v-for='group of groups'
                :key='group.name'
                :label='group.name'
            >
                <option
                    v-for='option of group.roles'
                    :key='option.name'
                    :value='option.name'
                    v-text='option.abbreviation ? `${option.name} (${option.abbreviation})` : option.name'
                />
            </optgroup>
        </select>
    </div>
</template>

<script setup lang='ts'>
/**
 * The user's role: the built-in TAK roles and the configured custom roles,
 * each with the letters others see in the team dot
 */
import { computed, onMounted, ref } from 'vue';
import ContactPuck from './ContactPuck.vue';
import { server } from '../../../std.ts';
import { roleLabel } from '../../../utils/role-label.ts';
import type { CustomRoles, Profile } from '../../../types.ts';

const BUILTIN: Profile['tak_role'][] = ['Team Member', 'Team Lead', 'HQ', 'Sniper', 'Medic', 'Forward Observer', 'RTO', 'K9'];

const props = defineProps<{
    role: Profile['tak_role'],
    customRole?: string,
    /** Team colour of the preview dot, no dot without one */
    team?: string
}>();

const emit = defineEmits<{
    select: [choice: Pick<Profile, 'tak_role' | 'tak_custom_role'>];
}>();

const custom = ref<CustomRoles>({ name: '', roles: [] });

const selected = computed(() => props.customRole || props.role);

const groups = computed(() => {
    const result: Array<{ name: string; roles: Array<{ name: string; abbreviation: string }> }> = [{
        name: 'Field roles',
        roles: BUILTIN.map((name) => ({ name, abbreviation: roleLabel({ role: name }) }))
    }];

    if (custom.value.roles.length) {
        result.push({ name: custom.value.name, roles: custom.value.roles });
    } else if (props.customRole) {
        // The list could not be loaded: still show what the user has
        result.push({ name: 'Current', roles: [{ name: props.customRole, abbreviation: '' }] });
    }

    return result;
});

const letters = computed(() => {
    const role = custom.value.roles.find((r) => r.name === props.customRole);
    return roleLabel({ role: props.role, customRoleAbbreviation: role?.abbreviation });
});

onMounted(async () => {
    const { data, error } = await server.GET('/api/config/roles');

    if (error) {
        console.warn('Unable to load custom roles:', error.message);
    } else if (data) {
        custom.value = data;
    }
});

function choose(event: Event): void {
    const name = (event.target as HTMLSelectElement).value;
    const role = custom.value.roles.find((r) => r.name === name);

    emit('select', role
        ? { tak_role: role.fallback, tak_custom_role: role.name }
        : { tak_role: name as Profile['tak_role'], tak_custom_role: '' });
}
</script>

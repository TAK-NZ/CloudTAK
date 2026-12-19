<template>
    <ConfigPage
        v-model:edit='edit'
        :loading='loading'
        :err='err'
        @save='save'
        @cancel='fetch'
    >
        <ConfigGroup label='Branding'>
            <ConfigField
                v-model='config["login::name"]'
                :edit='edit'
                :icon='IconTypography'
                title='Login Page Title'
                description='Name shown at the top of the login page.'
                placeholder='CloudTAK'
                empty='CloudTAK'
            />
            <ConfigField
                v-model='config["login::username"]'
                :edit='edit'
                :icon='IconUser'
                title='Username Label'
                description='Label for the username field on the login page ie: Email, Callsign, etc.'
            />
            <ConfigLogo
                v-model='config["login::logo"]'
                :edit='edit'
                title='Login Logo'
                description='PNG or SVG logo shown on the login page.'
                input-id='login-logo'
            />
            <ConfigField
                v-model='config["login::brand::enabled"]'
                :edit='edit'
                :icon='IconBadge'
                title='Large Brand Logo'
                description='Show a large brand logo alongside the login form.'
                :options='["default", "enabled", "disabled"]'
                inline
                width='10rem'
            />
            <ConfigLogo
                v-if='config["login::brand::enabled"] === "enabled"'
                v-model='config["login::brand::logo"]'
                :edit='edit'
                title='Large Brand Logo Image'
                input-id='login-brand-logo'
            />
            <ConfigRow
                :icon='IconPalette'
                title='Custom Background'
                description='Replace the default login page background with a solid colour.'
            >
                <TablerToggle
                    v-model='config["login::background::enabled"]'
                    :disabled='!edit'
                />
            </ConfigRow>
            <ConfigField
                v-if='config["login::background::enabled"]'
                v-model='config["login::background::color"]'
                :edit='edit'
                :icon='IconColorSwatch'
                title='Background Colour'
                type='color'
                inline
                mono
            />
        </ConfigGroup>

        <ConfigGroup label='Links'>
            <ConfigField
                v-model='config["login::signup"]'
                :edit='edit'
                :icon='IconUserPlus'
                title='TAK Server Signup Link'
                description='Where users are sent to request an account.'
                :error='validateURL(config["login::signup"])'
                mono
            />
            <ConfigField
                v-model='config["login::forgot"]'
                :edit='edit'
                :icon='IconLockQuestion'
                title='TAK Server Password Reset Link'
                description='Where users are sent to reset a forgotten password.'
                :error='validateURL(config["login::forgot"])'
                mono
            />
        </ConfigGroup>

        <ConfigGroup label='Single Sign-On'>
            <ConfigRow
                :icon='IconShieldLock'
                title='SSO / OIDC Configuration'
                description='Single Sign-On is configured via CDK deployment settings (cloudtak.oidcEnabled and related keys in cdk.json), not here. See docs/OIDC_AUTHENTICATION.md.'
            />
        </ConfigGroup>
        <ConfigGroup label='Passkeys'>
            <ConfigRow
                :icon='IconFingerprint'
                title='Passkey Authentication'
                description='Let users register and sign in with passkeys.'
            >
                <TablerToggle
                    v-model='config["passkey::enabled"]'
                    :disabled='!edit'
                />
            </ConfigRow>
        </ConfigGroup>

        <ConfigGroup label='Sessions'>
            <ConfigField
                v-model='config["login::token::expiry"]'
                :edit='edit'
                :icon='IconClock'
                title='Login Token Lifetime'
                description='How long a login token is valid before the client must refresh it. Default 192 hours (8 days).'
                type='number'
                :min='1'
                unit='hours'
                inline
            />
            <ConfigField
                v-model='config["login::refresh::expiry"]'
                :edit='edit'
                :icon='IconHourglass'
                title='Session Inactivity Timeout'
                description='A session expires after this long without a refresh, and each refresh extends it by this much. Default 720 hours (30 days).'
                type='number'
                :min='1'
                unit='hours'
                inline
            />
            <ConfigField
                v-model='config["login::web::expiry"]'
                :edit='edit'
                :icon='IconHourglass'
                title='Web Session Lifetime'
                description='A web browser session must log in again this long after it started, however often it is refreshed. 0 for no limit. The mobile apps and scripts are not limited. Default 16 hours. Lowering it ends the web sessions that are already older than this.'
                type='number'
                :min='0'
                unit='hours'
                inline
            />
        </ConfigGroup>
    </ConfigPage>
</template>

<script setup lang="ts">
import { ref, onMounted } from 'vue';
import { server } from '../../../std.ts';
import { validateURL } from '../../../utils/validators.ts';
import {
    TablerToggle,
} from '@tak-ps/vue-tabler';
import {
    IconTypography,
    IconUser,
    IconBadge,
    IconPalette,
    IconColorSwatch,
    IconUserPlus,
    IconLockQuestion,
    IconShieldLock,
    IconFingerprint,
    IconClock,
    IconHourglass,
} from '@tabler/icons-vue';
import ConfigPage from './util/ConfigPage.vue';
import ConfigGroup from './util/ConfigGroup.vue';
import ConfigRow from './util/ConfigRow.vue';
import ConfigField from './util/ConfigField.vue';
import ConfigLogo from './util/ConfigLogo.vue';

interface LoginConfig {
    'login::name': string;
    'login::logo': string;
    'login::forgot': string;
    'login::signup': string;
    'login::username': string;
    'login::brand::enabled': 'default' | 'enabled' | 'disabled';
    'login::brand::logo': string;
    'login::background::enabled': boolean;
    'login::background::color': string;
    'passkey::enabled': boolean;
    'login::token::expiry': number;
    'login::refresh::expiry': number;
    'login::web::expiry': number;
}

const loading = ref<boolean>(false);
const edit = ref<boolean>(false);
const err = ref<Error | null>(null);

const config = ref<LoginConfig>({
    'login::name': '',
    'login::logo': '',
    'login::forgot': '',
    'login::signup': '',
    'login::username': 'Username or Email',
    'login::brand::enabled': 'default',
    'login::brand::logo': '',
    'login::background::enabled': false,
    'login::background::color': '#000000',
    'passkey::enabled': true,
    'login::token::expiry': 192,
    'login::refresh::expiry': 720,
    'login::web::expiry': 16,
});

onMounted(() => {
     void fetch();
});

async function fetch(): Promise<void> {
    loading.value = true;
    err.value = null;
    try {
        const { data, error } = await server.GET('/api/config', {
            params: {
                query: {
                    keys: Object.keys(config.value).join(',')
                }
            }
        });
        if (error) throw new Error(error.message);

        config.value = {
            'login::name': data['login::name'] ?? '',
            'login::logo': data['login::logo'] ?? '',
            'login::forgot': data['login::forgot'] ?? '',
            'login::signup': data['login::signup'] ?? '',
            'login::username': data['login::username'] ?? 'Username or Email',
            'login::brand::enabled': data['login::brand::enabled'] ?? 'default',
            'login::brand::logo': data['login::brand::logo'] ?? '',
            'login::background::enabled': data['login::background::enabled'] ?? false,
            'login::background::color': data['login::background::color'] ?? '#000000',
            'passkey::enabled': data['passkey::enabled'] ?? true,
            'login::token::expiry': data['login::token::expiry'] ?? 192,
            'login::refresh::expiry': data['login::refresh::expiry'] ?? 720,
            'login::web::expiry': data['login::web::expiry'] ?? 16,
        };
    } catch (error) {
        err.value = error instanceof Error ? error : new Error(String(error));
    }
    loading.value = false;
}

async function save(): Promise<void> {
    loading.value = true;
    err.value = null;
    try {
        const { error } = await server.PUT('/api/config', {
            body: {
                ...config.value,
                'login::token::expiry': Number(config.value['login::token::expiry']),
                'login::refresh::expiry': Number(config.value['login::refresh::expiry']),
                'login::web::expiry': Number(config.value['login::web::expiry']),
            }
        });
        if (error) throw new Error(error.message);

        edit.value = false;
    } catch (error) {
        err.value = error instanceof Error ? error : new Error(String(error));
        console.error('Failed to save login config:', error);
    }
    loading.value = false;
}
</script>

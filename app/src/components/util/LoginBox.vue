<template>
    <div
        v-if='!loginConfig.loaded'
        class='d-flex align-items-center justify-content-center'
        style='height: 400px;'
    >
        <TablerLoading />
    </div>
    <div v-else>
        <div
            class='text-center'
            style='margin-bottom: 24px;'
        >
            <img
                :src='loginConfig.login && loginConfig.login.logo ? loginConfig.login.logo : "/CloudTAKLogo.svg"'
                :style='{ height: renewing ? "96px" : "150px" }'
                draggable='false'
                class='user-select-none'
                alt='CloudTAK System Logo'
            >
        </div>
        <h2 class='h2 text-center mb-4'>
            {{ renewing ? 'Renew your certificate' : 'Login to your account' }}
        </h2>
        <TablerInlineAlert
            v-if='ssoError && !loading && !renewing'
            class='mb-3'
            title='SSO Login Failed'
            :description='ssoError'
            severity='danger'
        />
        <TablerInlineAlert
            v-if='loginError && !loading && !renewing'
            class='mb-3'
            title='Login Failed'
            :description='loginError'
            severity='danger'
        />
        <TablerLoading
            v-if='loading'
            :desc='renewing ? "Renewing Certificate" : loadingMessage'
        />
        <template v-else-if='renewing'>
            <TablerInlineAlert
                class='mb-3'
                :title='expired ? "Certificate No Longer Valid" : "Certificate Expiring Soon"'
                :description='expired
                    ? "Your TAK certificate has expired or been revoked. Enter your password to issue a new one."
                    : "Your TAK certificate is expiring soon. Enter your password to renew it."'
                :severity='expired ? "danger" : "warning"'
            />
            <div
                v-if='storedUsername'
                class='mb-3 d-flex align-items-center border rounded px-3 py-2'
            >
                <IconUser
                    :size='20'
                    stroke='1.5'
                    class='me-2 text-muted flex-shrink-0'
                />
                <span class='text-truncate'>{{ storedUsername }}</span>
            </div>
            <TablerInput
                v-model='body.password'
                icon='lock'
                type='password'
                label='Password'
                placeholder='Your password'
                autocomplete='current-password'
                @keyup.enter='renewCertificate'
            />
            <TablerInlineAlert
                v-if='renewError'
                class='mt-3'
                title='Renewal Failed'
                :description='renewError'
                severity='danger'
            />
            <div class='form-footer d-flex gap-2'>
                <button
                    type='button'
                    class='btn btn-primary flex-fill'
                    :disabled='!body.password'
                    @click='renewCertificate'
                >
                    Renew Certificate
                </button>
                <button
                    v-if='!expired'
                    type='button'
                    class='btn btn-secondary'
                    @click='skipRenewal'
                >
                    Not Now
                </button>
                <button
                    v-else-if='props.renew'
                    type='button'
                    class='btn btn-secondary'
                    @click='appStore.logout'
                >
                    Sign Out
                </button>
            </div>
        </template>
        <template v-else-if='albOidcEnabled && albOidcForced && !route.query.local'>
            <div class='text-center text-muted py-3'>
                <div class='mb-2'>
                    <IconLock
                        :size='32'
                        stroke='1.5'
                    />
                </div>
                <p class='mb-0'>
                    This instance only supports Single Sign-On (SSO). Please use the SSO login button below.
                </p>
            </div>
        </template>
        <template v-else>
            <div class='mb-3'>
                <template v-if='storedUsername'>
                    <label class='form-label'>
                        {{ loginConfig.login?.username || "Username or Email" }}
                    </label>
                    <div class='d-flex align-items-center justify-content-between border rounded px-3 py-2'>
                        <div class='d-flex align-items-center text-truncate'>
                            <IconUser
                                :size='20'
                                stroke='1.5'
                                class='me-2 text-muted flex-shrink-0'
                            />
                            <span class='text-truncate'>{{ storedUsername }}</span>
                        </div>
                        <button
                            type='button'
                            class='btn btn-sm btn-link text-decoration-none flex-shrink-0 ms-2'
                            @click='notMe'
                        >
                            Not Me
                        </button>
                    </div>
                </template>
                <TablerInput
                    v-else
                    v-model='body.username'
                    icon='user'
                    :label='loginConfig.login?.username || "Username or Email"'
                    :placeholder='loginConfig.login?.username || "your@email.com"'
                    autocomplete='username webauthn'
                    @keyup.enter='createLogin'
                />
            </div>
            <div class='mb-2'>
                <div class='d-flex'>
                    <label class='form-label mb-0'>
                        Password
                    </label>
                    <span class='ms-auto'>
                        <a
                            v-if='loginConfig.login && loginConfig.login.forgot'
                            tabindex='-1'
                            class='cursor-pointer'
                            :href='loginConfig.login.forgot'
                        >Forgot Password</a>
                    </span>
                </div>
                <TablerInput
                    v-model='body.password'
                    icon='lock'
                    type='password'
                    placeholder='Your password'
                    @keyup.enter='createLogin'
                />
            </div>
            <div class='form-footer'>
                <button
                    type='submit'
                    class='btn btn-primary w-100'
                    @click='createLogin'
                >
                    Sign In
                </button>
            </div>
        </template>
        <template v-if='albOidcEnabled && !loading && !renewing'>
            <div
                v-if='!albOidcForced || route.query.local'
                class='my-3 d-flex align-items-center'
            >
                <hr class='flex-grow-1 m-0'>
                <span class='mx-2 text-muted small'>or</span>
                <hr class='flex-grow-1 m-0'>
            </div>
            <button
                type='button'
                class='btn btn-primary w-100 d-flex align-items-center justify-content-center gap-2'
                @click='loginWithSSO'
            >
                <IconKey
                    :size='20'
                    stroke='1.5'
                />
                Login with SSO
            </button>
        </template>
        <template v-if='loginConfig.passkey.enabled && !renewing && !loading && !albOidcEnabled && !isBundledPlatform()'>
            <div class='my-3 d-flex align-items-center'>
                <hr class='flex-grow-1 m-0'>
                <span class='mx-2 text-muted small'>or</span>
                <hr class='flex-grow-1 m-0'>
            </div>
            <button
                type='button'
                class='btn btn-secondary w-100 d-flex align-items-center justify-content-center gap-2'
                @click='authenticatePasskey'
            >
                <IconFingerprint
                    :size='20'
                    stroke='1.5'
                />
                Sign in with Passkey
            </button>
        </template>
    </div>
</template>

<script setup lang='ts'>
/**
 * Sign in form - rendered by the login page, and with `renew` by the modal that
 * collects the password of a signed in user to replace their TAK certificate
 */
import type { Login_Create, Login_CreateRes } from '../../types.ts'
import { ref, computed, onMounted, onUnmounted, watch } from 'vue';
import { IconLock, IconFingerprint, IconUser, IconKey } from '@tabler/icons-vue';
import { startAuthentication, WebAuthnAbortService } from '@simplewebauthn/browser';
import type { PublicKeyCredentialRequestOptionsJSON, AuthenticationResponseJSON } from '@simplewebauthn/browser';
import { useRoute, useRouter } from 'vue-router';
import { isBundledPlatform, isNativePlatform } from '../../utils/capacitor.ts';
import { loginConfig, loadLoginConfig } from '../../utils/login-config.ts';
import { server, stdurl } from '../../std.ts';
import { startNativeSSO, completeNativeSSO, cancelNativeSSO, closeSSOBrowser, listenForSSOCallback } from '../../utils/native-sso.ts';
import type { SSOCallback } from '../../utils/native-sso.ts';
import { useAppStore } from '../../stores/app.ts';
import {
    TablerLoading,
    TablerInput,
    TablerInlineAlert
} from '@tak-ps/vue-tabler'

const props = defineProps<{
    renew?: boolean;
}>();

const emit = defineEmits<{
    (e: 'done'): void;
}>();

const route = useRoute();
const router = useRouter();
const appStore = useAppStore();

const loading = ref(false);
const loadingMessage = ref('Logging in');
// TAK-NZ: SSO is driven by GET /api/server/oidc (env-var/CDK-driven), not by `oidc::*` config keys
const albOidcEnabled = ref(false);
const albOidcForced = ref(false);
// Populated from `?sso_error=` on mount - the backend redirects here with this
// set whenever an SSO login fails, or is rejected for an account restricted to
// local login.
const ssoError = ref<string | null>(null);
// The reason the last username and password login was rejected, shown above the form
const loginError = ref<string | null>(null);
const storedUsername = ref<string | null>(null);
const body = ref<Login_Create>({
    username: '',
    password: ''
});

// A passkey login cannot renew a certificate, so it continues into the renewal form
const passkeyRenewal = ref(false);
const renewError = ref<string | undefined>();

const renewing = computed(() => props.renew || passkeyRenewal.value);
const expired = computed(() => appStore.certificate.expired);

let passkeyStarted = false;

// Set once GET /api/server/oidc has answered - conditional passkey autofill is
// deliberately held back until then so it stays suppressed while SSO is active.
const oidcStatusKnown = ref(false);

watch(() => loginConfig.loaded && loginConfig.passkey.enabled && oidcStatusKnown.value && !albOidcEnabled.value, (enabled) => {
    if (!enabled || passkeyStarted || renewing.value || isBundledPlatform()) return;
    passkeyStarted = true;
    void startConditionalPasskey();
}, { immediate: true });

// Removes the native SSO callback listener (see handleSSOCallback)
let removeSSOListener: (() => void) | undefined;

onMounted(async () => {
    void loadLoginConfig();

    // The native app finishes an SSO login in the system browser and is reopened
    // through its URL scheme, so listen before anything below can return early
    if (!props.renew && isNativePlatform()) {
        try {
            removeSSOListener = await listenForSSOCallback((callback) => { void handleSSOCallback(callback); });
        } catch (err) {
            console.error('Failed to listen for the SSO callback', err);
        }
    }

    // Detect an existing (un-cleared) session left behind by a previous login.
    // This MUST run before any of the login-consuming branches below (OIDC
    // fragment, query-string token) - those branches call applySession(),
    // which compares the newly-authenticated user against storedUsername to
    // decide whether to wipe locally cached data from a different user. If
    // this check ran after those branches, a browser previously used for one
    // account could silently inherit that account's cached profile/WebSocket
    // state when a different user logs in via SSO. The database is
    // intentionally NOT deleted here - it is only cleared on an explicit
    // sign-out or when a different user logs in via
    // applySession()/destroySession(). This avoids a costly resync when a
    // token simply expires.
    try {
        const existing = await appStore.getUsername();
        if (existing) {
            storedUsername.value = existing;
            body.value.username = existing;
        }
    } catch (err) {
        console.error('Failed to read existing session', err);
    }

    // The certificate renewal modal only needs the password of the signed in user
    if (props.renew) return;

    // Surface an SSO failure the backend redirected back with, instead of
    // discarding it. Read before the forced-SSO auto-redirect check below,
    // which also checks for it directly to decide whether to redirect again.
    if (typeof route.query.sso_error === 'string' && route.query.sso_error) {
        ssoError.value = route.query.sso_error;
    }

    // Handle SSO login completion. The backend hands the session back via a
    // URL Fragment (/login#sso=<base64url payload>) rather than a query
    // string, so it is never sent to the server or written to access logs.
    // Parse and clear the fragment immediately so it isn't left sitting in
    // the address bar or browser history.
    if (window.location.hash.startsWith('#sso=')) {
        loading.value = true;
        loadingMessage.value = 'Completing login...';
        const payloadRaw = window.location.hash.slice('#sso='.length);

        // Clear the fragment from the URL without triggering a navigation/reload.
        history.replaceState(null, '', window.location.pathname + window.location.search);

        try {
            const padded = payloadRaw + '='.repeat((4 - payloadRaw.length % 4) % 4);
            const json = atob(padded.replace(/-/g, '+').replace(/_/g, '/'));
            const payload = JSON.parse(json) as {
                token: string;
                refresh: string;
                email: string;
                session: string;
                redirect?: string;
            };

            await applySession({ token: payload.token, refresh: payload.refresh, email: payload.email, session: payload.session });
            if (!await settleSession()) return;
            const redirectPath = payload.redirect && payload.redirect.startsWith('/') ? payload.redirect : '/';
            await router.replace(redirectPath);
        } catch (err) {
            loading.value = false;
            console.error('Failed to parse SSO login payload', err);
            // Fall through to normal login form
        }
        return;
    }

    // Handle token passed back from ALB OIDC redirect (/api/login/oidc → /login?token=xxx)
    if (route.query.token) {
        loading.value = true;
        loadingMessage.value = 'Completing login...';
        const token = String(route.query.token);
        const redirectPath = route.query.redirect ? String(route.query.redirect) : '/';

        // Decode the JWT minimally to extract email and session for persistence
        try {
            const parts = token.split('.');
            if (parts.length === 3) {
                const payload = JSON.parse(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/')));
                if (payload.email && payload.s) {
                    await appStore.persistSession({ token, username: payload.email, session: payload.s });
                } else {
                    localStorage.token = token;
                }
            } else {
                localStorage.token = token;
            }
        } catch {
            localStorage.token = token;
        }

        if (!await settleSession()) return;
        await router.replace(redirectPath.startsWith('/') ? redirectPath : '/');
        return;
    }

    // Check in-app OIDC status (env-var/CDK-driven, see GET /api/server/oidc).
    try {
        const oidcRes = await fetch(stdurl('/api/server/oidc'));
        if (oidcRes.ok) {
            const oidcStatus = await oidcRes.json() as { oidc_enabled: boolean; oidc_forced?: boolean };
            albOidcEnabled.value = oidcStatus.oidc_enabled;
            albOidcForced.value = oidcStatus.oidc_forced || false;

            // If SSO is forced and no explicit local-login override, redirect immediately
            // `sso_error` also suppresses the auto-redirect, not just `local` -
            // a backend redirect that forgot to set `local=true` alongside
            // `sso_error` (or a future one that does the same) would otherwise
            // send the browser straight back to SSO with no visible error and
            // no way out. See ssoError above for how the message is shown.
            // `signed_out` is set by the native app after logout, where the
            // IdP session was just ended and a redirect would loop back to it
            if (albOidcForced.value && !route.query.local && !route.query.sso_error && !route.query.signed_out) {
                loading.value = true;
                loadingMessage.value = 'Redirecting to SSO...';
                void loginWithSSO();
                return;
            }
        }
    } catch (err) {
        console.error('Failed to check ALB OIDC status:', err);
    }

    // Only start conditional passkey autofill when SSO is not active
    oidcStatusKnown.value = true;
});

onUnmounted(() => {
    removeSSOListener?.();
    if (!props.renew) WebAuthnAbortService.cancelCeremony();
});

// Clear the stored session and wipe the local database ("Not Me" button).
async function notMe(): Promise<void> {
    try {
        await appStore.destroySession();
    } catch (err) {
        console.error('Failed to clear existing session', err);
    }

    storedUsername.value = null;
    body.value.username = '';
    body.value.password = '';
}

// Persist a successful login, wiping the database first if a different user
// than the one cached locally is authenticating.
async function applySession(login: Pick<Login_CreateRes, 'token' | 'refresh' | 'email' | 'session'> & Partial<Login_CreateRes>): Promise<void> {
    if (storedUsername.value && storedUsername.value !== login.email) {
        await appStore.destroySession();
    }

    await appStore.persistSession({ token: login.token, refresh: login.refresh, username: login.email, session: login.session });
    appStore.setCertificateStatus(login);
    storedUsername.value = login.email;
}

// Bring appStore's auth state in sync with the session we just persisted,
// *before* navigating away from /login.
//
// This used to be `emit('login')`, which App.vue routed to
// `appStore.refreshLogin()` - an async action whose promise the emit dropped.
// refreshLogin() flips `appStore.loading` to true synchronously and back to
// false only once it has read and decoded the token, so it raced the
// navigation that immediately followed. App.vue gates <router-view> on
// `appStore.loading && !route.path.includes('login')`, so whenever the route
// reached '/' while that flag was still set, the just-mounted Map.vue was torn
// down and remounted a tick later - running mapStore.destroy() and
// mapStore.init() concurrently against the same singleton store.
//
// Awaiting the refresh makes the ordering deterministic: auth state is settled
// while we are still on /login (where App.vue's gate is exempt, so there is no
// flicker), and the route only changes afterwards. Map.vue mounts once.
//
// Returns false when the session could not be verified - refreshLogin() has
// already cleared it and routed back to /login in that case, so the caller
// must not navigate on top of that.
async function settleSession(): Promise<boolean> {
    await appStore.refreshLogin();
    return appStore.user;
}

async function loginWithSSO(): Promise<void> {
    const redirect = String(route.query.redirect || '/');

    if (isNativePlatform()) {
        // The bundled app cannot take part in the web redirect flow - see utils/native-sso.ts
        ssoError.value = null;
        loading.value = true;
        loadingMessage.value = 'Opening SSO login...';

        try {
            await startNativeSSO(redirect);
        } catch (err) {
            ssoError.value = err instanceof Error ? err.message : 'Unable to start SSO login';
        }

        // The browser is on screen now. Show the login form again behind it, so
        // that closing the browser without finishing leaves a usable page
        loading.value = false;
        return;
    }

    window.location.href = `/api/login/oidc?redirect=${encodeURIComponent(redirect)}`;
}

// Native app: the system browser returned to us through the URL scheme
async function handleSSOCallback(callback: SSOCallback): Promise<void> {
    await closeSSOBrowser();

    if ('error' in callback) {
        await cancelNativeSSO();
        loading.value = false;
        ssoError.value = callback.error;
        return;
    }

    loading.value = true;
    loadingMessage.value = 'Completing login...';

    try {
        const result = await completeNativeSSO(callback.code);

        if (!result) {
            // Nothing pending: a repeated delivery of a login that already finished
            loading.value = false;
            return;
        }

        await applySession(result.login);
        if (!await settleSession()) return;
        await router.replace(result.redirect.startsWith('/') ? result.redirect : '/');
    } catch (err) {
        loading.value = false;
        ssoError.value = err instanceof Error ? err.message : 'SSO login failed';
    }
}

async function createLogin() {
    loading.value = true;
    loginError.value = null;

    try {
        const res = await server.POST('/api/login', {
            body: {
                username: body.value.username,
                password: body.value.password
            }
        });
        if (res.error) throw new Error(res.error.message);

        await applySession(res.data);

        emit('done');
    } catch (err) {
        loading.value = false;

        // When OIDC is forced and the backend rejects a non-admin local login,
        // redirect to SSO instead of bubbling up a confusing error.
        if (albOidcForced.value && err instanceof Error && err.message.includes('restricted')) {
            void loginWithSSO();
        } else {
            loginError.value = err instanceof Error ? err.message : String(err);
        }
    }
}

async function startConditionalPasskey() {
    try {
        if (!window.PublicKeyCredential
            || !PublicKeyCredential.isConditionalMediationAvailable
            || !(await PublicKeyCredential.isConditionalMediationAvailable())
        ) return;

        const optionsRes = await server.POST('/api/login/passkey/authenticate/options', {
            body: {}
        });
        if (optionsRes.error) throw new Error(optionsRes.error.message);

        const credential = await startAuthentication({
            optionsJSON: optionsRes.data as unknown as PublicKeyCredentialRequestOptionsJSON,
            useBrowserAutofill: true,
        });

        await completePasskeyLogin(credential);
    } catch {
        // Conditional mediation was cancelled or unavailable
    }
}

async function authenticatePasskey() {
    loading.value = true;

    try {
        const optionsRes = await server.POST('/api/login/passkey/authenticate/options', {
            body: {}
        });
        if (optionsRes.error) throw new Error(optionsRes.error.message);

        const credential = await startAuthentication({ optionsJSON: optionsRes.data as unknown as PublicKeyCredentialRequestOptionsJSON });

        await completePasskeyLogin(credential);
    } catch (err) {
        loading.value = false;
        throw err;
    }
}

async function completePasskeyLogin(credential: AuthenticationResponseJSON) {
    loading.value = true;

    try {
        const res = await server.POST('/api/login/passkey/authenticate', {
            body: {
                credential: {
                    id: credential.id,
                    rawId: credential.rawId,
                    response: {
                        clientDataJSON: credential.response.clientDataJSON,
                        authenticatorData: credential.response.authenticatorData,
                        signature: credential.response.signature,
                        userHandle: credential.response.userHandle,
                    },
                    authenticatorAttachment: credential.authenticatorAttachment,
                    clientExtensionResults: credential.clientExtensionResults as Record<string, unknown>,
                    type: credential.type,
                }
            }
        });
        if (res.error) throw new Error(res.error.message);

        await applySession(res.data);

        if (appStore.certificate.required) {
            body.value.password = '';
            passkeyRenewal.value = true;
            loading.value = false;
            return;
        }

        emit('done');
    } catch (err) {
        loading.value = false;
        throw err;
    }
}

async function renewCertificate() {
    if (!body.value.password || loading.value) return;

    loading.value = true;
    renewError.value = undefined;

    try {
        const res = await server.POST('/api/login/certificate', {
            body: { password: body.value.password }
        });
        if (res.error) throw new Error(res.error.message);

        body.value.password = '';
        appStore.setCertificateStatus(res.data);

        if (res.data.certRenewalRequired) {
            throw new Error('The TAK Server did not accept the new certificate - contact your administrator');
        }

        emit('done');
    } catch (err) {
        renewError.value = err instanceof Error ? err.message : String(err);
    } finally {
        loading.value = false;
    }
}

// Only offered while the certificate is still valid
function skipRenewal() {
    appStore.certificate.dismissed = true;
    emit('done');
}
</script>

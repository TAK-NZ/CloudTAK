import type Config from './config.js';

/**
 * TAK-NZ: absolute lifetime of web browser sessions.
 *
 * `login::web::expiry` (hours, 16 unless set, 0 = no limit) is the longest a browser session can last since its
 * login, however often it is refreshed. The native apps and scripts keep the sliding lifetime of
 * `login::refresh::expiry`: the apps post their background location with the stored token, which a
 * short lifetime would silently stop.
 *
 * What a session is made with comes from the user agent stored when it was created, which never
 * changes, so a session cannot change its own class later. A client can still send a browser user
 * agent to be treated as a browser, or an app one to avoid the limit, so this is a policy for the
 * clients and not a proof of what they are: it limits a stolen token only to the extent the thief
 * uses a browser user agent for the login.
 */

const SCRIPT = /^(curl|wget|python|node|undici|axios|go-http-client|postmanruntime|java|okhttp)\b|HeadlessChrome/i;
const IOS_DEVICE = /\b(iPhone|iPad|iPod)\b/;
const IOS_BROWSER = /\b(Safari|CriOS|FxiOS|EdgiOS|OPiOS)\//;

/**
 * Whether a session was made by a web browser, as opposed to the native apps (Capacitor WebViews) or a script.
 *
 * Keep in step with `sessionClient()` in app/src/utils/session-client.ts, which labels the same sessions in the UI
 */
export function isWebSession(userAgent: string | null | undefined): boolean {
    const ua = userAgent || '';
    if (SCRIPT.test(ua)) return false;
    if (/;\s*wv\)/.test(ua)) return false;
    if (IOS_DEVICE.test(ua) && !IOS_BROWSER.test(ua)) return false;
    return true;
}

const CACHE_MS = 5000;
let cached: { at: number; hours: number } | undefined;

/**
 * Hours a web session may last, 0 for no limit.
 *
 * Read for every authenticated request, so it is kept for a few seconds.
 */
export async function webSessionHours(config: Config): Promise<number> {
    if (cached && Date.now() - cached.at < CACHE_MS) return cached.hours;
    const settings = await config.models.Setting.typedMany({ 'login::web::expiry': 16 });
    const hours = Number(settings['login::web::expiry']) || 0; // a stored 0 means no limit
    cached = { at: Date.now(), hours };
    return hours;
}

/** Forget the kept limit, after the setting changes */
export function resetWebSessionHours(): void {
    cached = undefined;
}

/**
 * The moment a session can no longer be used, whatever its refresh token says, or null when it has no such limit
 */
export async function sessionDeadline(
    config: Config,
    session: { created: string | Date; user_agent: string | null },
): Promise<Date | null> {
    if (!isWebSession(session.user_agent)) return null;
    const hours = await webSessionHours(config);
    if (!hours) return null;
    return new Date(new Date(session.created).getTime() + hours * 3600 * 1000);
}

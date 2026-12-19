import crypto from 'node:crypto';
import { Type } from '@sinclair/typebox';
import Err from '@openaddresses/batch-error';
import type { Static } from '@sinclair/typebox';
import type { AnyRequest } from '../../../common/auth.js';
import { ProfileSession } from '../../../common/schema.js';
import { canonicalUsername } from '../../../common/models/Profile.js';
import { revokeSessions } from '../user/session.js';
import type ConfigStateless from '../../config.js';
import * as Default from '../constants.js';

/**
 * One login session as the session routes return it. Shared by the routes a user or System Administrator calls
 * (`/user/:username/session`) and by the session manager routes (`/session-manager/...`), so both answer alike.
 */
export const LoginSessionResponse = Type.Object({
    id: Type.String(),
    username: Type.String(),
    created: Type.String(),
    last_used: Type.String({ description: 'When the session was last used: the last time it was refreshed (each time the app starts or its token runs out), or when it was made if it never was' }),
    ip: Type.String(),
    device_type: Type.String(),
    browser: Type.String(),
    os: Type.String(),
    user_agent: Type.String(),
    active: Type.Boolean(),
    push: Type.Boolean({ description: 'The device of this session receives push notifications' }),
});

export const LoginSessionListResponse = Type.Object({
    total: Type.Integer(),
    items: Type.Array(LoginSessionResponse),
});

export const LoginSessionListQuery = Type.Object({
    limit: Default.Limit,
    page: Default.Page,
    order: Default.Order,
    sort: Type.String({
        default: 'created',
        description: '`last_used` is not a column, it orders by when the session was last used',
        enum: [...Object.keys(ProfileSession), 'last_used'],
    }),
});

/**
 * Listing and ending login sessions, and the credential of the session manager.
 *
 * The session manager is a service (TAKTeamManager) that lists and ends the login sessions of the person using it.
 * It has no CloudTAK account, so it cannot present a user token, and a System Administrator token would give it
 * every administrator power. It presents a token that is only good for the two routes of this file.
 *
 * The token comes from `SESSION_MANAGER_TOKEN` (a Secrets Manager secret in the CDK stack). Without the variable the
 * routes answer 403, so a deployment that has not set it exposes nothing.
 */
export default class SessionControl {
    config: ConfigStateless;

    constructor(config: ConfigStateless) {
        this.config = config;
    }

    /**
     * Check that the request carries the session manager token
     */
    auth(req: AnyRequest): void {
        const expected = process.env.SESSION_MANAGER_TOKEN || '';
        if (!expected) throw new Err(403, null, 'The session manager is not enabled');

        const [scheme, presented] = String(req.header('authorization') || '').split(' ');
        if (!scheme || scheme.toLowerCase() !== 'bearer' || !presented) {
            throw new Err(401, null, 'Bearer authorization is required');
        }

        // Hash both sides so the comparison is constant time whatever the lengths
        const want = crypto.createHash('sha256').update(expected).digest();
        const got = crypto.createHash('sha256').update(presented).digest();
        if (!crypto.timingSafeEqual(want, got)) {
            throw new Err(401, null, 'Invalid session manager token');
        }
    }

    async list(
        username: string,
        query: Static<typeof LoginSessionListQuery>,
    ): Promise<Static<typeof LoginSessionListResponse>> {
        const name = canonicalUsername(username);

        const list = await this.config.models.ProfileSession.listFor(name, {
            limit: query.limit,
            page: query.page,
            sort: query.sort,
            order: query.order,
        });

        const presence = await this.config.hub.wsPresence([name]);
        const activeSessions = new Set<string>(presence[name].sessions);

        return {
            total: list.total,
            items: list.items.map(item => ({
                id: item.id,
                username: item.username,
                created: item.created,
                last_used: item.last_refreshed || item.created,
                ip: item.ip,
                device_type: item.device_type,
                browser: item.browser,
                os: item.os,
                user_agent: item.user_agent,
                active: activeSessions.has(item.id),
                push: !!item.push_token,
            })),
        };
    }

    /**
     * End a login session of `username`, revoking its login and refresh tokens
     */
    async terminate(username: string, session: string): Promise<void> {
        const name = canonicalUsername(username);
        const found = await this.config.models.ProfileSession.from(session);
        if (found.username !== name) throw new Err(404, null, 'Session not found');
        await revokeSessions(this.config, [found.id]);
    }
}

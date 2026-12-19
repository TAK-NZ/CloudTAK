import { Type } from '@sinclair/typebox';
import Schema from '@openaddresses/batch-schema';
import Err from '@openaddresses/batch-error';
import { StandardResponse } from '../../common/types.js';
import type ConfigStateless from '../config.js';
import SessionControl, { LoginSessionListQuery, LoginSessionListResponse } from '../lib/control/session-manager.js';

const security = [{ sessionManagerAuth: [] }];

/**
 * The routes of the session manager (TAKTeamManager): list and end the login sessions of a person.
 *
 * They exist because the routes under `/user/:username/session` take a user token, and the session manager has no
 * CloudTAK account. A System Administrator token would let it do everything an administrator can, so it gets its
 * own token, accepted here and nowhere else. See `SessionControl.auth`.
 */
export default async function router(schema: Schema, config: ConfigStateless) {
    const sessions = new SessionControl(config);

    await schema.get('/session-manager/user/:username/session', {
        name: 'List User Sessions (session manager)',
        group: 'SessionManager',
        security,
        description: 'List the login sessions of a user - authenticated with the session manager token',
        params: Type.Object({
            username: Type.String(),
        }),
        query: LoginSessionListQuery,
        res: LoginSessionListResponse,
    }, async (req, res) => {
        try {
            sessions.auth(req);
            res.json(await sessions.list(req.params.username, req.query));
        } catch (err) {
            Err.respond(err, res);
        }
    });

    await schema.delete('/session-manager/user/:username/session/:session', {
        name: 'Delete User Session (session manager)',
        group: 'SessionManager',
        security,
        description: 'Terminate a login session of a user, revoking its login and refresh tokens - authenticated with the session manager token',
        params: Type.Object({
            username: Type.String(),
            session: Type.String(),
        }),
        res: StandardResponse,
    }, async (req, res) => {
        try {
            sessions.auth(req);
            await sessions.terminate(req.params.username, req.params.session);

            res.json({
                status: 200,
                message: 'Session Terminated',
            });
        } catch (err) {
            Err.respond(err, res);
        }
    });
}

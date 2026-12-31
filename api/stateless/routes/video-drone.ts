/*
 * TAK.NZ: fork-only route, see api/stateless/lib/video-drone.ts
 */
import Schema from '@openaddresses/batch-schema';
import Err from '@openaddresses/batch-error';
import { Type } from '@sinclair/typebox';
import Auth from '../../common/auth.js';
import { featureToCot } from '../../common/detail-extensions.js';
import { StandardResponse } from '../../common/types.js';
import VideoServiceControl, { ProtocolPopulation } from '../lib/control/video-service.js';
import { DronePositionBody, droneFeature } from '../lib/video-drone.js';
import type { DroneLease } from '../lib/video-drone.js';
import type ConfigStateless from '../config.js';

/**
 * A position arrives every second, and looking a lease up asks the media server and, for a shared
 * lease, TAK Server. What was found is used again for this long
 */
export const DRONE_LEASE_CACHE_MS = 30_000;

export default async function router(schema: Schema, config: ConfigStateless) {
    const videoControl = new VideoServiceControl(config);
    const cache = new Map<string, { lease: DroneLease, until: number }>();

    async function droneLease(id: number, username: string, admin: boolean): Promise<DroneLease> {
        const key = `${id}:${username}`;
        const now = Date.now();
        const cached = cache.get(key);
        if (cached && cached.until > now) return cached.lease;

        for (const [other, entry] of cache) {
            if (entry.until <= now) cache.delete(other);
        }

        const lease = await videoControl.from(id, { username, admin, write: true });
        if (!lease.channel) throw new Err(400, null, 'The lease has no channel to show the drone to');
        if (lease.expiration && new Date(lease.expiration).getTime() <= now) {
            throw new Err(400, null, 'The lease has expired');
        }

        const protocols = await videoControl.protocols(lease, ProtocolPopulation.READ);
        // RTSP is what ATAK, WinTAK and iTAK play natively, as for Go Live (app: shareUrl())
        const protocol = protocols.rtsps || protocols.rtsp || protocols.hls || protocols.webrtc;

        const found: DroneLease = {
            path: lease.path,
            name: lease.name,
            channel: lease.channel,
            url: protocol?.url,
        };
        cache.set(key, { lease: found, until: now + DRONE_LEASE_CACHE_MS });
        return found;
    }

    await schema.post('/video/lease/:lease/drone', {
        name: 'Submit Drone Position',
        group: 'VideoLease',
        description: `
            Put the drone whose video is relayed into a lease on the map of the lease's channel.
            The marker is sent over the caller's own TAK Server connection. Call it about once a
            second while the drone's position is known: the marker goes stale without it.
        `,
        params: Type.Object({
            lease: Type.Integer(),
        }),
        body: DronePositionBody,
        res: StandardResponse,
        security: Auth.security(),
    }, async (req, res) => {
        try {
            const user = await Auth.as_user(config, req);
            const lease = await droneLease(req.params.lease, user.email, user.is_admin());

            await config.hub.submitCots({
                connection: user.email,
                cots: [await featureToCot(droneFeature(lease, req.body))],
                ensureProfile: true,
                // TAK Server does not send a marker back to who sent it, so the caller's maps get it here
                broadcast: true,
            });

            res.json({
                status: 200,
                message: 'Drone position submitted',
            });
        } catch (err) {
            Err.respond(err, res);
        }
    });
}

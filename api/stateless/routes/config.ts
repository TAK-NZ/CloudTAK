import { Type, Static } from '@sinclair/typebox';
import Schema from '@openaddresses/batch-schema';
import ProfileControl, { DefaultUnits } from '../lib/control/profile.js';
import ScimControl from '../lib/control/scim.js';
import Err from '@openaddresses/batch-error';
import Auth from '../../common/auth.js';
import type ConfigStateless from '../config.js';
import { FullConfig } from '../../common/types.js';
import { CoordinateSystem, coordinateSystems, isCoordinateMode } from '../../common/coordinate-systems.js';
import { CustomRoles, customRoles } from '../../common/custom-roles.js';
import { isTimeZone } from '../../common/time-zone.js';
import { PublicConfigKeys, UserConfigKeys, GeofenceConfigKeys } from '../../common/defaults.js';
import { Basemap_Type } from '../../common/enums.js';
import { resetWebSessionHours } from '../../common/session-lifetime.js';
import { vpcAddresses } from '../lib/aws/lambda.js';
import process from 'node:process';
import { SettingControl } from '../../common/control/admin.js';
import BasemapControl from '../lib/control/basemap.js';

export default async function router(schema: Schema, config: ConfigStateless) {
    const basemapControl = new BasemapControl(config);
    const settingControl = new SettingControl(config);
    const profileControl = new ProfileControl(config);
    const scimControl = new ScimControl(config);

    await schema.get('/config', {
        security: Auth.security({ optional: true }),
        name: 'Get Config',
        group: 'Config',
        description: 'Get Config',
        query: Type.Object({
            keys: Type.String(),
        }),
        res: Type.Partial(FullConfig),
    }, async (req, res) => {
        try {
            const keys = (req.query.keys || '').split(',') as (keyof Static<typeof FullConfig>)[];
            if (!keys.every(k => (PublicConfigKeys as readonly string[]).includes(k))) {
                if (keys.every(k => (PublicConfigKeys as readonly string[]).includes(k) || (UserConfigKeys as readonly string[]).includes(k))) {
                    await Auth.as_user(config, req);
                } else {
                    await Auth.as_user(config, req, { admin: true });
                }
            }

            res.json(await config.models.Setting.typedKeys(keys));
        } catch (err) {
            Err.respond(err, res);
        }
    });

    await schema.put('/config', {
        name: 'Update Config',
        group: 'Config',
        description: 'Update Config Key/Values',
        body: Type.Partial(FullConfig),
        res: Type.Partial(FullConfig),
        security: Auth.security({ admin: true }),
    }, async (req, res) => {
        try {
            const updatedKeys = Object.keys(req.body) as (keyof Static<typeof FullConfig>)[];
            const refreshGeofence = updatedKeys.some(key => GeofenceConfigKeys.has(key));

            const groups = updatedKeys.some(key => key === 'scim::enabled' || key.startsWith('scim::group::'))
                ? await scimControl.groupState()
                : undefined;

            if (req.body['login::token::expiry'] !== undefined || req.body['login::refresh::expiry'] !== undefined) {
                const expiry = await config.models.Setting.typedMany({
                    'login::token::expiry': 192,
                    'login::refresh::expiry': 720,
                });

                const token = req.body['login::token::expiry'] ?? expiry['login::token::expiry'];
                const refresh = req.body['login::refresh::expiry'] ?? expiry['login::refresh::expiry'];

                if (token > refresh) {
                    throw new Err(400, null, 'Login token lifetime cannot exceed the refresh token lifetime');
                }
            }

            const timeZone = req.body['display::time_zone'];
            if (timeZone !== undefined && !isTimeZone(timeZone)) {
                throw new Err(400, null, `Unknown time zone: ${timeZone}`);
            }
            const coordinate = req.body['display::coordinate'];
            if (coordinate !== undefined && !isCoordinateMode(coordinate)) {
                throw new Err(400, null, `Unknown coordinate format: ${coordinate}`);
            }

            if (req.body['map::basemap'] !== undefined && req.body['map::basemap'] !== null) {
                let basemap;
                try {
                    basemap = await basemapControl.fromUnchecked(req.body['map::basemap']);
                } catch (err) {
                    throw new Err(400, err instanceof Error ? err : new Error(String(err)), `Default Basemap (${req.body['map::basemap']}) does not exist`);
                }

                if (basemap.username || basemap.overlay || basemap.hidden) {
                    throw new Err(400, null, 'Default Basemap must be a visible, non-overlay Server Basemap');
                }
            }

            const terrainByBasemap = req.body['map::terrain::by-basemap'];
            if (terrainByBasemap !== undefined && terrainByBasemap !== null) {
                for (const [key, terrainId] of Object.entries(terrainByBasemap)) {
                    if (!/^[1-9][0-9]*$/.test(key)) {
                        throw new Err(400, null, `Terrain mapping key "${key}" is not a Basemap ID`);
                    }
                    if (Number(key) === terrainId) {
                        throw new Err(400, null, `Basemap ${key} cannot be its own terrain`);
                    }
                    let basemap;
                    let terrain;
                    try {
                        basemap = await basemapControl.fromUnchecked(Number(key));
                    } catch (err) {
                        throw new Err(400, err instanceof Error ? err : new Error(String(err)), `Basemap (${key}) does not exist`);
                    }
                    try {
                        terrain = await basemapControl.fromUnchecked(terrainId);
                    } catch (err) {
                        throw new Err(400, err instanceof Error ? err : new Error(String(err)), `Terrain Basemap (${terrainId}) does not exist`);
                    }
                    // The setting is server wide and readable by every user
                    if (basemap.username || terrain.username) {
                        throw new Err(400, null, 'Terrain mappings must use Server Basemaps');
                    }
                    if (terrain.type !== Basemap_Type.TERRAIN) {
                        throw new Err(400, null, `Terrain Basemap (${terrainId}) must have the raster-dem type`);
                    }
                }
            }
            if (req.body['map::basemap::favs'] !== undefined && req.body['map::basemap::favs'] !== null) {
                for (const fav of req.body['map::basemap::favs']) {
                    let basemap;
                    try {
                        basemap = await basemapControl.fromUnchecked(fav.id);
                    } catch (err) {
                        throw new Err(400, err instanceof Error ? err : new Error(String(err)), `Favourite Basemap (${fav.id}) does not exist`);
                    }

                    if (basemap.username || basemap.overlay || basemap.hidden) {
                        throw new Err(400, null, 'Favourite Basemaps must be visible, non-overlay Server Basemaps');
                    }
                }
            }

            const final: Partial<Static<typeof FullConfig>> = {};
            (await Promise.allSettled(updatedKeys.map(async (key) => {
                if (req.body[key] === null) {
                    await config.models.Setting.delete(key);
                    return { key, value: null };
                }

                await config.models.Setting.typedSet(key, req.body[key] as Static<typeof FullConfig>[typeof key]);

                return {
                    key,
                    value: req.body[key],
                };
            }))).forEach((k) => {
                if (k.status === 'rejected') return;
                return final[k.value.key as keyof Static<typeof FullConfig>] = k.value.value as never;
            });

            if (updatedKeys.includes('login::web::expiry')) resetWebSessionHours();
            if (refreshGeofence) {
                await config.hub.geofenceRefresh();
            }

            if (groups !== undefined && await scimControl.groupState() !== groups) {
                await config.hub.groupSync().catch((err) => {
                    console.error('not ok - failed to sync TAK Server Groups:', err);
                });
            }

            res.json(final);
        } catch (err) {
            Err.respond(err, res);
        }
    });

    await schema.get('/config/display', {
        name: 'Default Display Config',
        group: 'Config',
        description: 'Return Default Display Config',
        res: DefaultUnits,
        security: Auth.security(),
    }, async (req, res) => {
        try {
            res.json(await profileControl.defaultUnits());
        } catch (err) {
            Err.respond(err, res);
        }
    });

    await schema.get('/config/coordinate-systems', {
        name: 'Coordinate Systems',
        group: 'Config',
        description: 'Additional coordinate reference systems offered next to the built-in coordinate formats',
        res: Type.Object({
            crs: Type.Array(CoordinateSystem),
        }),
        security: Auth.security(),
    }, async (req, res) => {
        try {
            await Auth.as_user(config, req);
            res.json({ crs: coordinateSystems() });
        } catch (err) {
            Err.respond(err, res);
        }
    });

    await schema.get('/config/roles', {
        name: 'Custom Roles',
        group: 'Config',
        description: 'Roles offered next to the built-in TAK roles',
        res: CustomRoles,
        security: Auth.security(),
    }, async (req, res) => {
        try {
            await Auth.as_user(config, req);
            res.json(customRoles());
        } catch (err) {
            Err.respond(err, res);
        }
    });

    await schema.get('/config/login', {
        security: [],
        name: 'Login Config',
        group: 'Config',
        description: 'Return Login Config',
        res: Type.Object({
            name: Type.Optional(Type.String()),
            logo: Type.Optional(Type.String()),
            signup: Type.Optional(Type.String()),
            forgot: Type.Optional(Type.String()),
            username: Type.String({
                default: 'Username or Email',
            }),
            brand: Type.Object({
                enabled: Type.String({
                    description: 'Enable Custom Branding on Login Page',
                    enum: ['default', 'enabled', 'disabled'],
                }),
                logo: Type.Optional(Type.String({
                    description: 'Brand Logo Data',
                })),
            }),
            background: Type.Object({
                enabled: Type.Boolean({
                    description: 'Enable or Disable Custom Background on Login Page',
                }),
                color: Type.Optional(Type.String()),
            }),
        }),
    }, async (req, res) => {
        try {
            const keys = [
                'login::name',
                'login::logo',
                'login::signup',
                'login::forgot',
                'login::username',
                'login::brand::enabled',
                'login::brand::logo',
                'login::background::enabled',
                'login::background::color',
            ];

            const final: Record<string, string> = {};
            (await Promise.allSettled(keys.map((key) => {
                return settingControl.fromUnchecked(key);
            }))).forEach((k) => {
                if (k.status === 'rejected') return;
                return final[k.value.key.replace('login::', '')] = String(k.value.value);
            });

            res.json({
                name: final.name || 'CloudTAK',
                logo: final.logo,
                signup: final.signup,
                forgot: final.forgot,
                username: final.username || 'Username or Email',
                brand: {
                    enabled: final['brand::enabled'] || 'default',
                    logo: final['brand::logo'],
                },
                background: {
                    enabled: final['background::enabled'] === 'true' ? true : false,
                    color: final['background::color'] || undefined,
                },
            });
        } catch (err) {
            Err.respond(err, res);
        }
    });

    await schema.get('/config/tiles', {
        security: [],
        name: 'Tile Config',
        group: 'Config',
        description: 'Return Tile Config',
        res: Type.Object({
            url: Type.String(),
        }),
    }, async (req, res) => {
        try {
            res.json({
                url: config.PMTILES_URL,
            });
        } catch (err) {
            Err.respond(err, res);
        }
    });

    await schema.get('/config/layer', {
        name: 'Layer Config',
        group: 'Config',
        description: 'Deployment settings that apply to every Layer - webhook base URL, incoming email domain and VPC egress',
        res: Type.Object({
            webhooks: Type.Object({
                url: Type.String({ description: 'Base URL that incoming Layer Webhooks are served from' }),
            }),
            email: Type.Object({
                domain: Type.String({ description: 'Domain that incoming Layer Email is addressed to' }),
            }),
            vpc: Type.Object({
                enabled: Type.Boolean({ description: 'Layers can be attached to the private VPC subnets' }),
                addresses: Type.Array(Type.String(), { description: 'Static egress addresses used by VPC attached Layers' }),
            }),
        }),
        security: Auth.security(),
    }, async (req, res) => {
        try {
            res.json({
                webhooks: { url: config.WEBHOOKS_URL },
                email: { domain: config.MAIL_DOMAIN },
                vpc: {
                    enabled: !!(process.env.ETLSecurityGroup && process.env.SubnetPrivateA && process.env.SubnetPrivateB),
                    addresses: vpcAddresses(),
                },
            });
        } catch (err) {
            Err.respond(err, res);
        }
    });
    await schema.get('/config/channels', {
        name: 'Channel Config',
        group: 'Config',
        description: 'Return the separator that turns channel names into a folder hierarchy',
        res: Type.Object({
            separator: Type.String(),
        }),
        security: Auth.security(),
    }, async (req, res) => {
        try {
            await Auth.as_user(config, req);
            res.json({
                separator: config.channelFolderSeparator,
            });
        } catch (err) {
            Err.respond(err, res);
        }
    });
}

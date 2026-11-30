# Amazon Location tile sources

Tile sources behind the style files in this folder. Zoom ranges, tile sizes and formats were measured by
requesting tiles from the live service. AWS publishes none of them in the style descriptors, and the
descriptor values for some are wrong (see the DEM row).

Tile URL pattern: `https://maps.geo.<region>.api.aws/v2/tiles/<source>/{z}/{x}/{y}?key=<key>`.
Use Sydney (`ap-southeast-2`) or Oregon (`us-west-2`). Auckland is not available. A key only works in the
region it was created in, so use a key from the same region as the URL.

| Source | CloudTAK type | Min zoom | Max zoom | Tile size | Format | Used by |
|---|---|---|---|---|---|---|
| `vector.basemap` | `vector` | 0 | 17 | 512 | `mvt` | Standard, Monochrome, Hybrid overlay, 3D buildings overlay |
| `vector.traffic` | `vector` | 0 | 17 | 512 | `mvt` | Traffic All and Traffic Congestion overlays |
| `raster.satellite` | `raster` | 0 | 19 | 512 | `jpeg` | Satellite basemap, under the Hybrid overlay |
| `raster.dem` | `raster-dem` | 0 | 14 (see below) | 512 | `png` | `__terrain__` hillshade layer in Standard and Monochrome, and 3D terrain |

## Notes per source

- **`vector.basemap`.** Requests above zoom 17 are rejected with a 400. Source layers: `boundaries`,
  `buildings`, `earth`, `landuse`, `places`, `pois`, `roads`, `water`. Adding `?additional-features=Hillshade`
  to the URL adds a `hillshade` source layer of shadow polygons. These styles do not use it, because they
  draw hillshade from `raster.dem` instead.
- **`vector.traffic`.** Same zoom limit as `vector.basemap`. Where there is no traffic data the service
  answers 200 with an empty body, so empty tiles are normal. The traffic style layers start at zoom 8.
  Source layers: `traffic_flow`, `traffic_incidents`.
- **`raster.satellite`.** Requests above zoom 19 are rejected with a 400. Tiles are 512 x 512 JPEG.
- **`raster.dem`.**
  - The service accepts zoom 0 to 20, but the data stops adding detail around zoom 13. Tiles from zoom 14
    up are the lower zoom stretched (measured over Mount Rainier, which has 10 m US data. Elsewhere the
    real detail may stop a zoom or two lower). Set Max Zoom to 14 so MapLibre overzooms instead of
    requesting identical tiles.
  - Tiles are 512 x 512, although the style descriptor says 256. Use Tile Size 512.
  - Encoding is `mapbox`. The descriptor sets none, and MapLibre's default is `mapbox`. Sea level decodes
    to 0 m, and Mount Everest to about 5,300 to 5,900 m in the zoom 9 tile.

## Overlay slot

The Standard and Monochrome styles tag `water_ocean` (the last ocean fill) as the `ocean` slot
(`cloudtak:slot`, position `above`). An overlay that asks for that slot, such as Seascape, is drawn directly above
it, under the piers, buildings, roads and labels. `scripts/migrate-aws-style.mjs` adds the tag. See
`docs/OVERLAY-SLOTS.md`.

## Sprites

The style layers name their icons as `<sprite ID>:<image>`. The sprites are registered in
`app/src/stores/map.ts`, so the basemap's own Sprite URL and Sprite ID fields can stay empty. The sprite
host is in Sydney even when the tiles come from `us-west-2`, so `https://maps.geo.ap-southeast-2.api.aws` must be
in `CLOUDTAK_TILE_ORIGINS`. It needs no key.

Sprite URL: `https://maps.geo.ap-southeast-2.api.aws/v2/styles/4_1_0-beta_1/<Style>/<Scheme>/Default/sprites/sprites`
(no `.json` or `.png` ending).

| Style file | Sprite ID | `<Style>` / `<Scheme>` in the URL |
|---|---|---|
| `AWS_Standard_Light_CDN.migrated.json` | `aws-standard-light` | `Standard` / `Light` |
| `AWS_Standard_Dark_CDN.migrated.json` | `aws-standard-dark` | `Standard` / `Dark` |
| `AWS_Monochrome_Light_CDN.migrated.json` | `aws-monochrome-light` | `Monochrome` / `Light` |
| `AWS_Monochrome_Dark_CDN.migrated.json` | `aws-monochrome-dark` | `Monochrome` / `Dark` |
| `AWS_Hybrid_Light_Overlay_CDN.migrated.json` | `aws-hybrid-light` | `Hybrid` / `Light` |
| `AWS_Hybrid_Dark_Overlay_CDN.migrated.json` | `aws-hybrid-dark` | `Hybrid` / `Dark` |
| `AWS_Traffic_{All,Congestion}_Light_Overlay_CDN.migrated.json` | `aws-standard-light` | `Standard` / `Light` (one icon) |
| `AWS_Traffic_{All,Congestion}_Dark_Overlay_CDN.migrated.json` | `aws-standard-dark` | `Standard` / `Dark` (one icon) |
| `AWS_Buildings_3D_Overlay.json` | none | no icons |

If a basemap's Sprite URL and ID are set to an ID that is already registered here, the built-in sprite is
used and the console warns about the different URL. Make sure the Light and Dark basemaps each use their own
scheme in the URL.

## Style files

| File | Source | Notes |
|---|---|---|
| `AWS_Standard_{Light,Dark}_CDN.migrated.json` | `vector.basemap` | Basemap. Hillshade layer on `__terrain__` |
| `AWS_Monochrome_{Light,Dark}_CDN.migrated.json` | `vector.basemap` | Basemap. Hillshade layer on `__terrain__` |
| `AWS_Hybrid_{Light,Dark}_Overlay_CDN.migrated.json` | `vector.basemap` | Overlay for the satellite basemap |
| `AWS_Buildings_3D_Overlay.json` | `vector.basemap` | Overlay, buildings from zoom 15 |
| `AWS_Traffic_All_{Light,Dark}_Overlay_CDN.migrated.json` | `vector.traffic` | Overlay |
| `AWS_Traffic_Congestion_{Light,Dark}_Overlay_CDN.migrated.json` | `vector.traffic` | Overlay |

See `docs/AWS-LOCATION-BASEMAP.md` for how to create each basemap, and `docs/BASEMAP-SPRITE-TERRAIN.md`
for the sprite and DEM settings.

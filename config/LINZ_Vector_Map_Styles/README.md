# LINZ Basemaps tile sources

Tile sources behind the style files in this folder. Zoom ranges, tile sizes and formats come from the
LINZ TileJSON documents and from requesting tiles from the live service.

LINZ Basemaps needs an API key: add `?api=<key>` to the URL. Data is licensed CC BY 4.0.

| Source | CloudTAK type | Min zoom | Max zoom | Tile size | Format | Used by |
|---|---|---|---|---|---|---|
| Topographic V2 vector | `vector` | 0 | 15 | 512 | `mvt` | All three style files |
| Elevation (DEM) | `raster-dem` | 0 | 16 (see below) | 256 | `png` | `__terrain__` hillshade layer, and 3D terrain |

## Topographic V2 vector

- URL: `https://basemaps.linz.govt.nz/v1/tiles/topographic-v2/WebMercatorQuad/{z}/{x}/{y}.pbf?api=<key>`
- The TileJSON sets `maxzoom` 15 and no `minzoom` (so 0). Tiles above zoom 15 come back as HTTP 204 with no
  body, so higher map zooms need MapLibre to overzoom.
- The TileJSON does not state a tile size. 512 is the MapLibre default for vector tiles and what the
  CloudTAK basemap records use.
- Tiles are gzip-compressed Mapbox Vector Tiles. The `.pbf` ending is the same format as `mvt`.
- Source layers used by the styles: `addresses`, `aerialways`, `boundaries`, `buildings`, `contours`,
  `dam_lines`, `ferries`, `land`, `parcel_boundaries`, `pier_lines`, `place_labels`, `pois`,
  `public_transport`, `sites`, `street_polygons`, `streets`, `water_lines`, `water_polygons`.
  `LINZ_ContourLines_CDN.migrated.json` uses only `contours`.

## Elevation (DEM)

- URL: `https://basemaps.linz.govt.nz/v1/tiles/elevation/WebMercatorQuad/{z}/{x}/{y}.png?api=<key>&pipeline=terrain-rgb`
- The TileJSON's default tile URL is a `.webp` one without `pipeline`. The CloudTAK record uses
  `pipeline=terrain-rgb` with `.png`, which gives Terrain-RGB tiles that MapLibre can decode as `mapbox`.
- The TileJSON does not state zoom limits. Tiles are served up to zoom 20. Comparing each tile with its parent
  stretched to the same size, the difference drops below 1 m by zoom 13 and under 0.5 m by zoom 14, then
  stays small. The CloudTAK record uses 0 to 16.
- Tiles are 256 x 256. Encoding is `mapbox`. Elevations decode to plausible values (1,300 to 2,050 m
  around Mount Ruapehu).

## Overlay slot

`LINZ_Topographic_V2_Hillshade_CDN.migrated.json` and `LINZ_Topolite_V2_Hillshade_CDN.migrated.json` tag `Landcover-Sand`, their first land layer, as the `ocean` slot
with position `below`. LINZ draws land on top of a sea-coloured background, so an overlay that asks for the slot,
such as Seascape, is drawn under all land layers. See `docs/OVERLAY-SLOTS.md`.

## Sprites

Icons, fill patterns and line patterns in the style layers are named `linz-topographic:<image>`. The sprite is
registered in `app/src/stores/map.ts`, so the basemap's own Sprite URL and Sprite ID fields can stay empty.
`https://basemaps.linz.govt.nz` must be in `CLOUDTAK_TILE_ORIGINS`. The sprite needs no key.

| Sprite ID | Sprite URL | Used by |
|---|---|---|
| `linz-topographic` | `https://basemaps.linz.govt.nz/v1/sprites/topographic` | `LINZ_Topographic_V2_Hillshade_CDN.migrated.json` and `LINZ_Topolite_V2_Hillshade_CDN.migrated.json` (icons and patterns), `LINZ_Overlay_CDN.migrated.json` (icons and a pattern) |

`LINZ_ContourLines_CDN.migrated.json` uses no sprite.

## Style files

| File | Source | Notes |
|---|---|---|
| `LINZ_Topographic_V2_Hillshade_CDN.migrated.json` | Topographic V2 vector | Full basemap, with a `hillshade` layer on `__terrain__` |
| `LINZ_Topolite_V2_Hillshade_CDN.migrated.json` | Topographic V2 vector | Lighter full basemap (121 layers), with a `hillshade` layer on `__terrain__` |
| `LINZ_Overlay_CDN.migrated.json` | Topographic V2 vector | Mostly symbols (labels, POIs) and lines, with few fills, for use over another basemap |
| `LINZ_ContourLines_CDN.migrated.json` | Topographic V2 vector | Contour lines only |

Topolite V2 is LINZ's lighter version of the same data, so it uses the same source, sprite and DEM. LINZ draws its
hillshade from pre-rendered raster tiles, which a CloudTAK basemap cannot carry (one tile source per basemap), so
the file uses a `hillshade` layer on the DEM assigned to the basemap instead. It does nothing until a DEM is
assigned.

To regenerate Topolite V2, or convert another LINZ style, run
`LINZ_API_KEY=<key> node scripts/migrate-linz-style.mjs topolite-v2 > <file>`. LINZ also publishes its styles for
the `NZTM2000Quad` tile matrix. MapLibre only draws Web Mercator, so the script always asks for `WebMercatorQuad`.

Style layers set `minzoom` and `maxzoom` up to 24, so their detail past zoom 15 is overzoomed vector data.

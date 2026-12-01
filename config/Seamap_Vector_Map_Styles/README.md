# Open Waters tile sources

Tile sources behind the style files in this folder. Zoom ranges come from the Open Waters TileJSON
documents and from requesting tiles. Neither service needs a key. See `docs/OPEN-WATERS-OVERLAYS.md`
for the data limits and how to add the overlays. Not for navigational use.

| Source | CloudTAK type | Min zoom | Max zoom | Tile size | Format | Used by |
|---|---|---|---|---|---|---|
| Seamap | `vector` | 0 | 14 | 512 | `mvt` | `Seamap_Overlay_CDN.migrated.json` |
| Seascape vector | `vector` | 4 | 15 | 512 | `mvt` | `Seascape_Overlay_CDN.migrated.json` |

## Seamap

- URL: `https://tiles.openwaters.io/seamap/{z}/{x}/{y}.pbf` (TileJSON: `https://tiles.openwaters.io/seamap/tiles.json`).
- Zoom 0 to 14 from the TileJSON. Tiles above zoom 14 come back as HTTP 204 with no body.
- Source layers: `land`, `light`, `sea_area`, `seamark`, `water`, `waterway`, `wetland`. The style uses the
  first four. Style layers start at zoom 6 and go up to 17.

## Seascape vector

- URL: `https://tiles.openwaters.io/seascape/{z}/{x}/{y}.pbf` (TileJSON: `https://tiles.openwaters.io/seascape/vector.json`).
- Zoom 4 to 15 from the TileJSON. Zoom 0 and zoom 16 and above answer 204 with no body. Style layers start at zoom 6.
- Source layers: `contours`, `soundings`, `depare`.
- The style draws only the `depare` polygons that carry a depth (`drval1`). Polygons without one are an
  "unsurveyed" shape, which in practice only covers lakes with no survey data, and the Open Waters style fills
  them blue with a dot pattern. The style leaves them out, so those lakes show the basemap's own water.

The TileJSON documents do not state a tile size. 512 is the MapLibre default for vector tiles, and is what
the Open Waters viewer uses.

## Overlay slot

`Seascape_Overlay_CDN.migrated.json` asks for the `ocean` slot (`cloudtak:place` on its `depth-areas` layer), so it
is drawn inside a basemap that provides that slot, above the ocean fill. `Seamap_Overlay_CDN.migrated.json` has no
tag and always draws above the basemap. See `docs/OVERLAY-SLOTS.md`.

## Sprites

Icons and fill patterns in the style layers are named `freenauticalchart:<image>`. The sprite is registered in
`app/src/stores/map.ts`, so the basemap's own Sprite URL and Sprite ID fields can stay empty.
`https://tiles.openwaters.io` must be in `CLOUDTAK_TILE_ORIGINS`. The sprite needs no key.

| Sprite ID | Sprite URL | Used by |
|---|---|---|
| `freenauticalchart` | `https://tiles.openwaters.io/seamap/sprites/freenauticalchart` | `Seamap_Overlay_CDN.migrated.json` (icons and patterns), `Seascape_Overlay_CDN.migrated.json` uses no sprite |

The `seamark:...` strings in the Seamap style are feature properties such as `seamark:light:colour`, not a
second sprite.

## Not used by these styles

Seascape also publishes a bathymetry DEM (`https://tiles.openwaters.io/seascape/{z}/{x}/{y}.webp`, zoom 0 to 18,
Terrarium encoding, 512 px tiles in the Open Waters viewer). The styles here leave out the depth shading and
hillshade that need it, because they are not meant to be drawn from the land DEM.

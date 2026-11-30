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

The TileJSON documents do not state a tile size. 512 is the MapLibre default for vector tiles, and is what
the Open Waters viewer uses.

## Not used by these styles

Seascape also publishes a bathymetry DEM (`https://tiles.openwaters.io/seascape/{z}/{x}/{y}.webp`, zoom 0 to 18,
Terrarium encoding, 512 px tiles in the Open Waters viewer). The styles here leave out the depth shading and
hillshade that need it, because they are not meant to be drawn from the land DEM.

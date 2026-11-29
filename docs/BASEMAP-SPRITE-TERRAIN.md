# Sprite and terrain per basemap

A vector basemap or overlay can name its own sprite sheet, and a basemap can name the elevation
(raster-dem) basemap that 3D terrain and hillshade use while it is shown. Both are set by a system
admin in the basemap editor, and neither needs a database migration.

## Sprite

Style layers draw icons from a MapLibre sprite sheet, with image names like `<spriteId>:bus`.
Without this feature a sprite has to be added to the style list in `app/src/stores/map.ts` and
shipped in a new build.

**Set it:** Basemaps & Overlays, edit the basemap, Advanced Options, **Map Resources** (vector type,
system admin only).

| Field | Value |
|-------|-------|
| Sprite URL | The sprite without its ending, for example `https://maps.geo.ap-southeast-2.api.aws/v2/styles/4_1_0-beta_1/Hybrid/Light/Default/sprites/sprites`. MapLibre adds `.json`, `.png` and the `@2x` variants. No query or fragment. |
| Sprite ID | The prefix the style uses, for example `aws-hybrid-light` for layers that say `aws-hybrid-light:bus`. Lowercase letters, numbers and hyphens, 40 characters at most. `default` is reserved. |

- **CSP:** the browser loads the sprite straight from its host, so the host must be in
  `CLOUDTAK_TILE_ORIGINS`. The API refuses a sprite whose host is not, with a message saying so.
- **Where it is stored:** in the basemap's existing `tilejson` column, as a JSON object next to any
  other fields: `{"sprite": "...", "spriteId": "..."}`. A basemap whose `tilejson` is a TileJSON URL
  cannot also carry a sprite; the editor says so. The API returns both fields in the overlay's TileJSON
  (`GET /api/profile/overlay`).
- **Who can set it:** only a system admin. Every user who sees the basemap loads that URL in their
  browser. A non-admin can still save a basemap whose sprite is unchanged.
- **When it loads:** `Overlay.init()` calls `ensureSprite()` (`app/src/utils/overlay-sprite.ts`) before
  it adds the layers, and waits for the images (10 seconds at most). A changed sprite URL or ID makes the
  overlay re-initialise through the usual `applyRecord()` path.
- **Built-in sprites keep working:** the sprites in `map.ts` (`linz-topographic`, `freenauticalchart`
  and the Amazon Location ones) are still registered at start. If a basemap names the same ID with the
  same URL nothing happens. With a different URL the built-in one wins and the console warns. The
  fallback can be dropped from `map.ts` once every basemap that needs one carries its own.
- **Image lookup:** `IconManager` leaves the images of any registered sprite to MapLibre, so no iconset
  request is made for them.
- Two basemaps can share a sprite ID as long as they use the same URL.

## Terrain

**Set it:** edit a server vector basemap, Advanced Options, Map Resources, **Terrain (DEM)**, and pick a
raster-dem basemap. Choosing none removes the assignment.

- **Where it is stored:** the server-wide setting `map::terrain::by-basemap`, a JSON object of
  `{"<basemap id>": <terrain basemap id>}`. Readable by every user, writable by admins through
  `PUT /api/config`. A basemap with no entry uses the default terrain (`map::terrain`) as before.
- **Rules the API enforces:** both basemaps exist and are server basemaps, the terrain is of type
  `raster-dem`, and a basemap is not its own terrain.
- **Deleting:** a terrain basemap that is assigned to another basemap cannot be deleted. Deleting a
  basemap removes its own assignment.
- **3D terrain:** while a basemap with an assignment is visible, `mapStore.syncTerrain()` points the
  terrain at that basemap's DEM. The 3D toggle still belongs to the user's raster-dem overlay, so 3D
  stays on or off as the user left it; only the source changes. Switching to a basemap without an
  assignment goes back to the overlay's own source.
- **Hillshade:** layers whose source is `__terrain__` use the DEM assigned to their own basemap. They
  are placed when the basemap loads, so a changed assignment applies after a reload.
- **Not covered:** the elevation readout (`api/stateless/lib/terrain.ts`) still uses the default terrain.
- **Delay:** clients cache config for up to 24 hours (`Config.sync()`), so another user can take a day
  to see a changed assignment. The editor reads the setting straight from the server.

## Files

| Area | Files |
|------|-------|
| API | `api/stateless/lib/basemap-sprite.ts`, `api/stateless/routes/basemap.ts`, `config.ts`, `profile-overlays.ts`, `api/common/types.ts`, `api/common/models/Setting.ts` |
| App | `app/src/utils/basemap-config.ts`, `overlay-sprite.ts`, `app/src/base/overlay-class.ts`, `app/src/stores/map.ts`, `app/src/stores/modules/icons.ts`, `app/src/components/CloudTAK/Menu/Basemaps/` |
| Tests | `api/test/basemap-sprite.test.ts`, `basemap-terrain-sprite.srv.test.ts`, `app/src/utils/basemap-config.spec.ts`, `overlay-sprite.spec.ts`, `app/src/base/overlay-terrain.spec.ts` |

`api/derived-types.d.ts` was edited by hand for the new fields (`spriteId`, `sprite` in the overlay
TileJSON, `map::terrain::by-basemap`); regenerate it from Test after deploying.

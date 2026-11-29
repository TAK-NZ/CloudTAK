# Amazon Location vector basemap

How to add the Amazon Location Service Standard map (`vector.basemap`) to CloudTAK as a basemap.
Amazon Location is available in Sydney (`ap-southeast-2`) and not in Auckland.

## Prerequisites

1. **An API key created in `ap-southeast-2`** that allows `geo-maps:GetTile`, with your CloudTAK
   domain as the allowed referrer. The key is part of the tile URL, so every user who sees the
   basemap can see it in their browser.
2. **`https://maps.geo.ap-southeast-2.api.aws` in `CLOUDTAK_TILE_ORIGINS`.** The browser loads the
   sprite directly from this host, and the Content-Security-Policy blocks it unless the origin is
   listed. The same entry lets the browser fetch tiles straight from AWS.
3. **A CloudTAK build that registers the `aws-standard-light` and `aws-standard-dark` sprites**
   (`app/src/stores/map.ts`, `app/src/stores/modules/icons.ts`).

## Create the basemap

Use **Admin > Overlays** (the basemap editor has no style editor).

| Field | Value |
|-------|-------|
| URL | `https://maps.geo.ap-southeast-2.api.aws/v2/tiles/vector.basemap/{z}/{x}/{y}?key=<key>` |
| Basemap / Overlay | Basemap |
| Type | `vector` |
| Format | `mvt` |
| MinZoom / MaxZoom | `0` / `17` |
| Tile Size | `512` |
| Attribution | `© AWS, © HERE` |
| Styles | contents of `config/AWS_Vector_Map_Styles/AWS_Standard_Light_CDN.migrated.json` or `AWS_Standard_Dark_CDN.migrated.json` |

## What the style files change

`scripts/migrate-aws-style.mjs` builds them from the Amazon Location style descriptor:

- `source` is set to a placeholder that CloudTAK replaces with the basemap id.
- `text-font` is `Open Sans Bold`, the only face CloudTAK declares.
- `icon-image` names are prefixed with `aws-standard-light:` or `aws-standard-dark:`, the sprite
  ids registered in `map.ts`. The prefix is added to each output of the expression, because a
  `zoom` step has to stay at the top level.
- The `background` layer is dropped. CloudTAK paints its own.

Regenerate with `node scripts/migrate-aws-style.mjs Standard Light ap-southeast-2 > <file>`.

## Sprite URLs

`https://maps.geo.ap-southeast-2.api.aws/v2/styles/4_1_0-beta_1/Standard/{Light|Dark}/Default/sprites/sprites`
(`.json`, `.png`, `@2x.json`, `@2x.png`). No key is needed. The `4_1_0-beta_1` path segment is
AWS's style version; if sprites stop loading, read the current value from the `sprite` field of
`https://maps.geo.ap-southeast-2.api.aws/v2/styles/Standard/descriptor`.

## Troubleshooting

| Symptom | Fix |
|---------|-----|
| POI icons and road shields are missing and the console shows CSP errors for `maps.geo...` | Add the origin to `CLOUDTAK_TILE_ORIGINS`, restart the API, hard-reload. |
| Console shows `GET /api/iconset/aws-standard-...` 404 | The running build predates the sprite registration. Redeploy. |
| Labels are bold only | Expected. See above. |

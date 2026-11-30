# Overlay slots

A basemap can mark a place in its own layer stack, and an overlay can ask to be drawn there. The first use is
Seascape, which replaces the ocean of the basemap under it.

Without a slot an overlay always draws above the whole basemap, so its opaque fills cover the basemap's
ferry lines, piers, bridges and water labels. A slot puts it inside the basemap, between the ocean surface and
everything drawn on it.

## How it works

Both sides are written in the style JSON as layer `metadata`, which MapLibre ignores:

| Side | Layer metadata | Meaning |
|---|---|---|
| Basemap | `"cloudtak:slot": "ocean"` and `"cloudtak:slot-position": "above"` or `"below"` | Overlays that ask for `ocean` go directly above (or below) this layer |
| Overlay | `"cloudtak:place": "ocean"` | This overlay wants the `ocean` slot. Put it on any one layer; the first tagged layer is used |

The basemap decides where the slot is:

- **`above` the last ocean fill** for a basemap that paints land as a background colour and water on top of it.
  Amazon Location Standard and Monochrome tag `water_ocean`.
- **`below` the first land layer** for a basemap that paints land on top of a water-coloured background.
  `LINZ_Topographic_V2_Hillshade` tags `Landcover-Sand`.

## What the client does

- A slotted overlay is drawn inside the visible basemap, directly beside the tagged layer.
  The code is `OverlayManager.applySlots()` in `app/src/base/overlay.ts`. It runs after every reorder, and does
  nothing when the layers are already in place.
- Several overlays can share a slot. They keep their usual order (`pos`, then id) inside it.
- If the visible basemap has no matching slot (a raster basemap, or a vector one that does not tag it), the
  overlay is drawn straight above the basemap, below the other overlays.
- The overlay stays in the overlay list with a **Slot: ocean** badge. It can still be switched off, but it
  cannot be dragged, because its place is decided by the basemap. Its place in the list is just above the
  basemap.
- To make an overlay an ordinary one again, remove the `cloudtak:place` tag from its style.

## Setting it up

1. Use the style files with the tags. A profile overlay keeps its own copy of the styles, so after changing a
   basemap's or overlay's styles, remove it and add it again (or select the basemap again) and reload.
2. For a new vector basemap, add the slot tag to its style. `scripts/migrate-aws-style.mjs` does this for the
   Amazon Location styles.
3. Add the overlay as usual. Nothing else needs configuring.

Slots are checked when the style is saved only as part of the normal MapLibre style validation, so a typo in
a slot name leaves the overlay in its fallback place without an error.

## Slot names

| Slot | Meaning | Used by |
|---|---|---|
| `ocean` | The ocean surface, under land features, roads and labels | Seascape |

Add more slots only when an overlay needs a different place.

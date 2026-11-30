# Visual reference manifest

These ten PNGs are migration copies of existing project references. Use them to recover visual direction from the checkout. They remain separate from the playable runtime, and the Pages MCP record stays text-only.

## Approved reference scope

- [Gameplay style](../assets/references/canal-ward-gameplay-style.png). Clean source render matching the owner-selected Canal Ward gameplay image. Reference for camera, materials, scale, weathering, and local lighting.
- [First Job opening illustration](../assets/references/first-job-nina-opening-art.png). Exact owner-supplied and accepted close-up of Nina pointing at the envelope. Approval covers this illustration. The detailed postcard layout remains open.
- [Story/Home direction](../assets/references/story-map-approved.png). Exact second screenshot the owner approved. Reference for the full-bleed winding dotted route, numbered nodes, district unlock on the path, and bottom navigation. Downward scroll stops at Mission 1. Artwork joins between tiles are seamless. See [Canal Ward Story production tiles](#canal-ward-story-production-tiles) for the accepted art and integration status.
- [Driving HUD](../assets/references/fullscreen-driving-hud.png). Approved full-screen driving direction with icon-led objective, damage, and five-star heat indicators.
- [Pause](../assets/references/pause-overlay.png). Accepted pause overlay over the full-screen driving view.
- [Success postcard](../assets/references/success-postcard.png). Approved success direction. The two actions are confirmed. Sample copy and amounts illustrate the layout.

## Supporting sources and provisional mockups

- [Story/Home backdrop](../assets/references/story-map-backdrop-source.png). Source illustration used in the approved Story/Home reference and as a style input for the production tiles.
- [Driving and pause backdrop](../assets/references/fullscreen-driving-backdrop-source.png). Source Canal Ward image used beneath the approved HUD and pause mockups.
- [Merged pre-job postcard](../assets/references/first-job-postcard-preview.png). Provisional mockup showing a speech bubble, the conditional teaching inset, and pink and marigold prominence. Exact layout and dialogue remain provisional.
- [Bonus briefing](../assets/references/bonus-postcard-back-to-success.png). Latest mockup showing the required Back to Success action. Sample copy and detailed layout remain provisional.

## Canal Ward Story production tiles

The owner asked for aligned road seams, mission buttons on the roads, and more distinct Chapter 1 tiles in chat `01a217f1-1f48-7e83-acab-30e85e2e4880`, turn `01a22c2d-c934-7442-bba7-2ea2444e0b03`, message `01a22c2d-c95e-7212-8808-7c98a6ac17a5`. The **Grand Theft Casual — Canal Ward Story Tile Art Implementer** produced the art using GPT-6.2 Sol High in chat `01a22c33-38f6-72c2-a6c4-97e1fdbbac29`, turn `01a22c34-4ad0-7a12-a1f3-8a6801d80e3e`.

The four contiguous tiles are listed below in top-to-bottom order. [01](../assets/ui/story/canal-ward-01.webp) (1,280 px), [02](../assets/ui/story/canal-ward-02.webp) (1,280 px), [03](../assets/ui/story/canal-ward-03.webp) (1,280 px), [04](../assets/ui/story/canal-ward-04.webp) (1,452 px). A single 394 px corridor from the 724×2172 source was rescaled uniformly to 960×5292 before color quantization changed RGB channels by at most two levels. The four exports are lossless sRGB WebP. Shared road endpoints are at x = 444, 597, and 401 px at the three seams. The [route data](../assets/ui/story/canal-ward-route.json) defines 25 road anchors and one gateway. Runtime draws the labels and controls and handles scroll motion.

Art independently accepted the production files and checked the 320 px and 390 px proofs. At desktop sizes, fine detail is softer from the uniform upscale. The assets are ready for Engineering integration. Story's downward scroll stops at Mission 1.

### Continuous guide generation

Built-in ImageGen, `transparent_background=false`. Selected output `exec-6fe10a9d-f69c-45aa-beee-d6abdd54a05c.png`. Inputs in order were the authored technical road layout used for generation, the [Story backdrop](../assets/references/story-map-backdrop-source.png), the [approved Story map](../assets/references/story-map-approved.png), and the [Canal Ward gameplay style reference](../assets/references/canal-ward-gameplay-style.png). The production files and route data above are the portable outputs.

```text
Use case: sketch-to-render. Write no text. Render a full-bleed 1:3 ultra-tall beautiful final game backdrop of a single place at maximum resolution. Image 1 is the exact projected layout to hold: preserve the central asphalt road's centerline shape and position, width and projected aspect in the picture, roughly 7% of the full canvas width and crossing both top and bottom edges. Ignore the placeholder colored boxes' appearance. The final area shown by the game will be only the central 50% of the width, so place distinctive landmarks right by the road where they will be seen. Image 2 is the direct style and detail target. Image 3 is mood and overhead camera only; ignore all overlay artwork. Image 4 defines game materials and richness. Render the EXACT layout of Image 1 in the high oblique orthographic roof-dominant miniature 3D style of Image 2. Replace all schematic materials. Bottom quarter: quiet residential streets and a compact warm corner auto garage. Third quarter down from the top: a shopfront quay bend with restrained coral awnings, a canal and short bridge with low lighted curbs. Second quarter from top: a substantial marina/service wharf beside the paved road on a narrow angular quay immediately accessible from adjacent city blocks, with small boats tucked nearby, boat yard and wet concrete. Upper quarter: denser art deco low- and mid-rise coastal buildings with limited cyan and pink practical light accents near the gateway. Deep blue teal water, believable cross streets and island boundaries, wet charcoal asphalt, subtle ordinary painted traffic stripes, physical stone curbs and sidewalk pavers, playful low coral roofs, palms, fine amber pools and reflections. Road stays visually open and simply connected through all distinct areas. Do not widen it, make large lateral deviations, or change its connecting edge positions. No split panels, perspective horizon, hard thematic boundaries, empty faded backdrop, sharp tiling repetition, blocks of flat colors, UI, dots, text, numbers, captions, watermark, cars or obstacles on the main road.
```

### Landmark edit

Built-in ImageGen, `transparent_background=false`. Selected output `exec-e2aca749-4f4f-4c82-b5a5-288f00969702.png`. Inputs in order were the selected continuous guide generation, the [Story backdrop](../assets/references/story-map-backdrop-source.png), and the [Canal Ward gameplay style reference](../assets/references/canal-ward-gameplay-style.png).

```text
Use case: precise-object-edit. Image 1 is the exact production map and only edit target; Images 2 and 3 support its existing illustration style. Preserve Image 1 as closely as possible, especially its actual projected road exactly from top to bottom, all central road coordinates, bends, camera angle, water, bridge, side streets, colors and scale. Keep the tall 1:3 full-bleed frame. The actual game crops away the outer 27% on both sides. Make only two local art edits so the important landmarks survive: replace the low house adjacent to the main road on the LEFT side near y=89% (around x=35% of the full frame) with a truly compact recognizable open-front repair garage in muted coral and dark teal, with a warmly illuminated door and evidence of a workshop visible at x=30–42%, angled to face down-screen. On the RIGHT side the original lower garage becomes a quiet standard single-story residential building with a wrap of palms to avoid duplicate garages. The large upper service wharf already has a vivid marine travel lift on the RIGHT near x=64%; keep the lift and put one whole small cream boat immediately next to it inside x=58–73%, preserving the industrial service buildings and marina mood. The existing gateway and storefronts, lower bridge, intricate amber-lit surfaces, dark teal canals, and precisely continuous asphalt stay as in Image 1 with no reframing, painting on the road, art borders, separators, characters prominently featured, unphysical geometry, text, UI, labels, route dots, pins, infographic or watermark.
```

## Provenance

The approval records are in **Grand Theft Casual — Art Director**, chat `01a21644-0bd0-7fa1-bc4a-48f0b061edf0`. The owner supplied Nina’s opening illustration in turn `01a216b3-84ab-7e80-8d86-fc6d3e50c19f` and selected Story map screenshot 2 in `01a21712-9f46-7ab0-bddb-99e8ccbf8bc1`. See `01a216f8-df2a-7762-bd97-7f4a7570404f` for screen structure and `01a2170a-be8d-7731-aedb-7ede150e94b1` for the HUD, pause, success, and bonus feedback. The paired source backdrops come from the existing Art Director renders.

**Migration Reference Assets Implementer** `01a21745-9e0d-75a1-aee5-01a4d67ab6b4`, `gpt-6.2-sol` Medium, copied the source PNGs byte for byte to `assets/references/`. Source and destination SHA-256 hashes, byte counts, and pixel dimensions matched for all ten pairs, and all copies decoded as PNGs. The Art Director independently verified the hashes, sizes, and PNG readability of all ten copies, totaling 25,871,133 bytes. The original drafting paths and temporary browser evidence have separate lifecycles. The [migration handoff](MIGRATION-HANDOFF.md#pages-and-visual-references) links the associated decision record.

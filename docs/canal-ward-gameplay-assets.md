# Canal Ward starter gameplay assets

See the [vehicle art workflow](vehicle-art-workflow.md) for producing and integrating a new car.

The reusable Canal Ward library contains three repeatable materials, five vehicle sprites across three vehicle designs, two buildings, and six props. The [main catalog](../assets/gameplay/canal-ward/catalog.json) indexes the sprites and links to the [road catalog](../assets/gameplay/canal-ward/roads/catalog.json). The catalogs give the shipped dimensions, footprints, pivots, orientation, repeat axes, and SHA-256 hashes.

The standalone library passed Art, Engineering, and PM verification. Pixi uses the orange City Hatchback PNG for the default car in all 21 normal Chapter 1 missions and replays on the shared 8080 LAN build. Engineering also verified the sprite in the local Pages package. The four integrated roadside PNGs are documented below. Remaining library PNGs are staged for composition. Pixi continues to use authored world geometry, cached generated textures, and shared drawing routines. Authored road, collision, and patrol data remain authoritative.

## Use in a composition

- **Scale and anchor.** All sixteen files are sRGB PNGs at **4 pixels per world unit**. Use the PNG dimensions divided by four for its visible size in world units. Align the catalog’s `pivotPx` to the authored world anchor. For a normalized sprite anchor, divide the pivot coordinates by their corresponding PNG dimensions.
- **Orientation.** World `+x` points east and `+y` points south. Vehicle sprites face east at zero radians. Building fronts face south. The palm and lamp project south from their ground anchors. Place the barricade with its long axis along `+x` and its striped face south, then rotate it for the closure.
- **Footprint and lighting.** Use the authored footprint for placement and collision. The visible sprite can project beyond it, as with the palm crown or building facade. Keep light spill, vehicle beams, and flashing patrol lights in separate effect layers.
- **Repeats.** Tile asphalt and pavers along both axes. Repeat the curb only along its local `x` axis, with paving on the north side and the road-facing bevel to the south in its source orientation. Rotate the strip as needed and clip the repeat to the authored edge.

## Packaged PNGs

- **Materials.** [Wet charcoal asphalt](../assets/gameplay/canal-ward/roads/asphalt-wet-charcoal.png), [sidewalk stone pavers](../assets/gameplay/canal-ward/roads/sidewalk-stone-pavers.png), [straight stone curb](../assets/gameplay/canal-ward/roads/curb-stone-straight.png).
- **Vehicles.** [Starter Coupe](../assets/gameplay/canal-ward/cars/starter-coupe.png), [patrol car](../assets/gameplay/canal-ward/cars/patrol.png), [City Hatchback](../assets/gameplay/canal-ward/cars/city-hatchback.png), [damaged City Hatchback](../assets/gameplay/canal-ward/cars/city-hatchback-damaged.png), [critical City Hatchback](../assets/gameplay/canal-ward/cars/city-hatchback-critical.png).
- **Buildings.** [Canal house](../assets/gameplay/canal-ward/buildings/canal-house.png), [neighborhood garage](../assets/gameplay/canal-ward/buildings/neighborhood-garage.png).
- **Props.** [Striped barricade](../assets/gameplay/canal-ward/props/striped-barricade.png), [street lamp](../assets/gameplay/canal-ward/props/street-lamp.png), [Canal palm](../assets/gameplay/canal-ward/props/canal-palm.png), [Mailbox](../assets/gameplay/canal-ward/props/mailbox.png), [Roadside bush](../assets/gameplay/canal-ward/props/roadside-bush.png), [Trash can](../assets/gameplay/canal-ward/props/trash-can.png).

## Selected built-in ImageGen prompts

For the original starter assets, attach the [Canal Ward gameplay style reference](../assets/references/canal-ward-gameplay-style.png) as **Image 1**. The City Hatchback uses its saved overhead reference directly. The prompts below are the selected generation prompts, saved verbatim. The catalogs govern the packaged sizes and footprints. The packaged paver tile uses a 6 × 6 grid, and the garage footprint is 52 × 32 world units.

The **Canal Ward Road and Curb Asset Implementer** (`01a218c8-6d29-7ac1-8805-55a3f871d031`, `gpt-6.2-sol` High) prepared the three road materials using periodic crops and seam blending. The **Canal Ward Vehicle, Building and Prop Sprite Implementer** (`01a218c8-af21-79c3-88a1-bac5b491e1d9`, `gpt-6.2-sol` High) sliced the cutouts, packaged their transparent alpha and padding, and recorded their pivots at the shared scale. The packaged barricade came from a multi-prop sheet. Separate generations supplied the street lamp and Canal palm.

### Asphalt

Generation `exec-3c2fa21b-47fc-48f4-9018-6624bf8bde48` · Opaque background

```text
Use case: style-transfer
Asset type: square repeatable asphalt surface bitmap for a top-down 2D driving game.
Image 1 is a direct style and material reference only. Transfer the wet charcoal road material in its darker, unlit straight street interior to a standalone texture. Create a new surface sample with none of the reference's street layout or objects.
Full-bleed square, exact straight-down orthographic camera, one flat level plane. Deep cool charcoal (near #252d33), wet dense urban asphalt with very fine compact aggregate, tiny non-directional irregularities and restrained diffuse damp sheen. Keep the aggregate perceptible at a 256 by 256 raster without becoming chunky. Crisp understated material rendering and fine weathering, as in the reference. Even dim cool ambient illumination, fairly uniform where the entire image meets itself. Every area must have the same useful level of texture: no large stains, patches, prominent cracks, pools, gradients, external shadows, or signatures that would form a visible pattern in a 2 by 2 repeat. Make opposite sides join naturally on both axes; treat both sets of opposite boundaries as interior points of the same material.
Only solid opaque asphalt is visible to all four corners. No paving, road markings or paint, water, lamp reflections, props, text, borders, framing, or embedded gameplay elements.
```

### Sidewalk pavers

Generation `exec-a18d5c61-3e4c-4f49-badb-61083a906809` · Opaque background

```text
Use case: style-transfer
Asset type: square repeatable sidewalk surface bitmap for a top-down 2D driving game.
Image 1 is a direct style and material reference only. Transfer the cool grey dressed stone sidewalk material from shaded areas in the Canal Ward reference into a new standalone surface sample. Take no street layout or other objects from it.
Full-bleed square, exact straight-down orthographic camera, plane perpendicular to camera, clean squared geometry. A regular edge-aligned grid of exactly eight square pavers across by eight square pavers down, oriented horizontally and vertically, with modestly narrow even joints. Place the crop along the center of identical-width joints, keeping block pitch even and the pattern aligned across repeat boundaries. Cool blue-grey charcoal stone, slightly lighter than adjacent wet charcoal asphalt, small fine mineral texture and mild tile-to-tile variation in muted tone. Restrained bevels and soft local contact shade in joints, crisp at game scale. Soft cool uniform ambient illumination, minimal highlights and no dramatic outdoor lighting. All grid cells should have similar visual weight with no exceptional stone or baked motif that stands out in 2 by 2 repeats.
Entire frame filled with opaque pavers. No curb edging, asphalt, lamp highlights, reflections of objects, water, stains spanning cells, props, text, borders, framing, or gameplay elements.
```

### Straight curb

Generation `exec-f041c289-2f81-4c90-8efa-28de4c3cedb7` · Transparent background

```text
Use case: style-transfer
Asset type: straight repeatable horizontal stone curb strip bitmap, compact top-down driving game geometry.
Image 1 is a direct style and material reference only. Transfer only the appearance of the slim beveled stone curb between paving and dark asphalt in the Canal Ward reference. The output is a new isolated straight curb material sample.
Exact straight-down orthographic camera. One single perfectly horizontal very long slim rectangular curb, long axis left to right, with the paver-facing edge at the top (north), the asphalt-facing worn shallow bevel along the bottom (south), and dim directional relief confined to that bevel. It is continuous and exits the image at left and right with open repeat ends: no caps, end cuts, or transparent padding at either end. Make a simple rhythm of evenly spaced straight vertical stone joints in cool muted blue-grey stone, fine mineral weathering, subtle variation. Use a centered thin horizontal strip so cropping a narrow section is straightforward. Its depth is roughly one sixth to one eighth of a block's length. Uniform cool diffuse ambient illumination, gentle slightly lighter lip and minimal shade, crisp geometry. Texture should read at 11 pixels of depth. Balance joint contrast and all stones for left-to-right repeat, without obvious highlight or dominant block. No sloping or wavy line, perspective, glow, background shadows, actual asphalt or sidewalk surface, other items, foliage, water, text, borders or framing. Preserve transparency above and below the straight curb.
```

### Canal house and neighborhood garage

Generation `exec-ae09c2a5-67b7-474a-b564-54d7c5b2f0e6` · Transparent background

```text
Use case: stylized-concept. Asset type: production raster gameplay building sprite cutouts for an original arcade driving game. Image 1 is the direct style-only reference. Match its crisp orthographic coastal-night miniature buildings with subtly weathered flat concrete, restrained highlights, exact sensible right angles, believable cool blue fill and small warm openings. Generate a transparent landscape sheet with exactly two complete widely separated self-contained building silhouettes, substantial transparent outer margin and central gutter. Use aligned orthographic top-down gameplay view: plan-view flat roof is dominant, only a short south/front façade visible below each roof toward screen bottom, vertical left/right boundaries without converging or diagonal axes. Front door base lies at the bottom of the projected silhouette. On the left, one compact residential 28 wide by 32 deep footprint, near-square pale warm-gray weathered stucco concrete roof on a muted coral-sand coastal home, low neat coping, a compact ventilation stack and two small subdued amber residential windows. On the right, one distinctly wider low neighborhood garage/storefront with nominal footprint 52 wide by 36 deep, cool slate-blue roof with worn low straight parapet and two grouped HVAC details, broad simple paneled garage bay and two small amber openings in a tan-gray façade. The wall is modest in vertical depth and both volumes share one consistent shading direction and relative scale. Everything is unbranded. No roads, land or paving, planters, exterior scenery, people, text, labels, checkerboard, huge warm pools, halos, dark exterior cast shadows or background color. Keep any contact shadow within a couple pixels at runtime. True transparent RGBA background, only these two full buildings, with no overlapping pixels between them.
```

### Starter Coupe and patrol car

Generation `exec-cea40d3f-704c-4115-9f94-10a464e589c8` · Transparent background

```text
Use case: stylized-concept. Asset type: production raster gameplay car sprite cutouts for an original arcade driving game. Image 1 is the direct style-only reference. Match its compact coastal-night miniature rendering, believable tight material highlights, cool ambient fill and geometric clarity. Generate a transparent horizontal sheet with exactly TWO widely separated complete cars, side by side, centered around 25% and 75% of the canvas with large clear transparent gutters and borders. Both are true straight-down orthographic viewed directly from above, NEITHER has a perspective view or visible side face, both oriented horizontally with their FRONT pointing RIGHT (east). At the left a hot pink #FF4FA7 compact Starter Coupe, slender 24:13 length-to-width silhouette, distinct curved sports coupe cabin, dark windshield and rear window, charcoal glazing, restrained molded bumpers and recognizable unlit headlamp housings. At the right a cool blue-and-ivory-white coastal police patrol sedan, 25:13 length-to-width, cool blue front and rear with pale roof and white door shoulders, unmistakable compact bar with red and blue lens plastics but switched off. Classically readable silhouettes with detail large enough for roughly 30px-long gameplay. Wheels mostly tucked, restrained body reflections, use clean precisely edged dark glass and at most subtle near-contact occlusion inside the silhouette. Transparent alpha substrate everywhere outside the two cars. No text, letters, numbers, badges, markings that resemble writing, labels, background, backdrop, checkerboard, road, water, cast shadows, motion trails, headlight beams or police glows. A polished original game sprite sheet, only these two full cars.
```

### City Hatchback

Generation `exec-0d53b75b-249e-4e74-b840-af6de91b8e62` · Transparent background

Attach the saved [City Hatchback overhead reference](../assets/references/vehicles/city-hatchback/city-hatchback-top-down.png) directly as **Image 1** for this built-in ImageGen prompt. The [catalog](../assets/gameplay/canal-ward/catalog.json) records the **90 × 54 px** PNG at **4 px per world unit**, with a **(45, 27) px** pivot and an east-facing nose at heading zero. The **84 × 46 px** visible silhouette fits the **21 × 12 world-unit** footprint without stretching. Art checked readability at **1.2** and **2.25 CSS px per world unit**. Engineering verified center, rotation, headlights, and shadow in Edge at both compact widths and on desktop, and checked the PNG in the local Pages package.

```text
Use case: precise-object-edit and background extraction. Produce one isolated production gameplay sprite of the exact original City Hatchback in Image 1. Image 1 is the identity source and edit target. Retain the instantly recognizable warm solid tangerine orange body, large undecorated upright orange roof, short blunt hood and tall squared-off hatch, thick graphite rear pillars and charcoal trapezoidal glazing, short round-corner white headlamp housings at the two front corners on the RIGHT, small red lamp housings at both rear corners on the LEFT, and small symmetrical orange side mirrors just behind the windshield. Keep the miniature 3D automotive material with subtle weathering and compact readable color blocks of the input; make lamp housings readable but turned off. Preserve the wide windshield, narrow squared rear hatch glass, front/rear distinction, and matching shapes on both sides of the longitudinal axis.

Keep this a perfectly horizontal east-facing true plan view shot with a perpendicular straight-down orthographic camera, centered in a wide canvas. The nose points strictly right, axle geometry is square, both longitudinal sides are bilaterally equal. Make a small, deliberate silhouette correction from the reference: gently broaden the body across its width while making the mirrors stubby and close to the doors. The car should look a little shorter and wider than the input, with the full bumper-to-bumper length about 1.75 to 1.80 times the full mirror-tip-to-mirror-tip width. The main body alone can be a little narrower than that, with mirrors visually projecting only a short amount. Keep roof, front windshield, hood, and hatch length balance consistent with the approved design. Include the entire car with ample transparent whitespace on all four sides, no crops. Crisp physical edge, true RGBA transparency immediately outside the physical silhouette. Remove the former studio background and its shadow completely, including edge matte and any alpha haze. No exterior cast shadow, contact shadow, road, background, checkerboard, scenery, text, graphics, license plates, halo, light beams, emitted light or exterior reflections. The car alone should read as an orange city hatchback at 25 by 14 display pixels.
```

### City Hatchback damage variants

Use the [clean production sprite](../assets/gameplay/canal-ward/cars/city-hatchback.png) as **Image 1**, the identity and edit target, and the [saved overhead reference](../assets/references/vehicles/city-hatchback/city-hatchback-top-down.png) as **Image 2** for front-end detail. Use built-in ImageGen with transparent RGBA. Register only the edited hood and front against the clean sprite. In these packaged variants every pixel with `x < 71` equals the clean PNG, preserving the roof, windshield, mirrors, and rear. Both variants share the **90 × 54 px** canvas, **(45, 27) px** pivot, **4 px/u** scale, and **21 × 12 u** footprint. The full silhouette stays within the **84 × 48 px** footprint envelope. The [catalog](../assets/gameplay/canal-ward/catalog.json) records the packaged PNG hashes. Art checked the variants on charcoal at compact widths of 320 and 390 pixels and on desktop.

Pixi selects clean at **3 pips**, [damaged](../assets/gameplay/canal-ward/cars/city-hatchback-damaged.png) at **2 pips**, and [critical](../assets/gameplay/canal-ward/cars/city-hatchback-critical.png) at **1 pip**. If the stage texture is unavailable, a procedural body reflects the condition. Animated hood smoke is a separate runtime effect. It starts after damage, grows denser as condition falls, and trails behind the car in motion. The PM verified the three stages at both compact widths and on desktop on the shared LAN server.

#### Damaged body at 2 pips

Generation `exec-cb83633f-c151-440f-85e3-9f698edb9ea3` · Transparent background

```text
Use case: precise-object-edit. Image 1 is the exact clean production sprite and the identity, proportions, orientation, and edit target. Image 2 is the same City Hatchback at higher resolution, solely a supporting source for the identity and front part shapes. Make one isolated transparent RGBA gameplay car. Render the original entire tangerine orange City Hatchback at increased resolution with exactly Image 1's true perpendicular 90 degree straight-down orthographic plan view, horizontal longitudinal axis, front pointing RIGHT / east, rear pointing LEFT / west. Keep its original short orange mirrors, charcoal cabin, dark glass, broad plain bright orange roof, charcoal rear pillars, red corner tail lamps, wheels and short squared rear, positioned and colored as in Image 1. Keep especially the exact roof and windshield contour at their original positions. Make the change entirely in the hood forward of the windshield and bumper at the RIGHT. Preserve the original width, wheelbase, center axis and silhouette of the unaffected car, even if the damaged front outline changes. One complete centered car, clean sharp physically occluded edge with abundant transparent padding, no crop. The drawing will appear at approximately 25 to 48 display pixels along the car. Render bold simple forms and enough contrast to read there. Retain the game miniature material and warm orange body. No smoke, soot haze, sparks, flames, glass particles outside the body, ambient bloom, beams, reflections on the background, road, scenery, lettering, checkerboard, cast shadow or outside contact shadow. True empty alpha beyond the physical silhouette. DAMAGE STATE: two pips. Keep its clearly original hood outline overall and preserve one intact white lamp housing, but render a large angular bright orange hood buckle immediately in front of and clearly separate from the windshield. A wide kinked dark metal crease with a restrained pale metal edge cuts across one part of the orange hood. On the lower-screen front corner, fold the bumper corner inward, shorten that corner slightly and recess/crack its white lens. The other side of the bumper and its upper-screen white lens remain mostly intact. The hood remains recognizably orange with readable angular planes. No fine scratch-only damage, no damage outside hood, front corner and bumper. The right end remains the front.
```

#### Critical body at 1 pip

Generation `exec-24429d53-0cc8-4598-a5d4-9a3cb67efe18` · Transparent background

```text
Use case: precise-object-edit. Image 1 is the exact clean production sprite and the identity, proportions, orientation, and edit target. Image 2 is the same City Hatchback at higher resolution, solely a supporting source for the identity and front part shapes. Make one isolated transparent RGBA gameplay car. Render the original entire tangerine orange City Hatchback at increased resolution with exactly Image 1's true perpendicular 90 degree straight-down orthographic plan view, horizontal longitudinal axis, front pointing RIGHT / east, rear pointing LEFT / west. Keep its original short orange mirrors, charcoal cabin, dark glass, broad plain bright orange roof, charcoal rear pillars, red corner tail lamps, wheels and short squared rear, positioned and colored as in Image 1. Keep especially the exact roof and windshield contour at their original positions. Make the change entirely in the hood forward of the windshield and bumper at the RIGHT. Preserve the original width, wheelbase, center axis and silhouette of the unaffected car, even if the damaged front outline changes. One complete centered car, clean sharp physically occluded edge with abundant transparent padding, no crop. The drawing will appear at approximately 25 to 48 display pixels along the car. Render bold simple forms and enough contrast to read there. Retain the game miniature material and warm orange body. No smoke, soot haze, sparks, flames, glass particles outside the body, ambient bloom, beams, reflections on the background, road, scenery, lettering, checkerboard, cast shadow or outside contact shadow. True empty alpha beyond the physical silhouette. DAMAGE STATE: one pip, severe and asymmetric. Crush the short front nose well rearward and pinch one front bumper corner much farther back than the other, creating a clearly crooked shortened RIGHT outline. Fold and collapse the orange hood into two large bent planes with a broad dark jagged metal fold wholly in front of the unchanged windscreen. The lower-screen front lens is broken back with a compact dark recess, one recognizable sliver of clear headlamp remains on the upper-screen front corner. A distorted dark steel bumper is physically folded inward in large asymmetrical pieces and stays attached. Use high-contrast warm orange bent planes and dark torn sheet-metal folds for legibility. Preserve an orange body around the severe collapse and leave the windshield and rearward portions exactly as seen in clean Image 1. No tiny scratches as substitute for shape change, no damage extending into cabin. The right end remains the front.
```

### Striped barricade

Generation `exec-321d3194-e574-431f-85c2-4a20e40cc1c4` · Transparent background

```text
Use case: stylized-concept. Create a production game prop atlas on genuine empty transparent alpha. Image 1 is direct style reference for ONLY tiny orthographic sprite geometry and material detail. Treat the assets in neutral cool studio illumination without the reference's environmental lighting. Draw three widely spaced hard-edged cutouts only, no background color or haze at all, with perfectly empty separations. The top-left is a coastal palm viewed almost straight down, a circular asymmetric spreading deep olive and teal-green leaf canopy, with a short visible trunk ending in an unadorned clean visible base near the bottom of the sprite. The top-right is a top-down outdoor post light with a short foreshortened dark teal metal pole and round physical footing, a small lens of amber-colored glass with the bulb switched off. The lower center is a small heavy horizontal construction barricade, low and foreshortened, two short steel feet, painted matte burnt yellow and charcoal warning stripes on south face. Render deliberate solid silhouettes with detailed self-occlusion. No text, markings other than the barricade stripes, luminous or emissive effects, ambient bloom, cast shadow, aura or translucency anywhere beyond the physical edges, ground contact plane, paper, road, local diffused pools, border, checkerboard or backdrop. Actual empty alpha outside each and every object. Preserve hard edge detail on transparency. Distinct compact game silhouettes readable around 25 CSS pixels.
```

### Street lamp

Generation `exec-bb497f1d-1921-461f-bc65-2657822b505a` · Transparent background

```text
Use case: stylized-concept. Asset type: ONE small reusable transparent raster game sprite of a Canal Ward coastal street lamp, isolated. Image 1 is the direct style-only reference. Match the small amber-topped outdoor street lamps beside the buildings in that image, their metal finish and overhead read. True orthographic camera directly overhead with just enough south reveal for a narrow stem and a tiny separate base to appear toward the screen bottom. Use a simple old coastal dark forged-metal post with a warm pale-amber globe at its top, like a nearly round pearl with a subtle dark metal rim, no glass rings, screws, or frontal spotlight housing. The globe is the top of a small street lamp housing, physically circular in plan view. At the far side of the globe include a subtle metal edge. Its visible pole segment is short and skinny (only about one globe diameter's displacement from the globe center to the base center), roughly vertical in the sprite; making a compact total outline under three globe diameters tall. Dark circular ground footing, smaller than the globe. Finely weathered, cool muted ambient fill, amber inside the globe only. Flat alpha beyond the sharp physical silhouette. NO glow, halo, contact patch, rays, glare, ground plane, cast shadow, scenic background, checkerboard, matte, photographic perspective, cast light or text. Center one whole cutout with generous space. Readable with a globe less than 4 screen pixels wide.
```

### Canal palm

Generation `exec-ae8f8868-a58f-476d-9e25-f0d951a4fb16` · Transparent background

```text
Use case: stylized-concept. Asset type: ONE reusable transparent raster game sprite, overhead Canal Ward palm tree. Image 1 is the direct style-only reference. Match the palm canopy shape and coastal nighttime miniature rendering in the reference. Exact orthographic true top-down scene, optical axis perpendicular to ground. Seen principally as a mostly circular compact radial broad coconut frond crown, eight primary branches believably alternating, organic uneven leaf silhouette with clean separations, dark blue-green and a few olive leaf-face highlights. The outer crown fills almost the whole silhouette, use subtle shaded overlap. A short foreshortened piece of ringed physical trunk and small natural cut-shaped foot can barely be seen beneath the lower half of the crown, near but not necessarily beyond the lowest frond. No garden, rock, planters, cast shadow, glows, matte, color haze, road, background scenery, text or checkerboard. Especially avoid a front view or a long fully visible trunk. Only solid physical pixels, actual transparent alpha beyond the crown, separated frond outlines and tiny physical trunk. Whole isolated centered object.
```

## Roadside props

These three Art-verified PNGs use transparent RGBA at **4 px per world unit** with centered ground pivots and clean margins. Use the [catalog](../assets/gameplay/canal-ward/catalog.json) for each authored footprint, pivot, and orientation. The footprint describes ground placement and is separate from the visible alpha bounds. Add ground shadows separately and use the [existing Canal palm](../assets/gameplay/canal-ward/props/canal-palm.png) for trees. Art verified the packaged sprites at compact and desktop scales.

The Canal palm, roadside bush, mailbox, and trash can render as roadside scenery in normal C1-01 on the shared port-8080 LAN build. The PM verified all four PNG responses matched the packaged files and checked the rendered scene at 320×568, 390×600, and 1200×800. Prop collision and reactions await direct owner authorization.

The selected built-in ImageGen calls used the [Canal Ward gameplay reference](../assets/references/canal-ward-gameplay-style.png) directly as style-only **Image 1**. The generated source filenames identify the selected calls.

#### Mailbox

Generation `exec-fb187ec7-86d1-4d6c-847b-23ddfbb32c1c.png` · Transparent background

```text
Use case: stylized-concept. Generate a single isolated production raster gameplay prop for an original top-down arcade driving game. Image 1 is a style-only direct reference. Match the cropped miniature clarity, subtly weathered but sharp materials, believable restrained shading and overhead geometry of that reference. Do not reproduce its environment or objects. Use an exactly vertical orthographic camera aimed perpendicular to the ground, north at page top and south at page bottom. The visible design must read as a whole distinct silhouette at about 7 to 22 screen pixels. Make the most important detail broad enough for that scale. Center the object itself for rotation and sliding, with generous true empty transparent margins. All shading confined to the physical body. True RGBA cutout with clean antialiased edges, no ground, scenery, environmental shadows, cast or contact shadow outside the object, cloud of tinted RGB or alpha, blooms, glow, matte, checkerboard, writing, graphics, captions, labels, or brand. Only one complete prop. Asset: a freestanding generic coastal civic curbside drop box seen directly from above. Its nominal footprint is 5 wide by 6 deep, rectangular, vertically oriented in the image, with softly rounded corners and a slightly rounded solid navy-slate/cool medium coastal blue enamel cap, plausible worn enamel and fine restrained chips. Its front faces page bottom (south). Put a single bold deep charcoal horizontal recessed mail opening across the southern third of the top of the cap, wide with a dark well and a quiet pale blue lighter metal lip, facing upward enough to read unmistakably from overhead. Make the slot broadly around three fifths of box width and approximately one fifth of box length, larger than life for the tiny rendering. A shallow roll in the cap and subtle perimeter edging imply a box rather than a flat icon. Keep the footprint compact and no main vertical faces in view. No side flag, no address, no envelopes, no feet beyond the silhouette, no symbols or decorative stripes. One dark readable slot on a medium coastal blue rectangular body.
```

#### Roadside bush

Generation `exec-0f7a164d-b474-44b0-b106-cb43f244be3f.png` · Transparent background

```text
Use case: stylized-concept. Generate a single isolated production raster gameplay prop for an original top-down arcade driving game. Image 1 is a style-only direct reference. Match the cropped miniature clarity, subtly weathered but sharp materials, believable restrained shading and overhead geometry of that reference. Do not reproduce its environment or objects. Use an exactly vertical orthographic camera aimed perpendicular to the ground, north at page top and south at page bottom. The visible design must read as a whole distinct silhouette at about 7 to 22 screen pixels. Make the most important detail broad enough for that scale. Center the object itself for rotation and sliding, with generous true empty transparent margins. All shading confined to the physical body. True RGBA cutout with clean antialiased edges, no ground, scenery, environmental shadows, cast or contact shadow outside the object, cloud of tinted RGB or alpha, blooms, glow, matte, checkerboard, writing, graphics, captions, labels, or brand. Only one complete prop. Asset: one low spreading roadside shrub, approximately 10 across by 8 north-to-south, in pure horizontal plan view. Build an asymmetric flattened oval silhouette with four to six large clustered rounded foliage lobes, structurally recognizable at 14 by 11 screen pixels. Healthy rich olive and muted emerald leaf surfaces with restrained top highlights and shaded overlap inside the crown. Relatively broad leaf-pigment patches and varied foliage clusters, avoid noisy pinprick foliage detail. Ground footprint centered in the silhouette. No radial palm-like fronds and no bare visible trunk, no pot, flowers, fruit, loose fallen leaves, grass, soil, rocks or mulch. Color between olive and emerald with fine surface weathering, no external tinted light or glow.
```

#### Trash can

Generation `exec-8841f3d4-807f-40e1-95be-edd95d59da65.png` · Transparent background

```text
Use case: stylized-concept. Generate a single isolated production raster gameplay prop for an original top-down arcade driving game. Image 1 is a style-only direct reference. Match the cropped miniature clarity, subtly weathered but sharp materials, believable restrained shading and overhead geometry of that reference. Do not reproduce its environment or objects. Use an exactly vertical orthographic camera aimed perpendicular to the ground, north at page top and south at page bottom. The visible design must read as a whole distinct silhouette at about 7 to 22 screen pixels. Make the most important detail broad enough for that scale. Center the object itself for rotation and sliding, with generous true empty transparent margins. All shading confined to the physical body. True RGBA cutout with clean antialiased edges, no ground, scenery, environmental shadows, cast or contact shadow outside the object, cloud of tinted RGB or alpha, blooms, glow, matte, checkerboard, writing, graphics, captions, labels, or brand. Only one complete prop. Asset: a round galvanized coastal urban rubbish bin from straight overhead, round 5 by 5 footprint. It has one lidded perfectly circular pale blue-grey zinc steel disc, a consistent bold charcoal rim fully contained inside its round silhouette, a shallow recessed inner perimeter and exactly one centered broad dark raised loop-like handle with a small bright steel bridge or an easy-to-read raised lid ridge. The central handle should span about half the lid diameter and remain recognizable at a 7-pixel outer diameter. Simple readable contrast, softly weathered galvanized steel with restrained mottling and neat rim. Nothing sticks out, no waste or pile, no ground, no stickers or symbols. Looks like a plausible metal trash-can lid rather than a wheel, hatch, camera lens or manhole.
```

## Canal Ward Garage art

The Art Director accepted the background and three vehicle cutouts after static composition and contrast checks at 320×568, 390×600, and 1200×800. Art then independently verified the integrated Garage on the regular port-8080 LAN build at 320×568, 390×600, 1200×800, and 1920×1080. The mockup price and stock are illustrative.

**Production provenance.** Grand Theft Casual — Garage Art Implementer, `gpt-6.2-sol` High, chat `01a22c17-3e64-7583-bf72-fb71c9e5b1c1`, production turn `01a22c17-f702-7433-aa68-fdd806dd6878`. The Owned and For sale inputs are the approved mockups from before the Owned button removal in the Art Director chat `01a21644-0bd0-7fa1-bc4a-48f0b061edf0`. The generated filenames below identify the selected built-in ImageGen outputs.

- [Garage interior](../assets/ui/garage/interior.webp) is a 1080×1920 opaque sRGB WebP. The bay ground anchor is `(0.52, 0.51)` of the full plate.
- [City Hatchback](../assets/ui/garage/city-hatchback.png), [Starter Coupe](../assets/ui/garage/starter-coupe.png), and [Street Coupe](../assets/ui/garage/street-coupe.png) are 768×768 sRGB RGBA PNGs with the nose facing lower left. Use ground pivot `(384, 445)` for the hero and thumbnails. Apply contact shadows separately.
- Alpha bounds use exclusive upper edges. City Hatchback `[90, 59, 618, 572)`, Starter Coupe `[78, 132, 682, 583)`, Street Coupe `[48, 111, 676, 571)`.

### Garage interior generation

`interior.webp` · Generation `exec-94d6ea5d-9420-4047-a492-db992178c6a6.png` · `transparent_background=false`

Image 1: approved Owned mockup. Image 2: approved For sale mockup.

```text
Use case: precise-object-edit
Create the production background plate for the approved Canal Ward Garage, opaque, full-bleed portrait 9:16. Image 1 is the exact edit target and composition reference; Image 2 shows the same garage and is an additional reconstruction reference. Inpaint every interface element, every word, icon, button, tab, gauge, card and outline, and remove the orange car and its cast/contact shadow. Keep the reference architecture, fixed steep elevated orthographic camera, wall edges, rear shutter placement and slope, shelf/tool cabinets and coiled hose, narrow pink practical tube, amber overhead practicals, subtle aqua fill and weathered charcoal ground. Maintain the four yellow-orange right-angle bay marks and the long drain across the foreground. Reconstruct the exposed floor continuously under the missing car; it must be an empty drivable bay, with no object or shadow in the middle, and its ground center at approximately x=52%, y=51% of the whole frame. Hold the visible bay and walls at the same image coordinates as Image 1. Continue subdued dark architectural textures and cropping to all edges, especially the areas that were behind controls, with generous natural vertical bleed, quiet top and bottom, no landscape, exterior street, new room or light source. Preserve the tight stylized 3D miniature and restrained material response of both sources. Final artwork only, no car, no interface, no text, no logos, no frame or borders.
```

### City Hatchback generation

`city-hatchback.png` · Generation `exec-f655e80c-d981-4b22-b4f6-90e9a6e7b386.png` · `transparent_background=true`

Image 1: approved Owned mockup. Images 2–3: the [front three-quarter](../assets/references/vehicles/city-hatchback/city-hatchback-front-three-quarter.png) and [top-down](../assets/references/vehicles/city-hatchback/city-hatchback-top-down.png) identity references, in that order.

```text
Use case: identity-preserve
Output a single production Garage vehicle cutout on a genuinely transparent alpha background, centered in a square with comfortable padding. Image 1 is the approved framing and lighting reference: extract and faithfully render only the LARGE orange City Hatchback parked in the bay, preserving its exact pose and angle. Images 2 and 3 are the same car's body identity references only: short upright five-door tangerine hatchback, plain squared orange roof, charcoal rear pillars and glass, rectangular front lamps and dark simple bumper insert, orange mirrors, silver five-spoke wheels. Use the steep elevated front-three-quarter orthographic camera from Image 1 (roughly 60–65 degrees above ground); front points lower left on the diagonal, rear points upper right, broad roof and hood and a short near-side profile, both near wheels visible. Keep the same orientation and foreshortening as the large approved vehicle; ignore the source's other objects and any lower-camera perspective in Image 2. Compact weathered stylized 3D miniature with warm soft upper-left key, modest neutral fill and fine paint edge highlights, dark windows, visible wheels. Exact physical silhouette including mirrors and tires. Keep materials illuminated but omit all external lighting effects, cast and contact shadows, glow, floor, reflections outside the vehicle, architecture, scenery, border, lettering, branding, graphics, matte or checkerboard. The area surrounding the vehicle must be actual alpha. One car only, no crop.
```

### Starter Coupe generation

`starter-coupe.png` · Generation `exec-a700f00a-cbd6-402c-91cc-b4b70123edf9.png` · `transparent_background=true`

Image 1: approved Owned mockup. Image 2: the [Starter Coupe gameplay sprite](../assets/gameplay/canal-ward/cars/starter-coupe.png).

```text
Use case: identity-preserve
Output one production Garage vehicle cutout on a genuinely transparent alpha background, centered in a square with comfortable padding. Image 1 contains two cars; the small hot pink car in the bottom-right thumbnail is the ONLY body identity to reproduce. The large orange car in the same image defines the camera and framing ONLY. Image 2 is the Starter Coupe's exact top-down gameplay sprite and corroborates its hot pink paint, roof, front and rear windows, tapered nose and compact sporty body. Scale up that original pink two-door Starter Coupe from the thumbnail as a faithful miniature: hot candy pink, compact sporty shape, pointed sculpted hood with the thumbnail's inset headlamp outlines, charcoal strip around the glazing, tidy low rear lip, small darker bumper and silver wheels. Match the approved main bay pose in Image 1: steep elevated front-three-quarter orthographic camera about 60–65 degrees above ground, front lower left and rear upper right, with roof and hood dominant and both near wheels visible. Warm soft upper-left key, modest neutral fill, restrained weathering and highlights. Exact physical silhouette including mirrors and tires. No amber beams, lit headlights, architecture, cast or contact shadow, glow, floor, external reflections, border, lettering, branding, matte or checkerboard. The area surrounding the body must be actual alpha. Single complete car only, no crop.
```

### Street Coupe generation

`street-coupe.png` · Generation `exec-9d83eb3c-36b6-4fb7-993b-b8ec351bf92c.png` · `transparent_background=true`

Image 1: approved For sale mockup.

```text
Use case: identity-preserve
Output a single production Garage vehicle cutout on a genuinely transparent alpha background, centered in a square with comfortable padding. Image 1 is the approved identity, pose, camera and lighting reference. Extract and faithfully render ONLY the LARGE aqua Street Coupe parked in the center bay. Keep its original low unbranded late-1980s two-door body, aqua paint, angular sloped wedge nose with closed rectangular headlamp panels, thin black bumper and side trim, understated amber marker lenses, silver wheels, dark glass, and the distinctive aqua raised rear wing. Keep the exact elevated front-three-quarter orthographic camera of the large coupe (roughly 60–65 degrees above ground), nose lower left, rear upper right, roof and hood dominant, both near wheels visible. Preserve crisp slightly weathered compact stylized 3D miniature materials. Warm soft upper-left key light, modest neutral fill and restrained paint edge highlights. Exact physical silhouette including mirrors, rear wing and tires. Exclude the dark thumbnail car and all controls, scenery, architecture, floor, cast/contact shadow, external lighting or glow, text, branding, border, matte and checkerboard. The area surrounding the vehicle must be actual alpha. Single complete car only, no crop.
```

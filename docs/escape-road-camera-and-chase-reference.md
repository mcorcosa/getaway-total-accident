# Escape Road camera and chase reference

29 November 2026. Follow-up to the [physics reference](escape-road-physics-reference.md), focused on framing, route choice, and how pressure changes during a run.

## What we observed

The original Escape Road listings describe a continuous pursuit through a city with obstacles. AZ Games calls out alleys and shortcuts, and CrazyGames describes the police pinning the car as an end condition. [CrazyGames original](https://www.crazygames.com/game/escape-road-asm) · [AZ Games original](https://azgames.io/escape-road)

In the PM’s 24-frame sample from the original AZ Games embed, the opening view showed the bank, nearby traffic, and several exits. The framing tightened smoothly over about the first 1–1.5 seconds in this recording. The camera followed the car near screen center. Street directions stayed fixed through a held turn and slide. In Engineering’s separate Edge capture of the CrazyGames build, the bank sign grew from about 71 to 113 pixels over roughly 1.45 seconds, then held its size through the next straight. The street orientation and the car’s near-horizontal centering held through the turn. Framing stayed continuous at wall contact. The capture leaves any special crash or pursuit zoom unresolved.

A street, a grass cut-through, and a forecourt presented route choices early. Civilian cars moved and several police approached from different directions. Route, score, and pursuit pressure changed within one drive. The display went from one star to two before the car was pinned, and the live scene stayed visible in a desaturated state before result and retry. The recording does not establish the conditions for star changes or capture, the patrol AI, or the camera’s zoom formula.

## Our current camera

Viewport size sets the base cruise zoom, about **1.644** at **390 × 600**. The base forward offset uses **39 world units** along the current body heading, bounded by the screen area reserved for the vehicle. Objective changes can reposition the marker without moving or zooming the camera. Hard-hit shake is a separate world offset, while the HUD and controls stay fixed. The fixed-orientation camera starts at the stopped-car zoom on the first driving frame and eases wider as the car accelerates. Driving is active from the first frame. Committed slides get a small, travel-directed lead. The HUD stays fixed and world and edge markers stay stable. During play, the camera eases closer again as the car slows or stops. Reduced Motion keeps the fixed settled view and disables slide lead. The owner approved this revision on 30 November 2026. Engineering verified the revision on the regular port-8080 LAN build at 320×568, 390×600, and 1200×800. [Camera framing](../src/renderer.mjs) · [Pixi world view](../src/pixi/world-view.mjs)

Current LAN tuning starts at **1.240×** without initial framing drift. Zoom decreases monotonically as the Hatchback accelerates, reaching within **0.002× of 1.000×** cruise framing at about **950 ms**. Braking to a stop settles at **1.240×**. Reduced Motion stays at **1.000×**. In both phone layouts, stopping near the HUD kept the directional arrow visible, and continuing revealed the centered road marker.

Earlier wide-launch (0.920×) framing checks on the regular port-8080 LAN build covered ordinary play at 320×568, 390×600, and 1200×800, including pause and resize. Foundation reported 45 Node tests and 11 Edge checks passed for that earlier build.

Earlier 30 November 2026 measurements, before the stopped-car launch revision. Foundation verified the regular port-8080 LAN build with a 390×600 touch run. Zoom went from 1.000× at cruise to 1.083× at a crawl and 1.120× at rest, then returned to 1.000× when driving resumed. In a separate automated Chrome check on an isolated test origin, the PM measured 1.078× at 20.7 world units/s. The PM matched the app, renderer, and world-view files byte for byte to the LAN build. In that build, speed was measured relative to the vehicle’s native top speed, and sustained very low speed after launch eased in with a time constant of about 0.125 seconds.

Our inference is that the visible route choices and changing pressure account for much of the energy. Framing can help players read those choices earlier.

## Reusable gameplay experiments

1. **Physical contact.** Test one pushable car or prop. Light bumper contact should redirect it, and a hard off-center hit should rotate it. Use that movement as readable feedback alongside existing chips, impact shake, and damage. Once the response is predictable, test it with sparse, visible civilian traffic. Art and Map accepted four roadside props. The four sprites now render as scenery in normal C1-01. Prop collision and reactions await direct owner authorization.
2. **Heat and pursuit.** Test one readable escalation during a continuous drive. Give a visible warning or show the patrol approaching before it enters from a connected street. Keep the economy and camera framing steady through the change.
3. **Optional outcome beat.** Test a brief view of the actual in-world outcome before the existing result postcard and retry flow.

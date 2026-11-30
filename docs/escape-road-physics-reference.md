# Escape Road physics reference

29 November 2026. Gameplay observations from the original Escape Road and the first wall-contact rollout in Getaway Total Accident.

## Observed in Escape Road

CrazyGames credits AZ Games and describes automatic forward movement, steering, and pursuit through streets with buildings and other vehicles. AZ Games documents left/right steering, acceleration, and reverse/brake. The PM’s isolated CrazyGames session stayed blank after loading, so the PM ran the game in AZ Games’ playable embed. Engineering subsequently played the exact CrazyGames listing in Edge. [CrazyGames listing](https://www.crazygames.com/game/escape-road-asm) · [AZ Games listing](https://azgames.io/escape-road) · [Playable embed](https://azgames.io/game/escape-road/)

- A brief start input was enough for the car to keep moving forward. A sustained steer produced a broad arc across a storefront forecourt, and the car kept traveling after the steering input ended. In a hands-off follow-up the car kept traveling and left parallel tracks through grass past several buildings. Contact changed around building edges.
- In Engineering’s held-Right capture, the body turned before the path of the twin tire tracks turned. The body continued to rotate slightly and move sideways after release. Civilian and patrol cars moved and left visible tracks.
- A square storefront hit stopped the car. Police drove alongside the blocked car, and moving civilian traffic was visible during runs.
- In Engineering’s CrazyGames run, holding Down on clear ground slowed forward travel and releasing it restored acceleration. The reverse threshold remains unresolved. In a separate hands-off replay, the car’s nose stopped at a building and then moved back away.
- The car’s pose changed during one police contact while the driver was giving reverse input. Clean glancing contact and whether one vehicle can shove another remain unresolved.

## Before the wall-contact rollout

Our simulation tracks the direction the car faces separately from its direction of travel. Grip brings travel back toward the body heading, and steering at pace can temporarily reduce grip. Releasing steering removes input yaw immediately while sideways motion can continue to settle. Before the rollout, wall checks traced the car’s center through the drivable road geometry. A blocked step tried an axis-aligned slide and reduced speed. The patrol still follows road waypoints, with capture driven by proximity. [Vehicle simulation](../src/simulation.mjs)

## Approved wall-contact rollout

The owner approved full-footprint static collisions and hard corner deflection for regular play on the shared LAN server. Keep the straight-down Pixi view, automatic acceleration, gentle steering, and hold-to-stop brake. The LAN build sweeps each registered player vehicle’s full oriented footprint against solid geometry. Curbs and paved sidewalks are traversable. Building footprints, visible barricades, and waterfront barriers are solid. Shallow contact can scrape along a solid surface. On the regular port-8080 build, the PM verified in normal C1-01 at 320×568, 390×600, and 1200×800 that the car crossed the curb at full condition, then produced sparks and lost one pip on contact with the building façade. Independent geometry checks confirmed that a visible gate, canal seawall, and fence at an inactive road stopped the player, and that the patrol capture window held on the accessible sidewalk. Shallow scrapes retain some motion along the surface, and hard off-center hits produce bounded, damped yaw. In the earlier curb-blocking build, in ordinary C1-01 on the shared port-8080 server, the PM verified square nose contact with no deflection, about 6° of corner deflection, a one-pip condition loss, and no hull overlap in the tested cases at compact and desktop sizes. Before the earlier steering-only fix, angled contact could stay pinned along the curb. Steering alone must let the player recover from solid contact while automatic drive stays active. The hold-to-stop brake remains available. In the earlier steering-only C1-01 check on the regular port-8080 build, moderate pad input or keyboard left/right restored forward speed without braking, further pip loss, or hull intrusion in Edge at 320×568, 390×600, and desktop. The original test proposal targeted a 5–12° deflection settling in about 250 ms with the City Hatchback’s 21 × 12 footprint. The roughly 6° measurement is a single observed result. [Vehicle registry](../src/vehicles.mjs) · [Static world contact](../src/world.mjs) · [Vehicle simulation](../src/simulation.mjs)

Broader verification is still in progress. It covers lane corrections, glancing and square wall hits, recoverability, camera and impact readability, and rerunning Chapter 1 routes for tighter clearances or new blockers.

## Separate experiments still proposed

Test one pushable parked car or one physical patrol separately to isolate vehicle-to-vehicle contact.

A separate later tuning experiment could add a brief, damped yaw tail after release during a committed full-speed slide. Use ordinary small corrections as a control to verify they keep their current immediate steering response. Retain the existing brake behavior. Hold to stop and stay stopped, then release to resume drive.

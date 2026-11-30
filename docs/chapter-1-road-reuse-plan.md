# Chapter 1 road reuse plan

30 November 2026. The original proposal used the 25-mission Canal Ward chapter at baseline `f7721b0`, with chapter SHA-256 prefix `C67CB70A` and world prefix `EDB16AFD`. [Authored chapter](../src/content/chapter1.json) · [Shared world](../src/content/world.json)

## Implementation and test location

30 November 2026. The owner approved phased implementation. The [regular port-8080 LAN build](http://192.168.1.138:8080/) serves the north sweeps in M3, M4, M8, M9, and M12, the diagonal in M10 and M16, the S-link in M11, and both links in M24. Chapter SHA-256 is `C331031715F4E0BB8B00EEF3D907D11DCEFB14A3F67488F4C847993EEF05005B`. World SHA-256 is `3D0A1A04646E80B1C32D72098464CE031B84F2037CC9D67B95C7E7E9F3911083`.

Independent checks across the phases passed 109 Node tests, all 25 main and 22 alternate routes, and both validators. Checks in Chrome on the regular LAN build covered the compact bends, M9 in reverse, both M10 pickup orders, M16 traffic, and exact M11 continuation after reload with a $225 total payout. Level Design independently verified the final M24 routes and all six pickups at full condition, and the runtime author accepted the drive on the regular port-8080 build. The PM independently passed the final 109 Node tests, both validators, and the local Pages Chrome smoke test, which recorded 49 requests under the Pages subpath and banked $100 in M1.

## Original plan

Keep the chapter in one district and extend the shared map where a road can serve multiple missions. Returning to a neighborhood should bring players back to the same streets, curb lines, and landmarks. Mission data selects open outlets, closures, and existing hazards. Keep the current mission order, IDs, objectives, story, vehicles, rewards, bonus and hazard timing.

## Shared geometry and first exposure

- **Northwest sweep, first used in M3.** Propose a rightward arc from `(128,228)` to `(228,128)`, 76 units wide with a centerline radius of about 100 units. The unchanged North Garage marker is at `(288,128)` with a radius of 24 units. Its center is 60 straight units past the arc.
- **Northeast sweep, first used in M4.** Mirror the northwest arc from `(448,228)` to `(348,128)`, with the same draft width and radius and the same 60-unit straight approach to North Garage. Revisit the shared north geometry in M8, M9 where the northwest sweep can work in reverse, and M12. M24 can expose it as part of the connected network if useful. Keep the square junction links and reserve the corner lots for both arcs. M5 keeps its original tight turn because its three training walls intersect the broad northeast sweep.
- **East diagonal, first offered quietly in M10.** Propose one optional link from the east avenue at the lower cross `(448,1160)` to the central cross at `(288,920)`. It sits about 34° left of northbound travel, with a draft width of 80 units, a visible island, and readable exits. Keep the square route and required markers. M10 offers quiet practice with either pickup order, and west-first makes the fork a plausible option. Driving straight past it still requires collecting both packages. M14 keeps its alley, repair, and garage layout because the active central approaches on both sides of `y=920` would make the fork a crowded five-arm junction. Reopen the same link in M16 only after M15 teaches traffic and the merge and traffic checks near `(432,904)` and `(432,1176)` pass. M24 revisits it quietly.
- **Lower S-link, conditional fourth site.** If the first three sites play well, propose a 76-unit strip connecting west avenue `(128,1450)` and east avenue `(448,1280)`. Draft controls `(238,1450)` and `(338,1280)` give horizontal endpoint tangents, approximately 369 units of length, and a minimum radius of about 107 units. First offer it westbound in quiet M11 just after the east pickup at `(448,1300)`, then continue north on west avenue for the second package and unchanged drop. Reuse the same link in quiet M24 between package groups. Reserve two generated lots. The curve crosses the decorative closed `x=288` entry and two decorative transverse streets. Keep all three mouths visibly sealed to prevent unintended shortcuts.

Widths, radii, and final curb geometry are for playtesting. M6 already practices a right then a left across the lower cross and keeps that route.

## Mission routes

### Opening drives and turns

1. **C1-01** Run straight up west avenue to the marker.
2. **C1-02** Reuse west avenue and make a slight right correction to finish in front of the house.
3. **C1-03** Follow the northwest sweep right into the straight approach to North Garage.
4. **C1-04** Follow the northeast sweep left into the same garage.
5. **C1-05** Keep the existing tight right turn, training wall, and east finish.
6. **C1-06** Drive from west avenue across the lower cross, making a right then a left onto east avenue.
7. **C1-07** Keep the farther crossing street, tight east-end turn, and actual central garage bay.
8. **C1-08** Keep the square entry T and both routes around the middle block. Use either shared north sweep for an optional approach where it fits.

### Pickups and traffic

9. **C1-09** Collect the north pickup on the straight, then turn west and south to the drop. Use the known northwest sweep in reverse if the geometry fits.
10. **C1-10** Collect both packages and reach the same garage. Offer the quiet diagonal and preserve the existing square alternatives.
11. **C1-11** Keep the square east and west routes. If the S-link passes review, offer it westbound after the east pickup. Preserve the sole existing +$75 bonus, which resumes from the exact finish pose, collects the extra package, and returns to the same drop-off.
12. **C1-12** Keep the existing T, either pickup order, and familiar north corners on the way to North Garage.
13. **C1-13** Keep the west dogleg, parked vehicles, and wrench.
14. **C1-14** Keep the west alley, east pickup, parked vehicles, wrench, and existing garage layout.
15. **C1-15** Use moving cars on the familiar north run and east avenue. Keep the focus on traffic.
16. **C1-16** Keep both pickups, the central finish, and the square alternatives. Reopen the learned diagonal only if the merge and traffic checks pass.

### Pursuit and canal

17. **C1-17** Keep the calibrated central pass activation and original outlets toward North Garage. M17–23 retain their patrol and ramp routes with no new strips.
18. **C1-18** Keep the patrol spine and square alternatives to the west drop with traffic.
19. **C1-19** Keep the lower and farther west-to-east jumps and the far collector.
20. **C1-20** Reuse those ramps and the far block for pickups on both banks.
21. **C1-21** Use the same pass and crossing under pursuit.
22. **C1-22** Reuse the ramps and far block with the mandatory paint stop.
23. **C1-23** Keep the takeover in the near layby, the ramps, and the far finish.

### Connected district

24. **C1-24** Keep all six packages and the full connected grid. Reopen the known diagonal and, if accepted in M11, the same S-link as optional quiet choices between package groups.
25. **C1-25** Keep the existing direct finale via the central cross into the same actual garage bay, with the same permanent award.

## Proposed rollout and checks

1. If useful, start with the optional diagonal as an isolated Engineering geometry proof. Derive visible road and curbs, traversable sidewalk, terrain and solid Rapier edges, closures, and navigation from one opt-in centerline and width outline. Use smooth boundaries and continuous seams. Keep curb lines fixed wherever a sector is visible and mark actual mission closures clearly.
2. Build and review the mirrored bends together in M3 then M4, then trial the quiet diagonal in M10. Consider the S-link and later reuse only after those three sites pass touch and route checks. Preserve square alternatives, required markers, gates, and the exact straight launch and landing corridors at `y=1160` and `y=1660`.
3. Check 320 and 390 px touch layouts and desktop. Verify roads read before entry, early and late steering recover, both mirrored bends feel comparable, and both fork routes and pickup orders work. Recheck the exact M11 bonus resume, patrol pass, clean jump approaches, and actual garage entry. Then run all 25 mains and 22 alternate route regressions where applicable. These checks are proposed.

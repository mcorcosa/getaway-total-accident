# Chapter 1 build and checks

The accepted Pixi Chapter 1 build opens the authored 21-mission Canal Ward sequence. Missions 1 and 2 clear hands-off. In the local build, Mission 3 follows a straight street with a small right correction to a house-front finish. Bend practice starts at Mission 4, followed by pickup and pursuit practice. The Mission 3 change is pending release. Story dialogue is placeholder copy, and production world and failure art and detailed Garage visuals remain open. The orange City Hatchback is the default for all 21 Chapter 1 missions and replays on the regular port-8080 LAN build. New saves start with it owned. Existing saves add the hatchback and retain owned cars, balances, mission progress, and valid pending payouts. A previously earned Coupe bonus still uses its saved car and condition. Vehicle eligibility is covered by tests. Shop, Daily Missions, and Chapter 2 are unavailable. This build runs locally. Platform SDK integration, final balance, and driving feel are pending. [26 November PM handoff](HANDOFF-2026-11-26.md)

## Run locally

Open [Chapter 1 on the shared dev server](http://192.168.1.138:8080/). Use this LAN origin for owner playtests and optional previews. Reload the browser to pick up edits from this checkout.

Before starting or restarting the server, inspect port 8080 in PowerShell.

```powershell
Get-NetTCPConnection -State Listen -LocalPort 8080 -ErrorAction SilentlyContinue |
  Select-Object LocalAddress, LocalPort, OwningProcess
```

Verify that the listener belongs to this checkout before reusing it. If another process owns port 8080, report the conflict. Restart the project listener in place only when server code or asset routing changes require it. Use **Ctrl+C** in its hosting console if you started it there, then reopen it on the same LAN address and port.

If the project listener is absent and port 8080 is free, run this from the checkout root. Install dependencies with `npm.cmd ci` if needed. Set `$lanIp` to the machine’s actual LAN address. The `scripts/serve.mjs` CLI binds to loopback, so the shared server uses its exported `gameServer()`.

```powershell
$lanIp = '192.168.1.138'
node --input-type=module -e 'import { gameServer } from "./scripts/serve.mjs"; const host = process.argv[1]; gameServer().listen(8080, host, () => console.log("Chapter 1: http://" + host + ":8080/"));' $lanIp
```

`index.html` hosts one focusable canvas. The server serves PixiJS `8.23.0` at `/vendor/pixi.mjs` from the locked local install. The normal URL loads authored content from `src/content/world.json` and `src/content/chapter1.json`. Open optional previews on the same origin by route or query, with a separate save key when preview progress needs isolation. When the document lacks the `data-pages-build` marker, `?fixture=1` selects the engineering fixture and its separate save key, and `?observe=1` enables read-only test observations. The Pages build marker disables both. Browser saves are scoped to origin and profile. The legacy `heatwave-getaway-prototype.html` uses its own save key.

## GitHub Pages

Push to `main` to publish. GitHub Actions builds and deploys the game automatically. Check the latest deploy in [GitHub Actions](https://github.com/mcorcosa/getaway-total-accident/actions/workflows/pages.yml), then open [Getaway Total Accident](https://mcorcosa.github.io/getaway-total-accident/). The hosted game and the LAN dev origin keep separate browser saves.

**Optional local check.** From the project root, run the following to package the site and smoke-test it under the repository subpath. The test starts its own local server and clears and banks Mission 1.

```sh
npm ci
npm run build:pages
node --test --test-reporter=spec tests/browser/pages-smoke.test.mjs
```

## Controls

- Acceleration is automatic. Missions 1 and 2 can clear with hands off the controls.
- Steer with **Left / Right** or **A / D**. Brake with **Down**, **S**, or **Space**.
- On touch in the **local prototype**, put your thumb anywhere on the **bottom-right steering pad** and slide sideways. A small slide turns gently. Return to where your thumb started horizontally or lift it to stop steering. Hold the **left pedal** to brake while steering.
- Hold the brake to stop and stay stopped. Release it to move forward automatically.
- As of 27 November 2026, the hosted GitHub Pages build uses the earlier steering wheel. Start on its center for sideways corrections or on its outer rim to rotate.
- Pause with **Esc** or the on-screen **Pause** button.

## Run checks

```powershell
node scripts/check-content.mjs
node --test tests/runtime.test.mjs tests/authored-content.test.mjs
node --test --test-reporter=spec tests/browser/acceptance.test.mjs
```

The browser suite uses a short-lived loopback test server that it closes after the run. It launches an installed Edge, Chrome, or Chromium with an isolated temporary profile, uses Node.js's built-in WebSocket client, and prints its screenshot directory. Set `GTC_BROWSER` to the browser executable path if detection fails.

**Mission map reuse, 30 November 2026.** The runtime shares a map preparation only when the ordered map-piece lists match exactly. Chapter 1’s 21 missions use 15 distinct preparations. In matched isolated tests, median map setup fell from 35.4 to 25.5 ms, about 28%. In six alternated fresh Chrome runs per setting on this host at 390×600 and DPR 2.5, median startup fell from 708 to 674 ms at 4× CPU throttling and from 2,649 to 2,538 ms at 12×. The runs overlapped, so the startup results are directional.

**FPS readout.** A small bottom-right Pixi badge shows FPS during active driving in the standard build. It counts presented frames in half-second samples and starts a fresh sample after pause and resume or replay. The PM verified the badge on the regular port-8080 build in compact portrait, touch landscape, and desktop layouts and confirmed that the reading drops when rendering slows.

**Revised Pixi checkpoint, 26 November 2026.** Engineering independently validated all 21 missions and passed all 15 unchanged Node tests and all 14 installed Edge tests. The Windows run used Node `24.11.1`, npm `11.6.2`, Edge `158.0.4370.33`, and PixiJS `8.23.0` in WebGL. The suite checks single-canvas compliance, real pointer, multitouch and keyboard input, Story wrap, compact collisions, resize and focus, fixture isolation, and bank, bonus, reload, and replay flows. Art passed the desktop joins, compact and desktop postcard framing, and compact collision-HUD revisions. The PM accepted the frozen build. [Checkpoint evidence and scope](HANDOFF-2026-11-26.md#current-implementation-and-evidence)

**Foundation verification on 26 November 2026.** All 21 missions passed content validation. All 15 runtime and authored-content tests passed, including an uninterrupted steering and braking simulation through all 21 main jobs and 21 bonuses. The PM independently passed all seven browser acceptance tests in installed Edge. Those representative checks covered desktop at 1200×800 and touch at 390×600 and 320×568, opening-target visibility, clears and reloads, single banking, bonus return, success and failure, damage carryover, and Story scroll wrap and menus.

## Pixi presentation migration

On 26 November 2026 the owner required Pixi to render the Story map, game controls, and all game presentation. HTML serves solely as the canvas host. The instruction is in PM chat `01a2175b-11c4-7230-9b26-0216587bad64`, message `01a217b1-3321-76d1-b8ca-b2b469fdd3c2`. The HTML-based postcard and HUD work is paused, with its partial changes preserved.

**Pixi Game UI Implementer** (`01a217b3-3544-71e1-9d30-c02d153a126c`, `gpt-6.2-sol` High requested) completed the accepted migration and visual revisions. The pre-port backup stayed on the original machine. Six independent Edge captures are portable under `docs/evidence/2026-11-26/`. [Assignment ownership and status](team-roster.md#pixi-presentation-migration)

## Story map and shared navigation review

**Assignment A, reviewed 26 November 2026.** Engineering independently passed content validation, all 15 Node tests, and all eight installed Edge browser tests on the HTML-based handoff snapshot. The checks covered live Play across the wrap, reload and single banking, keyboard replay, and menu destinations. The normal authored build retained the live 21-mission progression. The fourth navigation tile said **Story** and opened Home. The locked Neon Strip marker followed mission 21.

The Art Director passed the Story/Home map and shared bottom navigation visuals at 390×600, 320×568, and 1200×800 with no blocking revisions. Art verified that screenshots at equivalent wrap positions were byte-identical in both directions. The PM opened the comparison. The reviewed visuals carry forward as a target for the Pixi implementation. The independent side-by-side capture is a temporary local file at `C:\Users\Trust Chain\AppData\Local\Temp\gtc-chapter1-browser-evidence-5vjFdM\story-target-vs-actual.png`. [Owner-confirmed Story map reference](../assets/references/story-map-approved.png)

Engineering stored the reviewed snapshot’s SHA-256 file hashes in command `exec-13344bfe-7f89-4ff1-b60b-01d2aad3fb88` in turn `01a21799-44e6-7b81-8e75-db78b8e7fdc5`. Art’s visual pass is in turn `01a217ab-0f69-75c3-bcba-473b4a3f9ceb`.

## Implementation credits

- Runtime foundation · `01a21715-58f8-7240-a570-6a6639be9a2f` · Sol High
- Authored world · `01a21718-8bd6-7933-9b8d-0fb0c5da16de` · Sol Medium
- Authored missions · `01a21717-f2b1-70e2-9305-357cf6b441c4` · Sol High
- Browser acceptance · `01a21721-79e6-7972-b510-5268325bbac8` · Sol High
- Story/Home map and shared navigation · `01a21799-e7d2-71b1-b09d-b78e6ff82194` · `gpt-6.2-sol` High requested

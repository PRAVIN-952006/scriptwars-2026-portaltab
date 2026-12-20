# PortalTab — Cross-Window Physics Handoff Sandbox

**Script Wars 2026 · Task #03**  
**Live Demo:** https://scriptwars-2026-portaltab-mu.vercel.app  
Pure Vanilla HTML5, CSS3, and ES6+ JavaScript — zero frameworks, zero physics libraries, zero external dependencies.

## Screenshots & Demo Video

- **[Watch Full Walkthrough Demo Video (`screenshots/demo.mp4`)](screenshots/demo.mp4)**  
  *Note: Sorry guys, I couldn't provide you the actual game portal audio in the recording (instead you've got background noise), but there are built-in game sound effects you can verify in one click with `SFX: On` (`M`) — this is due to a small issue on my laptop, hope you enjoy!*

| Dimensional Rift Split-Open Splash | Solo Chamber & Desktop-Aligned Grid |
| :---: | :---: |
| ![Dimensional Rift Splash](screenshots/00-splash.png) | ![Solo Physics Chamber](screenshots/01-chamber.png) |

| Live Side-by-Side Portal Handoff (Zero Duplicate Parity) | Multi-Orb Elastic Collisions & Gravity Mode |
| :---: | :---: |
| ![Live Side-by-Side Portal Handoff](screenshots/02-portal-linked.png) | ![Multi-Orb and Gravity Mode](screenshots/03-multiorb-gravity.png) |

## My Approach & Challenges Faced

When I started building PortalTab, the whole idea of launching a glowing orb with custom speed and watching it ricochet off walls and shoot through glowing gates immediately reminded me of that classic default computer game from earlier days — **3D Pinball for Windows (Space Cadet)**... where you should not let the ball fall through the hole at the bottom, you have two bars to beat it back up to the top, and there are lit targets guiding your shots into particular parts of the table! That nostalgia is what shaped how I built PortalTab: instead of a flat single dot bouncing inside a blank box, I wanted two (or three) browser windows side-by-side to feel like a living, tactile multi-window neon arcade table... so before writing the UI, I separated the pure physics & desktop-geometry engine (`physics.js`) from the Canvas renderer & `BroadcastChannel` mesh (`app.js`) and added the unique touches that make the portal illusion genuinely click:

- **Seamless Split-Ball Seam Rendering Across the Bezel:** In most two-window demos, the ball vanishes abruptly at the edge of Window A and pops in a full radius inside Window B... which breaks the illusion. So while an orb is straddling an active portal edge (`w - r < ball.x < w`), `stepBall()` (`physics.js:283-358`) emits a lightweight `portalGhost` over `BroadcastChannel`, and the neighboring window draws the emerging half of the orb via `remoteGhosts` (`app.js:51`) at the exact same moment... then the atomic handoff fires right when the center crosses (`edgeInset = 2`), such that the orb physically slices half-in-Window-A and half-in-Window-B across the window border.
- **Pairwise Elastic Orb-to-Orb Collisions (`+ Orb`) + Synced Gravity Mode (`G`):** Inspired by that pinball ricochet feel, I didn't want multi-orb mode to just be independent ghosts passing through each other... so I wrote a 2D pairwise elastic circle-circle impulse solver (`resolveBallCollisions()` at `physics.js:224-273`) such that up to 5 color-coded orbs collide with spark bursts and can actually knock each other through a portal, plus a `Zero-G` / `Gravity: On` toggle (`920 px/s²`) that syncs across all linked windows via `'sync-gravity'`.
- **Desktop-Aligned Spatial Grid + Live Desktop Topology Radar:** To make two separate browser windows feel like cutouts into one continuous physical desk, `drawBackground()` (`app.js:458`) anchors the subtle `48px` grid and bottom coordinate ticks to `selfBounds.x` and `selfBounds.y` so grid lines line up across window borders... and the bottom-left **Desktop Topology Radar** (`renderTopologyRadar()` at `app.js:402-455`) maps every open window's real relative screen position, orb presence dot, and live `PORTALS` transfer counter in real time.
- **Both Optional Tie-Breaker Features Built In:** Full **4-edge horizontal + vertical (top/bottom) portal handoff** (Cyan/Orange left-right seams and Purple/Emerald top-bottom seams, rendered strictly along the exact shared overlap segment) AND **3+ connected windows** (L-shapes, chains, or grids) handled natively by `findPortalLinks()` (`physics.js:72-180`), plus a 1-click **`+ Companion Window`** launcher (`launchCompanionWindow()` at `app.js:787`) and pure Web Audio API synthesized bounce & warp SFX (`playTone()` at `app.js:89`) with zero external audio files.
- **Dimensional Rift Split-Open Entry Splash:** Opening straight into an empty dark canvas felt plain... so I built a dual-panel Cyan/Orange Dimensional Rift splash with an interlocking twin-portal SVG emblem where clicking anywhere or pressing `Enter` lights up the center seam and splits the two halves apart to reveal the live chamber underneath.

Main challenges I ran into & solved...
- **High-speed diagonal corner tunneling & narrow-overlap jumps:** At `MAX_SPEED = 1650 px/s` with `dt = 0.05s`, a ball can move `82.5px` in one frame... checking post-step `ball.y` against `[overlapStart, overlapEnd]` caused fast diagonal shots near corners to miss open portals and double-bounce. I solved this by computing the exact parametric crossing time `tHit` and `yAtHit` / `xAtHit` (`physics.js:321-322`) from `(prevX, prevY)` to `(ball.x, ball.y)` and raising `MIN_OVERLAP_PX = 44` (`> 2r`) so an orb can physically fit through any active portal without visibly jumping.
- **Vertical Gravity ping-pong & stacked-window false links:** In Gravity mode, an orb barely entering Window B's bottom portal could reverse `vy` on the next frame and immediately ping-pong back into Window A... I solved this by storing `entryEdge` + `portalGraceTicks = 6` (`physics.js:294-299`) so a newly received orb cannot re-exit through its own entry edge during the grace window. I also added signed-gap interior overlap checks (`MAX_INTERIOR_OVERLAP_PX = 35`) in `findPortalLinks()` (`physics.js:102-104`) so windows stacked on top of each other never falsely link, and capped `MAX_CHROME_OFFSET_X = 24` (`physics.js:39`) so docked side DevTools cannot corrupt X alignment.
- **Background-tab timer throttling vs. 1–2 second heartbeat wall seal:** Chrome throttles `setInterval` in occluded tabs to `>= 1000ms`... so an aggressive `1200ms` timeout risked flapping live tabs. Setting `HEARTBEAT_INTERVAL_MS = 250` (`physics.js:5`) with `PEER_TIMEOUT_MS = 1600` (`physics.js:6`) keeps live occluded tabs stable while still reverting any crashed window's portal edge back to a solid wall strictly within 1–2 seconds (and graceful closes seal instantaneously via `'bye'` in `teardown()` at `app.js:955-977`).

Finally, I tested everything end to end — ran 10 automated adversarial Node.js unit tests on `physics.js` (CommonJS export, chrome offset capping, stacked & diagonal overlap rejection, high-velocity corner tunneling via `yAtHit`, split-ball `portalGhost` → atomic `inFlightHandoff` lock, vertical gravity `portalGraceTicks` ping-pong guard, pairwise elastic orb-to-orb collisions, `120px` lower Window B Y-alignment, and `1600ms` heartbeat pruning) and verified live 2-window and 3-window side-by-side handoffs in Chrome with exact `PORTALS` counter parity, zero duplicate balls, zero HTTP 404s, and zero console errors.

## BroadcastChannel Protocol & Coordinate Model

All windows join `new BroadcastChannel('portaltab-sync')` (`app.js:48`) and exchange lightweight JSON messages:

```json
{
  "type": "ball-handoff",
  "transferId": "7f3a9c10-4b2e-4f8a-9c01-2d8e5f1a3b7c",
  "sourceId": "win-a",
  "targetId": "win-b",
  "exitEdge": "right",
  "entryEdge": "left",
  "screenX": 2400,
  "screenY": 412.5,
  "vx": 540,
  "vy": -115,
  "radius": 18,
  "color": "#06b6d4",
  "ballId": "orb-k9x2m1a",
  "timestamp": 1766246700000
}
```

- **Message Types:** `'hello'` (instant peer discovery on open), `'heartbeat'` (every `250ms` + on window move/resize with latest `computeWindowBounds()`), `'ball-ghost'` (straddling split-ball seam preview), `'ball-handoff'` (atomic orb transfer), `'sync-gravity'` (Gravity/Zero-G sync), and `'bye'` (instant wall seal on `beforeunload`/`pagehide`).
- **Desktop Space Mapping:** Every window maps its local canvas `(0, 0)` to shared desktop space via `x = window.screenX + chromeOffsetX` (`physics.js:44`) and `y = window.screenY + chromeOffsetY` (`physics.js:45`), where `chromeOffsetY = Math.max(0, outerHeight - innerHeight)` (`physics.js:38`).

## README Questions

### Question 01
> *What exact values are you sending over BroadcastChannel when the ball crosses over? If Window B is placed slightly lower than Window A on my screen, show me where you adjust the ball's y position so it lines up.*

When an orb's center crosses an active portal edge, I send a `'ball-handoff'` message over `BroadcastChannel('portaltab-sync')` inside `broadcastHandoff(handoff)` (`app.js:239-264`):

```js
channel.postMessage({
  type: 'ball-handoff',
  transferId,        // unique UUID for receiver-side idempotency
  sourceId: handoff.sourceId,
  targetId: handoff.targetId,
  exitEdge: handoff.exitEdge,     // 'right' | 'left' | 'bottom' | 'top'
  entryEdge: handoff.entryEdge,   // 'left'  | 'right' | 'top'   | 'bottom'
  screenX: handoff.screenX,       // shared desktop X coordinate of crossing
  screenY: handoff.screenY,       // shared desktop Y coordinate of crossing
  vx: handoff.vx,                 // exact horizontal velocity (px/s)
  vy: handoff.vy,                 // exact vertical velocity (px/s)
  radius: handoff.radius,
  color: handoff.color,
  ballId: handoff.ballId,
  timestamp: Date.now()
});
```

**How I line up `y` when Window B is placed slightly lower than Window A:**  
First, each window translates its own viewport origin into shared desktop space inside `computeWindowBounds(winLike, id, label)` (`physics.js:29-54`), accounting for browser top chrome (`chromeOffsetY = Math.max(0, outerHeight - innerHeight)` at `physics.js:38`) and side frame (`chromeOffsetX` at `physics.js:39`) such that `selfBounds.y = screenY + chromeOffsetY` (`physics.js:45`).

When Window A sends the orb out its right edge (`physics.js:318-346`), it computes the exact parametric crossing height `yAtHit = prevY + (ball.y - prevY) * tHit` (`physics.js:322`) and converts it to absolute desktop space: `screenY: selfBounds.y + yAtHit` (`physics.js:337`).

When Window B (placed say `120px` lower, so `winB.y = winA.y + 120`) receives that message in `handleChannelMessage()` (`app.js:328-348`), it refreshes its own `selfBounds` and calls `receiveHandoffBall(payload, selfBounds)` (`physics.js:509-541`):

```js
if (payload.entryEdge === 'left') {
  localX = edgeInset;
  localY = clamp(payload.screenY - selfBounds.y, axisMargin, selfBounds.height - axisMargin);
} else if (payload.entryEdge === 'right') {
  localX = selfBounds.width - edgeInset;
  localY = clamp(payload.screenY - selfBounds.y, axisMargin, selfBounds.height - axisMargin);
}
```

Subtracting Window B's `selfBounds.y` from the incoming desktop `payload.screenY` (`physics.js:518` and `physics.js:521`) shifts the orb `120px` higher in Window B's local canvas coordinates such that it emerges at the exact same physical height on your screen... and the exact same formula (`payload.screenX - selfBounds.x` at `physics.js:523` and `physics.js:526`) aligns horizontal X coordinates for vertical top/bottom portals.

### Question 02
> *Walk me through the exact frame where the ball hits the portal edge. How do you stop the first window from sending multiple handoff messages and spawning duplicate balls?*

On the exact `requestAnimationFrame` tick inside `renderFrame(ts)` (`app.js:579-644`), here is the step-by-step sequence when an orb reaches a linked edge:

1. **Parametric edge-crossing check & split-ball seam preview (`physics.js:283-358`):** `stepBall()` clamps `dt` to `MAX_DT_SEC = 0.05`, integrates `(ball.x, ball.y)`, and checks if the orb reaches a linked edge (like `ball.x + r >= w && ball.vx > 0` at `physics.js:318`). While the orb is straddling the bezel (`w - r < ball.x < w`), it returns a lightweight `portalGhost` (not a handoff) so Window B previews the emerging half. On the exact frame the orb's center crosses (`ball.x >= w`), it checks `yAtHit` against `[p.overlapStart, p.overlapEnd]` (`physics.js:322-323`) and triggers the handoff.
2. **Layer 1 — Synchronous `inFlightHandoff` lock (`physics.js:290`, `327`, `373`, `418`, `466`):** Right before returning the `handoff` object, `stepBall()` sets `ball.inFlightHandoff = true`. At the very top of `stepBall()` (`physics.js:290-292`), any ball with `inFlightHandoff === true` immediately returns `{ bouncedEdges, handoff: null, portalGhost: null }`... so the physics engine itself can never emit a second handoff for that orb.
3. **Layer 2 — Atomic removal on that exact crossing frame (`app.js:619-639`):** Back in `renderFrame()`, when `result.handoff` is truthy (`app.js:619`), I spawn the exit warp ring & particles, call `broadcastHandoff(result.handoff)`, and immediately `continue` **without** pushing `ball` into `remainingBalls`. At the end of the loop, `balls = remainingBalls;` (`app.js:639`) removes the orb from Window A on that exact same frame — it is already gone before the next animation frame ever starts.
4. **Layer 3 — Receiver-side `transferId` idempotency & grace guard (`app.js:50`, `330`, `physics.js:294-299`):** Every handoff gets a unique UUID `transferId`. On the receiving window, `handleChannelMessage()` checks `if (msg.transferId && seenTransfers.has(msg.transferId)) return;` (`app.js:330`) before creating the orb (old IDs are pruned after 5s at `app.js:1001-1003`), and `receiveHandoffBall()` attaches a 6-frame `portalGraceTicks` + `entryEdge` lock so gravity cannot bounce the orb right back across the same seam.

## Future Extensions (Beyond Scope)

If I extend PortalTab into a full multi-window arcade physics playground, here are the upgrades I would build next...

- **Multi-Window Space Cadet Pinball Mode:** Adding interactive left/right flippers at the bottom drain of each chamber, lit target bumpers, and combo multipliers such that you can flick a ball from Window A's flipper through a glowing portal straight into Window B's scoring ramp.
- **Gravity Wells, Repulsors & Custom Obstacles:** Letting users place magnetic attractors, bumpers, and angled deflectors inside each window to build multi-window Rube Goldberg chains across 3 or 4 browser windows.
- **Cross-Window Rope / Tethered Orbs:** Linking two orbs across separate windows with a spring constraint synced over `BroadcastChannel` such that pulling an orb in Window A tugs its partner in Window B.

## Keyboard Shortcuts

| Shortcut | Action |
| :--- | :--- |
| `Click & Drag` | Aim slingshot (with clamped trajectory preview) & launch orb |
| `R` | Reset / Spawn Ball in current chamber |
| `+` or `=` | Add extra Orb (up to 5 per chamber, with elastic collisions) |
| `G` | Toggle Zero-G / Gravity mode (synced across linked windows) |
| `M` | Toggle synthesized Web Audio portal & bounce SFX |
| `?` | Open Setup Guide & Shortcuts modal |
| `Esc` | Close splash or shortcuts modal |

## Running Locally (Two Side-by-Side Windows)

Because `BroadcastChannel` requires a shared non-opaque HTTP/HTTPS origin (not `file://`), serve the folder locally:

```sh
python3 -m http.server 8084
```

1. Open `localhost:8084` in Chrome, Edge, or Firefox and click **Open Portal Chamber** (or press `Enter`).
2. Click **`+ Companion Window`** (or open `localhost:8084` in a second browser window) and place the windows side-by-side (or stacked vertically for top/bottom portals).
3. If you open DevTools while testing screen-space alignment, undock DevTools into a separate window so docked panes do not offset `window.outerHeight - window.innerHeight`.

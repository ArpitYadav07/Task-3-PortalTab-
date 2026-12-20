# PortalTab — 2-Window Cross-Window Physics

Script Wars 2026 — Task 03. A vanilla HTML/CSS/JavaScript physics sandbox where a ball can travel between two adjacent browser windows using the BroadcastChannel API.

## Run it

1. Extract the project folder.
2. Open a terminal in this folder and run:
   ```bash
   python -m http.server 8000
   ```
3. Open `http://localhost:8000` in Chrome.
4. Duplicate the tab into a **new browser window** (not just a new tab).
5. Put the two windows side-by-side, with their edges touching and a reasonable vertical overlap.
6. Wait for the HUD to show `PEER CONNECTED` and the portal edge glow.
7. Drag the ball opposite the direction you want it to travel, then release to flick it.

Both windows must use the same origin (same URL and port). `BroadcastChannel` does not communicate between unrelated origins or different browser profiles.

## Features

- Smooth requestAnimationFrame physics using delta time.
- Wall bounce and click/drag flick launch.
- BroadcastChannel peer discovery and periodic heartbeat.
- Window geometry broadcasts on a timer and resize.
- Horizontal left/right adjacency detection using screen coordinates and vertical overlap.
- Cross-window handoff preserves velocity and shared-screen vertical position.
- Sender freezes/removes its ball before sending; receiver validates the intended recipient, message values, and transfer ID before accepting it.
- The two windows deterministically elect one initial ball owner (by window ID), avoiding the previous behavior where both windows started with a ball and a handoff could overwrite the receiver's ball.
- Pointer capture loss also ends a drag cleanly.
- Heartbeat timeout disables the portal when the peer disappears.
- Reset / Spawn Ball and Launch Ball controls.
- No frontend framework or physics engine.

## Files

- `index.html` — HUD, canvas, setup instructions.
- `style.css` — full-viewport layout, HUD, portal glow.
- `app.js` — physics, peer discovery, handoff, heartbeat, and rendering.

## README challenge answers

### Question 01 — What values are sent on handoff? How is Y aligned if the other window is lower?

The `sendHandoff(side)` function sends a `ball:handoff` message with these values: `from` (sender window ID), `to` (peer ID), `transferId` (unique transfer token), `enterFrom` (which edge the receiving ball enters), `screenY` (the ball's vertical position in shared desktop coordinates), `vx`, `vy`, and `sentAt`. The sender's shared vertical position is calculated as `getWindowBounds().y + ball.y`. On the receiving side, `handleMessage()` gets the receiver's own bounds and calculates `localY = message.screenY - myBounds.y`. That subtraction compensates for the receiver window being higher or lower. The result is clamped so the ball remains fully visible.

### Question 02 — What happens on the exact portal frame, and how are duplicate handoffs prevented?

In `integrate(dt)`, after the ball position is updated, the code checks whether its radius has crossed the left or right viewport edge. If that side is an active portal and the ball is moving outward, it calls `sendHandoff()`. That function first checks the `transferred` guard, then sets `transferred = true` and sets the sender's `ball = null` **before** posting the message. The sender therefore has no ball to update or hand off again. The receiver stores each `transferId` in `receivedTransfers` and ignores a duplicate ID. It sends a `ball:ack` after accepting the transfer. The receiver also checks that `message.to` matches its own window ID and that the message came from the currently selected peer. It validates the coordinates and velocity values before creating a ball. Together, sender-side freezing, intended-recipient validation, and receiver-side deduplication prevent duplicate or malformed transfers.

## Testing checklist

- [ ] Open the same URL in two separate browser windows.
- [ ] Confirm both windows show a peer connection.
- [ ] Move windows apart; verify portal status becomes inactive.
- [ ] Place windows side-by-side with vertical overlap; verify edge glow appears.
- [ ] Flick the ball toward the connected edge; verify it appears in the other window.
- [ ] Confirm its direction and speed continue after transfer.
- [ ] Move the peer away or close it; verify the portal deactivates within 1–2 seconds.
- [ ] Use Reset / Spawn Ball if the windows are separated.
- [ ] Resize either window and verify peer geometry updates.
- [ ] Check both browser consoles for errors.

## Screenshots / demo recording

Capture real screenshots or a short recording from your own browser before submission. Recommended files:
- `docs/two-windows-connected.png`
- `docs/portal-handoff.png`
- `docs/peer-disconnected.png`

Do not add fake or placeholder screenshots. The clearest demo shows both windows at once, then a ball crossing from one window into the other.


## Additional reliability notes

The initial ball is not independently created in both windows. Once the windows discover one another, they elect a single initial owner using their unique window IDs; the other window remains ready to receive the handoff. If you test a single window by itself, a local preview ball appears automatically. The Reset / Spawn Ball button remains available if you want to restart manually.

The app still needs a real two-window browser test before submission. In particular, verify the portal geometry with your actual display scaling and window decorations, since browser chrome and operating-system window placement affect screen-coordinate measurements.

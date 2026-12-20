(() => {
  "use strict";

  const CHANNEL_NAME = "portaltab-sync";
  const HEARTBEAT_INTERVAL = 400;
  const PEER_TIMEOUT = 1500;
  const POSITION_BROADCAST_INTERVAL = 250;
  const BALL_RADIUS = 13;
  const MAX_SPEED = 1450;
  const FRICTION = 0.999;
  const channel = ("BroadcastChannel" in window) ? new BroadcastChannel(CHANNEL_NAME) : null;
  const makeId = () => (window.crypto && typeof window.crypto.randomUUID === "function")
    ? window.crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  const id = makeId();
  const $ = (selector) => document.querySelector(selector);
  const canvas = $("#world");
  const ctx = canvas.getContext("2d");

  let width = window.innerWidth;
  let height = window.innerHeight;
  let dpr = Math.max(1, Math.min(2, window.devicePixelRatio || 1));
  let ball = null;
  let peer = null;
  let peerLastSeen = 0;
  let peerBounds = null;
  let portal = { left: false, right: false };
  let lastFrame = 0;
  let lastHeartbeat = 0;
  let lastBoundsBroadcast = 0;
  let fpsFrames = 0;
  let fpsStart = performance.now();
  let fpsValue = 0;
  let dragging = false;
  let dragStart = null;
  let dragCurrent = null;
  let transferred = false;
  let receivedTransfers = new Set();
  let pendingTransfer = null;
  let lastTransferTime = 0;
  let initialBallReconciled = false;
  let animationId = null;
  let destroyed = false;

  function resizeCanvas() {
    width = window.innerWidth;
    height = window.innerHeight;
    dpr = Math.max(1, Math.min(2, window.devicePixelRatio || 1));
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (ball) {
      ball.x = Math.max(BALL_RADIUS, Math.min(width - BALL_RADIUS, ball.x));
      ball.y = Math.max(BALL_RADIUS, Math.min(height - BALL_RADIUS, ball.y));
    }
    broadcastBounds();
  }

  function getWindowBounds() {
    const chromeOffsetY = Math.max(0, window.outerHeight - window.innerHeight);
    return {
      id,
      x: window.screenX,
      y: window.screenY + chromeOffsetY,
      width: window.innerWidth,
      height: window.innerHeight,
      timestamp: Date.now()
    };
  }

  function broadcastBounds() {
    if (!channel) return;
    channel.postMessage({ type: "peer:hello", from: id, bounds: getWindowBounds(), sentAt: Date.now() });
  }

  function sendHeartbeat() {
    if (!channel) return;
    channel.postMessage({ type: "peer:heartbeat", from: id, bounds: getWindowBounds(), sentAt: Date.now() });
  }

  function areAdjacent(a, b) {
    if (!a || !b) return { left: false, right: false };
    const verticalOverlap = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
    if (verticalOverlap <= 30) return { left: false, right: false };
    const tolerance = 85;
    return {
      left: Math.abs(a.x - (b.x + b.width)) <= tolerance,
      right: Math.abs((a.x + a.width) - b.x) <= tolerance
    };
  }

  function updatePeerUI() {
    const connected = Boolean(peer && Date.now() - peerLastSeen < PEER_TIMEOUT);
    const dot = $("#connectionDot");
    $(".connection").classList.toggle("connected", connected);
    $("#connectionText").textContent = connected ? "PEER CONNECTED" : "SEARCHING FOR PEER";
    $("#peerName").textContent = connected ? peer.slice(0, 8) : "Not connected";
    $("#portalState").textContent = portal.left && portal.right ? "Both sides" : portal.left ? "Left active" : portal.right ? "Right active" : "Inactive";
    $("#leftGlow").classList.toggle("active", portal.left);
    $("#rightGlow").classList.toggle("active", portal.right);
    $("#leftLabel").classList.toggle("active", portal.left);
    $("#rightLabel").classList.toggle("active", portal.right);
    $("#bottomStatus").textContent = connected ? "PORTAL LINK ESTABLISHED" : "LOCAL PHYSICS ACTIVE";
    if (dot) dot.title = connected ? "Peer heartbeat received" : "No peer heartbeat";
  }

  function validBounds(bounds) {
    return Boolean(bounds &&
      typeof bounds.id === "string" &&
      Number.isFinite(bounds.x) && Number.isFinite(bounds.y) &&
      Number.isFinite(bounds.width) && bounds.width > 0 &&
      Number.isFinite(bounds.height) && bounds.height > 0);
  }

  function reconcileInitialBall() {
    // Elect the initial ball owner once per peer connection so later heartbeats
    // never overwrite a ball that has been handed off to the other window.
    if (!peer || initialBallReconciled) return;
    initialBallReconciled = true;
    if (id > peer) {
      ball = null;
      transferred = true;
    } else if (id < peer && !ball && !transferred) {
      ball = { x: width * 0.62, y: height * 0.52, vx: 210, vy: 90 };
    }
    updateHud();
  }

  function discoverPeer() {
    if (!peerBounds || !peer || Date.now() - peerLastSeen > PEER_TIMEOUT) {
      portal = { left: false, right: false };
      peer = null;
      peerBounds = null;
      initialBallReconciled = false;
      // Keep an already-owned ball; users can spawn one with Reset if this window had none.
      updatePeerUI();
      return;
    }
    portal = areAdjacent(getWindowBounds(), peerBounds);
    updatePeerUI();
  }

  function handleMessage(message) {
    if (!message || message.from === id) return;
    if (message.type === "peer:hello" || message.type === "peer:heartbeat") {
      if (typeof message.from !== "string" || !validBounds(message.bounds) || message.bounds.id !== message.from) return;
      if (peer !== message.from) initialBallReconciled = false;
      peer = message.from;
      peerBounds = message.bounds;
      peerLastSeen = Date.now();
      if (!initialBallReconciled) reconcileInitialBall();
      discoverPeer();
      return;
    }
    if (message.type === "ball:handoff") {
      if (message.to !== id || message.from !== peer || typeof message.from !== "string" ||
          typeof message.transferId !== "string" ||
          !Number.isFinite(message.screenY) ||
          !Number.isFinite(message.vx) || !Number.isFinite(message.vy) ||
          !["left", "right"].includes(message.enterFrom) ||
          receivedTransfers.has(message.transferId)) return;
      receivedTransfers.add(message.transferId);
      if (receivedTransfers.size > 100) receivedTransfers = new Set(Array.from(receivedTransfers).slice(-50));
      // Translate the shared desktop Y coordinate into this window's local viewport.
      const myBounds = getWindowBounds();
      const localY = message.screenY - myBounds.y;
      const fromLeft = message.enterFrom === "left";
      ball = {
        x: fromLeft ? BALL_RADIUS + 2 : width - BALL_RADIUS - 2,
        y: Math.max(BALL_RADIUS, Math.min(height - BALL_RADIUS, localY)),
        vx: message.vx,
        vy: message.vy
      };
      transferred = false;
      pendingTransfer = null;
      if (channel) channel.postMessage({ type: "ball:ack", from: id, transferId: message.transferId });
      $("#bottomStatus").textContent = "BALL RECEIVED — KEEP IT MOVING";
      updateHud();
      return;
    }
    if (message.type === "ball:ack" && pendingTransfer && message.transferId === pendingTransfer) {
      pendingTransfer = null;
    }
  }

  if (channel) channel.addEventListener("message", event => handleMessage(event.data));

  function sendHandoff(side) {
    if (!channel || !peer || !peerBounds || !ball || transferred || Date.now() - lastTransferTime < 120) return;
    const nowBounds = getWindowBounds();
    const screenY = nowBounds.y + ball.y;
    const transferId = `${id}:${makeId()}`;
    const message = {
      type: "ball:handoff",
      from: id,
      to: peer,
      transferId,
      enterFrom: side === "right" ? "left" : "right",
      screenY,
      vx: ball.vx,
      vy: ball.vy,
      sentAt: Date.now()
    };
    // Freeze/remove the sender's ball before sending; it cannot emit a second handoff.
    transferred = true;
    ball = null;
    pendingTransfer = transferId;
    lastTransferTime = Date.now();
    updateHud();
    channel.postMessage(message);
  }

  function integrate(dt) {
    if (!ball || dragging) return;
    const seconds = Math.min(dt, 0.04) / 1000;
    ball.x += ball.vx * seconds;
    ball.y += ball.vy * seconds;

    // Gentle air resistance, independent of frame rate.
    const damping = Math.pow(FRICTION, dt / 16.667);
    ball.vx *= damping;
    ball.vy *= damping;

    if (ball.y - BALL_RADIUS < 0) {
      ball.y = BALL_RADIUS;
      ball.vy = Math.abs(ball.vy);
    } else if (ball.y + BALL_RADIUS > height) {
      ball.y = height - BALL_RADIUS;
      ball.vy = -Math.abs(ball.vy);
    }

    if (ball.x - BALL_RADIUS <= 0) {
      if (portal.left && ball.vx < 0) sendHandoff("left");
      else {
        ball.x = BALL_RADIUS;
        ball.vx = Math.abs(ball.vx);
      }
    } else if (ball.x + BALL_RADIUS >= width) {
      if (portal.right && ball.vx > 0) sendHandoff("right");
      else {
        ball.x = width - BALL_RADIUS;
        ball.vx = -Math.abs(ball.vx);
      }
    }
  }

  function drawBackground() {
    ctx.clearRect(0, 0, width, height);
    ctx.save();
    ctx.strokeStyle = "rgba(116,145,190,.075)";
    ctx.lineWidth = 1;
    const gap = 42;
    const offset = (performance.now() * 0.004) % gap;
    for (let x = -gap + offset; x < width; x += gap) {
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, height); ctx.stroke();
    }
    for (let y = -gap + offset; y < height; y += gap) {
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(width, y); ctx.stroke();
    }
    ctx.restore();
  }

  function drawBall() {
    if (!ball) return;
    ctx.save();
    const glow = ctx.createRadialGradient(ball.x, ball.y, 2, ball.x, ball.y, 35);
    glow.addColorStop(0, "rgba(105,228,245,.42)");
    glow.addColorStop(1, "rgba(105,228,245,0)");
    ctx.fillStyle = glow;
    ctx.beginPath(); ctx.arc(ball.x, ball.y, 35, 0, Math.PI * 2); ctx.fill();

    const gradient = ctx.createLinearGradient(ball.x - 12, ball.y - 12, ball.x + 12, ball.y + 12);
    gradient.addColorStop(0, "#e9fbff");
    gradient.addColorStop(.45, "#69e4f5");
    gradient.addColorStop(1, "#8b7cff");
    ctx.fillStyle = gradient;
    ctx.shadowColor = "#69e4f5";
    ctx.shadowBlur = 18;
    ctx.beginPath(); ctx.arc(ball.x, ball.y, BALL_RADIUS, 0, Math.PI * 2); ctx.fill();
    ctx.shadowBlur = 0;
    ctx.strokeStyle = "rgba(255,255,255,.75)";
    ctx.lineWidth = 1.2;
    ctx.beginPath(); ctx.arc(ball.x - 3, ball.y - 4, 4, Math.PI, Math.PI * 1.65); ctx.stroke();
    ctx.restore();
  }

  function drawDragGuide() {
    if (!dragging || !dragStart || !dragCurrent) return;
    ctx.save();
    ctx.strokeStyle = "rgba(105,228,245,.8)";
    ctx.lineWidth = 2;
    ctx.setLineDash([5, 6]);
    ctx.beginPath(); ctx.moveTo(dragStart.x, dragStart.y); ctx.lineTo(dragCurrent.x, dragCurrent.y); ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = "#e9fbff";
    ctx.beginPath(); ctx.arc(dragCurrent.x, dragCurrent.y, 4, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
  }

  function updateHud() {
    $("#velocity").textContent = ball ? `${ball.vx.toFixed(0)} / ${ball.vy.toFixed(0)}` : (transferred ? "IN TRANSIT" : "NO BALL — RESET");
    $("#fps").textContent = fpsValue ? String(fpsValue) : "—";
  }

  function frame(now) {
    if (destroyed) return;
    const dt = lastFrame ? now - lastFrame : 16.667;
    lastFrame = now;
    integrate(dt);
    drawBackground();
    drawBall();
    drawDragGuide();

    fpsFrames += 1;
    if (now - fpsStart >= 700) {
      fpsValue = Math.round(fpsFrames * 1000 / (now - fpsStart));
      fpsFrames = 0;
      fpsStart = now;
      updateHud();
    }

    if (now - lastHeartbeat >= HEARTBEAT_INTERVAL) {
      sendHeartbeat();
      lastHeartbeat = now;
      discoverPeer();
    }
    if (now - lastBoundsBroadcast >= POSITION_BROADCAST_INTERVAL) {
      broadcastBounds();
      lastBoundsBroadcast = now;
    }
    animationId = requestAnimationFrame(frame);
  }

  function pointerPosition(event) {
    const rect = canvas.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  canvas.addEventListener("pointerdown", event => {
    if (!ball) return;
    const point = pointerPosition(event);
    const distance = Math.hypot(point.x - ball.x, point.y - ball.y);
    if (distance <= 34) {
      dragging = true;
      dragStart = { x: ball.x, y: ball.y };
      dragCurrent = point;
      canvas.setPointerCapture(event.pointerId);
    }
  });
  canvas.addEventListener("pointermove", event => {
    if (dragging) dragCurrent = pointerPosition(event);
  });
  function releaseDrag() {
    if (!dragging || !ball) return;
    const dx = dragStart.x - dragCurrent.x;
    const dy = dragStart.y - dragCurrent.y;
    const magnitude = Math.hypot(dx, dy);
    if (magnitude > 4) {
      const scale = Math.min(2.8, Math.max(.45, magnitude / 95));
      ball.vx = Math.max(-MAX_SPEED, Math.min(MAX_SPEED, dx * scale));
      ball.vy = Math.max(-MAX_SPEED, Math.min(MAX_SPEED, dy * scale));
    } else {
      ball.vx = (Math.random() - .5) * 700;
      ball.vy = (Math.random() - .5) * 500;
    }
    dragging = false;
    dragStart = null;
    dragCurrent = null;
  }
  canvas.addEventListener("pointerup", releaseDrag);
  canvas.addEventListener("pointercancel", releaseDrag);
  canvas.addEventListener("lostpointercapture", releaseDrag);
  window.addEventListener("pointerup", releaseDrag);

  function spawnBall() {
    transferred = false;
    pendingTransfer = null;
    ball = { x: width * .55, y: height * .5, vx: 230, vy: -110 };
    updateHud();
  }
  $("#resetButton").addEventListener("click", spawnBall);
  $("#launchButton").addEventListener("click", () => {
    if (!ball) spawnBall();
    if (ball) {
      const angle = Math.random() * Math.PI * 2;
      const speed = 420 + Math.random() * 350;
      ball.vx = Math.cos(angle) * speed;
      ball.vy = Math.sin(angle) * speed;
      updateHud();
    }
  });

  $("#dismissSetup").addEventListener("click", () => {
    $("#setupOverlay").classList.add("hidden");
    if ($("#dontShowAgain").checked) {
      try { sessionStorage.setItem("portaltab.hideSetup", "1"); } catch (_) {}
    }
  });
  try {
    if (sessionStorage.getItem("portaltab.hideSetup") === "1") $("#setupOverlay").classList.add("hidden");
  } catch (_) {}

  window.addEventListener("resize", resizeCanvas);
  window.addEventListener("beforeunload", () => {
    destroyed = true;
    if (animationId !== null) cancelAnimationFrame(animationId);
    if (channel) {
      channel.postMessage({ type: "peer:goodbye", from: id, sentAt: Date.now() });
      channel.close();
    }
  });
  if (channel) {
    channel.addEventListener("message", event => {
      if (event.data?.type === "peer:goodbye" && event.data.from === peer) {
        peerLastSeen = 0;
        discoverPeer();
      }
    });
  }

  resizeCanvas();
  broadcastBounds();
  // In a standalone preview, provide a usable ball. If a peer appears first,
  // deterministic ownership in reconcileInitialBall() decides which window starts it.
  window.setTimeout(() => {
    if (!peer && !ball && !transferred) {
      ball = { x: width * 0.62, y: height * 0.52, vx: 210, vy: 90 };
    }
  }, 900);
  animationId = requestAnimationFrame(frame);
})();
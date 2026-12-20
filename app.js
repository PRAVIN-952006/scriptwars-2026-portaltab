(function () {
  'use strict';

  const P = window.PortalTabPhysics;
  const WINDOW_ID = (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function')
    ? crypto.randomUUID()
    : `win-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const WINDOW_LABEL = `WIN-${WINDOW_ID.slice(0, 4).toUpperCase()}`;

  const dom = {
    splashOverlay: document.getElementById('splashOverlay'),
    btnEnterChamber: document.getElementById('btnEnterChamber'),
    stageCanvas: document.getElementById('stageCanvas'),
    radarCanvas: document.getElementById('radarCanvas'),
    windowIdBadge: document.getElementById('windowIdBadge'),
    connDot: document.getElementById('connDot'),
    connStatusText: document.getElementById('connStatusText'),
    peerCountPill: document.getElementById('peerCountPill'),
    boundsReadout: document.getElementById('boundsReadout'),
    handoffCounter: document.getElementById('handoffCounter'),
    btnSpawnPeer: document.getElementById('btnSpawnPeer'),
    btnResetBall: document.getElementById('btnResetBall'),
    btnAddOrb: document.getElementById('btnAddOrb'),
    btnGravity: document.getElementById('btnGravity'),
    btnSound: document.getElementById('btnSound'),
    btnHelp: document.getElementById('btnHelp'),
    helpModal: document.getElementById('helpModal'),
    btnCloseHelp: document.getElementById('btnCloseHelp'),
    toast: document.getElementById('toast'),
    edges: {
      left: document.getElementById('portalEdgeLeft'),
      right: document.getElementById('portalEdgeRight'),
      top: document.getElementById('portalEdgeTop'),
      bottom: document.getElementById('portalEdgeBottom')
    },
    tags: {
      left: document.getElementById('portalTagLeft'),
      right: document.getElementById('portalTagRight'),
      top: document.getElementById('portalTagTop'),
      bottom: document.getElementById('portalTagBottom')
    }
  };

  const ctx = dom.stageCanvas.getContext('2d');
  const radarCtx = dom.radarCanvas.getContext('2d');

  // BroadcastChannel peer mesh & distributed state
  const channel = new BroadcastChannel(P.CHANNEL_NAME);
  const peers = new Map(); // peerId -> { id, label, x, y, width, height, ballCount, lastSeen }
  const seenTransfers = new Map(); // transferId -> timestamp (idempotency guard)
  const remoteGhosts = new Map(); // ballId -> { x, y, radius, color, expiresAt } (split-ball seam renderer)

  let selfBounds = P.computeWindowBounds(window, WINDOW_ID, WINDOW_LABEL);
  let activePortals = { left: null, right: null, top: null, bottom: null };
  let balls = [];
  let particles = [];
  let warpRings = [];
  let handoffTotal = 0;
  let colorCursor = 0;
  let gravityEnabled = false;
  let soundEnabled = false;
  let audioCtx = null;
  let toastTimer = null;

  // Click-and-flick slingshot state
  let dragState = null; // { pointerId, anchorX, anchorY, curX, curY, targetBallId }

  let rafId = null;
  let lastFrameTs = 0;
  let heartbeatTimer = null;
  let geometryPollTimer = null;

  function showToast(msg) {
    dom.toast.textContent = msg;
    dom.toast.hidden = false;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      dom.toast.hidden = true;
    }, 2200);
  }

  function applyGravityUI(enabled) {
    gravityEnabled = Boolean(enabled);
    dom.btnGravity.textContent = gravityEnabled ? 'Gravity: On' : 'Zero-G';
    dom.btnGravity.classList.toggle('is-active', gravityEnabled);
  }

  // Synthesized Web Audio SFX (100% pure browser API, zero external assets)
  function playTone(type) {
    if (!soundEnabled) return;
    try {
      if (!audioCtx) {
        const AudioCtor = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtor) return;
        audioCtx = new AudioCtor();
      }
      if (audioCtx.state === 'suspended') audioCtx.resume();
      const now = audioCtx.currentTime;
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.connect(gain);
      gain.connect(audioCtx.destination);

      if (type === 'portal-out') {
        osc.type = 'sine';
        osc.frequency.setValueAtTime(320, now);
        osc.frequency.exponentialRampToValueAtTime(840, now + 0.16);
        gain.gain.setValueAtTime(0.08, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
        osc.start(now);
        osc.stop(now + 0.18);
      } else if (type === 'portal-in') {
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(760, now);
        osc.frequency.exponentialRampToValueAtTime(380, now + 0.16);
        gain.gain.setValueAtTime(0.08, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
        osc.start(now);
        osc.stop(now + 0.18);
      } else {
        osc.type = 'sine';
        osc.frequency.setValueAtTime(190, now);
        osc.frequency.exponentialRampToValueAtTime(110, now + 0.06);
        gain.gain.setValueAtTime(0.045, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.07);
        osc.start(now);
        osc.stop(now + 0.07);
      }
    } catch (err) {
      // Ignore audio autoplay errors gracefully
    }
  }

  function resizeCanvas() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = window.innerWidth;
    const h = window.innerHeight;
    dom.stageCanvas.width = Math.round(w * dpr);
    dom.stageCanvas.height = Math.round(h * dpr);
    dom.stageCanvas.style.width = `${w}px`;
    dom.stageCanvas.style.height = `${h}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    selfBounds = P.computeWindowBounds(window, WINDOW_ID, WINDOW_LABEL);
    for (const ball of balls) {
      ball.x = P.clamp(ball.x, ball.radius, Math.max(ball.radius, w - ball.radius));
      ball.y = P.clamp(ball.y, ball.radius, Math.max(ball.radius, h - ball.radius));
    }
    refreshPortalsAndHUD();
  }

  function spawnParticles(x, y, color, count, speedScale = 1) {
    for (let i = 0; i < count; i++) {
      const ang = Math.random() * Math.PI * 2;
      const spd = (55 + Math.random() * 190) * speedScale;
      particles.push({
        x,
        y,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd,
        life: 0.35 + Math.random() * 0.35,
        maxLife: 0.7,
        size: 2 + Math.random() * 3,
        color
      });
    }
    if (particles.length > 180) {
      particles.splice(0, particles.length - 180);
    }
  }

  function spawnWarpRing(x, y, color) {
    warpRings.push({
      x,
      y,
      radius: 10,
      maxRadius: 68,
      life: 0.42,
      maxLife: 0.42,
      color
    });
  }

  function spawnLocalBall(replaceAll = false, opts = {}) {
    if (replaceAll) {
      balls = [];
    }
    if (balls.length >= 5) {
      showToast('Max 5 orbs per chamber');
      return null;
    }
    const color = opts.color || P.ORB_COLORS[colorCursor++ % P.ORB_COLORS.length];
    const ball = P.createBall({
      x: opts.x !== undefined ? opts.x : selfBounds.width * 0.5,
      y: opts.y !== undefined ? opts.y : selfBounds.height * 0.52,
      vx: opts.vx !== undefined ? opts.vx : (320 + Math.random() * 160) * (Math.random() < 0.5 ? 1 : -1),
      vy: opts.vy !== undefined ? opts.vy : (120 + Math.random() * 140) * (Math.random() < 0.5 ? 1 : -1),
      color
    });
    balls.push(ball);
    spawnWarpRing(ball.x, ball.y, ball.color);
    spawnParticles(ball.x, ball.y, ball.color, 14, 0.9);
    broadcastHeartbeat();
    return ball;
  }

  // BroadcastChannel Protocol
  function broadcastHeartbeat() {
    selfBounds = P.computeWindowBounds(window, WINDOW_ID, WINDOW_LABEL);
    try {
      channel.postMessage({
        type: 'heartbeat',
        bounds: selfBounds,
        ballCount: balls.length
      });
    } catch (err) {
      // Ignore closed channel during teardown
    }
  }

  function broadcastGhost(ghost) {
    try {
      channel.postMessage({
        type: 'ball-ghost',
        targetId: ghost.targetId,
        entryEdge: ghost.entryEdge,
        depthPx: ghost.depthPx,
        screenX: ghost.screenX,
        screenY: ghost.screenY,
        radius: ghost.radius,
        color: ghost.color,
        ballId: ghost.ballId
      });
    } catch (err) {
      // Ignore closed channel
    }
  }

  function broadcastHandoff(handoff) {
    const transferId = (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function')
      ? crypto.randomUUID()
      : `${WINDOW_ID}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    handoffTotal += 1;
    dom.handoffCounter.textContent = `PORTALS: ${handoffTotal}`;

    // Exact payload sent over BroadcastChannel for seamless cross-window alignment
    channel.postMessage({
      type: 'ball-handoff',
      transferId,
      sourceId: handoff.sourceId,
      targetId: handoff.targetId,
      exitEdge: handoff.exitEdge,
      entryEdge: handoff.entryEdge,
      screenX: handoff.screenX,
      screenY: handoff.screenY,
      vx: handoff.vx,
      vy: handoff.vy,
      radius: handoff.radius,
      color: handoff.color,
      ballId: handoff.ballId,
      timestamp: Date.now()
    });
  }

  function handleChannelMessage(ev) {
    const msg = ev.data;
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'heartbeat' && msg.bounds && msg.bounds.id && msg.bounds.id !== WINDOW_ID) {
      peers.set(msg.bounds.id, {
        ...msg.bounds,
        ballCount: Number(msg.ballCount) || 0,
        lastSeen: Date.now()
      });
      refreshPortalsAndHUD();
      return;
    }

    if (msg.type === 'hello' && msg.id && msg.id !== WINDOW_ID) {
      broadcastHeartbeat();
      return;
    }

    if (msg.type === 'sync-gravity' && msg.sourceId !== WINDOW_ID) {
      applyGravityUI(Boolean(msg.gravityEnabled));
      return;
    }

    if (msg.type === 'bye' && msg.id && msg.id !== WINDOW_ID) {
      const wasLinked = Object.values(activePortals).some((p) => p && p.peerId === msg.id);
      if (peers.delete(msg.id)) {
        refreshPortalsAndHUD();
        if (wasLinked) {
          showToast(`Peer ${msg.label || msg.id.slice(0, 4)} closed — wall sealed`);
        }
      }
      return;
    }

    if (msg.type === 'ball-ghost' && msg.targetId === WINDOW_ID) {
      const r = Number(msg.radius) || P.DEFAULT_RADIUS;
      let gx = 0;
      let gy = 0;
      if (msg.entryEdge === 'left') {
        gx = Number(msg.depthPx) || 0;
        gy = P.clamp(msg.screenY - selfBounds.y, r + 2, selfBounds.height - r - 2);
      } else if (msg.entryEdge === 'right') {
        gx = selfBounds.width - (Number(msg.depthPx) || 0);
        gy = P.clamp(msg.screenY - selfBounds.y, r + 2, selfBounds.height - r - 2);
      } else if (msg.entryEdge === 'top') {
        gx = P.clamp(msg.screenX - selfBounds.x, r + 2, selfBounds.width - r - 2);
        gy = Number(msg.depthPx) || 0;
      } else if (msg.entryEdge === 'bottom') {
        gx = P.clamp(msg.screenX - selfBounds.x, r + 2, selfBounds.width - r - 2);
        gy = selfBounds.height - (Number(msg.depthPx) || 0);
      }
      remoteGhosts.set(msg.ballId, {
        x: gx,
        y: gy,
        radius: r,
        color: msg.color || P.ORB_COLORS[0],
        expiresAt: Date.now() + 120
      });
      return;
    }

    if (msg.type === 'ball-handoff' && msg.targetId === WINDOW_ID) {
      // Receiver-side idempotency guard against duplicate transferIds
      if (msg.transferId && seenTransfers.has(msg.transferId)) return;
      if (msg.transferId) {
        seenTransfers.set(msg.transferId, Date.now());
      }
      if (msg.ballId) {
        remoteGhosts.delete(msg.ballId);
      }

      selfBounds = P.computeWindowBounds(window, WINDOW_ID, WINDOW_LABEL);
      const incomingBall = P.receiveHandoffBall(msg, selfBounds);
      balls.push(incomingBall);
      handoffTotal += 1;
      dom.handoffCounter.textContent = `PORTALS: ${handoffTotal}`;

      spawnWarpRing(incomingBall.x, incomingBall.y, incomingBall.color);
      spawnParticles(incomingBall.x, incomingBall.y, incomingBall.color, 22, 1.15);
      playTone('portal-in');
      broadcastHeartbeat();
    }
  }

  function updatePortalEdgeOverlays() {
    const edgeNames = ['left', 'right', 'top', 'bottom'];
    const arrows = { left: '◄', right: '►', top: '▲', bottom: '▼' };

    for (const edge of edgeNames) {
      const p = activePortals[edge];
      const el = dom.edges[edge];
      const tag = dom.tags[edge];
      if (!p) {
        el.hidden = true;
        continue;
      }
      el.hidden = false;
      tag.textContent = `${arrows[edge]} ${p.peerLabel}`;

      if (edge === 'left' || edge === 'right') {
        el.style.top = `${Math.round(p.overlapStart)}px`;
        el.style.height = `${Math.max(24, Math.round(p.overlapEnd - p.overlapStart))}px`;
      } else {
        el.style.left = `${Math.round(p.overlapStart)}px`;
        el.style.width = `${Math.max(24, Math.round(p.overlapEnd - p.overlapStart))}px`;
      }
    }
  }

  function refreshPortalsAndHUD() {
    const peerList = Array.from(peers.values());
    activePortals = P.findPortalLinks(selfBounds, peerList);
    updatePortalEdgeOverlays();

    const totalWindows = 1 + peerList.length;
    dom.peerCountPill.textContent = `${totalWindows} ${totalWindows === 1 ? 'window' : 'windows'}`;
    dom.boundsReadout.textContent = `POS: ${selfBounds.x}, ${selfBounds.y} · ${selfBounds.width}×${selfBounds.height}`;

    const linkedEdges = Object.values(activePortals).filter(Boolean);
    if (linkedEdges.length > 0) {
      dom.connDot.className = 'conn-dot is-linked';
      const labels = linkedEdges.map((p) => `${p.edge.toUpperCase()}→${p.peerLabel}`).join(' · ');
      dom.connStatusText.textContent = `Portal Linked: ${labels}`;
    } else if (peerList.length > 0) {
      dom.connDot.className = 'conn-dot is-peer';
      dom.connStatusText.textContent = `${peerList.length} peer discovered — move windows side-by-side to open portal`;
    } else {
      dom.connDot.className = 'conn-dot is-solo';
      dom.connStatusText.textContent = 'Solo chamber — click + Companion Window or open a 2nd window';
    }

    renderTopologyRadar(peerList);
  }

  // Live Desktop Topology Mini-Map (shows real relative screen layout of 1, 2, 3+ windows!)
  function renderTopologyRadar(peerList) {
    const rw = dom.radarCanvas.width;
    const rh = dom.radarCanvas.height;
    radarCtx.clearRect(0, 0, rw, rh);

    const allWins = [
      { ...selfBounds, isSelf: true, ballCount: balls.length },
      ...peerList.map((p) => ({ ...p, isSelf: false }))
    ];

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const w of allWins) {
      minX = Math.min(minX, w.x);
      minY = Math.min(minY, w.y);
      maxX = Math.max(maxX, w.x + w.width);
      maxY = Math.max(maxY, w.y + w.height);
    }

    const spanX = Math.max(400, maxX - minX);
    const spanY = Math.max(300, maxY - minY);
    const pad = 12;
    const scale = Math.min((rw - pad * 2) / spanX, (rh - pad * 2) / spanY);
    const offsetX = (rw - spanX * scale) / 2;
    const offsetY = (rh - spanY * scale) / 2;

    for (const w of allWins) {
      const rx = offsetX + (w.x - minX) * scale;
      const ry = offsetY + (w.y - minY) * scale;
      const rwidth = Math.max(18, w.width * scale);
      const rheight = Math.max(14, w.height * scale);

      radarCtx.fillStyle = w.isSelf ? 'rgba(6, 182, 212, 0.2)' : 'rgba(249, 115, 22, 0.16)';
      radarCtx.strokeStyle = w.isSelf ? '#06b6d4' : '#f97316';
      radarCtx.lineWidth = w.isSelf ? 1.8 : 1.3;
      radarCtx.fillRect(rx, ry, rwidth, rheight);
      radarCtx.strokeRect(rx, ry, rwidth, rheight);

      radarCtx.fillStyle = '#e2e8f0';
      radarCtx.font = 'bold 8px ui-monospace, monospace';
      radarCtx.textAlign = 'center';
      radarCtx.textBaseline = 'middle';
      radarCtx.fillText(w.isSelf ? 'THIS' : (w.label || 'PEER').slice(-4), rx + rwidth / 2, ry + rheight / 2);

      if (w.ballCount > 0) {
        radarCtx.beginPath();
        radarCtx.arc(rx + rwidth - 5, ry + 5, 3, 0, Math.PI * 2);
        radarCtx.fillStyle = '#f8fafc';
        radarCtx.fill();
      }
    }
  }

  // Canvas Background Grid + Desktop Coordinate Ruler
  function drawBackground(w, h) {
    ctx.fillStyle = '#050811';
    ctx.fillRect(0, 0, w, h);

    // Subtle spatial grid aligned to shared desktop coordinates so grid lines align across windows!
    const gridSize = 48;
    const offsetX = -(selfBounds.x % gridSize);
    const offsetY = -(selfBounds.y % gridSize);

    ctx.strokeStyle = 'rgba(148, 163, 184, 0.065)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = offsetX; x < w; x += gridSize) {
      ctx.moveTo(x + 0.5, 0);
      ctx.lineTo(x + 0.5, h);
    }
    for (let y = offsetY; y < h; y += gridSize) {
      ctx.moveTo(0, y + 0.5);
      ctx.lineTo(w, y + 0.5);
    }
    ctx.stroke();

    // Subtle desktop coordinate ticks along bottom edge
    ctx.fillStyle = 'rgba(148, 163, 184, 0.18)';
    ctx.font = '9px ui-monospace, monospace';
    ctx.textAlign = 'center';
    for (let x = offsetX; x < w; x += gridSize * 3) {
      if (x > 210 && x < w - 90) {
        ctx.fillText(String(Math.round(selfBounds.x + x)), x, h - 6);
      }
    }
  }

  function drawOrbVisual(x, y, radius, color) {
    const grad = ctx.createRadialGradient(
      x - radius * 0.3,
      y - radius * 0.3,
      2,
      x,
      y,
      radius * 1.45
    );
    grad.addColorStop(0, '#ffffff');
    grad.addColorStop(0.45, color);
    grad.addColorStop(1, 'rgba(6, 182, 212, 0)');

    ctx.beginPath();
    ctx.arc(x, y, radius * 1.45, 0, Math.PI * 2);
    ctx.fillStyle = grad;
    ctx.fill();

    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();

    ctx.beginPath();
    ctx.arc(x - radius * 0.32, y - radius * 0.32, radius * 0.34, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
    ctx.fill();
  }

  function drawSlingshotPreview() {
    if (!dragState) return;
    const dx = dragState.anchorX - dragState.curX;
    const dy = dragState.anchorY - dragState.curY;
    const dist = Math.hypot(dx, dy);
    if (dist < 6) return;

    let launchVx = dx * 5.2;
    let launchVy = dy * 5.2;
    const rawSpeed = Math.hypot(launchVx, launchVy);
    if (rawSpeed > P.MAX_SPEED) {
      const ratio = P.MAX_SPEED / rawSpeed;
      launchVx *= ratio;
      launchVy *= ratio;
    }
    const speed = Math.round(Math.hypot(launchVx, launchVy));

    // Pull cord
    ctx.save();
    ctx.strokeStyle = 'rgba(249, 115, 22, 0.65)';
    ctx.lineWidth = 2;
    ctx.setLineDash([5, 5]);
    ctx.beginPath();
    ctx.moveTo(dragState.anchorX, dragState.anchorY);
    ctx.lineTo(dragState.curX, dragState.curY);
    ctx.stroke();

    // Forward predicted trajectory dots (uses exact clamped velocity)
    ctx.setLineDash([]);
    let px = dragState.anchorX;
    let py = dragState.anchorY;
    let pvx = launchVx;
    let pvy = launchVy;
    const stepDt = 0.035;

    for (let i = 1; i <= 10; i++) {
      if (gravityEnabled) pvy += P.GRAVITY_PX_S2 * stepDt;
      px += pvx * stepDt;
      py += pvy * stepDt;
      ctx.beginPath();
      ctx.arc(px, py, Math.max(1.8, 4.8 - i * 0.3), 0, Math.PI * 2);
      ctx.fillStyle = `rgba(103, 232, 249, ${Math.max(0.15, 0.9 - i * 0.08)})`;
      ctx.fill();
    }

    // Anchor reticle & speed readout
    ctx.beginPath();
    ctx.arc(dragState.anchorX, dragState.anchorY, 22, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(103, 232, 249, 0.55)';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.fillStyle = '#67e8f9';
    ctx.font = 'bold 11px ui-monospace, monospace';
    ctx.textAlign = 'center';
    ctx.fillText(`${speed} px/s`, dragState.anchorX, dragState.anchorY - 30);
    ctx.restore();
  }

  function renderFrame(ts) {
    if (!lastFrameTs) lastFrameTs = ts;
    const dt = (ts - lastFrameTs) / 1000;
    lastFrameTs = ts;

    const w = selfBounds.width;
    const h = selfBounds.height;
    drawBackground(w, h);

    // Pairwise elastic orb-to-orb collisions in Multi-Orb mode
    if (balls.length > 1) {
      const heldId = dragState ? dragState.targetBallId : null;
      const impacts = P.resolveBallCollisions(balls, heldId);
      for (const hit of impacts) {
        spawnParticles(hit.x, hit.y, hit.color, 10, 0.85);
        playTone('bounce');
      }
    }

    // Step physics & handle portal handoffs atomically on the exact crossing frame
    const remainingBalls = [];
    let ballCountChanged = false;

    for (const ball of balls) {
      // If user is currently dragging this exact ball, hold it at anchor until release
      if (dragState && dragState.targetBallId === ball.id) {
        ball.trail.length = 0;
        remainingBalls.push(ball);
        continue;
      }

      const result = P.stepBall(ball, selfBounds, activePortals, dt, {
        gravity: gravityEnabled,
        damped: false
      });

      if (result.portalGhost) {
        broadcastGhost(result.portalGhost);
      }

      if (result.handoff) {
        // Atomic removal: ball is NOT pushed to remainingBalls, preventing duplicate sends!
        ballCountChanged = true;
        spawnWarpRing(ball.x, ball.y, ball.color);
        spawnParticles(ball.x, ball.y, ball.color, 22, 1.15);
        playTone('portal-out');
        broadcastHandoff(result.handoff);
        continue;
      }

      if (result.bouncedEdges.length > 0) {
        spawnParticles(ball.x, ball.y, ball.color, 9, 0.75);
        playTone('bounce');
      }

      ball.trail.push({ x: ball.x, y: ball.y });
      if (ball.trail.length > 18) ball.trail.shift();
      remainingBalls.push(ball);
    }

    balls = remainingBalls;
    if (ballCountChanged) {
      broadcastHeartbeat();
      renderTopologyRadar(Array.from(peers.values()));
    }

    // Update & render warp rings
    for (let i = warpRings.length - 1; i >= 0; i--) {
      const ring = warpRings[i];
      ring.life -= dt;
      if (ring.life <= 0) {
        warpRings.splice(i, 1);
        continue;
      }
      const progress = 1 - ring.life / ring.maxLife;
      const rad = ring.radius + (ring.maxRadius - ring.radius) * progress;
      ctx.beginPath();
      ctx.arc(ring.x, ring.y, rad, 0, Math.PI * 2);
      ctx.strokeStyle = ring.color;
      ctx.globalAlpha = Math.max(0, 1 - progress);
      ctx.lineWidth = 3 * (1 - progress) + 0.5;
      ctx.stroke();
      ctx.globalAlpha = 1;
    }

    // Update & render particles
    for (let i = particles.length - 1; i >= 0; i--) {
      const pt = particles[i];
      pt.life -= dt;
      if (pt.life <= 0) {
        particles.splice(i, 1);
        continue;
      }
      pt.x += pt.vx * dt;
      pt.y += pt.vy * dt;
      pt.vx *= 0.96;
      pt.vy *= 0.96;
      ctx.globalAlpha = Math.max(0, pt.life / pt.maxLife);
      ctx.fillStyle = pt.color;
      ctx.fillRect(pt.x - pt.size / 2, pt.y - pt.size / 2, pt.size, pt.size);
      ctx.globalAlpha = 1;
    }

    // Render emerging split-ball ghosts straddling active portal edges
    const now = Date.now();
    for (const [gid, ghost] of remoteGhosts.entries()) {
      if (now > ghost.expiresAt) {
        remoteGhosts.delete(gid);
        continue;
      }
      drawOrbVisual(ghost.x, ghost.y, ghost.radius, ghost.color);
    }

    // Render balls & glowing motion trails
    for (const ball of balls) {
      for (let i = 0; i < ball.trail.length; i++) {
        const t = ball.trail[i];
        const ratio = (i + 1) / ball.trail.length;
        ctx.beginPath();
        ctx.arc(t.x, t.y, ball.radius * ratio * 0.72, 0, Math.PI * 2);
        ctx.fillStyle = ball.color;
        ctx.globalAlpha = ratio * 0.28;
        ctx.fill();
      }
      ctx.globalAlpha = 1;
      drawOrbVisual(ball.x, ball.y, ball.radius, ball.color);
    }

    drawSlingshotPreview();
    rafId = requestAnimationFrame(renderFrame);
  }

  // Click-and-Flick Slingshot Pointer Controls
  function handlePointerDown(ev) {
    if (ev.button !== 0) return;
    if (!dom.splashOverlay.classList.contains('is-hidden')) return;
    if (!dom.helpModal.hidden) return;

    const rect = dom.stageCanvas.getBoundingClientRect();
    const rawX = ev.clientX - rect.left;
    const rawY = ev.clientY - rect.top;
    const margin = P.DEFAULT_RADIUS + 6;
    const clampedX = P.clamp(rawX, margin, Math.max(margin, selfBounds.width - margin));
    const clampedY = P.clamp(rawY, Math.max(margin, 78), Math.max(margin, selfBounds.height - margin));

    // Grab nearest ball if within 50px, otherwise prepare to slingshot the primary ball (or spawn one)
    let grabbed = null;
    for (const ball of balls) {
      if (Math.hypot(ball.x - rawX, ball.y - rawY) <= ball.radius + 32) {
        grabbed = ball;
        break;
      }
    }

    if (!grabbed && balls.length > 0) {
      grabbed = balls[0];
      grabbed.x = clampedX;
      grabbed.y = clampedY;
      grabbed.vx = 0;
      grabbed.vy = 0;
    } else if (!grabbed) {
      grabbed = spawnLocalBall(false, { x: clampedX, y: clampedY, vx: 0, vy: 0 });
    }

    if (!grabbed) return;

    dragState = {
      pointerId: ev.pointerId,
      anchorX: grabbed.x,
      anchorY: grabbed.y,
      curX: rawX,
      curY: rawY,
      targetBallId: grabbed.id
    };
    dom.stageCanvas.setPointerCapture(ev.pointerId);
  }

  function handlePointerMove(ev) {
    if (!dragState || ev.pointerId !== dragState.pointerId) return;
    const rect = dom.stageCanvas.getBoundingClientRect();
    dragState.curX = ev.clientX - rect.left;
    dragState.curY = ev.clientY - rect.top;
  }

  function finishSlingshot() {
    if (!dragState) return;
    const { anchorX, anchorY, curX, curY, targetBallId } = dragState;
    dragState = null;

    const ball = balls.find((b) => b.id === targetBallId);
    if (!ball) return;

    const dx = anchorX - curX;
    const dy = anchorY - curY;
    const dist = Math.hypot(dx, dy);

    if (dist >= 8) {
      ball.vx = dx * 5.2;
      ball.vy = dy * 5.2;
      P.clampVelocity(ball);
      spawnParticles(ball.x, ball.y, ball.color, 12, 0.9);
      playTone('bounce');
    } else if (Math.hypot(ball.vx, ball.vy) < 40) {
      ball.vx = 420;
      ball.vy = -120;
    }
  }

  function launchCompanionWindow() {
    const screenAvailLeft = (window.screen && typeof window.screen.availLeft === 'number') ? window.screen.availLeft : 0;
    const screenAvailTop = (window.screen && typeof window.screen.availTop === 'number') ? window.screen.availTop : 60;
    const screenAvailW = (window.screen && window.screen.availWidth) ? window.screen.availWidth : 1920;
    const screenAvailH = (window.screen && window.screen.availHeight) ? window.screen.availHeight : 960;
    const screenAvailRight = screenAvailLeft + screenAvailW;

    const baseUrl = new URL(window.location.href);
    baseUrl.searchParams.delete('splash');
    baseUrl.searchParams.set('skipSplash', '1');

    // If current window is maximized/wide (> 72% of screen width), spawn a clean side-by-side pair
    if ((window.outerWidth || window.innerWidth) > screenAvailW * 0.72) {
      const pairW = Math.max(460, Math.min(720, Math.floor(screenAvailW / 2) - 8));
      const pairH = Math.max(480, Math.min(760, screenAvailH - 80));
      const leftStart = screenAvailLeft + Math.max(0, Math.floor((screenAvailW - pairW * 2) / 2));
      const topStart = screenAvailTop + 32;

      const leftUrl = new URL(baseUrl.toString());
      leftUrl.searchParams.delete('companion');
      const rightUrl = new URL(baseUrl.toString());
      rightUrl.searchParams.set('companion', '1');

      const w1 = window.open(
        leftUrl.toString(),
        `portaltab-left-${Date.now()}`,
        `popup=yes,width=${pairW},height=${pairH},left=${leftStart},top=${topStart}`
      );
      const w2 = window.open(
        rightUrl.toString(),
        `portaltab-right-${Date.now() + 1}`,
        `popup=yes,width=${pairW},height=${pairH},left=${leftStart + pairW},top=${topStart}`
      );

      if (!w1 && !w2) {
        showToast('Pop-ups blocked — unmaximize and place 2 browser windows side-by-side');
      } else if (!w2) {
        showToast('1 window opened — unmaximize this window side-by-side to link portals');
      } else {
        showToast('Side-by-side Portal Pair launched!');
      }
      return;
    }

    // Narrow/tiled window: open 1 companion window immediately adjacent on right (or left)
    const w = Math.max(460, Math.min(720, window.outerWidth || 620));
    const h = Math.max(460, Math.min(760, window.outerHeight || 640));
    const rightX = (window.screenX || 0) + (window.outerWidth || w);
    const leftPos = (rightX + w <= screenAvailRight + 40)
      ? rightX
      : Math.max(screenAvailLeft, (window.screenX || 0) - w);
    const topPos = window.screenY || 80;

    baseUrl.searchParams.set('companion', '1');
    const child = window.open(
      baseUrl.toString(),
      `portaltab-${Date.now()}`,
      `popup=yes,width=${w},height=${h},left=${leftPos},top=${topPos}`
    );
    if (!child) {
      showToast('Pop-up blocked — open this URL in a 2nd browser window side-by-side');
    } else {
      showToast('Companion Portal Chamber launched!');
    }
  }

  function initSplash() {
    const params = new URLSearchParams(window.location.search);
    const forceSplash = params.get('splash') === '1';
    const skipSplash = params.get('skipSplash') === '1' || (!forceSplash && params.get('companion') === '1');

    if (skipSplash) {
      dom.splashOverlay.classList.add('is-hidden');
      return;
    }

    let splitting = false;
    function openRift() {
      if (splitting) return;
      splitting = true;
      dom.splashOverlay.classList.add('is-splitting');
      setTimeout(() => {
        dom.splashOverlay.classList.add('is-hidden');
        dom.splashOverlay.classList.remove('is-splitting');
      }, 880);
    }

    dom.btnEnterChamber.addEventListener('click', (ev) => {
      ev.stopPropagation();
      openRift();
    });
    dom.splashOverlay.addEventListener('click', openRift);
    window.addEventListener('keydown', function onSplashKey(ev) {
      if (splitting || dom.splashOverlay.classList.contains('is-hidden')) {
        window.removeEventListener('keydown', onSplashKey);
        return;
      }
      if (ev.key === 'Enter' || ev.key === ' ' || ev.key === 'Escape') {
        ev.preventDefault();
        openRift();
        window.removeEventListener('keydown', onSplashKey);
      }
    });
  }

  function bindEvents() {
    channel.addEventListener('message', handleChannelMessage);
    window.addEventListener('resize', resizeCanvas);

    dom.stageCanvas.addEventListener('pointerdown', handlePointerDown);
    dom.stageCanvas.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', finishSlingshot);
    window.addEventListener('pointercancel', finishSlingshot);

    dom.btnSpawnPeer.addEventListener('click', launchCompanionWindow);
    dom.btnResetBall.addEventListener('click', () => {
      spawnLocalBall(true);
      showToast('Orb reset in this chamber');
    });
    dom.btnAddOrb.addEventListener('click', () => spawnLocalBall(false));

    dom.btnGravity.addEventListener('click', () => {
      applyGravityUI(!gravityEnabled);
      try {
        channel.postMessage({ type: 'sync-gravity', sourceId: WINDOW_ID, gravityEnabled });
      } catch (err) {
        // Ignore closed channel
      }
      showToast(gravityEnabled ? 'Gravity mode enabled' : 'Zero-G mode enabled');
    });

    dom.btnSound.addEventListener('click', () => {
      soundEnabled = !soundEnabled;
      dom.btnSound.textContent = soundEnabled ? 'SFX: On' : 'SFX: Off';
      dom.btnSound.classList.toggle('is-active', soundEnabled);
      if (soundEnabled) playTone('portal-in');
    });

    dom.btnHelp.addEventListener('click', () => { dom.helpModal.hidden = false; });
    dom.btnCloseHelp.addEventListener('click', () => { dom.helpModal.hidden = true; });
    dom.helpModal.addEventListener('click', (ev) => {
      if (ev.target === dom.helpModal) dom.helpModal.hidden = true;
    });

    window.addEventListener('keydown', (ev) => {
      if (!dom.splashOverlay.classList.contains('is-hidden')) return;
      if (ev.key === 'Escape') {
        if (!dom.helpModal.hidden) dom.helpModal.hidden = true;
        return;
      }
      if (!dom.helpModal.hidden) return;

      const k = ev.key.toLowerCase();
      if (k === 'r') {
        spawnLocalBall(true);
        showToast('Orb reset in this chamber');
      } else if (ev.key === '+' || ev.key === '=') {
        spawnLocalBall(false);
      } else if (k === 'g') {
        dom.btnGravity.click();
      } else if (k === 'm') {
        dom.btnSound.click();
      } else if (ev.key === '?') {
        dom.helpModal.hidden = !dom.helpModal.hidden;
      }
    });

    // Clean teardown on beforeunload / pagehide (User Story #10)
    function teardown() {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      if (heartbeatTimer !== null) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
      if (geometryPollTimer !== null) {
        clearInterval(geometryPollTimer);
        geometryPollTimer = null;
      }
      try {
        channel.postMessage({ type: 'bye', id: WINDOW_ID, label: WINDOW_LABEL });
        channel.close();
      } catch (err) {
        // Channel already closed
      }
    }

    window.addEventListener('beforeunload', teardown);
    window.addEventListener('pagehide', teardown);
  }

  function init() {
    dom.windowIdBadge.textContent = WINDOW_LABEL;
    resizeCanvas();
    bindEvents();
    initSplash();

    // Announce presence & start heartbeat + geometry watcher
    channel.postMessage({ type: 'hello', id: WINDOW_ID, label: WINDOW_LABEL });
    broadcastHeartbeat();

    heartbeatTimer = setInterval(() => {
      const now = Date.now();
      const expired = P.pruneExpiredPeers(peers, now, P.PEER_TIMEOUT_MS);
      if (expired.length > 0) {
        const hadLinked = expired.some((id) => Object.values(activePortals).some((p) => p && p.peerId === id));
        refreshPortalsAndHUD();
        if (hadLinked) {
          showToast('Peer timed out — portal edge sealed as solid wall');
        }
      }
      // Prune old transferIds (> 5s) to prevent memory growth
      for (const [tid, ts] of seenTransfers.entries()) {
        if (now - ts > 5000) seenTransfers.delete(tid);
      }
      broadcastHeartbeat();
    }, P.HEARTBEAT_INTERVAL_MS);

    // Fast window-move detection (screenX/screenY don't fire a DOM event when dragging)
    geometryPollTimer = setInterval(() => {
      const latest = P.computeWindowBounds(window, WINDOW_ID, WINDOW_LABEL);
      if (P.boundsChanged(selfBounds, latest)) {
        selfBounds = latest;
        refreshPortalsAndHUD();
        broadcastHeartbeat();
      }
    }, 120);

    // If companion window opened alongside an existing peer, stay ready to receive;
    // otherwise spawn the initial glowing orb automatically.
    const params = new URLSearchParams(window.location.search);
    if (params.get('companion') !== '1') {
      setTimeout(() => {
        if (balls.length === 0) {
          const hasPeerWithBall = Array.from(peers.values()).some((p) => p.ballCount > 0);
          if (!hasPeerWithBall) {
            spawnLocalBall(false, {
              x: selfBounds.width * 0.35,
              y: selfBounds.height * 0.52,
              vx: 410,
              vy: -95
            });
          }
        }
      }, 260);
    }

    rafId = requestAnimationFrame(renderFrame);
  }

  init();
})();

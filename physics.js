(function (global) {
  'use strict';

  const CHANNEL_NAME = 'portaltab-sync';
  const HEARTBEAT_INTERVAL_MS = 250;
  const PEER_TIMEOUT_MS = 1600; // Reverts portal to solid wall within 1.6s (strictly < 2s; resilient to background tab throttling)
  const EDGE_TOLERANCE_PX = 110; // Accounts for macOS/Windows window shadows & slight gaps
  const MAX_INTERIOR_OVERLAP_PX = 35; // Rejects stacked/overlapping windows from falsely linking
  const MIN_OVERLAP_PX = 44; // Strictly >= 2 * DEFAULT_RADIUS + 8 so an orb physically fits through any portal
  const MAX_CHROME_OFFSET_X = 24; // Caps horizontal frame offset so docked side DevTools cannot corrupt X alignment
  const MAX_DT_SEC = 0.05;
  const DEFAULT_RADIUS = 18;
  const MAX_SPEED = 1650;
  const GRAVITY_PX_S2 = 920;
  const PORTAL_GRACE_TICKS = 6;

  const ORB_COLORS = [
    '#06b6d4',
    '#f97316',
    '#a855f7',
    '#10b981',
    '#f43f5e'
  ];

  function clamp(val, min, max) {
    return Math.max(min, Math.min(max, val));
  }

  function computeWindowBounds(winLike, id, label) {
    const innerWidth = Math.max(100, Number(winLike.innerWidth) || 800);
    const innerHeight = Math.max(100, Number(winLike.innerHeight) || 600);
    const outerWidth = Number(winLike.outerWidth) || innerWidth;
    const outerHeight = Number(winLike.outerHeight) || innerHeight;
    const screenX = Number(winLike.screenX) || 0;
    const screenY = Number(winLike.screenY) || 0;

    // Account for browser top chrome (tabs + address bar) and subtle side frame
    const chromeOffsetY = Math.max(0, outerHeight - innerHeight);
    const chromeOffsetX = clamp(Math.round((outerWidth - innerWidth) / 2), 0, MAX_CHROME_OFFSET_X);

    return {
      id,
      label: label || id.slice(0, 6).toUpperCase(),
      x: screenX + chromeOffsetX,
      y: screenY + chromeOffsetY,
      rawScreenX: screenX,
      rawScreenY: screenY,
      chromeOffsetX,
      chromeOffsetY,
      width: innerWidth,
      height: innerHeight,
      timestamp: Date.now()
    };
  }

  function boundsChanged(a, b) {
    if (!a || !b) return true;
    return (
      a.x !== b.x ||
      a.y !== b.y ||
      a.width !== b.width ||
      a.height !== b.height
    );
  }

  /**
   * Discovers active portal connections on all 4 edges (left, right, top, bottom)
   * across any number of open peer windows (2, 3, 4+ multi-window mesh).
   * Uses signed edge gaps to reject stacked/overlapping windows and breaks
   * diagonal corner ties by preferring the axis with larger overlap.
   */
  function findPortalLinks(selfBounds, peersArray, tolerancePx = EDGE_TOLERANCE_PX) {
    const portals = {
      left: null,
      right: null,
      top: null,
      bottom: null
    };
    if (!selfBounds || !Array.isArray(peersArray) || peersArray.length === 0) {
      return portals;
    }

    const selfRight = selfBounds.x + selfBounds.width;
    const selfBottom = selfBounds.y + selfBounds.height;

    for (const peer of peersArray) {
      if (!peer || peer.id === selfBounds.id) continue;

      const peerRight = peer.x + peer.width;
      const peerBottom = peer.y + peer.height;

      // Compute shared vertical and horizontal overlap intervals
      const vStart = Math.max(selfBounds.y, peer.y);
      const vEnd = Math.min(selfBottom, peerBottom);
      const vOverlap = vEnd - vStart;

      const hStart = Math.max(selfBounds.x, peer.x);
      const hEnd = Math.min(selfRight, peerRight);
      const hOverlap = hEnd - hStart;

      // Reject windows that substantially overlap interiors (stacked on top of each other)
      if (vOverlap > MAX_INTERIOR_OVERLAP_PX && hOverlap > MAX_INTERIOR_OVERLAP_PX) {
        continue;
      }

      const preferHorizontal = vOverlap >= hOverlap;

      // Horizontal (left/right) portals
      if (vOverlap >= MIN_OVERLAP_PX && (preferHorizontal || hOverlap < MIN_OVERLAP_PX)) {
        const rightSignedGap = peer.x - selfRight;
        if (rightSignedGap >= -MAX_INTERIOR_OVERLAP_PX && rightSignedGap <= tolerancePx) {
          const gap = Math.abs(rightSignedGap);
          if (!portals.right || gap < portals.right.gap) {
            portals.right = {
              edge: 'right',
              entryEdge: 'left',
              peerId: peer.id,
              peerLabel: peer.label || peer.id.slice(0, 6).toUpperCase(),
              gap,
              overlapStart: vStart - selfBounds.y,
              overlapEnd: vEnd - selfBounds.y
            };
          }
        }

        const leftSignedGap = selfBounds.x - peerRight;
        if (leftSignedGap >= -MAX_INTERIOR_OVERLAP_PX && leftSignedGap <= tolerancePx) {
          const gap = Math.abs(leftSignedGap);
          if (!portals.left || gap < portals.left.gap) {
            portals.left = {
              edge: 'left',
              entryEdge: 'right',
              peerId: peer.id,
              peerLabel: peer.label || peer.id.slice(0, 6).toUpperCase(),
              gap,
              overlapStart: vStart - selfBounds.y,
              overlapEnd: vEnd - selfBounds.y
            };
          }
        }
      }

      // Vertical (top/bottom) portals — Optional Tie-Breaker
      if (hOverlap >= MIN_OVERLAP_PX && (!preferHorizontal || vOverlap < MIN_OVERLAP_PX)) {
        const bottomSignedGap = peer.y - selfBottom;
        if (bottomSignedGap >= -MAX_INTERIOR_OVERLAP_PX && bottomSignedGap <= tolerancePx) {
          const gap = Math.abs(bottomSignedGap);
          if (!portals.bottom || gap < portals.bottom.gap) {
            portals.bottom = {
              edge: 'bottom',
              entryEdge: 'top',
              peerId: peer.id,
              peerLabel: peer.label || peer.id.slice(0, 6).toUpperCase(),
              gap,
              overlapStart: hStart - selfBounds.x,
              overlapEnd: hEnd - selfBounds.x
            };
          }
        }

        const topSignedGap = selfBounds.y - peerBottom;
        if (topSignedGap >= -MAX_INTERIOR_OVERLAP_PX && topSignedGap <= tolerancePx) {
          const gap = Math.abs(topSignedGap);
          if (!portals.top || gap < portals.top.gap) {
            portals.top = {
              edge: 'top',
              entryEdge: 'bottom',
              peerId: peer.id,
              peerLabel: peer.label || peer.id.slice(0, 6).toUpperCase(),
              gap,
              overlapStart: hStart - selfBounds.x,
              overlapEnd: hEnd - selfBounds.x
            };
          }
        }
      }
    }

    return portals;
  }

  function pruneExpiredPeers(peerMap, nowMs = Date.now(), timeoutMs = PEER_TIMEOUT_MS) {
    const removedIds = [];
    for (const [id, peer] of peerMap.entries()) {
      if (nowMs - peer.lastSeen > timeoutMs) {
        peerMap.delete(id);
        removedIds.push(id);
      }
    }
    return removedIds;
  }

  function createBall(options = {}) {
    const speed = options.speed !== undefined ? options.speed : 380;
    const angle = options.angle !== undefined ? options.angle : -0.35;
    return {
      id: options.id || `orb-${Math.random().toString(36).slice(2, 9)}`,
      x: options.x !== undefined ? options.x : 180,
      y: options.y !== undefined ? options.y : 180,
      vx: options.vx !== undefined ? options.vx : Math.cos(angle) * speed,
      vy: options.vy !== undefined ? options.vy : Math.sin(angle) * speed,
      radius: options.radius || DEFAULT_RADIUS,
      color: options.color || ORB_COLORS[0],
      trail: [],
      inFlightHandoff: false,
      portalGraceTicks: options.portalGraceTicks || 0,
      entryEdge: options.entryEdge || null
    };
  }

  function clampVelocity(ball) {
    const speed = Math.hypot(ball.vx, ball.vy);
    if (speed > MAX_SPEED) {
      const ratio = MAX_SPEED / speed;
      ball.vx *= ratio;
      ball.vy *= ratio;
    }
  }

  /**
   * Pairwise 2D elastic circle-circle collision solver for Multi-Orb mode.
   * Returns collision impact points [{ x, y, color }] for sparks & SFX.
   */
  function resolveBallCollisions(balls, heldBallId = null) {
    const impacts = [];
    for (let i = 0; i < balls.length; i++) {
      const a = balls[i];
      if (!a || a.inFlightHandoff || a.id === heldBallId) continue;
      for (let j = i + 1; j < balls.length; j++) {
        const b = balls[j];
        if (!b || b.inFlightHandoff || b.id === heldBallId) continue;

        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dist = Math.hypot(dx, dy);
        const minDist = a.radius + b.radius;

        if (dist > 0.0001 && dist < minDist) {
          const nx = dx / dist;
          const ny = dy / dist;

          // Positional separation so orbs never stick together
          const overlap = (minDist - dist) * 0.5;
          a.x -= nx * overlap;
          a.y -= ny * overlap;
          b.x += nx * overlap;
          b.y += ny * overlap;

          // Relative velocity along normal (only resolve if moving toward each other)
          const rvx = b.vx - a.vx;
          const rvy = b.vy - a.vy;
          const velAlongNormal = rvx * nx + rvy * ny;
          if (velAlongNormal < 0) {
            const impulse = -velAlongNormal;
            a.vx -= impulse * nx;
            a.vy -= impulse * ny;
            b.vx += impulse * nx;
            b.vy += impulse * ny;
            clampVelocity(a);
            clampVelocity(b);

            impacts.push({
              x: (a.x + b.x) * 0.5,
              y: (a.y + b.y) * 0.5,
              color: a.color
            });
          }
        }
      }
    }
    return impacts;
  }

  /**
   * Advances one ball by dt seconds (frame-rate independent).
   * Uses parametric edge-crossing intersection (yAtHit / xAtHit) to prevent
   * high-velocity diagonal corner tunneling, honors portalGraceTicks + entryEdge
   * to eliminate gravity ping-pong, and emits portalGhost while straddling a seam
   * for seamless split-ball rendering across window borders.
   *
   * Returns { bouncedEdges: string[], handoff: object | null, portalGhost: object | null }.
   */
  function stepBall(ball, selfBounds, portals, dtSec, config = {}) {
    const dt = Math.min(Math.max(0, dtSec), MAX_DT_SEC);
    const restitution = config.damped ? 0.92 : 1.0;
    const gravityOn = Boolean(config.gravity);
    const bouncedEdges = [];
    let portalGhost = null;

    if (ball.inFlightHandoff) {
      return { bouncedEdges, handoff: null, portalGhost: null };
    }

    if (ball.portalGraceTicks > 0) {
      ball.portalGraceTicks -= 1;
      if (ball.portalGraceTicks === 0) {
        ball.entryEdge = null;
      }
    }

    if (gravityOn) {
      ball.vy += GRAVITY_PX_S2 * dt;
    }

    clampVelocity(ball);
    const prevX = ball.x;
    const prevY = ball.y;
    ball.x += ball.vx * dt;
    ball.y += ball.vy * dt;

    const r = ball.radius;
    const w = selfBounds.width;
    const h = selfBounds.height;

    const canExit = (edge) => !(ball.portalGraceTicks > 0 && ball.entryEdge === edge);

    // 1. RIGHT edge check
    if (ball.x + r >= w && ball.vx > 0) {
      const p = portals.right;
      const dx = ball.x - prevX;
      const tHit = dx > 0.0001 ? clamp((w - prevX) / dx, 0, 1) : 1;
      const yAtHit = prevY + (ball.y - prevY) * tHit;
      const insidePortal = Boolean(p && canExit('right') && yAtHit >= p.overlapStart && yAtHit <= p.overlapEnd);

      if (insidePortal) {
        if (ball.x >= w) {
          ball.inFlightHandoff = true;
          return {
            bouncedEdges,
            portalGhost: null,
            handoff: {
              targetId: p.peerId,
              sourceId: selfBounds.id,
              exitEdge: 'right',
              entryEdge: 'left',
              screenX: selfBounds.x + w,
              screenY: selfBounds.y + yAtHit,
              vx: ball.vx,
              vy: ball.vy,
              radius: r,
              color: ball.color,
              ballId: ball.id
            }
          };
        }
        // Straddling the right portal seam: emit ghost so neighbor draws emerging half
        portalGhost = {
          targetId: p.peerId,
          entryEdge: 'left',
          depthPx: ball.x - w,
          screenY: selfBounds.y + ball.y,
          radius: r,
          color: ball.color,
          ballId: ball.id
        };
      } else {
        ball.x = w - r;
        ball.vx = -Math.abs(ball.vx) * restitution;
        bouncedEdges.push('right');
      }
    }

    // 2. LEFT edge check
    if (ball.x - r <= 0 && ball.vx < 0) {
      const p = portals.left;
      const dx = prevX - ball.x;
      const tHit = dx > 0.0001 ? clamp(prevX / dx, 0, 1) : 1;
      const yAtHit = prevY + (ball.y - prevY) * tHit;
      const insidePortal = Boolean(p && canExit('left') && yAtHit >= p.overlapStart && yAtHit <= p.overlapEnd);

      if (insidePortal) {
        if (ball.x <= 0) {
          ball.inFlightHandoff = true;
          return {
            bouncedEdges,
            portalGhost: null,
            handoff: {
              targetId: p.peerId,
              sourceId: selfBounds.id,
              exitEdge: 'left',
              entryEdge: 'right',
              screenX: selfBounds.x,
              screenY: selfBounds.y + yAtHit,
              vx: ball.vx,
              vy: ball.vy,
              radius: r,
              color: ball.color,
              ballId: ball.id
            }
          };
        }
        portalGhost = {
          targetId: p.peerId,
          entryEdge: 'right',
          depthPx: -ball.x,
          screenY: selfBounds.y + ball.y,
          radius: r,
          color: ball.color,
          ballId: ball.id
        };
      } else {
        ball.x = r;
        ball.vx = Math.abs(ball.vx) * restitution;
        bouncedEdges.push('left');
      }
    }

    // 3. BOTTOM edge check (Optional Tie-Breaker: vertical portal)
    if (ball.y + r >= h && ball.vy > 0) {
      const p = portals.bottom;
      const dy = ball.y - prevY;
      const tHit = dy > 0.0001 ? clamp((h - prevY) / dy, 0, 1) : 1;
      const xAtHit = prevX + (ball.x - prevX) * tHit;
      const insidePortal = Boolean(p && canExit('bottom') && xAtHit >= p.overlapStart && xAtHit <= p.overlapEnd);

      if (insidePortal) {
        if (ball.y >= h) {
          ball.inFlightHandoff = true;
          return {
            bouncedEdges,
            portalGhost: null,
            handoff: {
              targetId: p.peerId,
              sourceId: selfBounds.id,
              exitEdge: 'bottom',
              entryEdge: 'top',
              screenX: selfBounds.x + xAtHit,
              screenY: selfBounds.y + h,
              vx: ball.vx,
              vy: ball.vy,
              radius: r,
              color: ball.color,
              ballId: ball.id
            }
          };
        }
        portalGhost = {
          targetId: p.peerId,
          entryEdge: 'top',
          depthPx: ball.y - h,
          screenX: selfBounds.x + ball.x,
          radius: r,
          color: ball.color,
          ballId: ball.id
        };
      } else {
        ball.y = h - r;
        ball.vy = -Math.abs(ball.vy) * restitution;
        if (gravityOn && Math.abs(ball.vy) < 42) {
          ball.vy = 0;
        }
        bouncedEdges.push('bottom');
      }
    }

    // 4. TOP edge check (Optional Tie-Breaker: vertical portal)
    if (ball.y - r <= 0 && ball.vy < 0) {
      const p = portals.top;
      const dy = prevY - ball.y;
      const tHit = dy > 0.0001 ? clamp(prevY / dy, 0, 1) : 1;
      const xAtHit = prevX + (ball.x - prevX) * tHit;
      const insidePortal = Boolean(p && canExit('top') && xAtHit >= p.overlapStart && xAtHit <= p.overlapEnd);

      if (insidePortal) {
        if (ball.y <= 0) {
          ball.inFlightHandoff = true;
          return {
            bouncedEdges,
            portalGhost: null,
            handoff: {
              targetId: p.peerId,
              sourceId: selfBounds.id,
              exitEdge: 'top',
              entryEdge: 'bottom',
              screenX: selfBounds.x + xAtHit,
              screenY: selfBounds.y,
              vx: ball.vx,
              vy: ball.vy,
              radius: r,
              color: ball.color,
              ballId: ball.id
            }
          };
        }
        portalGhost = {
          targetId: p.peerId,
          entryEdge: 'bottom',
          depthPx: -ball.y,
          screenX: selfBounds.x + ball.x,
          radius: r,
          color: ball.color,
          ballId: ball.id
        };
      } else {
        ball.y = r;
        ball.vy = Math.abs(ball.vy) * restitution;
        bouncedEdges.push('top');
      }
    }

    return { bouncedEdges, handoff: null, portalGhost };
  }

  /**
   * Translates an incoming handoff payload from shared desktop coordinates
   * into this window's local viewport coordinates, accounting for any vertical
   * or horizontal offset between windows.
   */
  function receiveHandoffBall(payload, selfBounds) {
    const r = Number(payload.radius) || DEFAULT_RADIUS;
    const edgeInset = 2; // Center enters right across the seam for continuous split-ball motion
    const axisMargin = r + 3;
    let localX = selfBounds.width / 2;
    let localY = selfBounds.height / 2;

    if (payload.entryEdge === 'left') {
      localX = edgeInset;
      localY = clamp(payload.screenY - selfBounds.y, axisMargin, selfBounds.height - axisMargin);
    } else if (payload.entryEdge === 'right') {
      localX = selfBounds.width - edgeInset;
      localY = clamp(payload.screenY - selfBounds.y, axisMargin, selfBounds.height - axisMargin);
    } else if (payload.entryEdge === 'top') {
      localX = clamp(payload.screenX - selfBounds.x, axisMargin, selfBounds.width - axisMargin);
      localY = edgeInset;
    } else if (payload.entryEdge === 'bottom') {
      localX = clamp(payload.screenX - selfBounds.x, axisMargin, selfBounds.width - axisMargin);
      localY = selfBounds.height - edgeInset;
    }

    return createBall({
      id: payload.ballId,
      x: localX,
      y: localY,
      vx: Number(payload.vx) || 0,
      vy: Number(payload.vy) || 0,
      radius: r,
      color: payload.color || ORB_COLORS[0],
      portalGraceTicks: PORTAL_GRACE_TICKS,
      entryEdge: payload.entryEdge || null
    });
  }

  const api = {
    CHANNEL_NAME,
    HEARTBEAT_INTERVAL_MS,
    PEER_TIMEOUT_MS,
    EDGE_TOLERANCE_PX,
    MAX_INTERIOR_OVERLAP_PX,
    MIN_OVERLAP_PX,
    MAX_CHROME_OFFSET_X,
    MAX_DT_SEC,
    DEFAULT_RADIUS,
    MAX_SPEED,
    GRAVITY_PX_S2,
    PORTAL_GRACE_TICKS,
    ORB_COLORS,
    clamp,
    computeWindowBounds,
    boundsChanged,
    findPortalLinks,
    pruneExpiredPeers,
    createBall,
    clampVelocity,
    resolveBallCollisions,
    stepBall,
    receiveHandoffBall
  };

  global.PortalTabPhysics = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);

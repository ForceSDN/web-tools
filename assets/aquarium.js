(function () {
  "use strict";

  const SPRITE_EMOJIS = ["🤫"];
  const EMOJI_BASE = "assets/emoji/";
  const BURST_DURATION = 680;
  const CRACK_MS = 760;
  const TOTAL_BURST_MS = CRACK_MS + 1120;
  const OBSTACLE_PAD = 80;
  const CELL_SIZE = 80;
  const EMPTY_ARR = [];
  const PHYSICS_STEP_MOD = 2;

  const OBSTACLE_SELECTOR = [
    "[data-fish-obstacle]",
    ".card",
    ".glass-card",
    ".landing-public-card",
    ".landing-console",
    ".landing-product",
    "header",
    "footer",
    "main h1",
    "main h2",
    "main h3",
    "main p",
    "main li",
    "main dt",
    "main dd",
    "main a",
    "main button:not([data-fish-release-origin])",
    "main summary",
  ].join(", ");

  const TANK_PERIMETER = [
    [24, 88], [96, 88], [174, 88], [275, 88], [370, 88], [370, 158],
    [370, 247], [301, 247], [203, 247], [106, 247], [24, 247], [24, 166],
  ];

  const BASE_LANES = [
    { lane: 0.23, sweep: 0.37, drift: 0.065, period: 29, offset: 0.1, opacity: 0.66, size: 23 },
    { lane: 0.47, sweep: 0.44, drift: 0.085, period: 24, offset: 0.23, opacity: 0.86, size: 27 },
    { lane: 0.71, sweep: 0.39, drift: 0.082, period: 27, offset: 0.42, opacity: 0.97, size: 30 },
  ];

  const TANK_FISH_SPECS = Array.from({ length: 42 }, (_, idx) => {
    const lane = BASE_LANES[idx % BASE_LANES.length];
    const row = Math.floor(idx / BASE_LANES.length);
    return {
      ...lane,
      size: lane.size + (row % 3) * 2,
      offset: lane.offset + row * 0.382,
    };
  });

  function cellCoord(v) {
    return Math.floor(v / CELL_SIZE);
  }

  class SpatialHash {
    constructor() {
      this.cells = new Map();
      this.emptyCells = [];
    }
    clear() {
      for (const bucket of this.cells.values()) {
        bucket.length = 0;
        this.emptyCells.push(bucket);
      }
      this.cells.clear();
    }
    key(cx, cy) {
      return cx * 65536 + cy;
    }
    add(cx, cy, item) {
      const k = this.key(cx, cy);
      let bucket = this.cells.get(k);
      if (!bucket) {
        bucket = this.emptyCells.pop() || [];
        this.cells.set(k, bucket);
      }
      bucket.push(item);
    }
    get(cx, cy) {
      return this.cells.get(this.key(cx, cy)) || EMPTY_ARR;
    }
    at(x, y) {
      return this.get(cellCoord(x), cellCoord(y));
    }
  }

  function clamp01(v) {
    return Math.max(0, Math.min(1, v));
  }

  function smoothstep(x, edge0, edge1) {
    const t = clamp01((x - edge0) / (edge1 - edge0));
    return t * t * (3 - 2 * t);
  }

  function isMobileDevice() {
    if (typeof window === "undefined") return false;
    return (
      /iPhone|iPad|iPod|Android/i.test(window.navigator.userAgent) ||
      Boolean(window.Telegram && window.Telegram.WebApp && window.Telegram.WebApp.initData)
    );
  }

  function isApplePlatform() {
    const ua = navigator.userAgent || "";
    const pl = navigator.platform || "";
    return /Mac|iPhone|iPad|iPod/.test(pl) || /Mac OS X|iPhone|iPad/.test(ua);
  }

  function shouldUseEmojiPng() {
    if (typeof window === "undefined") return false;
    return new URLSearchParams(window.location.search).get("apple_emoji") === "force" || !isApplePlatform();
  }

  function emojiCodepoints(str) {
    const hex = Array.from(str).map((ch) => ch.codePointAt(0).toString(16).padStart(4, "0"));
    const full = hex.join("-");
    const stripped = hex.filter((h) => h !== "fe0f").join("-");
    const withFe0f = [hex[0], "fe0f", ...hex.slice(1).filter((h) => h !== "fe0f")].join("-");
    return Array.from(new Set([full, stripped, withFe0f]));
  }

  function renderNativeEmojiCanvas(emoji) {
    const size = 64;
    const baseFont = 48;
    const family = '"Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", serif';
    const c = document.createElement("canvas");
    c.width = size;
    c.height = size;
    const ctx = c.getContext("2d");
    if (ctx) {
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.font = baseFont + "px " + family;
      const w = ctx.measureText(emoji).width;
      const maxW = size - 2;
      const px = w > maxW ? Math.max(8, Math.floor((baseFont * maxW) / w)) : baseFont;
      ctx.font = px + "px " + family;
      ctx.fillText(emoji, size / 2, size / 2 + 2);
    }
    return c;
  }

  function loadEmojiSprite(emoji, cb) {
    const urls = shouldUseEmojiPng() ? emojiCodepoints(emoji).map((cp) => EMOJI_BASE + cp + ".png") : [];
    const fallback = () => cb(renderNativeEmojiCanvas(emoji));
    if (urls.length === 0) {
      fallback();
      return;
    }
    const img = new Image();
    let idx = 0;
    img.onload = () => cb(img);
    img.onerror = () => {
      idx += 1;
      if (idx < urls.length) img.src = urls[idx];
      else fallback();
    };
    img.src = urls[0];
  }

  function getFishCount(w, h) {
    const area = Math.max(1, w * h);
    const desktop = w >= 768;
    return Math.max(desktop ? 120 : 30, Math.min(desktop ? 360 : 120, Math.ceil((area / (desktop ? 6400 : 14000)) * 1.5)));
  }

  function getReleasedFishCount(w, h, minCount) {
    return Math.max(minCount, getFishCount(w, h));
  }

  function getReleaseBurstTargetCount(w, h, mobile) {
    const denom = mobile ? 14000 : 6400;
    return Math.ceil((w * h / denom) * 1.5);
  }

  function getFishDepth(index) {
    const t = ((index * 47) % 101) / 100;
    return {
      size: Math.round(24 + t * 12),
      opacity: Number((0.42 + t * 0.3).toFixed(2)),
    };
  }

  function getAquariumPose(index, tank, timeSec) {
    const spec = TANK_FISH_SPECS[index];
    const width = tank.right - tank.left;
    const height = tank.bottom - tank.top;
    const angle = (spec.offset + timeSec / spec.period) * 2 * Math.PI;
    const sinA = Math.sin(angle);
    const cx = tank.left + width * 0.46;
    const swimW = width * 0.79;
    const swimH = height * 0.54;
    const x = cx + Math.max(0, swimW - spec.size - 18) * spec.sweep * Math.cos(angle);
    const y = tank.top + height * 0.31 + swimH * (spec.lane + spec.drift * sinA + 0.018 * Math.sin(angle * 2));
    return {
      x,
      y,
      turn: Math.tanh(sinA * 4.5),
      size: spec.size,
      rotation: 0,
      opacity: spec.opacity,
    };
  }

  function createTankSchool(tank, timeSec, spriteCount) {
    return TANK_FISH_SPECS.slice(0, 9).map(({ size, opacity }, idx) => {
      const pose = getAquariumPose(idx, tank, timeSec);
      return {
        x: pose.x,
        y: pose.y,
        vx: 0,
        vy: 0,
        spriteIndex: idx % Math.max(1, spriteCount),
        size,
        opacity,
      };
    });
  }

  function launchFishBurst(fishes, origin, targetCount, spriteCount, reducedMotion, winW, winH) {
    while (fishes.length < targetCount) {
      const idx = fishes.length;
      const a = Math.random() * Math.PI * 2;
      const r = 12 + Math.random() * 74;
      fishes.push({
        x: origin.x + Math.cos(a) * r,
        y: origin.y + Math.sin(a) * r * 0.65,
        vx: 0,
        vy: 0,
        spriteIndex: idx % Math.max(1, spriteCount),
        ...getFishDepth(idx),
      });
    }
    const baseSpeed = Math.max(26, Math.min(40, Math.hypot(winW, winH) / 48));
    const aspectScale = Math.min(1, (winW * 1.5) / Math.max(1, winH));
    fishes.forEach((f) => {
      const a = Math.atan2(f.y - origin.y, f.x - origin.x) + (Math.random() - 0.5) * 0.34;
      const spd = reducedMotion ? 0 : baseSpeed * (0.48 + Math.random() * 0.52);
      f.vx = Math.cos(a) * spd * aspectScale;
      f.vy = Math.sin(a) * spd;
    });
  }

  const NOISE_LEN = 1024;
  const NOISE_BUF = new Float32Array(NOISE_LEN);
  for (let i = 0; i < NOISE_LEN; i++) NOISE_BUF[i] = Math.random() - 0.5;
  let noisePos = 0;
  function nextNoise() {
    noisePos = (noisePos + 1) & (NOISE_LEN - 1);
    return NOISE_BUF[noisePos];
  }

  function collectObstacles() {
    const maxX = window.innerWidth + OBSTACLE_PAD;
    const maxY = window.innerHeight + OBSTACLE_PAD;
    return Array.from(document.querySelectorAll(OBSTACLE_SELECTOR))
      .filter((el) => !el.closest(".hero-aquarium-frame"))
      .map((el) => el.getBoundingClientRect())
      .filter((r) => r.width > 0 && r.height > 0 && r.right >= -OBSTACLE_PAD && r.bottom >= -OBSTACLE_PAD && r.left <= maxX && r.top <= maxY);
  }

  function refreshObstacleGrid(scene, now, winW, winH) {
    if (now - scene.readAt < (scene.dirty ? 125 : 900)) return;
    scene.readAt = now;
    scene.dirty = false;
    scene.viewportMoved = false;
    scene.grid.clear();
    for (const r of collectObstacles()) {
      const x0 = cellCoord(Math.max(-OBSTACLE_PAD, r.left - OBSTACLE_PAD));
      const x1 = cellCoord(Math.min(winW + OBSTACLE_PAD, r.right + OBSTACLE_PAD));
      const y0 = cellCoord(Math.max(-OBSTACLE_PAD, r.top - OBSTACLE_PAD));
      const y1 = cellCoord(Math.min(winH + OBSTACLE_PAD, r.bottom + OBSTACLE_PAD));
      for (let gx = x0; gx <= x1; gx++) {
        for (let gy = y0; gy <= y1; gy++) {
          scene.grid.add(gx, gy, r);
        }
      }
    }
    const footer = document.querySelector("footer");
    scene.footer = footer ? footer.getBoundingClientRect() : null;
  }

  function pointIntersectsObstacle(x, y, rects, pad) {
    return rects.some((r) => x > r.left - pad && x < r.right + pad && y > r.top - pad && y < r.bottom + pad);
  }

  function relocateFish(fish, rects) {
    const blocked = (x, y) => pointIntersectsObstacle(x, y, rects, 18);
    for (const r of rects) {
      if (!pointIntersectsObstacle(fish.x, fish.y, [r], 18)) continue;
      const candidates = [
        { x: r.left - 32, y: fish.y },
        { x: r.right + 32, y: fish.y },
        { x: fish.x, y: r.top - 32 },
        { x: fish.x, y: r.bottom + 32 },
        { x: r.left - 32, y: r.top - 32 },
        { x: r.right + 32, y: r.top - 32 },
        { x: r.left - 32, y: r.bottom + 32 },
        { x: r.right + 32, y: r.bottom + 32 },
      ];
      for (const c of candidates) {
        const cx = Math.max(24, Math.min(window.innerWidth - 24, c.x));
        const cy = Math.max(24, Math.min(window.innerHeight - 24, c.y));
        if (!blocked(cx, cy)) {
          fish.x = cx;
          fish.y = cy;
          return;
        }
      }
      const side = Math.floor(Math.random() * 4);
      if (side === 0) fish.x = 30;
      else if (side === 1) fish.x = window.innerWidth - 30;
      else if (side === 2) fish.y = 30;
      else fish.y = window.innerHeight - 30;
    }
  }

  function advanceBoundedFish(fish, bounds, integrate) {
    if (integrate) {
      fish.x += fish.vx;
      fish.y += fish.vy;
    }
    const half = fish.size / 2;
    const minX = bounds.left + half;
    const maxX = bounds.right - half;
    const minY = bounds.top + half;
    const maxY = bounds.bottom - half;
    if (fish.x < minX) {
      fish.x = minX;
      fish.vx = Math.abs(fish.vx) * 0.78;
    } else if (fish.x > maxX) {
      fish.x = maxX;
      fish.vx = -Math.abs(fish.vx) * 0.78;
    }
    if (fish.y < minY) {
      fish.y = minY;
      fish.vy = Math.abs(fish.vy) * 0.78;
    } else if (fish.y > maxY) {
      fish.y = maxY;
      fish.vy = -Math.abs(fish.vy) * 0.78;
    }
  }

  function advanceFishWithObstacles(fish, step, queryAt) {
    const pad = fish.size * 0.32;
    for (let iter = 0; iter < 3 && step > 0; iter++) {
      const dx = fish.vx * step;
      const dy = fish.vy * step;
      if (dx === 0 && dy === 0) return;
      let minT = 1;
      let hitX = false;
      let hitY = false;
      for (const r of queryAt(fish.x + dx / 2, fish.y + dy / 2)) {
        const left = r.left - pad;
        const right = r.right + pad;
        const top = r.top - pad;
        const bottom = r.bottom + pad;
        if ((dx === 0 && (fish.x <= left || fish.x >= right)) || (dy === 0 && (fish.y <= top || fish.y >= bottom))) {
          continue;
        }
        const tx0 = dx === 0 ? -Infinity : ((dx > 0 ? left : right) - fish.x) / dx;
        const tx1 = dx === 0 ? Infinity : ((dx > 0 ? right : left) - fish.x) / dx;
        const ty0 = dy === 0 ? -Infinity : ((dy > 0 ? top : bottom) - fish.y) / dy;
        const ty1 = dy === 0 ? Infinity : ((dy > 0 ? bottom : top) - fish.y) / dy;
        const tEnter = Math.max(tx0, ty0);
        if (tEnter < 0 || tEnter > minT || tEnter > Math.min(tx1, ty1)) continue;
        if (tEnter < minT) {
          hitX = false;
          hitY = false;
          minT = tEnter;
        }
        if (!hitX) hitX = tx0 >= ty0;
        if (!hitY) hitY = ty0 >= tx0;
      }
      fish.x += dx * minT;
      fish.y += dy * minT;
      if (!hitX && !hitY) return;
      if (hitX) {
        fish.x -= Math.sign(dx) * 0.05;
        fish.vx *= -0.76;
      }
      if (hitY) {
        fish.y -= Math.sign(dy) * 0.05;
        fish.vy *= -0.76;
      }
      step *= 1 - minT;
    }
  }

  function stepFishPhysics(opts) {
    const {
      fishes,
      freeFishCount,
      spatialHash,
      scene,
      winW,
      winH,
      speed,
      mouseX,
      mouseY,
      isAttracting,
      useMobileBehavior,
      prefersReducedMotion,
      shouldUpdatePhysics,
      blasting,
      burstTravel,
      burstDrag,
      surfaceSteering,
    } = opts;

    const grid = scene.grid;
    const queryAt = (x, y) => grid.at(x, y);

    if (shouldUpdatePhysics) {
      spatialHash.clear();
      for (let i = 0; i < fishes.length; i++) {
        const f = fishes[i];
        spatialHash.add(cellCoord(f.x), cellCoord(f.y), f);
      }
    }

    const viewportBounds = { left: 0, right: winW, top: 0, bottom: winH };

    for (let i = 0; i < freeFishCount; i++) {
      const f = fishes[i];
      if (blasting) {
        advanceFishWithObstacles(f, burstTravel, queryAt);
        f.vx *= burstDrag;
        f.vy *= burstDrag;
        advanceBoundedFish(f, viewportBounds, false);
        continue;
      }

      if (shouldUpdatePhysics) {
        if (!useMobileBehavior) {
          const dx = f.x - mouseX;
          const dy = f.y - mouseY;
          const d2 = dx * dx + dy * dy;
          if (isAttracting) {
            if (d2 > 25 && d2 < 1e6) {
              const dist = Math.sqrt(d2);
              const falloff = 1 - dist * 0.001;
              const force = falloff * falloff * 8 * speed;
              const inv = 1 / dist;
              const pull = force * inv;
              const swirl = force * 0.6 * inv;
              f.vx -= dx * pull + -dy * swirl;
              f.vy -= dy * pull + dx * swirl;
            }
          } else if (d2 < 9e4 && d2 > 0) {
            const dist = Math.sqrt(d2);
            const falloff = 1 - dist / 300;
            const force = falloff * falloff * 5 * speed;
            const inv = 1 / dist;
            const push = force * inv;
            const swirl = force * 0.5 * inv;
            f.vx += dx * push + -dy * swirl;
            f.vy += dy * push + dx * swirl;
          }
        }

        const sepDist = 40;
        const sepDist2 = sepDist * sepDist;
        const gx = cellCoord(f.x);
        const gy = cellCoord(f.y);
        for (let ox = -1; ox <= 1; ox++) {
          for (let oy = -1; oy <= 1; oy++) {
            for (const other of spatialHash.get(gx + ox, gy + oy)) {
              const dx = f.x - other.x;
              const dy = f.y - other.y;
              const d2 = dx * dx + dy * dy;
              if (d2 <= 1 || d2 >= sepDist2) continue;
              const dist = Math.sqrt(d2);
              const k = ((sepDist - dist) / sepDist) * 0.3 * speed / dist;
              f.vx += dx * k;
              f.vy += dy * k;
            }
          }
        }

        const jitter = 0.01 * speed;
        f.vx += nextNoise() * jitter;
        f.vy += nextNoise() * jitter;

        const repelDist = 50;
        const repelDist2 = repelDist * repelDist;
        for (const r of queryAt(f.x, f.y)) {
          if (f.x <= r.left || f.x >= r.right || f.y <= r.top || f.y >= r.bottom) continue;
          const pushX = f.x - r.left < r.right - f.x ? r.left - f.x : r.right - f.x;
          const pushY = f.y - r.top < r.bottom - f.y ? r.top - f.y : r.bottom - f.y;
          if (Math.abs(pushX) <= Math.abs(pushY)) f.vx += Math.sign(pushX) * 0.75 * surfaceSteering;
          else f.vy += Math.sign(pushY) * 0.75 * surfaceSteering;
          break;
        }

        for (const r of grid.at(f.x, f.y)) {
          const cx = f.x < r.left ? r.left : f.x > r.right ? r.right : f.x;
          const cy = f.y < r.top ? r.top : f.y > r.bottom ? r.bottom : f.y;
          const dx = f.x - cx;
          const dy = f.y - cy;
          const d2 = dx * dx + dy * dy;
          if (d2 < repelDist2 && d2 > 1) {
            const dist = Math.sqrt(d2);
            const falloff = 1 - dist / repelDist;
            const k = falloff * falloff * 5 * speed * surfaceSteering;
            const inv = 1 / dist;
            f.vx += dx * inv * k;
            f.vy += dy * inv * k;
          }
        }

        const footer = scene.footer;
        if (footer && footer.top < winH && footer.bottom > 0) {
          if (f.x > footer.left && f.x < footer.right && f.y > footer.top && f.y < footer.bottom) {
            f.vy -= 0.8 * surfaceSteering;
          } else {
            const cx = f.x < footer.left ? footer.left : f.x > footer.right ? footer.right : f.x;
            const cy = f.y < footer.top ? footer.top : f.y > footer.bottom ? footer.bottom : f.y;
            const dx = f.x - cx;
            const dy = f.y - cy;
            const d2 = dx * dx + dy * dy;
            if (d2 < 6400 && d2 > 0) {
              const dist = Math.sqrt(d2);
              const falloff = 1 - dist / 80;
              const k = falloff * falloff * 10 * speed * surfaceSteering;
              const inv = 1 / dist;
              f.vx += dx * inv * k;
              f.vy += dy * inv * k;
            }
          }
        }

        const maxSpd = 4 * speed;
        const maxSpd2 = maxSpd * maxSpd;
        const curSpd2 = f.vx * f.vx + f.vy * f.vy;
        if (curSpd2 > maxSpd2) {
          const scale = maxSpd / Math.sqrt(curSpd2);
          f.vx *= scale;
          f.vy *= scale;
        }
        f.vx *= 0.98;
        f.vy *= 0.98;
      }

      if (!prefersReducedMotion) {
        advanceFishWithObstacles(f, 1, queryAt);
      }
      advanceBoundedFish(f, viewportBounds, false);
    }
  }

  function paintFishes(opts) {
    const {
      ctx,
      fishes,
      sprites,
      bounded,
      tankTime,
      preBurstCount,
      newFishOpacity,
      winW,
      winH,
      lastPaint,
    } = opts;

    if (bounded && lastPaint) {
      ctx.clearRect(lastPaint.left, lastPaint.top, lastPaint.right - lastPaint.left, lastPaint.bottom - lastPaint.top);
    } else {
      ctx.clearRect(0, 0, winW, winH);
    }

    let minX = winW;
    let minY = winH;
    let maxX = 0;
    let maxY = 0;

    for (let i = 0; i < fishes.length; i++) {
      const f = fishes[i];
      const sprite = sprites[f.spriteIndex];
      const pose = bounded ? getAquariumPose(i, bounded, tankTime) : null;
      if (pose) {
        f.x = pose.x;
        f.y = pose.y;
      }
      const size = pose ? pose.size : f.size;
      const half = size / 2;
      const alpha = (pose ? pose.opacity : f.opacity) * (i < preBurstCount ? 1 : newFishOpacity);
      if (alpha <= 0.01) continue;

      if (bounded) {
        const pad = Math.ceil(size * 0.72) + 2;
        minX = Math.min(minX, Math.floor(f.x) - pad);
        minY = Math.min(minY, Math.floor(f.y) - pad);
        maxX = Math.max(maxX, Math.ceil(f.x) + pad);
        maxY = Math.max(maxY, Math.ceil(f.y) + pad);
      }

      ctx.globalAlpha = alpha;
      if (sprite) {
        ctx.drawImage(sprite, f.x - half, f.y - half, size, size);
      } else {
        ctx.beginPath();
        ctx.arc(f.x, f.y, half * 0.72, 0, Math.PI * 2);
        ctx.fillStyle = "#17E3D6";
        ctx.fill();
      }
    }

    ctx.globalAlpha = 1;
    if (bounded && maxX > minX && maxY > minY) {
      return { left: minX, top: minY, right: maxX, bottom: maxY };
    }
    return null;
  }

  function createFrameLoop(tick, canRun) {
    let rafId;
    let lastTs = 0;
    let disposed = false;
    const frameMs = 1000 / 60;

    const schedule = () => {
      if (disposed || rafId !== undefined || !canRun()) return;
      rafId = requestAnimationFrame((ts) => {
        rafId = undefined;
        if (disposed || !canRun()) return;
        const delta = ts - lastTs;
        if (delta >= frameMs - 0.5) {
          lastTs += Math.max(1, Math.floor((delta + 0.5) / frameMs)) * frameMs;
          tick();
        }
        schedule();
      });
    };

    const pause = () => {
      if (rafId !== undefined) cancelAnimationFrame(rafId);
      rafId = undefined;
    };

    return {
      resume() {
        if (disposed || rafId !== undefined || !canRun()) return;
        lastTs = performance.now();
        schedule();
      },
      redraw() {
        if (disposed) return;
        lastTs = performance.now();
        tick();
        schedule();
      },
      pause,
      dispose() {
        disposed = true;
        pause();
      },
    };
  }

  function computeImpact(rect, clientX, clientY, isPointer) {
    const scale = Math.min(rect.width / 432, rect.height / 280) || 1;
    const left = rect.left + (rect.width - 432 * scale) / 2;
    const top = rect.top + (rect.height - 280 * scale) / 2;
    const x = isPointer ? Math.max(38, Math.min(356, (clientX - left) / scale)) : 197;
    const y = isPointer ? Math.max(102, Math.min(232, (clientY - top) / scale)) : 167;
    return { left, top, scale, x, y, startedAt: performance.now() };
  }

  function strokePolylineProgress(ctx, pts, progress) {
    if (progress <= 0) return;
    ctx.moveTo(pts[0][0], pts[0][1]);
    const scaled = progress * (pts.length - 1);
    for (let i = 1; i < pts.length && scaled > i - 1; i++) {
      const a = pts[i - 1];
      const b = pts[i];
      const t = Math.min(1, scaled - i + 1);
      ctx.lineTo(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t);
    }
  }

  function makePolygonPath(pts) {
    const path = new Path2D();
    path.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) path.lineTo(pts[i][0], pts[i][1]);
    path.closePath();
    return path;
  }

  function playGlassBurst(impact, onDone) {
    const canvas = document.createElement("canvas");
    canvas.className = "hero-aquarium-burst";
    canvas.setAttribute("aria-hidden", "true");
    document.body.appendChild(canvas);

    const ctx = canvas.getContext("2d");
    const { left, top, scale, x, y } = impact;
    const margin = 280 * scale;
    const boxLeft = Math.max(0, left - margin);
    const boxTop = Math.max(0, top - margin);
    const boxW = Math.min(window.innerWidth, left + 432 * scale + margin) - boxLeft;
    const boxH = Math.min(window.innerHeight, top + 280 * scale + margin) - boxTop;

    if (!ctx || boxW <= 0 || boxH <= 0) {
      canvas.remove();
      if (onDone) onDone();
      return;
    }

    const dpr = Math.min(window.devicePixelRatio || 1, 1.25);
    canvas.width = Math.ceil(boxW * dpr);
    canvas.height = Math.ceil(boxH * dpr);
    Object.assign(canvas.style, {
      left: boxLeft + "px",
      top: boxTop + "px",
      width: boxW + "px",
      height: boxH + "px",
    });

    const origin = [x, y];
    const innerRing = TANK_PERIMETER.map(([px, py], idx) => {
      const f = 0.26 + ((idx * 7) % 11) * 0.028;
      return [x + (px - x) * f, y + (py - y) * f];
    });
    const midRing = TANK_PERIMETER.map(([px, py], idx) => {
      const [ix, iy] = innerRing[idx];
      const twist = (((idx * 7) % 5) - 2) * 0.025;
      return [ix + (px - ix) * 0.44 - (py - iy) * twist, iy + (py - iy) * 0.44 + (px - ix) * twist];
    });

    const cracks = TANK_PERIMETER.map((pt, idx) => {
      const nextInner = innerRing[(idx + 1) % innerRing.length];
      return {
        spoke: [origin, innerRing[idx], midRing[idx], pt],
        branch: [innerRing[idx], nextInner],
        delay: ((idx * 5) % TANK_PERIMETER.length) * 21,
      };
    });

    const shards = TANK_PERIMETER.flatMap((pt, idx) => {
      const next = (idx + 1) % TANK_PERIMETER.length;
      return [
        [origin, innerRing[idx], innerRing[next]],
        [innerRing[idx], midRing[idx], pt, TANK_PERIMETER[next], midRing[next], innerRing[next]],
      ];
    }).map((poly, idx) => {
      const cx = poly.reduce((acc, p) => acc + p[0], 0) / poly.length;
      const cy = poly.reduce((acc, p) => acc + p[1], 0) / poly.length;
      const ang = Math.atan2(cy - y, cx - x);
      const dist = 108 + ((idx * 67) % 142);
      return {
        path: makePolygonPath(poly.map(([px, py]) => [px - cx, py - cy])),
        x: cx,
        y: cy,
        dx: Math.cos(ang) * dist,
        dy: Math.sin(ang) * dist,
        spin: (idx % 2 ? 1 : -1) * (0.68 + idx * 0.092),
      };
    });

    const droplets = Array.from({ length: 32 }, (_, idx) => {
      const ang = idx * 2.4;
      const dist = 65 + ((idx * 43) % 170);
      return {
        dx: Math.cos(ang) * dist,
        dy: Math.sin(ang) * dist,
        radius: 1.2 + (idx % 5) * 0.55,
        fall: 38 + (idx % 9) * 8,
      };
    });

    const glow = document.createElement("canvas");
    glow.width = 128;
    glow.height = 128;
    const gctx = glow.getContext("2d");
    if (gctx) {
      const grad = gctx.createRadialGradient(64, 64, 0, 64, 64, 64);
      grad.addColorStop(0, "rgba(225, 255, 250, .96)");
      grad.addColorStop(0.34, "rgba(117, 255, 240, .52)");
      grad.addColorStop(1, "rgba(54, 208, 231, 0)");
      gctx.fillStyle = grad;
      gctx.fillRect(0, 0, 128, 128);
    }

    const shockwaves = [
      { delay: 67, color: "#b1fff5", width: 2 },
      { delay: 143, color: "#47cbed", width: 1.25 },
    ];

    const render = (ts) => {
      const elapsed = Math.max(0, ts - impact.startedAt);
      const afterBreak = elapsed - CRACK_MS;
      ctx.resetTransform();
      ctx.clearRect(0, 0, canvas.width, canvas.height);

      if (elapsed >= TOTAL_BURST_MS) {
        canvas.remove();
        if (onDone) onDone();
        return;
      }

      ctx.setTransform(scale * dpr, 0, 0, scale * dpr, (left - boxLeft) * dpr, (top - boxTop) * dpr);

      if (afterBreak < 105) {
        ctx.globalAlpha =
          clamp01(elapsed / 75) *
          (0.6 + 0.4 * clamp01(elapsed / CRACK_MS)) *
          (1 - clamp01((afterBreak - 16) / 89));
        ctx.strokeStyle = "#d2fffa";
        ctx.lineWidth = 1.25;
        ctx.lineJoin = "round";
        ctx.beginPath();
        for (const c of cracks) {
          const t = clamp01((elapsed - c.delay) / 520);
          strokePolylineProgress(ctx, c.spoke, 1 - (1 - t) ** 1.6);
          strokePolylineProgress(ctx, c.branch, clamp01((elapsed - c.delay - 230) / 260));
        }
        ctx.stroke();
      }

      if (afterBreak >= 0) {
        const flashT = clamp01(afterBreak / 410);
        if (flashT < 1) {
          const r = 32 + 145 * (1 - (1 - flashT) ** 3);
          ctx.globalAlpha = clamp01(flashT * 8) * (1 - flashT) ** 2;
          ctx.drawImage(glow, x - r, y - r, r * 2, r * 2);
        }

        for (const ring of shockwaves) {
          const rt = (afterBreak - ring.delay) / 560;
          if (rt <= 0 || rt >= 1) continue;
          const rx = 25 + 248 * (1 - (1 - rt) ** 2);
          ctx.globalAlpha = clamp01(rt * 8) * (1 - rt) ** 2;
          ctx.strokeStyle = ring.color;
          ctx.lineWidth = ring.width;
          ctx.beginPath();
          ctx.ellipse(x, y, rx, rx * 0.69, 0, 0, Math.PI * 2);
          ctx.stroke();
        }

        const shardT = clamp01(afterBreak / 1095);
        const easeOut = 1 - (1 - shardT) ** 3;
        const grav = shardT * shardT;
        ctx.globalAlpha = clamp01(shardT * 16) * (1 - shardT) ** 1.3;
        ctx.strokeStyle = "#b8f9fc";
        ctx.lineWidth = 0.9;

        for (let i = 0; i < shards.length; i++) {
          const s = shards[i];
          ctx.save();
          ctx.translate(s.x + s.dx * easeOut, s.y + s.dy * easeOut + 60 * grav);
          ctx.rotate(s.spin * easeOut);
          ctx.fillStyle = i % 3 ? "rgba(103, 205, 221, .4)" : "rgba(55, 123, 163, .65)";
          ctx.fill(s.path);
          ctx.stroke(s.path);
          ctx.restore();
        }

        ctx.fillStyle = "#a6f9ff";
        ctx.beginPath();
        for (const d of droplets) {
          const dx = x + d.dx * easeOut;
          const dy = y + d.dy * easeOut + d.fall * grav;
          ctx.moveTo(dx + d.radius, dy);
          ctx.arc(dx, dy, d.radius, 0, Math.PI * 2);
        }
        ctx.fill();
      }

      ctx.globalAlpha = 1;
      requestAnimationFrame(render);
    };

    requestAnimationFrame(render);
  }

  function init() {
    const shell = document.querySelector(".web-shell");
    const canvas = document.querySelector(".web-shell canvas[data-sprites]");
    const frame = document.querySelector(".hero-aquarium-frame");
    const btn = frame ? frame.querySelector(".hero-aquarium") : null;
    if (!shell || !canvas || !frame || !btn) return;

    const ctx = canvas.getContext("2d", { alpha: true });
    if (!ctx) return;

    const mobile = isMobileDevice();
    const reducedMotion = Boolean(
      window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches
    );
    const schoolLayer = mobile && frame.parentElement
      ? frame.parentElement.querySelector(".hero-aquarium-school-layer")
      : null;

    let surface = schoolLayer || null;
    let released = false;
    let cracking = false;
    let tankBounds = null;
    let fishes = [];
    let minimumFishCount = 0;
    let preBurstCount = 0;
    let burstUntil = 0;
    let tankTime = 0;
    let viewport = { width: 0, height: 0, surface: null };
    let lastPixelRatio = 0;
    let isAttracting = false;
    const mouse = { x: 0, y: 0 };

    const sprites = new Array(SPRITE_EMOJIS.length).fill(null);
    const spatialHash = new SpatialHash();
    const scene = { grid: new SpatialHash(), footer: null, readAt: -Infinity, dirty: true, viewportMoved: false };
    const loopState = { frameCount: 0, lastTankFrame: null, lastBurstFrame: null, lastPaint: null };

    function mountCanvas() {
      if (!released && surface) {
        if (canvas.parentElement !== surface) surface.appendChild(canvas);
        canvas.className = "hero-aquarium-school pointer-events-none";
        canvas.style.width = "";
        canvas.style.height = "";
      } else {
        if (canvas.parentElement !== shell) shell.insertBefore(canvas, shell.firstChild);
        canvas.className = "fixed inset-0 pointer-events-none z-0 w-full " + (mobile ? "mobile-fish-background" : "h-full");
      }
      canvas.setAttribute("data-motion", reducedMotion ? "still" : "ambient");
      canvas.setAttribute("data-sprites", SPRITE_EMOJIS.join(","));
      canvas.setAttribute("data-release-state", released ? "released" : tankBounds ? "contained" : "awaiting-tank");
      canvas.style.opacity = released ? (mobile ? "0.52" : "0.68") : tankBounds ? "1" : "0";
    }

    function resizeCanvas() {
      const w = (surface && surface.clientWidth) || window.innerWidth;
      const h = (surface && surface.clientHeight) || ((mobile && canvas.clientHeight) || window.innerHeight);
      if (!w || !h) return;
      const maxDpr = Math.min(window.devicePixelRatio || 1, Math.sqrt(24e5 / Math.max(1, w * h)));
      const dpr = Math.max(1, Math.min(2, maxDpr));
      const pw = Math.round(w * dpr);
      const ph = Math.round(h * dpr);

      if (viewport.surface === surface && viewport.width === w && viewport.height === h && lastPixelRatio === dpr) {
        return;
      }

      if (released && viewport.surface === surface && viewport.width > 0 && viewport.height > 0) {
        fishes.forEach((f) => {
          f.x = Math.max(12, Math.min(w - 12, (f.x * w) / viewport.width));
          f.y = Math.max(12, Math.min(h - 12, (f.y * h) / viewport.height));
        });
      }

      if (canvas.width !== pw) canvas.width = pw;
      if (canvas.height !== ph) canvas.height = ph;
      if (!surface && !mobile) {
        canvas.style.width = w + "px";
        canvas.style.height = h + "px";
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      if (released) {
        const wantCount = getReleasedFishCount(w, h, minimumFishCount);
        fishes.splice(wantCount);
        while (fishes.length < wantCount) {
          const idx = fishes.length;
          fishes.push({
            x: Math.random() * w,
            y: Math.random() * h,
            vx: (Math.random() - 0.5) * 0.5,
            vy: (Math.random() - 0.5) * 0.5,
            spriteIndex: Math.floor(Math.random() * SPRITE_EMOJIS.length),
            ...getFishDepth(idx),
          });
        }
        if (performance.now() >= burstUntil) {
          const obs = collectObstacles();
          fishes.forEach((f) => relocateFish(f, obs));
        }
      }

      viewport = { width: w, height: h, surface };
      lastPixelRatio = dpr;
      loopState.lastPaint = null;
      if (reducedMotion) syncLoop();
    }

    function isTankVisible() {
      if (released) return true;
      if (!tankBounds) return false;
      if (tankBounds.surface) return tankBounds.surface.visible;
      return (
        tankBounds.bottom > 0 &&
        tankBounds.top < viewport.height &&
        tankBounds.right > 0 &&
        tankBounds.left < viewport.width
      );
    }

    function tick() {
      loopState.frameCount++;
      const now = performance.now();
      const bounded = !released && tankBounds ? tankBounds : null;
      const freeCount = bounded ? 0 : fishes.length;
      const blasting = !bounded && !reducedMotion && now < burstUntil;
      const postBurst = burstUntil > 0 && now < burstUntil + 620;
      const surfaceSteering = postBurst ? smoothstep(now, burstUntil, burstUntil + 400) : 1;
      const sinceBurstStart = now - (burstUntil - BURST_DURATION);
      const newFishOpacity = blasting ? smoothstep(sinceBurstStart, 68, 175) : 1;

      const burstPhase = Math.max(0, sinceBurstStart - 52);
      const burstCurve = burstPhase < 64 ? (burstPhase * burstPhase) / 128 : burstPhase - 32;
      const burstDelta = burstCurve - (loopState.lastBurstFrame !== null ? loopState.lastBurstFrame : Math.max(0, burstCurve - 1000 / 60));
      const burstDrag = 0.945 ** Math.min(2, burstDelta / (1000 / 60));
      const burstTravel = (1 - burstDrag) / (1 - 0.945);
      loopState.lastBurstFrame = blasting ? burstCurve : null;

      const shouldUpdatePhysics = !bounded && !blasting && !reducedMotion && loopState.frameCount % PHYSICS_STEP_MOD === 0;

      if (bounded && !reducedMotion) {
        if (loopState.lastTankFrame !== null) {
          tankTime += Math.min((now - loopState.lastTankFrame) / 1000, 0.05);
        }
        loopState.lastTankFrame = now;
      }

      if (
        (bounded && !surface && scene.dirty) ||
        (blasting && burstTravel > 0 && (scene.readAt === -Infinity || scene.viewportMoved)) ||
        (shouldUpdatePhysics && !postBurst)
      ) {
        refreshObstacleGrid(scene, now, viewport.width, viewport.height);
      }

      stepFishPhysics({
        fishes,
        freeFishCount: freeCount,
        spatialHash,
        scene,
        winW: viewport.width,
        winH: viewport.height,
        speed: 2,
        mouseX: mouse.x,
        mouseY: mouse.y,
        isAttracting,
        useMobileBehavior: mobile,
        prefersReducedMotion: reducedMotion,
        shouldUpdatePhysics,
        blasting,
        burstTravel,
        burstDrag,
        surfaceSteering,
      });

      loopState.lastPaint = paintFishes({
        ctx,
        fishes,
        sprites,
        bounded,
        tankTime,
        preBurstCount,
        newFishOpacity,
        winW: viewport.width,
        winH: viewport.height,
        lastPaint: loopState.lastPaint,
      });
    }

    const loop = createFrameLoop(tick, () => !reducedMotion && !document.hidden && isTankVisible());

    function syncLoop() {
      if (!document.hidden && isTankVisible()) {
        if (reducedMotion) loop.redraw();
        else loop.resume();
      } else {
        loopState.lastTankFrame = null;
        loop.pause();
        if (!surface && !isTankVisible()) {
          ctx.clearRect(0, 0, canvas.width, canvas.height);
        }
      }
    }

    let lastBoundsSig = [];
    let boundsRaf = null;

    function measureTank() {
      if (released) return;
      const rect = btn.getBoundingClientRect();
      const layerRect = schoolLayer ? schoolLayer.getBoundingClientRect() : null;
      const ox = layerRect ? layerRect.left : 0;
      const oy = layerRect ? layerRect.top : 0;
      const visible = !frame.hasAttribute("data-aquarium-paused");
      const next = {
        left: rect.left - ox,
        top: rect.top - oy,
        right: rect.right - ox,
        bottom: rect.bottom - oy,
      };
      const sig = [next.left, next.top, next.right, next.bottom, visible];
      if (lastBoundsSig.length && sig.every((v, i) => v === lastBoundsSig[i])) return;
      lastBoundsSig = sig;

      const radius = Number.parseFloat(getComputedStyle(btn).borderTopLeftRadius) || 0;
      tankBounds = {
        ...next,
        radius,
        surface: schoolLayer ? { host: schoolLayer, visible } : undefined,
      };
      surface = schoolLayer || null;
      if (fishes.length !== 9) {
        fishes = createTankSchool(tankBounds, tankTime, SPRITE_EMOJIS.length);
      }
      mountCanvas();
      resizeCanvas();
      syncLoop();
    }

    function scheduleMeasure() {
      if (released || boundsRaf !== null) return;
      boundsRaf = requestAnimationFrame(() => {
        boundsRaf = null;
        measureTank();
      });
    }

    // Load emoji sprite
    SPRITE_EMOJIS.forEach((emoji, idx) => {
      loadEmojiSprite(emoji, (img) => {
        sprites[idx] = img;
        syncLoop();
      });
    });

    // Initial tank setup
    measureTank();

    // Observers
    let layoutDirtyRaf = null;
    function markLayoutDirty() {
      scene.dirty = true;
      if (layoutDirtyRaf !== null) return;
      layoutDirtyRaf = requestAnimationFrame(() => {
        layoutDirtyRaf = null;
        if (reducedMotion && released) {
          const obs = collectObstacles();
          fishes.forEach((f) => relocateFish(f, obs));
        }
        if (!released) syncLoop();
        else if (reducedMotion) syncLoop();
      });
    }

    const resizeObs = typeof ResizeObserver === "undefined"
      ? null
      : new ResizeObserver(() => {
          if (!released) scheduleMeasure();
          if (surface) resizeCanvas();
          else markLayoutDirty();
        });

    if (resizeObs) {
      resizeObs.observe(frame);
      if (frame.parentElement) resizeObs.observe(frame.parentElement);
      if (schoolLayer) resizeObs.observe(schoolLayer);
      resizeObs.observe(document.documentElement);
      const mainEl = document.querySelector("main");
      if (mainEl) resizeObs.observe(mainEl);
    }

    const interObs = typeof IntersectionObserver === "undefined"
      ? null
      : new IntersectionObserver((entries) => {
          if (released) return;
          for (const e of entries) {
            const paused = !e.isIntersecting;
            if (paused !== frame.hasAttribute("data-aquarium-paused")) {
              frame.toggleAttribute("data-aquarium-paused", paused);
              scheduleMeasure();
            }
          }
        });
    if (interObs) interObs.observe(btn);

    window.addEventListener("resize", () => {
      if (!released) scheduleMeasure();
      resizeCanvas();
    });

    window.addEventListener(
      "scroll",
      () => {
        if (!released && !schoolLayer) scheduleMeasure();
        if (released) {
          scene.viewportMoved = true;
          scene.dirty = true;
          if (reducedMotion) markLayoutDirty();
        }
      },
      { capture: true, passive: true }
    );

    document.addEventListener("visibilitychange", () => {
      if (document.hidden) {
        loopState.lastTankFrame = null;
        isAttracting = false;
        loop.pause();
      } else {
        syncLoop();
      }
    });

    window.addEventListener("mousemove", (e) => {
      mouse.x = e.clientX;
      mouse.y = e.clientY;
    }, { passive: true });

    window.addEventListener("mousedown", () => {
      if (!mobile) isAttracting = true;
    }, { passive: true });

    const resetInteract = () => {
      isAttracting = false;
    };
    window.addEventListener("mouseup", resetInteract, { passive: true });
    window.addEventListener("blur", resetInteract);
    window.addEventListener("pagehide", resetInteract);

    // Click to break the aquarium and release the school
    btn.addEventListener("click", (e) => {
      if (released || cracking) return;
      const startRect = btn.getBoundingClientRect();
      const impact = computeImpact(startRect, e.clientX, e.clientY, e.detail > 0);
      const releasePoint = {
        x: impact.left + impact.x * impact.scale,
        y: impact.top + impact.y * impact.scale,
        count: getReleaseBurstTargetCount(window.innerWidth, window.innerHeight, mobile),
      };

      cracking = true;
      btn.blur();
      btn.setAttribute("aria-label", "Стекло трескается");
      btn.setAttribute("aria-disabled", "true");

      const completeRelease = () => {
        const curRect = btn.getBoundingClientRect();
        releasePoint.x += curRect.left - startRect.left;
        releasePoint.y += curRect.top - startRect.top;

        if (schoolLayer) {
          const lr = schoolLayer.getBoundingClientRect();
          for (const f of fishes) {
            f.x += lr.left;
            f.y += lr.top;
          }
        }

        released = true;
        surface = null;
        tankBounds = null;
        frame.removeAttribute("data-aquarium-paused");

        btn.classList.add("hero-aquarium-open");
        btn.setAttribute("data-hero-aquarium", "open");
        btn.setAttribute("aria-label", "Стенки аквариума сломаны, рыбки выпущены");
        btn.setAttribute("aria-disabled", "true");
        btn.setAttribute("tabindex", "-1");

        minimumFishCount = Math.max(releasePoint.count || 0, fishes.length);
        const wantCount = getReleasedFishCount(window.innerWidth, window.innerHeight, minimumFishCount);
        if (!reducedMotion) {
          preBurstCount = fishes.length;
          burstUntil = performance.now() + BURST_DURATION;
        }
        launchFishBurst(fishes, releasePoint, wantCount, SPRITE_EMOJIS.length, reducedMotion, window.innerWidth, window.innerHeight);

        scene.dirty = true;
        scene.readAt = -Infinity;
        mountCanvas();
        resizeCanvas();
        syncLoop();
      };

      if (startRect.width > 0) {
        playGlassBurst(impact, () => {
          const svg = btn.querySelector(".hero-aquarium-habitat");
          if (svg) svg.remove();
        });
        window.setTimeout(completeRelease, Math.max(0, CRACK_MS - (performance.now() - impact.startedAt)));
      } else {
        completeRelease();
        const svg = btn.querySelector(".hero-aquarium-habitat");
        if (svg) svg.remove();
      }
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init, { once: true });
  } else {
    init();
  }
})();

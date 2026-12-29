// Tidewater Curling Club — pure sheet physics, shared by the game, the AI,
// the trajectory preview and the headless tests. Sheet units: x runs hack to
// house (0..100), y across the sheet (0..24). The house centre (the button)
// sits at x=87, y=12; the 12-foot ring has radius 6.
export const SHEET = { w: 64, h: 24, hackX: 6, houseX: 52, houseY: 12, houseR: 7.4, hogX: 40, backX: 60.5, stoneR: 1.05 };
export const FRICTION = 2.05;          // units/s^2 on unswept ice
export const SWEEP_FRICTION = 1.60;    // sweeping polishes the pebble: stone runs farther
export const CURL = 0.34;              // lateral accel per unit of spin at full grip

export function makeStone(team, x, y) {
  return { team, x, y, vx: 0, vy: 0, spin: 0, moving: false, out: false, swept: 0 };
}

// One fixed step. `sweeping` only helps the stone the thrower is brushing.
export function stepStones(stones, dt, sweepingId = -1) {
  const events = [];
  for (let i = 0; i < stones.length; i++) {
    const s = stones[i];
    if (s.out || !s.moving) continue;
    const speed = Math.hypot(s.vx, s.vy);
    if (speed <= 0.001) { s.moving = false; s.vx = s.vy = 0; continue; }
    const swept = i === sweepingId;
    if (swept) s.swept += dt;
    // Curl: rotation bites harder as the stone slows (real curling behaviour),
    // and sweeping straightens the line while it stretches the run.
    const grip = Math.min(1.6, 6.5 / (speed + 2.2));
    const curlAccel = CURL * s.spin * grip * (swept ? 0.35 : 1);
    const px = -s.vy / speed, py = s.vx / speed;
    s.vx += px * curlAccel * dt;
    s.vy += py * curlAccel * dt;
    const decel = swept ? SWEEP_FRICTION : FRICTION;
    const ns = Math.max(0, speed - decel * dt);
    const k = speed > 0 ? ns / speed : 0;
    s.vx *= k; s.vy *= k;
    s.x += s.vx * dt; s.y += s.vy * dt;
    if (ns <= 0.02) { s.moving = false; s.vx = s.vy = 0; }
    if (s.y < SHEET.stoneR * 0.4 || s.y > SHEET.h - SHEET.stoneR * 0.4 || s.x > SHEET.backX + 2.2 || s.x < 2) {
      if (!s.out) events.push({ type: 'out', stone: i });
      s.out = true; s.moving = false;
    }
  }
  // Stone-on-stone: equal masses, near-elastic, spin transfers a little.
  for (let i = 0; i < stones.length; i++) {
    for (let j = i + 1; j < stones.length; j++) {
      const a = stones[i], b = stones[j];
      if (a.out || b.out) continue;
      const dx = b.x - a.x, dy = b.y - a.y;
      const d2 = dx * dx + dy * dy, min = SHEET.stoneR * 2;
      if (d2 >= min * min || d2 === 0) continue;
      const d = Math.sqrt(d2), nx = dx / d, ny = dy / d;
      const overlap = (min - d) / 2;
      a.x -= nx * overlap; a.y -= ny * overlap;
      b.x += nx * overlap; b.y += ny * overlap;
      const rvx = b.vx - a.vx, rvy = b.vy - a.vy;
      const vn = rvx * nx + rvy * ny;
      if (vn < 0) {
        const rest = 0.94;
        const imp = -(1 + rest) * vn / 2;
        a.vx -= imp * nx; a.vy -= imp * ny;
        b.vx += imp * nx; b.vy += imp * ny;
        const spinSwap = a.spin * 0.25;
        a.spin = a.spin * 0.6 + b.spin * 0.2;
        b.spin = b.spin * 0.6 + spinSwap;
        if (Math.hypot(a.vx, a.vy) > 0.03) a.moving = true;
        if (Math.hypot(b.vx, b.vy) > 0.03) b.moving = true;
        events.push({ type: 'hit', a: i, b: j, force: Math.abs(vn) });
      }
    }
  }
  return events;
}

export function anyMoving(stones) { return stones.some(s => s.moving && !s.out); }
export function distToButton(s) { return Math.hypot(s.x - SHEET.houseX, s.y - SHEET.houseY); }
export function inHouse(s) { return !s.out && distToButton(s) <= SHEET.houseR + SHEET.stoneR; }

// Real scoring: only the team holding shot stone scores, one per stone
// closer to the button than the opponent's best.
export function scoreEnd(stones) {
  const live = stones.filter(inHouse).map(s => ({ team: s.team, d: distToButton(s) })).sort((p, q) => p.d - q.d);
  if (!live.length) return { team: -1, points: 0, shot: null };
  const winner = live[0].team;
  let points = 0;
  for (const s of live) { if (s.team === winner) points++; else break; }
  return { team: winner, points, shot: live[0].d };
}

// Deterministic whole-shot simulation on a clone — AI aim, preview dots, tests.
export function simulateShot(stones, team, angle, power, spin, sweepFrom = 999) {
  const sim = stones.map(s => ({ ...s }));
  const thrown = makeStone(team, SHEET.hackX, SHEET.houseY);
  thrown.vx = Math.cos(angle) * power; thrown.vy = Math.sin(angle) * power;
  thrown.spin = spin; thrown.moving = true;
  sim.push(thrown);
  const id = sim.length - 1, path = [];
  let t = 0;
  while (anyMoving(sim) && t < 30) {
    stepStones(sim, 1 / 120, t >= sweepFrom ? id : -1);
    t += 1 / 120;
    if (path.length === 0 || Math.hypot(thrown.x - path[path.length - 1].x, thrown.y - path[path.length - 1].y) > 1.6) {
      path.push({ x: thrown.x, y: thrown.y });
    }
  }
  return { stones: sim, thrown, path, seconds: t };
}

// Power that stops a straight, unswept draw on the button (analytic seed,
// then the AI refines it against simulateShot).
export function drawPower() {
  const dist = SHEET.houseX - SHEET.hackX;
  return Math.sqrt(2 * FRICTION * dist);
}

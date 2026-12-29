// Tidewater Curling Club — a complete curling match on a frozen harbour at
// dawn: 4 ends, 8 stones a side, hammer, sweeping, takeouts, an AI skip who
// reads the house, hot-seat 2-player, generated sound, and a shot log.
import { SHEET, makeStone, stepStones, anyMoving, distToButton, inHouse, scoreEnd, simulateShot, drawPower } from './physics.js';

const cv = document.getElementById('cv'), ctx = cv.getContext('2d');
const W = 1280, H = 720;
const params = new URLSearchParams(location.search);
const seed0 = Number(params.get('seed') || 7);
let rngState = seed0 * 2654435761 >>> 0;
const rnd = () => (rngState = (rngState * 1664525 + 1013904223) >>> 0) / 4294967296;

const TEAMS = [
  { name: 'TEAL HARBOUR', short: 'TEAL', main: '#12b5a5', dark: '#0a6e66', light: '#7fe8dc' },
  { name: 'AMBER LANTERN', short: 'AMBER', main: '#f59e0b', dark: '#9a5b06', light: '#ffd28a' },
];
const ENDS = 4, STONES_PER_END = 8;

const G = {
  mode: 'menu',           // menu | aim | sliding | aiThink | endSummary | matchEnd | help | paused
  prevMode: 'menu',
  stones: [], trail: [], particles: [], floaters: [],
  end: 1, score: [0, 0], endScores: [], hammer: 1, thrown: [0, 0], turn: 0,
  aimAngle: 0, power: drawPower(), spin: 0.55, shotKind: 'draw',
  sweeping: false, sweepHeld: false, activeId: -1, aiTimer: 0, msg: '', msgT: 0,
  twoPlayer: false, difficulty: 1, muted: false, log: [], time: 0, shake: 0,
  lastShot: '', winner: -1, drag: null, hover: { x: 0, y: 0 },
};

// ---------- layout: sheet -> pixels ----------
const SX = 58, SY = 150, SW = 1164, SH = 400;
const px = x => SX + (x / SHEET.w) * SW;
const py = y => SY + (y / SHEET.h) * SH;
const stonePx = (SHEET.stoneR / SHEET.w) * SW;

// ---------- sound: everything generated, nothing loaded ----------
let AC = null;
function audio() { if (!AC) { try { AC = new (window.AudioContext || window.webkitAudioContext)(); } catch { AC = null; } } return AC; }
function tone(freq, dur, type = 'sine', vol = 0.12, slide = 0) {
  if (G.muted || !audio()) return;
  const t = AC.currentTime, o = AC.createOscillator(), g = AC.createGain();
  o.type = type; o.frequency.setValueAtTime(freq, t);
  if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(30, freq + slide), t + dur);
  g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(AC.destination); o.start(t); o.stop(t + dur);
}
function noiseBurst(dur, vol, freq) {
  if (G.muted || !audio()) return;
  const n = Math.floor(AC.sampleRate * dur), buf = AC.createBuffer(1, n, AC.sampleRate), d = buf.getChannelData(0);
  for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / n);
  const src = AC.createBufferSource(); src.buffer = buf;
  const f = AC.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = freq;
  const g = AC.createGain(); g.gain.value = vol;
  src.connect(f).connect(g).connect(AC.destination); src.start();
}
const sfx = {
  release: () => { noiseBurst(0.5, 0.10, 500); tone(140, 0.4, 'sine', 0.05, -60); },
  clack: v => { noiseBurst(0.09, Math.min(0.3, 0.05 + v * 0.05), 2600); tone(880 + v * 60, 0.12, 'triangle', 0.08); },
  sweep: () => noiseBurst(0.16, 0.05, 1400),
  score: () => [523, 659, 784].forEach((f, i) => setTimeout(() => tone(f, 0.35, 'triangle', 0.1), i * 110)),
  horn: () => { tone(196, 0.9, 'sawtooth', 0.05); tone(294, 0.9, 'sawtooth', 0.04); },
};

// ---------- match flow ----------
function say(m, t = 3.2) { G.msg = m; G.msgT = t; }
function logLine(s) { G.log.unshift(s); G.log = G.log.slice(0, 6); }
function startMatch() {
  G.end = 1; G.score = [0, 0]; G.endScores = []; G.hammer = rnd() < 0.5 ? 0 : 1;
  G.log = []; G.winner = -1;
  logLine(`${TEAMS[G.hammer].short} wins the coin toss and takes the hammer.`);
  startEnd();
}
function startEnd() {
  G.stones = []; G.trail = []; G.thrown = [0, 0]; G.activeId = -1;
  G.turn = 1 - G.hammer; // hammer throws last, so the other side leads off
  say(`End ${G.end} of ${ENDS} — ${TEAMS[G.hammer].short} holds the hammer 🔨`, 3.6);
  beginTurn();
}
function currentTeamDone() { return G.thrown[0] >= STONES_PER_END && G.thrown[1] >= STONES_PER_END; }
function beginTurn() {
  if (currentTeamDone()) return finishEnd();
  const aiTurn = !G.twoPlayer && G.turn === 1;
  G.shotKind = suggestKind(G.turn);
  applyKindPreset();
  G.mode = aiTurn ? 'aiThink' : 'aim';
  G.aiTimer = 0.9;
}
function suggestKind(team) {
  const mine = G.stones.filter(s => s.team === team && inHouse(s));
  const theirs = G.stones.filter(s => s.team !== team && inHouse(s));
  const sc = scoreEnd(G.stones);
  if (sc.team !== -1 && sc.team !== team && theirs.length) return 'takeout';
  if (sc.team === team && G.thrown[team] < STONES_PER_END - 1) return 'guard';
  return 'draw';
}
function applyKindPreset() {
  const base = drawPower();
  if (G.shotKind === 'draw') { G.power = base * 0.995; G.spin = 0.55; G.aimAngle = -0.021; }
  if (G.shotKind === 'guard') { G.power = base * 0.86; G.spin = 0.35; G.aimAngle = -0.012; }
  if (G.shotKind === 'takeout') { G.power = base * 1.24; G.spin = 0.12; G.aimAngle = 0; }
}
function throwStone(team, angle, power, spin) {
  const s = makeStone(team, SHEET.hackX, SHEET.houseY);
  s.vx = Math.cos(angle) * power; s.vy = Math.sin(angle) * power;
  s.spin = spin; s.moving = true;
  G.stones.push(s); G.activeId = G.stones.length - 1;
  G.thrown[team]++; G.trail = []; G.mode = 'sliding';
  G.lastShot = `${TEAMS[team].short} ${G.shotKind} · power ${power.toFixed(1)} · spin ${spin >= 0 ? '↻' : '↺'}${Math.abs(spin).toFixed(2)}`;
  sfx.release();
}
function finishShot() {
  const s = G.stones[G.activeId];
  // Hog-line rule, simplified: a stone that never reaches the far hog and
  // touches nothing is pulled. Guards short of the house still count if
  // they cross the hog line — that is the whole point of a guard.
  if (s && !s.out && s.x < SHEET.hogX && G.stones.every((o, i) => i === G.activeId || o.out || Math.hypot(o.x - s.x, o.y - s.y) > SHEET.stoneR * 2.4)) {
    s.out = true; say('Hogged — the stone never crossed the hog line and is pulled.', 2.6);
  }
  const sc = scoreEnd(G.stones);
  if (s && !s.out && distToButton(s) < 1.15) {
    say(`🎯 On the button! ${distToButton(s).toFixed(2)} from dead centre.`, 3);
    burst(px(s.x), py(s.y), '#ffe9a3', 36);
  }
  logLine(`${G.lastShot} → ${sc.team === -1 ? 'house empty' : `${TEAMS[sc.team].short} lying ${sc.points}`}`);
  G.activeId = -1; G.sweeping = false;
  if (currentTeamDone()) return finishEnd();
  G.turn = 1 - G.turn;
  beginTurn();
}
function finishEnd() {
  const sc = scoreEnd(G.stones);
  G.endScores.push([sc.team === 0 ? sc.points : 0, sc.team === 1 ? sc.points : 0]);
  if (sc.team !== -1) {
    G.score[sc.team] += sc.points;
    say(`${TEAMS[sc.team].short} scores ${sc.points} in end ${G.end}!`, 4);
    G.hammer = 1 - sc.team; // scored-on side gets the hammer next end
    sfx.score();
  } else {
    say(`Blank end ${G.end} — nobody scores, hammer stays.`, 4);
  }
  burst(px(SHEET.houseX), py(SHEET.houseY), sc.team === -1 ? '#cfe8ff' : TEAMS[sc.team].main, 60);
  G.mode = G.end >= ENDS ? 'matchEnd' : 'endSummary';
  if (G.mode === 'matchEnd') {
    G.winner = G.score[0] === G.score[1] ? -1 : (G.score[0] > G.score[1] ? 0 : 1);
    sfx.horn();
  }
}
function nextEnd() { G.end++; startEnd(); }

// ---------- AI skip: reads the house, searches real simulations ----------
function aiChooseShot() {
  const team = 1, err = [0.05, 0.028, 0.014][G.difficulty];
  const base = drawPower();
  const cands = [];
  const evalSim = sim => {
    const sc = scoreEnd(sim.stones);
    let v = sc.team === team ? sc.points * 10 : sc.team === -1 ? 0 : -sc.points * 10;
    const mine = sim.stones.filter(s => s.team === team && inHouse(s));
    v += mine.length * 1.5;
    if (mine.length) v -= Math.min(...mine.map(distToButton)) * 0.8;
    const guard = sim.stones[sim.stones.length - 1];
    if (!guard.out && guard.x > 41 && guard.x < 46.5 && Math.abs(guard.y - 12) < 3) v += 2.2; // a real guard
    return v;
  };
  for (const kind of ['draw', 'guard', 'takeout']) {
    for (let a = -0.05; a <= 0.0501; a += 0.0125) {
      for (const pf of [0.82, 0.9, 0.96, 1.0, 1.05, 1.14, 1.26]) {
        for (const spin of [-0.6, -0.3, 0.15, 0.55]) {
          const sim = simulateShot(G.stones, team, a, base * pf, spin);
          cands.push({ kind, angle: a, power: base * pf, spin, v: evalSim(sim) });
        }
      }
    }
  }
  cands.sort((p, q) => q.v - p.v);
  const pick = cands[Math.floor(rnd() * Math.min(6, cands.length))];
  G.shotKind = pick.kind;
  return {
    angle: pick.angle + (rnd() * 2 - 1) * err * 0.5,
    power: pick.power * (1 + (rnd() * 2 - 1) * err),
    spin: pick.spin + (rnd() * 2 - 1) * err,
  };
}

// ---------- drawing ----------
function rr(x, y, w, h, r) { ctx.beginPath(); ctx.roundRect(x, y, w, h, r); }
function burst(x, y, color, n) {
  for (let i = 0; i < n; i++) {
    const a = rnd() * Math.PI * 2, v = 40 + rnd() * 190;
    G.particles.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 60, life: 1, color, r: 2 + rnd() * 3 });
  }
}
const snow = Array.from({ length: 130 }, () => ({ x: rnd() * W, y: rnd() * H, r: 0.8 + rnd() * 2.2, v: 12 + rnd() * 30, ph: rnd() * 9 }));
const pebbles = Array.from({ length: 900 }, () => ({ x: rnd(), y: rnd(), r: 0.6 + rnd() * 1.5, a: 0.05 + rnd() * 0.13 }));

function drawBackdrop() {
  const sky = ctx.createLinearGradient(0, 0, 0, H);
  sky.addColorStop(0, '#071528'); sky.addColorStop(0.45, '#0b2a44'); sky.addColorStop(1, '#123a56');
  ctx.fillStyle = sky; ctx.fillRect(0, 0, W, H);
  // aurora ribbons
  for (let band = 0; band < 3; band++) {
    ctx.beginPath();
    for (let x = 0; x <= W; x += 16) {
      const y = 34 + band * 26 + Math.sin(x / 210 + G.time * 0.35 + band * 1.7) * 20 + Math.sin(x / 67 + G.time * 0.8) * 6;
      x === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
    }
    ctx.strokeStyle = ['rgba(64,255,196,0.20)', 'rgba(90,200,255,0.15)', 'rgba(190,120,255,0.10)'][band];
    ctx.lineWidth = 17 - band * 4; ctx.lineCap = 'round'; ctx.stroke();
  }
  // stars + moon + harbour silhouette + lighthouse
  ctx.fillStyle = 'rgba(255,255,255,0.75)';
  for (let i = 0; i < 90; i++) { const x = (i * 173) % W, y = (i * 61) % 130; ctx.fillRect(x, y, 1.6, 1.6); }
  ctx.beginPath(); ctx.arc(1186, 58, 24, 0, 7); ctx.fillStyle = '#f4ecd2'; ctx.fill();
  ctx.beginPath(); ctx.arc(1176, 50, 21, 0, 7); ctx.fillStyle = '#0a243c'; ctx.fill();
  ctx.fillStyle = '#06182a';
  ctx.beginPath(); ctx.moveTo(0, 132);
  for (let x = 0; x <= W; x += 80) ctx.lineTo(x, 118 + Math.sin(x / 130) * 12);
  ctx.lineTo(W, 132); ctx.closePath(); ctx.fill();
  // lighthouse with sweeping beam, far right beyond the house
  const lx = 1246, ly = 118;
  const beamA = Math.sin(G.time * 0.45) * 0.5 - 2.65;
  const grad = ctx.createRadialGradient(lx, ly - 52, 4, lx, ly - 52, 340);
  grad.addColorStop(0, 'rgba(255,236,170,0.35)'); grad.addColorStop(1, 'rgba(255,236,170,0)');
  ctx.fillStyle = grad; ctx.beginPath(); ctx.moveTo(lx, ly - 52);
  ctx.arc(lx, ly - 52, 340, beamA - 0.09, beamA + 0.09); ctx.closePath(); ctx.fill();
  ctx.fillStyle = '#e8e2d4'; ctx.fillRect(lx - 8, ly - 52, 16, 52);
  ctx.fillStyle = '#c0392b'; ctx.fillRect(lx - 8, ly - 40, 16, 9); ctx.fillRect(lx - 8, ly - 22, 16, 9);
  ctx.fillStyle = '#ffe9a3'; ctx.fillRect(lx - 5, ly - 60, 10, 9);
  ctx.fillStyle = '#26303a'; ctx.beginPath(); ctx.moveTo(lx - 9, ly - 60); ctx.lineTo(lx, ly - 72); ctx.lineTo(lx + 9, ly - 60); ctx.fill();
}

function drawSheet() {
  // wooden surround + lanterns
  ctx.fillStyle = '#4a3220'; rr(SX - 26, SY - 26, SW + 52, SH + 52, 26); ctx.fill();
  ctx.fillStyle = '#5d4028'; rr(SX - 18, SY - 18, SW + 36, SH + 36, 20); ctx.fill();
  for (let i = 0; i < 12; i++) {
    const x = SX + 30 + i * ((SW - 60) / 11);
    for (const y of [SY - 22, SY + SH + 22]) {
      const g = ctx.createRadialGradient(x, y, 1, x, y, 26);
      g.addColorStop(0, 'rgba(255,190,90,0.85)'); g.addColorStop(1, 'rgba(255,190,90,0)');
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, 26, 0, 7); ctx.fill();
      ctx.fillStyle = '#ffca7a'; ctx.beginPath(); ctx.arc(x, y, 3.4, 0, 7); ctx.fill();
    }
  }
  // ice
  const ice = ctx.createLinearGradient(SX, SY, SX, SY + SH);
  ice.addColorStop(0, '#dceef7'); ice.addColorStop(0.5, '#eef7fc'); ice.addColorStop(1, '#d2e6f2');
  ctx.fillStyle = ice; rr(SX, SY, SW, SH, 14); ctx.fill();
  ctx.save(); rr(SX, SY, SW, SH, 14); ctx.clip();
  for (const p of pebbles) {
    ctx.fillStyle = `rgba(120,170,205,${p.a})`;
    ctx.beginPath(); ctx.arc(SX + p.x * SW, SY + p.y * SH, p.r, 0, 7); ctx.fill();
  }
  for (let i = 0; i < 7; i++) {
    ctx.fillStyle = i % 2 ? 'rgba(140,190,225,0.07)' : 'rgba(255,255,255,0.10)';
    ctx.fillRect(SX + i * SW / 7, SY, SW / 7, SH);
  }
  ctx.save(); ctx.translate(px(22), py(12)); ctx.globalAlpha = 0.13;
  ctx.font = '150px system-ui'; ctx.textAlign = 'center'; ctx.fillText('⚓', 0, 52); ctx.restore();
  for (let i = 0; i < 14; i++) {
    const fx = SX + 40 + i * ((SW - 80) / 13);
    ctx.fillStyle = i % 2 ? '#12b5a5' : '#f59e0b';
    ctx.beginPath(); ctx.moveTo(fx, SY + 4); ctx.lineTo(fx + 22, SY + 10); ctx.lineTo(fx, SY + 17); ctx.fill();
    ctx.beginPath(); ctx.moveTo(fx, SY + SH - 4); ctx.lineTo(fx + 22, SY + SH - 10); ctx.lineTo(fx, SY + SH - 17); ctx.fill();
  }
  // centre line, hog lines, tee line, hack
  ctx.strokeStyle = 'rgba(70,130,180,0.5)'; ctx.lineWidth = 2; ctx.setLineDash([10, 8]);
  ctx.beginPath(); ctx.moveTo(px(4), py(12)); ctx.lineTo(px(97), py(12)); ctx.stroke(); ctx.setLineDash([]);
  for (const hx of [24, SHEET.hogX]) {
    ctx.fillStyle = 'rgba(192,57,43,0.75)'; ctx.fillRect(px(hx) - 3, SY + 6, 6, SH - 12);
  }
  ctx.fillStyle = 'rgba(70,130,180,0.55)'; ctx.fillRect(px(SHEET.houseX) - 2, SY + 6, 4, SH - 12);
  ctx.fillStyle = '#33414f'; rr(px(SHEET.hackX) - 16, py(12) - 13, 30, 26, 5); ctx.fill();
  ctx.fillStyle = '#f4ecd2'; ctx.font = '700 11px system-ui'; ctx.textAlign = 'center';
  ctx.fillText('HACK', px(SHEET.hackX) - 1, py(12) + 4);
  ctx.fillStyle = 'rgba(40,80,120,0.65)'; ctx.font = '700 12px system-ui';
  ctx.fillText('HOG LINE', px(SHEET.hogX), SY + 24);
  ctx.fillText('FREE-GUARD ZONE', px(45), SY + SH - 14);
  // house rings: harbour teal + lantern amber over classic geometry
  const hx = px(SHEET.houseX), hy = py(SHEET.houseY), unit = SW / SHEET.w;
  const rings = [[7.4, '#1d6fb8'], [5.6, '#f4f8fb'], [3.7, '#c0392b'], [1.9, '#f4f8fb'], [0.7, '#123a56']];
  for (const [r, c] of rings) { ctx.beginPath(); ctx.arc(hx, hy, r * unit, 0, 7); ctx.fillStyle = c; ctx.fill(); }
  ctx.beginPath(); ctx.arc(hx, hy, 7.4 * unit, 0, 7); ctx.strokeStyle = 'rgba(18,58,86,0.5)'; ctx.lineWidth = 2; ctx.stroke();
  // brush trail: glossy swept lane behind the running stone
  if (G.trail.length > 1) {
    for (let i = 1; i < G.trail.length; i++) {
      const a = G.trail[i - 1], b = G.trail[i];
      ctx.strokeStyle = `rgba(18,181,165,${0.08 + 0.34 * (i / G.trail.length)})`;
      ctx.lineWidth = 15; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(px(a.x), py(a.y)); ctx.lineTo(px(b.x), py(b.y)); ctx.stroke();
      ctx.strokeStyle = `rgba(255,255,255,${0.35 * (i / G.trail.length)})`; ctx.lineWidth = 5;
      ctx.beginPath(); ctx.moveTo(px(a.x), py(a.y - 0.35)); ctx.lineTo(px(b.x), py(b.y - 0.35)); ctx.stroke();
    }
  }
  ctx.restore();
}

function drawStone(s, ghost = false) {
  const x = px(s.x), y = py(s.y), r = stonePx, T = TEAMS[s.team];
  ctx.save(); if (ghost) ctx.globalAlpha = 0.55;
  ctx.beginPath(); ctx.ellipse(x + 3, y + r * 0.72, r * 0.95, r * 0.34, 0, 0, 7);
  ctx.fillStyle = 'rgba(30,60,90,0.28)'; ctx.fill();
  const g = ctx.createRadialGradient(x - r * 0.35, y - r * 0.4, r * 0.2, x, y, r);
  g.addColorStop(0, '#9fb2c1'); g.addColorStop(0.55, '#5d7183'); g.addColorStop(1, '#33414f');
  ctx.beginPath(); ctx.arc(x, y, r, 0, 7); ctx.fillStyle = g; ctx.fill();
  ctx.beginPath(); ctx.arc(x, y, r * 0.97, 0, 7); ctx.strokeStyle = 'rgba(255,255,255,0.35)'; ctx.lineWidth = 1.4; ctx.stroke();
  ctx.beginPath(); ctx.arc(x, y, r * 0.66, 0, 7); ctx.fillStyle = T.main; ctx.fill();
  ctx.beginPath(); ctx.arc(x, y, r * 0.66, 0, 7); ctx.strokeStyle = T.dark; ctx.lineWidth = 2; ctx.stroke();
  // handle, rotated by spin so rotation reads on screen
  const a = (s.rot || 0);
  ctx.save(); ctx.translate(x, y); ctx.rotate(a);
  ctx.fillStyle = T.dark; rr(-r * 0.52, -r * 0.16, r * 1.04, r * 0.32, r * 0.16); ctx.fill();
  ctx.fillStyle = T.light; rr(-r * 0.52, -r * 0.16, r * 1.04, r * 0.13, r * 0.07); ctx.fill();
  ctx.restore();
  ctx.beginPath(); ctx.arc(x - r * 0.34, y - r * 0.42, r * 0.17, 0, 7);
  ctx.fillStyle = 'rgba(255,255,255,0.55)'; ctx.fill();
  ctx.restore();
}

function drawBrooms() {
  const s = G.stones[G.activeId];
  if (!s || s.out || G.mode !== 'sliding') return;
  const x = px(s.x), y = py(s.y), t = G.time;
  for (const side of [-1, 1]) {
    const wig = G.sweeping ? Math.sin(t * 26 + side) * 13 : Math.sin(t * 3 + side) * 3;
    const bx = x + stonePx + 26, by = y + side * (stonePx + 20) + wig;
    ctx.strokeStyle = '#7a5230'; ctx.lineWidth = 5; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(bx + 44, by + side * 40); ctx.lineTo(bx, by); ctx.stroke();
    ctx.save(); ctx.translate(bx, by); ctx.rotate(side * 0.5 + wig * 0.012);
    ctx.fillStyle = G.sweeping ? '#ffd28a' : '#c8a165'; rr(-7, -24, 14, 48, 6); ctx.fill();
    ctx.fillStyle = 'rgba(90,60,30,0.55)';
    for (let i = -20; i <= 20; i += 6) ctx.fillRect(-7, i, 14, 2);
    ctx.restore();
    if (G.sweeping) {
      ctx.fillStyle = 'rgba(255,255,255,0.8)';
      for (let i = 0; i < 5; i++) ctx.fillRect(bx - 12 - rnd() * 22, by + (rnd() - 0.5) * 44, 2.4, 2.4);
    }
  }
  if (G.sweeping) {
    ctx.font = '900 22px system-ui'; ctx.textAlign = 'center';
    ctx.fillStyle = '#0a6e66'; ctx.fillText('SWEEP! SWEEP!', x, y - stonePx - 34);
  }
}

function drawHUD() {
  // top scoreboard: end, hammer, score — always on screen
  ctx.fillStyle = 'rgba(5,22,38,0.88)'; rr(24, 18, 1232, 104, 16); ctx.fill();
  ctx.strokeStyle = 'rgba(127,232,220,0.35)'; ctx.lineWidth = 1.5; rr(24, 18, 1232, 104, 16); ctx.stroke();
  ctx.textAlign = 'left'; ctx.fillStyle = '#eaf6ff';
  ctx.font = '900 30px system-ui'; ctx.fillText('🧊 TIDEWATER CURLING CLUB', 44, 58);
  ctx.font = '600 15px system-ui'; ctx.fillStyle = '#9fc6dd';
  ctx.fillText('Frozen harbour · dawn final · sweep hard, curl true', 46, 84);
  for (let t = 0; t < 2; t++) {
    const x = 560 + t * 250;
    ctx.fillStyle = TEAMS[t].main; rr(x, 32, 232, 76, 12); ctx.fill();
    ctx.fillStyle = 'rgba(0,0,0,0.25)'; rr(x, 32, 232, 76, 12); ctx.fill();
    ctx.fillStyle = '#fff'; ctx.font = '800 16px system-ui'; ctx.textAlign = 'left';
    ctx.fillText(`${TEAMS[t].name}${G.hammer === t ? '  🔨 HAMMER' : ''}`, x + 14, 56);
    ctx.font = '900 40px system-ui'; ctx.fillText(String(G.score[t]), x + 14, 98);
    // stones remaining pips
    for (let i = 0; i < STONES_PER_END; i++) {
      ctx.beginPath(); ctx.arc(x + 92 + i * 16, 88, 6, 0, 7);
      ctx.fillStyle = i < STONES_PER_END - G.thrown[t] ? '#fff' : 'rgba(255,255,255,0.25)'; ctx.fill();
      ctx.strokeStyle = TEAMS[t].dark; ctx.lineWidth = 1.6; ctx.stroke();
    }
    if (G.mode !== 'menu' && G.turn === t && (G.mode === 'aim' || G.mode === 'aiThink' || G.mode === 'sliding')) {
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 3; rr(x - 3, 29, 238, 82, 14); ctx.stroke();
    }
  }
  ctx.textAlign = 'center'; ctx.fillStyle = '#ffe9a3'; ctx.font = '900 24px system-ui';
  ctx.fillText(`END ${Math.min(G.end, ENDS)} / ${ENDS}`, 1168, 58);
  ctx.font = '700 14px system-ui'; ctx.fillStyle = '#cfe8ff';
  const sc = scoreEnd(G.stones);
  ctx.fillText(sc.team === -1 ? 'house empty' : `${TEAMS[sc.team].short} lying ${sc.points}`, 1168, 84);
  ctx.fillText(G.twoPlayer ? '2-player hot-seat' : ['AI: club novice', 'AI: skip', 'AI: champion'][G.difficulty], 1168, 104);

  // bottom control deck
  ctx.fillStyle = 'rgba(5,22,38,0.88)'; rr(24, 582, 1232, 122, 16); ctx.fill();
  ctx.strokeStyle = 'rgba(127,232,220,0.3)'; rr(24, 582, 1232, 122, 16); ctx.stroke();
  ctx.textAlign = 'left';
  if (G.mode === 'aim') {
    ctx.fillStyle = '#fff'; ctx.font = '800 19px system-ui';
    ctx.fillText(`${TEAMS[G.turn].short} to throw — aim with mouse / ←→, power ↑↓ or drag, spin Q/E, SPACE to deliver`, 44, 614);
    // shot kind chips
    ['draw', 'guard', 'takeout'].forEach((k, i) => {
      const x = 44 + i * 128;
      ctx.fillStyle = G.shotKind === k ? TEAMS[G.turn].main : 'rgba(255,255,255,0.12)';
      rr(x, 630, 116, 34, 9); ctx.fill();
      ctx.fillStyle = '#fff'; ctx.font = '800 15px system-ui'; ctx.textAlign = 'center';
      ctx.fillText(`${i + 1} ${k.toUpperCase()}`, x + 58, 652); ctx.textAlign = 'left';
    });
    // power meter
    const base = drawPower(), frac = Math.min(1, Math.max(0, (G.power / base - 0.7) / 0.75));
    ctx.fillStyle = 'rgba(255,255,255,0.14)'; rr(452, 632, 330, 30, 8); ctx.fill();
    const pg = ctx.createLinearGradient(452, 0, 782, 0);
    pg.addColorStop(0, '#12b5a5'); pg.addColorStop(0.62, '#ffd28a'); pg.addColorStop(1, '#e74c3c');
    ctx.fillStyle = pg; rr(452, 632, 330 * frac, 30, 8); ctx.fill();
    ctx.fillStyle = '#fff'; ctx.font = '800 14px system-ui';
    ctx.fillText(`POWER ${G.power.toFixed(1)}`, 452, 626);
    const drawX = 452 + 330 * ((1 - 0.7) / 0.75);
    ctx.fillStyle = '#fff'; ctx.fillRect(drawX, 628, 2, 38);
    ctx.font = '700 11px system-ui'; ctx.fillText('button', drawX - 16, 680);
    // spin dial
    ctx.font = '800 14px system-ui'; ctx.fillText(`SPIN ${G.spin >= 0 ? '↻ curls right' : '↺ curls left'} ${Math.abs(G.spin).toFixed(2)}`, 816, 626);
    ctx.fillStyle = 'rgba(255,255,255,0.14)'; rr(816, 632, 210, 30, 8); ctx.fill();
    ctx.fillStyle = '#7fe8dc';
    const cx0 = 816 + 105, sw = G.spin * 95;
    rr(Math.min(cx0, cx0 + sw), 632, Math.abs(sw), 30, 8); ctx.fill();
    ctx.fillStyle = '#fff'; ctx.fillRect(cx0 - 1, 628, 2, 38);
    ctx.font = '700 13px system-ui'; ctx.fillStyle = '#9fc6dd';
    ctx.fillText('HOLD mouse / SPACE while sliding to sweep.', 816, 688);
  } else if (G.mode === 'sliding') {
    ctx.fillStyle = '#fff'; ctx.font = '900 24px system-ui';
    ctx.fillText(G.sweeping ? '🧹 SWEEPING — the lane is polishing, the stone runs long!' : 'Stone away… HOLD mouse / SPACE to sweep!', 44, 626);
    ctx.font = '600 16px system-ui'; ctx.fillStyle = '#cfe8ff';
    ctx.fillText(G.lastShot, 44, 656);
    const s = G.stones[G.activeId];
    if (s) ctx.fillText(`speed ${Math.hypot(s.vx, s.vy).toFixed(1)} · swept ${s.swept.toFixed(1)}s · ${distToButton(s).toFixed(1)} from the button`, 44, 682);
  } else if (G.mode === 'aiThink') {
    ctx.fillStyle = '#fff'; ctx.font = '900 24px system-ui';
    ctx.fillText(`🤔 ${TEAMS[1].short} skip is reading the house…`, 44, 632);
    ctx.font = '600 16px system-ui'; ctx.fillStyle = '#cfe8ff';
    ctx.fillText('She simulates draws, guards and takeouts before calling the shot.', 44, 660);
  } else {
    ctx.fillStyle = '#fff'; ctx.font = '800 18px system-ui';
    ctx.fillText('Mouse + keyboard · H help · P pause · M mute · R restart match', 44, 622);
    ctx.font = '600 15px system-ui'; ctx.fillStyle = '#cfe8ff';
    G.log.slice(0, 3).forEach((l, i) => ctx.fillText('• ' + l, 44, 648 + i * 20));
  }
  if (G.mode === 'sliding') {
    ctx.font = '600 13px system-ui'; ctx.fillStyle = '#7fa8c4'; ctx.textAlign = 'right';
    ctx.fillText(G.log[0] || '', 1236, 690); ctx.textAlign = 'left';
  }
  if (G.msgT > 0) {
    ctx.font = '900 27px system-ui'; ctx.textAlign = 'center';
    const w = ctx.measureText(G.msg).width + 44;
    ctx.fillStyle = 'rgba(5,22,38,0.9)'; rr(640 - w / 2, 560 - 44, w, 44, 12); ctx.fill();
    ctx.fillStyle = '#ffe9a3'; ctx.fillText(G.msg, 640, 560 - 14); ctx.textAlign = 'left';
  }
}

function drawAimPreview() {
  if (G.mode !== 'aim') return;
  const sim = simulateShot(G.stones, G.turn, G.aimAngle, G.power, G.spin);
  ctx.fillStyle = 'rgba(10,110,102,0.75)';
  sim.path.forEach((p, i) => {
    if (i % 2) return;
    ctx.beginPath(); ctx.arc(px(p.x), py(p.y), 3.2, 0, 7); ctx.fill();
  });
  if (!sim.thrown.out) drawStone({ ...sim.thrown, rot: 0 }, true);
  // broom target marker where the skip calls it
  const tx = px(sim.thrown.x), ty = py(sim.thrown.y);
  ctx.strokeStyle = '#c0392b'; ctx.lineWidth = 3;
  ctx.beginPath(); ctx.moveTo(tx - 12, ty); ctx.lineTo(tx + 12, ty); ctx.moveTo(tx, ty - 12); ctx.lineTo(tx, ty + 12); ctx.stroke();
  drawStone(makeStone(G.turn, SHEET.hackX, SHEET.houseY));
}

function panel(title, lines, buttons) {
  ctx.fillStyle = 'rgba(4,16,30,0.72)'; ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = 'rgba(7,30,50,0.97)'; rr(320, 140, 640, 450, 22); ctx.fill();
  ctx.strokeStyle = '#12b5a5'; ctx.lineWidth = 2.5; rr(320, 140, 640, 450, 22); ctx.stroke();
  ctx.textAlign = 'center'; ctx.fillStyle = '#ffe9a3'; ctx.font = '900 38px system-ui';
  ctx.fillText(title, 640, 204);
  ctx.fillStyle = '#eaf6ff'; ctx.font = '600 18px system-ui';
  lines.forEach((l, i) => ctx.fillText(l, 640, 246 + i * 27));
  G.buttons = buttons.map((b, i) => {
    const y = 470 + i * 0; // single row, centred group
    return { ...b, y };
  });
  const totalW = buttons.reduce((a, b) => a + b.w + 16, -16);
  let x = 640 - totalW / 2;
  G.buttons = buttons.map(b => { const r = { ...b, x, y: 516, h: 52 }; x += b.w + 16; return r; });
  for (const b of G.buttons) {
    const hov = G.hover.x >= b.x && G.hover.x <= b.x + b.w && G.hover.y >= b.y && G.hover.y <= b.y + b.h;
    ctx.fillStyle = hov ? '#17d3c0' : '#0a6e66'; rr(b.x, b.y, b.w, b.h, 12); ctx.fill();
    ctx.fillStyle = '#fff'; ctx.font = '900 19px system-ui'; ctx.fillText(b.label, b.x + b.w / 2, b.y + 34);
  }
  ctx.textAlign = 'left';
}

function drawOverlays() {
  G.buttons = [];
  if (G.mode === 'menu') {
    panel('🧊 TIDEWATER CURLING CLUB', [
      'Four ends on a frozen harbour under the aurora.',
      'You are TEAL HARBOUR, facing Amber Lantern.',
      '',
      'Aim with the mouse, set power and spin, deliver with SPACE.',
      'Then HOLD to sweep: a swept stone runs farther and straighter.',
      'Closest stone to the button scores — only one side per end.',
      'Draw it, guard it, or smash theirs out. Hammer throws last.',
      '',
      `Difficulty: ${['Club novice', 'Skip', 'Champion'][G.difficulty]}  (D to change) · ${G.twoPlayer ? '2-player hot-seat' : 'vs AI'}  (T to toggle)`,
    ], [
      { label: '▶  START MATCH', w: 240, act: () => { audio(); startMatch(); } },
      { label: 'HOW TO PLAY', w: 200, act: () => { G.prevMode = 'menu'; G.mode = 'help'; } },
    ]);
  } else if (G.mode === 'help') {
    panel('HOW TO PLAY', [
      'MOUSE aim · drag / ↑↓ power · Q/E spin · SPACE deliver',
      '1 draw to the button · 2 guard in front · 3 takeout weight',
      'While sliding, HOLD mouse or SPACE to sweep.',
      'Sweeping cuts friction and straightens the curl.',
      'Spin ↻ curls the stone right as it slows; ↺ curls left.',
      'A stone that never crosses the far hog line is pulled.',
      'Only the side with shot stone scores, 1 per counting stone.',
      'Blank end: hammer stays. Scored-on side takes the hammer.',
      'P pause · M mute · R restart · H this help',
    ], [{ label: 'BACK', w: 170, act: () => { G.mode = G.prevMode === 'help' ? 'menu' : G.prevMode; } }]);
  } else if (G.mode === 'paused') {
    panel('⏸ PAUSED', ['The ice waits for no one — except now.'],
      [{ label: 'RESUME', w: 190, act: () => { G.mode = G.prevMode; } },
       { label: 'RESTART', w: 190, act: () => startMatch() }]);
  } else if (G.mode === 'endSummary') {
    const rows = G.endScores.map((e, i) => `End ${i + 1}:   TEAL ${e[0]}  —  ${e[1]} AMBER`).join('      ');
    panel(`END ${G.end} DONE`, [
      rows, '',
      `Score:  TEAL ${G.score[0]}  —  ${G.score[1]} AMBER`,
      `${TEAMS[G.hammer].short} takes the hammer into end ${G.end + 1}.`,
      G.log[0] || '',
    ], [{ label: `▶  END ${G.end + 1}`, w: 210, act: nextEnd }]);
  } else if (G.mode === 'matchEnd') {
    const rows = G.endScores.map((e, i) => `End ${i + 1}: TEAL ${e[0]} — ${e[1]} AMBER`).join('   ·   ');
    panel(G.winner === -1 ? '🤝 A DRAWN FINAL' : `🏆 ${TEAMS[G.winner].short} WINS!`, [
      `Final score:  TEAL ${G.score[0]}  —  ${G.score[1]} AMBER`, '', rows, '',
      G.winner === 0 ? 'The harbour bell rings for Teal. Dawn, and champions.' :
      G.winner === 1 ? 'Amber Lantern takes the harbour cup. Sweep harder next dawn.' :
      'Honours even on the frozen harbour. One more match?',
    ], [{ label: '↻  REMATCH', w: 210, act: startMatch },
        { label: 'MENU', w: 150, act: () => { G.mode = 'menu'; stageDemo(); } }]);
  }
}

// ---------- staged scenes: menu backdrop + screenshots show a real house ----------
function stageDemo() {
  G.stones = []; G.trail = [];
  const placed = [
    [0, 51.3, 11.2], [1, 53.1, 13.1], [0, 50.2, 13.4], [1, 49.4, 10.2],
    [0, 54.2, 10.7], [1, 47.6, 12.5], [0, 43.8, 11.1], [1, 45.6, 13.8],
    [0, 56.0, 13.2], [1, 50.8, 8.6],
  ];
  for (const [t, x, y] of placed) { const s = makeStone(t, x, y); s.rot = rnd() * 6; G.stones.push(s); }
  G.thrown = [4, 4]; G.turn = 0; G.hammer = 1; G.end = 3; G.score = [3, 2];
  G.endScores = [[2, 0], [0, 2], [1, 0]];
  // a glossy brush trail curving into the house, as if just swept home
  for (let i = 0; i <= 40; i++) {
    const t = i / 40;
    G.trail.push({ x: 14 + t * 36.8, y: 12 + Math.sin(t * 2.4) * 1.6 * (1 - t) + (11.2 - 12) * t });
  }
  G.log = ['TEAL draw · power 13.7 · spin ↻0.55 → TEAL lying 2', 'AMBER takeout clipped the guard and rolled out.'];
}
function stageShot(kind) {
  stageDemo();
  if (kind === 'start') { G.mode = 'menu'; }
  if (kind === 'play') {
    G.mode = 'sliding'; G.turn = 0; G.thrown = [5, 4];
    const s = makeStone(0, 42.5, 10.6); s.vx = 5.2; s.vy = 0.4; s.spin = 0.55; s.moving = true; s.swept = 1.8;
    G.stones.push(s); G.activeId = G.stones.length - 1; G.sweeping = true;
    G.lastShot = 'TEAL draw · power 13.8 · spin ↻0.55 — sweeping for the button!';
    say('Shot stone is TEAL — sweep it home!', 9);
  }
  if (kind === 'aim') {
    G.mode = 'aim'; G.turn = 0; G.thrown = [5, 5]; G.shotKind = 'takeout';
    G.power = 17.0; G.spin = 0.3; G.aimAngle = -0.018;
    say('TEAL to throw — hammer stone coming up!', 9);
  }
  if (kind === 'end') {
    G.mode = 'endSummary'; G.end = 3; G.score = [4, 2];
    G.endScores = [[2, 0], [0, 2], [2, 0]]; G.hammer = 1;
    say('TEAL scores 2 in end 3!', 9);
  }
}

// ---------- update ----------
let sweepSfxT = 0;
function update(dt) {
  G.time += dt;
  if (G.msgT > 0) G.msgT -= dt;
  for (const p of G.particles) { p.x += p.vx * dt; p.y += p.vy * dt; p.vy += 260 * dt; p.life -= dt * 0.8; }
  G.particles = G.particles.filter(p => p.life > 0);
  for (const f of snow) { f.y += f.v * dt; f.x += Math.sin(G.time + f.ph) * 9 * dt; if (f.y > H + 4) { f.y = -4; f.x = rnd() * W; } }
  if (G.mode === 'aiThink') {
    G.aiTimer -= dt;
    if (G.aiTimer <= 0) { const s = aiChooseShot(); throwStone(1, s.angle, s.power, s.spin); }
  }
  if (G.mode === 'sliding') {
    // The AI skip sweeps her own stone when it is dying short of the house,
    // and leaves it alone when it is hot — same judgement the player makes.
    if (!G.twoPlayer && G.turn === 1) {
      const st = G.stones[G.activeId];
      if (st && st.moving) {
        const speed = Math.hypot(st.vx, st.vy);
        const need = st.x < SHEET.houseX - 4 && speed < 5.2 && G.shotKind !== 'takeout';
        G.sweepHeld = need;
      } else G.sweepHeld = false;
    }
    G.sweeping = G.sweepHeld;
    const steps = Math.max(1, Math.round(dt / (1 / 240)));
    for (let i = 0; i < steps; i++) {
      const ev = stepStones(G.stones, dt / steps, G.sweeping ? G.activeId : -1);
      for (const e of ev) {
        if (e.type === 'hit' && e.force > 0.7) { sfx.clack(e.force); G.shake = Math.min(5, e.force); }
        if (e.type === 'out') say('Out of play — through the house and gone.', 2.2);
      }
    }
    const s = G.stones[G.activeId];
    if (s) {
      s.rot = (s.rot || 0) + s.spin * dt * 2.4;
      const last = G.trail[G.trail.length - 1];
      if (!last || Math.hypot(s.x - last.x, s.y - last.y) > 0.55) G.trail.push({ x: s.x, y: s.y });
      if (G.sweeping && s.moving) { sweepSfxT -= dt; if (sweepSfxT <= 0) { sfx.sweep(); sweepSfxT = 0.22; } }
    }
    for (const o of G.stones) if (o.moving) o.rot = (o.rot || 0) + o.spin * dt * 2;
    if (!anyMoving(G.stones)) finishShot();
  }
  if (G.shake > 0) G.shake = Math.max(0, G.shake - dt * 14);
}

function draw() {
  ctx.save();
  if (G.shake > 0) ctx.translate((rnd() - 0.5) * G.shake, (rnd() - 0.5) * G.shake);
  drawBackdrop(); drawSheet(); drawAimPreview();
  const sorted = [...G.stones].sort((a, b) => a.y - b.y);
  for (const s of sorted) if (!s.out) drawStone(s);
  // shot-stone halo
  const sc = scoreEnd(G.stones);
  if (sc.team !== -1) {
    const best = G.stones.filter(inHouse).sort((a, b) => distToButton(a) - distToButton(b))[0];
    if (best) {
      ctx.beginPath(); ctx.arc(px(best.x), py(best.y), stonePx + 6 + Math.sin(G.time * 4) * 2, 0, 7);
      ctx.strokeStyle = '#ffe9a3'; ctx.lineWidth = 3; ctx.stroke();
      ctx.font = '900 13px system-ui'; ctx.textAlign = 'center'; ctx.fillStyle = '#7a5b06';
      ctx.fillText('SHOT', px(best.x), py(best.y) - stonePx - 12); ctx.textAlign = 'left';
    }
  }
  drawBrooms();
  for (const p of G.particles) {
    ctx.globalAlpha = Math.max(0, p.life); ctx.fillStyle = p.color;
    ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, 7); ctx.fill();
  }
  ctx.globalAlpha = 1;
  ctx.fillStyle = 'rgba(255,255,255,0.85)';
  for (const f of snow) { ctx.beginPath(); ctx.arc(f.x, f.y, f.r, 0, 7); ctx.fill(); }
  ctx.restore();
  drawHUD(); drawOverlays();
}

// ---------- input ----------
function canvasPos(e) {
  const r = cv.getBoundingClientRect();
  return { x: (e.clientX - r.left) * W / r.width, y: (e.clientY - r.top) * H / r.height };
}
cv.addEventListener('pointermove', e => {
  const p = canvasPos(e); G.hover = p;
  if (G.mode === 'aim') {
    const hx = px(SHEET.hackX), hy = py(SHEET.houseY);
    G.aimAngle = Math.max(-0.09, Math.min(0.09, Math.atan2(p.y - hy, Math.max(60, p.x - hx))));
    if (G.drag) {
      const d = Math.hypot(p.x - G.drag.x, p.y - G.drag.y);
      G.power = Math.max(drawPower() * 0.68, Math.min(drawPower() * 1.48, G.drag.power + d * 0.028));
    }
  }
});
cv.addEventListener('pointerdown', e => {
  audio();
  const p = canvasPos(e);
  for (const b of G.buttons || []) {
    if (p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h) { b.act(); return; }
  }
  if (G.mode === 'aim') {
    // shot-kind chips
    ['draw', 'guard', 'takeout'].forEach((k, i) => {
      const x = 44 + i * 128;
      if (p.x >= x && p.x <= x + 116 && p.y >= 630 && p.y <= 664) { G.shotKind = k; applyKindPreset(); }
    });
    G.drag = { x: p.x, y: p.y, power: G.power };
  }
  if (G.mode === 'sliding') G.sweepHeld = true;
});
addEventListener('pointerup', () => { G.drag = null; G.sweepHeld = false; });
addEventListener('keydown', e => {
  const k = e.key.toLowerCase();
  if ([' ', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(k)) e.preventDefault();
  audio();
  if (k === 'm') { G.muted = !G.muted; say(G.muted ? 'Sound off' : 'Sound on', 1.4); }
  if (k === 'h') { if (G.mode !== 'help') { G.prevMode = G.mode; G.mode = 'help'; } else G.mode = G.prevMode; }
  if (k === 'p' && ['aim', 'sliding', 'aiThink'].includes(G.mode)) { G.prevMode = G.mode; G.mode = 'paused'; }
  else if (k === 'p' && G.mode === 'paused') G.mode = G.prevMode;
  if (k === 'r' && G.mode !== 'menu') startMatch();
  if (G.mode === 'menu') {
    if (k === 'd') G.difficulty = (G.difficulty + 1) % 3;
    if (k === 't') G.twoPlayer = !G.twoPlayer;
    if (k === 'enter' || k === ' ') startMatch();
  }
  if (G.mode === 'endSummary' && (k === 'enter' || k === ' ')) nextEnd();
  if (G.mode === 'matchEnd' && (k === 'enter' || k === ' ')) startMatch();
  if (G.mode === 'aim') {
    if (k === 'arrowleft') G.aimAngle = Math.max(-0.09, G.aimAngle - 0.004);
    if (k === 'arrowright') G.aimAngle = Math.min(0.09, G.aimAngle + 0.004);
    if (k === 'arrowup') G.power = Math.min(drawPower() * 1.48, G.power + 0.14);
    if (k === 'arrowdown') G.power = Math.max(drawPower() * 0.68, G.power - 0.14);
    if (k === 'q') G.spin = Math.max(-1, G.spin - 0.09);
    if (k === 'e') G.spin = Math.min(1, G.spin + 0.09);
    if (['1', '2', '3'].includes(k)) { G.shotKind = ['draw', 'guard', 'takeout'][Number(k) - 1]; applyKindPreset(); }
    if (k === ' ' || k === 'enter') throwStone(G.turn, G.aimAngle, G.power, G.spin);
  } else if (G.mode === 'sliding' && k === ' ') G.sweepHeld = true;
});
addEventListener('keyup', e => { if (e.key === ' ') G.sweepHeld = false; });

// ---------- boot ----------
const shot = params.get('shot');
if (shot) stageShot(shot); else { stageDemo(); G.mode = 'menu'; }
window.__curling = { G, startMatch, throwStone, scoreEnd, simulateShot };
let last = performance.now();
function frame(now) {
  const dt = Math.min(0.05, (now - last) / 1000); last = now;
  if (G.mode !== 'paused') update(dt);
  draw();
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

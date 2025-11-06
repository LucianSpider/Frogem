// Single-file Frogem game (clean)
const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');

// --- In-page debug capture: override console and capture errors to a debug panel in the HTML
const __debugLogs = [];
function appendDebug(msg, level = 'log') {
  try {
    __debugLogs.push({ t: Date.now(), level, msg });
    const el = document.getElementById('debugContents');
    if (el) {
      const time = new Date().toISOString().replace('T',' ').split('.')[0];
      const line = `[${time}] ${level.toUpperCase()}: ${msg}`;
      const div = document.createElement('div');
      div.textContent = line;
      div.style.opacity = level === 'error' ? '1' : (level === 'warn' ? '0.95' : '0.85');
      if (level === 'error') div.style.color = '#ff8b8b';
      else if (level === 'warn') div.style.color = '#ffd36b';
      else div.style.color = '#dff6f0';
      el.appendChild(div);
      el.scrollTop = el.scrollHeight;
    }
  } catch (e) { /* ignore */ }
}
(() => {
  try {
    const origLog = console.log; const origWarn = console.warn; const origErr = console.error;
    console.log = function(...args){ try { origLog.apply(console, args); appendDebug(args.map(a=>String(a)).join(' '), 'log'); } catch(e){} };
    console.warn = function(...args){ try { origWarn.apply(console, args); appendDebug(args.map(a=>String(a)).join(' '), 'warn'); } catch(e){} };
    console.error = function(...args){ try { origErr.apply(console, args); appendDebug(args.map(a=>String(a)).join(' '), 'error'); } catch(e){} };
    window.addEventListener('error', (ev)=>{ appendDebug(`${ev.message} @ ${ev.filename}:${ev.lineno}:${ev.colno}`, 'error'); });
    window.addEventListener('unhandledrejection', (ev)=>{ appendDebug('UnhandledRejection: '+(ev.reason && ev.reason.message ? ev.reason.message : String(ev.reason)), 'error'); });
    // wire debug panel buttons if available
    window.addEventListener('load', ()=>{
      const open = document.getElementById && document.getElementById('debugOpenBtn');
      const panel = document.getElementById && document.getElementById('debugPanel');
      const close = document.getElementById && document.getElementById('closeLogs');
      const dl = document.getElementById && document.getElementById('downloadLogs');
      const clr = document.getElementById && document.getElementById('clearLogs');
      if (open && panel) open.addEventListener('click', ()=>{ panel.style.display = (panel.style.display === 'none' ? 'block' : 'none'); });
      if (close && panel) close.addEventListener('click', ()=>{ panel.style.display = 'none'; });
      if (dl) dl.addEventListener('click', ()=>{
        try {
          const blob = new Blob([__debugLogs.map(l=>`${new Date(l.t).toISOString()}\t${l.level}\t${l.msg}`).join('\n')], {type:'text/plain'});
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a'); a.href = url; a.download = `frogem-logs-${Date.now()}.txt`; document.body.appendChild(a); a.click(); a.remove(); URL.revokeObjectURL(url);
        } catch (e) { console.error('Download logs failed', e); }
      });
      if (clr) clr.addEventListener('click', ()=>{ __debugLogs.length = 0; const el = document.getElementById('debugContents'); if (el) el.innerHTML=''; });
    });
  } catch (e) { /* ignore */ }
})();

let width = canvas.width;
let height = canvas.height;

// --- Audio context helper (may be created on user gesture)
let audioCtx = null;
function ensureAudio() {
  if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
}
// Music flags / interval
let musicOn = true;
let musicInterval = null;
const musicLoopSeconds = 8.0;

// (running/last already declared above)
let level = 1; // current level (1..4)
let lanesTopGlobal = 80; // updated by setupLanes so we can detect goal crossing
let running = false;
let last = 0;
// camera for viewport follow (used by render and world drawing)
let camera = { x: 0, y: 0, targetX: 0, targetY: 0, lerp: 0.12, maxHorzOffset: Math.round((width || 640) * 0.18) };
// input state for movement
let keys = { left: false, right: false, up: false, down: false };
// frog player state
let frog = { x: width / 2, y: height - 60, radius: 18, speed: 160, color: '#3ad23a' };
// party-specific state
let partyActive = false;
let interactPressed = false; // X key for interactions
// last end kind for restart behavior: 'hit' or 'win'
let lastEndKind = null;
  

function playHitSound() {
  if (!audioCtx) return;
  const now = audioCtx.currentTime;
  const o1 = audioCtx.createOscillator();
  const o2 = audioCtx.createOscillator();
  const g = audioCtx.createGain();
  o1.type = 'triangle'; o2.type = 'sine';
  o1.frequency.setValueAtTime(540, now); o2.frequency.setValueAtTime(980, now);
  g.gain.setValueAtTime(0.0001, now);
  g.gain.exponentialRampToValueAtTime(0.16, now + 0.005);
  g.gain.exponentialRampToValueAtTime(0.0001, now + 0.12);
  o1.connect(g); o2.connect(g); g.connect(audioCtx.destination);
  o1.start(now); o2.start(now); o1.stop(now + 0.12); o2.stop(now + 0.12);
}

function resumeAudioIfNeeded() {
  if (!audioCtx) return;
  if (audioCtx.state === 'suspended') audioCtx.resume();
}

// small numeric helper
function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }

// swing sound for the sword (short whoosh + click)
function playSwingSound() {
  if (!audioCtx) return;
  const now = audioCtx.currentTime;
  // whoosh: a detuned triangle with fast attack
  const o = audioCtx.createOscillator();
  const g = audioCtx.createGain();
  o.type = 'triangle'; o.frequency.setValueAtTime(880, now);
  g.gain.setValueAtTime(0.0001, now);
  g.gain.exponentialRampToValueAtTime(0.12, now + 0.005);
  g.gain.exponentialRampToValueAtTime(0.0001, now + 0.12);
  o.connect(g); g.connect(audioCtx.destination); o.start(now); o.stop(now + 0.12);
  // small click for impact
  const c = audioCtx.createOscillator(); const cg = audioCtx.createGain();
  c.type = 'square'; c.frequency.setValueAtTime(1400, now + 0.06);
  cg.gain.setValueAtTime(0.0001, now + 0.06); cg.gain.exponentialRampToValueAtTime(0.08, now + 0.07); cg.gain.exponentialRampToValueAtTime(0.0001, now + 0.16);
  c.connect(cg); cg.connect(audioCtx.destination); c.start(now + 0.06); c.stop(now + 0.16);
}

function playNote(freq, startTime, duration, type = 'sine') {
  if (!audioCtx) return;
  const o = audioCtx.createOscillator();
  const g = audioCtx.createGain();
  o.type = type;
  o.frequency.value = freq;
  g.gain.setValueAtTime(0.0001, startTime);
  g.gain.exponentialRampToValueAtTime(0.12, startTime + 0.01);
  g.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);
  o.connect(g);
  g.connect(audioCtx.destination);
  o.start(startTime);
  o.stop(startTime + duration + 0.02);
}

// small helper: draw rounded rect
function roundRect(ctx, x, y, w, h, r, fill, stroke) {
  if (typeof r === 'number') r = {tl:r,tr:r,br:r,bl:r};
  ctx.beginPath(); ctx.moveTo(x + r.tl, y);
  ctx.lineTo(x + w - r.tr, y); ctx.quadraticCurveTo(x + w, y, x + w, y + r.tr);
  ctx.lineTo(x + w, y + h - r.br); ctx.quadraticCurveTo(x + w, y + h, x + w - r.br, y + h);
  ctx.lineTo(x + r.bl, y + h); ctx.quadraticCurveTo(x, y + h, x, y + h - r.bl);
  ctx.lineTo(x, y + r.tl); ctx.quadraticCurveTo(x, y, x + r.tl, y);
  ctx.closePath(); if (fill) ctx.fill(); if (stroke) ctx.stroke();
}

// Scary music: low repeating dissonant drone
function startScaryMusic() {
  if (!audioCtx) ensureAudio(); resumeAudioIfNeeded();
  if (!audioCtx) return;
  if (scaryInterval) return;
  function playScare() {
    const now = audioCtx.currentTime + 0.02;
    // low drone with slightly detuned partials
    playNote(82.41, now, 1.4, 'sine'); // E2
    playNote(110.00, now + 0.06, 1.4, 'sawtooth'); // A2
    playNote(116.54, now + 0.12, 1.4, 'triangle'); // A#2
  }
  playScare();
  scaryInterval = setInterval(playScare, 1400);
}

function stopScaryMusic() {
  if (scaryInterval) { clearInterval(scaryInterval); scaryInterval = null; }
  // resume normal music if enabled
  try { if (musicOn) { stopMusic(); startMusic(); } } catch(e){}
}

// Simple frequency map for notes (A4 = 440)
const NOTE = {
  'C4': 261.63, 'D4': 293.66, 'E4': 329.63, 'F4': 349.23, 'G4': 392.00, 'A4': 440.00, 'B4': 493.88,
  'C5': 523.25, 'D5': 587.33, 'E5': 659.25, 'F5': 698.46, 'G5': 783.99, 'A5': 880.00,
  'A3': 220.00
};

// A short, loopable, recognizable fragment of "The Entertainer" arranged for synth.
function playMelodyLoop() {
  if (!audioCtx) return;
  const t0 = audioCtx.currentTime + 0.02;
  const seq = [
    ['E4', 0.0, 0.25], ['G4', 0.25, 0.25], ['E4', 0.5, 0.25], ['C4', 0.75, 0.25],
    ['D4', 1.0, 0.25], ['E4', 1.25, 0.25], ['C4', 1.5, 0.25], ['A3', 1.75, 0.25],
    ['E4', 2.0, 0.25], ['G4', 2.25, 0.25], ['E4', 2.5, 0.25], ['C4', 2.75, 0.25],
    ['D4', 3.0, 0.25], ['E4', 3.25, 0.25], ['C4', 3.5, 0.25], ['A3', 3.75, 0.25],
  ];
  for (const [n, off, dur] of seq) {
    const key = n.replace('4', '4');
    const freq = NOTE[n] || (NOTE['A4'] * Math.pow(2, (getSemitoneOffset(n) / 12)));
    playNote(freq, t0 + off, dur, 'triangle');
  }
}

function playSwordFanfare() {
  if (!audioCtx) return; const now = audioCtx.currentTime + 0.02;
  const seq = [ ['C5',0,0.12], ['E5',0.12,0.12], ['G5',0.26,0.16], ['C6',0.44,0.22] ];
  for (const [n, off, dur] of seq) { const f = NOTE[n] || 440; playNote(f, now + off, dur, 'triangle'); }
}

function pulseCanvas() {
  try {
    canvas.classList.remove('pulse');
    // trigger reflow to restart animation
    void canvas.offsetWidth;
    canvas.classList.add('pulse');
    setTimeout(()=>{ canvas.classList.remove('pulse'); }, 900);
  } catch(e){}
}

function getSemitoneOffset(noteStr) {
  // Very small fallback for unknown names
  return 0;
}

function startMusic() {
  if (!musicOn) return;
  ensureAudio();
  resumeAudioIfNeeded();
  // Play immediately once and then loop
  playMelodyLoop();
  if (musicInterval) clearInterval(musicInterval);
  musicInterval = setInterval(() => { playMelodyLoop(); }, musicLoopSeconds * 1000);
}

function stopMusic() {
  if (musicInterval) { clearInterval(musicInterval); musicInterval = null; }
}

function onKeyDown(e) {
  if (e.code === 'ArrowLeft' || e.key === 'a') { keys.left = true; e.preventDefault(); }
  if (e.code === 'ArrowRight' || e.key === 'd') { keys.right = true; e.preventDefault(); }
  if (e.code === 'ArrowUp' || e.key === 'w') { keys.up = true; e.preventDefault(); }
  if (e.code === 'ArrowDown' || e.key === 's') { keys.down = true; e.preventDefault(); }
  // Sword key
  if ((e.code === 'KeyZ' || e.key === 'z' || e.key === 'Z')) { 
    // If we're in a party scene, handle party swing; otherwise normal world swing
    if (partyActive) partySwing(); else trySwingSword();
    e.preventDefault(); 
  }
  // Interact key (X)
  if ((e.code === 'KeyX' || e.key === 'x' || e.key === 'X')) { interactPressed = true; if (partyActive) partyInteract(); e.preventDefault(); }
}

function onKeyUp(e) {
  if (e.code === 'ArrowLeft' || e.key === 'a') keys.left = false;
  if (e.code === 'ArrowRight' || e.key === 'd') keys.right = false;
  if (e.code === 'ArrowUp' || e.key === 'w') keys.up = false;
  if (e.code === 'ArrowDown' || e.key === 's') keys.down = false;
  if ((e.code === 'KeyX' || e.key === 'x' || e.key === 'X')) interactPressed = false;
}

window.addEventListener('keydown', onKeyDown);
window.addEventListener('keyup', onKeyUp);

function resizeCanvas() {
  width = canvas.width = canvas.clientWidth || 800;
  height = canvas.height = canvas.clientHeight || 600;
  // recompute camera horizontal allowance when canvas size changes
  if (typeof camera !== 'undefined') camera.maxHorzOffset = Math.round(width * 0.18);
}
resizeCanvas();
window.addEventListener('resize', resizeCanvas);

// --- Cars & lanes ---
const lanes = [];
const cars = [];
// boss for level 5
let bossActive = false;
let boss = null;
let bossProjectiles = [];

function setupLanes() {
  lanes.length = 0;
  // Level 3+ have taller maps. laneCount grows for level 2 and above.
  const laneCount = (level === 1 || level === 5) ? 5 : (level === 2 ? 7 : 9);
  const worldH = worldHeightForLevel(level);
  const top = 80;
  const bottom = worldH - 140;
  lanesTopGlobal = top;
  for (let i = 0; i < laneCount; i++) {
    const t = i / (laneCount - 1);
    const y = Math.round(top + (bottom - top) * t);
    const dir = i % 2 === 0 ? 1 : -1;
    let baseSpeedMult = (level === 2) ? 1.12 : 1.0;
    let extra = (level >= 3) ? 1.25 : 1.0;
    // defaults
    let spawnMin = (level === 2) ? 0.7 : 0.9;
    let spawnMax = (level === 2) ? 2.5 : 2.2;
    let gap = (level === 2) ? 130 : 110;
    // special-case for boss level 5: reduce density and slow traffic slightly
    if (level === 5) {
      baseSpeedMult = 0.95;
      extra = 1.0;
      spawnMin = 1.4;
      spawnMax = 3.6;
      gap = 160;
    }
    const speedMult = baseSpeedMult * extra;
    lanes.push({ y, dir, minSpeed: (80 + i * 10) * speedMult, maxSpeed: (130 + i * 20) * speedMult, spawnMin, spawnMax, gap, nextSpawn: 0 });
  }
}

function worldHeightForLevel(lvl) {
  if (lvl <= 2) return height;
  if (lvl === 3) return Math.round(height * 2.0);
  if (lvl === 4) return Math.round(height * 3.0);
  // Level 5 is the boss level on the original single-screen road
  if (lvl === 5) return height;
  return Math.round(height * 3.0);
}

function resetCars() {
  cars.length = 0;
  setupLanes();
  const now = performance.now() / 1000;
  lanes.forEach(l => l.nextSpawn = now + Math.random() * (l.spawnMax - l.spawnMin) + l.spawnMin);
  // compute horizontal spawn bounds including camera margin
  const camMargin = camera.maxHorzOffset;
  const worldLeft = -camMargin;
  const worldRight = width + camMargin;
  for (const lane of lanes) {
    const initialCount = (level === 5) ? 1 : (1 + Math.floor(Math.random() * 3));
    for (let i = 0; i < initialCount; i++) {
      const w = 40 + Math.round(Math.random() * 80);
      const h = 28;
      const speed = lane.minSpeed + Math.random() * (lane.maxSpeed - lane.minSpeed);
      const dir = lane.dir;
      const x = Math.round(Math.random() * (worldRight - worldLeft + 200) + worldLeft - 100);
      let tooClose = false;
      for (const c of cars) if (c.lane === lane && Math.abs(c.x - x) < lane.gap) { tooClose = true; break; }
      if (tooClose) continue;
      // assign a color for textured rendering
      const color = randomCarColor();
      cars.push({ x, y: lane.y, w, h, speed, dir, lane, color });
    }
  }
}

function startBossLevel5() {
  bossActive = true;
  // position boss on the main road (middle lane)
  const midLane = Math.floor(lanes.length/2) || 0;
  const y = (lanes[midLane] && lanes[midLane].y) ? lanes[midLane].y - 6 : (height/2 - 40);
  boss = { x: width/2, y: y, w: 120, h: 44, dir: 1, speed: 120, hp: 11, maxHp: 11, shootInterval: 1.8, nextShot: 1.2 };
  bossProjectiles.length = 0;
  showLevelNotice('The car boss appears! Dodge its shots and hit it with your sword.', 3000);
}

function placeFrogAtStart() {
  // place frog at bottom of current world
  const worldH = worldHeightForLevel(level);
  frog.x = width / 2;
  frog.y = worldH - 60;
}

function spawnCarForLane(lane, ts) {
  const w = 40 + Math.round(Math.random() * 80);
  const h = 28;
  const speed = lane.minSpeed + Math.random() * (lane.maxSpeed - lane.minSpeed);
  const dir = lane.dir;
  // spawn slightly outside the extended world so cars enter naturally when camera moves
  const camMargin = camera.maxHorzOffset;
  const worldLeft = -camMargin;
  const worldRight = width + camMargin;
  const startX = dir === 1 ? worldLeft - w - 8 : worldRight + 8;
  const minGap = lane.gap;
  for (const c of cars) {
    if (c.lane === lane) {
      const dx = Math.abs(c.x - startX);
      if (dx < minGap) { lane.nextSpawn = ts + 0.3; return; }
    }
  }
  const color = randomCarColor();
  cars.push({ x: startX, y: lane.y, w, h, speed, dir, lane, color });
  lane.nextSpawn = ts + lane.spawnMin + Math.random() * (lane.spawnMax - lane.spawnMin);
}

function updateCars(dt, ts) {
  for (const lane of lanes) if (ts >= lane.nextSpawn) spawnCarForLane(lane, ts);
  for (let i = cars.length - 1; i >= 0; i--) {
    const c = cars[i];
    c.x += c.speed * c.dir * dt;
    if (c.dir === 1 && c.x > width + 300) cars.splice(i, 1);
    else if (c.dir === -1 && c.x < -400) cars.splice(i, 1);
  }

  for (const lane of lanes) {
    const laneCars = cars.filter(c => c.lane === lane);
    if (laneCars.length <= 1) continue;
    if (lane.dir === 1) {
      laneCars.sort((a,b) => b.x - a.x);
      for (let j = 1; j < laneCars.length; j++) {
        const front = laneCars[j-1]; const cur = laneCars[j];
        const desiredMaxX = front.x - (cur.w + lane.gap);
        if (cur.x > desiredMaxX) { cur.x = desiredMaxX; cur.speed = Math.min(cur.speed, front.speed); }
      }
    } else {
      laneCars.sort((a,b) => a.x - b.x);
      for (let j = 1; j < laneCars.length; j++) {
        const front = laneCars[j-1]; const cur = laneCars[j];
        const desiredMinX = front.x + front.w + lane.gap;
        if (cur.x < desiredMinX) { cur.x = desiredMinX; cur.speed = Math.min(cur.speed, front.speed); }
      }
    }
  }
}

// --- Sword (level 2 only) ---
let swordUnlocked = false;
let swordActiveUntil = 0;
let swordCooldownRemaining = 0;
const SWORD_COOLDOWN = 0.6; // seconds (reduced by 0.2s for faster reuse)
const SWORD_DURATION = 0.18; // swing active time

function trySwingSword() {
  if (!swordUnlocked) return;
  const now = performance.now() / 1000;
  if (swordCooldownRemaining > 0) return;
  swordActiveUntil = now + SWORD_DURATION;
  swordCooldownRemaining = SWORD_COOLDOWN;
  // immediate hit check (also handled in update loop)
  hitCarsWithSword();
  // audio feedback
  ensureAudio(); resumeAudioIfNeeded();
  playSwingSound();
}

function hitCarsWithSword() {
  // sword area: rectangle in front of frog (facing up)
  const sx = frog.x - frog.radius * 1.6;
  const sw = frog.radius * 3.2;
  const sy = frog.y - frog.radius * 2.6;
  const sh = frog.radius * 2.2;
    for (let i = cars.length - 1; i >= 0; i--) {
      // Check for collision with each car
    const c = cars[i];
    // rectangle overlap test between sword rect and car rect
    const rectX = c.x;
    const rectY = c.y - c.h/2;
    if (sx < rectX + c.w && sx + sw > rectX && sy < rectY + c.h && sy + sh > rectY) {
      cars.splice(i,1);
      // hit sound feedback
      ensureAudio(); resumeAudioIfNeeded();
      playHitSound();
    }
  }
  // also check boss hit (level 5)
  if (bossActive && boss) {
    const bx = boss.x - boss.w/2; const by = boss.y - boss.h/2; const bw = boss.w; const bh = boss.h;
    if (sx < bx + bw && sx + sw > bx && sy < by + bh && sy + sh > by) {
      const nowS = performance.now() / 1000;
      // respect invincibility frames
      if (boss.invulnerableUntil && nowS < boss.invulnerableUntil) {
        // still invulnerable, ignore
      } else {
  // hit the boss once and grant brief invincibility (shortened to 0.5s)
  boss.hp = Math.max(0, (boss.hp || 0) - 1);
  boss.invulnerableUntil = nowS + 0.5; // 0.5s i-frames
        ensureAudio(); resumeAudioIfNeeded(); playHitSound();
        showLevelNotice(`Boss hit! HP ${boss.hp}`, 900);
        if (boss.hp <= 0) {
          // boss defeated — show party scene then victory
          bossActive = false; bossProjectiles.length = 0;
          showPartyScene();
        }
      }
    }
  }
}

function drawCars() {
  // Draw each car with a textured body (gradient + stripes + windows + wheels)
  for (const c of cars) {
    ctx.save();
    ctx.translate(c.x, c.y);
    // body gradient
    const g = ctx.createLinearGradient(0, -c.h/2, c.w, c.h/2);
    const base = c.color || '#c23b3b';
    g.addColorStop(0, shadeColor(base, -18));
    g.addColorStop(0.5, base);
    g.addColorStop(1, shadeColor(base, 18));
    ctx.fillStyle = g;
    // rounded-ish body
    ctx.fillRect(0, -c.h/2, c.w, c.h);

    // subtle gloss stripe across the roof
    ctx.fillStyle = 'rgba(255,255,255,0.06)';
    ctx.fillRect(c.w * 0.08, -c.h/2 + 2, c.w * 0.84, c.h * 0.22);

    // racing stripe
    ctx.fillStyle = 'rgba(255,255,255,0.06)';
    for (let s = 0; s < 3; s++) {
      const off = (s - 1) * 3;
      ctx.fillRect(c.w * 0.42 + off, -c.h * 0.12, c.w * 0.18, c.h * 0.1);
    }

    // windows
    ctx.fillStyle = 'rgba(255,255,255,0.35)';
    const winW = c.w * 0.28; const winH = c.h * 0.32;
    ctx.fillRect(c.w*0.14, -winH/2, winW, winH);
    ctx.fillRect(c.w*0.58, -winH/2, winW, winH);

    // wheels
    const wheelR = Math.max(6, c.h * 0.28);
    ctx.fillStyle = '#111';
    ctx.beginPath(); ctx.arc(c.w * 0.18, c.h * 0.45, wheelR, 0, Math.PI*2); ctx.fill();
    ctx.beginPath(); ctx.arc(c.w * 0.78, c.h * 0.45, wheelR, 0, Math.PI*2); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.06)';
    ctx.beginPath(); ctx.arc(c.w * 0.18, c.h * 0.45, wheelR * 0.45, 0, Math.PI*2); ctx.fill();
    ctx.beginPath(); ctx.arc(c.w * 0.78, c.h * 0.45, wheelR * 0.45, 0, Math.PI*2); ctx.fill();

    ctx.restore();
  }
}

function drawSword() {
  const now = performance.now() / 1000;
  if (now < swordActiveUntil) {
    // textured sword: blade gradient + edge + handle
    ctx.save();
    const x = frog.x; const y = frog.y - frog.radius - 6;
    // blade path (triangle pointing up)
    ctx.beginPath();
    ctx.moveTo(x - frog.radius*0.9, y + 4);
    ctx.lineTo(x + frog.radius*0.9, y + 4);
    ctx.lineTo(x, y - frog.radius*2.0);
    ctx.closePath();
    // blade gradient
    const bg = ctx.createLinearGradient(x, y - frog.radius*2.0, x, y + 8);
    bg.addColorStop(0, 'rgba(220,240,255,0.98)');
    bg.addColorStop(0.5, 'rgba(200,220,235,0.95)');
    bg.addColorStop(1, 'rgba(160,180,200,0.95)');
    ctx.fillStyle = bg;
    ctx.fill();
    // blade edge (thin bright highlight)
    ctx.strokeStyle = 'rgba(255,255,255,0.85)';
    ctx.lineWidth = 1.2;
    ctx.beginPath(); ctx.moveTo(x, y - frog.radius*2.0 + 2); ctx.lineTo(x, y + 6); ctx.stroke();
    // small gleam along blade
    ctx.strokeStyle = 'rgba(255,255,255,0.28)'; ctx.lineWidth = 2.0;
    ctx.beginPath(); ctx.moveTo(x - frog.radius*0.15, y - frog.radius*1.2); ctx.lineTo(x + frog.radius*0.3, y - frog.radius*0.4); ctx.stroke();

    // handle / hilt
    const hx = x; const hy = y + 6; const hw = frog.radius * 0.9; const hh = 6;
    ctx.fillStyle = 'rgba(90,60,40,0.98)';
    ctx.fillRect(hx - hw*0.5, hy, hw, hh);
    // metal guard
    ctx.fillStyle = 'rgba(140,140,150,0.95)';
    ctx.fillRect(hx - hw*0.9, hy - 2, hw*1.8, 4);
    // subtle shadow under sword
    ctx.fillStyle = 'rgba(0,0,0,0.14)';
    ctx.beginPath(); ctx.ellipse(x, y + frog.radius*0.6, frog.radius*1.1, frog.radius*0.45, 0, 0, Math.PI*2); ctx.fill();

    ctx.restore();
  }
}

// small helper: pick a palette color for cars
function randomCarColor() {
  const cols = ['#c23b3b','#2c8fd8','#d08f2b','#6bca6b','#a84fb0','#f06f4f'];
  return cols[Math.floor(Math.random() * cols.length)];
}

// small helper: shade hex color by percent (-100..100)
function shadeColor(hex, percent) {
  try {
    const f = hex.slice(1);
    const t = percent < 0 ? 0 : 255;
    const p = Math.abs(percent) / 100;
    const R = parseInt(f.substring(0,2),16), G = parseInt(f.substring(2,4),16), B = parseInt(f.substring(4,6),16);
    const r = Math.round((t - R) * p) + R;
    const g = Math.round((t - G) * p) + G;
    const b = Math.round((t - B) * p) + B;
    return `#${(r<<16 | g<<8 | b).toString(16).padStart(6,'0')}`;
  } catch (e) { return hex; }
}

function circleRectCollide(cx, cy, r, rx, ry, rw, rh) {
  const rectX = rx;
  const rectY = ry - rh/2;
  const nearestX = Math.max(rectX, Math.min(cx, rectX + rw));
  const nearestY = Math.max(rectY, Math.min(cy, rectY + rh));
  const dx = cx - nearestX;
  const dy = cy - nearestY;
  return (dx*dx + dy*dy) < (r*r);
}

function checkCollisions() {
  for (const c of cars) {
    if (circleRectCollide(frog.x, frog.y, frog.radius, c.x, c.y, c.w, c.h)) { endGame('hit'); return; }
  }
  // If frog reached the top lane area (use lanesTopGlobal to detect goal across world-sized levels)
  if (frog.y < (lanesTopGlobal + 24)) {
    if (level < 4) startLevelTransition(level + 1);
    else if (level === 4) startLevelTransition(5);
    else if (level === 5) {
      // Boss level: reaching the top does nothing; defeat the boss to win
      // optional hint
      showLevelNotice('Defeat the boss to win!', 1400);
    }
  }
}

// show a 3-2-1 get-ready countdown, then start the requested level
function startLevelTransition(nextLevel) {
  // pause game while counting down
  running = false;
  const el = document.getElementById('levelNotice');
  if (!el) { startLevel(nextLevel); return; }
  let count = 3;
  el.style.display = 'block';
  el.textContent = `Get Ready — ${count}`;
  // optional tick sound using WebAudio
  const tick = () => { try { ensureAudio(); resumeAudioIfNeeded(); playNote(880, audioCtx.currentTime, 0.06, 'sine'); } catch(e) {} };
  tick();
  const iv = setInterval(() => {
    count -= 1;
    if (count > 0) {
      el.textContent = `Get Ready — ${count}`;
      tick();
    } else {
      clearInterval(iv);
      el.style.display = 'none';
      // start the level after a tiny delay to ensure UI updated
      setTimeout(() => { startLevel(nextLevel); }, 80);
    }
  }, 1000);
}

function setLevelDisplay() {
  const el = document.getElementById('levelDisplay');
  if (el) el.textContent = `Level: ${level}`;
}

function showLevelNotice(text, ms = 2500) {
  const el = document.getElementById('levelNotice');
  if (!el) return;
  el.textContent = text;
  el.style.display = 'block';
  setTimeout(() => { el.style.display = 'none'; }, ms);
}

function startLevel(n) {
  // clear any previous boss state unless we're explicitly entering level 5
  bossActive = false; boss = null; bossProjectiles.length = 0;
  level = n;
  // unlock sword for level >= 2
  swordUnlocked = (level >= 2);
  setLevelDisplay();
  // show appropriate notice
  const sh = document.getElementById('swordHint'); if (sh) sh.style.display = (swordUnlocked ? 'block' : 'none');
  if (level === 2) {
    showLevelNotice('LEVEL 2 — YOU FOUND A SWORD! Press Z to swing.', 3600);
    try { ensureAudio(); resumeAudioIfNeeded(); playSwordFanfare(); } catch(e){}
    // visual emphasis
    try { pulseCanvas(); } catch(e){}
  } else if (level === 3) {
    showLevelNotice('Level 3 — Taller map. Camera now follows you!', 3000);
  } else if (level === 4) {
    showLevelNotice('Level 4 — Even taller. Good luck!', 3000);
  } else if (level === 5) {
    showLevelNotice('Level 5 — Boss incoming! Use your sword to hit it.', 3000);
  }
  // place frog at bottom of this world's area and reset cars
  placeFrogAtStart();
  resetCars();
  // initialize camera to frog position for smooth start
  const worldH = worldHeightForLevel(level);
  // For tall levels, show the bottom of the world at start (frog near bottom of viewport)
  if (level >= 3) {
    camera.targetY = clamp(worldH - height, 0, Math.max(0, worldH - height));
  } else {
    camera.targetY = clamp(frog.y - (height/2), 0, Math.max(0, worldH - height));
  }
  // horizontal: keep the camera within the allowed margin so no void is visible
  const maxH = camera.maxHorzOffset;
  const desiredX = frog.x - (width/2);
  camera.targetX = clamp(desiredX, -maxH, maxH);
  camera.x = camera.targetX; camera.y = camera.targetY;
  // ensure running remains true
  if (!running) { running = true; last = 0; requestAnimationFrame(update); }
  // if this is the boss level, start the boss
  if (level === 5) {
    startBossLevel5();
  }
}

// --- Rendering (grass + concrete road + lanes + frog facing up) ---
function render() {
  // Camera support: for taller worlds (levels 3 & 4) the camera follows the frog smoothly
  const worldH = worldHeightForLevel(level);
  const cameraFollow = (level >= 3);
  // compute camera targets
  if (cameraFollow) {
    camera.targetY = clamp(frog.y - (height / 2), 0, Math.max(0, worldH - height));
    // horizontal follow within a limited offset so the world doesn't reveal off-canvas areas
    const maxH = Math.min(camera.maxHorzOffset, Math.max(0, Math.round(width * 0.28)));
    camera.targetX = clamp(frog.x - (width / 2), -maxH, maxH);
  } else {
    camera.targetX = 0; camera.targetY = 0;
  }
  // lerp camera towards target for smoothing
  camera.x += (camera.targetX - camera.x) * camera.lerp;
  camera.y += (camera.targetY - camera.y) * camera.lerp;

  // draw world translated by camera
  ctx.clearRect(0, 0, width, height);
  ctx.save();
  ctx.translate(-Math.round(camera.x), -Math.round(camera.y));
  // provide horizontal margins so camera can move a bit without revealing void
  const camMargin = camera.maxHorzOffset;
  const worldLeft = -camMargin;
  const worldRight = width + camMargin;
  const worldW = worldRight - worldLeft;
  // background (world)
  ctx.fillStyle = '#6fc36f'; ctx.fillRect(worldLeft, 0, worldW, worldH);
  if (lanes.length > 0) {
    const laneYs = lanes.map(l => l.y);
    const roadTop = Math.min(...laneYs) - 36;
    const roadBottom = Math.max(...laneYs) + 36;
    ctx.fillStyle = '#7d7d7d'; ctx.fillRect(worldLeft, roadTop, worldW, roadBottom - roadTop);
    ctx.strokeStyle = 'rgba(255,255,255,0.18)'; ctx.lineWidth = 2;
    for (const lane of lanes) { ctx.beginPath(); ctx.moveTo(worldLeft + 8, lane.y); ctx.lineTo(worldRight - 8, lane.y); ctx.stroke(); }
  }
  drawCars();
  // sword effect (if active) and frog
  drawSword();
  // frog shadow
  ctx.fillStyle = 'rgba(0,0,0,0.25)'; ctx.beginPath(); ctx.ellipse(frog.x, frog.y + frog.radius * 0.9, frog.radius * 1.1, frog.radius * 0.45, 0, 0, Math.PI*2); ctx.fill();
  ctx.fillStyle = frog.color; ctx.beginPath(); ctx.arc(frog.x, frog.y, frog.radius, 0, Math.PI*2); ctx.fill();
  const eyeOffsetX = frog.radius * 0.5; const eyeOffsetY = -frog.radius * 0.9; const eyeR = Math.max(3, frog.radius * 0.28);
  ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(frog.x - eyeOffsetX, frog.y + eyeOffsetY, eyeR, 0, Math.PI*2); ctx.arc(frog.x + eyeOffsetX, frog.y + eyeOffsetY, eyeR, 0, Math.PI*2); ctx.fill();
  ctx.fillStyle = '#000'; ctx.beginPath(); ctx.arc(frog.x - eyeOffsetX, frog.y + eyeOffsetY, Math.max(1.5, eyeR * 0.45), 0, Math.PI*2); ctx.arc(frog.x + eyeOffsetX, frog.y + eyeOffsetY, Math.max(1.5, eyeR * 0.45), 0, Math.PI*2); ctx.fill();
  // draw boss and its projectiles for level 5 (world-space)
  if (bossActive && boss) {
    // boss body
    ctx.fillStyle = '#7b3b3b'; ctx.fillRect(boss.x - boss.w/2, boss.y - boss.h/2, boss.w, boss.h);
    ctx.fillStyle = '#000'; ctx.fillRect(boss.x - boss.w/2 + 8, boss.y - boss.h/2 + 8, boss.w - 16, boss.h - 16);
    // boss HP bar (above boss)
    const barW = boss.w; const barH = 8; const barX = boss.x - barW/2; const barY = boss.y - boss.h/2 - 12;
    ctx.fillStyle = 'rgba(0,0,0,0.6)'; ctx.fillRect(barX-2, barY-2, barW+4, barH+4);
    // fill proportion
    const pct = Math.max(0, (boss.hp || 0) / (boss.maxHp || 1));
    // gradient from green -> yellow -> red
    const g = ctx.createLinearGradient(barX, barY, barX+barW, barY);
    g.addColorStop(0, '#39a856'); g.addColorStop(0.5, '#ffd36b'); g.addColorStop(1, '#ff6b6b');
    ctx.fillStyle = g; ctx.fillRect(barX, barY, Math.round(barW * pct), barH);
    ctx.strokeStyle = 'rgba(255,255,255,0.12)'; ctx.strokeRect(barX, barY, barW, barH);
    // projectiles (world-space) draw as oil cans when appropriate
    for (const p of bossProjectiles) {
      if (p.shape === 'oil') {
        // draw a simple oil can shape
        ctx.save();
        ctx.translate(p.x, p.y);
        // body
        ctx.fillStyle = p.color || '#2b2b2b'; ctx.fillRect(-8, -6, 16, 12);
        // cap/neck
        ctx.fillStyle = '#111'; ctx.fillRect(6, -4, 6, 6);
        // highlight
        ctx.fillStyle = 'rgba(255,255,255,0.06)'; ctx.fillRect(-6, -4, 8, 4);
        ctx.restore();
      } else {
        ctx.fillStyle = p.active ? '#d23b3b' : 'rgba(255,255,255,0.12)'; ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, Math.PI*2); ctx.fill();
      }
    }
  }
  ctx.restore();

  // HUD (screen-space)
  ctx.fillStyle = 'rgba(255,255,255,0.9)'; ctx.font = '12px system-ui, Arial'; ctx.fillText(`x: ${Math.round(frog.x)} y: ${Math.round(frog.y)}`, 10, height - 10);
}

// --- End/menu wiring ---
const endMenu = document.getElementById('endMenu');
const endTitle = document.getElementById('endTitle');
const endMsg = document.getElementById('endMsg');
const restartBtn = document.getElementById('restartBtn');
const menuBtn = document.getElementById('menuBtn');
const startBtn = document.getElementById('startBtn');
const menu = document.getElementById('menu');

// --- Battle UI elements ---
const battleOverlay = document.getElementById('battleOverlay');
const battleCanvas = document.getElementById('battleCanvas');
const battleCtx = battleCanvas ? battleCanvas.getContext('2d') : null;
// party overlay elements
const partyOverlay = document.getElementById('partyOverlay');
const partyCanvas = document.getElementById('partyCanvas');
const partyCtx = partyCanvas ? partyCanvas.getContext('2d') : null;
const battleChoicesEl = document.getElementById('battleChoices');
const battleFightBtn = document.getElementById('battleFight');
const battleActBtn = document.getElementById('battleAct');
const battleCheckBtn = document.getElementById('battleCheck');

// Battle assets (user may place realistic JPEGs at assets/frog.jpg and assets/car.jpg)
const battleAssets = { frogImg: null, carImg: null, frogLoaded: false, carLoaded: false };
function loadBattleAssets() {
  try {
    const f = new Image(); f.onload = () => { battleAssets.frogLoaded = true; battleAssets.frogImg = f; }; f.onerror = () => { battleAssets.frogLoaded = false; };
    f.src = 'assets/frog.jpg';
    const c = new Image(); c.onload = () => { battleAssets.carLoaded = true; battleAssets.carImg = c; }; c.onerror = () => { battleAssets.carLoaded = false; };
    c.src = 'assets/car.jpg';
  } catch (e) { /* ignore */ }
}
loadBattleAssets();

// Battle state
let battleActive = false;
let playerHP = 6, enemyHP = 12;
const PLAYER_MAX = 6; const ENEMY_MAX = 12;

// timing minigame state
let meter = { x: 0, w: battleCanvas ? battleCanvas.width : 640, lineX: 0, dir: 1, speed: 360, boxW: 60 };
let battlePhase = 'player'; // 'player' or 'enemy'
let attackIndex = 0;
let projectiles = [];
// include larger preset patterns
const attackPatterns = ['sweep','spray','sine','bigSweep','bigSpray','bigSine'];
// time (in seconds) when the current enemy attack should start and end
let attackStartTime = 0;
let attackEndTime = 0;
// short windup before attack starts (seconds)
const ATTACK_START_DELAY = 0.5;

// player avatar during enemy phase (the 'heart')
let heart = { x: 0, y: 0, r: 8 };
const battleKeys = { left:false, right:false, up:false, down:false };
let enemyDebuff = 1.0; // 1.0 normal, <1 reduces projectile speed (from Act)

function resetBattle() {
  playerHP = PLAYER_MAX; enemyHP = ENEMY_MAX;
  if (battleCanvas) {
  meter.w = battleCanvas.width - 40; meter.x = 20; meter.lineX = meter.x; meter.dir = 1; meter.speed = 360; meter.boxW = 60;
    // heart start position will be set to inside the battle box
    heart.x = battleCanvas.width / 2;
    heart.y = battleCanvas.height - 120;
    battlePhase = 'player';
    attackIndex = 0;
    projectiles.length = 0;
    enemyDebuff = 1.0; // multiplier for projectile speed (Act reduces this temporarily)
  }
}

// small helper to draw hearts / HP
function drawHP(ctx, x, y, hp, max, size=12) {
  for (let i=0;i<max;i++){
    ctx.fillStyle = i<hp ? '#ff6b6b' : 'rgba(255,255,255,0.12)';
    ctx.beginPath(); const cx = x + i*(size+6); ctx.moveTo(cx, y); ctx.arc(cx, y, size/2, 0, Math.PI*2); ctx.fill();
  }
}

// play attack sound
function battleAttackSound(hit) {
  if (!audioCtx) return;
  const now = audioCtx.currentTime;
  const o = audioCtx.createOscillator(); const g = audioCtx.createGain();
  o.type = hit ? 'sine' : 'square'; o.frequency.setValueAtTime(hit ? 600 : 220, now);
  g.gain.setValueAtTime(0.0001, now); g.gain.exponentialRampToValueAtTime(0.18, now+0.01); g.gain.exponentialRampToValueAtTime(0.0001, now+0.16);
  o.connect(g); g.connect(audioCtx.destination); o.start(now); o.stop(now+0.18);
}

// prepare attack patterns for enemy turn
function prepareAttackPattern(name) {
  projectiles.length = 0;
  const cw = battleCanvas ? battleCanvas.width : 640;
  const ch = battleCanvas ? battleCanvas.height : 360;
  const now = performance.now() / 1000;
  // ensure attacks last at least 6 seconds by default
  attackEndTime = now + 6;
  if (name === 'sweep' || name === 'bigSweep') {
    const y = 80 + Math.random() * (ch - 220);
    const count = (name === 'bigSweep') ? 5 : 2;
    for (let i = 0; i < count; i++) {
      projectiles.push({ x: -120 - i*140, y, vx: 420 * (name === 'bigSweep' ? 1.1 : 1) * (enemyDebuff || 1), vy: 0, r: (name === 'bigSweep' ? 28 : 20), color: '#f9d', shape: 'carpart', active: false });
    }
    if (name === 'bigSweep') attackEndTime = now + ATTACK_START_DELAY + 7.5;
  } else if (name === 'spray' || name === 'bigSpray') {
    const waves = (name === 'bigSpray') ? 6 : 3;
    const perWave = (name === 'bigSpray') ? 18 : 12;
    for (let w = 0; w < waves; w++) {
      for (let i = 0; i < perWave; i++) {
        const px = 40 + Math.random() * (cw - 80);
        projectiles.push({ x: px, y: -20 - i * (name === 'bigSpray' ? 10 : 18), vx: (Math.random() - 0.5) * 40 * (enemyDebuff || 1), vy: (160 + Math.random() * 120) * (name === 'bigSpray' ? 1.2 : 1) * (enemyDebuff || 1), r: (name === 'bigSpray' ? 10 : 8), color: '#9fd', shape: 'gas', active: false });
      }
    }
    if (name === 'bigSpray') attackEndTime = now + ATTACK_START_DELAY + 8.5;
  } else if (name === 'sine' || name === 'bigSine') {
    const baseY = 80 + Math.random() * (ch - 220);
    const count = (name === 'bigSine') ? 12 : 6;
    for (let i = 0; i < count; i++) {
      projectiles.push({ x: -60 - i * 80, y: baseY, baseY: baseY, vx: 220 * (name === 'bigSine' ? 1.1 : 1) * (enemyDebuff || 1), vy: 0, r: (name === 'bigSine' ? 12 : 10), color: '#aff', sine: true, amp: 36 + (name === 'bigSine' ? 20 : 0), freq: 2 + Math.random() * 2, phase: i, shape: 'carpart', active: false });
    }
    if (name === 'bigSine') attackEndTime = now + ATTACK_START_DELAY + 7.0;
  }
  // set attack start time (short windup)
  attackStartTime = now + ATTACK_START_DELAY;
}

function startBattle() {
  // Boss battles removed: directly end the game as a win if this is invoked
  battleActive = false;
  if (battleOverlay) battleOverlay.style.display = 'none';
  endGame('win');
}

function doCheck() {
  // informational Check: show enemy status and upcoming attack hint
  const next = attackPatterns[attackIndex % attackPatterns.length] || 'unknown';
  showLevelNotice(`Enemy HP: ${enemyHP}/${ENEMY_MAX} — Next: ${next}`, 2200);
  // small audio tick as feedback
  try { ensureAudio(); resumeAudioIfNeeded(); playNote(NOTE['C5'] || 523.25, audioCtx.currentTime, 0.08, 'sine'); } catch(e){}
  // do not consume the player's turn; keep choices visible
}

function beginPlayerTurn() {
  if (battleChoicesEl) battleChoicesEl.style.display = 'none';
  battlePhase = 'player';
  meter.lineX = meter.x; meter.dir = 1;
  // start update loop
  requestAnimationFrame(battleUpdate);
}

function doAct() {
  // simple Act: deal small damage and reduce next enemy speed
  enemyHP = Math.max(0, enemyHP - 1);
  enemyDebuff = 0.7; // next enemy attacks 30% weaker
  if (battleChoicesEl) battleChoicesEl.style.display = 'none';
  // small feedback
  showLevelNotice('You acted! The enemy is distracted.', 1200);
  // go straight to enemy phase
  battlePhase = 'enemy';
  projectiles.length = 0;
  prepareAttackPattern(attackPatterns[attackIndex % attackPatterns.length]);
  attackIndex += 1;
  requestAnimationFrame(battleUpdate);
}

function endBattle(victory) {
  battleActive = false;
  if (battleOverlay) battleOverlay.style.display = 'none';
  // if victory show win menu, else show game over
  if (victory) { if (endTitle) endTitle.textContent = 'Victory!'; if (endMsg) endMsg.textContent = 'You defeated the car boss.'; if (endMenu) endMenu.style.display = 'flex'; playVictoryMusic(); }
  else { endGame('hit'); }
}

function playVictoryMusic() {
  ensureAudio(); resumeAudioIfNeeded();
  if (!audioCtx) return;
  const now = audioCtx.currentTime + 0.02;
  const notes = ['C5','G4','E4','C4','E4','G4','C5'];
  let t = now;
  for (let i=0;i<notes.length;i++) { const f = NOTE[notes[i]] || 440; playNote(f, t, 0.28, 'sine'); t += 0.28; }
}

// ------------------ Party interaction helpers (interactive party room) ------------------
let _partyLoopId = null;
let _partyState = null; // holds current friends, player, panic state
let scaryInterval = null;

// Party room presets for debug quick-open
const PARTY_PRESETS = {
  default: {
    player: { xFactor: 0.5, yFactor: 0.8 },
    friends: [
      { xFactor: 0.18, yFactor: 0.55, color:'#3ad23a', dialog: ['Hey you!','Nice moves!','Thanks for saving us!'] },
      { xFactor: 0.38, yFactor: 0.62, color:'#d08f2b', dialog: ['Want a fly?','Check out my hat!','This music is great!'] },
      { xFactor: 0.62, yFactor: 0.55, color:'#2c8fd8', dialog: ['Dance time!','More music!','Let\'s boogie!'] },
      { xFactor: 0.82, yFactor: 0.62, color:'#a84fb0', dialog: ['So proud of you!','Party forever!','Best day ever!'] }
    ]
  },
  dance: {
    player: { xFactor: 0.5, yFactor: 0.85 },
    friends: [
      { xFactor: 0.25, yFactor: 0.5, color:'#ff6b6b', dialog: ['Let\'s dance!','Spin!'] },
      { xFactor: 0.45, yFactor: 0.45, color:'#ffd36b', dialog: ['Drop the bass!','Woo!'] },
      { xFactor: 0.65, yFactor: 0.5, color:'#6bca6b', dialog: ['Clap! Clap!','Nice moves!'] }
    ]
  },
  kitchen: {
    player: { xFactor: 0.5, yFactor: 0.78 },
    friends: [
      { xFactor: 0.2, yFactor: 0.6, color:'#f06f4f', dialog: ['Careful with the soup!','Here, try this fly.'] },
      { xFactor: 0.5, yFactor: 0.6, color:'#6bca6b', dialog: ['Yummy snacks!','Have some cake.'] },
      { xFactor: 0.8, yFactor: 0.6, color:'#2c8fd8', dialog: ['I made lemonade!','Cheers!'] }
    ]
  },
  garden: {
    player: { xFactor: 0.5, yFactor: 0.75 },
    friends: [
      { xFactor: 0.2, yFactor: 0.55, color:'#3ad23a', dialog: ['Smells fresh today','Watch the pond.'] },
      { xFactor: 0.5, yFactor: 0.5, color:'#2c8fd8', dialog: ['Bugs are plentiful!','Sit and relax.'] },
      { xFactor: 0.8, yFactor: 0.55, color:'#a84fb0', dialog: ['Look at the stars','Good night!'] }
    ]
  }
};

function partyInteract() {
  if (!partyActive || !partyCanvas || !partyCtx) return;
  if (!_partyState) return;
  if (_partyState.locked) return;
  const p = _partyState.player;
  // find nearest friend within 80px
  let nearest = null; let best = 1e9;
  for (const f of _partyState.friends) {
    const dx = f.x - p.x; const dy = f.y - p.y; const d2 = dx*dx + dy*dy;
    if (d2 < best && d2 < (80*80)) { best = d2; nearest = f; }
  }
  if (nearest) {
    // cycle dialog index
    nearest.dialogIndex = (nearest.dialogIndex || 0);
    const line = nearest.dialog[nearest.dialogIndex] || '';
    const dlg = document.getElementById('partyDialog'); if (dlg) dlg.textContent = line;
    nearest.dialogIndex = (nearest.dialogIndex + 1) % Math.max(1, nearest.dialog.length);
    // show a speech bubble above the friend for 2.4s
    const now = performance.now() / 1000;
    nearest.speechText = nearest.dialog[(nearest.dialogIndex + Math.max(0, nearest.dialog.length-1)) % nearest.dialog.length] || '';
    nearest.speechUntil = now + 2.4;
  }
}

function partySwing() {
  if (!partyActive || !partyCanvas || !partyCtx) return;
  if (!swordUnlocked) { showLevelNotice('You do not have a sword yet!', 1200); return; }
  if (!_partyState) return;
  if (_partyState.locked) return;
  const now = performance.now() / 1000;
  if (_partyState.panic) return; // already triggered
  // sword rect in party coords
  const p = _partyState.player;
  const sx = p.x - p.r * 1.6; const sw = p.r * 3.2; const sy = p.y - p.r * 2.6; const sh = p.r * 2.2;
  let hitAny = false;
  for (const f of _partyState.friends) {
    const fx = f.x - 36; const fy = f.y - 28; const fw = 72; const fh = 56;
    if (sx < fx + fw && sx + sw > fx && sy < fy + fh && sy + sh > fy) {
      hitAny = true; break;
    }
  }
  if (hitAny) {
    // all friends panic
    _partyState.panic = true; _partyState.panicAt = now;
    for (const f of _partyState.friends) { f.panic = true; f.panicStart = now; }
    try { ensureAudio(); resumeAudioIfNeeded(); playHitSound(); } catch(e){}
    // after 3 seconds show gray world + message and end
  setTimeout(()=>{
      // gray overlay and message (keep room visible)
      try {
        // draw translucent gray overlay over the party canvas
        partyCtx.fillStyle = 'rgba(40,40,40,0.85)'; partyCtx.fillRect(0,0,partyCanvas.width, partyCanvas.height);
        // red message
        partyCtx.fillStyle = '#ff2b2b'; partyCtx.font = '34px system-ui, Arial'; partyCtx.textAlign = 'center';
        partyCtx.fillText('what have you done', partyCanvas.width/2, partyCanvas.height/2);
        // also set the dialog text
        const dlg = document.getElementById('partyDialog'); if (dlg) dlg.textContent = 'what have you done';
      } catch(e){}
      // lock the party state so player cannot continue moving/talking
      if (_partyState) _partyState.locked = true;
      // disable UI buttons globally (party and debug controls)
      try {
        const ids = ['partyForgiveBtn','partyCelebrateBtn','debugRoomOpenBtn','downloadLogs','clearLogs','closeLogs','musicToggle','startBtn','restartBtn','menuBtn'];
        for (const id of ids) { const el = document.getElementById && document.getElementById(id); if (el) { try { el.disabled = true; el.style.opacity = 0.5; } catch(e){} } }
      } catch(e){}
      // stop pleasant music and start scary ambience
      try { stopMusic(); startScaryMusic(); } catch(e){}
    }, 3000);
  } else {
    // swing but hit nothing — small whoosh
    try { ensureAudio(); resumeAudioIfNeeded(); playSwingSound(); } catch(e){}
  }
}

// Party scene after boss defeat: animate frogs and dialog, then finish with victory menu
function showPartyScene() {
  // optional roomName for debug presets
  const roomName = arguments.length > 0 ? arguments[0] : 'default';
  if (!partyOverlay || !partyCanvas || !partyCtx) { endGame('win'); return; }
  // pause main game loop and enable party mode
  running = false; partyActive = true;
  partyOverlay.style.display = 'flex';
  // make the party canvas responsive to its CSS size
  let cw = partyCanvas.clientWidth; let ch = partyCanvas.clientHeight;
  function resizePartyCanvas() { try { partyCanvas.width = partyCanvas.clientWidth; partyCanvas.height = partyCanvas.clientHeight; cw = partyCanvas.width; ch = partyCanvas.height; } catch(e){} }
  resizePartyCanvas();
  window.addEventListener('resize', resizePartyCanvas);
  const ctxp = partyCtx;
  // party player (independent from world frog) and friends
  // create player/friends from preset if provided
  let preset = PARTY_PRESETS[roomName] || PARTY_PRESETS['default'];
  const player = { x: Math.round(cw * (preset.player.xFactor || 0.5)), y: Math.round(ch * (preset.player.yFactor || 0.8)), r: 18, speed: 180, color: frog.color };
  const friends = (preset.friends || []).map(f => ({ x: Math.round(cw * (f.xFactor || 0.2)), y: Math.round(ch * (f.yFactor || 0.6)), color: f.color || '#a84fb0', dialog: f.dialog || ['Hi!'], panic: false }));
  _partyState = { player, friends, panic:false, panicAt:0 };
  // play victory music lightly
  try { playVictoryMusic(); } catch(e){}

  // clicking outside the dialog/canvas closes the party (friendly exit)
  function onOverlayClick(ev) {
    if (ev.target === partyOverlay) {
      closeParty(true);
    }
  }
  partyOverlay.addEventListener('click', onOverlayClick);

  // wire party buttons (Forgive / Celebrate)
  const forgiveBtn = document.getElementById && document.getElementById('partyForgiveBtn');
  const celebrateBtn = document.getElementById && document.getElementById('partyCelebrateBtn');
  if (forgiveBtn) forgiveBtn.addEventListener('click', ()=>{ closeParty(true); });
  if (celebrateBtn) celebrateBtn.addEventListener('click', ()=>{ closeParty(true); });

  function closeParty(victory) {
    partyActive = false; _partyState = null; partyOverlay.removeEventListener('click', onOverlayClick);
    // remove resize listener
    try { window.removeEventListener('resize', resizePartyCanvas); } catch(e){}
    // stop scary music and re-enable any disabled UI
    try { stopScaryMusic(); } catch(e){}
    try {
      const ids = ['partyForgiveBtn','partyCelebrateBtn','debugRoomOpenBtn','downloadLogs','clearLogs','closeLogs','musicToggle','startBtn','restartBtn','menuBtn'];
      for (const id of ids) { const el = document.getElementById && document.getElementById(id); if (el) { try { el.disabled = false; el.style.opacity = ''; } catch(e){} } }
    } catch(e){}
    // start confetti and then show victory menu
    function startConfetti(duration = 1800) {
      const parts = [];
      for (let i=0;i<80;i++) parts.push({ x: Math.random()*cw, y: -10 - Math.random()*120, vx: (Math.random()-0.5)*160, vy: 80 + Math.random()*160, r: 4 + Math.random()*6, color: ['#ff4d4d','#ffd36b','#6bca6b','#2c8fd8','#a84fb0'][Math.floor(Math.random()*5)], rot: Math.random()*Math.PI*2 });
      let t0 = performance.now();
      function confettiStep(now) {
        const dt = Math.min((now - t0)/1000, 0.05); t0 = now;
        partyCtx.clearRect(0,0,cw,ch);
        // redraw room behind confetti lightly
        const bg = partyCtx.createLinearGradient(0,0,0,ch); bg.addColorStop(0,'#163'); bg.addColorStop(1,'#0f3'); partyCtx.fillStyle = bg; partyCtx.fillRect(0,0,cw,ch);
        // draw confetti
        for (const p of parts) {
          p.x += p.vx * dt; p.y += p.vy * dt; p.vy += 220 * dt;
          partyCtx.save(); partyCtx.translate(p.x,p.y); partyCtx.rotate(p.rot); partyCtx.fillStyle = p.color; partyCtx.fillRect(-p.r/2,-p.r/2,p.r,p.r*1.6); partyCtx.restore();
        }
        if (performance.now() - (t0) < duration) requestAnimationFrame(confettiStep);
      }
      requestAnimationFrame(confettiStep);
    }
    if (victory) {
      try { startConfetti(1800); } catch(e){}
      setTimeout(()=>{
        partyOverlay.style.display = 'none';
        if (endTitle) endTitle.textContent = 'Victory!'; if (endMsg) endMsg.textContent = 'You and your friends celebrate.'; if (endMenu) endMenu.style.display = 'flex';
      }, 1000);
    } else {
      partyOverlay.style.display = 'none';
    }
    // ensure main game remains stopped (you already beat the boss)
    running = false; if (_partyLoopId) { cancelAnimationFrame(_partyLoopId); _partyLoopId = null; }
  }

  // main party render loop
  let lastT = performance.now();
  function partyFrame(now) {
    const dt = Math.min((now - lastT)/1000, 0.05); lastT = now;
  // movement via global keys
  const p = _partyState.player;
    if (!_partyState.locked) {
      let mvx = 0, mvy = 0; if (keys.left) mvx -= 1; if (keys.right) mvx += 1; if (keys.up) mvy -= 1; if (keys.down) mvy += 1;
      if (mvx !== 0 || mvy !== 0) { const L = Math.hypot(mvx, mvy); mvx = (mvx/L) * p.speed; mvy = (mvy/L) * p.speed; }
      p.x += mvx * dt; p.y += mvy * dt;
    }
    // clamp to canvas
    p.x = Math.max(p.r + 8, Math.min(cw - p.r - 8, p.x));
    p.y = Math.max(p.r + 8, Math.min(ch - p.r - 8, p.y));

    // draw background room
    ctxp.clearRect(0,0,cw,ch);
    const bg = ctxp.createLinearGradient(0,0,0,ch); bg.addColorStop(0,'#163'); bg.addColorStop(1,'#0f3'); ctxp.fillStyle = bg; ctxp.fillRect(0,0,cw,ch);
    // draw some tables/plates for ambiance
    ctxp.fillStyle = '#3a2d1a'; ctxp.fillRect(40, ch-140, cw-80, 24);

    // draw friends
    for (const f of _partyState.friends) {
      const t = performance.now() / 1000;
      const jitter = (f.panic ? (Math.random() * 6 - 3) : Math.sin(t*2 + f.x*0.01) * 4);
      const bob = (f.panic ? Math.sin(t*12) * 4 : Math.sin(t*2 + f.x*0.01) * 6);
      // body
      ctxp.fillStyle = f.color; ctxp.beginPath(); ctxp.ellipse(f.x + jitter, f.y + bob, 36, 28, 0, 0, Math.PI*2); ctxp.fill();
      // eyes (panic: wide / white) 
      if (f.panic) {
        ctxp.fillStyle = '#fff'; ctxp.beginPath(); ctxp.ellipse(f.x-10 + jitter, f.y-8 + bob, 12, 10, 0,0,Math.PI*2); ctxp.fill();
        ctxp.beginPath(); ctxp.ellipse(f.x+10 + jitter, f.y-8 + bob, 12, 10, 0,0,Math.PI*2); ctxp.fill();
        ctxp.fillStyle = '#000'; ctxp.beginPath(); ctxp.arc(f.x-10 + jitter, f.y-8 + bob, 5,0,Math.PI*2); ctxp.arc(f.x+10 + jitter, f.y-8 + bob, 5,0,Math.PI*2); ctxp.fill();
      } else {
        ctxp.fillStyle = '#fff'; ctxp.beginPath(); ctxp.arc(f.x-10 + jitter, f.y-8 + bob, 8,0,Math.PI*2); ctxp.arc(f.x+10 + jitter, f.y-8 + bob, 8,0,Math.PI*2); ctxp.fill();
        ctxp.fillStyle = '#000'; ctxp.beginPath(); ctxp.arc(f.x-10 + jitter, f.y-8 + bob, 3,0,Math.PI*2); ctxp.arc(f.x+10 + jitter, f.y-8 + bob, 3,0,Math.PI*2); ctxp.fill();
      }
      // mouth (panic: open) 
      ctxp.strokeStyle = '#000'; ctxp.lineWidth = 2;
      ctxp.beginPath(); if (f.panic) ctxp.arc(f.x + jitter, f.y + 6 + bob, 14, 0, Math.PI); else ctxp.arc(f.x + jitter, f.y + 6 + bob, 10, 0, Math.PI); ctxp.stroke();
      // speech bubble
      const nowS = performance.now() / 1000;
      if (f.speechText && f.speechUntil && nowS < f.speechUntil) {
        const text = f.speechText;
        const tw = Math.min(300, Math.max(60, (String(text).length * 8)));
        const bx = f.x - tw/2; const by = f.y - 60;
        // bubble background
        ctxp.fillStyle = 'rgba(255,255,255,0.95)';
        roundRect(ctxp, bx-6, by-6, tw+12, 34, 8, true, false);
        ctxp.fillStyle = '#111'; ctxp.font = '12px system-ui'; ctxp.textAlign = 'center'; ctxp.fillText(text, f.x, by+18);
      }
    }

    // draw player
    ctxp.fillStyle = p.color; ctxp.beginPath(); ctxp.arc(p.x, p.y, p.r, 0, Math.PI*2); ctxp.fill();
    ctxp.fillStyle = '#fff'; ctxp.beginPath(); ctxp.arc(p.x - 6, p.y - 8, 6, 0, Math.PI*2); ctxp.arc(p.x + 6, p.y - 8, 6, 0, Math.PI*2); ctxp.fill();
    ctxp.fillStyle = '#000'; ctxp.beginPath(); ctxp.arc(p.x - 6, p.y - 8, 2.4, 0, Math.PI*2); ctxp.arc(p.x + 6, p.y - 8, 2.4, 0, Math.PI*2); ctxp.fill();

    // hints
    const dlg = document.getElementById('partyDialog'); if (dlg && !_partyState.panic) {
      // if near a friend, show talk hint
      let nearSomeone = false;
      for (const f of _partyState.friends) { const dx = f.x - p.x; const dy = f.y - p.y; if ((dx*dx+dy*dy) < (80*80)) { nearSomeone = true; break; } }
      dlg.textContent = nearSomeone ? 'Press X to talk' : 'Walk around and talk to friends. Do not swing your sword here.';
    }

    // continue loop unless panic finished and closed by partySwing
    if (partyActive) _partyLoopId = requestAnimationFrame(partyFrame);
  }
  _partyLoopId = requestAnimationFrame(partyFrame);
}

// Debug helper: open a room chosen in the debug panel
function openDebugRoom() {
  try {
    const sel = document.getElementById && document.getElementById('debugRoomSelect');
    const v = sel ? sel.value : 'level-1';
    if (!v) return;
    if (v.startsWith('level-')) {
      const n = parseInt(v.split('-')[1], 10) || 1;
      // close party if open
      try { if (partyOverlay) partyOverlay.style.display = 'none'; partyActive = false; _partyState = null; } catch(e){}
      // hide menus
      try { if (menu) menu.style.display = 'none'; if (endMenu) endMenu.style.display = 'none'; } catch(e){}
      // start selected level
      startLevel(n);
      return;
    }
    if (v === 'party') {
      showPartyScene('default');
      return;
    }
  } catch (e) { console.error('openDebugRoom failed', e); }
}

// wire debug button if present
const debugRoomOpenBtn = typeof document !== 'undefined' && document.getElementById && document.getElementById('debugRoomOpenBtn');
if (debugRoomOpenBtn) debugRoomOpenBtn.addEventListener('click', openDebugRoom);

// battle click handler (timing input)
if (battleCanvas) {
  battleCanvas.addEventListener('mousedown', (e)=>{ if (!battleActive) return; const rect = battleCanvas.getBoundingClientRect(); const mx = e.clientX - rect.left; handleBattleClick(mx); });
  battleCanvas.addEventListener('touchstart', (e)=>{ if (!battleActive) return; const rect = battleCanvas.getBoundingClientRect(); const t = e.touches[0]; const mx = t.clientX - rect.left; handleBattleClick(mx); e.preventDefault(); });
}

// battle key handlers (arrow keys for dodge during enemy phase)
function battleKeyDown(e) { if (!battleActive) return; if (e.code === 'ArrowLeft' || e.key === 'a') { battleKeys.left = true; e.preventDefault(); } if (e.code === 'ArrowRight' || e.key === 'd') { battleKeys.right = true; e.preventDefault(); } if (e.code === 'ArrowUp' || e.key === 'w') { battleKeys.up = true; e.preventDefault(); } if (e.code === 'ArrowDown' || e.key === 's') { battleKeys.down = true; e.preventDefault(); } }
function battleKeyUp(e) { if (!battleActive) return; if (e.code === 'ArrowLeft' || e.key === 'a') battleKeys.left = false; if (e.code === 'ArrowRight' || e.key === 'd') battleKeys.right = false; if (e.code === 'ArrowUp' || e.key === 'w') battleKeys.up = false; if (e.code === 'ArrowDown' || e.key === 's') battleKeys.down = false; }
window.addEventListener('keydown', battleKeyDown);
window.addEventListener('keyup', battleKeyUp);

function handleBattleClick(mx) {
  // determine if line is within box area
  const boxX = meter.x + (meter.w - meter.boxW)/2;
  const boxW = meter.boxW;
  const hit = (meter.lineX >= boxX && meter.lineX <= boxX + boxW);
  if (battlePhase !== 'player') return;
  if (hit) {
    // successful attack
    enemyHP = Math.max(0, enemyHP - 2);
    battleAttackSound(true);
  } else {
    // miss
    playerHP = Math.max(0, playerHP - 1);
    battleAttackSound(false);
  }
  // after player acts, switch to enemy phase
  battlePhase = 'enemy';
  // prepare projectiles for the current attack pattern
  projectiles.length = 0;
  prepareAttackPattern(attackPatterns[attackIndex % attackPatterns.length]);
  attackIndex += 1;
  // small knockback: reverse meter direction for effect
  meter.dir *= -1;
}

function battleUpdate(ts) {
  if (!battleActive) return;
  // animate meter
  const now = performance.now();
  const dt = 1/60; // stable dt for meter
  if (battlePhase === 'player') {
    meter.lineX += meter.dir * meter.speed * dt;
    if (meter.lineX < meter.x) { meter.lineX = meter.x; meter.dir = 1; }
    if (meter.lineX > meter.x + meter.w) { meter.lineX = meter.x + meter.w; meter.dir = -1; }
  } else if (battlePhase === 'enemy') {
    // Enemy phase: short windup, visual attack, then automatic damage applied at end; return to choices
    const nowS = performance.now() / 1000;
    if (nowS < attackStartTime) {
      // pre-attack windup (no movement)
    } else if (nowS >= attackStartTime && nowS <= attackEndTime) {
      // active attack window: move projectiles for visuals (no player dodge/collision)
      for (let i = projectiles.length - 1; i >= 0; i--) {
        const p = projectiles[i];
        if (!p.active) p.active = true;
        p.x += p.vx * dt; p.y += p.vy * dt;
        if (p.sine) {
          const t = performance.now() / 1000;
          p.y = (p.baseY || p.y) + Math.sin(t * p.freq + p.phase) * (p.amp || 30);
        }
        if (p.x < -200 || p.x > (battleCanvas.width + 200) || p.y < -200 || p.y > (battleCanvas.height + 200)) projectiles.splice(i, 1);
      }
    }
    // when attack ends, apply automatic damage and return to choice UI
    if (nowS > attackEndTime) {
      const idx = (attackIndex - 1 + attackPatterns.length) % attackPatterns.length;
      const name = attackPatterns[idx] || 'spray';
      let dmg = 1;
      if (name.includes('big')) dmg = 2;
      if (name === 'bigSpray') dmg = 3;
      playerHP = Math.max(0, playerHP - dmg);
      battleAttackSound(false);
      showLevelNotice(`You took ${dmg} damage!`, 1200);
      projectiles.length = 0;
      if (playerHP <= 0) { setTimeout(() => endBattle(false), 200); return; }
      if (battleChoicesEl) battleChoicesEl.style.display = 'flex';
      battlePhase = 'choices';
    }
  }

  // draw battle
  if (battleCtx) {
    const ctxb = battleCtx; const cw = battleCanvas.width; const ch = battleCanvas.height;
    ctxb.clearRect(0,0,cw,ch);
    // background
    ctxb.fillStyle = '#2b2b2b'; ctxb.fillRect(0,0,cw,ch);
    // draw white hollow battle box
    const boxX = 60; const boxY = 20; const boxW = cw - 120; const boxH = ch - 140;
    ctxb.save();
    ctxb.strokeStyle = 'rgba(255,255,255,0.95)'; ctxb.lineWidth = 3; ctxb.strokeRect(boxX, boxY, boxW, boxH);
    ctxb.restore();
    // draw enemy (right) inside banner area above box
    const enemyX = cw - 220, enemyY = 24;
    if (battleAssets.carLoaded) ctxb.drawImage(battleAssets.carImg, enemyX, enemyY, 200, 140);
    else { ctxb.fillStyle = '#c23b3b'; ctxb.fillRect(enemyX, enemyY, 200, 140); }
    // draw player (left)
    const playerX = 20, playerY = 24;
    if (battleAssets.frogLoaded) ctxb.drawImage(battleAssets.frogImg, playerX, playerY, 200, 140);
    else { ctxb.fillStyle = '#3ad23a'; ctxb.beginPath(); ctxb.arc(playerX+100,playerY+70,56,0,Math.PI*2); ctxb.fill(); }

    // HP bars
  // HP below portraits
  drawHP(ctxb, 40, playerY+160, playerHP, PLAYER_MAX, 12);
  drawHP(ctxb, cw-260, enemyY+160, enemyHP, ENEMY_MAX, 12);

      // meter box and moving line (only show during player's timing turn)
      if (battlePhase === 'player') {
        ctxb.strokeStyle = 'rgba(255,255,255,0.14)'; ctxb.strokeRect(meter.x-2, ch-80-2, meter.w+4, 44);
        const mBoxX = meter.x + (meter.w - meter.boxW)/2; const mBoxW = meter.boxW;
        ctxb.fillStyle = 'rgba(255,255,255,0.06)'; ctxb.fillRect(mBoxX, ch-80, mBoxW, 40);
        ctxb.fillStyle = 'rgba(255,220,100,0.95)'; ctxb.fillRect(meter.lineX-2, ch-80, 4, 40);
      }
  // phase-dependent hint
  ctxb.fillStyle = 'rgba(255,255,255,0.9)'; ctxb.font = '12px system-ui';
  if (battlePhase === 'player') ctxb.fillText('Player turn — Click when the line crosses the lighter box to attack', 20, ch-100);
  else if (battlePhase === 'enemy') ctxb.fillText('Enemy turn — Enemy is attacking...', 20, ch-100);
  else ctxb.fillText('Choose — Fight or Check', 20, ch-100);

    // draw projectiles (only visible inside the battle box area)
    for (const p of projectiles) {
      // skip drawing if outside box vertical range to emphasize falling through box
      if (p.x < boxX-60 || p.x > boxX+boxW+60) continue;
      // projectiles are allowed to pass through the box - draw them normally
      if (p.shape === 'gas') {
        ctxb.fillStyle = p.color || 'rgba(120,180,255,0.25)'; ctxb.beginPath(); ctxb.ellipse(p.x, p.y, p.r*1.8, p.r*1.2, 0, 0, Math.PI*2); ctxb.fill();
      } else if (p.shape === 'carpart') {
        ctxb.fillStyle = p.color || '#999'; ctxb.fillRect(p.x - p.r, p.y - p.r*0.6, p.r*2, p.r*1.2);
      } else {
        ctxb.fillStyle = p.color || '#ffd'; ctxb.beginPath(); ctxb.arc(p.x, p.y, p.r, 0, Math.PI*2); ctxb.fill();
      }
    }
    // draw pixel heart inside the box (pixel-art style)
    const pxSize = 4; const px = Math.round(heart.x - 3*pxSize); const py = Math.round(heart.y - 3*pxSize);
    const heartPattern = [
      ' 11 11 ',
      '1111111',
      '1111111',
      ' 11111 ',
      '  111  ',
      '   1   '
    ];
    for (let ry=0; ry<heartPattern.length; ry++) {
      for (let rx=0; rx<heartPattern[ry].length; rx++) {
        if (heartPattern[ry][rx] === '1') { ctxb.fillStyle = '#ff2d55'; ctxb.fillRect(px + rx*pxSize, py + ry*pxSize, pxSize, pxSize); }
      }
    }
  }

  requestAnimationFrame(battleUpdate);
}

// If a Give Up button exists (older versions), wire it safely. Use getElementById to avoid ReferenceError.
const battleGiveUp = document.getElementById && document.getElementById('battleGiveUp');
if (battleGiveUp) battleGiveUp.addEventListener('click', ()=>{ endBattle(false); });

function endGame(kind) {
  // record how the game ended so Restart knows what to do
  lastEndKind = kind;
  if (!running) return; running = false;
  if (kind === 'hit') {
    if (endTitle) endTitle.textContent = 'Game Over';
    if (endMsg) endMsg.textContent = 'You were hit by a car.';
  } else if (kind === 'win') {
    if (endTitle) endTitle.textContent = 'You Win!';
    if (endMsg) endMsg.textContent = 'You helped the frog cross safely.';
  }
  if (endMenu) endMenu.style.display = 'flex';
}

function restartGame() {
  // If player died, restart the current level; if player won, restart entire game
  if (lastEndKind === 'hit') {
    // restart same level
    if (endMenu) endMenu.style.display = 'none';
    frog.x = width / 2; frog.y = height - 60;
    keys.left = keys.right = keys.up = keys.down = false;
    if (partyOverlay) partyOverlay.style.display = 'none'; partyActive = false; _partyState = null;
    resetCars(); setLevelDisplay();
    // start the same level again (this will re-init boss if level === 5)
    startLevel(level);
    return;
  }
  // otherwise full restart (win or unspecified)
  level = 1;
  // clear boss state so HP is reset next time boss level is reached
  bossActive = false; boss = null; bossProjectiles.length = 0;
  frog.x = width / 2; frog.y = height - 60;
  keys.left = keys.right = keys.up = keys.down = false;
  if (partyOverlay) partyOverlay.style.display = 'none'; partyActive = false; _partyState = null;
  resetCars(); setLevelDisplay();
  if (endMenu) endMenu.style.display = 'none';
  // start at level 1 explicitly
  startLevel(1);
}

if (restartBtn) restartBtn.addEventListener('click', restartGame);
if (menuBtn) menuBtn.addEventListener('click', () => { if (endMenu) endMenu.style.display = 'none'; if (menu) menu.style.display = 'flex'; });
if (startBtn) startBtn.addEventListener('click', () => { ensureAudio(); resumeAudioIfNeeded(); if (musicOn) startMusic(); startGame(); if (menu) menu.style.display = 'none'; try { canvas.focus(); } catch (e) {} });

// (debug Start Battle removed in production build)

// Music toggle button in UI
const musicToggle = document.getElementById('musicToggle');
if (musicToggle) {
  musicToggle.textContent = `Music: ${musicOn ? 'On' : 'Off'}`;
  musicToggle.addEventListener('click', () => {
    musicOn = !musicOn;
    musicToggle.textContent = `Music: ${musicOn ? 'On' : 'Off'}`;
    if (musicOn) { ensureAudio(); resumeAudioIfNeeded(); startMusic(); } else { stopMusic(); }
  });
}

resetCars();
setLevelDisplay();
const shEl = document.getElementById('swordHint'); if (shEl) shEl.style.display = (swordUnlocked ? 'block' : 'none');
const swordCooldownFillEl = document.getElementById('swordCooldownFill');
const swordCooldownWrapEl = document.getElementById('swordCooldown');

function startGame() { if (running) return; running = true; last = 0; resumeAudioIfNeeded(); if (musicOn) startMusic(); requestAnimationFrame(update); }

canvas.setAttribute('tabindex', '0'); canvas.focus();

function update(ts) {
  if (!running) return; if (!last) last = ts; const dt = Math.min((ts - last) / 1000, 0.05); last = ts;
  let vx = 0, vy = 0; if (keys.left) vx -= 1; if (keys.right) vx += 1; if (keys.up) vy -= 1; if (keys.down) vy += 1;
  if (vx !== 0 || vy !== 0) { const len = Math.hypot(vx, vy); vx = (vx / len) * frog.speed; vy = (vy / len) * frog.speed; }
  frog.x += vx * dt; frog.y += vy * dt;
  frog.x = Math.max(frog.radius + 4, Math.min(width - frog.radius - 4, frog.x));
  frog.y = Math.max(frog.radius + 4, Math.min(height - frog.radius - 4, frog.y));
  updateCars(dt, performance.now() / 1000);
  // boss update (level 5)
  if (bossActive && boss) {
    // move boss side-to-side across the road
    boss.x += boss.dir * boss.speed * dt;
    // clamp boss within world horizontal bounds
    const camMargin = camera.maxHorzOffset;
    const worldLeft = -camMargin + boss.w/2;
    const worldRight = width + camMargin - boss.w/2;
    if (boss.x < worldLeft) { boss.x = worldLeft; boss.dir = 1; }
    if (boss.x > worldRight) { boss.x = worldRight; boss.dir = -1; }
    // shooting: lock onto frog position for 1s, then fire
    const nowS = performance.now() / 1000;
    if (!boss.nextShot || nowS >= boss.nextShot) {
      // create a locked projectile (oil can) that will acquire frog position for 1s
      const p = { x: boss.x, y: boss.y + boss.h/2 + 6, vx:0, vy:0, speed: 280, lockUntil: nowS + 1.0, targetX: frog.x, targetY: frog.y, active: false, r: 10, shape: 'oil', color: '#2b2b2b' };
      bossProjectiles.push(p);
      boss.nextShot = nowS + (boss.shootInterval || 1.8);
    }
    // update boss projectiles
    for (let i = bossProjectiles.length - 1; i >= 0; i--) {
      const p = bossProjectiles[i];
      if (!p.active) {
        if (performance.now() / 1000 >= p.lockUntil) {
          // compute velocity towards locked target
          const dx = p.targetX - p.x; const dy = p.targetY - p.y; const L = Math.hypot(dx, dy) || 1;
          p.vx = (dx / L) * p.speed; p.vy = (dy / L) * p.speed; p.active = true;
        }
      } else {
        p.x += p.vx * dt; p.y += p.vy * dt;
      }
      // remove if out of bounds
      if (p.x < -300 || p.x > width + 300 || p.y < -300 || p.y > height + 300) bossProjectiles.splice(i,1);
      // collision with frog
      const dx = p.x - frog.x; const dy = p.y - frog.y; if ((dx*dx + dy*dy) < ((p.r + frog.radius)*(p.r + frog.radius))) { bossProjectiles.splice(i,1); showLevelNotice('You were hit!', 1000); setTimeout(()=>endGame('hit'),200); return; }
    }
  }
  // sword timers
  if (swordCooldownRemaining > 0) swordCooldownRemaining = Math.max(0, swordCooldownRemaining - dt);
  const now = performance.now() / 1000;
  if (now < swordActiveUntil) {
    hitCarsWithSword();
  }
  // update cooldown UI
  if (swordCooldownFillEl) {
    if (swordUnlocked) {
      if (swordCooldownWrapEl) swordCooldownWrapEl.style.display = 'block';
      const pct = 1 - (swordCooldownRemaining / SWORD_COOLDOWN);
      swordCooldownFillEl.style.width = `${Math.round(pct * 100)}%`;
    } else {
      if (swordCooldownWrapEl) swordCooldownWrapEl.style.display = 'none';
    }
  }
  render(); checkCollisions(); requestAnimationFrame(update);
}

window.startGame = startGame;


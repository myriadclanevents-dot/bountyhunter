'use strict';
/**
 * Spinning-wheel GIF for the cappers raffle.
 * The winner is picked FIRST (fair, crypto random, in caps.js); this only draws a
 * wheel that spins and stops on that name. Pure: names + winner in, GIF bytes out.
 */
const { createCanvas } = require('@napi-rs/canvas');
const { GIFEncoder, quantize, applyPalette } = require('gifenc');

const SIZE = 400;          // px, square
const FPS = 20;
const SPIN_MS = 5200;      // how long the wheel turns
const HOLD_MS = 60000;     // last frame stays this long (the GIF plays once)
const COLORS = ['#17726c', '#e0703f', '#2f4d6b', '#d9952b', '#0c4344', '#b8503f', '#3a8f9c', '#7a4a6b', '#4f8a4b', '#8a5a2b', '#24608a', '#a33d5a'];
const FONT = 'Sora, "Segoe UI", "DejaVu Sans", sans-serif';

const HEADER = 74;         // px above the wheel for the title + subtitle (only when a title is given)
const ease = t => 1 - Math.pow(1 - t, 4); // fast start, long slow-down
const clipName = (s, max) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

/** Slice colour i, never the same as its neighbour (also across the 0/last seam). */
function colorFor(i, n) {
  let c = i % COLORS.length;
  if (i === n - 1 && n > 1 && c === 0) c = (c + 1) % COLORS.length;
  return COLORS[c];
}

/** The still wheel (slice 0 starts at angle 0, going clockwise). */
function drawWheel(names) {
  const n = names.length;
  const c = createCanvas(SIZE, SIZE);
  const g = c.getContext('2d');
  const r = SIZE / 2 - 14;
  const slice = (Math.PI * 2) / n;
  const font = Math.max(10, Math.min(22, Math.floor((r * slice) * 0.55)));
  g.translate(SIZE / 2, SIZE / 2);
  for (let i = 0; i < n; i++) {
    g.beginPath(); g.moveTo(0, 0); g.arc(0, 0, r, i * slice, (i + 1) * slice); g.closePath();
    g.fillStyle = n === 1 ? COLORS[0] : colorFor(i, n); g.fill();
    g.strokeStyle = '#0f2529'; g.lineWidth = 2; g.stroke();
    g.save();
    g.rotate((i + 0.5) * slice);
    const label = clipName(names[i], 16);
    let size = font; // shrink long names so they stay clear of the hub
    g.font = `bold ${size}px ${FONT}`;
    while (size > 8 && g.measureText(label).width > r - 52) { size--; g.font = `bold ${size}px ${FONT}`; }
    g.textAlign = 'right'; g.textBaseline = 'middle';
    g.lineJoin = 'round'; g.lineWidth = 3; g.strokeStyle = 'rgba(0,0,0,0.65)';
    g.strokeText(label, r - 12, 0);
    g.fillStyle = '#ffffff'; g.fillText(label, r - 12, 0);
    g.restore();
  }
  g.beginPath(); g.arc(0, 0, r, 0, Math.PI * 2); g.lineWidth = 6; g.strokeStyle = '#0f2529'; g.stroke();
  return c;
}

/** Where the wheel stops: the winner's slice under the pointer (pointer is at the top). */
function stopAngle(n, winnerIndex, rand = Math.random) {
  const slice = (Math.PI * 2) / n;
  const inSlice = (0.2 + 0.6 * rand()) * slice;           // not always dead centre
  const target = -Math.PI / 2 - (winnerIndex * slice + inSlice); // that point → top
  const turns = 5 + Math.floor(rand() * 3);               // 5–7 full turns
  return target - turns * Math.PI * 2 + Math.PI * 2 * 20; // keep it positive-ish; only the angle mod 2π matters
}

/** Which slice is under the pointer at rotation `angle` (for tests). */
function sliceAt(n, angle) {
  const slice = (Math.PI * 2) / n;
  const a = ((-Math.PI / 2 - angle) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2);
  return Math.floor(a / slice) % n;
}

/**
 * GIF bytes of the wheel spinning and stopping on `winner`.
 * `names` order is shuffled by the caller if wanted; the winner must be in it.
 */
function spinGif(names, winner, { rand = Math.random, title = '', subtitle = '' } = {}) {
  const n = names.length;
  const w = names.indexOf(winner);
  if (!n || w < 0) throw new Error('winner must be one of the names');
  const wheel = drawWheel(names);
  const end = stopAngle(n, w, rand);
  const frames = Math.round((SPIN_MS / 1000) * FPS);
  const top = title ? HEADER : 0;
  const W = SIZE, H = SIZE + top;
  const out = createCanvas(W, H);
  const g = out.getContext('2d');
  const gif = GIFEncoder();
  let palette = null;

  for (let f = 0; f <= frames; f++) {
    const last = f === frames;
    const angle = end * ease(f / frames);
    g.fillStyle = '#0f2529'; g.fillRect(0, 0, W, H);
    if (top) {
      g.textAlign = 'center'; g.textBaseline = 'middle';
      g.font = `bold 30px ${FONT}`; g.fillStyle = '#ffb84d'; g.fillText(clipName(title, 26), W / 2, 26);
      if (subtitle) { g.font = `17px ${FONT}`; g.fillStyle = '#a9c4c1'; g.fillText(clipName(subtitle, 44), W / 2, 56); }
    }
    g.save(); g.translate(0, top);
    g.save(); g.translate(SIZE / 2, SIZE / 2); g.rotate(angle); g.drawImage(wheel, -SIZE / 2, -SIZE / 2); g.restore();
    // hub
    g.beginPath(); g.arc(SIZE / 2, SIZE / 2, 26, 0, Math.PI * 2); g.fillStyle = '#ffffff'; g.fill();
    g.lineWidth = 4; g.strokeStyle = '#0f2529'; g.stroke();
    // pointer at the top
    g.beginPath(); g.moveTo(SIZE / 2 - 16, 2); g.lineTo(SIZE / 2 + 16, 2); g.lineTo(SIZE / 2, 38); g.closePath();
    g.fillStyle = '#ffb84d'; g.fill(); g.lineWidth = 3; g.strokeStyle = '#0f2529'; g.stroke();
    if (last) {
      const label = clipName(winner, 22);
      g.font = `bold 30px ${FONT}`; g.textAlign = 'center'; g.textBaseline = 'middle';
      const tw = g.measureText(label).width + 36;
      g.fillStyle = 'rgba(15,37,41,0.9)';
      g.fillRect(SIZE / 2 - tw / 2, SIZE / 2 - 30, tw, 60);
      g.fillStyle = '#ffb84d'; g.fillText(label, SIZE / 2, SIZE / 2);
    }
    g.restore();
    const { data } = g.getImageData(0, 0, W, H);
    const fresh = !palette || last; // wheel colours never change, so one palette is enough (+ one for the name banner)
    if (fresh) palette = quantize(data, 64);
    const index = applyPalette(data, palette);
    gif.writeFrame(index, W, H, { ...(fresh ? { palette } : {}), delay: last ? HOLD_MS : Math.round(1000 / FPS), repeat: -1 });
  }
  gif.finish();
  return { buffer: Buffer.from(gif.bytes()), spinMs: SPIN_MS };
}

module.exports = { spinGif, stopAngle, sliceAt, drawWheel, SPIN_MS };

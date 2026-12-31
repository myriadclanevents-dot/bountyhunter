'use strict';
/**
 * Picture cards for the citadel board (caps-status.js): the citadel skyline at dawn (this week)
 * or dusk (last week), the count as headline, and the names as pills (amber = on a streak).
 * Pure: data in, PNG bytes out. Pages stay landscape, because Discord shrinks tall pictures
 * until the names are unreadable; a long list continues on a second picture.
 */
const { createCanvas } = require('@napi-rs/canvas');
const res = require('./caps-resources');

const W = 1000, PAD = 40, GAP = 12, ROW = 60, PILL = 48, BAND = 250;
const PILL_MAX = (W - 2 * PAD - 2 * GAP) / 3; // so at least three names fit on a line
const FIRST_MAX = 24;  // names on the first picture (it also has the skyline)
const PAGE_MAX = 36;   // names on every next picture
const MAX_PAGES = 5;
const { SANS } = require('./fonts');
const C = { bg: '#0f2529', pill: '#1b3c42', text: '#f2f7f5', soft: '#a9c4c1', ink: '#10262a', amber: '#ffb84d' };
// Sky, sun, far towers, near towers. The finished week is the same place at dusk.
const DAWN = { sky: '#17726c', sun: '#ffb84d', far: '#115a57', near: '#0c4344' };
const DUSK = { sky: '#2f4d6b', sun: '#f08a6b', far: '#263f59', near: '#1c3047' };

/** Text that shrinks a little, then is cut with …, to stay within `max` px. Returns where the text ends. */
function fit(g, text, x, y, max, { size, weight = 600, color = C.text, min = Math.round(size * 0.75), family = SANS }) {
  const width = s => g.measureText(s).width;
  let px = size, s = String(text);
  g.font = `${weight} ${px}px ${family}`;
  while (px > min && width(s) > max) g.font = `${weight} ${--px}px ${family}`;
  if (width(s) > max) {
    const chars = [...s];
    while (chars.length > 1 && width(`${chars.join('')}…`) > max) chars.pop();
    s = `${chars.join('')}…`;
  }
  g.fillStyle = color; g.textAlign = 'left'; g.textBaseline = 'middle';
  g.fillText(s, x, y);
  return x + width(s);
}

function flame(g, x, y, h, color) {
  const k = h / 24;
  g.save(); g.translate(x, y - h / 2); g.scale(k, k);
  g.beginPath(); g.moveTo(10, 0);
  g.bezierCurveTo(11, 6, 18, 9, 18, 16); g.bezierCurveTo(18, 21, 14, 24, 9, 24);
  g.bezierCurveTo(4, 24, 0, 21, 0, 16); g.bezierCurveTo(0, 12, 3, 10, 4, 7);
  g.bezierCurveTo(5, 9, 6, 10, 7, 10); g.bezierCurveTo(9, 7, 8, 3, 10, 0); g.closePath();
  g.fillStyle = color; g.fill();
  g.restore();
}

function camera(g, x, y, color, hole) {
  g.fillStyle = color;
  g.beginPath(); g.roundRect(x, y - 7, 24, 17, 4); g.fill();
  g.beginPath(); g.roundRect(x + 7, y - 11, 10, 6, 2); g.fill();
  g.beginPath(); g.arc(x + 12, y + 1.5, 5, 0, Math.PI * 2); g.fillStyle = hole; g.fill();
}

function pen(g, x, y, color, hole) {
  g.save(); g.translate(x + 11, y); g.rotate(Math.PI / 4); g.fillStyle = color;
  g.beginPath(); g.roundRect(-4, -14, 8, 21, 2); g.fill();
  g.beginPath(); g.moveTo(-4, 8); g.lineTo(4, 8); g.lineTo(0, 15); g.closePath(); g.fill();
  g.fillStyle = hole; g.fillRect(-4, -9, 8, 2);
  g.restore();
}

/** A tower with battlements, standing on `base`. */
function tower(g, x, base, w, h, teeth = 3) {
  const top = base - h, t = w / (teeth * 2 - 1);
  g.fillRect(x, top, w, h);
  for (let i = 0; i < teeth; i++) g.fillRect(x + i * 2 * t, top - t, t, t + 1);
}

function skyline(g, h, p) {
  g.fillStyle = p.sky; g.fillRect(0, 0, W, h);
  g.fillStyle = p.sun; g.beginPath(); g.arc(790, h - 92, 74, 0, Math.PI * 2); g.fill();
  g.fillStyle = p.far;
  tower(g, 600, h, 60, 78); tower(g, 700, h, 52, 118); tower(g, 846, h, 58, 134); tower(g, 930, h, 90, 92, 4);
  g.fillRect(560, h - 46, W - 560, 46); g.fillRect(740, h - 88, 110, 60);
  g.fillStyle = p.near;
  tower(g, 655, h, 62, 62); tower(g, 752, h, 78, 104); tower(g, 892, h, 56, 74);
  g.fillRect(520, h - 26, W - 520, 26);
  g.beginPath(); g.moveTo(440, h); g.lineTo(520, h - 26); g.lineTo(520, h); g.closePath(); g.fill();
  g.fillStyle = p.sun; // gate and windows
  g.beginPath(); g.arc(791, h - 22, 11, Math.PI, 0); g.lineTo(802, h); g.lineTo(780, h); g.closePath(); g.fill();
  for (const [x, y] of [[786, 74], [682, 38], [916, 50]]) g.fillRect(x, h - y, 9, 15);
}

/** Lays the pills out in lines, left to right: [{ n, x, line, w, tw }]. */
function flow(g, names) {
  let x = PAD, line = 0;
  return names.map(n => {
    const hot = n.streak >= 2;
    g.font = `700 24px ${SANS}`;
    const tw = hot ? g.measureText(String(n.streak)).width : 0;
    const extra = 40 + (hot ? tw + 38 : 0) + (n.shot || n.added ? 36 : 0);
    g.font = `600 25px ${SANS}`;
    const w = Math.min(PILL_MAX, Math.ceil(g.measureText(n.name).width) + extra + 1);
    if (x > PAD && x + w > W - PAD) { x = PAD; line++; }
    const at = { n, x, line, w, tw, extra };
    x += w + GAP;
    return at;
  });
}

/** names: [{ name, shot, added, streak }] */
function pills(g, placed, y) {
  for (const { n, x, line, w, tw, extra } of placed) {
    const hot = n.streak >= 2, mid = y + line * ROW + PILL / 2;
    const fill = hot ? C.amber : C.pill, ink = hot ? C.ink : C.text;
    g.beginPath(); g.roundRect(x, mid - PILL / 2, w, PILL, PILL / 2); g.fillStyle = fill; g.fill();
    fit(g, n.name, x + 20, mid, w - extra, { size: 25, color: ink });
    let right = x + w - 20;
    if (hot) {
      fit(g, String(n.streak), right - tw, mid, tw + 2, { size: 24, weight: 700, color: ink });
      flame(g, right - tw - 24, mid, 23, ink);
      right -= tw + 36;
    }
    if (n.added) pen(g, right - 24, mid, hot ? ink : C.soft, fill);
    else if (n.shot) camera(g, right - 24, mid, hot ? ink : C.soft, fill);
  }
}

/** Splits the names over the pictures: { pages, more } (more = how many did not fit at all). */
function paginate(names) {
  const pages = [names.slice(0, FIRST_MAX)];
  let at = FIRST_MAX;
  while (at < names.length && pages.length < MAX_PAGES) { pages.push(names.slice(at, at + PAGE_MAX)); at += PAGE_MAX; }
  return { pages, more: Math.max(0, names.length - at) };
}

/** card: { title, sub, note (small, under sub), foot (small, below the last names), facts: [text], names, done } → [PNG buffer, …]. done = finished week (dusk). */
function listCards({ title, sub, note = '', foot = '', facts, names, done }) {
  const { pages } = paginate(names);
  const ruler = createCanvas(1, 1).getContext('2d');
  return pages.map((page, i) => {
    const placed = flow(ruler, page);
    const lines = placed.length ? placed[placed.length - 1].line + 1 : 1;
    const factsTop = BAND + 40, top = i ? PAD : factsTop + facts.length * 36 + 4;
    const end = top + lines * ROW - (ROW - PILL), last = foot && i === pages.length - 1;
    const c = createCanvas(W, end + PAD + (last ? 28 : 0)), g = c.getContext('2d');
    g.fillStyle = C.bg; g.fillRect(0, 0, W, c.height);
    if (!i) {
      skyline(g, BAND, done ? DUSK : DAWN);
      const star = title.endsWith('*'); // drawn small and raised, like a footnote mark
      const titleEnd = fit(g, star ? title.slice(0, -1) : title, PAD, 92, 540, { size: 68, weight: 700, min: 40 });
      if (star) fit(g, '*', titleEnd + 4, 80, 40, { size: 34, weight: 400, color: '#d5e8e4' });
      fit(g, sub, PAD, 152, 470, { size: 27, weight: 400 });
      if (note) fit(g, note, PAD, 206, 400, { size: 20, weight: 400, color: '#d5e8e4' });
      facts.forEach((f, k) => fit(g, f, PAD, factsTop + k * 36, W - 2 * PAD, { size: 25, weight: 400, color: C.soft }));
    }
    if (placed.length) pills(g, placed, top);
    else fit(g, 'Nobody yet. Be the first!', PAD, top + PILL / 2, W - 2 * PAD, { size: 27 });
    if (last) fit(g, foot, PAD, end + 36, W - 2 * PAD, { size: 20, weight: 400, color: C.soft });
    return c.toBuffer('image/png');
  });
}

/** One resource: a round icon with its name. Closed = grey and faded. */
function resource(g, { id, name }, open, x, y, w) {
  const R = 38, cx = x + R, icon = res.icons.get(id);
  g.save();
  if (!open) g.globalAlpha = 0.4;
  g.beginPath(); g.arc(cx, y, R, 0, Math.PI * 2); g.fillStyle = open && icon ? icon.back : '#26282a'; g.fill();
  if (icon) {
    g.save(); g.clip(); g.imageSmoothingEnabled = false; // pixel art: whole steps, no blur
    const pic = open ? icon.color : icon.grey;
    g.drawImage(pic, Math.round(cx - pic.width * 1.5), Math.round(y - pic.height * 1.5), pic.width * 3, pic.height * 3);
    g.restore();
  }
  g.restore();
  g.beginPath(); g.arc(cx, y, R, 0, Math.PI * 2); g.lineWidth = 3; g.strokeStyle = open ? C.amber : '#33484c'; g.stroke();
  const words = name.split(' '), left = x + 2 * R + 12, style = { size: 22, weight: open ? 600 : 400, color: open ? C.text : '#6f8a8c' };
  words.forEach((word, i) => fit(g, word, left, y + (i - (words.length - 1) / 2) * 27, w - 2 * R - 14, style));
}

/** The needs card: a title over the skyline and the ten resources (the text itself stays normal Discord text). */
function bannerCard({ title, sub, open = [] }) {
  const c = createCanvas(W, 440), g = c.getContext('2d');
  g.fillStyle = C.bg; g.fillRect(0, 0, W, 440);
  skyline(g, 210, DAWN);
  fit(g, title, PAD, 88, 540, { size: 52, weight: 700, min: 34 });
  fit(g, sub, PAD, 140, 470, { size: 26, weight: 400 });
  const w = (W - 2 * PAD) / 5;
  res.RESOURCES.forEach((r, i) => resource(g, r, res.isOpen(r.id, open), PAD + (i % 5) * w, 278 + Math.floor(i / 5) * 98, w));
  return c.toBuffer('image/png');
}

module.exports = { listCards, bannerCard, paginate, FIRST_MAX, PAGE_MAX, MAX_PAGES };

'use strict';
/**
 * The Sora font for the pictures (citadel cards, raffle wheel). Debian's Sora files carry wrong weight
 * numbers (32-190 instead of 100-800), so asking for "400" gave ExtraBold. Here each file is registered
 * under our own name with its real weight. Not installed (e.g. on a PC): the next font in SANS is used.
 */
const fs = require('fs');
const { GlobalFonts } = require('@napi-rs/canvas');

const DIR = '/usr/share/fonts/opentype/sora';
const FILES = { 400: 'Sora-Regular.otf', 600: 'Sora-SemiBold.otf', 700: 'Sora-Bold.otf' };
for (const [weight, file] of Object.entries(FILES)) {
  const path = `${DIR}/${file}`;
  if (!fs.existsSync(path)) continue;
  try { GlobalFonts.registerFromPath(path, 'Myriad Sans', { weight: String(weight) }); }
  catch (err) { console.warn(`⚠️ Font ${file} could not be loaded: ${err.message}`); }
}

module.exports = { SANS: '"Myriad Sans", "Segoe UI", "DejaVu Sans", sans-serif' };

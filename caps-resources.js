'use strict';
/**
 * The ten clan citadel resources and their icons (assets/resources, from the RuneScape Wiki, © Jagex).
 * open = [] means: any resource is welcome, so all of them are shown as open.
 */
const path = require('path');
const { createCanvas, loadImage } = require('@napi-rs/canvas');

const RESOURCES = [
  ['timber', 'Timber'], ['stone', 'Stone'], ['ore', 'Ore'], ['bars', 'Metal bars'], ['charcoal', 'Charcoal'],
  ['preciousore', 'Precious ore'], ['preciousbars', 'Precious bars'], ['cloth', 'Cloth'], ['rations', 'Rations'], ['minions', 'Minions']
].map(([id, name]) => ({ id, name }));

/** Known ids only, in a fixed order; all of them = [] (any). */
function cleanOpen(ids) {
  const list = RESOURCES.map(r => r.id).filter(id => Array.isArray(ids) && ids.includes(id));
  return list.length === RESOURCES.length ? [] : list;
}
const isOpen = (id, open) => !open.length || open.includes(id);
const openNames = open => RESOURCES.filter(r => isOpen(r.id, open)).map(r => r.name);

const icons = new Map(); // id -> { color, grey, back }
/** Loads the icons once. A missing icon only means an empty circle. */
const ready = Promise.all(RESOURCES.map(async ({ id }) => {
  try {
    const img = await loadImage(path.join(__dirname, 'assets', 'resources', `${id}.png`));
    const make = () => { const c = createCanvas(img.width, img.height); c.getContext('2d').drawImage(img, 0, 0); return c; };
    const color = make(), grey = make(), g = grey.getContext('2d');
    const data = g.getImageData(0, 0, img.width, img.height), d = data.data;
    const back = `rgb(${d[0]},${d[1]},${d[2]})`;
    for (let i = 0; i < d.length; i += 4) d[i] = d[i + 1] = d[i + 2] = Math.round(0.3 * d[i] + 0.59 * d[i + 1] + 0.11 * d[i + 2]);
    g.putImageData(data, 0, 0);
    icons.set(id, { color, grey, back });
  } catch (err) { console.warn(`⚠️ Citadel board: icon ${id} could not be loaded: ${err.message}`); }
}));

module.exports = { RESOURCES, cleanOpen, isOpen, openNames, icons, ready };

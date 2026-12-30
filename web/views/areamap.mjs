// The area map (#/map): the maps of the player's own game, drawn from its ROM – what is open, which items still lie there
// (that one does, never which), where an encounter is still open, clouds over everything the player can't get to yet, and
// the wild Pokémon they have met in the area. It opens on the map the player stands on and follows them until they look
// at another one. Data: web/lib/areamap.mjs, the maps themselves: shared/areamap.mjs.
import { html, useState, useEffect, useLayoutEffect, useRef, useMemo } from '/vendor/htm-preact.mjs';
import { useApp, Sprite } from '../lib/ui.mjs';
import { Icon } from '../lib/icons.mjs';
import { t } from '../lib/i18n.mjs';
import { speciesName } from '../lib/data.mjs';
import { isTogether, players as getPlayers } from '../lib/run.mjs';
import { mapKeyOf, useMapState, useMapIndex, useReach, useMates, doorTo, structuresOf, shownSpot, followView, pictureUrl, metAt, encounterAt } from '../lib/areamap.mjs';
import { FOG, CHUNK, TILE, LEVEL, REGION_CELL, areaMapGame } from '/shared/areamap.mjs';
import { TILT } from '/shared/nsbmd.mjs';

const PREF = 'sl-areamap-view';
const prefs = () => {
  try {
    return { clouds: true, hidden: true, mates: true, filter: 'all', ...JSON.parse(localStorage.getItem(PREF) || '{}') };
  } catch {
    return { clouds: true, hidden: true, mates: true, filter: 'all' };
  }
};
function keepPrefs(next) {
  try {
    localStorage.setItem(PREF, JSON.stringify(next));
  } catch {
    // storage blocked: for this visit only
  }
}
const REGION = 'region';
const MIN_ZOOM = 0.08;
const MAX_ZOOM = 5;
const wanted = (filter, level) => filter === 'all' || (filter === 'now') === (level === LEVEL.open);

/** What a level means, in words. */
const levelText = (l) => (l === LEVEL.open ? t('map.now', 'reachable now') : l === LEVEL.blocked ? t('map.needMove', 'needs a move you don’t have yet') : t('map.later', 'not reachable yet'));

// ---- clouds ------------------------------------------------------------------------------------------------------------

let cloudImage = null;
const clouds = () => (cloudImage ||= new Promise((res) => {
  const i = new Image();
  i.onload = () => res(i);
  i.onerror = () => {
    cloudImage = null;
    res(null); // (plain white-blue instead: a missing picture must not uncover the map)
  };
  i.src = '/assets/map/clouds.jpg';
}));

/** The clouds over a map: `fog` a character per cell ('1' = cloud), `cell` its edge and `top` the strip above, in pixels. */
function Clouds({ fog, cols, cell, top, w, h }) {
  const ref = useRef(null);
  useLayoutEffect(() => {
    const c = ref.current;
    if (!c) return undefined;
    let off = false;
    const k = Math.min(1, 2400 / Math.max(w, h)); // (big maps: half the pixels are plenty for clouds)
    c.width = Math.ceil(w * k);
    c.height = Math.ceil(h * k);
    const paint = (img) => {
      if (off) return;
      const g = c.getContext('2d');
      g.globalCompositeOperation = 'source-over';
      g.clearRect(0, 0, c.width, c.height);
      const r = cell * k;
      // a puff per cell, no two alike; its middle covers the whole cell, its rim fades
      const puff = (x, y, seed) => {
        const size = r * (0.95 + ((seed * 7919) % 97) / 97 * 0.35);
        const grad = g.createRadialGradient(x, y, r * 0.72, x, y, size);
        grad.addColorStop(0, 'rgba(255,255,255,1)');
        grad.addColorStop(1, 'rgba(255,255,255,0)');
        g.fillStyle = grad;
        g.fillRect(x - size, y - size, size * 2, size * 2);
      };
      for (let i = 0; i < fog.length; i++) {
        if (fog[i] !== '1') continue;
        const [q, row] = [i % cols, Math.floor(i / cols)];
        puff((q + 0.5) * r, top * k + (row + 0.5) * r, i + 3);
        if (!row && top) for (let y = top * k - r / 2; y > -r; y -= r) puff((q + 0.5) * r, y, i + 5);
      }
      g.globalCompositeOperation = 'source-in';
      if (img) {
        const p = g.createPattern(img, 'repeat');
        p.setTransform?.(new DOMMatrix().scale(k * (cell / 64) * 0.75));
        g.fillStyle = p;
      } else g.fillStyle = '#e8eef8';
      g.fillRect(0, 0, c.width, c.height);
    };
    paint(null);
    clouds().then((img) => img && paint(img));
    return () => {
      off = true;
    };
  }, [fog, cols, cell, top, w, h]);
  return html`<canvas ref=${ref} class="amap-clouds" style=${`width:${w}px;height:${h}px`} aria-hidden="true"></canvas>`;
}

// ---- names of what is indoors --------------------------------------------------------------------------------------------

const KIND_NAMES = {
  center: () => t('map.kindCenter', 'Pokémon Center'), gate: () => t('map.kindGate', 'Gate'), gym: () => t('map.kindGym', 'Gym'),
  hotel: () => t('map.kindHotel', 'Hotel room'), preschool: () => t('map.kindPreschool', 'Preschool'), school: () => t('map.kindSchool', 'School'),
  cafe: () => t('map.kindCafe', 'Café'), restaurant: () => t('map.kindRestaurant', 'Restaurant'), bar: () => t('map.kindBar', 'Bar'),
  lab: () => t('map.kindLab', 'Laboratory'), museum: () => t('map.kindMuseum', 'Museum'), theater: () => t('map.kindTheater', 'Theater'),
  mall: () => t('map.kindMall', 'Shopping mall'), market: () => t('map.kindMarket', 'Market'), airport: () => t('map.kindAirport', 'Airport'),
  stadium: () => t('map.kindStadium', 'Stadium'), field: () => t('map.kindField', 'Sports field'), stands: () => t('map.kindStands', 'Stands'),
  daycare: () => t('map.kindDaycare', 'Day care'), shop: () => t('map.kindShop', 'Shop'), warehouse: () => t('map.kindWarehouse', 'Warehouse'),
  studio: () => t('map.kindStudio', 'Studio'), dojo: () => t('map.kindDojo', 'Dojo'), club: () => t('map.kindClub', 'Fan club'),
  building: () => t('map.kindBuilding', 'Building'), house: () => t('map.kindHouse', 'House'), room: () => t('map.kindRoom', 'Room'), area: () => t('map.kindArea', 'Area'), past: () => t('map.kindPast', 'Look back'),
};
const structures = new WeakMap(); // (the index's maps never change: worked out once per place)
/** What a map indoors is: "Pokémon Center", "House 2", "Gym, room 3" – '' outdoors. */
function structureName(maps, id) {
  const m = maps.find((x) => x.id === id);
  if (!m || m.outside) return '';
  if (!structures.has(maps)) structures.set(maps, new Map());
  const known = structures.get(maps);
  if (!known.has(m.name)) known.set(m.name, structuresOf(maps, m.name));
  const { kind, n, room } = known.get(m.name).get(id);
  const what = `${(KIND_NAMES[kind] || KIND_NAMES.area)()}${n ? ` ${n}` : ''}`;
  return room ? t('map.kindRoomN', '{what}, room {n}', { what, n: room }) : what;
}
/** A place's name with what one is in there. */
const withStructure = (place, what) => (what ? `${place} – ${what}` : place);

const SLOP = 4; // pixels a pointer may tremble before a click becomes a drag

// ---- the stage: a picture to drag and zoom ---------------------------------------------------------------------------------

/**
 * w, h: the picture's size (`top`: its rows above the map); focus: [x, y] to start at (null: the middle); id: another one
 * starts the view over; look: { at, n } – a new n goes to that spot; `at`: the player's spot, in the middle while `follow` – zooming keeps to it, dragging lets go. Pins are children placed in picture pixels; --z undoes the zoom for them.
 * `close`: how close it starts at a focus (1: a picture pixel per page pixel); `onDone`: after every use of it by mouse (the
 * small map next to the game gives the keyboard back to the game).
 */
function Stage({ id, w, h, top = 0, look = null, focus, at, follow, onMoved, label, close = 1, onDone, children }) {
  const box = useRef(null);
  const inner = useRef(null);
  const view = useRef({ x: 0, y: 0, k: 1 });
  const drag = useRef(null);
  const lead = useRef(null); // the spot followed right now (null: looked around by hand)
  lead.current = follow && at ? at : null;
  const letGo = () => {
    lead.current = null;
    onMoved?.();
  };
  const apply = ({ glide = false } = {}) => {
    const b = box.current;
    const v = view.current;
    if (!b || !inner.current) return;
    // the picture never leaves the frame altogether
    const [bw, bh] = [b.clientWidth, b.clientHeight];
    const keep = (p, size, room) => (size <= room ? (room - size) / 2 : Math.min(room * 0.4, Math.max(room * 0.6 - size, p)));
    [v.x, v.y] = lead.current ? followView({ at: lead.current, w, h, top, k: v.k, bw, bh }) : [keep(v.x, w * v.k, bw), keep(v.y, h * v.k, bh)];
    inner.current.classList.toggle('glide', glide);
    inner.current.style.transform = `translate(${v.x}px, ${v.y}px) scale(${v.k})`;
    inner.current.style.setProperty('--z', String(1 / v.k));
    inner.current.classList.toggle('near', v.k >= 1);
  };
  const fit = () => {
    const b = box.current;
    return b ? Math.min(b.clientWidth / w, b.clientHeight / h) : 1;
  };
  const centre = (p) => {
    const b = box.current;
    if (!b) return;
    const v = view.current;
    v.x = b.clientWidth / 2 - p[0] * v.k;
    v.y = b.clientHeight / 2 - p[1] * v.k;
    apply();
  };
  const zoom = (by, px, py) => {
    const b = box.current;
    const v = view.current;
    if (!b) return;
    const k = Math.max(Math.min(MIN_ZOOM, fit()), Math.min(MAX_ZOOM, v.k * by));
    const [cx, cy] = [px ?? b.clientWidth / 2, py ?? b.clientHeight / 2];
    v.x = cx - ((cx - v.x) * k) / v.k;
    v.y = cy - ((cy - v.y) * k) / v.k;
    v.k = k;
    apply();
  };
  useLayoutEffect(() => {
    const whole = fit();
    // a small map fills the frame, a big one starts close enough to read it
    view.current.k = focus ? Math.min(3, Math.max(whole, close)) : Math.min(3, whole);
    centre(focus || [w / 2, h / 2]);
  }, [id, w, h]);
  const shown = useRef(id);
  useLayoutEffect(() => {
    // (with the dot's own steps, which take as long: it stays in the middle; another map is there at once)
    if (lead.current && !drag.current) apply({ glide: shown.current === id });
    shown.current = id;
  }, [at?.[0], at?.[1], follow, id]);
  useLayoutEffect(() => {
    if (!look?.at) return;
    letGo();
    centre(look.at);
  }, [look?.n]);
  useEffect(() => {
    const b = box.current;
    const wheel = (e) => {
      e.preventDefault();
      const r = b.getBoundingClientRect();
      const ui = r.width / b.offsetWidth || 1; // (the interface scale of the settings)
      zoom(Math.exp(-e.deltaY * (e.deltaMode ? 0.05 : 0.0015)), (e.clientX - r.left) / ui, (e.clientY - r.top) / ui);
    };
    b.addEventListener('wheel', wheel, { passive: false });
    const seen = new ResizeObserver(() => apply());
    seen.observe(b);
    return () => {
      b.removeEventListener('wheel', wheel);
      seen.disconnect();
    };
  }, [w, h]);
  const down = (e) => {
    if (e.button) return;
    drag.current = { x: e.clientX, y: e.clientY, on: false };
  };
  const move = (e) => {
    const d = drag.current;
    if (!d || (!d.on && Math.hypot(e.clientX - d.x, e.clientY - d.y) < SLOP)) return;
    // (only now: a pointer held from the start would take the click away from the house under it)
    if (!d.on) e.currentTarget.setPointerCapture(e.pointerId);
    letGo();
    view.current.x += e.clientX - d.x;
    view.current.y += e.clientY - d.y;
    drag.current = { x: e.clientX, y: e.clientY, on: true };
    apply();
  };
  const up = () => {
    if (!drag.current) return;
    drag.current = null;
    onDone?.();
  };
  const key = (e) => {
    const step = { ArrowLeft: [60, 0], ArrowRight: [-60, 0], ArrowUp: [0, 60], ArrowDown: [0, -60] }[e.key];
    if (e.target !== e.currentTarget || (!step && !['+', '=', '-', '0'].includes(e.key)) || e.ctrlKey || e.metaKey || e.altKey) return;
    e.preventDefault();
    if (step || e.key === '0') letGo();
    if (step) {
      view.current.x += step[0];
      view.current.y += step[1];
      apply();
    } else if (e.key === '0') {
      view.current.k = Math.min(3, fit());
      centre([w / 2, h / 2]);
    } else zoom(e.key === '-' ? 0.8 : 1.25);
  };
  const act = (fn) => () => {
    fn();
    onDone?.();
  };
  return html`<div class="amap-frame">
    <div class="amap-stage" ref=${box} tabindex="0" role="group" aria-label=${label} onPointerDown=${down} onPointerMove=${move} onPointerUp=${up} onPointerCancel=${up} onPointerLeave=${(e) => !e.buttons && up()} onKeyDown=${key}>
      <div class="amap-inner" ref=${inner} style=${`width:${w}px;height:${h}px`}>${children}</div>
    </div>
    <div class="amap-zoom">
      <button type="button" class="btn icon square" onClick=${act(() => zoom(1.4))} title=${t('map.zoomIn', 'Zoom in')} aria-label=${t('map.zoomIn', 'Zoom in')}>+</button>
      <button type="button" class="btn icon square" onClick=${act(() => zoom(1 / 1.4))} title=${t('map.zoomOut', 'Zoom out')} aria-label=${t('map.zoomOut', 'Zoom out')}>−</button>
      <button type="button" class="btn icon square" onClick=${act(() => { letGo(); view.current.k = Math.min(3, fit()); centre([w / 2, h / 2]); })} title=${t('map.zoomFit', 'Whole map')} aria-label=${t('map.zoomFit', 'Whole map')}><${Icon} name="move" size=${14} /></button>
    </div>
  </div>`;
}

const spot = (x, y) => `left:${x}px;top:${y}px`;

/** The rendered picture; a word while it is drawn. */
function Picture({ src, w, h }) {
  // (kept with its address: a picture from the browser's cache is there before an effect could start the word over)
  const [done, setDone] = useState(null);
  const st = done?.src === src ? done.st : '';
  return html`<img key=${src} class="amap-pic" src=${src} width=${w} height=${h} alt="" draggable=${false} onLoad=${() => setDone({ src, st: 'ok' })} onError=${() => setDone({ src, st: 'bad' })} />
    ${st !== 'ok' && html`<span class="amap-wait" style=${spot(w / 2, h / 2)} role="status">${st === 'bad' ? t('map.pictureFailed', 'This map couldn’t be drawn') : t('map.drawing', 'Drawing the map …')}</span>`}`;
}

/** The partners as the map shows them: with their names, and at the place a repeated map stands for. */
function shownMates(mates, { doc, manifest, maps, view }) {
  if (!view.mates || !doc || !manifest || !mates.length) return [];
  const names = getPlayers(doc, manifest);
  return mates.filter((p) => names[p.slot] && maps.some((m) => m.id === p.zone)).map((p) => ({ ...shownSpot(p, maps), name: names[p.slot].name || p.slot.toUpperCase() }));
}

/** A partner's dot in their colour of the run, the name on it. */
const Mate = ({ p, at, inside }) => html`<span class=${`amap-mate ${inside ? 'inside' : ''}`} style=${`${spot(...at)};--mate:var(--${p.slot})`} title=${p.name} role="img" aria-label=${t('map.mateHere', '{name} is here', { name: p.name })}><b aria-hidden="true">${p.name}</b></span>`;
/** Where a partner is, in words: a click shows them there. */
const MateButton = ({ p, place, onClick }) => html`<button type="button" class="amap-find" onClick=${onClick} title=${t('map.showMate', 'Show {name} on the map', { name: p.name })}><${MateDot} p=${p} />${t('map.mateAt', '{name}: {place}', { name: p.name, place })}</button>`;
/** The same as a small dot in lists and on buttons. */
const MateDot = ({ p }) => html`<i class="amap-dot" style=${`background:var(--${p.slot})`} title=${t('map.mateHere', '{name} is here', { name: p.name })}></i>`;

/**
 * One map with its pins. `maps`: all of them, for its doors – a house (or a cave, a gate, the way out again) opens its own
 * map with `onPick(zone, from)` –; `from`: the map one came from, its door is what the view starts at; `look`: { slot, n } – a new n shows that partner.
 */
function MapStage({ m, maps, names, src, top, state, mates = [], reachAll, onPick, from = null, look = null, reach, open, view, follow, onMoved, label, close, onDone }) {
  const w = m.w * CHUNK * TILE;
  const h = m.h * CHUNK * TILE + top;
  const px = (x, z, y = 0) => [(x - m.x) * TILE + TILE / 2, (z - m.z) * TILE + TILE / 2 - y * TILT + top];
  const here = state?.zone === m.id && state.x !== null && state.x !== undefined ? px(...(state.at || [state.x, state.z]), state.y) : null;
  const shownId = (id) => maps.find((x) => x.id === id)?.part?.id ?? id;
  const seen = new Set();
  const doors = (m.doors || []).map((d) => ({ ...d, to: shownId(d.to), at: px(d.x, d.z, d.y) })).filter((d) => {
    const key = `${d.to} ${d.box || [d.x, d.z]}`;
    if (d.to === m.id || seen.has(key) || !maps.some((x) => x.id === d.to) || (view.clouds && reachAll?.[d.to]?.level !== LEVEL.open)) return false;
    return seen.add(key);
  });
  // who is in one of the houses stands at its door, side by side when there are more
  const crowd = new Map();
  const atDoor = (zone) => {
    const d = zone === m.id ? null : doorTo(maps, m, zone);
    if (!d) return null;
    const n = crowd.get(d) || 0;
    crowd.set(d, n + 1);
    const [x, y] = px(d.x, d.z, d.y);
    return [x + n * TILE * 1.5, y];
  };
  const mine = here ? null : Number.isInteger(state?.zone) ? atDoor(state.zone) : null;
  const others = mates.map((p) => (p.zone === m.id ? { p, at: px(p.x, p.z, p.y) } : { p, at: atDoor(p.zone), inside: true })).filter((o) => o.at);
  const sought = look && others.find((o) => o.p.slot === look.slot)?.at;
  const way = from === null ? null : doors.find((d) => d.to === from)?.at;
  const back = way && (m.outside ? way : [way[0], way[1] - 5 * TILE]); // (a room lies north of its door)
  const items = (reach?.items || []).filter((i) => wanted(view.filter, i.level) && (view.hidden || !i.hidden));
  const spots = open ? (reach?.spots || []).filter((s) => wanted(view.filter, reach.wild[s.kind])) : [];
  // (a house has walls instead of clouds: around it there is nothing)
  const covered = view.clouds && (m.outside || m.kind === 'area') && (reach ? reach.fog.includes('1') : true);
  const cols = (m.w * CHUNK) / FOG;
  return html`<${Stage} id=${m.id} w=${w} h=${h} top=${top} look=${sought ? { at: sought, n: look.n } : null} focus=${here || back || others[0]?.at || mine || null} at=${here} follow=${follow} onMoved=${onMoved} label=${label} close=${close} onDone=${onDone}>
    <${Picture} src=${pictureUrl(src, m.id)} w=${w} h=${h} />
    ${covered && html`<${Clouds} fog=${reach?.fog || '1'.repeat((cols * m.h * CHUNK) / FOG)} cols=${cols} cell=${FOG * TILE} top=${top} w=${w} h=${h} />`}
    ${doors.map((d) => {
      const place = maps.find((x) => x.id === d.to);
      const text = place.outside ? t('map.goOut', 'Out: {place}', { place: names[place.name] }) : t('map.goIn', 'Look inside: {place}', { place: place.name === m.name ? structureName(maps, d.to) : withStructure(names[place.name], structureName(maps, d.to)) });
      const go = () => {
        onPick(d.to, m.id);
        onDone?.();
      };
      return html`<button key=${`d${d.to} ${d.x} ${d.z}`} type="button" class=${`amap-door ${d.box ? 'house' : ''}`} style=${d.box ? `${spot(d.box[0], d.box[1])};width:${d.box[2]}px;height:${d.box[3]}px` : spot(...d.at)} onClick=${go} title=${text} aria-label=${text}>${!d.box && html`<${Icon} name="external" size=${13} />`}</button>`;
    })}
    ${spots.map((s) => {
      const l = reach.wild[s.kind];
      const text = `${s.kind === 'surf' ? t('map.openSurf', 'Encounter still open – on the water') : t('map.openGrass', 'Encounter still open')} · ${levelText(l)}`;
      return html`<span key=${s.kind} class=${`amap-pin wild ${l === LEVEL.open ? 'now' : ''}`} style=${spot(...px(s.x, s.z))} title=${text} role="img" aria-label=${text}><${Icon} name=${s.kind === 'surf' ? 'waves' : 'grass'} size=${18} /></span>`;
    })}
    ${items.map((i) => {
      const text = `${i.hidden ? t('map.hiddenItem', 'A hidden item') : t('map.item', 'An item')} · ${levelText(i.level)}`;
      return html`<span key=${`i${i.n}`} class=${`amap-pin item ${i.level === LEVEL.open ? 'now' : ''} ${i.hidden ? 'unseen' : ''}`} style=${spot(...px(i.x, i.z, i.y))} title=${text} role="img" aria-label=${text}><${Icon} name="ball" size=${16} /></span>`;
    })}
    ${others.map(({ p, at, inside }) => html`<${Mate} key=${`${p.slot} ${m.id}`} p=${p} at=${at} inside=${inside} />`)}
    ${mine && html`<span class="amap-me inside" style=${spot(...mine)} title=${t('map.youInside', 'You are in here')} role="img" aria-label=${t('map.youInside', 'You are in here')}></span>`}
    ${here && html`<span key=${`me${m.id}`} class="amap-me" style=${spot(...here)} title=${t('map.you', 'You are here')} role="img" aria-label=${t('map.you', 'You are here')}></span>`}
  <//>`;
}

/** The whole region: a badge per place, a click opens it. */
function RegionStage({ region, src, places, state, mates, view, onPick }) {
  const w = region.w * REGION_CELL;
  const h = region.h * REGION_CELL;
  const byZone = new Map(places.flatMap((p) => p.maps.map((m) => [m.id, p])));
  const cells = region.cells;
  const fog = useMemo(() => {
    const f = new Array(region.w * region.h).fill('0');
    for (const c of cells) if (byZone.has(c.zone) && byZone.get(c.zone).level !== LEVEL.open) f[c.z * region.w + c.x] = '1';
    // (country without a name of its own – woods, the sea – goes with its neighbours)
    const named = (x, z) => cells.find((c) => c.x === x && c.z === z && byZone.has(c.zone));
    for (const c of cells) if (!byZone.has(c.zone)) {
      const near = [[1, 0], [-1, 0], [0, 1], [0, -1]].map(([a, b]) => named(c.x + a, c.z + b)).filter(Boolean);
      if (!near.some((n) => byZone.get(n.zone).level === LEVEL.open)) f[c.z * region.w + c.x] = '1';
    }
    return f.join('');
  }, [places]);
  const mid = (p) => {
    const own = cells.filter((c) => byZone.get(c.zone) === p);
    if (!own.length) return null;
    const x = own.reduce((a, c) => a + c.x, 0) / own.length;
    const z = own.reduce((a, c) => a + c.z, 0) / own.length;
    return [(x + 0.5) * REGION_CELL, (z + 0.5) * REGION_CELL];
  };
  // someone's spot: the exact one on the region's own ground, else (a house, a cave) the middle of their place
  const spotOf = (who) => {
    if (cells.some((c) => c.zone === who?.zone) && who.x !== null) return [(who.x / CHUNK) * REGION_CELL, (who.z / CHUNK) * REGION_CELL];
    const p = places.find((q) => q.maps.some((m) => m.id === who?.zone));
    return p ? mid(p) : null;
  };
  const exact = spotOf(state);
  const others = mates.map((p) => ({ p, at: spotOf(p) })).filter((o) => o.at);
  const click = (e) => {
    if (e.target.closest('button')) return;
    const r = e.currentTarget.getBoundingClientRect();
    const x = Math.floor(((e.clientX - r.left) / r.width) * region.w);
    const z = Math.floor(((e.clientY - r.top) / r.height) * region.h);
    const c = cells.find((q) => q.x === x && q.z === z);
    if (c && byZone.has(c.zone)) onPick(c.zone);
  };
  return html`<${Stage} id=${REGION} w=${w} h=${h} focus=${null} at=${null} label=${t('map.region', 'Whole region')}>
    <div class="amap-ground" style=${`width:${w}px;height:${h}px`} onDblClick=${click}>
      <${Picture} src=${pictureUrl(src, REGION)} w=${w} h=${h} />
      ${view.clouds && html`<${Clouds} fog=${fog} cols=${region.w} cell=${REGION_CELL} top=${0} w=${w} h=${h} />`}
    </div>
    ${places.map((p) => {
      const at = p.shown && mid(p);
      if (!at) return null;
      const text = [p.label, p.items ? t('map.itemsN', '{n} item|{n} items', { n: p.items, count: p.items }) : '', p.wild ? t('map.openGrass', 'Encounter still open') : '', p.level === LEVEL.open ? '' : levelText(p.level)].filter(Boolean).join(' · ');
      return html`<button key=${p.name} type="button" class=${`amap-place ${p.level === LEVEL.open ? 'now' : ''}`} style=${spot(...at)} onClick=${() => onPick(p.main.id)} title=${text} aria-label=${text}>
        ${p.items > 0 && html`<span><${Icon} name="ball" size=${11} />${p.items}</span>`}${p.wild && html`<${Icon} name="grass" size=${12} />`}${!p.items && !p.wild && html`<i></i>`}</button>`;
    })}
    ${others.map(({ p, at }) => html`<${Mate} key=${p.slot} p=${p} at=${at} />`)}
    ${exact && html`<span class="amap-me" style=${spot(...exact)} title=${t('map.you', 'You are here')} role="img" aria-label=${t('map.you', 'You are here')}></span>`}
  <//>`;
}

const UNKNOWN = 8; // "?" tiles at most – a randomized game can have dozens in one place, the last one says how many

/** The wild Pokémon of a place: what the player has met with its name, the rest as "?". */
function WildList({ place, total, doc, manifest, me, state, isRun }) {
  const args = { doc, manifest, me, place: place.name, name: place.title, state };
  const met = metAt(args);
  const enc = isRun && doc ? encounterAt(args) : null;
  const left = Math.max(0, (total || 0) - met.length);
  const levels = (m) => (!m.from ? '' : m.from === m.to ? t('map.level', 'Lv. {n}', { n: m.from }) : t('map.levels', 'Lv. {a}–{b}', { a: m.from, b: m.to }));
  return html`<section class="panel stack amap-wild">
    <div class="panel-head"><h2>${t('map.wildTitle', 'Wild Pokémon here')}</h2>
      ${total > 0 && html`<p>${t('map.wildCount', '{n} of {total} met', { n: Math.min(met.length, total), total })}</p>`}
      ${isRun && total > 0 && html`<span class=${`chip ${enc?.outcome === 'caught' ? 'ok' : enc ? 'bad' : ''}`}>${!enc ? t('map.encOpen', 'Encounter still open') : enc.outcome === 'caught'
        ? t('map.encCaught', 'Your encounter: {name}', { name: speciesName(enc.species) || '?' }) : t('map.encMissed', 'Encounter missed')}</span>`}</div>
    ${!total && !met.length ? html`<p class="small muted">${t('map.wildNone', 'No wild Pokémon live here.')}</p>` : html`<ul class="amap-mons">
      ${met.map((m) => html`<li key=${m.species}><${Sprite} id=${m.species} gen=${5} size=${56} alt="" /><b>${speciesName(m.species)}</b><span class="tiny muted">${levels(m)}</span></li>`)}
      ${Array.from({ length: Math.min(left, UNKNOWN) }, (_, i) => html`<li key=${`q${i}`} class="unknown"><span class="amap-q" aria-hidden="true">?</span><b class="faint">${i === UNKNOWN - 1 && left > UNKNOWN ? t('map.wildMore', '+{n} more', { n: left - UNKNOWN + 1 }) : '???'}</b></li>`)}
    </ul>
    ${left > 0 && html`<p class="tiny faint">${t('map.wildHint', 'A Pokémon shows up here once you have met it in this area.')}</p>`}`}
  </section>`;
}

// ---- the small map next to the game --------------------------------------------------------------------------------------

/** Is the small map open? Remembered with the map's other settings. */
export const miniMapOn = () => prefs().mini === true;
export const setMiniMap = (on) => keepPrefs({ ...prefs(), mini: !!on });

/**
 * The map the player is on, small, under the place sign (views/play.mjs): it follows them and has the big map's pins,
 * clouds and filter. `target`: the running game; `onDone`: gives the keyboard back to the game.
 */
export function MiniMap({ target, onDone }) {
  const { doc, manifest, me } = useApp();
  const raw = useMapState(mapKeyOf(target, me));
  const index = useMapIndex(target.rom);
  const reach = useReach(index?.maps ? target.rom : null, raw);
  const [follow, setFollow] = useState(true);
  const mates = useMates();
  const [view] = useState(prefs); // (its switches are on the big map: opened again, it has them as they are then)
  const state = shownSpot(raw, index?.maps);
  const [pick, setPick] = useState(null); // { id, from }: another map looked at (null: the one the player is on)
  const [look, setLook] = useState(null); // the partner looked for: { slot, n }
  const hereId = state?.zone ?? null;
  useEffect(() => {
    setPick(null);
    setLook(null);
    setFollow(true);
  }, [hereId]);
  const m = index?.maps?.find((x) => x.id === (pick?.id ?? hereId));
  if (!m) {
    const text = index === undefined ? t('common.loading', 'Loading …') : index?.error || (index ? t('map.miniNone', 'There is no map of this place.') : t('map.unsupported', 'No map for this game yet'));
    return html`<p class="small muted amap-mini-none" role="status">${text}</p>`;
  }
  const name = index.names[m.name];
  const open = !!target.runId && manifest?.id === target.runId && !!doc && !encounterAt({ doc, manifest, me, place: m.name, name });
  const go = (id, from = null) => {
    setPick(id === hereId ? null : { id, from });
    setFollow(id === hereId);
  };
  const seen = shownMates(mates, { doc: manifest?.id === target.runId ? doc : null, manifest, maps: index.maps, view });
  // (the names as on the big map: a place still under clouds has none)
  const placeName = (zone) => {
    const p = index.maps.find((x) => x.id === zone);
    const open1 = !view.clouds || index.maps.some((x) => x.name === p.name && reach?.[x.id]?.level === LEVEL.open);
    return open1 ? withStructure(index.names[p.name], structureName(index.maps, zone)) : '???';
  };
  const find = (p) => {
    go(p.zone);
    setLook((l) => ({ slot: p.slot, n: (l?.n || 0) + 1 }));
    onDone?.();
  };
  const again = () => {
    setPick(null);
    setLook(null);
    setFollow(true);
    onDone?.();
  };
  return html`<div class="amap-mini">
    <${MapStage} m=${m} maps=${index.maps} names=${index.names} src=${target.rom} top=${index.top} state=${state} mates=${seen} reachAll=${reach} onPick=${go} from=${pick?.from ?? null} look=${look} reach=${reach?.[m.id] || null} open=${open} view=${view} follow=${follow} onMoved=${() => setFollow(false)} label=${t('map.of', 'Map: {place}', { place: placeName(m.id) })} close=${0.75} onDone=${onDone} />
    ${pick && html`<span class="amap-where">${placeName(m.id)}</span>`}
    ${!follow && html`<button type="button" class="btn small amap-back" onClick=${again}>${t('map.toMe', 'My position')}</button>`}
  </div>
  ${seen.length > 0 && html`<div class="amap-away">${seen.map((p) => html`<${MateButton} key=${p.slot} p=${p} place=${placeName(p.zone)} onClick=${() => find(p)} />`)}</div>`}`;
}

// ---- the page ------------------------------------------------------------------------------------------------------------

/** What the map shows: the game being played, else the open run – { key, src, title, isRun }. */
function useMapTarget() {
  const { session, manifest, me } = useApp();
  const s = session?.target;
  if (s && !s.link) return { key: mapKeyOf(s, me), src: s.rom, code: s.code, title: s.label || s.title, runId: s.runId || null };
  const out = manifest?.outputs?.[me];
  if (!out) return null;
  return { key: `run-${manifest.id}-${me}`, src: `/api/runs/${manifest.id}/file?inline=1&name=${encodeURIComponent(out.rom)}`, code: manifest.game?.code, title: manifest.name, runId: manifest.id };
}

const Page = ({ title, children }) => html`<div class="stack-l"><div class="topbar"><h1>${t('nav.map', 'Map')}${title && html` <span class="muted small">${title}</span>`}</h1></div>${children}</div>`;
const Empty = ({ title, text }) => html`<div class="empty-state panel"><${Icon} name="map" size=${64} /><h2>${title}</h2><p class="muted">${text}</p></div>`;

export function AreaMapView() {
  const { doc, manifest, me, route, docVersion } = useApp();
  const target = useMapTarget();
  const raw = useMapState(target?.key); // (as the game has it: what is reachable is worked out from that)
  const known = !!target && (!target.code || areaMapGame(target.code));
  const src = known ? target.src : null;
  const index = useMapIndex(src);
  const reach = useReach(index?.maps ? src : null, raw);
  const state = shownSpot(raw, index?.maps);
  const [view, setView] = useState(prefs);
  const heard = useMates();
  const [pick, setPick] = useState(() => (/^\d+$/.test(route.params.zone || '') ? Number(route.params.zone) : null)); // null: where the player is
  const [look, setLook] = useState(null); // the partner looked for: { slot, n }
  const [from, setFrom] = useState(null); // the map whose door led to this one
  const [follow, setFollow] = useState(true);
  const [find, setFind] = useState('');
  useEffect(() => {
    setPick(/^\d+$/.test(route.params.zone || '') ? Number(route.params.zone) : null);
    setFollow(true);
  }, [target?.key, route.params.zone]);
  const set = (patch) => setView((v) => {
    const next = { ...v, ...patch };
    keepPrefs(next);
    return next;
  });
  const isRun = !!target?.runId && manifest?.id === target.runId && !!doc;
  // the places: every map of the same name together, the one outside first
  const places = useMemo(() => {
    if (!index?.maps) return [];
    const by = new Map();
    for (const m of index.maps) {
      if (!by.has(m.name)) by.set(m.name, { name: m.name, title: index.names[m.name], maps: [] });
      by.get(m.name).maps.push(m);
    }
    const q = find.trim().toLowerCase();
    return [...by.values()].map((p) => {
      const maps = [...p.maps].sort((a, b) => b.region - a.region || b.outside - a.outside || a.id - b.id);
      const of = (m) => reach?.[m.id];
      const best = (list) => list.filter(Boolean).reduce((a, b) => (a ? Math.min(a, b) : b), 0);
      const level = best(maps.map((m) => of(m)?.level));
      const items = maps.flatMap((m) => of(m)?.items || []).filter((i) => (view.hidden || !i.hidden) && wanted(view.filter, i.level)).length;
      const open = isRun && maps.some((m) => m.wild) && !encounterAt({ doc, manifest, me, place: p.name, name: p.title });
      const wildAt = best(maps.flatMap((m) => Object.values(of(m)?.wild || {})));
      const wild = open && wanted(view.filter, wildAt);
      const secret = view.clouds && level !== LEVEL.open;
      const label = secret ? '???' : p.title;
      const shown = (view.filter === 'all' || items > 0 || wild || wanted(view.filter, level)) && (!q || (!secret && p.title.toLowerCase().includes(q)));
      return { ...p, maps, main: maps.find((m) => !m.part) || maps[0], level, items, open, wild, wildNow: wildAt === LEVEL.open, secret, label, shown };
    });
  }, [index, reach, view, find, docVersion, isRun, me]);

  if (!target) return html`<${Page}><${Empty} title=${t('map.noGame', 'No game open')} text=${t('map.noGameText', 'Open a run or start a game – its map shows up here.')} /><//>`;
  if (!known || index === null) return html`<${Page} title=${target.title}><${Empty} title=${t('map.unsupported', 'No map for this game yet')} text=${t('map.unsupportedText', 'The area map works with Black 2 and White 2 so far, randomized ones too.')} /><//>`;
  if (index?.error) return html`<${Page} title=${target.title}><${Empty} title=${t('map.failed', 'The map couldn’t be loaded')} text=${index.error} /><//>`;
  if (!index) return html`<${Page} title=${target.title}><p class="muted" role="status">${t('common.loading', 'Loading …')}</p><//>`;

  const mates = shownMates(heard, { doc: isRun ? doc : null, manifest, maps: index.maps, view });
  const placeOf = (id) => places.find((p) => p.maps.some((m) => m.id === id));
  const hereOk = Number.isInteger(state?.zone) && !!placeOf(state.zone);
  const picked = pick === REGION || pick === null ? null : index.maps.find((m) => m.id === pick);
  const zone = pick === REGION ? null : picked && placeOf(pick) ? picked.part?.id ?? pick : hereOk ? state.zone : null;
  const place = zone === null ? null : placeOf(zone);
  const map = place?.maps.find((m) => m.id === zone);
  const go = (z, by = null) => {
    setLook(null);
    setPick(z);
    setFrom(by);
    setFollow(false);
  };
  const showMate = (p) => {
    go(p.zone);
    setLook({ slot: p.slot, n: (look?.n || 0) + 1 });
  };
  const back = () => {
    setPick(null);
    setLook(null);
    setFollow(true);
  };
  const atMe = pick === null || (zone !== null && zone === state?.zone);
  // a place's other maps: houses, caves, floors – under clouds only those the player can enter
  const rooms = place ? place.maps.filter((m) => !m.part).filter((m) => m.id === zone || !view.clouds || reach?.[m.id]?.level === LEVEL.open) : [];
  const roomName = (m) => {
    const same = place.maps.filter((x) => !x.part && x.outside === m.outside);
    const n = same.indexOf(m) + 1;
    return m.outside ? (same.length > 1 ? t('map.outsideN', 'Outside {n}', { n }) : t('map.outside', 'Outside')) : structureName(index.maps, m.id);
  };
  const roomItems = (m) => (reach?.[m.id]?.items || []).filter((i) => (view.hidden || !i.hidden) && wanted(view.filter, i.level)).length;
  const list = places.filter((p) => p.shown && !p.secret);
  const covered = places.filter((p) => p.shown && p.secret);
  const sorted = [...list].sort((a, b) => (a.level === LEVEL.open ? 0 : 1) - (b.level === LEVEL.open ? 0 : 1) || a.title.localeCompare(b.title));
  const nameOf = (id) => (placeOf(id).secret ? placeOf(id).label : withStructure(placeOf(id).label, structureName(index.maps, id)));
  const name = place ? nameOf(zone) : t('map.region', 'Whole region');

  return html`<${Page} title=${target.title}>
    ${!state && html`<p class="warning info" role="note">${t('map.startOnce', 'Start the game once with this version of souldew: then the map knows where you are and what you have picked up already. Until then everything lies under clouds.')}</p>`}
    <div class="amap-tools">
      <div class="seg" role="radiogroup" aria-label=${t('map.filter', 'What the map shows')}>
        ${[['all', t('map.filterAll', 'Everything')], ['now', t('map.filterNow', 'Reachable now')], ['later', t('map.filterLater', 'Not yet')]].map(([v, l]) => html`<button type="button" role="radio" aria-checked=${view.filter === v} class=${view.filter === v ? 'on' : ''} onClick=${() => set({ filter: v })}>${l}</button>`)}
      </div>
      <label class="check"><input type="checkbox" checked=${view.clouds} onChange=${(e) => set({ clouds: e.target.checked })} /><span>${t('map.clouds', 'Clouds over what’s still closed')}</span></label>
      <label class="check"><input type="checkbox" checked=${view.hidden} onChange=${(e) => set({ hidden: e.target.checked })} /><span>${t('map.showHidden', 'Hidden items')}</span></label>
      ${isRun && Object.keys(getPlayers(doc, manifest)).length > 1 && html`<label class="check"><input type="checkbox" checked=${view.mates} onChange=${(e) => set({ mates: e.target.checked })} /><span>${t('map.showMates', 'Partners')}</span></label>`}
      <span class="grow"></span>
      <button type="button" class="btn small" aria-pressed=${zone === null} onClick=${() => go(REGION)}><${Icon} name="map" size=${14} />${t('map.region', 'Whole region')}</button>
      ${hereOk && html`<button type="button" class="btn small" disabled=${atMe && follow} onClick=${back}>${t('map.toMe', 'My position')}</button>`}
    </div>
    <div class="amap">
      <aside class="panel amap-list">
        <input type="search" value=${find} placeholder=${t('map.search', 'Find a place …')} aria-label=${t('map.search', 'Find a place …')} onInput=${(e) => setFind(e.target.value)} />
        <ul>
          ${sorted.map((p) => html`<li key=${p.name}><button type="button" class=${`${p === place ? 'on' : ''} ${p.level === LEVEL.open ? '' : 'far'}`} aria-current=${p === place ? 'true' : undefined} onClick=${() => go(hereOk && placeOf(state.zone) === p ? state.zone : p.main.id)}>
            <span class="grow ellipsis">${p.title}</span>
            ${hereOk && placeOf(state.zone) === p && html`<i class="amap-dot" title=${t('map.you', 'You are here')}></i>`}
            ${mates.filter((q) => placeOf(q.zone) === p).map((q) => html`<${MateDot} key=${q.slot} p=${q} />`)}
            ${p.wild && html`<span class=${`amap-tag ${p.wildNow ? 'wild' : ''}`} title=${t('map.openGrass', 'Encounter still open')}><${Icon} name="grass" size=${13} /><span class="sr-only">${t('map.openGrass', 'Encounter still open')}</span></span>`}
            ${p.items > 0 && html`<span class="amap-tag" title=${t('map.itemsN', '{n} item|{n} items', { n: p.items, count: p.items })}><${Icon} name="ball" size=${12} />${p.items}</span>`}
          </button></li>`)}
        </ul>
        ${!sorted.length && html`<p class="small muted">${t('map.noPlace', 'Nothing here with this filter.')}</p>`}
        ${covered.length > 0 && html`<p class="tiny faint">${t('map.covered', '{n} place still under clouds|{n} places still under clouds', { n: covered.length, count: covered.length })}</p>`}
      </aside>
      <div class="stack amap-main">
        <section class="panel amap-panel">
          <div class="amap-head"><h2>${name}</h2>
            ${place && reach && html`<span class=${`chip ${reach[zone]?.level === LEVEL.open ? 'ok' : ''}`}>${reach[zone]?.level === LEVEL.open ? t('map.unlocked', 'Unlocked') : t('map.locked', 'Not unlocked yet')}</span>`}
            ${place && reach?.[zone] && html`<span class="small muted">${t('map.got', '{n} of {total} items picked up', { n: reach[zone].got, total: reach[zone].got + reach[zone].items.length })}</span>`}
          </div>
          ${rooms.length > 1 && html`<div class="amap-rooms" role="group" aria-label=${t('map.rooms', 'Maps of this place')}>
            ${rooms.map((m) => html`<button type="button" key=${m.id} class=${`btn small ${m.id === zone ? 'primary' : ''}`} aria-pressed=${m.id === zone} onClick=${() => go(m.id)}>${roomName(m)}${state?.zone === m.id && html`<i class="amap-dot"></i>`}${mates.filter((q) => q.zone === m.id).map((q) => html`<${MateDot} key=${q.slot} p=${q} />`)}${roomItems(m) > 0 && html`<span class="amap-tag"><${Icon} name="ball" size=${11} />${roomItems(m)}</span>`}</button>`)}
          </div>`}
          ${map ? html`<${MapStage} m=${map} maps=${index.maps} names=${index.names} src=${src} top=${index.top} state=${state} mates=${mates} reachAll=${reach} onPick=${go} from=${from} look=${look} reach=${reach?.[zone] || null} open=${place.open} view=${view} follow=${follow && atMe} onMoved=${() => setFollow(false)} label=${t('map.of', 'Map: {place}', { place: name })} />`
            : html`<${RegionStage} region=${index.region} src=${src} places=${places} state=${state} mates=${mates} view=${view} onPick=${(z) => go(z)} />`}
          <ul class="amap-legend tiny muted">
            <li><span class="amap-pin item now static"><${Icon} name="ball" size=${12} /></span>${t('map.item', 'An item')}</li>
            ${view.hidden && html`<li><span class="amap-pin item now unseen static"><${Icon} name="ball" size=${12} /></span>${t('map.hiddenItem', 'A hidden item')}</li>`}
            ${isRun && html`<li><span class="amap-pin wild now static"><${Icon} name="grass" size=${12} /></span>${t('map.openGrass', 'Encounter still open')}</li>`}
            <li><span class="amap-pin item static"><${Icon} name="ball" size=${12} /></span>${t('map.greyPin', 'Grey: not reachable yet')}</li>
            ${mates.filter((p) => placeOf(p.zone)).map((p) => html`<li key=${p.slot}><${MateButton} p=${p} place=${nameOf(p.zone)} onClick=${() => showMate(p)} /></li>`)}
          </ul>
        </section>
        ${place && !place.secret && html`<${WildList} place=${place} total=${index.species[place.name] || 0} doc=${isRun ? doc : null} manifest=${manifest} me=${me} state=${state} isRun=${isRun} />`}
        ${isRun && isTogether(manifest) && html`<p class="tiny faint">${t('map.together', 'Playing together: the map follows your own game.')}</p>`}
      </div>
    </div>
  <//>`;
}

/* GuitarPal: offline-first gig songbook. Songs sync from an encrypted library file and live in IndexedDB. */
'use strict';
const APP_VERSION = 'v2.12';
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
// Status = how well Tom knows a song. Two of the four are OK on stage ("live-ready").
const STATUSES = ['new', 'learning', 'sight', 'ready'];
const STATUS_LABEL = {new: 'Untouched', learning: 'In progress', sight: 'Sight-read', ready: 'Memorized'};
const LIVE = ['sight', 'ready'];
const LIB_URL = 'data/library.enc';

/* ---------- IndexedDB ---------- */
const DB = {
  db: null,
  open() {
    return new Promise((res, rej) => {
      const r = indexedDB.open('guitarpal', 1);
      r.onupgradeneeded = () => {
        const d = r.result;
        for (const s of ['songs', 'sets', 'images']) if (!d.objectStoreNames.contains(s)) d.createObjectStore(s, {keyPath: 'id'});
        if (!d.objectStoreNames.contains('meta')) d.createObjectStore('meta', {keyPath: 'k'});
      };
      r.onsuccess = () => { this.db = r.result; res(); };
      r.onerror = () => rej(r.error);
    });
  },
  req(store, mode, fn) {
    return new Promise((res, rej) => {
      const t = this.db.transaction(store, mode);
      let out; const r = fn(t.objectStore(store));
      if (r && 'onsuccess' in r) r.onsuccess = () => { out = r.result; };
      t.oncomplete = () => res(out);
      t.onerror = () => rej(t.error);
      t.onabort = () => rej(t.error);
    });
  },
  all(store) { return this.req(store, 'readonly', s => s.getAll()); },
  get(store, id) { return this.req(store, 'readonly', s => s.get(id)); },
  put(store, v) { return this.req(store, 'readwrite', s => { s.put(v); }); },
  replace(store, items) { return this.req(store, 'readwrite', s => { s.clear(); for (const v of items) s.put(v); }); },
};

/* ---------- State ---------- */
const S = {
  songs: [], sets: [], meta: {}, keyRec: null,
  tab: 'gig', band: 'All', status: 'All', gStatus: 'All', q: '', sort: 'az', gq: '',
  cur: null, ctx: [], ctxIdx: -1, returnTo: 'gig', wake: null, urls: [],
};
const byId = id => S.songs.find(s => s.id === id);
/* One song, many bands. s.bands lists every band that plays it. s.perBand[band] holds only what
   differs for that band (key, capo, tempo, status, notes, start, tone, board, parts...).
   Which band you see: the open set's band, the Library band filter, or the chip you tap on the chart. */
function bandOf(s) {
  const bands = s.bands || [];
  const want = S.tab === 'song' && s.id === S.cur ? (S.songBand || S.lb) : S.lb;
  return bands.includes(want) ? want : (actBands(s)[0] || bands[0] || '');
}
/* Removed songs: meta.rm["songId|band"] = {off: true, at: ms}. A song leaves that band's lists on Tom's
   devices but nothing is deleted: its chart, marks and status come back with it. A set that names the
   song keeps it, so a gig list never changes by itself. Same record for a whole set ("set:setId") and
   for one song taken out of one set ("in:setId|songId"). */
const offKey = k => !!((S.meta.rm || {})[k] || {}).off;
const isOff = (s, b) => offKey(s.id + '|' + b);
const setsOn = () => S.sets.filter(x => !offKey('set:' + x.id));
const setSongs = set => set.songs.filter(x => typeof x !== 'string' || !offKey(`in:${set.id}|${x}`));
function actBands(s) { return (s.bands || []).filter(b => !isOff(s, b)); }
const inBook = s => !(s.bands || []).length || actBands(s).length > 0;
const book = () => S.songs.filter(inBook);
async function putOff(key, off) {
  M().rm = {...(M().rm || {}), [key]: {off, at: Date.now()}};
  marksChanged(); await saveMeta();
}
const setOff = (s, b, off) => putOff(s.id + '|' + b, off);
function E(s) {
  const o = s.perBand && s.perBand[bandOf(s)];
  return o ? {...s, ...o} : s;
}
// Device-side status is kept per band when a song is in more than one.
const stKey = s => (s.bands || []).length > 1 ? s.id + '|' + bandOf(s) : s.id;
// A status changed on this device wins until the library's own status for that song changes.
function stOf(s) {
  const all = S.meta.st || {}, o = all[stKey(s)] || all[s.id];
  const st = E(s).status;
  const base = STATUSES.includes(st) ? st : 'new';
  return o && o.base === base && STATUSES.includes(o.v) ? o.v : base;
}
const isLive = s => LIVE.includes(stOf(s));
const stMatch = (s, f) => f === 'All' || (f === 'live' ? isLive(s) : stOf(s) === f);
const M = () => S.meta;
const DEFAULTS = {theme: 'dark', fontSize: 24, keepAwake: true, ciBars: 2, ciSound: false, currentSet: '', tr: {}, view: {}, libUpdated: 0};
async function saveMeta() { await DB.put('meta', {...S.meta, k: 'prefs'}); }

/* ---------- Chords + transpose ---------- */
const CHORD_RE = /^\(?[A-G][#b♯♭]?(?:maj|min|dim|aug|sus|add|m|M|°|ø|\+|-|\d|b|#|\(|\)|\^)*(?:\/[A-G][#b♯♭]?)?\)?\*?$/;
const FILLER = /^(\||\|\||x\d+|\d+x|-+|\/|N\.?C\.?|\(|\)|\.+|:\||\|:|%)$/i;
function isChordLine(line) {
  const toks = line.replace(/\([^)]*[a-z]{3}[^)]*\)/g, '').trim().split(/\s+/).filter(Boolean);
  if (!toks.length) return false;
  let chords = 0;
  for (const t of toks) {
    const bare = t.replace(/^\|+|\|+$/g, '');
    if (!bare || FILLER.test(bare)) continue;
    if (CHORD_RE.test(bare)) { chords++; continue; }
    return false;
  }
  return chords > 0;
}
const NOTES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
const IDX = {C: 0, 'B#': 0, 'C#': 1, Db: 1, D: 2, 'D#': 3, Eb: 3, E: 4, Fb: 4, F: 5, 'E#': 5, 'F#': 6, Gb: 6, G: 7, 'G#': 8, Ab: 8, A: 9, 'A#': 10, Bb: 10, B: 11, Cb: 11};
function trNote(n, k) {
  n = n.replace('♯', '#').replace('♭', 'b');
  if (!k) return n;
  return n in IDX ? NOTES[(IDX[n] + k + 120) % 12] : n;
}
function trChord(tok, k) {
  if (!k) return tok;
  return tok.replace(/([A-G][#b♯♭]?)/g, (m, r, off, str) => {
    const prev = str[off - 1];
    return (off === 0 || prev === '/' || prev === '(' || prev === '|') ? trNote(r, k) : m;
  });
}
function trLine(line, k) {
  if (!k) return line;
  let out = '';
  const re = /\S+/g; let m;
  while ((m = re.exec(line))) {
    let pos = m.index;
    if (out.length && out.length > pos - 1) pos = out.length + 1;
    out = out.padEnd(pos, ' ') + trChord(m[0], k);
  }
  return out;
}
function trKey(key, k) {
  if (!k || !key) return key;
  return key.replace(/(^|[\s/>(])([A-G][#b♯♭]?)/g, (m, pre, r) => pre + trNote(r, k));
}

/* ---------- Lyrics / tab view ---------- */
function renderLyrics(text, k) {
  return '<div class="chart">' + text.replace(/\r/g, '').split('\n').map(line => {
    const t = line.trim();
    if (/^#/.test(t)) return `<span class="sh">${esc(t.replace(/^#+\s*/, ''))}</span>`;
    if (/^\[[^\]]+\]$/.test(t)) return `<span class="sh">${esc(t.slice(1, -1))}</span>`;
    if (isChordLine(line)) return `<span class="ln cl">${trLine(line, k).split(/(\s+)/).map(tok => {
      const bare = tok.replace(/^\|+|\|+$/g, '');
      return bare && CHORD_RE.test(bare) && CH.parse(bare) ? `<span class="tc" data-ch="${esc(bare)}">${esc(tok)}</span>` : esc(tok);
    }).join('')}</span>`;
    return `<span class="ln">${esc(line) || ' '}</span>`;
  }).join('') + '</div>';
}

/* ---------- Whiteboard view ----------
  form: Intro, A, A, B; Solo, B x2, Tag      roadmap column (";" = gap)
  # Verse [2x] "When marimba..."             section row, repeat badge, cue
  Em7b5:2 A7:2 | Dm:4 | Dm:"1 (2)+"          chord:beats (default 4) or chord:"push count"
  [1] A7:4 [2] Dm:2 "stop"                    endings, inline notes
  > Keys only first time                      note under the row
*/
function parseBoard(text) {
  const out = {form: [], secs: []};
  let cur = null;
  for (const raw of text.replace(/\r/g, '').split('\n')) {
    const t = raw.trim();
    if (!t) continue;
    if (/^form:/i.test(t)) {
      t.slice(5).split(';').forEach((grp, gi) => {
        if (gi) out.form.push('');
        grp.split(',').map(x => x.trim()).filter(Boolean).forEach(x => out.form.push(x));
      });
      continue;
    }
    if (t.startsWith('#')) {
      let h = t.replace(/^#+\s*/, ''), rep = '', cue = '';
      h = h.replace(/\[([^\]]+)\]/g, (m, x) => { rep = x; return ''; });
      h = h.replace(/"([^"]*)"/g, (m, x) => { cue = x; return ''; });
      cur = {name: h.trim(), rep, cue, lines: []};
      out.secs.push(cur);
      continue;
    }
    if (!cur) { cur = {name: '', rep: '', cue: '', lines: []}; out.secs.push(cur); }
    if (t.startsWith('>')) { cur.lines.push({note: t.slice(1).trim()}); continue; }
    const toks = [];
    for (const m of t.matchAll(/(\S+?:"[^"]*")|"([^"]*)"|(\S+)/g)) {
      if (m[2] !== undefined) { toks.push({type: 'inl', text: m[2]}); continue; }
      const w = m[1] || m[3];
      if (/^\|+$/.test(w)) toks.push({type: 'bar'});
      else if (/^(\d+x|x\d+)$/i.test(w)) toks.push({type: 'rep', text: w.toLowerCase().replace(/^x(\d+)$/, '$1x')});
      else if (/^\[\d+\.?\]$/.test(w)) toks.push({type: 'end', text: w.replace(/[[\].]/g, '')});
      else {
        const i = w.indexOf(':');
        const name = i > 0 ? w.slice(0, i) : w;
        let spec = i > 0 ? w.slice(i + 1) : '4';
        spec = spec.replace(/^"|"$/g, '');
        toks.push(/^\d+$/.test(spec) ? {type: 'ch', name, beats: +spec} : {type: 'ch', name, count: spec});
      }
    }
    cur.lines.push({toks});
  }
  return out;
}
function chordHTML(name, k) {
  if (/^(N\.?C\.?|%|-)$/i.test(name)) return esc(name);
  const n = trChord(name, k);
  const m = n.match(/^([A-G])([#b]?)(.*?)(?:\/([A-G][#b]?))?$/);
  if (!m) return esc(n);
  const acc = m[2] === '#' ? '♯' : m[2] === 'b' ? '♭' : '';
  let q = m[3];
  let minor = '';
  const mm = q.match(/^(m(?!aj))(.*)$/);
  if (mm) { minor = 'm'; q = mm[2]; }
  q = q.replace(/b(?=\d)/g, '♭').replace(/#(?=\d)/g, '♯');
  return esc(m[1]) + acc + minor + (q ? `<sup>${esc(q)}</sup>` : '') + (m[4] ? `<sub>/${esc(m[4].replace('#', '♯').replace(/b$/, '♭'))}</sub>` : '');
}
function ticksHTML(n) {
  let h = '';
  for (let g = 0; g < n; g += 4) h += '<span class="tg">' + '<i></i>'.repeat(Math.min(4, n - g)) + '</span>';
  return `<span class="tk">${h}</span>`;
}
function renderBoard(text, k) {
  const b = parseBoard(text);
  const keys = secKeys(b.secs);
  const rows = b.secs.map((sec, i) => {
    const head = (sec.name || sec.rep || sec.cue) ? `<div class="sec-h"><span class="sec-name">${esc(sec.name)}</span>${sec.rep ? `<span class="rep">${esc(sec.rep)}</span>` : ''}${sec.cue ? `<span class="sec-cue">${esc(sec.cue)}</span>` : ''}</div>` : '';
    const lines = sec.lines.map(l => {
      if (l.note !== undefined) return `<div class="rn">${esc(l.note)}</div>`;
      return '<div class="line">' + l.toks.map(t => {
        if (t.type === 'bar') return '<span class="bl"></span>';
        if (t.type === 'rep') return `<span class="rep">${esc(t.text)}</span>`;
        if (t.type === 'end') return `<span class="end">${esc(t.text)}.</span>`;
        if (t.type === 'inl') return `<span class="inl">${esc(t.text)}</span>`;
        return `<span class="ch"${/^(N\.?C\.?|%|-)$/i.test(t.name) ? '' : ` data-ch="${esc(trChord(t.name, k))}"`}><span class="cn">${chordHTML(t.name, k)}</span>${t.count !== undefined ? `<span class="cnt">${esc(t.count)}</span>` : ticksHTML(t.beats)}</span>`;
      }).join('') + '</div>';
    }).join('');
    return `<div class="sec" data-sk="${esc(keys[i])}">${head}${lines}</div>`;
  }).join('');
  const form = b.form.length ? `<aside class="form"><h4>Form</h4><ol>${b.form.map(f => {
    if (!f) return '<li class="gap"></li>';
    const m = f.match(/^(.*?)\s+((?:\d+x|x\d+))$/i);
    return m ? `<li>${esc(m[1])}<span class="x">${esc(m[2].replace(/^x(\d+)$/i, '$1x'))}</span></li>` : `<li>${esc(f)}</li>`;
  }).join('')}</ol></aside>` : '';
  return `<div class="wb"><div class="wb-rows">${rows}</div>${form}</div>`;
}

/* ---------- Learning tabs (parts) ----------
  A song can carry any number of extra tabs: a solo map, a riff, a transcribed part.
  song.parts = [{id, name, blocks: [...]}], name = the tab's label. Block types:
    {type:'head', text}                      heading
    {type:'text', text}                      plain paragraph(s); lines starting "- " are bullets
    {type:'neck', title, frets:[lo,hi], notes:["string fret kind [label]"], arrows:["string from to"], legend:{kind:text}}
        string 1 = high E. kind: home (scale), pass (small gray), root, a and b (two colored targets).
        The label is worked out from string + fret unless given.
    {type:'bars', title, rows:["Am7 | Dm7 | E7!a:G# | Am7 A7!b:C#"]}   bar map; !kind:note colors a chord like the neck
    {type:'tab', title, text}                six-line tab or any fixed-width text
  Transposing moves the neck up or down the same number of frets and renames the notes. */
const OPEN = [4, 11, 7, 2, 9, 4]; // strings 1-6, high E first
function renderNeck(b, k) {
  let [lo, hi] = b.frets || [1, 5];
  let shift = lo > 0 ? k : 0;
  if (lo + shift < 1) shift += 12;
  lo += shift; hi += shift;
  const cols = hi - lo + 1, cw = 100, x0 = 64, y0 = 30, rh = 40, W = x0 + cols * cw + 24, H = y0 + 5 * rh + 54;
  const cx = f => x0 + (f - lo) * cw + cw / 2, cy = s => y0 + (s - 1) * rh;
  let g = '';
  for (let s = 1; s <= 6; s++) g += `<line class="nk-s" x1="${x0}" y1="${cy(s)}" x2="${x0 + cols * cw}" y2="${cy(s)}"/><text class="nk-l" x="${x0 - 26}" y="${cy(s) + 5}">${'EBGDAE'[s - 1]}</text>`;
  for (let c = 0; c <= cols; c++) g += `<line class="${lo === 0 && c === 1 || lo === 1 && c === 0 ? 'nk-nut' : 'nk-f'}" x1="${x0 + c * cw}" y1="${y0}" x2="${x0 + c * cw}" y2="${y0 + 5 * rh}"/>`;
  for (let f = lo; f <= hi; f++) g += `<text class="nk-l" x="${cx(f)}" y="${y0 + 5 * rh + 36}">${f === lo ? (f ? 'fret ' + f : 'open') : f}</text>`;
  for (const a of b.arrows || []) {
    const [s, f1, f2] = a.split(/\s+/).map(Number), dir = f2 > f1 ? 1 : -1;
    g += `<path class="nk-arr" marker-end="url(#nkArr)" d="M${cx(f1 + shift) + dir * 21} ${cy(s)}H${cx(f2 + shift) - dir * 21}"/>`;
  }
  for (const n of b.notes || []) {
    const [s, f, kind = 'home', label] = n.split(/\s+/);
    const name = label ? trNote(label, shift) : NOTES[(OPEN[s - 1] + +f + shift) % 12];
    const r = kind === 'pass' ? 12 : kind === 'a' || kind === 'b' ? 17 : 15;
    g += `<g class="nk-n nk-${esc(kind)}"><circle cx="${cx(+f + shift)}" cy="${cy(+s)}" r="${r}"/><text x="${cx(+f + shift)}" y="${cy(+s) + (r < 15 ? 4 : 5)}">${esc(name)}</text></g>`;
  }
  const legend = b.legend ? '<div class="nk-leg">' + Object.entries(b.legend).map(([kind, t]) => `<span><i class="nk-dot nk-${esc(kind)}"></i>${esc(trWords(t, shift))}</span>`).join('') + '</div>' : '';
  return `<figure class="neck">${b.title ? `<figcaption>${esc(trWords(b.title, shift))}</figcaption>` : ''}
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(b.title || 'Fretboard')}"><defs><marker id="nkArr" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M1 1L9 5L1 9" fill="none" stroke="context-stroke" stroke-width="2"/></marker></defs>${g}</svg>${legend}</figure>`;
}
// Text that names notes in {braces} follows the transpose: "{A} minor box, {5}th position".
function trWords(t, k) {
  return String(t).replace(/\{([A-G][#b]?)\}/g, (m, n) => trNote(n, k)).replace(/\{(\d+)\}/g, (m, n) => { const f = +n + k; return f + (f % 100 > 10 && f % 100 < 14 ? 'th' : ['th', 'st', 'nd', 'rd'][f % 10] || 'th'); });
}
function renderBars(b, k) {
  const rows = (b.rows || []).map(row => {
    if (/^#/.test(row)) return `<div class="bm-h">${esc(row.replace(/^#+\s*/, ''))}</div>`;
    const bars = row.split('|').map(x => x.trim()).filter(Boolean);
    return `<div class="bm-row" style="--n:${bars.length}">` + bars.map(bar => '<div class="bm-bar">' + bar.split(/\s+/).map(tok => {
      const m = tok.match(/^([^!]+)(?:!(\w+)(?::(.+))?)?$/), name = trChord(m[1], k);
      return `<span class="bm-c ${m[2] ? 'nk-' + esc(m[2]) : ''}"${CH.parse(name) ? ` data-ch="${esc(name)}"` : ''}><b>${chordHTML(m[1], k)}</b>${m[3] ? `<em>${esc(trNote(m[3], k))}</em>` : ''}</span>`;
    }).join('') + '</div>').join('') + '</div>';
  }).join('');
  return `<figure class="bm">${b.title ? `<figcaption>${esc(b.title)}</figcaption>` : ''}${rows}</figure>`;
}
function renderPart(p, k) {
  if (!p) return '<p class="empty">Nothing here yet.</p>';
  let shift = k;
  const lo = Math.min(...(p.blocks || []).filter(b => b.type === 'neck').map(b => (b.frets || [1])[0]), 99);
  if (lo + shift < 1) shift += 12;
  return '<div class="part">' + (p.blocks || []).map(b => {
    if (b.type === 'head') return `<h3 class="pt-h">${esc(trWords(b.text, shift))}</h3>`;
    if (b.type === 'neck') return renderNeck(b, k);
    if (b.type === 'bars') return renderBars(b, k);
    if (b.type === 'tab') return `<figure class="pt-tab">${b.title ? `<figcaption>${esc(b.title)}</figcaption>` : ''}${k ? '<p class="pt-warn">Tab is written in the original key. It does not follow the transpose buttons.</p>' : ''}<div class="chart">${esc(b.text)}</div></figure>`;
    const lines = trWords(b.text || '', shift).split('\n');
    let h = '', ul = false;
    for (const l of lines) {
      const li = l.match(/^\s*[-*]\s+(.*)$/);
      if (li) { if (!ul) { h += '<ul>'; ul = true; } h += `<li>${esc(li[1])}</li>`; continue; }
      if (ul) { h += '</ul>'; ul = false; }
      if (l.trim()) h += `<p>${esc(l)}</p>`;
    }
    return `<div class="pt-text">${h}${ul ? '</ul>' : ''}</div>`;
  }).join('') + '</div>';
}

/* ---------- Practice marks ----------
  What to work on, marked on a chart at rehearsal, per song and band:
  meta.pr["songId|band"] = {all: true, secs: ["Bridge"], note: "late on the turn", at: ms}
  at = last change. A cleared mark stays as an empty entry so the clear reaches the other devices too.
  Separate from status: a memorized song can still have one rough section. */
const prKey = s => s.id + '|' + bandOf(s);
const prLive = p => !!p && !!(p.all || (p.secs || []).length || (p.note || '').trim());
const prOf = s => { const p = (M().pr || {})[prKey(s)]; return prLive(p) ? p : null; };
const prText = p => [p.all ? 'Whole song' : '', ...(p.secs || [])].filter(Boolean).join(', ');
async function setPr(s, change) {
  const p = {all: false, secs: [], note: '', ...(prOf(s) || {}), ...change, at: Date.now()};
  M().pr = {...(M().pr || {}), [prKey(s)]: p};
  marksChanged(); await saveMeta();
}
// Names for a board's sections. A repeated name gets a number, so two Verses can be marked apart.
function secKeys(secs) {
  const seen = {};
  return secs.map((x, i) => { const n = x.name || `Part ${i + 1}`; seen[n] = (seen[n] || 0) + 1; return seen[n] > 1 ? `${n} (${seen[n]})` : n; });
}
// Sections you can mark: the board's own, the usual ones it leaves out, and any marked before the board changed.
function practiceSecs(s) {
  const own = s.board ? secKeys(parseBoard(s.board).secs) : [];
  const has = re => own.some(n => re.test(n));
  const out = own.length ? [...(has(/intro/i) ? [] : ['Intro']), ...own, ...(has(/solo/i) ? [] : ['Solo']), ...(has(/\b(end|ending|outro|out|tag|coda)\b/i) ? [] : ['Ending'])]
    : ['Intro', 'Verse', 'Chorus', 'Bridge', 'Solo', 'Ending'];
  return [...out, ...((prOf(s) || {}).secs || []).filter(n => !out.includes(n))];
}
function renderMarks() {
  const raw = byId(S.cur); if (!raw) return;
  const s = E(raw), p = prOf(raw) || {}, secs = p.secs || [], n = (p.all ? 1 : 0) + secs.length;
  $('sPrac').className = 'btn prac' + (prOf(raw) ? ' on' : '');
  $('sPrac').textContent = n ? `⚑ Work on ${p.all ? 'all' : n}` : '⚑ Work on';
  $('prChips').innerHTML = `<button class="chip ${p.all ? 'todo' : ''}" aria-pressed="${!!p.all}" data-all="1">Whole song</button>`
    + practiceSecs(s).map(x => `<button class="chip ${secs.includes(x) ? 'todo' : ''}" aria-pressed="${secs.includes(x)}" data-sec="${esc(x)}">${esc(x)}</button>`).join('');
  $('prClear').hidden = !prOf(raw);
  $('sBody').querySelectorAll('.sec[data-sk]').forEach(el => el.classList.toggle('todo', secs.includes(el.dataset.sk)));
}

/* ---------- Search ---------- */
const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[’'".,()!?-]/g, '');
const sortKey = s => norm(s.title).replace(/^(the|a|an) /, '');
function matchScore(s, q) {
  if (!q) return 1;
  const title = norm(s.title), all = title + ' ' + norm(s.artist) + ' ' + norm((s.tags || []).join(' '));
  const words = all.split(/\s+/);
  const qs = q.split(/\s+/).filter(Boolean);
  if (!qs.every(w => words.some(x => x.startsWith(w)) || title.includes(w))) return 0;
  if (title.startsWith(q) || sortKey(s).startsWith(q)) return 3;
  if (title.split(/\s+/).some(x => x.startsWith(qs[0]))) return 2;
  return 1;
}
function searchSongs(list, q) {
  q = norm(q).trim();
  return list.map(s => [s, matchScore(s, q)]).filter(x => x[1]).sort((a, b) => b[1] - a[1] || sortKey(a[0]).localeCompare(sortKey(b[0]))).map(x => x[0]);
}

/* ---------- Rows ---------- */
function songRow(s, n, cls = '', tag = false) {
  const k = (M().tr || {})[s.id] || 0;
  const st = stOf(s), e = E(s), b = bandOf(s), p = prOf(s);
  const bands = actBands(s).length > 1 || tag ? ' ' + (tag ? [b] : actBands(s)).map(x => `<span class="band ${x === b ? 'on' : ''}">${esc(x)}</span>`).join('') : '';
  return `<li class="row-item st-${st} ${cls}" data-id="${s.id}"><span class="n">${n}</span>
    <span><span class="t">${esc(s.title)}</span><span class="a">${esc(s.artist || '')}${bands}</span>${p ? `<span class="todo-l">⚑ ${esc([prText(p), p.note].filter(Boolean).join(': '))}</span>` : ''}</span>
    <span class="meta"><span class="pill ${st}">${STATUS_LABEL[st]}</span>${e.key ? `<span class="key">${esc(trKey(e.key, k))}</span>` : ''}</span></li>`;
}
function missingRow(title, n, note) {
  return `<li class="row-item missing"><span class="n">${n}</span><span><span class="t">${esc(title)}</span><span class="a">${esc(note || 'Not in your songbook yet')}</span></span><span></span></li>`;
}

/* ---------- Gig ---------- */
const curSet = () => setsOn().find(x => x.id === M().currentSet) || null;
const setSongIds = set => (set ? setSongs(set) : []).filter(x => typeof x === 'string' && byId(x));
function renderGig() {
  const sets = setsOn().sort((a, b) => (b.date || '').localeCompare(a.date || '') || a.name.localeCompare(b.name));
  $('setPick').innerHTML = '<option value="">No set, all songs</option>' + sets.map(x => `<option value="${x.id}" ${x.id === M().currentSet ? 'selected' : ''}>${esc(x.name)}</option>`).join('');
  if (!S.songs.length) {
    $('setHead').textContent = '';
    $('gigSet').innerHTML = `<li class="empty">${S.keyRec ? 'No songs yet. Connect to WiFi and check for updates.' : 'Your songbook is locked on this device.'}<br><button class="btn primary" data-go="settings">${S.keyRec ? 'Check for updates' : 'Unlock it'}</button></li>`;
    $('restHead').hidden = true; $('gigRest').innerHTML = '';
    return;
  }
  const set = curSet(), q = S.gq, gf = S.gStatus;
  S.lb = set && set.band || '';
  $('gigChips').innerHTML = statusChipsHTML(gf);
  const inSet = new Set(setSongIds(set));
  if (set) {
    let n = 0;
    // set entries: song id, {title} not in songbook, {slot} open pick, {brk} set divider
    let si = -1;
    const items = setSongs(set).map((x, pos) => {
      if (x && x.brk) return {brk: x.brk};
      n++;
      if (x && x.slot) return {slot: x.slot, note: x.note, n};
      if (typeof x !== 'string' || !byId(x)) return {miss: typeof x === 'string' ? x : x.title, note: x.note, n};
      si++;
      return {s: byId(x), n, si};
    });
    const filtered = gf === 'All' ? items : items.filter(it => it.brk || (it.s && stMatch(it.s, gf)));
    const live = items.filter(it => it.s && isLive(it.s)).length;
    const shown = q ? filtered.filter(it => it.s ? matchScore(it.s, norm(q).trim()) : !it.brk && norm(it.miss || it.slot).includes(norm(q))) : filtered;
    const curId = S.ctx[S.ctxIdx];
    $('setHead').innerHTML = `<b>${esc(set.name)}</b> &middot; ${n} songs &middot; ${live} live-ready`;
    $('gigSet').innerHTML = shown.map(it => {
      if (it.brk) return `<li class="brk">${esc(it.brk)}</li>`;
      if (it.slot) return `<li class="row-item missing slot"><span class="n">${it.n}</span><span><span class="t">${esc(it.slot)}</span><span class="a">${esc(it.note || 'Your pick: tap a song below')}</span></span><span></span></li>`;
      if (it.miss) return missingRow(it.miss, it.n, it.note);
      return songRow(it.s, it.n, S.ctxKind === 'set' && S.ctxIdx === it.si && it.s.id === curId ? 'cur' : '').replace('<li ', `<li data-si="${it.si}" `);
    }).join('') || '<li class="empty">No match in this set.</li>';
    $('setHead').hidden = false; $('gigSet').hidden = false;
  } else {
    $('setHead').hidden = true; $('gigSet').hidden = true;
  }
  const rest = searchSongs(book().filter(s => !inSet.has(s.id) && stMatch(s, gf)), q);
  $('restHead').hidden = false;
  $('restHead').textContent = set ? `Not in this set (${rest.length})` : `All songs (${rest.length})`;
  // With a band's set open, that band's songs come first: an audible is nearly always one of them.
  const mine = S.lb ? rest.filter(s => actBands(s).includes(S.lb)) : rest;
  const others = S.lb ? rest.filter(s => !actBands(s).includes(S.lb)) : [];
  $('gigRest').innerHTML = (mine.map((s, i) => songRow(s, i + 1)).join('')
    + (others.length ? `<li class="brk">Other bands (${others.length})</li>` + others.map((s, i) => songRow(s, i + 1)).join('') : ''))
    || '<li class="empty">Nothing matches.</li>';
}

/* ---------- Library ---------- */
function libFiltered() {
  let list = book().filter(s => (S.band === 'All' || actBands(s).includes(S.band)) && stMatch(s, S.status));
  list = searchSongs(list, S.q);
  if (!S.q.trim()) {
    const by = {
      az: (a, b) => sortKey(a).localeCompare(sortKey(b)),
      artist: (a, b) => (a.artist || '').localeCompare(b.artist || '') || sortKey(a).localeCompare(sortKey(b)),
      key: (a, b) => (a.key || '~').localeCompare(b.key || '~') || sortKey(a).localeCompare(sortKey(b)),
      status: (a, b) => STATUSES.indexOf(stOf(b)) - STATUSES.indexOf(stOf(a)) || sortKey(a).localeCompare(sortKey(b)),
    }[S.sort];
    list.sort(by);
  }
  return list;
}
function statusChipsHTML(cur) {
  return [['All', 'Any status'], ['live', 'Live-ready'], ...STATUSES.map(st => [st, STATUS_LABEL[st]])]
    .map(([id, label]) => `<button class="chip ${cur === id ? 'on' : ''} ${id === 'All' ? '' : 'stc-' + id}" data-status="${id}">${label}</button>`).join('');
}
function renderLibrary() {
  S.lb = S.band === 'All' ? '' : S.band;
  const bands = ['All', ...new Set(S.songs.flatMap(s => s.bands || []))];
  $('bandChips').innerHTML = bands.map(b => `<button class="chip ${S.band === b ? 'on' : ''}" data-band="${esc(b)}">${esc(b)}</button>`).join('');
  $('statusChips').innerHTML = statusChipsHTML(S.status);
  const list = libFiltered();
  $('count').textContent = `${list.length} of ${book().length}`;
  $('editList').textContent = S.edit ? 'Done' : 'Remove songs';
  $('editList').classList.toggle('primary', !!S.edit);
  $('songList').innerHTML = list.map((s, i) => songRow(s, i + 1) + (S.edit ? `<li class="rmrow">${actBands(s).filter(b => S.band === 'All' || b === S.band).map(b => `<button class="btn" data-rm="${esc(s.id)}" data-b="${esc(b)}">Remove from ${esc(b)}</button>`).join('')}</li>` : '')).join('') || '<li class="empty">Nothing matches.</li>';
  const off = S.songs.flatMap(s => (s.bands || []).filter(b => isOff(s, b) && (S.band === 'All' || b === S.band)).map(b => ({s, b}))).sort((a, b) => sortKey(a.s).localeCompare(sortKey(b.s)));
  $('offBox').hidden = !off.length;
  $('offHead').textContent = `Removed (${off.length})`;
  $('offList').innerHTML = off.map(x => `<li class="row-item off"><span class="n"></span><span><span class="t">${esc(x.s.title)}</span><span class="a">${esc(x.s.artist || '')} <span class="band">${esc(x.b)}</span></span></span><button class="btn" data-back="${esc(x.s.id)}" data-b="${esc(x.b)}">Put back</button></li>`).join('');
}

/* ---------- Practice ----------
  Every song by stage: what was marked at rehearsal first, memorized last, with the counts on top. For all bands, one band, or one
  performance (a set). Rows are song + band: a song in two bands has its own marks and status in each. */
const PR_GROUPS = [['marked', 'Needs work'], ['learning', 'In progress'], ['new', 'Untouched'], ['sight', 'Sight-read'], ['ready', 'Memorized']];
const allBands = () => [...new Set(S.songs.flatMap(actBands))];
// Run fn as if this band were the one picked, so status, key and marks are that band's.
function asBand(b, fn) { const was = S.lb; S.lb = b; try { return fn(); } finally { S.lb = was; } }
const pSet = () => setsOn().find(x => x.id === M().pSet) || null;
function practiceGroups() {
  const set = pSet(), band = M().pBand;
  const az = (a, b) => sortKey(a.s).localeCompare(sortKey(b.s)) || a.b.localeCompare(b.b);
  const mine = (set ? [...new Set(setSongIds(set))].map(id => ({s: byId(id), b: asBand(set.band || '', () => bandOf(byId(id)))}))
    : S.songs.flatMap(s => actBands(s).filter(b => band === 'All' || b === band).map(b => ({s, b}))).sort(az))
    .map(x => asBand(x.b, () => ({...x, p: prOf(x.s), st: stOf(x.s)})));
  return {mine, groups: PR_GROUPS.map(([id, label]) => ({id, label, rows: id === 'marked'
    ? mine.filter(x => x.p).sort((a, b) => set ? 0 : b.p.at - a.p.at) // a set keeps its running order
    : mine.filter(x => !x.p && x.st === id)})).filter(g => g.rows.length)};
}
function renderPractice() {
  const bands = allBands();
  if (M().pSet && !pSet()) M().pSet = '';
  if (M().pBand !== 'All' && !bands.includes(M().pBand)) M().pBand = 'All';
  const set = pSet(), band = M().pBand;
  S.lb = set ? set.band || '' : band === 'All' ? '' : band;
  const marked = b => S.songs.filter(s => actBands(s).includes(b) && asBand(b, () => prOf(s))).length;
  const count = {}; for (const b of bands) count[b] = marked(b);
  count.All = bands.reduce((n, b) => n + count[b], 0);
  $('pBands').innerHTML = ['All', ...bands].map(b => `<button class="chip ${b === band ? 'on' : ''}" data-band="${esc(b)}">${esc(b)}${count[b] ? ` ⚑${count[b]}` : ''}</button>`).join('');
  const sets = setsOn().filter(x => band === 'All' || x.band === band).sort((a, b) => (b.date || '').localeCompare(a.date || '') || a.name.localeCompare(b.name));
  $('pSet').innerHTML = `<option value="">Any, show all songs</option>` + sets.map(x => `<option value="${esc(x.id)}" ${set === x ? 'selected' : ''}>${esc(x.name)}</option>`).join('');
  const {mine, groups} = practiceGroups();
  $('pHead').innerHTML = mine.length ? `<b>${mine.length}</b> songs` : '';
  // The big picture: how many songs sit in each stage. Tap one to jump to it.
  $('pStages').innerHTML = PR_GROUPS.map(([id, label]) => { const g = groups.find(x => x.id === id), c = g ? g.rows.length : 0; return `<button class="stage stg-${id}" data-stage="${id}" ${c ? '' : 'disabled'}><b>${c}</b><span>${label}</span></button>`; }).join('');
  const tag = !set && band === 'All';
  $('pCopy').hidden = !groups.some(g => g.id === 'marked');
  let n = 0;
  $('pList').innerHTML = (!mine.length ? '<li class="empty">No songs yet.</li>' : '')
    + (mine.length && !groups.some(g => g.id === 'marked') ? '<li class="empty">Nothing marked. Open a song and tap ⚑ Work on.</li>' : '')
    + groups.map(g => `<li class="brk" id="pg-${g.id}">${g.label} (${g.rows.length})</li>` + g.rows.map(x => asBand(x.b, () => songRow(x.s, ++n, '', tag)).replace('<li ', `<li data-pi="${n - 1}" `)).join('')).join('');
}

/* ---------- Sets ---------- */
function renderSets() {
  const sets = setsOn().sort((a, b) => (b.date || '').localeCompare(a.date || '') || a.name.localeCompare(b.name));
  $('setList').innerHTML = sets.map((x, i) => {
    const miss = setSongs(x).filter(y => (typeof y === 'string' && !byId(y)) || (y && y.title)).length;
    const cnt = setSongs(x).filter(y => !(y && y.brk)).length;
    return `<li class="row-item ${x.id === M().currentSet ? 'cur' : ''}" data-set="${x.id}"><span class="n">${i + 1}</span>
      <span><span class="t">${esc(x.name)}</span><span class="a">${cnt} songs${x.date ? ' &middot; ' + esc(x.date) : ''}${miss ? ` &middot; ${miss} not in songbook` : ''}</span></span>
      <span class="meta">${x.id === M().currentSet ? '<span class="pill ready">Tonight</span>' : ''}${S.editSets ? `<button class="btn rmset" data-rmset="${esc(x.id)}">Remove</button>` : ''}</span></li>`;
  }).join('') || '<li class="empty">No sets yet.</li>';
  $('editSets').hidden = !sets.length;
  $('editSets').textContent = S.editSets ? 'Done' : 'Remove sets';
  $('editSets').classList.toggle('primary', !!S.editSets);
  const off = [...S.sets.filter(x => offKey('set:' + x.id)).map(x => ({key: 'set:' + x.id, t: x.name, a: 'Whole set'})),
    ...setsOn().flatMap(x => [...new Set(x.songs)].filter(y => typeof y === 'string' && byId(y) && offKey(`in:${x.id}|${y}`)).map(y => ({key: `in:${x.id}|${y}`, t: byId(y).title, a: 'Out of ' + x.name})))];
  $('offSetBox').hidden = !off.length;
  $('offSetHead').textContent = `Removed (${off.length})`;
  $('offSetList').innerHTML = off.map(x => `<li class="row-item off"><span class="n"></span><span><span class="t">${esc(x.t)}</span><span class="a">${esc(x.a)}</span></span><button class="btn" data-back="${esc(x.key)}">Put back</button></li>`).join('');
}

/* ---------- Settings ---------- */
function fmtTime(ms) { return ms ? new Date(ms).toLocaleString([], {month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'}) : 'never'; }
function renderSettings() {
  const m = M();
  $('syncStatus').textContent = S.keyRec
    ? `Unlocked. ${S.songs.length} songs and ${S.sets.length} sets on this device, updated ${fmtTime(m.libUpdated)}.`
    : 'Locked. Your charts are not on this device yet.';
  $('unlockBox').hidden = !!S.keyRec;
  $('syncBtn').hidden = !S.keyRec;
  $('markStatus').textContent = !m.prToken ? 'Marks stay on this device until you paste your sync key.'
    : MS.state || (m.prDirty ? 'Changes waiting to go up.' : `In sync, last checked ${fmtTime(m.prAt)}.`);
  $('markKeyBox').hidden = !!m.prToken && !/key/.test(MS.state);
  $('markSync').hidden = !m.prToken;
  $('theme').value = m.theme;
  $('fontSize').innerHTML = [16, 18, 20, 22, 24, 26, 28, 32, 36, 40].map(n => `<option value="${n}" ${+m.fontSize === n ? 'selected' : ''}>${n}</option>`).join('');
  $('keepAwake').checked = !!m.keepAwake;
  $('ciBars').value = String(m.ciBars);
  $('ciSound').checked = !!m.ciSound;
  $('ver').textContent = `GuitarPal ${APP_VERSION}`;
}

/* ---------- Tabs ---------- */
function show(tab) {
  if (tab !== 'song') S.edit = S.editSets = false;
  S.tab = tab;
  for (const v of ['gig', 'practice', 'library', 'sets', 'settings', 'song']) $('v-' + v).hidden = v !== tab;
  $('top').hidden = tab === 'song';
  document.querySelectorAll('.tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
  if (tab !== 'song') { releaseWake(); stopCount(); closeShapes(); }
  ({gig: renderGig, practice: renderPractice, library: renderLibrary, sets: renderSets, settings: renderSettings}[tab] || (() => {}))();
  window.scrollTo(0, 0);
}

/* ---------- Page up / down ---------- */
// One screen = what shows between the sticky bar on top and the pager, less a little overlap so you keep your place.
function pageBy(dir) {
  const bar = S.tab === 'song' ? document.querySelector('.pbar') : $('top');
  const seen = innerHeight - bar.offsetHeight - document.querySelector('.pager').offsetHeight;
  window.scrollBy(0, dir * Math.max(120, seen - 48));
}
function pagerState() {
  const max = document.documentElement.scrollHeight - innerHeight;
  $('pgUp').disabled = scrollY <= 1; $('pgDown').disabled = scrollY >= max - 1;
}

/* ---------- Song view ---------- */
function applyTheme() {
  document.documentElement.dataset.theme = M().theme;
  document.documentElement.style.setProperty('--cfs', M().fontSize + 'px');
}
// ctxBands: which band's version each song in ctx is, when the list mixes bands.
function openSong(id, ctx, idx, kind, ctxBands) {
  if (ctx) { S.ctx = ctx; S.ctxIdx = idx; S.ctxKind = kind; S.ctxBands = ctxBands || null; }
  S.cur = id; S.songBand = ctxBands ? ctxBands[idx] : '';
  if (S.tab !== 'song') { S.returnTo = S.tab; S.returnY = window.scrollY; }
  show('song');
  renderSong();
  requestWake();
}
function views(s) {
  const v = [];
  if (s.board) v.push(['board', 'Board']);
  (s.parts || []).forEach((p, i) => v.push(['part:' + (p.id || i), p.name || 'Part']));
  if (s.lyrics) v.push(['lyrics', 'Lyrics']);
  if (s.chart) v.push(['text', 'Notes']);
  if ((s.pages || []).length) v.push(['pages', 'PDF']);
  return v;
}
// Links out of a chart. Ultimate Guitar and YouTube are searches built from the title and artist, so every song has them.
// song.links = [{label, url}] adds direct ones, such as a lesson video.
function linksHTML(s) {
  const q = encodeURIComponent(`${s.title} ${String(s.artist || '').split(/ \/ | \(/)[0]}`.trim());
  const links = [...(s.links || []).filter(l => /^https:\/\//.test(l.url)),
    {label: 'Ultimate Guitar', url: `https://www.ultimate-guitar.com/search.php?search_type=title&value=${q}`},
    {label: 'YouTube lessons', url: `https://www.youtube.com/results?search_query=${q}%20guitar%20lesson`}];
  return links.map((l, i) => `<a class="chip ${i < links.length - 2 ? 'pick' : ''}" href="${esc(l.url)}" target="_blank" rel="noopener">${esc(l.label)} &#8599;</a>`).join('');
}
function navTargets() {
  const {ctx, ctxIdx, cur} = S;
  if (!ctx.length) return [null, null];
  if (ctx[ctxIdx] === cur) return [ctx[ctxIdx - 1] || null, ctx[ctxIdx + 1] || null];
  return [ctx[ctxIdx] || null, ctx[ctxIdx + 1] || ctx[0] || null]; // audible: back to where we were, or on to the next
}
async function renderSong() {
  const raw = byId(S.cur); if (!raw) return show('gig');
  const s = E(raw), band = bandOf(raw), bands = (raw.bands || []).filter(b => b === band || !isOff(raw, b));
  const k = (M().tr || {})[s.id] || 0;
  $('sTitle').textContent = s.title;
  $('sSub').textContent = [s.artist, bands.length > 1 ? '' : bands[0]].filter(Boolean).join(' · ');
  // In more than one band: chips to flip between each band's version of the song.
  $('sBands').hidden = bands.length < 2;
  $('sBands').innerHTML = bands.length < 2 ? '' : bands.map(b => `<button class="chip ${b === band ? 'on' : ''}" data-band="${esc(b)}">${esc(b)}</button>`).join('')
    + `<span class="muted small">${raw.perBand && Object.keys(raw.perBand).length ? 'Tap a band for its key and notes.' : 'Same chart in both for now.'}</span>`;
  $('sStart').textContent = s.start || '';
  const key = trKey(s.key || '', k);
  $('sKey').innerHTML = key ? `${esc(key)}${s.capo ? `<small>Capo ${esc(s.capo)}</small>` : ''}${k ? `<small>(${k > 0 ? '+' : ''}${k})</small>` : ''}` : (s.capo ? `<small>Capo ${esc(s.capo)}</small>` : '');
  $('sKey').hidden = !key && !s.capo;
  const bpm = songBpm(s);
  const approx = s.tempoApprox && !(M().bpm || {})[s.id];
  $('sTempo').textContent = bpm ? `♩ ${approx ? '~' : ''}${bpm}` : 'Tap tempo';
  $('sTempo').classList.toggle('unset', !bpm);
  TAP.times = [];
  $('sFeel').textContent = [s.feel, s.meter && s.meter !== 4 ? `${s.meter}/4` : ''].filter(Boolean).join(' · ');
  const st = stOf(raw);
  $('sStatus').className = 'pill big ' + st; $('sStatus').textContent = STATUS_LABEL[st];
  $('stPick').hidden = true; $('prPick').hidden = true;
  $('prNote').value = (prOf(raw) || {}).note || '';
  $('stPick').innerHTML = STATUSES.map(x => `<button class="chip stc-${x} ${x === st ? 'on' : ''}" data-st="${x}">${STATUS_LABEL[x]}</button>`).join('') + '<span class="muted small">Sight-read and Memorized count as live-ready.</span>';
  $('tVal').textContent = k ? (k > 0 ? '+' : '') + k : '0';
  $('sNotes').textContent = s.notes || '';
  $('sLinks').innerHTML = linksHTML(s);
  $('toneBtn').hidden = !s.tone; $('sTone').hidden = true; $('sTone').textContent = s.tone || '';
  const vs = views(s);
  let v = (M().view || {})[s.id];
  if (!vs.some(x => x[0] === v)) v = vs.length ? vs[0][0] : '';
  $('viewSeg').innerHTML = vs.length > 1 ? vs.map(([id, label]) => `<button data-view="${id}" class="${id === v ? 'on' : ''}">${label}</button>`).join('') : '';
  S.urls.forEach(u => URL.revokeObjectURL(u)); S.urls = [];
  if (v === 'board') $('sBody').innerHTML = renderBoard(s.board, k);
  else if (v.startsWith('part:')) $('sBody').innerHTML = renderPart((s.parts || []).find((p, i) => String(p.id || i) === v.slice(5)), k);
  else if (v === 'lyrics') $('sBody').innerHTML = renderLyrics(s.lyrics, k);
  else if (v === 'text') $('sBody').innerHTML = renderLyrics(s.chart, k);
  else if (v === 'pages') {
    $('sBody').innerHTML = '<div class="pages"></div>';
    const box = $('sBody').firstChild;
    for (const pid of s.pages) {
      const img = await DB.get('images', pid);
      if (!img || S.cur !== s.id) continue;
      const u = URL.createObjectURL(img.blob); S.urls.push(u);
      box.insertAdjacentHTML('beforeend', `<img src="${u}" alt="">`);
    }
  } else $('sBody').innerHTML = `<p class="empty">Chart not loaded yet.${s.key ? ` Key ${esc(s.key)}${s.capo ? ', capo ' + esc(s.capo) : ''}.` : ''}</p>`;
  renderMarks();
  RM.armed = '';
  const inSet = S.ctxKind === 'set' && setSongIds(curSet()).includes(s.id) ? curSet() : null;
  $('rmSetBtn').hidden = !inSet;
  $('rmSetBtn').textContent = inSet ? `Take out of ${inSet.name}` : '';
  $('rmBtn').hidden = !band;
  $('rmBtn').textContent = isOff(raw, band) ? `Put back in ${band}` : `Remove from ${band}`;
  $('rmNote').textContent = isOff(raw, band) ? `You removed this from ${band}. It still shows here because it's in this set.` : '';
  const [p, n] = navTargets();
  $('sPrev').disabled = !p; $('sNext').disabled = !n;
  $('sPrevName').textContent = p ? byId(p).title : '';
  $('sNextName').textContent = n ? byId(n).title : '';
  const inCtx = S.ctx[S.ctxIdx] === S.cur;
  $('sPos').textContent = !S.ctx.length ? '' : inCtx ? `${S.ctxIdx + 1} / ${S.ctx.length}` : 'Audible';
  window.scrollTo(0, 0);
}
function step(dir) {
  const [p, n] = navTargets();
  const target = dir < 0 ? p : n;
  if (!target) return;
  // index math, not indexOf: a song can be in a set twice
  const inCtx = S.ctx[S.ctxIdx] === S.cur;
  S.ctxIdx = inCtx ? S.ctxIdx + dir : (dir < 0 ? S.ctxIdx : (S.ctx[S.ctxIdx + 1] ? S.ctxIdx + 1 : 0));
  if (S.ctx[S.ctxIdx] !== target) S.ctxIdx = S.ctx.indexOf(target);
  S.cur = target; S.songBand = S.ctxBands ? S.ctxBands[S.ctxIdx] || '' : '';
  stopCount();
  renderSong();
}

/* ---------- Chord shapes pop-up ----------
  Tap a chord on a Board or Notes chart (or the Shapes button) to see small voicings for it.
  Tap a shape to make it yours for that chord: it gets a star, shows first next time,
  and the next chord you open is sorted by how close it is to that spot on the neck. */
const SH = {name: '', anchor: null};
function songChords(s, k) {
  const out = [], add = n => { const c = CH.parse(trChord(n, k)); if (c && !out.includes(c.name)) out.push(c.name); };
  if (s.board) for (const sec of parseBoard(s.board).secs) for (const l of sec.lines) for (const t of (l.toks || [])) if (t.type === 'ch' && !/^(N\.?C\.?|%|-)$/i.test(t.name)) add(t.name);
  for (const text of [s.lyrics, s.chart]) if (text) for (const line of text.split('\n')) if (isChordLine(line)) for (const tok of line.trim().split(/\s+/)) { const b = tok.replace(/^\|+|\|+$/g, ''); if (b && CHORD_RE.test(b)) add(b); }
  for (const n of (Array.isArray(s.chords) ? s.chords : String(s.chords || '').split(/[\s,]+/))) if (n) add(n);
  return out;
}
function openShapes(name) {
  SH.name = name || '';
  const fav = (M().shapes || {})[SH.name];
  if (fav) { const r = CH.shapes(SH.name), v = r && r.list.find(x => x.id === fav); if (v) SH.anchor = {mid: v.mid, set: v.set}; }
  $('shapes').hidden = false;
  $('shq').value = '';
  renderShapes();
  $('shBox').scrollTop = 0;
}
function closeShapes() { $('shapes').hidden = true; $('shq').blur(); }
function renderShapes() {
  const s0 = byId(S.cur), s = s0 && E(s0), k = s ? ((M().tr || {})[s.id] || 0) : 0;
  const chips = s ? songChords(s, k) : [];
  $('shSong').innerHTML = chips.map(n => `<button class="chip ${n === SH.name ? 'on' : ''}" data-ch="${esc(n)}">${esc(n)}</button>`).join('');
  $('shSongWrap').hidden = !chips.length;
  const r = SH.name ? CH.shapes(SH.name) : null;
  if (!r) {
    $('shName').textContent = SH.name ? SH.name + '?' : 'Chord shapes';
    $('shSpell').textContent = SH.name ? "Can't read that chord. Try something like Cm7, F9 or Ebmaj7." : (chips.length ? 'Pick a chord from this song, or type one.' : 'Type a chord, like Cm7 or F9.');
    $('shSets').innerHTML = ''; $('shNear').hidden = true; $('shGrid').innerHTML = '';
    return;
  }
  const c = r.chord, set = M().shapeSet || 'all', fav = (M().shapes || {})[SH.name];
  $('shName').textContent = c.name;
  $('shSpell').textContent = c.spell + (c.exact ? '' : ` · shown as ${c.shown}`) + (c.bass ? ` · ${c.bass} in the bass is the bass player's` : '');
  $('shSets').innerHTML = [{id: 'all', label: 'All'}, ...CH.SETS].map(x => `<button class="chip ${x.id === set ? 'on' : ''}" data-set="${x.id}">${x.label}</button>`).join('');
  let list = r.list.filter(v => set === 'all' || v.set === set);
  list = CH.near(list, SH.anchor);
  const f = list.find(v => v.id === fav);
  if (f) list = [f, ...list.filter(v => v !== f)];
  $('shNear').hidden = !SH.anchor;
  if (SH.anchor) $('shNearTxt').textContent = `Closest to fret ${Math.round(SH.anchor.mid)} first`;
  $('shGrid').innerHTML = list.map(v => `<button class="shape ${v.id === fav ? 'fav' : ''}" data-shape="${v.id}">${CH.diagram(v)}<span class="shape-t">${v.id === fav ? '★ Mine' : esc(v.tag || CH.SETS.find(x => x.id === v.set).label)}</span></button>`).join('')
    || '<p class="empty">No small shape on these strings. Try All.</p>';
}
async function pickShape(id) {
  const r = CH.shapes(SH.name), v = r && r.list.find(x => x.id === id); if (!v) return;
  const m = {...(M().shapes || {})};
  if (m[SH.name] === id) { delete m[SH.name]; SH.anchor = null; }
  else { m[SH.name] = id; SH.anchor = {mid: v.mid, set: v.set}; }
  M().shapes = m; await saveMeta(); renderShapes();
}

const RM = {armed: ''}; // Remove on a chart takes two taps

/* ---------- Finder ---------- */
function openFinder() {
  $('finder').hidden = false; $('fq').value = ''; renderFinder();
  $('fq').focus(); // synchronous, so iOS opens the keyboard inside the tap
}
function closeFinder() { $('finder').hidden = true; $('fq').blur(); }
function renderFinder() {
  const q = $('fq').value;
  const setIds = S.ctxKind === 'set' ? S.ctx : [];
  const list = searchSongs(S.songs.filter(s => inBook(s) || setIds.includes(s.id)), q);
  const ordered = q ? list : [...list.filter(s => setIds.includes(s.id)).sort((a, b) => setIds.indexOf(a.id) - setIds.indexOf(b.id)), ...list.filter(s => !setIds.includes(s.id))];
  $('fList').innerHTML = ordered.map((s, i) => songRow(s, setIds.includes(s.id) ? setIds.indexOf(s.id) + 1 : '', s.id === S.cur ? 'cur' : '')).join('') || '<li class="empty">Nothing matches.</li>';
}
function pickFromAnywhere(id) {
  // Picking a song while a set is loaded: if it's in the set, jump there; otherwise it's an audible.
  const set = curSet();
  const ids = setSongIds(set);
  if (ids.includes(id)) return openSong(id, ids, ids.indexOf(id), 'set');
  if (S.ctxKind === 'set' && S.ctx.length) return openSong(id);
  if (ids.length) return openSong(id, ids, -1, 'set');
  openSong(id, [id], 0, 'one');
}

/* ---------- Count-in ---------- */
const CI = {timer: null, ac: null, run: false};
function click(accent) {
  if (!M().ciSound) return;
  try {
    CI.ac = CI.ac || new (window.AudioContext || window.webkitAudioContext)();
    const o = CI.ac.createOscillator(), g = CI.ac.createGain(), t = CI.ac.currentTime;
    o.frequency.value = accent ? 1600 : 1000;
    g.gain.setValueAtTime(0.5, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.06);
    o.connect(g).connect(CI.ac.destination); o.start(t); o.stop(t + 0.07);
  } catch (e) { /* no audio, visual only */ }
}
function songBpm(s) {
  return +((M().bpm || {})[s.id]) || parseFloat(String(s.tempo || '').replace(/[^\d.]/g, '')) || 0;
}
// Songs with no tempo yet: tap the button in time (4+ taps) and it's saved on this device.
const TAP = {times: [], timer: null};
function tapTempo() {
  const now = performance.now(), t = TAP.times;
  if (t.length && now - t[t.length - 1] > 2000) t.length = 0;
  t.push(now);
  clearTimeout(TAP.timer);
  if (t.length < 2) { $('sTempo').textContent = 'Keep tapping'; return; }
  const span = (t[t.length - 1] - t[Math.max(0, t.length - 8)]) / (Math.min(t.length, 8) - 1);
  const bpm = Math.round(60000 / span);
  $('sTempo').textContent = `♩ ${bpm} ·`;
  if (t.length >= 4) TAP.timer = setTimeout(async () => {
    M().bpm = {...(M().bpm || {}), [S.cur]: bpm}; await saveMeta();
    toast(`Saved ♩ ${bpm} on this device. Tell Claude to put it on your other one.`);
    renderSong();
  }, 1500);
}
function startCount(continuous) {
  const s0 = byId(S.cur); if (!s0) return;
  const s = E(s0), bpm = songBpm(s); if (!bpm) return;
  stopCount();
  const meter = +s.meter || 4, bars = continuous ? Infinity : +M().ciBars || 2, total = bars * meter, ms = 60000 / bpm;
  if (M().ciSound && !CI.ac) { try { CI.ac = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) {} }
  CI.run = true; $('countin').hidden = false;
  let n = 0; const t0 = performance.now();
  const tick = () => {
    if (!CI.run) return;
    const beat = n % meter + 1, bar = Math.floor(n / meter) + 1;
    const el = $('ciNum');
    el.textContent = beat; el.className = beat === 1 ? 'one' : '';
    void el.offsetWidth; el.classList.add('flash');
    $('ciSub').textContent = continuous ? `♩ ${bpm} · practice · tap to stop` : `♩ ${bpm} · bar ${bar} of ${bars}`;
    click(beat === 1);
    n++;
    if (n >= total) { CI.timer = setTimeout(stopCount, ms * 0.85); return; }
    CI.timer = setTimeout(tick, t0 + n * ms - performance.now());
  };
  tick();
}
function stopCount() { CI.run = false; clearTimeout(CI.timer); $('countin').hidden = true; }

/* ---------- Wake lock ---------- */
async function requestWake() {
  if (!M().keepAwake || !('wakeLock' in navigator) || S.wake) return;
  try { S.wake = await navigator.wakeLock.request('screen'); S.wake.addEventListener('release', () => { S.wake = null; }); } catch (e) { S.wake = null; }
}
function releaseWake() { if (S.wake) { S.wake.release().catch(() => {}); S.wake = null; } }
let lastSync = 0;
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  if (S.tab === 'song') requestWake();
  syncMarks(false);
  if (Date.now() - lastSync > 60000) sync(false); // reopening the app checks for new songs
});

/* ---------- Encrypted sync ---------- */
const b64d = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
async function deriveKey(pass, salt, iter) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(pass.trim()), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({name: 'PBKDF2', salt: b64d(salt), iterations: iter, hash: 'SHA-256'}, base, {name: 'AES-GCM', length: 256}, false, ['decrypt']);
}
async function fetchLib() {
  const r = await fetch(LIB_URL + '?t=' + Date.now(), {cache: 'no-store'});
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}
async function decryptLib(file, key) {
  const pt = await crypto.subtle.decrypt({name: 'AES-GCM', iv: b64d(file.iv)}, key, b64d(file.ct));
  return JSON.parse(new TextDecoder().decode(pt));
}
async function applyLib(lib, updated) {
  const images = [];
  for (const im of lib.images || []) images.push({id: im.id, blob: await (await fetch(im.data)).blob()});
  await DB.replace('images', images);
  await DB.replace('songs', lib.songs || []);
  await DB.replace('sets', lib.sets || []);
  S.songs = lib.songs || []; S.sets = lib.sets || [];
  M().libUpdated = updated;
  if (M().currentSet && !S.sets.some(x => x.id === M().currentSet)) M().currentSet = '';
  if (!M().currentSet && lib.tonight) M().currentSet = lib.tonight;
  await saveMeta();
}
function dot(state) { $('syncDot').className = 'syncdot ' + state; }
let syncing = false;
async function sync(manual) {
  if (!S.keyRec || syncing) return;
  if (!navigator.onLine) { dot('off'); if (manual) toast('Offline. Using the songs on this device.'); return; }
  syncing = true; lastSync = Date.now(); dot('busy');
  try {
    const file = await fetchLib();
    if (file.salt !== S.keyRec.salt) { // passphrase was changed: ask again
      S.keyRec = null; await DB.put('meta', {k: 'key', none: true});
      dot('err'); toast('Songbook passphrase changed. Unlock again in settings.');
      return;
    }
    if (file.updated > (M().libUpdated || 0)) {
      const lib = await decryptLib(file, S.keyRec.key);
      await applyLib(lib, file.updated);
      toast(`Songbook updated: ${S.songs.length} songs`);
      if (S.tab === 'song') renderSong(); else show(S.tab);
    } else if (manual) toast('Already up to date');
    dot('ok');
  } catch (e) {
    dot('err'); if (manual) toast('Could not reach the songbook. Using what is on this device.');
  } finally { syncing = false; if (S.tab === 'settings') renderSettings(); }
}
async function unlock() {
  const pass = $('pass').value;
  if (!pass.trim()) return;
  $('unlockBtn').disabled = true; $('unlockBtn').textContent = 'Unlocking';
  try {
    const file = await fetchLib();
    const key = await deriveKey(pass, file.salt, file.iter);
    let lib;
    try { lib = await decryptLib(file, key); } catch (e) { toast('That passphrase did not work'); return; }
    S.keyRec = {k: 'key', key, salt: file.salt};
    try { await DB.put('meta', S.keyRec); } catch (e) { toast('Unlocked for now, but this browser would not save the key'); }
    await applyLib(lib, file.updated);
    $('pass').value = '';
    dot('ok');
    toast(`Unlocked: ${S.songs.length} songs`);
    show('gig');
  } catch (e) {
    toast(navigator.onLine ? 'Could not load the songbook. Try again.' : 'Connect to WiFi once to unlock.');
  } finally { $('unlockBtn').disabled = false; $('unlockBtn').textContent = 'Unlock'; }
}

/* ---------- Marks sync ----------
  Practice marks, status changes and removed songs go both ways between Tom's devices through one file in a private
  GitHub repo. The key (a token that opens only that repo) is pasted once per device and never leaves it.
  Every entry carries the time it changed; the newest one wins, entry by entry. Offline changes wait here. */
const MARKS_URL = 'https://api.github.com/repos/TDiBella-Personal/guitarpal-marks/contents/marks.json';
const MS = {timer: null, busy: false, again: false, state: ''};
const newer = (a = {}, b = {}) => { const o = {...a}; for (const k in b) if (!o[k] || (b[k].at || 0) > (o[k].at || 0)) o[k] = b[k]; return o; };
const canon = o => JSON.stringify(Object.keys(o || {}).sort().map(k => { const v = o[k]; return [k, Object.keys(v).sort().map(x => [x, v[x]])]; }));
const b64e = s => { let o = ''; for (const c of new TextEncoder().encode(s)) o += String.fromCharCode(c); return btoa(o); };
function marksChanged() {
  M().prDirty = true;
  clearTimeout(MS.timer); MS.timer = setTimeout(() => syncMarks(false), 2500);
}
async function syncMarks(manual) {
  const token = M().prToken;
  if (!token) return;
  if (MS.busy) { MS.again = true; return; }
  if (!navigator.onLine) { if (manual) toast('Offline. Your marks will go up when you are back on WiFi.'); return; }
  MS.busy = true;
  const headers = {Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json'};
  try {
    for (let tries = 0; ; tries++) {
      const r = await fetch(MARKS_URL + '?t=' + Date.now(), {headers, cache: 'no-store'});
      if (r.status === 401 || r.status === 403) throw new Error('key');
      let sha, far = {};
      if (r.ok) { const f = await r.json(); sha = f.sha; far = JSON.parse(new TextDecoder().decode(b64d(f.content.replace(/\s/g, '')))); }
      else if (r.status !== 404) throw new Error('HTTP ' + r.status);
      // Read this device's marks after the download, so a tap made meanwhile is included.
      const pr = newer(M().pr, far.pr), st = newer(M().st, far.st), rm = newer(M().rm, far.rm);
      const pulled = canon(pr) !== canon(M().pr) || canon(st) !== canon(M().st) || canon(rm) !== canon(M().rm);
      M().pr = pr; M().st = st; M().rm = rm; M().prDirty = false;
      if (pulled) refreshMarks();
      // No file yet, or a key that can't see the repo: both answer 404. Saving tells them apart.
      if (!sha || canon(pr) !== canon(far.pr) || canon(st) !== canon(far.st) || canon(rm) !== canon(far.rm)) {
        const body = JSON.stringify({message: 'Practice marks', content: b64e(JSON.stringify({pr, st, rm}, null, 1)), ...(sha ? {sha} : {})});
        const w = await fetch(MARKS_URL, {method: 'PUT', headers: {...headers, 'Content-Type': 'application/json'}, body});
        if (!w.ok) {
          M().prDirty = true;
          if ((w.status === 409 || w.status === 422) && tries < 4) continue; // another device saved first: merge again
          throw new Error([401, 403, 404].includes(w.status) ? 'key' : 'HTTP ' + w.status);
        }
      }
      break;
    }
    M().prAt = Date.now(); MS.state = '';
    if (manual) toast('Practice marks are in sync');
  } catch (e) {
    MS.state = e.message === 'key' ? 'GitHub did not accept the key on this device. Paste a new one.' : 'Could not reach your marks. They are safe here and will retry.';
    if (manual) toast(MS.state);
  } finally {
    MS.busy = false; await saveMeta();
    if (S.tab === 'settings') renderSettings();
    if (MS.again) { MS.again = false; marksChanged(); }
  }
}
// Marks that came in from another device: update what's on screen without losing your place or a note being typed.
function refreshMarks() {
  if (S.tab === 'song') {
    const raw = byId(S.cur); if (!raw) return;
    const st = stOf(raw);
    $('sStatus').className = 'pill big ' + st; $('sStatus').textContent = STATUS_LABEL[st];
    if (document.activeElement !== $('prNote')) $('prNote').value = (prOf(raw) || {}).note || '';
    renderMarks();
  } else if (S.tab === 'gig') renderGig(); else if (S.tab === 'practice') renderPractice(); else if (S.tab === 'library') renderLibrary(); else if (S.tab === 'sets') renderSets();
}

/* ---------- Toast ---------- */
let toastT;
function toast(msg) { const t = $('toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => { t.hidden = true; }, 2600); }

/* ---------- Events ---------- */
function wire() {
  document.querySelectorAll('.tabs button').forEach(b => b.onclick = () => show(b.dataset.tab));
  document.addEventListener('click', e => { const g = e.target.closest('[data-go]'); if (g) show(g.dataset.go); });
  // Gig
  $('gq').addEventListener('input', () => { S.gq = $('gq').value; renderGig(); });
  $('gq').addEventListener('keydown', e => { if (e.key === 'Enter') { const r = document.querySelector('#v-gig .row-item[data-id]'); if (r) r.click(); } });
  $('setPick').onchange = async () => { M().currentSet = $('setPick').value; S.ctx = []; S.ctxIdx = -1; await saveMeta(); renderGig(); };
  $('gigSet').onclick = e => {
    const r = e.target.closest('.row-item[data-id]'); if (!r) return;
    const ids = setSongIds(curSet());
    openSong(r.dataset.id, ids, r.dataset.si !== undefined ? +r.dataset.si : ids.indexOf(r.dataset.id), 'set'); // data-si: a song can be in a set twice
  };
  $('gigRest').onclick = e => {
    const r = e.target.closest('.row-item[data-id]'); if (!r) return;
    if (curSet()) pickFromAnywhere(r.dataset.id);
    else { const ids = [...$('gigRest').querySelectorAll('[data-id]')].map(x => x.dataset.id); openSong(r.dataset.id, ids, ids.indexOf(r.dataset.id), 'list'); }
  };
  // Library
  $('q').addEventListener('input', () => { S.q = $('q').value; renderLibrary(); });
  $('copyList').onclick = async () => {
    const list = libFiltered();
    try { await navigator.clipboard.writeText(list.map(s => s.title + (s.artist ? ' - ' + s.artist : '')).join('\n')); toast(`Copied ${list.length} songs`); }
    catch { toast('Could not copy the list on this device'); }
  };
  $('sort').onchange = () => { S.sort = $('sort').value; renderLibrary(); };
  $('bandChips').onclick = e => { const b = e.target.closest('[data-band]'); if (b) { S.band = b.dataset.band; renderLibrary(); } };
  $('statusChips').onclick = e => { const b = e.target.closest('[data-status]'); if (b) { S.status = b.dataset.status; renderLibrary(); } };
  $('editList').onclick = () => { S.edit = !S.edit; renderLibrary(); };
  $('offList').onclick = async e => {
    const b = e.target.closest('[data-back]'), s = b && byId(b.dataset.back); if (!s) return;
    await setOff(s, b.dataset.b, false); renderLibrary(); toast(`${s.title} is back in ${b.dataset.b}`);
  };
  $('songList').onclick = async e => {
    const x = e.target.closest('[data-rm]'), rs = x && byId(x.dataset.rm);
    if (rs) { await setOff(rs, x.dataset.b, true); renderLibrary(); toast(`Removed ${rs.title} from ${x.dataset.b}. Undo at the bottom.`); return; }
    if (S.edit) return;
    const r = e.target.closest('.row-item[data-id]'); if (!r) return;
    const ids = libFiltered().map(s => s.id);
    openSong(r.dataset.id, ids, ids.indexOf(r.dataset.id), 'list');
  };
  // Practice
  $('pBands').onclick = async e => {
    const b = e.target.closest('[data-band]'); if (!b) return;
    M().pBand = b.dataset.band; M().pSet = ''; renderPractice(); await saveMeta();
  };
  $('pStages').onclick = e => {
    const b = e.target.closest('[data-stage]'), g = b && $('pg-' + b.dataset.stage); if (!g) return;
    window.scrollTo(0, g.getBoundingClientRect().top + scrollY - $('top').offsetHeight);
  };
  $('pSet').onchange = async () => {
    M().pSet = $('pSet').value;
    renderPractice(); await saveMeta();
  };
  $('pList').onclick = e => {
    const r = e.target.closest('.row-item[data-pi]'); if (!r) return;
    const rows = practiceGroups().groups.flatMap(g => g.rows), i = +r.dataset.pi;
    openSong(rows[i].s.id, rows.map(x => x.s.id), i, 'list', rows.map(x => x.b));
  };
  $('pCopy').onclick = async () => {
    const g = practiceGroups().groups.find(x => x.id === 'marked'); if (!g) return;
    const set = pSet(), all = !set && M().pBand === 'All';
    const lines = g.rows.map(x => `${x.s.title}${all ? ` (${x.b})` : ''}: ${[prText(x.p), x.p.note].filter(Boolean).join(' - ')}`);
    try { await navigator.clipboard.writeText(`${set ? set.name : all ? 'My' : M().pBand} practice list\n${lines.join('\n')}`); toast(`Copied ${lines.length} songs`); }
    catch { toast('Could not copy the list on this device'); }
  };
  // Sets
  $('editSets').onclick = () => { S.editSets = !S.editSets; renderSets(); };
  $('offSetList').onclick = async e => { const b = e.target.closest('[data-back]'); if (b) { await putOff(b.dataset.back, false); renderSets(); toast('It is back'); } };
  $('setList').onclick = async e => {
    const x = e.target.closest('[data-rmset]');
    if (x) {
      if (M().currentSet === x.dataset.rmset) { M().currentSet = ''; S.ctx = []; S.ctxIdx = -1; S.ctxKind = ''; }
      await putOff('set:' + x.dataset.rmset, true); renderSets(); toast('Set removed. Its songs stay. Undo at the bottom.'); return;
    }
    if (S.editSets) return;
    const r = e.target.closest('[data-set]'); if (!r) return;
    M().currentSet = r.dataset.set; S.ctx = []; S.ctxIdx = -1; await saveMeta();
    show('gig');
  };
  // Settings
  $('unlockBtn').onclick = unlock;
  $('pass').addEventListener('keydown', e => { if (e.key === 'Enter') unlock(); });
  $('syncBtn').onclick = () => sync(true);
  $('markSave').onclick = async () => {
    const v = $('markKey').value.trim(); if (!v) return;
    M().prToken = v; MS.state = ''; $('markKey').value = ''; await saveMeta();
    await syncMarks(true); renderSettings();
  };
  $('markSync').onclick = () => syncMarks(true);
  const pref = (id, key, conv = v => v) => { $(id).onchange = async () => { M()[key] = conv($(id).type === 'checkbox' ? $(id).checked : $(id).value); await saveMeta(); applyTheme(); }; };
  pref('theme', 'theme'); pref('fontSize', 'fontSize', Number); pref('keepAwake', 'keepAwake'); pref('ciBars', 'ciBars', Number); pref('ciSound', 'ciSound');
  // Song
  $('songBack').onclick = () => { show(S.returnTo || 'gig'); window.scrollTo(0, S.returnY || 0); }; // back to the spot in the list you left
  $('findBtn').onclick = openFinder;
  $('sPrev').onclick = () => step(-1);
  $('sNext').onclick = () => step(1);
  $('viewSeg').onclick = async e => {
    const b = e.target.closest('[data-view]'); if (!b) return;
    M().view = {...M().view, [S.cur]: b.dataset.view}; await saveMeta(); renderSong();
  };
  const tr = async d => { const t = {...M().tr}; t[S.cur] = (((t[S.cur] || 0) + d + 17) % 12) - 5; if (!t[S.cur]) delete t[S.cur]; M().tr = t; await saveMeta(); renderSong(); };
  $('tUp').onclick = () => tr(1); $('tDown').onclick = () => tr(-1);
  const fs = async d => { M().fontSize = Math.max(14, Math.min(48, +M().fontSize + d)); await saveMeta(); applyTheme(); };
  $('fUp').onclick = () => fs(2); $('fDown').onclick = () => fs(-2);
  $('toneBtn').onclick = () => { $('sTone').hidden = !$('sTone').hidden; };
  // Status: tap the pill on a chart to change it on this device
  $('gigChips').onclick = e => { const b = e.target.closest('[data-status]'); if (b) { S.gStatus = b.dataset.status; renderGig(); } };
  $('sStatus').onclick = () => { $('stPick').hidden = !$('stPick').hidden; $('prPick').hidden = true; };
  // Work on: mark the whole song or single sections, for the band shown
  $('sPrac').onclick = () => { $('prPick').hidden = !$('prPick').hidden; $('stPick').hidden = true; };
  $('prChips').onclick = async e => {
    const b = e.target.closest('.chip'), s = byId(S.cur); if (!b || !s) return;
    const p = prOf(s) || {}, secs = p.secs || [], x = b.dataset.sec;
    await setPr(s, x === undefined ? {all: !p.all} : {secs: secs.includes(x) ? secs.filter(y => y !== x) : [...secs, x]});
    renderMarks();
  };
  $('prNote').oninput = async () => { const s = byId(S.cur); if (s) { await setPr(s, {note: $('prNote').value}); renderMarks(); } };
  $('prClear').onclick = async () => {
    const s = byId(S.cur); if (!s) return;
    $('prNote').value = ''; await setPr(s, {all: false, secs: [], note: ''}); renderMarks(); $('prPick').hidden = true;
    toast('Off the practice list');
  };
  $('stPick').onclick = async e => {
    const b = e.target.closest('[data-st]'), s = byId(S.cur); if (!b || !s) return;
    const es = E(s).status, base = STATUSES.includes(es) ? es : 'new', m = {...(M().st || {})};
    m[stKey(s)] = {v: b.dataset.st, base, at: Date.now()};
    M().st = m; marksChanged(); await saveMeta(); renderSong();
  };
  $('sBands').onclick = e => { const b = e.target.closest('[data-band]'); if (b) { S.songBand = b.dataset.band; renderSong(); } };
  $('rmBtn').onclick = async () => {
    const s = byId(S.cur); if (!s) return;
    const b = bandOf(s), off = isOff(s, b);
    if (!off && RM.armed !== 'band') { RM.armed = 'band'; $('rmBtn').textContent = `Tap again to remove from ${b}`; return; }
    await setOff(s, b, !off);
    toast(off ? `Back in ${b}` : `Removed from ${b}. Put it back from the Library.`);
    if (off || setSongIds(curSet()).includes(s.id) && S.ctxKind === 'set') renderSong(); else $('songBack').click();
  };
  $('rmSetBtn').onclick = async () => {
    const set = curSet(), id = S.cur; if (!set) return;
    if (RM.armed !== 'set') { RM.armed = 'set'; $('rmSetBtn').textContent = 'Tap again to take it out'; return; }
    await putOff(`in:${set.id}|${id}`, true);
    S.ctx = []; S.ctxIdx = -1; S.ctxKind = '';
    toast('Out of this set. Put it back from Sets.'); $('songBack').click();
  };
  // Chord shapes
  $('sBody').addEventListener('click', e => { const c = e.target.closest('[data-ch]'); if (c) openShapes(c.dataset.ch); });
  $('shapesBtn').onclick = () => openShapes('');
  $('shClose').onclick = closeShapes;
  $('shapes').onclick = e => { if (e.target === $('shapes')) closeShapes(); };
  $('shSong').onclick = e => { const c = e.target.closest('[data-ch]'); if (c) openShapes(c.dataset.ch); };
  $('shSets').onclick = async e => { const b = e.target.closest('[data-set]'); if (!b) return; M().shapeSet = b.dataset.set; await saveMeta(); renderShapes(); };
  $('shGrid').onclick = e => { const b = e.target.closest('[data-shape]'); if (b) pickShape(b.dataset.shape); };
  $('shNearClear').onclick = () => { SH.anchor = null; renderShapes(); };
  $('shq').addEventListener('keydown', e => { if (e.key === 'Enter' && $('shq').value.trim()) { const v = $('shq').value.trim(); openShapes(v[0].toUpperCase() + v.slice(1)); } if (e.key === 'Escape') closeShapes(); });
  // Count-in: tap = count-in, press and hold = keep running
  let holdT = null, held = false;
  const tb = $('sTempo');
  const hasBpm = () => { const s = byId(S.cur); return !!(s && songBpm(E(s))); };
  tb.addEventListener('pointerdown', () => { held = false; if (hasBpm()) holdT = setTimeout(() => { held = true; startCount(true); }, 550); else tapTempo(); });
  tb.addEventListener('pointerup', () => { clearTimeout(holdT); if (!held && hasBpm() && !TAP.times.length) startCount(false); });
  tb.addEventListener('pointerleave', () => clearTimeout(holdT));
  tb.addEventListener('contextmenu', e => e.preventDefault());
  $('countin').onclick = stopCount;
  // Finder
  $('fq').addEventListener('input', renderFinder);
  $('fq').addEventListener('keydown', e => { if (e.key === 'Enter') { const r = $('fList').querySelector('[data-id]'); if (r) r.click(); } if (e.key === 'Escape') closeFinder(); });
  $('fClose').onclick = closeFinder;
  $('finder').onclick = e => { if (e.target === $('finder')) closeFinder(); };
  $('fList').onclick = e => { const r = e.target.closest('[data-id]'); if (!r) return; closeFinder(); pickFromAnywhere(r.dataset.id); };
  // Keys (also Bluetooth page-turner pedals)
  document.addEventListener('keydown', e => {
    if (!$('shapes').hidden) { if (e.key === 'Escape') closeShapes(); return; }
    if (S.tab !== 'song' || !$('finder').hidden || /INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName)) return;
    if (e.key === 'ArrowRight') step(1);
    else if (e.key === 'ArrowLeft') step(-1);
    else if (e.key === 'PageDown' || e.key === ' ' || e.key === 'ArrowDown') { e.preventDefault(); pageBy(1); }
    else if (e.key === 'PageUp' || e.key === 'ArrowUp') { e.preventDefault(); pageBy(-1); }
    else if (e.key === '/' || e.key === 'f') { e.preventDefault(); openFinder(); }
    else if (e.key === 'Escape') stopCount();
  });
  $('pgUp').onclick = () => pageBy(-1); $('pgDown').onclick = () => pageBy(1);
  addEventListener('scroll', pagerState, {passive: true});
  new ResizeObserver(pagerState).observe(document.body); addEventListener('resize', pagerState);
  // Swipe between songs
  let sx = 0, sy = 0, st = 0;
  $('v-song').addEventListener('touchstart', e => { const t = e.touches[0]; sx = t.clientX; sy = t.clientY; st = Date.now(); }, {passive: true});
  $('v-song').addEventListener('touchend', e => {
    const t = e.changedTouches[0], dx = t.clientX - sx, dy = t.clientY - sy;
    if (Date.now() - st < 500 && Math.abs(dx) > 110 && Math.abs(dy) < 60) step(dx < 0 ? 1 : -1);
  }, {passive: true});
  addEventListener('online', () => { sync(false); syncMarks(false); });
  addEventListener('offline', () => dot('off'));
}

/* ---------- Boot ---------- */
async function boot() {
  await DB.open();
  const [songs, sets, prefs, keyRec] = await Promise.all([DB.all('songs'), DB.all('sets'), DB.get('meta', 'prefs'), DB.get('meta', 'key')]);
  S.songs = songs || []; S.sets = sets || [];
  S.meta = {...DEFAULTS, ...(prefs || {})};
  S.keyRec = keyRec && keyRec.key ? keyRec : null;
  applyTheme();
  wire();
  show('gig');
  dot(navigator.onLine ? 'busy' : 'off');
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
  if (S.keyRec) sync(false); else dot('off');
  syncMarks(false);
}
boot().catch(e => { document.body.insertAdjacentHTML('afterbegin', `<p style="padding:20px">GuitarPal could not start: ${esc(e.message)}</p>`); });

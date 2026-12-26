/* GuitarPal chord shapes: small voicings (triads, shells, rootless) on the upper strings.
   No chord library: shapes are worked out from the chord's notes, so every chord on a chart gets options.
   Rules: 3 or 4 neighbouring strings, no low E string, reach of 3 frets or less, no open strings (movable). */
'use strict';
const CH = (() => {
  const NAMES_FLAT = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
  const NAMES_SHARP = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const PC = {C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11};
  const OPEN = [4, 9, 2, 7, 11, 4]; // E A D G B E, low to high
  const SEMI = {R: 0, b9: 1, 2: 2, 9: 2, '#9': 3, b3: 3, 3: 4, 4: 5, 11: 5, '#11': 6, b5: 6, 5: 7, '#5': 8, 6: 9, 13: 9, bb7: 9, b7: 10, 7: 11};
  // quality: [all tones, tones a small shape must keep]
  const Q = {
    '': ['R 3 5', 'R 3 5'], m: ['R b3 5', 'R b3 5'], 5: ['R 5', 'R 5'],
    dim: ['R b3 b5', 'R b3 b5'], aug: ['R 3 #5', 'R 3 #5'], sus2: ['R 2 5', 'R 2 5'], sus4: ['R 4 5', 'R 4 5'],
    6: ['R 3 5 6', '3 6'], m6: ['R b3 5 6', 'b3 6'], 69: ['R 3 5 6 9', '3 6 9'],
    7: ['R 3 5 b7', '3 b7'], maj7: ['R 3 5 7', '3 7'], m7: ['R b3 5 b7', 'b3 b7'], mmaj7: ['R b3 5 7', 'b3 7'],
    dim7: ['R b3 b5 bb7', ''], m7b5: ['R b3 b5 b7', 'b3 b5 b7'], '7sus4': ['R 4 5 b7', '4 b7'],
    9: ['R 3 5 b7 9', '3 b7 9'], maj9: ['R 3 5 7 9', '3 7 9'], m9: ['R b3 5 b7 9', 'b3 b7 9'],
    add9: ['R 3 5 9', '3 9'], madd9: ['R b3 5 9', 'b3 9'],
    11: ['R 5 b7 9 11', 'b7 11'], m11: ['R b3 5 b7 11', 'b3 b7 11'],
    13: ['R 3 5 b7 9 13', '3 b7 13'], maj13: ['R 3 5 7 9 13', '3 7 13'],
    '7b9': ['R 3 5 b7 b9', '3 b7 b9'], '7#9': ['R 3 5 b7 #9', '3 b7 #9'],
    '7#5': ['R 3 #5 b7', '3 #5 b7'], '7b5': ['R 3 b5 b7', '3 b5 b7'], '7#5b9': ['R 3 #5 b7 b9', '3 #5 b7'],
    '7#11': ['R 3 5 b7 #11', '3 b7 #11'], 'maj7#11': ['R 3 5 7 #11', '3 7 #11'],
  };
  const ALIAS = {M: '', maj: '', min: 'm', mi: 'm', '-': 'm', sus: 'sus4', 2: 'sus2', 4: 'sus4', '+': 'aug', '°': 'dim', o: 'dim', '°7': 'dim7', o7: 'dim7',
    'ø': 'm7b5', 'ø7': 'm7b5', M7: 'maj7', ma7: 'maj7', 'Δ': 'maj7', '^': 'maj7', '^7': 'maj7', maj: '', min7: 'm7', mi7: 'm7', '-7': 'm7', min9: 'm9', min6: 'm6',
    M9: 'maj9', '6/9': '69', '7sus': '7sus4', '9sus4': '7sus4', '9sus': '7sus4', '7+': '7#5', '+7': '7#5', aug7: '7#5', '7aug': '7#5', '7+5': '7#5', '7-5': '7b5',
    '7-9': '7b9', '7+9': '7#9', mM7: 'mmaj7', 'm(maj7)': 'mmaj7', mMaj7: 'mmaj7', dom7: '7', m7b5: 'm7b5', '7b9#5': '7#5b9', '7alt': '7#5b9', madd2: 'madd9', add2: 'add9', m13: 'm9', '9#11': '7#11', '13b9': '7b9', '7b13': '7#5', '9#5': '7#5'};
  const SETS = [
    {id: 'gbe', label: 'Top 3', strings: [3, 4, 5]},
    {id: 'dgbe', label: 'Top 4', strings: [2, 3, 4, 5]},
    {id: 'dgb', label: 'Middle 3', strings: [2, 3, 4]},
    {id: 'adgb', label: 'Middle 4', strings: [1, 2, 3, 4]},
  ];
  const MAX_FRET = 15, MAX_SPAN = 3;

  function parse(name) {
    const clean = String(name || '').trim().replace(/♯/g, '#').replace(/♭/g, 'b').replace(/^\(|\)\*?$|\*$/g, '');
    const m = clean.match(/^([A-G])([#b]?)(.*?)(?:\/([A-G][#b]?))?$/);
    if (!m) return null;
    const root = (PC[m[1]] + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0) + 12) % 12;
    let q = m[3].replace(/[()\s]/g, ''), exact = true;
    const look = s => (s in Q ? s : s in ALIAS ? ALIAS[s] : null);
    let key = look(q);
    while (key === null && q.length) { q = q.slice(0, -1); exact = false; key = look(q); }
    if (key === null) { key = ''; exact = false; }
    const flat = m[2] === 'b' || (!m[2] && (m[1] === 'F' || /^m(?!aj)|dim|b/.test(key)));
    const names = flat ? NAMES_FLAT : NAMES_SHARP;
    const tones = Q[key][0].split(' ').map(d => ({deg: d, pc: (root + SEMI[d]) % 12}));
    const must = Q[key][1].split(' ').filter(Boolean).map(d => (root + SEMI[d]) % 12);
    return {name: clean, rootName: m[1] + m[2], root, quality: key, exact, shown: m[1] + m[2] + key, bass: m[4] || '', tones, must, names,
      spell: tones.map(t => names[t.pc]).join(' ')};
  }

  const TRIADS = [['', [0, 4, 7]], ['m', [0, 3, 7]], ['dim', [0, 3, 6]], ['aug', [0, 4, 8]]];
  function triadName(pcs, names) {
    for (let r = 0; r < 12; r++) for (const [suf, iv] of TRIADS) if (iv.every(i => pcs.includes((r + i) % 12))) return {root: r, name: names[r] + suf};
    return null;
  }

  function shapes(name) {
    const c = parse(name);
    if (!c) return null;
    const degOf = pc => (c.tones.find(t => t.pc === pc) || {}).deg;
    const out = [], seen = new Set();
    for (const set of SETS) {
      const n = set.strings.length, need = Math.min(n, c.tones.length);
      for (let lo = 1; lo <= MAX_FRET - 1; lo++) {
        // every fret choice inside the window [lo, lo + MAX_SPAN] that includes fret lo
        const opts = set.strings.map(s => { const a = []; for (let f = lo; f <= Math.min(MAX_FRET, lo + MAX_SPAN); f++) if (degOf((OPEN[s] + f) % 12)) a.push(f); return a; });
        if (opts.some(a => !a.length)) continue;
        const walk = (i, acc) => {
          if (i === n) {
            if (!acc.includes(lo)) return;
            const pcs = acc.map((f, j) => (OPEN[set.strings[j]] + f) % 12), uniq = [...new Set(pcs)];
            if (uniq.length < need || !c.must.every(p => uniq.includes(p))) return;
            const frets = [-1, -1, -1, -1, -1, -1];
            set.strings.forEach((s, j) => { frets[s] = acc[j]; });
            const key = frets.join(',');
            if (seen.has(key)) return;
            seen.add(key);
            const hi = Math.max(...acc);
            const fingers = acc.filter(f => f !== lo).length + 1; // lowest fret can be one barre
            if (fingers > 4) return;
            const degs = frets.map((f, s) => (f < 0 ? '' : degOf((OPEN[s] + f) % 12)));
            const tri = uniq.length === 3 ? triadName(uniq, c.names) : null;
            let tag = '';
            if (tri && tri.root !== c.root) tag = tri.name + ' triad';
            else if (!uniq.includes(c.root)) tag = 'no root';
            else if (c.tones.length > 3 && uniq.length === 3) tag = 'shell';
            out.push({frets, degs, set: set.id, lo, hi, span: hi - lo, mid: (lo + hi) / 2, top: degs[set.strings[n - 1]], tag, id: frets.map(f => (f < 0 ? 'x' : f)).join('-')});
          } else for (const f of opts[i]) walk(i + 1, [...acc, f]);
        };
        walk(0, []);
      }
    }
    out.sort((a, b) => a.lo - b.lo || a.span - b.span || SETS.findIndex(s => s.id === a.set) - SETS.findIndex(s => s.id === b.set));
    return {chord: c, list: out};
  }

  // Order for the pop-up: nearest to where the hand already is, same strings first.
  function near(list, anchor) {
    if (!anchor) return list;
    const d = v => Math.abs(v.mid - anchor.mid) + (v.set === anchor.set ? 0 : 1.25) + v.span * 0.1;
    return [...list].sort((a, b) => d(a) - d(b));
  }

  function diagram(v) {
    const W = 106, H = 118, x0 = 14, y0 = 20, dx = 13, dy = 19, rows = 4;
    const first = v.hi - v.lo <= 3 ? v.lo : v.lo;
    let s = `<svg viewBox="0 0 ${W} ${H}" class="cd" aria-hidden="true">`;
    for (let i = 0; i <= rows; i++) s += `<line x1="${x0}" y1="${y0 + i * dy}" x2="${x0 + 5 * dx}" y2="${y0 + i * dy}" class="cd-f"/>`;
    for (let i = 0; i < 6; i++) s += `<line x1="${x0 + i * dx}" y1="${y0}" x2="${x0 + i * dx}" y2="${y0 + rows * dy}" class="cd-s"/>`;
    v.frets.forEach((f, i) => {
      const x = x0 + i * dx;
      if (f < 0) s += `<text x="${x}" y="${y0 - 6}" class="cd-x">×</text>`;
      else {
        const y = y0 + (f - first + 0.5) * dy;
        s += `<circle cx="${x}" cy="${y}" r="5.6" class="${v.degs[i] === 'R' ? 'cd-r' : 'cd-d'}"/>`;
        s += `<text x="${x}" y="${y0 + rows * dy + 14}" class="cd-g">${v.degs[i].replace('b', '♭').replace('#', '♯')}</text>`;
      }
    });
    s += `<text x="${x0 + 5 * dx + 10}" y="${y0 + dy * 0.5 + 4}" class="cd-n">${first}</text>`;
    return s + '</svg>';
  }

  return {parse, shapes, near, diagram, SETS};
})();
if (typeof module !== 'undefined') module.exports = CH;

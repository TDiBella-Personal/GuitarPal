/* Songbook: offline-first personal song manager. Data lives in IndexedDB on the device. */
'use strict';
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const uid = p => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const STATUSES = ['new', 'learning', 'ready'];
const STATUS_LABEL = {new: 'New', learning: 'Learning', ready: 'Ready'};

/* ---------- IndexedDB ---------- */
const DB = {
  db: null,
  open() {
    return new Promise((res, rej) => {
      const r = indexedDB.open('songbook', 1);
      r.onupgradeneeded = () => {
        const d = r.result;
        for (const s of ['songs', 'sets', 'images']) if (!d.objectStoreNames.contains(s)) d.createObjectStore(s, {keyPath: 'id'});
        if (!d.objectStoreNames.contains('meta')) d.createObjectStore('meta', {keyPath: 'k'});
      };
      r.onsuccess = () => { this.db = r.result; res(); };
      r.onerror = () => rej(r.error);
    });
  },
  tx(store, mode, fn) {
    return new Promise((res, rej) => {
      const t = this.db.transaction(store, mode);
      const out = fn(t.objectStore(store));
      t.oncomplete = () => res(out && 'result' in out ? out.result : out);
      t.onerror = () => rej(t.error);
    });
  },
  all(store) { return this.tx(store, 'readonly', s => s.getAll()); },
  get(store, id) { return this.tx(store, 'readonly', s => s.get(id)); },
  put(store, v) { return this.tx(store, 'readwrite', s => { s.put(v); }); },
  del(store, id) { return this.tx(store, 'readwrite', s => { s.delete(id); }); },
  clear(store) { return this.tx(store, 'readwrite', s => { s.clear(); }); },
};

/* ---------- State ---------- */
const S = {
  songs: [], sets: [], meta: {},
  tab: 'songs', band: 'All', status: 'All', q: '', sort: 'az',
  ctx: [], ctxIdx: 0, ctxName: '', returnTo: 'songs',
  curSet: null, setEditing: false,
  editing: null, editPages: [], newImages: [],
  transpose: 0, wake: null,
};
const byId = id => S.songs.find(s => s.id === id);
const prefs = () => S.meta;
async function saveMeta() { await DB.put('meta', {k: 'prefs', ...S.meta}); }

/* ---------- Chords ---------- */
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
const IDX = {C:0,'B#':0,'C#':1,Db:1,D:2,'D#':3,Eb:3,E:4,Fb:4,F:5,'E#':5,'F#':6,Gb:6,G:7,'G#':8,Ab:8,A:9,'A#':10,Bb:10,B:11,Cb:11};
function trNote(n, k) {
  n = n.replace('♯', '#').replace('♭', 'b');
  if (!(n in IDX)) return n;
  return NOTES[(IDX[n] + k + 120) % 12];
}
function trChord(tok, k) {
  if (!k) return tok;
  return tok.replace(/([A-G][#b♯♭]?)/g, (m, r, off, str) => {
    // only transpose roots: start of token (after "(" or "|") or after a slash
    const prev = str[off - 1];
    if (off === 0 || prev === '/' || prev === '(' || prev === '|') return trNote(r, k);
    return m;
  });
}
function trLine(line, k) {
  if (!k) return line;
  let out = '', i = 0;
  const re = /\S+/g; let m;
  while ((m = re.exec(line))) {
    const nt = trChord(m[0], k);
    let pos = m.index;
    if (out.length > pos - 1 && out.length) pos = out.length + 1;
    out = out.padEnd(pos, ' ') + nt;
    i++;
  }
  return out;
}
function trKey(key, k) {
  if (!k || !key) return key;
  return key.replace(/(^|[\s/>(])([A-G][#b♯♭]?)/g, (m, pre, r) => pre + trNote(r, k));
}
function renderChart(text, k) {
  if (!text) return '';
  return text.replace(/\r/g, '').split('\n').map(line => {
    const t = line.trim();
    if (/^#\s*/.test(t)) return `<span class="sh">${esc(t.replace(/^#\s*/, ''))}</span>`;
    if (/^\[[^\]]+\]$/.test(t)) return `<span class="sh">${esc(t.slice(1, -1))}</span>`;
    if (isChordLine(line)) return `<span class="ln cl">${esc(trLine(line, k))}</span>`;
    return `<span class="ln">${esc(line) || ' '}</span>`;
  }).join('');
}

/* ---------- Library list ---------- */
const sortKey = s => (s.title || '').replace(/[()'".]/g, '').replace(/^(the|a|an) /i, '').toLowerCase();
function filtered() {
  const q = S.q.trim().toLowerCase();
  let list = S.songs.filter(s =>
    (S.band === 'All' || (s.bands || []).includes(S.band)) &&
    (S.status === 'All' || s.status === S.status) &&
    (!q || [s.title, s.artist, s.key, (s.tags || []).join(' ')].join(' ').toLowerCase().includes(q)));
  const by = {
    az: (a, b) => sortKey(a).localeCompare(sortKey(b)),
    artist: (a, b) => (a.artist || '').localeCompare(b.artist || '') || sortKey(a).localeCompare(sortKey(b)),
    key: (a, b) => (a.key || '~').localeCompare(b.key || '~') || sortKey(a).localeCompare(sortKey(b)),
    status: (a, b) => STATUSES.indexOf(a.status) - STATUSES.indexOf(b.status) || sortKey(a).localeCompare(sortKey(b)),
    recent: (a, b) => (b.updated || 0) - (a.updated || 0),
  }[S.sort];
  return list.sort(by);
}
function songRow(s, i, extra = '') {
  const bands = (s.bands || []).map(b => `<span class="band">${esc(b)}</span>`).join('');
  return `<li class="row-item" data-id="${s.id}"><span class="n">${i + 1}</span>
    <span><span class="t">${esc(s.title)}</span><span class="a">${esc(s.artist || '')}${s.notes ? ' &middot; ' + esc(s.notes.split('\n')[0]).slice(0, 80) : ''}</span></span>
    <span class="meta">${bands}<span class="pill ${s.status}">${STATUS_LABEL[s.status] || ''}</span>${s.key ? `<span class="key">${esc(s.key)}</span>` : ''}${extra}</span></li>`;
}
function renderChips() {
  const bands = ['All', ...(S.meta.bands || [])];
  $('bandChips').innerHTML = bands.map(b => `<button class="chip ${S.band === b ? 'on' : ''}" data-band="${esc(b)}">${esc(b)}</button>`).join('');
  $('statusChips').innerHTML = ['All', ...STATUSES].map(st => `<button class="chip ${S.status === st ? 'on' : ''}" data-status="${st}">${st === 'All' ? 'Any status' : STATUS_LABEL[st]}</button>`).join('');
}
function renderSongs() {
  renderChips();
  const list = filtered();
  $('count').textContent = `${list.length} of ${S.songs.length} songs`;
  $('songList').innerHTML = list.length ? list.map((s, i) => songRow(s, i)).join('')
    : `<li class="empty">${S.songs.length ? 'No songs match.' : 'No songs yet. Go to Settings and load your library file, or tap + Song.'}</li>`;
}

/* ---------- Views ---------- */
function show(view) {
  for (const v of document.querySelectorAll('.view')) v.hidden = v.id !== 'v-' + view;
  document.querySelector('.top').hidden = view === 'song';
  for (const b of document.querySelectorAll('.tabs button')) b.classList.toggle('on', b.dataset.tab === view || (view === 'set' && b.dataset.tab === 'sets'));
  if (view !== 'song') releaseWake();
  scrollTo(0, 0);
}
function goTab(tab) {
  S.tab = tab;
  if (tab === 'songs') renderSongs();
  if (tab === 'sets') renderSets();
  if (tab === 'settings') renderSettings();
  show(tab);
}

/* ---------- Song (performance) view ---------- */
const imgUrls = new Map();
async function imgUrl(id) {
  if (imgUrls.has(id)) return imgUrls.get(id);
  const rec = await DB.get('images', id);
  if (!rec) return '';
  const u = URL.createObjectURL(rec.blob);
  imgUrls.set(id, u);
  return u;
}
function openSong(ctx, idx, name, returnTo) {
  S.ctx = ctx; S.ctxIdx = idx; S.ctxName = name; S.returnTo = returnTo;
  renderSong();
  show('song');
  requestWake();
}
async function renderSong() {
  const s = byId(S.ctx[S.ctxIdx]);
  if (!s) return;
  S.transpose = s.transpose || 0;
  $('sTitle').textContent = s.title;
  $('sSub').textContent = [s.artist, S.ctxName].filter(Boolean).join(' · ');
  paintChart(s);
  $('sNotes').textContent = s.notes || '';
  $('sToneWrap').hidden = !s.tone;
  $('sTone').textContent = s.tone || '';
  const urls = await Promise.all((s.pages || []).map(imgUrl));
  $('sPages').innerHTML = urls.filter(Boolean).map(u => `<img class="inv" src="${u}" alt="${esc(s.title)} chart page">`).join('');
  const prev = byId(S.ctx[S.ctxIdx - 1]), next = byId(S.ctx[S.ctxIdx + 1]);
  $('sPrev').disabled = !prev; $('sNext').disabled = !next;
  $('sPrevName').textContent = prev ? prev.title : '';
  $('sNextName').textContent = next ? next.title : '';
  $('sPos').textContent = `${S.ctxIdx + 1} / ${S.ctx.length}`;
  scrollTo(0, 0);
}
function paintChart(s) {
  const k = S.transpose;
  $('tVal').textContent = k ? (k > 0 ? '+' : '') + k : '0';
  const facts = [];
  if (s.key) facts.push(`Key<b>${esc(trKey(s.key, k))}</b>${k ? ` <span class="muted">(was ${esc(s.key)})</span>` : ''}`);
  if (s.tempo) facts.push(`Tempo<b>${esc(s.tempo)}</b>`);
  if (s.capo) facts.push(`<b>${esc(s.capo)}</b>`);
  facts.push(`<b class="pill ${s.status}">${STATUS_LABEL[s.status] || ''}</b>`);
  $('sFacts').innerHTML = facts.map(f => `<span>${f}</span>`).join('');
  $('sChart').innerHTML = renderChart(s.chart, k);
  $('sChart').hidden = !s.chart;
  document.documentElement.style.setProperty('--cfs', (S.meta.fontSize || 22) + 'px');
}
async function setTranspose(d) {
  const s = byId(S.ctx[S.ctxIdx]);
  S.transpose = ((S.transpose + d + 17) % 12) - 5; // keep within -5..+6
  s.transpose = S.transpose;
  await DB.put('songs', s);
  paintChart(s);
}
function step(d) {
  const n = S.ctxIdx + d;
  if (n < 0 || n >= S.ctx.length) return;
  S.ctxIdx = n; renderSong();
}
async function requestWake() {
  if (S.meta.keepAwake === false || !('wakeLock' in navigator)) return;
  try { S.wake = await navigator.wakeLock.request('screen'); } catch (e) { S.wake = null; }
}
function releaseWake() { if (S.wake) { S.wake.release().catch(() => {}); S.wake = null; } }
document.addEventListener('visibilitychange', () => { if (!document.hidden && !$('v-song').hidden) requestWake(); });

/* ---------- Sets ---------- */
function renderSets() {
  const sets = [...S.sets].sort((a, b) => (b.updated || 0) - (a.updated || 0));
  $('setList').innerHTML = sets.length ? sets.map(st => `<li class="row-item" data-set="${st.id}"><span class="n">&#9776;</span>
      <span><span class="t">${esc(st.name)}</span><span class="a">${esc(st.band || 'Any band')} &middot; ${st.songIds.length} songs</span></span><span class="meta"></span></li>`).join('')
    : '<li class="empty">No sets yet. Tap + Set to build one.</li>';
}
function openSet(id) {
  S.curSet = S.sets.find(x => x.id === id); S.setEditing = false;
  renderSet(); show('set');
}
function renderSet() {
  const st = S.curSet; if (!st) return;
  st.songIds = st.songIds.filter(byId);
  $('setName').textContent = st.name;
  $('setMeta').textContent = `${st.band || 'Any band'} · ${st.songIds.length} songs`;
  $('editSet').textContent = S.setEditing ? 'Done' : 'Edit';
  $('editSet').classList.toggle('primary', S.setEditing);
  $('playSet').hidden = S.setEditing;
  $('setEditTools').hidden = !S.setEditing;
  $('setSongs').innerHTML = st.songIds.length ? st.songIds.map((id, i) => {
    const s = byId(id);
    const mv = S.setEditing ? `<span class="mv"><button data-up="${i}" ${i ? '' : 'disabled'}>&#9650;</button><button data-down="${i}" ${i < st.songIds.length - 1 ? '' : 'disabled'}>&#9660;</button><button data-rm="${i}">&times;</button></span>` : '';
    return songRow(s, i, mv).replace('data-id=', `data-idx="${i}" data-id=`);
  }).join('') : '<li class="empty">Empty set. Tap Edit, then + Add songs.</li>';
}
async function saveSet() { S.curSet.updated = Date.now(); await DB.put('sets', S.curSet); }

function openPicker() {
  $('pickQ').value = ''; renderPicker(); show('pick');
}
function renderPicker() {
  const q = $('pickQ').value.trim().toLowerCase();
  const st = S.curSet;
  const list = S.songs.filter(s => (!st.band || (s.bands || []).includes(st.band) || q) && (!q || (s.title + ' ' + s.artist).toLowerCase().includes(q)))
    .sort((a, b) => sortKey(a).localeCompare(sortKey(b)));
  $('pickList').innerHTML = list.map((s, i) => {
    const n = st.songIds.filter(x => x === s.id).length;
    return songRow(s, i, n ? '<span class="pill ready">In set</span>' : '');
  }).join('') || '<li class="empty">No songs match. Search to see songs from other bands.</li>';
}

/* ---------- Editor ---------- */
function bandsChecks(sel) {
  $('editBands').innerHTML = (S.meta.bands || []).map(b => `<label><input type="checkbox" value="${esc(b)}" ${sel.includes(b) ? 'checked' : ''}> ${esc(b)}</label>`).join('');
}
function openEditor(song) {
  const s = song || {id: uid('s'), title: '', artist: '', bands: S.band !== 'All' ? [S.band] : [], status: 'new', key: '', tempo: '', capo: '', tags: [], notes: '', tone: '', chart: '', pages: []};
  S.editing = {...s, isNew: !song};
  S.editPages = [...(s.pages || [])]; S.newImages = [];
  const f = $('editForm');
  f.title.value = s.title; f.artist.value = s.artist || ''; f.key.value = s.key || ''; f.tempo.value = s.tempo || ''; f.capo.value = s.capo || '';
  f.tags.value = (s.tags || []).join(', '); f.notes.value = s.notes || ''; f.tone.value = s.tone || ''; f.chart.value = s.chart || '';
  for (const r of f.status) r.checked = r.value === (s.status || 'new');
  bandsChecks(s.bands || []);
  $('editHead').textContent = song ? 'Edit song' : 'New song';
  $('editDelete').hidden = !song;
  renderThumbs();
  show('edit');
}
async function renderThumbs() {
  const urls = await Promise.all(S.editPages.map(async id => {
    const n = S.newImages.find(x => x.id === id);
    return n ? n.url : imgUrl(id);
  }));
  $('editPages').innerHTML = S.editPages.map((id, i) => `<figure><img src="${urls[i]}" alt="Page ${i + 1}"><div class="tb">
    <button type="button" data-pl="${i}" ${i ? '' : 'disabled'}>&lsaquo;</button><button type="button" data-pr="${i}" ${i < S.editPages.length - 1 ? '' : 'disabled'}>&rsaquo;</button><button type="button" data-px="${i}">&times;</button></div></figure>`).join('');
}
async function saveEditor() {
  const f = $('editForm');
  const title = f.title.value.trim();
  if (!title) { toast('Give it a title first.'); f.title.focus(); return; }
  for (const n of S.newImages) if (S.editPages.includes(n.id)) await DB.put('images', {id: n.id, blob: n.blob});
  const old = byId(S.editing.id);
  const removed = (old?.pages || []).filter(p => !S.editPages.includes(p));
  for (const p of removed) await DB.del('images', p);
  const s = {
    id: S.editing.id, title, artist: f.artist.value.trim(), key: f.key.value.trim(), tempo: f.tempo.value.trim(), capo: f.capo.value.trim(),
    bands: [...$('editBands').querySelectorAll('input:checked')].map(i => i.value),
    status: [...f.status].find(r => r.checked)?.value || 'new',
    tags: f.tags.value.split(',').map(t => t.trim()).filter(Boolean),
    notes: f.notes.value.trim(), tone: f.tone.value.trim(), chart: f.chart.value.replace(/\s+$/, ''),
    pages: [...S.editPages], transpose: old?.transpose || 0, updated: Date.now(),
  };
  await DB.put('songs', s);
  if (old) Object.assign(old, s); else S.songs.push(s);
  S.dirty = true;
  toast('Saved');
  if (!$('v-song').hidden || S.editFrom === 'song') { S.editFrom = null; renderSong(); show('song'); requestWake(); }
  else goTab('songs');
}

/* ---------- Backup / restore ---------- */
const blobToDataUrl = b => new Promise(r => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(b); });
async function dataUrlToBlob(u) { return (await fetch(u)).blob(); }
async function exportLib() {
  toast('Building backup...');
  const imgs = await DB.all('images');
  const payload = {app: 'songbook', version: 1, exported: new Date().toISOString(),
    meta: {bands: S.meta.bands}, songs: S.songs, sets: S.sets,
    images: await Promise.all(imgs.map(async i => ({id: i.id, data: await blobToDataUrl(i.blob)})))};
  const d = new Date();
  const name = `songbook-backup-${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}.json`;
  const file = new File([JSON.stringify(payload)], name, {type: 'application/json'});
  if (navigator.canShare && navigator.canShare({files: [file]})) {
    try { await navigator.share({files: [file], title: name}); S.meta.lastBackup = Date.now(); await saveMeta(); renderSettings(); return; }
    catch (e) { if (e.name === 'AbortError') return; }
  }
  const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = name; a.click();
  S.meta.lastBackup = Date.now(); await saveMeta(); renderSettings();
}
async function importLib(file) {
  let data;
  try { data = JSON.parse(await file.text()); } catch (e) { toast("That file isn't a songbook library."); return; }
  if (data.app !== 'songbook' || !Array.isArray(data.songs)) { toast("That file isn't a songbook library."); return; }
  if (S.songs.length && !confirm(`Replace the ${S.songs.length} songs on this device with the ${data.songs.length} in this file?`)) return;
  for (const st of ['songs', 'sets', 'images']) await DB.clear(st);
  imgUrls.forEach(u => URL.revokeObjectURL(u)); imgUrls.clear();
  for (const i of data.images || []) await DB.put('images', {id: i.id, blob: await dataUrlToBlob(i.data)});
  for (const s of data.songs) await DB.put('songs', s);
  for (const s of data.sets || []) await DB.put('sets', s);
  if (data.meta?.bands) S.meta.bands = data.meta.bands;
  await saveMeta();
  await load();
  toast(`Loaded ${data.songs.length} songs`);
  goTab('songs');
}

/* ---------- Settings ---------- */
async function renderSettings() {
  const imgs = (await DB.all('images')).length;
  const lb = S.meta.lastBackup ? new Date(S.meta.lastBackup).toLocaleString() : 'never';
  $('stats').textContent = `${S.songs.length} songs, ${S.sets.length} sets, ${imgs} chart pictures. Last backup: ${lb}.`;
  $('theme').value = S.meta.theme || 'dark';
  $('fontSize').innerHTML = [16, 18, 20, 22, 24, 26, 28, 32, 36].map(n => `<option ${n === (S.meta.fontSize || 22) ? 'selected' : ''}>${n}</option>`).join('');
  $('keepAwake').checked = S.meta.keepAwake !== false;
  $('bandsInput').value = (S.meta.bands || []).join(', ');
  let off = 'Offline support is not available in this browser.';
  if ('serviceWorker' in navigator) {
    const reg = await navigator.serviceWorker.getRegistration();
    off = reg?.active ? 'Ready. The app and your library work with no WiFi.' : 'Not ready yet. Open the app once more with WiFi on.';
  }
  let persist = '';
  if (navigator.storage?.persisted) persist = (await navigator.storage.persisted()) ? ' Storage is protected from cleanup.' : '';
  $('offlineStatus').textContent = off + persist;
}
function applyTheme() { document.documentElement.dataset.theme = S.meta.theme || 'dark'; }

/* ---------- Misc ---------- */
let toastT;
function toast(t) { const el = $('toast'); el.textContent = t; el.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => el.hidden = true, 2200); }
async function load() {
  S.meta = {bands: ['Rhino Down', 'AME', 'Traci duo'], fontSize: 22, theme: 'dark', keepAwake: true, ...(await DB.get('meta', 'prefs') || {})};
  delete S.meta.k;
  S.songs = await DB.all('songs');
  S.sets = await DB.all('sets');
  applyTheme();
}

/* ---------- Events ---------- */
function wire() {
  document.querySelector('.tabs').addEventListener('click', e => { const b = e.target.closest('button'); if (b) goTab(b.dataset.tab); });
  $('q').addEventListener('input', e => { S.q = e.target.value; renderSongs(); });
  $('sort').addEventListener('change', e => { S.sort = e.target.value; renderSongs(); });
  $('bandChips').addEventListener('click', e => { const b = e.target.closest('[data-band]'); if (b) { S.band = b.dataset.band; renderSongs(); } });
  $('statusChips').addEventListener('click', e => { const b = e.target.closest('[data-status]'); if (b) { S.status = b.dataset.status; renderSongs(); } });
  $('songList').addEventListener('click', e => {
    const r = e.target.closest('[data-id]'); if (!r) return;
    const ids = filtered().map(s => s.id);
    openSong(ids, ids.indexOf(r.dataset.id), S.band === 'All' ? 'All songs' : S.band, 'songs');
  });
  $('addSong').onclick = () => { S.editFrom = 'songs'; openEditor(null); };

  // song view
  $('songBack').onclick = () => { if (S.returnTo === 'set') { renderSet(); show('set'); } else goTab('songs'); };
  $('sPrev').onclick = () => step(-1);
  $('sNext').onclick = () => step(1);
  $('tUp').onclick = () => setTranspose(1);
  $('tDown').onclick = () => setTranspose(-1);
  $('fUp').onclick = async () => { S.meta.fontSize = Math.min(44, (S.meta.fontSize || 22) + 2); await saveMeta(); paintChart(byId(S.ctx[S.ctxIdx])); };
  $('fDown').onclick = async () => { S.meta.fontSize = Math.max(12, (S.meta.fontSize || 22) - 2); await saveMeta(); paintChart(byId(S.ctx[S.ctxIdx])); };
  $('songEdit').onclick = () => { S.editFrom = 'song'; openEditor(byId(S.ctx[S.ctxIdx])); };
  document.addEventListener('keydown', e => {
    if ($('v-song').hidden || /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName)) return;
    if (e.key === 'ArrowRight') { step(1); e.preventDefault(); }
    else if (e.key === 'ArrowLeft') { step(-1); e.preventDefault(); }
    else if (e.key === 'PageDown' || e.key === ' ' || e.key === 'ArrowDown') { scrollBy({top: innerHeight * .8, behavior: 'smooth'}); e.preventDefault(); }
    else if (e.key === 'PageUp' || e.key === 'ArrowUp') { scrollBy({top: -innerHeight * .8, behavior: 'smooth'}); e.preventDefault(); }
  });
  let tx = 0, ty = 0, tt = 0;
  $('v-song').addEventListener('touchstart', e => { const t = e.touches[0]; tx = t.clientX; ty = t.clientY; tt = Date.now(); }, {passive: true});
  $('v-song').addEventListener('touchend', e => {
    const t = e.changedTouches[0], dx = t.clientX - tx, dy = t.clientY - ty;
    if (Date.now() - tt < 500 && Math.abs(dx) > 110 && Math.abs(dx) > Math.abs(dy) * 2.5) step(dx < 0 ? 1 : -1);
  }, {passive: true});

  // sets
  $('addSet').onclick = async () => {
    const name = prompt('Name the set (e.g. "Rhino Down - Fork & Ale 1/13")'); if (!name) return;
    const band = S.meta.bands.length ? prompt(`Which band? (${S.meta.bands.join(', ')}, or leave blank)`, S.band !== 'All' ? S.band : '') : '';
    const st = {id: uid('set'), name: name.trim(), band: (S.meta.bands.find(b => b.toLowerCase() === (band || '').trim().toLowerCase()) || ''), songIds: [], updated: Date.now()};
    S.sets.push(st); await DB.put('sets', st);
    openSet(st.id); S.setEditing = true; renderSet();
  };
  $('setList').addEventListener('click', e => { const r = e.target.closest('[data-set]'); if (r) openSet(r.dataset.set); });
  document.querySelectorAll('[data-back]').forEach(b => b.onclick = () => goTab(b.dataset.back));
  $('editSet').onclick = () => { S.setEditing = !S.setEditing; renderSet(); };
  $('playSet').onclick = () => { if (S.curSet.songIds.length) openSong(S.curSet.songIds, 0, S.curSet.name, 'set'); };
  $('setSongs').addEventListener('click', async e => {
    const st = S.curSet, ids = st.songIds;
    const up = e.target.closest('[data-up]'), dn = e.target.closest('[data-down]'), rm = e.target.closest('[data-rm]');
    if (up) { const i = +up.dataset.up; [ids[i - 1], ids[i]] = [ids[i], ids[i - 1]]; await saveSet(); renderSet(); return; }
    if (dn) { const i = +dn.dataset.down; [ids[i + 1], ids[i]] = [ids[i], ids[i + 1]]; await saveSet(); renderSet(); return; }
    if (rm) { ids.splice(+rm.dataset.rm, 1); await saveSet(); renderSet(); return; }
    if (S.setEditing) return;
    const r = e.target.closest('[data-idx]'); if (r) openSong(ids, +r.dataset.idx, st.name, 'set');
  });
  $('setAddSongs').onclick = openPicker;
  $('pickQ').addEventListener('input', renderPicker);
  $('pickList').addEventListener('click', async e => {
    const r = e.target.closest('[data-id]'); if (!r) return;
    S.curSet.songIds.push(r.dataset.id); await saveSet(); renderPicker();
    toast('Added ' + byId(r.dataset.id).title);
  });
  $('pickDone').onclick = () => { renderSet(); show('set'); };
  $('setRename').onclick = async () => { const n = prompt('Set name', S.curSet.name); if (n) { S.curSet.name = n.trim(); await saveSet(); renderSet(); } };
  $('setDelete').onclick = async () => {
    if (!confirm(`Delete the set "${S.curSet.name}"? The songs stay in your library.`)) return;
    await DB.del('sets', S.curSet.id); S.sets = S.sets.filter(x => x !== S.curSet); goTab('sets');
  };

  // editor
  $('editCancel').onclick = () => { S.newImages.forEach(n => URL.revokeObjectURL(n.url)); if (S.editFrom === 'song') { show('song'); requestWake(); } else goTab('songs'); };
  $('editSave').onclick = saveEditor;
  $('addPages').addEventListener('change', e => {
    for (const f of e.target.files) { const id = uid('img'); S.newImages.push({id, blob: f, url: URL.createObjectURL(f)}); S.editPages.push(id); }
    e.target.value = ''; renderThumbs();
  });
  $('editPages').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return; const P = S.editPages;
    if (b.dataset.pl) { const i = +b.dataset.pl; [P[i - 1], P[i]] = [P[i], P[i - 1]]; }
    if (b.dataset.pr) { const i = +b.dataset.pr; [P[i + 1], P[i]] = [P[i], P[i + 1]]; }
    if (b.dataset.px) P.splice(+b.dataset.px, 1);
    renderThumbs();
  });
  $('editDelete').onclick = async () => {
    const s = byId(S.editing.id);
    if (!s || !confirm(`Delete "${s.title}" from your library? It also comes out of every set.`)) return;
    for (const p of s.pages || []) await DB.del('images', p);
    await DB.del('songs', s.id);
    S.songs = S.songs.filter(x => x !== s);
    for (const st of S.sets) if (st.songIds.includes(s.id)) { st.songIds = st.songIds.filter(x => x !== s.id); await DB.put('sets', st); }
    S.editFrom = null; goTab('songs');
  };

  // settings
  $('exportBtn').onclick = exportLib;
  $('importFile').addEventListener('change', e => { const f = e.target.files[0]; e.target.value = ''; if (f) importLib(f); });
  $('theme').onchange = async e => { S.meta.theme = e.target.value; applyTheme(); await saveMeta(); };
  $('fontSize').onchange = async e => { S.meta.fontSize = +e.target.value; await saveMeta(); };
  $('keepAwake').onchange = async e => { S.meta.keepAwake = e.target.checked; await saveMeta(); };
  $('saveBands').onclick = async () => { S.meta.bands = $('bandsInput').value.split(',').map(b => b.trim()).filter(Boolean); await saveMeta(); toast('Bands saved'); };
}

(async function init() {
  await DB.open();
  await load();
  wire();
  goTab('songs');
  if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});
  if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
})();

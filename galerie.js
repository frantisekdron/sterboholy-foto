const el = id => document.getElementById(id);
const config = window.galleryConfig;
const api = config.api;
document.title = config.title + ' · Schválení fotografií';
document.querySelector('.location').textContent = config.title;
const encoder = new TextEncoder();
const secret = new URLSearchParams(location.hash.slice(1)).get('k') || '';
const cache = new Map();
const thumbnails = new Map();
const stateNames = { new: 'Přijato', done: 'Hotovo', question: 'K upřesnění', approved: 'Schváleno' };
const draftKey = 'foto-upravy:' + config.slug + ':' + location.pathname + ':draft';
let mediaKey, token, manifest, active, version, pendingId;
let draftPoints = [], highlighted = null, selecting = false, loading = false, sending = false;
let records = [], notesReady = false, notesError = false, notesRequest = 0, refreshing = false;
let drafts = {};

const latest = entry => entry.versions.at(-1)?.revision ?? 0;
const versionName = n => n === 0 ? '1 · Originál' : (n + 1) + ' · ' + (['První úprava','Druhá úprava','Třetí úprava','Čtvrtá úprava'][n-1] || ('Úprava ' + n));
const revisions = entry => [0, ...entry.versions.map(v => v.revision)];
let slideTurn = 0, slideTarget = null;
const slideKey = (id, number) => id + '@' + number;
const b64 = bytes => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
const approved = (id, number) => records.some(note => note.photo === id && note.revision === number && note.state === 'approved');

function message(text, error = false) {
  el('notice').classList.toggle('error', error);
  el('notice').textContent = text;
}

async function photo(file) {
  if (!cache.has(file)) {
    const request = (async () => {
      const response = await fetch('media/' + encodeURIComponent(file));
      if (!response.ok) throw Error('Soubor se nepodařilo načíst.');
      const bytes = new Uint8Array(await response.arrayBuffer());
      const clear = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.subarray(0, 12), additionalData: encoder.encode(file) }, mediaKey, bytes.subarray(12));
      return URL.createObjectURL(new Blob([clear], { type: file === manifest?.bulk ? 'application/zip' : 'image/jpeg' }));
    })();
    cache.set(file, request);
    request.catch(() => cache.delete(file));
  }
  return cache.get(file);
}

async function notesAPI(body) {
  const headers = { Authorization: 'Bearer ' + token };
  if (body) headers['Content-Type'] = 'application/json';
  const response = await fetch(api, { method: body ? 'POST' : 'GET', headers, body: body ? JSON.stringify(body) : undefined, cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(20000) });
  if (!response.ok) throw Error('Připomínky se nepodařilo spojit se studiem.');
  return response.json();
}

function split(value) {
  const position = Math.max(0, Math.min(100, Math.round(value)));
  el('figure').style.setProperty('--split', position + '%');
  el('split').value = position;
  el('split').setAttribute('aria-valuetext', position + ' procent původní fotografie');
  el('leftTag').hidden = version === 0 || position < 8;
  el('rightTag').hidden = version === 0 || position > 92;
}

function relative(event) {
  const rect = el('figure').getBoundingClientRect();
  const norm = (value, size) => Math.max(0, Math.min(1000, Math.round(1000 * value / size)));
  return { x: norm(event.clientX - rect.left, rect.width), y: norm(event.clientY - rect.top, rect.height) };
}

el('split').addEventListener('input', event => split(event.target.value));
el('split').addEventListener('pointerdown', event => {
  if (event.button !== 0) return;
  event.preventDefault();
  el('figure').focus({ preventScroll: true });
  event.currentTarget.setPointerCapture(event.pointerId);
  split(relative(event).x / 10);
});
el('split').addEventListener('pointermove', event => {
  if (event.currentTarget.hasPointerCapture(event.pointerId)) split(relative(event).x / 10);
});

function saveDraft() {
  if (!active) return;
  const text = el('text').value;
  const key = slideKey(active.id, version);
  if (text || draftPoints.length) drafts[key] = { text, points: draftPoints, id: pendingId };
  else delete drafts[key];
  try { localStorage.setItem(draftKey, JSON.stringify(drafts)); } catch {}
}

function numberedPoints(revision = version) {
  return records.filter(note => note.photo === active.id && note.revision === revision && note.point)
    .sort((a, b) => a.created.localeCompare(b.created) || a.id.localeCompare(b.id));
}

function drawPoints() {
  const saved = numberedPoints();
  const points = [...saved, ...draftPoints];
  el('markers').replaceChildren(...points.map((entry, index) => {
    const marker = document.createElement('span');
    marker.className = 'marker';
    marker.classList.toggle('saved', index < saved.length);
    marker.classList.toggle('selected', entry.id === highlighted);
    marker.style.left = entry.point.x / 10 + '%';
    marker.style.top = entry.point.y / 10 + '%';
    marker.textContent = index + 1;
    return marker;
  }));
}

function updatePointLabels() {
  const offset = numberedPoints().length;
  for (const [index, badge] of Array.from(el('point-drafts').querySelectorAll('.point-badge')).entries()) {
    badge.textContent = offset + index + 1;
  }
  el('submit-label').textContent = draftPoints.length + Number(Boolean(el('text').value.trim())) > 1
    ? 'Odeslat připomínky' : 'Odeslat připomínku';
  drawPoints();
}

function renderPointDrafts(focusId) {
  const fields = draftPoints.map((entry, index) => {
    const item = document.createElement('section');
    item.className = 'point-draft';
    const header = document.createElement('header');
    const label = document.createElement('label');
    const badge = document.createElement('span');
    badge.className = 'point-badge';
    label.append('Bod ', badge);
    const field = document.createElement('textarea');
    field.id = 'point-text-' + index;
    field.rows = 2;
    field.maxLength = 1600;
    field.placeholder = 'Co na tomto místě upravit?';
    field.value = entry.text;
    label.htmlFor = field.id;
    field.addEventListener('focus', () => { highlighted = entry.id; drawPoints(); });
    field.addEventListener('input', () => {
      if (entry.attempted) {
        entry.id = crypto.randomUUID();
        entry.attempted = false;
        highlighted = entry.id;
        drawPoints();
      }
      entry.text = field.value;
      saveDraft();
    });
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'remove';
    remove.textContent = 'Odebrat bod';
    remove.onclick = () => {
      draftPoints = draftPoints.filter(draft => draft !== entry);
      highlighted = null;
      saveDraft();
      renderPointDrafts();
      el('point').focus();
    };
    header.append(label, remove);
    item.append(header, field);
    return item;
  });
  el('point-drafts').replaceChildren(...fields);
  updatePointLabels();
  syncControls();
  if (focusId) {
    const i = draftPoints.findIndex(entry => entry.id === focusId);
    el('point-text-' + i)?.focus();
  }
}

function selectionMode(enabled) {
  selecting = enabled;
  el('point').setAttribute('aria-pressed', String(enabled));
  el('point-label').textContent = enabled ? 'Klikněte do fotky · Zrušit' : 'Přidat bod do fotky';
  el('pick').hidden = !enabled;
  el('split').disabled = enabled;
}

function pick(point) {
  const id = crypto.randomUUID();
  draftPoints.push({ id, point, text: '' });
  highlighted = id;
  selectionMode(false);
  saveDraft();
  renderPointDrafts(id);
}

el('point').addEventListener('click', () => {
  selectionMode(!selecting);
  if (selecting) {
    el('figure').scrollIntoView({ block: 'nearest' });
    el('pick').focus({ preventScroll: true });
  }
});
el('pick').addEventListener('click', event => pick(event.detail ? relative(event) : { x: 500, y: 500 }));
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && selecting) {
    selectionMode(false);
    el('point').focus();
  }
});
el('text').addEventListener('input', () => { pendingId = null; saveDraft(); updatePointLabels(); });

function row(note) {
  const item = document.createElement('article');
  item.className = 'note';
  const body = document.createElement('p');
  body.textContent = note.text;
  body.classList.toggle('approved', note.state === 'approved');
  const info = document.createElement('small');
  const stamp = new Date(note.created).toLocaleString('cs-CZ', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' });
  info.textContent = (stateNames[note.state] || 'Přijato') + ' · ' + versionName(note.version ?? note.revision) + ' · ' + stamp;
  item.append(body, info);
  if (note.point) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'text-action';
    const number = numberedPoints(note.revision).findIndex(entry => entry.id === note.id) + 1;
    button.textContent = 'Ukázat bod ' + number;
    button.onclick = async () => {
      if (await showSlide(active, note.revision)) {
        highlighted = note.id;
        drawPoints();
        el('figure').scrollIntoView({ block: 'nearest' });
      }
    };
    item.append(button);
  }
  if (note.answer) {
    const answer = document.createElement('p');
    answer.className = 'answer';
    answer.textContent = 'Studio · ' + note.answer;
    item.append(answer);
  }
  return item;
}

function syncControls() {
  if (!active) return;
  const locked = loading || sending;
  const accepted = approved(active.id, version);
  const target = slideTarget?.entry || active;
  const rev = slideTarget?.number ?? version;
  el('previous').disabled = sending || manifest.photos[0].id === target.id;
  el('next').disabled = sending || manifest.photos.at(-1).id === target.id;
  el('rev-prev').disabled = sending || rev === 0;
  el('rev-next').disabled = sending || rev === latest(target);
  for (const id of ['submit', 'text', 'point', 'versions', 'unapprove']) el(id).disabled = locked;
  for (const field of el('point-drafts').querySelectorAll('textarea, button')) field.disabled = locked;
  el('approve').disabled = locked || !notesReady || accepted;
  el('approve').setAttribute('aria-pressed', String(accepted));
  el('approve-label').textContent = accepted ? 'OK · Schváleno' : 'OK · Schválit fotku';
  el('unapprove').hidden = !accepted || !notesReady;
}

function showRecords() {
  if (!active) return;
  const notes = records.filter(note => note.photo === active.id);
  if (notes.length) {
    el('notes').replaceChildren(...notes.map(row));
  } else {
    const blank = document.createElement('p');
    blank.textContent = notesReady ? 'Zatím tu žádné nejsou.' : notesError ? 'Přehled se nepodařilo načíst.' : 'Načítám…';
    el('notes').replaceChildren(blank);
  }
  let total = 0;
  for (const entry of manifest.photos) {
    const { button, mark } = thumbnails.get(entry.id);
    const accepted = approved(entry.id, latest(entry));
    mark.hidden = !accepted;
    total += Number(accepted);
    button.setAttribute('aria-label', entry.title + ' · ' + entry.id + (accepted ? ' · schváleno' : ''));
  }
  el('progress').hidden = !notesReady;
  el('progress').textContent = total + ' z ' + manifest.photos.length + ' schváleno';
  el('retry').hidden = !notesError;
  updatePointLabels();
  syncControls();
}

async function loadNotes() {
  const request = ++notesRequest;
  try {
    const data = await notesAPI();
    if (request !== notesRequest) return;
    records = data.notes.map(note => ({ ...note, photo: note.photo || manifest.defaultPhoto }));
    notesReady = true;
    notesError = false;
  } catch {
    if (request !== notesRequest) return;
    notesReady = false;
    notesError = true;
  }
  showRecords();
}
el('retry').addEventListener('click', loadNotes);

async function setApproval(accept, fromText = false) {
  if (loading || sending || !notesReady) {
    if (!notesReady) message('Schválení teď nelze ověřit. Zkuste načíst přehled znovu.', true);
    return;
  }
  sending = true;
  syncControls();
  const body = { action: accept ? 'approve' : 'unapprove', photo: active.id, revision: version };
  try {
    const result = await notesAPI(body);
    if (accept && (result.note?.state !== 'approved' || result.note.photo !== body.photo || result.note.revision !== body.revision)) throw Error();
    if (!accept && result.approved !== false) throw Error();
    records = records.filter(note => note.state !== 'approved' || note.photo !== body.photo || note.revision !== body.revision);
    if (accept) records.unshift(result.note);
    if (fromText) {
      el('text').value = '';
      pendingId = null;
      highlighted = null;
      selectionMode(false);
      saveDraft();
    }
    message(accept ? 'OK bylo uloženo k této fotce.' : 'Schválení bylo zrušeno.');
    await loadNotes();
  } catch { message('Změnu schválení se nepodařilo potvrdit. Zkuste to znovu.', true); }
  finally { sending = false; syncControls(); }
}
el('approve').onclick = () => setApproval(true);
el('unapprove').onclick = () => setApproval(false);

el('form').addEventListener('submit', async event => {
  event.preventDefault();
  const text = el('text').value.trim();
  if (loading || sending) return;
  selectionMode(false);
  if (!text && !draftPoints.length) {
    message('Napište připomínku nebo přidejte bod do fotky.', true);
    return;
  }
  const empty = draftPoints.find(entry => !entry.text.trim());
  if (empty) {
    const index = draftPoints.indexOf(empty);
    message('K bodu ' + (numberedPoints().length + index + 1) + ' doplňte připomínku nebo ho odeberte.', true);
    el('point-text-' + index).focus();
    return;
  }
  const confirm = /^ok[.!]?$/i.test(text);
  if (confirm && !draftPoints.length) { await setApproval(true, true); return; }
  if (confirm) {
    message('OK schvaluje celou fotku. Nejdřív odešlete připomínky k bodům.', true);
    el('text').focus();
    return;
  }
  if (text) pendingId ||= crypto.randomUUID();
  const entries = draftPoints.map(entry => ({ ...entry, text: entry.text.trim() }));
  if (text) entries.push({ id: pendingId, text, point: null });
  sending = true;
  syncControls();
  message('Odesílám…');
  let accepted = 0;
  for (const entry of entries) {
    const draft = draftPoints.find(draft => draft.id === entry.id);
    if (draft) draft.attempted = true;
    saveDraft();
    try {
      const body = { action: 'add', id: entry.id, photo: active.id, revision: version, text: entry.text, point: entry.point };
      const result = await notesAPI(body);
      if (result.note?.id !== body.id || result.note.photo !== body.photo) throw Error('Chybí potvrzení.');
      records = [result.note, ...records.filter(note => note.id !== entry.id)];
      if (draft) draftPoints = draftPoints.filter(item => item !== draft);
      else { el('text').value = ''; pendingId = null; }
      accepted++;
      saveDraft();
    } catch {}
  }
  highlighted = null;
  sending = false;
  renderPointDrafts();
  showRecords();
  if (accepted === entries.length) {
    message(accepted === 1 ? 'Připomínka byla přijata ke zpracování.' : 'Všechny připomínky byly přijaty ke zpracování.');
  } else {
    message('Potvrzeno ' + accepted + ' z ' + entries.length + '. Zbývající připomínky jsou tu k opakovanému odeslání.', true);
  }
  await loadNotes();
});

function buildThumbnails() {
  for (const [i, entry] of manifest.photos.entries()) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'thumb';
    const img = new Image();
    img.alt = '';
    const title = document.createElement('span');
    title.textContent = (i + 1) + ' · ' + entry.title;
    const mark = document.createElement('span');
    mark.textContent = 'OK';
    mark.className = 'approved-mark';
    mark.hidden = true;
    button.append(img, title, mark);
    button.addEventListener('click', () => showSlide(entry));
    thumbnails.set(entry.id, { button, mark });
    el('thumbnails').append(button);
    photo(entry.thumbnail).then(url => { img.src = url; }).catch(() => {});
  }
}

function markActive() {
  const position = manifest.photos.findIndex(entry => entry.id === active.id);
  el('photo-title').textContent = active.title;
  el('photo-number').textContent = (position + 1) + ' / ' + manifest.photos.length + ' · ' + active.id;
  for (const [id, { button }] of thumbnails) {
    if (id === active.id) button.setAttribute('aria-current', 'true');
    else button.removeAttribute('aria-current');
  }
  const strip = el('thumbnails'), button = thumbnails.get(active.id).button;
  const buttonBox = button.getBoundingClientRect(), stripBox = strip.getBoundingClientRect();
  if (buttonBox.left < stripBox.left || buttonBox.right > stripBox.right) {
    strip.scrollLeft += buttonBox.left - stripBox.left - (stripBox.width - buttonBox.width) / 2;
  }
}

function setVersions() {
  const options = revisions(active).map(n => new Option(versionName(n), String(n)));
  el('versions').replaceChildren(...options);
  el('versions').hidden = options.length === 1;
  el('version').hidden = options.length > 1;
  el('version').textContent = versionName(version);
  el('versions').value = String(version);
}

async function decode(url) {
  const img = new Image();
  img.src = url;
  await img.decode();
  return img;
}

async function showSlide(selection, number) {
  if (!selection || sending) return false;
  const entry = manifest.photos.find(photo => photo.id === selection.id);
  number ??= latest(entry);
  if (!loading && active?.id === entry.id && version === number) return true;
  if (loading && slideTarget?.entry.id === entry.id && slideTarget.number === number) return false;
  const turn = ++slideTurn;
  slideTarget = {entry, number};
  loading = true;
  syncControls();
  el('figure').setAttribute('aria-busy', 'true');
  try {
    const original = entry.graphic ? manifest.photos.find(p => p.id === entry.cleanId) : entry;
    const afterFile = entry.versions.find(v => v.revision === number)?.image;
    if (number !== 0 && !afterFile) throw Error();
    const [before, after] = await Promise.all([photo(original.before), photo(afterFile || original.before)]);
    const [base] = await Promise.all([decode(before), ...(afterFile ? [decode(after)] : [])]);
    if (turn !== slideTurn) return false;
    active = entry;
    version = number;
    const draft = drafts[slideKey(active.id, version)];
    el('text').value = draft?.text || '';
    draftPoints = draft?.points || (draft?.point ? [{
      id: draft.id || crypto.randomUUID(), text: draft.text || '', point: draft.point
    }] : []);
    if (draft?.point && !draft?.points) el('text').value = '';
    pendingId = draft?.point && !draft?.points ? null : draft?.id || null;
    highlighted = null;
    el('before').src = before;
    el('before').alt = active.title + ' · originál';
    el('before').hidden = !afterFile;
    el('after').src = after;
    el('after').alt = active.title + (afterFile ? ' · po úpravě' : ' · originál');
    el('figure').style.aspectRatio = base.naturalWidth + ' / ' + base.naturalHeight;
    el('split').hidden = el('divider').hidden = !afterFile;
    el('compare-help').textContent = afterFile ? 'Posunutím dělicí čáry porovnáte úpravu s originálem.' : 'Zobrazen je původní snímek.';
    el('rightTag').textContent = versionName(number);
    el('download').href = after;
    el('download').dataset.file = afterFile ? (entry.versions.find(v => v.revision === number).download || afterFile) : (original.beforeDownload || original.before);
    el('download').download = afterFile ? (number === latest(entry) ? entry.downloadName : entry.downloadName.replace('.jpg', '-v' + number + '.jpg')) : (original.id + '.jpg');
    el('download').hidden = false;
    el('access').hidden = true;
    el('gallery-nav').hidden = el('workspace').hidden = false;
    selectionMode(false);
    split(el('split').value);
    markActive();
    setVersions();
    renderPointDrafts();
    message('');
    showRecords();
    return true;
  } catch {
    if (turn !== slideTurn) return false;
    if (active) {
      el('versions').value = String(version);
      message('Fotografii se nepodařilo načíst. Zkuste ji vybrat znovu.', true);
    }
    return false;
  } finally {
    if (turn === slideTurn) {
      slideTarget = null;
      loading = false;
      syncControls();
      el('figure').setAttribute('aria-busy', 'false');
    }
  }
}

function move(delta) {
  const entry = slideTarget?.entry || active;
  if (!entry || sending) return;
  const i = manifest.photos.findIndex(e => e.id === entry.id);
  if (manifest.photos[i + delta]) void showSlide(manifest.photos[i + delta]);
}
el('previous').onclick = () => move(-1);
el('next').onclick = () => move(1);
function moveVersion(delta) {
  const entry = slideTarget?.entry || active;
  if (!entry || sending) return;
  const list = revisions(entry);
  const number = list[list.indexOf(slideTarget?.number ?? version) + delta];
  if (number !== undefined) void showSlide(entry, number);
}
el('rev-prev').onclick = () => moveVersion(-1);
el('rev-next').onclick = () => moveVersion(1);
el('versions').onchange = event => showSlide(active, Number(event.target.value));

async function loadManifest() {
  const response = await fetch('revize.json?t=' + Date.now(), { cache: 'no-store' });
  if (!response.ok) throw Error();
  return response.json();
}

async function refresh() {
  if (refreshing || document.hidden || !active) return;
  refreshing = true;
  try {
    const nextManifest = await loadManifest();
    if (loading || sending) return;
    const entry = nextManifest.photos.find(photo => photo.id === active.id);
    if (entry && latest(entry) > latest(active)) {
      const autoOpen = version === latest(active) && !el('text').value.trim() && !draftPoints.length;
      manifest = nextManifest;
      active = entry;
      setVersions();
      if (autoOpen) await showSlide(entry, latest(entry));
    } else {
      manifest = nextManifest;
    }
    await loadNotes();
  } catch {} finally { refreshing = false; }
}

let srIndex=0, srTurn=0;
function enableSelection(){
  const dialog=el('sr-view'), items=manifest.packs.sr.items;
  async function render(i){
    if(i<0||i>=items.length)return;
    const turn=++srTurn,item=items[i];srIndex=i;
    const img=el('sr-img');img.removeAttribute('src');img.alt=item.title;img.setAttribute('aria-busy','true');el('sr-error').hidden=true;
    el('sr-title').textContent=item.title;el('sr-pos').textContent=String(i+1).padStart(2,'0')+' / '+items.length;
    el('sr-back').disabled=i===0;el('sr-next').disabled=i===items.length-1;
    try{const u=await photo(item.file);await decode(u);if(turn!==srTurn||!dialog.open)return;
      img.src=u;img.setAttribute('aria-busy','false');const n=items[i+1];if(n)photo(n.file).catch(()=>{});
    }catch{if(turn===srTurn&&dialog.open){el('sr-error').hidden=false;img.setAttribute('aria-busy','false');}}
  }
  el('see-sr').onclick=()=>{dialog.showModal();render(0);};
  el('sr-back').onclick=()=>render(srIndex-1);el('sr-next').onclick=()=>render(srIndex+1);
  el('sr-close').onclick=()=>dialog.close();el('sr-retry').onclick=()=>render(srIndex);
  dialog.addEventListener('close',()=>{++srTurn;el('see-sr').focus({preventScroll:true});});
  dialog.addEventListener('click',e=>{if(e.target===dialog){const r=dialog.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)dialog.close();}});
  document.addEventListener('keydown',e=>{
    if(e.defaultPrevented || e.isComposing || e.altKey || e.ctrlKey || e.metaKey || !['ArrowLeft','ArrowRight'].includes(e.key))return;
    if(e.target instanceof Element && (e.target.closest('textarea,input:not(#split),[contenteditable]:not([contenteditable="false"]),select:not(#versions),[role="textbox"]') || e.target.isContentEditable))return;
    const d=e.key==='ArrowRight'?1:-1;
    if(dialog.open){if(!e.shiftKey){e.preventDefault();render(srIndex+d);}return;}
    if(!active||sending||selecting)return;
    e.preventDefault();
    if(e.shiftKey)moveVersion(d);else move(d);
  });
}

function enableDownloads(){
    el('bulk-wrap').hidden=false;

    for(const node of document.querySelectorAll('[data-size]'))node.textContent='ZIP · '+Math.round(manifest.packs[node.dataset.size].bytes/1e6)+' MB';
    const unpack=s=>Uint8Array.from(atob(s),x=>x.charCodeAt(0));
    const actions=Array.from(el('bulk-wrap').querySelectorAll('[data-pack]'));
    const direct=new URLSearchParams(location.search).get('stahnout');
    let busy=false,previousURL=null;
    for(const a of actions){
      const url=new URL('https://frantisekdron.github.io/sterboholy-foto/');
      url.searchParams.set('stahnout',a.dataset.pack);url.hash=location.hash;
      a.href=url.href;
      a.addEventListener('click',e=>{
        if(e.metaKey||e.ctrlKey||e.shiftKey||e.altKey||e.button!==0)return;
        e.preventDefault();void pack(a.dataset.pack);
      });
    }
    async function pack(which){
      const spec=manifest.packs[which];if(!spec||busy)return;
      busy=true;actions.forEach(a=>a.setAttribute('aria-disabled','true'));
      const save=el('save-zip'),status=el('bulk-status'),label=({sr:'Sreality',all:'celá série',ex:'exteriéry'})[which];
      save.parentElement.hidden=true;save.removeAttribute('href');
      if(previousURL){URL.revokeObjectURL(previousURL);previousURL=null;}
      status.textContent='Připravuji ZIP ('+label+')…';
      const output=new Array(spec.parts.length*2+1);let next=0,done=0;
      async function worker(){for(;;){const i=next++;if(i>=spec.parts.length)return;
        const [file,header]=spec.parts[i];
        const blob=await (await fetch(await photo(file))).blob();
        output[2*i]=unpack(header);output[2*i+1]=blob;
        status.textContent='Připravuji ZIP ('+label+') · '+(++done)+' / '+spec.parts.length;
      }}
      try{
        const results=await Promise.allSettled([worker(),worker(),worker(),worker()]);
        if(results.some(s=>s.status==='rejected'))throw Error();
        output[output.length-1]=unpack(spec.tail);
        const blob=new Blob(output,{type:'application/zip'});if(blob.size!==spec.bytes)throw Error();
        previousURL=URL.createObjectURL(blob);save.href=previousURL;save.download=spec.name;
        save.parentElement.hidden=false;save.click();
        status.textContent='Balíček je připravený. Pokud se stahování nespustilo, použijte odkaz na připravený ZIP.';
      }catch{status.textContent='Balíček se nepodařilo připravit. Zkuste stažení znovu.';}
      finally{busy=false;actions.forEach(a=>a.removeAttribute('aria-disabled'));}
    }
    if(['all','sr','ex'].includes(direct))void pack(direct);

}

async function start() {
  if (!/^[A-Za-z0-9_-]{43}$/.test(secret)) {
    el('access').textContent = 'Fotografie se otevírají přes celý sdílený odkaz.';
    return;
  }
  try {
    const bytes = Uint8Array.from(atob(secret.replaceAll('-', '+').replaceAll('_', '/')), char => char.charCodeAt(0));
    mediaKey = await crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['decrypt']);
    token = b64(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode('review:' + secret))));
    manifest = await loadManifest();
    try {
      const saved = JSON.parse(localStorage.getItem(draftKey));
      drafts = saved || {};
    } catch {}
    const requested=new URLSearchParams(location.search).get('foto');
    const first=manifest.photos.find(e=>e.id===requested)||manifest.photos.find(e=>e.id===manifest.defaultPhoto);
    await photo(first.thumbnail);
    enableDownloads();enableSelection();
    buildThumbnails();
    el('download').addEventListener('click', async event => {
      event.preventDefault();
      const file = el('download').dataset.file;
      const name = el('download').download;
      try {
        const link = document.createElement('a');
        link.href = await photo(file);
        link.download = name;
        document.body.append(link);
        link.click();
        link.remove();
      } catch { message('JPG se nepodařilo stáhnout. Zkuste to znovu.', true); }
    });
    const selection=new URLSearchParams(location.search).get('foto');
    const entry=manifest.photos.find(photo=>photo.id===selection)||manifest.photos.find(photo=>photo.id===manifest.defaultPhoto);
    if (!await showSlide(entry)) throw Error();
    el('jump-wrap').hidden=false;
    for(const button of document.querySelectorAll('[data-jump]'))button.onclick=()=>showSlide(manifest.photos.find(e=>e.id===button.dataset.jump));
    await loadNotes();
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    setInterval(refresh, 60000);
  } catch {
    el('access').textContent = 'Galerii se nepodařilo otevřít. Zkontrolujte celý odkaz a zkuste stránku znovu načíst.';
  }
}
window.addEventListener('hashchange', () => {
  const next = new URLSearchParams(location.hash.slice(1)).get('k') || '';
  if (next !== secret) location.reload();
});
start();

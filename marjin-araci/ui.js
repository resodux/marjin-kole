// Arayüz akışı: adımlar (1 yükle → 2 diş seç → 3 biçim ve derinlik → 4 kontrol ve kayıt),
// modlar (Otomatik / Uzman / STL Tamir), tema ve alt çubuk. Hesaplama app.js'tedir.
const A = window.__app, S = A.state;
const $ = (id) => document.getElementById(id);
const qa = (s) => [...document.querySelectorAll(s)];

// ---------- Tema ----------
function setTheme(t) {
  document.documentElement.dataset.theme = t;
  for (const b of qa('[data-theme-btn]')) b.classList.toggle('on', b.dataset.themeBtn === t);
  A.setSceneTheme(t === 'light');
  localStorage.setItem('mk-theme', t);
  const f = $('stlFrame');
  if (f.contentDocument?.documentElement) f.contentDocument.documentElement.dataset.theme = t;
}
for (const b of qa('[data-theme-btn]')) b.addEventListener('click', () => setTheme(b.dataset.themeBtn));
setTheme(localStorage.getItem('mk-theme') || 'dark');

// ---------- Modlar ----------
let mode = 'auto';
function setMode(m) {
  mode = m;
  for (const b of qa('[data-mode]')) b.classList.toggle('on', b.dataset.mode === m);
  document.body.classList.toggle('expert', m === 'expert');
  const stl = m === 'stl';
  $('stepper').hidden = stl; $('view').hidden = stl; $('panel').hidden = stl;
  $('work').classList.toggle('stl', stl);
  const f = $('stlFrame');
  if (stl && !f.src) f.src = '../stl-temizleme/index.html';
  f.hidden = !stl;
  for (const id of ['prevBtn', 'nextBtn', 'newCase']) $(id).style.visibility = stl ? 'hidden' : '';
  if (stl) $('status').textContent = 'STL Tamir: taramadaki delik ve yırtıkları onar, sonra Otomatik moda dönüp kole aç.';
  else window.dispatchEvent(new Event('resize'));
}
for (const b of qa('[data-mode]')) b.addEventListener('click', () => setMode(b.dataset.mode));
$('stlFrame').addEventListener('load', () => setTheme(document.documentElement.dataset.theme));

// ---------- Biçim (profil) ----------
// Genişlik = marjinden dişetinin eski seviyesine geçiş mesafesi; taban yalnızca eski "oluk" tipinde kullanılır
// depth: biçim seçilince marjinin ineceği derinlik (sonra elle değiştirilebilir)
const PROFILES = {
  // Kullanıcının Exocad'de açtığı kolelere en yakın (2026-11-29, tools/kole-esle.js + kole-karsilastir.js): marjinin hemen
  // altında dar ve derin yuvarlak oluk; 11 vaka 51 dişte uzaklık ortancası 0.16 → 0.12 mm, Exocad marjiniyle 0.12 → 0.06 mm
  // gum 'yuvarlak' (2026-11-30): dar ama dibi yuvarlak oluk; 11 vaka 51 dişte uzaklık ortancası 0.123 → 0.116 mm
  exocad: { label: 'Exocad gibi', width: 0.7, floorW: 0.3, depth: 0.75, gum: 'yuvarlak' },
  ince: { label: 'Kısa geçiş', width: 0.8, floorW: 0.2, depth: 0.2, gum: 'yumusak' },
  normal: { label: 'Geniş geçiş', width: 1.4, floorW: 0.3, depth: 0.2, gum: 'yumusak' },
};
$('style').addEventListener('change', (e) => { A.setStyle(e.target.value); refresh(); });
let profile = 'exocad';
function setInput(id, v, ev = 'input') { $(id).value = v; $(id).dispatchEvent(new Event(ev)); }
function applyProfile(p, { keepDepth = false } = {}) {
  profile = p;
  for (const b of qa('[data-profile]')) b.classList.toggle('on', b.dataset.profile === p);
  const P = PROFILES[p];
  if ($('autoWidth').checked) setInput('width', P.width);
  setInput('floorW', P.floorW);
  if (!keepDepth && P.depth != null) setInput('depth', P.depth);
  S.gumProfile = P.gum || 'yumusak'; A.scheduleUpdate();
  refresh();
}
for (const b of qa('[data-profile]')) b.addEventListener('click', () => applyProfile(b.dataset.profile));
$('autoWidth').addEventListener('change', () => { if ($('autoWidth').checked) applyProfile(profile, { keepDepth: true }); });

// ---------- Anahtarlar ----------
$('smoothX').addEventListener('change', (e) => A.setSmoothX(e.target.checked));
$('bloody').addEventListener('change', (e) => {
  A.setBloody(e.target.checked);
  if (S.mesh) { $('status').textContent = 'Kanlı tarama ' + (e.target.checked ? 'açık' : 'kapalı') + ': dişler yeniden aranıyor…'; setStep(2); }
});

// ---------- Diş seçimi ----------
$('selAll').addEventListener('click', async () => {
  for (const c of [...S.cands]) if (!c.selected && c.likely !== false) await A.toggleAt(c.seed.clone()); // "olası diğer" dişler hariç
});

// ---------- Adımlar ----------
let step = 1, lastMesh = null;
function setStep(n) {
  if (n > 1 && !S.mesh) n = 1;
  step = n;
  if (n !== 2 && A.edit?.on) A.setEditing(false); // düzeltme açıkken adım değişirse bitir (kole yeniden açılır)
  for (const s of qa('[data-panel]')) s.hidden = Number(s.dataset.panel) !== n;
  // Kole açılınca (4. adım) tek renk model görünümü: kole hattı Exocad'deki gibi belirgin; marjin seçerken renkli tarama
  A.setLook(n === 4 ? 'model' : 'renk');
  if (n === 4) { renderSummary(); A.setCompare('result'); }
  refresh();
}
for (const b of qa('#stepper .step')) b.addEventListener('click', () => setStep(Number(b.dataset.step)));

function nextAction() {
  if (step === 1) { if (!S.mesh) $('file').click(); else setStep(2); }
  else if (step === 2) setStep(3);
  else if (step === 3) { A.updateDitches(); setStep(4); }
  else if (step === 4) $('export').click();
}
$('nextBtn').addEventListener('click', nextAction);
$('prevBtn').addEventListener('click', () => setStep(Math.max(1, step - 1)));
$('newCase').addEventListener('click', () => {
  if (S.mesh && !confirm('Yeni vakaya geçilsin mi? Kaydetmediğin kole kaybolur.')) return;
  location.reload();
});

function refresh() {
  const sel = S.cands.filter((c) => c.selected);
  const done = { 1: !!S.mesh, 2: sel.length > 0, 3: sel.length > 0 && step >= 4, 4: false };
  for (const b of qa('#stepper .step')) {
    const k = Number(b.dataset.step);
    b.classList.toggle('cur', k === step);
    b.classList.toggle('done', k !== step && done[k]);
  }
  const P = PROFILES[profile];
  const nb = $('nextBtn');
  nb.disabled = false;
  if (step === 1) nb.textContent = S.mesh ? 'Diş seçimine geç →' : '⇪ Dosya seç';
  else if (step === 2) { nb.textContent = 'Biçim ve derinlik →'; nb.disabled = !sel.length; }
  else if (step === 3) { nb.textContent = `✓ Kole aç · ${P.label} ${S.depth.toFixed(1)} mm`; nb.disabled = !sel.length; }
  else { nb.textContent = `⬇ İndir · ${$('format').value.toUpperCase()}`; nb.disabled = !sel.length; }
  $('prevBtn').hidden = step === 1;
  $('selAll').disabled = !S.cands.some((c) => !c.selected && c.likely !== false);
  $('clearSel').hidden = false; $('clearSel').disabled = sel.length === 0;
}
$('format').addEventListener('change', refresh);

// Özet (adım 4)
function renderSummary() {
  const sel = S.cands.filter((c) => c.selected);
  const st = (c) => (c.collarFailed ? '⚠ kole kurulamadı' : c.confirmed ? '✓ onaylı' : 'otomatik');
  const rows = [
    ['Tarama', S.fileName || '—'],
    ['Karşı çene', S.antag ? S.antag.name : 'yok'],
    ['Biçim', `${PROFILES[profile].label} · ${S.depth.toFixed(2)} mm`],
    ['Pürüzsüzlük', $('smoothX').checked ? 'ekstra' : 'normal'],
    ...sel.map((c) => [`Diş ${c.fdi ?? '?'}`, st(c)]),
  ];
  $('summary').innerHTML = '<h4>Özet</h4>' + rows.map(([k, v]) => `<div class="sumrow"><span>${k}</span><span>${String(v).replace(/[<>&]/g, '')}</span></div>`).join('');
}

// Durumu izle: yükleme bitince 2. adıma geç, ilerleme çubuğu, düğmeler
setInterval(() => {
  $('progress').classList.toggle('busy', !!S.busy);
  $('progress').firstElementChild.style.width = S.busy ? '' : (S.mesh ? '100%' : '0');
  if (S.mesh && S.mesh !== lastMesh && !S.busy) { lastMesh = S.mesh; setStep(2); }
  if (step === 4) renderSummary();
  refresh();
}, 300);

applyProfile(profile); // başlangıç biçimi (derinlik ve genişlik)
refresh();
window.__ui = { setStep, setMode, setTheme, applyProfile, get step() { return step; } };

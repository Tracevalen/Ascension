// Données de l'appli : stockées sur l'appareil, synchronisées (facultatif) avec un dépôt GitHub privé.
// Chaque champ garde sa date de modification, pour fusionner téléphone et PC sans rien écraser.
(() => {
  const KEY = 'ascension-db', CFG = 'ascension-sync', FILE = 'ascension.json', API = 'https://api.github.com/repos/';
  const read = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
  let db = read(KEY, {}), cfg = read(CFG, null), subs = [], timer, busy = false, again = false, status = '';
  const plain = v => v && typeof v === 'object' && !Array.isArray(v);
  const okKey = k => !/^(__proto__|constructor|prototype)$/.test(k);

  // document <-> champs à plat { "done.h1": [valeur, date] }
  const flat = (o, p = '', out = {}) => {
    for (const k in o) {
      if (!okKey(k)) continue;
      if (plain(o[k]) && !p) { if (Object.keys(o[k]).length) flat(o[k], k + '.', out); else out[k] = {}; }
      else out[p + k] = o[k];
    }
    return out;
  };
  const body = d => {
    const o = {}; let any = false;
    for (const k of Object.keys(d.f).sort()) {
      const [v, t, gone] = d.f[k];
      if (t <= (d.x || 0) || gone) continue;
      any = true;
      const i = k.indexOf('.');
      if (i < 0) o[k] = plain(v) ? { ...v } : v;
      else { const a = k.slice(0, i); if (!plain(o[a])) o[a] = {}; o[a][k.slice(i + 1)] = v; }
    }
    return any ? o : null;
  };
  const persist = () => localStorage.setItem(KEY, JSON.stringify(db));
  const list = l => (db[l] ??= {});
  let last = 0; const stamp = () => (last = Math.max(Date.now(), last + 1));
  const emit = l => subs.filter(s => !l || s.l === l).forEach(s => s.go());

  const docRef = (l, id) => ({
    async set(v) {
      const t = stamp(), d = (list(l)[id] ??= { f: {} }), n = flat(v);
      for (const k in d.f) if (!(k in n)) d.f[k] = [null, t, 1];
      for (const k in n) d.f[k] = [n[k], t];
      done(l);
    },
    async update(v) {
      const d = list(l)[id]; if (!d || !body(d)) throw { code: 'invalid_argument' };
      const t = stamp(), n = flat(v); for (const k in n) d.f[k] = [n[k], t]; done(l);
    },
    async delete() { const d = list(l)[id]; if (d) { d.x = stamp(); d.f = {}; done(l); } }
  });
  const done = l => { persist(); emit(l); if (cfg) { clearTimeout(timer); timer = setTimeout(sync, 5000); } };
  const api = {
    collection(path) {
      const l = path.split('/').pop();
      return {
        doc: id => docRef(l, id),
        onSnapshot(cb) {
          const s = { l, go: () => cb({ docs: Object.entries(list(l)).map(([id, d]) => [id, body(d)]).filter(x => x[1]).map(([id, b]) => ({ id, data: () => b })), metadata: { fromCache: false } }) };
          subs.push(s); queueMicrotask(s.go); return () => { subs = subs.filter(x => x !== s); };
        }
      };
    }
  };
  window.claude = { use: async n => n === 'db' ? api : n === 'user' ? { id: async () => 'moi' } : null };
  navigator.storage?.persist?.();

  // ---- synchronisation ----
  const merge = (a, b) => { // b (distant) dans a (local) ; renvoie true si a contient du plus récent
    let newer = false;
    for (const l of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (!okKey(l)) continue;
      a[l] ??= {}; const A = a[l], B = b[l] || {};
      for (const id of new Set([...Object.keys(A), ...Object.keys(B)])) {
        if (!okKey(id)) continue;
        const x = (A[id] ??= { f: {} }), y = B[id] || { f: {} };
        if ((x.x || 0) > (y.x || 0)) newer = true; else if (y.x) x.x = y.x;
        for (const k of new Set([...Object.keys(x.f), ...Object.keys(y.f || {})])) {
          if (!okKey(k)) continue;
          const p = x.f[k], q = y.f?.[k];
          if (!q || (p && p[1] > q[1])) newer = true; else if (!p || q[1] > p[1]) x.f[k] = q;
        }
        for (const k in x.f) if (x.f[k][1] <= (x.x || 0)) delete x.f[k];
      }
    }
    return newer;
  };
  const b64 = s => { const u = new TextEncoder().encode(s); let o = ''; for (let i = 0; i < u.length; i += 8192) o += String.fromCharCode(...u.subarray(i, i + 8192)); return btoa(o); };
  const un64 = s => new TextDecoder().decode(Uint8Array.from(atob(s.replace(/\s/g, '')), c => c.charCodeAt(0)));
  const call = (path, opt = {}) => fetch(API + cfg.repo + path, { cache: 'no-store', ...opt, headers: { Authorization: 'Bearer ' + cfg.token, Accept: 'application/vnd.github+json' } });
  const say = m => { status = m; const e = document.getElementById('y-st'); if (e) e.textContent = m; };
  const why = c => c === 401 ? 'Jeton refusé ou expiré.' : c === 403 ? 'Le jeton n’a pas le droit d’écrire dans ce dépôt.' : c === 404 ? 'Dépôt introuvable, ou jeton sans accès.' : 'GitHub ne répond pas (' + c + ').';

  async function sync() {
    if (!cfg) return; if (busy) { again = true; return; }
    if (!navigator.onLine) return say('Hors ligne. Tout est gardé ici et partira plus tard.');
    busy = true; say('Synchronisation…');
    try {
      const info = await call(''); if (!info.ok) throw why(info.status);
      if (!(await info.json()).private) throw 'Ce dépôt est public : passe-le en privé avant de synchroniser.';
      for (let i = 0; i < 4; i++) {
        const g = await call('/contents/' + FILE); let sha, remote = {};
        if (g.ok) {
          const j = await g.json(); sha = j.sha; let c = j.content;
          if (!c) { const bl = await call('/git/blobs/' + sha); if (!bl.ok) throw why(bl.status); c = (await bl.json()).content; }
          remote = JSON.parse(un64(c));
        } else if (g.status !== 404) throw why(g.status);
        const newer = merge(db, remote); persist(); emit();
        if (!newer) break;
        const w = await call('/contents/' + FILE, { method: 'PUT', body: JSON.stringify({ message: 'Synchronisation', content: b64(JSON.stringify(db)), ...(sha ? { sha } : {}) }) });
        if (w.ok) break;
        if (w.status !== 409 && w.status !== 422 || i === 3) throw why(w.status);
      }
      say('Synchronisé à ' + new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }) + '.');
    } catch (e) { say(typeof e === 'string' ? e : 'Synchronisation impossible pour l’instant. Rien n’est perdu ici.'); }
    busy = false; if (again) { again = false; sync(); }
  }

  addEventListener('DOMContentLoaded', () => {
    const $ = i => document.getElementById(i);
    const show = () => { $('y-form').hidden = !!cfg; $('y-on').hidden = !cfg; if (cfg) $('y-name').textContent = cfg.repo; };
    show(); say(cfg ? status : '');
    $('y-form').onsubmit = async e => {
      e.preventDefault(); const repo = $('y-repo').value.trim().replace(/^https:\/\/github\.com\//, '').replace(/(\.git)?\/?$/, ''), token = $('y-tok').value.trim();
      if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) return say('Écris le dépôt sous la forme compte/nom.');
      cfg = { repo, token }; localStorage.setItem(CFG, JSON.stringify(cfg)); $('y-tok').value = ''; show(); sync();
    };
    $('y-now').onclick = sync;
    $('y-off').onclick = () => { cfg = null; localStorage.removeItem(CFG); show(); say('Synchronisation coupée. Tes données restent sur cet appareil.'); };
    let ask; const inst = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
    $('y-inst').hidden = inst;
    const ios = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    if (ios) $('y-how').textContent = 'Dans Safari : bouton Partager, puis « Sur l’écran d’accueil ». Règle la synchronisation après l’installation.';
    addEventListener('beforeinstallprompt', e => { e.preventDefault(); ask = e; $('y-go').hidden = false; });
    $('y-go').onclick = async () => { ask?.prompt(); await ask?.userChoice; ask = null; $('y-go').hidden = true; };
    addEventListener('appinstalled', () => { $('y-inst').hidden = true; });
    sync();
  });
  document.addEventListener('visibilitychange', () => { if (cfg) { clearTimeout(timer); sync(); } });
  addEventListener('online', sync); setInterval(() => document.hidden || sync(), 120000);
  addEventListener('storage', e => { if (e.key === KEY) { db = read(KEY, {}); emit(); } });
  if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js');
})();

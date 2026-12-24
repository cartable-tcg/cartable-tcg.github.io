/* Cartable TCG — phase 2 : comptes, cartables, échanges, alertes. */
import { openDb } from "./db.js";

const $ = (sel, el = document) => el.querySelector(sel);
const app = $("#app");
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const S = {
  db: null,
  games: [],                 // games.json
  catalogs: new Map(),       // gameId -> Promise<{ game, sets, byId }>
  game: null,                // jeu affiché
  me: null,                  // utilisateur connecté
  profile: null,             // son profil
  items: new Map(),          // cardId -> { qty, trade, want }
  prices: new Map(),         // cardId -> [{ d, v }]
};

/* ---------------- Catalogue des cartes (fichiers data/) ---------------- */

function loadGame(gid) {
  if (!S.catalogs.has(gid)) {
    const game = S.games.find((g) => g.id === gid);
    const p = !game ? Promise.resolve(null) : fetch(game.file, { cache: "no-cache" }).then((r) => (r.ok ? r.json() : { sets: [] }))
      .catch(() => ({ sets: [] }))
      .then((data) => {
        const byId = new Map();
        const sets = (data.sets || []).map((s) => {
          const set = { ...s, key: `${s.lang}-${s.id}` };
          set.cards = s.cards.map((c) => ({ ...c, id: `${gid}:${c.no}` }));
          set.cards.forEach((c) => byId.set(c.id, { card: c, set }));
          return set;
        });
        return { game, sets, byId, sample: !!data.sample };
      });
    S.catalogs.set(gid, p);
  }
  return S.catalogs.get(gid);
}
async function lookup(ids) {
  const out = new Map();
  for (const gid of new Set(ids.map((id) => id.split(":")[0]))) {
    const cat = await loadGame(gid);
    if (cat) ids.filter((id) => id.startsWith(gid + ":")).forEach((id) => { const h = cat.byId.get(id); if (h) out.set(id, h); });
  }
  return out;
}
// Certains produits (decks de démo) n'ont pas de code officiel.
const setLabel = (s) => s.short || s.code || s.category || "Autre";
const cardName = (hits, id) => hits.get(id)?.card.name || id.split(":").slice(1).join(":");

/* ---------------- Mon cartable ---------------- */

const mine = (id) => S.items.get(id) || { qty: 0, trade: 0, want: 0 };
async function loadMine() {
  S.items.clear(); S.prices.clear(); S.profile = null;
  if (!S.me) return;
  const [profile, items, prices] = await Promise.all([S.db.profile(S.me.id), S.db.binder(S.me.id), S.db.prices(S.me.id)]);
  S.profile = profile;
  items.forEach((x) => S.items.set(x.card_id, { qty: x.qty, trade: x.trade, want: x.want }));
  prices.forEach((p) => { if (!S.prices.has(p.card_id)) S.prices.set(p.card_id, []); S.prices.get(p.card_id).push({ d: p.d, v: Number(p.v) }); });
}

// Enregistre un changement de carte, regroupé (on peut appuyer plusieurs fois sur +).
const pending = new Map();
function changeItem(id, patch) {
  const next = { ...mine(id), ...patch };
  next.qty = Math.max(0, next.qty); next.want = Math.max(0, next.want);
  next.trade = Math.max(0, Math.min(next.trade, next.qty));
  if (!next.qty && !next.want) S.items.delete(id); else S.items.set(id, next);
  clearTimeout(pending.get(id));
  pending.set(id, setTimeout(async () => {
    pending.delete(id);
    try { await S.db.setItem(id, mine(id)); refreshBell(); }
    catch (e) { toast("Non enregistré : " + e.message); }
  }, 500));
}

/* ---------------- Prix ---------------- */

const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
function money(v, cur = S.profile?.currency || "CAD") {
  if (v == null) return "—";
  try { return new Intl.NumberFormat("fr-CA", { style: "currency", currency: cur }).format(v); } catch { return `${v.toFixed(2)} ${cur}`; }
}
function priceInfo(p) {
  if (!p?.length) return null;
  const last = p[p.length - 1], prev = p.length > 1 ? p[p.length - 2].v : null;
  return { v: last.v, d: last.d, prev, diff: prev == null ? null : last.v - prev };
}
function trend(diff, base) {
  if (diff == null || Math.abs(diff) < 0.005) return "";
  const up = diff > 0, pct = base ? Math.round((diff / base) * 100) : null;
  return `<span class="trend ${up ? "up" : "down"}">${up ? "↑" : "↓"} ${pct != null ? `${up ? "+" : ""}${pct} %` : money(diff)}</span>`;
}
function spark(p) {
  if (!p || p.length < 2) return "";
  const w = 240, h = 56, vs = p.map((x) => x.v), min = Math.min(...vs), max = Math.max(...vs), r = max - min || 1;
  const pts = p.map((x, i) => `${((i / (p.length - 1)) * (w - 8) + 4).toFixed(1)},${(h - 4 - ((x.v - min) / r) * (h - 8)).toFixed(1)}`).join(" ");
  return `<svg class="spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true"><polyline points="${pts}" fill="none"
    stroke="${vs[vs.length - 1] >= vs[0] ? "var(--green)" : "var(--red)"}" stroke-width="2.5" stroke-linejoin="round" vector-effect="non-scaling-stroke"/></svg>`;
}

/* ---------------- Petits morceaux d'interface ---------------- */

const initial = (p) => esc(((p?.display_name || p?.username || "?").trim()[0] || "?").toUpperCase());
const who = (p) => p ? `<a href="#/u/${encodeURIComponent(p.username)}">${esc(p.display_name || p.username)}</a>` : "Quelqu'un";
function progressBar(owned, total) {
  const pct = total ? Math.round((owned / total) * 100) : 0;
  return `<div class="bar"><i style="width:${pct}%"></i></div><div class="bar-label"><span>${owned} / ${total}</span><span>${pct} %</span></div>`;
}
function cardTile(c, counts, setLabel) {
  const { qty, trade, want } = counts;
  const cls = qty ? (trade ? "owned trading" : "owned") : want ? "wanted missing" : "missing";
  const info = priceInfo(S.prices.get(c.id));
  return `<button class="card ${cls}" data-card="${esc(c.id)}">
    <div class="frame">
      ${c.img ? `<img loading="lazy" src="${esc(c.img)}" alt="${esc(c.name)}">` : `<div class="noimg">${esc(c.name)}</div>`}
      ${qty ? `<span class="badge">×${qty}</span>` : ""}
      ${want ? `<span class="badge want">★${want > 1 ? want : ""}</span>` : ""}
      ${trade ? `<span class="badge trade">⇄${trade}</span>` : ""}
    </div>
    <div class="meta"><b>${esc(c.name)}</b><small>${esc(c.no)}${setLabel ? " · " + esc(setLabel) : ""}</small>
      ${info ? `<span class="price">${money(info.v)} ${trend(info.diff, info.prev)}</span>` : ""}</div>
  </button>`;
}
const matches = (c, q) => !q || c.name.toLowerCase().includes(q.toLowerCase()) || c.no.toLowerCase().includes(q.toLowerCase());
/* ---------------- Filtres (set, statut et filtres propres à chaque jeu) ---------------- */

// Chaque jeu décrit ses filtres dans data/games.json : { key, label, split?, sort: "num"?, prefix? }
const BASE_FILTERS = { q: "", set: "", status: "" };
const nfkc = (v) => (v == null ? "" : String(v).normalize("NFKC").trim());
const VG_SERIES = [["DZ", "Divinez (DZ)"], ["D", "overDress (D)"], ["V", "Série V (V)"], ["G", "Série G (G)"], ["O", "Série originale"], ["X", "Autres produits"]];
function specOf(game) {
  const filters = game?.filters || [];
  const by = game?.groupBy || "category";
  const groupOf = by === "vanguard"
    ? (set) => { const m = (set.short || "").match(/^(DZ|D|V|G)-/); return m ? m[1] : set.short ? "O" : "X"; }
    : (set) => set[by] || "Autres";
  const strip = game?.stripName ? new RegExp(game.stripName, "i") : null;
  return {
    filters, groupOf,
    setName: (s) => (strip ? s.name.replace(strip, "") : s.name) || s.name,
    groups(sets) {
      if (by === "vanguard") return VG_SERIES.map(([k, name]) => [k, name, sets.filter((s) => groupOf(s) === k)]).filter(([, , l]) => l.length);
      const keys = [...new Set(sets.map(groupOf))];
      if (game?.groupSort === "alpha") keys.sort((a, b) => a.localeCompare(b, "fr"));
      return keys.map((k) => [k, k, sets.filter((s) => groupOf(s) === k)]);
    },
  };
}
const valuesOf = (c, flt) => {
  const v = c[flt.key];
  if (v == null || v === "") return [];
  const arr = Array.isArray(v) ? v : flt.split ? String(v).split(flt.split) : [v];
  return [...new Set(arr.map(nfkc).filter(Boolean))];
};
const emptyFilters = (spec) => ({ ...BASE_FILTERS, ...Object.fromEntries(spec.filters.map((x) => [x.key, ""])) });
function loadFilters(scope, spec) {
  try { return { ...emptyFilters(spec), ...JSON.parse(sessionStorage.getItem("filters-" + scope) || "{}") }; } catch { return emptyFilters(spec); }
}
function applyFilters(rows, f, spec) {
  const q = (f.q || "").trim().toLowerCase();
  return rows.filter(({ c, s }) => {
    if (f.set && s.key !== f.set && !(f.set.startsWith("serie:") && spec.groupOf(s) === f.set.slice(6))) return false;
    for (const flt of spec.filters) {
      const want = f[flt.key]; if (!want) continue;
      const vals = valuesOf(c, flt);
      if (want === "-" ? vals.length : !vals.includes(want)) return false;
    }
    if (f.status) {
      const e = mine(c.id);
      if ((f.status === "owned" && !e.qty) || (f.status === "missing" && e.qty) || (f.status === "trade" && !e.trade) || (f.status === "want" && !e.want)) return false;
    }
    return !q || c.name.toLowerCase().includes(q) || c.no.toLowerCase().includes(q);
  });
}
// Liste les valeurs présentes, avec leur nombre de cartes, en tenant compte des autres filtres.
function facet(rows, f, spec, flt) {
  const counts = new Map();
  applyFilters(rows, { ...f, [flt.key]: "" }, spec).forEach(({ c }) => {
    const vals = valuesOf(c, flt);
    (vals.length ? vals : ["-"]).forEach((v) => counts.set(v, (counts.get(v) || 0) + 1));
  });
  return counts;
}
const numSort = (a, b) => (a[0] === "-") - (b[0] === "-") || (Number(a[0]) - Number(b[0])) || String(a[0]).localeCompare(String(b[0]));
const countSort = (a, b) => (a[0] === "-") - (b[0] === "-") || b[1] - a[1] || String(a[0]).localeCompare(String(b[0]));
function mountFilters(el, rows, f, { spec, withSet, sets = [], scope, onChange, placeholder }) {
  const select = (flt) => {
    const counts = facet(rows, f, spec, flt);
    const key = flt.key;
    const opts = [...counts.entries()].sort(flt.sort === "num" ? numSort : countSort);
    if (opts.length < 2 && !f[key]) return "";  // filtre inutile pour ces cartes
    if (f[key] && !counts.has(f[key])) opts.unshift([f[key], 0]);
    return `<label class="filter"><span>${esc(flt.label)}</span><select data-k="${esc(key)}">
      <option value="">Tous</option>
      ${opts.map(([v, n]) => `<option value="${esc(v)}" ${v === f[key] ? "selected" : ""}>${esc(v === "-" ? "(aucun)" : (flt.prefix || "") + v)} (${n})</option>`).join("")}
    </select></label>`;
  };
  const setSelect = () => {
    const groups = spec.groups(sets);
    const one = groups.length === 1;
    const opt = (s) => `<option value="${esc(s.key)}" ${s.key === f.set ? "selected" : ""}>${esc(setLabel(s))} — ${esc(spec.setName(s))}</option>`;
    return `<label class="filter wide"><span>Set</span><select data-k="set"><option value="">Tous les sets</option>
      ${one ? groups[0][2].map(opt).join("") : groups.map(([k, name, l]) => `<optgroup label="${esc(name)}">
        <option value="serie:${esc(k)}" ${f.set === "serie:" + k ? "selected" : ""}>Tout : ${esc(name)}</option>
        ${l.map(opt).join("")}
      </optgroup>`).join("")}</select></label>`;
  };
  const statuses = [["", "Toutes"], ["owned", "Possédées"], ["missing", "Manquantes"], ["trade", "À trade"], ["want", "Recherchées"]];
  const render = () => {
    const keys = ["set", "status", ...spec.filters.map((x) => x.key)];
    const active = keys.filter((k) => f[k] && (withSet || k !== "set")).length + (f.q ? 1 : 0);
    el.innerHTML = `<div class="filter-bar">
      <input class="search" data-k="q" type="search" placeholder="${esc(placeholder)}" value="${esc(f.q)}">
      <div class="filter-grid">
        ${withSet ? setSelect() : ""}
        ${spec.filters.map(select).join("")}
      </div>
      ${S.me ? `<div class="chips">${statuses.map(([v, l]) => `<button class="chip ${v === f.status ? "on" : ""}" data-status="${v}">${l}</button>`).join("")}</div>` : ""}
      ${active ? `<button class="link-btn" data-reset>Effacer les filtres (${active})</button>` : ""}
    </div>`;
  };
  const changed = (rerender) => {
    try { sessionStorage.setItem("filters-" + scope, JSON.stringify(f)); } catch { /* */ }
    if (rerender) {
      const focus = document.activeElement?.dataset?.k;
      render();
      if (focus === "q") { const i = el.querySelector('[data-k="q"]'); i.focus(); i.setSelectionRange(i.value.length, i.value.length); }
    }
    onChange();
  };
  el.addEventListener("change", (ev) => { const k = ev.target.dataset.k; if (k && k !== "q") { f[k] = ev.target.value; changed(true); } });
  let t;
  el.addEventListener("input", (ev) => {
    if (ev.target.dataset.k !== "q") return;
    f.q = ev.target.value;
    clearTimeout(t); t = setTimeout(() => changed(true), 200);
  });
  el.addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-status]");
    if (b) { f.status = b.dataset.status; changed(true); return; }
    if (ev.target.closest("[data-reset]")) { Object.keys(f).forEach((k) => { f[k] = ""; }); changed(true); }
  });
  render();
}

function needLogin(what) {
  app.innerHTML = `<div class="form"><h1>${esc(what)}</h1><p>Connectez-vous pour voir cette page.</p>
    <div class="row-btns"><a class="btn primary" href="#/compte">Se connecter</a></div></div>`;
}

/* ================= Pages ================= */

// Catalogue : sets d'un jeu
async function viewCatalog(gid) {
  S.game = gid = gid || S.game || S.games[0]?.id;
  const cat = await loadGame(gid);
  if (!cat) { app.innerHTML = `<p class="empty">Aucun jeu configuré.</p>`; return; }
  const all = cat.sets.flatMap((s) => s.cards);
  const uniq = all.filter((c) => mine(c.id).qty).length;
  const copies = all.reduce((t, c) => t + mine(c.id).qty, 0);
  let value = 0, before = 0;
  all.forEach((c) => { const q = mine(c.id).qty, i = priceInfo(S.prices.get(c.id)); if (q && i) { value += q * i.v; before += q * (i.prev ?? i.v); } });
  const q = sessionStorage.getItem("q-" + gid) || "";

  app.innerHTML = `
    ${S.games.length > 1 ? `<div class="games">${S.games.map((g) => `<a class="chip ${g.id === gid ? "on" : ""}" href="#/jeu/${g.id}">${esc(g.short || g.name)}</a>`).join("")}</div>` : ""}
    <h1>${esc(cat.game.name)}</h1>
    ${cat.sample ? `<p class="sub">Données d'exemple : lancez le script de collecte pour charger tous les sets.</p>` : ""}
    ${S.me ? `<div class="stats">
      <a class="stat link" href="#/moi/valeur"><b>${money(value)}</b><small>valeur estimée ${trend(value - before, before)}</small></a>
      <div class="stat"><b>${uniq}</b><small>cartes différentes</small></div>
      <div class="stat"><b>${copies}</b><small>exemplaires</small></div>
      <div class="stat"><b>${all.length ? Math.round((uniq / all.length) * 100) : 0} %</b><small>de ${all.length} cartes</small></div>
    </div>` : `<div class="notice-box">Vous consultez la liste des cartes. <a href="#/compte">Connectez-vous</a> pour créer votre cartable, mettre des cartes à trade et recevoir des alertes.</div>`}
    <div class="toolbar"><input class="search" id="q" type="search" placeholder="Chercher une carte (nom ou code) ou un set" value="${esc(q)}">
      <a class="btn primary" href="#/recherche/${gid}">Filtrer les cartes</a></div>
    <div id="results"></div>`;

  const draw = () => {
    const qv = $("#q").value.trim();
    sessionStorage.setItem("q-" + gid, qv);
    const sets = cat.sets.filter((s) => !qv || `${s.code} ${s.name}`.toLowerCase().includes(qv.toLowerCase()));
    let html = sets.length ? `<div class="sets">${sets.map((s) => {
      const owned = s.cards.filter((c) => mine(c.id).qty).length;
      return `<a class="set" href="#/set/${gid}/${s.key}">${s.image ? `<img class="set-img" loading="lazy" src="${esc(s.image)}" alt="">` : ""}
        <div class="code">${esc(setLabel(s))}<span class="lang">${s.lang.toUpperCase()}</span></div>
        <div class="name">${esc(s.name)}</div>${S.me ? progressBar(owned, s.cards.length) : `<div class="bar-label"><span>${s.cards.length} cartes</span></div>`}</a>`;
    }).join("")}</div>` : "";
    if (qv.length >= 2) {
      const hits = [];
      cat.sets.forEach((s) => s.cards.forEach((c) => { if (matches(c, qv)) hits.push([c, s]); }));
      if (hits.length) html += `<h2>Cartes (${hits.length})</h2><div class="cards">${hits.slice(0, 120).map(([c, s]) => cardTile(c, mine(c.id), s.short)).join("")}</div>`;
    }
    $("#results").innerHTML = html || (cat.sets.length ? `<p class="empty">Aucun résultat.</p>`
      : `<p class="empty">Les cartes de ce jeu ne sont pas encore chargées. La collecte automatique les ajoutera bientôt.</p>`);
  };
  $("#q").addEventListener("input", draw);
  draw();
}

// Un set
async function viewSet(gid, key) {
  const cat = await loadGame(gid);
  const s = cat?.sets.find((x) => x.key === key);
  if (!s) { app.innerHTML = `<p class="empty">Set introuvable. <a href="#/">Retour</a></p>`; return; }
  const spec = specOf(cat.game);
  const f = { ...loadFilters("set-" + gid, spec), set: "" };
  app.innerHTML = `
    <a class="back" href="#/jeu/${gid}">← ${esc(cat.game.name)}</a>
    ${s.image ? `<img class="set-banner" src="${esc(s.image)}" alt="${esc(s.name)}">` : ""}
    <h1>${esc(setLabel(s))} <span class="lang">${s.lang.toUpperCase()}</span></h1>
    <p class="sub">${esc(s.name)}${s.url ? ` · <a href="${esc(s.url)}" target="_blank" rel="noopener">liste officielle</a>` : ""}</p>
    <div id="prog"></div>
    <div id="filters"></div>
    <p class="sub" id="count"></p>
    <div class="cards" id="grid"></div>`;
  const rows = s.cards.map((c) => ({ c, s }));
  const draw = () => {
    const list = applyFilters(rows, f, spec);
    $("#prog").innerHTML = S.me ? progressBar(s.cards.filter((c) => mine(c.id).qty).length, s.cards.length) : "";
    $("#count").textContent = list.length === rows.length ? `${rows.length} cartes` : `${list.length} carte${list.length > 1 ? "s" : ""} sur ${rows.length}`;
    $("#grid").innerHTML = list.map(({ c }) => cardTile(c, mine(c.id))).join("") || `<p class="empty">Aucune carte ne correspond à ces filtres.</p>`;
  };
  mountFilters($("#filters"), rows, f, { spec, withSet: false, scope: "set-" + gid, onChange: draw, placeholder: "Filtrer ce set (nom ou code)" });
  S.redraw = draw;
  draw();
}

// Recherche dans toutes les cartes d'un jeu, avec filtres
async function viewSearch(gid, query) {
  S.game = gid = gid || S.game || S.games[0]?.id;
  const cat = await loadGame(gid);
  if (!cat) { app.innerHTML = `<p class="empty">Aucun jeu configuré.</p>`; return; }
  // Les filtres viennent de l'adresse (pour partager une recherche), sinon de la dernière recherche.
  const fromUrl = Object.fromEntries(new URLSearchParams(query || ""));
  const spec = specOf(cat.game);
  const f = Object.keys(fromUrl).length ? { ...emptyFilters(spec), ...fromUrl } : loadFilters("search-" + gid, spec);
  const rows = cat.sets.flatMap((s) => s.cards.map((c) => ({ c, s })));
  const PAGE = 60;
  let shown = PAGE;
  app.innerHTML = `
    <a class="back" href="#/jeu/${gid}">← ${esc(cat.game.name)}</a>
    <h1>Rechercher des cartes</h1>
    <div id="filters"></div>
    <p class="sub" id="count"></p>
    <div class="cards" id="grid"></div>
    <div class="more-row"><button class="btn" id="more" hidden>Afficher plus</button></div>`;
  let list = [];
  const draw = (keep) => {
    if (!keep) shown = PAGE;
    list = applyFilters(rows, f, spec);
    $("#count").textContent = `${list.length.toLocaleString("fr-CA")} carte${list.length > 1 ? "s" : ""}` +
      (list.length === rows.length ? " (ajoutez des filtres pour affiner)" : "");
    $("#grid").innerHTML = list.slice(0, shown).map(({ c, s }) => cardTile(c, mine(c.id), setLabel(s))).join("")
      || `<p class="empty">Aucune carte ne correspond à ces filtres.</p>`;
    $("#more").hidden = list.length <= shown;
    $("#more").textContent = `Afficher plus (${Math.min(PAGE, list.length - shown)} de plus sur ${(list.length - shown).toLocaleString("fr-CA")})`;
    // Garde les filtres dans l'adresse, pour pouvoir copier le lien
    const qs = new URLSearchParams(Object.entries(f).filter(([, v]) => v)).toString();
    history.replaceState(null, "", `#/recherche/${gid}${qs ? "?" + qs : ""}`);
  };
  $("#more").onclick = () => { shown += PAGE; draw(true); };
  mountFilters($("#filters"), rows, f, { spec, withSet: true, sets: cat.sets, scope: "search-" + gid, onChange: () => draw(false), placeholder: "Nom ou code de carte" });
  S.redraw = () => draw(true);
  draw(false);
}

// Profil / cartable d'une personne
async function viewProfile(username, tab = "collection") {
  const p = await S.db.profileByName(username);
  if (!p) { app.innerHTML = `<p class="empty">Ce joueur n'existe pas. <a href="#/joueurs">Chercher un joueur</a></p>`; return; }
  const isMe = S.me?.id === p.id;
  const [items, prices, followers, following] = await Promise.all([
    isMe ? [...S.items].map(([card_id, v]) => ({ card_id, ...v })) : S.db.binder(p.id),
    isMe ? [...S.prices].flatMap(([card_id, l]) => l.map((x) => ({ card_id, ...x }))) : S.db.prices(p.id),
    S.db.followers(p.id), S.db.following(p.id),
  ]);
  const hits = await lookup(items.map((x) => x.card_id));
  const priceMap = new Map();
  prices.forEach((x) => { if (!priceMap.has(x.card_id)) priceMap.set(x.card_id, []); priceMap.get(x.card_id).push({ d: x.d, v: Number(x.v) }); });
  const iFollow = S.me && followers.some((f) => f.follower === S.me.id);
  const n = (k) => items.filter((x) => x[k] > 0).length;
  const tabs = [["collection", "Collection", n("qty")], ["trade", "À trade", n("trade")], ["recherche", "Recherchées", n("want")], ["valeur", "Valeur", null]];
  const field = { collection: "qty", trade: "trade", recherche: "want" }[tab];
  const base = `#/u/${encodeURIComponent(p.username)}`;

  let body = "";
  if (tab === "valeur") {
    let now = 0, before = 0;
    const rows = items.filter((x) => x.qty && priceMap.get(x.card_id)).map((x) => {
      const i = priceInfo(priceMap.get(x.card_id)); now += x.qty * i.v; before += x.qty * (i.prev ?? i.v); return { ...x, i };
    }).sort((a, b) => b.qty * b.i.v - a.qty * a.i.v);
    body = `<div class="stats"><div class="stat"><b>${money(now, p.currency)}</b><small>valeur estimée ${trend(now - before, before)}</small></div>
      <div class="stat"><b>${rows.length}</b><small>cartes avec un prix</small></div></div>
      ${rows.length ? `<div class="list">${rows.map((r) => listRow(r.card_id, hits, `${r.qty} × ${money(r.i.v, p.currency)} ${trend(r.i.diff, r.i.prev)}`, `<span class="n own">${money(r.qty * r.i.v, p.currency)}</span>`)).join("")}</div>`
        : `<p class="empty">Aucun prix noté.${isMe ? " Ouvrez une carte pour ajouter son prix." : ""}</p>`}`;
  } else {
    const rows = items.filter((x) => x[field] > 0).sort((a, b) => a.card_id.localeCompare(b.card_id, "en", { numeric: true }));
    const groups = new Map();
    rows.forEach((r) => { const h = hits.get(r.card_id); const g = h ? `${h.set.short || h.set.code} · ${h.set.name}` : "Autres"; if (!groups.has(g)) groups.set(g, []); groups.get(g).push(r); });
    body = rows.length ? `<div class="share-row"><button class="btn primary" id="share">Partager cette liste</button><button class="btn" id="copyText">Copier en texte</button></div>
      ${[...groups].map(([g, l]) => `<h2>${esc(g)}</h2><div class="list">${l.map((r) => listRow(r.card_id, hits, "", `<span class="n ${field === "qty" ? "own" : ""}">×${r[field]}</span>`)).join("")}</div>`).join("")}`
      : `<p class="empty">${isMe ? { collection: "Votre collection est vide. Allez dans « Cartes » et ouvrez une carte pour l'ajouter.", trade: "Aucune carte à trade. Ouvrez une carte de votre collection et augmentez « À trade ».", recherche: "Aucune carte recherchée. Ouvrez une carte et augmentez « Recherchées »." }[tab] : "Rien ici pour l'instant."}</p>`;
    S.shareText = () => `${{ collection: "Collection", trade: "Cartes à trade", recherche: "Cartes recherchées" }[tab]} de ${p.display_name || p.username} :\n` +
      [...groups].map(([g, l]) => `\n${g}\n` + l.map((r) => `  ${r.card_id.split(":").slice(1).join(":")}  ${cardName(hits, r.card_id)}  ×${r[field]}`).join("\n")).join("\n");
  }

  app.innerHTML = `
    <div class="profile-head"><div class="big-av">${initial(p)}</div>
      <div><h1>${esc(p.display_name || p.username)}</h1><div class="handle">@${esc(p.username)}</div></div>
      <div class="actions">${isMe ? `<a class="btn" href="#/compte">Modifier mon profil</a>`
        : S.me ? `<button class="btn ${iFollow ? "" : "primary"}" id="followBtn">${iFollow ? "Suivi ✓" : "Suivre"}</button>` : ""}</div></div>
    ${p.bio ? `<p class="bio">${esc(p.bio)}</p>` : ""}
    <div class="counts"><b>${followers.length}</b> abonné${followers.length > 1 ? "s" : ""} · <b>${following.length}</b> abonnement${following.length > 1 ? "s" : ""}</div>
    <div class="tabs">${tabs.map(([k, l, c]) => `<a class="${k === tab ? "on" : ""}" href="${base}/${k}">${l}${c != null ? ` <small>${c}</small>` : ""}</a>`).join("")}</div>
    ${body}`;

  S.profileOwner = isMe ? null : { profile: p, items: new Map(items.map((x) => [x.card_id, x])) };
  $("#followBtn")?.addEventListener("click", async () => {
    try { iFollow ? await S.db.unfollow(p.id) : await S.db.follow(p.id); route(true); } catch (e) { toast(e.message); }
  });
  $("#copyText")?.addEventListener("click", () => copy(S.shareText(), "Liste copiée"));
  $("#share")?.addEventListener("click", async () => {
    const url = location.href.split("#")[0] + `${base}/${tab}`;
    if (navigator.share) { try { await navigator.share({ title: document.title, url }); } catch { /* annulé */ } } else copy(url, "Lien copié");
  });
}
function listRow(id, hits, sub, right) {
  const h = hits.get(id);
  return `<button class="row" data-card="${esc(id)}">${h?.card.img ? `<img loading="lazy" src="${esc(h.card.img)}" alt="">` : ""}
    <span class="txt"><b>${esc(cardName(hits, id))}</b><small>${esc(id.split(":").slice(1).join(":"))}${sub ? " · " + sub : ""}</small></span>
    <span class="right">${right}</span></button>`;
}

// Échanges : correspondances
async function viewTrades() {
  if (!S.me) return needLogin("Échanges");
  const rows = await S.db.matches();
  const hits = await lookup(rows.map((r) => r.card_id));
  const section = (dir, title, empty, label) => {
    const people = new Map();
    rows.filter((r) => r.direction === dir).forEach((r) => {
      if (!people.has(r.other_id)) people.set(r.other_id, { p: r.profile, cards: [] });
      people.get(r.other_id).cards.push(r);
    });
    const list = [...people.values()].sort((a, b) => b.cards.length - a.cards.length);
    return `<h2>${title}</h2>${list.length ? list.map(({ p, cards }) => `<div class="person">
      <div class="person-top"><div class="av">${initial(p)}</div><div>${who(p)}<br><small>${cards.length} carte${cards.length > 1 ? "s" : ""} ${label}</small></div></div>
      <div class="chips-cards">${cards.map((c) => `<button class="chip-card" data-card="${esc(c.card_id)}">${esc(cardName(hits, c.card_id))} <small>${esc(c.card_id.split(":").slice(1).join(":"))} · ×${c.their_count}</small></button>`).join("")}</div>
    </div>`).join("") : `<p class="empty">${empty}</p>`}`;
  };
  app.innerHTML = `<h1>Échanges</h1>
    <p class="sub">Les correspondances entre votre cartable et celui des autres joueurs. Contactez-les à la boutique ou là où vous jouez ensemble.</p>
    ${section("they_have", "Ils ont à trade ce que vous recherchez", "Personne pour l'instant. Ajoutez des cartes « Recherchées » pour recevoir des alertes.", "que vous recherchez")}
    ${section("they_want", "Ils recherchent ce que vous avez à trade", "Personne pour l'instant. Mettez des cartes « À trade » dans votre cartable.", "que vous avez à trade")}`;
}

// Joueurs
async function viewPlayers() {
  const following = S.me ? await S.db.following(S.me.id) : [];
  app.innerHTML = `<h1>Joueurs</h1>
    <div class="toolbar"><input class="search" id="q" type="search" placeholder="Chercher un joueur (nom ou @nom)"></div>
    <div id="results"></div>
    ${S.me ? `<h2>Vous suivez (${following.length})</h2><div class="list">${following.map((f) => personRow(f.profile)).join("") || `<p class="empty">Vous ne suivez personne pour l'instant.</p>`}</div>` : ""}`;
  let t;
  $("#q").addEventListener("input", () => {
    clearTimeout(t);
    t = setTimeout(async () => {
      const q = $("#q").value.trim().replace(/^@/, "");
      if (q.length < 2) { $("#results").innerHTML = ""; return; }
      const list = await S.db.searchProfiles(q);
      $("#results").innerHTML = `<div class="list">${list.map(personRow).join("") || `<p class="empty">Aucun joueur trouvé.</p>`}</div>`;
    }, 250);
  });
}
const personRow = (p) => p ? `<a class="row" href="#/u/${encodeURIComponent(p.username)}"><span class="av" style="width:32px;height:32px;border-radius:99px;background:var(--panel-2);display:grid;place-items:center;color:var(--gold);font-weight:700">${initial(p)}</span>
  <span class="txt"><b>${esc(p.display_name || p.username)}</b><small>@${esc(p.username)}</small></span></a>` : "";

// Notifications
async function viewNotifs() {
  if (!S.me) return needLogin("Notifications");
  const list = await S.db.notifications();
  const hits = await lookup(list.filter((n) => n.card_id).map((n) => n.card_id));
  const when = (d) => new Date(d).toLocaleString("fr-CA", { dateStyle: "medium", timeStyle: "short" });
  app.innerHTML = `<h1>Notifications</h1>${list.length ? list.map((n) => {
    const card = n.card_id ? `<button class="link" data-card="${esc(n.card_id)}">${esc(cardName(hits, n.card_id))}</button>` : "";
    const [ico, text] = {
      trade_match: ["⇄", `${who(n.profile)} a mis à trade ${card}, une carte que vous recherchez.`],
      followed_new_cards: ["＋", n.count > 1 ? `${who(n.profile)} a ajouté ${n.count} cartes à sa collection, dont ${card}.` : `${who(n.profile)} a ajouté ${card} à sa collection.`],
      new_follower: ["★", `${who(n.profile)} vous suit maintenant.`],
    }[n.kind] || ["•", n.kind];
    return `<div class="notif ${n.read_at ? "" : "unread"}"><span class="ico">${ico}</span><div class="body">${text}<small>${when(n.created_at)}</small></div></div>`;
  }).join("") : `<p class="empty">Aucune notification. Vous serez averti quand quelqu'un met à trade une carte que vous recherchez.</p>`}`;
  if (list.some((n) => !n.read_at)) { await S.db.markAllRead(); refreshBell(); }
}

// Compte
/* ---------------- App installable ---------------- */

const standalone = () => matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
function installBox() {
  if (standalone()) return "";
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent);
  return `<div class="form install"><h2 style="margin-top:0">Installer l'app sur votre téléphone</h2>
    <p>Cartable TCG s'installe comme une app : une icône sur l'écran d'accueil, plein écran, sans passer par un magasin d'apps.</p>
    ${S.installEvt ? `<div class="row-btns"><button class="btn primary" data-install>Installer Cartable TCG</button></div>` : ""}
    <ul class="steps">
      <li ${ios ? 'class="here"' : ""}><b>iPhone / iPad (Safari)</b> : touchez Partager <span aria-hidden="true">⎋</span>, puis « Sur l'écran d'accueil ».</li>
      <li ${!ios ? 'class="here"' : ""}><b>Android (Chrome)</b> : menu ⋮, puis « Installer l'application » (ou « Ajouter à l'écran d'accueil »).</li>
    </ul></div>`;
}
window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault(); S.installEvt = e;
  $("#installBtn").hidden = false;
  if (S.db && location.hash.startsWith("#/compte")) route();
});
document.addEventListener("click", async (ev) => {
  if (!ev.target.closest("[data-install], #installBtn") || !S.installEvt) return;
  S.installEvt.prompt();
  const { outcome } = await S.installEvt.userChoice;
  if (outcome === "accepted") { S.installEvt = null; $("#installBtn").hidden = true; toast("Cartable TCG est installé !"); }
});
window.addEventListener("appinstalled", () => { S.installEvt = null; $("#installBtn").hidden = true; });
if ("serviceWorker" in navigator && location.protocol === "https:") {
  navigator.serviceWorker.register("sw.js").catch(() => { /* le site fonctionne sans */ });
}

async function viewAccount() {
  if (!S.me) {
    app.innerHTML = `<div class="form"><h1>Connexion</h1>
      <p>Entrez votre courriel. ${S.db.demo ? "En mode démo, la connexion est immédiate." : "Vous recevrez un lien : cliquez dessus pour vous connecter, sans mot de passe."}</p>
      <label for="email">Courriel</label><input id="email" type="email" autocomplete="email" placeholder="vous@exemple.ca">
      <div class="row-btns"><button class="btn primary" id="go">${S.db.demo ? "Entrer en mode démo" : "M'envoyer le lien"}</button></div>
      <p class="hint" id="msg"></p>
      <div id="codeBox" hidden>
        <label for="code">Ou entrez le code reçu dans le courriel <span class="hint">(pratique dans l'app installée sur le téléphone)</span></label>
        <input id="code" inputmode="numeric" autocomplete="one-time-code" maxlength="10" placeholder="123456">
        <div class="row-btns"><button class="btn" id="verify">Valider le code</button></div>
      </div></div>
    ${installBox()}`;
    $("#go").onclick = async () => {
      const email = $("#email").value.trim();
      if (!S.db.demo && !/^\S+@\S+\.\S+$/.test(email)) { $("#msg").textContent = "Entrez un courriel valide."; return; }
      $("#go").disabled = true;
      try {
        await S.db.signIn(email);
        if (!S.db.demo) { $("#msg").textContent = "C'est envoyé ! Ouvrez le courriel et cliquez sur le lien. Vérifiez aussi les pourriels."; $("#codeBox").hidden = !S.db.verifyCode; }
      } catch (e) { $("#msg").textContent = "Erreur : " + e.message; }
      $("#go").disabled = false;
    };
    if ($("#verify")) $("#verify").onclick = async () => {
      const code = $("#code").value.replace(/\D/g, "");
      if (code.length < 6) { $("#msg").textContent = "Le code a au moins 6 chiffres."; return; }
      $("#verify").disabled = true;
      try { await S.db.verifyCode($("#email").value.trim(), code); }
      catch (e) { $("#msg").textContent = /expired|invalid/i.test(e.message) ? "Code invalide ou expiré. Demandez un nouveau courriel." : "Erreur : " + e.message; }
      $("#verify").disabled = false;
    };
    return;
  }
  const p = S.profile || {};
  app.innerHTML = `
    ${p.username?.startsWith("joueur_") ? `<div class="notice-box">Choisissez un nom d'utilisateur : c'est lui que les autres verront et chercheront.</div>` : ""}
    <div class="form"><h1>Mon profil</h1>
      <label for="un">Nom d'utilisateur</label>
      <input id="un" value="${esc(p.username)}" autocapitalize="none" autocomplete="username" spellcheck="false" maxlength="24" aria-describedby="unHelp">
      <p class="field-help" id="unHelp"></p>
      <label for="dn">Nom affiché <span class="hint">(celui que les autres voient, les espaces et les majuscules sont permis)</span></label><input id="dn" value="${esc(p.display_name)}" maxlength="40">
      <label for="bio">Présentation <span class="hint">(ex. : decks joués, boutique où vous échangez)</span></label><textarea id="bio" maxlength="280">${esc(p.bio)}</textarea>
      <label for="cur">Devise des prix</label><select id="cur">${["CAD", "USD", "EUR", "JPY"].map((c) => `<option ${c === p.currency ? "selected" : ""}>${c}</option>`).join("")}</select>
      <div class="row-btns"><button class="btn primary" id="save">Enregistrer</button><a class="btn" href="#/u/${encodeURIComponent(p.username || "")}">Voir mon cartable</a></div>
      <p class="hint" id="msg"></p></div>
    <div class="form"><h2 style="margin-top:0">Importer ma liste de la phase 1</h2>
      <p>Choisissez votre ancien fichier <code>collection.json</code> (Vanguard) : vos quantités, cartes recherchées et prix seront ajoutés à votre cartable.</p>
      <input type="file" id="file" accept=".json,application/json"><p class="hint" id="imsg"></p></div>
    <div class="form"><h2 style="margin-top:0">Compte</h2><p class="hint">${esc(S.me.email || "")}</p>
      <div class="row-btns"><button class="btn" id="out">Se déconnecter</button><button class="btn danger" id="del">Supprimer mon compte</button></div></div>
    ${installBox()}`;

  const msg = $("#msg");
  // Nom d'utilisateur : on corrige en direct ce qui peut l'être (espaces, majuscules, accents)
  // et on explique clairement ce qui ne va pas, avant même d'enregistrer.
  const un = $("#un"), unHelp = $("#unHelp");
  const checkUsername = () => {
    const raw = un.value;
    const fixed = raw.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, "_");
    if (fixed !== raw) {
      const pos = un.selectionStart;
      un.value = fixed;
      try { un.setSelectionRange(pos, pos); } catch { /* */ }
    }
    const v = un.value;
    let problem = "";
    if (/[^a-z0-9_-]/.test(v)) problem = `Caractère non permis : « ${[...new Set(v.match(/[^a-z0-9_-]/g))].join(" ")} ». Seuls les lettres, chiffres, _ et - sont acceptés.`;
    else if (v.length < 3) problem = "Au moins 3 caractères.";
    unHelp.className = "field-help " + (problem ? "bad" : "ok");
    unHelp.textContent = problem || `✓ Votre page sera …/#/u/${v}` + (fixed !== raw ? "  (espaces remplacés par _)" : "");
    un.setAttribute("aria-invalid", problem ? "true" : "false");
    $("#save").disabled = !!problem;
    return !problem;
  };
  un.addEventListener("input", () => { msg.textContent = ""; checkUsername(); });
  checkUsername();
  $("#save").onclick = async () => {
    if (!checkUsername()) { un.focus(); return; }
    const patch = { username: $("#un").value.trim().toLowerCase(), display_name: $("#dn").value.trim() || null, bio: $("#bio").value.trim() || null, currency: $("#cur").value };
    if (!/^[a-z0-9_-]{3,24}$/.test(patch.username)) { msg.textContent = "Nom d'utilisateur invalide : 3 à 24 caractères, lettres minuscules, chiffres, _ ou -."; return; }
    try { S.profile = await S.db.updateProfile(patch); msg.textContent = "Enregistré."; renderHeader(); }
    catch (e) {
      if (/unique|duplicate/i.test(e.message)) {
        unHelp.className = "field-help bad"; unHelp.textContent = "Ce nom d'utilisateur est déjà pris. Essayez-en un autre.";
        un.setAttribute("aria-invalid", "true"); un.focus(); msg.textContent = "";
      } else msg.textContent = "Erreur : " + e.message;
    }
  };
  const imsg = $("#imsg");
  $("#file").onchange = async (ev) => {
    const f = ev.target.files[0]; if (!f) return;
    try {
      const data = JSON.parse(await f.text());
      const entries = Object.entries(data.cards || {});
      const items = entries.map(([no, e]) => ({ card_id: `vanguard:${no}`, qty: e.qty || 0, trade: 0, want: e.want || 0 }));
      imsg.textContent = `Import de ${items.length} cartes…`;
      await S.db.importItems(items);
      for (const [no, e] of entries) for (const pr of e.prices || []) await S.db.addPrice(`vanguard:${no}`, pr.d, pr.v);
      await loadMine();
      imsg.textContent = `Terminé : ${items.length} cartes importées.`;
    } catch (e) { imsg.textContent = "Fichier illisible : " + e.message; }
  };
  $("#out").onclick = () => S.db.signOut();
  $("#del").onclick = async () => {
    if (!confirm("Supprimer définitivement votre compte, votre cartable, vos prix et vos abonnements ?")) return;
    try { await S.db.deleteAccount(); toast("Compte supprimé"); location.hash = "#/"; } catch (e) { toast(e.message); }
  };
}

/* ================= Fiche de carte ================= */

async function openCard(id) {
  const hits = await lookup([id]);
  const h = hits.get(id);
  if (!h) { toast("Carte introuvable dans la liste"); return; }
  const { card: c, set: s } = h;
  const gid = id.split(":")[0];
  const game = S.games.find((g) => g.id === gid);
  const owner = S.profileOwner;
  const others = await S.db.whoHas(id).catch(() => []);
  const traders = others.filter((x) => x.trade > 0 && x.user_id !== S.me?.id);
  const seekers = others.filter((x) => x.want > 0 && x.user_id !== S.me?.id);
  const tpl = game?.official?.[s.lang];
  const official = !tpl ? null : /\{(no|oid)\}/.test(tpl)
    ? (tpl.includes("{oid}") && c.oid == null ? null : tpl.replace("{no}", encodeURIComponent(c.no)).replace("{oid}", c.oid))
    : tpl + encodeURIComponent(c.no);

  const draw = () => {
    const e = mine(id), prices = S.prices.get(id) || [], info = priceInfo(prices);
    const counter = (k, label, hint) => `<div class="counter sm"><span>${label}</span>
      <button data-d="${k}:-1" aria-label="Retirer">−</button><b>${e[k]}</b><button data-d="${k}:1" aria-label="Ajouter">+</button>${hint ? `<small>${hint}</small>` : ""}</div>`;
    const show = (v) => (Array.isArray(v) ? v.join(", ") : v);
    const fields = [["Set", `${setLabel(s)} — ${s.name}`], ...(game?.fields || [["type", "Type"], ["rarity", "Rareté"]]).map(([k, label]) => [label, show(c[k])])]
      .filter(([, v]) => v != null && v !== "");
    $("#cardDetail").innerHTML = `<div class="detail">
      ${c.img ? `<img src="${esc(c.img)}" alt="${esc(c.name)}">` : ""}
      <div>
        <div class="no">${esc(c.no)}</div><h3>${esc(c.name)}</h3>
        <dl>${fields.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join("")}</dl>
        ${owner ? (() => { const o = owner.items.get(id) || {}; return `<div class="owner-note">Chez ${esc(owner.profile.display_name || owner.profile.username)} : ${o.qty || 0} possédée(s)${o.trade ? `, <b>${o.trade} à trade</b>` : ""}${o.want ? `, ${o.want} recherchée(s)` : ""}</div>`; })() : ""}
        ${S.me ? `${counter("qty", "Possédées")}${counter("trade", "À trade", e.qty ? `max ${e.qty}` : "")}${counter("want", "Recherchées")}
          <div class="prices">
            <div class="price-now"><span>Ma valeur</span><b>${info ? money(info.v) : "—"}</b>${info ? trend(info.diff, info.prev) : ""}${info ? `<small>au ${esc(info.d)}</small>` : ""}</div>
            ${spark(prices)}
            ${prices.length ? `<ul class="history">${[...prices].reverse().map((p) => `<li><span>${esc(p.d)}</span><span>${money(p.v)}</span><button data-del="${esc(p.d)}" aria-label="Supprimer ce prix">✕</button></li>`).join("")}</ul>` : ""}
            <div class="add-price"><input id="pv" type="text" inputmode="decimal" autocomplete="off" placeholder="Prix (${esc(S.profile?.currency || "CAD")})"><input id="pd" type="date" value="${today()}"><button data-act="add">Ajouter</button></div>
          </div>` : `<p class="readonly-note"><a href="#/compte">Connectez-vous</a> pour l'ajouter à votre cartable.</p>`}
        <div class="who">
          <h4>À trade chez (${traders.length})</h4>${traders.map((x) => `${who(x.profile)} <small>×${x.trade}</small>`).join(" ") || `<small>personne</small>`}
          <h4>Recherchée par (${seekers.length})</h4>${seekers.map((x) => `${who(x.profile)} <small>×${x.want}</small>`).join(" ") || `<small>personne</small>`}
        </div>
        ${official ? `<p><a href="${esc(official)}" target="_blank" rel="noopener">Voir la fiche officielle</a></p>` : ""}
      </div></div>`;
  };
  $("#cardDetail").onclick = async (ev) => {
    if (ev.target.closest(".who a")) { $("#cardDialog").close(); return; }
    const b = ev.target.closest("[data-d],[data-del],[data-act]"); if (!b) return;
    if (b.dataset.d) {
      const [k, d] = b.dataset.d.split(":");
      changeItem(id, { [k]: mine(id)[k] + Number(d) });
    } else if (b.dataset.del) {
      S.prices.set(id, (S.prices.get(id) || []).filter((p) => p.d !== b.dataset.del));
      S.db.deletePrice(id, b.dataset.del).catch((e) => toast(e.message));
    } else if (b.dataset.act === "add") {
      const v = parseFloat(String($("#pv").value).replace(",", ".")), d = $("#pd").value || today();
      if (!(v >= 0)) { toast("Entrez un prix valide"); return; }
      const list = (S.prices.get(id) || []).filter((p) => p.d !== d);
      list.push({ d, v: Math.round(v * 100) / 100 }); list.sort((a, b) => a.d.localeCompare(b.d));
      S.prices.set(id, list);
      S.db.addPrice(id, d, Math.round(v * 100) / 100).then(() => toast("Prix ajouté"), (e) => toast(e.message));
    }
    draw();
  };
  draw();
  $("#cardDialog").showModal();
}

/* ================= En-tête, notifications, navigation ================= */

function renderHeader() {
  const acc = $("#account");
  if (S.me) { acc.textContent = ((S.profile?.display_name || S.profile?.username || "•").trim()[0] || "•").toUpperCase(); acc.classList.add("avatar"); acc.title = "Mon compte"; }
  else { acc.textContent = "Connexion"; acc.classList.remove("avatar"); acc.title = ""; }
  $("#bell").hidden = !S.me;
}
async function refreshBell() {
  if (!S.me) return;
  try { const n = await S.db.unreadCount(); $("#bellDot").hidden = !n; $("#bellDot").textContent = n > 99 ? "99+" : n; } catch { /* hors ligne */ }
}
let toastTimer;
function toast(msg) { const t = $("#toast"); t.textContent = msg; t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => (t.hidden = true), 2600); }
function copy(text, msg) {
  const done = () => toast(msg);
  if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text).then(done, () => toast("Copie impossible")); else toast("Copie impossible");
}

async function route(keepScroll) {
  const y = window.scrollY;
  const [path, query] = location.hash.replace(/^#\/?/, "").split("?");
  const parts = path.split("/").map(decodeURIComponent);
  S.redraw = null; S.profileOwner = null;
  document.querySelectorAll("[data-nav]").forEach((a) => a.classList.remove("active"));
  const nav = (k) => document.querySelector(`[data-nav="${k}"]`)?.classList.add("active");
  try {
    switch (parts[0]) {
      case "jeu": nav("cartes"); await viewCatalog(parts[1]); break;
      case "set": nav("cartes"); await viewSet(parts[1], parts[2]); break;
      case "recherche": nav("cartes"); await viewSearch(parts[1], query); break;
      case "u": if (S.me && parts[1] === S.profile?.username) nav("moi"); await viewProfile(parts[1], parts[2]); break;
      case "moi":
        nav("moi");
        if (!S.me) { needLogin("Mon cartable"); break; }
        await viewProfile(S.profile.username, parts[1]); break;
      case "echanges": nav("echanges"); await viewTrades(); break;
      case "joueurs": nav("joueurs"); await viewPlayers(); break;
      case "notifs": await viewNotifs(); break;
      case "compte": await viewAccount(); break;
      default: nav("cartes"); await viewCatalog();
    }
  } catch (e) {
    app.innerHTML = `<p class="empty">Un problème est survenu : ${esc(e.message)}</p>`;
  }
  window.scrollTo(0, keepScroll === true ? y : 0);
}

app.addEventListener("click", (ev) => { const b = ev.target.closest("[data-card]"); if (b) { ev.preventDefault(); openCard(b.dataset.card); } });
$("#cardDialog").addEventListener("close", () => { if (S.redraw) S.redraw(); else route(true); });
$("#cardDialog").addEventListener("click", (ev) => { if (ev.target === ev.currentTarget) ev.currentTarget.close(); });
window.addEventListener("hashchange", () => route());
document.addEventListener("visibilitychange", () => { if (!document.hidden) refreshBell(); });

/* ================= Thème jour / nuit ================= */

function applyTheme(t) {
  document.documentElement.dataset.theme = t;
  $("#themeBtn").textContent = t === "light" ? "☾" : "☀";
  $("#themeBtn").title = t === "light" ? "Passer au thème sombre" : "Passer au thème jour";
  document.querySelector('meta[name="theme-color"]').content = t === "light" ? "#2e1229" : "#160c1b";
}
applyTheme(document.documentElement.dataset.theme || "dark");
$("#themeBtn").addEventListener("click", () => {
  const t = document.documentElement.dataset.theme === "light" ? "dark" : "light";
  try { localStorage.setItem("theme", t); } catch { /* */ }
  applyTheme(t);
});

/* ================= Démarrage ================= */

(async () => {
  try {
    S.games = (await (await fetch("data/games.json", { cache: "no-cache" })).json()).games;
  } catch { app.innerHTML = `<p class="empty">Impossible de lire <code>data/games.json</code>. Ouvrez le site avec un petit serveur (voir le LISEZMOI).</p>`; return; }
  $("#notices").innerHTML = S.games.map((g) => g.notice ? `<p>${esc(g.notice)}</p>` : "").join("");
  const first = await loadGame(S.games[0].id);
  try {
    S.db = await openDb(first.sets.flatMap((s) => s.cards.map((c) => c.id)));
  } catch (e) {
    app.innerHTML = `<p class="empty">Connexion à la base impossible : ${esc(e.message)}</p>`; return;
  }
  $("#demoBar").hidden = !S.db.demo;
  $("#demoReset").onclick = async () => { S.db.reset(); S.me = S.db.user(); await loadMine(); renderHeader(); route(); };
  S.me = S.db.user();
  await loadMine();
  if (S.me && S.profile?.username?.startsWith("joueur_") && !location.hash) location.hash = "#/compte";
  S.db.onAuth(async (u) => {
    S.me = u; await loadMine(); renderHeader(); refreshBell();
    const target = u && S.profile?.username?.startsWith("joueur_") ? "#/compte" : location.hash;
    if (target !== location.hash) location.hash = target; else route();
  });
  renderHeader(); refreshBell(); setInterval(refreshBell, 60000);
  route();
})();

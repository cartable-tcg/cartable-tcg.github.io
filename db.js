/* Accès aux données.
 * - Avec Supabase configuré (config.js) : vraie base en ligne.
 * - Sinon : MODE DÉMO, une fausse base dans ce navigateur, avec quelques joueurs inventés.
 * Les deux offrent exactement les mêmes fonctions, utilisées par app.js.
 */

const cfg = window.CARTABLE_CONFIG || {};
export const DEMO = !(cfg.supabaseUrl && cfg.supabaseAnonKey);

const clean = (x) => ({ qty: x.qty | 0, trade: Math.min(x.trade | 0, x.qty | 0), want: x.want | 0 });

/* ====================================================================
 *  Supabase
 * ==================================================================== */
async function supabaseDb() {
  const { createClient } = await import("https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm");
  const sb = createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
  });
  const ok = ({ data, error }) => { if (error) throw new Error(error.message); return data; };
  let me = (await sb.auth.getSession()).data.session?.user ?? null;
  const listeners = new Set();
  sb.auth.onAuthStateChange((_e, session) => {
    const next = session?.user ?? null;
    if (next?.id !== me?.id) { me = next; listeners.forEach((f) => f(me)); }
  });
  const PROFILE = "id, username, display_name, bio, currency";
  const withProfiles = async (rows, key) => {
    const ids = [...new Set(rows.map((r) => r[key]).filter(Boolean))];
    if (!ids.length) return rows;
    const ps = ok(await sb.from("profiles").select(PROFILE).in("id", ids));
    const map = new Map(ps.map((p) => [p.id, p]));
    return rows.map((r) => ({ ...r, profile: map.get(r[key]) || null }));
  };
  // Les listes peuvent dépasser 1 000 lignes : on les lit par tranches.
  const all = async (build) => {
    const out = [];
    for (let from = 0; ; from += 1000) {
      const page = ok(await build().range(from, from + 999));
      out.push(...page);
      if (page.length < 1000) return out;
    }
  };

  return {
    demo: false,
    user: () => me,
    onAuth: (f) => listeners.add(f),
    async signIn(email) {
      const redirect = location.origin + location.pathname;
      ok(await sb.auth.signInWithOtp({ email, options: { emailRedirectTo: redirect } }));
    },
    // Code à 6 chiffres du courriel : utile dans l'app installée, où le lien s'ouvre dans le navigateur.
    async verifyCode(email, token) { ok(await sb.auth.verifyOtp({ email, token, type: "email" })); },
    async signOut() { await sb.auth.signOut(); },

    async profile(id) { return ok(await sb.from("profiles").select(PROFILE).eq("id", id).maybeSingle()); },
    async profileByName(u) { return ok(await sb.from("profiles").select(PROFILE).eq("username", u).maybeSingle()); },
    async searchProfiles(q) {
      q = q.replace(/[%_,()]/g, "");
      return ok(await sb.from("profiles").select(PROFILE)
        .or(`username.ilike.%${q}%,display_name.ilike.%${q}%`).order("username").limit(30));
    },
    async updateProfile(patch) { return ok(await sb.from("profiles").update(patch).eq("id", me.id).select(PROFILE).single()); },

    async binder(userId) {
      return all(() => sb.from("binder_items").select("card_id, qty, trade, want").eq("user_id", userId).order("card_id"));
    },
    async setItem(cardId, v) {
      v = clean(v);
      if (!v.qty && !v.want) return ok(await sb.from("binder_items").delete().eq("user_id", me.id).eq("card_id", cardId));
      return ok(await sb.from("binder_items").upsert({ user_id: me.id, card_id: cardId, ...v }));
    },
    async importItems(items) {
      const rows = items.map((x) => ({ user_id: me.id, card_id: x.card_id, ...clean(x) })).filter((x) => x.qty || x.want);
      for (let i = 0; i < rows.length; i += 500) ok(await sb.from("binder_items").upsert(rows.slice(i, i + 500)));
    },
    async prices(userId) {
      return all(() => sb.from("prices").select("card_id, d, v").eq("user_id", userId).order("d"));
    },
    async addPrice(cardId, d, v) { ok(await sb.from("prices").upsert({ user_id: me.id, card_id: cardId, d, v })); },
    async deletePrice(cardId, d) { ok(await sb.from("prices").delete().eq("user_id", me.id).eq("card_id", cardId).eq("d", d)); },

    async whoHas(cardId) {
      const rows = ok(await sb.from("binder_items").select("user_id, trade, want")
        .eq("card_id", cardId).or("trade.gt.0,want.gt.0").limit(200));
      return withProfiles(rows, "user_id");
    },
    async matches() { return withProfiles(ok(await sb.rpc("my_matches")), "other_id"); },

    async following(userId) {
      return withProfiles(ok(await sb.from("follows").select("followee").eq("follower", userId)), "followee");
    },
    async followers(userId) {
      return withProfiles(ok(await sb.from("follows").select("follower").eq("followee", userId)), "follower");
    },
    async follow(id) { ok(await sb.from("follows").insert({ follower: me.id, followee: id })); },
    async unfollow(id) { ok(await sb.from("follows").delete().eq("follower", me.id).eq("followee", id)); },

    async notifications() {
      const rows = ok(await sb.from("notifications").select("id, kind, actor_id, card_id, count, created_at, read_at")
        .order("created_at", { ascending: false }).limit(100));
      return withProfiles(rows, "actor_id");
    },
    async unreadCount() {
      const { count, error } = await sb.from("notifications").select("id", { count: "exact", head: true }).is("read_at", null);
      if (error) throw new Error(error.message);
      return count || 0;
    },
    async markAllRead() { ok(await sb.from("notifications").update({ read_at: new Date().toISOString() }).is("read_at", null)); },
    async deleteAccount() { ok(await sb.rpc("delete_my_account")); await sb.auth.signOut(); },
  };
}

/* ====================================================================
 *  Mode démo : même comportement que la base, en mémoire (gardé dans le navigateur)
 * ==================================================================== */
function demoDb(sampleCards) {
  const KEY = "cartable-demo-v1";
  const ids = sampleCards.slice(0, 24);
  const c = (i) => ids[i % ids.length];
  const seed = () => ({
    me: null,
    profiles: [
      { id: "u-marie", username: "marie_vg", display_name: "Marie", bio: "Joueuse Dragon Empire, je cherche surtout des SP.", currency: "CAD" },
      { id: "u-sam", username: "sam_tcg", display_name: "Sam", bio: "Collectionneur, échanges à la boutique le vendredi.", currency: "CAD" },
      { id: "u-leo", username: "leo", display_name: "Léo", bio: "", currency: "CAD" },
    ],
    items: [
      ["u-marie", c(0), 3, 1, 0], ["u-marie", c(2), 2, 2, 0], ["u-marie", c(5), 1, 0, 0], ["u-marie", c(6), 0, 0, 1], ["u-marie", c(8), 0, 0, 2],
      ["u-sam", c(1), 4, 2, 0], ["u-sam", c(6), 2, 1, 0], ["u-sam", c(10), 1, 0, 0], ["u-sam", c(3), 0, 0, 1], ["u-sam", c(12), 0, 0, 1],
      ["u-leo", c(4), 1, 1, 0], ["u-leo", c(7), 0, 0, 1],
    ].map(([user_id, card_id, qty, trade, want]) => ({ user_id, card_id, qty, trade, want })),
    prices: [
      { user_id: "u-marie", card_id: c(0), d: "2026-10-01", v: 9 }, { user_id: "u-marie", card_id: c(0), d: "2026-12-01", v: 12.5 },
      { user_id: "u-sam", card_id: c(1), d: "2026-12-10", v: 4.25 },
    ],
    follows: [{ follower: "u-sam", followee: "u-marie" }],
    notes: [],
    nextNote: 1,
  });
  let s;
  try { s = JSON.parse(localStorage.getItem(KEY)) || seed(); } catch { s = seed(); }
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* */ } };
  const listeners = new Set();
  const prof = (id) => s.profiles.find((p) => p.id === id) || null;
  const need = () => { if (!s.me) throw new Error("Connectez-vous d'abord."); return s.me; };
  const notify = (user_id, kind, actor_id, card_id = null) =>
    s.notes.push({ id: s.nextNote++, user_id, kind, actor_id, card_id, count: 1, created_at: new Date().toISOString(), read_at: null });
  const delay = (x) => new Promise((r) => setTimeout(() => r(structuredClone(x)), 60));

  function writeItem(userId, cardId, v) {
    v = clean(v);
    const i = s.items.findIndex((x) => x.user_id === userId && x.card_id === cardId);
    const old = i >= 0 ? s.items[i] : { qty: 0, trade: 0, want: 0 };
    // Mêmes automatismes que la vraie base (voir supabase/schema.sql).
    if (v.trade > 0 && old.trade === 0) {
      s.items.filter((x) => x.card_id === cardId && x.want > 0 && x.user_id !== userId)
        .forEach((x) => notify(x.user_id, "trade_match", userId, cardId));
    }
    if (v.qty > 0 && old.qty === 0) {
      s.follows.filter((f) => f.followee === userId).forEach((f) => {
        const n = s.notes.find((n) => n.user_id === f.follower && n.kind === "followed_new_cards" && n.actor_id === userId && !n.read_at);
        if (n) { n.count++; n.card_id = cardId; n.created_at = new Date().toISOString(); }
        else notify(f.follower, "followed_new_cards", userId, cardId);
      });
    }
    if (!v.qty && !v.want) { if (i >= 0) s.items.splice(i, 1); }
    else if (i >= 0) Object.assign(s.items[i], v);
    else s.items.push({ user_id: userId, card_id: cardId, ...v });
  }

  return {
    demo: true,
    user: () => (s.me ? { id: s.me, email: "vous@exemple.ca" } : null),
    onAuth: (f) => listeners.add(f),
    async signIn() {
      if (!prof("u-me")) s.profiles.push({ id: "u-me", username: "joueur_demo", display_name: "Vous", bio: "", currency: "CAD" });
      // Pour la démo, Marie vous suit déjà : la cloche montre une première alerte.
      if (!s.follows.some((f) => f.follower === "u-marie" && f.followee === "u-me")) {
        s.follows.push({ follower: "u-marie", followee: "u-me" }); notify("u-me", "new_follower", "u-marie");
      }
      s.me = "u-me"; save(); listeners.forEach((f) => f(this.user()));
    },
    async signOut() { s.me = null; save(); listeners.forEach((f) => f(null)); },
    reset() { s = seed(); save(); },

    profile: async (id) => delay(prof(id)),
    profileByName: async (u) => delay(s.profiles.find((p) => p.username === u) || null),
    searchProfiles: async (q) => delay(s.profiles.filter((p) => (p.username + " " + (p.display_name || "")).toLowerCase().includes(q.toLowerCase()))),
    async updateProfile(patch) {
      const me = need();
      if (patch.username && s.profiles.some((p) => p.username === patch.username && p.id !== me)) throw new Error("duplicate key value violates unique constraint");
      Object.assign(prof(me), patch); save(); return delay(prof(me));
    },
    binder: async (userId) => delay(s.items.filter((x) => x.user_id === userId).map(({ card_id, qty, trade, want }) => ({ card_id, qty, trade, want }))),
    async setItem(cardId, v) { writeItem(need(), cardId, v); save(); },
    async importItems(list) { const me = need(); list.forEach((x) => writeItem(me, x.card_id, x)); save(); },
    prices: async (userId) => delay(s.prices.filter((p) => p.user_id === userId).sort((a, b) => a.d.localeCompare(b.d))),
    async addPrice(cardId, d, v) {
      const me = need();
      s.prices = s.prices.filter((p) => !(p.user_id === me && p.card_id === cardId && p.d === d));
      s.prices.push({ user_id: me, card_id: cardId, d, v }); save();
    },
    async deletePrice(cardId, d) { const me = need(); s.prices = s.prices.filter((p) => !(p.user_id === me && p.card_id === cardId && p.d === d)); save(); },
    whoHas: async (cardId) => delay(s.items.filter((x) => x.card_id === cardId && (x.trade > 0 || x.want > 0))
      .map((x) => ({ user_id: x.user_id, trade: x.trade, want: x.want, profile: prof(x.user_id) }))),
    async matches() {
      const me = need(), out = [];
      s.items.filter((m) => m.user_id === me).forEach((m) => s.items.filter((o) => o.card_id === m.card_id && o.user_id !== me).forEach((o) => {
        if (m.want > 0 && o.trade > 0) out.push({ direction: "they_have", other_id: o.user_id, card_id: o.card_id, their_count: o.trade, my_count: m.want, profile: prof(o.user_id) });
        if (m.trade > 0 && o.want > 0) out.push({ direction: "they_want", other_id: o.user_id, card_id: o.card_id, their_count: o.want, my_count: m.trade, profile: prof(o.user_id) });
      }));
      return delay(out);
    },
    following: async (id) => delay(s.follows.filter((f) => f.follower === id).map((f) => ({ followee: f.followee, profile: prof(f.followee) }))),
    followers: async (id) => delay(s.follows.filter((f) => f.followee === id).map((f) => ({ follower: f.follower, profile: prof(f.follower) }))),
    async follow(id) {
      const me = need();
      if (!s.follows.some((f) => f.follower === me && f.followee === id)) { s.follows.push({ follower: me, followee: id }); notify(id, "new_follower", me); }
      save();
    },
    async unfollow(id) { const me = need(); s.follows = s.follows.filter((f) => !(f.follower === me && f.followee === id)); save(); },
    notifications: async () => delay(s.notes.filter((n) => n.user_id === s.me).sort((a, b) => b.id - a.id).map((n) => ({ ...n, profile: prof(n.actor_id) }))),
    unreadCount: async () => s.notes.filter((n) => n.user_id === s.me && !n.read_at).length,
    async markAllRead() { s.notes.forEach((n) => { if (n.user_id === s.me && !n.read_at) n.read_at = new Date().toISOString(); }); save(); },
    async deleteAccount() {
      const me = need();
      s.items = s.items.filter((x) => x.user_id !== me); s.prices = s.prices.filter((x) => x.user_id !== me);
      s.follows = s.follows.filter((f) => f.follower !== me && f.followee !== me);
      s.notes = s.notes.filter((n) => n.user_id !== me && n.actor_id !== me);
      s.profiles = s.profiles.filter((p) => p.id !== me); s.me = null; save(); listeners.forEach((f) => f(null));
    },
  };
}

export async function openDb(sampleCards) {
  return DEMO ? demoDb(sampleCards) : supabaseDb();
}

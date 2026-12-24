/*
 * Outils partagés par les scripts de collecte des jeux :
 * client HTTP poli (robots.txt, pause entre les requêtes, nouvelles tentatives),
 * lecture des options, petit analyseur HTML et sauvegarde du fichier de cartes.
 * Aucune installation nécessaire : Node.js 18 ou plus récent suffit.
 */
import { readFile, writeFile, rename, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const USER_AGENT = "CartableTCG/1.0 (inventaire de collection, non commercial; +https://cartable-tcg.github.io/)";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------------- Options ---------------- */

export function parseArgs(argv, { delay = 3, minDelay = 1, out, help }) {
  const a = { delay, refresh: false, only: null, test: null, out };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    const list = () => { const v = []; while (argv[i + 1] && !argv[i + 1].startsWith("--")) v.push(argv[++i]); return v; };
    if (k === "--delay") a.delay = Number(argv[++i]);
    else if (k === "--refresh") a.refresh = true;
    else if (k === "--only") a.only = list();
    else if (k === "--test") a.test = argv[++i] ?? "";
    else if (k === "--out") a.out = argv[++i];
    else if (k === "--help" || k === "-h") { console.log(help); process.exit(0); }
    else { console.error(`Option inconnue : ${k}  (voir --help)`); process.exit(1); }
  }
  a.delay = Math.max(Number.isFinite(a.delay) ? a.delay : delay, minDelay);
  return a;
}

/* ---------------- Client HTTP poli ---------------- */

function parseRobots(txt) {
  const out = []; let applies = false;
  for (const raw of txt.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, "").trim();
    const m = line.match(/^([a-z-]+)\s*:\s*(.*)$/i); if (!m) continue;
    const [, k, v] = m;
    if (/^user-agent$/i.test(k)) applies = v === "*";
    else if (applies && /^disallow$/i.test(k) && v) out.push(v);
  }
  return out;
}

export class Client {
  // robots: false pour une API publique (TCGdex, Riftcodex) : leur robots.txt vise les robots
  // d'indexation, pas l'usage de l'API (TCGdex l'écrit dans son robots.txt).
  constructor(base, delaySec, { robots = true } = {}) { this.base = base; this.delay = delaySec * 1000; this.last = 0; this.disallow = robots ? null : []; this.count = 0; }

  async allowed(url) {
    if (!this.disallow) {
      this.disallow = [];
      try {
        const r = await fetch(this.base + "/robots.txt", { headers: { "User-Agent": USER_AGENT } });
        if (r.ok) this.disallow = parseRobots(await r.text());
      } catch { /* pas de robots.txt lisible : on continue */ }
    }
    const u = new URL(url, this.base);
    return !this.disallow.some((d) => (u.pathname + u.search).startsWith(d));
  }

  async get(url, { headers = {}, as = "text" } = {}) {
    url = new URL(url, this.base).href;
    if (!(await this.allowed(url))) { console.log(`  ⛔ robots.txt interdit : ${url}`); return null; }
    for (let attempt = 0; attempt < 4; attempt++) {
      const wait = this.delay - (Date.now() - this.last);
      if (wait > 0) await sleep(wait);
      this.last = Date.now(); this.count++;
      try {
        const r = await fetch(url, { headers: { "User-Agent": USER_AGENT, Accept: as === "json" ? "application/json" : "text/html,*/*;q=0.8", "Accept-Language": "en-US,en;q=0.9", ...headers } });
        if (r.status === 404) {
          if (!this.warned404) { this.warned404 = true; console.log(`  ⓘ HTTP 404 (${r.headers.get("server") || "?"}) : ${url} — ${(await r.text()).replace(/\s+/g, " ").slice(0, 160)}`); }
          return null;
        }
        if (r.status === 429 || r.status >= 500) throw new Error("HTTP " + r.status);
        if (!r.ok) { console.log(`  ⚠ HTTP ${r.status} : ${url}`); return null; }
        this.lastInfo = `HTTP ${r.status}, ${r.headers.get("content-type") || "?"}, serveur ${r.headers.get("server") || "?"}`;
        return as === "json" ? await r.json() : await r.text();
      } catch (e) {
        console.log(`  … nouvel essai (${e.message})`);
        await sleep(5000 * (attempt + 1));
      }
    }
    console.log(`  ✗ abandon : ${url}`);
    return null;
  }
  json(url, opts) { return this.get(url, { ...opts, as: "json" }); }
}

/* ---------------- Petit analyseur HTML ---------------- */

const ENT = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'" };
export const decode = (s) => String(s ?? "")
  .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+\d*);/gi, (m, e) => e[0] === "#" ? String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : ENT[e.toLowerCase()] ?? m);
export const text = (html) => decode(String(html ?? "").replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]*>/g, "")).replace(/[ \t\r\f\v]+/g, " ").replace(/\s*\n\s*/g, "\n").trim();
export const attr = (html, tag, name) => { const m = String(html).match(new RegExp(`<${tag}\\b[^>]*\\b${name}\\s*=\\s*(["'])(.*?)\\1`, "i")); return m ? decode(m[2]) : null; };
export const imgs = (html) => [...String(html).matchAll(/<img\b[^>]*>/gi)].map((m) => ({ src: attr(m[0], "img", "src") || "", alt: attr(m[0], "img", "alt") || "" }));
// Paires <dt>Libellé</dt><dd>…</dd> d'un bloc, en HTML brut.
export const pairs = (html) => {
  const out = {};
  for (const m of String(html).matchAll(/<dt[^>]*>([\s\S]*?)<\/dt>\s*<dd[^>]*>([\s\S]*?)<\/dd>/gi)) out[text(m[1])] = m[2];
  return out;
};
export const items = (html, cls = "ex-item") => String(html).split(new RegExp(`<li\\b[^>]*class=["'][^"']*\\b${cls}\\b`, "i")).slice(1);
export const val = (v) => { const t = String(v ?? "").trim(); return t && !/^[-－—–]$/.test(t) ? t : null; };
export const num = (v) => { const t = val(v); return t != null && /^-?\d+$/.test(t) ? Number(t) : t; };
// Retire les champs vides pour garder le fichier léger.
export const clean = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v != null && v !== "" && !(Array.isArray(v) && !v.length)));

/* ---------------- Fichier de sortie ---------------- */

export async function openOut(out) {
  const file = resolve(ROOT, out);
  const data = existsSync(file) ? JSON.parse(await readFile(file, "utf8")) : { sets: [] };
  if (data.sample) { data.sets = []; delete data.sample; }
  let before = JSON.stringify(data.sets);
  return {
    file, data,
    // N'écrit que si les cartes ont changé : pas de mise à jour inutile du site.
    async save(sortSets) {
      if (sortSets) data.sets.sort(sortSets);
      const now = JSON.stringify(data.sets);
      if (now === before && existsSync(file)) return false;
      before = now;
      data.generated = new Date().toISOString();
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file + ".tmp", JSON.stringify({ generated: data.generated, sets: data.sets }), "utf8");
      await rename(file + ".tmp", file);
      return true;
    },
  };
}

// Affiche ce que le site a vraiment renvoyé quand une page ne contient aucune carte.
export function explain(client, html) {
  const t = String(html ?? "").replace(/\s+/g, " ").trim();
  console.log(`  ⓘ réponse sans carte : ${client.lastInfo || ""}, ${t.length} caractères : ${t.slice(0, 220)}`);
}

export function isMain(meta) {
  return process.argv[1] && resolve(process.argv[1]) === fileURLToPath(meta.url);
}

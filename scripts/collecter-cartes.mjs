#!/usr/bin/env node
/*
 * Collecte la liste des produits et des cartes de Cardfight!! Vanguard (anglais)
 * à partir des données qu'utilise la liste officielle (en.cf-vanguard.com/cardlist).
 *
 * Usage personnel seulement. Le script est volontairement lent :
 * une requête à la fois, avec une pause entre chaque.
 * Aucune installation nécessaire : Node.js 18 ou plus récent suffit.
 *
 * Exemples :
 *   node scripts/collecter-cartes.mjs --test 240        teste un seul produit, n'écrit rien
 *   node scripts/collecter-cartes.mjs                   ajoute seulement les nouveaux produits
 *   node scripts/collecter-cartes.mjs --refresh         recollecte tout
 *   node scripts/collecter-cartes.mjs --only 240 220    seulement ces produits
 *   node scripts/collecter-cartes.mjs --out data/cards.json   autre fichier de sortie
 *
 * Sortie par défaut : data/cards-vanguard.json
 */

import { readFile, writeFile, rename, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const BASE = "https://en.cf-vanguard.com";
const API = BASE + "/manage/en-api";
const IMG = BASE + "/wordpress/wp-content/images/cardlist/";
const PER_PAGE = 60; // le maximum accepté par le site
const USER_AGENT = "VanguardCollectionPerso/1.0 (inventaire personnel, non commercial)";
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------------- Arguments ---------------- */

function parseArgs(argv) {
  const a = { delay: 3, refresh: false, only: null, test: null, out: "data/cards-vanguard.json" };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    const list = () => { const v = []; while (argv[i + 1] && !argv[i + 1].startsWith("--")) v.push(argv[++i]); return v; };
    if (k === "--delay") a.delay = Number(argv[++i]);
    else if (k === "--refresh") a.refresh = true;
    else if (k === "--only") a.only = list().map(Number).filter(Boolean);
    else if (k === "--test") a.test = Number(argv[++i]);
    else if (k === "--out") a.out = argv[++i];
    else if (k === "--help" || k === "-h") { console.log(HELP); process.exit(0); }
    else { console.error(`Option inconnue : ${k}  (voir --help)`); process.exit(1); }
  }
  a.delay = Math.max(Number.isFinite(a.delay) ? a.delay : 3, 2);
  return a;
}
const HELP = `Collecte des cartes Cardfight!! Vanguard (anglais)
  --test N        teste le produit N (expansion=N) sans rien écrire
  --only N N…     seulement ces produits
  --refresh       recollecter aussi les produits déjà présents
  --delay S       secondes entre deux requêtes (minimum 2, défaut 3)
  --out FICHIER   fichier de sortie (défaut : data/cards-vanguard.json)`;

/* ---------------- Client HTTP poli ---------------- */

class Client {
  constructor(delaySec) { this.delay = delaySec * 1000; this.last = 0; this.disallow = null; }

  async allowed(url) {
    if (!this.disallow) {
      this.disallow = [];
      try {
        const r = await fetch(BASE + "/robots.txt", { headers: { "User-Agent": USER_AGENT } });
        if (r.ok) this.disallow = parseRobots(await r.text());
      } catch { /* pas de robots.txt lisible : on continue */ }
    }
    const u = new URL(url);
    return !this.disallow.some((d) => d && (u.pathname + u.search).startsWith(d));
  }

  async json(url) {
    if (!(await this.allowed(url))) { console.log(`  ⛔ robots.txt interdit : ${url}`); return null; }
    const wait = this.delay - (Date.now() - this.last);
    if (wait > 0) await sleep(wait);
    this.last = Date.now();
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const r = await fetch(url, { headers: { "User-Agent": USER_AGENT, Accept: "application/json" } });
        if (r.ok) return await r.json();
        if (r.status === 429 || r.status === 503) {
          const pause = 30 * (attempt + 1);
          console.log(`  … le site demande de ralentir (${r.status}), pause de ${pause} s`);
          await sleep(pause * 1000);
          continue;
        }
        console.log(`  ⚠ ${r.status} pour ${url}`);
        return null;
      } catch (e) {
        console.log(`  ⚠ erreur réseau (${e.message}), nouvel essai…`);
        await sleep(10000);
      }
    }
    return null;
  }
}

export function parseRobots(text) {
  const out = [];
  let applies = false;
  for (const raw of text.split(/\r?\n/)) {
    const m = raw.replace(/#.*/, "").trim().match(/^([A-Za-z-]+)\s*:\s*(.*)$/);
    if (!m) continue;
    if (/^user-agent$/i.test(m[1])) applies = m[2] === "*" || USER_AGENT.toLowerCase().startsWith(m[2].toLowerCase());
    else if (applies && /^disallow$/i.test(m[1])) out.push(m[2]);
  }
  return out;
}

/* ---------------- Conversion des données ---------------- */

export function parseTitle(text) {
  text = String(text || "").replace(/\s+/g, " ").trim();
  const m = text.match(/^[\[【]([^\]】]+)[\]】]\s*(.*)$/);
  return m ? [m[1].trim(), m[2].trim()] : ["", text];
}
export const shortCode = (code) => String(code || "").replace(/^VGE?-/, "");
const val = (v) => (v == null || v === "" || v === "-" ? undefined : String(v));

// Une carte du site -> une carte du fichier. On ne garde pas le texte des effets.
export function toCard(x) {
  const c = {
    no: x.card_number,
    name: x.card_name,
    img: x.picture ? IMG + x.picture : "",
    grade: val(x.grade),
    nation: [x.country, x.country2].filter((v) => val(v)).join(" / ") || val(x.clan),
    race: val(x.tribe),
    power: val(x.power),
    shield: val(x.shield),
    trigger: val(x.card_trigger),
    rarity: val(x.rare),
    regulation: val(x.regulation),
  };
  Object.keys(c).forEach((k) => c[k] === undefined && delete c[k]);
  return c;
}

async function listProducts(client) {
  const d = await client.json(`${API}/products`);
  return (d?.items || []).map((p) => {
    const [code, name] = parseTitle(p.name);
    const image = p.package_image ? new URL(p.package_image, BASE).href : "";
    return { id: Number(p.id), code, name, category: p.category_label || "", released: p.release_date || "", image };
  }).filter((p) => p.id);
}

async function collectProduct(client, product) {
  const cards = [];
  let total = null;
  for (let page = 1; page < 100; page++) {
    const d = await client.json(`${API}/cards?expansion=${product.id}&sort=no&page=${page}&per_page=${PER_PAGE}`);
    if (!d) return null;
    total = d.total ?? total;
    const items = d.items || [];
    cards.push(...items.map(toCard).filter((c) => c.no));
    if (!items.length || cards.length >= (total ?? Infinity) || items.length < (d.per_page || PER_PAGE)) break;
  }
  if (!product.code && cards.length) {  // nom manquant dans la liste des produits
    const d = await client.json(`${API}/cards?expansion=${product.id}&sort=no&page=1&per_page=1`);
    [product.code, product.name] = parseTitle(d?.items?.[0]?.expansion_name || "");
  }
  if (total && cards.length < total) console.log(`  ⚠ ${cards.length} cartes reçues sur ${total} annoncées`);
  return {
    id: product.id, lang: "en", code: product.code, short: shortCode(product.code), name: product.name,
    category: product.category, released: product.released, image: product.image || "",
    url: `${BASE}/cardlist/cardsearch/?expansion=${product.id}`,
    total: total || cards.length, cards,
  };
}

/* ---------------- Programme principal ---------------- */

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const client = new Client(args.delay);
  const outFile = resolve(ROOT, args.out);

  const products = await listProducts(client);
  if (!products.length) { console.error("Impossible de lire la liste des produits sur le site officiel."); process.exit(1); }

  if (args.test) {
    const p = products.find((x) => x.id === args.test) || { id: args.test, code: "", name: "" };
    const s = await collectProduct(client, p);
    if (!s) { console.error("Échec : produit introuvable."); process.exit(1); }
    console.log(JSON.stringify({ ...s, cards: s.cards.slice(0, 3) }, null, 2));
    console.log(`\n${products.length} produits sur le site. Produit ${s.short} : ${s.cards.length} cartes trouvées (total annoncé : ${s.total}).`);
    return;
  }

  const data = existsSync(outFile) ? JSON.parse(await readFile(outFile, "utf8")) : { sets: [] };
  if (data.sample) { data.sets = []; delete data.sample; }  // les vraies données remplacent l'exemple
  const have = new Set(data.sets.map((s) => `${s.lang}-${s.id}`));
  const save = async () => {
    await mkdir(dirname(outFile), { recursive: true });
    data.generated = new Date().toISOString();
    data.sets.sort((a, b) => (b.released || "").localeCompare(a.released || "") || b.id - a.id);
    await writeFile(outFile + ".tmp", JSON.stringify(data, null, 1), "utf8");
    await rename(outFile + ".tmp", outFile);
  };

  // Met à jour l'image des sets déjà collectés (une seule requête, pas besoin de --refresh).
  const byId = new Map(products.map((p) => [p.id, p]));
  let updated = 0;
  for (const s of data.sets) {
    const p = byId.get(s.id);
    if (p && s.lang === "en" && (p.image || "") !== (s.image || "")) { s.image = p.image; s.category ??= p.category; s.released ??= p.released; updated++; }
  }
  if (updated) { await save(); console.log(`Images mises à jour pour ${updated} sets.`); }

  const todo = products.filter((p) => (args.only ? args.only.includes(p.id) : args.refresh || !have.has(`en-${p.id}`)));
  console.log(`${products.length} produits sur le site, ${todo.length} à collecter.`);
  for (const [i, p] of todo.entries()) {
    console.log(`[${i + 1}/${todo.length}] ${p.code || "expansion=" + p.id} ${p.name.slice(0, 60)}`);
    const s = await collectProduct(client, p);
    if (!s || !s.cards.length) { console.log("  (aucune carte, ignoré)"); continue; }
    data.sets = data.sets.filter((x) => !(x.lang === "en" && x.id === p.id));
    data.sets.push(s);
    await save();  // sauvegarde après chaque produit : Ctrl+C ne fait rien perdre
    console.log(`  ✓ ${s.cards.length} cartes`);
  }
  console.log(`\nTerminé. Fichier : ${outFile}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(e); process.exit(1); });
}

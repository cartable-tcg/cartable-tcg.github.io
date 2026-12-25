#!/usr/bin/env node
/*
 * Collecte des cartes Weiß Schwarz (anglais) à partir de la liste officielle
 * (en.ws-tcg.com/cardlist). Une requête à la fois, avec une pause entre chaque.
 *
 *   node scripts/collecte-weiss.mjs --test 296     teste un produit, n'écrit rien
 *   node scripts/collecte-weiss.mjs                nouveaux produits + promos + produits récents
 *   node scripts/collecte-weiss.mjs --refresh      recollecte tout (1 à 2 heures)
 *   node scripts/collecte-weiss.mjs --only 296 295 seulement ces produits
 *
 * Sortie : data/cards-weiss.json
 */
import { Client, explain, parseArgs, openOut, isMain, items, pairs, imgs, text, attr, decode, val, num, clean } from "./commun.mjs";

const BASE = "https://en.ws-tcg.com";
const HELP = `Collecte des cartes Weiß Schwarz (anglais)
  --test N        teste le produit N (expansion=N) sans rien écrire
  --only N N…     seulement ces produits
  --refresh       recollecter aussi les produits déjà présents
  --delay S       secondes entre deux requêtes (minimum 2, défaut 3)
  --out FICHIER   fichier de sortie (défaut : data/cards-weiss.json)`;
const RECENT = 5; // les produits les plus récents sont revérifiés à chaque passage
const XHR = { "X-Requested-With": "XMLHttpRequest" };

const base = (src) => (src || "").split("/").pop().replace(/\.\w+$/, "");
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const abs = (src) => (src ? new URL(decode(src), BASE).href : "");

// Options d'un <select name="…"> : [{ value, text, cls }]
function options(html, name) {
  const m = html.match(new RegExp(`<select[^>]*name=["']${name}["'][^>]*>([\\s\\S]*?)</select>`, "i"));
  if (!m) return [];
  return [...m[1].matchAll(/<option([^>]*)>([\s\S]*?)<\/option>/gi)]
    .map(([, a, t]) => ({ value: decode((a.match(/value=["']([^"']*)/) || [])[1] || ""), cls: (a.match(/class=["']([^"']*)/) || [])[1] || "", text: text(t) }))
    .filter((o) => o.value);
}

export function parseProducts(html) {
  const titles = new Map(options(html, "title").map((o) => [o.value, o.text]));
  const cats = new Map(options(html, "category").map((o) => [o.value, o.text]));
  // Derniers produits mis en avant : image et date de sortie
  const latest = new Map();
  for (const m of html.matchAll(/<li class="c-product__item">([\s\S]*?)<\/li>/gi)) {
    const id = (m[1].match(/searchresults\/\?expansion=(\d+)/) || [])[1];
    if (!id) continue;
    const date = text((m[1].match(/c-product_release-date">([\s\S]*?)<\/p>/) || [])[1]);
    const d = date ? new Date(date.replace(/\./g, "")) : null;
    latest.set(id, { image: abs(attr(m[1], "img", "src")), released: d && !isNaN(d) ? d.toISOString().slice(0, 10) : "" });
  }
  return options(html, "expansion_name").map((o) => {
    const cat = (o.cls.match(/category-(\d+)/) || [])[1] || "";
    const title = (o.cls.match(/title-(\d+)/) || [])[1] || "";
    return { id: Number(o.value), name: o.text, cat, category: cats.get(cat) || "", serie: titles.get(title) || "", side: (o.cls.match(/side-(\d)/) || [])[1] || "", ...latest.get(o.value) };
  }).filter((p) => p.id);
}

export function parseCards(html) {
  return items(html).map((li) => {
    const no = decode((li.match(/[?&]cardno=([^&"']+)/) || [])[1] || "");
    const p = pairs(li);
    const side = base(imgs(p.Side || "")[0]?.src);
    const color = base(imgs(p.Color || "")[0]?.src);
    const trig = imgs(p.Trigger || "").map((i) => cap(base(i.src))).filter(Boolean);
    return clean({
      no: no || text((li.match(/<p class="number">([\s\S]*?)<\/p>/) || [])[1]),
      name: text((li.match(/<p class="ttl[^"]*">([\s\S]*?)<\/p>/) || [])[1]) || attr(li, "img", "alt"),
      img: abs(attr(li, "img", "src")),
      type: val(text(p["Card Type"])),
      rarity: val(text(p.Rarity)),
      side: side === "w" ? "Weiß" : side === "s" ? "Schwarz" : null,
      color: color ? cap(color) : null,
      level: num(text(p.Level)),
      cost: num(text(p.Cost)),
      power: num(text(p.Power)),
      soul: p.Soul != null ? imgs(p.Soul).length || num(text(p.Soul)) : null,
      trigger: trig,
    });
  }).filter((c) => c.no);
}

// Code du produit d'après les numéros de cartes : « PRS/S138-E001 » → « PRS/S138 »
function codeOf(cards) {
  const n = new Map();
  cards.forEach((c) => { const k = c.no.split("-")[0]; n.set(k, (n.get(k) || 0) + 1); });
  return [...n.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || "";
}

async function collect(client, p) {
  const cards = [], seen = new Set();
  for (let page = 1; page <= 200; page++) {
    const html = await client.get(`/cardlist/cardsearch_ex?expansion=${p.id}&view=text&page=${page}`, { headers: XHR });
    // Après la dernière page, le site peut répondre « 404 » au lieu d'une page vide.
    if (html == null) { if (page === 1) return null; break; }
    const got = parseCards(html).filter((c) => !seen.has(c.no));
    if (!got.length) { if (page === 1) explain(client, html); break; }
    got.forEach((c) => { seen.add(c.no); cards.push(c); });
  }
  const code = codeOf(cards);
  return clean({
    id: p.id, lang: "en", code, short: code, name: p.name, category: p.category, serie: p.serie,
    released: p.released, image: p.image, url: `${BASE}/cardlist/searchresults/?expansion=${p.id}&view=text`,
    total: cards.length, cards,
  });
}

async function main() {
  const args = parseArgs(process.argv.slice(2), { delay: 3, minDelay: 2, out: "data/cards-weiss.json", help: HELP });
  const client = new Client(BASE, args.delay);
  const page = await client.get("/cardlist/");
  const products = page ? parseProducts(page) : [];
  if (!products.length) { console.error("Impossible de lire la liste des produits Weiß Schwarz."); process.exit(1); }

  if (args.test != null) {
    const p = products.find((x) => x.id === Number(args.test)) || products[0];
    const s = await collect(client, p);
    console.log(JSON.stringify({ ...s, cards: s?.cards.slice(0, 3) }, null, 2));
    console.log(`\n${products.length} produits sur le site. ${p.name} : ${s?.cards.length ?? 0} cartes.`);
    return;
  }

  const out = await openOut(args.out);
  const have = new Map(out.data.sets.map((s) => [s.id, s]));
  const recent = new Set([...products].sort((a, b) => b.id - a.id).slice(0, RECENT).map((p) => p.id));
  // Les infos des produits (catégorie, titre, image, date) sont mises à jour sans recollecter les cartes.
  for (const p of products) {
    const s = have.get(p.id); if (!s) continue;
    Object.assign(s, clean({ name: p.name, category: p.category, serie: p.serie, image: p.image || s.image, released: p.released || s.released }));
  }
  const sortSets = (a, b) => (b.released || "").localeCompare(a.released || "") || b.id - a.id;
  if (await out.save(sortSets)) console.log("Infos des produits mises à jour.");

  const todo = products.filter((p) => args.only ? args.only.map(Number).includes(p.id)
    : args.refresh || !have.has(p.id) || recent.has(p.id) || /PR/i.test(p.category));
  console.log(`${products.length} produits sur le site, ${todo.length} à collecter.`);
  for (const [i, p] of todo.entries()) {
    console.log(`[${i + 1}/${todo.length}] ${p.name.slice(0, 70)} (expansion=${p.id})`);
    const s = await collect(client, p);
    if (!s || !s.cards?.length) { console.log("  (aucune carte, ignoré)"); continue; }
    out.data.sets = out.data.sets.filter((x) => x.id !== p.id);
    out.data.sets.push(s);
    const changed = await out.save(sortSets);  // sauvegarde après chaque produit
    console.log(`  ✓ ${s.cards.length} cartes${changed ? "" : " (inchangé)"}`);
  }
  console.log(`\nTerminé (${client.count} requêtes). Fichier : ${out.file}`);
}

if (isMain(import.meta)) main().catch((e) => { console.error(e); process.exit(1); });

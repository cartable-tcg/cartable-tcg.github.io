#!/usr/bin/env node
/*
 * Collecte des cartes hololive OFFICIAL CARD GAME (anglais) à partir de la liste officielle
 * (en.hololive-official-cardgame.com/cardlist). Une requête à la fois, avec une pause.
 *
 *   node scripts/collecte-hololive.mjs --test hBP07   teste un produit, n'écrit rien
 *   node scripts/collecte-hololive.mjs                nouveaux produits + promos + produits récents
 *   node scripts/collecte-hololive.mjs --refresh      recollecte tout (environ 15 minutes)
 *
 * Sortie : data/cards-hololive.json
 */
import { Client, explain, parseArgs, openOut, isMain, items, pairs, imgs, text, attr, decode, val, num, clean } from "./commun.mjs";

const BASE = "https://en.hololive-official-cardgame.com";
const HELP = `Collecte des cartes hololive OFFICIAL CARD GAME (anglais)
  --test CODE     teste le produit CODE (ex. hBP07) sans rien écrire
  --only C C…     seulement ces produits
  --refresh       recollecter aussi les produits déjà présents
  --delay S       secondes entre deux requêtes (minimum 2, défaut 3)
  --out FICHIER   fichier de sortie (défaut : data/cards-hololive.json)`;
const RECENT = 4;
const XHR = { "X-Requested-With": "XMLHttpRequest" };
const COLORS = { "白": "White", "緑": "Green", "赤": "Red", "青": "Blue", "紫": "Purple", "黄": "Yellow", "無": "Colorless", "◇": "Colorless" };
const abs = (src) => (src ? new URL(decode(src), BASE).href : "");

export function parseProducts(html) {
  const m = html.match(/<select[^>]*name=["']expansion_name["'][^>]*>([\s\S]*?)<\/select>/i);
  if (!m) return [];
  return [...m[1].matchAll(/<option[^>]*value=["']([^"']+)["'][^>]*>([\s\S]*?)<\/option>/gi)].map(([, code, t], order) => {
    const name = text(t).replace(/\s+[-–]\s+/, " – ");
    const category = /promo/i.test(name) ? "Promo" : name.split(" – ")[0];
    return { code: decode(code), name, category, order };
  });
}

export function parseCards(html) {
  return items(html).map((li) => {
    const p = pairs(li);
    const file = (attr(li, "img", "src") || "").split("/").pop().replace(/\.\w+$/, "");
    const number = text((li.match(/<p class="number">([\s\S]*?)<\/p>/) || [])[1]);
    const oid = (li.match(/[?&]id=(\d+)/) || [])[1];
    // Une carte bicolore peut avoir une seule image (alt « 白緑 ») ou deux.
    const colors = [...new Set(imgs(p.Color || "").flatMap((i) => [...i.alt].map((ch) => COLORS[ch] || ch)).filter((x) => x.trim()))];
    return clean({
      no: file.replace(/^EN_/, "") || (number && oid ? `${number}_${oid}` : ""),
      number,
      oid: oid ? Number(oid) : null,
      name: text((li.match(/<p class="name">([\s\S]*?)<\/p>/) || [])[1]) || attr(li, "img", "alt"),
      img: abs(attr(li, "img", "src")),
      type: val(text(p["Card Type"])),
      rarity: val(text(p.Rarity)),
      color: colors.length > 1 ? colors : colors[0],
      bloom: val(text(p["Bloom Level"])),
      hp: num(text(p.HP)),
      life: num(text(p.LIFE)),
      baton: p["Baton Pass"] != null ? imgs(p["Baton Pass"]).length : null,
      tags: text(p.Tag).split("#").map((t) => t.trim()).filter(Boolean),
    });
  }).filter((c) => c.no);
}

async function collect(client, p) {
  const cards = [], seen = new Set();
  for (let page = 1; page <= 100; page++) {
    const html = await client.get(`/cardlist/cardsearch_ex?expansion_name=${encodeURIComponent(p.code)}&view=text&page=${page}`, { headers: XHR });
    // Après la dernière page, le site peut répondre « 404 » au lieu d'une page vide.
    if (html == null) { if (page === 1) return null; break; }
    const got = parseCards(html).filter((c) => !seen.has(c.no));
    if (!got.length) { if (page === 1) explain(client, html); break; }
    got.forEach((c) => { seen.add(c.no); cards.push(c); });
  }
  return clean({
    id: p.code, lang: "en", code: p.code, short: p.code, name: p.name, category: p.category, order: p.order,
    url: `${BASE}/cardlist/cardsearch/?expansion_name=${encodeURIComponent(p.code)}`, total: cards.length, cards,
  });
}

async function main() {
  const args = parseArgs(process.argv.slice(2), { delay: 3, minDelay: 2, out: "data/cards-hololive.json", help: HELP });
  const client = new Client(BASE, args.delay);
  const page = await client.get("/cardlist/");
  const products = page ? parseProducts(page) : [];
  if (!products.length) { console.error("Impossible de lire la liste des produits hololive."); process.exit(1); }

  if (args.test != null) {
    const p = products.find((x) => x.code === args.test) || products[0];
    const s = await collect(client, p);
    console.log(JSON.stringify({ ...s, cards: s?.cards.slice(0, 3) }, null, 2));
    console.log(`\n${products.length} produits sur le site. ${p.name} : ${s?.cards.length ?? 0} cartes.`);
    return;
  }

  const out = await openOut(args.out);
  const have = new Set(out.data.sets.map((s) => s.id));
  for (const s of out.data.sets) { const p = products.find((x) => x.code === s.id); if (p) Object.assign(s, { name: p.name, category: p.category, order: p.order }); }
  const sortSets = (a, b) => (a.order ?? 999) - (b.order ?? 999);
  await out.save(sortSets);

  const todo = products.filter((p) => args.only ? args.only.includes(p.code)
    : args.refresh || !have.has(p.code) || p.order < RECENT || p.category === "Promo");
  console.log(`${products.length} produits sur le site, ${todo.length} à collecter.`);
  for (const [i, p] of todo.entries()) {
    console.log(`[${i + 1}/${todo.length}] ${p.code} ${p.name}`);
    const s = await collect(client, p);
    if (!s || !s.cards?.length) { console.log("  (aucune carte, ignoré)"); continue; }
    out.data.sets = out.data.sets.filter((x) => x.id !== p.code);
    out.data.sets.push(s);
    const changed = await out.save(sortSets);
    console.log(`  ✓ ${s.cards.length} cartes${changed ? "" : " (inchangé)"}`);
  }
  console.log(`\nTerminé (${client.count} requêtes). Fichier : ${out.file}`);
}

if (isMain(import.meta)) main().catch((e) => { console.error(e); process.exit(1); });

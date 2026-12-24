#!/usr/bin/env node
/*
 * Collecte des cartes Pokémon (anglais) à partir de TCGdex (api.tcgdex.net),
 * une base de données libre et gratuite, sans clé. Les sets de Pokémon TCG Pocket
 * (jeu numérique) sont exclus. Environ 300 requêtes, 5 à 10 minutes.
 *
 *   node scripts/collecte-pokemon.mjs --test sv08   teste un set, n'écrit rien
 *   node scripts/collecte-pokemon.mjs               recollecte tout
 *
 * Sortie : data/cards-pokemon.json
 */
import { Client, parseArgs, openOut, isMain, clean } from "./commun.mjs";

const BASE = "https://api.tcgdex.net";
const API = "/v2/en";
const HELP = `Collecte des cartes Pokémon (anglais) depuis TCGdex
  --test ID       teste le set ID (ex. sv08) sans rien écrire
  --only ID ID…   seulement ces sets (les autres sont gardés tels quels)
  --delay S       secondes entre deux requêtes (minimum 0.5, défaut 1)
  --out FICHIER   fichier de sortie (défaut : data/cards-pokemon.json)`;
const EXCLUDED_SERIES = ["tcgp"]; // Pokémon TCG Pocket : cartes numériques seulement

async function setOf(client, id) {
  const s = await client.json(`${API}/sets/${encodeURIComponent(id)}`);
  if (!s?.cards) return null;
  return {
    id: s.id, lang: "en", code: s.id,
    short: (typeof s.abbreviation === "object" ? s.abbreviation?.official : s.abbreviation) || s.id.toUpperCase(),
    name: s.name, category: s.serie?.name || "", serie: s.serie?.name || "", serieId: s.serie?.id || "",
    released: s.releaseDate || "", image: s.logo ? s.logo + ".png" : "",
    url: `https://www.tcgdex.net/database/${s.serie?.id || ""}/${s.id}`,
    total: s.cardCount?.total || s.cards.length,
    cards: s.cards.map((c) => clean({ no: c.id, number: c.localId, name: c.name, img: c.image ? c.image + "/low.webp" : "" })),
  };
}

// Une requête par valeur (rareté, catégorie, type) plutôt qu'une par carte.
async function tag(client, cardsById, field, param, values, multi) {
  for (const v of values) {
    if (!v || v === "None") continue;
    const list = await client.json(`${API}/cards?${param}=${multi ? "" : "eq:"}${encodeURIComponent(v)}`);
    for (const c of list || []) {
      const card = cardsById.get(c.id); if (!card) continue;
      if (multi) (card[field] ||= []).includes(v) || card[field].push(v);
      else card[field] = v;
    }
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2), { delay: 1, minDelay: 0.5, out: "data/cards-pokemon.json", help: HELP });
  const client = new Client(BASE, args.delay, { robots: false });

  if (args.test != null) {
    const s = await setOf(client, args.test || "sv08");
    console.log(JSON.stringify({ ...s, cards: s?.cards.slice(0, 3) }, null, 2));
    console.log(`\n${s?.name} : ${s?.cards.length ?? 0} cartes.`);
    return;
  }

  const briefs = await client.json(`${API}/sets`);
  if (!Array.isArray(briefs) || !briefs.length) { console.error("Impossible de lire la liste des sets TCGdex."); process.exit(1); }
  const excluded = new Set();
  for (const sid of EXCLUDED_SERIES) (await client.json(`${API}/series/${sid}`))?.sets?.forEach((s) => excluded.add(s.id));

  const out = await openOut(args.out);
  const old = new Map(out.data.sets.map((s) => [s.id, s]));
  const todo = briefs.filter((b) => !excluded.has(b.id) && (!args.only || args.only.includes(b.id)));
  console.log(`${briefs.length} sets sur TCGdex (${excluded.size} de TCG Pocket exclus), ${todo.length} à lire.`);
  const sets = [];
  for (const [i, b] of todo.entries()) {
    const s = await setOf(client, b.id);
    if (s && !EXCLUDED_SERIES.includes(s.serieId) && s.cards.length) { delete s.serieId; sets.push(s); }
    if ((i + 1) % 25 === 0) console.log(`  ${i + 1}/${todo.length} sets lus`);
  }
  if (!sets.length) { console.error("Aucun set reçu, fichier inchangé."); process.exit(1); }

  const byId = new Map(sets.flatMap((s) => s.cards.map((c) => [c.no, c])));
  console.log("Raretés, catégories et types…");
  await tag(client, byId, "rarity", "rarity", (await client.json(`${API}/rarities`)) || []);
  await tag(client, byId, "category", "category", (await client.json(`${API}/categories`)) || []);
  await tag(client, byId, "types", "types", (await client.json(`${API}/types`)) || [], true);

  if (args.only) sets.push(...[...old.values()].filter((s) => !args.only.includes(s.id)));
  out.data.sets = sets;
  const changed = await out.save((a, b) => (b.released || "").localeCompare(a.released || "") || a.id.localeCompare(b.id));
  console.log(`\nTerminé (${client.count} requêtes) : ${sets.length} sets, ${byId.size} cartes${changed ? "" : " (inchangé)"}. Fichier : ${out.file}`);
}

if (isMain(import.meta)) main().catch((e) => { console.error(e); process.exit(1); });

#!/usr/bin/env node
/*
 * Collecte des cartes Riftbound à partir de Riftcodex (api.riftcodex.com),
 * une base de données communautaire gratuite, sans clé. Une vingtaine de requêtes.
 *
 *   node scripts/collecte-riftbound.mjs --test    affiche quelques cartes, n'écrit rien
 *   node scripts/collecte-riftbound.mjs           recollecte tout
 *
 * Sortie : data/cards-riftbound.json
 */
import { Client, parseArgs, openOut, isMain, clean } from "./commun.mjs";

const BASE = "https://api.riftcodex.com";
const HELP = `Collecte des cartes Riftbound depuis Riftcodex
  --test          affiche les premières cartes sans rien écrire
  --delay S       secondes entre deux requêtes (minimum 0.5, défaut 1)
  --out FICHIER   fichier de sortie (défaut : data/cards-riftbound.json)`;

async function all(client, path) {
  const out = [];
  for (let page = 1; page <= 200; page++) {
    const d = await client.json(`${path}${path.includes("?") ? "&" : "?"}page=${page}&size=100`);
    if (!d?.items) return page === 1 ? null : out;
    out.push(...d.items);
    if (page >= (d.pages || 1) || !d.items.length) break;
  }
  return out;
}

export function toCard(x) {
  const k = x.classification || {}, a = x.attributes || {}, m = x.metadata || {};
  return clean({
    no: String(x.riftbound_id || x.id).toUpperCase(),
    number: x.collector_number,
    name: x.name,
    img: x.media?.image_url || "",
    type: k.supertype ? `${k.supertype} ${k.type}` : k.type,
    rarity: k.rarity,
    domain: k.domain || [],
    energy: a.energy, might: a.might, power: a.power,
    variant: m.signature ? "Signature" : m.alternate_art ? "Alternate art" : m.overnumbered ? "Overnumbered" : null,
    tags: x.tags || [],
    landscape: x.orientation === "landscape" || null,
  });
}

async function main() {
  const args = parseArgs(process.argv.slice(2), { delay: 1, minDelay: 0.5, out: "data/cards-riftbound.json", help: HELP });
  const client = new Client(BASE, args.delay, { robots: false });

  if (args.test != null) {
    const d = await client.json("/cards?page=1&size=3");
    console.log(JSON.stringify(d?.items?.map(toCard), null, 2));
    console.log(`\n${d?.total ?? 0} cartes sur Riftcodex.`);
    return;
  }

  const [setList, cards] = [await all(client, "/sets"), await all(client, "/cards?sort=collector_number&dir=1")];
  if (!cards?.length) { console.error("Impossible de lire les cartes Riftcodex, fichier inchangé."); process.exit(1); }
  const meta = new Map((setList || []).map((s) => [String(s.set_id).toUpperCase(), s]));
  const sets = new Map();
  for (const x of cards) {
    const sid = String(x.set?.set_id || "?").toUpperCase();
    if (!sets.has(sid)) {
      const s = meta.get(sid) || {};
      sets.set(sid, clean({ id: sid, lang: "en", code: sid, short: sid, name: s.name || x.set?.label || sid,
        released: (s.published_on || "").slice(0, 10), category: /promo/i.test(s.name || x.set?.label || "") ? "Promo" : "Set" }));
      sets.get(sid).cards = [];
    }
    sets.get(sid).cards.push(toCard(x));
  }
  const list = [...sets.values()].map((s) => ({ ...s, total: s.cards.length }));
  const out = await openOut(args.out);
  out.data.sets = list;
  const changed = await out.save((a, b) => (b.released || "").localeCompare(a.released || "") || a.id.localeCompare(b.id));
  console.log(`Terminé (${client.count} requêtes) : ${list.length} sets, ${cards.length} cartes${changed ? "" : " (inchangé)"}. Fichier : ${out.file}`);
}

if (isMain(import.meta)) main().catch((e) => { console.error(e); process.exit(1); });

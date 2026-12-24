# Cartable TCG : phase 2

Le site de la phase 1, devenu multi-joueurs. Chaque personne se connecte et a son **cartable** : sa collection, ses cartes **à trade** et ses cartes **recherchées**.

## Ce que fait le site

- **Connexion par courriel, sans mot de passe** : on entre son courriel et on clique sur le lien reçu.
- **Mon cartable** : les + / − de chaque carte pour les cartes possédées, à trade (jamais plus que le nombre possédé) et recherchées. Les changements s'enregistrent tout seuls.
- **Profils publics** (`#/u/nom`) avec quatre onglets : Collection, À trade, Recherchées et Valeur. Chaque liste peut être partagée par lien ou copiée en texte.
- **Échanges** : « Ils ont à trade ce que vous recherchez » et « Ils recherchent ce que vous avez à trade », regroupés par joueur.
- **La fiche d'une carte** montre qui l'a à trade et qui la recherche.
- **Suivre des joueurs** depuis l'onglet Joueurs.
- **La cloche 🔔**, qui avertit quand :
  - quelqu'un met à trade une carte que vous recherchez ;
  - une personne que vous suivez ajoute des cartes (regroupé sur 12 heures pour éviter les avalanches) ;
  - quelqu'un commence à vous suivre.
- **La valeur des cartes** : chacun note ses prix, avec l'historique, comme en phase 1.
- **L'import de l'ancien `collection.json`** de la phase 1 (page Compte).
- **La suppression du compte et de toutes ses données** (Loi 25).
- **Plusieurs jeux** : le site lit la liste des jeux dans `data/games.json`. Seul Vanguard est rempli pour l'instant.

## Essayer tout de suite : le mode démo

Tant que `config.js` est vide, le site démarre en **mode démo**, avec trois faux joueurs (Marie, Sam et Léo). Rien n'est envoyé en ligne. Pour l'essayer sur votre ordinateur, ouvrez un terminal dans le dossier du site, puis :

```
npm run site
```

Ouvrez ensuite http://localhost:8000 (Ctrl+C dans le terminal pour arrêter). Cliquez sur **Connexion**, choisissez un nom, puis :
- mettez à trade la carte **DZ-SS08/007EN**, que Marie recherche ;
- cherchez la carte **DZ-SS08/002EN** : Sam l'a à trade, et elle apparaît dans **Échanges**.

## Mise en ligne avec Supabase (environ 20 minutes)

### 1. Créer le projet
1. Allez sur **supabase.com**, créez un compte gratuit, puis cliquez sur **New project**.
2. Choisissez un nom (par exemple `cartable`), un mot de passe de base de données (gardez-le en lieu sûr, le site n'en a pas besoin) et la région la plus proche de vous.

### 2. Créer la base de données
1. Dans le menu de gauche, ouvrez **SQL Editor**, puis cliquez sur **New query**.
2. Copiez tout le contenu du fichier `supabase/schema.sql`, collez-le, puis cliquez sur **Run**. Le message « Success » doit s'afficher.

Vous pouvez relancer ce fichier plus tard, après une mise à jour : il ne supprime aucune donnée.

### 3. Régler la connexion par courriel
1. Ouvrez **Authentication → URL Configuration**.
2. Dans **Site URL**, inscrivez l'adresse de votre site, par exemple `https://VOTRE-NOM.github.io/cartable/`.
3. Dans **Redirect URLs**, ajoutez la même adresse. Pour tester sur votre ordinateur, ajoutez aussi `http://localhost:8000/`.
4. Facultatif : dans **Authentication → Email Templates → Magic Link**, traduisez le courriel en français.

### 4. Brancher le site
1. Ouvrez **Project Settings → API** (parfois appelé **API Keys**).
2. Copiez la **Project URL** et la clé **anon public** (parfois appelée **Publishable key**).
3. Collez-les dans `config.js` :
   ```js
   window.CARTABLE_CONFIG = {
     supabaseUrl: "https://xxxx.supabase.co",
     supabaseAnonKey: "eyJ...",
   };
   ```
   Cette clé est faite pour être publique : ce sont les règles de sécurité de la base qui protègent les données. **Ne mettez jamais la clé « service_role » (ou « secret ») dans le site.**

### 5. Mettre en ligne sur GitHub Pages
Procédez comme en phase 1 : créez un nouveau dépôt (par exemple `cartable`), téléversez tout le contenu du dossier, puis allez dans **Settings → Pages** et choisissez la branche `main`, puis `/ (root)`.

### 6. Premier essai
Ouvrez le site, cliquez sur **Connexion**, entrez votre courriel et cliquez sur le lien reçu. Choisissez votre nom d'utilisateur, puis importez votre ancien `collection.json` depuis la page **Compte**.

## À savoir

- **Limite de courriels.** Le service de courriel intégré à Supabase n'envoie que quelques courriels par heure. Il suffit pour vous et quelques amis. Pour la phase 4 (test avec la communauté), il faudra brancher un service d'envoi de courriels gratuit, comme Resend ou Brevo, dans **Authentication → SMTP Settings**. Je pourrai vous guider.
- **Les cartables sont publics** : tout le monde peut voir ce que vous possédez, avez à trade et recherchez. C'est le principe d'un site d'échange. Aucun courriel n'est visible des autres.
- **Projet en pause.** Un projet Supabase gratuit sans aucune activité pendant une semaine est mis en pause. Il suffit de le réactiver dans le tableau de bord.
- **Les cartes se mettent à jour toutes seules** : voir « Collecte automatique » ci-dessous.
- **Ajouter un jeu** : ajoutez une entrée dans `data/games.json` (nom, fichier de cartes, filtres, champs affichés, mention de droits) et un script de collecte dans `scripts/`.

## Les jeux

| Jeu | Source des cartes | Script |
|---|---|---|
| Cardfight!! Vanguard | Liste officielle (en.cf-vanguard.com) | `collecter-cartes.mjs` |
| Weiß Schwarz | Liste officielle (en.ws-tcg.com) | `collecte-weiss.mjs` |
| hololive OFFICIAL CARD GAME | Liste officielle (en.hololive-official-cardgame.com) | `collecte-hololive.mjs` |
| Pokémon | TCGdex, base libre et gratuite (tcgdex.dev) | `collecte-pokemon.mjs` |
| Riftbound | Riftcodex, base communautaire gratuite (riftcodex.com) | `collecte-riftbound.mjs` |

Chaque jeu a ses propres filtres : nation et grade pour Vanguard, couleur, niveau et déclencheur pour Weiß Schwarz (les sets sont regroupés par titre), type, couleur et niveau Bloom pour hololive, catégorie et type d'énergie pour Pokémon, type, domaine et énergie pour Riftbound. Les cartes de Pokémon TCG Pocket (jeu numérique) ne sont pas incluses.

## Collecte automatique (GitHub Actions)

Le fichier `.github/workflows/collecte.yml` lance tous les scripts **chaque lundi vers 3 h**, sur les serveurs de GitHub (gratuit). Les fichiers `data/cards-*.json` modifiés sont enregistrés dans le dépôt, et le site se met à jour quelques minutes plus tard. Rien à faire sur votre ordinateur.

- **La lancer à la main** : onglet **Actions** du dépôt → **Collecte des cartes** → **Run workflow**. Vous pouvez choisir un seul jeu, et cocher « Tout recollecter ».
- **La première fois**, Weiß Schwarz prend 1 à 2 heures (près de 300 produits). Les fois suivantes, seuls les nouveaux produits, les promos et les produits récents sont relus : quelques minutes.
- **Suivre ce qui se passe** : cliquez sur une exécution dans l'onglet Actions pour voir le journal de chaque jeu. Un jeu en erreur n'empêche pas les autres.
- GitHub met en pause les tâches planifiées d'un dépôt sans activité pendant 60 jours. Les mises à jour de cartes comptent comme de l'activité ; sinon, réactivez-la dans l'onglet Actions.

## App installable

Le site s'installe sur un téléphone comme une app (icône, plein écran), sans magasin d'apps. La page **Compte** explique comment faire sur iPhone et Android, et un bouton **Installer** apparaît dans l'en-tête quand le navigateur le permet. L'app s'ouvre même sans réseau (avec les dernières cartes vues), mais il faut le réseau pour se connecter et enregistrer.

Sur iPhone, le lien de connexion s'ouvre dans Safari et non dans l'app installée. Pour se connecter dans l'app, il faut le **code à 6 chiffres** du courriel : dans Supabase, **Authentication → Emails → Magic Link**, ajoutez `{{ .Token }}` au modèle du courriel (par exemple « Ou entrez ce code : {{ .Token }} »).

## Lancer une collecte sur votre ordinateur (facultatif)

La collecte automatique suffit. Pour la lancer vous-même : les scripts sont en Node.js (version 18 ou plus récente), sans module à installer. Dans un terminal ouvert dans le dossier du site :

```
npm run test-collecte
```

`test-collecte` vérifie un seul produit (DZ-SS08), sans rien écrire. Si des cartes s'affichent, lancez la collecte complète :

```
npm run collecte
```

- Le script attend 3 secondes entre chaque page. La première collecte complète prend environ 30 minutes. C'est voulu, pour ne pas surcharger le site officiel.
- Il sauvegarde après chaque produit : Ctrl+C l'arrête, et il reprend là où il était au prochain lancement.
- Ensuite, il n'ajoute que les nouveaux produits. `--refresh` recollecte tout et `--help` liste les options. Les cartes incluent le grade, la nation, la rareté et la puissance. Les cartes japonaises ne sont pas encore prises en charge.

## Contenu du dossier

| Fichier | Rôle |
|---|---|
| `index.html`, `style.css`, `app.js` | Le site |
| `db.js` | Accès à la base (Supabase, ou le mode démo) |
| `config.js` | Vos deux valeurs Supabase |
| `data/games.json` | La liste des jeux |
| `supabase/schema.sql` | La base de données, ses règles de sécurité et les alertes |
| `data/cards-*.json` | Les cartes de chaque jeu (créés par les scripts) |
| `scripts/` | Les scripts de collecte (`commun.mjs` regroupe les outils partagés) |
| `.github/workflows/collecte.yml` | La collecte automatique hebdomadaire |
| `manifest.webmanifest`, `sw.js`, `icons/` | L'app installable |

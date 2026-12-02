# Déployer l'API Diwane sur Render (plan gratuit)

Stack : **Render** (API Node, plan Free) + **MongoDB Atlas** (base M0 gratuite).
Durée estimée : 45 min la première fois.

Fichiers prêts dans le repo :
- `render.yaml` — Blueprint Render (build, start, health check, liste des variables)
- `.node-version` — Node 22
- `src/application.ts` — CORS configurable via `CORS_ORIGINS` + `trust proxy` (rate limiting correct derrière le proxy Render)

---

## 0. Avant de commencer (obligatoire)

1. **Révoquer la clé Brevo exposée** (elle est dans l'historique du repo public) :
   Brevo → *SMTP & API* → *API Keys* → supprimer l'ancienne clé → *Generate a new API key*. Garder la nouvelle pour l'étape 3.
2. **Pousser la branche** avec `render.yaml` sur GitHub (branche `Diwan`, ou changer `branch:` dans `render.yaml`).
3. Avoir sous la main : le JSON du compte de service Firebase, les clés Cloudinary, OneSignal, Wave.

> ⚠️ Les failles de paiement du diagnostic (`/api/payments/ios-success`, `/api/webhooks/payment` sans signature) seront accessibles publiquement sur cette URL. Ne pas brancher les vraies clés Wave avant de les avoir corrigées.

---

## 1. Créer la base MongoDB Atlas (gratuite)

1. Créer un compte sur https://www.mongodb.com/cloud/atlas/register
2. **Create** → **M0 (Free)** → Provider **AWS**, région **Frankfurt (eu-central-1)** (la même région que Render = latence minimale) → nom : `diwane`.
3. **Database Access** → *Add New Database User*
   - Authentication : Password — user `diwane-api`, mot de passe généré (bouton *Autogenerate*) → **le copier**
   - Role : *Read and write to any database*
4. **Network Access** → *Add IP Address* → **Allow access from anywhere** (`0.0.0.0/0`).
   (Le plan Free de Render n'a pas d'IP fixe dédiée ; la sécurité repose sur le mot de passe fort.)
5. **Database** → *Connect* → *Drivers* → copier l'URL :
   ```
   mongodb+srv://diwane-api:<password>@diwane.xxxxx.mongodb.net/?retryWrites=true&w=majority&appName=diwane
   ```
   Remplacer `<password>`. Si le mot de passe contient `@ : / ? # %`, l'encoder (ex. `@` → `%40`).
   Pas besoin de mettre le nom de la base : le code ajoute `immo-db` automatiquement.

### (Optionnel) Copier des données existantes
Avec les MongoDB Database Tools installés :
```bash
mongodump --uri="mongodb://127.0.0.1:27017/immo-db" --out=./dump
mongorestore --uri="mongodb+srv://diwane-api:<password>@diwane.xxxxx.mongodb.net" --nsInclude="immo-db.*" ./dump
```
(La base Railway contient des comptes de test — partir d'une base vide est aussi une option.)

---

## 2. Créer le service sur Render

1. Créer un compte sur https://render.com avec **Sign in with GitHub**, autoriser l'accès au repo `immo-api`.
2. Dashboard → **New +** → **Blueprint** → choisir le repo `immo-api`.
3. Render lit `render.yaml` et affiche le service `diwane-api` (plan Free, Frankfurt).
4. Il demande les variables marquées secrètes — voir le tableau ci-dessous → **Apply**.

### Variables à remplir

| Variable | Valeur |
|---|---|
| `MONGO_URL` | URL Atlas de l'étape 1 |
| `APP_URL` | `https://diwane-api.onrender.com` (URL du service, voir note) |
| `CORS_ORIGINS` | même valeur que `APP_URL` (+ autres domaines web, séparés par des virgules) |
| `FIREBASE_SERVICE_ACCOUNT_JSON` | contenu **complet** du fichier JSON Firebase, collé tel quel |
| `CLOUDINARY_CLOUD_NAME` / `_API_KEY` / `_API_SECRET` | depuis le dashboard Cloudinary (**obligatoires** : le serveur refuse de démarrer sans) |
| `BREVO_API_KEY` | la **nouvelle** clé de l'étape 0 |
| `BREVO_SENDER_EMAIL` | email expéditeur vérifié dans Brevo |
| `ONESIGNAL_APP_ID` / `ONESIGNAL_REST_API_KEY` | OneSignal → Settings → Keys & IDs |
| `WAVE_API_KEY` / `WAVE_WEBHOOK_SECRET` | portail Wave (laisser vide tant que les failles paiement ne sont pas corrigées) |

Générées / fixées automatiquement : `NODE_ENV=production`, `JWT_SECRET` (aléatoire), `STORAGE_DRIVER=firebase`, `ALLOW_DEV_PAYMENTS=false`.

> **Note `APP_URL`** : l'URL réelle s'affiche en haut de la page du service après création. Si `diwane-api` était déjà pris, Render ajoute un suffixe (`diwane-api-xxxx.onrender.com`). Dans ce cas : *Environment* → corriger `APP_URL` et `CORS_ORIGINS` → *Save, rebuild and deploy*.

5. Suivre l'onglet **Logs**. Le build (`npm ci --include=dev && npm run build`) prend 3-5 min. Succès quand on voit :
   ```
   Server is running at http://...
   ```

---

## 3. Vérifier

```bash
curl https://diwane-api.onrender.com/ping
curl -D - -o /dev/null https://diwane-api.onrender.com/api/plans   # doit contenir X-Frame-Options et charset=utf-8
```
Puis tester une inscription + connexion depuis l'app pointée sur la nouvelle URL.

L'explorer `/explorer` est volontairement désactivé en production.

---

## 4. Brancher les clients

- **Flutter** : remplacer l'URL de base de l'API (Railway) par `https://diwane-api.onrender.com`, rebuild.
- **Wave** (quand les clés Diwane seront prêtes et les failles corrigées) :
  - Webhook : `https://diwane-api.onrender.com/api/webhooks/wave`
  - Les URLs success/cancel sont générées automatiquement à partir de `APP_URL`.
  - IP Whitelisting : Render → service → **Connect** → onglet **Outbound** → ajouter les plages IP listées dans le portail Wave. Elles sont stables par région, contrairement à Railway (la route `/api/debug/outbound-ip` devient inutile).

---

## 5. Limites du plan gratuit à connaître

| Limite | Impact | Parade |
|---|---|---|
| **Mise en veille après 15 min sans requête** | 1re requête après veille ≈ 30-60 s ; un webhook Wave peut arriver pendant le réveil | Ping externe toutes les 10 min (ex. cron-job.org → `GET /ping`). Le polling `/api/payments/statut/{id}` rattrape un webhook manqué |
| **750 h d'instance / mois** | Suffisant pour 1 service toujours éveillé (744 h max) | Ne pas créer un 2e service gratuit éveillé en permanence |
| **Disque éphémère** (effacé à chaque déploiement/réveil) | Tout fichier écrit sur disque est perdu | CNI → Firebase (`STORAGE_DRIVER=firebase`), photos → Cloudinary. Ne jamais mettre `STORAGE_DRIVER=local` |
| Job d'expiration (abonnements/boosts) | Ne tourne pas pendant la veille | Il s'exécute 5 s après chaque réveil, donc rattrape le retard |
| Atlas M0 | 512 Mo, pas de sauvegarde automatique | Exporter régulièrement avec `mongodump` |

Pour la vraie production : plan Render *Starter* (pas de veille) ou le VPS prévu.

---

## Dépannage

| Symptôme dans les logs | Cause |
|---|---|
| `lb-tsc: not found` / `Cannot find module 'source-map-support'` | Build command modifiée : elle doit contenir `--include=dev` |
| `CLOUDINARY_CLOUD_NAME ... doivent être définis` | Variables Cloudinary manquantes |
| `JWT_SECRET doit être défini en production` | Variable supprimée par erreur — la recréer |
| `MongoServerSelectionError` / timeout | Network Access Atlas pas ouvert à `0.0.0.0/0`, ou mot de passe mal encodé dans `MONGO_URL` |
| `bad auth : authentication failed` | Utilisateur/mot de passe Atlas incorrect |
| `[Storage] Aucune credential Firebase trouvée` | `FIREBASE_SERVICE_ACCOUNT_JSON` vide ou JSON tronqué |
| App web : erreur CORS | Ajouter le domaine du front dans `CORS_ORIGINS` |

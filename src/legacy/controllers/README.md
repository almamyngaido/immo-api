# Anciens controllers (marché France B2B) — désactivés

Ces controllers ne sont **plus chargés** par l'application : le boot LoopBack ne
scanne que `src/controllers` (voir `bootOptions` dans `src/application.ts`).

Ils ont été retirés le 2026-12 parce qu'ils exposaient, **sans authentification**,
la lecture/écriture/suppression de collections entières (`/utilisateurs`,
`/roles`, `/bien-immos`, `/media`, `/paniers`…) et une suppression de fichier
arbitraire (`POST /bien-immos/{id}/media/{filename}/delete`, path traversal).

L'app Flutter actuelle (flux Diwane, `/api/*`) ne les utilise pas.

Ne pas les remettre dans `src/controllers` sans ajouter `@authenticate('jwt')`
et des contrôles de propriété. À supprimer définitivement avec les modèles legacy.

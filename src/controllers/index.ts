// ─── Auth (mis à jour pour User SN) ──────────────────────────────────────────
export * from './auth.controller';

// ─── Nouveaux controllers Sénégal B2C ────────────────────────────────────────
export * from './user.controller';
export * from './bien.controller';

// ─── Diwane — API B2C /api/* ──────────────────────────────────────────────────
export * from './diwane-users.controller';
export * from './diwane-biens.controller';
export * from './diwane-plans.controller';
export * from './checkout.controller';
export * from './desinscription.controller';
export * from './verification.controller';
export * from './diwane-favoris.controller';
export * from './agence.controller';
export * from './alerte-recherche.controller';
export * from './demande-contact.controller';
export * from './avis.controller';
export * from './favori.controller';

// ─── Utilitaires conservés ────────────────────────────────────────────────────
export * from './temp-upload.controller';
export * from './ping.controller';
export * from './app-config.controller';

// Les anciens controllers France B2B (bien-immos, media, paniers, roles,
// utilisateurs…) ont été déplacés dans src/legacy/controllers : ils étaient
// montés sans aucune authentification. Le boot ne charge que ce dossier-ci
// (application.ts → bootOptions.controllers.dirs), ils ne sont donc plus exposés.

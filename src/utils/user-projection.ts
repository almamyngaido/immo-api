/**
 * Projections d'un User avant de l'envoyer dans une réponse API.
 *
 * Principe : liste blanche pour tout ce qui est public (on choisit ce qui sort),
 * liste noire uniquement pour les réponses destinées au propriétaire du compte
 * ou à un admin.
 */

/** Champs secrets à ne jamais renvoyer, même à l'utilisateur lui-même. */
const SECRET_FIELDS = [
  'mot_de_passe',
  'otp',
  'otp_expiry',
  'token_email',
  'reset_password_token',
  'reset_password_expiry',
] as const;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyUser = Record<string, any>;

function toPlain(user: AnyUser): AnyUser {
  return typeof user?.toJSON === 'function' ? user.toJSON() : {...user};
}

/** Pour le propriétaire du compte ou un admin : tout sauf les secrets. */
export function stripSecrets(user: AnyUser): AnyUser {
  const plain = toPlain(user);
  for (const f of SECRET_FIELDS) delete plain[f];
  return plain;
}

/**
 * Profil public d'un courtier (visible sans connexion). Ne contient ni email,
 * ni documents de vérification (chemins CNI), ni jeton de notification, ni
 * informations d'abonnement ou de quotas.
 */
export function publicCourtier(user: AnyUser): AnyUser {
  const u = toPlain(user);
  return {
    id:                u.id,
    prenom:            u.prenom,
    nom:               u.nom,
    telephone:         u.telephone, // déjà affiché sur chaque annonce pour le contact
    avatar_url:        u.avatar_url,
    bio:               u.bio,
    ville:             u.ville,
    quartier:          u.quartier,
    nom_agence:        u.nom_agence,
    zone_intervention: u.zone_intervention,
    annees_experience: u.annees_experience,
    langues:           u.langues,
    badges:            u.badges,
    stats: u.stats
      ? {
          note_moyenne:        u.stats.note_moyenne ?? 0,
          nb_avis:             u.stats.nb_avis ?? 0,
          nb_annonces_actives: u.stats.nb_annonces_actives ?? 0,
          nb_transactions:     u.stats.nb_transactions ?? 0,
        }
      : undefined,
    createdAt: u.createdAt,
  };
}

/**
 * Champs qu'un utilisateur peut modifier lui-même via PATCH /me. Tout autre
 * champ est refusé (le modèle User est strict:false : sans liste blanche, on
 * pouvait écrire limites, stats, abonnement.plan…).
 */
export const SELF_EDITABLE_FIELDS = [
  'prenom',
  'nom',
  'bio',
  'avatar_url',
  'ville',
  'quartier',
  'adresse',
  'nom_agence',
  'zone_intervention',
  'annees_experience',
  'langues',
  'preferences_recherche',
  'fcm_token',
  'notifications_actives',
] as const;

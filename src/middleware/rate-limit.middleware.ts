import rateLimit from 'express-rate-limit';

/**
 * Le rate limiting est désactivé en dev (pour ne pas se bloquer en testant),
 * actif en production. RATE_LIMIT_FORCE=true l'active aussi hors production
 * (tests automatisés).
 */
const skip = () =>
  process.env.NODE_ENV !== 'production' && process.env.RATE_LIMIT_FORCE !== 'true';

function limiter(windowMs: number, max: number, message: string) {
  return rateLimit({
    windowMs,
    max,
    standardHeaders: true,
    legacyHeaders: false,
    message: {error: {message, statusCode: 429}},
    skip,
  });
}

/** 5 tentatives de connexion / 15 min par IP */
export const loginRateLimit = limiter(15 * 60 * 1000, 5, 'Trop de tentatives. Réessayez dans 15 minutes.');

/** 10 inscriptions / heure par IP */
export const registerRateLimit = limiter(60 * 60 * 1000, 10, 'Trop de tentatives d\'inscription. Réessayez plus tard.');

/** 10 refreshes / min par IP */
export const refreshRateLimit = limiter(60 * 1000, 10, 'Trop de requêtes de refresh.');

/** Mot de passe oublié / réinitialisation / changement : 5 / 15 min par IP */
export const passwordRateLimit = limiter(15 * 60 * 1000, 5, 'Trop de tentatives. Réessayez dans 15 minutes.');

/** Renvoi d'email de vérification : 5 / heure par IP */
export const emailResendRateLimit = limiter(60 * 60 * 1000, 5, 'Trop de demandes d\'email. Réessayez plus tard.');

/** Formulaires publics (contact courtier, demande de visite, rejoindre une agence) : 20 / heure par IP */
export const publicFormRateLimit = limiter(60 * 60 * 1000, 20, 'Trop de demandes envoyées. Réessayez plus tard.');

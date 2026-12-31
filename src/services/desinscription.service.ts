/**
 * Liens de désinscription des emails non transactionnels.
 * JWT signé sans expiration (un ancien email doit toujours permettre de se
 * désinscrire) ; `purpose` empêche de l'utiliser comme lien de paiement.
 */
import * as jwt from 'jsonwebtoken';
import {CHECKOUT_LINK_SECRET} from './checkout-link.service';

const PURPOSE = 'desinscription';

export function lienDesinscription(userId: string): string {
  const base = (process.env.APP_URL ?? 'http://localhost:3000').replace(/\/$/, '');
  const t = jwt.sign({sub: String(userId), purpose: PURPOSE}, CHECKOUT_LINK_SECRET, {algorithm: 'HS256', noTimestamp: true});
  return `${base}/desinscription?t=${encodeURIComponent(t)}`;
}

/** Id du compte concerné, ou null si le lien est invalide. */
export function lireDesinscription(token?: string): string | null {
  try {
    const claims = jwt.verify(token ?? '', CHECKOUT_LINK_SECRET, {algorithms: ['HS256']}) as jwt.JwtPayload;
    return claims.purpose === PURPOSE && claims.sub ? claims.sub : null;
  } catch {
    return null;
  }
}

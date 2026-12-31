/**
 * Liens de paiement web signés, à usage unique.
 *
 * Lien : `${PAYMENT_PAGE_URL}/abonnement?t=<jwt>` (ou /boost?t=…)
 * JWT HS256 signé avec CHECKOUT_SECRET (distinct de JWT_SECRET : une fuite
 * de l'un ne compromet pas l'autre), payload :
 *   { sub: userId, purpose: 'checkout', type: 'abonnement'|'boost', jti, plan? }
 * Expiration : 48 h. Le jti est enregistré en base (CheckoutToken) et marqué
 * utilisé à la création du paiement.
 */
import * as crypto from 'crypto';
import * as jwt from 'jsonwebtoken';
import {CheckoutTokenRepository} from '../repositories';

if (process.env.NODE_ENV === 'production' && !process.env.CHECKOUT_SECRET) {
  throw new Error('CHECKOUT_SECRET doit être défini en production.');
}
const SECRET = process.env.CHECKOUT_SECRET || 'dev-checkout-secret-change-me-32-chars!!';
/** Partagé avec les liens de désinscription (même niveau de confiance). */
export const CHECKOUT_LINK_SECRET = SECRET;
const VALIDITE_HEURES = 48;

export type TypeCheckout = 'abonnement' | 'boost';

export interface CheckoutClaims {
  sub: string;
  purpose: 'checkout';
  type: TypeCheckout;
  jti: string;
  plan?: string;
}

export class LienInvalideError extends Error {
  constructor(public readonly code: 'LIEN_INVALIDE' | 'LIEN_EXPIRE' | 'LIEN_UTILISE') {
    super(code);
  }
}

export function paymentPageUrl(): string {
  return (process.env.PAYMENT_PAGE_URL ?? 'http://localhost:4200').replace(/\/$/, '');
}

export class CheckoutLinkService {
  constructor(private tokenRepo: CheckoutTokenRepository) {}

  /** Crée un lien de paiement pour un utilisateur (enregistre le jti). */
  async creerLien(userIdBrut: string, type: TypeCheckout, plan?: string): Promise<{url: string; token: string}> {
    // L'id peut arriver sous forme d'ObjectId : on normalise en chaîne.
    const userId = String(userIdBrut);
    const jti = crypto.randomBytes(16).toString('hex');
    const expiresAt = new Date(Date.now() + VALIDITE_HEURES * 3600 * 1000);
    await this.tokenRepo.create({jti, user_id: userId, type, expires_at: expiresAt, utilise: false, createdAt: new Date()});

    const claims: CheckoutClaims = {sub: userId, purpose: 'checkout', type, jti, ...(plan ? {plan} : {})};
    const token = jwt.sign(claims, SECRET, {algorithm: 'HS256', expiresIn: `${VALIDITE_HEURES}h`});
    const chemin = type === 'boost' ? 'boost' : 'abonnement';
    return {url: `${paymentPageUrl()}/${chemin}?t=${encodeURIComponent(token)}`, token};
  }

  /**
   * Vérifie signature, expiration, finalité et état du jti, sans consommer.
   * Lève LienInvalideError avec un code exploitable par les pages web.
   */
  async verifier(token: string): Promise<CheckoutClaims> {
    let claims: CheckoutClaims;
    try {
      claims = jwt.verify(token, SECRET, {algorithms: ['HS256']}) as CheckoutClaims;
    } catch (e) {
      throw new LienInvalideError(e instanceof jwt.TokenExpiredError ? 'LIEN_EXPIRE' : 'LIEN_INVALIDE');
    }
    if (claims.purpose !== 'checkout' || !claims.jti || !claims.sub) {
      throw new LienInvalideError('LIEN_INVALIDE');
    }
    const enreg = await this.tokenRepo.findOne({where: {jti: claims.jti}});
    if (!enreg || String(enreg.user_id) !== String(claims.sub)) throw new LienInvalideError('LIEN_INVALIDE');
    if (enreg.utilise) throw new LienInvalideError('LIEN_UTILISE');
    return claims;
  }

  /**
   * Consomme le jeton de façon atomique : un seul appel concurrent peut
   * réussir. Retourne false si déjà utilisé.
   */
  async consommer(jti: string): Promise<boolean> {
    const {count} = await this.tokenRepo.updateAll(
      {utilise: true, utilise_at: new Date()},
      {jti, utilise: false},
    );
    return count === 1;
  }

  /** Rend le lien de nouveau utilisable (échec technique côté Wave). */
  async liberer(jti: string): Promise<void> {
    await this.tokenRepo.updateAll({utilise: false, utilise_at: null, transaction_id: null} as object, {jti});
  }

  /** Rattache le paiement créé au jeton consommé (traçabilité). */
  async lierTransaction(jti: string, transactionId: string): Promise<void> {
    await this.tokenRepo.updateAll({transaction_id: transactionId}, {jti});
  }
}

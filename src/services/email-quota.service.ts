/**
 * Email envoyé à un courtier bloqué par sa limite d'annonces actives, avec un
 * lien de paiement web. L'app mobile, elle, n'affiche aucun appel à l'achat.
 *
 * Conditions : plan gratuit, compte courtier actif, email vérifié, accord donné
 * pour les communications, et au plus un email tous les 7 jours.
 */
import {User} from '../models';
import {CheckoutTokenRepository, UserRepository} from '../repositories';
import {CheckoutLinkService} from './checkout-link.service';
import {lienDesinscription} from './desinscription.service';
import {diwaneEmail} from './diwane-email.service';

const DELAI_MS = 7 * 24 * 3600 * 1000;

export async function envoyerEmailQuota(
  user: User,
  limite: number,
  userRepo: UserRepository,
  tokenRepo: CheckoutTokenRepository,
): Promise<boolean> {
  if (user.role !== 'courtier' || !user.actif || !user.email_verifie) return false;
  if (user.consentement_communications?.accepte !== true) return false;

  // Réservation atomique : deux tentatives simultanées n'envoient qu'un email.
  const id = String(user.id);
  const maintenant = new Date();
  const {count} = await userRepo.updateAll(
    {dernier_email_quota: maintenant},
    {
      id,
      // « nor » plutôt que « lt » : couvre aussi les comptes sans ce champ.
      nor: [{dernier_email_quota: {gte: new Date(maintenant.getTime() - DELAI_MS)}}],
    } as object,
  );
  if (count === 0) return false;

  try {
    const {url} = await new CheckoutLinkService(tokenRepo).creerLien(id, 'abonnement');
    await diwaneEmail.envoyerLimiteAnnonces(user.email, user.prenom, url, limite, lienDesinscription(id));
    return true;
  } catch (e) {
    // Rien n'est parti : on pourra réessayer à la prochaine tentative.
    await userRepo.updateAll({dernier_email_quota: new Date(0)}, {id});
    throw e;
  }
}

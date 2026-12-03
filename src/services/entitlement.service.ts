/**
 * Droits d'un compte (abonnement, quotas, boosts).
 *
 * L'abonnement est stocké dans le document utilisateur (`user.abonnement`,
 * `user.limites`) : c'est ce que lisent déjà les quotas (diwane-biens) et le
 * job d'expiration. Activation UNIQUEMENT depuis le webhook de paiement.
 */
import {getLimitesParPlan, Transaction, User} from '../models';
import {BienRepository, UserRepository} from '../repositories';

export interface Entitlements {
  plan: string;
  actif: boolean;
  date_debut: Date | null;
  date_fin: Date | null;
  source: 'personnel' | 'agence';
  limites: ReturnType<typeof getLimitesParPlan>;
}

export class EntitlementService {
  constructor(
    private userRepo: UserRepository,
    private bienRepo: BienRepository,
  ) {}

  static lire(user: User): Entitlements {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const ab = (user.abonnement ?? {}) as any;
    const dateFin = ab.date_fin ? new Date(ab.date_fin) : null;
    const actif = ab.actif === true && !!dateFin && dateFin > new Date();
    const plan = actif ? ab.plan ?? 'gratuit' : 'gratuit';
    return {
      plan,
      actif,
      date_debut: ab.date_debut ? new Date(ab.date_debut) : null,
      date_fin: dateFin,
      source: ab.paiement_methode === 'agence' ? 'agence' : 'personnel',
      limites: getLimitesParPlan(plan),
    };
  }

  /** Active ou prolonge l'abonnement payé par cette transaction. */
  async activerAbonnement(tx: Transaction): Promise<void> {
    const plan = tx.abonnement_plan as 'premium' | 'pro';
    const duree = tx.duree_jours ?? 30;
    const user = await this.userRepo.findById(tx.user_id);
    const actuel = EntitlementService.lire(user);

    // Renouvellement du même plan encore actif : on prolonge à partir de la
    // date de fin actuelle (le client ne perd pas les jours restants).
    // Changement de plan : le nouveau plan démarre maintenant.
    const maintenant = new Date();
    const depart =
      actuel.actif && actuel.plan === plan && actuel.date_fin && actuel.date_fin > maintenant
        ? actuel.date_fin
        : maintenant;
    const dateFin = new Date(depart.getTime() + duree * 86400000);
    const limites = getLimitesParPlan(plan);

    await this.userRepo.updateById(tx.user_id, {
      abonnement: {
        plan,
        actif: true,
        prix_fcfa: tx.montant_fcfa,
        date_debut: actuel.actif && actuel.plan === plan ? actuel.date_debut ?? maintenant : maintenant,
        date_fin: dateFin,
        paiement_methode: tx.methode,
        transaction_id: tx.id,
      },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      badges: {...((user.badges as any) ?? {}), premium: true},
      limites,
      updatedAt: maintenant,
    } as Partial<User>);

    // Plan Pro : les comptes de l'agence héritent des droits du propriétaire.
    if (plan === 'pro') {
      const membres = await this.userRepo.find({where: {agence_id: tx.user_id} as object});
      await Promise.all(
        membres.map(m =>
          this.userRepo.updateById(m.id!, {
            abonnement: {
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              ...((m.abonnement as any) ?? {}),
              plan: 'pro',
              actif: true,
              date_fin: dateFin,
              paiement_methode: 'agence',
            },
            limites,
            updatedAt: maintenant,
          } as Partial<User>),
        ),
      );
    }
  }

  /** Active ou prolonge le boost d'une annonce payé par cette transaction. */
  async activerBoost(tx: Transaction): Promise<void> {
    if (!tx.bien_id) return;
    const duree = tx.boost_duree_jours ?? tx.duree_jours ?? 7;
    const bien = await this.bienRepo.findById(tx.bien_id);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const boost = ((bien as any).boost ?? {}) as any;
    const maintenant = new Date();
    const finActuelle = boost.actif && boost.date_fin ? new Date(boost.date_fin) : null;
    const depart = finActuelle && finActuelle > maintenant ? finActuelle : maintenant;

    await this.bienRepo.updateById(tx.bien_id, {
      boost: {
        actif: true,
        date_debut: finActuelle && finActuelle > maintenant ? boost.date_debut : maintenant,
        date_fin: new Date(depart.getTime() + duree * 86400000),
        duree_jours: duree,
        prix_fcfa: tx.montant_fcfa,
        type: 'standard',
        transaction_id: tx.id,
      },
      en_vedette: true,
      updatedAt: maintenant,
    } as object);
  }
}

/**
 * Tarifs des abonnements et boosts — source de vérité unique côté serveur.
 *
 * Tous les montants viennent de variables d'environnement pour pouvoir les
 * changer sans toucher au code (tarifs de test, puis tarifs réels). Le montant
 * est toujours recalculé côté serveur : jamais lu depuis la requête du client.
 */

export type PlanPayant = 'premium' | 'pro';
export type Periode = 'mensuel' | 'annuel';
export type DureeBoost = 3 | 7 | 14 | 30;

export const DUREE_JOURS: Record<Periode, number> = {mensuel: 30, annuel: 365};
export const DUREES_BOOST: DureeBoost[] = [3, 7, 14, 30];

function envMontant(name: string, defaut?: number): number | undefined {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return defaut;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) {
    throw new Error(`${name} doit être un entier positif (FCFA), reçu: "${raw}"`);
  }
  return n;
}

/** Prix d'un abonnement, ou undefined si la période n'est pas proposée. */
export function prixAbonnement(plan: PlanPayant, periode: Periode = 'mensuel'): number | undefined {
  const P = plan.toUpperCase();
  return periode === 'mensuel'
    ? envMontant(`PRIX_${P}_FCFA`, plan === 'premium' ? 10000 : 35000)
    // L'annuel n'est proposé que si son prix est explicitement configuré.
    : envMontant(`PRIX_${P}_ANNUEL_FCFA`);
}

export function prixBoost(duree: DureeBoost): number | undefined {
  const defauts: Record<DureeBoost, number> = {3: 5000, 7: 10000, 14: 18000, 30: 35000};
  return envMontant(`PRIX_BOOST_${duree}J_FCFA`, defauts[duree]);
}

export interface OffreAbonnement {
  plan: PlanPayant;
  periode: Periode;
  montant_fcfa: number;
  duree_jours: number;
}

/** Toutes les offres d'abonnement actuellement proposées. */
export function offresAbonnement(): OffreAbonnement[] {
  const offres: OffreAbonnement[] = [];
  for (const plan of ['premium', 'pro'] as PlanPayant[]) {
    for (const periode of ['mensuel', 'annuel'] as Periode[]) {
      const montant = prixAbonnement(plan, periode);
      if (montant) offres.push({plan, periode, montant_fcfa: montant, duree_jours: DUREE_JOURS[periode]});
    }
  }
  return offres;
}

export function offresBoost(): Array<{duree_jours: DureeBoost; montant_fcfa: number}> {
  return DUREES_BOOST.flatMap(d => {
    const m = prixBoost(d);
    return m ? [{duree_jours: d, montant_fcfa: m}] : [];
  });
}

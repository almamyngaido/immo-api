/**
 * Email automatique quand un courtier gratuit atteint sa limite d'annonces.
 * MongoDB local (base immo-test), aucun email réel.
 */
import {Client, expect} from '@loopback/testlab';
import {ImmoApiApplication} from '../..';
import {getLimitesParPlan} from '../../models/user.model';
import {BienRepository, CheckoutTokenRepository, UserRepository} from '../../repositories';
import {diwaneEmail} from '../../services/diwane-email.service';
import {setupApplication} from './test-helper';

const PASSWORD = 'MotDePasse123';
const JOUR = 24 * 3600 * 1000;

describe('Email « limite d\'annonces atteinte »', function () {
  this.timeout(30000);

  let app: ImmoApiApplication;
  let client: Client;
  let userRepo: UserRepository;
  let bienRepo: BienRepository;
  let tokenRepo: CheckoutTokenRepository;
  let envois: Array<{email: string; lien: string; limite: number}>;
  let panne: boolean;
  const original = diwaneEmail.envoyerLimiteAnnonces;

  before(async () => {
    ({app, client} = await setupApplication());
    userRepo = await app.get('repositories.UserRepository');
    bienRepo = await app.get('repositories.BienRepository');
    tokenRepo = await app.get('repositories.CheckoutTokenRepository');
    diwaneEmail.envoyerLimiteAnnonces = async (email, _prenom, lien, limite) => {
      if (panne) throw new Error('Brevo indisponible');
      envois.push({email, lien, limite});
    };
  });

  const vider = () => Promise.all([userRepo.deleteAll(), bienRepo.deleteAll(), tokenRepo.deleteAll()]);

  beforeEach(async () => {
    await vider();
    envois = [];
    panne = false;
  });

  after(async () => {
    diwaneEmail.envoyerLimiteAnnonces = original;
    await vider();
    await app.stop();
  });

  /** Courtier ayant déjà `nb` annonces actives ; renvoie son id et sa session. */
  async function courtier(extra: object = {}, nb = getLimitesParPlan('gratuit').max_annonces!) {
    const user = await userRepo.create({
      prenom: 'Awa', nom: 'Diop', email: 'awa@example.com', telephone: '+221771234567',
      mot_de_passe: PASSWORD, role: 'courtier', actif: true, email_verifie: true,
      abonnement: {plan: 'gratuit', actif: false, prix_fcfa: 0},
      consentement_communications: {accepte: true, date: new Date()},
      ...extra,
    } as object);
    for (let i = 0; i < nb; i++) {
      await bienRepo.create({
        titre: `Annonce ${i}`, courtier_id: user.id, type_bien: 'villa', type_transaction: 'vente',
        localisation: {ville: 'Dakar', quartier: 'Mermoz'}, finances: {}, statut: 'publie',
      } as object);
    }
    const res = await client.post('/api/users/login').send({email: user.email, mot_de_passe: PASSWORD}).expect(200);
    return {id: user.id!, jeton: String(res.body.accessToken).replace('Bearer ', '')};
  }

  function publier(jeton: string, extra: object = {}) {
    return client.post('/api/biens').set('Authorization', `Bearer ${jeton}`).send({
      titre: 'Villa', type_bien: 'villa', type_transaction: 'vente', ville: 'Dakar', quartier: 'Mermoz', prix: 1000, ...extra,
    });
  }

  const attendre = () => new Promise(resolve => setTimeout(resolve, 200));

  it('envoie un lien de paiement utilisable, sans changer la réponse de l\'app', async () => {
    const {jeton} = await courtier();
    const res = await publier(jeton).expect(403);
    expect(JSON.stringify(res.body)).to.not.match(/abonnement|formule|premium/i);
    await attendre();
    expect(envois).to.have.length(1);
    expect(envois[0]).to.containEql({email: 'awa@example.com', limite: 5});
    const t = new URL(envois[0].lien).searchParams.get('t')!;
    await client.get('/checkout/verify').query({t}).expect(200);
  });

  it('un seul email, même avec des tentatives simultanées ou répétées', async () => {
    const {jeton} = await courtier();
    await Promise.all([1, 2, 3, 4].map(() => publier(jeton).expect(403)));
    await publier(jeton).expect(403);
    await attendre();
    expect(envois).to.have.length(1);
  });

  it('renvoie un email après 7 jours, pas avant', async () => {
    const {id, jeton} = await courtier({dernier_email_quota: new Date(Date.now() - 6 * JOUR)});
    await publier(jeton).expect(403);
    await attendre();
    expect(envois).to.have.length(0);
    await userRepo.updateById(id, {dernier_email_quota: new Date(Date.now() - 8 * JOUR)});
    await publier(jeton).expect(403);
    await attendre();
    expect(envois).to.have.length(1);
  });

  for (const [cas, extra] of [
    ['a refusé les communications', {consentement_communications: {accepte: false, date: new Date()}}],
    ['n\'a jamais donné son accord (ancien compte)', {consentement_communications: undefined}],
  ] as const) {
    it(`n'envoie rien à un courtier qui ${cas}`, async () => {
      const {jeton} = await courtier(extra);
      await publier(jeton).expect(403);
      await attendre();
      expect(envois).to.have.length(0);
    });
  }

  it('n\'envoie rien sous la limite, ni pour un brouillon', async () => {
    const {jeton} = await courtier({}, 4);
    await publier(jeton).expect(200);
    await publier(jeton, {statut: 'brouillon'}).expect(200);
    await attendre();
    expect(envois).to.have.length(0);
  });

  it('si l\'envoi échoue, la tentative suivante réessaie', async () => {
    const {jeton} = await courtier();
    panne = true;
    await publier(jeton).expect(403);
    await attendre();
    panne = false;
    await publier(jeton).expect(403);
    await attendre();
    expect(envois).to.have.length(1);
  });
});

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
  let envois: Array<{email: string; lien: string; limite: number; desinscription: string}>;
  let panne: boolean;
  const original = diwaneEmail.envoyerLimiteAnnonces;

  before(async () => {
    ({app, client} = await setupApplication());
    userRepo = await app.get('repositories.UserRepository');
    bienRepo = await app.get('repositories.BienRepository');
    tokenRepo = await app.get('repositories.CheckoutTokenRepository');
    diwaneEmail.envoyerLimiteAnnonces = async (email, _prenom, lien, limite, desinscription) => {
      if (panne) throw new Error('Brevo indisponible');
      envois.push({email, lien, limite, desinscription});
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

  it('le lien de désinscription arrête les emails, sans agir à la simple ouverture', async () => {
    const {id, jeton} = await courtier();
    await publier(jeton).expect(403);
    await attendre();
    const url = new URL(envois[0].desinscription);
    const chemin = url.pathname + url.search;
    const accord = async () => (await userRepo.findById(id)).consentement_communications?.accepte;

    const page = await client.get(chemin).expect(200).expect('Content-Type', /html/);
    expect(await accord()).to.be.true();

    // Bouton de la page (même adresse), envoyé comme le fait un navigateur.
    const action = /action="([^"]+)"/.exec(page.text)![1];
    expect(action).to.equal(chemin);
    await client.post(action).type('form').send('').expect(200);
    expect(await accord()).to.be.false();

    // Bouton « Se désabonner » de Gmail : format RFC 8058, et répétable.
    await client.post(chemin).type('form').send('List-Unsubscribe=One-Click').expect(200);

    await userRepo.updateById(id, {dernier_email_quota: new Date(0)});
    await publier(jeton).expect(403);
    await attendre();
    expect(envois).to.have.length(1);
  });

  it('un ancien compte peut donner son accord depuis le profil, puis reçoit l\'email', async () => {
    const {id, jeton} = await courtier({consentement_communications: undefined});
    const choisir = (corps: object) =>
      client.patch('/api/users/me/consentement-emails').set('Authorization', `Bearer ${jeton}`).send(corps);

    await client.patch('/api/users/me/consentement-emails').send({accepte: true}).expect(401);
    await choisir({accepte: 'oui'}).expect(422);
    await choisir({}).expect(422);
    await choisir({accepte: true}).expect(204);
    const accord = (await userRepo.findById(id)).consentement_communications!;
    expect(accord.accepte).to.be.true();
    expect(accord.date).to.be.ok();
    await publier(jeton).expect(403);
    await attendre();
    expect(envois).to.have.length(1);

    await choisir({accepte: false}).expect(204);
    expect((await userRepo.findById(id)).consentement_communications!.accepte).to.be.false();
  });

  it('un lien falsifié ou d\'un autre type ne désinscrit personne', async () => {
    const {id, jeton} = await courtier();
    await publier(jeton).expect(403);
    await attendre();
    const paiement = new URL(envois[0].lien).searchParams.get('t')!;
    const desinscription = new URL(envois[0].desinscription).searchParams.get('t')!;
    for (const t of [paiement, desinscription + 'x', '']) {
      await client.get('/desinscription').query({t}).expect(400);
      await client.post('/desinscription').query({t}).expect(400);
    }
    expect((await userRepo.findById(id)).consentement_communications?.accepte).to.be.true();
    // Et un lien de désinscription n'ouvre pas la page de paiement.
    await client.get('/checkout/verify').query({t: desinscription}).expect(401);
  });

  it('emails d\'information : lien et en-têtes ; lien de paiement demandé : aucun', async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const service = diwaneEmail as any;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const mails: any[] = [];
    const apiAvant = service.api;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    service.api = {sendTransacEmail: async (m: any) => mails.push(m)};
    try {
      const u = 'https://api.test/desinscription?t=abc';
      await original.call(diwaneEmail, 'a@example.com', 'Awa', 'https://p.test', 5, u);
      await diwaneEmail.envoyerLienPaiement('a@example.com', 'Awa', 'https://p.test', 'bienvenue', 'abonnement', u);
      await diwaneEmail.envoyerLienPaiement('a@example.com', 'Awa', 'https://p.test', 'renvoi');
      for (const m of mails.slice(0, 2)) {
        expect(m.htmlContent).to.containEql(`href="${u}"`);
        expect(m.textContent).to.containEql(u);
        expect(m.headers['List-Unsubscribe']).to.equal(`<${u}>`);
      }
      expect(mails[2].headers).to.be.undefined();
      expect(mails[2].htmlContent + mails[2].textContent).to.not.match(/désinscrire/);
    } finally {
      service.api = apiAvant;
    }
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

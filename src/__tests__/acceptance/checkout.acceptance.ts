/**
 * Étape 2 — paiement web : liens signés à usage unique, session Wave,
 * webhook signé et idempotent, activation uniquement par webhook.
 * Wave est simulé (aucun appel réseau) ; MongoDB local (base immo-test).
 */
import {Client, expect} from '@loopback/testlab';
import * as crypto from 'crypto';
import * as jwt from 'jsonwebtoken';
import {ImmoApiApplication} from '../..';
import {
  BienRepository,
  CheckoutTokenRepository,
  TransactionRepository,
  UserRepository,
} from '../../repositories';
import {CheckoutLinkService} from '../../services/checkout-link.service';
import {WaveService} from '../../services/wave.service';
import {setupApplication} from './test-helper';

const WEBHOOK_SECRET = 'test-webhook-secret';
const CHECKOUT_SECRET = process.env.CHECKOUT_SECRET || 'dev-checkout-secret-change-me-32-chars!!';
const PASSWORD = 'MotDePasse123';

/** Wave simulé : vraie vérification de signature, fausse création de session. */
class FakeWave extends WaveService {
  echouer = false;
  sessions: Array<{montant_fcfa: number; success_url: string; error_url: string}> = [];
  async creerCheckoutSession(p: {montant_fcfa: number; reference: string; success_url: string; error_url: string}) {
    if (this.echouer) throw new Error('Wave indisponible');
    this.sessions.push(p);
    const id = `cos-${crypto.randomBytes(6).toString('hex')}`;
    return {checkout_url: `https://pay.wave.com/c/${id}`, wave_session_id: id};
  }
}

function signer(body: string, ts = Math.floor(Date.now() / 1000)): string {
  const v1 = crypto.createHmac('sha256', WEBHOOK_SECRET).update(`${ts}${body}`).digest('hex');
  return `t=${ts},v1=${v1}`;
}

describe('Paiement web — étape 2', function () {
  this.timeout(30000);

  let app: ImmoApiApplication;
  let client: Client;
  let wave: FakeWave;
  let userRepo: UserRepository;
  let bienRepo: BienRepository;
  let txRepo: TransactionRepository;
  let tokenRepo: CheckoutTokenRepository;
  let liens: CheckoutLinkService;
  const envAvant = {...process.env};

  before(async () => {
    process.env.WAVE_WEBHOOK_SECRET = WEBHOOK_SECRET;
    process.env.PRIX_PREMIUM_FCFA = '20';
    process.env.PRIX_PRO_FCFA = '30';
    process.env.PAYMENT_PAGE_URL = 'https://paiement.test';
    ({app, client} = await setupApplication());
    wave = new FakeWave();
    app.bind('services.WaveService').to(wave);
    userRepo = await app.get('repositories.UserRepository');
    bienRepo = await app.get('repositories.BienRepository');
    txRepo = await app.get('repositories.TransactionRepository');
    tokenRepo = await app.get('repositories.CheckoutTokenRepository');
    liens = new CheckoutLinkService(tokenRepo);
  });

  beforeEach(async () => {
    await Promise.all([userRepo.deleteAll(), bienRepo.deleteAll(), txRepo.deleteAll(), tokenRepo.deleteAll()]);
    wave.echouer = false;
    wave.sessions = [];
  });

  after(async () => {
    process.env = envAvant;
    await app.stop();
  });

  async function givenCourtier() {
    return userRepo.create({
      prenom: 'Awa', nom: 'Diop', email: 'awa@example.com', telephone: '+221771234567',
      mot_de_passe: PASSWORD, role: 'courtier', actif: true, email_verifie: true,
      abonnement: {plan: 'gratuit', actif: false, prix_fcfa: 0},
    } as object);
  }

  async function lien(userId: string, type: 'abonnement' | 'boost' = 'abonnement') {
    return (await liens.creerLien(userId, type)).token;
  }

  function payer(t: string, extra: object = {plan: 'premium'}) {
    return client.post('/checkout/session').send({t, ...extra});
  }

  function evenement(sessionId: string, montant: string, type = 'checkout.session.completed', status = 'succeeded') {
    return JSON.stringify({
      id: `evt-${crypto.randomBytes(4).toString('hex')}`,
      type,
      data: {id: sessionId, amount: montant, currency: 'XOF', payment_status: status},
    });
  }

  function webhook(body: string, signature = signer(body)) {
    return client.post('/api/webhooks/wave')
      .set('Content-Type', 'application/json')
      .set('Wave-Signature', signature)
      .send(body);
  }

  // ── Anciennes routes supprimées ─────────────────────────────────────────
  for (const [m, url] of [
    ['post', '/api/payments/abonnement/initier'],
    ['post', '/api/payments/boost/initier'],
    ['get', '/api/payments/ios-success?transactionId=x&status=success'],
    ['post', '/api/payments/ios-confirm/x'],
    ['post', '/api/payments/test/confirmer/dev_abo_pro_1'],
    ['post', '/api/webhooks/payment'],
  ] as const) {
    it(`${m.toUpperCase()} ${url.split('?')[0]} n'existe plus`, async () => {
      await client[m](url).send({}).expect(404);
    });
  }

  // ── Liens ───────────────────────────────────────────────────────────────
  it('GET /checkout/verify : renvoie les offres aux tarifs configurés', async () => {
    const u = await givenCourtier();
    const res = await client.get(`/checkout/verify?t=${await lien(u.id!)}`).expect(200);
    expect(res.body.courtier).to.eql({prenom: 'Awa', nom: 'Diop'});
    expect(res.body.offres).to.containDeep([
      {plan: 'premium', periode: 'mensuel', montant_fcfa: 20},
      {plan: 'pro', periode: 'mensuel', montant_fcfa: 30},
    ]);
    expect(res.body).to.not.have.property('email');
  });

  it('rejette un lien falsifié, expiré ou déjà utilisé', async () => {
    const u = await givenCourtier();
    await client.get('/checkout/verify?t=nimportequoi').expect(401);

    const faux = jwt.sign({sub: u.id, purpose: 'checkout', type: 'abonnement', jti: 'x'}, 'autre-secret');
    await client.get(`/checkout/verify?t=${faux}`).expect(401);

    await tokenRepo.create({jti: 'expire1', user_id: u.id!, type: 'abonnement', expires_at: new Date()});
    const expire = jwt.sign(
      {sub: u.id, purpose: 'checkout', type: 'abonnement', jti: 'expire1', exp: Math.floor(Date.now() / 1000) - 10},
      CHECKOUT_SECRET,
    );
    const r = await client.get(`/checkout/verify?t=${expire}`).expect(410);
    expect(r.body.error.code).to.equal('LIEN_EXPIRE');

    const t = await lien(u.id!);
    await payer(t).expect(200);
    const r2 = await payer(t).expect(410);
    expect(r2.body.error.code).to.equal('LIEN_UTILISE');
    expect(await txRepo.count()).to.eql({count: 1});
  });

  // ── Session ─────────────────────────────────────────────────────────────
  it('POST /checkout/session : montant calculé côté serveur, rien n\'est activé', async () => {
    const u = await givenCourtier();
    const res = await payer(await lien(u.id!), {plan: 'pro'}).expect(200);
    expect(res.body.redirect_url).to.startWith('https://pay.wave.com/');
    expect(res.body.ref).to.match(/^[a-f0-9]{32}$/);
    expect(wave.sessions[0].montant_fcfa).to.equal(30);
    expect(wave.sessions[0].success_url).to.equal(`https://paiement.test/abonnement/succes?ref=${res.body.ref}`);

    const tx = await txRepo.findOne({where: {public_ref: res.body.ref} as object});
    expect(tx!.statut).to.equal('en_attente');
    expect((await userRepo.findById(u.id!)).abonnement).to.containEql({plan: 'gratuit', actif: false});
    const s = await client.get(`/checkout/statut?ref=${res.body.ref}`).expect(200);
    expect(s.body.statut).to.equal('en_attente');
  });

  it('n\'impose pas le numéro Wave du payeur', async () => {
    const u = await givenCourtier();
    const {body: s} = await payer(await lien(u.id!)).expect(200);
    expect(JSON.stringify(wave.sessions)).to.not.containEql('771234567');
    const tx = await txRepo.findOne({where: {public_ref: s.ref} as object});
    expect(tx!.numero_paiement).to.not.be.ok();

    // Corps réellement envoyé à Wave.
    const reel = new WaveService();
    let envoye: object = {};
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (reel as any)._post = async (_: string, corps: object) => {
      envoye = corps;
      return {id: 'cos-1', wave_launch_url: 'https://pay.wave.com/c/cos-1'};
    };
    await reel.creerCheckoutSession({montant_fcfa: 20, reference: 'R', success_url: 'https://a.sn', error_url: 'https://b.sn'});
    expect(Object.keys(envoye).sort()).to.eql(['amount', 'client_reference', 'currency', 'error_url', 'success_url']);
  });

  it('refuse un champ inattendu (ex. montant fourni par le client)', async () => {
    const u = await givenCourtier();
    await payer(await lien(u.id!), {plan: 'premium', montant_fcfa: 1}).expect(422);
  });

  it('si Wave est indisponible : 503 et le lien reste utilisable', async () => {
    const u = await givenCourtier();
    const t = await lien(u.id!);
    wave.echouer = true;
    await payer(t).expect(503);
    wave.echouer = false;
    await payer(t).expect(200);
  });

  // ── Webhook ─────────────────────────────────────────────────────────────
  describe('webhook Wave', () => {
    it('rejette une signature absente, invalide ou trop ancienne', async () => {
      const body = evenement('cos-x', '20');
      await client.post('/api/webhooks/wave').set('Content-Type', 'application/json').send(body).expect(401);
      await webhook(body, 't=123,v1=deadbeef').expect(401);
      await webhook(body, signer(body, Math.floor(Date.now() / 1000) - 3600)).expect(401);
    });

    it('active l\'abonnement une seule fois, même si le webhook est rejoué', async () => {
      const u = await givenCourtier();
      const {body: s} = await payer(await lien(u.id!)).expect(200);
      const tx = await txRepo.findOne({where: {public_ref: s.ref} as object});
      const evt = evenement(tx!.wave_checkout_id!, '20');

      await webhook(evt).expect(200);
      const apres1 = await userRepo.findById(u.id!);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const fin1 = new Date((apres1.abonnement as any).date_fin).getTime();
      expect(apres1.abonnement).to.containEql({plan: 'premium', actif: true});
      expect(fin1).to.be.approximately(Date.now() + 30 * 86400000, 60000);

      await webhook(evt).expect(200); // rejoué
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect(new Date(((await userRepo.findById(u.id!)).abonnement as any).date_fin).getTime()).to.equal(fin1);

      const st = await client.get(`/checkout/statut?ref=${s.ref}`).expect(200);
      expect(st.body).to.containDeep({statut: 'succes', abonnement: {plan: 'premium', actif: true}});
    });

    it('n\'active rien si le montant payé ne correspond pas', async () => {
      const u = await givenCourtier();
      const {body: s} = await payer(await lien(u.id!)).expect(200);
      const tx = await txRepo.findOne({where: {public_ref: s.ref} as object});
      await webhook(evenement(tx!.wave_checkout_id!, '1')).expect(200);
      expect((await txRepo.findById(tx!.id)).statut).to.equal('echec');
      expect((await userRepo.findById(u.id!)).abonnement).to.containEql({plan: 'gratuit', actif: false});
    });

    it('un échec de paiement ne peut pas écraser un paiement réussi', async () => {
      const u = await givenCourtier();
      const {body: s} = await payer(await lien(u.id!)).expect(200);
      const tx = await txRepo.findOne({where: {public_ref: s.ref} as object});
      await webhook(evenement(tx!.wave_checkout_id!, '20')).expect(200);
      await webhook(evenement(tx!.wave_checkout_id!, '20', 'checkout.session.payment_failed', 'failed')).expect(200);
      expect((await txRepo.findById(tx!.id)).statut).to.equal('succes');
    });

    it('active le plan si le client réussit après un premier paiement refusé', async () => {
      const u = await givenCourtier();
      const {body: s} = await payer(await lien(u.id!), {plan: 'pro'}).expect(200);
      const tx = await txRepo.findOne({where: {public_ref: s.ref} as object});
      await webhook(evenement(tx!.wave_checkout_id!, '30', 'checkout.session.payment_failed', 'failed')).expect(200);
      expect((await txRepo.findById(tx!.id)).statut).to.equal('echec');

      await webhook(evenement(tx!.wave_checkout_id!, '30')).expect(200);
      expect((await txRepo.findById(tx!.id)).statut).to.equal('succes');
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect(((await userRepo.findById(u.id!)) as any).abonnement.plan).to.equal('pro');
    });

    it('active un boost sur l\'annonce du courtier', async () => {
      const u = await givenCourtier();
      const bien = await bienRepo.create({
        courtier_id: u.id, type_transaction: 'location', type_bien: 'appartement', titre: 'F3 Mermoz',
        localisation: {ville: 'Dakar', quartier: 'Mermoz'}, finances: {loyer_mensuel_fcfa: 300000}, statut: 'publie',
      } as object);
      const t = await lien(u.id!, 'boost');
      const v = await client.get(`/checkout/verify?t=${t}`).expect(200);
      expect(v.body.annonces).to.have.length(1);

      const {body: s} = await payer(t, {bien_id: bien.id, duree_jours: 7}).expect(200);
      const tx = await txRepo.findOne({where: {public_ref: s.ref} as object});
      await webhook(evenement(tx!.wave_checkout_id!, String(tx!.montant_fcfa))).expect(200);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const b = (await bienRepo.findById(bien.id)) as any;
      expect(b.boost.actif).to.be.true();
      expect(b.en_vedette).to.be.true();
    });

    it('refuse de booster l\'annonce d\'un autre courtier', async () => {
      const u = await givenCourtier();
      const bien = await bienRepo.create({
        courtier_id: '000000000000000000000001', type_transaction: 'vente', type_bien: 'villa', titre: 'Villa',
        localisation: {ville: 'Dakar', quartier: 'Almadies'}, finances: {prix_fcfa: 1}, statut: 'publie',
      } as object);
      await payer(await lien(u.id!, 'boost'), {bien_id: bien.id, duree_jours: 7}).expect(422);
    });
  });

  // ── Droits et renvoi de lien ────────────────────────────────────────────
  it('GET /me/entitlements renvoie le plan du compte connecté', async () => {
    await givenCourtier();
    const {body: auth} = await client.post('/api/users/login')
      .send({email: 'awa@example.com', mot_de_passe: PASSWORD}).expect(200);
    const res = await client.get('/me/entitlements').set('Authorization', `Bearer ${auth.accessToken}`).expect(200);
    expect(res.body).to.containEql({plan: 'gratuit', actif: false});
    await client.get('/me/entitlements').expect(401);
  });

  it('inscription courtier : consentement enregistré, lien de bienvenue seulement si consenti', async () => {
    const base = {prenom: 'Moussa', nom: 'Sow', mot_de_passe: PASSWORD, role: 'courtier', ville: 'Dakar'};
    await client.post('/api/users')
      .send({...base, email: 'oui@example.com', telephone: '+221770000001', consentement_communications: true})
      .expect(200);
    await client.post('/api/users')
      .send({...base, email: 'non@example.com', telephone: '+221770000002'})
      .expect(200);
    await new Promise(r => setTimeout(r, 300)); // envoi asynchrone (best-effort)

    const oui = await userRepo.findOne({where: {email: 'oui@example.com'}});
    const non = await userRepo.findOne({where: {email: 'non@example.com'}});
    expect(oui!.consentement_communications!.accepte).to.be.true();
    expect(non!.consentement_communications!.accepte).to.be.false();
    expect(await tokenRepo.count({user_id: String(oui!.id)})).to.eql({count: 1});
    expect(await tokenRepo.count({user_id: String(non!.id)})).to.eql({count: 0});
  });

  it('POST /checkout/renvoyer-lien : même réponse que le compte existe ou non', async () => {
    await givenCourtier();
    await client.post('/checkout/renvoyer-lien').send({email: 'inconnu@example.com'}).expect(204);
    await client.post('/checkout/renvoyer-lien').send({email: 'awa@example.com'}).expect(204);
    expect(await tokenRepo.count()).to.eql({count: 1});
  });
});

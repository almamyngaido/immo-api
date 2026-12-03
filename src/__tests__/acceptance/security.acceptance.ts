/**
 * Étape 0 — sécurité minimale avant publication.
 * Nécessite un MongoDB local (base immo-test, vidée avant chaque test).
 */
import {Client, expect} from '@loopback/testlab';
import {ImmoApiApplication} from '../..';
import {
  InvitationAgenceRepository,
  RefreshTokenRepository,
  UserRepository,
} from '../../repositories';
import {setupApplication} from './test-helper';

const PASSWORD = 'MotDePasse123';

describe('Sécurité — étape 0', function () {
  this.timeout(30000);

  let app: ImmoApiApplication;
  let client: Client;
  let userRepo: UserRepository;
  let refreshRepo: RefreshTokenRepository;
  let invitationRepo: InvitationAgenceRepository;

  before('setupApplication', async () => {
    ({app, client} = await setupApplication());
    userRepo = await app.get('repositories.UserRepository');
    refreshRepo = await app.get('repositories.RefreshTokenRepository');
    invitationRepo = await app.get('repositories.InvitationAgenceRepository');
  });

  beforeEach(async () => {
    await userRepo.deleteAll();
    await refreshRepo.deleteAll();
    await invitationRepo.deleteAll();
  });

  after(async () => {
    await app.stop();
  });

  async function givenCourtier(extra: object = {}) {
    return userRepo.create({
      prenom: 'Awa',
      nom: 'Diop',
      email: 'awa@example.com',
      telephone: '+221771234567',
      mot_de_passe: PASSWORD,
      role: 'courtier',
      actif: true,
      email_verifie: true,
      fcm_token: 'secret-fcm-token',
      verification: {statut: 'en_attente', cni_recto_path: 'local:cni/x/cni_recto_1.jpg'},
      abonnement: {plan: 'gratuit', actif: false, prix_fcfa: 0},
      limites: {max_annonces: 5},
      stats: {note_moyenne: 4.5, nb_avis: 2},
      ...extra,
    } as object);
  }

  async function login(): Promise<{accessToken: string; refreshToken: string}> {
    const res = await client
      .post('/api/users/login')
      .send({email: 'awa@example.com', mot_de_passe: PASSWORD})
      .expect(200);
    return res.body;
  }

  // ── Anciens controllers désactivés ──────────────────────────────────────
  describe('anciens controllers France B2B', () => {
    for (const [method, url] of [
      ['get', '/utilisateurs'],
      ['get', '/roles'],
      ['get', '/bien-immos'],
      ['get', '/paniers'],
      ['get', '/media'],
      ['post', '/bien-immos/x/media/..%2F..%2Fpackage.json/delete'],
      ['post', '/login'],
      ['post', '/signup'],
      ['post', '/verify-email-otp'],
    ] as const) {
      it(`${method.toUpperCase()} ${url} n'existe plus (404)`, async () => {
        await client[method](url).send({}).expect(404);
      });
    }
  });

  it('ne sert plus le dossier uploads (CNI) en statique', async () => {
    await client.get('/uploads/cni/x/cni_recto_1.jpg').expect(404);
  });

  // ── Profil public courtier ──────────────────────────────────────────────
  it('GET /courtiers/{id} ne renvoie ni email, ni CNI, ni jeton FCM, ni abonnement', async () => {
    const u = await givenCourtier();
    const res = await client.get(`/courtiers/${u.id}`).expect(200);
    expect(res.body).to.containEql({prenom: 'Awa', nom: 'Diop'});
    for (const champ of ['email', 'verification', 'fcm_token', 'abonnement', 'limites', 'mot_de_passe']) {
      expect(res.body).to.not.have.property(champ);
    }
  });

  it('GET /courtiers ne renvoie pas de données privées', async () => {
    await givenCourtier();
    const res = await client.get('/courtiers').expect(200);
    expect(res.body).to.have.length(1);
    expect(res.body[0]).to.not.have.property('email');
    expect(res.body[0]).to.not.have.property('verification');
  });

  // ── PATCH /me en liste blanche ──────────────────────────────────────────
  describe('PATCH /me', () => {
    it('refuse les champs hors liste blanche (quotas, abonnement…)', async () => {
      const u = await givenCourtier();
      const {accessToken} = await login();
      for (const body of [
        {limites: {max_annonces: null}},
        {'abonnement.plan': 'pro'},
        {stats: {note_moyenne: 5}},
        {role: 'admin'},
        {bio: 'ok', email_verifie: true},
      ]) {
        const res = await client
          .patch('/me')
          .set('Authorization', `Bearer ${accessToken}`)
          .send(body);
        expect(res.status).to.be.oneOf([403, 422]);
      }
      const apres = await userRepo.findById(u.id!);
      expect((apres as any).limites.max_annonces).to.equal(5);
      expect((apres as any).abonnement.plan).to.equal('gratuit');
      expect(apres.role).to.equal('courtier');
    });

    it('accepte les champs autorisés', async () => {
      const u = await givenCourtier();
      const {accessToken} = await login();
      await client
        .patch('/me')
        .set('Authorization', `Bearer ${accessToken}`)
        .send({bio: 'Courtier à Dakar', ville: 'Dakar'})
        .expect(204);
      expect((await userRepo.findById(u.id!)).bio).to.equal('Courtier à Dakar');
    });
  });

  // ── Mot de passe oublié / réinitialisation ──────────────────────────────
  it('POST /forgot-password répond pareil que le compte existe ou non', async () => {
    await givenCourtier();
    await client.post('/forgot-password').send({identifier: 'inconnu@example.com'}).expect(204);
  });

  it('POST /reset-password change le mot de passe et ferme toutes les sessions', async () => {
    const u = await givenCourtier();
    const {refreshToken} = await login();
    await userRepo.updateById(u.id!, {
      reset_password_token: 'tok-reset-123',
      reset_password_expiry: new Date(Date.now() + 3600000),
    } as object);

    await client
      .post('/reset-password')
      .send({token: 'tok-reset-123', newPassword: 'NouveauMdp456'})
      .expect(204);

    // L'ancien refresh token ne marche plus
    await client.post('/api/users/refresh').send({refresh_token: refreshToken}).expect(401);
    // Le token de reset n'est pas réutilisable
    await client
      .post('/reset-password')
      .send({token: 'tok-reset-123', newPassword: 'EncoreUn789'})
      .expect(401);
    // Le nouveau mot de passe fonctionne
    await client
      .post('/api/users/login')
      .send({email: 'awa@example.com', mot_de_passe: 'NouveauMdp456'})
      .expect(200);
  });

  // ── Page d'invitation agence ────────────────────────────────────────────
  it("échappe le nom d'agence dans la page d'invitation (XSS)", async () => {
    await invitationRepo.create({
      agence_id: '000000000000000000000001',
      agence_nom: '<script>alert(1)</script>',
      proprietaire_nom: 'Bob <b>',
      email_invite: 'invite@example.com',
      token: 'tok-invitation-1',
      statut: 'en_attente',
      expires_at: new Date(Date.now() + 86400000),
    } as object);
    const res = await client.get('/agence/rejoindre?token=tok-invitation-1').expect(200);
    expect(res.text).to.not.containEql('<script>alert(1)</script>');
    expect(res.text).to.containEql('&lt;script&gt;alert(1)&lt;/script&gt;');
  });

  // ── Rate limiting (forcé hors production) ───────────────────────────────
  it('limite les demandes de mot de passe oublié (429 au-delà de 5)', async () => {
    process.env.RATE_LIMIT_FORCE = 'true';
    try {
      const statuts: number[] = [];
      for (let i = 0; i < 6; i++) {
        const r = await client.post('/forgot-password').send({identifier: `x${i}@example.com`});
        statuts.push(r.status);
      }
      expect(statuts.slice(0, 5).every(s => s === 204)).to.be.true();
      expect(statuts[5]).to.equal(429);
      // Un GET sur une route limitée ne consomme pas de quota
      await client.get('/reset-password').expect(200);
    } finally {
      delete process.env.RATE_LIMIT_FORCE;
    }
  });
});

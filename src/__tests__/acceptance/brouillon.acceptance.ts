/**
 * Bouton « Brouillon » : l'annonce est enregistrée sans être publiée.
 * MongoDB local (base immo-test).
 */
import {Client, expect} from '@loopback/testlab';
import {ImmoApiApplication} from '../..';
import {getLimitesParPlan} from '../../models/user.model';
import {BienRepository, UserRepository} from '../../repositories';
import {AlerteService} from '../../services/alerte.service';
import {setupApplication} from './test-helper';

const PASSWORD = 'MotDePasse123';
const ANNONCE = {
  titre: 'Villa — Mermoz',
  type_bien: 'villa',
  type_transaction: 'vente',
  ville: 'Dakar',
  quartier: 'Mermoz',
  prix: 85000000,
};

describe('Annonces en brouillon', function () {
  this.timeout(30000);

  let app: ImmoApiApplication;
  let client: Client;
  let userRepo: UserRepository;
  let bienRepo: BienRepository;
  let token: string;
  let userId: string;
  let alertes: number;

  before(async () => {
    ({app, client} = await setupApplication());
    app.bind('services.AlerteService').to({
      notifierAlertes: async () => {
        alertes++;
      },
    } as unknown as AlerteService);
    userRepo = await app.get('repositories.UserRepository');
    bienRepo = await app.get('repositories.BienRepository');
    await userRepo.deleteAll();
    const user = await userRepo.create({
      prenom: 'Awa', nom: 'Diop', email: 'awa@example.com', telephone: '+221771234567',
      mot_de_passe: PASSWORD, role: 'courtier', actif: true, email_verifie: true,
      abonnement: {plan: 'gratuit', actif: false, prix_fcfa: 0},
    } as object);
    userId = user.id!;
    const res = await client.post('/api/users/login').send({email: 'awa@example.com', mot_de_passe: PASSWORD});
    token = String(res.body.accessToken).replace('Bearer ', '');
  });

  beforeEach(async () => {
    await bienRepo.deleteAll();
    alertes = 0;
  });

  after(async () => {
    await Promise.all([userRepo.deleteAll(), bienRepo.deleteAll()]);
    await app.stop();
  });

  function creer(extra: object = {}) {
    return client.post('/api/biens').set('Authorization', `Bearer ${token}`).send({...ANNONCE, ...extra});
  }

  const attendre = () => new Promise(resolve => setTimeout(resolve, 300));

  it('n\'est ni publié, ni listé, ni notifié, mais visible de son auteur', async () => {
    const res = await creer({statut: 'brouillon'}).expect(200);
    expect(res.body.statut).to.equal('brouillon');

    const bien = await bienRepo.findById(res.body.id);
    expect(bien.date_publication).to.be.undefined();
    expect(bien.date_expiration).to.be.undefined();

    const publiques = await client.get('/api/biens').expect(200);
    expect(publiques.body).to.have.length(0);

    const miennes = await client.get('/api/biens/mes-annonces').set('Authorization', `Bearer ${token}`).expect(200);
    expect(miennes.body.map((b: {statut: string}) => b.statut)).to.eql(['brouillon']);

    await attendre();
    expect(alertes).to.equal(0);
  });

  it('sans statut ou avec « publie », l\'annonce est publiée comme avant', async () => {
    for (const extra of [{}, {statut: 'publie'}]) {
      const res = await creer(extra).expect(200);
      expect(res.body.statut).to.equal('publie');
      expect(res.body.date_publication).to.be.ok();
    }
    const publiques = await client.get('/api/biens').expect(200);
    expect(publiques.body).to.have.length(2);
    await attendre();
    expect(alertes).to.equal(2);
  });

  it('refuse un autre statut', async () => {
    await creer({statut: 'archive'}).expect(422);
  });

  it('un brouillon ne peut pas être publié via la disponibilité', async () => {
    const {body} = await creer({statut: 'brouillon'}).expect(200);
    await client.patch(`/api/biens/${body.id}/disponibilite`)
      .set('Authorization', `Bearer ${token}`)
      .send({disponibilite: 'disponible'})
      .expect(422);
    expect((await bienRepo.findById(body.id)).statut).to.equal('brouillon');
  });

  it('le quota bloque la publication mais pas le brouillon', async () => {
    const max = getLimitesParPlan('gratuit').max_annonces!;
    for (let i = 0; i < max; i++) {
      await bienRepo.create({
        titre: `Annonce ${i}`, courtier_id: userId, type_bien: 'villa', type_transaction: 'vente',
        localisation: {ville: 'Dakar', quartier: 'Mermoz'}, finances: {}, statut: 'publie',
      } as object);
    }
    await creer().expect(403);
    await creer({statut: 'brouillon'}).expect(200);
  });
});

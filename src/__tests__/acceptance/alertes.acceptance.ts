/** Plusieurs alertes par téléphone. MongoDB local (base immo-test), aucun push réel. */
import {Client, expect} from '@loopback/testlab';
import {ImmoApiApplication} from '../..';
import {Bien} from '../../models';
import {AlerteRechercheRepository, UserRepository} from '../../repositories';
import {AlerteService} from '../../services/alerte.service';
import {setupApplication} from './test-helper';

const PASSWORD = 'MotDePasse123';

describe('Alertes de recherche', function () {
  this.timeout(30000);

  let app: ImmoApiApplication;
  let client: Client;
  let userRepo: UserRepository;
  let alerteRepo: AlerteRechercheRepository;
  let jeton: string;

  before(async () => {
    ({app, client} = await setupApplication());
    userRepo = await app.get('repositories.UserRepository');
    alerteRepo = await app.get('repositories.AlerteRechercheRepository');
    await userRepo.deleteAll();
    await userRepo.create({
      prenom: 'Awa', nom: 'Diop', email: 'awa@example.com', telephone: '+221771234567',
      mot_de_passe: PASSWORD, role: 'acheteur', actif: true, email_verifie: true,
    } as object);
    const res = await client.post('/api/users/login').send({email: 'awa@example.com', mot_de_passe: PASSWORD}).expect(200);
    jeton = String(res.body.accessToken).replace('Bearer ', '');
  });

  beforeEach(() => alerteRepo.deleteAll());

  after(async () => {
    await Promise.all([userRepo.deleteAll(), alerteRepo.deleteAll()]);
    await app.stop();
  });

  const creer = (criteres: object) =>
    client.post('/api/alertes').set('Authorization', `Bearer ${jeton}`)
      .send({onesignal_subscription_id: 'tel-1', criteres}).expect(200);

  it('une deuxième alerte ne remplace pas la première', async () => {
    await creer({type_transaction: 'location', villes: ['Dakar']});
    await creer({type_transaction: 'vente', villes: ['Thiès']});
    const res = await client.get('/api/alertes').set('Authorization', `Bearer ${jeton}`).expect(200);
    expect(res.body).to.have.length(2);
  });

  it('recréer la même alerte la réactive sans doublon', async () => {
    const {body} = await creer({type_bien: ['villa', 'studio'], villes: ['Dakar']});
    await alerteRepo.updateById(body.id, {active: false});
    const {body: bis} = await creer({villes: ['Dakar'], type_bien: ['studio', 'villa']});
    expect(bis.id).to.equal(body.id);
    expect(await alerteRepo.count()).to.eql({count: 1});
    expect((await alerteRepo.findById(body.id)).active).to.be.true();
  });

  it('une annonce qui correspond à deux alertes ne notifie qu\'une fois le téléphone', async () => {
    await creer({villes: ['Dakar']});
    await creer({type_transaction: 'location'});
    const service = new AlerteService(alerteRepo);
    const envois: string[] = [];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (service as any)._envoyerNotification = async (a: {onesignal_subscription_id: string}) => {
      envois.push(a.onesignal_subscription_id);
      return true;
    };
    await service.notifierAlertes(new Bien({
      titre: 'Chambre', type_bien: 'chambre', type_transaction: 'location',
      localisation: {ville: 'Dakar', quartier: 'Médina'}, finances: {loyer_mensuel_fcfa: 225000},
    } as object), await alerteRepo.find());
    expect(envois).to.eql(['tel-1']);
  });
});

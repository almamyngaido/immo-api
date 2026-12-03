import {Client, expect} from '@loopback/testlab';
import {ImmoApiApplication} from '../..';
import {setupApplication} from './test-helper';

describe('GET /app-config', function () {
  this.timeout(30000);
  let app: ImmoApiApplication;
  let client: Client;

  before(async () => {
    process.env.MIN_APP_VERSION_ANDROID = '1.2.3';
    ({app, client} = await setupApplication());
  });
  after(async () => {
    delete process.env.MIN_APP_VERSION_ANDROID;
    await app.stop();
  });

  it('android : aucun prix ni appel à l\'achat', async () => {
    const res = await client.get('/app-config').set('X-Platform', 'android').expect(200);
    expect(res.body).to.eql({platform: 'android', showPricing: false, showUpgradeCTA: false, minAppVersion: '1.2.3'});
  });

  it('ios : aucun prix ni appel à l\'achat', async () => {
    const res = await client.get('/app-config').set('X-Platform', 'ios').expect(200);
    expect(res.body).to.containEql({showPricing: false, showUpgradeCTA: false});
  });

  it('web : prix et appel à l\'achat autorisés', async () => {
    const res = await client.get('/app-config').set('X-Platform', 'Web').expect(200);
    expect(res.body).to.containEql({platform: 'web', showPricing: true, showUpgradeCTA: true});
  });

  it('plateforme absente ou inconnue : valeurs sûres (false)', async () => {
    for (const req of [client.get('/app-config'), client.get('/app-config').set('X-Platform', 'desktop')]) {
      const res = await req.expect(200);
      expect(res.body).to.containEql({platform: 'unknown', showPricing: false, showUpgradeCTA: false});
    }
  });

  it('CORS autorise l\'en-tête X-Platform', async () => {
    const res = await client
      .options('/app-config')
      .set('Origin', 'http://localhost:5000')
      .set('Access-Control-Request-Method', 'GET')
      .set('Access-Control-Request-Headers', 'x-platform');
    expect(String(res.headers['access-control-allow-headers'])).to.match(/X-Platform/i);
  });
});

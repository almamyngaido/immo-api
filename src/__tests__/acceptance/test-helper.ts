import {ImmoApiApplication} from '../..';
import {
  createRestAppClient,
  givenHttpServerConfig,
  Client,
} from '@loopback/testlab';

/**
 * Base MongoDB dédiée aux tests : jamais la base de dev (immo-db) ni Atlas.
 * Surcharger avec TEST_MONGO_URL si MongoDB n'est pas sur 127.0.0.1:27017.
 */
export const TEST_MONGO_URL =
  process.env.TEST_MONGO_URL ?? 'mongodb://127.0.0.1:27017/immo-test';

// Aucun email réel pendant les tests : une clé vide (définie avant que dotenv
// ne charge .env, qui n'écrase pas une variable existante) fait passer les
// services d'email en mode simulé (simple log).
process.env.BREVO_API_KEY = '';

export async function setupApplication(): Promise<AppWithClient> {
  const restConfig = givenHttpServerConfig({
    // Customize the server configuration here.
    // Empty values (undefined, '') will be ignored by the helper.
    //
    // host: process.env.HOST,
    // port: +process.env.PORT,
  });

  const app = new ImmoApiApplication({
    rest: restConfig,
  });

  app.bind('datasources.config.immoApi').to({
    name: 'immo-dataSource',
    connector: 'mongodb',
    url: TEST_MONGO_URL,
    useNewUrlParser: true,
    useUnifiedTopology: true,
  });

  await app.boot();
  await app.start();

  const client = createRestAppClient(app);

  return {app, client};
}

export interface AppWithClient {
  app: ImmoApiApplication;
  client: Client;
}

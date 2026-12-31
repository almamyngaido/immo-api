import {ApplicationConfig, ImmoApiApplication} from './application';
import {demarrerJobsExpiration} from './jobs/expiration.job';

export * from './application';

export async function main(options: ApplicationConfig = {}) {
  const app = new ImmoApiApplication(options);
  await app.boot();
  await app.start();

  // Index MongoDB des collections de paiement (unicité public_ref / jti,
  // TTL des liens expirés). autoupdate ne fait que créer les index manquants
  // déclarés dans les modèles, sans toucher aux données.
  try {
    // Un modèle n'est rattaché à la datasource qu'à la création de son
    // repository : sans ces deux lignes, autoupdate échoue au démarrage.
    await app.get('repositories.TransactionRepository');
    await app.get('repositories.CheckoutTokenRepository');
    const ds = await app.get<{autoupdate: (models: string[]) => Promise<void>}>('datasources.immoApi');
    await ds.autoupdate(['Transaction', 'CheckoutToken']);
  } catch (e) {
    console.error('[Index] Création des index de paiement échouée:', e);
  }

  const url = app.restServer.url;
  console.log(`Server is running at ${url}`);
  console.log(`Try ${url}/ping`);

  // Démarrer le job d'expiration (abonnements + boosts)
  const userRepo = await app.get('repositories.UserRepository');
  const bienRepo = await app.get('repositories.BienRepository');
  demarrerJobsExpiration(userRepo, bienRepo);

  return app;
}

if (require.main === module) {
  // Run the application
  const config = {
    rest: {
      port: +(process.env.PORT ?? 3000),
      host: process.env.HOST || '0.0.0.0',
      // The `gracePeriodForClose` provides a graceful close for http/https
      // servers with keep-alive clients. The default value is `Infinity`
      // (don't force-close). If you want to immediately destroy all sockets
      // upon stop, set its value to `0`.
      // See https://www.npmjs.com/package/stoppable
      gracePeriodForClose: 5000, // 5 seconds
      openApiSpec: {
        // useful when used with OpenAPI-to-GraphQL to locate your application
        setServersFromRequest: true,
      },
    },
  };
  main(config).catch(err => {
    console.error('Cannot start the application.', err);
    process.exit(1);
  });
}

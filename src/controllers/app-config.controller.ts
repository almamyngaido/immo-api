/**
 * GET /app-config — configuration d'affichage par plateforme.
 *
 * Les abonnements se paient uniquement sur le web : l'app mobile ne doit
 * jamais afficher de prix, d'offre ni d'appel à l'achat (règles Google Play
 * Billing, et plus tard Apple). L'app envoie l'en-tête X-Platform
 * (android | ios | web) et pilote son affichage avec cette réponse.
 *
 * Valeurs sûres par défaut : toute plateforme absente ou inconnue est traitée
 * comme mobile (tout à false).
 */
import {get, param} from '@loopback/rest';

export type AppPlatform = 'android' | 'ios' | 'web';

export interface AppConfig {
  platform: AppPlatform | 'unknown';
  showPricing: boolean;
  showUpgradeCTA: boolean;
  minAppVersion: string;
}

const MIN_VERSION_ENV: Record<AppPlatform, string> = {
  android: 'MIN_APP_VERSION_ANDROID',
  ios:     'MIN_APP_VERSION_IOS',
  web:     'MIN_APP_VERSION_WEB',
};

export function buildAppConfig(rawPlatform?: string): AppConfig {
  const p = (rawPlatform ?? '').trim().toLowerCase();
  const platform: AppPlatform | 'unknown' =
    p === 'android' || p === 'ios' || p === 'web' ? p : 'unknown';
  const isWeb = platform === 'web';
  const minAppVersion =
    platform === 'unknown' ? '0.0.0' : process.env[MIN_VERSION_ENV[platform]] ?? '0.0.0';

  return {
    platform,
    showPricing:    isWeb,
    showUpgradeCTA: isWeb,
    minAppVersion,
  };
}

export class AppConfigController {
  @get('/app-config', {
    summary: 'Configuration d\'affichage selon la plateforme (en-tête X-Platform)',
    responses: {
      '200': {
        description: 'Configuration',
        content: {
          'application/json': {
            schema: {
              type: 'object',
              properties: {
                platform:       {type: 'string'},
                showPricing:    {type: 'boolean'},
                showUpgradeCTA: {type: 'boolean'},
                minAppVersion:  {type: 'string'},
              },
            },
          },
        },
      },
    },
  })
  appConfig(
    @param.header.string('x-platform') platform?: string,
  ): AppConfig {
    return buildAppConfig(platform);
  }
}

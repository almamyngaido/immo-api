/**
 * DIWANE — Désinscription des emails d'information (lien en bas des emails).
 *
 * Le GET n'écrit rien : les antivirus et messageries ouvrent les liens
 * automatiquement. Le retrait se fait par POST, depuis le bouton de la page ou
 * depuis le bouton « Se désabonner » de la messagerie (RFC 8058).
 */
import {inject} from '@loopback/core';
import {repository} from '@loopback/repository';
import {get, param, post, Response, RestBindings} from '@loopback/rest';
import {UserRepository} from '../repositories';
import {lireDesinscription} from '../services/desinscription.service';
import {escapeHtml} from '../utils/html.utils';

function page(titre: string, corps: string): string {
  return `<!DOCTYPE html>
<html lang="fr">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex">
  <title>${titre} — Diwane</title>
  <style>
    body{margin:0;background:#f4f6f9;font-family:Arial,sans-serif;color:#333;line-height:1.6}
    main{max-width:440px;margin:48px auto;background:#fff;border-radius:12px;padding:32px;text-align:center}
    h1{color:#1B2A4A;font-size:22px;margin:0 0 12px}
    button{background:#1B2A4A;color:#fff;border:0;border-radius:8px;padding:14px 28px;font-size:16px;font-weight:700;cursor:pointer;margin-top:12px}
  </style>
</head>
<body><main><h1>${titre}</h1>${corps}</main></body>
</html>`;
}

const LIEN_INVALIDE = page(
  'Lien invalide',
  '<p>Ce lien est incomplet ou incorrect. Ouvrez-le directement depuis l\'email reçu.</p>',
);

export class DesinscriptionController {
  constructor(
    @repository(UserRepository) private userRepo: UserRepository,
    @inject(RestBindings.Http.RESPONSE) private res: Response,
  ) {}

  @get('/desinscription', {
    summary: '[Emails] Page de désinscription',
    responses: {'200': {description: 'Page HTML'}},
  })
  afficher(@param.query.string('t') t?: string): Response {
    if (!t || !lireDesinscription(t)) return this.envoyer(400, LIEN_INVALIDE);
    return this.envoyer(200, page(
      'Ne plus recevoir nos emails ?',
      `<p>Vous ne recevrez plus les emails d'information de Diwane. Les emails indispensables à votre compte (mot de passe, vérification, lien de paiement demandé) continueront d'arriver.</p>
      <form method="post" action="/desinscription?t=${escapeHtml(encodeURIComponent(t))}"><button type="submit">Me désinscrire</button></form>`,
    ));
  }

  @post('/desinscription', {
    summary: '[Emails] Retire l\'accord aux emails d\'information',
    responses: {'200': {description: 'Page HTML'}},
  })
  async confirmer(@param.query.string('t') t?: string): Promise<Response> {
    const id = lireDesinscription(t);
    if (!id) return this.envoyer(400, LIEN_INVALIDE);
    // Sans effet si le compte n'existe plus ou est déjà désinscrit.
    await this.userRepo.updateAll(
      {consentement_communications: {accepte: false, date: new Date()}, updatedAt: new Date()},
      {id},
    );
    return this.envoyer(200, page(
      'Vous êtes désinscrit',
      '<p>C\'est noté : vous ne recevrez plus les emails d\'information de Diwane.</p>',
    ));
  }

  private envoyer(statut: number, html: string): Response {
    this.res.status(statut);
    this.res.setHeader('Content-Type', 'text/html; charset=utf-8');
    this.res.setHeader('Cache-Control', 'no-store');
    this.res.send(html);
    return this.res;
  }
}

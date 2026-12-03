/**
 * AUTH CONTROLLER — routes d'authentification hors préfixe /api encore utilisées
 * par l'app Diwane : mot de passe oublié / réinitialisation, changement de mot
 * de passe, lien de vérification email legacy.
 *
 * Connexion et inscription se font via DiwaneUsersController
 * (POST /api/users/login, POST /api/users). Les anciennes routes /login
 * (dont la connexion par OTP téléphone, brute-forçable : 6 chiffres sans limite
 * de tentatives), /signup, /verify-email-otp et /send-user-otp ont été retirées
 * (2026-12) : plus aucun écran de l'app ne les appelait.
 */
import {authenticate} from '@loopback/authentication';
import {inject} from '@loopback/core';
import {repository} from '@loopback/repository';
import {
  get,
  HttpErrors,
  param,
  post,
  requestBody,
  Response,
  RestBindings,
  SchemaObject,
} from '@loopback/rest';
import {SecurityBindings, securityId, UserProfile} from '@loopback/security';
import {RefreshTokenRepository, UserRepository} from '../repositories';
import {comparePassword} from '../services/hash.password';
import {EmailService} from '../services/mailer';
import {appLinkInterstitialHtml, webAppUrl} from '../utils/app-link.utils';

// ─── Schémas de requête ───────────────────────────────────────────────────────
const ForgotPasswordSchema: SchemaObject = {
  type: 'object',
  required: ['identifier'],
  properties: {identifier: {type: 'string', maxLength: 255}},
};

const ResetPasswordSchema: SchemaObject = {
  type: 'object',
  required: ['token', 'newPassword'],
  properties: {
    token: {type: 'string', maxLength: 200},
    newPassword: {type: 'string', minLength: 8, maxLength: 128},
  },
};

// ─── Controller ──────────────────────────────────────────────────────────────
export class AuthController {
  constructor(
    @repository(UserRepository)
    public userRepository: UserRepository,
    @repository(RefreshTokenRepository)
    public refreshTokenRepo: RefreshTokenRepository,
    @inject('services.EmailService')
    public emailService: EmailService,
  ) {}

  /** Révoque toutes les sessions (refresh tokens) d'un utilisateur. */
  private async _revoquerSessions(userId: string): Promise<void> {
    await this.refreshTokenRepo.updateAll(
      {revoque: true} as object,
      {user_id: userId, revoque: false} as object,
    );
  }

  // ─── Changement de mot de passe (authentifié) ────────────────────────────
  @authenticate('jwt')
  @post('/change-password', {
    responses: {'204': {description: 'Mot de passe changé'}},
  })
  async changePassword(
    @inject(SecurityBindings.USER) currentUser: UserProfile,
    @requestBody({
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['oldPassword', 'newPassword'],
            properties: {
              oldPassword: {type: 'string', maxLength: 128},
              newPassword: {type: 'string', minLength: 8, maxLength: 128},
            },
          },
        },
      },
    })
    body: {oldPassword: string; newPassword: string},
  ): Promise<void> {
    const userId = currentUser[securityId];
    const user = await this.userRepository.findById(userId);
    const ok = await comparePassword(body.oldPassword, user.mot_de_passe);
    if (!ok) throw new HttpErrors.Unauthorized('Ancien mot de passe incorrect.');
    await this.userRepository.updateById(userId, {mot_de_passe: body.newPassword});
    // Les autres appareils connectés doivent se reconnecter.
    await this._revoquerSessions(userId);
    await this.emailService.sendPasswordChangedEmail(user.email, user.prenom);
  }

  // ─── Mot de passe oublié ──────────────────────────────────────────────────
  // Réponse identique que le compte existe ou non : sinon la route permet de
  // savoir si un email/téléphone est inscrit (énumération de comptes).
  @post('/forgot-password', {
    responses: {'204': {description: 'Si le compte existe, un lien a été envoyé'}},
  })
  async forgotPassword(
    @requestBody({required: true, content: {'application/json': {schema: ForgotPasswordSchema}}})
    data: {identifier: string},
  ): Promise<void> {
    const identifier = data.identifier.trim();
    const user = await this.userRepository.findOne({
      where: {or: [{email: identifier.toLowerCase()}, {telephone: identifier.replace(/\s/g, '')}]},
    });
    if (!user || !user.actif) return;

    const resetToken = this.emailService.generateResetToken();
    await this.userRepository.updateById(user.id!, {
      reset_password_token: resetToken,
      reset_password_expiry: new Date(this.emailService.getTokenExpiration()),
    });
    await this.emailService
      .sendPasswordResetEmail(user.email, user.prenom, resetToken)
      .catch(e => console.error('[Auth] Envoi email reset échoué:', e));
  }

  // ─── Réinitialisation du mot de passe ────────────────────────────────────
  @post('/reset-password', {
    responses: {'204': {description: 'Mot de passe réinitialisé'}},
  })
  async resetPassword(
    @requestBody({required: true, content: {'application/json': {schema: ResetPasswordSchema}}})
    data: {token: string; newPassword: string},
  ): Promise<void> {
    const user = await this.userRepository.findOne({
      where: {
        reset_password_token: data.token,
        reset_password_expiry: {gt: new Date().toISOString()},
      } as object,
    });
    if (!user) throw new HttpErrors.Unauthorized('Token invalide ou expiré.');

    await this.userRepository.updateById(user.id!, {
      mot_de_passe: data.newPassword,
      reset_password_token: null,
      reset_password_expiry: null,
    } as object);
    // Un mot de passe réinitialisé = compte potentiellement compromis :
    // toutes les sessions existantes sont fermées.
    await this._revoquerSessions(user.id!);
    await this.emailService.sendPasswordChangedEmail(user.email, user.prenom);
  }

  // ─── Redirection vers l'app (ouverte depuis le lien email) ────────────────
  // La saisie du nouveau mot de passe se fait dans un écran Flutter natif
  // (ResetPasswordView) : ce lien ne fait que relayer le token vers l'app.
  @get('/reset-password', {
    responses: {'200': {description: 'Redirection vers l\'app ou page d\'erreur'}},
  })
  async resetPasswordPage(
    @param.query.string('token') token: string,
    @inject(RestBindings.Http.RESPONSE) res: Response,
  ): Promise<Response> {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    if (!token) {
      res.send(`<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8"><title>Lien invalide</title>
<style>body{font-family:Arial;display:flex;align-items:center;justify-content:center;min-height:100vh;background:#f4f6f9;margin:0}
.box{background:#fff;border-radius:12px;padding:40px;max-width:440px;width:90%;text-align:center;box-shadow:0 2px 12px rgba(0,0,0,.1)}
h2{color:#e53e3e}.badge{font-size:56px;margin-bottom:16px}</style></head>
<body><div class="box"><div class="badge">❌</div><h2>Lien invalide</h2>
<p>Ce lien de réinitialisation est invalide.</p></div></body></html>`);
      return res;
    }

    res.send(appLinkInterstitialHtml({
      appUrl: `diwane://reset-password?token=${encodeURIComponent(token)}`,
      webUrl: webAppUrl(`/diwane/reset-password?token=${encodeURIComponent(token)}`),
    }));
    return res;
  }

  // ─── Vérification email legacy (lien) ────────────────────────────────────
  @get('/verify-email', {
    responses: {'204': {description: 'Email vérifié (legacy)'}},
  })
  async verifyEmail(@param.query.string('token') token: string): Promise<void> {
    if (!token) throw new HttpErrors.Unauthorized('Token de vérification invalide.');
    const user = await this.userRepository.findOne({where: {token_email: token}});
    if (!user) throw new HttpErrors.Unauthorized('Token de vérification invalide.');
    await this.userRepository.updateById(user.id!, {email_verifie: true, token_email: null} as object);
    await this.emailService.sendWelcomeEmail(user.email, user.prenom);
  }
}

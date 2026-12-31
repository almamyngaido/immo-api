/**
 * PAIEMENT WEB — abonnements et boosts, payés uniquement hors de l'app.
 *
 * Parcours :
 *  1. Le courtier reçoit par email un lien signé à usage unique
 *     (PAYMENT_PAGE_URL/abonnement?t=… ou /boost?t=…).
 *  2. La page web appelle GET /checkout/verify puis POST /checkout/session,
 *     et redirige vers Wave.
 *  3. Wave notifie POST /api/webhooks/wave → SEUL endroit qui active les droits.
 *  4. La page de succès interroge GET /checkout/statut (elle n'active rien).
 *
 * Remplace l'ancien payment.controller (initiation in-app, routes iOS/dev et
 * webhook non signé qui permettaient d'activer un abonnement sans payer).
 */
import {authenticate} from '@loopback/authentication';
import {inject} from '@loopback/core';
import {repository} from '@loopback/repository';
import {
  get,
  HttpErrors,
  param,
  post,
  Request,
  requestBody,
  RestBindings,
} from '@loopback/rest';
import {SecurityBindings, securityId, UserProfile} from '@loopback/security';
import * as crypto from 'crypto';
import {Transaction, User} from '../models';
import {
  BienRepository,
  CheckoutTokenRepository,
  TransactionRepository,
  UserRepository,
} from '../repositories';
import {
  CheckoutClaims,
  CheckoutLinkService,
  LienInvalideError,
  paymentPageUrl,
  TypeCheckout,
} from '../services/checkout-link.service';
import {diwaneEmail} from '../services/diwane-email.service';
import {EntitlementService} from '../services/entitlement.service';
import {
  DUREE_JOURS,
  DureeBoost,
  DUREES_BOOST,
  offresAbonnement,
  offresBoost,
  Periode,
  PlanPayant,
  prixAbonnement,
  prixBoost,
} from '../services/pricing';
import {WaveService} from '../services/wave.service';

const STATUTS_EN_ATTENTE = ['initiee', 'en_attente'];

function erreurLien(e: unknown): never {
  if (e instanceof LienInvalideError) {
    const messages = {
      LIEN_INVALIDE: 'Ce lien de paiement est invalide.',
      LIEN_EXPIRE:   'Ce lien de paiement a expiré.',
      LIEN_UTILISE:  'Ce lien de paiement a déjà été utilisé.',
    };
    const err = e.code === 'LIEN_INVALIDE'
      ? new HttpErrors.Unauthorized(messages[e.code])
      : new HttpErrors.Gone(messages[e.code]);
    Object.assign(err, {code: e.code});
    throw err;
  }
  throw e;
}

function genReference(prefixe: string): string {
  return `${prefixe}-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

export class CheckoutController {
  private liens: CheckoutLinkService;
  private droits: EntitlementService;

  constructor(
    @repository(UserRepository) private userRepo: UserRepository,
    @repository(BienRepository) private bienRepo: BienRepository,
    @repository(TransactionRepository) private transactionRepo: TransactionRepository,
    @repository(CheckoutTokenRepository) tokenRepo: CheckoutTokenRepository,
    @inject('services.WaveService') private waveService: WaveService,
  ) {
    this.liens = new CheckoutLinkService(tokenRepo);
    this.droits = new EntitlementService(userRepo, bienRepo);
  }

  private async _courtierDuLien(claims: CheckoutClaims): Promise<User> {
    const user = await this.userRepo.findById(claims.sub).catch(() => null);
    if (!user || !user.actif || user.role !== 'courtier') {
      erreurLien(new LienInvalideError('LIEN_INVALIDE'));
    }
    return user;
  }

  // ── GET /checkout/verify?t=… ─────────────────────────────────────────────
  @get('/checkout/verify', {
    summary: '[Paiement web] Vérifie un lien de paiement (sans le consommer)',
    responses: {'200': {description: 'Lien valide : courtier, offres'}},
  })
  async verifier(@param.query.string('t') t: string): Promise<object> {
    if (!t) erreurLien(new LienInvalideError('LIEN_INVALIDE'));
    const claims = await this.liens.verifier(t).catch(erreurLien);
    const user = await this._courtierDuLien(claims);
    const droits = EntitlementService.lire(user);
    const base = {
      type: claims.type,
      courtier: {prenom: user.prenom, nom: user.nom},
      abonnement_actuel: {plan: droits.plan, actif: droits.actif, date_fin: droits.date_fin},
    };

    if (claims.type === 'abonnement') {
      return {...base, plan_suggere: claims.plan ?? null, offres: offresAbonnement()};
    }

    const annonces = await this.bienRepo.find({
      where: {courtier_id: user.id, statut: 'publie'} as object,
      order: ['createdAt DESC'],
      limit: 100,
    });
    return {
      ...base,
      offres: offresBoost(),
      annonces: annonces.map(b => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const x = b as any;
        return {
          id: b.id,
          reference: x.reference,
          titre: x.titre,
          photo: (x.medias ?? []).find((m: {type?: string}) => !m.type || m.type === 'photo')?.url ?? null,
          boost: x.boost?.actif ? {actif: true, date_fin: x.boost.date_fin} : {actif: false},
        };
      }),
    };
  }

  // ── POST /checkout/session ───────────────────────────────────────────────
  @post('/checkout/session', {
    summary: '[Paiement web] Crée le paiement et la session Wave (consomme le lien)',
    responses: {'200': {description: 'URL de redirection vers Wave'}},
  })
  async creerSession(
    @requestBody({
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['t'],
            additionalProperties: false,
            properties: {
              t:           {type: 'string', maxLength: 2000},
              plan:        {type: 'string', enum: ['premium', 'pro']},
              periode:     {type: 'string', enum: ['mensuel', 'annuel']},
              bien_id:     {type: 'string', maxLength: 64},
              duree_jours: {type: 'number', enum: DUREES_BOOST},
            },
          },
        },
      },
    })
    body: {t: string; plan?: PlanPayant; periode?: Periode; bien_id?: string; duree_jours?: DureeBoost},
  ): Promise<{redirect_url: string; ref: string}> {
    const claims = await this.liens.verifier(body.t).catch(erreurLien);
    const user = await this._courtierDuLien(claims);

    // Montant toujours calculé côté serveur.
    const tx: Partial<Transaction> = {
      user_id: user.id!,
      methode: 'wave',
      numero_paiement: user.telephone,
      statut: 'en_attente',
      public_ref: crypto.randomBytes(16).toString('hex'),
      checkout_jti: claims.jti,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    if (claims.type === 'abonnement') {
      if (!body.plan) throw new HttpErrors.UnprocessableEntity('Choisissez une formule.');
      const periode = body.periode ?? 'mensuel';
      const montant = prixAbonnement(body.plan, periode);
      if (!montant) throw new HttpErrors.UnprocessableEntity('Cette formule n\'est pas disponible.');
      Object.assign(tx, {
        type: `abonnement_${body.plan}`,
        abonnement_plan: body.plan,
        abonnement_periode: periode,
        duree_jours: DUREE_JOURS[periode],
        montant_fcfa: montant,
        reference_externe: genReference('SUB'),
      });
    } else {
      if (!body.bien_id || !body.duree_jours) {
        throw new HttpErrors.UnprocessableEntity('Choisissez une annonce et une durée.');
      }
      const bien = await this.bienRepo.findById(body.bien_id).catch(() => null);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      if (!bien || String((bien as any).courtier_id) !== String(user.id) || bien.statut !== 'publie') {
        throw new HttpErrors.UnprocessableEntity('Annonce introuvable ou non publiée.');
      }
      const montant = prixBoost(body.duree_jours);
      if (!montant) throw new HttpErrors.UnprocessableEntity('Cette durée n\'est pas disponible.');
      Object.assign(tx, {
        type: 'boost_annonce',
        bien_id: body.bien_id,
        boost_duree_jours: body.duree_jours,
        duree_jours: body.duree_jours,
        montant_fcfa: montant,
        reference_externe: genReference('BST'),
      });
    }

    // Consommation atomique du lien : un lien = un seul paiement.
    if (!(await this.liens.consommer(claims.jti))) erreurLien(new LienInvalideError('LIEN_UTILISE'));

    const transaction = await this.transactionRepo.create(tx);
    await this.liens.lierTransaction(claims.jti, transaction.id!);

    const chemin = claims.type === 'boost' ? 'boost' : 'abonnement';
    const page = paymentPageUrl();
    try {
      const {checkout_url, wave_session_id} = await this.waveService.creerCheckoutSession({
        montant_fcfa: transaction.montant_fcfa,
        reference: transaction.reference_externe!,
        success_url: `${page}/${chemin}/succes?ref=${transaction.public_ref}`,
        error_url: `${page}/${chemin}/echec?ref=${transaction.public_ref}`,
        telephone_client: user.telephone,
      });
      await this.transactionRepo.updateById(transaction.id!, {
        wave_checkout_id: wave_session_id,
        checkout_url,
        updatedAt: new Date(),
      });
      return {redirect_url: checkout_url, ref: transaction.public_ref!};
    } catch (e) {
      // Échec côté Wave (pas la faute du client) : on rend le lien réutilisable.
      console.error('[Checkout] Création session Wave échouée:', (e as Error).message);
      await this.transactionRepo.updateById(transaction.id!, {
        statut: 'echec',
        motif_echec: 'session_wave_impossible',
        updatedAt: new Date(),
      });
      await this.liens.liberer(claims.jti);
      throw new HttpErrors.ServiceUnavailable('Le service de paiement est momentanément indisponible. Réessayez dans quelques minutes.');
    }
  }

  // ── GET /checkout/statut?ref=… ───────────────────────────────────────────
  // Lecture seule : la page de succès interroge ici jusqu'à ce que le webhook
  // ait activé les droits. N'active jamais rien.
  @get('/checkout/statut', {
    summary: '[Paiement web] État d\'un paiement (référence publique)',
    responses: {'200': {description: 'Statut'}},
  })
  async statut(@param.query.string('ref') ref: string): Promise<object> {
    if (!ref || !/^[a-f0-9]{32}$/.test(ref)) throw new HttpErrors.NotFound('Paiement introuvable.');
    const tx = await this.transactionRepo.findOne({where: {public_ref: ref} as object});
    if (!tx) throw new HttpErrors.NotFound('Paiement introuvable.');

    const statut = tx.statut === 'succes' ? 'succes' : tx.statut === 'echec' ? 'echec' : 'en_attente';
    const reponse: Record<string, unknown> = {
      statut,
      type: tx.type === 'boost_annonce' ? 'boost' : 'abonnement',
      montant_fcfa: tx.montant_fcfa,
      plan: tx.abonnement_plan ?? null,
      periode: tx.abonnement_periode ?? null,
      duree_jours: tx.duree_jours ?? null,
    };
    if (statut === 'succes' && tx.type?.startsWith('abonnement_')) {
      const user = await this.userRepo.findById(tx.user_id);
      const d = EntitlementService.lire(user);
      reponse.abonnement = {plan: d.plan, actif: d.actif, date_fin: d.date_fin};
    }
    return reponse;
  }

  // ── POST /checkout/renvoyer-lien ─────────────────────────────────────────
  // Réponse identique que le compte existe ou non (pas d'énumération).
  @post('/checkout/renvoyer-lien', {
    summary: '[Paiement web] Envoie un nouveau lien de paiement par email',
    responses: {'204': {description: 'Si le compte existe, un lien a été envoyé'}},
  })
  async renvoyerLien(
    @requestBody({
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['email'],
            additionalProperties: false,
            properties: {
              email: {type: 'string', format: 'email', maxLength: 255},
              type:  {type: 'string', enum: ['abonnement', 'boost']},
            },
          },
        },
      },
    })
    body: {email: string; type?: TypeCheckout},
  ): Promise<void> {
    const user = await this.userRepo.findOne({where: {email: body.email.trim().toLowerCase()}});
    if (!user || !user.actif || user.role !== 'courtier') return;
    const type = body.type ?? 'abonnement';
    const {url} = await this.liens.creerLien(user.id!, type);
    await diwaneEmail
      .envoyerLienPaiement(user.email, user.prenom, url, 'renvoi', type)
      .catch(e => console.error('[Checkout] Envoi lien échoué:', e));
  }

  // ── POST /api/webhooks/wave ──────────────────────────────────────────────
  @post('/api/webhooks/wave', {
    summary: '[Paiement web] Webhook Wave (signature obligatoire)',
    responses: {'200': {description: 'Reçu'}},
  })
  async webhookWave(
    @requestBody({content: {'application/json': {'x-parser': 'raw'}}})
    rawBody: Buffer,
    @inject(RestBindings.Http.REQUEST) req: Request,
  ): Promise<{received: boolean}> {
    const raw = rawBody.toString('utf8');
    const signature = (req.headers['wave-signature'] as string) ?? '';
    if (!this.waveService.validerSignatureWebhook(raw, signature)) {
      throw new HttpErrors.Unauthorized('Signature Wave invalide.');
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let evt: any;
    try {
      evt = JSON.parse(raw);
    } catch {
      throw new HttpErrors.BadRequest('Payload JSON invalide.');
    }
    const data = evt?.data ?? {};
    const sessionId: string | undefined = data.id;
    if (!sessionId) return {received: true};

    const tx =
      (await this.transactionRepo.findOne({where: {wave_checkout_id: sessionId} as object})) ??
      (data.client_reference
        ? await this.transactionRepo.findOne({where: {reference_externe: data.client_reference} as object})
        : null);
    if (!tx) {
      console.warn(`[Webhook Wave] aucune transaction pour la session ${sessionId}`);
      return {received: true};
    }

    const enAttente = {id: tx.id, statut: {inq: STATUTS_EN_ATTENTE}} as object;
    const succes = evt.type === 'checkout.session.completed' && data.payment_status === 'succeeded';
    const echec = evt.type === 'checkout.session.payment_failed' ||
      (evt.type === 'checkout.session.completed' && data.payment_status && data.payment_status !== 'succeeded');

    if (succes) {
      // Contrôle du montant et de la devise payés.
      if (Number(data.amount) !== tx.montant_fcfa || (data.currency && data.currency !== 'XOF')) {
        console.error(`[Webhook Wave] montant incohérent pour ${tx.id}: reçu ${data.amount} ${data.currency}, attendu ${tx.montant_fcfa} XOF`);
        await this.transactionRepo.updateAll(
          {statut: 'echec', motif_echec: 'montant_incoherent', webhook_payload: evt, updatedAt: new Date()},
          enAttente,
        );
        return {received: true};
      }

      // Transition atomique vers succes : un webhook rejoué (ou deux webhooks
      // simultanés) ne peut activer les droits qu'une seule fois. Un paiement
      // refusé (ex. solde insuffisant) peut être retenté dans la même session
      // Wave : on accepte donc aussi un succès après « paiement_refuse ».
      const {count} = await this.transactionRepo.updateAll(
        {statut: 'succes', date_paiement: new Date(), webhook_payload: evt, updatedAt: new Date()},
        {
          id: tx.id,
          or: [{statut: {inq: STATUTS_EN_ATTENTE}}, {statut: 'echec', motif_echec: 'paiement_refuse'}],
        } as object,
      );
      if (count !== 1) return {received: true}; // déjà traité

      try {
        if (tx.type === 'boost_annonce') await this.droits.activerBoost(tx);
        else await this.droits.activerAbonnement(tx);
      } catch (e) {
        // Activation ratée : on remet en attente et on répond 500 pour que
        // Wave renvoie le webhook (sinon le paiement serait perdu).
        console.error(`[Webhook Wave] activation échouée pour ${tx.id}:`, e);
        await this.transactionRepo.updateAll({statut: 'en_attente', updatedAt: new Date()}, {id: tx.id, statut: 'succes'} as object);
        throw new HttpErrors.InternalServerError('Activation impossible, réessayer.');
      }
      console.log(`[Webhook Wave] ${tx.type} activé — transaction ${tx.id}`);
    } else if (echec) {
      await this.transactionRepo.updateAll(
        {statut: 'echec', motif_echec: 'paiement_refuse', webhook_payload: evt, updatedAt: new Date()},
        enAttente,
      );
    }
    return {received: true};
  }

  // ── GET /me/entitlements ─────────────────────────────────────────────────
  @authenticate('jwt')
  @get('/me/entitlements', {
    summary: 'Droits du compte connecté (plan, expiration, quotas)',
    responses: {'200': {description: 'Droits'}},
  })
  async entitlements(@inject(SecurityBindings.USER) currentUser: UserProfile): Promise<object> {
    const user = await this.userRepo.findById(currentUser[securityId]);
    return EntitlementService.lire(user);
  }
}

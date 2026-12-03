import {Entity, model, property} from '@loopback/repository';

/**
 * Lien de paiement web à usage unique.
 *
 * Le lien envoyé par email contient un JWT signé (CHECKOUT_SECRET) dont le
 * `jti` pointe vers ce document. Le jeton est « consommé » (utilise_at) de
 * façon atomique à la création de la session de paiement : un même lien ne
 * peut donc créer qu'un seul paiement.
 */
@model({
  settings: {
    mongodb: {collection: 'checkout_tokens'},
    strict: true,
    indexes: {
      jti_unique: {keys: {jti: 1}, options: {unique: true}},
      user_idx:   {keys: {user_id: 1}},
      expiry_ttl: {keys: {expires_at: 1}, options: {expireAfterSeconds: 7 * 86400}},
    },
  },
})
export class CheckoutToken extends Entity {
  @property({type: 'string', id: true, generated: true, mongodb: {dataType: 'ObjectId'}})
  id?: string;

  @property({type: 'string', required: true})
  jti: string;

  @property({type: 'string', required: true})
  user_id: string;

  @property({type: 'string', required: true, jsonSchema: {enum: ['abonnement', 'boost']}})
  type: string;

  @property({type: 'date', required: true})
  expires_at: Date;

  /** Consommation atomique : filtre {jti, utilise: false} → {utilise: true}. */
  @property({type: 'boolean', default: false})
  utilise?: boolean;

  @property({type: 'date'})
  utilise_at?: Date | null;

  @property({type: 'string'})
  transaction_id?: string;

  @property({type: 'date'})
  createdAt?: Date;

  constructor(data?: Partial<CheckoutToken>) {
    super(data);
  }
}

export interface CheckoutTokenRelations {}
export type CheckoutTokenWithRelations = CheckoutToken & CheckoutTokenRelations;

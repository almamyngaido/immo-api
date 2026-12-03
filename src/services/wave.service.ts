/**
 * DIWANE — Service Wave Checkout
 * Intégration Wave API pour les paiements abonnements et boosts
 */
import {injectable} from '@loopback/core';
import * as crypto from 'crypto';
import * as https from 'https';

@injectable()
export class WaveService {
  private apiUrl = process.env.WAVE_API_URL ?? 'https://api.wave.com/v1';
  private apiKey = process.env.WAVE_API_KEY ?? '';
  private signingSecret = process.env.WAVE_SIGNING_SECRET ?? '';
  private webhookSecret = process.env.WAVE_WEBHOOK_SECRET ?? '';

  // ── Signature des requêtes sortantes (request signing Wave, optionnel) ──────
  // Format : "t={timestamp},v1={hmac_hex}" où hmac = HMAC-SHA256(signingSecret, timestamp + body)
  // https://docs.wave.com/business#request-signing
  private _signatureHeader(rawBody: string): string | undefined {
    if (!this.signingSecret) return undefined;
    const timestamp = Math.floor(Date.now() / 1000);
    const hmac = crypto
      .createHmac('sha256', this.signingSecret)
      .update(`${timestamp}${rawBody}`)
      .digest('hex');
    return `t=${timestamp},v1=${hmac}`;
  }

  // ── Requête HTTP interne (pas de dépendance axios) ──────────────────────────
  private async _post(path: string, body: object): Promise<any> {
    const data = JSON.stringify(body);
    const url = new URL(path, this.apiUrl + '/');
    const signature = this._signatureHeader(data);

    return new Promise((resolve, reject) => {
      const req = https.request(
        {
          hostname: url.hostname,
          path: url.pathname + url.search,
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${this.apiKey}`,
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(data),
            ...(signature ? {'Wave-Signature': signature} : {}),
          },
        },
        res => {
          let raw = '';
          res.on('data', chunk => (raw += chunk));
          res.on('end', () => {
            try {
              const parsed = JSON.parse(raw);
              if (res.statusCode && res.statusCode >= 400) {
                reject(new Error(`Wave API ${res.statusCode}: ${parsed.message ?? raw}`));
              } else {
                resolve(parsed);
              }
            } catch {
              reject(new Error(`Wave API parse error: ${raw}`));
            }
          });
        },
      );
      req.on('error', reject);
      req.write(data);
      req.end();
    });
  }

  private async _get(path: string): Promise<any> {
    const url = new URL(path, this.apiUrl + '/');
    // Pour un GET, la signature porte sur le timestamp seul (body vide).
    const signature = this._signatureHeader('');

    return new Promise((resolve, reject) => {
      const req = https.request(
        {
          hostname: url.hostname,
          path: url.pathname + url.search,
          method: 'GET',
          headers: {
            Authorization: `Bearer ${this.apiKey}`,
            ...(signature ? {'Wave-Signature': signature} : {}),
          },
        },
        res => {
          let raw = '';
          res.on('data', chunk => (raw += chunk));
          res.on('end', () => {
            try {
              const parsed = JSON.parse(raw);
              if (res.statusCode && res.statusCode >= 400) {
                reject(new Error(`Wave API ${res.statusCode}: ${parsed.message ?? raw}`));
              } else {
                resolve(parsed);
              }
            } catch {
              reject(new Error(`Wave API parse error: ${raw}`));
            }
          });
        },
      );
      req.on('error', reject);
      req.end();
    });
  }

  // ── Créer une session Checkout Wave ─────────────────────────────────────────
  // Les URLs de retour (succès / échec) pointent vers les pages de paiement
  // web : elles n'activent rien, l'activation se fait uniquement par webhook.
  async creerCheckoutSession(params: {
    montant_fcfa: number;
    reference: string;
    success_url: string;
    error_url: string;
    telephone_client?: string;
  }): Promise<{checkout_url: string; wave_session_id: string}> {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const body: any = {
      amount: params.montant_fcfa.toString(),
      currency: 'XOF',
      error_url: params.error_url,
      success_url: params.success_url,
      client_reference: params.reference,
    };

    // Restreint le paiement au numéro Wave du titulaire du compte.
    if (params.telephone_client) {
      body.restrict_payer_mobile = params.telephone_client;
    }

    const response = await this._post('checkout/sessions', body);
    return {
      checkout_url: response.wave_launch_url,
      wave_session_id: response.id,
    };
  }

  // ── Valider la signature d'un webhook Wave ───────────────────────────────────
  // En-tête "Wave-Signature: t={timestamp},v1={hmac_hex}[,v1=…]"
  // hmac = HMAC-SHA256(webhookSecret, timestamp + rawBody) — https://docs.wave.com/webhook
  // Refusé si : secret non configuré, en-tête absent/mal formé, horodatage
  // hors tolérance (anti-rejeu), ou aucune signature v1 ne correspond.
  validerSignatureWebhook(rawPayload: string, signatureHeader: string, toleranceSec = 300): boolean {
    if (!this.webhookSecret) {
      console.error('[Wave Webhook] WAVE_WEBHOOK_SECRET non configuré : webhook refusé.');
      return false;
    }
    if (!signatureHeader) return false;

    let timestamp = '';
    const signatures: string[] = [];
    for (const part of signatureHeader.split(',')) {
      const i = part.indexOf('=');
      if (i < 0) continue;
      const key = part.slice(0, i).trim();
      const value = part.slice(i + 1).trim();
      if (key === 't') timestamp = value;
      else if (key === 'v1' && value) signatures.push(value);
    }
    const ts = Number(timestamp);
    if (!Number.isFinite(ts) || signatures.length === 0) return false;
    if (Math.abs(Date.now() / 1000 - ts) > toleranceSec) {
      console.warn('[Wave Webhook] horodatage hors tolérance — rejeu probable, refusé.');
      return false;
    }

    const expected = Buffer.from(
      crypto.createHmac('sha256', this.webhookSecret).update(`${timestamp}${rawPayload}`).digest('hex'),
    );
    return signatures.some(sig => {
      const recu = Buffer.from(sig);
      return recu.length === expected.length && crypto.timingSafeEqual(recu, expected);
    });
  }

  // ── Vérifier le statut d'une session Wave ────────────────────────────────────
  async verifierSession(sessionId: string): Promise<{
    statut: 'processing' | 'cancelled' | 'succeeded';
    montant: number;
  }> {
    const response = await this._get(`checkout/sessions/${sessionId}`);
    return {
      statut: response.payment_status,
      montant: parseInt(response.amount ?? '0', 10),
    };
  }
}

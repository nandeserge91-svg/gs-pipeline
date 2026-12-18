import { createPublicKey, verify } from 'node:crypto';

export const CFA_TUNNEL = 'https://africastoresh.site/comble-fente-auto/';
const sources = new Set([null, 'facebook', 'instagram', 'meta', 'messenger', 'audience_network', 'google', 'tiktok', 'whatsapp']);
const media = new Set([null, 'paid_social', 'cpc', 'paid', 'social', 'organic', 'referral']);
const keys = ['v', 'uid', 'ref', 'source', 'medium', 'metaClick', 'campaignId', 'adsetId', 'adId'];

function check(ok) {
  if (!ok) throw new Error('Origine de commande invalide');
}

export function cfaPublicKey(raw) {
  check(typeof raw === 'string' && /^[A-Za-z0-9+/]{43}=$/.test(raw));
  const bytes = Buffer.from(raw, 'base64');
  check(bytes.length === 32 && bytes.toString('base64') === raw);
  return createPublicKey({
    key: { kty: 'OKP', crv: 'Ed25519', x: bytes.toString('base64url') },
    format: 'jwk',
  });
}

// Clé publique Ed25519 de Comble-Fente Auto. La clé privée reste sur le serveur WordPress.
// Une rotation peut être préparée sur Railway sans changer le code du service.
const CFA_PUBLIC_KEY_BASE64 = 'PyfWmVw7mJupwb6aJxy37k3r2v+53f2XaMqydjK4VFk=';
export function verifyCfaOrigin(body, publicKey = cfaPublicKey(process.env.CFA_ORIGIN_PUBLIC_KEY ?? CFA_PUBLIC_KEY_BASE64)) {
  check(body?.tag === 'Comble_fente' && publicKey?.type === 'public' && publicKey.asymmetricKeyType === 'ed25519');
  const { telephone, cfa_origin: token, order_id: ref } = body;
  check(typeof ref === 'string' && /^CF-\d{8}-\d{6}-[A-Z0-9]{4}$/.test(ref));
  check(typeof telephone === 'string' && /^\+?[0-9 ]{8,32}$/.test(telephone));
  const digits = telephone.replace(/[^0-9]/g, '');
  check(digits.length >= 8 && digits.length <= 13);
  check(typeof token === 'string' && token.length <= 1024 && /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{86}$/.test(token));
  const [encoded, sig] = token.split('.');
  const detached = Buffer.from(sig, 'base64url');
  const message = Buffer.from('afgestion:comble-fente-auto:v1\n' + encoded + '\n' + digits);
  check(detached.length === 64 && detached.toString('base64url') === sig && verify(null, message, publicKey, detached));
  const raw = Buffer.from(encoded, 'base64url');
  check(raw.toString('base64url') === encoded);
  const data = JSON.parse(raw.toString('utf8'));
  check(data?.v === 1 && Object.keys(data).length === keys.length && keys.every(k => Object.hasOwn(data, k)));
  const { uid, source, medium, metaClick, campaignId, adsetId, adId } = data;
  check(data.ref === ref && typeof uid === 'string' && /^[\da-f]{8}-(?:[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3})-[\da-f]{12}$/.test(uid));
  check(sources.has(source) && media.has(medium) && typeof metaClick === 'boolean');
  for (const id of [campaignId, adsetId, adId]) {
    check(id === null || (typeof id === 'string' && /^[1-9][0-9]{4,24}$/.test(id)));
  }
  return { uid, ref, tunnelUrl: CFA_TUNNEL, source, medium, metaClick, campaignId, adsetId, adId };
}

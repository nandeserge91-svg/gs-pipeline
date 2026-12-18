import { createPublicKey, verify } from 'node:crypto';

export const CFA_TUNNEL = 'https://africastoresh.site/comble-fente-auto/';
export const isStoreTunnel = url => typeof url === 'string' && url.length <= 200 && url !== CFA_TUNNEL &&
  /^https:\/\/africastoresh\.site\/[a-z0-9]+(?:-[a-z0-9]+)*\/$/.test(url);
export const isStoreRef = ref => typeof ref === 'string' && /^AF-[1-9]\d{0,14}$/.test(ref);
const sources = new Set([null, 'facebook', 'instagram', 'meta', 'messenger', 'audience_network', 'google', 'tiktok', 'whatsapp']);
const media = new Set([null, 'paid_social', 'cpc', 'paid', 'social', 'organic', 'referral']);
const keys = ['v', 'uid', 'ref', 'source', 'medium', 'metaClick', 'campaignId', 'adsetId', 'adId'];
const storeKeys = [...keys, 'tunnelUrl', 'pixelId', 'tag', 'amount'];
const deliveryKeys = ['uid', 'ref', 'pixelId', 'timestamp', 'signature'];
const validRef = ref => typeof ref === 'string' && /^CF-\d{8}-\d{6}-[A-Z0-9]{4}$/.test(ref);
const validUid = uid => typeof uid === 'string' && /^[\da-f]{8}-(?:[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3})-[\da-f]{12}$/.test(uid);
const validMetaId = id => typeof id === 'string' && /^[1-9][0-9]{4,24}$/.test(id);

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
function deployedKey() {
  return cfaPublicKey(process.env.CFA_ORIGIN_PUBLIC_KEY ?? CFA_PUBLIC_KEY_BASE64);
}

function checkSignature(message, signature, publicKey) {
  check(publicKey?.type === 'public' && publicKey.asymmetricKeyType === 'ed25519');
  check(typeof signature === 'string' && /^[A-Za-z0-9_-]{86}$/.test(signature));
  const detached = Buffer.from(signature, 'base64url');
  check(detached.length === 64 && detached.toString('base64url') === signature &&
    verify(null, Buffer.from(message), publicKey, detached));
}

// Ce message distinct de l'enveloppe d'origine autorise uniquement la lecture
// de la livraison désignée, pour le pixel signé, pendant une fenêtre courte.
export function verifyCfaDelivery(body, publicKey = deployedKey(), now = new Date()) {
  check(body && typeof body === 'object' && !Array.isArray(body) &&
    Object.keys(body).length === deliveryKeys.length && deliveryKeys.every(key => Object.hasOwn(body, key)));
  const { uid, ref, pixelId, timestamp, signature } = body;
  check(validUid(uid) && validRef(ref) && validMetaId(pixelId));
  check(Number.isSafeInteger(timestamp) && Math.abs(Math.floor(now.getTime() / 1000) - timestamp) <= 120);
  checkSignature(['afgestion:comble-fente-auto:delivery:v1', uid, ref, pixelId, String(timestamp)].join('\n'),
    signature, publicKey);
  return { uid, ref, pixelId };
}

// Une réponse liée à la requête prouve aussi que le site sait signer ses commandes.
export function readTunnelState(body, requestSignature, key = deployedKey()) {
  const { payload, signature } = body ?? {};
  check(typeof payload === 'string' && /^[A-Za-z0-9_-]{1,1600}$/.test(payload));
  checkSignature(['afgestion:tunnel:state:v2', requestSignature, payload].join('\n'), signature, key);
  return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
}

export function verifyCfaOrigin(body, publicKey = deployedKey()) {
  const { telephone, cfa_origin: token, order_id: ref } = body;
  const store = isStoreRef(ref);
  check(store || (validRef(ref) && body.tag === 'Comble_fente'));
  check(typeof telephone === 'string' && /^\+?[0-9 ]{8,32}$/.test(telephone));
  const digits = telephone.replace(/[^0-9]/g, '');
  check(digits.length >= 8 && digits.length <= 13);
  check(typeof token === 'string' && token.length <= (store ? 2100 : 1024) && /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{86}$/.test(token));
  const [encoded, sig] = token.split('.');
  const domain = store ? 'afgestion:tunnel:origin:v2' : 'afgestion:comble-fente-auto:v1';
  checkSignature([domain, encoded, digits].join('\n'), sig, publicKey);
  const raw = Buffer.from(encoded, 'base64url');
  check(raw.toString('base64url') === encoded);
  const data = JSON.parse(raw.toString('utf8'));
  const fields = store ? storeKeys : keys;
  check(data?.v === (store ? 2 : 1) && Object.keys(data).length === fields.length && fields.every(k => Object.hasOwn(data, k)));
  const { uid, source, medium, metaClick, campaignId, adsetId, adId } = data;
  check(data.ref === ref && validUid(uid));
  check(sources.has(source) && media.has(medium) && typeof metaClick === 'boolean');
  for (const id of [campaignId, adsetId, adId]) {
    check(id === null || validMetaId(id));
  }
  const origin = { uid, ref, tunnelUrl: CFA_TUNNEL, source, medium, metaClick, campaignId, adsetId, adId };
  if (!store) return origin;
  check(isStoreTunnel(data.tunnelUrl) && validMetaId(data.pixelId));
  const tag = typeof data.tag === 'string' && /^([1-9]\d{0,2})_([A-Za-z0-9][A-Za-z0-9_-]{0,79})$/.exec(data.tag);
  check(tag && data.tag === body.tag && (body.quantite === Number(tag[1]) || body.quantite === tag[1]));
  check(Number.isSafeInteger(data.amount) && data.amount > 0 && data.amount <= 2147483647 &&
    (body.montant_total === data.amount || body.montant_total === String(data.amount)));
  return { ...origin, tunnelUrl: data.tunnelUrl, originPixelId: data.pixelId, originProductCode: tag[2].toUpperCase() };
}

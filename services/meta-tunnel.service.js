import { isStoreTunnel, readTunnelState } from './cfa-signature.service.js';
import { signTunnelSetting } from './cfa-notice-signature.service.js';

const endpoint = 'https://africastoresh.site/wp-json/afg-meta/v1/settings';
export class TunnelError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

export async function contactStore(db, request) {
  try {
    const envelope = await signTunnelSetting(db, request);
    const response = await fetch(endpoint, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(envelope)
    });
    if (response.status === 404) throw new TunnelError('Le connecteur de livraison n’est pas installé pour cette page.', 422);
    if (response.status === 409) throw new TunnelError('Le réglage a changé. Vérifiez à nouveau ce tunnel.', 409);
    if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) throw new Error();
    const record = readTunnelState(await response.json(), envelope.signature);
    if (record.url !== request.url || typeof record.productCode !== 'string' ||
        !/^[A-Z0-9][A-Z0-9_-]{0,79}$/.test(record.productCode) ||
        typeof record.pixelId !== 'string' || !/^[1-9]\d{4,24}$/.test(record.pixelId) ||
        typeof record.ready !== 'boolean' || !['legacy', 'direct', 'paused'].includes(record.mode) ||
        !Number.isSafeInteger(record.revision) || record.revision < 0) throw new Error();
    return record;
  } catch (error) {
    if (error instanceof TunnelError) throw error;
    throw new TunnelError('Le site n’a pas confirmé son état. Vérifiez à nouveau le tunnel avant de continuer.', 502);
  }
}

function requiredCodes(remote) {
  if (remote.url === 'https://africastoresh.site/lampe-solaire/' && remote.productCode === 'LAMPE-SOLAIRE-A') {
    return ['LAMPE-SOLAIRE-A', 'LAMPE-SOLAIRE-B'];
  }
  return [remote.productCode];
}

function reason(pixel, remote) {
  if (remote.pixelId !== pixel.pixelId) return 'Le pixel configuré sur la page diffère de celui d’AFGestion.';
  for (const code of requiredCodes(remote)) {
    const matches = pixel.products.filter(({ product }) => product.code.toUpperCase() === code);
    if (matches.length !== 1 || !matches[0].product.actif) return 'Associez le produit actif ' + code + ' à ce pixel.';
  }
  if (!pixel.observe) return 'Activez « Observer les livraisons dans AFGestion » puis enregistrez.';
  if (!remote.ready) return 'Le connecteur du site ou son API Meta n’est pas prêt pour les achats en production.';
  return null;
}

// L'URL sert uniquement de clé. Ni la destination réseau, ni le produit, ni le pixel
// de l'action signée ne sont choisis librement par le navigateur.
export async function manageTunnel(db, id, body, contact = contactStore) {
  const { url, action, revision } = body ?? {};
  const inspect = action === 'inspect';
  if (!body || !['inspect', 'activate', 'pause'].includes(action) ||
      Object.keys(body).length !== (inspect ? 2 : 3) ||
      (!inspect && (!Number.isSafeInteger(revision) || revision < 0))) {
    throw new TunnelError('Action de suivi invalide.');
  }
  if (!isStoreTunnel(url)) throw new TunnelError('Cette adresse ne prend pas en charge le connecteur de livraison.', 422);
  const pixel = await db.metaPixel.findUnique({
    where: { id },
    select: {
      pixelId: true, observe: true, tunnels: { where: { url }, select: { url: true } },
      products: { select: { product: { select: { code: true, actif: true } } } }
    }
  });
  if (!pixel?.tunnels.some(t => t.url === url)) throw new TunnelError('Cette page n’est pas associée à ce pixel.', 404);
  const { pixelId } = pixel;
  let remote = await contact(db, { url, pixelId, action: 'inspect', productCode: null, revision: null });
  const conflict = () => new TunnelError('Le réglage a changé. Vérifiez à nouveau ce tunnel.', 409);
  if (!inspect) {
    if (revision !== remote.revision || remote.pixelId !== pixelId ||
        (action === 'pause') !== (remote.mode === 'direct')) throw conflict();
    const issue = reason(pixel, remote);
    if (action === 'activate' && issue) throw new TunnelError(issue, 409);
    const { productCode } = remote;
    remote = await contact(db, { url, pixelId, productCode, action, revision });
    if (remote.productCode !== productCode || remote.pixelId !== pixelId || remote.revision !== revision + 1 ||
        remote.mode !== (action === 'activate' ? 'direct' : 'paused')) throw conflict();
  }
  const issue = reason(pixel, remote);
  return {
    url, productCode: requiredCodes(remote).join(' / '), pixelId: remote.pixelId,
    mode: remote.mode, ready: !issue, reason: issue, revision: remote.revision
  };
}

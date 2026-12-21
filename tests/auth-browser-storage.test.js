import test from 'node:test';
import assert from 'node:assert/strict';
import { atob } from 'node:buffer';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { Script } from 'node:vm';
import jwt from 'jsonwebtoken';

const ts = createRequire(new URL('../frontend/package.json', import.meta.url))('typescript');
const source = readFileSync(new URL('../frontend/src/lib/authStorage.ts', import.meta.url), 'utf8');
const script = new Script(ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
}).outputText, { filename: 'authStorage.ts' });

const key = 'afgestion.session.v1';
const secret = randomUUID();
const noon = Date.parse('2026-12-31T12:00:00Z');
const midnight = Date.parse('2027-01-01T00:00:00Z');

function token(issued = noon, expires = issued + 86400000, userId = 1) {
  return jwt.sign({ userId, iat: issued / 1000, exp: expires / 1000 }, secret);
}

function storage() {
  const map = new Map();
  return {
    getItem: name => map.get(name) ?? null,
    setItem: (name, value) => map.set(name, String(value)),
    removeItem: name => map.delete(name),
  };
}

// Chaque fenêtre exécute sa propre copie du module. Seul localStorage est partagé.
function browser(localStorage = storage()) {
  let now = noon;
  class Clock extends Date {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return now; }
  }
  function open(sessionStorage = storage()) {
    const window = { localStorage, sessionStorage, atob };
    const exports = {};
    script.runInNewContext({ window, localStorage, sessionStorage, atob, Date: Clock, exports });
    return exports;
  }
  return { open, localStorage, setTime: instant => { now = instant; } };
}

test('Expiration en millisecondes au premier terme entre exp et minuit à Abidjan', () => {
  const { expiresAt } = browser().open();
  assert.equal(expiresAt(token()), midnight);
  assert.equal(expiresAt(token(noon, noon + 45000)), noon + 45000);
  assert.equal(expiresAt(token(midnight - 1000)), midnight);
  assert.equal(expiresAt(token(midnight)), midnight + 86400000);
  assert.equal(expiresAt(token(Date.parse('2024-02-29T08:00:00Z'))), Date.parse('2024-03-01T00:00:00Z'));
});

test('Les jetons mal formés ou sans bornes valides sont écartés', () => {
  const { expiresAt, setAuthToken, getAuthToken } = browser().open();
  for (const invalid of [
    '', 'invalide', 'a.%.b', 'a.b.c.d', token(noon, noon), token(noon, noon - 1000),
    jwt.sign({ iat: noon / 1000 }, secret),
    jwt.sign({ exp: midnight / 1000 }, secret, { noTimestamp: true }),
  ]) {
    assert.equal(expiresAt(invalid), 0);
    setAuthToken(invalid);
    assert.equal(getAuthToken(), null);
  }
});

test('La session survit à la réouverture, puis cesse exactement à minuit dans toutes les fenêtres', () => {
  const { open, localStorage, setTime } = browser();
  const first = open();
  const second = open();
  const current = token();
  assert.equal(second.getAuthToken(), null);
  first.setAuthToken(current);
  assert.equal(localStorage.getItem(key), current);
  assert.equal(second.getAuthToken(), current);
  setTime(midnight - 1);
  assert.equal(open().getAuthToken(), current);
  setTime(midnight);
  assert.equal(first.getAuthToken(), null);
  assert.equal(second.getAuthToken(), null);
  assert.equal(open().getAuthToken(), null);
  first.setAuthToken(current);
  assert.equal(open().getAuthToken(), null);
});

test('Une ancienne réponse 401 ne peut pas fermer une nouvelle session', () => {
  const { open, setTime } = browser();
  const first = open();
  const second = open();
  const old = token(noon, noon + 1000);
  const next = token(noon, midnight, 2);
  first.setAuthToken(old);
  setTime(noon + 1000);
  assert.equal(second.getAuthToken(), null);
  second.setAuthToken(next);
  first.clearAuthToken(old);
  first.clearAuthToken(null);
  assert.equal(first.getAuthToken(), next);
  second.clearAuthToken(next);
  assert.equal(first.getAuthToken(), null);
  assert.equal(open().getAuthToken(), null);
});

test('Migration du jeton de l’ancien onglet sans écraser une connexion ni annuler une déconnexion', () => {
  const { open } = browser();
  const legacy = storage();
  const sleepingTab = storage();
  const restoredTab = storage();
  const old = token();
  const next = token(noon, midnight, 2);
  legacy.setItem('token', old);
  sleepingTab.setItem('token', old);
  restoredTab.setItem('token', old);
  const first = open(legacy);
  assert.equal(first.getAuthToken(), old);
  // Le store confirme le jeton repris après validation du profil.
  first.setAuthToken(old);
  assert.equal(legacy.getItem('token'), null);
  const second = open();
  assert.equal(second.getAuthToken(), old);
  second.setAuthToken(next);
  assert.equal(open(sleepingTab).getAuthToken(), next);
  second.clearAuthToken(next);
  assert.equal(open(sleepingTab).getAuthToken(), null);
  assert.equal(open(restoredTab).getAuthToken(), null);
  assert.equal(first.getAuthToken(), null);
});

test('Un ancien jeton de 24 h émis la veille ne réactive pas la session', () => {
  const legacy = storage();
  legacy.setItem('token', token(noon - 86400000 + 3600000));
  const { open } = browser();
  assert.equal(open(legacy).getAuthToken(), null);
  assert.equal(open().getAuthToken(), null);
});

test('Si le stockage est bloqué, la session en mémoire ne quitte pas sa fenêtre', () => {
  const deny = () => { throw new Error('Stockage inaccessible'); };
  const blocked = { getItem: deny, setItem: deny, removeItem: deny };
  const { open, setTime } = browser(blocked);
  const tab = open(blocked);
  const current = token();
  tab.setAuthToken(current);
  assert.equal(tab.getAuthToken(), current);
  assert.equal(open(blocked).getAuthToken(), null);
  tab.clearAuthToken(current);
  assert.equal(tab.getAuthToken(), null);
  tab.setAuthToken(current);
  setTime(midnight);
  assert.equal(tab.getAuthToken(), null);
});

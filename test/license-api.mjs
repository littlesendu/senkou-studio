import assert from 'node:assert/strict';
import { createLicenseApi, hashCardKey } from '../lib/license-api.mjs';

const database = new Map();
let now = Date.UTC(2026, 0, 1);
const store = {
  async get(key) { return database.get(key) ?? null; },
  async setJSON(key, value) { database.set(key, structuredClone(value)); },
  async delete(key) { database.delete(key); }
};
const handler = createLicenseApi({
  getStore(options) {
    assert.deepEqual(options, { name: 'senkou-license-cards', consistency: 'strong' });
    return store;
  },
  env: { LICENSE_ADMIN_TOKEN: 'test-admin-token-with-at-least-32-characters' },
  now: () => now
});

async function call(body, { token, method = 'POST', contentType = 'application/json' } = {}) {
  const headers = new Headers({ 'Content-Type': contentType });
  if (token) headers.set('Authorization', `Bearer ${token}`);
  const response = await handler({ request: new Request('https://senkou.xyz/api/license', { method, headers, body: method === 'POST' ? JSON.stringify(body) : undefined }) });
  return { response, body: await response.json() };
}

const deviceA = 'a'.repeat(64);
const deviceB = 'b'.repeat(64);
const adminToken = 'test-admin-token-with-at-least-32-characters';

const noAdmin = await call({ action: 'issue', count: 1, durationDays: 30 });
assert.equal(noAdmin.response.status, 401);

const unverified = await call({ action: 'check_admin' });
assert.equal(unverified.response.status, 401);
const verified = await call({ action: 'check_admin' }, { token: adminToken });
assert.equal(verified.response.status, 200);
assert.equal(verified.body.valid, true);
assert.equal(database.size, 0);

const issued = await call({ action: 'issue', count: 2, durationDays: 30 }, { token: adminToken });
assert.equal(issued.response.status, 200);
assert.equal(issued.body.keys.length, 2);
assert.match(issued.body.keys[0], /^[A-HJ-NP-Z2-9]{4}(?:-[A-HJ-NP-Z2-9]{4}){7}$/);
assert.equal(await store.get(`cards/${hashCardKey(issued.body.keys[0])}.json`).then(row => row.key), undefined);

const initial = await call({ action: 'status', deviceId: deviceA });
assert.equal(initial.body.valid, false);

const invalid = await call({ action: 'activate', deviceId: deviceA, cardKey: 'BAD-CODE' });
assert.equal(invalid.response.status, 400);

const activated = await call({ action: 'activate', deviceId: deviceA, cardKey: issued.body.keys[0] });
assert.equal(activated.response.status, 200);
assert.equal(activated.body.valid, true);
const statusA = await call({ action: 'status', deviceId: deviceA });
assert.equal(statusA.body.valid, true);

const repeated = await call({ action: 'activate', deviceId: deviceA, cardKey: issued.body.keys[0] });
assert.equal(repeated.body.valid, true);
const reused = await call({ action: 'activate', deviceId: deviceB, cardKey: issued.body.keys[0] });
assert.equal(reused.response.status, 409);

const secondOnSameDevice = await call({ action: 'activate', deviceId: deviceA, cardKey: issued.body.keys[1] });
assert.equal(secondOnSameDevice.response.status, 409);

now += 31 * 24 * 60 * 60 * 1000;
const expired = await call({ action: 'status', deviceId: deviceA });
assert.equal(expired.body.valid, false);
assert.equal(expired.body.state, 'expired');

const activatedAgain = await call({ action: 'activate', deviceId: deviceA, cardKey: issued.body.keys[1] });
assert.equal(activatedAgain.body.valid, true);
const revoked = await call({ action: 'revoke', cardKey: issued.body.keys[1] }, { token: adminToken });
assert.equal(revoked.response.status, 200);
const statusRevoked = await call({ action: 'status', deviceId: deviceA });
assert.equal(statusRevoked.body.valid, false);
assert.equal(statusRevoked.body.state, 'revoked');

const tooLarge = await handler({ request: new Request('https://senkou.xyz/api/license', {
  method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': '9000' }, body: JSON.stringify({ action: 'status', deviceId: deviceA })
}) });
assert.equal(tooLarge.status, 413);

console.log('license API checks passed');

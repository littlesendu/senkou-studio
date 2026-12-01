import { createHash, randomBytes as secureRandomBytes, timingSafeEqual } from 'node:crypto';

const STORE_NAME = 'senkou-license-cards';
const CARD_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CARD_PATTERN = /^[A-HJ-NP-Z2-9]{32}$/;
const DEVICE_PATTERN = /^[a-f0-9]{64}$/i;
const MAX_BODY_BYTES = 8192;
const DAY_MS = 24 * 60 * 60 * 1000;
const ONLINE_WINDOW_MS = 90 * 1000;

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff'
    }
  });
}

function normalizeCardKey(value) {
  if (typeof value !== 'string') return '';
  const key = value.trim().toUpperCase().replace(/[\s-]/g, '');
  return CARD_PATTERN.test(key) ? key : '';
}

export function hashCardKey(value) {
  const key = normalizeCardKey(value);
  return key ? createHash('sha256').update(key).digest('hex') : '';
}

export function generateCardKey(randomBytes = secureRandomBytes) {
  const bytes = randomBytes(20);
  let value = 0, bits = 0, output = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      output += CARD_ALPHABET[(value >>> bits) & 31];
    }
  }
  return output.match(/.{4}/g).join('-');
}

function validDeviceId(value) {
  return typeof value === 'string' && DEVICE_PATTERN.test(value) ? value.toLowerCase() : '';
}

function readAdminToken(request, env) {
  const configured = typeof env.LICENSE_ADMIN_TOKEN === 'string' ? env.LICENSE_ADMIN_TOKEN : '';
  const match = /^Bearer\s+(.+)$/i.exec(request.headers.get('authorization') || '');
  if (configured.length < 32) return { ok: false, status: 503, message: '授权管理接口尚未配置。' };
  if (!match) return { ok: false, status: 401, message: '管理员凭据无效。' };
  const actual = Buffer.from(match[1]);
  const expected = Buffer.from(configured);
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    return { ok: false, status: 401, message: '管理员凭据无效。' };
  }
  return { ok: true };
}

async function readBody(request) {
  if (!/^application\/json(?:;|$)/i.test(request.headers.get('content-type') || '')) {
    return { error: json({ message: '请求格式无效。' }, 415) };
  }
  const contentLength = Number(request.headers.get('content-length') || 0);
  if (contentLength > MAX_BODY_BYTES) return { error: json({ message: '请求内容过大。' }, 413) };
  let text;
  try { text = await request.text(); }
  catch { return { error: json({ message: '无法读取请求。' }, 400) }; }
  if (Buffer.byteLength(text, 'utf8') > MAX_BODY_BYTES) return { error: json({ message: '请求内容过大。' }, 413) };
  try {
    const body = JSON.parse(text);
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw Error();
    return { body };
  } catch { return { error: json({ message: '请求内容无效。' }, 400) }; }
}

export function createLicenseApi({ getStore, env = {}, now = () => Date.now(), randomBytes = secureRandomBytes } = {}) {
  if (typeof getStore !== 'function') throw new TypeError('getStore is required.');

  return async function handleLicense({ request }) {
    if (request.method !== 'POST') {
      const response = json({ message: '仅支持 POST。' }, 405);
      response.headers.set('Allow', 'POST');
      return response;
    }
    const parsed = await readBody(request);
    if (parsed.error) return parsed.error;
    const { action } = parsed.body;
    if (!['status', 'heartbeat', 'activate', 'issue', 'list_cards', 'revoke', 'check_admin'].includes(action)) return json({ message: '操作无效。' }, 400);

    if (action === 'issue' || action === 'list_cards' || action === 'revoke' || action === 'check_admin') {
      const admin = readAdminToken(request, env);
      if (!admin.ok) return json({ message: admin.message }, admin.status);
    }
    if (action === 'check_admin') return json({ valid: true });

    const store = getStore({ name: STORE_NAME, consistency: 'strong' });
    try {
      if (action === 'status') {
        const deviceId = validDeviceId(parsed.body.deviceId);
        if (!deviceId) return json({ message: '设备码无效。' }, 400);
        const binding = await store.get(`devices/${deviceId}.json`, { type: 'json' });
        if (!binding?.cardHash) return json({ valid: false, state: 'inactive', message: '此设备尚未激活。' });
        const card = await store.get(`cards/${binding.cardHash}.json`, { type: 'json' });
        if (!card || card.deviceId !== deviceId || card.status !== 'active') {
          return json({ valid: false, state: card?.status || 'inactive', message: '此设备没有有效授权。' });
        }
        if (Date.parse(card.expiresAt) <= now()) {
          card.status = 'expired';
          await store.setJSON(`cards/${binding.cardHash}.json`, card);
          return json({ valid: false, state: 'expired', message: '授权已到期。' });
        }
        return json({ valid: true, state: 'active', expiresAt: card.expiresAt, message: '授权有效。' });
      }

      if (action === 'heartbeat') {
        const deviceId = validDeviceId(parsed.body.deviceId);
        if (!deviceId) return json({ message: '设备码无效。' }, 400);
        const binding = await store.get(`devices/${deviceId}.json`, { type: 'json' });
        if (!binding?.cardHash) return json({ valid: false, state: 'inactive', message: '设备未授权。' });
        const cardKey = `cards/${binding.cardHash}.json`;
        const card = await store.get(cardKey, { type: 'json' });
        if (!card || card.deviceId !== deviceId || card.status !== 'active') {
          return json({ valid: false, state: card?.status || 'inactive', message: '授权已停止。' });
        }
        const timestamp = now();
        if (Date.parse(card.expiresAt) <= timestamp) {
          card.status = 'expired';
          await store.setJSON(cardKey, card);
          return json({ valid: false, state: 'expired', message: '授权已到期。' });
        }
        const lastSeen = Date.parse(card.lastSeenAt || '');
        const wasOnline = Number.isFinite(lastSeen) && timestamp >= lastSeen && timestamp - lastSeen <= ONLINE_WINDOW_MS;
        const elapsed = wasOnline ? Math.min(timestamp - lastSeen, ONLINE_WINDOW_MS) : 0;
        card.onlineTotalMs = Math.max(0, Number(card.onlineTotalMs) || 0) + elapsed;
        card.onlineSince = wasOnline && card.onlineSince ? card.onlineSince : new Date(timestamp).toISOString();
        card.lastSeenAt = new Date(timestamp).toISOString();
        await store.setJSON(cardKey, card);
        return json({ valid: true, state: 'active', expiresAt: card.expiresAt, serverTime: card.lastSeenAt });
      }

      if (action === 'activate') {
        const deviceId = validDeviceId(parsed.body.deviceId);
        const cardHash = hashCardKey(parsed.body.cardKey);
        if (!deviceId || !cardHash) return json({ message: '设备码或卡密格式无效。' }, 400);
        const cardKey = `cards/${cardHash}.json`;
        const card = await store.get(cardKey, { type: 'json' });
        if (!card) return json({ message: '卡密无效。' }, 404);
        if (card.status === 'revoked') return json({ message: '此卡密已被停用。' }, 409);
        if (card.status === 'expired') return json({ message: '此卡密已到期。' }, 410);
        if (card.status === 'active') {
          if (card.deviceId !== deviceId) return json({ message: '此卡密已绑定到其他设备。' }, 409);
          if (Date.parse(card.expiresAt) <= now()) {
            card.status = 'expired';
            await store.setJSON(cardKey, card);
            return json({ message: '此卡密已到期。' }, 410);
          }
          return json({ valid: true, expiresAt: card.expiresAt, message: '激活成功。' });
        }

        const bindingKey = `devices/${deviceId}.json`;
        const binding = await store.get(bindingKey, { type: 'json' });
        if (binding?.cardHash) {
          const previous = await store.get(`cards/${binding.cardHash}.json`, { type: 'json' });
          if (previous?.status === 'active' && Date.parse(previous.expiresAt) > now()) {
            return json({ message: '此设备已有有效授权。' }, 409);
          }
        }

        const activatedAt = new Date(now()).toISOString();
        const expiresAt = new Date(now() + card.durationDays * DAY_MS).toISOString();
        const updated = { ...card, status: 'active', deviceId, activatedAt, expiresAt };
        await store.setJSON(cardKey, updated);
        await store.setJSON(bindingKey, { cardHash, boundAt: activatedAt });
        return json({ valid: true, expiresAt, message: '激活成功。' });
      }

      if (action === 'issue') {
        const count = parsed.body.count;
        const durationDays = parsed.body.durationDays;
        if (!Number.isInteger(count) || count < 1 || count > 100 || !Number.isInteger(durationDays) || durationDays < 1 || durationDays > 3650) {
          return json({ message: '发卡数量或有效天数超出范围。' }, 400);
        }
        const keys = [];
        for (let index = 0; index < count; index += 1) {
          let cardKey = '', cardHash = '';
          for (let attempt = 0; attempt < 3; attempt += 1) {
            cardKey = generateCardKey(randomBytes);
            cardHash = hashCardKey(cardKey);
            if (!(await store.get(`cards/${cardHash}.json`, { type: 'json' }))) break;
            cardHash = '';
          }
          if (!cardHash) throw Error('Unable to allocate unique card key.');
          await store.setJSON(`cards/${cardHash}.json`, {
            status: 'unused',
            durationDays,
            issuedAt: new Date(now()).toISOString()
          });
          keys.push(cardKey);
        }
        return json({ keys, count: keys.length, durationDays });
      }

      if (action === 'list_cards') {
        const cursor = parsed.body.cursor;
        if (cursor !== undefined && (typeof cursor !== 'string' || cursor.length > 4096)) return json({ message: '分页标记无效。' }, 400);
        const page = await store.list({ prefix: 'cards/', paginate: false, ...(cursor ? { cursor } : {}) });
        const blobs = (page.blobs || []).filter(blob => /^cards\/[a-f0-9]{64}\.json$/i.test(blob.key));
        const cards = await Promise.all(blobs.map(async blob => {
          const key = blob.key.slice('cards/'.length, -'.json'.length).toLowerCase();
          const card = await store.get(blob.key, { type: 'json' });
          if (!card) return null;
          if (card.status === 'active' && Date.parse(card.expiresAt) <= now()) {
            card.status = 'expired';
            await store.setJSON(blob.key, card);
          }
          const lastSeenAt = typeof card.lastSeenAt === 'string' ? card.lastSeenAt : null;
          return {
            id: key,
            status: card.status,
            durationDays: card.durationDays,
            issuedAt: card.issuedAt || null,
            activatedAt: card.activatedAt || null,
            expiresAt: card.expiresAt || null,
            deviceId: card.deviceId || null,
            lastSeenAt,
            onlineSince: card.onlineSince || null,
            onlineTotalMs: Math.max(0, Number(card.onlineTotalMs) || 0),
            online: card.status === 'active' && !!lastSeenAt && now() >= Date.parse(lastSeenAt) && now() - Date.parse(lastSeenAt) <= ONLINE_WINDOW_MS
          };
        }));
        return json({ cards: cards.filter(Boolean), cursor: page.cursor || null, serverTime: new Date(now()).toISOString() });
      }

      const cardHash = hashCardKey(parsed.body.cardKey) || (typeof parsed.body.cardId === 'string' && /^[a-f0-9]{64}$/i.test(parsed.body.cardId) ? parsed.body.cardId.toLowerCase() : '');
      if (!cardHash) return json({ message: '卡密格式无效。' }, 400);
      const cardKey = `cards/${cardHash}.json`;
      const card = await store.get(cardKey, { type: 'json' });
      if (!card) return json({ message: '未找到此卡密。' }, 404);
      card.status = 'revoked';
      card.revokedAt = new Date(now()).toISOString();
      await store.setJSON(cardKey, card);
      return json({ ok: true });
    } catch (error) {
      console.error('License API storage operation failed:', error?.name || 'unknown');
      return json({ message: '授权服务暂时不可用，请稍后重试。' }, 503);
    }
  };
}

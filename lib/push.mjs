// 답변 알림을 브라우저의 푸시로 보낸다(웹 푸시: RFC 8030, 8291, 8292). 앱 화면이 닫혀 있어도 기기에 닿는다.
// 푸시는 브라우저를 만든 회사의 알림 서버(구글, 애플, 모질라, 마이크로소프트)를 거쳐 간다. 그 서버가 읽지 못하게
// 받는 브라우저만 풀 수 있는 암호로 싸서 보내고, 담는 것도 어느 대화인지(제목)뿐이다. 답변 내용은 보내지 않는다.
import { createECDH, createCipheriv, createHash, createPrivateKey, generateKeyPairSync, hkdfSync, randomBytes, sign } from 'node:crypto';

const b64 = (b) => Buffer.from(b).toString('base64url');
const raw = (s) => Buffer.from(String(s ?? ''), 'base64url');
export class PushError extends Error {}

// 알림을 보낼 수 있는 곳. 기기가 알려 준 주소로 이 컴퓨터가 요청을 보내게 되므로, 알려진 알림 서버가 아니면 받지 않는다
// (그러지 않으면 다른 기기가 이 컴퓨터를 시켜 집 안의 다른 주소로 요청을 보내게 할 수 있다).
const SERVICES = [/^fcm\.googleapis\.com$/, /^[a-z0-9-]+\.push\.apple\.com$/, /^[a-z0-9-]+\.push\.services\.mozilla\.com$/, /^[a-z0-9-]+\.notify\.windows\.com$/];
export const knownService = (url) => url.protocol === 'https:' && !url.port && !url.username && !url.password && SERVICES.some((r) => r.test(url.hostname));
// 알림 서버에 밝히는 보내는 쪽 연락처(RFC 8292의 sub). 쓰는 사람의 정보가 아니라 이 프로그램의 주소를 적는다.
const SUBJECT = 'https://github.com/DrunkenPoy/pocket-llm';
const TTL = 4 * 3600; // 기기가 꺼져 있으면 알림 서버가 이만큼만 맡아 둔다(초)

// 받는 브라우저만 풀 수 있게 싼다(RFC 8291, aes128gcm). sub: 브라우저가 준 공개 열쇠(p256dh)와 비밀값(auth).
// salt와 local은 시험에서 정해진 값으로 맞춰 볼 때만 준다.
export function encrypt(plain, sub, { salt = randomBytes(16), local = null } = {}) {
  const ecdh = createECDH('prime256v1');
  if (local) ecdh.setPrivateKey(local); else ecdh.generateKeys();
  const theirs = raw(sub.p256dh), ours = ecdh.getPublicKey();
  const ikm = hkdf(ecdh.computeSecret(theirs), raw(sub.auth), Buffer.concat([Buffer.from('WebPush: info\0'), theirs, ours]), 32);
  const key = hkdf(ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16), nonce = hkdf(ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12);
  const c = createCipheriv('aes-128-gcm', key, nonce);
  const sealed = Buffer.concat([c.update(Buffer.concat([Buffer.from(plain), Buffer.from([2])])), c.final(), c.getAuthTag()]); // 2: 마지막 조각 표시
  const head = Buffer.alloc(21); salt.copy(head, 0); head.writeUInt32BE(4096, 16); head[20] = ours.length;
  return Buffer.concat([head, ours, sealed]);
}
const hkdf = (ikm, salt, info, len) => Buffer.from(hkdfSync('sha256', ikm, salt, info, len));

// 알림 서버에 보내는 쪽이 누구인지 증명하는 표(RFC 8292). 받는 브라우저는 이 열쇠로 등록한 서버의 알림만 받는다.
export function vapidToken(privateKey, aud, subject, now = Date.now()) {
  const part = (o) => b64(JSON.stringify(o));
  const head = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({ aud, exp: Math.floor(now / 1000) + 12 * 3600, sub: subject })}`;
  return `${head}.${b64(sign('sha256', Buffer.from(head), { key: privateKey, dsaEncoding: 'ieee-p1363' }))}`;
}

function checked(device, sub, allowed) {
  if (typeof device !== 'string' || !/^[\w-]{8,64}$/.test(device)) throw new PushError('어느 기기인지 알 수 없습니다.');
  const endpoint = typeof sub?.endpoint === 'string' ? sub.endpoint : '';
  let url = null; try { url = new URL(endpoint); } catch { /* 아래에서 거절 */ }
  if (!url || endpoint.length > 2000 || !allowed(url)) throw new PushError('이 브라우저의 알림 서버로는 보낼 수 없습니다.');
  const p256dh = raw(sub.keys?.p256dh), auth = raw(sub.keys?.auth);
  try { if (p256dh.length !== 65 || auth.length !== 16) throw 0; const e = createECDH('prime256v1'); e.generateKeys(); e.computeSecret(p256dh); } // 곡선 위의 점인지도 본다
  catch { throw new PushError('알림을 받을 정보가 올바르지 않습니다.'); }
  return { device, endpoint, p256dh: b64(p256dh), auth: b64(auth), at: Date.now() };
}

// config: 설정을 읽고 쓰는 곳(DB의 settings 표). 서버의 열쇠와 기기들의 알림 주소를 여기에 둔다.
// send, allowed는 시험에서 가짜 알림 서버로 바꿔 끼운다.
export function createPush({ config, send = fetch, allowed = knownService, subject = SUBJECT, max = 20 }) {
  let keys = null;
  const mine = () => {
    if (keys) return keys;
    let jwk = null; try { jwk = JSON.parse(config.get('push.keys') ?? 'null'); } catch { /* 새로 만든다 */ }
    if (!jwk?.d || !jwk.x || !jwk.y) {
      const { d, x, y } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ format: 'jwk' });
      jwk = { d, x, y }; config.set('push.keys', JSON.stringify(jwk));
    }
    return keys = { private: createPrivateKey({ key: { kty: 'EC', crv: 'P-256', ...jwk }, format: 'jwk' }), public: b64(Buffer.concat([Buffer.from([4]), raw(jwk.x), raw(jwk.y)])) };
  };
  const list = () => { try { const v = JSON.parse(config.get('push.subs') ?? '[]'); return Array.isArray(v) ? v : []; } catch { return []; } };
  const save = (subs) => config.set('push.subs', JSON.stringify(subs));
  const tokens = new Map(); // 알림 서버마다 한 시간씩 다시 쓴다
  const token = (aud) => { const t = tokens.get(aud); if (t && Date.now() - t.at < 3600e3) return t.jwt; const jwt = vapidToken(mine().private, aud, subject); tokens.set(aud, { at: Date.now(), jwt }); return jwt; };

  return {
    publicKey: () => mine().public,
    has: (device) => list().some((s) => s.device === device),
    // 기기 하나에 주소 하나. 다시 등록하면 바꿔 넣고, 너무 많아지면 오래된 것부터 버린다.
    subscribe(device, sub) {
      const s = checked(device, sub, allowed);
      save([...list().filter((o) => o.device !== s.device && o.endpoint !== s.endpoint), s].slice(-max));
    },
    unsubscribe(device) { if (list().some((s) => s.device === device)) save(list().filter((s) => s.device !== device)); },
    // 그 기기에 알린다. 돌려주는 값: sent(알림 서버가 받음), none(등록한 적 없음), gone(기기가 알림을 끊음), failed(알림 서버에 닿지 못함)
    async notify(device, data) {
      const sub = list().find((s) => s.device === device);
      if (!sub) return 'none';
      const url = new URL(sub.endpoint);
      if (!allowed(url)) return 'failed';
      const topic = b64(createHash('sha256').update(String(data.conv ?? data.kind ?? '')).digest()).slice(0, 32); // 같은 대화의 알림은 새것 하나만 남게
      let res;
      try {
        res = await send(sub.endpoint, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000), body: encrypt(JSON.stringify(data), sub),
          headers: { 'content-encoding': 'aes128gcm', 'content-type': 'application/octet-stream', ttl: String(TTL), urgency: 'high', topic, authorization: `vapid t=${token(url.origin)}, k=${mine().public}` } });
        await res.arrayBuffer().catch(() => {});
      } catch (e) { console.error('[push] 알림 서버에 닿지 못했습니다:', e.cause?.code ?? e.name); return 'failed'; }
      if (res.status === 404 || res.status === 410) { save(list().filter((s) => s.endpoint !== sub.endpoint)); return 'gone'; }
      if (!res.ok) { console.error('[push] 알림 서버가 받지 않았습니다:', res.status); return 'failed'; }
      return 'sent';
    },
  };
}

// 별도 스레드에서 DB의 복사본을 만든다. 복사하는 동안에도 서버는 대화를 읽고 쓴다.
// VACUUM INTO는 쓰는 중인 DB에서도 온전한 한 시점의 복사본을 만들고, 내용이 같으면 파일도 글자 하나까지 같다.
import { parentPort, workerData } from 'node:worker_threads';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { chmodSync, createReadStream } from 'node:fs';

const hash = (file) => new Promise((resolve, reject) => {
  const h = createHash('sha256');
  createReadStream(file).on('data', (c) => h.update(c)).on('error', reject).on('end', () => resolve(h.digest('hex')));
});
const { dbPath, out, compare } = workerData;
const db = new DatabaseSync(dbPath, { readOnly: true });
try { db.prepare('VACUUM INTO ?').run(out); } finally { db.close(); }
// 복사본에는 대화가 그대로 들어 있다. 이 계정만 읽게 한다(권한이 없는 디스크에서는 아무 일도 하지 않는다).
try { chmodSync(out, 0o600); } catch {}
parentPort.postMessage({ same: !!compare && (await hash(out)) === (await hash(compare)) });

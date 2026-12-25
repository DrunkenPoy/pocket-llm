// 별도 스레드에서 파일을 하나씩 읽는다. 읽다가 멈추거나 메모리를 너무 쓰면 서버(files.mjs)가 이 스레드만 끝낸다.
import { parentPort, workerData } from 'node:worker_threads';
import { extractFile, FileError } from './extract.mjs';

const results = [];
for (const file of workerData.files) {
  try { results.push({ ok: true, ...(await extractFile(file, workerData.cap)) }); }
  catch (e) { results.push(e instanceof FileError ? { ok: false, error: e.message } : { ok: false, error: '파일을 읽는 중 오류가 났습니다.', detail: String(e?.stack ?? e) }); }
}
parentPort.postMessage(results);

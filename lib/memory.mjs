// 여유 메모리 읽기와, 모델이 지금 메모리에 들어갈지 어림하기.
import os from 'node:os';
import { execFile } from 'node:child_process';

// macOS는 빈 메모리를 거의 남겨 두지 않아서 os.freemem()은 늘 0에 가깝다.
// 커널이 계산하는 "압박 없이 쓸 수 있는 비율"(memory_pressure 명령이 보여주는 값)을 읽는다.
// 다른 운영체제에서는 모른다고 답한다(available: null). 윈도우와 리눅스에서는 모델이 그래픽 카드 메모리에 올라가는 일이 많아
// 시스템 메모리로는 들어갈지 판단할 수 없다. 모르면 화면은 메모리 안내를 하지 않고, 파일 분량은 문맥 길이로만 정한다.
export function readMemory() {
  const total = os.totalmem();
  if (process.platform !== 'darwin') return Promise.resolve({ total, available: null });
  return new Promise((resolve) => {
    execFile('/usr/sbin/sysctl', ['-n', 'kern.memorystatus_level'], { timeout: 1500 }, (err, out) => {
      const pct = err ? NaN : Number.parseInt(out, 10);
      resolve({ total, available: pct >= 0 && pct <= 100 ? Math.round(total * pct / 100) : null });
    });
  });
}

// 모델을 올리면 파일 크기보다 조금 더 쓴다 (측정: 20.2GB 파일이 22.2GB를 썼다).
export const neededFor = (size) => Math.round(size * 1.1);

// 결과: loaded | ok | tight | short | unknown
// 다른 모델은 먼저 내리므로, 지금 올라가 있는 모델이 쓰는 만큼은 비는 것으로 본다.
// 기준은 이 맥에서 본 사례다: 필요량의 78%가 비어 있을 때는 무리 없이 돌았고, 26%일 때는 3분 가까이 답이 없었다.
export function modelFit(model, memory, loaded) {
  if (loaded.some((l) => l.name === model.name)) return 'loaded';
  if (memory.available == null) return 'unknown';
  const room = memory.available + loaded.reduce((sum, l) => sum + l.size, 0);
  const need = neededFor(model.size);
  return room >= need ? 'ok' : room >= need * 0.7 ? 'tight' : 'short';
}

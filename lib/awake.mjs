// 답변을 만들거나 모델을 받는 동안 컴퓨터가 잠들지 않게 한다. 화면은 꺼져도 된다.
// 맥: caffeinate를 띄워 둔다(-w로 서버가 꺼지면 함께 끝난다). 윈도우: 설치 앱(desktop/windows)에 부탁한다. 그 밖에는 아무것도 하지 않는다.
// 노트북 덮개를 닫아서 드는 잠은 막지 못한다.
import { spawn } from 'node:child_process';

export function createAwake({ platform = process.platform, shell = null, run = spawn, pid = process.pid, linger = 20000, log = console.error } = {}) {
  let holds = 0, child = null, on = false, timer = null;

  function apply(want) {
    if (want === on) return;
    on = want;
    if (platform === 'darwin') {
      if (!want) { child?.kill(); child = null; return; }
      try {
        // 서버가 외장 드라이브에서 돌 수 있으므로, 드라이브를 건드리지 않게 자리를 /로 옮겨 띄운다.
        const c = child = run('/usr/bin/caffeinate', ['-i', '-w', String(pid)], { stdio: 'ignore', cwd: '/' });
        c.once('error', (e) => { log('[awake]', e.message); if (child === c) child = null; });
        c.once('exit', () => { if (child === c) { child = null; on = false; } });
        c.unref();
      } catch (e) { log('[awake]', e.message); child = null; }
    } else if (platform === 'win32' && shell) shell.send({ type: 'awake', on: want });
  }

  return {
    // 돌려주는 함수를 부르면 놓는다. 여럿이 잡고 있으면 마지막 하나가 놓을 때까지 유지하고, 잠깐 더 기다렸다가 푼다(답변이 잇달아 올 때 껐다 켰다 하지 않게).
    hold() {
      holds++; clearTimeout(timer); timer = null;
      apply(true);
      let done = false;
      return () => {
        if (done) return; done = true;
        if (--holds > 0) return;
        timer = setTimeout(() => { timer = null; apply(false); }, linger);
        timer.unref?.();
      };
    },
    active: () => on,
    close() { clearTimeout(timer); timer = null; holds = 0; apply(false); },
  };
}

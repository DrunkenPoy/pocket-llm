// 처음 설치했을 때의 준비 화면(AI 엔진과 모델 받기)과 휴대폰 연결 화면.
// 포켓LLM이 설치된 컴퓨터에서 직접 열었을 때만 쓴다. 다른 기기에서는 서버가 상태를 알려 주지 않으므로 나타나지 않는다.
const size = (n) => n >= 1e9 ? (n / 1e9).toFixed(1) + 'GB' : Math.round(n / 1e6) + 'MB';
const left = (s) => s < 60 ? '1분 안쪽' : s < 3600 ? `약 ${Math.round(s / 60)}분` : `약 ${Math.floor(s / 3600)}시간 ${Math.round(s % 3600 / 60)}분`;
const PHASE = { start: 'AI 엔진을 켜는 중', engine: 'AI 엔진 받는 중', unpack: 'AI 엔진 설치하는 중', model: 'AI 모델 받는 중', check: '받은 모델 확인하는 중' };

// QR 코드를 그린 그림. 어두운 화면에서도 읽히게 흰 바탕과 여백을 둔다.
export function qrCanvas(text) {
  const q = window.qrcode(0, 'M'); q.addData(text); q.make();
  const n = q.getModuleCount(), c = Object.assign(document.createElement('canvas'), { width: (n + 8) * 6, height: (n + 8) * 6, className: 'qr' }), g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.fillStyle = '#000';
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (q.isDark(y, x)) g.fillRect((x + 4) * 6, (y + 4) * 6, 6, 6);
  c.setAttribute('role', 'img'); c.setAttribute('aria-label', `${text} QR 코드`);
  return c;
}

// 앞말에 받침이 있는지에 따라 조사를 고른다: 맥을, PC를, 컴퓨터를
const josa = (word, a, b) => word + (word === '맥' ? a : b);

export function createSetupUI({ $, el, api, copy, report, host, onPlatform, onReady }) {
  const dlg = $('setup'), box = $('setupBody');
  let st = null, picked = null, page = null, timer = null, forced = false, speed = [], shown = '';
  const post = (what, body = {}) => api('/setup/' + what, { method: 'POST', body });
  const btn = (text, onclick, ghost) => el('button', { type: 'button', className: 'btn' + (ghost ? ' ghost' : ''), textContent: text, onclick });
  const link = (text, href) => el('a', { className: 'btn', href, target: '_blank', rel: 'noopener', textContent: text });
  const p = (text, className = '') => el('p', { className, textContent: text });
  const running = () => st?.task && !st.task.ok && !st.task.error;

  async function load() { try { st = await api('/setup'); onPlatform(st.platform); return true; } catch (e) { if (e.status === 403 || e.status === 404) st = null; else throw e; return false; } }
  function open(which) { page = which; shown = ''; speed = []; draw(); if (!dlg.open) dlg.showModal(); poll(); }
  function close() { page = null; clearTimeout(timer); if (dlg.open) dlg.close(); }
  dlg.addEventListener('cancel', (e) => { if (!$('setupClose').hidden) return; e.preventDefault(); }); // 준비가 끝나기 전에는 Esc로 닫히지 않는다
  dlg.addEventListener('close', () => { page = null; clearTimeout(timer); onReady(); });
  $('setupClose').onclick = close;
  function poll() {
    clearTimeout(timer);
    timer = setTimeout(async () => { try { await load(); if (page) draw(); } catch { /* 서버가 다시 켜지기를 기다린다 */ } if (page) poll(); }, 1000);
  }
  const act = (what, body) => async (e) => {
    const b = e?.currentTarget; if (b) b.disabled = true;
    try { st = await post(what, body); shown = ''; draw(); } catch (err) { say(err.message); if (b) b.disabled = false; }
  };
  const say = (msg) => { let n = box.querySelector('.setup-err'); if (!n) box.append(n = p('', 'setup-err')); n.setAttribute('role', 'alert'); n.textContent = msg; };
  // 바뀐 것이 없으면 다시 그리지 않는다(누르려던 버튼이 사라지거나 초점이 풀리지 않게).
  function paint(key, make) { if (key === shown) return false; shown = key; box.replaceChildren(...make().filter(Boolean)); return true; }

  function draw() {
    if (!st || !page) return;
    $('setupClose').hidden = page === 'model' && !st.installed && !forced;
    if (page === 'phone') drawPhone(); else drawModel();
  }

  /* ---------- AI 준비 ---------- */
  function drawModel() {
    const t = st.task, needEngine = !st.engine.ready && !st.engine.found;
    if (running()) {
      paint('run', () => [el('h1', { textContent: 'AI를 준비하고 있습니다' }), p('', 'setup-phase'), el('progress', { max: 1 }), p('', 'setup-sub'),
        p('이 창을 닫아도 계속 받습니다. 컴퓨터가 잠들면 멈췄다가, 깨어나면 이어서 받습니다.', 'hint'), el('div', { className: 'row' }, btn('그만 받기', act('cancel'), true))]);
      box.querySelector('.setup-phase').textContent = PHASE[t.phase] + (t.phase === 'model' && t.model ? ` (${title(t.model)})` : '');
      const bar = box.querySelector('progress'), known = t.total > 0;
      if (known) bar.value = Math.min(1, t.done / t.total); else bar.removeAttribute('value');
      bar.setAttribute('aria-label', PHASE[t.phase]);
      box.querySelector('.setup-sub').textContent = known ? `${size(t.done)} / ${size(t.total)}${eta(t)}` : '잠시만 기다려 주세요.';
      $('setupClose').hidden = false;
      return;
    }
    if (t?.ok) {
      paint(`done ${st.autostart?.on}`, () => [el('h1', { textContent: '준비가 끝났습니다' }), p(`이제 ${host()}에서 AI와 대화할 수 있습니다. 대화는 이 ${host()} 밖으로 나가지 않습니다.`),
        el('div', { className: 'row' }, btn('대화 시작', async () => { await post('cancel').catch(() => {}); close(); }),
          st.link ? btn('휴대폰 연결하기', async () => { await post('cancel').catch(() => {}); open('phone'); }, true) : null), auto()]);
      return;
    }
    if (needEngine && !st.engine.installable) {
      paint('no-engine', () => [el('h1', { textContent: 'Ollama가 필요합니다' }), p('AI 모델을 돌리는 프로그램입니다. 설치하고 켜면 이 화면이 다음 단계로 넘어갑니다.'), el('div', { className: 'row' }, link('Ollama 받기', 'https://ollama.com/download'))]);
      return;
    }
    const first = !st.installed;
    picked ??= (st.catalog.find((m) => m.recommended && !m.installed) ?? st.catalog.find((m) => !m.installed) ?? st.catalog[0]).name;
    const cost = () => { const m = st.catalog.find((x) => x.name === picked); return `${m && !m.installed ? `받는 크기 ${size(m.size + (needEngine ? st.engine.size : 0))}. ` : ''}한 번만 받으면 되고, 그 뒤에는 인터넷 없이도 대화할 수 있습니다.`; };
    paint(`pick ${t?.error ?? ''} ${needEngine} ${st.catalog.map((m) => +m.installed).join('')} ${st.engine.update} ${st.autostart?.on}`, () => {
      const sub = p(cost(), 'hint');
      const list = el('div', { className: 'pick', role: 'radiogroup', ariaLabel: 'AI 모델' }, ...st.catalog.map((m) => {
        const radio = el('input', { type: 'radio', name: 'model', value: m.name, checked: m.name === picked, disabled: m.installed, onchange: () => { picked = m.name; sub.textContent = cost(); } });
        const tag = m.installed ? '받음' : m.recommended ? '추천' : '';
        return el('label', { className: 'pick-row' }, radio, el('span', {}, el('b', {}, m.title, tag ? el('i', { textContent: tag }) : null), el('small', { textContent: `${m.note} · ${size(m.size)}${m.heavy ? ` · 이 ${host()}에는 무거울 수 있음` : ''}` })));
      }));
      const all = st.catalog.every((m) => m.installed);
      const more = el('details', { open: !first }, el('summary', { textContent: first ? '다른 모델 고르기' : 'AI 모델' }), list);
      return [el('h1', { textContent: first ? '포켓LLM을 준비합니다' : '모델 받기' }),
        p(first ? `이 ${host()}에서 돌아갈 AI를 받습니다. 버튼 한 번이면 됩니다.` : '받을 모델을 고르세요. 여러 개를 받아 두고 바꿔 가며 쓸 수 있습니다.'),
        all ? null : el('div', { className: 'row' }, btn(t?.error ? '다시 받기' : first ? '시작하기' : '받기', (e) => act('start', { model: picked })(e))),
        t?.error ? el('p', { className: 'setup-err', textContent: t.error, role: 'alert' }) : null, all ? null : sub, more,
        st.engine.update ? el('div', { className: 'row' }, btn('AI 엔진 업데이트', act('start', { engineOnly: true }), true)) : null, first ? auto() : null];
    });
  }
  const title = (name) => st.catalog.find((m) => m.name === name)?.title ?? name;
  function eta(t) {
    const now = Date.now(), last = speed.at(-1);
    if (last && (last.phase !== t.phase || t.done < last.done)) speed = [];
    speed.push({ at: now, done: t.done, phase: t.phase });
    if (speed.length > 20) speed.shift();
    const a = speed[0], dt = (now - a.at) / 1000, rate = dt > 4 ? (t.done - a.done) / dt : 0;
    return rate > 0 ? `, ${left((t.total - t.done) / rate)} 남음` : '';
  }

  // 컴퓨터를 켜면 자동으로 켜기. 설치 앱은 처음 켤 때 켜 두고, 여기서 끌 수 있다(앱 아이콘의 메뉴에도 있다).
  const auto = () => st.autostart && el('label', { className: 'check' }, el('input', { type: 'checkbox', checked: st.autostart.on, onchange: (e) => post('autostart', { on: e.target.checked }).catch(report) }),
    el('span', {}, el('b', { textContent: `${josa(host(), '을', '를')} 켜면 포켓LLM도 자동으로 켜기` }), el('small', { textContent: `${josa(host(), '이', '가')} 켜져 있고 잠들지 않아야 휴대폰에서 쓸 수 있습니다. 로그인한 뒤에 켜집니다.` })));

  /* ---------- 휴대폰 연결 ---------- */
  function drawPhone() {
    const l = st.link;
    if (!l) return close();
    const head = el('h1', { textContent: '휴대폰 연결' });
    const off = () => el('div', { className: 'row' }, btn('연결 끄기', act('link', { on: false }), true), btn('다른 계정으로 바꾸기', act('link', { logout: true }), true));
    const wait = (text) => [head, p(text), el('progress', {}), off()];
    paint(['phone', l.on, l.state, l.url, l.user, l.error, st.autostart?.on].join(' '), () => {
      if (!l.on) return [head, p(`집 밖에서도 휴대폰으로 이 ${host()}의 AI를 쓸 수 있게 합니다. 내 기기끼리만 이어 주는 무료 서비스 Tailscale을 씁니다. 인터넷에 공개되지 않습니다.`), p('방화벽이 물어보면 허용을 눌러 주세요.', 'hint'), el('div', { className: 'row' }, btn('연결 시작', act('link', { on: true })))];
      if (l.state === 'login') return [head, p('Tailscale에 로그인하세요. 구글, 애플, 마이크로소프트 계정으로 바로 만들 수 있습니다. 로그인하고 돌아오면 다음 단계로 넘어갑니다.'), el('div', { className: 'row' }, link('Tailscale 로그인', l.url)), off()];
      if (l.state === 'https') return [head, p('마지막으로 암호화 연결(HTTPS)을 켜 주세요. 열리는 화면에서 켜기(Enable)를 누르면 됩니다. 계정마다 한 번만 하면 됩니다.'), el('div', { className: 'row' }, link('암호화 연결 켜기', l.url)), off()];
      if (l.state === 'approval') return [head, p(`Tailscale 관리자가 이 ${josa(host(), '을', '를')} 승인해야 합니다. 직접 관리한다면 기기 목록에서 승인(Approve)해 주세요.`), el('div', { className: 'row' }, link('기기 목록 열기', l.url)), off()];
      if (l.state === 'cert') return wait('보안 인증서를 받고 있습니다. 1분쯤 걸릴 수 있습니다.');
      if (l.state === 'error') return wait(`연결하지 못해 다시 시도하고 있습니다. (${l.error})`);
      if (l.state !== 'ready') return wait('연결을 준비하고 있습니다.');
      return [head, el('ol', { className: 'phone-steps' },
        el('li', {}, qr('https://tailscale.com/download'), el('div', {}, el('b', { textContent: '1. 휴대폰에 Tailscale 앱 설치하기' }), p(`휴대폰 카메라로 QR 코드를 찍어 앱을 받고, 같은 계정${l.user ? `(${l.user})` : ''}으로 로그인한 뒤 연결을 켜세요.`))),
        el('li', {}, qr(l.url), el('div', {}, el('b', { textContent: '2. 포켓LLM 열기' }), p("이 QR 코드를 찍으면 포켓LLM이 열립니다. 열린 화면의 '홈 화면에 추가해서 앱처럼 쓰기'를 누르면 앱으로 설치할 수 있습니다."), el('div', { className: 'addr', textContent: l.url }), btn('주소 복사', (e) => copy(l.url, e.currentTarget), true)))), auto(), off()];
    });
  }
  const qr = qrCanvas;

  return {
    // 앱을 열 때: 준비가 덜 됐으면 준비 화면을 띄운다. 준비 화면이 필요했으면 true.
    async check() {
      if (!(await load())) return false;
      $('getModelBtn').hidden = false;
      if ((st.engine.ready && st.installed) || !(st.engine.installable || st.engine.ready)) { if (running()) open('model'); return running(); }
      // 설치된 엔진이 막 켜지는 중이면 잠깐 기다렸다가 다시 본다.
      if (!st.engine.ready && st.engine.found) { for (let i = 0; i < 15 && !st.engine.ready; i++) { await new Promise((r) => setTimeout(r, 1000)); await load(); } if (st.engine.ready && st.installed) return false; }
      open('model'); return true;
    },
    get local() { return !!st; },
    models: async () => { await load(); forced = true; picked = null; if (st?.task?.ok) { st = await post('cancel'); } open('model'); },
    phone: async () => { await load(); open('phone'); },
  };
}

// 수식 찾기: 답변 글에서 $…$, $$…$$, \(…\), \[…\] 를 마크다운보다 먼저 떼어 낸다.
// 떼어 내지 않으면 수식 안의 _ 나 * 가 기울임으로 바뀌고 \\ 가 사라진다.
// 여기서는 자리만 표시해 두고(<span class="tex" data-tex="…">), 그리는 일(KaTeX)은 app.js가 위험한 HTML을 걸러 낸 뒤에 한다.
const esc = (s) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// 글 하나를 그릴 때마다 다시 정한다(prepareMath).
// on: 수식 표시가 하나라도 있는지. 없으면 아무 일도 하지 않는다.
// budget: 수식을 찾느라 훑어볼 수 있는 글자 수. 닫히지 않은 여는 표시가 수만 개 들어 있는 글에서도 금방 끝나게 하는 안전장치다.
// fails: 줄 첫머리의 여는 표시가 수식이 되지 못한 횟수. 많아지면 문단을 끊어 보는 일을 그만둔다
// (marked는 끊었다가 다시 잇는 일을 되풀이하면 글 길이의 제곱만큼 느려진다).
const state = { on: false, budget: 0, fails: 0 };
export function prepareMath(text) {
  state.on = /\$|\\[(\[]/.test(text);
  state.budget = 20e6 + 100 * text.length;
  state.fails = 0;
}

function closed(src, mark, display) {
  const i = src.indexOf(mark, 2);
  state.budget -= i < 0 ? src.length : i;
  if (i < 0) return;
  const tex = src.slice(2, i);
  // 빈 줄을 건너뛰는 수식은 없다. 닫히지 않은 표시가 뒤쪽 문단까지 삼키지 않게 한다.
  if (!tex.trim() || /\n[ \t]*\n/.test(tex)) return;
  return { raw: src.slice(0, i + mark.length), tex: tex.trim(), display };
}
function mathAt(src) {
  if (!state.on || state.budget <= 0) return;
  if (src.startsWith('$$')) return closed(src, '$$', true);
  if (src.startsWith('\\[')) return closed(src, '\\]', true);
  if (src.startsWith('\\(')) return closed(src, '\\)', false);
  if (src[0] !== '$') return;
  // 금액($5)을 수식으로 잘못 보지 않게: 여는 $ 바로 뒤와 닫는 $ 바로 앞은 빈칸이 아니어야 하고,
  // 닫는 $ 바로 뒤에 숫자가 오면 안 되며, 한 줄 안에서 끝나야 한다.
  const m = /^\$(?!\s)((?:\\[^\n]|[^\\$\n])+?)\$(?!\d)/.exec(src);
  state.budget -= m ? m[0].length : 16;
  if (!m || /\s$/.test(m[1])) return;
  return { raw: m[0], tex: m[1], display: false };
}
const html = (tag) => (t) => `<${tag} class="tex${t.display ? ' block' : ''}" data-tex="${esc(t.tex)}">${esc(t.source)}</${tag}>`;

// marked.use(mathMarkdown)으로 쓴다.
export const mathMarkdown = { extensions: [
  { // 줄 첫머리에서 시작해 따로 서 있는 수식. 안의 줄이 "- "나 "1."로 시작해도 목록으로 바뀌지 않게 문단보다 먼저 떼어 낸다.
    name: 'mathBlock', level: 'block',
    start(src) {
      if (!state.on || state.budget <= 0 || state.fails > 200) return;
      let best = -1;
      for (const mark of ['$$', '\\[']) {
        for (let i = src.indexOf(mark); i >= 0 && (best < 0 || i < best); i = src.indexOf(mark, i + 2)) {
          const line = src.lastIndexOf('\n', i) + 1;
          if (i - line <= 3 && !src.slice(line, i).trim()) { best = line; break; }
        }
      }
      state.budget -= best < 0 ? src.length : best;
      return best < 0 ? undefined : best;
    },
    tokenizer(src) {
      const lead = /^ {0,3}(?=\$\$|\\\[)/.exec(src)?.[0].length;
      if (lead === undefined) return;
      const found = mathAt(src.slice(lead));
      const rest = found && /^[ \t]*(?:\n+|$)/.exec(src.slice(lead + found.raw.length)); // 닫은 뒤에 같은 줄에 글이 더 있으면 문단 안의 수식이다
      if (!rest) { state.fails++; return; }
      return { type: 'mathBlock', raw: src.slice(0, lead + found.raw.length + rest[0].length), tex: found.tex, display: true, source: found.raw };
    },
    renderer: html('div'),
  },
  { // 문장 안의 수식
    name: 'mathInline', level: 'inline',
    // \( 와 \[ 는 marked가 역슬래시 앞에서 스스로 멈추므로 $ 만 알려 주면 된다.
    start(src) {
      if (!state.on || state.budget <= 0) return;
      const i = src.indexOf('$');
      state.budget -= (i < 0 ? src.length : i) + 1;
      return i < 0 ? undefined : i;
    },
    tokenizer(src) {
      const found = mathAt(src);
      return found && { type: 'mathInline', raw: found.raw, tex: found.tex, display: found.display, source: found.raw };
    },
    renderer: html('span'),
  },
] };

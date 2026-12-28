import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { chmodSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

// 찾은 낱말 둘레의 글을 조금 잘라 준다. 화면에서 낱말을 굵게 보이게 하려고 앞, 낱말, 뒤로 나눈다.
function snippet(text, words) {
  const low = text.toLowerCase();
  let at = -1, word = '';
  for (const w of words) { const i = low.indexOf(w); if (i >= 0 && (at < 0 || i < at)) { at = i; word = w; } }
  const flat = (t) => t.replace(/\s+/g, ' ');
  if (at < 0) return { before: flat(text.slice(0, 90)).trim(), match: '', after: '' };
  const from = Math.max(0, at - 24), end = at + word.length;
  return { before: (from > 0 ? '…' : '') + flat(text.slice(from, at)).trimStart(), match: flat(text.slice(at, end)), after: flat(text.slice(end, end + 70)).trimEnd() + (text.length > end + 70 ? '…' : '') };
}

export function openStore(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path);
  // 대화가 든 파일은 이 계정만 읽게 한다. 예전 버전이 만든 파일도 여기서 고친다(윈도우와 권한이 없는 디스크는 그대로 둔다).
  if (path !== ':memory:' && process.platform !== 'win32') for (const f of [path, path + '-wal', path + '-shm']) { try { chmodSync(f, 0o600); } catch {} }
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS conversations (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, model TEXT NOT NULL,
      think TEXT NOT NULL, web_search INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, leaf_id TEXT
    );
    CREATE TABLE IF NOT EXISTS messages (
      seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL,
      conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      role TEXT NOT NULL, content TEXT NOT NULL DEFAULT '', thinking TEXT NOT NULL DEFAULT '',
      sources TEXT NOT NULL DEFAULT '[]', model TEXT, status TEXT NOT NULL DEFAULT 'done',
      error TEXT, stats TEXT, created_at INTEGER NOT NULL, parent_id TEXT
    );
    CREATE INDEX IF NOT EXISTS messages_conv ON messages(conversation_id, seq);
    CREATE TABLE IF NOT EXISTS images (
      id TEXT PRIMARY KEY, message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
      mime TEXT NOT NULL, data BLOB NOT NULL
    );
    CREATE INDEX IF NOT EXISTS images_msg ON images(message_id);
    -- 첨부 파일은 원본이 아니라 읽어 낸 글자를 저장한다. used: 모델에 실제로 넣는 글자 수
    CREATE TABLE IF NOT EXISTS files (
      id TEXT PRIMARY KEY, message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
      name TEXT NOT NULL, kind TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '', size INTEGER NOT NULL,
      chars INTEGER NOT NULL, tokens INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0, text TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS files_msg ON files(message_id);
    -- 모든 기기가 함께 쓰는 설정(내 지시문)
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `);
  // 대화는 나무 모양이다. 질문을 고쳐 보내거나 답변을 다시 만들면 같은 부모(parent_id) 아래에 새 가지가 생기고 예전 것은 남는다.
  // 지금 보고 있는 가지의 끝은 conversations.leaf_id에 적어 둔다.
  // 이 구조가 생기기 전에 만든 DB는 메시지가 한 줄로 이어져 있으므로, 바로 앞 메시지를 부모로 삼는다.
  if (!db.prepare('PRAGMA table_info(messages)').all().some((c) => c.name === 'parent_id')) {
    db.exec('BEGIN');
    try {
      db.exec(`
        ALTER TABLE messages ADD COLUMN parent_id TEXT;
        UPDATE messages SET parent_id = (SELECT p.id FROM messages p WHERE p.conversation_id = messages.conversation_id AND p.seq < messages.seq ORDER BY p.seq DESC LIMIT 1);
        ALTER TABLE conversations ADD COLUMN leaf_id TEXT;
      `);
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
  }
  db.exec('CREATE INDEX IF NOT EXISTS messages_parent ON messages(conversation_id, parent_id, seq)');
  // 생성 도중 서버가 꺼졌다면 그때까지의 답변을 남기고 중단으로 표시한다.
  db.prepare(`UPDATE messages SET status='error', error='서버가 다시 시작되어 답변이 중단되었습니다.' WHERE status='streaming'`).run();

  const q = (sql) => db.prepare(sql);
  const s = {
    listConv: q('SELECT * FROM conversations ORDER BY updated_at DESC'),
    getConv: q('SELECT * FROM conversations WHERE id=?'),
    addConv: q('INSERT INTO conversations (id,title,model,think,web_search,created_at,updated_at) VALUES (?,?,?,?,?,?,?)'),
    updConv: q('UPDATE conversations SET title=?, model=?, think=?, web_search=?, updated_at=? WHERE id=?'),
    setLeaf: q('UPDATE conversations SET leaf_id=? WHERE id=?'),
    delConv: q('DELETE FROM conversations WHERE id=?'),
    msgs: q('SELECT * FROM messages WHERE conversation_id=? ORDER BY seq'),
    getMsg: q('SELECT * FROM messages WHERE id=?'),
    versions: q('SELECT id FROM messages WHERE conversation_id=? AND parent_id IS ? ORDER BY seq'),
    addMsg: q('INSERT INTO messages (id,conversation_id,parent_id,role,content,model,status,created_at) VALUES (?,?,?,?,?,?,?,?)'),
    updMsg: q('UPDATE messages SET content=?, thinking=?, sources=?, status=?, error=?, stats=? WHERE id=?'),
    delMsg: q('DELETE FROM messages WHERE id=?'),
    addImg: q('INSERT INTO images VALUES (?,?,?,?)'),
    copyImg: q('INSERT INTO images SELECT ?, ?, mime, data FROM images WHERE id=?'),
    imgIds: q('SELECT id FROM images WHERE message_id=? ORDER BY rowid'),
    imgData: q('SELECT data FROM images WHERE message_id=? ORDER BY rowid'),
    getImg: q('SELECT mime, data FROM images WHERE id=?'),
    addFile: q('INSERT INTO files (id,message_id,name,kind,detail,size,chars,tokens,text) VALUES (?,?,?,?,?,?,?,?,?)'),
    copyFile: q('INSERT INTO files (id,message_id,name,kind,detail,size,chars,tokens,used,text) SELECT ?,?,name,kind,detail,size,chars,tokens,used,text FROM files WHERE id=?'),
    fileMeta: q('SELECT id,name,kind,detail,size,chars,tokens,used FROM files WHERE message_id=? ORDER BY rowid'),
    fileFull: q('SELECT id,name,kind,detail,size,chars,tokens,used,text FROM files WHERE message_id=? ORDER BY rowid'),
    getFile: q('SELECT id,name,kind,detail,size,chars,tokens,used,text FROM files WHERE id=?'),
    setUsed: q('UPDATE files SET used=? WHERE id=?'),
    getSetting: q('SELECT value FROM settings WHERE key=?'),
    setSetting: q('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value'),
  };
  const conv = (r) => r && {
    id: r.id, title: r.title, model: r.model, think: JSON.parse(r.think),
    webSearch: !!r.web_search, createdAt: r.created_at, updatedAt: r.updated_at,
  };
  const msg = (r) => r && {
    id: r.id, conversationId: r.conversation_id, role: r.role, content: r.content, thinking: r.thinking,
    sources: JSON.parse(r.sources), model: r.model, status: r.status, error: r.error,
    stats: r.stats ? JSON.parse(r.stats) : null, createdAt: r.created_at,
    // versions: 같은 자리에 있는 메시지들(고쳐 보낸 질문, 다시 만든 답변)을 만든 순서대로. 하나뿐이면 자기 자신만 있다.
    parentId: r.parent_id, versions: s.versions.all(r.conversation_id, r.parent_id).map((v) => v.id),
    images: s.imgIds.all(r.id).map((i) => i.id),
    files: s.fileMeta.all(r.id).map((f) => ({ ...f })),
  };

  // 보고 있는 가지: 끝(end)에서 부모를 따라 올라간다. 끝을 주지 않으면 대화에 적어 둔 끝, 그것도 없으면 가장 최근 메시지에서 시작한다.
  function branch(cid, endId) {
    const rows = s.msgs.all(cid), byId = new Map(rows.map((r) => [r.id, r]));
    const out = [], seen = new Set();
    for (let r = byId.get(endId ?? s.getConv.get(cid)?.leaf_id) ?? rows.at(-1); r && !seen.has(r.id); r = byId.get(r.parent_id)) { seen.add(r.id); out.unshift(r); }
    return out;
  }

  // 대화 검색. 빈칸으로 나눈 낱말이 모두 들어 있는 대화를 찾는다: 제목, 그리고 지금 보이는 가지의 질문과 답변.
  // (고치기 전의 질문이나 다시 만들기 전의 답변은 찾지 않는다. 찾아도 열었을 때 보이지 않기 때문이다.)
  const like = (w) => '%' + w.replace(/[\\%_]/g, '\\$&') + '%';
  function search(query, limit = 30) {
    const words = [...new Set(String(query).toLowerCase().split(/\s+/).filter(Boolean))].slice(0, 5).map((w) => w.slice(0, 50));
    if (!words.length) return [];
    const all = (col) => words.map(() => `${col} LIKE ? ESCAPE '\\'`).join(' AND '), args = words.map(like);
    const found = new Map(); // 대화 id -> { 가장 최근에 맞은 메시지, 맞은 메시지 수 }
    for (const r of db.prepare(`
      WITH RECURSIVE path(id, parent_id) AS (
        SELECT m.id, m.parent_id FROM conversations c JOIN messages m
          ON m.id = COALESCE(c.leaf_id, (SELECT id FROM messages WHERE conversation_id = c.id ORDER BY seq DESC LIMIT 1))
        UNION SELECT m.id, m.parent_id FROM messages m JOIN path p ON m.id = p.parent_id
      )
      SELECT id, conversation_id, role, content FROM messages WHERE id IN (SELECT id FROM path) AND ${all('content')} ORDER BY seq DESC`).all(...args)) {
      const f = found.get(r.conversation_id);
      if (f) f.hits++; else found.set(r.conversation_id, { hits: 1, messageId: r.id, role: r.role, content: r.content });
    }
    const byTitle = new Set(db.prepare(`SELECT id FROM conversations WHERE ${all('title')}`).all(...args).map((r) => r.id));
    return s.listConv.all().filter((c) => found.has(c.id) || byTitle.has(c.id)).slice(0, limit).map((c) => {
      const f = found.get(c.id);
      return { id: c.id, title: c.title, updatedAt: c.updated_at, hits: f?.hits ?? 0, messageId: f?.messageId ?? null, role: f?.role ?? null, snippet: f ? snippet(f.content, words) : null };
    });
  }

  return {
    listConversations: () => s.listConv.all().map(conv),
    getConversation: (id) => conv(s.getConv.get(id)),
    createConversation({ title, model, think, webSearch }) {
      const id = randomUUID(), now = Date.now();
      s.addConv.run(id, title, model, JSON.stringify(think), webSearch ? 1 : 0, now, now);
      return this.getConversation(id);
    },
    updateConversation(id, patch, { touch = false } = {}) {
      const c = { ...this.getConversation(id), ...patch };
      s.updConv.run(c.title, c.model, JSON.stringify(c.think), c.webSearch ? 1 : 0, touch ? Date.now() : c.updatedAt, id);
      return this.getConversation(id);
    },
    deleteConversation: (id) => s.delConv.run(id).changes > 0,
    // 지금 보고 있는 가지의 메시지만 처음부터 차례로 준다. endId를 주면 그 메시지에서 끝나는 가지를 준다.
    listMessages: (cid, endId) => branch(cid, endId).map(msg),
    setLeaf: (cid, id) => s.setLeaf.run(id, cid),
    // 다른 버전을 고르면 그 아래로는 가장 최근에 만든 가지를 따라 내려간다.
    selectVersion(cid, id) {
      const rows = s.msgs.all(cid);
      let r = rows.find((x) => x.id === id);
      if (!r) return false;
      for (let kid; (kid = rows.findLast((x) => x.parent_id === r.id)); ) r = kid;
      s.setLeaf.run(r.id, cid);
      return true;
    },
    getMessage: (id) => msg(s.getMsg.get(id)),
    // copyFrom: 질문을 고쳐 보낼 때, 원래 질문에 붙어 있던 사진과 파일을 새 메시지에도 붙인다.
    addMessage({ conversationId, parentId = null, role, content = '', model = null, status = 'done', images = [], files = [], copyFrom = null }) {
      const id = randomUUID();
      db.exec('BEGIN');
      try {
        s.addMsg.run(id, conversationId, parentId, role, content, model, status, Date.now());
        for (const im of images) s.addImg.run(randomUUID(), id, im.mime, im.data);
        for (const f of files) s.addFile.run(randomUUID(), id, f.name, f.kind, f.detail, f.size, f.chars, f.tokens, f.text);
        if (copyFrom) {
          for (const im of s.imgIds.all(copyFrom)) s.copyImg.run(randomUUID(), id, im.id);
          for (const f of s.fileMeta.all(copyFrom)) s.copyFile.run(randomUUID(), id, f.id);
        }
        db.exec('COMMIT');
      } catch (e) { db.exec('ROLLBACK'); throw e; }
      return this.getMessage(id);
    },
    saveMessage: (m) => s.updMsg.run(m.content, m.thinking, JSON.stringify(m.sources), m.status, m.error ?? null, m.stats ? JSON.stringify(m.stats) : null, m.id),
    deleteMessage: (id) => s.delMsg.run(id),
    imagesBase64: (mid) => s.imgData.all(mid).map((r) => Buffer.from(r.data).toString('base64')),
    getImage: (id) => s.getImg.get(id),
    filesOf: (mid) => s.fileFull.all(mid),
    getFile: (id) => s.getFile.get(id),
    fileText: (id) => s.getFile.get(id)?.text ?? '',
    setFileUsed: (id, used) => s.setUsed.run(used, id),
    getSetting: (key) => s.getSetting.get(key)?.value ?? null,
    setSetting: (key, value) => { s.setSetting.run(key, String(value)); },
    search,
    close: () => db.close(),
  };
}

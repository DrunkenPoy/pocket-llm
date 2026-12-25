import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export function openStore(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS conversations (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, model TEXT NOT NULL,
      think TEXT NOT NULL, web_search INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS messages (
      seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL,
      conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      role TEXT NOT NULL, content TEXT NOT NULL DEFAULT '', thinking TEXT NOT NULL DEFAULT '',
      sources TEXT NOT NULL DEFAULT '[]', model TEXT, status TEXT NOT NULL DEFAULT 'done',
      error TEXT, stats TEXT, created_at INTEGER NOT NULL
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
  `);
  // 생성 도중 서버가 꺼졌다면 그때까지의 답변을 남기고 중단으로 표시한다.
  db.prepare(`UPDATE messages SET status='error', error='서버가 다시 시작되어 답변이 중단되었습니다.' WHERE status='streaming'`).run();

  const q = (sql) => db.prepare(sql);
  const s = {
    listConv: q('SELECT * FROM conversations ORDER BY updated_at DESC'),
    getConv: q('SELECT * FROM conversations WHERE id=?'),
    addConv: q('INSERT INTO conversations VALUES (?,?,?,?,?,?,?)'),
    updConv: q('UPDATE conversations SET title=?, model=?, think=?, web_search=?, updated_at=? WHERE id=?'),
    delConv: q('DELETE FROM conversations WHERE id=?'),
    msgs: q('SELECT * FROM messages WHERE conversation_id=? ORDER BY seq'),
    getMsg: q('SELECT * FROM messages WHERE id=?'),
    addMsg: q('INSERT INTO messages (id,conversation_id,role,content,model,status,created_at) VALUES (?,?,?,?,?,?,?)'),
    updMsg: q('UPDATE messages SET content=?, thinking=?, sources=?, status=?, error=?, stats=? WHERE id=?'),
    delMsg: q('DELETE FROM messages WHERE id=?'),
    addImg: q('INSERT INTO images VALUES (?,?,?,?)'),
    imgIds: q('SELECT id FROM images WHERE message_id=? ORDER BY rowid'),
    imgData: q('SELECT data FROM images WHERE message_id=? ORDER BY rowid'),
    getImg: q('SELECT mime, data FROM images WHERE id=?'),
    addFile: q('INSERT INTO files (id,message_id,name,kind,detail,size,chars,tokens,text) VALUES (?,?,?,?,?,?,?,?,?)'),
    fileMeta: q('SELECT id,name,kind,detail,size,chars,tokens,used FROM files WHERE message_id=? ORDER BY rowid'),
    fileFull: q('SELECT id,name,kind,detail,size,chars,tokens,used,text FROM files WHERE message_id=? ORDER BY rowid'),
    getFile: q('SELECT id,name,kind,detail,size,chars,tokens,used,text FROM files WHERE id=?'),
    setUsed: q('UPDATE files SET used=? WHERE id=?'),
  };
  const conv = (r) => r && {
    id: r.id, title: r.title, model: r.model, think: JSON.parse(r.think),
    webSearch: !!r.web_search, createdAt: r.created_at, updatedAt: r.updated_at,
  };
  const msg = (r) => r && {
    id: r.id, conversationId: r.conversation_id, role: r.role, content: r.content, thinking: r.thinking,
    sources: JSON.parse(r.sources), model: r.model, status: r.status, error: r.error,
    stats: r.stats ? JSON.parse(r.stats) : null, createdAt: r.created_at,
    images: s.imgIds.all(r.id).map((i) => i.id),
    files: s.fileMeta.all(r.id).map((f) => ({ ...f })),
  };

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
    listMessages: (cid) => s.msgs.all(cid).map(msg),
    getMessage: (id) => msg(s.getMsg.get(id)),
    addMessage({ conversationId, role, content = '', model = null, status = 'done', images = [], files = [] }) {
      const id = randomUUID();
      db.exec('BEGIN');
      try {
        s.addMsg.run(id, conversationId, role, content, model, status, Date.now());
        for (const im of images) s.addImg.run(randomUUID(), id, im.mime, im.data);
        for (const f of files) s.addFile.run(randomUUID(), id, f.name, f.kind, f.detail, f.size, f.chars, f.tokens, f.text);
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
    close: () => db.close(),
  };
}

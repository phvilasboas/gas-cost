const crypto = require('node:crypto');

function normalizeEmail(value) {
  if (typeof value !== 'string') throw new Error('Informe um e-mail válido.');
  const email = value.trim().toLowerCase();
  if (email.length > 254 || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email)) throw new Error('Informe um e-mail válido.');
  return email;
}

class BetaStore {
  constructor(db, emails = '', maxUsers = 100) {
    this.db = db;
    db.exec(`CREATE TABLE IF NOT EXISTS beta_settings (id INTEGER PRIMARY KEY CHECK(id=1), paused INTEGER NOT NULL, max_users INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS beta_invites (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL,
      claimed_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL);`);
    db.exec('BEGIN IMMEDIATE');
    try {
      if (!db.prepare('SELECT 1 FROM beta_settings WHERE id=1').get()) {
        const limit = Number(maxUsers);
        db.prepare('INSERT INTO beta_settings VALUES (1,0,?)').run(Number.isInteger(limit) && limit > 0 && limit <= 100000 ? limit : 100);
        for (const value of new Set(emails.split(',').map(s=>s.trim().toLowerCase()).filter(Boolean))) {
          const email = normalizeEmail(value);
          const registered = db.prepare('SELECT user_id FROM google_identities WHERE email=?').get(email);
          db.prepare('INSERT INTO beta_invites VALUES (?,?,?,?)').run(crypto.randomUUID(),email,Date.now(),registered?.user_id || null);
        }
      }
      db.exec('COMMIT');
    } catch(error) {db.exec('ROLLBACK');throw error;}
  }
  summary() {
    const settings = this.db.prepare('SELECT paused,max_users FROM beta_settings WHERE id=1').get();
    const count = this.db.prepare('SELECT count(*) AS total FROM google_identities').get().total;
    const invites = this.db.prepare(`SELECT i.*,u.display_name,u.username FROM beta_invites i
      LEFT JOIN users u ON u.id=i.claimed_user_id ORDER BY i.created_at DESC,i.email`).all();
    return {paused:Boolean(settings.paused),maxUsers:settings.max_users,registeredUsers:count,
      invites:invites.map(row=>({id:row.id,email:row.email,createdAt:row.created_at,registered:Boolean(row.claimed_user_id),name:row.display_name || row.username || null}))};
  }
  update(input) {
    if (typeof input.paused !== 'boolean' || !Number.isInteger(input.maxUsers) || input.maxUsers < 1 || input.maxUsers > 100000) throw new Error('Informe a pausa e um limite entre 1 e 100.000 participantes.');
    this.db.prepare('UPDATE beta_settings SET paused=?,max_users=? WHERE id=1').run(Number(input.paused),input.maxUsers);
  }
  add(value) {
    const email = normalizeEmail(value);
    if (this.db.prepare('SELECT 1 FROM beta_invites WHERE email=?').get(email)) return;
    if (this.db.prepare('SELECT count(*) AS total FROM beta_invites').get().total >= 5000) throw new Error('Limite de 5.000 convites atingido.');
    const registered = this.db.prepare('SELECT user_id FROM google_identities WHERE email=?').get(email);
    this.db.prepare('INSERT INTO beta_invites VALUES (?,?,?,?)').run(crypto.randomUUID(),email,Date.now(),registered?.user_id || null);
  }
  remove(id) {return this.db.prepare('DELETE FROM beta_invites WHERE id=?').run(id).changes > 0;}
  check(email) {
    const settings = this.db.prepare('SELECT paused,max_users FROM beta_settings WHERE id=1').get();
    if (settings.paused) throw new Error('Novos cadastros do beta estão pausados.');
    if (!this.db.prepare('SELECT 1 FROM beta_invites WHERE email=? AND claimed_user_id IS NULL').get(email)) throw new Error('Cadastro Google restrito aos convidados do beta.');
    if (this.db.prepare('SELECT count(*) AS total FROM google_identities').get().total >= settings.max_users) throw new Error('Limite de participantes do beta atingido.');
  }
  claim(email,userId) {this.db.prepare('UPDATE beta_invites SET claimed_user_id=? WHERE email=? AND claimed_user_id IS NULL').run(userId,email);}
}
module.exports = {BetaStore};

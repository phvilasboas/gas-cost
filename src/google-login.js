const crypto = require('node:crypto');
const digest = value => crypto.createHash('sha256').update(String(value)).digest('hex');
const random = () => crypto.randomBytes(32).toString('base64url');
const now = () => Math.floor(Date.now() / 1000);

class GoogleLogin {
  constructor(auth, {clientId = '', clientSecret = '', origin, allowedEmails = '', maxUsers = 100}, dependencies = {}) {
    this.auth = auth;
    this.db = auth.db;
    this.clientId = clientId;
    this.clientSecret = clientSecret;
    this.redirectUri = `${new URL(origin).origin}/api/auth/google/callback`;
    this.enabled = Boolean(clientId && clientSecret && new URL(origin).protocol === 'https:');
    this.allowedEmails = new Set(allowedEmails.split(',').map(email => email.trim().toLowerCase()).filter(Boolean));
    this.maxUsers = Number.isInteger(Number(maxUsers)) && Number(maxUsers) > 0 ? Number(maxUsers) : 100;
    this.fetch = dependencies.fetch || fetch;
    this.keys = dependencies.keys;
    this.db.exec(`CREATE TABLE IF NOT EXISTS google_identities (
      subject TEXT PRIMARY KEY, user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
      email TEXT NOT NULL, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS google_login_pending (
      state_hash TEXT PRIMARY KEY, browser_hash TEXT NOT NULL, nonce TEXT NOT NULL, verifier TEXT NOT NULL,
      return_to TEXT NOT NULL, expires INTEGER NOT NULL);`);
    const columns = this.db.prepare('PRAGMA table_info(google_login_pending)').all();
    if (!columns.some(column => column.name === 'link_user_id')) this.db.exec('ALTER TABLE google_login_pending ADD COLUMN link_user_id INTEGER');
    if (!columns.some(column => column.name === 'link_session_hash')) this.db.exec('ALTER TABLE google_login_pending ADD COLUMN link_session_hash TEXT');
  }

  start(returnTo = '/') {
    if (!this.enabled || !this.auth.hasUsers()) throw new Error('Login Google indisponível.');
    if (returnTo !== '/' && !(returnTo.startsWith('/oauth/authorize?') && !/[\r\n\\]/.test(returnTo) && returnTo.length <= 8192)) returnTo = '/';
    this.db.prepare('DELETE FROM google_login_pending WHERE expires <= ?').run(now());
    if (this.db.prepare('SELECT count(*) AS total FROM google_login_pending').get().total >= 1000) throw new Error('Tente novamente mais tarde.');
    const state = random(), browser = random(), nonce = random(), verifier = random();
    this.db.prepare('INSERT INTO google_login_pending (state_hash,browser_hash,nonce,verifier,return_to,expires) VALUES (?, ?, ?, ?, ?, ?)').run(digest(state), digest(browser), nonce, verifier, returnTo, now() + 600);
    const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    url.search = new URLSearchParams({client_id:this.clientId, redirect_uri:this.redirectUri, response_type:'code',
      scope:'openid email profile', state, nonce, code_challenge:crypto.createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method:'S256', prompt:'select_account'}).toString();
    return {url:url.href, browser};
  }

  linked(userId) {
    return Boolean(this.db.prepare('SELECT 1 FROM google_identities WHERE user_id=?').get(userId));
  }

  async startLink(session, password) {
    const user = this.auth.getSession(session);
    if (!user || !await this.auth.authenticate(user.username,password)) throw new Error('Confirme sua senha atual para vincular o Google.');
    if (!this.auth.getSession(session)) throw new Error('Sessão expirada. Entre novamente.');
    if (this.linked(user.id)) throw new Error('Esta conta já possui um Google vinculado.');
    const started = this.start('/');
    const state = new URL(started.url).searchParams.get('state');
    this.db.prepare('UPDATE google_login_pending SET link_user_id=?,link_session_hash=? WHERE state_hash=?')
      .run(user.id,this.auth.tokenHash(session),digest(state));
    return started;
  }

  linkIdentity(identity, pending) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (!this.db.prepare('SELECT 1 FROM sessions WHERE token_hash=? AND user_id=? AND expires_at>?')
        .get(pending.link_session_hash,pending.link_user_id,now())) throw new Error('Sessão expirada ou revogada.');
      const bySubject=this.db.prepare('SELECT user_id FROM google_identities WHERE subject=?').get(identity.sub);
      if ((bySubject && bySubject.user_id !== pending.link_user_id) ||
          this.db.prepare('SELECT 1 FROM google_identities WHERE user_id=? AND subject<>?').get(pending.link_user_id,identity.sub)) {
        throw new Error('Esta conta Google ou esta conta GasCost já possui outro vínculo.');
      }
      if (!bySubject) this.db.prepare('INSERT INTO google_identities VALUES (?,?,?,?)').run(identity.sub,pending.link_user_id,identity.email.toLowerCase(),now());
      const user=this.resolveUser(identity);
      this.db.exec('COMMIT');
      return user;
    } catch(error) {this.db.exec('ROLLBACK');throw error;}
  }

  async verify(idToken, nonce) {
    const {jwtVerify, createRemoteJWKSet} = await import('jose');
    this.keys ||= createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'), {timeoutDuration:5000});
    const {payload} = await jwtVerify(idToken, this.keys, {algorithms:['RS256'], issuer:['https://accounts.google.com','accounts.google.com'],
      audience:this.clientId, requiredClaims:['exp','iat','sub','nonce','email','email_verified'], maxTokenAge:'10m'});
    if (payload.nonce !== nonce || payload.email_verified !== true || typeof payload.sub !== 'string' || !payload.sub || payload.sub.length > 255 ||
        typeof payload.email !== 'string' || payload.email.length > 254 || !payload.email.includes('@') ||
        (payload.azp !== undefined && payload.azp !== this.clientId) || (Array.isArray(payload.aud) && payload.aud.length > 1 && payload.azp !== this.clientId)) {
      throw new Error('Identidade Google inválida.');
    }
    return payload;
  }

  resolveUser(identity) {
    const email = identity.email.toLowerCase();
    const existing = this.db.prepare('SELECT user_id FROM google_identities WHERE subject = ?').get(identity.sub);
    const displayName = typeof identity.name === 'string' ? identity.name.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g,'').trim().slice(0,100) : '';
    if (existing) {
      this.db.prepare('UPDATE google_identities SET email=? WHERE subject=?').run(email,identity.sub);
      if (displayName) this.db.prepare('UPDATE users SET display_name = ? WHERE id = ?').run(displayName,existing.user_id);
      return this.auth.getUser(existing.user_id);
    }
    if (!this.auth.hasUsers() || !this.allowedEmails.has(email)) throw new Error('Cadastro Google restrito aos convidados do beta.');
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (this.db.prepare('SELECT count(*) AS total FROM google_identities').get().total >= this.maxUsers) throw new Error('Limite de participantes do beta atingido.');
      // Never link by email or promote a Google signup to administrator.
      const username = `google_${crypto.randomBytes(12).toString('hex')}`;
      const result = this.db.prepare("INSERT INTO users (username, password_hash, role, created_at) VALUES (?, 'google-only', 'user', ?)").run(username,Date.now());
      this.db.prepare('INSERT INTO google_identities VALUES (?, ?, ?, ?)').run(identity.sub,Number(result.lastInsertRowid),email,now());
      this.db.prepare('UPDATE users SET display_name = ? WHERE id = ?').run(displayName || 'Conta Google',Number(result.lastInsertRowid));
      this.db.exec('COMMIT');
      return this.auth.getUser(Number(result.lastInsertRowid));
    } catch (error) {this.db.exec('ROLLBACK'); throw error;}
  }

  async finish(params, browser) {
    if (!this.enabled || !browser || !/^[A-Za-z0-9_-]{43}$/.test(params.state || '')) throw new Error('Login inválido ou expirado.');
    const pending = this.db.prepare('DELETE FROM google_login_pending WHERE state_hash = ? AND browser_hash = ? AND expires > ? RETURNING *')
      .get(digest(params.state),digest(browser),now());
    if (!pending) throw new Error('Login inválido ou cancelado.');
    try {
    if (params.error || typeof params.code !== 'string' || !params.code || params.code.length > 4096) throw new Error('Login inválido ou cancelado.');
    const response = await this.fetch('https://oauth2.googleapis.com/token',{method:'POST', redirect:'error', signal:AbortSignal.timeout(8000),
      headers:{'Content-Type':'application/x-www-form-urlencoded'}, body:new URLSearchParams({client_id:this.clientId,client_secret:this.clientSecret,
        redirect_uri:this.redirectUri,code:params.code,code_verifier:pending.verifier,grant_type:'authorization_code'})});
    if (!response.ok) throw new Error('Não foi possível confirmar o login Google.');
    const tokens = await response.json();
    const identity = await this.verify(tokens.id_token,pending.nonce);
    return {user:pending.link_user_id ? this.linkIdentity(identity,pending) : this.resolveUser(identity), returnTo:pending.link_user_id ? '/?googleLink=success' : pending.return_to, linked:Boolean(pending.link_user_id)};
    } catch(error) {if(pending.link_user_id) error.linking=true;throw error;}
  }
}

module.exports = {GoogleLogin};

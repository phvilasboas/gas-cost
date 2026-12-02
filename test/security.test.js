const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const net = require('node:net');
const vm = require('node:vm');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { AuthStore } = require('../src/auth');
const { OAuthStore } = require('../src/oauth');

test('troca de senha revoga sessões, tokens, OAuth e consentimentos apenas do proprietário', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'gascost-security-'));
  const auth = new AuthStore(path.join(dir, 'auth.db'));
  try {
    const id = Number(await auth.createFirstUser('admin', 'senha inicial de teste'));
    const other = await auth.createUser('outro', 'outra senha de teste');
    const otherSession = auth.createSession(other.id);
    const session = auth.createSession(id);
    const personal = auth.createMcpToken(id, {name:'Teste', scopes:['gascost:fuel:read']}).token;
    const oauth = new OAuthStore(auth, 'https://example.test');
    const redirect = 'https://chatgpt.com/connector_platform_oauth_redirect';
    const client = oauth.register({redirect_uris:[redirect]});
    const verifier = 'x'.repeat(64);
    const params = {client_id:client.client_id, redirect_uri:redirect, resource:oauth.resource, response_type:'code', code_challenge_method:'S256', code_challenge:crypto.createHash('sha256').update(verifier).digest('base64url'), scope:'gascost:fuel:read offline_access'};
    const pending = oauth.prepare(params, session);
    const code = new URL(oauth.consent(pending.csrf, session, id, true)).searchParams.get('code');
    const tokens = oauth.exchange({grant_type:'authorization_code', client_id:client.client_id, redirect_uri:redirect, resource:oauth.resource, code_verifier:verifier, code});
    const leftover = oauth.prepare(params, session);
    await auth.changePassword(id, 'senha inicial de teste', 'nova senha segura teste');
    assert.equal(auth.getSession(session), null);
    assert.equal(auth.verifyMcpToken(personal), null);
    assert.equal(oauth.verify(tokens.access_token), null);
    assert.throws(() => oauth.exchange({grant_type:'refresh_token',client_id:client.client_id,resource:oauth.resource,refresh_token:tokens.refresh_token}));
    assert.throws(() => oauth.consent(leftover.csrf,session,id,true));
    assert.ok(auth.getSession(otherSession));
    assert.ok(await auth.authenticate('admin','nova senha segura teste'));
  } finally { auth.close(); }
});

test('cadastro OAuth limita clientes e remove cadastros antigos sem uso', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'gascost-quota-'));
  const auth = new AuthStore(path.join(dir, 'auth.db'));
  await auth.dummyHashPromise;
  try {
    const oauth = new OAuthStore(auth, 'https://example.test');
    const input = i => ({redirect_uris:[`https://chatgpt.com/connector/oauth/test${i}`]});
    const first = oauth.register(input(0));
    for (let i=1; i<200; i++) oauth.register(input(i));
    assert.equal(oauth.register(input(0)).client_id, first.client_id);
    assert.throws(() => oauth.register(input(201)), e => e.oauthCode === 'temporarily_unavailable');
    auth.db.prepare('UPDATE oauth_clients SET created = 1 WHERE id = ?').run(first.client_id);
    assert.ok(oauth.register(input(201)).client_id);
    assert.equal(auth.db.prepare('SELECT count(*) AS n FROM oauth_clients').get().n, 200);
  } finally { auth.close(); }
});

test('CSV neutraliza fórmulas e preserva escape de aspas', async () => {
  const code = await fs.readFile(path.join(__dirname,'../public/app.js'),'utf8');
  const fn = code.slice(code.indexOf('function csvCell('),code.indexOf('function xmlEscape('));
  const csvCell = vm.runInNewContext(`${fn}; csvCell`);
  for (const value of ['=1+1','+1','-1','@SUM(A1)','  =1','\t=1','\r=1']) assert.ok(csvCell(value).startsWith('"\''));
  assert.equal(csvCell('Posto "A"'), '"Posto ""A"""');
  assert.equal(csvCell(12), '"12"');
});

test('HTTP resiste a Host inválido e limita login concorrente antes do hash', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'gascost-http-security-'));
  const child = spawn(process.execPath,[path.join(__dirname,'../src/server.js')],{env:{...process.env,PORT:'0',HOST:'127.0.0.1',PUBLIC_ORIGIN:'https://audit.test',EXPECTED_HOST:'127.0.0.1',COOKIE_SECURE:'false',AUTH_DB_FILE:path.join(dir,'auth.db'),APP_DB_FILE:path.join(dir,'app.db'),DATA_FILE:path.join(dir,'fuel.json')},stdio:['ignore','pipe','pipe']});
  const exited = once(child,'exit');
  try {
    const port = await new Promise((resolve,reject) => {
      child.stdout.on('data',data => {const m=String(data).match(/127\.0\.0\.1:(\d+)/); if(m) resolve(Number(m[1]));});
      child.on('error',reject); child.on('exit',()=>reject(new Error('Servidor encerrou prematuramente')));
    });
    const malformed = await new Promise((resolve,reject) => {
      let data=''; const socket=net.connect(port,'127.0.0.1',()=>socket.write('GET / HTTP/1.1\r\nHost: [\r\nConnection: close\r\n\r\n'));
      socket.on('data',d=>data+=d); socket.on('end',()=>resolve(data)); socket.on('error',reject);
    });
    assert.match(malformed,/HTTP\/1.1 400/);
    const base=`http://127.0.0.1:${port}`;
    assert.equal((await fetch(base+'/health')).status,200);
    const attempt=async()=>{const r=await fetch(base+'/api/auth/login',{method:'POST',headers:{Origin:'https://audit.test','Content-Type':'application/json'},body:JSON.stringify({username:'nobody',password:'incorrect'})});await r.text();return r.status;};
    const results=await Promise.all(Array.from({length:12},attempt));
    assert.ok(results.filter(s=>s===401).length<=2);
    assert.ok(results.filter(s=>s===429).length>=10);
    assert.equal(await attempt(),429);
    assert.equal((await fetch(base+'/health')).status,200);
  } finally { child.kill(); await exited; }
});

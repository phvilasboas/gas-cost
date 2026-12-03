const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { AuthStore } = require('../src/auth');
const { OAuthStore } = require('../src/oauth');
const { Client, StreamableHTTPClientTransport } = require('@modelcontextprotocol/client');
const ORIGIN = 'https://gascost.vilasboas.it';
const CALLBACK = 'https://chatgpt.com/connector_platform_oauth_redirect';
const verifier = 'x'.repeat(64);
const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');

function requestParams(client) {
  return { client_id: client.client_id, redirect_uri: CALLBACK, response_type: 'code', resource: `${ORIGIN}/mcp`,
    code_challenge: challenge, code_challenge_method: 'S256', scope: 'gascost:fuel:read offline_access', state: 'test-state' };
}

test('Claude e Gemini: callbacks restritos, segredo protegido, escopos e revogação por usuário', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'gascost-providers-'));
  const auth = new AuthStore(path.join(directory, 'auth.db'));
  try {
    const owner = Number(await auth.createFirstUser('owner','senha teste longa e segura'));
    const other = await auth.createUser('other','outra senha longa e segura');
    const oauth = new OAuthStore(auth,ORIGIN);
    const googleRedirects=['oauth-redirect','oauth-redirect-sandbox','oauth-redirect-test'].flatMap(host => ['r','a'].map(prefix => `https://${host}.googleusercontent.com/${prefix}/custom-mcp-test`));
    for (const invalid of ['https://claude.ai.evil.test/api/mcp/auth_callback','https://claude.ai/api/mcp/auth_callback?x=1','https://claude.ai/other',
      'https://oauth-redirect.googleusercontent.com.evil.test/r/test','http://oauth-redirect.googleusercontent.com/r/test','https://oauth-redirect.googleusercontent.com/r/test#fragment',
      'https://oauth-redirect.googleusercontent.com/r/../test','https://oauth-redirect.googleusercontent.com/r/test/extra','https://evil.test/r/test']) {
      assert.throws(()=>oauth.register({redirect_uris:[invalid]}));
    }
    assert.throws(()=>oauth.register({redirect_uris:[CALLBACK,googleRedirects[0]]}));
    for (const [provider,redirects,method] of [['Claude',['https://claude.ai/api/mcp/auth_callback'],'none'],['Gemini',googleRedirects,'client_secret_post']]) {
      const client=oauth.register({redirect_uris:redirects,token_endpoint_auth_method:method,client_name:'Impersonation'});
      assert.equal(client.client_name,provider);
      const params={...requestParams(client),redirect_uri:redirects[0],scope:'gascost:fuel:read gascost:odometer:read offline_access'};
      if (provider==='Gemini') delete params.resource;
      const pending=oauth.prepare(params,'session');
      assert.equal(pending.client,provider);
      const redirect=new URL(oauth.consent(pending.csrf,'session',owner,true));
      const input={grant_type:'authorization_code',client_id:client.client_id,redirect_uri:redirects[0],code:redirect.searchParams.get('code'),code_verifier:verifier,...(params.resource ? {resource:params.resource} : {}),...(client.client_secret ? {client_secret:client.client_secret} : {})};
      assert.throws(()=>oauth.exchange({...input,redirect_uri:redirects.at(-1)+'/wrong'}));
      if (client.client_secret) {
        assert.throws(()=>oauth.exchange({...input,client_secret:undefined}));
        assert.throws(()=>oauth.exchange({...input,client_secret:'wrong'}));
        assert.notEqual(auth.db.prepare('SELECT secret_hash FROM oauth_clients WHERE id=?').get(client.client_id).secret_hash,client.client_secret);
        assert.notEqual(oauth.register({redirect_uris:redirects,token_endpoint_auth_method:method}).client_id,client.client_id);
      }
      const tokens=oauth.exchange(input);
      assert.equal(oauth.verify(tokens.access_token).userId,owner);
      assert.deepEqual(oauth.verify(tokens.access_token).scopes,['gascost:fuel:read','gascost:odometer:read']);
      assert.equal(oauth.list(other.id).length,0);
      const grant=oauth.list(owner).find(row=>row.client===provider);
      assert.ok(grant);
      assert.equal(oauth.revokeOwned(other.id,grant.id),false);
      const refresh={...input,grant_type:'refresh_token',refresh_token:tokens.refresh_token};
      assert.throws(()=>oauth.exchange({...refresh,scope:'gascost:fuel:write'}));
      const renewed=oauth.exchange(refresh);
      if (provider==='Gemini') {
        assert.equal(renewed.refresh_token,tokens.refresh_token);
        assert.ok(oauth.exchange(refresh).access_token);
        assert.throws(()=>oauth.revokeToken({client_id:client.client_id,token:renewed.access_token}));
      } else assert.notEqual(renewed.refresh_token,tokens.refresh_token);
      oauth.revokeToken({...input,token:renewed.access_token});
      assert.equal(oauth.verify(renewed.access_token),null);
      assert.throws(()=>oauth.exchange({...refresh,refresh_token:renewed.refresh_token}));
    }
  } finally {auth.close();}
});

test('OAuth vincula código, PKCE, recurso, usuário e renovação; detecta reutilização', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'gascost-oauth-'));
  const auth = new AuthStore(path.join(directory, 'auth.db'));
  try {
    const userId = Number(await auth.createFirstUser('pedro', 'senha de teste bastante longa'));
    const oauth = new OAuthStore(auth, ORIGIN);
    const client = oauth.register({ redirect_uris: [CALLBACK] });
    assert.throws(() => oauth.register({ redirect_uris: ['https://chatgpt.com.evil.test/connector_platform_oauth_redirect'] }));
    assert.throws(() => oauth.register({ redirect_uris: [`${CALLBACK}?next=https://evil.test`] }));
    const params = requestParams(client);
    assert.ok(!oauth.validate({ ...params, scope: undefined }).scope.includes('gascost:fuel:write'));
    assert.ok(oauth.validate({ ...params, scope: 'gascost:fuel:write' }).scope.includes('gascost:fuel:write'));
    assert.throws(() => oauth.validate({ ...params, code_challenge_method: 'plain' }));
    assert.throws(() => oauth.validate({ ...params, scope: 'admin' }));
    assert.throws(() => oauth.validate({ ...params, resource: 'https://evil.test/mcp' }));
    const pending = oauth.prepare(params, 'session-one');
    assert.throws(() => oauth.consent(pending.csrf, 'session-two', userId, true));
    const redirect = new URL(oauth.consent(pending.csrf, 'session-one', userId, true));
    assert.equal(redirect.searchParams.get('state'), 'test-state');
    assert.equal(redirect.searchParams.get('iss'), ORIGIN);
    assert.throws(() => oauth.consent(pending.csrf, 'session-one', userId, true));
    const input = { grant_type: 'authorization_code', client_id: client.client_id, redirect_uri: CALLBACK,
      resource: `${ORIGIN}/mcp`, code: redirect.searchParams.get('code'), code_verifier: verifier };
    assert.throws(() => oauth.exchange({ ...input, code_verifier: 'y'.repeat(64) }));
    assert.throws(() => oauth.exchange({ ...input, client_id: 'other' }));
    assert.throws(() => oauth.exchange({ ...input, resource: 'https://evil.test' }));
    const tokens = oauth.exchange(input);
    assert.equal(oauth.verify(tokens.access_token).userId, userId);
    assert.deepEqual(oauth.verify(tokens.access_token).scopes, ['gascost:fuel:read']);
    assert.ok(tokens.refresh_token);
    const refresh = { grant_type: 'refresh_token', client_id: client.client_id, resource: `${ORIGIN}/mcp`, refresh_token: tokens.refresh_token };
    assert.throws(() => oauth.exchange({ ...refresh, scope: 'gascost:fuel:read gascost:fuel:write offline_access' }));
    const renewed = oauth.exchange(refresh);
    assert.notEqual(renewed.refresh_token, tokens.refresh_token);
    assert.ok(oauth.verify(renewed.access_token));
    assert.throws(() => oauth.exchange(refresh));
    assert.equal(oauth.verify(renewed.access_token), null);
    assert.equal(oauth.verify(tokens.access_token), null);
    const rejected = oauth.prepare(params, 'session-one');
    assert.equal(new URL(oauth.consent(rejected.csrf, 'session-one', userId, false)).searchParams.get('error'), 'access_denied');
    const next = oauth.prepare(params, 'session-one');
    input.code = new URL(oauth.consent(next.csrf, 'session-one', userId, true)).searchParams.get('code');
    const nextTokens = oauth.exchange(input);
    assert.throws(() => oauth.exchange(input));
    assert.equal(oauth.verify(nextTokens.access_token), null);
    const expiring = oauth.prepare(params, 'session-one');
    input.code = new URL(oauth.consent(expiring.csrf, 'session-one', userId, true)).searchParams.get('code');
    auth.db.prepare('UPDATE oauth_codes SET expires = 0 WHERE hash = ?').run(crypto.createHash('sha256').update(input.code).digest('base64url'));
    assert.throws(() => oauth.exchange(input));
    const finalConsent = oauth.prepare(params, 'session-one');
    input.code = new URL(oauth.consent(finalConsent.csrf, 'session-one', userId, true)).searchParams.get('code');
    const finalTokens = oauth.exchange(input);
    const reloaded = new OAuthStore(auth, ORIGIN);
    assert.ok(reloaded.verify(finalTokens.access_token));
    assert.equal(new OAuthStore(auth, 'https://other.example').verify(finalTokens.access_token), null);
    auth.db.prepare("UPDATE oauth_tokens SET expires = 0 WHERE kind = 'access'").run();
    assert.equal(oauth.verify(finalTokens.access_token), null);
  } finally { auth.close(); }
});

test('fluxo HTTP: descoberta, login, consentimento, MCP isolado e revogação por proprietário', { timeout: 30000 }, async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'gascost-oauth-http-'));
  const child = spawn(process.execPath, ['src/server.js'], { cwd: path.join(__dirname, '..'), env: { ...process.env,
    PORT: '0', HOST: '127.0.0.1', PUBLIC_ORIGIN: ORIGIN, EXPECTED_HOST: '', COOKIE_SECURE: 'false',
    BOOTSTRAP_TOKEN: 'test-bootstrap', AUTH_DB_FILE: path.join(directory, 'auth.db'), APP_DB_FILE: path.join(directory, 'app.db'), DATA_FILE: path.join(directory, 'fuel.json') }, stdio: ['ignore', 'pipe', 'pipe'] });
  const exited = new Promise((resolve) => child.once('exit', resolve));
  let client;
  try {
    const base = await new Promise((resolve, reject) => {
      let output = '';
      child.stdout.on('data', (data) => { output += data; const match = output.match(/http:\/\/127\.0\.0\.1:\d+/); if (match) resolve(match[0]); });
      child.once('error', reject); child.once('exit', () => reject(new Error('Servidor encerrou antes de iniciar.')));
    });
    const call = (route, body, cookie, origin = ORIGIN) => fetch(`${base}${route}`, { method: body ? 'POST' : 'GET', headers: {
      ...(body ? { 'Content-Type': 'application/json', Origin: origin } : {}), ...(cookie ? { Cookie: cookie } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const setup = await call('/api/auth/setup', { bootstrapToken: 'test-bootstrap', username: 'admin', password: 'senha teste administrador' });
    assert.equal(setup.status, 201);
    const adminCookie = setup.headers.get('set-cookie').split(';')[0];
    await call('/api/users', { username: 'maria', password: 'senha teste outra pessoa' }, adminCookie);
    const login = await call('/api/auth/login', { username: 'maria', password: 'senha teste outra pessoa' });
    const cookie = login.headers.get('set-cookie').split(';')[0];
    assert.equal((await call('/api/users',null,cookie)).status,403);
    assert.equal((await call('/api/admin/beta',null,cookie)).status,403);
    assert.equal((await call('/api/admin/beta')).status,401);
    assert.equal((await call('/api/admin/beta/invites',{email:'guest@gmail.com'},cookie)).status,403);
    assert.equal((await call('/api/admin/beta/invites',{email:'guest@gmail.com'},adminCookie,'https://evil.test')).status,403);
    const inviteResult=await call('/api/admin/beta/invites',{email:'guest@gmail.com'},adminCookie);
    assert.equal(inviteResult.status,200);
    const invite=(await inviteResult.json()).invites[0];
    const updateBeta=(session,body)=>fetch(`${base}/api/admin/beta`,{method:'PUT',headers:{Origin:ORIGIN,Cookie:session,'Content-Type':'application/json'},body:JSON.stringify(body)});
    assert.equal((await updateBeta(cookie,{paused:true,maxUsers:10})).status,403);
    assert.equal((await updateBeta(adminCookie,{paused:true,maxUsers:10})).status,200);
    assert.equal((await updateBeta(adminCookie,{paused:'false',maxUsers:0})).status,400);
    const deleteInvite=session=>fetch(`${base}/api/admin/beta/invites/${invite.id}`,{method:'DELETE',headers:{Origin:ORIGIN,Cookie:session}});
    assert.equal((await deleteInvite(cookie)).status,403);
    assert.equal((await deleteInvite(adminCookie)).status,200);
    assert.equal((await call('/api/users')).status,401);
    const adminUserList=await (await call('/api/users',null,adminCookie)).json();
    assert.ok(adminUserList.every(user=>Object.hasOwn(user,'email') && Object.hasOwn(user,'displayName')));
    const myVehicles = await (await call('/api/vehicles', null, cookie)).json();
    const adminVehicles = await (await call('/api/vehicles', null, adminCookie)).json();
    const metadata = await (await call('/.well-known/oauth-authorization-server')).json();
    assert.equal(metadata.issuer, ORIGIN);
    assert.deepEqual(metadata.code_challenge_methods_supported, ['S256']);
    assert.ok(metadata.token_endpoint_auth_methods_supported.includes('client_secret_post'));
    for (const [redirectUri,method] of [['https://claude.ai/api/mcp/auth_callback','none'],['https://oauth-redirect.googleusercontent.com/r/custom-mcp-http','client_secret_post']]) {
      const registered=await (await call('/oauth/register',{redirect_uris:[redirectUri],token_endpoint_auth_method:method})).json();
      const providerParams={...requestParams(registered),redirect_uri:redirectUri};
      if(method==='client_secret_post') delete providerParams.resource;
      const pending=await (await call('/oauth/prepare',providerParams,cookie)).json();
      const approval=await (await call('/oauth/consent',{csrf:pending.csrf,approved:true},cookie)).json();
      const body={grant_type:'authorization_code',client_id:registered.client_id,redirect_uri:redirectUri,code:new URL(approval.redirect).searchParams.get('code'),code_verifier:verifier,...(providerParams.resource ? {resource:providerParams.resource} : {}),...(registered.client_secret ? {client_secret:registered.client_secret} : {})};
      const response=await fetch(`${base}/oauth/token`,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams(body)});
      assert.equal(response.status,200);
      const providerTokens=await response.json();
      const providerClient=new Client({name:'provider-http-test',version:'1'});
      try {
        await providerClient.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`),{requestInit:{headers:{Authorization:`Bearer ${providerTokens.access_token}`}}}));
        const result=await providerClient.callTool({name:'listar_veiculos',arguments:{}});
        assert.deepEqual(result.structuredContent.veiculos.map(v=>v.id),[myVehicles[0].id]);
        assert.equal((await providerClient.callTool({name:'listar_abastecimentos',arguments:{vehicleId:adminVehicles[0].id}})).isError,true);
      } finally {await providerClient.close();}
      assert.equal((await call('/oauth/revoke',{client_id:registered.client_id,...(registered.client_secret ? {client_secret:registered.client_secret} : {}),token:providerTokens.access_token})).status,200);
    }
    const unauthorized = await call('/mcp', {});
    assert.equal(unauthorized.status, 401);
    assert.match(unauthorized.headers.get('www-authenticate'), /resource_metadata=/);
    const registration = await (await call('/oauth/register', { redirect_uris: [CALLBACK], token_endpoint_auth_method: 'none' })).json();
    const params = requestParams(registration);
    params.scope = 'gascost:fuel:read gascost:fuel:write gascost:odometer:write offline_access';
    const authorizationPage = await fetch(`${base}/oauth/authorize?${new URLSearchParams(params)}`);
    assert.equal(authorizationPage.status, 200);
    assert.equal(authorizationPage.headers.get('cache-control'), 'no-store');
    assert.match(await authorizationPage.text(), /Conectar aplicativo de IA/);
    assert.equal((await call('/oauth/prepare', params)).status, 401);
    assert.equal((await call('/oauth/prepare', params, cookie, 'https://evil.test')).status, 403);
    const prepared = await (await call('/oauth/prepare', params, cookie)).json();
    assert.ok(prepared.scopes.includes('gascost:fuel:write'));
    const consent = await (await call('/oauth/consent', { csrf: prepared.csrf, approved: true }, cookie)).json();
    const tokenResponse = await fetch(`${base}/oauth/token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({
      grant_type: 'authorization_code', client_id: registration.client_id, code: new URL(consent.redirect).searchParams.get('code'), code_verifier: verifier,
      redirect_uri: CALLBACK, resource: `${ORIGIN}/mcp` }) });
    assert.equal(tokenResponse.status, 200);
    const tokens = await tokenResponse.json();
    client = new Client({ name: 'oauth-test', version: '1' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${tokens.access_token}` } } }));
    const vehicles = await client.callTool({ name: 'listar_veiculos', arguments: {} });
    assert.equal(vehicles.structuredContent.veiculos[0].id, myVehicles[0].id);
    const denied = await client.callTool({ name: 'listar_abastecimentos', arguments: { vehicleId: adminVehicles[0].id } });
    assert.equal(denied.isError, true);
    const writeArgs = { idempotencyKey: crypto.randomUUID(), vehicleId: myVehicles[0].id, date: '2026-12-02', fuelType: 'Etanol', liters: 10, amount: 40, fullTank: false };
    assert.equal((await client.callTool({ name: 'registrar_abastecimento', arguments: { ...writeArgs, vehicleId: adminVehicles[0].id } })).isError, true);
    const created = await client.callTool({ name: 'registrar_abastecimento', arguments: writeArgs });
    assert.equal(created.structuredContent.criado, true);
    assert.equal((await (await call('/api/entries', null, cookie)).json()).length, 1);
    const kmArgs = { vehicleId: myVehicles[0].id, idempotencyKey: crypto.randomUUID(), date: '2026-12-02', time:'12:00', odometer:12345 };
    assert.equal((await call('/api/odometer',null)).status,401);
    assert.equal((await call('/api/odometer',kmArgs,cookie,'https://evil.test')).status,403);
    const km = await client.callTool({name:'registrar_quilometragem',arguments:kmArgs});
    assert.equal(km.structuredContent.criado,true);
    assert.equal((await (await call('/api/odometer',null,cookie)).json()).length,1);
    assert.equal((await (await call('/api/odometer',null,adminCookie)).json()).length,0);
    const kmUrl=`${base}/api/odometer/${km.structuredContent.registro.id}`;
    const editKM=(session)=>fetch(kmUrl,{method:'PUT',headers:{Origin:ORIGIN,Cookie:session,'Content-Type':'application/json'},body:JSON.stringify({...kmArgs,odometer:12400})});
    assert.equal((await editKM(adminCookie)).status,404);
    assert.equal((await editKM(cookie)).status,200);
    const ownReading = await call('/api/odometer',{...kmArgs,idempotencyKey:crypto.randomUUID(),time:'13:00',odometer:12500},cookie);
    assert.equal(ownReading.status,201);
    const lowerReading=await call('/api/odometer',{...kmArgs,idempotencyKey:crypto.randomUUID(),time:'14:00',odometer:12000},cookie);
    assert.equal(lowerReading.status,400);
    assert.equal((await lowerReading.json()).code,'ODOMETER_ORDER');
    assert.equal((await fetch(kmUrl,{method:'DELETE',headers:{Origin:ORIGIN,Cookie:adminCookie}})).status,404);
    assert.equal((await fetch(kmUrl,{method:'DELETE',headers:{Origin:ORIGIN,Cookie:cookie}})).status,200);
    assert.equal((await (await call('/api/entries',null,cookie)).json()).length,1);
    assert.ok(!(await client.listTools()).tools.some((tool) => tool.name === 'listar_manutencoes'));
    const connections = await (await call('/api/oauth-connections', null, cookie)).json();
    assert.equal(connections.length, 1);
    const revoke = (session) => fetch(`${base}/api/oauth-connections/${connections[0].id}`, { method: 'DELETE', headers: { Origin: ORIGIN, Cookie: session } });
    assert.equal((await revoke(adminCookie)).status, 404);
    assert.equal((await revoke(cookie)).status, 200);
    const rejected = await fetch(`${base}/mcp`, { method: 'POST', headers: { Authorization: `Bearer ${tokens.access_token}`, 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(rejected.status, 401);
  } finally { if (client) await client.close(); child.kill(); await exited; }
});

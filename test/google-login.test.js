const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {spawn} = require('node:child_process');
const {AuthStore} = require('../src/auth');
const {FuelStore} = require('../src/store');
const {GoogleLogin} = require('../src/google-login');
const origin = 'https://gascost.vilasboas.it';
const config = {origin,clientId:'test.apps.googleusercontent.com',clientSecret:'test-secret',allowedEmails:'invited@gmail.com',maxUsers:2};

async function fixture() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(),'gascost-google-'));
  const auth = new AuthStore(path.join(directory,'auth.db'));
  const owner = Number(await auth.createFirstUser('invited','senha anterior bem longa'));
  const jose = await import('jose');
  const pair = await jose.generateKeyPair('RS256');
  const keys = jose.createLocalJWKSet({keys:[{...await jose.exportJWK(pair.publicKey),kid:'test',alg:'RS256'}]});
  const sign = async (nonce,extra={}) => new jose.SignJWT({sub:'google-subject',nonce,email:'invited@gmail.com',email_verified:true,...extra})
    .setProtectedHeader({alg:'RS256',kid:'test'}).setIssuer(extra.iss || 'https://accounts.google.com').setAudience(extra.aud || config.clientId)
    .setIssuedAt().setExpirationTime(extra.exp || '5m').sign(pair.privateKey);
  let idToken;
  let calls=0;
  const login = new GoogleLogin(auth,config,{keys,fetch:async (url,options) => {
    calls++;
    assert.equal(url,'https://oauth2.googleapis.com/token');
    assert.equal(options.redirect,'error');
    assert.equal(options.body.get('client_secret'),config.clientSecret);
    assert.equal(options.body.get('redirect_uri'),`${origin}/api/auth/google/callback`);
    assert.ok(options.body.get('code_verifier'));
    return {ok:true,json:async()=>({id_token:idToken})};
  }});
  const begin = async (extra={},returnTo='/') => {
    const start=login.start(returnTo), url=new URL(start.url);
    idToken=await sign(url.searchParams.get('nonce'),extra);
    return {...start,params:{state:url.searchParams.get('state'),code:'test-code'}};
  };
  const link = async (session,extra={}) => {
    const start=await login.startLink(session,'senha anterior bem longa');
    const url=new URL(start.url); idToken=await sign(url.searchParams.get('nonce'),extra);
    return {...start,params:{state:url.searchParams.get('state'),code:'test-code'}};
  };
  return {auth,owner,directory,login,begin,link,sign,keys,calls:()=>calls,close:()=>auth.close()};
}

test('vinculação exige senha e sessão ativa, preserva usuário, veículos e abastecimentos',async()=>{
  const f=await fixture(); const store=new FuelStore(path.join(f.directory,'app.db'));await store.init();
  try {
    const vehicle=await store.initializeUser(f.owner);
    store.create(f.owner,{vehicleId:vehicle.id,date:'2026-12-03',fuelType:'Gasolina',liters:20,amount:120,fullTank:true,odometer:1000});
    const before=store.backup(f.owner),session=f.auth.createSession(f.owner);
    await assert.rejects(()=>f.login.startLink(session,'senha errada'));
    await assert.rejects(()=>f.login.startLink('invalid','senha anterior bem longa'));
    for(const invite of f.login.beta.summary().invites) f.login.beta.remove(invite.id);
    const started=await f.link(session,{name:'Nome Google'});
    const result=await f.login.finish(started.params,started.browser);
    assert.equal(result.linked,true);assert.equal(result.user.id,f.owner);assert.equal(result.user.role,'admin');
    assert.equal(result.user.username,'invited');assert.equal(result.user.displayName,'Nome Google');
    assert.equal(f.auth.listUsers().length,1);
    assert.deepEqual({...store.backup(f.owner),exportedAt:before.exportedAt},before);
    assert.equal((await f.auth.authenticate('invited','senha anterior bem longa')).id,f.owner);
    await assert.rejects(()=>f.login.finish(started.params,started.browser));
    await assert.rejects(()=>f.login.startLink(session,'senha anterior bem longa'));
    const again=await f.begin();assert.equal((await f.login.finish(again.params,again.browser)).user.id,f.owner);
  } finally {store.close();f.close();}
});

test('vinculação não toma Google de outra conta e cancela após logout ou troca de senha',async()=>{
  const f=await fixture();
  try {
    const separate=f.login.resolveUser({sub:'already-owned',email:'invited@gmail.com'});
    const session=f.auth.createSession(f.owner);
    const conflict=await f.link(session,{sub:'already-owned'});
    await assert.rejects(()=>f.login.finish(conflict.params,conflict.browser),error=>error.linking===true);
    assert.equal(f.login.linked(f.owner),false);assert.equal(f.login.linked(separate.id),true);
    assert.equal(f.auth.listUsers().length,2);
    const logout=await f.link(session);f.auth.deleteSession(session);
    await assert.rejects(()=>f.login.finish(logout.params,logout.browser),/Sessão/);
    const newSession=f.auth.createSession(f.owner), changed=await f.link(newSession);
    await f.auth.changePassword(f.owner,'senha anterior bem longa','nova senha bastante longa');
    await assert.rejects(()=>f.login.finish(changed.params,changed.browser),/Sessão/);
    assert.equal(f.login.linked(f.owner),false);
  } finally {f.close();}
});

test('Google cria apenas usuário convidado, preserva senha e dados antigos e reutiliza sub',async()=>{
  const f=await fixture();
  const store=new FuelStore(path.join(f.directory,'app.db')); await store.init();
  try {
    const oldVehicle=await store.initializeUser(f.owner);
    const start=await f.begin({name:'Pedro Silva'},'/oauth/authorize?client_id=example');
    const result=await f.login.finish(start.params,start.browser);
    assert.equal(result.returnTo,'/oauth/authorize?client_id=example');
    assert.equal(result.user.role,'user');
    assert.equal(result.user.displayName,'Pedro Silva');
    assert.equal(f.auth.listUsers().find(user=>user.id===result.user.id).email,'invited@gmail.com');
    assert.equal(f.auth.listUsers().find(user=>user.id===result.user.id).displayName,'Pedro Silva');
    assert.equal(f.auth.listUsers().find(user=>user.id===f.owner).email,null);
    assert.notEqual(result.user.id,f.owner);
    assert.equal((await f.auth.authenticate('invited','senha anterior bem longa')).id,f.owner);
    assert.equal(await f.auth.authenticate(result.user.username,''),null);
    const newVehicle=await store.initializeUser(result.user.id);
    assert.notEqual(newVehicle.id,oldVehicle.id);
    assert.deepEqual(store.listVehicles(result.user.id).map(v=>v.id),[newVehicle.id]);
    assert.deepEqual(store.listVehicles(f.owner).map(v=>v.id),[oldVehicle.id]);
    const session=f.auth.createSession(result.user.id);
    assert.equal(f.auth.getSession(session).id,result.user.id);
    assert.equal(f.auth.getSession(session).displayName,'Pedro Silva');
    const again=await f.begin({email:'changed@gmail.com',name:'Pedro Atualizado'});
    for(const invite of f.login.beta.summary().invites) f.login.beta.remove(invite.id);
    assert.equal((await f.login.finish(again.params,again.browser)).user.id,result.user.id);
    assert.equal(f.auth.listUsers().length,2);
    assert.equal(f.auth.getSession(session).displayName,'Pedro Atualizado');
    assert.equal(f.auth.listUsers().find(user=>user.id===result.user.id).email,'changed@gmail.com');
    assert.equal(f.auth.getUser(f.owner).displayName,undefined);
    assert.equal(new GoogleLogin(f.auth,config).resolveUser({sub:'google-subject',email:'changed@gmail.com'}).id,result.user.id);
  } finally {store.close();f.close();}
});

test('Google valida assinatura, emissor, audiência, expiração, nonce, azp e email verificado',async()=>{
  const f=await fixture();
  try {
    for(const extra of [{iss:'https://evil.test'},{aud:'wrong-client'},{exp:1},{nonce:'wrong'},{email_verified:false},{azp:'other'},{sub:''}]) {
      const start=await f.begin(extra);
      await assert.rejects(()=>f.login.finish(start.params,start.browser));
    }
    const token=await f.sign('nonce');
    const pieces=token.split('.'); pieces[2]=(pieces[2][0]==='A'?'B':'A')+pieces[2].slice(1);
    await assert.rejects(()=>f.login.verify(pieces.join('.'),'nonce'));
    assert.equal(f.auth.listUsers().length,1);
    const unsigned=`${Buffer.from('{"alg":"none"}').toString('base64url')}.${token.split('.')[1]}.`;
    await assert.rejects(()=>f.login.verify(unsigned,'nonce'));
  } finally {f.close();}
});

test('nome Google tem fallback, limite e migração preservando a identidade e sessão',async()=>{
  const f=await fixture();
  try {
    const user=f.login.resolveUser({sub:'legacy-subject',email:'invited@gmail.com'});
    assert.equal(user.displayName,'Conta Google');
    const session=f.auth.createSession(user.id);
    f.login.resolveUser({sub:'legacy-subject',email:'invited@gmail.com',name:'  Nome\u0000\u202e Teste  '});
    assert.equal(f.auth.getSession(session).displayName,'Nome Teste');
    f.login.resolveUser({sub:'legacy-subject',email:'invited@gmail.com',name:'x'.repeat(200)});
    assert.equal(f.auth.getSession(session).displayName.length,100);
    f.login.resolveUser({sub:'legacy-subject',email:'invited@gmail.com',name:{invalid:true}});
    assert.equal(f.auth.getSession(session).displayName.length,100);
    f.auth.db.exec('ALTER TABLE users DROP COLUMN display_name');
    const migrated=new AuthStore(path.join(f.directory,'auth.db'));
    try {
      await migrated.dummyHashPromise;
      assert.equal(migrated.getSession(session).displayName,'Conta Google');
      assert.equal(migrated.getSession(session).id,user.id);
      assert.equal(migrated.getUser(f.owner).displayName,undefined);
      assert.equal(migrated.db.prepare('SELECT user_id FROM google_identities WHERE subject=?').get('legacy-subject').user_id,user.id);
    } finally {migrated.close();}
  } finally {f.close();}
});

test('Google bloqueia CSRF, replay, fluxo expirado, cadastro não convidado e limite do beta',async()=>{
  const f=await fixture();
  try {
    const start=await f.begin();
    await assert.rejects(()=>f.login.finish(start.params,'other-browser'));
    assert.equal(f.calls(),0);
    await f.login.finish(start.params,start.browser);
    await assert.rejects(()=>f.login.finish(start.params,start.browser));
    assert.equal(f.calls(),1);
    const expired=await f.begin();
    f.auth.db.prepare('UPDATE google_login_pending SET expires=0').run();
    await assert.rejects(()=>f.login.finish(expired.params,expired.browser));
    const denied=await f.begin({sub:'uninvited',email:'other@gmail.com'});
    await assert.rejects(()=>f.login.finish(denied.params,denied.browser),/convidados/);
    f.login.beta.update({paused:false,maxUsers:1});
    f.login.beta.add('another@gmail.com');
    const quota=await f.begin({sub:'another-subject',email:'another@gmail.com'});
    await assert.rejects(()=>f.login.finish(quota.params,quota.browser),/Limite/);
    for(const target of ['https://evil.test','//evil.test','/oauth/authorize?x=\r\nLocation:evil']) {
      const state=f.login.start(target);
      const row=f.auth.db.prepare('SELECT return_to FROM google_login_pending WHERE state_hash=?').get(crypto.createHash('sha256').update(new URL(state.url).searchParams.get('state')).digest('hex'));
      assert.equal(row.return_to,'/');
    }
    assert.equal(new GoogleLogin(f.auth,{origin}).enabled,false);
    assert.throws(()=>new GoogleLogin(f.auth,{origin}).start());
    assert.equal(f.auth.listUsers().length,2);
  } finally {f.close();}
});

test('HTTP Google: configuração, cookie Lax seguro, PKCE, falha sem sessão e senha preservada', {timeout:30000},async()=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'gascost-google-http-'));
  const child=spawn(process.execPath,['src/server.js'],{cwd:path.join(__dirname,'..'),env:{...process.env,PORT:'0',HOST:'127.0.0.1',PUBLIC_ORIGIN:origin,
    COOKIE_SECURE:'true',EXPECTED_HOST:'',BOOTSTRAP_TOKEN:'test-bootstrap',AUTH_DB_FILE:path.join(directory,'auth.db'),APP_DB_FILE:path.join(directory,'app.db'),DATA_FILE:path.join(directory,'fuel.json'),
    GOOGLE_CLIENT_ID:config.clientId,GOOGLE_CLIENT_SECRET:config.clientSecret,GOOGLE_BETA_EMAILS:config.allowedEmails},stdio:['ignore','pipe','pipe']});
  try {
    const base=await new Promise((resolve,reject)=>{
      let output=''; const timer=setTimeout(()=>reject(new Error('startup timeout')),10000);
      child.stdout.on('data',chunk=>{output+=chunk;const match=output.match(/http:\/\/127\.0\.0\.1:\d+/);if(match){clearTimeout(timer);resolve(match[0]);}});
      child.once('exit',()=>{clearTimeout(timer);reject(new Error('server stopped'));});
    });
    const post=(url,body)=>fetch(base+url,{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify(body)});
    assert.equal((await fetch(base+'/api/auth/status').then(r=>r.json())).googleEnabled,false);
    assert.equal((await fetch(base+'/api/auth/google/start')).status,503);
    assert.equal((await post('/api/auth/setup',{bootstrapToken:'test-bootstrap',username:'admin',password:'senha antiga bem longa'})).status,201);
    assert.equal((await fetch(base+'/api/auth/status').then(r=>r.json())).googleEnabled,true);
    const start=await fetch(base+'/api/auth/google/start',{redirect:'manual'});
    assert.equal(start.status,303);
    assert.equal(start.headers.get('cache-control'),'no-store');
    assert.match(start.headers.get('set-cookie'),/__Host-gas_google=.*HttpOnly; SameSite=Lax; Path=\/; Max-Age=600; Secure/);
    const authUrl=new URL(start.headers.get('location'));
    assert.equal(authUrl.origin,'https://accounts.google.com');
    assert.equal(authUrl.searchParams.get('code_challenge_method'),'S256');
    assert.equal(authUrl.searchParams.get('scope'),'openid email profile');
    assert.equal(authUrl.searchParams.has('client_secret'),false);
    const fail=await fetch(base+'/api/auth/google/callback?state=wrong&code=fake',{redirect:'manual'});
    assert.equal(fail.status,303);
    assert.equal(fail.headers.get('location'),'/?googleError=1');
    assert.doesNotMatch(fail.headers.get('set-cookie'),/gas_session/);
    const localLogin=await post('/api/auth/login',{username:'admin',password:'senha antiga bem longa'});
    assert.equal(localLogin.status,200);
    const sessionCookie=localLogin.headers.get('set-cookie').split(';')[0];
    assert.equal((await post('/api/profile/google/link',{password:'senha antiga bem longa'})).status,401);
    const linkRequest=(requestOrigin,password)=>fetch(base+'/api/profile/google/link',{method:'POST',headers:{Origin:requestOrigin,Cookie:sessionCookie,'Content-Type':'application/json'},body:JSON.stringify({password,userId:999})});
    assert.equal((await linkRequest('https://evil.test','senha antiga bem longa')).status,403);
    assert.equal((await linkRequest(origin,'errada')).status,400);
    const linkResponse=await linkRequest(origin,'senha antiga bem longa');
    assert.equal(linkResponse.status,200);
    assert.match(linkResponse.headers.get('set-cookie'),/__Host-gas_google=/);
    assert.equal(new URL((await linkResponse.json()).redirect).origin,'https://accounts.google.com');
    for(let i=0;i<9;i++) await fetch(base+'/api/auth/google/start',{redirect:'manual'});
    assert.equal((await fetch(base+'/api/auth/google/start',{redirect:'manual'})).status,429);
  } finally {child.kill();await new Promise(resolve=>child.exitCode!==null?resolve():child.once('exit',resolve));}
});

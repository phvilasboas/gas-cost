const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {AuthStore}=require('../src/auth');
const {GoogleLogin}=require('../src/google-login');

test('beta migra uma vez, persiste alterações e bloqueia somente novos cadastros',async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'gascost-beta-'));
  const auth=new AuthStore(path.join(dir,'auth.db'));
  try {
    await auth.createFirstUser('admin','senha administrativa longa');
    const config={origin:'https://gascost.vilasboas.it',allowedEmails:' First@Gmail.com , first@gmail.com',maxUsers:2};
    let login=new GoogleLogin(auth,config),beta=login.beta;
    assert.equal(beta.summary().invites.length,1);
    const first=login.resolveUser({sub:'first',email:'first@gmail.com',name:'Primeiro'});
    assert.equal(beta.summary().invites[0].registered,true);
    beta.update({paused:true,maxUsers:1});
    beta.add('second@gmail.com');
    assert.throws(()=>login.resolveUser({sub:'second',email:'second@gmail.com'}),/pausados/);
    assert.equal(login.resolveUser({sub:'first',email:'new@gmail.com'}).id,first.id);
    assert.equal(beta.summary().invites.find(i=>i.email==='first@gmail.com').registered,true);
    beta.remove(beta.summary().invites.find(i=>i.email==='first@gmail.com').id);
    login=new GoogleLogin(auth,config);beta=login.beta;
    assert.equal(beta.summary().paused,true);
    assert.equal(beta.summary().maxUsers,1);
    assert.equal(beta.summary().invites.some(i=>i.email==='first@gmail.com'),false);
    beta.update({paused:false,maxUsers:1});
    assert.throws(()=>login.resolveUser({sub:'second',email:'second@gmail.com'}),/Limite/);
    beta.update({paused:false,maxUsers:2});
    const second=login.resolveUser({sub:'second',email:'second@gmail.com'});
    assert.notEqual(second.id,first.id);
    beta.remove(beta.summary().invites[0].id);
    assert.equal(login.resolveUser({sub:'second',email:'second@gmail.com'}).id,second.id);
    beta.add('SECOND@gmail.com');beta.add('second@gmail.com');
    assert.equal(beta.summary().invites.length,1);
    assert.equal(beta.summary().invites[0].registered,true);
    for(const email of ['*','bad','x@y','<script>@example.com','a b@example.com'])assert.throws(()=>beta.add(email));
    for(const maxUsers of [0,-1,1.5,100001,'10'])assert.throws(()=>beta.update({paused:false,maxUsers}));
    assert.throws(()=>beta.update({paused:'false',maxUsers:10}));
    assert.equal(auth.listUsers().length,3);
    auth.db.exec('DROP TABLE beta_invites; DROP TABLE beta_settings;');
    const migrated=new GoogleLogin(auth,{...config,allowedEmails:'second@gmail.com',maxUsers:3}).beta.summary();
    assert.equal(migrated.invites[0].registered,true);
    assert.equal(migrated.registeredUsers,2);
    assert.equal(migrated.maxUsers,3);
  }finally{auth.close();}
});

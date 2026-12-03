const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');
const http=require('node:http');
const {FuelStore}=require('../src/store');
const {AuthStore}=require('../src/auth');
const {createMcpEndpoint}=require('../src/mcp');
const {Client,StreamableHTTPClientTransport}=require('@modelcontextprotocol/client');
const {calculateConsumption,latestOdometer}=require('../public/calculations');

test('KM independente: histórico, validação, ordem temporal, isolamento, backup e consumo intacto',async()=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'gascost-km-'));
  const store=new FuelStore(path.join(directory,'app.db')); await store.init();
  try {
    const vehicle=await store.initializeUser(1); const foreign=await store.initializeUser(2);
    const fuel={vehicleId:vehicle.id,fuelType:'Gasolina',liters:40,amount:200,fullTank:true};
    store.create(1,{...fuel,date:'2026-01-01',odometer:1000});
    store.create(1,{...fuel,date:'2026-01-10',odometer:1400});
    const before=calculateConsumption(store.list(1));
    const args={vehicleId:vehicle.id,idempotencyKey:crypto.randomUUID(),date:'2026-01-12',time:'10:00',odometer:1600,notes:'Registro sem combustível'};
    const saved=store.createOdometer(1,args);
    assert.equal(store.latestOdometer(1,vehicle.id).odometer,1600);
    assert.deepEqual(calculateConsumption(store.list(1)),before);
    assert.equal(store.createOdometer(1,args).criado,false);
    assert.throws(()=>store.createOdometer(1,{...args,odometer:1700}));
    assert.throws(()=>store.createOdometer(2,args));
    assert.throws(()=>store.createOdometer(1,{...args,vehicleId:foreign.id}));
    assert.deepEqual(store.listOdometer(2),[]);
    assert.equal(store.updateOdometer(2,saved.registro.id,args),null);
    assert.equal(store.removeOdometer(2,saved.registro.id),false);
    const lower={...args,idempotencyKey:crypto.randomUUID(),time:'11:00',odometer:1500};
    assert.throws(()=>store.createOdometer(1,lower), e=>e.code==='ODOMETER_ORDER');
    store.createOdometer(1,{...lower,confirmInconsistent:true});
    assert.equal(store.latestOdometer(1,vehicle.id).odometer,1500); // mais recente, não máximo
    const retro={...args,idempotencyKey:crypto.randomUUID(),date:'2026-01-05',odometer:1200};
    store.createOdometer(1,retro);
    assert.equal(store.latestOdometer(1,vehicle.id).odometer,1500);
    assert.throws(()=>store.createOdometer(1,{...retro,idempotencyKey:crypto.randomUUID(),date:'2026-02-30'}));
    assert.throws(()=>store.createOdometer(1,{...retro,idempotencyKey:crypto.randomUUID(),odometer:null}));
    assert.throws(()=>store.createOdometer(1,{...retro,idempotencyKey:crypto.randomUUID(),time:'25:01'}));
    store.createMaintenance(1,{vehicleId:vehicle.id,category:'Revisão',description:'Revisão',date:'2026-01-13',odometer:1700});
    assert.equal(store.latestOdometer(1,vehicle.id).odometer,1700);
    assert.equal(store.backup(1).odometerReadings.length,3);
    assert.equal(store.backup(2).odometerReadings.length,0);
    store.close(); await store.init();
    assert.equal(store.createOdometer(1,args).criado,false);
    store.removeOdometer(1,saved.registro.id);
    assert.throws(()=>store.createOdometer(1,args));
    assert.deepEqual(calculateConsumption(store.list(1)),before);
    assert.equal(latestOdometer([],[],[]),null);
  } finally {store.close();}
});

test('MCP: permissão KM própria, idempotência e manutenção vencida sem permissão de combustível',async()=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'gascost-km-mcp-'));
  const store=new FuelStore(path.join(directory,'app.db')); await store.init();
  const auth=new AuthStore(path.join(directory,'auth.db'));
  const owner=Number(await auth.createFirstUser('owner','senha de teste muito segura'));
  const other=await auth.createUser('other','outra senha de teste segura');
  const vehicle=await store.initializeUser(owner); const foreign=await store.initializeUser(other.id);
  store.createMaintenance(owner,{vehicleId:vehicle.id,category:'Revisão',description:'Troca de óleo',date:'2026-01-01',odometer:1000,nextOdometer:5000});
  const endpoint=createMcpEndpoint({store,authStore:auth,secureCookies:false});
  const server=http.createServer((req,res)=>{void endpoint.handle(req,res);});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const clients=[];
  async function connect(scopes) {
    const token=auth.createMcpToken(owner,{name:'Teste KM',scopes}).token;
    const client=new Client({name:'km-test',version:'1'}); clients.push(client);
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.address().port}/mcp`),{requestInit:{headers:{Authorization:`Bearer ${token}`}}}));
    return client;
  }
  try {
    const fuel=await connect(['gascost:fuel:write']);
    assert.ok(!(await fuel.listTools()).tools.some(t=>t.name==='registrar_quilometragem'));
    const writer=await connect(['gascost:odometer:write']);
    assert.deepEqual((await writer.listTools()).tools.map(t=>t.name).sort(),['listar_veiculos','registrar_quilometragem']);
    const args={vehicleId:vehicle.id,idempotencyKey:crypto.randomUUID(),date:'2026-01-10',time:'10:00',odometer:5100};
    assert.equal((await writer.callTool({name:'registrar_quilometragem',arguments:{...args,vehicleId:foreign.id}})).isError,true);
    const result=await writer.callTool({name:'registrar_quilometragem',arguments:args});
    assert.equal(result.structuredContent.criado,true);
    assert.equal((await writer.callTool({name:'registrar_quilometragem',arguments:args})).structuredContent.criado,false);
    const maintenance=await connect(['gascost:maintenance:read']);
    const alerts=await maintenance.callTool({name:'listar_manutencoes',arguments:{vehicleId:vehicle.id}});
    assert.equal(alerts.structuredContent.manutencoes[0].situacao,'vencida');
    assert.equal(alerts.structuredContent.manutencoes[0].hodometroAtual,5100);
    const reader=await connect(['gascost:odometer:read']);
    assert.ok(!(await reader.listTools()).tools.some(t=>t.name==='registrar_quilometragem'));
    assert.equal((await reader.callTool({name:'listar_quilometragens',arguments:{vehicleId:vehicle.id}})).structuredContent.total,1);
    assert.equal(store.list(owner).length,0);
  } finally {for(const client of clients) await client.close(); await endpoint.close(); await new Promise(resolve=>server.close(resolve)); store.close(); auth.close();}
});

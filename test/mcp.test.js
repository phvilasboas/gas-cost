const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { Client, StreamableHTTPClientTransport } = require('@modelcontextprotocol/client');
const { FuelStore } = require('../src/store');
const { AuthStore } = require('../src/auth');
const { createMcpEndpoint } = require('../src/mcp');

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

function closeServer(server) {
  return new Promise((resolve) => server.close(resolve));
}

test('escrita exige permissão explícita, isola proprietário e evita duplicidade persistente', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'gascost-mcp-write-'));
  const store = new FuelStore(path.join(directory, 'gascost.db'));
  await store.init();
  const auth = new AuthStore(path.join(directory, 'auth.db'));
  const owner = Number(await auth.createFirstUser('owner', 'senha de teste muito segura'));
  const other = await auth.createUser('other', 'outra senha de teste segura');
  const vehicle = await store.initializeUser(owner);
  const foreign = await store.initializeUser(other.id);
  const readerToken = auth.createMcpToken(owner, {name:'Leitura',scopes:['gascost:fuel:read']});
  const writerToken = auth.createMcpToken(owner, {name:'Escrita',scopes:['gascost:fuel:write']});
  const endpoint = createMcpEndpoint({store,authStore:auth,secureCookies:false});
  const server = http.createServer((req,res)=>{void endpoint.handle(req,res);});
  const port = await listen(server);
  const clients = [];
  const connect = async token => {
    const client = new Client({name:'write-test',version:'1'}); clients.push(client);
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), {requestInit:{headers:{Authorization:`Bearer ${token}`}}}));
    return client;
  };
  try {
    const reader = await connect(readerToken.token);
    const writer = await connect(writerToken.token);
    const args = {idempotencyKey:crypto.randomUUID(),vehicleId:vehicle.id,date:'2026-12-02',fuelType:'Etanol',liters:20,amount:80,fullTank:false,odometer:1500};
    assert.ok(!(await reader.listTools()).tools.some(t=>t.name==='registrar_abastecimento'));
    await assert.rejects(()=>reader.callTool({name:'registrar_abastecimento',arguments:args}), /not found/);
    const tool = (await writer.listTools()).tools.find(t=>t.name==='registrar_abastecimento');
    assert.equal(tool.annotations.readOnlyHint,false);
    assert.equal(tool.annotations.idempotentHint,true);
    assert.equal((await writer.callTool({name:'registrar_abastecimento',arguments:{...args,vehicleId:foreign.id}})).isError,true);
    assert.equal((await writer.callTool({name:'registrar_abastecimento',arguments:{...args,liters:0}})).isError,true);
    assert.equal((await writer.callTool({name:'registrar_abastecimento',arguments:{...args,date:'2026-02-30'}})).isError,true);
    const first = await writer.callTool({name:'registrar_abastecimento',arguments:args});
    assert.equal(first.structuredContent.criado,true);
    const repeated = await Promise.all(Array.from({length:3},()=>writer.callTool({name:'registrar_abastecimento',arguments:args})));
    assert.ok(repeated.every(r=>r.structuredContent.criado===false));
    assert.equal(store.list(owner).length,1);
    assert.equal(store.list(other.id).length,0);
    assert.equal((await writer.callTool({name:'registrar_abastecimento',arguments:{...args,amount:90}})).isError,true);
    store.close(); await store.init();
    assert.equal((await writer.callTool({name:'registrar_abastecimento',arguments:args})).structuredContent.criado,false);
    store.remove(owner,first.structuredContent.abastecimento.id);
    assert.equal((await writer.callTool({name:'registrar_abastecimento',arguments:args})).isError,true);
    assert.equal(store.list(owner).length,0);
    auth.revokeMcpToken(owner,writerToken.id);
    await assert.rejects(()=>writer.callTool({name:'registrar_abastecimento',arguments:{...args,idempotencyKey:crypto.randomUUID()}}));
  } finally {
    for (const client of clients) await client.close();
    await endpoint.close(); await closeServer(server); store.close(); auth.close();
  }
});

test('MCP remoto exige Bearer e expõe somente ferramentas de leitura', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'gascost-mcp-'));
  const store = new FuelStore(path.join(directory, 'gascost.db'), path.join(directory, 'fuel.json'));
  await store.init();
  const auth = new AuthStore(path.join(directory, 'auth.db'));
  const userId = Number(await auth.createFirstUser('pedro', 'frase de senha muito segura'));
  const other = await auth.createUser('maria', 'outra frase de senha segura');
  const vehicle = await store.initializeUser(userId, { claimUnowned: true });
  const otherVehicle = await store.initializeUser(other.id);
  store.create(userId, { vehicleId: vehicle.id, date: '2026-09-01', time: '08:00', fuelType: 'Gasolina', liters: 40, amount: 240, odometer: 1000, fullTank: true });
  store.create(userId, { vehicleId: vehicle.id, date: '2026-09-05', time: '12:00', fuelType: 'Gasolina', liters: 20, amount: 120, odometer: 1200, fullTank: false, station: 'Posto Teste' });
  store.create(userId, { vehicleId: vehicle.id, date: '2026-09-10', time: '18:00', fuelType: 'Gasolina', liters: 30, amount: 180, odometer: 1500, fullTank: true, station: 'Posto Teste' });
  store.create(other.id, { vehicleId: otherVehicle.id, date: '2026-09-11', fuelType: 'Etanol', liters: 10, amount: 40, fullTank: true });
  const personalToken = auth.createMcpToken(userId, {
    name: 'Teste completo', scopes: ['gascost:fuel:read', 'gascost:maintenance:read'], expiresInDays: 90,
  }).token;

  const endpoint = createMcpEndpoint({ store, authStore: auth, secureCookies: false });
  const server = http.createServer((req, res) => { void endpoint.handle(req, res); });
  const port = await listen(server);
  const url = new URL(`http://127.0.0.1:${port}/mcp`);
  let client;
  let otherClient;
  try {
    const unauthorized = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(unauthorized.status, 401);
    assert.match(unauthorized.headers.get('www-authenticate'), /^Bearer/);

    const transport = new StreamableHTTPClientTransport(url, {
      requestInit: { headers: { Authorization: `Bearer ${personalToken}` } },
    });
    client = new Client({ name: 'gascost-test', version: '1.0.0' });
    await client.connect(transport);

    const listed = await client.listTools();
    const names = listed.tools.map((tool) => tool.name).sort();
    assert.deepEqual(names, [
      'analisar_consumo',
      'analisar_postos',
      'listar_abastecimentos',
      'listar_manutencoes',
      'listar_veiculos',
      'obter_resumo_combustivel',
    ]);
    assert.ok(listed.tools.every((tool) => tool.annotations?.readOnlyHint === true));

    const consumption = await client.callTool({ name: 'analisar_consumo', arguments: { vehicleId: vehicle.id } });
    assert.equal(consumption.isError, undefined);
    assert.equal(consumption.structuredContent.veiculos[0].consumoKmPorLitro, 10);
    assert.equal(consumption.structuredContent.veiculos[0].custoPorKm, 0.6);

    const summary = await client.callTool({ name: 'obter_resumo_combustivel', arguments: { vehicleId: vehicle.id } });
    assert.equal(summary.structuredContent.abastecimentos, 3);
    assert.equal(summary.structuredContent.valor, 540);
    const vehicles = await client.callTool({ name: 'listar_veiculos', arguments: {} });
    assert.equal(vehicles.structuredContent.veiculos.length, 1);
    assert.equal(vehicles.structuredContent.veiculos[0].id, vehicle.id);

    store.createOdometer(userId, {vehicleId:vehicle.id,idempotencyKey:crypto.randomUUID(),date:'2026-09-12',odometer:1600});
    const kmToken=auth.createMcpToken(userId,{name:'Estimativa KM',scopes:['gascost:fuel:read','gascost:odometer:read']}).token;
    const kmClient=new Client({name:'estimate-test',version:'1'});
    try {
      await kmClient.connect(new StreamableHTTPClientTransport(url,{requestInit:{headers:{Authorization:`Bearer ${kmToken}`}}}));
      const analyze=async (filters={}) => (await kmClient.callTool({name:'analisar_consumo',arguments:{vehicleId:vehicle.id,...filters}})).structuredContent.veiculos[0];
      let result=await analyze();
      assert.equal(result.estimativa.distanciaKm,100);
      assert.equal(result.estimativa.consumoKmPorLitro,null);
      assert.equal(result.consumoKmPorLitro,10);
      store.create(userId,{vehicleId:vehicle.id,date:'2026-09-11',fuelType:'Gasolina',liters:10,amount:60,fullTank:false});
      result=await analyze();
      assert.equal(result.estimativa.consumoKmPorLitro,10);
      assert.equal(result.estimativa.litrosAbastecidos,10);
      assert.equal(result.estimativa.custoPorKm,0.6);
      assert.deepEqual(result.ciclos,consumption.structuredContent.veiculos[0].ciclos);
      assert.equal((await analyze({dataFinal:'2026-09-11'})).estimativa,null);
      const restricted=(await client.callTool({name:'analisar_consumo',arguments:{vehicleId:vehicle.id}})).structuredContent.veiculos[0];
      assert.equal(restricted.incluiKmIndependente,false);
      assert.equal(restricted.estimativa,null);
      assert.equal((await kmClient.callTool({name:'analisar_consumo',arguments:{vehicleId:otherVehicle.id}})).isError,true);
      store.create(userId,{vehicleId:vehicle.id,date:'2026-09-13',fuelType:'Gasolina',liters:10,amount:60,odometer:1700,fullTank:true});
      result=await analyze();
      assert.equal(result.estimativa,null);
      assert.equal(result.ciclosCalculados,2);
      assert.equal(result.consumoKmPorLitro,10);
    } finally { await kmClient.close(); }

    // Regressão de isolamento: clientes simultâneos nunca recebem dados alheios.
    const otherToken = auth.createMcpToken(other.id, {
      name: 'Outro usuário', scopes: ['gascost:fuel:read'], expiresInDays: 1,
    }).token;
    otherClient = new Client({ name: 'gascost-other-user', version: '1.0.0' });
    await otherClient.connect(new StreamableHTTPClientTransport(url, {
      requestInit: { headers: { Authorization: `Bearer ${otherToken}` } },
    }));
    await Promise.all(Array.from({ length: 8 }, async () => {
      const [first, second] = await Promise.all([
        client.callTool({ name: 'listar_veiculos', arguments: {} }),
        otherClient.callTool({ name: 'listar_veiculos', arguments: {} }),
      ]);
      assert.deepEqual(first.structuredContent.veiculos.map(v => v.id), [vehicle.id]);
      assert.deepEqual(second.structuredContent.veiculos.map(v => v.id), [otherVehicle.id]);
    }));
  } finally {
    if (otherClient) await otherClient.close();
    if (client) await client.close();
    await endpoint.close();
    await closeServer(server);
    store.close();
    auth.close();
  }
});

test('limita as ferramentas às permissões do token pessoal', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'gascost-mcp-scope-'));
  const store = new FuelStore(path.join(directory, 'gascost.db'));
  const auth = new AuthStore(path.join(directory, 'auth.db'));
  await store.init();
  const userId = Number(await auth.createFirstUser('admin', 'frase de senha muito segura'));
  await store.initializeUser(userId, { claimUnowned: true });
  const token = auth.createMcpToken(userId, { name: 'Só manutenção', scopes: ['gascost:maintenance:read'], expiresInDays: 30 }).token;
  const endpoint = createMcpEndpoint({ store, authStore: auth, secureCookies: false });
  const server = http.createServer((req, res) => { void endpoint.handle(req, res); });
  const port = await listen(server);
  const client = new Client({ name: 'gascost-scope-test', version: '1.0.0' });
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }));
    const listed = await client.listTools();
    assert.deepEqual(listed.tools.map((tool) => tool.name).sort(), ['listar_manutencoes', 'listar_veiculos']);
  } finally {
    await client.close();
    await endpoint.close();
    await closeServer(server);
    store.close();
    auth.close();
  }
});

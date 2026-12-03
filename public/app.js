const state = {
  vehicles: [], entries: [], maintenance: [], odometer: [], editingOdometerId:null, odometerKey:null, selectedVehicleId: '',
  period: 'month', fuel: 'all', editingId: null, editingVehicleId: null,
  filterYear: String(new Date().getFullYear()), filterMonth: 'all',
  editingMaintenanceId: null, deferredInstall: null, currentUser: null,
  mcpTokens: [], users: [], revealedToken: '',
};

const $ = (selector) => document.querySelector(selector);
const money = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const number = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 3 });
const integer = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 0 });
const dateFormat = new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: 'short', year: 'numeric' });
const monthFormat = new Intl.DateTimeFormat('pt-BR', { month: 'short' });
const colors = { Gasolina: '#277c59', Etanol: '#e78546', Diesel: '#5d91a8', GNV: '#9b7cba', Outro: '#9a9588' };
const { calculateConsumption, compareEntriesNewestFirst, latestOdometer } = globalThis.GasCostCalculations;

function localDate() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function dateValue(value) { return new Date(`${value}T12:00:00`); }
function vehicleEntries() { return state.entries.filter((entry) => entry.vehicleId === state.selectedVehicleId).sort(compareEntriesNewestFirst); }
function vehicleMaintenance() { return state.maintenance.filter((item) => item.vehicleId === state.selectedVehicleId); }

function restoreFilters() {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(`gascost.filters.${state.currentUser.id}`)) || {}; } catch { /* Use defaults when storage is unavailable. */ }
  if (['all', 'month', '30', 'year', 'calendar'].includes(saved.period)) state.period = saved.period;
  if (saved.fuel === 'all' || Object.hasOwn(colors, saved.fuel)) state.fuel = saved.fuel;
  if (typeof saved.filterYear === 'string' && /^\d{4}$/.test(saved.filterYear)) state.filterYear = saved.filterYear;
  if (saved.filterMonth === 'all' || /^(0[1-9]|1[0-2])$/.test(saved.filterMonth)) state.filterMonth = saved.filterMonth;
  state.selectedVehicleId = state.vehicles.some((vehicle) => vehicle.id === saved.vehicleId) ? saved.vehicleId : state.vehicles[0]?.id || '';
  $('#period').value = state.period;
  $('#fuel-filter').value = state.fuel;
}

function saveFilters() {
  if (!state.currentUser) return;
  try {
    localStorage.setItem(`gascost.filters.${state.currentUser.id}`, JSON.stringify({
      period: state.period, fuel: state.fuel, filterYear: state.filterYear,
      filterMonth: state.filterMonth, vehicleId: state.selectedVehicleId,
    }));
  } catch { /* Filtering still works when browser storage is blocked or full. */ }
}

function inPeriod(entry) {
  if (state.period === 'all') return true;
  if (state.period === 'calendar') return entry.date.slice(0, 4) === state.filterYear &&
    (state.filterMonth === 'all' || entry.date.slice(5, 7) === state.filterMonth);
  const value = dateValue(entry.date);
  const now = new Date();
  if (state.period === 'month') return value.getMonth() === now.getMonth() && value.getFullYear() === now.getFullYear();
  if (state.period === 'year') return value.getFullYear() === now.getFullYear();
  const limit = new Date(); limit.setHours(0, 0, 0, 0); limit.setDate(limit.getDate() - 30);
  return value >= limit;
}

function fillDateFilters() {
  const years = [...new Set([String(new Date().getFullYear()), state.filterYear,
    ...state.entries.map((entry) => entry.date.slice(0, 4))])].sort((a, b) => Number(b) - Number(a));
  $('#filter-year').replaceChildren(...years.map((year) => new Option(year, year)));
  $('#filter-year').value = state.filterYear;
  $('#filter-month').value = state.filterMonth;
  $('#year-control').hidden = state.period !== 'calendar';
  $('#month-control').hidden = state.period !== 'calendar';
}

function escapeHtml(value) {
  const div = document.createElement('div'); div.textContent = String(value ?? ''); return div.innerHTML;
}

function api(url, options = {}) {
  return fetch(url, options).then(async (response) => {
    if (response.status === 401) { location.replace('/'); throw new Error('Sessão encerrada.'); }
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw Object.assign(new Error(result.error || 'Não foi possível concluir a operação.'),{code:result.code});
    return result;
  });
}

const scopeLabels = {
  'gascost:fuel:read': 'Combustível e análises',
  'gascost:fuel:write': 'Cadastrar abastecimentos (escrita)',
  'gascost:odometer:read': 'Histórico de KM',
  'gascost:odometer:write': 'Registrar KM (escrita)',
  'gascost:maintenance:read': 'Manutenções',
};

function formatAccessDate(timestamp) {
  if (!timestamp) return 'Nunca usado';
  return new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' }).format(new Date(timestamp * 1000));
}

function renderAccessPanel() {
  $('#mcp-token-list').innerHTML = state.mcpTokens.length ? state.mcpTokens.map((token) => `<article class="access-row">
    <div><strong>${escapeHtml(token.name)}</strong><small>${token.scopes.map((scope) => scopeLabels[scope] || scope).map(escapeHtml).join(' · ')}</small><small>Expira em ${formatAccessDate(token.expiresAt)} · ${token.lastUsedAt ? `Último uso: ${formatAccessDate(token.lastUsedAt)}` : 'Ainda não utilizado'}</small></div>
    <button class="delete-button revoke-token" data-token-id="${token.id}" type="button">Revogar</button>
  </article>`).join('') : '<p class="muted-copy access-empty">Nenhuma conexão MCP pessoal criada.</p>';

  if (state.currentUser?.role === 'admin') {
    $('#user-management').hidden = false;
    $('#user-list').innerHTML = state.users.map((user) => `<article class="access-row"><div><strong>${escapeHtml(user.displayName || user.username)}</strong><small>${escapeHtml(user.email || 'E-mail não cadastrado')}</small><small>Login: ${escapeHtml(user.username)}</small><small>${user.role === 'admin' ? 'Administrador' : 'Usuário'} · criado em ${formatAccessDate(Math.floor(user.createdAt / 1000))}</small></div></article>`).join('');
  } else {
    $('#user-management').hidden = true;
  }
}

async function openAccessPanel() {
  try {
    const google=await api('/api/profile/google');
    $('#google-link-status').textContent=google.linked ? 'Sua conta já está vinculada ao Google.' : google.enabled ? 'Use o Google para entrar nesta mesma conta.' : 'Login Google indisponível no momento.';
    $('#google-link-form').hidden=google.linked || !google.enabled;
    $('#google-link-form').reset(); $('#google-link-error').textContent='';
    await loadOAuthConnections();
    const requests = [api('/api/mcp-tokens')];
    if (state.currentUser?.role === 'admin') requests.push(api('/api/users'));
    if (state.currentUser?.role === 'admin') renderBeta(await api('/api/admin/beta'));
    const [tokens, users = []] = await Promise.all(requests);
    state.mcpTokens = tokens; state.users = users; state.revealedToken = '';
    $('#new-token').hidden = true; $('#new-token-value').textContent = '';
    renderAccessPanel(); $('#access-dialog').showModal();
  } catch (error) { toast(error.message); }
}

function renderBeta(beta) {
  $('#beta-summary').textContent=`${beta.paused ? 'Novos cadastros pausados' : 'Cadastros por convite ativos'} · ${beta.registeredUsers} de ${beta.maxUsers} contas com Google · ${beta.invites.length} convites`;
  $('#beta-settings-form').elements.maxUsers.value=beta.maxUsers;
  $('#beta-settings-form').elements.paused.checked=beta.paused;
  $('#beta-invites').innerHTML=beta.invites.length ? beta.invites.map(invite=>`<article class="access-row"><div><strong>${escapeHtml(invite.email)}</strong><small>${invite.registered ? `Já entrou · ${escapeHtml(invite.name || 'Conta criada')}` : 'Aguardando primeiro acesso'}</small></div><button type="button" class="delete-button" data-invite-id="${invite.id}">Remover convite</button></article>`).join('') : '<p>Nenhum convite cadastrado.</p>';
}

async function updateBeta(path,method,body) {
  $('#beta-error').textContent='';
  const options={method,headers:{'Content-Type':'application/json'}};
  if(body) options.body=JSON.stringify(body);
  renderBeta(await api(path,options));
}
$('#beta-settings-form').addEventListener('submit',async event=>{
  event.preventDefault();const form=event.currentTarget,button=form.querySelector('button');button.disabled=true;
  try {await updateBeta('/api/admin/beta','PUT',{maxUsers:Number(form.elements.maxUsers.value),paused:form.elements.paused.checked});toast('Configurações do beta salvas.');}
  catch(error){$('#beta-error').textContent=error.message;}finally{button.disabled=false;}
});
$('#beta-invite-form').addEventListener('submit',async event=>{
  event.preventDefault();const form=event.currentTarget,button=form.querySelector('button');button.disabled=true;
  try{await updateBeta('/api/admin/beta/invites','POST',{email:form.elements.email.value});form.reset();toast('Convite cadastrado.');}
  catch(error){$('#beta-error').textContent=error.message;}finally{button.disabled=false;}
});
$('#beta-invites').addEventListener('click',async event=>{
  const button=event.target.closest('[data-invite-id]');if(!button)return;
  if(!confirm('Remover este convite? Uma conta já criada continuará com acesso.'))return;
  button.disabled=true;
  try{await updateBeta(`/api/admin/beta/invites/${button.dataset.inviteId}`,'DELETE');}
  catch(error){$('#beta-error').textContent=error.message;button.disabled=false;}
});

async function loadOAuthConnections() {
  const connections = await api('/api/oauth-connections');
  $('#oauth-connections').replaceChildren(...connections.map((connection) => {
    const row = document.createElement('article'); row.className = 'access-row';
    const description = document.createElement('div');
    const title = document.createElement('strong'); title.textContent = connection.client || 'Aplicativo de IA';
    const detail = document.createElement('small'); detail.textContent = `${connection.scopes.split(' ').map((s) => scopeLabels[s] || 'Renovação automática').join(' · ')} · Expira em ${formatAccessDate(connection.expires)}`;
    description.append(title, detail);
    const button = document.createElement('button'); button.type = 'button'; button.className = 'delete-button'; button.textContent = 'Desconectar';
    button.addEventListener('click', async () => {
      try { await api(`/api/oauth-connections/${connection.id}`, { method: 'DELETE' }); await loadOAuthConnections(); toast('Conexão revogada.'); }
      catch (error) { toast(error.message); }
    });
    row.append(description, button); return row;
  }));
  if (!connections.length) $('#oauth-connections').textContent = 'Nenhum aplicativo de IA conectado.';
}

function render() {
  fillDateFilters();
  saveFilters();
  const allVehicleEntries = vehicleEntries();
  const periodEntries = allVehicleEntries.filter(inPeriod);
  const visible = periodEntries.filter((entry) => state.fuel === 'all' || entry.fuelType === state.fuel);
  const total = periodEntries.reduce((sum, entry) => sum + entry.amount, 0);
  const liters = periodEntries.reduce((sum, entry) => sum + entry.liters, 0);
  const allConsumption = calculateConsumption(allVehicleEntries, state.odometer.filter(row => row.vehicleId === state.selectedVehicleId));
  const periodSamples = allConsumption.samples.filter(inPeriod);
  const sampleDistance = periodSamples.reduce((sum, sample) => sum + sample.distance, 0);
  const sampleLiters = periodSamples.reduce((sum, sample) => sum + sample.liters, 0);
  const sampleAmount = periodSamples.reduce((sum, sample) => sum + sample.amount, 0);
  const consumption = sampleLiters ? sampleDistance / sampleLiters : null;
  const costPerKm = sampleDistance ? sampleAmount / sampleDistance : null;

  $('#total-spent').textContent = money.format(total);
  $('#total-liters').textContent = `${number.format(liters)} L`;
  $('#average-price').textContent = `${money.format(liters ? total / liters : 0)}/L`;
  $('#entry-count').textContent = periodEntries.length === 1 ? '1 abastecimento' : `${periodEntries.length} abastecimentos`;
  $('#average-consumption').textContent = consumption ? `${number.format(consumption)} km/L` : '— km/L';
  $('#cost-per-km').textContent = costPerKm ? `${money.format(costPerKm)} por km` : 'Complete dois tanques com hodômetro';
  const estimate = allConsumption.estimates.filter(inPeriod).at(-1);
  $('#consumption-estimate').hidden = !estimate;
  $('#estimate-value').textContent = estimate ? (estimate.kmPerLiter === null ? `${integer.format(estimate.distance)} km percorridos` : `≈ ${number.format(estimate.kmPerLiter)} km/L`) : '';
  $('#estimate-details').textContent = estimate
    ? `${integer.format(estimate.distance)} km / ${number.format(estimate.liters)} L abastecidos, de ${dateFormat.format(dateValue(estimate.fromDate))} até ${dateFormat.format(dateValue(estimate.date))}. ${estimate.startsFull ? 'Desde o último tanque completo.' : 'Referência inicial parcial.'} Não considera a variação do combustível restante no tanque. Ao completar com hodômetro, o ciclo será recalculado como consumo medido.`
    : '';

  const sampleMap = new Map(allConsumption.samples.map((sample) => [sample.entryId, sample]));
  const estimateMap = new Map(allConsumption.estimates.map((sample) => [sample.entryId, sample]));
  $('#entries').innerHTML = visible.map((entry) => {
    const sample = sampleMap.get(entry.id);
    const provisional = estimateMap.get(entry.id);
    const entryDate = `${dateFormat.format(dateValue(entry.date))}${entry.time ? ` às ${escapeHtml(entry.time)}` : ''}`;
    const details = [entryDate, entry.station && escapeHtml(entry.station), entry.odometer !== null && `${integer.format(entry.odometer)} km`].filter(Boolean).join(' · ');
    return `<article class="entry">
      <span class="fuel-dot" style="color:${colors[entry.fuelType] || colors.Outro}">●</span>
      <div class="entry-main"><strong>${escapeHtml(entry.fuelType)}</strong><small>${details}</small>${sample ? `<em>Medido: ${number.format(sample.kmPerLiter)} km/L · ${money.format(sample.costPerKm)}/km</em>` : provisional ? `<em>Estimativa: ≈ ${number.format(provisional.kmPerLiter)} km/L</em>` : ''}</div>
      <div class="entry-number"><strong>${number.format(entry.liters)} L</strong><small>${money.format(entry.amount / entry.liters)}/L</small></div>
      <div class="entry-number"><strong>${money.format(entry.amount)}</strong><small>${entry.fullTank ? 'tanque completo' : 'abastecimento parcial'}</small></div>
      <div class="entry-actions"><button class="edit-button" data-edit="${entry.id}" type="button" aria-label="Editar abastecimento">✎</button><button class="delete-button" data-delete="${entry.id}" type="button" aria-label="Excluir abastecimento">×</button></div>
    </article>`;
  }).join('');
  $('#empty-state').hidden = visible.length > 0;
  renderFuelChart(periodEntries, allConsumption);
  renderMonthlyChart(allVehicleEntries);
  renderStations(periodEntries);
  renderMaintenance();
  renderOdometer();
}

function renderFuelChart(entries, consumption) {
  const fuels = entries.reduce((acc, entry) => {
    const current = acc[entry.fuelType] || { amount: 0, liters: 0, count: 0 };
    current.amount += entry.amount; current.liters += entry.liters; current.count += 1; acc[entry.fuelType] = current; return acc;
  }, {});
  const totalAmount = entries.reduce((sum, entry) => sum + entry.amount, 0);
  const sorted = Object.entries(fuels).sort((a, b) => b[1].amount - a[1].amount);
  $('#fuel-chart').innerHTML = sorted.length ? sorted.map(([fuel, values]) => {
    const share = values.amount / totalAmount * 100; const average = values.amount / values.liters;
    return `<div class="chart-row"><div class="chart-label"><span class="chart-dot" style="background:${colors[fuel] || colors.Outro}"></span><strong>${escapeHtml(fuel)}</strong><small>${values.count} ${values.count === 1 ? 'abastecimento' : 'abastecimentos'}</small></div><div class="bar-track" title="${Math.round(share)}% dos gastos"><div class="bar" style="width:${share}%;background:${colors[fuel] || colors.Outro}"></div></div><div class="chart-average"><strong>${money.format(average)}/L</strong><small>${Math.round(share)}% dos gastos</small></div></div>`;
  }).join('') : '<p class="muted-copy">As médias aparecerão depois do primeiro registro.</p>';

  const samples = consumption.samples;
  let insight = sorted.length ? `${sorted[0][0]} representa ${Math.round(sorted[0][1].amount / totalAmount * 100)}% dos gastos, com média de ${money.format(sorted[0][1].amount / sorted[0][1].liters)} por litro.` : 'Adicione registros para descobrir seu combustível mais usado.';
  if (samples.length >= 3) {
    const latest = samples.at(-1); const prior = samples.slice(0, -1); const priorAverage = prior.reduce((sum, sample) => sum + sample.distance, 0) / prior.reduce((sum, sample) => sum + sample.liters, 0);
    if (latest.kmPerLiter < priorAverage * 0.85) insight = `Atenção: o consumo mais recente ficou ${Math.round((1 - latest.kmPerLiter / priorAverage) * 100)}% abaixo da média anterior.`;
  }
  $('#insight-text').textContent = insight;
}

function lastSixMonths() {
  const calendar = state.period === 'calendar';
  const now = calendar ? new Date(Number(state.filterYear), state.filterMonth === 'all' ? 11 : Number(state.filterMonth) - 1, 1) : new Date();
  const months = [];
  for (let offset = calendar && state.filterMonth === 'all' ? 11 : 5; offset >= 0; offset -= 1) {
    const value = new Date(now.getFullYear(), now.getMonth() - offset, 1);
    months.push({ key: `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}`, label: monthFormat.format(value).replace('.', '') });
  }
  return months;
}

function renderMonthlyChart(entries) {
  const months = lastSixMonths().map((month) => ({ ...month, amount: 0, liters: 0 }));
  $('#monthly-chart').style.gridTemplateColumns = `repeat(${months.length}, minmax(36px, 1fr))`;
  const lookup = new Map(months.map((month) => [month.key, month]));
  entries.forEach((entry) => { const month = lookup.get(entry.date.slice(0, 7)); if (month) { month.amount += entry.amount; month.liters += entry.liters; } });
  const maximum = Math.max(...months.map((month) => month.amount), 1);
  $('#monthly-chart').innerHTML = months.map((month) => `<div class="month-column"><strong>${month.amount ? money.format(month.amount) : '—'}</strong><div class="month-track"><span style="height:${Math.max(month.amount ? 8 : 0, month.amount / maximum * 100)}%"></span></div><small>${escapeHtml(month.label)}</small></div>`).join('');
  const current = months.at(-1).amount; const previous = months.at(-2).amount;
  if (state.period === 'calendar' && state.filterMonth === 'all') {
    $('#month-comparison').textContent = state.filterYear; $('#month-comparison').className = 'comparison'; return;
  }
  if (!previous) { $('#month-comparison').textContent = current ? 'Primeiro mês comparável' : 'Sem dados recentes'; $('#month-comparison').className = 'comparison'; }
  else {
    const change = (current - previous) / previous * 100;
    $('#month-comparison').textContent = `${change > 0 ? '↑' : change < 0 ? '↓' : '→'} ${Math.abs(change).toFixed(0)}% vs. mês anterior`;
    $('#month-comparison').className = `comparison ${change > 0 ? 'up' : 'down'}`;
  }
}

function renderStations(entries) {
  const withStation = entries.filter((entry) => entry.station);
  const stations = Object.values(withStation.reduce((acc, entry) => {
    const key = entry.station.toLocaleLowerCase('pt-BR');
    acc[key] ||= { name: entry.station, amount: 0, liters: 0, count: 0 };
    acc[key].amount += entry.amount; acc[key].liters += entry.liters; acc[key].count += 1; return acc;
  }, {})).sort((a, b) => a.amount / a.liters - b.amount / b.liters);
  if (!stations.length) { $('#station-list').innerHTML = '<div class="empty-inline"><strong>Informe o posto ao abastecer</strong><span>Assim você descobre onde costuma pagar menos.</span></div>'; return; }
  const minimumByFuel = {};
  withStation.forEach((entry) => { const price = entry.amount / entry.liters; minimumByFuel[entry.fuelType] = Math.min(minimumByFuel[entry.fuelType] ?? Infinity, price); });
  const potential = withStation.reduce((sum, entry) => sum + Math.max(0, entry.amount / entry.liters - minimumByFuel[entry.fuelType]) * entry.liters, 0);
  $('#station-list').innerHTML = `${stations.map((station, index) => `<div class="station-row"><span class="station-rank">${index + 1}</span><div><strong>${escapeHtml(station.name)}</strong><small>${station.count} ${station.count === 1 ? 'visita' : 'visitas'} · ${number.format(station.liters)} L</small></div><b>${money.format(station.amount / station.liters)}/L</b></div>`).join('')}<p class="station-saving">Economia potencial no período: <strong>${money.format(potential)}</strong></p>`;
}

function maintenanceStatus(item, latestOdometer) {
  const today = dateValue(localDate()); const inThirtyDays = new Date(today); inThirtyDays.setDate(inThirtyDays.getDate() + 30);
  const dueDate = item.nextDate && dateValue(item.nextDate) <= today;
  const soonDate = item.nextDate && dateValue(item.nextDate) <= inThirtyDays;
  const dueKm = item.nextOdometer !== null && latestOdometer !== null && item.nextOdometer <= latestOdometer;
  const soonKm = item.nextOdometer !== null && latestOdometer !== null && item.nextOdometer - latestOdometer <= 1000;
  if (dueDate || dueKm) return { level: 2, label: 'Vencida' };
  if (soonDate || soonKm) return { level: 1, label: 'Próxima' };
  return { level: 0, label: '' };
}

function renderMaintenance() {
  const items = vehicleMaintenance();
  const current = latestOdometer(vehicleEntries(), items, state.odometer.filter(row=>row.vehicleId===state.selectedVehicleId));
  const enriched = items.map((item) => ({ item, status: maintenanceStatus(item, current?.odometer ?? null) }))
    .sort((a, b) => b.status.level - a.status.level || b.item.date.localeCompare(a.item.date));
  $('#maintenance-list').innerHTML = enriched.map(({ item, status }) => {
    const next = [item.nextDate && `até ${dateFormat.format(dateValue(item.nextDate))}`, item.nextOdometer !== null && `aos ${integer.format(item.nextOdometer)} km`].filter(Boolean).join(' ou ');
    return `<article class="maintenance-item"><span class="maintenance-icon">${escapeHtml(item.category.slice(0, 1))}</span><div class="maintenance-main"><strong>${escapeHtml(item.description)}</strong><small>${escapeHtml(item.category)} · ${dateFormat.format(dateValue(item.date))}${item.odometer !== null ? ` · ${integer.format(item.odometer)} km` : ''}</small>${next ? `<em>Próximo: ${escapeHtml(next)}</em>` : ''}</div>${status.label ? `<span class="status-badge status-${status.level}">${status.label}</span>` : ''}<b>${item.amount !== null ? money.format(item.amount) : '—'}</b><div class="entry-actions"><button class="edit-button" data-maintenance-edit="${item.id}" type="button" aria-label="Editar manutenção">✎</button><button class="delete-button" data-maintenance-delete="${item.id}" type="button" aria-label="Excluir manutenção">×</button></div></article>`;
  }).join('');
  $('#maintenance-empty').hidden = items.length > 0;
  const alerts = enriched.filter(({ status }) => status.level > 0);
  $('#reminder-banner').hidden = alerts.length === 0;
  if (alerts.length) $('#reminder-title').textContent = alerts.length === 1 ? `1 cuidado ${alerts[0].status.level === 2 ? 'vencido' : 'se aproximando'}` : `${alerts.length} cuidados precisam de atenção`;
}

function fillVehicleSelectors() {
  const options = state.vehicles.map((vehicle) => `<option value="${vehicle.id}">${escapeHtml(vehicle.name)}${vehicle.plate ? ` · ${escapeHtml(vehicle.plate)}` : ''}</option>`).join('');
  ['#vehicle-filter', '#entry-vehicle', '#maintenance-vehicle', '#odometer-vehicle'].forEach((selector) => { $(selector).innerHTML = options; });
  $('#vehicle-filter').value = state.selectedVehicleId; $('#entry-vehicle').value = state.selectedVehicleId; $('#maintenance-vehicle').value = state.selectedVehicleId;
}

function renderOdometer() {
  const records=state.odometer.filter(row=>row.vehicleId===state.selectedVehicleId).sort(compareEntriesNewestFirst);
  const current=latestOdometer(vehicleEntries(),vehicleMaintenance(),records);
  $('#current-odometer').textContent=current ? `${number.format(current.odometer)} km` : 'Hodômetro não informado';
  $('#current-odometer-date').textContent=current ? `Último registro: ${dateFormat.format(dateValue(current.date))}${current.time ? ` às ${current.time}` : ''}` : '';
  $('#odometer-empty').hidden=records.length>0;
  $('#odometer-list').innerHTML=records.map(row=>`<article class="maintenance-item"><span class="maintenance-icon">km</span><div class="maintenance-main"><strong>${number.format(row.odometer)} km</strong><small>${dateFormat.format(dateValue(row.date))} ${escapeHtml(row.time)}</small><small>${escapeHtml(row.notes)}</small></div><div class="entry-actions"><button type="button" class="edit-button" data-km-edit="${row.id}" aria-label="Editar KM">✎</button><button type="button" class="delete-button" data-km-delete="${row.id}" aria-label="Excluir KM">×</button></div></article>`).join('');
}
function openOdometerForm(row=null) {
  const form=$('#odometer-form'); form.reset(); state.editingOdometerId=row?.id || null; state.odometerKey=crypto.randomUUID();
  $('#odometer-error').textContent=''; $('#odometer-title').textContent=row ? 'Editar quilometragem' : 'Atualizar quilometragem';
  form.elements.vehicleId.value=row?.vehicleId || state.selectedVehicleId;
  form.elements.date.value=row?.date || localDate();
  const now=new Date(); form.elements.time.value=row ? row.time : `${String(now.getHours()).padStart(2,'0')}:${String(now.getMinutes()).padStart(2,'0')}`;
  form.elements.odometer.value=row?.odometer ?? ''; form.elements.notes.value=row?.notes || '';
  $('#odometer-dialog').showModal();
}
$('#add-odometer').addEventListener('click',()=>openOdometerForm());
$('#odometer-form').addEventListener('submit',async event=>{
  event.preventDefault(); const form=event.currentTarget; const button=form.querySelector('[type="submit"]'); button.disabled=true;
  const data={...Object.fromEntries(new FormData(form)),idempotencyKey:state.odometerKey};
  const id=state.editingOdometerId;
  const send=()=>api(id ? `/api/odometer/${id}` : '/api/odometer',{method:id ? 'PUT':'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
  try {
    let result;
    try { result=await send(); } catch(error) {
      if(error.code!=='ODOMETER_ORDER' || !confirm(`${error.message}\nDeseja salvar mesmo assim?`)) throw error;
      data.confirmInconsistent=true; result=await send();
    }
    const row=id ? result : result.registro;
    state.odometer=[row,...state.odometer.filter(item=>item.id!==row.id)];
    closeDialog($('#odometer-dialog')); render(); toast('Quilometragem salva. Alertas atualizados.');
  } catch(error) { $('#odometer-error').textContent=error.message; } finally { button.disabled=false; }
});
$('#odometer-list').addEventListener('click',async event=>{
  const edit=event.target.closest('[data-km-edit]')?.dataset.kmEdit;
  if(edit) { openOdometerForm(state.odometer.find(row=>row.id===edit)); return; }
  const id=event.target.closest('[data-km-delete]')?.dataset.kmDelete;
  if(!id || !confirm('Excluir este registro de KM?')) return;
  try { await api(`/api/odometer/${id}`,{method:'DELETE'}); state.odometer=state.odometer.filter(row=>row.id!==id); render(); } catch(error) { toast(error.message); }
});

function openEntryForm(entry = null) {
  const form = $('#entry-form'); form.reset(); $('#form-error').textContent = ''; state.editingId = entry?.id || null;
  $('#form-eyebrow').textContent = entry ? 'AJUSTAR REGISTRO' : 'NOVO REGISTRO'; $('#form-title').textContent = entry ? 'Editar abastecimento' : 'Adicionar abastecimento'; $('#save-entry').textContent = entry ? 'Salvar alterações' : 'Salvar abastecimento';
  form.elements.vehicleId.value = entry?.vehicleId || state.selectedVehicleId; form.elements.date.value = entry?.date || localDate(); form.elements.time.value = entry?.time || '';
  if (entry) { form.elements.fuelType.value = entry.fuelType; form.elements.liters.value = entry.liters; form.elements.amount.value = entry.amount; form.elements.odometer.value = entry.odometer ?? ''; form.elements.fullTank.checked = entry.fullTank; form.elements.station.value = entry.station || ''; form.elements.notes.value = entry.notes || ''; }
  $('#entry-dialog').showModal();
}

function openVehicleForm(vehicle = null) {
  const form = $('#vehicle-form'); form.reset(); $('#vehicle-error').textContent = ''; state.editingVehicleId = vehicle?.id || null;
  $('#vehicle-eyebrow').textContent = vehicle ? 'AJUSTAR VEÍCULO' : 'NOVO VEÍCULO'; $('#vehicle-title').textContent = vehicle ? 'Editar veículo' : 'Adicionar veículo';
  if (vehicle) ['name', 'make', 'model', 'plate', 'fuelType'].forEach((field) => { form.elements[field].value = vehicle[field] || ''; });
  $('#vehicle-dialog').showModal();
}

function openMaintenanceForm(item = null) {
  const form = $('#maintenance-form'); form.reset(); $('#maintenance-error').textContent = ''; state.editingMaintenanceId = item?.id || null;
  $('#maintenance-eyebrow').textContent = item ? 'AJUSTAR REGISTRO' : 'NOVO REGISTRO'; $('#maintenance-title').textContent = item ? 'Editar manutenção' : 'Adicionar manutenção';
  form.elements.vehicleId.value = item?.vehicleId || state.selectedVehicleId; form.elements.date.value = item?.date || localDate();
  if (item) ['category', 'description', 'odometer', 'amount', 'nextDate', 'nextOdometer', 'notes'].forEach((field) => { form.elements[field].value = item[field] ?? ''; });
  $('#maintenance-dialog').showModal();
}

function closeDialog(dialog) { dialog.close(); }
function toast(message) { const element = $('#toast'); element.textContent = message; element.classList.add('show'); clearTimeout(toast.timeout); toast.timeout = setTimeout(() => element.classList.remove('show'), 2400); }

async function submitJson(form, endpoint, method) {
  const formData = new FormData(form); const data = Object.fromEntries(formData);
  if (form === $('#entry-form')) data.fullTank = formData.has('fullTank');
  return api(endpoint, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
}

$('#entry-form').addEventListener('submit', async (event) => {
  event.preventDefault(); const id = state.editingId;
  try {
    const result = await submitJson(event.currentTarget, id ? `/api/entries/${id}` : '/api/entries', id ? 'PUT' : 'POST');
    state.entries = id ? state.entries.map((item) => item.id === id ? result : item) : [result, ...state.entries];
    closeDialog($('#entry-dialog')); render(); toast(id ? 'Abastecimento atualizado.' : 'Abastecimento salvo.');
  } catch (error) { $('#form-error').textContent = error.message; }
});

$('#vehicle-form').addEventListener('submit', async (event) => {
  event.preventDefault(); const id = state.editingVehicleId;
  try {
    const result = await submitJson(event.currentTarget, id ? `/api/vehicles/${id}` : '/api/vehicles', id ? 'PUT' : 'POST');
    state.vehicles = id ? state.vehicles.map((item) => item.id === id ? result : item) : [...state.vehicles, result]; state.selectedVehicleId = result.id;
    fillVehicleSelectors(); closeDialog($('#vehicle-dialog')); render(); toast(id ? 'Veículo atualizado.' : 'Veículo adicionado.');
  } catch (error) { $('#vehicle-error').textContent = error.message; }
});

$('#maintenance-form').addEventListener('submit', async (event) => {
  event.preventDefault(); const id = state.editingMaintenanceId;
  try {
    const result = await submitJson(event.currentTarget, id ? `/api/maintenance/${id}` : '/api/maintenance', id ? 'PUT' : 'POST');
    state.maintenance = id ? state.maintenance.map((item) => item.id === id ? result : item) : [result, ...state.maintenance];
    closeDialog($('#maintenance-dialog')); render(); toast(id ? 'Manutenção atualizada.' : 'Manutenção salva.');
  } catch (error) { $('#maintenance-error').textContent = error.message; }
});

$('#entries').addEventListener('click', async (event) => {
  const editId = event.target.closest('[data-edit]')?.dataset.edit;
  if (editId) { const entry = state.entries.find((item) => item.id === editId); if (entry) openEntryForm(entry); return; }
  const deleteId = event.target.closest('[data-delete]')?.dataset.delete;
  if (!deleteId || !confirm('Excluir este abastecimento?')) return;
  try { await api(`/api/entries/${deleteId}`, { method: 'DELETE' }); state.entries = state.entries.filter((item) => item.id !== deleteId); render(); toast('Abastecimento excluído.'); } catch (error) { toast(error.message); }
});

$('#maintenance-list').addEventListener('click', async (event) => {
  const editId = event.target.closest('[data-maintenance-edit]')?.dataset.maintenanceEdit;
  if (editId) { const item = state.maintenance.find((record) => record.id === editId); if (item) openMaintenanceForm(item); return; }
  const deleteId = event.target.closest('[data-maintenance-delete]')?.dataset.maintenanceDelete;
  if (!deleteId || !confirm('Excluir este registro de manutenção?')) return;
  try { await api(`/api/maintenance/${deleteId}`, { method: 'DELETE' }); state.maintenance = state.maintenance.filter((item) => item.id !== deleteId); render(); toast('Manutenção excluída.'); } catch (error) { toast(error.message); }
});

function csvCell(value) {
  let text = String(value ?? '');
  if (/^[\s]*[=+@-]|^[\t\r\n]/u.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}
function xmlEscape(value) { return String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&apos;'); }
function download(content, type, filename) { const url = URL.createObjectURL(new Blob([content], { type })); const link = document.createElement('a'); link.href = url; link.download = filename; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); }
function exportRows() {
  const vehicle = state.vehicles.find((item) => item.id === state.selectedVehicleId);
  return vehicleEntries().map((entry) => [entry.date, entry.time || '', vehicle?.name || '', entry.fuelType, entry.liters, entry.amount, (entry.amount / entry.liters).toFixed(3), entry.odometer ?? '', entry.fullTank ? 'Sim' : 'Não', entry.station, entry.notes]);
}

$('#export-csv').addEventListener('click', () => {
  const headings = ['Data', 'Hora', 'Veículo', 'Combustível', 'Litros', 'Valor', 'Preço por litro', 'Hodômetro', 'Tanque completo', 'Posto', 'Observações'];
  const csv = [headings, ...exportRows()].map((row) => row.map(csvCell).join(';')).join('\r\n'); download(`\ufeff${csv}`, 'text/csv;charset=utf-8', `gascost-${localDate()}.csv`); toast('Relatório CSV preparado.');
});

$('#export-excel').addEventListener('click', () => {
  const headings = ['Data', 'Hora', 'Veículo', 'Combustível', 'Litros', 'Valor', 'Preço por litro', 'Hodômetro', 'Tanque completo', 'Posto', 'Observações'];
  const sheet = [headings, ...exportRows()].map((row) => `<Row>${row.map((cell) => `<Cell><Data ss:Type="String">${xmlEscape(cell)}</Data></Cell>`).join('')}</Row>`).join('');
  const maintenanceRows = vehicleMaintenance().map((item) => [item.date, item.category, item.description, item.odometer ?? '', item.amount ?? '', item.nextDate, item.nextOdometer ?? '', item.notes]);
  const maintenanceHeadings = ['Data', 'Categoria', 'Descrição', 'Hodômetro', 'Valor', 'Próxima data', 'Próxima quilometragem', 'Observações'];
  const maintenanceSheet = [maintenanceHeadings, ...maintenanceRows].map((row) => `<Row>${row.map((cell) => `<Cell><Data ss:Type="String">${xmlEscape(cell)}</Data></Cell>`).join('')}</Row>`).join('');
  const workbook = `<?xml version="1.0"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Worksheet ss:Name="Abastecimentos"><Table>${sheet}</Table></Worksheet><Worksheet ss:Name="Manutenção"><Table>${maintenanceSheet}</Table></Worksheet></Workbook>`;
  download(workbook, 'application/vnd.ms-excel', `gascost-${localDate()}.xls`); toast('Planilha preparada.');
});

$('#download-backup').addEventListener('click', async () => {
  try { const backup = await api('/api/backup'); download(JSON.stringify(backup, null, 2), 'application/json', `gascost-backup-${localDate()}.json`); toast('Backup completo preparado.'); } catch (error) { toast(error.message); }
});

document.querySelectorAll('[data-open-access]').forEach((button) => button.addEventListener('click', openAccessPanel));
$('#mcp-token-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget; const data = Object.fromEntries(new FormData(form));
  data.scopes = [...form.querySelectorAll('[name="scopes"]:checked')].map((input) => input.value);
  data.expiresInDays = Number(data.expiresInDays);
  $('#mcp-token-error').textContent = '';
  try {
    const created = await api('/api/mcp-tokens', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
    state.revealedToken = created.token; $('#new-token-value').textContent = created.token; $('#new-token').hidden = false;
    state.mcpTokens = await api('/api/mcp-tokens'); renderAccessPanel(); form.reset();
    form.querySelectorAll('[name="scopes"]').forEach((input) => { input.checked = ['gascost:fuel:read','gascost:maintenance:read'].includes(input.value); });
  } catch (error) { $('#mcp-token-error').textContent = error.message; }
});

$('#copy-token').addEventListener('click', async () => {
  if (!state.revealedToken) return;
  try { await navigator.clipboard.writeText(state.revealedToken); toast('Token copiado.'); }
  catch { toast('Não foi possível copiar automaticamente. Selecione o token acima.'); }
});

$('#mcp-token-list').addEventListener('click', async (event) => {
  const button = event.target.closest('.revoke-token'); if (!button) return;
  if (!confirm('Revogar esta conexão MCP agora?')) return;
  try {
    await api(`/api/mcp-tokens/${button.dataset.tokenId}`, { method: 'DELETE' });
    state.mcpTokens = await api('/api/mcp-tokens'); renderAccessPanel(); toast('Acesso MCP revogado.');
  } catch (error) { toast(error.message); }
});

$('#user-form').addEventListener('submit', async (event) => {
  event.preventDefault(); const form = event.currentTarget; const data = Object.fromEntries(new FormData(form));
  $('#user-error').textContent = '';
  try {
    await api('/api/users', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
    state.users = await api('/api/users'); renderAccessPanel(); form.reset(); toast('Usuário criado com dados separados.');
  } catch (error) { $('#user-error').textContent = error.message; }
});

$('#google-link-form').addEventListener('submit', async event => {
  event.preventDefault(); const form=event.currentTarget, button=form.querySelector('button'); button.disabled=true;
  $('#google-link-error').textContent='';
  try {
    const result=await api('/api/profile/google/link',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(Object.fromEntries(new FormData(form)))});
    form.reset(); location.assign(result.redirect);
  } catch(error) {form.reset(); $('#google-link-error').textContent=error.message;}
  finally {button.disabled=false;}
});
$('#password-form').addEventListener('submit', async (event) => {
  event.preventDefault(); const form = event.currentTarget; const data = Object.fromEntries(new FormData(form));
  $('#password-error').textContent = '';
  try {
    await api('/api/profile/password', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
    location.replace('/');
  } catch (error) { $('#password-error').textContent = error.message; }
});

$('#vehicle-filter').addEventListener('change', (event) => { state.selectedVehicleId = event.target.value; fillVehicleSelectors(); render(); });
$('#period').addEventListener('change', (event) => { state.period = event.target.value; render(); });
$('#filter-year').addEventListener('change', (event) => { state.filterYear = event.target.value; render(); });
$('#filter-month').addEventListener('change', (event) => { state.filterMonth = event.target.value; render(); });
$('#fuel-filter').addEventListener('change', (event) => { state.fuel = event.target.value; render(); });
$('#open-form').addEventListener('click', () => openEntryForm());
document.querySelectorAll('[data-open-form]').forEach((button) => button.addEventListener('click', () => openEntryForm()));
$('#add-vehicle').addEventListener('click', () => openVehicleForm());
$('#manage-vehicle').addEventListener('click', () => openVehicleForm(state.vehicles.find((vehicle) => vehicle.id === state.selectedVehicleId)));
$('#add-maintenance').addEventListener('click', () => openMaintenanceForm());
$('#reminder-banner').addEventListener('click', () => $('#maintenance-section').scrollIntoView({ behavior: 'smooth' }));
document.querySelectorAll('[data-close-dialog]').forEach((button) => button.addEventListener('click', () => closeDialog(button.closest('dialog'))));
document.querySelectorAll('dialog').forEach((dialog) => dialog.addEventListener('click', (event) => { if (event.target === dialog) closeDialog(dialog); }));
$('#access-dialog').addEventListener('close', () => { state.revealedToken = ''; $('#new-token-value').textContent = ''; $('#new-token').hidden = true; });
$('#logout').addEventListener('click', async () => { try { await api('/api/auth/logout', { method: 'POST' }); } finally { location.replace('/'); } });

window.addEventListener('beforeinstallprompt', (event) => { event.preventDefault(); state.deferredInstall = event; $('#install-app').hidden = false; });
$('#install-app').addEventListener('click', async () => { if (!state.deferredInstall) return; state.deferredInstall.prompt(); await state.deferredInstall.userChoice; state.deferredInstall = null; $('#install-app').hidden = true; });
window.addEventListener('appinstalled', () => { state.deferredInstall = null; $('#install-app').hidden = true; toast('GasCost instalado.'); });

async function initialize() {
  try {
    const status = await api('/api/auth/status'); if (!status.authenticated) return location.replace('/'); state.currentUser = status.user; $('#current-user').textContent = status.user.displayName || status.user.username;
    [state.vehicles, state.entries, state.maintenance, state.odometer] = await Promise.all([api('/api/vehicles'), api('/api/entries'), api('/api/maintenance'), api('/api/odometer')]);
    restoreFilters();
    fillVehicleSelectors(); render();
    const googleLink=new URLSearchParams(location.search).get('googleLink');
    if (googleLink) {
      await openAccessPanel();
      if (googleLink === 'success') toast('Google vinculado. Seus dados foram preservados.');
      else $('#google-link-error').textContent='Não foi possível vincular. A sessão pode ter expirado, o acesso pode ter sido cancelado ou o Google já está vinculado a outro usuário. Nenhum dado foi transferido.';
      history.replaceState({},'', '/');
    }
    if (new URLSearchParams(location.search).get('novo') === '1') { openEntryForm(); history.replaceState({}, '', '/'); }
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('/service-worker.js').catch(() => {});
  } catch (error) { toast(error.message || 'Não foi possível carregar seus dados.'); }
}

initialize();

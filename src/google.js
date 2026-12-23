import { dayCloseInstant } from './freshness.js';

// Gasto diario de Google Ads. Lo escribe un script de Google Ads en una hoja
// publicada como CSV; aqui solo se lee. Sin dato fiable se lanza un error: el
// reporte pone n/d, nunca un 0 inventado.
//
// Desde el 2026-12-23 el script (version de Mirko) escribe una fila por campana
// y dia, mas una fila `(TOTAL)` con la suma del dia. El gasto sale de esa fila.
// Sin columna `campaign` es el formato anterior: una fila por dia.

const COLUMNS = ['date', 'cost_micros', 'currency', 'timezone', 'updated_at'];
const CAMPAIGN = 'campaign';
const TOTAL = '(TOTAL)';
// Valor de conversion contado el dia de la conversion, en la moneda de la cuenta.
const VALUE = 'conv_value_by_conv_time';
const MAX_ATTEMPTS = 3;
const TIMEOUT_MS = 15000;

export function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  const src = String(text).replace(/^\uFEFF/, '');

  const endRow = () => {
    row.push(cell);
    if (row.some(c => c !== '')) rows.push(row);
    row = [];
    cell = '';
  };

  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n') endRow();
    else if (c !== '\r') cell += c;
  }
  endRow();
  return rows;
}

// Desglose por campana, de mas a menos gasto, y valor de conversion del dia. Si
// no es legible o no suma el gasto del dia, se dice: el gasto total sigue valiendo.
// Importe decimal tal como lo publica la hoja: punto decimal, comas de miles
// opcionales. Cualquier otra cosa es null.
function decimal(text) {
  if (!/^(\d+|\d{1,3}(,\d{3})+)(\.\d+)?$/.test(text)) return null;
  return Number(text.replace(/,/g, ''));
}

// Campanas del dia, de mas a menos gasto, y valor de conversion del dia (el de
// la fila TOTAL). Si no es legible o no suma el gasto del dia, se dice: el gasto
// total sigue valiendo.
function readCampaigns(rows, total, hasValue) {
  if (!hasValue) return { ok: false, error: 'la hoja de Google no trae el valor de conversion' };
  const valueNative = decimal(total[VALUE]);
  const valid = valueNative != null && rows.every(r => r[CAMPAIGN] !== ''
    && /^\d+$/.test(r.cost_micros) && decimal(r[VALUE]) != null);
  if (!valid) return { ok: false, error: 'desglose no valido en la hoja de Google' };

  const campaigns = rows
    .map(r => ({ name: r[CAMPAIGN], spendNative: Number(r.cost_micros) / 1e6, valueNative: decimal(r[VALUE]) }))
    .sort((a, b) => b.spendNative - a.spendNative);
  const spendNative = Number(total.cost_micros) / 1e6;
  const sum = campaigns.reduce((acc, c) => acc + c.spendNative, 0);
  if (Math.abs(sum - spendNative) > Math.max(0.01, spendNative * 0.01)) {
    return { ok: false, error: 'las campañas no suman el gasto del dia' };
  }
  return { ok: true, campaigns, valueNative };
}

// Valor de conversion / gasto, los dos en la moneda de la cuenta: el tipo de
// cambio no le afecta. Sin gasto no esta definido.
export function googleRoas({ spendNative, valueNative }) {
  return spendNative > 0 ? valueNative / spendNative : null;
}

// Gasto del dia `date`. Lanza si el dato falta o no es fiable.
export function readGoogleDay(csvText, { date, timeZone, minHours }) {
  const [header = [], ...body] = parseCsv(csvText);
  const names = header.map(h => h.trim());
  // Una hoja sin publicar responde 200 con una pagina de login: se nota aqui.
  if (COLUMNS.some(c => !names.includes(c))) {
    throw new Error('la hoja de Google no tiene las columnas esperadas');
  }

  const byCampaign = names.includes(CAMPAIGN);
  const rows = body
    .map(cells => Object.fromEntries([...COLUMNS, CAMPAIGN, VALUE].map(c => [c, (cells[names.indexOf(c)] ?? '').trim()])))
    .filter(r => r.date === date)
    .map(r => ({ ...r, updatedAt: Date.parse(r.updated_at) }));
  // Con campanas, el gasto del dia es la fila TOTAL; nunca la primera que salga.
  const totals = byCampaign ? rows.filter(r => r[CAMPAIGN] === TOTAL) : rows;
  if (totals.length === 0) throw new Error(`la hoja de Google no trae el ${date}`);

  if (totals.some(r => Number.isNaN(r.updatedAt))) {
    throw new Error(`fecha de actualizacion no valida en la hoja de Google (${date})`);
  }
  // Si el dia sale repetido, vale la lectura mas reciente.
  const row = totals.reduce((a, b) => (b.updatedAt > a.updatedAt ? b : a));

  if (!/^\d+$/.test(row.cost_micros) || !/^[A-Z]{3}$/.test(row.currency)) {
    throw new Error(`importe o moneda no validos en la hoja de Google (${date})`);
  }
  if (row.timezone !== timeZone) {
    throw new Error(`Google cierra el dia en ${row.timezone || 'zona desconocida'} y Meta en ${timeZone}`);
  }
  const readyAt = dayCloseInstant(date, timeZone).getTime() + minHours * 3600000;
  if (row.updatedAt < readyAt) {
    throw new Error(`el gasto de Google no se actualiza desde ${row.updated_at}`);
  }

  const spendNative = Number(row.cost_micros) / 1e6;
  return {
    spendNative,
    currency: row.currency,
    // Solo las campanas de la misma escritura que el total, por si quedan filas viejas.
    ...(byCampaign && {
      breakdown: readCampaigns(
        rows.filter(r => r[CAMPAIGN] !== TOTAL && r.updated_at === row.updated_at),
        row,
        names.includes(VALUE),
      ),
    }),
  };
}

async function download(csvUrl) {
  let lastError;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      const res = await fetch(csvUrl, { signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (res.ok) return await res.text();
      lastError = `HTTP ${res.status}`;
    } catch (err) {
      // Solo el tipo de error: el mensaje puede llevar la URL, que es un secret.
      lastError = err.name;
    }
    if (attempt < MAX_ATTEMPTS) await new Promise(r => setTimeout(r, 1500 * attempt));
  }
  throw new Error(`no se pudo leer la hoja de Google (${lastError})`);
}

export async function fetchGoogleAdsDay(csvUrl, options) {
  const day = readGoogleDay(await download(csvUrl), options);
  console.log(`[Google] Raw spend for ${options.date}: ${day.spendNative} ${day.currency}`);
  if (day.breakdown) {
    const b = day.breakdown;
    console.log(`[Google] Campanas: ${b.ok ? `${b.campaigns.length}, valor de conversion ${b.valueNative}` : b.error}`);
  }
  return day;
}

// Estado de Google para el reporte: null si no esta configurado.
// `getRate(moneda)` devuelve { rate, exact }. Sin tipo exacto no hay gasto: el
// respaldo 1:1 de Meta no se usa aqui.
export async function resolveGoogle(csvUrl, options, getRate, fetchDay = fetchGoogleAdsDay) {
  if (!csvUrl) return null;
  try {
    const day = await fetchDay(csvUrl, options);
    const fx = await getRate(day.currency);
    if (!fx.exact) throw new Error(`sin tipo de cambio para ${day.currency}`);
    return { ok: true, ...day, rate: fx.rate, spend: day.spendNative * fx.rate };
  } catch (err) {
    console.error(`[Google] ${err.message}`);
    return { ok: false, error: err.message };
  }
}

// Coste de la agencia de Google para el dia, en la moneda de la tienda. Solo
// informativo: no entra en totalAds. `feeFx` pasa el fee de su moneda a la de
// la tienda; sin tipo exacto el fee sale en null, nunca convertido 1:1.
export function agencyCost(google, date, agency, feeFx) {
  if (!google || !agency) return null;
  const [y, m] = date.split('-').map(Number);
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const feeNative = agency.monthlyFee / days;
  return {
    ...agency,
    days,
    commission: google.ok ? google.spend * agency.commissionRate : null,
    feeNative,
    fee: feeFx?.exact ? feeNative * feeFx.rate : null,
  };
}

// Meta + Google, en la moneda de la tienda. null si Google no esta configurado.
export function totalAds({ adSpend, shopifyRevenue, newCustomers }, google, metaFxExact) {
  if (!google) return null;
  if (!google.ok) return { ok: false, error: 'falta el gasto de Google' };
  if (!metaFxExact) return { ok: false, error: 'falta el tipo de cambio de Meta' };
  const spend = adSpend + google.spend;
  return {
    ok: true,
    spend,
    mer: spend > 0 ? shopifyRevenue / spend : null,
    costPerNew: newCustomers?.ok && newCustomers.newOrders > 0
      ? spend / newCustomers.newOrders
      : null,
  };
}

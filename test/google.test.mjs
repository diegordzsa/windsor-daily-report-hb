// node --test "test/*.test.mjs"
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCsv, readGoogleDay, resolveGoogle, totalAds, fetchGoogleAdsDay, agencyCost } from '../src/google.js';
import { formatReport } from '../src/slack.js';

const H = 'date,cost_micros,currency,timezone,updated_at\r\n';
// El 28-nov cierra en Madrid a las 23:00 UTC; con 3 h, fiable desde las 02:00 UTC.
const OPT = { date: '2026-11-28', timeZone: 'Europe/Madrid', minHours: 3 };
const row = (micros, at = '2026-11-29T07:00:00.000Z', tz = 'Europe/Madrid', cur = 'USD') =>
  `2026-11-28,${micros},${cur},${tz},${at}\r\n`;

test('CSV: comas, comillas, BOM y ultima linea sin salto', () => {
  assert.deepEqual(parseCsv('\uFEFFa,"b,1","c ""x"""\r\n1,2,3'), [['a', 'b,1', 'c "x"'], ['1', '2', '3']]);
});
test('dia presente', () => {
  assert.deepEqual(readGoogleDay(H + row('50120000'), OPT), { spendNative: 50.12, currency: 'USD' });
});
test('gasto 0 es un dato valido', () => {
  assert.equal(readGoogleDay(H + row('0'), OPT).spendNative, 0);
});
test('dia repetido: gana el mas reciente', () => {
  const csv = H + row('2000000') + row('1000000', '2026-11-29T03:00:00.000Z');
  assert.equal(readGoogleDay(csv, OPT).spendNative, 2);
});
test('el limite de 3 h es exacto', () => {
  readGoogleDay(H + row('1', '2026-11-29T02:00:00.000Z'), OPT);
  assert.throws(() => readGoogleDay(H + row('1', '2026-11-29T01:59:59.000Z'), OPT), /no se actualiza/);
});
test('lo que no es fiable falla', () => {
  assert.throws(() => readGoogleDay(H, OPT), /no trae/);
  assert.throws(() => readGoogleDay('<html>login</html>', OPT), /columnas/);
  assert.throws(() => readGoogleDay(H + row('1', undefined, 'America/Mexico_City'), OPT), /cierra el dia/);
  for (const bad of ['', '"12,34"', '12.34', '-5']) {
    assert.throws(() => readGoogleDay(H + row(bad), OPT), /importe/);
  }
  assert.throws(() => readGoogleDay(H + row('1', 'ayer'), OPT), /actualizacion/);
});
test('el error de red no ensena la URL', async () => {
  await assert.rejects(fetchGoogleAdsDay('no-es-url-SECRETO', OPT), err => !err.message.includes('SECRETO'));
});

const day = async () => ({ spendNative: 50, currency: 'USD' });
const usd = async () => ({ rate: 0.9, exact: true });
test('sin URL no hay Google', async () => assert.equal(await resolveGoogle('', OPT, usd, day), null));
test('convierte a euros', async () => {
  assert.equal((await resolveGoogle('u', OPT, usd, day)).spend, 45);
});
test('sin tipo de cambio no usa 1:1', async () => {
  const g = await resolveGoogle('u', OPT, async () => ({ rate: 1, exact: false }), day);
  assert.equal(g.ok, false);
});

const base = {
  adSpend: 300, adSpendNative: 333, shopifyRevenue: 1035, shopifyOrders: 20, shopifyAOV: 51,
  metaROAS: 2, merROAS: 3.45, cpo: 10, metaAttributedRevenue: 600, firstSubOrders: 1, recurringOrders: 2,
  perAccount: [], newCustomers: { ok: true, newOrders: 10, returningOrders: 10, costPerNew: 30 },
};
const G = { ok: true, spendNative: 50, currency: 'USD', rate: 0.9, spend: 45 };
const render = (google, m = base, fxExact = true) => formatReport({
  date: '2026-11-28', diagnosis: 'x', hoursElapsed: 9, accountTz: 'Europe/Madrid',
  fx: { rate: 0.9, exact: fxExact }, shopifyFunnel: null,
  metrics: { ...m, google, totalAds: totalAds(m, google, fxExact) },
});

test('total = Meta + Google y MER sobre el total', () => {
  assert.deepEqual(totalAds(base, G, true), { ok: true, spend: 345, mer: 3, costPerNew: 34.5 });
});
test('gasto total 0: MER n/d, no infinito', () => {
  assert.equal(totalAds({ ...base, adSpend: 0 }, { ...G, spend: 0 }, true).mer, null);
});
test('sin Google el texto es el de siempre', () => {
  const t = render(null);
  assert.match(t, /ROAS \(Meta\): 2,00x \| MER: 3,45x/);
  assert.match(t, /Costo por cliente nuevo: €30,00/);
  assert.doesNotMatch(t, /Google/);
});
test('con Google', () => {
  const t = render(G);
  console.log(t);
  assert.match(t, /Gasto: €45,00 \(US\$50,00\)/);
  assert.match(t, /Gasto total: €345,00/);
  assert.match(t, /MER: 3,00x/);
  assert.match(t, /Costo por cliente nuevo: €34,50/);
  assert.equal(t.match(/MER:/g).length, 1);
  assert.equal(t.match(/cliente nuevo:/g).length, 1);
});
test('Google sin dato: total n/d y el resto sale', () => {
  const t = render({ ok: false, error: 'motivo' });
  assert.match(t, /Gasto: n\/d — motivo/);
  assert.match(t, /MER: n\/d/);
  assert.match(t, /Costo por cliente nuevo: n\/d$/m);
  assert.match(t, /Net Sales/);
});
test('sin tipo de cambio de Meta no hay total', () => {
  assert.match(render({ ...G, currency: 'EUR', rate: 1 }, base, false), /Gasto total: n\/d/);
});

// Formato por campana (script de Mirko): fila TOTAL mas una por campana.
const HL = 'date,campaign,cost_micros,cost,conversions_by_conv_time,conv_value_by_conv_time,currency,timezone,updated_at\r\n';
const AT = '2026-11-29T07:00:00.000Z';
const lrow = (campaign, micros, value, date = '2026-11-28', at = AT) =>
  `${date},"${campaign}",${micros},0.00,1.00,"${value}",USD,Europe/Madrid,${at}\r\n`;
const LONG = HL
  + lrow('(TOTAL)', '50000000', '105.00')
  + lrow('Marca & <ES>', '10000000', '45.00')
  + lrow('PMax', '40000000', '60.00')
  + lrow('(TOTAL)', '99000000', '1.00', '2026-11-27');

test('formato por campana: el gasto es la fila TOTAL aunque no vaya primera', () => {
  const reordered = HL + lrow('PMax', '40000000', '60.00') + lrow('(TOTAL)', '50000000', '105.00')
    + lrow('Marca & <ES>', '10000000', '45.00');
  for (const csv of [LONG, reordered]) {
    const d = readGoogleDay(csv, OPT);
    assert.equal(d.spendNative, 50);
    assert.deepEqual(d.breakdown.campaigns.map(c => c.name), ['PMax', 'Marca & <ES>']);
    assert.equal(d.breakdown.valueNative, 105);
  }
});
test('formato por campana: sin fila TOTAL no hay gasto', () => {
  assert.throws(() => readGoogleDay(HL + lrow('PMax', '40000000', '60.00'), OPT), /no trae/);
});
test('formato por campana: valores con comas de miles', () => {
  const d = readGoogleDay(HL + lrow('(TOTAL)', '50000000', '1,234.50') + lrow('PMax', '50000000', '1,234.50'), OPT);
  assert.equal(d.breakdown.valueNative, 1234.5);
});
test('formato por campana: desglose malo, el gasto sigue valiendo', () => {
  const cases = [
    [HL + lrow('(TOTAL)', '50000000', '105.00') + lrow('PMax', '40000000', '60.00'), /no suman/],
    [HL + lrow('(TOTAL)', '50000000', '105,00') + lrow('PMax', '50000000', '60.00'), /no valido/],
    [HL + lrow('(TOTAL)', '50000000', '105.00') + lrow('PMax', '50000000', ''), /no valido/],
    [HL.replace('conv_value_by_conv_time', 'otra') + lrow('(TOTAL)', '50000000', '1') + lrow('PMax', '50000000', '1'), /valor de conversion/],
  ];
  for (const [csv, error] of cases) {
    const d = readGoogleDay(csv, OPT);
    assert.equal(d.spendNative, 50);
    assert.equal(d.breakdown.ok, false);
    assert.match(d.breakdown.error, error);
  }
});
test('formato por campana: ignora campanas de una escritura anterior', () => {
  const csv = HL + lrow('(TOTAL)', '50000000', '60.00') + lrow('PMax', '50000000', '60.00')
    + lrow('Vieja', '7000000', '1.00', '2026-11-28', '2026-11-29T03:00:00.000Z');
  assert.deepEqual(readGoogleDay(csv, OPT).breakdown.campaigns.map(c => c.name), ['PMax']);
});
test('formato anterior, una fila por dia: sin desglose y sin aviso', () => {
  assert.equal('breakdown' in readGoogleDay(H + row('50000000'), OPT), false);
});
test('reporte con campanas y ROAS', async () => {
  const g = await resolveGoogle('u', OPT, usd, async () => readGoogleDay(LONG, OPT));
  const t = render(g);
  console.log(t);
  assert.match(t, /PMax: €36,00 \| ROAS 1,50x\n  Marca &amp; &lt;ES&gt;: €9,00 \| ROAS 4,50x/);
  assert.match(t, /Gasto total: €45,00 \(US\$50,00\)/);
  assert.match(t, /ROAS \(Google\): 2,10x/);
  assert.match(t, /contado el día de la conversión/);
});
test('dia sin gasto: ROAS n/d', () => {
  const t = render({ ...G, spend: 0, spendNative: 0, breakdown: { ok: true, campaigns: [], valueNative: 0 } });
  assert.match(t, /ROAS \(Google\): n\/d/);
});
test('desglose fallido: se dice y el total sale', () => {
  const t = render({ ...G, breakdown: { ok: false, error: 'motivo' } });
  assert.match(t, /Campañas y ROAS \(Google\): n\/d — motivo/);
  assert.match(t, /Gasto total: €345,00/);
});
test('muchas campanas: 8 y el resto agrupado', () => {
  const campaigns = Array.from({ length: 30 }, () => ({ name: 'x'.repeat(200), spendNative: 1, valueNative: 2 }));
  const t = render({ ...G, spendNative: 30, spend: 27, breakdown: { ok: true, campaigns, valueNative: 60 } });
  assert.match(t, /Otras 22 campañas: €19,80 \| ROAS 2,00x/);
  const plain = render(G);
  assert.ok(t.length - plain.length < 1000, `anade ${t.length - plain.length}`);
});

const AG = { label: 'Mirko', commissionRate: 0.05, monthlyFee: 750, feeCurrency: 'USD' };
const FX = { rate: 0.9, exact: true };
const renderAgency = (google, date = '2026-12-19', agency = AG, feeFx = FX) => formatReport({
  date, diagnosis: 'x', hoursElapsed: 9, accountTz: 'Europe/Madrid',
  fx: { rate: 0.9, exact: true }, shopifyFunnel: null,
  metrics: { ...base, google, totalAds: totalAds(base, google, true), agency: agencyCost(google, date, agency, feeFx) },
});

test('agencia: 5% del gasto de Google y fee entre los dias del mes', () => {
  const a = agencyCost({ ...G, spend: 100 }, '2026-12-19', AG, FX);
  assert.equal(a.commission, 5);
  assert.equal(a.days, 31);
  assert.equal(a.feeNative, 750 / 31);
  assert.equal(a.fee, (750 / 31) * 0.9);
  assert.equal(agencyCost(G, '2027-02-10', AG, FX).days, 28);
  assert.equal(agencyCost(G, '2028-02-10', AG, FX).days, 29);
  assert.equal(agencyCost(G, '2026-11-30', AG, FX).feeNative, 25);
});
test('agencia: informativo, el total, el MER y el coste por cliente no cambian', () => {
  const t = renderAgency(G);
  console.log(t);
  assert.match(t, /_Comisión Mirko \(5% del gasto\): €2,25 · informativo, no suma_/);
  assert.match(t, /_Fee fijo Mirko \(US\$750,00 \/ 31 días\): €21,77 \(US\$24,19\) · informativo, no suma_/);
  const plain = render(G);
  for (const re of [/Gasto total: €345,00/, /MER: 3,00x/, /Costo por cliente nuevo: €34,50/]) {
    assert.match(t, re);
    assert.match(plain, re);
  }
});
test('agencia: sin gasto de Google la comision es n/d y el fee sale', () => {
  const t = renderAgency({ ok: false, error: 'motivo' }, '2026-11-30');
  assert.match(t, /Comisión Mirko \(5% del gasto\): n\/d/);
  assert.match(t, /Fee fijo Mirko \(US\$750,00 \/ 30 días\): €22,50 \(US\$25,00\)/);
});
test('agencia: sin tipo de cambio el fee es n/d, nunca 1:1', () => {
  assert.equal(agencyCost(G, '2026-11-30', AG, { rate: 1, exact: false }).fee, null);
  assert.match(renderAgency(G, '2026-11-30', AG, { rate: 1, exact: false }), /Fee fijo Mirko .*: n\/d · informativo/);
});
test('agencia: fee en la moneda de la tienda, sin importe nativo', () => {
  const t = renderAgency(G, '2026-11-30', { ...AG, feeCurrency: 'EUR' }, { rate: 1, exact: true });
  assert.match(t, /Fee fijo Mirko \(€750,00 \/ 30 días\): €25,00 · informativo/);
});
test('agencia: sin config o sin Google no hay lineas', () => {
  assert.equal(agencyCost(G, '2026-12-19', null, FX), null);
  assert.equal(agencyCost(null, '2026-12-19', AG, FX), null);
  assert.equal(renderAgency(G, '2026-11-28', null), render(G));
});

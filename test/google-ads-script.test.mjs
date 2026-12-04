// Ejecuta google-ads/export-spend.js con una Google Ads y una hoja simuladas.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const SOURCE = readFileSync(new URL('../google-ads/export-spend.js', import.meta.url), 'utf8');

function formatDate(date, timeZone, pattern) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23',
  }).formatToParts(date).map(x => [x.type, x.value]));
  if (pattern === 'yyyy-MM-dd') return `${p.year}-${p.month}-${p.day}`;
  if (pattern === 'H') return String(Number(p.hour));
  throw new Error(`patron no simulado: ${pattern}`);
}

// Simula Google Ads: `hourly` son filas {date, hour, micros} en hora de la cuenta.
function run({ now, hourly, sheetRows = [], accountTz = 'America/New_York' }) {
  let written = sheetRows;
  let query;
  const ctx = {
    Utilities: { formatDate },
    Logger: { log() {} },
    AdsApp: {
      currentAccount: () => ({ getCurrencyCode: () => 'USD', getTimeZone: () => accountTz }),
      search(q) {
        query = q;
        const [, a, b] = q.match(/BETWEEN '(.+?)' AND '(.+?)'/);
        const rows = hourly.filter(r => r.date >= a && r.date <= b).map(r => ({
          segments: { date: r.date, hour: r.hour }, metrics: { costMicros: String(r.micros) },
        }));
        return { hasNext: () => rows.length > 0, next: () => rows.shift() };
      },
    },
    SpreadsheetApp: {
      openByUrl: () => ({
        getSheetByName: () => ({
          getDataRange: () => ({ getDisplayValues: () => written }),
          clearContents() { written = []; },
          getRange: () => ({ setNumberFormat() { return this; }, setValues(v) { written = v; } }),
        }),
      }),
    },
    Date: class extends Date { constructor(...a) { super(...(a.length ? a : [now])); } },
  };
  ctx.Date.parse = Date.parse;
  ctx.Date.UTC = Date.UTC;
  vm.runInNewContext(`${SOURCE}\nmain();`, ctx);
  return { rows: written, query };
}

// Una hora de gasto de 1 USD por cada hora de Nueva York, del 19 al 30 de nov.
function everyHour(from, to, micros = () => 1000000) {
  const out = [];
  for (let d = new Date(`${from}T00:00:00Z`); d <= new Date(`${to}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + 1)) {
    const date = d.toISOString().slice(0, 10);
    for (let hour = 0; hour < 24; hour++) out.push({ date, hour, micros: micros(date, hour) });
  }
  return out;
}

const NOW = Date.parse('2026-11-29T08:00:00Z'); // 09:00 en Madrid del 29-nov
const byDate = rows => Object.fromEntries(rows.slice(1).map(r => [r[0], r]));

test('el dia de Madrid suma de 18:00 del dia anterior a 17:59, hora de Nueva York', () => {
  // Cada hora vale su numero de hora, para saber cuales entraron.
  const hourly = everyHour('2026-11-19', '2026-11-29', (date, hour) =>
    (date === '2026-11-27' || date === '2026-11-28' ? hour : 0) * 1000000);
  const day = byDate(run({ now: NOW, hourly }).rows)['2026-11-28'];
  const expected = [18, 19, 20, 21, 22, 23].reduce((a, b) => a + b) + [...Array(18).keys()].reduce((a, b) => a + b);
  assert.equal(day[1], String(expected * 1000000));
  assert.equal(day[3], 'Europe/Madrid');
  assert.equal(day[2], 'USD');
});

test('cada dia completo tiene 24 horas; sin gasto se escribe 0', () => {
  const hourly = everyHour('2026-11-19', '2026-11-29').filter(r => r.date >= '2026-11-20');
  const days = byDate(run({ now: NOW, hourly }).rows);
  assert.equal(days['2026-11-01'][1], '0');
  assert.equal(days['2026-11-19'][1], '0'); // las campanas empiezan el 20 en Nueva York
  assert.equal(days['2026-11-20'][1], String(18 * 1000000)); // 00:00 NY = 06:00 Madrid
  assert.equal(days['2026-11-27'][1], String(24 * 1000000));
  assert.equal(days['2026-11-28'][1], String(24 * 1000000));
  assert.equal(days['2026-11-29'], undefined); // hoy no se escribe
});

test('cambios de horario: 23 h en Madrid en marzo y 25 h en octubre', () => {
  // Una fila ya escrita hace que solo se reescriban los ultimos 14 dias.
  const seed = [['date', 'cost_micros', 'currency', 'timezone', 'updated_at'],
    ['2026-03-01', '0', 'USD', 'Europe/Madrid', '2026-03-02T07:00:00.000Z']];
  const hourly = everyHour('2026-03-10', '2026-11-02');
  const spring = byDate(run({ now: Date.parse('2026-03-31T08:00:00Z'), hourly, sheetRows: seed }).rows);
  assert.equal(spring['2026-03-29'][1], String(23 * 1000000));
  assert.equal(spring['2026-03-30'][1], String(24 * 1000000));
  const fall = byDate(run({ now: Date.parse('2026-10-27T08:00:00Z'), hourly, sheetRows: seed }).rows);
  assert.equal(fall['2026-10-25'][1], String(25 * 1000000));
});

test('las filas viejas en dias de Nueva York se rehacen desde el 1-nov', () => {
  const old = [
    ['date', 'cost_micros', 'currency', 'timezone', 'updated_at'],
    ['2026-11-28', '158468153', 'USD', 'America/New_York', '2026-11-29T07:00:00.000Z'],
  ];
  const { rows, query } = run({ now: NOW, hourly: everyHour('2026-11-19', '2026-11-29'), sheetRows: old });
  assert.match(query, /BETWEEN '2026-10-31' AND '2026-11-29'/);
  assert.ok(rows.slice(1).every(r => r[3] === 'Europe/Madrid'));
  assert.equal(byDate(rows)['2026-11-28'][1], String(24 * 1000000));
});

test('con filas buenas solo reescribe los ultimos 14 dias', () => {
  const first = run({ now: NOW, hourly: everyHour('2026-10-30', '2026-11-29') }).rows;
  const { query } = run({ now: NOW, hourly: [], sheetRows: first });
  assert.match(query, /BETWEEN '2026-11-14' AND '2026-11-29'/);
});

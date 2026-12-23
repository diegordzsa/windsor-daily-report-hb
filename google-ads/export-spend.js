// OJO: desde el 2026-12-23 en Google Ads corre una version ajustada por Mirko,
// no esta. Escribe una fila por campana y dia mas una fila `(TOTAL)`, con las
// columnas date, campaign, cost_micros, cost, conversions_by_conv_time,
// conv_value_by_conv_time, currency, timezone, updated_at. src/google.js lee ese
// formato. Esta copia queda como referencia de la suma en dias de Madrid.
//
// SE PEGA EN GOOGLE ADS (Herramientas > Acciones masivas > Secuencias de
// comandos), dentro de la cuenta que gasta, no en el administrador (MCC).
// Programar cada hora. No lo ejecuta GitHub: esta copia es la de referencia.
//
// La cuenta 270-237-5509 cuenta sus dias en America/New_York y Google no deja
// cambiarlo. Meta y la tienda cuentan en Europe/Madrid. Por eso el script pide
// el gasto HORA A HORA y lo suma en dias de Madrid: asi el gasto y las ventas
// cubren las mismas 24 horas. Los cambios de horario salen solos, porque cada
// hora se convierte por su instante real.
//
// Escribe en la pestana `daily`. Todo va como texto y el importe en micros
// enteros, para que una hoja en espanol no lo convierta en "12,34". Los dias
// sin gasto se escriben con 0, porque Google no devuelve fila para ellos.
//
// La columna `campaigns` lleva el desglose por campana en JSON: nombre, coste en
// micros y valor de conversion, los dos en la moneda de la cuenta. Google cuenta
// cada conversion en la hora del clic, asi que el valor de un dia sigue subiendo
// despues; por eso se reescriben los ultimos 14 dias.

var SPREADSHEET_URL = 'PEGAR_AQUI_LA_URL_DE_LA_HOJA';
var SHEET_NAME = 'daily';
var TARGET_TZ = 'Europe/Madrid'; // zona de los dias del reporte
var FIRST_DAY = '2026-11-01';
var REWRITE_DAYS = 14; // Google corrige el coste unos dias despues.
var HEADER = ['date', 'cost_micros', 'currency', 'timezone', 'updated_at', 'campaigns'];
var HOUR_MS = 3600000;

function addDays(day, n) {
  var d = new Date(day + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// Para cada hora de la cuenta ('YYYY-MM-DD|H'), el dia de Madrid al que
// pertenece. Se recorre hora a hora en UTC, asi no hay que calcular
// desplazamientos a mano.
function hourToTargetDay(fromDay, toDay, accountTz) {
  var map = {};
  var end = Date.parse(addDays(toDay, 2) + 'T00:00:00Z');
  for (var t = Date.parse(addDays(fromDay, -2) + 'T00:00:00Z'); t < end; t += HOUR_MS) {
    var d = new Date(t);
    var key = Utilities.formatDate(d, accountTz, 'yyyy-MM-dd') + '|' +
      Number(Utilities.formatDate(d, accountTz, 'H'));
    if (!map[key]) map[key] = Utilities.formatDate(d, TARGET_TZ, 'yyyy-MM-dd');
  }
  return map;
}

// Coste y valor de conversion de cada campana por dia de Madrid, en JSON. Si
// falla devuelve null: el gasto total se escribe igual, sin desglose.
function campaignsByDay(from, to, toTargetDay) {
  try {
    var days = {};
    var rows = AdsApp.search(
      'SELECT campaign.id, campaign.name, segments.date, segments.hour, ' +
      'metrics.cost_micros, metrics.conversions_value FROM campaign ' +
      "WHERE segments.date BETWEEN '" + from + "' AND '" + to + "'"
    );
    while (rows.hasNext()) {
      var row = rows.next();
      var day = toTargetDay[row.segments.date + '|' + Number(row.segments.hour)];
      if (!day) continue;
      var byId = days[day] = days[day] || {};
      var c = byId[row.campaign.id] = byId[row.campaign.id] ||
        { name: row.campaign.name, cost_micros: 0, value: 0 };
      c.cost_micros += Number(row.metrics.costMicros || 0);
      c.value += Number(row.metrics.conversionsValue || 0);
    }
    var out = {};
    Object.keys(days).forEach(function (d) {
      out[d] = JSON.stringify(Object.keys(days[d])
        .map(function (id) { return days[d][id]; })
        .filter(function (c) { return c.cost_micros > 0 || c.value > 0; })
        .map(function (c) {
          return { name: c.name, cost_micros: c.cost_micros, value: Math.round(c.value * 100) / 100 };
        }));
    });
    return out;
  } catch (err) {
    Logger.log('Sin desglose por campana: ' + err);
    return null;
  }
}

function main() {
  var account = AdsApp.currentAccount();
  var currency = account.getCurrencyCode();
  var accountTz = account.getTimeZone();
  var now = new Date();
  var yesterday = addDays(Utilities.formatDate(now, TARGET_TZ, 'yyyy-MM-dd'), -1);

  var book = SpreadsheetApp.openByUrl(SPREADSHEET_URL);
  var sheet = book.getSheetByName(SHEET_NAME) || book.insertSheet(SHEET_NAME);
  var byDay = {};
  sheet.getDataRange().getDisplayValues().forEach(function (r) {
    // Las filas de otra zona (la version anterior escribia dias de Nueva
    // York) se descartan y se rehacen.
    if (/^\d{4}-\d{2}-\d{2}$/.test(r[0]) && r[3] === TARGET_TZ) {
      // Las filas anteriores a una columna nueva son mas cortas: se completan,
      // porque setValues exige que todas midan lo mismo.
      var kept = r.slice(0, HEADER.length);
      while (kept.length < HEADER.length) kept.push('');
      byDay[r[0]] = kept;
    }
  });

  var from = Object.keys(byDay).length === 0 ? FIRST_DAY : addDays(yesterday, 1 - REWRITE_DAYS);
  // Si el script estuvo parado mas de 14 dias, se rellena tambien el hueco.
  for (var gap = FIRST_DAY; gap < from; gap = addDays(gap, 1)) {
    if (!byDay[gap]) { from = gap; break; }
  }

  var toTargetDay = hourToTargetDay(from, yesterday, accountTz);
  var cost = {};
  var rows = AdsApp.search(
    'SELECT segments.date, segments.hour, metrics.cost_micros FROM customer ' +
    "WHERE segments.date BETWEEN '" + addDays(from, -1) + "' AND '" + addDays(yesterday, 1) + "'"
  );
  while (rows.hasNext()) {
    var row = rows.next();
    var day = toTargetDay[row.segments.date + '|' + Number(row.segments.hour)];
    if (day) cost[day] = (cost[day] || 0) + Number(row.metrics.costMicros || 0);
  }

  var campaigns = campaignsByDay(addDays(from, -1), addDays(yesterday, 1), toTargetDay);
  for (var d = from; d <= yesterday; d = addDays(d, 1)) {
    byDay[d] = [d, String(cost[d] || 0), currency, TARGET_TZ, now.toISOString(),
      campaigns ? campaigns[d] || '[]' : ''];
  }

  var out = [HEADER].concat(Object.keys(byDay).sort().map(function (k) { return byDay[k]; }));
  sheet.clearContents();
  sheet.getRange(1, 1, out.length, HEADER.length).setNumberFormat('@').setValues(out);
  Logger.log('Dias de ' + TARGET_TZ + ' escritos de ' + from + ' a ' + yesterday +
    ' | cuenta en ' + accountTz + ' | ' + currency);
}

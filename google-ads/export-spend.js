// SE PEGA EN GOOGLE ADS (Herramientas > Acciones masivas > Secuencias de
// comandos), dentro de la cuenta que gasta, no en el administrador (MCC).
// Programar cada hora. No lo ejecuta GitHub: esta copia es la de referencia.
//
// Escribe el gasto de cada dia cerrado en la pestana `daily`. Todo va como
// texto y el importe en micros enteros, para que una hoja en espanol no lo
// convierta en "12,34". Los dias sin gasto se escriben con 0, porque Google no
// devuelve fila para ellos.

var SPREADSHEET_URL = 'PEGAR_AQUI_LA_URL_DE_LA_HOJA';
var SHEET_NAME = 'daily';
var FIRST_DAY = '2026-11-01';
var REWRITE_DAYS = 14; // Google corrige el coste unos dias despues.
var HEADER = ['date', 'cost_micros', 'currency', 'timezone', 'updated_at'];

function addDays(day, n) {
  var d = new Date(day + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function main() {
  var account = AdsApp.currentAccount();
  var currency = account.getCurrencyCode();
  var timezone = account.getTimeZone();
  var now = new Date();
  var yesterday = addDays(Utilities.formatDate(now, timezone, 'yyyy-MM-dd'), -1);

  var book = SpreadsheetApp.openByUrl(SPREADSHEET_URL);
  var sheet = book.getSheetByName(SHEET_NAME) || book.insertSheet(SHEET_NAME);
  var byDay = {};
  sheet.getDataRange().getDisplayValues().forEach(function (r) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(r[0])) byDay[r[0]] = r.slice(0, HEADER.length);
  });

  var from = Object.keys(byDay).length === 0 ? FIRST_DAY : addDays(yesterday, 1 - REWRITE_DAYS);
  // Si el script estuvo parado mas de 14 dias, se rellena tambien el hueco.
  for (var gap = FIRST_DAY; gap < from; gap = addDays(gap, 1)) {
    if (!byDay[gap]) { from = gap; break; }
  }

  var cost = {};
  var rows = AdsApp.search(
    'SELECT segments.date, metrics.cost_micros FROM customer ' +
    "WHERE segments.date BETWEEN '" + from + "' AND '" + yesterday + "'"
  );
  while (rows.hasNext()) {
    var row = rows.next();
    var key = row.segments.date;
    cost[key] = (cost[key] || 0) + Number(row.metrics.costMicros || 0);
  }

  for (var day = from; day <= yesterday; day = addDays(day, 1)) {
    byDay[day] = [day, String(cost[day] || 0), currency, timezone, now.toISOString()];
  }

  var out = [HEADER].concat(Object.keys(byDay).sort().map(function (d) { return byDay[d]; }));
  sheet.getRange(1, 1, out.length, HEADER.length).setNumberFormat('@').setValues(out);
  Logger.log('Escrito de ' + from + ' a ' + yesterday + ' | ' + currency + ' | ' + timezone);
}

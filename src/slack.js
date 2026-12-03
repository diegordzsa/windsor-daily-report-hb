import { money, int, num, pct, ratio } from './format.js';
import {
  STORE_NAME, STORE_CURRENCY, META_CURRENCY,
  STORE_LOCALE, REPORT_TIME_LABEL,
} from './config.js';

export async function sendToSlack(webhookUrl, reportText) {
  const res = await fetch(webhookUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      blocks: [
        {
          type: 'section',
          text: { type: 'mrkdwn', text: reportText },
        },
      ],
    }),
  });

  if (!res.ok) {
    throw new Error(`Slack webhook error: ${res.status} ${res.statusText}`);
  }
}

export function formatReport({ date, metrics, diagnosis, hoursElapsed, accountTz, fx, shopifyFunnel }) {
  const dateStr = new Date(`${date}T12:00:00Z`).toLocaleDateString(STORE_LOCALE, {
    day: 'numeric', month: 'long', year: 'numeric',
  });

  const lines = [
    `:bar_chart: *${STORE_NAME} — Reporte Diario*`,
    dateStr,
    `━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
    ``,
    `:moneybag: *REVENUE*`,
    `  Net Sales (Shopify): ${money(metrics.shopifyRevenue, STORE_CURRENCY)}`,
    `  Ordenes: ${metrics.shopifyOrders} | AOV: ${money(metrics.shopifyAOV, STORE_CURRENCY)}`,
    `  1ª Susc: ${metrics.firstSubOrders} | Recurrentes: ${metrics.recurringOrders}`,
    ``,
    ...shopifyFunnelLines(shopifyFunnel),
    `:loudspeaker: *PAID ADS (Meta)*`,
    ...spendBlock(metrics),
    metrics.google
      ? `  ROAS (Meta): ${ratio(metrics.metaROAS)}`
      : `  ROAS (Meta): ${ratio(metrics.metaROAS)} | MER: ${ratio(metrics.merROAS)}`,
    `  CPO: ${money(metrics.cpo, STORE_CURRENCY)}`,
    ...(metrics.google ? [] : newCustomerLines(metrics.newCustomers)),
    `  Revenue atribuido: ${money(metrics.metaAttributedRevenue, STORE_CURRENCY)}`,
    // Sin bloque FUNNEL (Meta): Alberto lo pidio fuera el 2026-11-21 porque
    // las cifras del pixel no cuadran. El funnel que vale es el de Shopify.
    ``,
    ...googleLines(metrics),
    `:robot_face: *DIAGNOSTICO (Claude)*`,
    ...toSlackMrkdwn(diagnosis).split('\n').map(line => `  ${line}`),
    ``,
    `━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
    ...footer({ date, hoursElapsed, accountTz, fx, google: metrics.google }),
  ];

  return lines.join('\n');
}

// El gasto se muestra en la moneda de la tienda con el nativo al lado, para que
// la cifra sea comparable con el AOV y trazable contra el panel de Meta. Con
// varias cuentas el nativo va tambien en cada linea: el contraste se hace cuenta
// por cuenta, y solo el total cuadra con la vista combinada del Business Manager.
function spendBlock(metrics) {
  const withNative = (amount, nativeAmount) =>
    META_CURRENCY === STORE_CURRENCY
      ? money(amount, STORE_CURRENCY)
      : `${money(amount, STORE_CURRENCY)} (${money(nativeAmount, META_CURRENCY)})`;

  const accounts = metrics.perAccount ?? [];

  // Con una sola cuenta el desglose no dice nada que no diga el total.
  if (accounts.length <= 1) {
    return [`  Gasto: ${withNative(metrics.adSpend, metrics.adSpendNative)}`];
  }

  return [
    ...accounts.map(a => `  ${a.label}: ${withNative(a.spend, a.spendNative)}`),
    `  *Gasto total: ${withNative(metrics.adSpend, metrics.adSpendNative)}*`,
  ];
}

// Cuanto cuesta un cliente nuevo: gasto de Meta / ordenes de clientes nuevos
// segun Shopify. Si no hay dato o no hubo clientes nuevos, se dice; no se
// pinta un 0 ni se divide entre cero.
function newCustomerLines(nc, total) {
  if (!nc) return [];
  if (!nc.ok) return [`  Costo por cliente nuevo: n/d — ${nc.error}`];
  const orders = nc.newOrders + nc.returningOrders;
  const cost = total ? total.costPerNew : nc.costPerNew;
  const missing = nc.newOrders === 0 ? 'n/d (0 clientes nuevos)' : 'n/d';
  return [
    `  Clientes nuevos (Shopify): ${int(nc.newOrders)} de ${int(orders)} órdenes`,
    `  Costo por cliente nuevo: ${cost == null ? missing : money(cost, STORE_CURRENCY)}`,
  ];
}

// Gasto de Google y total Meta + Google. Vacio si Google no esta configurado.
// Un gasto parcial daria un MER falso: si falta Google, el total sale en n/d.
function googleLines({ google, totalAds, newCustomers }) {
  if (!google) return [];
  const native = google.ok && google.currency !== STORE_CURRENCY
    ? ` (${money(google.spendNative, google.currency)})`
    : '';
  return [
    `:mag_right: *PAID ADS (Google)*`,
    google.ok
      ? `  Gasto: ${money(google.spend, STORE_CURRENCY)}${native}`
      : `  Gasto: n/d — ${google.error}`,
    ``,
    `:heavy_plus_sign: *TOTAL ADS (Meta + Google)*`,
    totalAds.ok
      ? `  *Gasto total: ${money(totalAds.spend, STORE_CURRENCY)}*`
      : `  Gasto total: n/d — ${totalAds.error}`,
    `  MER: ${totalAds.mer == null ? 'n/d' : ratio(totalAds.mer)}`,
    ...newCustomerLines(newCustomers, totalAds),
    ``,
  ];
}

// Funnel de la tienda, con los mismos porcentajes que Shopify Analytics: cada
// etapa sobre el total de sesiones. Si la lectura fallo se dice, no se pinta 0.
function shopifyFunnelLines(funnel) {
  if (!funnel) return [];
  const lines = [`:shopping_trolley: *FUNNEL TIENDA (Shopify)*`];
  if (!funnel.ok) {
    lines.push(`  n/d — ${funnel.error}`, ``);
    return lines;
  }
  const stage = (rate, n) => (rate == null ? 'n/d' : `${pct(rate, 2)} (${int(n)})`);
  lines.push(
    `  Sesiones: ${int(funnel.sessions)}`,
    `  Añadido al carrito: ${stage(funnel.cartRate, funnel.cartSessions)}`,
    `  Llegó al checkout: ${stage(funnel.checkoutRate, funnel.checkoutSessions)}`,
    `  Conversión: ${stage(funnel.conversionRate, funnel.completedSessions)}`,
    ``,
  );
  return lines;
}

// Red de seguridad: el prompt pide texto plano, pero si el modelo se cuela con
// markdown, en Slack `**negrita**` no es negrita y salen asteriscos sueltos.
function toSlackMrkdwn(text) {
  return String(text)
    .replace(/\*\*\*(.+?)\*\*\*/g, '*$1*')   // ***x*** -> *x*
    .replace(/\*\*(.+?)\*\*/g, '*$1*')       // **x**   -> *x*
    .replace(/^#{1,6}\s*/gm, '')             // encabezados markdown
    .replace(/^\s*[-*+]\s+/gm, '• ')         // vinietas
    .trim();
}

function footer({ date, hoursElapsed, accountTz, fx, google }) {
  const out = [];

  if (Number.isFinite(hoursElapsed)) {
    out.push(
      `_Gasto de Meta con ${num(hoursElapsed, 1)} h de consolidacion: ` +
      `el ${date} cerro a las 00:00 ${accountTz}._`
    );
  }

  if (META_CURRENCY !== STORE_CURRENCY) {
    out.push(
      fx?.exact
        ? `_Meta factura en ${META_CURRENCY}; convertido a ${STORE_CURRENCY} a ${num(fx.rate, 5)} (frankfurter.app)._`
        : `_:warning: Tasa ${META_CURRENCY}→${STORE_CURRENCY} no disponible: cifras sin convertir (1:1)._`
    );
  }

  if (google?.ok && google.currency !== STORE_CURRENCY) {
    out.push(`_Google factura en ${google.currency}; convertido a ${STORE_CURRENCY} a ${num(google.rate, 5)}._`);
  }

  out.push(`_Envio programado: ${REPORT_TIME_LABEL}._`);
  return out;
}

import {
  fetchShopifyOrders, fetchSubscriptionChargeOrders, getAccessToken, fetchShopInfo,
  fetchShopifyFunnel, fetchNewCustomerOrders,
} from './shopify.js';
import { fetchAllMetaAds, fetchAllMetaAccounts } from './meta.js';
import { resolveGoogle, totalAds, agencyCost } from './google.js';
import { generateDiagnosis } from './claude.js';
import { sendToSlack, formatReport } from './slack.js';
import { hoursSinceClose, yesterdayInTimezone, dayCloseInstant, addDays } from './freshness.js';
import {
  STORE_NAME, STORE_CURRENCY, META_CURRENCY,
  META_ACCOUNT_TIMEZONE, MIN_HOURS_AFTER_CLOSE, GOOGLE_ADS_SHEET_CSV_URL, GOOGLE_AGENCY,
} from './config.js';

const SHOPIFY_CLIENT_ID = process.env.SHOPIFY_CLIENT_ID;
const SHOPIFY_CLIENT_SECRET = process.env.SHOPIFY_CLIENT_SECRET;
const META_ACCESS_TOKEN = process.env.META_ACCESS_TOKEN;
const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY;
const SLACK_WEBHOOK_URL = process.env.SLACK_WEBHOOK_URL;

if (!SHOPIFY_CLIENT_ID || !SHOPIFY_CLIENT_SECRET || !META_ACCESS_TOKEN || !ANTHROPIC_API_KEY || !SLACK_WEBHOOK_URL) {
  console.error('Missing required env vars: SHOPIFY_CLIENT_ID, SHOPIFY_CLIENT_SECRET, META_ACCESS_TOKEN, ANTHROPIC_API_KEY, SLACK_WEBHOOK_URL');
  process.exit(1);
}

// Modo de verificacion: recorre el camino real y escribe el reporte en el log
// en vez de en Slack. Sirve para probar cambios sin publicar.
const DRY_RUN = process.env.DRY_RUN === 'true' || process.env.DRY_RUN === '1';

// Dia a reportar, solo para pruebas: un dia viejo se convertiria con el tipo de
// cambio de hoy, asi que no se publica.
const REPORT_DATE = (process.env.REPORT_DATE || '').trim();
if (REPORT_DATE) {
  const real = /^\d{4}-\d{2}-\d{2}$/.test(REPORT_DATE)
    && !Number.isNaN(Date.parse(`${REPORT_DATE}T00:00:00Z`))
    && addDays(REPORT_DATE, 0) === REPORT_DATE;
  if (!real) {
    console.error(`REPORT_DATE no es una fecha valida (YYYY-MM-DD): ${REPORT_DATE}`);
    process.exit(1);
  }
  if (!DRY_RUN) {
    console.error('REPORT_DATE solo se puede usar con DRY_RUN.');
    process.exit(1);
  }
}

async function deliver(text) {
  if (DRY_RUN) {
    console.log('\n===== DRY RUN — esto es lo que se habria enviado a Slack =====');
    console.log(text);
    console.log('===== fin del DRY RUN =====\n');
    return;
  }
  await sendToSlack(SLACK_WEBHOOK_URL, text);
}

async function run() {
  // ---------------------------------------------------------------------------
  // GUARD DE FRESCURA. Antes de cualquier fetch de datos.
  // Un gasto de Meta sin consolidar infla ROAS y MER: antes no publicar que
  // publicar mal.
  // ---------------------------------------------------------------------------
  let accounts;
  try {
    accounts = await fetchAllMetaAccounts(META_ACCESS_TOKEN);
  } catch (err) {
    console.error(`[Guard] No se pudo leer alguna cuenta de Meta: ${err.message}`);
    await deliver(
      `:warning: *${STORE_NAME} — Reporte Diario ABORTADO*\n` +
      `No se pudo leer la configuracion de las cuentas de Meta.\nError: ${err.message}\n` +
      `Con una cuenta fuera el gasto seria parcial y ROAS y MER saldrian inflados.`
    ).catch(() => {});
    process.exit(1);
  }

  const accountTz = accounts[0].timezone || META_ACCOUNT_TIMEZONE;
  if (!accounts[0].timezone) {
    console.warn(`[Guard] La API no devolvio timezone_name; usando fallback ${META_ACCOUNT_TIMEZONE}`);
  }

  // El dia del reporte se calcula con UNA zona. Si las cuentas cierran a horas
  // distintas, la ventana es incorrecta para al menos una y el guard de frescura
  // deja de significar lo que dice.
  const tzMismatch = accounts.filter(a => a.timezone && a.timezone !== accountTz);
  if (tzMismatch.length > 0) {
    const detalle = accounts.map(a => `act_${a.id} (${a.timezone})`).join(', ');
    console.error(`[Guard] Las cuentas de Meta no comparten zona horaria: ${detalle}`);
    await deliver(
      `:no_entry: *${STORE_NAME} — Reporte Diario NO ENVIADO*\n` +
      `Las cuentas de Meta no comparten zona horaria: ${detalle}.\n` +
      `Sus dias cierran a horas distintas, asi que sumar su gasto en una sola ventana ` +
      `daria una cifra falsa.`
    ).catch(() => {});
    process.exit(1);
  }

  const reportDate = REPORT_DATE || yesterdayInTimezone(accountTz);
  const closeInstant = dayCloseInstant(reportDate, accountTz);
  const hoursElapsed = hoursSinceClose(reportDate, accountTz);

  console.log(`[Guard] Dia del reporte: ${reportDate} (${accountTz})`);
  console.log(`[Guard] Cierre del dia: ${closeInstant.toISOString()}`);
  console.log(`[Guard] Ahora: ${new Date().toISOString()}`);
  console.log(`[Guard] Horas desde el cierre: ${hoursElapsed.toFixed(2)} (minimo ${MIN_HOURS_AFTER_CLOSE})`);

  if (hoursElapsed < MIN_HOURS_AFTER_CLOSE) {
    const msg =
      `:no_entry: *${STORE_NAME} — Reporte Diario NO ENVIADO*\n` +
      `Datos de Meta sin consolidar: solo han pasado *${hoursElapsed.toFixed(2)} h* ` +
      `desde el cierre del ${reportDate} (minimo ${MIN_HOURS_AFTER_CLOSE} h).\n` +
      `El dia cerro a las ${closeInstant.toISOString()} — zona de la cuenta: ${accountTz}.\n` +
      `Un gasto subestimado inflaria ROAS y MER, asi que no se publica.`;
    console.error(`[Guard] BLOQUEADO — ${hoursElapsed.toFixed(2)} h < ${MIN_HOURS_AFTER_CLOSE} h`);
    await deliver(msg).catch(err =>
      console.error(`[Guard] Aviso a Slack fallido: ${err.message}`)
    );
    process.exit(1);
  }

  // ---------------------------------------------------------------------------
  // Verificacion de moneda: si Shopify o Meta cambian de divisa, las
  // conversiones dejan de ser validas sin fallar. Mejor enterarse.
  // ---------------------------------------------------------------------------
  // Todas las cuentas deben facturar en la misma moneda: el gasto nativo se suma
  // antes de convertir, asi que una cuenta en otra divisa contaminaria el total.
  const currencyMismatch = accounts.filter(a => a.currency !== META_CURRENCY);
  if (currencyMismatch.length > 0) {
    const detalle = currencyMismatch.map(a => `act_${a.id} (${a.currency})`).join(', ');
    console.error(`[Guard] Cuentas de Meta fuera de ${META_CURRENCY}: ${detalle}`);
    await deliver(
      `:no_entry: *${STORE_NAME} — Reporte Diario NO ENVIADO*\n` +
      `Estas cuentas de Meta no facturan en *${META_CURRENCY}*: ${detalle}.\n` +
      `Sumar gastos en monedas distintas daria cifras falsas. Revisa \`META_CURRENCY\` ` +
      `y \`META_AD_ACCOUNTS\` antes de volver a ejecutar.`
    ).catch(() => {});
    process.exit(1);
  }

  let metaData, shopifyData, subscriptionCharges, shopifyFunnel, newCustomers;

  try {
    const shopifyToken = await getAccessToken(SHOPIFY_CLIENT_ID, SHOPIFY_CLIENT_SECRET);
    console.log(`[Shopify] Access token obtained`);

    const shop = await fetchShopInfo(shopifyToken);

    if (shop.currency !== STORE_CURRENCY) {
      console.error(`[Guard] Shopify factura en ${shop.currency}, la config dice ${STORE_CURRENCY}`);
      await deliver(
        `:no_entry: *${STORE_NAME} — Reporte Diario NO ENVIADO*\n` +
        `Shopify cambio de moneda: la API dice *${shop.currency}* y la config *${STORE_CURRENCY}*.\n` +
        `Actualiza \`STORE_CURRENCY\` antes de volver a ejecutar.`
      ).catch(() => {});
      process.exit(1);
    }

    if (shop.timezone && shop.timezone !== accountTz) {
      console.warn(
        `[Guard] Shopify (${shop.timezone}) y Meta (${accountTz}) estan en zonas distintas. ` +
        `El dia del reporte se calcula con la de Meta.`
      );
    }

    // Los cobros de suscripcion se piden aparte: llevan su propia ventana de dia
    // (Europe/Madrid con desplazamiento explicito) y necesitan checkout_id, que
    // la consulta de ventas no trae.
    [metaData, shopifyData, subscriptionCharges] = await Promise.all([
      fetchAllMetaAds(META_ACCESS_TOKEN, reportDate),
      fetchShopifyOrders(shopifyToken, reportDate),
      fetchSubscriptionChargeOrders(shopifyToken, reportDate),
    ]);

    // El funnel de sesiones es un anadido: si falla (p. ej. la app aun no
    // tiene read_reports) el reporte sale igual, con ese bloque en n/d.
    shopifyFunnel = await fetchShopifyFunnel(shopifyToken, reportDate)
      .then(f => ({ ok: true, ...f }))
      .catch(err => {
        console.error('[Shopify] Funnel failed:', err.message);
        return { ok: false, error: err.message };
      });

    // Igual de no bloqueante: sin el dato, la linea de costo por cliente nuevo
    // sale en n/d y el resto del reporte no cambia.
    newCustomers = await fetchNewCustomerOrders(shopifyToken, reportDate)
      .then(c => ({ ok: true, ...c }))
      .catch(err => {
        console.error('[Shopify] Clientes nuevos failed:', err.message);
        return { ok: false, error: err.message };
      });
  } catch (err) {
    console.error('API fetch failed:', err.message);
    await deliver(
      `:warning: *${STORE_NAME} — Reporte Diario FALLIDO*\nNo se pudieron obtener datos.\nError: ${err.message}`
    );
    process.exit(1);
  }

  console.log(`[Debug] Meta rows: ${metaData.length}, Shopify rows: ${shopifyData.length}`);

  if (metaData.length === 0 && shopifyData.length === 0) {
    console.warn('Both APIs returned 0 rows — sending warning to Slack');
    await deliver(
      `:warning: *${STORE_NAME} — Reporte Diario*\n${reportDate}\n\nNo se obtuvieron datos de Meta ni de Shopify. Verifica que los tokens de acceso siguen activos.`
    );
    process.exit(1);
  }

  // Meta gasta en META_CURRENCY, la tienda factura en STORE_CURRENCY.
  const fx = await fetchFxRate(META_CURRENCY, STORE_CURRENCY);

  const metrics = calculateMetrics(metaData, shopifyData, fx.rate, subscriptionCharges, accounts);
  console.log(`[Debug] Orders: ${metrics.shopifyOrders}, Net Sales: ${metrics.shopifyRevenue.toFixed(2)}, 1st Sub: ${metrics.firstSubOrders}, Recurring: ${metrics.recurringOrders}`);

  // Google no bloquea el reporte: sin dato fiable sale en n/d.
  const google = await resolveGoogle(
    GOOGLE_ADS_SHEET_CSV_URL,
    { date: reportDate, timeZone: accountTz, minHours: MIN_HOURS_AFTER_CLOSE },
    currency => (currency === META_CURRENCY ? fx : fetchFxRate(currency, STORE_CURRENCY)),
  );
  metrics.google = google;

  // Costo por cliente nuevo = gasto de Meta (ya en STORE_CURRENCY) / ordenes de
  // clientes nuevos. Con 0 clientes nuevos no esta definido: null, no Infinity.
  metrics.newCustomers = newCustomers?.ok
    ? {
        ...newCustomers,
        costPerNew: newCustomers.newOrders > 0 ? metrics.adSpend / newCustomers.newOrders : null,
      }
    : newCustomers;

  // Con Google, MER y costo por cliente nuevo salen del gasto total.
  metrics.totalAds = totalAds(metrics, google, fx.exact);

  // Lo que cobra la agencia de Google: solo informativo, fuera de totalAds y
  // fuera del prompt.
  // El fee va en su propia moneda (USD, como Meta): se reutiliza el tipo de Meta
  // y solo se pide otro si la moneda es distinta.
  const feeFx = !GOOGLE_AGENCY || GOOGLE_AGENCY.feeCurrency === STORE_CURRENCY
    ? { rate: 1, exact: true }
    : GOOGLE_AGENCY.feeCurrency === META_CURRENCY
      ? fx
      : await fetchFxRate(GOOGLE_AGENCY.feeCurrency, STORE_CURRENCY);
  metrics.agency = agencyCost(google, reportDate, GOOGLE_AGENCY, feeFx);

  let diagnosis;
  try {
    diagnosis = await generateDiagnosis(metrics, shopifyFunnel);
  } catch (err) {
    console.error('Claude diagnosis failed:', err.message, err.status ?? '', err.error ?? '');
    diagnosis = 'Diagnostico no disponible — error al generar analisis.';
  }

  const reportText = formatReport({
    date: reportDate,
    metrics,
    diagnosis,
    hoursElapsed,
    accountTz,
    fx,
    shopifyFunnel,
  });

  try {
    await deliver(reportText);
    console.log(DRY_RUN ? 'DRY RUN completado: no se envio nada a Slack.' : 'Report sent to Slack successfully.');
  } catch (err) {
    console.error('Failed to send to Slack:', err.message);
    process.exit(1);
  }
}

async function fetchFxRate(from, to) {
  if (from === to) return { rate: 1, exact: true };
  try {
    const res = await fetch(`https://api.frankfurter.app/latest?from=${from}&to=${to}`);
    const json = await res.json();
    const rate = json.rates?.[to];
    if (!rate) throw new Error(`respuesta sin tasa ${from}->${to}`);
    console.log(`[FX] ${from}→${to} rate: ${rate}`);
    return { rate, exact: true };
  } catch (err) {
    console.error(`[FX] Exchange rate fetch failed, falling back to 1:1 — ${err.message}`);
    return { rate: 1, exact: false };
  }
}

function sum(rows, field) {
  return rows.reduce((acc, row) => acc + (Number(row[field]) || 0), 0);
}

function hasTag(row, tag) {
  const tags = row.order_tags || '';
  return tags.includes(tag);
}

function calculateMetrics(metaRows, shopifyRows, fxRate, subscriptionCharges = [], accounts = []) {
  // --- Cifras nativas de Meta, en META_CURRENCY ---
  // metaRows trae las filas de todas las cuentas concatenadas, asi que cada sum()
  // de aqui abajo ya es el agregado de la tienda entera.
  const adSpendNative = sum(metaRows, 'spend');
  const metaAttributedRevenueNative = sum(metaRows, 'action_values_offsite_conversion_fb_pixel_purchase');

  const impressions = sum(metaRows, 'impressions');
  const clicks = sum(metaRows, 'clicks');
  const linkClicks = sum(metaRows, 'actions_link_click');
  const addToCarts = sum(metaRows, 'actions_offsite_conversion_fb_pixel_add_to_cart');
  const checkoutsInitiated = sum(metaRows, 'actions_offsite_conversion_fb_pixel_initiate_checkout');
  const metaOrders = sum(metaRows, 'actions_offsite_conversion_fb_pixel_purchase');

  // Ratio adimensional: nativa / nativa, la conversion no le afecta.
  const metaROAS = adSpendNative > 0 ? metaAttributedRevenueNative / adSpendNative : 0;

  const ctr = impressions > 0 ? (clicks / impressions) * 100 : 0;
  const addToCartRate = linkClicks > 0 ? (addToCarts / linkClicks) * 100 : 0;
  const checkoutRate = addToCarts > 0 ? (checkoutsInitiated / addToCarts) * 100 : 0;
  const purchaseRate = checkoutsInitiated > 0 ? (metaOrders / checkoutsInitiated) * 100 : 0;

  // --- Todo lo monetario expresado en STORE_CURRENCY ---
  const adSpend = adSpendNative * fxRate;
  const metaAttributedRevenue = metaAttributedRevenueNative * fxRate;
  const cpo = metaOrders > 0 ? adSpend / metaOrders : 0;

  const shopifyRevenue = sum(shopifyRows, 'order_net_sales');
  const shopifyOrders = sum(shopifyRows, 'order_count');
  const shopifyAOV = shopifyOrders > 0 ? shopifyRevenue / shopifyOrders : 0;
  const merROAS = adSpend > 0 ? shopifyRevenue / adSpend : 0;

  const orderRows = shopifyRows.filter(r => Number(r.order_count) > 0);
  const firstSubOrders = orderRows.filter(r => hasTag(r, 'Kaching Subscription First Order')).length;

  // Cobros automaticos de suscripcion con exito. Ya vienen filtrados desde
  // shopify.js, donde vive el criterio: aqui solo se cuentan.
  const recurringOrders = subscriptionCharges.length;

  // Desglose por cuenta. Los totales de arriba ya suman todas las filas; esto
  // solo las reparte. Una cuenta pausada no devuelve filas y sale a 0, que es la
  // lectura correcta: existe y no gasto.
  //
  // Para anadir ROAS por cuenta en el futuro: sumar aqui
  // 'action_values_offsite_conversion_fb_pixel_purchase' de `rows` y dividirlo
  // por spendNative. Ratio nativo/nativo, el tipo de cambio no le afecta.
  const perAccount = accounts.map(acc => {
    const rows = metaRows.filter(r => r.accountId === acc.id);
    const spendNative = sum(rows, 'spend');
    return {
      id: acc.id,
      label: acc.name || `act_${acc.id}`,
      spendNative,
      spend: spendNative * fxRate,
    };
  });

  return {
    adSpendNative, metaAttributedRevenueNative,
    adSpend, metaAttributedRevenue, cpo,
    impressions, clicks, linkClicks, addToCarts, checkoutsInitiated, metaOrders,
    metaROAS, merROAS, ctr, addToCartRate, checkoutRate, purchaseRate,
    shopifyRevenue, shopifyOrders, shopifyAOV,
    firstSubOrders, recurringOrders,
    perAccount,
  };
}

export { calculateMetrics };

if (process.env.NODE_ENV !== 'test') {
  run();
}

// Configuracion por tienda. Los valores de zona horaria y moneda estan MEDIDOS
// contra las APIs de Meta y Shopify (ver SETUP.md), no copiados de otro repo.
//
//   Cuenta Meta  act_2217973965310655  timezone_name=Europe/Madrid  currency=USD
//   Cuenta Meta  act_3274402022747854  timezone_name=Europe/Madrid  currency=USD
//   Shopify      Hair Biolabs          iana_timezone=Europe/Madrid  currency=EUR

export const STORE_NAME = 'Hair Biolabs ES';

export const SHOPIFY_STORE = 'ex9fk2-1i.myshopify.com';
export const SHOPIFY_API_VERSION = '2024-10';
// El funnel de sesiones sale de ShopifyQL (GraphQL `shopifyqlQuery`), que solo
// existe desde la 2025-10. Separada para no mover la lectura REST de pedidos.
export const SHOPIFY_ANALYTICS_API_VERSION = '2025-10';

// Cuentas publicitarias que gastan para esta tienda. El gasto del reporte es la
// suma de todas y el desglose sale por cuenta, etiquetado con el `name` que
// devuelve la API. El orden de esta lista es el orden del desglose en Slack.
//
// Todas deben facturar en META_CURRENCY y compartir zona horaria: report.js
// aborta si no, porque sumar gastos en monedas distintas da una cifra falsa y
// dias que cierran a horas distintas invalidan el guard de frescura.
export const META_AD_ACCOUNTS = ['2217973965310655', '3274402022747854'];
export const GRAPH_API_VERSION = 'v21.0';

// Hoja con el gasto diario de Google Ads, publicada como CSV (ver SETUP.md).
// Opcional: sin ella el reporte sale solo con Meta.
export const GOOGLE_ADS_SHEET_CSV_URL = (process.env.GOOGLE_ADS_SHEET_CSV_URL || '').trim();

// Lo que cobra la agencia que lleva Google Ads, solo informativo: sale en el
// bloque de Google y no suma al gasto, al MER ni al coste por cliente nuevo.
// Comision sobre el gasto de Google del dia y fee mensual repartido entre los
// dias del mes. Confirmado por Leandro el 2026-12-22: 5% solo sobre Google,
// fee de 750 USD al mes. null para quitar las dos lineas.
export const GOOGLE_AGENCY = {
  label: 'Mirko',
  commissionRate: 0.05,
  monthlyFee: 750,
  feeCurrency: 'USD',
};

// Moneda en la que Shopify factura. Meta gasta en otra: no son intercambiables.
export const STORE_CURRENCY = process.env.STORE_CURRENCY || 'EUR';
export const META_CURRENCY = process.env.META_CURRENCY || 'USD';

export const STORE_LOCALE = process.env.STORE_LOCALE || 'es-ES';

// Zona horaria de la cuenta de Meta: gobierna cuando cierra el dia y por tanto
// cuando puede existir un reporte fiable. Es solo el fallback — report.js lee
// timezone_name de la API en cada ejecucion.
export const META_ACCOUNT_TIMEZONE = process.env.META_ACCOUNT_TIMEZONE || 'Europe/Madrid';

// Zona en la que se delimita el dia de los cobros de suscripcion. Es la zona
// del negocio, no la del runner: GitHub Actions corre en UTC y en verano eso
// moveria dos horas de cobros al dia siguiente.
export const SUBSCRIPTION_TIMEZONE = process.env.SUBSCRIPTION_TIMEZONE || 'Europe/Madrid';

// Horas minimas tras el cierre del dia antes de publicar. Por debajo de esto el
// gasto de Meta no esta consolidado y el reporte NO sale.
export const MIN_HOURS_AFTER_CLOSE = Number(process.env.MIN_HOURS_AFTER_CLOSE ?? 3);

// Hora real de envio, para el pie del reporte. Que diga la verdad.
export const REPORT_TIME_LABEL = process.env.REPORT_TIME_LABEL || '09:00 Europe/Madrid';
export const REPORT_TIMEZONE = process.env.REPORT_TIMEZONE || 'Europe/Madrid';

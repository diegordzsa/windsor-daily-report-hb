// node --test "test/*.test.mjs"
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { money, int, num } from '../src/format.js';

// El SDK de Anthropic no hace falta para armar el prompt: se sustituye.
registerHooks({
  resolve: (spec, ctx, next) => (spec === '@anthropic-ai/sdk'
    ? { url: 'data:text/javascript,export default class {}', shortCircuit: true }
    : next(spec, ctx)),
});
const { buildPrompt, metaShareText } = await import('../src/claude.js');

test('punto de miles tambien con 4 cifras', () => {
  assert.equal(money(9657.72, 'EUR'), '€9.657,72');
  assert.equal(money(19657.72, 'EUR'), '€19.657,72');
  assert.equal(money(965.7, 'EUR'), '€965,70');
  assert.equal(int(1234), '1.234');
  assert.equal(num(1234.5, 1), '1.234,5');
});

test('porcentaje del revenue que Meta se atribuye', () => {
  assert.equal(metaShareText({ metaAttributedRevenue: 6700, shopifyRevenue: 10000 }), '67%');
  assert.equal(metaShareText({ metaAttributedRevenue: 12000, shopifyRevenue: 10000 }), '120%');
  assert.match(metaShareText({ metaAttributedRevenue: 5, shopifyRevenue: 0 }), /n\/d/);
});

test('el prompt lleva el porcentaje y prohibe calcular otros', () => {
  const p = buildPrompt({
    adSpend: 5000, adSpendNative: 5500, perAccount: [], impressions: 1, linkClicks: 1,
    metaOrders: 1, metaAttributedRevenue: 6700, metaROAS: 1.3, merROAS: 2, cpo: 1, ctr: 1,
    shopifyRevenue: 10000, shopifyOrders: 1, shopifyAOV: 1, firstSubOrders: 0, recurringOrders: 0,
    newCustomers: { ok: false },
  }, null);
  assert.match(p, /Parte del revenue de Shopify que Meta se atribuye: 67%/);
  assert.match(p, /No calcules porcentajes/);
});

test('el prompt lleva el ROAS de Google solo si hay desglose', () => {
  const base = {
    adSpend: 100, adSpendNative: 110, perAccount: [], impressions: 1, linkClicks: 1,
    metaOrders: 1, metaAttributedRevenue: 100, metaROAS: 1, merROAS: 2, cpo: 1, ctr: 1,
    shopifyRevenue: 300, shopifyOrders: 1, shopifyAOV: 1, firstSubOrders: 0, recurringOrders: 0,
    newCustomers: { ok: false }, totalAds: { ok: true, spend: 145, mer: 2, costPerNew: null },
  };
  const google = { ok: true, spendNative: 50, spend: 45, rate: 0.9, currency: 'USD' };
  assert.match(buildPrompt({ ...base, google }, null), /solo se conoce el gasto/);
  const p = buildPrompt({
    ...base,
    google: { ...google, breakdown: { ok: true, valueNative: 105, campaigns: [{ name: 'PMax', spendNative: 50, valueNative: 105 }] } },
  }, null);
  assert.doesNotMatch(p, /solo se conoce el gasto/);
  assert.match(p, /ROAS Google \(atribuido por Google Ads, por fecha de conversion\): 2\.10x/);
  assert.match(p, /"PMax": gasto €45,00, ROAS 2\.10x/);
});

test('el prompt no recibe la comision ni el fee de la agencia', () => {
  const p = buildPrompt({
    adSpend: 100, adSpendNative: 110, perAccount: [], impressions: 1, linkClicks: 1,
    metaOrders: 1, metaAttributedRevenue: 100, metaROAS: 1, merROAS: 2, cpo: 1, ctr: 1,
    shopifyRevenue: 300, shopifyOrders: 1, shopifyAOV: 1, firstSubOrders: 0, recurringOrders: 0,
    newCustomers: { ok: false }, totalAds: { ok: true, spend: 145, mer: 2, costPerNew: null },
    google: { ok: true, spendNative: 50, spend: 45, rate: 0.9, currency: 'USD' },
    agency: { label: 'Mirko', commissionRate: 0.05, monthlyFee: 750, days: 31, commission: 2.25, fee: 24.19 },
  }, null);
  assert.doesNotMatch(p, /Mirko|comision|fee|2,25|24,19/i);
});

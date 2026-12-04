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

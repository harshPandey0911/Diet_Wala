import test from 'node:test';
import assert from 'node:assert/strict';
import { computeRiderEarningFromRules } from '../src/modules/food/orders/services/riderEarning.util.js';

// The rules currently configured in admin: flat ₹20 up to 3 km, then ₹6/km beyond 3 km.
const LIVE_RULES = [
  { name: 'Rule 1', minDistance: 0, maxDistance: 3, commissionPerKm: 0, basePayout: 20 },
  { name: 'Rule 2', minDistance: 3, maxDistance: null, commissionPerKm: 6, basePayout: 0 },
];

test('short trip inside the flat 0-3 km slab pays the flat base only', () => {
  assert.equal(computeRiderEarningFromRules(1, LIVE_RULES), 20);
  assert.equal(computeRiderEarningFromRules(1.4, LIVE_RULES), 20);
  assert.equal(computeRiderEarningFromRules(2.9, LIVE_RULES), 20);
});

test('the slab boundary itself still pays the flat base', () => {
  assert.equal(computeRiderEarningFromRules(3, LIVE_RULES), 20);
});

test('distance beyond the flat slab adds per-km only for the extra kilometres', () => {
  assert.equal(computeRiderEarningFromRules(5, LIVE_RULES), 20 + 2 * 6);
  assert.equal(computeRiderEarningFromRules(10, LIVE_RULES), 20 + 7 * 6);
});

test('a per-km value on the first slab is charged from 0 km (the ₹27-for-1.4 km case)', () => {
  const misconfigured = [
    { minDistance: 0, maxDistance: 3, commissionPerKm: 5, basePayout: 20 },
    { minDistance: 3, maxDistance: null, commissionPerKm: 6, basePayout: 0 },
  ];
  assert.equal(computeRiderEarningFromRules(1.4, misconfigured), 27);
  // Leaving per-km at 0 is what makes the slab flat.
  assert.equal(computeRiderEarningFromRules(1.4, LIVE_RULES), 20);
});

test('zero or unknown distance still pays the first slab base, never nothing', () => {
  assert.equal(computeRiderEarningFromRules(0, LIVE_RULES), 20);
  assert.equal(computeRiderEarningFromRules(null, LIVE_RULES), 20);
  assert.equal(computeRiderEarningFromRules(undefined, LIVE_RULES), 20);
  assert.equal(computeRiderEarningFromRules(NaN, LIVE_RULES), 20);
  assert.equal(computeRiderEarningFromRules(-2, LIVE_RULES), 20);
});

test('no rules at all earns nothing', () => {
  assert.equal(computeRiderEarningFromRules(5, []), 0);
  assert.equal(computeRiderEarningFromRules(5, null), 0);
});

test('a missing 0 km slab falls back to the lowest slab instead of paying nothing', () => {
  const noZeroSlab = [
    { minDistance: 1, maxDistance: 4, commissionPerKm: 0, basePayout: 25 },
  ];
  assert.equal(computeRiderEarningFromRules(2, noZeroSlab), 25);
});

test('rules given out of order are still slabbed correctly', () => {
  assert.equal(computeRiderEarningFromRules(5, [...LIVE_RULES].reverse()), 32);
});

// The slabs the admin asked for: ₹20 up to 3 km, ₹40 for 3-6 km, then ₹10 for every km past 6.
const STEP_RULES = [
  { name: '0-3 km', minDistance: 0, maxDistance: 3, commissionPerKm: 0, basePayout: 20 },
  { name: '3-6 km', minDistance: 3, maxDistance: 6, commissionPerKm: 0, basePayout: 40 },
  { name: '6+ km', minDistance: 6, maxDistance: null, commissionPerKm: 10, basePayout: 40 },
];

test('0-3 km pays ₹20', () => {
  assert.equal(computeRiderEarningFromRules(0.5, STEP_RULES), 20);
  assert.equal(computeRiderEarningFromRules(2.99, STEP_RULES), 20);
  assert.equal(computeRiderEarningFromRules(3, STEP_RULES), 20);
});

test('3-6 km pays ₹40', () => {
  assert.equal(computeRiderEarningFromRules(3.01, STEP_RULES), 40);
  assert.equal(computeRiderEarningFromRules(4.5, STEP_RULES), 40);
  assert.equal(computeRiderEarningFromRules(6, STEP_RULES), 40);
});

test('past 6 km adds ₹10 for every km', () => {
  assert.equal(computeRiderEarningFromRules(7, STEP_RULES), 50);
  assert.equal(computeRiderEarningFromRules(8, STEP_RULES), 60);
  assert.equal(computeRiderEarningFromRules(10, STEP_RULES), 80);
  assert.equal(computeRiderEarningFromRules(6.5, STEP_RULES), 45);
});

test('step slabs work in any order', () => {
  assert.equal(computeRiderEarningFromRules(8, [...STEP_RULES].reverse()), 60);
});

test('payout never drops as distance grows', () => {
  let prev = 0;
  for (let km = 0; km <= 15; km += 0.25) {
    const pay = computeRiderEarningFromRules(km, STEP_RULES);
    assert.ok(pay >= prev, `${km} km paid ${pay}, less than ${prev}`);
    prev = pay;
  }
});

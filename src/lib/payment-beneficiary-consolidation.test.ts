import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  consolidateExtraordinaryLines,
  consolidateOrdinaryLines,
  paymentPropertyKey,
  resolveOrdinaryDebtProperty,
} from './payment-beneficiary-consolidation';

describe('payment beneficiary consolidation', () => {
  it('sums repeated ordinary lines for the same owner and property', () => {
    const result = consolidateOrdinaryLines([
      { ownerId: 'owner-1', amount: 40, property: { street: 'A', house: '1' } },
      { ownerId: 'owner-1', amount: 60, property: { street: ' A ', house: '1' } },
    ]);
    assert.equal(result.length, 1);
    assert.equal(result[0].amount, 100);
    assert.equal(result[0].lines.length, 2);
  });

  it('keeps different properties of the same owner separate', () => {
    const result = consolidateOrdinaryLines([
      { ownerId: 'owner-1', amount: 40, property: { street: 'A', house: '1' } },
      { ownerId: 'owner-1', amount: 60, property: { street: 'A', house: '2' } },
    ]);
    assert.equal(result.length, 2);
    assert.deepEqual(result.map(item => item.amount), [40, 60]);
    assert.notEqual(paymentPropertyKey(result[0].property), paymentPropertyKey(result[1].property));
  });

  it('normalizes property casing and whitespace for stable grouping', () => {
    assert.equal(
      paymentPropertyKey({ street: '  MAIN Street ', house: ' 4 ' }),
      paymentPropertyKey({ street: 'main street', house: '4' }),
    );
  });

  it('keeps different owners separate even when the property matches', () => {
    const result = consolidateOrdinaryLines([
      { ownerId: 'owner-1', amount: 10, property: { apartment: '1' } },
      { ownerId: 'owner-2', amount: 20, property: { apartment: '1' } },
    ]);
    assert.equal(result.length, 2);
  });

  it('resolves a legacy debt only when the owner has one identifiable property', () => {
    const property = { street: 'North', house: '8' };
    assert.deepEqual(resolveOrdinaryDebtProperty(undefined, [property]), property);
    assert.throws(
      () => resolveOrdinaryDebtProperty(undefined, [property, { street: 'South', house: '9' }]),
      { message: 'PAYMENT_DEBT_PROPERTY_AMBIGUOUS' },
    );
    assert.throws(
      () => resolveOrdinaryDebtProperty(undefined, []),
      { message: 'PAYMENT_DEBT_PROPERTY_AMBIGUOUS' },
    );
  });

  it('resolves partial debt properties only when they match one owner property', () => {
    const properties: Array<{ street: string; house?: string }> = [
      { street: 'North', house: '8' },
      { street: 'South', house: '9' },
    ];
    assert.deepEqual(resolveOrdinaryDebtProperty({ street: ' north ' }, properties), properties[0]);
    assert.throws(
      () => resolveOrdinaryDebtProperty({ street: 'North' } as { street: string; house?: string }, [
        { street: 'North', house: '8' },
        { street: 'North', house: '10' },
      ]),
      { message: 'PAYMENT_DEBT_PROPERTY_AMBIGUOUS' },
    );
    assert.throws(
      () => resolveOrdinaryDebtProperty({ street: 'West', house: '1' }, properties),
      { message: 'PAYMENT_DEBT_PROPERTY_NOT_OWNED' },
    );
  });

  it('sums repeated extraordinary lines for the same debt exactly once', () => {
    const result = consolidateExtraordinaryLines([
      { ownerId: 'owner-1', extraordinaryDebtId: 'debt-1', amount: 25, isOwn: true },
      { ownerId: 'owner-1', extraordinaryDebtId: 'debt-1', amount: 15, isOwn: true },
    ]);
    assert.equal(result.length, 1);
    assert.equal(result[0].amount, 40);
    assert.equal(result[0].lines.length, 2);
  });

  it('rejects conflicting isOwn flags for the same extraordinary debt', () => {
    assert.throws(
      () => consolidateExtraordinaryLines([
        { ownerId: 'owner-1', extraordinaryDebtId: 'debt-1', amount: 25, isOwn: true },
        { ownerId: 'owner-1', extraordinaryDebtId: 'debt-1', amount: 15, isOwn: false },
      ]),
      { message: 'PAYMENT_EXTRAORDINARY_OWNERSHIP_CONFLICT' },
    );
  });

  it('rejects invalid and non-positive beneficiary amounts', () => {
    assert.throws(() => consolidateOrdinaryLines([
      { ownerId: 'owner-1', amount: 0 },
    ]), { message: 'PAYMENT_INVALID_BENEFICIARY_AMOUNT' });
    assert.throws(() => consolidateExtraordinaryLines([
      { ownerId: 'owner-1', extraordinaryDebtId: 'debt-1', amount: Number.NaN },
    ]), { message: 'PAYMENT_INVALID_EXTRAORDINARY_AMOUNT' });
  });

  it('rejects totals that overflow while consolidating repeated lines', () => {
    assert.throws(() => consolidateOrdinaryLines([
      { ownerId: 'owner-1', amount: Number.MAX_VALUE },
      { ownerId: 'owner-1', amount: Number.MAX_VALUE },
    ]), { message: 'PAYMENT_INVALID_BENEFICIARY_AMOUNT' });
    assert.throws(() => consolidateExtraordinaryLines([
      { ownerId: 'owner-1', extraordinaryDebtId: 'debt-1', amount: Number.MAX_VALUE },
      { ownerId: 'owner-1', extraordinaryDebtId: 'debt-1', amount: Number.MAX_VALUE },
    ]), { message: 'PAYMENT_INVALID_EXTRAORDINARY_AMOUNT' });
  });
});

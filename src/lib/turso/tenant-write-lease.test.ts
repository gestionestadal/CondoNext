import test from 'node:test';
import assert from 'node:assert/strict';
import { CONDO_WRITERS_BUSY_ERROR, waitForCondoWritersToDrain } from './tenant-write-lease-core';

test('lifecycle lock waits until existing writers drain and releases idempotently', async () => {
  let activeWriters = 2;
  let cleanupCalls = 0;
  let releaseCalls = 0;
  let clock = 0;
  const release = await waitForCondoWritersToDrain({
    cleanupExpiredWriters: async () => { cleanupCalls += 1; },
    countActiveWriters: async () => {
      activeWriters = Math.max(0, activeWriters - 1);
      return activeWriters;
    },
    releaseLock: async () => { releaseCalls += 1; },
    timeoutMs: 100,
    pollIntervalMs: 10,
    now: () => clock,
    sleep: async (ms) => { clock += ms; },
  });
  assert.equal(cleanupCalls, 2);
  await release();
  await release();
  assert.equal(releaseCalls, 1);
});

test('lifecycle lock timeout releases the reserved lock and reports busy', async () => {
  let releaseCalls = 0;
  let clock = 0;
  await assert.rejects(
    waitForCondoWritersToDrain({
      cleanupExpiredWriters: async () => undefined,
      countActiveWriters: async () => 1,
      releaseLock: async () => { releaseCalls += 1; },
      timeoutMs: 25,
      pollIntervalMs: 10,
      now: () => clock,
      sleep: async (ms) => { clock += ms; },
    }),
    (error: unknown) => error instanceof Error && error.message === CONDO_WRITERS_BUSY_ERROR,
  );
  assert.equal(releaseCalls, 1);
});

test('cleanup failure also releases the reserved lifecycle lock', async () => {
  let releaseCalls = 0;
  await assert.rejects(waitForCondoWritersToDrain({
    cleanupExpiredWriters: async () => { throw new Error('cleanup failed'); },
    countActiveWriters: async () => 1,
    releaseLock: async () => { releaseCalls += 1; },
    timeoutMs: 10,
    pollIntervalMs: 1,
  }), /cleanup failed/);
  assert.equal(releaseCalls, 1);
});

test('an empty writer set returns a release callback without sleeping', async () => {
  let releaseCalls = 0;
  let sleepCalls = 0;
  const release = await waitForCondoWritersToDrain({
    cleanupExpiredWriters: async () => undefined,
    countActiveWriters: async () => 0,
    releaseLock: async () => { releaseCalls += 1; },
    sleep: async () => { sleepCalls += 1; },
  });
  assert.equal(sleepCalls, 0);
  await release();
  assert.equal(releaseCalls, 1);
});

test('a failed release can be retried and is then idempotent', async () => {
  let releaseCalls = 0;
  const release = await waitForCondoWritersToDrain({
    cleanupExpiredWriters: async () => undefined,
    countActiveWriters: async () => 0,
    releaseLock: async () => {
      releaseCalls += 1;
      if (releaseCalls === 1) throw new Error('temporary Turso failure');
    },
  });

  await assert.rejects(release(), /temporary Turso failure/);
  await release();
  await release();
  assert.equal(releaseCalls, 2);
});

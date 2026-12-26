import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  collection,
  getDocs,
  getDocumentStore,
  orderBy,
  query,
  startAfter,
  startAt,
  endAt,
  endBefore,
} from './document-store';

const originalFetch = globalThis.fetch;
const records = [
  { id: 'a', data: { rank: 10, group: 'A' }, updatedAt: '2026-01-01T00:00:00.000Z', version: 1 },
  { id: 'b', data: { rank: 20, group: 'A' }, updatedAt: '2026-01-02T00:00:00.000Z', version: 1 },
  { id: 'c', data: { rank: 30, group: 'B' }, updatedAt: '2026-01-03T00:00:00.000Z', version: 1 },
  { id: 'd', data: { rank: 40, group: 'B' }, updatedAt: '2026-01-04T00:00:00.000Z', version: 1 },
];

function mockDocuments() {
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ documents: records, hasMore: false, nextOffset: null }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })) as typeof fetch;
}

afterEach(() => {
  globalThis.fetch = originalFetch;
});

test('startAfter and startAt apply inclusive/exclusive value cursors', async () => {
  mockDocuments();
  const items = collection(getDocumentStore(), 'items');

  const after = await getDocs(query(items, orderBy('rank'), startAfter(20)));
  assert.deepEqual(after.docs.map((doc) => doc.id), ['c', 'd']);

  const at = await getDocs(query(items, orderBy('rank'), startAt(20)));
  assert.deepEqual(at.docs.map((doc) => doc.id), ['b', 'c', 'd']);
});

test('endAt and endBefore apply inclusive/exclusive value cursors', async () => {
  mockDocuments();
  const items = collection(getDocumentStore(), 'items');

  const at = await getDocs(query(items, orderBy('rank'), endAt(30)));
  assert.deepEqual(at.docs.map((doc) => doc.id), ['a', 'b', 'c']);

  const before = await getDocs(query(items, orderBy('rank'), endBefore(30)));
  assert.deepEqual(before.docs.map((doc) => doc.id), ['a', 'b']);
});

test('snapshot cursors use all ordered fields and preserve descending direction', async () => {
  mockDocuments();
  const items = collection(getDocumentStore(), 'items');
  const initial = await getDocs(query(items, orderBy('group'), orderBy('rank', 'desc')));
  const cursor = initial.docs.find((doc) => doc.id === 'c');
  assert.ok(cursor);

  const after = await getDocs(query(items, orderBy('group'), orderBy('rank', 'desc'), startAfter(cursor)));
  assert.deepEqual(after.docs.map((doc) => doc.id), ['b', 'a']);
});

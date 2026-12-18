/* eslint-disable @typescript-eslint/no-require-imports -- Offline server-module loader. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
function load(file, deps = {}, globals = {}) {
  const exports = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname, '..', 'src/lib', file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText, { exports, Date, Buffer, process: { env: {} }, require: name => {
    if (name in deps) return deps[name];
    if (name === 'server-only') return {};
    throw new Error(`Unexpected dependency ${name}`);
  }, ...globals });
  return exports;
}
const month = load('month-range.ts'), query = load('query-utils.ts');
const reports = load('report-filters.ts', { './month-range': month });
const checkpoint = load('haravan-sync-state.ts');
const entity = load('entity-id.ts', { 'node:crypto': require('node:crypto') });
const plain = value => JSON.parse(JSON.stringify(value));
test('new entity IDs do not wrap every 1,000,000 milliseconds or collide within a millisecond', () => {
  const ids = new Set(Array.from({ length: 5000 }, () => entity.createEntityId('KH')));
  assert.equal(ids.size, 5000);
  assert.ok([...ids].every(id => /^KH-[a-f0-9-]{36}$/.test(id)));
});
test('literal search escapes regex operators and bounds query size', () => {
  for (const text of ['(', '[', '.*', 'a+b', 'name?', '\\']) {
    const regex = new RegExp(query.escapeSearch(text));
    assert.ok(regex.test(text));
    if (text === '.*') assert.ok(!regex.test('unrelated'));
  }
  assert.equal(query.escapeSearch('x'.repeat(300)).length, 200);
});
test('reports use Vietnam day boundaries and reject invalid/reversed periods', () => {
  assert.equal(reports.reportDay('2026-10-05T17:00:00.000Z'), '2026-10-06');
  assert.ok(reports.reportInRange('2026-10-05T17:00:00.000Z', '2026-10-06', '2026-10-06'));
  assert.equal(reports.reportInRange('bad', '2026-10-06'), false);
  assert.equal(reports.reportPeriod('2026-02-31', '2026-03-01'), null);
  assert.equal(reports.reportPeriod('2026-11-20', '2026-11-01'), null);
  assert.deepEqual(plain(reports.reportPeriod(undefined, undefined, new Date('2026-11-18T18:00:00Z'))), {
    from: '2026-10-21', to: '2026-11-19', previousFrom: '2026-09-21', previousTo: '2026-10-20',
  });
});
test('incremental checkpoint resumes same filter instead of changing dataset at page 11', () => {
  const start = '2026-11-19T00:00:00Z';
  const version = checkpoint.HARAVAN_MAPPING_VERSION;
  const first = checkpoint.haravanSyncState({ complete: true, mappingVersion: version, lastSuccessAt: start }, '2026-11-19T01:00:00Z');
  assert.equal(first.incremental, true); assert.equal(first.customerPage, 1);
  const next = checkpoint.haravanSyncState({ complete: false, mappingVersion: version,
    checkpointVersion: 1, cycleMappingVersion: version, cycleIncremental: true,
    cycleStartedAt: first.cycleStartedAt, cycleUpdatedAtMin: first.updatedAtMin,
    customerPage: 11, orderPage: 21 }, '2026-11-19T02:00:00Z');
  assert.equal(next.customerPage, 11); assert.equal(next.orderPage, 21);
  assert.equal(next.updatedAtMin, first.updatedAtMin); assert.equal(next.cycleStartedAt, first.cycleStartedAt);
});
test('legacy/mapping changes restart from page 1; invalid timestamps do not crash sync', () => {
  for (const previous of [{ complete: false, customerPage: 91, mappingVersion: 5 },
    { complete: true, mappingVersion: 4, customerPage: 91, lastSuccessAt: '2026-11-01' },
    { complete: true, mappingVersion: 5, lastSuccessAt: 'bad' }]) {
    const state = checkpoint.haravanSyncState(previous, '2026-11-19T00:00:00Z');
    assert.equal(state.customerPage, 1); assert.equal(state.incremental, false); assert.equal(state.updatedAtMin, undefined);
  }
});
const admin = { id: 'a', role: 'admin', name: 'Admin' }, sale = { id: 's', role: 'sales', name: 'Sale A' };
function matches(doc, filter) {
  return Object.entries(filter).every(([key, value]) => {
    if (key === '$or') return value.some(branch => matches(doc, branch));
    if (value && typeof value === 'object') return Object.entries(value).every(([op, operand]) => {
      if (op === '$in') return operand.includes(doc[key]);
      if (op === '$ne') return doc[key] !== operand;
      if (op === '$regex') return new RegExp(operand, value.$options).test(String(doc[key] ?? ''));
      if (op === '$options') return true;
      throw new Error(`Unknown operator ${op}`);
    });
    return Array.isArray(doc[key]) ? doc[key].includes(value) : doc[key] === value;
  });
}
function fixture() {
  const data = {
    customers: [{ id: 'mine', name: 'A', phone: '0901234567', owner: 'Sale A', secretNote: 'private' },
      { id: 'other', name: 'B', phone: '0907654321', owner: 'Sale B' }],
    care_tasks: [{ id: 't1', owner: 'Sale A', dueAt: '2026-11-01', status: 'due', note: 'large payload' }, { id: 't2', owner: 'Sale B' }],
    care_activities: [{ id: 'c1', customerId: 'mine', employee: 'Sale B', occurredAt: '2026-11-01', result: 'ok', note: 'large note' }, { id: 'c2', customerId: 'other', employee: 'Sale B' }],
    orders: [{ id: 'o1', code: '#1', customerId: 'mine', orderDate: '2026-11-01', owner: 'Sale A', salesperson: 'Sale A', products: [{ sku: 'P' }], raw: 'large raw' },
      { id: 'o2', code: '#2', customerId: 'other', owner: 'Sale B', salesperson: 'Sale B', products: [] }],
    service_tickets: [{ id: 'p1', owner: 'Sale A' }, { id: 'p2', owner: 'Sale B' }],
  };
  const reads = [];
  const project = (row, projection) => Object.values(projection).some(v => v === 1)
    ? Object.fromEntries(Object.entries(row).filter(([key]) => projection[key] === 1)) : { ...row };
  const db = { collection: name => ({
    distinct: async (key, filter) => [...new Set(data[name].filter(row => matches(row, filter)).map(row => row[key]))],
    find: (filter = {}, options = {}) => {
      reads.push({ name, filter: plain(filter), projection: options.projection || {} });
      const cursor = { toArray: async () => data[name].filter(row => matches(row, filter)).map(row => project(row, options.projection || {})), sort: () => cursor };
      return cursor;
    },
    findOne: async (filter, options = {}) => {
      const row = data[name].find(row => matches(row, filter)); return row ? project(row, options.projection || {}) : null;
    },
  }) };
  const mongodb = { hasDatabase: () => true, getDatabase: async () => db };
  const store = load('data-store.ts', { './demo-data': { customers: data.customers, tasks: [], activities: [], orders: [], tickets: [] },
    './mongodb': mongodb, './month-range': month, './query-utils': query, './report-filters': reports,
    './care-queue': load('care-queue.ts', { './report-filters': reports, './care-occasion': load('care-occasion.ts') }),
    './order-report-adjustment': load('order-report-adjustment.ts') });
  const forms = load('form-options.ts', { './data-store': store, './mongodb': mongodb,
    './session': { canSeeAll: user => ['admin', 'super_admin'].includes(user.role) }, './demo-data': { customers: [], orders: [] } });
  return { store, forms, reads, data, mongodb };
}
test('report phone search resolves normalized profile and recipient phones within staff scope', async () => {
  const { store, data } = fixture();
  data.orders[0].recipientPhoneKeys = ['987654321'];
  assert.deepEqual([...await store.reportCustomerIdsByPhone('+84 901 234 567', sale)], ['mine']);
  assert.deepEqual([...await store.reportCustomerIdsByPhone('0987654321', sale)], ['mine']);
  assert.deepEqual([...await store.reportCustomerIdsByPhone('0907654321', sale)], []);
  assert.deepEqual([...await store.reportCustomerIdsByPhone('HRV-KH-123', admin)], []);
});
test('report summary excludes unused ticket collection and heavy nested fields', async () => {
  const { store, reads } = fixture();
  const data = await store.getReportData(admin, { summary: true, sections: ['customers', 'tasks', 'activities', 'orders'] });
  assert.equal(data.orders.length, 2); assert.equal(data.orders[0].products, undefined);
  assert.equal(data.tasks[0].note, undefined); assert.equal(data.customers[0].secretNote, undefined);
  assert.ok(!reads.some(read => read.name === 'service_tickets'));
});
test('sales report scope is pushed into Mongo instead of reading other staff data', async () => {
  const { store, reads } = fixture(); const data = await store.getReportData(sale);
  assert.deepEqual(Array.from(data.customers, row => row.id), ['mine']);
  assert.deepEqual(Array.from(data.orders, row => row.id), ['o1']);
  assert.deepEqual(Array.from(data.activities, row => row.id), ['c1']);
  assert.ok(reads.every(read => Object.keys(read.filter).length > 0));
});
test('template-specific report reads skip irrelevant collections', async () => {
  const { store, reads } = fixture(); const data = await store.getReportData(admin, { sections: ['tickets'] });
  assert.equal(data.tickets.length, 2); assert.equal(data.orders.length, 0);
  assert.deepEqual(reads.map(read => read.name), ['service_tickets']);
});
test('form options return minimal customer fields and only authorized selected customer orders', async () => {
  const { forms, reads } = fixture();
  const customers = await forms.getFormCustomers(sale);
  assert.equal(customers.length, 1); assert.equal(customers[0].secretNote, undefined);
  const orders = await forms.getFormCustomerOrders(sale, 'mine');
  assert.equal(orders.length, 1); assert.equal(orders[0].id, 'o1'); assert.equal(orders[0].raw, undefined);
  assert.equal(await forms.getFormCustomerOrders(sale, 'other'), null);
  assert.equal((await forms.getFormCustomerOrders(admin, 'other')).length, 1);
  assert.ok(!reads.some(read => ['care_tasks', 'care_activities', 'service_tickets'].includes(read.name)));
});
test('production user reads/login cannot recreate known-password demo accounts', async () => {
  let mutations = 0;
  const users = load('users.ts', {
    bcryptjs: { compare: async () => false, hash: async () => { mutations++; return 'hash'; } },
    './data-store': { collections: { users: 'users' }, ensureIndexes: async () => { mutations++; } },
    './mongodb': { hasDatabase: () => true, getDatabase: async () => ({ collection: () => ({ findOne: async () => null, updateOne: async () => { mutations++; } }) }) },
  }, { process: { env: { NODE_ENV: 'production', ALLOW_DEMO_USERS: 'true' } } });
  await users.ensureDefaultUsers();
  assert.equal(await users.authenticateUser('admin@nichiei.vn', 'invalid'), null);
  assert.equal(mutations, 0);
});

test('dashboard attention excludes new buyers and separates archive from the 180-day overdue group', async () => {
  class FixedDate extends Date {
    constructor(...args) { super(...(args.length ? args : ['2026-12-08T12:00:00Z'])); }
  }
  const data = {
    careTasks: [
      { id: '1', orderId: 'order-1', customerId: 'recent', dueAt: '2026-12-07' },
      { id: '2', orderId: 'order-2', customerId: 'recent', dueAt: '2026-12-08' },
      { id: '3', orderId: 'order-3', customerId: 'rebought', dueAt: '2026-12-07' },
      { id: '4', orderId: 'order-4', customerId: 'old', dueAt: '2026-12-07' },
      { id: '5', customerId: 'occasion', dueAt: '2026-12-08', source: 'birthday' },
      { id: '6', customerId: 'manual', dueAt: '2026-12-08' },
    ],
    orders: [
      { customerId: 'recent', orderDate: '2026-11-20' },
      { customerId: 'rebought', orderDate: '2026-12-07' },
      { customerId: 'old', orderDate: '2026-06-11' },
    ],
    customers: [{ id: 'archived' }],
  };
  const db = {
    collection: name => ({
      aggregate: () => ({ next: async () => ({ total: 3, closed: 2 }) }),
      find: filter => {
        if (name === 'careTasks') assert.equal(filter.owner, 'Linh');
        const cursor = { sort: () => cursor, toArray: async () => data[name] };
        return cursor;
      },
    }),
  };
  const attention = load('dashboard-attention.ts', {
    './data-store': { collections: Object.fromEntries(['careTasks', 'orders', 'customers', 'tickets'].map(name => [name, name])) },
    './care-occasion': load('care-occasion.ts'),
    './mongodb': { hasDatabase: () => true, getDatabase: async () => db },
    './month-range': load('month-range.ts', {}, { Date: FixedDate }),
    './report-filters': reports,
    './session': { canSeeAll: () => true, hasPermission: () => true },
  }, { Date: FixedDate });
  const result = await attention.getDashboardAttention({}, { from: '2026-12-01', to: '2026-12-31', owner: 'Linh' });
  assert.deepEqual(plain(result.tickets), { total: 3, closed: 2 });
  assert.deepEqual(plain(result.overdue.map(task => task.customerId)), ['recent']);
  assert.deepEqual(plain(result.due.map(task => task.customerId)), ['recent', 'old']);
  assert.deepEqual(plain(result.archived.map(customer => customer.id)), ['archived']);
  const future = await attention.getDashboardAttention({}, { from: '2026-12-09', to: '2026-12-31' });
  assert.equal(future.due.length, 0);
});

test('report totals sum daily counts and avoid counting sales subtotals twice', () => {
  const { customerReportTotal } = load('customer-report-totals.ts');
  assert.deepEqual(plain(customerReportTotal('care-days', [['2026-12-08', 3, 4, 2], ['2026-12-09', 2, 2, 1]], 4).slice(1)), [5, 6, 3]);
  const all = ['2026-12', 'T\u1ed5ng to\u00e0n \u0111\u1ed9i', 2, 150];
  const employee = ['2026-12', 'Ly', 1, 50];
  assert.deepEqual(plain(customerReportTotal('sales-review', [all, employee], 4).slice(1)), ['', 2, 150]);
});

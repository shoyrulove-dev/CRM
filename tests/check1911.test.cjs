/* eslint-disable @typescript-eslint/no-require-imports -- Offline tests for server modules. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), vm = require('node:vm'), ts = require('typescript');
function load(file, deps = {}) {
  const exports = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync('src/lib/' + file + '.ts', 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText,
    { exports, Date, Object, Math, Number, String, Map, Set, console, process: { env: {} }, require: name => name === 'server-only' ? {} : name in deps ? deps[name] : require(name) });
  return exports;
}
const recurrence = load('care-recurrence');
test('customer day ranges include both endpoints and preserve legacy month links', () => {
  const { customerDateRange: range } = load('month-range');
  assert.equal(range('2026-11-01', '2026-11-20').from, '2026-11-01');
  assert.equal(range('2026-11-01', '2026-11-20').to, '2026-11-20');
  assert.equal(range('2026-11', '2026-11').to, '2026-11-30');
  assert.equal(range('2026-11-20', '2026-11-01').invalid, true);
  assert.equal(range('2026-11-01', '2026-11-20', '2026-11-05').to, '2026-11-05');
  assert.equal(range('2026-02-30', undefined).from, undefined);
  const now = new Date('2026-12-07T18:00:00Z');
  assert.equal(range('2026-12-01', '2026-12-08', undefined, now).future, false);
  const mixed = range('2026-12-01', '2026-12-31', undefined, now);
  assert.equal(mixed.future, false);
  assert.equal(mixed.to, '2026-12-08');
  assert.equal(mixed.truncated, true);
  assert.equal(range('2026-12-09', undefined, undefined, now).future, true);
});
test('calendar recurrence clamps month end and restores original day; weekly quarterly yearly custom', () => {
  const next = recurrence.nextCareDate;
  assert.equal(next('2026-01-31T02:00:00Z', 'monthly', 7, 31), '2026-02-28T02:00:00.000Z');
  assert.equal(next('2026-02-28T02:00:00Z', 'monthly', 7, 31), '2026-03-31T02:00:00.000Z');
  assert.equal(next('2026-01-31T02:00:00Z', 'quarterly'), '2026-04-30T02:00:00.000Z');
  assert.equal(next('2024-02-29T02:00:00Z', 'yearly'), '2025-02-28T02:00:00.000Z');
  assert.equal(next('2026-01-01T17:00:00Z', 'weekly'), '2026-01-08T17:00:00.000Z');
  assert.equal(next('2026-01-01T17:00:00Z', 'custom', 10), '2026-01-11T17:00:00.000Z');
  assert.equal(next('2026-01-01T17:00:00Z', 'none'), null);
});
test('period retention never mixes lifetime customers with monthly orders', () => {
  const month = load('month-range'), filters = load('report-filters', { './month-range': month });
  const { retentionMetrics } = load('retention-metrics', { './report-filters': filters });
  const order = (id, date, kind = 'Mua mới', status = 'Mua hàng', total = 100) => ({ customerId: id, orderDate: date, purchaseType: kind, status, total });
  const result = retentionMetrics([order('old', '2025-01-01'), order('repeat', '2025-01-01'), order('repeat', '2026-11-01', 'Mua lại'), order('new', '2026-11-02'), order('cancel', '2026-11-02', 'Mua lại', 'Hủy'), order('future', '2027-01-01')], '2026-11-01', '2026-11-30');
  assert.equal(result.customersWithOrders, 2); assert.equal(result.multiBuyers, 1); assert.equal(result.repurchaseRate, 0.5); assert.equal(result.repurchaseRevenue, 100);
  assert.equal(result.cumulativeBuyers, 3); assert.equal(result.cumulativeRepeat, 1);
});
test('90-day cohorts include the last day of the window and distinguish immature months', () => {
  const filters = load('report-filters', { './month-range': load('month-range') });
  const { purchaseCohorts90 } = load('retention-metrics', { './report-filters': filters });
  const order = (customerId, orderDate) => ({ customerId, orderDate, status: 'Mua hàng', purchaseType: 'Mua mới', total: 100 });
  const rows = new Map(purchaseCohorts90([
    order('at90', '2026-01-01'), order('at90', '2026-04-01'),
    order('at91', '2026-01-01'), order('at91', '2026-04-02'),
    order('new', '2026-05-01'),
  ], new Map(), '2026-05-31'));
  assert.equal(rows.get('2026-01').repeated, 1);
  assert.equal(rows.get('2026-01').buyers, 2);
  assert.equal(rows.get('2026-01').mature, true);
  assert.equal(rows.get('2026-05').mature, false);
});
test('SKU cycle covers replenishment, bundles, returns, correction and delivery fallback', () => {
  const { skuUsageCycle } = load('sku-usage-cycle', { './month-range': load('month-range') });
  const first = { orderedOn: '2026-10-29', deliveredOn: '2026-11-01', quantity: 2, daysPerBox: 30 };
  const second = { orderedOn: '2026-12-12', deliveredOn: '2026-12-15', quantity: 1, daysPerBox: 30 };
  assert.equal(skuUsageCycle([first]).endsOn, '2026-12-31');
  assert.equal(skuUsageCycle([second, first]).endsOn, '2027-01-30');
  assert.equal(skuUsageCycle([{ ...first, quantity: 3 }]).endsOn, '2027-01-30');
  assert.equal(skuUsageCycle([first, { ...second, excluded: true }]).endsOn, '2026-12-31');
  assert.equal(skuUsageCycle([first], { reportedOn: '2026-12-24', remainingDays: 10 }).endsOn, '2027-01-03');
  assert.equal(skuUsageCycle([{ ...first, deliveredOn: undefined }]).remindOn, '2026-12-24');
});
test('SKU care preview shows conditional steps and moves Sundays back to Saturday', () => {
  const { previewSkuCare, skuAfterDeliveryDay } = load('sku-usage-cycle', { './month-range': load('month-range') });
  assert.equal(skuAfterDeliveryDay('2026-12-07', undefined, 3, new Set()), '2026-12-12');
  assert.equal(skuAfterDeliveryDay('2026-12-07', '2026-12-10', 3, new Set(['2026-12-12'])), '2026-12-11');
  const input = { lastOrder: '2026-11-02', endsOn: '2026-11-29', firstPurchase: true, longTerm: true };
  const steps = previewSkuCare(input);
  assert.equal(steps.map(row => row.step).join(','), 'B1,B2,B3,B4,B5');
  assert.equal(steps.find(row => row.step === 'B3').day, '2026-11-21');
  assert.equal(previewSkuCare({ ...input, deliveredOn: '2026-11-02', followUpDays: 10 }).find(row => row.step === 'B2').day, '2026-11-12');
  assert.equal(previewSkuCare(input, undefined, ['2026-11-21', '2026-11-20']).find(row => row.step === 'B3').day, '2026-11-19');
  assert.equal(previewSkuCare({ ...input, longTerm: false }).map(row => row.step).join(','), 'B1,B3,B4,B5');
});
test('B3 report counts same-SKU repurchases through day 14 and waits for a full observation window', () => {
  const { skuReminderOutcomes } = load('advanced-customer-reports', { './report-filters': load('report-filters', { './month-range': load('month-range') }) });
  const task = { customerId: 'c', skuCareStep: 'B3', status: 'paused', skuCareClosedByPurchase: true,
    dueAt: '2026-11-01', skuCareItems: [{ sku: 'A' }, { sku: 'B' }] };
  const orders = [{ customerId: 'c', orderDate: '2026-11-15', status: 'Mua hàng', products: [{ sku: 'A', quantity: 1 }] },
    { customerId: 'c', orderDate: '2026-11-16', status: 'Mua hàng', products: [{ sku: 'B', quantity: 1 }] }];
  assert.equal(skuReminderOutcomes(orders, [task], '2026-11-01', '2026-11-30', '2026-11-14').size, 0);
  const result = skuReminderOutcomes(orders, [task], '2026-11-01', '2026-11-30', '2026-11-16');
  assert.equal(result.get('A').repurchases, 1);
  assert.equal(result.get('B').repurchases, 0);
  const cycle = { ...task, skuCareItems: [{ sku: 'A', endsOn: '2026-11-30', orderId: 'initial' }, { sku: 'B', endsOn: '2026-12-02', orderId: 'initial' }] };
  const source = { id: 'initial', customerId: 'c', orderDate: '2026-11-01', status: 'Mua hàng', products: [{sku:'A',quantity:1},{sku:'B',quantity:1}] };
  const measured = skuReminderOutcomes([source, ...orders], [cycle, cycle], '2026-11-01', '2026-12-31', '2026-12-17');
  assert.equal(measured.get('A').cycles, 1);
  assert.equal(measured.get('A').onCycle, 1);
  assert.equal(measured.get('B').cycles, 1);
  assert.equal(measured.get('B').onCycle, 0);
});

test('daily care groups open reminders under an already completed visit and respects deleted parents', async () => {
  const rows = [
    { _id: 1, id: 'done', customerId: 'c', status: 'done', dueAt: '2026-12-07', purpose: 'Survey' },
    { _id: 2, id: 'open', customerId: 'c', status: 'due', dueAt: '2026-12-07', purpose: 'Follow up' },
    { _id: 3, id: 'hidden', customerId: 'd', status: 'paused', groupedInto: 'deleted', dueAt: '2026-12-07', purpose: 'Follow up' },
  ];
  const writes = [];
  const { groupDailyOrderCare } = load('care-daily-group', { './data-store': { collections: { careTasks: 'tasks' } },
    './report-filters': { reportDay: value => value.slice(0, 10) } });
  await groupDailyOrderCare({ collection: () => ({ find: () => ({ toArray: async () => rows }), distinct: async () => ['deleted'],
    bulkWrite: async items => writes.push(...items) }) }, new Set());
  assert.equal(writes.length, 1);
  assert.equal(writes[0].updateOne.filter._id, 2);
  assert.equal(writes[0].updateOne.update.$set.groupedInto, 'done');
});

test('daily grouping keeps one purpose and preserves distinct anonymous orders', async () => {
  const make = (id, customerId, orderId, source) => ({ _id: id, id, customerId, orderId, source, status: 'due', dueAt: '2027-01-01', purpose: id });
  const main = { ...make('order', 'known', 'A', 'order-rule'), status: 'overdue', groupedPurposes: ['survey'] };
  const rows = [make('survey', 'known', 'A', 'order-rule'), main,
    make('one', 'unknown', 'B', 'order-rule'), make('two', 'unknown', 'C', 'order-rule')];
  const writes = [];
  const { groupDailyOrderCare } = load('care-daily-group', { './data-store': { collections: { careTasks: 'tasks' } },
    './report-filters': { reportDay: value => value.slice(0, 10) } });
  await groupDailyOrderCare({ collection: () => ({ find: () => ({ toArray: async () => rows }),
    bulkWrite: async items => writes.push(...items) }) }, new Set(), new Set(['unknown']));
  assert.deepEqual(writes.map(row => row.updateOne.filter._id), ['order', 'survey']);
  assert.equal(writes[0].updateOne.update.$set.status, 'overdue');
  assert.equal(writes[0].updateOne.update.$unset.groupedPurposes, '');
  assert.equal(writes[1].updateOne.update.$set.groupedInto, 'order');
});

test('treatment sheet uses shipping rules, HH007 repeat milestones, and exact alert thresholds', () => {
  const { recentSkuRepurchase, treatmentStart, treatmentPlan, treatmentAlert, rescheduleTreatment } = load('sku-treatment-plan');
  for (const order of [{ channel: 'POS' }, { shippingCarrier: 'Ahamove' }, { shippingCarrier: 'Khác' }])
    assert.equal(treatmentStart({ ...order, orderDate: '2026-12-01' }), '2026-12-01');
  assert.equal(treatmentStart({ shippingCarrier: 'J&T', orderDate: '2026-12-01' }), '2026-12-04');
  const shippedStart = treatmentStart({ shippingCarrier: 'J&T', orderDate: '2026-12-14' });
  assert.equal(treatmentPlan('HH026', shippedStart, '2027-01-16', 1, false, false).map(x => x.day).join(','),
    '2026-12-31,2027-01-14');
  const start = '2026-12-14';
  assert.equal(treatmentPlan('HH026', start, '2027-01-13', 1, false, false).map(x => x.step).join(','), 'LT-14,B3');
  assert.equal(treatmentPlan('HH026', start, '2027-01-13', 1, false, false, {
    treatmentFollowUps: [10, 20], treatmentEndDay: 25,
  }).map(x => x.day).join(','), '2026-12-24,2027-01-03,2027-01-08');
  assert.equal(treatmentPlan('HH007', start, '2026-12-29', 1, true, false).map(x => x.day).join(','), '2026-12-28');
  assert.equal(treatmentPlan('HH007', start, '2027-01-13', 2, true, false).map(x => x.day).join(','), '2027-01-11');
  assert.equal(treatmentPlan('HH007', start, '2027-02-12', 4, true, false).map(x => x.day).join(','), '2027-02-08');
  assert.equal(treatmentPlan('HH007', start, '2027-03-12', 6, true, false).map(x => x.step).join(','), 'LT-30,LT-60,B3');
  assert.equal(treatmentPlan('HH010', start, '2027-03-12', 3, true, true).map(x => x.day).join(','), '2027-01-13,2027-02-12,2027-03-12');
  assert.equal(recentSkuRepurchase([{ orderId: 'prior', orderedOn: '2026-11-14' }], 'current', start), true);
  assert.equal(recentSkuRepurchase([{ orderId: 'prior', orderedOn: '2026-11-13' }], 'current', start), false);
  assert.equal(recentSkuRepurchase([{ orderId: 'current', orderedOn: start }], 'current', start), false);
  const original = treatmentPlan('HH010', start, '2027-03-08', 3, true, false);
  assert.equal(rescheduleTreatment(original, '2027-01-01', '2027-03-18').map(x => x.day).join(','), '2027-01-23,2027-02-22,2027-03-18');
  assert.equal(treatmentAlert('2026-01-01', '2026-01-30'), undefined);
  assert.equal(treatmentAlert('2026-01-01', '2026-01-31'), 30);
  assert.equal(treatmentAlert('2026-01-01', '2026-06-30'), 180);
});

test('occasion expiry starts exactly at 24 hours and its report labels legacy and manual occasions', () => {
  const { isOccasionExpired, isCareOccasion, careOccasionName } = load('care-occasion');
  const due = '2026-12-25T02:00:00.000Z';
  assert.equal(isOccasionExpired(due, Date.parse('2026-12-26T01:59:59.999Z')), false);
  assert.equal(isOccasionExpired(due, Date.parse('2026-12-26T02:00:00.000Z')), true);
  assert.equal(isCareOccasion({ source: 'manual', occasion: 'Sinh nhật' }), true);
  assert.equal(careOccasionName({ source: 'holiday', purpose: 'Chúc mừng ngày Quốc tế Phụ nữ' }), '8/3');
  assert.equal(careOccasionName({ source: 'manual', purpose: 'Gọi khách', occasion: 'Giáng sinh' }), 'Giáng sinh');
});

test('health digest retries the previous evening and sends once for its reporting day', async () => {
  const sent = [], deliveries = new Set();
  let fail = true;
  let window;
  const db = { collection(name) { return {
    async findOne(query) { return name === 'settings' ? { emailUserIds: ['va'] } : deliveries.has(query._id); },
    find(query) {
      if (name === 'tickets') window = query.createdAt;
      return { sort() { return this; }, async toArray() {
        return name === 'tickets' ? [{ id: 'test-case' }] : [{ id: 'va', email: 'va@example.test' }];
      } };
    },
    async updateOne(query) { deliveries.add(query._id); },
  }; } };
  const { sendHealthAlertDigest } = load('health-alert-digest', {
    'server-only': {}, './data-store': { collections: { settings: 'settings', tickets: 'tickets', users: 'users' } },
    './mongodb': { hasDatabase: () => true, getDatabase: async () => db },
    './report-filters': load('report-filters', { './month-range': load('month-range') }),
    './email': { sendEmail: async (...args) => { if (fail) throw Error('test failure'); sent.push(args); } },
  });
  await assert.rejects(sendHealthAlertDigest(new Date('2026-12-06T10:01:00Z')), /test failure/);
  assert.equal(deliveries.size, 0);
  fail = false;
  const nextMorning = new Date('2026-12-07T02:00:00Z');
  await sendHealthAlertDigest(nextMorning);
  await sendHealthAlertDigest(nextMorning);
  assert.equal(window.$gte, '2026-12-05T10:00:00.000Z');
  assert.equal(window.$lt, '2026-12-06T10:00:00.000Z');
  assert.equal(sent.length, 1);
  assert.equal(sent[0][3], 'crm-health-digest/2026-12-06/va');
});

test('SKU scheduler groups B3 and retires old reminders after a later purchase or return', async () => {
  const monthRange = load('month-range');
  const filters = load('report-filters', { './month-range': monthRange });
  const cycle = load('sku-usage-cycle', { './month-range': monthRange });
  const held = new Set();
  const existing = [];
  const writes = [];
  const assignments = [];
  const staff = [];
  const reports = [];
  const configs = ['A', 'B'].map(_id => ({ _id, daysPerBox: 30, category: 'Mỹ phẩm' }));
  const db = { collection(name) { return {
    find() { return { sort() { return this; }, async toArray() { return name === 'tasks' ? existing : name === 'sku_usage_cycles' ? configs : name === 'users' ? staff : name === 'customer_sku_stock_reports' ? reports : []; } }; },
    async countDocuments() { return assignments.length; },
    async updateOne(filter, update) { assignments.push({ id: filter.id, owner: update.$set.owner }); return { modifiedCount: 1 }; },
    async findOne() { return null; },
    async bulkWrite(rows) { writes.push(...rows.map(row => row.updateOne)); return { upsertedCount: rows.filter(row => row.updateOne.upsert).length }; },
  }; } };
  const treatment = load('sku-treatment-plan');
  const preview = load('customer-sku-preview', { 'server-only': {}, './mongodb': {}, './report-filters': filters, './sku-usage-cycle': cycle, './health-care-hold': {}, './sku-treatment-plan': treatment });
  const { reconcileSkuCare } = load('sku-care-scheduler', {
    'node:crypto': require('node:crypto'), './audit': { writeAudit: async () => {} }, './data-store': { collections: { careTasks: 'tasks', settings: 'settings', users: 'users', customers: 'customers' } }, './mongodb': { getDatabase: async () => db },
    './health-care-hold': { openHealthHolds: async () => held }, './customer-sku-preview': preview, './report-filters': filters, './sku-usage-cycle': cycle,
    './order-report-adjustment': load('order-report-adjustment'), './sku-treatment-plan': treatment,
  });
  const order = { id: 'first', customerId: 'c', orderDate: '2026-12-01', deliveredOn: '2026-12-03',
    products: ['A', 'B'].map(sku => ({ sku, name: sku, quantity: 1 })) };
  const customers = new Map([['c', { name: 'Customer', owner: 'Sales' }]]);
  const now = new Date('2026-12-07T00:00:00Z');
  await reconcileSkuCare([order], customers, now);
  const b3 = writes.map(row => row.update.$setOnInsert).filter(row => row?.skuCareStep === 'B3');
  assert.equal(b3.length, 1);
  assert.equal(b3[0].skuCareItems.length, 2);
  assert.equal(b3[0].owner, 'Sales');
  existing.push(b3[0]);
  writes.length = 0;
  await reconcileSkuCare([order, { ...order, id: 'second', orderDate: '2026-12-06', deliveredOn: '2026-12-06' }], customers, now);
  assert.equal(writes.find(row => row.filter.id === b3[0].id).update.$set.skuCareClosedByPurchase, true);
  writes.length = 0;
  await reconcileSkuCare([], customers, now);
  assert.equal(writes.find(row => row.filter.id === b3[0].id).update.$set.skuCareClosedByPurchase, false);
  writes.length = 0;
  configs[1].daysPerBox = 14;
  const newOrder = { ...order, id: 'current', channel: 'POS', orderDate: '2026-12-08', deliveredOn: '2026-12-08',
    products: [{ sku: 'A', name: 'A', quantity: 1 }, { sku: 'B', name: 'B', quantity: 1 }] };
  await reconcileSkuCare([{ ...order, products: order.products.slice(0, 1) }, newOrder], customers, new Date('2026-12-15T03:00:00Z'));
  const newTasks = writes.flatMap(row => row.update.$setOnInsert ? [row.update.$setOnInsert] : []);
  assert.equal(newTasks.length, 2);
  assert.equal(newTasks[0].orderId, newOrder.id);
  assert.equal(newTasks[0].productSku, 'B');
  assert.equal(newTasks[0].skuCareStep, 'LT-7');
  assert.equal(newTasks[1].skuCareStep, 'B3');
  assert.equal(treatment.treatmentScheduleLimit('2026-12-22'), '2027-06-20');
  writes.length = 0;
  await reconcileSkuCare([newOrder], customers, new Date('2026-12-16T03:00:00Z'));
  assert.equal(writes.find(row => row.update.$setOnInsert?.skuCareStep === 'LT-7').update.$setOnInsert.status, 'due');
  writes.length = 0;
  await reconcileSkuCare([newOrder], customers, new Date('2026-12-24T03:00:00Z'));
  assert.equal(writes.some(row => row.update.$setOnInsert?.skuCareStep === 'LT-7'), false);
  assert.equal(writes.find(row => row.filter.id === b3[0].id).update.$set.skuCareClosedByPurchase, true);
  writes.length = 0;
  staff.push({ name: 'An' }, { name: 'Linh' });
  const unassigned = '\u0043h\u01b0a ph\u00e2n c\u00f4ng';
  customers.set('x', { name: 'X', owner: unassigned });
  customers.set('y', { name: 'Y', owner: unassigned });
  await reconcileSkuCare([{ ...order, id: 'x-order', customerId: 'x' }, { ...order, id: 'y-order', customerId: 'y' }], customers, now);
  assert.deepEqual(assignments, []);
  assert.equal(writes.find(row => row.update.$setOnInsert?.customerId === 'y').update.$setOnInsert.owner, unassigned);
  customers.set('shopee', { name: 'Shopee', owner: unassigned });
  writes.length = 0;
  await reconcileSkuCare([{ ...order, id: 'shopee-order', customerId: 'shopee', channel: 'shopee' }], customers, now);
  assert.equal(assignments.length, 0);
  assert.equal(writes.find(row => row.update.$setOnInsert?.customerId === 'shopee').update.$setOnInsert.owner, unassigned);

  const bundle = { ...order, id: 'bundle-order', products: [{ sku: 'KIT', name: 'Test bundle', quantity: 1 }] };
  configs.push({ _id: 'KIT', components: [{ sku: 'A', quantity: 3 }] });
  existing.length = writes.length = 0;
  await reconcileSkuCare([bundle], customers, now);
  const original = writes.map(row => row.update.$setOnInsert).find(task => task?.skuCareStep === 'B3');
  assert.equal(original.skuCareItems[0].endsOn, '2027-03-03');
  existing.push(original);
  reports.push({ customerId: 'c', sku: 'A', reportedOn: '2026-12-07', remainingDays: 10 });
  writes.length = 0;
  await reconcileSkuCare([bundle], customers, now);
  const amended = writes.find(row => row.filter.id === original.id);
  assert.equal(amended.upsert, undefined);
  assert.equal(amended.update.$set.skuCareItems[0].endsOn, '2026-12-17');
  assert.equal(amended.update.$set.dueAt, '2026-12-10T02:00:00.000Z');
  reports.push({ customerId: 'c', sku: 'A', reportedOn: '2026-12-07', mode: 'revisit', revisitOn: '2026-12-20' });
  writes.length = 0;
  await reconcileSkuCare([bundle], customers, now);
  assert.equal(writes.find(row => row.filter.id === original.id).update.$set.status, 'paused');
  assert.equal(writes.find(row => row.update.$setOnInsert?.skuCareStep === 'LT-hen-2026-12-20').update.$setOnInsert.dueAt, '2026-12-20T02:00:00.000Z');
  reports.push({ customerId: 'c', sku: 'A', reportedOn: '2026-12-07', mode: 'unreachable' });
  writes.length = 0;
  await reconcileSkuCare([bundle], customers, now);
  assert.equal(writes.find(row => row.filter.id === original.id).update.$set.status, 'paused');
  const followUp = writes.find(row => row.update.$setOnInsert?.skuCareStep === 'LT-tin-nhan-2026-12-07');
  assert.equal(followUp.update.$setOnInsert.channel, 'Zalo');
  const replacementOrder = { ...order, id: 'replacement-order', products: [{ sku: 'B', name: 'B', quantity: 1 }] };
  reports.push({ customerId: 'c', sku: 'A', reportedOn: '2026-12-07', mode: 'switch', replacementSku: 'B', remainingDays: 45 });
  writes.length = 0;
  await reconcileSkuCare([bundle, replacementOrder], customers, now);
  assert.equal(writes.find(row => row.filter.id === original.id).update.$set.status, 'paused');
  const replacement = writes.find(row => row.update.$setOnInsert?.productSku === 'B');
  assert.equal(replacement.update.$setOnInsert.skuCareItems[0].endsOn, '2027-01-21');
  assert.equal(writes.filter(row => row.update.$setOnInsert?.productSku === 'B').length, 1);
  assert.ok(preview.treatmentException({ mode: 'issue', reportedOn: '2026-12-07' }, '2026-12-08'));
});

test('advanced reports calculate SKU intervals, mature LTV and select the latest eligible contact', () => {
  const filters = load('report-filters', { './month-range': load('month-range') });
  const { skuCycleRows, ltv12Rows, attributeOrders } = load('advanced-customer-reports', { './report-filters': filters });
  const order = (code, orderDate, quantity) => ({ code, customerId: 'K', orderDate, status: 'Mua hàng', total: 100,
    purchaseType: 'Mua mới', products: [{ sku: 'A', name: 'A', quantity, unitPrice: 50, discount: 0 }] });
  const first = order('1', '2025-01-01', 2), repeat = order('2', '2025-03-02', 1), anniversary = order('3', '2026-01-01', 1);
  assert.equal(skuCycleRows([first, repeat], new Map([['A', 30]]), () => true, '2025-05-01')[0][7], 30);
  assert.equal(ltv12Rows([first, repeat, anniversary], new Map(), () => true, '2026-01-01')[0][6], 200);
  assert.deepEqual(Array.from(ltv12Rows([first, repeat, anniversary], new Map(), () => true, '2025-06-01')[0]).slice(2, 6), [0, 1, 200, 0]);
  const contact = (id, occurredAt, contactStatus = 'Liên lạc được') => ({ id, occurredAt, customerId: 'K', contactStatus });
  const result = attributeOrders([repeat], [contact('same-day', '2025-03-02'), contact('eligible', '2025-03-01'),
    contact('failed', '2025-03-01T05:00:00Z', 'Không nghe máy'), contact('older', '2025-02-26')]);
  assert.equal(result[0].activity.id, 'eligible');
  const linked = { ...contact('manual', '2025-02-20'), result: 'Mua lại', orderId: 'ord-2' };
  assert.equal(attributeOrders([{ ...repeat, id: 'ord-2' }], [contact('eligible', '2025-03-01'), linked])[0].activity.id, 'manual');
});
test('SKU reminder grouping uses the first depletion date and the earliest reminder', () => {
  const { groupSkuReminderPreview } = load('sku-usage-cycle', { './month-range': load('month-range') });
  const groups = groupSkuReminderPreview([
    { sku: 'C', endsOn: '2026-12-15', remindOn: '2026-12-08' },
    { sku: 'B', endsOn: '2026-12-08', remindOn: '2026-12-01' },
    { sku: 'A', endsOn: '2026-12-01', remindOn: '2026-11-24' },
  ]);
  assert.equal(groups.length, 2);
  assert.equal(groups[0].skus.join(','), 'A,B');
  assert.equal(groups[0].day, '2026-11-24');
});
function programFixture(size = 1201) {
  const ids = Array.from({ length: size }, (_, i) => 'KH-' + i);
  const program = { id: 'p', status: 'active', nextDueAt: new Date().toISOString(), customerIds: ids, targetCount: size, cursor: 0, created: 0, skipped: 0, purpose: 'Test', channel: 'Zalo', recurrence: 'none', assignToCustomerOwner: true, occurrence: 1 };
  const tasks = new Map(); let fail = false;
  const db = { collection: name => name === 'care_programs' ? {
    findOneAndUpdate: async () => {
      if (program.status !== 'active' || program.leaseUntil > new Date() || Date.parse(program.nextDueAt) > Date.now() + 30 * 86400000) return null;
      return { ...program };
    },
    updateOne: async (_q, op) => { Object.assign(program, op.$set || {}); for (const key of Object.keys(op.$unset || {})) delete program[key]; },
  } : name === 'customers' ? { find: q => ({ project: () => ({ toArray: async () => q.id.$in.map((id, index) => ({ id, name: id, phone: '', owner: index % 2 ? 'Sale' : 'CSKH' })) }) }) }
    : { bulkWrite: async ops => { let upsertedCount = 0; for (const op of ops) { const task = op.updateOne.update.$setOnInsert; if (!tasks.has(task.id)) { tasks.set(task.id, task); upsertedCount++; } if (fail) { fail = false; throw new Error('partial network failure'); } } return { upsertedCount }; } } };
  const module = load('care-programs', { 'node:crypto': require('node:crypto'), './mongodb': { getDatabase: async () => db }, './data-store': { collections: { customers: 'customers', careTasks: 'tasks' } }, './care-recurrence': recurrence });
  return { program, tasks, run: () => module.processCareProgram('p'), failOnce: () => { fail = true; } };
}
test('bulk processes more than 1000 customers in bounded batches with correct owners and no duplicates', async () => {
  const f = programFixture(); let runs = 0;
  while (f.program.status === 'active' && runs++ < 10) { const result = await f.run(); assert.ok(result.processed <= 200); }
  assert.equal(f.tasks.size, 1201); assert.equal(f.program.status, 'completed'); assert.equal(f.program.cursor, 1201);
  assert.ok([...f.tasks.values()].some(x => x.owner === 'Sale')); assert.ok([...f.tasks.values()].some(x => x.owner === 'CSKH'));
  await f.run(); assert.equal(f.tasks.size, 1201);
});
test('partial batch retries idempotently; paused and future programs do not generate tasks', async () => {
  const f = programFixture(10); f.failOnce(); await assert.rejects(f.run()); assert.equal(f.program.cursor, 0);
  await f.run(); assert.equal(f.tasks.size, 10);
  const paused = programFixture(5); paused.program.status = 'paused'; await paused.run(); assert.equal(paused.tasks.size, 0);
  paused.program.status = 'active'; paused.program.nextDueAt = '2099-01-01T00:00:00Z'; await paused.run(); assert.equal(paused.tasks.size, 0);
});

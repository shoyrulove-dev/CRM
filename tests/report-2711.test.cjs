const test = require("node:test");
const assert = require("node:assert/strict");
const ts = require("typescript");
const fs = require("node:fs");
const vm = require("node:vm");

const modules = {};
for (const name of ["month-range", "report-filters", "order-report-adjustment", "haravan-order-values", "customer-report-metrics", "order-gift-split"]) {
  const exports = {};
  const source = fs.readFileSync(`src/lib/${name}.ts`, "utf8");
  vm.runInNewContext(ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, { exports, require: key => modules[key] });
  modules[`./${name}`] = exports;
}
test("gift suggestions require confirmation and a changed line invalidates a saved split", () => {
  const { confirmedGiftUnits, giftSplitSignature, suggestedGiftUnits } = modules["./order-gift-split"];
  const line = { sku: "HH007", quantity: 6, unitPrice: 100, discount: 100 };
  const order = { products: [line] };
  assert.equal(suggestedGiftUnits(line), 1);
  assert.equal(suggestedGiftUnits({ ...line, sku: "HH010" }), 1);
  assert.equal(suggestedGiftUnits({ ...line, sku: "HH010", quantity: 7 }), null);
  assert.equal(suggestedGiftUnits({ ...line, sku: "HH003" }), null);
  assert.equal(suggestedGiftUnits({ ...line, discount: 0 }), null);
  assert.equal(confirmedGiftUnits(order, 0), null);
  order.giftSplits = { 0: { signature: giftSplitSignature(line), giftUnits: 1 } };
  assert.equal(confirmedGiftUnits(order, 0), 1);
  order.products[0] = { ...line, quantity: 5 };
  assert.equal(confirmedGiftUnits(order, 0), null);
});
test("CTKM2026 reads notes and discount codes, rejects ambiguity and respects manual confirmation", () => {
  const { automaticGiftUnits, readHaravanGiftPromotion, giftSplitSignature } = modules["./order-gift-split"];
  const line = { sku: "HH007", quantity: 6, unitPrice: 1290000, discount: 0 };
  const promotion = readHaravanGiftPromotion(null, [{ code: "CTKM2026", amount: 1290000 }]);
  assert.equal(automaticGiftUnits({ products: [line], haravanGiftPromotion: promotion }, 0), 1);
  assert.equal(automaticGiftUnits({ products: [line, { ...line, quantity: 2 }], haravanGiftPromotion: promotion }, 0), null);
  const explicit = readHaravanGiftPromotion("ctkm2026 (6 + 1)");
  const eligible = { ...line, quantity: 7 };
  assert.equal(automaticGiftUnits({ products: [eligible, line], haravanGiftPromotion: explicit }, 0), 1);
  assert.equal(automaticGiftUnits({ products: [eligible, { ...eligible, sku: "HH010" }], haravanGiftPromotion: explicit }, 0), null);
  assert.equal(automaticGiftUnits({ products: [eligible], haravanGiftPromotion: explicit, giftSplits: { 0: { signature: giftSplitSignature(eligible), giftUnits: 0 } } }, 0), null);
  assert.equal(readHaravanGiftPromotion("CTKM2026 (5+1)", [{ code: "CTKM2026 (6+1)" }]), null);
});
test("six Haravan acceptance samples split gifts and reconcile exported line totals", () => {
  const { automaticGiftUnits, giftReportLineDiscount, readHaravanGiftPromotion } = modules["./order-gift-split"];
  const line = (sku, quantity, unitPrice) => ({ sku, quantity, unitPrice, discount: 0 });
  const samples = [
    { products: [line("HH024", 2, 990000), line("HH007", 3, 1290000)], discount: 990000, total: 4860000, gifts: [1, 0], net: [990000, 3870000] },
    { products: [line("HT003", 2, 0), line("HH027", 6, 2290000)], discount: 2290000, total: 11450000, gifts: [2, 1], net: [0, 11450000] },
    { products: [line("HH010", 7, 1990000)], discount: 1990000, total: 11940000, gifts: [1], net: [11940000] },
    { products: [line("HH007", 3, 1290000), line("HH024", 1, 990000)], discount: 990000, total: 3870000, gifts: [0, 1], net: [3870000, 0] },
    { products: [line("HH024", 6, 990000)], code: "CTKM2026: MUA 5 TẶNG 1", discount: 990000, total: 4950000, gifts: [1], net: [4950000] },
    { products: [line("HH023_ACT6", 1, 680000), line("HH010", 3, 1990000)], discount: 680000, total: 5970000, gifts: [1, 0], net: [0, 5970000] },
  ];
  for (const sample of samples) {
    const order = { ...sample, haravanGiftPromotion: readHaravanGiftPromotion(null, [{ code: sample.code || "CTKM2026", amount: sample.discount }]) };
    sample.products.forEach((product, index) => {
      const gifts = automaticGiftUnits(order, index);
      assert.equal(gifts, sample.gifts[index]);
      assert.equal(product.quantity * product.unitPrice - giftReportLineDiscount(order, index, gifts), sample.net[index]);
    });
  }
  const unrelated = { products: [line("OTHER", 1, 0), line("HH027", 6, 2290000)], haravanGiftPromotion: { discount: 2290000 } };
  assert.equal(automaticGiftUnits(unrelated, 1), null);
});
test("confirmed gifts follow the Haravan line ID after reordering and legacy duplicates are ambiguous", () => {
  const { confirmedGiftUnits, giftSplitKey, giftSplitSignature } = modules["./order-gift-split"];
  const first = { haravanLineId: "101", sku: "HH007", quantity: 6, unitPrice: 100, discount: 100 };
  const second = { ...first, haravanLineId: "102" };
  const split = { signature: giftSplitSignature(first), giftUnits: 1 };
  const reordered = { products: [second, first], giftSplits: { [giftSplitKey(first, 0)]: split } };
  assert.equal(confirmedGiftUnits(reordered, 0), null);
  assert.equal(confirmedGiftUnits(reordered, 1), 1);
  assert.equal(confirmedGiftUnits({ products: [first], giftSplits: { 0: split } }, 0), 1);
  assert.equal(confirmedGiftUnits({ products: [first, second], giftSplits: { 0: split } }, 0), null);
});
const { haravanDeliveredOn, haravanDeliveryState, haravanShippingFee } = modules["./haravan-order-values"];
test("delivery date uses the latest confirmed shipment in Vietnam time", () => {
  const delivered = { carrier_status_code: "delivered", delivered_date: "2026-12-04T18:00:00Z" };
  assert.equal(haravanDeliveredOn([delivered, { ...delivered, delivered_date: "2026-12-04T02:00:00Z" }]), "2026-12-05");
  assert.equal(haravanDeliveredOn([delivered, { carrier_status_code: "readytopick" }]), "");
});
const { effectiveReportOrders } = modules["./order-report-adjustment"];
const { classifyPurchases, summarizePurchases } = modules["./customer-report-metrics"];
const purchase = { id: "a", customerId: "c", code: "#A", orderDate: "2026-11-27", owner: "Trâm",
  total: 2010000, shippingFee: 20000, status: "Mua hàng", purchaseType: "Mua lại", channel: "web", products: [] };

test("verified Haravan samples distinguish returned, not shipped and ready for pickup", () => {
  const returned = haravanDeliveryState("fulfilled", [{ status: "success", carrier_status_code: "return" }]);
  const notShipped = haravanDeliveryState("notfulfilled", []);
  const ready = haravanDeliveryState("fulfilled", [{ status: "success", carrier_status_code: "readytopick" }]);
  assert.equal(returned, "returned");
  assert.equal(notShipped, "not_shipped");
  assert.equal(ready, "ready");
  assert.equal(haravanShippingFee([{ price: 20000 }]), 20000);
  const eligible = effectiveReportOrders([returned, notShipped, ready].map(deliveryState => ({ ...purchase, deliveryState })));
  assert.equal(eligible.length, 1);
  assert.equal(eligible[0].total, 1990000);
});

test("marketplace requires approval and return still supersedes a report adjustment", () => {
  const marketplace = { ...purchase, channel: "Google Shop" };
  assert.equal(effectiveReportOrders([marketplace]).length, 0);
  const approved = { ...marketplace, reportAdjustment: { manualChannelApproved: true } };
  assert.equal(effectiveReportOrders([approved]).length, 1);
  assert.equal(effectiveReportOrders([{ ...approved, deliveryState: "returned" }]).length, 0);
});

test("50/50 allocations split sales while counting one order and full repeat revenue for primary", () => {
  const order = { ...purchase, total: 5000000, shippingFee: 0,
    reportAdjustment: { shares: [{ employee: "Trâm", percent: 50 }, { employee: "Phước An", percent: 50 }] } };
  const rows = summarizePurchases(classifyPurchases(effectiveReportOrders([order])), "2026-11-01", "2026-11-30", "", "month");
  const primary = rows.find(row => row[1] === "Trâm");
  const support = rows.find(row => row[1] === "Phước An");
  const total = rows.find(row => row[1] === "Tổng toàn đội");
  assert.equal(primary[2], 1);
  assert.equal(primary[3], 2500000);
  assert.equal(primary[12], 5000000);
  assert.equal(support[2], 0);
  assert.equal(support[3], 2500000);
  assert.equal(support[12], 0);
  assert.equal(total[3], 5000000);
});

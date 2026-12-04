import "server-only";
import { collections } from "./data-store";
import { getDatabase, hasDatabase } from "./mongodb";
import { loadSalesChannels, salesChannelLabel } from "./sales-channel-map";
import { reportDay } from "./report-filters";
import type { Customer, SalesOrder } from "./types";

export async function customerAcquisitionLabels(customers: Pick<Customer, "id" | "acquisitionSource">[]) {
  const labels = new Map<string, string>();
  const missing: string[] = [];
  for (const customer of customers) {
    if (customer.acquisitionSource) labels.set(customer.id, customer.acquisitionSource);
    else missing.push(customer.id);
  }
  if (!missing.length || !hasDatabase()) return labels;
  const db = await getDatabase();
  const channels = await loadSalesChannels();
  const orders = db.collection<SalesOrder>(collections.orders).find({
    customerId: { $in: missing }, haravanId: { $type: "string", $ne: "" },
    status: "Mua hàng", deliveryState: { $ne: "returned" },
  }, { projection: { customerId: 1, orderDate: 1, channel: 1, code: 1 } })
    .sort({ orderDate: 1, code: 1 }).collation({ locale: "en", numericOrdering: true });
  for await (const order of orders) {
    if (!labels.has(order.customerId) && reportDay(order.orderDate))
      labels.set(order.customerId, salesChannelLabel(channels, order.channel));
  }
  return labels;
}

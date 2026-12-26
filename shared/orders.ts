import { generateDeliveryWorksheet } from "./delivery-export.js";
export const districts = [
  "Юнусабад",
  "Мирзо Улугбек",
  "Яшнабад",
  "Яккасарай",
  "Мирабад",
  "Учтепа",
  "Алмазар",
  "Чиланзар",
  "Сергили",
  "Шайхотахур",
  "Бектимир",
  "Янгихаёт",
] as const;
export const manualSources = [
  "Офлайн",
  "Telegram",
  "Instagram",
  "Uzum Market",
] as const;
export interface OrderInput {
  conversationId: string | null;
  client: string;
  source: string;
  storeId?: "STOREBOOKS" | "MANGASTORE";
  date: string;
  phone: string;
  additionalPhone?: string;
  deliveryType: "delivery" | "pickup" | "mail";
  district: string;
  address: string;
  coordinates: string;
  amount: number;
  isPaid: boolean;
  items: string;
}
export type DeliveryStatus = "delivered" | "in_transit" | null;
export type CourierPaymentMethod = "cash" | "card" | null;
export interface Order extends OrderInput {
  id: string;
  refused: boolean;
  courierRefused?: boolean;
  deliveryStatus?: DeliveryStatus;
  courierPaymentMethod?: CourierPaymentMethod;
  createdAt: string;
  updatedAt: string;
}
export interface CustomerRefusal {
  id: string;
  phone: string;
  conversationId: string | null;
  note: string;
  orderDate: string;
  createdAt: string;
}
export interface CourierSyncStatus {
  lastSyncAt: string | null;
  updatedPaid: number;
  updatedRefused: number;
  updatedTotal: number;
  checkedSheets: number;
  matchedRows: number;
  error: string | null;
}
export interface CourierSyncConfig {
  url: string;
  spreadsheetId: string | null;
  status: CourierSyncStatus;
}
export interface OrderPeriod {
  year: number;
  month: number;
  count: number;
}
export function monthDateRange(year: number, month: number): {
  startDate: string;
  endDate: string;
} {
  const y = String(year).padStart(4, "0");
  const m = String(month).padStart(2, "0");
  const lastDay = new Date(year, month, 0).getDate();
  return {
    startDate: `${y}-${m}-01`,
    endDate: `${y}-${m}-${String(lastDay).padStart(2, "0")}`,
  };
}
export function localDate(now = new Date()) {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}
export { courierHeaders } from "./delivery-export.js";
export function courierRows(orders: Order[], date: string) {
  return generateDeliveryWorksheet(orders, {
    startDate: date,
    endDate: date,
    source: "ALL",
  }).rows;
}

export function pluralOrders(count: number) {
  const hundred = Math.abs(count) % 100;
  const ten = hundred % 10;
  if (hundred >= 11 && hundred <= 14) return `${count} заказов`;
  if (ten === 1) return `${count} заказ`;
  if (ten >= 2 && ten <= 4) return `${count} заказа`;
  return `${count} заказов`;
}

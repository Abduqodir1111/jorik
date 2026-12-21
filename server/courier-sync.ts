import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  localDate,
  type CourierSyncConfig,
  type CourierSyncStatus,
  type Order,
} from "../shared/orders.js";
import type { DB } from "./db.js";
import type { Store } from "./store.js";
import { HttpError } from "./http-error.js";

const OUR_STORES = new Set([
  "storebooks",
  "mangastore",
  "сторбукс",
  "мангастор",
]);
const SHEET_ID_RE = /^[a-zA-Z0-9_-]{20,80}$/;

export function extractSpreadsheetId(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  if (SHEET_ID_RE.test(trimmed)) return trimmed;
  try {
    const url = new URL(trimmed);
    if (
      url.protocol !== "https:" ||
      url.hostname !== "docs.google.com" ||
      url.username ||
      url.password ||
      url.port
    )
      return null;
    const match = url.pathname.match(
      /^\/spreadsheets\/d\/([a-zA-Z0-9_-]{20,80})(?:\/|$)/,
    );
    return match ? match[1] : null;
  } catch {
    return null;
  }
}

/** RFC-4180 CSV parser that properly preserves multiline quoted cells. */
export function parseCsv(text: string): string[][] {
  const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (inQuotes) {
      if (ch === '"') {
        if (source[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\r") {
      if (source[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else if (ch === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

export function isOurStoreCell(cell: string): boolean {
  return OUR_STORES.has((cell ?? "").trim().toLowerCase());
}

/** Check cell I1 (row 1, col 9 -> rows[0][8]) matches expectedIsoDate (YYYY-MM-DD) in DD.MM.YYYY format. */
export function sheetDateMatchesI1(
  rows: string[][],
  expectedIsoDate: string,
): boolean {
  const raw = (rows[0]?.[8] ?? "").trim();
  const match = raw.match(/(\d{1,2})\.(\d{1,2})\.(\d{4})/);
  if (!match) return false;
  const iso = `${match[3]}-${match[2].padStart(2, "0")}-${match[1].padStart(2, "0")}`;
  return iso === expectedIsoDate;
}

/** Extract unique 9-digit local phone suffixes from a cell that may contain 1 or more numbers. */
export function extractLast9Phones(cell: string): string[] {
  const result = new Set<string>();
  const parts = cell.split(/[,;\n/|]+/);
  for (const part of parts) {
    const digits = part.replace(/\D/g, "");
    if (digits.length >= 9) {
      result.add(digits.slice(-9));
    }
  }
  return [...result];
}

export type CourierRowDecision = "paid" | "refused" | "ignore";

export function classifyCourierStatus(cell: string): CourierRowDecision {
  const normalized = (cell ?? "")
    .replace(/[\uFE0E\uFE0F]/g, "")
    .trim()
    .toLocaleLowerCase("ru");
  if (!normalized) return "ignore";
  if (normalized.includes("❌") || normalized.includes("отказано"))
    return "refused";
  if (
    normalized.includes("✅") ||
    normalized.includes("наличные") ||
    normalized.includes("карта") ||
    normalized.includes("оплачено")
  )
    return "paid";
  return "ignore";
}

export function lastFourDays(now = new Date()): Array<{
  isoDate: string;
  sheetName: string;
}> {
  const list: Array<{ isoDate: string; sheetName: string }> = [];
  for (let offset = 0; offset < 4; offset++) {
    const d = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate() - offset,
      12,
      0,
      0,
    );
    list.push({
      isoDate: localDate(d),
      sheetName: String(d.getDate()),
    });
  }
  return list;
}

const EMPTY_STATUS: CourierSyncStatus = {
  lastSyncAt: null,
  updatedPaid: 0,
  updatedRefused: 0,
  updatedTotal: 0,
  checkedSheets: 0,
  error: null,
};

export class CourierSyncService {
  private active?: Promise<CourierSyncStatus>;

  constructor(
    private db: DB,
    private store: Store,
    private fetcher: typeof fetch = fetch,
    private now: () => Date = () => new Date(),
  ) {}

  private getSetting(key: string): string {
    const row = this.db
      .prepare("SELECT value FROM settings WHERE key=?")
      .get(key) as { value: string } | undefined;
    return row?.value ?? "";
  }

  private setSetting(key: string, value: string) {
    this.db
      .prepare(
        "INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
      )
      .run(key, value);
  }

  getConfig(): CourierSyncConfig {
    const url = this.getSetting("courierSheetUrl");
    const spreadsheetId = this.getSetting("courierSheetId") || null;
    let status = EMPTY_STATUS;
    try {
      const raw = this.getSetting("courierSyncStatus");
      if (raw) status = { ...EMPTY_STATUS, ...JSON.parse(raw) };
    } catch {}
    return { url, spreadsheetId, status };
  }

  saveUrl(rawUrl: string): CourierSyncConfig {
    const trimmed = rawUrl.trim();
    if (!trimmed) {
      this.setSetting("courierSheetUrl", "");
      this.setSetting("courierSheetId", "");
      return this.getConfig();
    }
    const id = extractSpreadsheetId(trimmed);
    if (!id) {
      throw new HttpError(
        "Укажите корректную ссылку на Google Таблицу (https://docs.google.com/spreadsheets/d/…)",
      );
    }
    this.setSetting("courierSheetUrl", trimmed);
    this.setSetting("courierSheetId", id);
    return this.getConfig();
  }

  private saveStatus(status: CourierSyncStatus) {
    this.setSetting("courierSyncStatus", JSON.stringify(status));
  }

  syncNow(): Promise<CourierSyncStatus> {
    if (this.active) return this.active;
    this.active = this.performSync().finally(() => {
      this.active = undefined;
    });
    return this.active;
  }

  private async performSync(): Promise<CourierSyncStatus> {
    const { spreadsheetId } = this.getConfig();
    if (!spreadsheetId) {
      throw new HttpError("Сначала сохраните ссылку на Google Таблицу курьера.");
    }
    const days = lastFourDays(this.now());
    let updatedPaid = 0;
    let updatedRefused = 0;
    let updatedCleared = 0;
    let checkedSheets = 0;
    let lastError: string | null = null;

    type OrderRow = {
      id: string;
      date: string;
      phone: string;
      data: string;
      refused: number;
      updated_at: string;
    };

    for (const { isoDate, sheetName } of days) {
      const csvUrl = `https://docs.google.com/spreadsheets/d/${encodeURIComponent(spreadsheetId)}/gviz/tq?tqx=out:csv&headers=0&sheet=${encodeURIComponent(sheetName)}`;
      let csvText: string;
      try {
        const res = await this.fetcher(csvUrl, {
          redirect: "follow",
          signal: AbortSignal.timeout(10000),
          headers: {
            "User-Agent": "Jorik-CourierSync/1.0",
            Accept: "text/csv, text/plain, */*",
          },
        });
        if (!res.ok) {
          // Missing sheet tab or temporary 404/400 -> skip silently
          if ([400, 404].includes(res.status)) continue;
          lastError = `Google Sheets вернул статус ${res.status}`;
          continue;
        }
        const contentType = (res.headers.get("content-type") || "").toLowerCase();
        csvText = await res.text();
        if (
          contentType.includes("text/html") ||
          /^\s*<!doctype\s+html|^\s*<html/i.test(csvText)
        ) {
          lastError =
            "Таблица недоступна публично. Проверьте доступ «Все, у кого есть ссылка».";
          continue;
        }
      } catch (e) {
        lastError =
          e instanceof Error ? e.message : "Не удалось загрузить таблицу";
        console.warn("Courier sheet fetch failed", sheetName, lastError);
        continue;
      }

      const rows = parseCsv(csvText);
      if (rows.length <= 3) continue;
      if (!sheetDateMatchesI1(rows, isoDate)) continue;

      checkedSheets++;
      const dataRows = rows.slice(3);

      const dbOrders = this.db
        .prepare("SELECT id,date,phone,data,refused,updated_at FROM orders WHERE date=?")
        .all(isoDate) as OrderRow[];
      if (!dbOrders.length) continue;

      // Index orders by last 9 digits of primary & additional phone
      const ordersByPhone = new Map<string, OrderRow[]>();
      const addIndex = (phone: string | undefined, row: OrderRow) => {
        if (!phone) return;
        const digits = phone.replace(/\D/g, "");
        if (digits.length < 9) return;
        const key = digits.slice(-9);
        const bucket = ordersByPhone.get(key) ?? [];
        if (!bucket.includes(row)) bucket.push(row);
        ordersByPhone.set(key, bucket);
      };
      for (const orderRow of dbOrders) {
        addIndex(orderRow.phone, orderRow);
        try {
          const parsed = JSON.parse(orderRow.data) as Partial<Order>;
          addIndex(parsed.additionalPhone, orderRow);
        } catch {}
      }

      const matchedOrderIds = new Set<string>();
      this.db.transaction(() => {
        for (const row of dataRows) {
          const storeCell = row[0] ?? "";
          if (!isOurStoreCell(storeCell)) continue;
          const phoneCell = row[2] ?? "";
          const statusCell = row[7] ?? "";
          const decision = classifyCourierStatus(statusCell);

          const phones = extractLast9Phones(phoneCell);
          if (!phones.length) continue;

          const candidates = new Set<OrderRow>();
          for (const p of phones) {
            for (const o of ordersByPhone.get(p) ?? []) {
              candidates.add(o);
            }
          }

          for (const orderRow of candidates) {
            if (matchedOrderIds.has(orderRow.id)) continue;
            matchedOrderIds.add(orderRow.id);
            const data = JSON.parse(orderRow.data) as Order;
            const nextUpdatedAt = new Date(
              Math.max(Date.now(), Date.parse(orderRow.updated_at) + 1),
            ).toISOString();

            if (decision === "paid") {
              if (!data.isPaid || data.courierRefused) {
                data.isPaid = true;
                if (data.courierRefused) delete data.courierRefused;
                this.db
                  .prepare("UPDATE orders SET data=?,updated_at=? WHERE id=?")
                  .run(JSON.stringify(data), nextUpdatedAt, orderRow.id);
                orderRow.data = JSON.stringify(data);
                orderRow.updated_at = nextUpdatedAt;
                updatedPaid++;
              }
            } else if (decision === "refused") {
              if (!data.courierRefused && !orderRow.refused) {
                data.courierRefused = true;
                this.db
                  .prepare("UPDATE orders SET data=?,updated_at=? WHERE id=?")
                  .run(JSON.stringify(data), nextUpdatedAt, orderRow.id);
                orderRow.data = JSON.stringify(data);
                orderRow.updated_at = nextUpdatedAt;
                updatedRefused++;
              }
            } else if (data.courierRefused) {
              delete data.courierRefused;
              this.db
                .prepare("UPDATE orders SET data=?,updated_at=? WHERE id=?")
                .run(JSON.stringify(data), nextUpdatedAt, orderRow.id);
              orderRow.data = JSON.stringify(data);
              orderRow.updated_at = nextUpdatedAt;
              updatedCleared++;
            }
          }
        }
      })();
    }

    const updatedTotal = updatedPaid + updatedRefused + updatedCleared;
    const status: CourierSyncStatus = {
      lastSyncAt: this.now().toISOString(),
      updatedPaid,
      updatedRefused,
      updatedTotal,
      checkedSheets,
      error: checkedSheets === 0 && lastError ? lastError : null,
    };
    this.saveStatus(status);
    if (updatedTotal > 0) this.store.ordersChanged();
    return status;
  }

  register(app: FastifyInstance) {
    app.get("/api/courier-sync/config", async () => this.getConfig());
    app.put("/api/courier-sync/config", async (req) => {
      const { url } = z
        .object({ url: z.string().max(1000) })
        .parse(req.body);
      return this.saveUrl(url);
    });
    app.post("/api/courier-sync/run", async () => {
      const status = await this.syncNow();
      return { ok: true, status };
    });
  }
}

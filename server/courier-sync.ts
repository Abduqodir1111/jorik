import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  localDate,
  type CourierPaymentMethod,
  type CourierSyncConfig,
  type CourierSyncStatus,
  type DeliveryStatus,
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

export interface ParsedCourierStatus {
  deliveryStatus: DeliveryStatus;
  courierPaymentMethod: CourierPaymentMethod;
  courierRefused: boolean;
  markPaid: boolean;
}

export function parseCourierStatus(cell: string): ParsedCourierStatus {
  const normalized = (cell ?? "")
    .replace(/[\uFE0E\uFE0F]/g, "")
    .trim()
    .toLocaleLowerCase("ru");
  if (!normalized) {
    return {
      deliveryStatus: null,
      courierPaymentMethod: null,
      courierRefused: false,
      markPaid: false,
    };
  }
  if (normalized.includes("❌") || normalized.includes("отказано")) {
    return {
      deliveryStatus: null,
      courierPaymentMethod: null,
      courierRefused: true,
      markPaid: false,
    };
  }
  if (normalized.includes("наличные")) {
    return {
      deliveryStatus: "delivered",
      courierPaymentMethod: "cash",
      courierRefused: false,
      markPaid: true,
    };
  }
  if (normalized.includes("карта")) {
    return {
      deliveryStatus: "delivered",
      courierPaymentMethod: "card",
      courierRefused: false,
      markPaid: true,
    };
  }
  if (normalized.includes("оплачено") || normalized.includes("✅")) {
    return {
      deliveryStatus: "delivered",
      courierPaymentMethod: null,
      courierRefused: false,
      markPaid: true,
    };
  }
  if (normalized.includes("в пути") || normalized.includes("🚚")) {
    return {
      deliveryStatus: "in_transit",
      courierPaymentMethod: null,
      courierRefused: false,
      markPaid: false,
    };
  }
  return {
    deliveryStatus: null,
    courierPaymentMethod: null,
    courierRefused: false,
    markPaid: false,
  };
}

export function classifyCourierStatus(cell: string): CourierRowDecision {
  const parsed = parseCourierStatus(cell);
  if (parsed.courierRefused) return "refused";
  if (parsed.markPaid) return "paid";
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

export function shiftIsoDate(isoDate: string, deltaDays: number): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  const dt = new Date(y, m - 1, d + deltaDays, 12, 0, 0);
  return localDate(dt);
}

export function extractSheetGidsFromHtml(html: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const match of html.matchAll(/name:\s*"([^"]+)"[^}]*gid:\s*"(\d+)"/g)) {
    const name = match[1].trim();
    const gid = match[2];
    if (name && gid && !map.has(name)) {
      map.set(name, gid);
    }
  }
  return map;
}

const EMPTY_STATUS: CourierSyncStatus = {
  lastSyncAt: null,
  updatedPaid: 0,
  updatedRefused: 0,
  updatedTotal: 0,
  checkedSheets: 0,
  matchedRows: 0,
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
    let matchedRows = 0;
    let lastError: string | null = null;

    type OrderRow = {
      id: string;
      date: string;
      phone: string;
      data: string;
      refused: number;
      updated_at: string;
    };

    const isAllowedGoogleHost = (rawUrl: string) => {
      try {
        const parsed = new URL(rawUrl);
        if (parsed.protocol !== "https:") return false;
        const host = parsed.hostname.toLowerCase();
        return (
          host === "docs.google.com" ||
          host === "googleusercontent.com" ||
          host.endsWith(".googleusercontent.com")
        );
      } catch {
        return false;
      }
    };
    const fetchBoundedGoogle = async (
      initialUrl: string,
      headers: Record<string, string>,
      maxBytes: number,
    ): Promise<{ ok: boolean; status: number; contentType: string; text: string }> => {
      let currentUrl = initialUrl;
      for (let hop = 0; hop < 6; hop++) {
        if (!isAllowedGoogleHost(currentUrl)) {
          throw new Error("Недопустимый редирект при загрузке Google Таблицы");
        }
        const res = await this.fetcher(currentUrl, {
          redirect: "manual",
          signal: AbortSignal.timeout(10000),
          headers,
        });
        if (res.status >= 300 && res.status < 400) {
          const location = res.headers.get("location");
          await res.body?.cancel().catch(() => {});
          if (!location) {
            return { ok: false, status: res.status, contentType: "", text: "" };
          }
          currentUrl = new URL(location, currentUrl).toString();
          continue;
        }
        const contentType = (res.headers.get("content-type") || "").toLowerCase();
        if (!res.ok) {
          await res.body?.cancel().catch(() => {});
          return { ok: false, status: res.status, contentType, text: "" };
        }
        const reader = res.body?.getReader();
        if (!reader) {
          const text = await res.text();
          if (Buffer.byteLength(text, "utf8") > maxBytes) {
            throw new Error("Ответ Google Таблицы превышает допустимый размер");
          }
          return { ok: true, status: res.status, contentType, text };
        }
        const chunks: Uint8Array[] = [];
        let total = 0;
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (!value) continue;
            total += value.byteLength;
            if (total > maxBytes) {
              await reader.cancel().catch(() => {});
              throw new Error("Ответ Google Таблицы превышает допустимый размер");
            }
            chunks.push(value);
          }
        } finally {
          reader.releaseLock();
        }
        const merged = new Uint8Array(total);
        let offset = 0;
        for (const chunk of chunks) {
          merged.set(chunk, offset);
          offset += chunk.byteLength;
        }
        return {
          ok: true,
          status: res.status,
          contentType,
          text: new TextDecoder("utf-8").decode(merged),
        };
      }
      throw new Error("Слишком много редиректов при загрузке Google Таблицы");
    };

    // Resolve sheetName -> gid from /htmlview so we can use /export?format=csv&gid=...
    // Unlike /gviz/tq, /export?format=csv never blanks out string cells (e.g. "941235426, 946969453")
    // in columns that mostly contain numeric phone values.
    let sheetGids = new Map<string, string>();
    try {
      const htmlUrl = `https://docs.google.com/spreadsheets/d/${encodeURIComponent(spreadsheetId)}/htmlview`;
      const htmlRes = await fetchBoundedGoogle(
        htmlUrl,
        { "User-Agent": "Jorik-CourierSync/1.0" },
        4 * 1024 * 1024,
      );
      if (htmlRes.ok) {
        sheetGids = extractSheetGidsFromHtml(htmlRes.text);
      }
    } catch {
      // Fallback to gviz/tq per sheet below
    }

    type ParsedSheetEntry = {
      isoDate: string;
      phones: string[];
      parsedStatus: ParsedCourierStatus;
    };
    const entries: ParsedSheetEntry[] = [];
    const datesToQuery = new Set<string>();

    for (const { isoDate, sheetName } of days) {
      const gid = sheetGids.get(sheetName);
      const csvUrl = gid
        ? `https://docs.google.com/spreadsheets/d/${encodeURIComponent(spreadsheetId)}/export?format=csv&gid=${encodeURIComponent(gid)}`
        : `https://docs.google.com/spreadsheets/d/${encodeURIComponent(spreadsheetId)}/gviz/tq?tqx=out:csv&headers=0&sheet=${encodeURIComponent(sheetName)}`;
      let csvText: string;
      try {
        const res = await fetchBoundedGoogle(
          csvUrl,
          {
            "User-Agent": "Jorik-CourierSync/1.0",
            Accept: "text/csv, text/plain, */*",
          },
          4 * 1024 * 1024,
        );
        if (!res.ok) {
          // Missing sheet tab or temporary 404/400 -> skip silently
          if ([400, 404].includes(res.status)) continue;
          lastError = `Google Sheets вернул статус ${res.status}`;
          continue;
        }
        const contentType = res.contentType;
        csvText = res.text;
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
      datesToQuery.add(isoDate);
      datesToQuery.add(shiftIsoDate(isoDate, -1));
      datesToQuery.add(shiftIsoDate(isoDate, 1));

      for (const row of rows.slice(3)) {
        const storeCell = row[0] ?? "";
        if (!isOurStoreCell(storeCell)) continue;
        matchedRows++;
        const phones = extractLast9Phones(row[2] ?? "");
        if (!phones.length) continue;
        entries.push({
          isoDate,
          phones,
          parsedStatus: parseCourierStatus(row[7] ?? ""),
        });
      }
    }

    if (entries.length && datesToQuery.size) {
      const dateList = [...datesToQuery];
      const placeholders = dateList.map(() => "?").join(",");
      const dbOrders = this.db
        .prepare(
          `SELECT id,date,phone,data,refused,updated_at FROM orders WHERE date IN (${placeholders})`,
        )
        .all(...dateList) as OrderRow[];

      // Index orders by date -> last-9-digits phone -> OrderRow[]
      const ordersByDatePhone = new Map<string, Map<string, OrderRow[]>>();
      const addIndex = (
        orderDate: string,
        phone: string | undefined,
        row: OrderRow,
      ) => {
        if (!phone) return;
        const digits = phone.replace(/\D/g, "");
        if (digits.length < 9) return;
        const key = digits.slice(-9);
        let byPhone = ordersByDatePhone.get(orderDate);
        if (!byPhone) {
          byPhone = new Map();
          ordersByDatePhone.set(orderDate, byPhone);
        }
        const bucket = byPhone.get(key) ?? [];
        if (!bucket.includes(row)) bucket.push(row);
        byPhone.set(key, bucket);
      };
      for (const orderRow of dbOrders) {
        addIndex(orderRow.date, orderRow.phone, orderRow);
        try {
          const parsed = JSON.parse(orderRow.data) as Partial<Order>;
          addIndex(orderRow.date, parsed.additionalPhone, orderRow);
        } catch {}
      }

      const matchedOrderIds = new Set<string>();
      const matchedEntryIndices = new Set<number>();

      const applyDecision = (
        orderRow: OrderRow,
        parsedStatus: ParsedCourierStatus,
      ) => {
        const data = JSON.parse(orderRow.data) as Order;
        const prevPaid = !!data.isPaid;
        const prevRefused = !!data.courierRefused;
        const prevDelivery = data.deliveryStatus ?? null;
        const prevMethod = data.courierPaymentMethod ?? null;

        const nextPaid = parsedStatus.markPaid ? true : prevPaid;
        const nextRefused = parsedStatus.courierRefused
          ? !orderRow.refused
          : false;
        const nextDelivery = parsedStatus.deliveryStatus;
        const nextMethod = parsedStatus.courierPaymentMethod;

        const changed =
          nextPaid !== prevPaid ||
          nextRefused !== prevRefused ||
          nextDelivery !== prevDelivery ||
          nextMethod !== prevMethod;
        if (!changed) return;

        data.isPaid = nextPaid;
        if (nextRefused) data.courierRefused = true;
        else delete data.courierRefused;

        if (nextDelivery) data.deliveryStatus = nextDelivery;
        else delete data.deliveryStatus;

        if (nextMethod) data.courierPaymentMethod = nextMethod;
        else delete data.courierPaymentMethod;

        const nextUpdatedAt = new Date(
          Math.max(Date.now(), Date.parse(orderRow.updated_at) + 1),
        ).toISOString();
        this.db
          .prepare("UPDATE orders SET data=?,updated_at=? WHERE id=?")
          .run(JSON.stringify(data), nextUpdatedAt, orderRow.id);
        orderRow.data = JSON.stringify(data);
        orderRow.updated_at = nextUpdatedAt;

        if (parsedStatus.markPaid && (!prevPaid || prevRefused)) {
          updatedPaid++;
        } else if (nextRefused && !prevRefused) {
          updatedRefused++;
        } else {
          updatedCleared++;
        }
      };

      const findCandidates = (dates: string[], phones: string[]) => {
        const candidates = new Set<OrderRow>();
        for (const d of dates) {
          const byPhone = ordersByDatePhone.get(d);
          if (!byPhone) continue;
          for (const p of phones) {
            for (const o of byPhone.get(p) ?? []) {
              if (!matchedOrderIds.has(o.id)) candidates.add(o);
            }
          }
        }
        return candidates;
      };

      this.db.transaction(() => {
        // Pass 1: exact date match priority
        for (let i = 0; i < entries.length; i++) {
          const entry = entries[i];
          const candidates = findCandidates([entry.isoDate], entry.phones);
          if (!candidates.size) continue;
          matchedEntryIndices.add(i);
          for (const orderRow of candidates) {
            matchedOrderIds.add(orderRow.id);
            applyDecision(orderRow, entry.parsedStatus);
          }
        }

        // Pass 2: ±1 day tolerance for rows without an exact-date match
        for (let i = 0; i < entries.length; i++) {
          if (matchedEntryIndices.has(i)) continue;
          const entry = entries[i];
          const adjacentDates = [
            shiftIsoDate(entry.isoDate, -1),
            shiftIsoDate(entry.isoDate, 1),
          ];
          const candidates = findCandidates(adjacentDates, entry.phones);
          if (!candidates.size) continue;
          for (const orderRow of candidates) {
            matchedOrderIds.add(orderRow.id);
            applyDecision(orderRow, entry.parsedStatus);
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
      matchedRows,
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

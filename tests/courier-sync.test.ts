import test from "node:test";
import assert from "node:assert/strict";
import {
  CourierSyncService,
  classifyCourierStatus,
  extractLast9Phones,
  extractSpreadsheetId,
  isOurStoreCell,
  lastFourDays,
  parseCourierStatus,
  parseCsv,
  sheetDateMatchesI1,
} from "../server/courier-sync.js";
import type { DB } from "../server/db.js";
import type { Store } from "../server/store.js";

const headerPrefix = (i1Date: string) =>
  `Итого,,,,,,,,${i1Date}\r\n` +
  `,,,,,,,,\r\n` +
  `Клиент,Книга,Телефон,Адрес,Сумма,Коммент,Курьер,Статус,Дата\r\n`;

test("extractSpreadsheetId accepts Google Sheets URLs and bare IDs and rejects other hosts", () => {
  assert.equal(
    extractSpreadsheetId(
      "https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz012345/edit?gid=0#gid=0",
    ),
    "1AbCdEfGhIjKlMnOpQrStUvWxYz012345",
  );
  assert.equal(
    extractSpreadsheetId("1AbCdEfGhIjKlMnOpQrStUvWxYz012345"),
    "1AbCdEfGhIjKlMnOpQrStUvWxYz012345",
  );
  assert.equal(
    extractSpreadsheetId(
      "https://evil.example/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz012345",
    ),
    null,
  );
  assert.equal(
    extractSpreadsheetId("http://127.0.0.1/spreadsheets/d/12345678901234567890"),
    null,
  );
  assert.equal(extractSpreadsheetId(""), null);
});

test("parseCsv handles BOM, multiline quoted book cells in col B, and escaped quotes", () => {
  const csv =
    "\uFEFF" +
    headerPrefix("21.12.2026") +
    'Storebooks,"1. ""Дюна"", т.1\n2. Ведьмак, т.2","90 123-45-67, +998917654321",Чиланзар,150000,,Иван,Карта ✅\uFE0F\r\n' +
    'Mangastore (ОПТ),"Опт партия",901112233,Юнусабад,800000,,Иван,Наличные ✅\n' +
    'Мангастор,"Берсерк т.1\nБерсерк т.2",99 888-77-66,Мирабад,220000,,Иван,Отказано ❌\uFE0F\n';
  const rows = parseCsv(csv);
  assert.equal(rows.length, 6);
  assert.equal(sheetDateMatchesI1(rows, "2026-12-21"), true);
  assert.equal(sheetDateMatchesI1(rows, "2026-11-21"), false);
  assert.equal(rows[3][0], "Storebooks");
  assert.equal(rows[3][1], '1. "Дюна", т.1\n2. Ведьмак, т.2');
  assert.equal(rows[3][2], "90 123-45-67, +998917654321");
  assert.equal(rows[3][7], "Карта ✅\uFE0F");
  assert.equal(rows[5][0], "Мангастор");
  assert.equal(rows[5][1], "Берсерк т.1\nБерсерк т.2");
  assert.equal(rows[5][7], "Отказано ❌\uFE0F");
});

test("exact store filter excludes wholesale/other stores and status parser handles variation selectors", () => {
  for (const s of ["Storebooks", "  MANGASTORE ", "сторбукс", "Мангастор"])
    assert.equal(isOurStoreCell(s), true);
  for (const s of [
    "Mangastore (ОПТ)",
    "Storebooks ОПТ",
    "Tashbooks",
    "Knigoman",
    "BookUz",
    "",
  ])
    assert.equal(isOurStoreCell(s), false);

  assert.deepEqual(
    extractLast9Phones("+998 (90) 123-45-67, 91 765 43 21"),
    ["901234567", "917654321"],
  );
  assert.equal(classifyCourierStatus("Карта ✅\uFE0F"), "paid");
  assert.equal(classifyCourierStatus("Наличные ✅"), "paid");
  assert.equal(classifyCourierStatus("Оплачено"), "paid");
  assert.equal(classifyCourierStatus("Отказано ❌\uFE0F"), "refused");
  assert.equal(classifyCourierStatus("❌\uFE0F"), "refused");
  assert.equal(classifyCourierStatus("В пути 🚚"), "ignore");
  assert.equal(classifyCourierStatus(""), "ignore");

  assert.deepEqual(parseCourierStatus("Наличные ✅\uFE0F"), {
    deliveryStatus: "delivered",
    courierPaymentMethod: "cash",
    courierRefused: false,
    markPaid: true,
  });
  assert.deepEqual(parseCourierStatus("Карта ✅\uFE0F"), {
    deliveryStatus: "delivered",
    courierPaymentMethod: "card",
    courierRefused: false,
    markPaid: true,
  });
  assert.deepEqual(parseCourierStatus("Оплачено ✅"), {
    deliveryStatus: "delivered",
    courierPaymentMethod: null,
    courierRefused: false,
    markPaid: true,
  });
  assert.deepEqual(parseCourierStatus("В пути 🚚"), {
    deliveryStatus: "in_transit",
    courierPaymentMethod: null,
    courierRefused: false,
    markPaid: false,
  });
  assert.deepEqual(parseCourierStatus("Отказано ❌\uFE0F"), {
    deliveryStatus: null,
    courierPaymentMethod: null,
    courierRefused: true,
    markPaid: false,
  });
  assert.deepEqual(parseCourierStatus(""), {
    deliveryStatus: null,
    courierPaymentMethod: null,
    courierRefused: false,
    markPaid: false,
  });
});

test("CourierSyncService verifies I1 date, skips stale months/rows 1-3, excludes ОПТ, and recovers erroneous refusals", async () => {
  const settings = new Map<string, string>();
  const orders = new Map<
    string,
    {
      id: string;
      date: string;
      phone: string;
      data: string;
      refused: number;
      updated_at: string;
    }
  >();

  const putOrder = (
    id: string,
    date: string,
    phone: string,
    extra: Record<string, unknown> = {},
  ) => {
    const data = {
      conversationId: null,
      client: "Клиент",
      source: "STOREBOOKS",
      date,
      phone,
      deliveryType: "delivery",
      district: "Чиланзар",
      address: "ул. 1",
      coordinates: "",
      amount: 100000,
      isPaid: false,
      items: "Книга",
      ...extra,
    };
    orders.set(id, {
      id,
      date,
      phone,
      data: JSON.stringify(data),
      refused: 0,
      updated_at: "2026-12-21T08:00:00.000Z",
    });
  };

  putOrder("ord-paid", "2026-12-21", "+998901234567");
  putOrder("ord-add-phone", "2026-12-21", "+998900000001", {
    additionalPhone: "+998917654321",
  });
  putOrder("ord-refused", "2026-12-20", "+998998887766", {
    source: "MANGASTORE",
  });
  putOrder("ord-wholesale", "2026-12-21", "+998944445566");
  putOrder("ord-stale-month", "2026-12-19", "+998977776655");

  const db = {
    prepare(sql: string) {
      return {
        get: (...args: unknown[]) => {
          if (sql.includes("FROM settings WHERE key=?")) {
            const v = settings.get(String(args[0]));
            return v !== undefined ? { value: v } : undefined;
          }
          return undefined;
        },
        all: (...args: unknown[]) => {
          if (sql.includes("FROM orders WHERE date IN (")) {
            const set = new Set(args.map(String));
            return [...orders.values()].filter((o) => set.has(o.date));
          }
          if (sql.includes("FROM orders WHERE date=?")) {
            return [...orders.values()].filter((o) => o.date === args[0]);
          }
          return [];
        },
        run: (...args: unknown[]) => {
          if (sql.includes("INTO settings")) {
            settings.set(String(args[0]), String(args[1]));
          } else if (
            sql.includes("UPDATE orders SET data=?,updated_at=? WHERE id=?")
          ) {
            const row = orders.get(String(args[2]));
            if (row) {
              row.data = String(args[0]);
              row.updated_at = String(args[1]);
            }
          }
          return { changes: 1 };
        },
      };
    },
    transaction<T>(fn: () => T) {
      return fn;
    },
  } as unknown as DB;

  let ordersChangedCalls = 0;
  const store = {
    ordersChanged: () => {
      ordersChangedCalls++;
    },
  } as unknown as Store;

  const sheet21 =
    headerPrefix("21.12.2026") +
    'Storebooks,"Книга 1, ч.1\nКнига 2","90 123-45-67",Адрес,100000,,К,Карта ✅\uFE0F\n' +
    'Сторбукс,Книга,"90 555-55-55, 91 765-43-21",Адрес,100000,,К,Наличные ✅\n' +
    'Mangastore (ОПТ),Книга,94 444-55-66,Адрес,100000,,К,Оплачено ✅\n';

  const sheet20 =
    headerPrefix("20.12.2026") +
    'Mangastore,"Манга 1\nМанга 2",+998998887766,Адрес,200000,,К,Отказано ❌\uFE0F\n';

  // Stale sheet from previous month (19.11.2026 instead of 19.12.2026) -> must be skipped!
  const sheet19Stale =
    headerPrefix("19.11.2026") +
    'Storebooks,Книга,+998977776655,Адрес,100000,,К,Карта ✅\n';

  const fetcher = (async (input: string | URL | Request) => {
    const sheet = new URL(String(input)).searchParams.get("sheet");
    if (sheet === "21")
      return new Response(sheet21, {
        status: 200,
        headers: { "content-type": "text/csv; charset=utf-8" },
      });
    if (sheet === "20")
      return new Response(sheet20, {
        status: 200,
        headers: { "content-type": "text/csv; charset=utf-8" },
      });
    if (sheet === "19")
      return new Response(sheet19Stale, {
        status: 200,
        headers: { "content-type": "text/csv; charset=utf-8" },
      });
    return new Response("Not found", { status: 404 });
  }) as typeof fetch;

  const fixedNow = () => new Date("2026-12-21T18:00:00+05:00");
  assert.deepEqual(
    lastFourDays(fixedNow()).map((d) => d.sheetName),
    ["21", "20", "19", "18"],
  );

  const service = new CourierSyncService(db, store, fetcher, fixedNow);
  service.saveUrl(
    "https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz012345/edit",
  );

  const first = await service.syncNow();
  assert.equal(first.checkedSheets, 2);
  assert.equal(first.updatedPaid, 2);
  assert.equal(first.updatedRefused, 1);
  assert.equal(first.updatedTotal, 3);
  assert.equal(ordersChangedCalls, 1);

  assert.equal(JSON.parse(orders.get("ord-paid")!.data).isPaid, true);
  assert.equal(JSON.parse(orders.get("ord-add-phone")!.data).isPaid, true);
  assert.equal(JSON.parse(orders.get("ord-refused")!.data).courierRefused, true);
  assert.equal(JSON.parse(orders.get("ord-wholesale")!.data).isPaid, false);
  assert.equal(JSON.parse(orders.get("ord-stale-month")!.data).isPaid, false);

  // Second run is idempotent
  const second = await service.syncNow();
  assert.equal(second.updatedTotal, 0);

  // Erroneous refusal recovery
  putOrder("ord-was-refused-paid", "2026-12-21", "+998951110001", {
    courierRefused: true,
    isPaid: false,
  });
  putOrder("ord-was-refused-transit", "2026-12-21", "+998951110002", {
    courierRefused: true,
    isPaid: false,
  });
  putOrder("ord-was-refused-empty", "2026-12-21", "+998951110003", {
    courierRefused: true,
    isPaid: false,
  });
  const recoverySheet =
    headerPrefix("21.12.2026") +
    'Storebooks,Книга,95 111-00-01,Адрес,100000,,К,Карта ✅\uFE0F\n' +
    'Storebooks,Книга,95 111-00-02,Адрес,100000,,К,В пути 🚚\n' +
    'Storebooks,Книга,95 111-00-03,Адрес,100000,,К,\n';
  const recoveryService = new CourierSyncService(
    db,
    store,
    (async (input: string | URL | Request) => {
      const sheet = new URL(String(input)).searchParams.get("sheet");
      if (sheet === "21")
        return new Response(recoverySheet, {
          status: 200,
          headers: { "content-type": "text/csv; charset=utf-8" },
        });
      return new Response("Not found", { status: 404 });
    }) as typeof fetch,
    fixedNow,
  );
  const third = await recoveryService.syncNow();
  assert.equal(third.updatedPaid, 1);
  assert.equal(third.updatedTotal, 3);
  assert.equal(JSON.parse(orders.get("ord-was-refused-paid")!.data).isPaid, true);
  assert.equal(
    JSON.parse(orders.get("ord-was-refused-paid")!.data).courierRefused,
    undefined,
  );
  assert.equal(
    JSON.parse(orders.get("ord-was-refused-paid")!.data).deliveryStatus,
    "delivered",
  );
  assert.equal(
    JSON.parse(orders.get("ord-was-refused-paid")!.data).courierPaymentMethod,
    "card",
  );
  assert.equal(
    JSON.parse(orders.get("ord-was-refused-transit")!.data).courierRefused,
    undefined,
  );
  assert.equal(
    JSON.parse(orders.get("ord-was-refused-transit")!.data).deliveryStatus,
    "in_transit",
  );
  assert.equal(
    JSON.parse(orders.get("ord-was-refused-transit")!.data).isPaid,
    false,
  );
  assert.equal(
    JSON.parse(orders.get("ord-was-refused-empty")!.data).courierRefused,
    undefined,
  );
  assert.equal(
    JSON.parse(orders.get("ord-was-refused-empty")!.data).deliveryStatus,
    undefined,
  );
  assert.equal(third.matchedRows, 3);

  // ±1 day tolerance + htmlview gid resolution + multi-phone matching
  putOrder("ord-adjacent-day", "2026-12-18", "+998941235426", {
    additionalPhone: "+998946969453",
    isPaid: false,
  });
  const htmlviewBody = `items.push({name: "19", pageUrl: "...", gid: "1524097147"});`;
  const sheet19WithMultiPhone =
    headerPrefix("19.12.2026") +
    'Mangastore,Книга,"941235426, 946969453",290000,Район,Адрес,41.2,Карта ✅\uFE0F\n';
  const gidService = new CourierSyncService(
    db,
    store,
    (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("/htmlview")) {
        return new Response(htmlviewBody, {
          status: 200,
          headers: { "content-type": "text/html" },
        });
      }
      if (url.includes("/export?format=csv&gid=1524097147")) {
        return new Response(sheet19WithMultiPhone, {
          status: 200,
          headers: { "content-type": "text/csv; charset=utf-8" },
        });
      }
      return new Response("Not found", { status: 404 });
    }) as typeof fetch,
    fixedNow,
  );
  const fourth = await gidService.syncNow();
  assert.equal(fourth.checkedSheets, 1);
  assert.equal(fourth.matchedRows, 1);
  assert.equal(fourth.updatedPaid, 1);
  assert.equal(
    JSON.parse(orders.get("ord-adjacent-day")!.data).isPaid,
    true,
  );
  assert.equal(
    JSON.parse(orders.get("ord-adjacent-day")!.data).deliveryStatus,
    "delivered",
  );
  assert.equal(
    JSON.parse(orders.get("ord-adjacent-day")!.data).courierPaymentMethod,
    "card",
  );
});

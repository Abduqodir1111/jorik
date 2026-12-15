import { pluralOrders } from "../shared/orders.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createApp } from "../server/app.js";
import {
  courierRows,
  courierHeaders,
  type OrderInput,
  type Order,
} from "../shared/orders.js";
import { courierWorkbook } from "../src/orders-export.js";
import ExcelJS from "exceljs";
const base: OrderInput = {
  conversationId: null,
  client: "Покупатель",
  source: "Офлайн",
  date: "2026-11-02",
  phone: "+998901234567",
  deliveryType: "delivery",
  district: "Мирабад",
  address: "Адрес 1",
  coordinates: "41.3,69.2",
  amount: 150000,
  isPaid: false,
  items: "Книга 1\nКнига 2",
};
test("Orders: validation, immutable chat source, update by ID, phone history, refusal, persistence, deletion", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jorik-orders-"));
  let ctx = await createApp({
    dataDir: dir,
    mode: "demo",
    localAccess: true,
    worker: false,
  });
  try {
    for (const invalid of [
      { phone: "+99890" },
      { district: "Другой район" },
      { items: " " },
      { amount: -1 },
      { amount: 0 },
      { date: "2026-02-30" },
      { source: "Неизвестный" },
    ])
      assert.equal(
        (
          await ctx.app.inject({
            method: "POST",
            url: "/api/orders",
            payload: { ...base, ...invalid },
          })
        ).statusCode,
        400,
      );
    const c = ctx.store.incoming("telegram-1", {
      externalConversationId: "1",
      externalMessageId: "1",
      name: "Клиент",
      username: "client",
      text: "test",
    });
    const result = await ctx.app.inject({
      method: "POST",
      url: "/api/orders",
      payload: {
        ...base,
        conversationId: c,
        client: "Подмена",
        source: "Подмена",
      },
    });
    assert.equal(result.statusCode, 201);
    const original: Order = result.json();
    assert.equal(original.source, "Telegram 1");
    assert.equal(original.client, "client");
    const { id, refused, createdAt, updatedAt, ...input } = original;
    assert.equal(
      (
        await ctx.app.inject({
          method: "PUT",
          url: "/api/orders/" + id,
          headers: { "If-Match": JSON.stringify(original.updatedAt) },
          payload: { ...input, source: "Подмена" },
        })
      ).statusCode,
      400,
    );
    const changed = await ctx.app.inject({
      method: "PUT",
      url: "/api/orders/" + id,
      headers: { "If-Match": JSON.stringify(original.updatedAt) },
      payload: { ...input, amount: 120000, isPaid: true },
    });
    assert.equal(changed.json().id, id);
    assert.equal(
      (
        await ctx.app.inject({ url: "/api/orders?phone=%2B998901234567" })
      ).json().length,
      1,
    );
    await ctx.app.inject({
      method: "PATCH",
      url: "/api/orders/" + id + "/refused",
      headers: { "If-Match": JSON.stringify(changed.json().updatedAt) },
      payload: { refused: true },
    });
    const pickup = await ctx.app.inject({
      method: "POST",
      url: "/api/orders",
      payload: {
        ...base,
        deliveryType: "pickup",
        district: "",
        address: "Старый адрес",
      },
    });
    assert.equal(pickup.json().address, "");
    await ctx.app.close();
    ctx = await createApp({
      dataDir: dir,
      mode: "demo",
      localAccess: true,
      worker: false,
    });
    const saved = (
      await ctx.app.inject({ url: "/api/orders" })
    ).json() as Order[];
    assert.equal(saved.length, 2);
    assert.equal(saved.find((o) => o.id === id)?.refused, true);
    assert.equal(saved.find((o) => o.id === id)?.amount, 120000);
    assert.equal(courierRows(saved, base.date).length, 0);
    assert.equal(
      (
        await ctx.app.inject({
          method: "DELETE",
          url: "/api/orders/" + id,
          headers: {
            "If-Match": JSON.stringify(
              saved.find((o) => o.id === id)!.updatedAt,
            ),
          },
        })
      ).statusCode,
      200,
    );
    assert.equal(
      (await ctx.app.inject({ url: "/api/orders" })).json().length,
      1,
    );
  } finally {
    await ctx.app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
test("Courier XLSX: exact columns, shop instead of buyer, paid amount, exclusions and literal text", async () => {
  const order: Order = {
    ...base,
    source: "MANGASTORE",
    id: "1",
    refused: false,
    createdAt: "",
    updatedAt: "",
  };
  const orders = [
    order,
    { ...order, id: "2", isPaid: true, items: '=HYPERLINK("bad")' },
    { ...order, id: "3", deliveryType: "pickup" as const },
    { ...order, id: "4", refused: true },
    { ...order, id: "5", date: "2026-11-03" },
  ];
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(await courierWorkbook(orders, base.date));
  const sheet = workbook.worksheets[0];
  assert.equal(sheet.rowCount, 3);
  assert.deepEqual(
    (sheet.getRow(1).values as unknown[]).slice(1),
    courierHeaders,
  );
  assert.equal(sheet.getCell("A2").value, "MANGASTORE");
  assert.equal(sheet.getCell("D2").value, 150000);
  assert.equal(sheet.getCell("D3").value, "Оплачено");
  assert.equal(sheet.getCell("B3").type, ExcelJS.ValueType.String);
  assert.equal(sheet.getCell("C2").value, base.phone.slice(4));
  assert.equal(sheet.getCell("H2").value, "");
});

test("Mail orders persist separately without address fields and join the courier Excel export", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jorik-mail-"));
  const ctx = await createApp({
    dataDir: dir,
    mode: "demo",
    localAccess: true,
    worker: false,
  });
  try {
    const r = await ctx.app.inject({
      method: "POST",
      url: "/api/orders",
      payload: {
        ...base,
        deliveryType: "mail",
        district: "",
        address: "Must clear",
        coordinates: "Must clear",
      },
    });
    assert.equal(r.statusCode, 201);
    const order = r.json() as Order;
    assert.equal(order.deliveryType, "mail");
    assert.equal(order.district, "");
    assert.equal(order.address, "");
    assert.equal(order.coordinates, "");
    const saved = (await ctx.app.inject("/api/orders")).json() as Order[];
    assert.equal(saved[0].deliveryType, "mail");
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(await courierWorkbook(saved, base.date));
    const sheet = workbook.worksheets[0];
    assert.equal(sheet.rowCount, 2);
    assert.equal(sheet.getCell("H2").value, "Почта");
    assert.equal(sheet.getCell("D2").value, base.amount);
    assert.equal(
      courierRows([{ ...order, refused: true }], base.date).length,
      0,
    );
  } finally {
    await ctx.app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Russian order counts agree for units, teens and compound numbers", () => {
  const forms = [
    "заказов",
    "заказ",
    "заказа",
    "заказа",
    "заказов",
    "заказов",
    "заказов",
    "заказов",
    "заказ",
    "заказа",
    "заказов",
  ];
  [0, 1, 2, 4, 5, 11, 12, 14, 21, 22, 25].forEach((count, i) => {
    assert.equal(pluralOrders(count), `${count} ${forms[i]}`);
  });
});

test("Manual store attribution, additional-phone history and deleted order retries remain consistent", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jorik-order-history-"));
  const ctx = await createApp({
    dataDir: dir,
    mode: "demo",
    localAccess: true,
    worker: false,
  });
  try {
    const invalid = await ctx.app.inject({
      method: "POST",
      url: "/api/orders",
      payload: { ...base, additionalPhone: base.phone },
    });
    assert.equal(invalid.statusCode, 400);
    const payload = {
      ...base,
      storeId: "MANGASTORE",
      additionalPhone: "+998991234567",
    };
    const headers = { "Idempotency-Key": crypto.randomUUID() };
    const created = await ctx.app.inject({
      method: "POST",
      url: "/api/orders",
      headers,
      payload,
    });
    assert.equal(created.statusCode, 201);
    const order = created.json();
    assert.equal(order.storeId, "MANGASTORE");
    const history = await ctx.app.inject("/api/orders?phone=%2B998991234567");
    assert.equal(history.json()[0].id, order.id);
    const deleted = await ctx.app.inject({
      method: "DELETE",
      url: "/api/orders/" + order.id,
      headers: { "If-Match": JSON.stringify(order.updatedAt) },
    });
    assert.equal(deleted.statusCode, 200);
    const replay = await ctx.app.inject({
      method: "POST",
      url: "/api/orders",
      headers,
      payload,
    });
    assert.equal(replay.statusCode, 409);
    assert.equal(
      ctx.db.prepare("SELECT count(*) AS n FROM orders").get()!.n,
      0,
    );
  } finally {
    await ctx.app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Order browsing paginates and filters without truncating export or phone history", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jorik-order-browse-"));
  const { app, db } = await createApp({
    dataDir: dir,
    mode: "demo",
    localAccess: true,
    worker: false,
  });
  try {
    for (let i = 0; i < 55; i++) {
      const response = await app.inject({
        url: "/api/orders",
        method: "POST",
        payload: {
          ...base,
          client: `Клиент ${i}`,
          items: i === 54 ? "Особенная книга" : "Книга",
          storeId: i === 54 ? "MANGASTORE" : "STOREBOOKS",
          deliveryType: i === 54 ? "pickup" : "delivery",
        },
      });
      assert.equal(response.statusCode, 201);
    }
    const page = (await app.inject("/api/orders/browse")).json();
    assert.equal(page.total, 55);
    assert.equal(page.items.length, 50);
    const next = (await app.inject("/api/orders/browse?offset=50")).json();
    assert.equal(next.items.length, 5);
    assert.equal(
      new Set([...page.items, ...next.items].map((o) => o.id)).size,
      55,
    );
    const filtered = (
      await app.inject(
        "/api/orders/browse?q=" +
          encodeURIComponent("особенная") +
          "&source=MANGASTORE&type=pickup",
      )
    ).json();
    assert.equal(filtered.total, 1);
    assert.equal(filtered.items[0].client, "Клиент 54");
    const exported = (
      await app.inject(
        "/api/orders/export?startDate=2026-11-02&endDate=2026-11-02&scope=all",
      )
    ).json();
    assert.equal(exported.length, 55);
    assert.equal(
      (await app.inject("/api/orders?phone=%2B998901234567")).json().length,
      55,
    );
    assert.equal(
      (await app.inject("/api/orders/browse?offset=-1")).statusCode,
      400,
    );
    assert.equal(db.pragma("integrity_check", { simple: true }), "ok");
  } finally {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

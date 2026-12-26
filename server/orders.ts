import { HttpError } from "./http-error.js";
import type { FastifyInstance } from "fastify";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  districts,
  manualSources,
  monthDateRange,
  type CustomerRefusal,
  type Order,
  type OrderPeriod,
} from "../shared/orders.js";
import type { Store } from "./store.js";
const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((s) => {
    const d = new Date(s + "T12:00:00Z");
    return Number.isFinite(+d) && d.toISOString().slice(0, 10) === s;
  }, "Укажите существующую дату");
const schema = z
  .object({
    conversationId: z.string().uuid().nullable(),
    client: z.string().trim().min(1).max(160),
    source: z.string().trim().min(1).max(100),
    storeId: z.enum(["STOREBOOKS", "MANGASTORE"]).optional(),
    date,
    phone: z.string().regex(/^\+998\d{9}$/, "Введите 9 цифр после +998"),
    additionalPhone: z
      .union([
        z.literal(""),
        z
          .string()
          .regex(/^\+998\d{9}$/, "Введите 9 цифр дополнительного номера"),
      ])
      .optional()
      .transform((value) => value || undefined),
    deliveryType: z.enum(["delivery", "pickup", "mail"]),
    district: z.string().max(50),
    address: z.string().trim().max(2000),
    coordinates: z.string().trim().max(2000),
    amount: z.number().finite().positive().max(1e12),
    isPaid: z.boolean(),
    items: z.string().trim().min(1).max(10000),
  })
  .strict()
  .refine(
    (order) => !order.additionalPhone || order.additionalPhone !== order.phone,
    {
      message: "Дополнительный номер должен отличаться от основного",
      path: ["additionalPhone"],
    },
  )
  .refine(
    (o) =>
      o.deliveryType !== "delivery" || districts.some((d) => d === o.district),
    { message: "Выберите район доставки", path: ["district"] },
  );
type Row = {
  id: string;
  data: string;
  refused: number;
  created_at: string;
  updated_at: string;
};
const decode = (r: Row): Order => {
  const parsed = JSON.parse(r.data);
  return {
    ...parsed,
    id: r.id,
    refused: !!r.refused,
    deliveryStatus: parsed.deliveryStatus ?? null,
    courierPaymentMethod: parsed.courierPaymentMethod ?? null,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
};
export function registerOrders(app: FastifyInstance, store: Store) {
  const db = store.db;
  const checkVersion = (
    order: Order,
    expected: string | string[] | undefined,
  ) => {
    if (expected === undefined)
      throw Object.assign(
        new HttpError(
          "Обновите страницу: для изменения заказа нужна его версия.",
        ),
        { statusCode: 428 },
      );
    if (expected !== JSON.stringify(order.updatedAt))
      throw Object.assign(
        new HttpError(
          "Заказ уже изменён другим продавцом. Скопируйте свои правки, закройте форму и откройте заказ заново.",
        ),
        { statusCode: 409 },
      );
  };
  const nextVersion = (order: Order) =>
    new Date(
      Math.max(Date.now(), Date.parse(order.updatedAt) + 1),
    ).toISOString();
  const get = (id: string) => {
    const r = db.prepare("SELECT * FROM orders WHERE id=?").get(id) as
      Row | undefined;
    if (!r)
      throw Object.assign(new HttpError("Заказ не найден"), {
        statusCode: 404,
      });
    return decode(r);
  };
  app.get("/api/orders/periods", async () => {
    const periods = db
      .prepare(
        "SELECT CAST(substr(date,1,4) AS INTEGER) AS year, CAST(substr(date,6,2) AS INTEGER) AS month, COUNT(*) AS count FROM orders WHERE length(date)=10 GROUP BY year, month ORDER BY year DESC, month DESC",
      )
      .all() as OrderPeriod[];
    return { periods };
  });
  app.get("/api/orders/browse", async (req) => {
    const q = z
      .object({
        q: z.string().trim().max(200).default(""),
        source: z.enum(["ALL", "STOREBOOKS", "MANGASTORE"]).default("ALL"),
        type: z.enum(["all", "delivery", "pickup", "mail"]).default("all"),
        status: z
          .enum(["all", "unpaid", "paid", "not_delivered", "courier_refused"])
          .default("all"),
        year: z.coerce.number().int().min(2000).max(2100).optional(),
        month: z.coerce.number().int().min(1).max(12).optional(),
        from: date.optional(),
        to: date.optional(),
        offset: z.coerce.number().int().min(0).max(1000000).default(0),
        limit: z.coerce.number().int().min(1).max(2000).default(50),
      })
      .parse(req.query);
    const where: string[] = [],
      values: (string | number)[] = [];
    if (q.q) {
      where.push(
        "(instr(search_fold(json_extract(data,'$.client')),search_fold(?))>0 OR instr(phone,?)>0 OR instr(COALESCE(json_extract(data,'$.additionalPhone'),''),?)>0 OR instr(search_fold(json_extract(data,'$.items')),search_fold(?))>0)",
      );
      values.push(q.q, q.q, q.q, q.q);
    }
    if (q.source !== "ALL") {
      where.push(
        "COALESCE(json_extract(data,'$.storeId'),upper(trim(json_extract(data,'$.source'))))=?",
      );
      values.push(q.source);
    }
    if (q.type !== "all") {
      where.push("json_extract(data,'$.deliveryType')=?");
      values.push(q.type);
    }
    if (q.status === "paid") {
      where.push("refused=0 AND json_extract(data,'$.isPaid')=1");
    } else if (q.status === "unpaid") {
      where.push("refused=0 AND COALESCE(json_extract(data,'$.isPaid'),0)=0");
    } else if (q.status === "not_delivered") {
      where.push(
        "refused=0 AND json_extract(data,'$.deliveryType')='delivery' AND COALESCE(json_extract(data,'$.deliveryStatus'),'')<>'delivered'",
      );
    } else if (q.status === "courier_refused") {
      where.push("COALESCE(json_extract(data,'$.courierRefused'),0)=1");
    }
    const isGlobalSearch = Boolean(q.q);
    const hasCustomRange = Boolean(q.from || q.to);
    if (!isGlobalSearch && !hasCustomRange) {
      const now = new Date();
      const targetYear = q.year ?? now.getFullYear();
      const targetMonth = q.month ?? now.getMonth() + 1;
      const range = monthDateRange(targetYear, targetMonth);
      where.push("date>=? AND date<=?");
      values.push(range.startDate, range.endDate);
    } else {
      if (q.from) {
        where.push("date>=?");
        values.push(q.from);
      }
      if (q.to) {
        where.push("date<=?");
        values.push(q.to);
      }
    }
    const clause = where.length ? " WHERE " + where.join(" AND ") : "";
    const total = (
      db.prepare("SELECT COUNT(*) n FROM orders" + clause).get(...values) as {
        n: number;
      }
    ).n;
    const items = (
      db
        .prepare(
          "SELECT * FROM orders" +
            clause +
            " ORDER BY date DESC,created_at DESC,id DESC LIMIT ? OFFSET ?",
        )
        .all(...values, q.limit, q.offset) as Row[]
    ).map(decode);
    return { items, total };
  });
  const validate = (body: unknown, existing?: Order) => {
    const o = schema.parse(body);
    if (
      existing &&
      (o.conversationId !== existing.conversationId ||
        (existing.conversationId &&
          (o.client !== existing.client || o.source !== existing.source)))
    )
      throw new HttpError("Клиент и источник заказа из чата не изменяются");
    if (o.conversationId) o.storeId = existing?.storeId;
    if (o.conversationId && !existing) {
      const c = store.conversation(o.conversationId),
        a = store.account(c.accountId);
      o.client = c.username || c.name;
      o.source = a.name;
      const account = db
        .prepare("SELECT store_key FROM accounts WHERE id=?")
        .get(a.id) as { store_key: "STOREBOOKS" | "MANGASTORE" | null };
      const canonical = a.name.trim().toUpperCase();
      o.storeId =
        account.store_key ??
        (canonical === "STOREBOOKS" || canonical === "MANGASTORE"
          ? canonical
          : undefined);
      if (o.storeId && !account.store_key)
        db.prepare("UPDATE accounts SET store_key=? WHERE id=?").run(
          o.storeId,
          a.id,
        );
    } else if (!o.conversationId && !manualSources.some((s) => s === o.source))
      throw new HttpError("Неверный источник ручного заказа");
    if (o.deliveryType !== "delivery") {
      o.district = "";
      o.address = "";
      o.coordinates = "";
    }
    return o;
  };
  app.get<{ Querystring: { phone?: string; conversationId?: string } }>(
    "/api/orders",
    async (req) => {
      const phone = req.query.phone;
      const conversationId = req.query.conversationId;
      if (conversationId) z.string().uuid().parse(conversationId);
      if (phone)
        z.string()
          .regex(/^\+998\d{9}$/)
          .parse(phone);
      return (
        conversationId
          ? db
              .prepare(
                "SELECT * FROM orders WHERE json_extract(data,'$.conversationId')=? ORDER BY date DESC,created_at DESC",
              )
              .all(conversationId)
          : phone
            ? db
                .prepare(
                  "SELECT * FROM orders WHERE phone=? OR json_extract(data,'$.additionalPhone')=? ORDER BY date DESC,created_at DESC",
                )
                .all(phone, phone)
            : db
                .prepare(
                  "SELECT * FROM orders ORDER BY date DESC,created_at DESC,id DESC LIMIT 500",
                )
                .all()
      ).map((r) => decode(r as Row));
    },
  );
  app.get("/api/orders/export", async (req, reply) => {
    const filter = z
      .object({
        startDate: date,
        endDate: date,
        source: z.enum(["ALL", "STOREBOOKS", "MANGASTORE"]).default("ALL"),
        scope: z.enum(["courier", "all"]).default("courier"),
      })
      .strict()
      .refine((f) => f.startDate <= f.endDate, "Начало периода позже окончания")
      .parse(req.query);
    const params: string[] = [filter.startDate, filter.endDate];
    const source =
      filter.source === "ALL"
        ? ""
        : " AND COALESCE(json_extract(data,'$.storeId'),upper(trim(json_extract(data,'$.source'))))=?";
    if (source) params.push(filter.source);
    const rows = db
      .prepare(
        "SELECT * FROM orders WHERE date>=? AND date<=?" +
          (filter.scope === "courier"
            ? " AND refused=0 AND json_extract(data,'$.deliveryType') IN ('delivery','mail')"
            : "") +
          source +
          " ORDER BY date DESC,created_at DESC LIMIT 10001",
      )
      .all(...params) as Row[];
    if (rows.length > 10000)
      return reply.code(400).send({
        error: "В отчёте больше 10 000 заказов. Выберите меньший период.",
      });
    return rows.map(decode);
  });
  app.post("/api/orders", async (req, reply) => {
    const key = req.headers["idempotency-key"];
    if (key !== undefined) z.string().uuid().parse(key);
    // Keep the original normalized request, independent of later account renames.
    const payload = JSON.stringify(schema.parse(req.body));
    const result = db.transaction(() => {
      const previous = key
        ? (db
            .prepare("SELECT order_id,payload FROM order_requests WHERE key=?")
            .get(key) as { order_id: string; payload: string } | undefined)
        : undefined;
      if (previous) {
        if (previous.payload !== payload)
          throw Object.assign(
            new HttpError("Этот запрос уже использован для другого заказа."),
            { statusCode: 409 },
          );
        if (
          !db.prepare("SELECT 1 FROM orders WHERE id=?").get(previous.order_id)
        )
          throw Object.assign(
            new HttpError(
              "Заказ по этому запросу уже удалён. Для нового заказа откройте новую форму.",
            ),
            { statusCode: 409 },
          );
        return { order: get(previous.order_id), created: false };
      }
      const o = validate(req.body),
        id = randomUUID(),
        now = new Date().toISOString();
      db.prepare(
        "INSERT INTO orders(id,date,phone,data,created_at,updated_at) VALUES(?,?,?,?,?,?)",
      ).run(id, o.date, o.phone, JSON.stringify(o), now, now);
      if (key)
        db.prepare("INSERT INTO order_requests VALUES(?,?,?)").run(
          key,
          id,
          payload,
        );
      return { order: get(id), created: true };
    })();
    if (result.created) store.ordersChanged();
    return reply.code(result.created ? 201 : 200).send(result.order);
  });
  app.put<{ Params: { id: string } }>("/api/orders/:id", async (req) => {
    const existing = get(req.params.id);
    checkVersion(existing, req.headers["if-match"]);
    const o = validate(req.body, existing);
    const nextData: Record<string, unknown> = { ...o };
    if (existing.courierRefused && o.date === existing.date && !o.isPaid) {
      nextData.courierRefused = true;
    }
    if (o.deliveryType === "delivery" && o.date === existing.date) {
      if (existing.deliveryStatus) {
        nextData.deliveryStatus = existing.deliveryStatus;
      }
      if (existing.courierPaymentMethod) {
        nextData.courierPaymentMethod = existing.courierPaymentMethod;
      }
    }
    db.prepare(
      "UPDATE orders SET date=?,phone=?,data=?,updated_at=? WHERE id=?",
    ).run(
      o.date,
      o.phone,
      JSON.stringify(nextData),
      nextVersion(existing),
      req.params.id,
    );
    store.ordersChanged();
    return get(req.params.id);
  });
  app.post<{ Params: { id: string } }>(
    "/api/orders/:id/reschedule",
    async (req) => {
      const existing = get(req.params.id);
      checkVersion(existing, req.headers["if-match"]);
      const { date: nextDate } = z
        .object({ date })
        .strict()
        .parse(req.body);
      const parsed = JSON.parse(
        (
          db
            .prepare("SELECT data FROM orders WHERE id=?")
            .get(req.params.id) as { data: string }
        ).data,
      ) as Record<string, unknown>;
      parsed.date = nextDate;
      delete parsed.courierRefused;
      delete parsed.deliveryStatus;
      delete parsed.courierPaymentMethod;
      db.prepare("UPDATE orders SET date=?,data=?,updated_at=? WHERE id=?").run(
        nextDate,
        JSON.stringify(parsed),
        nextVersion(existing),
        req.params.id,
      );
      store.ordersChanged();
      return get(req.params.id);
    },
  );
  app.post<{ Params: { id: string } }>(
    "/api/orders/:id/courier-refuse-delete",
    async (req) => {
      const existing = get(req.params.id);
      checkVersion(existing, req.headers["if-match"]);
      const formattedDate = existing.date.split("-").reverse().join(".");
      const note = `⚠️ Отказ от доставки (${formattedDate})`;
      const now = new Date().toISOString();
      db.transaction(() => {
        const phones = [
          existing.phone,
          ...(existing.additionalPhone ? [existing.additionalPhone] : []),
        ];
        for (const phone of phones) {
          db.prepare(
            "INSERT INTO customer_refusals(id,phone,conversation_id,note,order_date,created_at) VALUES(?,?,?,?,?,?)",
          ).run(
            randomUUID(),
            phone,
            existing.conversationId,
            note,
            existing.date,
            now,
          );
        }
        db.prepare("DELETE FROM orders WHERE id=?").run(req.params.id);
      })();
      store.ordersChanged();
      store.changed();
      return { ok: true, note };
    },
  );
  app.get<{ Querystring: { phone?: string; conversationId?: string } }>(
    "/api/orders/refusals",
    async (req) => {
      const phone = req.query.phone;
      const conversationId = req.query.conversationId;
      if (conversationId) z.string().uuid().parse(conversationId);
      if (phone)
        z.string()
          .regex(/^\+998\d{9}$/)
          .parse(phone);
      const rows = (
        phone && conversationId
          ? db
              .prepare(
                "SELECT id,phone,conversation_id AS conversationId,note,order_date AS orderDate,created_at AS createdAt FROM customer_refusals WHERE phone=? OR conversation_id=? ORDER BY created_at DESC LIMIT 20",
              )
              .all(phone, conversationId)
          : phone
            ? db
                .prepare(
                  "SELECT id,phone,conversation_id AS conversationId,note,order_date AS orderDate,created_at AS createdAt FROM customer_refusals WHERE phone=? ORDER BY created_at DESC LIMIT 20",
                )
                .all(phone)
            : conversationId
              ? db
                  .prepare(
                    "SELECT id,phone,conversation_id AS conversationId,note,order_date AS orderDate,created_at AS createdAt FROM customer_refusals WHERE conversation_id=? ORDER BY created_at DESC LIMIT 20",
                  )
                  .all(conversationId)
              : []
      ) as CustomerRefusal[];
      return rows;
    },
  );
  app.patch<{ Params: { id: string } }>(
    "/api/orders/:id/refused",
    async (req) => {
      const existing = get(req.params.id);
      checkVersion(existing, req.headers["if-match"]);
      const { refused } = z
        .object({ refused: z.boolean() })
        .strict()
        .parse(req.body);
      db.prepare("UPDATE orders SET refused=?,updated_at=? WHERE id=?").run(
        refused ? 1 : 0,
        nextVersion(existing),
        req.params.id,
      );
      store.ordersChanged();
      return get(req.params.id);
    },
  );
  app.delete<{ Params: { id: string } }>("/api/orders/:id", async (req) => {
    checkVersion(get(req.params.id), req.headers["if-match"]);
    db.prepare("DELETE FROM orders WHERE id=?").run(req.params.id);
    store.ordersChanged();
    return { ok: true };
  });
}

import "dotenv/config";
import { config as loadEnv } from "dotenv";
loadEnv({ path: ".env.instagram", quiet: true });
loadEnv({ path: ".env.instagram.mangastore", quiet: true });
loadEnv({ path: ".env.instagram.seller", quiet: true });
import path from "node:path";
import type { Mode } from "../shared/types.js";
import { integerSetting, publicBaseSetting } from "./config-validation.js";
const mode = process.env.APP_MODE ?? "demo";
if (mode !== "demo" && mode !== "real")
  throw new Error("APP_MODE must be demo or real");
export const config = {
  mode: mode as Mode,
  localAccess: process.env.LOCAL_TEST_NO_PASSWORD === "true",
  disableRateLimit: process.env.LOCAL_TEST_NO_RATE_LIMIT === "true",
  archive: {
    roots:
      process.env.ARCHIVE_ENABLED === "true"
        ? [
            {
              path: "/archive/storebooks/books",
              share: "/Storebooks/Books",
              source: "Storebooks" as const,
              videos: false,
            },
            {
              path: "/archive/mangastore/manga",
              share: "/Mangastore/Manga",
              source: "Mangastore" as const,
              videos: false,
            },
            {
              path: "/archive/storebooks/reviews",
              share: "/Storebooks/Обзоры",
              source: "Storebooks" as const,
              videos: true,
            },
            {
              path: "/archive/mangastore/reviews",
              share: "/Mangastore/Обзоры",
              source: "Mangastore" as const,
              videos: true,
            },
          ]
        : [],
    synology: {
      url: process.env.ARCHIVE_DSM_URL || "",
      username: process.env.ARCHIVE_DSM_USER || "",
      password: process.env.ARCHIVE_DSM_PASSWORD || "",
    },
    opdsBase: process.env.FLIBUSTA_BASE_URL || "https://flibusta.is",
  },
  push: {
    publicKey: process.env.VAPID_PUBLIC_KEY,
    privateKey: process.env.VAPID_PRIVATE_KEY,
    subject: process.env.VAPID_SUBJECT,
  },
  telegram: {
    apiId: integerSetting(
      "TELEGRAM_API_ID",
      process.env.TELEGRAM_API_ID || undefined,
      0,
    ),
    apiHash: process.env.TELEGRAM_API_HASH ?? "",
    encryptionKey: process.env.INTEGRATION_ENCRYPTION_KEY ?? "",
  },
  instagram: {
    token: process.env.INSTAGRAM_ACCESS_TOKEN ?? "",
    receiveMode: "webhook" as const,
  },
  instagram2: {
    token: process.env.INSTAGRAM_MANGASTORE_ACCESS_TOKEN ?? "",
    receiveMode: "webhook" as const,
  },
  metaWebhook: {
    verifyToken: process.env.META_WEBHOOK_VERIFY_TOKEN ?? "",
    appSecret: process.env.META_SELLER_APP_SECRET ?? "",
  },
  host: process.env.HOST ?? "127.0.0.1",
  port: integerSetting("PORT", process.env.PORT, 3001, 65535),
  dataDir: path.resolve(process.env.DATA_DIR ?? "data"),
  publicBaseUrl: publicBaseSetting(process.env.PUBLIC_BASE_URL),
};

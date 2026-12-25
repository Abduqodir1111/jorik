import os from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import {
  ArchiveSearchStore,
  type ArchiveSearchOptions,
} from "./archive-search-store.js";
import type { DB } from "./db.js";
import type { ArchiveEntry } from "../shared/archive.js";
export interface ArchiveRoot {
  path: string;
  share: string;
  source: ArchiveEntry["source"];
  videos: boolean;
}
export interface IndexedEntry extends ArchiveEntry {
  path: string;
  sharePath: string;
  root: string;
}
const hidden = (name: string) =>
  /^[.@#]/.test(name) || /\.(chat|tmp)\.mp4$/i.test(name);
const isCompressedDir = (name: string) =>
  /^(сжатые|_compressed)$/i.test(name.trim());
const fail = (message: string) =>
  Object.assign(new Error(message), { statusCode: 404 });
export class ArchiveIndex {
  private readonly storage: ArchiveSearchStore;
  private closed = false;
  indexing = false;
  updatedAt: string | null = null;
  error: string | null = null;
  constructor(
    readonly roots: ArchiveRoot[],
    readonly maxEntries = 200000,
    private readonly database?: DB,
  ) {
    this.storage = new ArchiveSearchStore(database);
  }
  list() {
    return this.storage.list();
  }
  get count() {
    return this.storage.count;
  }
  search(query: string, options: ArchiveSearchOptions = {}) {
    return this.storage.search(query, options);
  }
  close() {
    this.closed = true;
    if (!this.indexing) this.storage.close();
  }
  private async resolvedRoots() {
    return Promise.all(
      this.roots.map(async (r) => ({ ...r, path: await fs.realpath(r.path) })),
    );
  }
  async load(file: string) {
    const generation = this.storage.start();
    try {
      const roots = await this.resolvedRoots();
      const restored = this.storage.restore(JSON.stringify(roots));
      if (restored) {
        this.updatedAt = restored;
        return true;
      }
      const stat = await fs.stat(file);
      if (stat.size > 48 * 1024 * 1024) return false;
      const saved = JSON.parse(await fs.readFile(file, "utf8"));
      if (
        saved.version !== 1 ||
        JSON.stringify(saved.roots) !== JSON.stringify(roots) ||
        !Array.isArray(saved.entries) ||
        saved.entries.length > this.maxEntries ||
        !Number.isFinite(Date.parse(saved.updatedAt))
      )
        return false;
      const next: IndexedEntry[] = [];
      for (const tuple of saved.entries) {
        if (
          !Array.isArray(tuple) ||
          tuple.length !== 2 ||
          !Number.isInteger(tuple[0]) ||
          typeof tuple[1] !== "string"
        )
          return false;
        const root = roots[tuple[0]],
          relative = tuple[1];
        const parts = relative.split(path.sep);
        if (
          !root ||
          parts.length > 2 ||
          parts.some(
            (s: string) =>
              !s || s === ".." || hidden(s) || (root.videos && isCompressedDir(s)),
          ) ||
          path.isAbsolute(relative) ||
          (root.videos && !/\.(mp4|mov)$/i.test(relative))
        )
          return false;
        const full = path.join(root.path, relative);
        next.push({
          id: createHash("sha256").update(full).digest("hex").slice(0, 24),
          name: parts.join(" / "),
          type: root.videos ? "video" : "folder",
          source: root.source,
          path: full,
          root: root.path,
          sharePath: path.posix.join(root.share, parts.join("/")),
        });
      }
      this.storage.insert(generation, next);
      this.storage.commit(generation, JSON.stringify(roots), saved.updatedAt);
      this.updatedAt = saved.updatedAt;
      return true;
    } catch {
      this.storage.discard(generation);
      return false;
    }
  }
  async save(file: string) {
    if (this.database) return;
    const roots = await this.resolvedRoots();
    // Store each relative path once; avoid serializing three repeated absolute paths per entry.
    const entries = this.list().map((e) => [
      roots.findIndex((r) => r.path === e.root && r.source === e.source),
      path.relative(e.root, e.path),
    ]);
    const temp = file + ".tmp";
    await fs.writeFile(
      temp,
      JSON.stringify({ version: 1, roots, updatedAt: this.updatedAt, entries }),
      { mode: 0o600 },
    );
    await fs.rename(temp, file);
  }
  async build() {
    if (this.indexing) return false;
    this.indexing = true;
    this.error = null;
    const generation = this.storage.start();
    try {
      const next: IndexedEntry[] = [];
      let dirs = 0,
        total = 0;
      for (const root of this.roots) {
        const realRoot = await fs.realpath(root.path);
        const walk = async (dir: string, depth: number, prefix: string) => {
          if (this.closed) throw new Error("Index closed");
          // Async I/O alone doesn't protect the NAS disk queue; pace directory reads as well.
          await delay(
            process.platform === "linux" && os.loadavg()[0] > 4 ? 200 : 5,
          );
          if (++dirs % 50 === 0)
            await new Promise<void>((r) => setImmediate(r));
          for (const e of await fs.readdir(dir, { withFileTypes: true })) {
            if (hidden(e.name) || e.isSymbolicLink()) continue;
            if (root.videos && e.isDirectory() && isCompressedDir(e.name))
              continue;
            const full = path.join(dir, e.name),
              name = prefix ? prefix + " / " + e.name : e.name;
            const type = root.videos
              ? e.isFile() && /\.(mp4|mov)$/i.test(e.name)
                ? "video"
                : null
              : e.isDirectory()
                ? "folder"
                : null;
            if (type) {
              if (total >= this.maxEntries)
                throw new Error(
                  `Архив превышает лимит индекса (${this.maxEntries.toLocaleString("ru-RU")}).`,
                );
              next.push({
                id: createHash("sha256")
                  .update(full)
                  .digest("hex")
                  .slice(0, 24),
                name,
                type,
                source: root.source,
                path: full,
                root: realRoot,
                sharePath: path.posix.join(
                  root.share,
                  path.relative(realRoot, full).split(path.sep).join("/"),
                ),
              });
              total++;
              if (next.length >= 250) {
                this.storage.insert(generation, next);
                next.length = 0;
              }
            }
            if (e.isDirectory() && depth < 2) await walk(full, depth + 1, name);
          }
        };
        await walk(realRoot, 1, "");
      }
      this.storage.insert(generation, next);
      const updatedAt = new Date().toISOString();
      this.storage.commit(
        generation,
        JSON.stringify(await this.resolvedRoots()),
        updatedAt,
      );
      this.updatedAt = updatedAt;
      return true;
    } catch (error) {
      this.storage.discard(generation);
      console.error("Archive index build failed", {
        code: (error as NodeJS.ErrnoException)?.code,
        message: error instanceof Error ? error.message : "UnknownError",
      });
      this.error =
        error instanceof Error && error.message.startsWith("Архив превышает")
          ? error.message
          : "Не удалось обновить архив. Проверьте доступ к папкам и размер индекса.";
      return false;
    } finally {
      this.indexing = false;
      if (this.closed) this.storage.close();
    }
  }
  async get(id: string, type?: "video" | "folder") {
    const e = this.storage.get(id);
    if (!e || (type && e.type !== type)) throw fail("Элемент архива не найден");
    const real = await fs.realpath(e.path).catch(() => "");
    const rel = path.relative(e.root, real);
    if (real !== e.path || !rel || rel.startsWith("..") || path.isAbsolute(rel))
      throw fail("Путь архива недоступен");
    const stat = await fs.stat(real);
    if (e.type === "video" ? !stat.isFile() : !stat.isDirectory())
      throw fail("Элемент архива изменился");
    return { ...e, stat };
  }
}

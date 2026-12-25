import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import Fuse from "fuse.js";
import type { DB } from "./db.js";
import type { ArchiveEntry } from "../shared/archive.js";
import type { IndexedEntry } from "./archive-index.js";

export interface ArchiveSearchOptions {
  type?: "all" | "folder" | "video";
  source?: "ALL" | "Storebooks" | "Mangastore";
  limit?: number;
  offset?: number;
}
const fold = (value: string) =>
  value.normalize("NFKC").toLocaleLowerCase("ru").replace(/ё/g, "е");
const like = (value: string) => "%" + value.replace(/[\\%_]/g, "\\$&") + "%";
type Candidate = IndexedEntry & { folded: string };

export class ArchiveSearchStore {
  private readonly db: DB;
  private generation = "";
  constructor(private readonly supplied?: DB) {
    this.db = supplied ?? new Database(":memory:");
    if (!supplied)
      this.db.exec(
        fs.readFileSync(
          path.resolve("migrations/028_archive_search.sql"),
          "utf8",
        ),
      );
  }
  start() {
    return randomUUID();
  }
  insert(generation: string, entries: IndexedEntry[]) {
    const insert = this.db.prepare(
      "INSERT OR IGNORE INTO archive_entries(id,generation,name,folded,type,source,path,root,sharePath) VALUES(?,?,?,?,?,?,?,?,?)",
    );
    this.db.transaction(() => {
      for (const entry of entries)
        insert.run(
          entry.id,
          generation,
          entry.name,
          fold(entry.name),
          entry.type,
          entry.source,
          entry.path,
          entry.root,
          entry.sharePath,
        );
    })();
  }
  commit(generation: string, roots: string, updatedAt: string) {
    this.db.transaction(() => {
      const set = this.db.prepare(
        "INSERT INTO archive_index_metadata(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
      );
      set.run("generation", generation);
      set.run("roots", roots);
      set.run("updatedAt", updatedAt);
      this.db
        .prepare("DELETE FROM archive_entries WHERE generation!=?")
        .run(generation);
    })();
    this.generation = generation;
  }
  restore(roots: string) {
    const metadata = Object.fromEntries(
      (
        this.db
          .prepare("SELECT key,value FROM archive_index_metadata")
          .all() as { key: string; value: string }[]
      ).map((row) => [row.key, row.value]),
    );
    if (
      metadata.roots !== roots ||
      !metadata.generation ||
      !Number.isFinite(Date.parse(metadata.updatedAt))
    )
      return null;
    this.generation = metadata.generation;
    return metadata.updatedAt;
  }
  discard(generation: string) {
    this.db
      .prepare("DELETE FROM archive_entries WHERE generation=?")
      .run(generation);
  }
  get count() {
    return (
      this.db
        .prepare("SELECT count(*) n FROM archive_entries WHERE generation=?")
        .get(this.generation) as { n: number }
    ).n;
  }
  list() {
    return this.db
      .prepare(
        "SELECT id,name,type,source,path,root,sharePath FROM archive_entries WHERE generation=? ORDER BY rowid",
      )
      .all(this.generation) as IndexedEntry[];
  }
  get(id: string) {
    return this.db
      .prepare(
        "SELECT id,name,type,source,path,root,sharePath FROM archive_entries WHERE generation=? AND id=?",
      )
      .get(this.generation, id) as IndexedEntry | undefined;
  }
  search(query: string, options: ArchiveSearchOptions): ArchiveEntry[] {
    const text = fold(query.trim().slice(0, 200));
    if (text.length < 2) return [];
    const offset = options.offset ?? 0,
      limit = options.limit ?? 15;
    const cap = Math.min(5000, Math.max(500, (offset + limit) * 3));
    const filters = ["generation=?"],
      args: string[] = [this.generation];
    if (options.type && options.type !== "all") {
      filters.push("type=?");
      args.push(options.type);
    }
    if (options.source && options.source !== "ALL") {
      filters.push("source=?");
      args.push(options.source);
    }
    const where = filters.join(" AND ");
    const words = text.match(/[\p{L}\p{N}]+/gu) ?? [];
    let rows: Candidate[] = [];
    if (words.length) {
      const expression = words
        .map((word) => '"' + word.replace(/"/g, '""') + '"*')
        .join(" AND ");
      rows = this.db
        .prepare(
          "SELECT archive_entries.* FROM archive_entries_fts JOIN archive_entries ON archive_entries.rowid=archive_entries_fts.rowid WHERE archive_entries_fts MATCH ? AND " +
            where +
            " ORDER BY bm25(archive_entries_fts),name LIMIT ?",
        )
        .all(expression, ...args, cap) as Candidate[];
    }
    if (
      rows.length < offset + limit &&
      !rows.some((row) => row.folded === text)
    ) {
      // Keep fuzzy spelling and substrings as a bounded fallback to prefix FTS.
      const pairs = [
        ...new Set(
          Array.from(text)
            .slice(0, 12)
            .map((letter, index, all) => letter + (all[index + 1] ?? ""))
            .filter((part) => part.length >= 2),
        ),
      ].slice(0, 10);
      const clauses = pairs.map(() => "folded LIKE ? ESCAPE '\\'");
      if (clauses.length) {
        const fallbackCap = Math.min(cap, 400);
        const more = this.db
          .prepare(
            "SELECT * FROM archive_entries WHERE " +
              where +
              " AND (" +
              clauses.join(" OR ") +
              ") ORDER BY ABS(length(folded)-?),name LIMIT ?",
          )
          .all(...args, ...pairs.map(like), text.length, fallbackCap) as Candidate[];
        const known = new Set(rows.map((row) => row.id));
        for (const row of more)
          if (!known.has(row.id)) {
            rows.push(row);
            known.add(row.id);
          }
      }
    }
    const ranked = new Fuse(rows, {
      keys: ["folded"],
      threshold: 0.3,
      ignoreLocation: true,
      minMatchCharLength: 2,
    }).search(text);
    return ranked
      .slice(offset, offset + limit)
      .map(({ item: { id, name, type, source, path: entryPath, root } }) => {
        let folder: string | undefined;
        if (type === "video" && entryPath && root) {
          const rel = path
            .relative(root, path.dirname(entryPath))
            .replace(/\\/g, "/")
            .replace(/^\/+|\/+$/g, "");
          if (rel && rel !== "." && !rel.startsWith("..")) {
            folder = rel;
          }
        }
        return folder ? { id, name, type, source, folder } : { id, name, type, source };
      });
  }
  close() {
    if (!this.supplied) this.db.close();
  }
}

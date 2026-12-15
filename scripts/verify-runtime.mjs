// Run in the final Linux image: mocked PDF tests cannot detect missing Poppler.
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { readPdfPages } from "../dist-server/server/archive-pdf.js";
import Database from "better-sqlite3";

const sqlite = new Database(":memory:");
try {
  sqlite.exec("CREATE VIRTUAL TABLE messages_search USING fts5(text, tokenize='trigram'); CREATE VIRTUAL TABLE archive_search USING fts5(name, tokenize='unicode61');");
  sqlite.prepare("INSERT INTO messages_search(text) VALUES(?)").run("проверка");
  if (!sqlite.prepare("SELECT 1 FROM messages_search WHERE messages_search MATCH ?").get('"овер"'))
    throw new Error("SQLite runtime check failed: FTS5 trigram search unavailable");
} finally { sqlite.close(); }

const dir = await fs.mkdtemp(path.join(os.tmpdir(), "jorik-pdf-smoke-"));
try {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >>",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  for (const [index, object] of objects.entries()) {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 4\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1))
    pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  const file = path.join(dir, "one page.pdf");
  await fs.writeFile(file, pdf, { mode: 0o600 });
  if ((await readPdfPages(file)) !== 1)
    throw new Error("PDF runtime check failed: expected one page");
  console.log("PDF runtime check passed: 1 page (production parser and limits)");
} finally {
  await fs.rm(dir, { recursive: true, force: true });
}

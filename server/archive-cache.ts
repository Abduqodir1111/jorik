import fs from "node:fs/promises";
import path from "node:path";

/** Delete only generated regular MP4 copies; originals and symlinks are never followed. */
export async function pruneArchiveCache(
  directory: string,
  protectedFiles: () => ReadonlySet<string>,
  high = 1.8 * 1024 ** 3,
  low = 1.4 * 1024 ** 3,
) {
  const files: { file: string; size: number; time: number }[] = [];
  for (const name of await fs.readdir(directory)) {
    if (!/^[a-f0-9]{64}\.chat\.mp4$/.test(name)) continue;
    const file = path.join(directory, name);
    const stat = await fs.lstat(file).catch(() => undefined);
    if (stat?.isFile() && !stat.isSymbolicLink())
      files.push({ file, size: stat.size, time: stat.mtimeMs });
  }
  let bytes = files.reduce((sum, file) => sum + file.size, 0);
  if (bytes <= high) return bytes;
  for (const file of files.sort((a, b) => a.time - b.time)) {
    if (bytes <= low) break;
    // Recheck immediately before unlink: new requests may have leased a file.
    if (protectedFiles().has(file.file)) continue;
    try {
      await fs.unlink(file.file);
      bytes -= file.size;
    } catch {
      /* A concurrent reader or cleanup may have moved it. */
    }
  }
  return bytes;
}

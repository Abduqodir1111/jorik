import {
  randomBytes,
  scryptSync,
  timingSafeEqual,
  createHash,
} from "node:crypto";
export function hashPassword(password: string) {
  const salt = randomBytes(16).toString("hex");
  return `${salt}:${scryptSync(password, salt, 64).toString("hex")}`;
}
export function checkPassword(password: string, hash: string) {
  const parts = hash.split(":");
  if (
    parts.length !== 2 ||
    !/^[0-9a-f]{32}$/i.test(parts[0]) ||
    !/^[0-9a-f]{128}$/i.test(parts[1])
  )
    return false;
  const [salt, key] = parts;
  return timingSafeEqual(
    Buffer.from(key, "hex"),
    scryptSync(password, salt, 64),
  );
}
export const hashToken = (s: string) =>
  createHash("sha256").update(s).digest("hex");

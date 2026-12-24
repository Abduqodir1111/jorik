const clock = new Intl.DateTimeFormat("ru", {
  hour: "2-digit",
  minute: "2-digit",
});
const calendar = new Intl.DateTimeFormat("ru", {
  day: "numeric",
  month: "long",
});
const pad2 = (n: number) => String(n).padStart(2, "0");
export const time = (value: string) => clock.format(new Date(value));
export const date = (value: string) => calendar.format(new Date(value));
export function conversationTime(value: string, now = new Date()): string {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  const hm = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  const sameYear = d.getFullYear() === now.getFullYear();
  if (
    sameYear &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate()
  ) {
    return hm;
  }
  const dm = `${pad2(d.getDate())}.${pad2(d.getMonth() + 1)}`;
  if (sameYear) return `${dm} ${hm}`;
  return `${dm}.${String(d.getFullYear()).slice(-2)} ${hm}`;
}

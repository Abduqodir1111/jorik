export function integerSetting(
  name: string,
  value: string | undefined,
  fallback: number,
  maximum = Number.MAX_SAFE_INTEGER,
) {
  if (value === undefined) return fallback;
  const number = Number(value);
  if (
    !/^\d+$/.test(value) ||
    !Number.isSafeInteger(number) ||
    number < 1 ||
    number > maximum
  )
    throw new Error(`${name}: ожидается целое число от 1 до ${maximum}`);
  return number;
}

export function publicBaseSetting(value: string | undefined) {
  if (!value) return "";
  try {
    const url = new URL(value);
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    )
      throw new Error();
    return value.replace(/\/$/, "");
  } catch {
    // Never include the supplied value: it could contain credentials.
    throw new Error(
      "PUBLIC_BASE_URL: ожидается адрес HTTP или HTTPS без учётных данных, query и fragment",
    );
  }
}

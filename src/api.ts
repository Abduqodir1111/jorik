export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export async function readJson<T = unknown>(response: Response): Promise<T> {
  const contentType = response.headers.get("content-type") || "";
  if (!/application\/(?:[\w.+-]*\+)?json/i.test(contentType))
    throw new ApiError(
      "Сервер временно недоступен. Повторите попытку.",
      response.status,
    );
  let value: unknown;
  try {
    value = await response.json();
  } catch {
    throw new ApiError(
      "Сервер вернул неполный ответ. Повторите попытку.",
      response.status,
    );
  }
  if (!response.ok) {
    const message =
      value &&
      typeof value === "object" &&
      "error" in value &&
      typeof value.error === "string"
        ? value.error
        : "Не удалось выполнить запрос.";
    throw new ApiError(message, response.status);
  }
  return value as T;
}

export async function api<T = unknown>(
  path: string,
  method = "GET",
  body?: unknown,
  signal?: AbortSignal,
  headers?: HeadersInit,
): Promise<T> {
  const merged = new Headers(headers);
  if (body !== undefined) merged.set("Content-Type", "application/json");
  return apiRequest<T>(path, {
    method,
    signal,
    headers: merged,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

export async function apiRequest<T = unknown>(
  path: string,
  init?: RequestInit,
) {
  let response: Response;
  try {
    response = await fetch("/api" + path, init);
  } catch (error) {
    if (init?.signal?.aborted) throw error;
    throw new ApiError("Нет соединения с сервером. Повторите попытку.", 0);
  }
  return readJson<T>(response);
}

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
  timeoutMs = 30000,
): Promise<T> {
  const merged = new Headers(headers);
  if (body !== undefined) merged.set("Content-Type", "application/json");
  return apiRequest<T>(
    path,
    {
      method,
      signal,
      headers: merged,
      body: body === undefined ? undefined : JSON.stringify(body),
    },
    timeoutMs,
  );
}

export async function apiRequest<T = unknown>(
  path: string,
  init?: RequestInit,
  timeoutMs = 30000,
) {
  const callerSignal = init?.signal ?? undefined;
  const controller = new AbortController();
  let timedOut = false;
  const onCallerAbort = () => controller.abort();
  if (callerSignal) {
    if (callerSignal.aborted) controller.abort();
    else callerSignal.addEventListener("abort", onCallerAbort, { once: true });
  }
  const timer =
    Number.isFinite(timeoutMs) && timeoutMs > 0
      ? setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, timeoutMs)
      : undefined;
  let response: Response;
  try {
    response = await fetch("/api" + path, { ...init, signal: controller.signal });
  } catch (error) {
    if (timedOut) {
      throw new ApiError(
        "Превышено время ожидания ответа сервера. Проверьте соединение.",
        0,
      );
    }
    if (callerSignal?.aborted) throw error;
    throw new ApiError("Нет соединения с сервером. Повторите попытку.", 0);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    callerSignal?.removeEventListener("abort", onCallerAbort);
  }
  return readJson<T>(response);
}

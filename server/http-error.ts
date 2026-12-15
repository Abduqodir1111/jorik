/** An expected, safe-to-display error at the application boundary. */
export class HttpError extends Error {
  constructor(
    message = "Не удалось выполнить запрос",
    public statusCode = 400,
  ) {
    super(message);
  }
}

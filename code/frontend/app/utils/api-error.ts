/** HTTP status of a failed `$fetch`/`$api` call, or null for network errors. */
export function getErrorStatus(error: unknown): number | null {
  if (error && typeof error === "object") {
    if ("statusCode" in error && typeof error.statusCode === "number") return error.statusCode;
    if ("status" in error && typeof error.status === "number") return error.status;
  }
  return null;
}

/** The `message` field of the backend error body, if any. */
export function getServerMessage(error: unknown): string | null {
  if (error && typeof error === "object" && "data" in error) {
    const data = error.data;
    if (data && typeof data === "object" && "message" in data && typeof data.message === "string") {
      return data.message;
    }
  }
  return null;
}

/** The machine-readable `code` of the backend error body, if any (for example `email_not_verified`). */
export function getErrorCode(error: unknown): string | null {
  if (error && typeof error === "object" && "data" in error) {
    const data = error.data;
    if (data && typeof data === "object" && "code" in data && typeof data.code === "string") return data.code;
  }
  return null;
}

/** The backend writes its messages for people in Russian; anything else (a proxy page, a stack trace) is not shown. */
const isReadableServerMessage = (message: string | null): message is string =>
  Boolean(message && message.length <= 300 && /[а-яё]/i.test(message));

/**
 * User-facing Russian message for an API error. `overrides` maps statuses to
 * context-specific text (e.g. 401 on login means wrong credentials).
 * Otherwise the backend's own explanation wins ("Папка с таким названием уже есть",
 * "Имя: не длиннее 50 символов"); a generic text by status is the last resort.
 */
export function getErrorMessage(
  error: unknown,
  overrides: Partial<Record<number, string>> = {},
): string {
  const status = getErrorStatus(error);
  // The backend words this one itself, and it is the same everywhere.
  if (getErrorCode(error) === "email_not_verified") return getServerMessage(error) ?? "Подтвердите почту.";
  if (status !== null && overrides[status]) return overrides[status];
  const server = getServerMessage(error);
  if (status !== null && isReadableServerMessage(server)) return server;

  switch (status) {
    case null:
      return "Нет связи с сервером. Проверьте подключение и попробуйте ещё раз.";
    case 400:
      return "Проверьте правильность введённых данных.";
    case 401:
      return "Сессия истекла. Войдите снова.";
    case 403:
      return "Недостаточно прав для этого действия.";
    case 404:
      return "Не найдено.";
    case 409:
      return "Данные уже изменились. Обновите страницу и попробуйте снова.";
    case 413:
      return "Файл слишком большой.";
    case 429:
      return "Слишком много попыток. Подождите немного и попробуйте снова.";
    case 502:
    case 503:
      return "Каталог временно недоступен. Попробуйте позже.";
    default:
      return "Что-то пошло не так. Попробуйте ещё раз.";
  }
}

import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from "@nestjs/common";
import type { Request, Response } from "express";
import { HttpError } from "./http-error.js";

/** Errors raised by Nest or the body parser carry English technical texts; people get a plain Russian one. */
const MESSAGES: Record<number, string> = {
  400: "Некорректный формат запроса",
  401: "Сессия истекла или недействительна. Войдите снова.",
  404: "Не найдено",
  413: "Слишком большой запрос",
};

// Requests that fail before a controller is matched have no access decorators.
// Keep the old public paths for those errors so private requests still get the login prompt.
const PUBLIC_PATH = /^\/api\/(?:user\/(?:register|login|[0-9a-f]{24}\/avatar)|auth\/(?:verify-email|forgot-password|reset-password|providers|oauth\/[a-z]{2,20}\/(?:start|finish))|auth-collage|version|changelog|sitemap|analytics\/events|dev\/outbox|share\/[^/]+\/[^/]+(?:\/image)?)$/i;
const GUEST_PATH = /^\/api\/(?:media\/[^/]+\/[^/]+|media\/showcases|media\/(?:movie|tv)\/[^/]+\/similar|home\/starter(?:\/picks)?|people\/[^/]+|reviews|likes\/[^/]+\/[^/]+|activity\/[0-9a-f]{24}\/comments|comments\/[0-9a-f]{24}\/replies)$/i;

const statusOf = (error: unknown): number => {
  if (error instanceof HttpException) return error.getStatus();
  // body-parser errors are plain objects with a `status`.
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === "number" && status >= 400 && status < 500 ? status : 500;
};

/** Every API error has the same shape: `{ message }`, plus `code` where the frontend reacts to it. */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  catch(error: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const request = http.getRequest<Request>();
    const response = http.getResponse<Response>();
    if (error instanceof HttpError) {
      response.status(error.status).json({ message: error.message, ...(error.code ? { code: error.code } : {}) });
      return;
    }
    const originalStatus = statusOf(error);
    const invalidJson = error instanceof HttpException && (error.cause as { type?: string } | undefined)?.type === "entity.parse.failed";
    const path = request.originalUrl.split("?", 1)[0] ?? "";
    const missingAccess = !request.headers.authorization &&
      /^\/api(?:\/|$)/i.test(path) && !PUBLIC_PATH.test(path) &&
      !(request.method === "GET" && GUEST_PATH.test(path));
    const status = missingAccess && (originalStatus === 404 || invalidJson) ? 401 : originalStatus;
    if (status >= 500) {
      this.logger.error(error instanceof Error ? error.stack : error);
      response.status(status).json({ message: "Ошибка на сервере. Попробуйте позже." });
      return;
    }
    response.status(status).json({ message: MESSAGES[status] ?? "Запрос не может быть выполнен" });
  }
}

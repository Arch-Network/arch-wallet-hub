import { STATUS_CODES } from "node:http";
import type { FastifyError, FastifyReply, FastifyRequest } from "fastify";
import { isTimeoutError, timeoutCodeOf } from "../errors/timeout.js";

/** What a 5xx answer says in place of the error's own text. */
export const SERVER_ERROR_MESSAGE = "The Hub could not complete the request";

/** What a Postgres invalid-text error says. The database message names the bad value. */
export const INVALID_INPUT_MESSAGE = "Invalid input";

/** Postgres `invalid_text_representation` (bad uuid, timestamp, enum, …). */
const PG_INVALID_TEXT = "22P02";

/**
 * True when `error` or a wrapped cause is Postgres 22P02. A non-UUID that
 * slips past a route schema used to surface as HTTP 500 and trip the
 * ServerErrors alarm.
 */
export function isPostgresInvalidText(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current && typeof current === "object"; depth++) {
    if ((current as { code?: unknown }).code === PG_INVALID_TEXT) return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

/**
 * The root error handler. A 4xx error (schema validation, an httpError from
 * @fastify/sensible, any error carrying a 4xx `statusCode`) goes on to
 * Fastify's default handler, so its body and logging stay as they were.
 *
 * Postgres 22P02 is client input the database rejected. It is answered 400
 * with a fixed message, and the database error is logged at warn.
 *
 * Any other 5xx message is internal: a Postgres error, a Turnkey error that
 * can name the user's email, an upstream URL. The client gets a fixed message
 * and the request id (also sent as the `x-request-id` header), and the full
 * error is logged under that id. An upstream timeout is a 504 with
 * `code: "TIMEOUT"`.
 */
export function hubErrorHandler(error: FastifyError, request: FastifyRequest, reply: FastifyReply) {
  const declared = error?.statusCode ?? (error as { status?: number } | undefined)?.status;
  const fallback = isTimeoutError(error) ? 504 : 500;
  const statusCode =
    reply.statusCode >= 400 ? reply.statusCode : typeof declared === "number" && declared >= 400 ? declared : fallback;

  // Sending an Error from a custom handler passes it to Fastify's default
  // error handler. Plain 4xx objects (such as @fastify/rate-limit's 429
  // payload) bypass that handler and serialize directly under reply.statusCode,
  // so set the status code explicitly before sending.
  if (statusCode < 500) return reply.code(statusCode).send(error);

  if (isPostgresInvalidText(error)) {
    request.log.warn({ req: request, err: error }, "rejected invalid database input");
    return reply.code(400).send({
      statusCode: 400,
      error: "Bad Request",
      message: INVALID_INPUT_MESSAGE,
      requestId: request.id,
    });
  }

  request.log.error({ req: request, res: reply, err: error }, error?.message ?? "request failed");
  return reply.code(statusCode).send({
    statusCode,
    error: STATUS_CODES[statusCode] ?? "Internal Server Error",
    message: SERVER_ERROR_MESSAGE,
    requestId: request.id,
    ...timeoutCodeOf(error),
  });
}

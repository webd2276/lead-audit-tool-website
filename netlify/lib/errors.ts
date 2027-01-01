export class AppError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;
  readonly expose: boolean;

  constructor(status: number, code: string, message: string, details?: unknown, expose = true) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.details = details;
    this.expose = expose;
  }
}

export const badRequest = (message: string, code = 'BAD_REQUEST', details?: unknown) =>
  new AppError(400, code, message, details);

export const unauthorized = (message = 'Authentication required', code = 'UNAUTHENTICATED') =>
  new AppError(401, code, message);

export const forbidden = (message = 'You do not have permission to perform this action', code = 'FORBIDDEN') =>
  new AppError(403, code, message);

export const notFound = (message = 'Resource not found', code = 'NOT_FOUND') =>
  new AppError(404, code, message);

export const conflict = (message: string, code = 'CONFLICT', details?: unknown) =>
  new AppError(409, code, message, details);

export const payloadTooLarge = (message = 'Request body is too large') =>
  new AppError(413, 'PAYLOAD_TOO_LARGE', message);

export const unprocessable = (message: string, code = 'UNPROCESSABLE', details?: unknown) =>
  new AppError(422, code, message, details);

export const tooManyRequests = (message: string, code = 'RATE_LIMITED', details?: unknown) =>
  new AppError(429, code, message, details);

export const configError = (message: string, code = 'NOT_CONFIGURED', details?: unknown) =>
  new AppError(503, code, message, details);

export const badGateway = (message: string, code = 'UPSTREAM_ERROR', details?: unknown) =>
  new AppError(502, code, message, details);

export function isAppError(error: unknown): error is AppError {
  return error instanceof AppError;
}

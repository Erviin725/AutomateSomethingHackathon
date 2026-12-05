// One error type for every expected failure. Routes turn it into the JSON shape from
// API_CONTRACT.md §1; tool routes turn 4xx business errors into HTTP 200 + ok:false.

export class ApiError extends Error {
  constructor(status, errorCode, message, extra = {}) {
    super(message);
    this.status = status;
    this.errorCode = errorCode;
    this.extra = extra;
  }

  toJSON() {
    return { ok: false, error_code: this.errorCode, message: this.message, ...this.extra };
  }
}

export const badRequest = (code, message, extra) => new ApiError(400, code, message, extra);
export const notFound = (message = 'Reservation not found.') => new ApiError(404, 'NOT_FOUND', message);
export const conflict = (code, message, extra) => new ApiError(409, code, message, extra);
export const unauthorized = (message = 'Unauthorized.') => new ApiError(401, 'UNAUTHORIZED', message);
export const dbUnavailable = () =>
  new ApiError(503, 'DB_UNAVAILABLE', 'The booking database is not reachable right now. Please try again in a moment.');

export class AppError extends Error {
  constructor(status, message, code = 'ERROR', details = undefined) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const asyncHandler = (fn) => (req, res, next) =>
  Promise.resolve(fn(req, res, next)).catch(next);

export const badRequest = (message, code = 'VALIDATION_ERROR', details) =>
  new AppError(400, message, code, details);
export const unauthorized = (message = 'Authentication required') =>
  new AppError(401, message, 'UNAUTHORIZED');
export const forbidden = (message = 'Insufficient permissions') =>
  new AppError(403, message, 'FORBIDDEN');
export const notFound = (message = 'Resource not found') =>
  new AppError(404, message, 'NOT_FOUND');
export const conflict = (message, code = 'CONFLICT') =>
  new AppError(409, message, code);

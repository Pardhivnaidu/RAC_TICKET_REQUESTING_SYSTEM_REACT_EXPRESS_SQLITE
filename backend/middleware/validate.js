import { badRequest } from '../utils/errors.js';

const isEmail = (v) => typeof v === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim());
const isPositiveInt = (v) => Number.isInteger(Number(v)) && Number(v) > 0;

export const rules = {
  name: (v) => typeof v === 'string' && v.trim().length >= 2 && v.trim().length <= 100,
  email: isEmail,
  password: (v) => typeof v === 'string' && v.length >= 8 && v.length <= 128,
  positiveInt: isPositiveInt,
  upiPin: (v) => typeof v === 'string' && /^\d{4}$|^\d{6}$/.test(v),
  idempotencyKey: (v) => typeof v === 'string' && v.trim().length >= 6 && v.trim().length <= 128,
};

/**
 * Declarative body validator: validateBody({ email: rules.email, ... })
 * Collects all field errors and returns a single 400 response.
 */
export function validateBody(schema) {
  return (req, _res, next) => {
    const errors = {};
    const body = req.body || {};
    for (const [field, predicate] of Object.entries(schema)) {
      if (!predicate(body[field])) {
        errors[field] = `Invalid ${field}`;
      }
    }
    if (Object.keys(errors).length) {
      return next(badRequest('Validation failed', 'VALIDATION_ERROR', errors));
    }
    return next();
  };
}

export function validatePositiveId(param = 'id') {
  return (req, _res, next) => {
    if (!isPositiveInt(req.params[param])) {
      return next(badRequest(`Invalid ${param}`));
    }
    return next();
  };
}

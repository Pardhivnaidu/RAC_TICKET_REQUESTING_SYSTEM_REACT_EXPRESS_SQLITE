import { forbidden, unauthorized } from '../utils/errors.js';

export function requireRole(...roles) {
  return (req, _res, next) => {
    if (!req.user) return next(unauthorized());
    if (!roles.includes(req.user.role)) {
      return next(forbidden(`This action requires one of: ${roles.join(', ')}`));
    }
    return next();
  };
}

export const requireCustomer = requireRole('CUSTOMER');
export const requireSupervisor = requireRole('SUPERVISOR');

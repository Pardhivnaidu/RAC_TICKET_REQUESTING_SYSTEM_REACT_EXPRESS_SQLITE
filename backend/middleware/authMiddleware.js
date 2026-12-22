import { getDb } from '../config/database.js';
import { findUserById } from '../models/userModel.js';
import { verifyToken } from '../utils/generateToken.js';
import { unauthorized } from '../utils/errors.js';

export const AUTH_COOKIE = 'rac_token';

export function authenticate(req, _res, next) {
  const token = req.cookies?.[AUTH_COOKIE];
  if (!token) return next(unauthorized('Please log in to continue'));

  try {
    const payload = verifyToken(token);
    const user = findUserById(getDb(), payload.sub);
    if (!user) return next(unauthorized('Account no longer exists'));
    if (user.status === 'SUSPENDED') return next(unauthorized('This account has been suspended'));
    req.user = user;
    req.auth = payload;
    return next();
  } catch (err) {
    return next(unauthorized('Invalid or expired session'));
  }
}

import bcrypt from 'bcryptjs';
import { getDb } from '../config/database.js';
import { createUser, findUserByEmail, toPublicUser } from '../models/userModel.js';
import { AUTH_COOKIE } from '../middleware/authMiddleware.js';
import { cookieOptions, generateToken } from '../utils/generateToken.js';
import { asyncHandler, conflict, unauthorized } from '../utils/errors.js';

export const register = asyncHandler(async (req, res) => {
  const db = getDb();
  const { name, email, password } = req.body;
  const normalizedEmail = email.trim().toLowerCase();

  if (findUserByEmail(db, normalizedEmail)) {
    throw conflict('An account with this email already exists', 'EMAIL_EXISTS');
  }

  const password_hash = await bcrypt.hash(password, 10);
  const user = createUser(db, { name: name.trim(), email: normalizedEmail, password_hash });
  const token = generateToken(user);
  res.cookie(AUTH_COOKIE, token, cookieOptions());
  res.status(201).json({ user: toPublicUser(user) });
});

export const login = asyncHandler(async (req, res) => {
  const db = getDb();
  const { email, password } = req.body;
  const user = findUserByEmail(db, email.trim().toLowerCase());
  if (!user || !(await bcrypt.compare(password, user.password_hash))) {
    throw unauthorized('Invalid email or password');
  }
  if (user.status === 'SUSPENDED') {
    throw unauthorized('This account has been suspended. Contact the supervisor.');
  }

  const token = generateToken(user);
  res.cookie(AUTH_COOKIE, token, cookieOptions());
  res.json({ user: toPublicUser(user) });
});

export const logout = (_req, res) => {
  const { maxAge: _maxAge, ...clearOptions } = cookieOptions();
  res.clearCookie(AUTH_COOKIE, clearOptions);
  res.json({ message: 'Logged out successfully' });
};

export const me = (req, res) => {
  res.json({ user: toPublicUser(req.user) });
};

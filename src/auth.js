import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { one } from './db.js';
import { APP_ENV, ENV, IS_PRODUCTION } from './env.js';

// Browsers share cookies between ports, so each environment needs its own name.
export const COOKIE = IS_PRODUCTION ? 'vardan_session' : `vardan_session_${APP_ENV}`;
const secret = () => {
  const s = process.env.JWT_SECRET;
  if (!s || s.length < 32) throw new Error(`JWT_SECRET is missing. Run "${ENV.setup}" first.`);
  return s;
};

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export const hash = (password) => bcrypt.hash(password, 11);
export const matches = (password, hashed) => bcrypt.compare(password, hashed);
export const makeToken = (user, expiresIn = '12h') => jwt.sign({ id: user.id, v: user.token_version }, secret(), { expiresIn });

export function checkPassword(password) {
  if (typeof password !== 'string' || password.length < 8) throw new HttpError(400, 'The password needs at least 8 characters.');
  if (Buffer.byteLength(password) > 72) throw new HttpError(400, 'The password is too long.');
  return password;
}

export function startSession(res, user) {
  res.cookie(COOKIE, makeToken(user), {
    httpOnly: true, sameSite: 'strict', secure: process.env.COOKIE_SECURE === 'true', maxAge: 12 * 3600 * 1000,
  });
}

export async function currentUser(req) {
  try {
    const { id, v } = jwt.verify(req.cookies[COOKIE] ?? '', secret(), { algorithms: ['HS256'] });
    return await one('SELECT id, username, name, role, token_version FROM users WHERE id = ? AND active = 1 AND token_version = ?', [id, v]);
  } catch (err) {
    if (err instanceof jwt.JsonWebTokenError) return undefined;
    throw err;
  }
}

export async function requireUser(req, res, next) {
  req.user = await currentUser(req);
  if (!req.user) throw new HttpError(401, 'Please sign in.');
  next();
}

export const allow = (...roles) => (req, res, next) => {
  if (!roles.includes(req.user.role)) throw new HttpError(403, 'Your account is not allowed to do this.');
  next();
};

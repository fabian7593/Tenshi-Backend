import bcrypt from 'bcrypt';
import { createHash, timingSafeEqual } from 'crypto';

/**
 * Hash a password using bcrypt with a specified number of salt rounds.
 * @param password {string} Plain-text password to be hashed.
 * @returns {Promise<string>} The hashed password.
 */
export const hashPassword = async (password: string): Promise<string> => {
  const saltRounds = 10; // Defines the cost factor for bcrypt
  return await bcrypt.hash(password, saltRounds); // Automatically generates a salt
};

/**
 * Verify a password against a hashed value.
 * @param password {string} The plain-text password.
 * @param hashedPassword {string} The stored hashed password.
 * @returns {Promise<boolean>} True if the password matches the hash, false otherwise.
 */
export const verifyPassword = async (password: string, hashedPassword: string): Promise<boolean> => {
  if (typeof password !== 'string' || typeof hashedPassword !== 'string' || hashedPassword === '') {
    return false;
  }
  return await bcrypt.compare(password, hashedPassword); // Compares plain password with hash
};

/**
 * A bcrypt hash of a random value, compared when the user does not exist, so a login
 * takes about the same time whether the account exists or not (no user enumeration by timing).
 */
const DUMMY_HASH = bcrypt.hashSync(`tenshi-dummy-${Date.now()}-${Math.random()}`, 10);

/** Spends the time of a password check without a real account. Always false. */
export const verifyPasswordAgainstDummy = async (password: string): Promise<false> => {
  await bcrypt.compare(String(password ?? ''), DUMMY_HASH);
  return false;
};

/**
 * Compares two secrets in constant time (API keys, stored tokens).
 * @returns {boolean} true when both are the same text.
 */
export const safeEqual = (a: string | null | undefined, b: string | null | undefined): boolean => {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  // Hash both so the lengths are equal and nothing leaks through the length check
  const hashA = createHash('sha256').update(a).digest();
  const hashB = createHash('sha256').update(b).digest();
  return timingSafeEqual(hashA, hashB) && a.length === b.length;
};

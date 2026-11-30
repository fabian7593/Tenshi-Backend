import NodeCache from 'node-cache';
import { createHash } from 'crypto';
import ConfigManager  from "tenshi/config/ConfigManager";
import { Database } from "tenshi/persistance/TypeORMConnection";
import { bumpStamp, refreshStamps, stampOf } from "tenshi/cache/VersionStamps";

/*
    Token revocation: logout (one token), one session (the claim "sid" of the tokens, table
    user_sessions), "close every session" and password reset (every token of an account signed
    before a moment).

    JWT.REVOCATION_STORE:
     - "database" (default): table tenshi_revoked_tokens (token hashes until they expire), the
       column users.sessions_valid_after and user_sessions.ended_at. Shared by every process of a
       cluster and kept across restarts. What a process read is reused for
       JWT.REVOCATION_CACHE_SECONDS (default 5), but every revocation also moves the version stamp
       "sessions" (tenshi/cache/VersionStamps.ts) and every authenticated request reads it (one
       small query): when it moved, the process forgets what it cached, so a revocation done in
       another process is seen at once by the whole cluster.
     - "memory": one process only (development, tests); lost on restart.

    The tokens themselves are never stored: only their SHA-256.
*/

/** The key of a token: a hash, so the blacklist never holds usable tokens. */
export function tokenHash(token: string): string {
    return createHash("sha256").update(normalizeToken(token)).digest("hex");
}

/**
 * The token without the "Bearer " prefix (any case) and spaces. A token blocked in one form
 * ("Bearer <token>") must also be blocked in the other ("<token>").
 *
 * @param {string} token - The Authorization header or the token itself.
 * @returns {string} The bare token.
 */
export function normalizeToken(token: string): string {
  return String(token ?? "").trim().replace(/^bearer\s+/i, "").trim();
}

/** Unix seconds now. */
function nowSeconds(): number {
    return Math.floor(Date.now() / 1000);
}

/** The `exp` of a token in Unix seconds (without verifying it), or null when it has none. */
function expiryOf(token: string): number | null {
  try {
    const payload = normalizeToken(token).split(".")[1];
    if (!payload) return null;
    const decoded = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    return typeof decoded.exp === "number" ? decoded.exp : null;
  } catch {
    return null;
  }
}

function defaultTtlSeconds(): number {
    const config = ConfigManager.getInstance().getConfig();
    return Math.max(convertToSeconds(config.JWT.MAIN_TOKEN.EXPIRE ?? ""), convertToSeconds(config.JWT.REFRESH_TOKEN.EXPIRE ?? ""));
}

function useDatabase(): boolean {
    return ConfigManager.getInstance().getConfig().JWT.REVOCATION_STORE !== "memory";
}

function cacheSeconds(): number {
    const value = Number(ConfigManager.getInstance().getConfig().JWT.REVOCATION_CACHE_SECONDS);
    return Number.isFinite(value) && value >= 0 ? value : 5;
}

// Revoked tokens are facts: once revoked, always revoked (kept until they expire)
const revoked = new NodeCache({ checkperiod: 120, useClones: false });
// "not revoked" answers of the database, reused for REVOCATION_CACHE_SECONDS
const notRevoked = new NodeCache({ checkperiod: 60, useClones: false });
// user id -> sessions_valid_after (Unix seconds, 0 = none), reused for REVOCATION_CACHE_SECONDS
// (memory store: kept as long as the longest token)
const validAfter = new NodeCache({ checkperiod: 60, useClones: false });
// Sessions that ended are facts too (kept as long as the longest token); open ones are reused
// for REVOCATION_CACHE_SECONDS while the stamp "sessions" does not move
const endedSessions = new NodeCache({ checkperiod: 120, useClones: false });
const openSessions = new NodeCache({ checkperiod: 60, useClones: false });
// The stamp "sessions" this process saw when it filled its caches (null: none read yet)
let seenSessionsStamp: number | null = null;

let lastPurge = 0;

/** The other processes forget what they cached about the sessions (database store only). */
async function announceRevocation(): Promise<void> {
    if (useDatabase()) {
        await bumpStamp("sessions");
    }
}

/**
 * Reads the stamp "sessions" (one small query): when another process revoked something since the
 * last read, what this process cached as "not revoked" is forgotten.
 */
async function followRevocationStamp(): Promise<void> {
    await refreshStamps();
    const stamp = stampOf("sessions");
    if (seenSessionsStamp !== null && stamp !== seenSessionsStamp) {
        notRevoked.flushAll();
        validAfter.flushAll();
        openSessions.flushAll();
    }
    seenSessionsStamp = stamp;
}

/** Deletes the revoked tokens that expired (at most once an hour per process, or when forced). */
export async function purgeExpiredRevocations(force: boolean = false): Promise<number> {
    if (!useDatabase()) return 0;
    if (!force && Date.now() - lastPurge < 3600_000) return 0;
    lastPurge = Date.now();
    const dataSource = await Database.getInstance();
    const result = await dataSource.query("DELETE FROM tenshi_revoked_tokens WHERE expires_at < ? LIMIT 5000", [nowSeconds()]);
    return Number(result?.affectedRows ?? 0);
}

/**
 * Blocks a given token. When a token is blocked, calls to the server will not
 * be allowed if the token is included in the request. It stays blocked until it expires.
 * @param {string} token - The token to block (with or without "Bearer ").
 * @param {string | number | null} userId - The account of the token (for the audit of the table).
 */
export async function blockToken(token: string, userId: string | number | null = null): Promise<void> {
  const hash = tokenHash(token);
  const expiresAt = expiryOf(token) ?? nowSeconds() + defaultTtlSeconds();
  const ttl = Math.max(1, expiresAt - nowSeconds());

  if (useDatabase()) {
      const dataSource = await Database.getInstance();
      await dataSource.query(
          "INSERT IGNORE INTO tenshi_revoked_tokens (token_hash, user_id, expires_at) VALUES (?, ?, ?)",
          [hash, userId === null || userId === undefined ? null : String(userId), expiresAt]);
      // Old rows go away from time to time (the JobScheduler job does it too)
      purgeExpiredRevocations().catch(() => undefined);
  }
  revoked.set(hash, true, ttl);
  notRevoked.del(hash);
  await announceRevocation();
}

/**
 * Remembers that the sessions [sessionIds] ended (their row in user_sessions was already closed):
 * their tokens are refused from now on, in this process at once and in the others at their next
 * request (the stamp "sessions" moves).
 */
export async function markSessionsEnded(sessionIds: string[]): Promise<void> {
  const ids = sessionIds.filter(id => typeof id === "string" && id !== "");
  if (ids.length === 0) return;
  for (const id of ids) {
      endedSessions.set(id, true, defaultTtlSeconds());
      openSessions.del(id);
  }
  await announceRevocation();
}


/**
 * Checks if the given token is blocked.
 * @param {string} token - The token to check (with or without "Bearer ").
 * @returns {Promise<boolean>} A promise that resolves to true if the token is blocked, false otherwise.
 */
export async function isTokenBlocked(token: string): Promise<boolean> {
  const hash = tokenHash(token);
  if (revoked.get(hash) === true) return true;
  if (!useDatabase()) return false;
  if (notRevoked.get(hash) === true) return false;

  const dataSource = await Database.getInstance();
  const rows = await dataSource.query(
      "SELECT expires_at FROM tenshi_revoked_tokens WHERE token_hash = ? AND expires_at > ? LIMIT 1", [hash, nowSeconds()]);
  return rememberRevocation(hash, rows?.[0]?.expires_at);
}

function rememberRevocation(hash: string, expiresAt: unknown): boolean {
  if (expiresAt !== undefined && expiresAt !== null) {
      revoked.set(hash, true, Math.max(1, Number(expiresAt) - nowSeconds()));
      return true;
  }
  if (cacheSeconds() > 0) notRevoked.set(hash, true, cacheSeconds());
  return false;
}


/**
 * Closes the sessions of [userId] signed before [validFromSeconds] (logout of every session,
 * password reset): their tokens, access and refresh, are refused from now on in every process.
 *
 * @param {string | number} userId - The account.
 * @param {number} validFromSeconds - Unix seconds: tokens signed from this second on stay valid.
 */
export async function closeSessionsSignedBefore(userId: string | number, validFromSeconds: number = nowSeconds()): Promise<void> {
  const key = String(userId);
  if (useDatabase()) {
      const dataSource = await Database.getInstance();
      // Never moves back (two resets at the same time keep the latest)
      await dataSource.query(
          "UPDATE users SET sessions_valid_after = GREATEST(COALESCE(sessions_valid_after, 0), ?) WHERE id = ?",
          [validFromSeconds, key]);
      validAfter.set(key, Math.max(validFromSeconds, validAfter.get<number>(key) ?? 0), Math.max(1, cacheSeconds()));
      await announceRevocation();
  } else {
      validAfter.set(key, Math.max(validFromSeconds, validAfter.get<number>(key) ?? 0), defaultTtlSeconds());
  }
}

/** sessions_valid_after of an account (0 when none), from the cache or the database. */
async function sessionsValidAfter(userId: string): Promise<number> {
  const cached = validAfter.get<number>(userId);
  if (cached !== undefined) return cached;
  if (!useDatabase()) return 0;

  const dataSource = await Database.getInstance();
  const rows = await dataSource.query("SELECT sessions_valid_after FROM users WHERE id = ? LIMIT 1", [userId]);
  const value = Number(rows?.[0]?.sessions_valid_after ?? 0) || 0;
  if (cacheSeconds() > 0) validAfter.set(userId, value, cacheSeconds());
  return value;
}

/**
 * Whether a token of [userId] signed at [issuedAtSeconds] (its `iat`) belongs to a closed session.
 */
export async function isSessionClosed(userId: unknown, issuedAtSeconds: unknown): Promise<boolean> {
  if (userId === undefined || userId === null || userId === "") return false;
  if (typeof issuedAtSeconds !== 'number') return false;
  const validFrom = await sessionsValidAfter(String(userId));
  return validFrom > 0 && issuedAtSeconds < validFrom;
}

/** What the database says about one token, its account and its session, read in one round trip. */
interface RevocationRow {
  revokedUntil: unknown;
  validAfter: number;
  /** The session of the token ended, or its row does not exist (null when the token has no session) */
  sessionClosed: boolean | null;
}

/**
 * Reads the three answers with one query (three primary key lookups), so an authenticated request
 * costs a single round trip to the database when nothing is cached.
 */
async function readRevocationRow(hash: string, userId: string, sessionId: string | null): Promise<RevocationRow> {
  const dataSource = await Database.getInstance();
  const rows = await dataSource.query(
      "SELECT (SELECT expires_at FROM tenshi_revoked_tokens WHERE token_hash = ? AND expires_at > ? LIMIT 1) AS revoked_until, " +
      "(SELECT sessions_valid_after FROM users WHERE id = ? LIMIT 1) AS valid_after, " +
      "(SELECT CASE WHEN ended_at IS NULL THEN 0 ELSE 1 END FROM user_sessions WHERE id = ? LIMIT 1) AS session_closed",
      [hash, nowSeconds(), userId === "" ? null : userId, sessionId]);
  const row = rows?.[0] ?? {};
  return {
      revokedUntil: row.revoked_until,
      validAfter: Number(row.valid_after ?? 0) || 0,
      // A token with a session whose row is gone is refused too (never trusted without its row)
      sessionClosed: sessionId === null ? null : Number(row.session_closed ?? 1) === 1,
  };
}

/**
 * The check of every authenticated request: the token was not logged out, its session (claim
 * "sid") was not closed, and the sessions of its user were not closed after it was signed — by this
 * process or by any other process of the cluster.
 */
export async function isAccessTokenRevoked(token: string, userId: unknown, issuedAtSeconds: unknown, sessionId?: unknown): Promise<boolean> {
  const hash = tokenHash(token);
  if (revoked.get(hash) === true) {
    return true;
  }
  const sid = typeof sessionId === "string" && sessionId !== "" ? sessionId : null;
  if (sid !== null && endedSessions.get(sid) === true) {
    return true;
  }

  if (!useDatabase()) {
    // Memory store: what this process knows
    return isSessionClosed(userId, issuedAtSeconds);
  }

  // A revocation done by another process empties what this one cached (one small query)
  await followRevocationStamp();

  const key = userId === undefined || userId === null ? "" : String(userId);
  const everythingCached = notRevoked.get(hash) === true &&
      (key === "" || validAfter.get(key) !== undefined) &&
      (sid === null || openSessions.get(sid) === true);
  if (everythingCached) {
    return isSessionClosed(userId, issuedAtSeconds);
  }

  const row = await readRevocationRow(hash, key, sid);
  if (rememberRevocation(hash, row.revokedUntil)) {
    return true;
  }
  if (row.sessionClosed === true) {
    endedSessions.set(sid as string, true, defaultTtlSeconds());
    return true;
  }
  if (cacheSeconds() > 0) {
    if (key !== "") validAfter.set(key, row.validAfter, cacheSeconds());
    if (sid !== null) openSessions.set(sid, true, cacheSeconds());
  }
  return typeof issuedAtSeconds === "number" && row.validAfter > 0 && issuedAtSeconds < row.validAfter;
}

/** Tests only: forget what this process cached (the database keeps its rows). */
export function clearTokenCacheForTests(): void {
  revoked.flushAll();
  notRevoked.flushAll();
  validAfter.flushAll();
  endedSessions.flushAll();
  openSessions.flushAll();
  seenSessionsStamp = null;
  lastPurge = 0;
}


/**
 * Converts a string in the format "Xs/m/h/d" to the equivalent number of seconds.
 * If the string does not match the expected format, returns 360 (i.e. 6 minutes).
 * @param {string} timeString - The string to convert.
 * @returns {number} The number of seconds corresponding to the input string.
 */
export function convertToSeconds(timeString: string): number {
    const regex = /^(\d+)([smhd])$/;
    const match = String(timeString ?? "").match(regex);

    if (!match) {
      // If the string does not match the expected format, return 360 (i.e. 6 minutes).
      return 360;
    }

    const value = parseInt(match[1], 10);
    const unit = match[2];

    // Convert the value to the equivalent number of seconds based on the unit.
    switch (unit) {
      case 's':
        // Seconds
        return value;
      case 'm':
        // Minutes
        return value * 60;
      case 'h':
        // Hours
        return value * 60 * 60;
      case 'd':
        // Days
        return value * 24 * 60 * 60;
      default:
        // If the unit is not recognized, return 360 (i.e. 6 minutes).
        return 360;
    }
  }

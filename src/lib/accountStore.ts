import { mkdir, readFile, rename, writeFile } from "fs/promises";
import os from "os";
import path from "path";
import { AuthenticatorAccount } from "./types";
import { DEFAULT_ACCOUNTS } from "./defaultAccounts";

export type StorageMode = "redis" | "file" | "tmp";

const REDIS_KEY = "otp_datadik:accounts_v1";
const PROJECT_DATA_DIR = path.join(process.cwd(), "data");
const TMP_DATA_DIR = path.join(os.tmpdir(), "otp-datadik-data");

// Serialize operations in-process to prevent concurrent read-modify-write races.
let writeQueue: Promise<void> = Promise.resolve();
let forceTmpFallback = Boolean(process.env.VERCEL);

function runSerialized<T>(task: () => Promise<T>): Promise<T> {
  const result = writeQueue.then(task, task);
  writeQueue = result.then(
    () => undefined,
    () => undefined
  );
  return result;
}

function getRedisConfig(): { url: string; token: string } | null {
  const url = (
    process.env.KV_REST_API_URL ||
    process.env.UPSTASH_REDIS_REST_URL ||
    ""
  ).trim();
  const token = (
    process.env.KV_REST_API_TOKEN ||
    process.env.UPSTASH_REDIS_REST_TOKEN ||
    ""
  ).trim();

  if (!url || !token) return null;
  return { url: url.replace(/\/+$/, ""), token };
}

export function getStorageMode(): StorageMode {
  if (getRedisConfig()) return "redis";
  return forceTmpFallback ? "tmp" : "file";
}

export function sanitizeAccount(
  input: Partial<AuthenticatorAccount>
): AuthenticatorAccount | null {
  const cleanSecret = String(input.secret || "")
    .replace(/[\s-]/g, "")
    .toUpperCase();
  const cleanAccount = String(input.account || "").trim();
  const cleanIssuer = String(input.issuer || "Google").trim() || "Google";

  if (!cleanAccount || cleanSecret.length < 8) {
    return null;
  }

  const digits =
    typeof input.digits === "number" && input.digits >= 6 && input.digits <= 8
      ? input.digits
      : 6;
  const period =
    typeof input.period === "number" && input.period >= 10 && input.period <= 120
      ? input.period
      : 30;

  return {
    id:
      typeof input.id === "string" && input.id.trim()
        ? input.id.trim()
        : `acc-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    issuer: cleanIssuer,
    account: cleanAccount,
    secret: cleanSecret,
    digits,
    period,
    color:
      typeof input.color === "string" && input.color.trim()
        ? input.color.trim()
        : "#1a73e8",
    icon:
      typeof input.icon === "string" && input.icon.trim()
        ? input.icon.trim()
        : undefined,
    createdAt:
      typeof input.createdAt === "number" && Number.isFinite(input.createdAt)
        ? input.createdAt
        : Date.now(),
    pinned: Boolean(input.pinned),
  };
}

function ensurePrimaryAccount(
  accounts: AuthenticatorAccount[]
): AuthenticatorAccount[] {
  const primary = DEFAULT_ACCOUNTS[0];
  const hasPrimary = accounts.some(
    (a) =>
      a.id === primary.id ||
      (a.secret === primary.secret && a.account === primary.account)
  );
  if (!hasPrimary) {
    return [primary, ...accounts];
  }
  return accounts;
}

function normalizeAccountsList(raw: unknown): AuthenticatorAccount[] {
  if (!Array.isArray(raw)) {
    throw new Error("Invalid accounts data format");
  }
  const valid = raw
    .map((item) => sanitizeAccount(item as Partial<AuthenticatorAccount>))
    .filter((item): item is AuthenticatorAccount => item !== null);
  return ensurePrimaryAccount(valid);
}

// --- Upstash Redis / Vercel KV REST backend ---

async function redisCommand<T = unknown>(
  config: { url: string; token: string },
  command: (string | number)[]
): Promise<T> {
  const res = await fetch(config.url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${config.token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(command),
    cache: "no-store",
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Redis REST error (${res.status}): ${text}`);
  }

  const data = (await res.json()) as { result?: T; error?: string };
  if (data.error) {
    throw new Error(`Redis command error: ${data.error}`);
  }
  return data.result as T;
}

async function readAccountsFromRedis(config: {
  url: string;
  token: string;
}): Promise<AuthenticatorAccount[]> {
  const raw = await redisCommand<string | null>(config, ["GET", REDIS_KEY]);
  if (!raw) {
    const seeded = [...DEFAULT_ACCOUNTS];
    await redisCommand(config, ["SET", REDIS_KEY, JSON.stringify(seeded)]);
    return seeded;
  }

  const parsed = JSON.parse(raw);
  const normalized = normalizeAccountsList(parsed);
  if (Array.isArray(parsed) && normalized.length !== parsed.length) {
    await redisCommand(config, ["SET", REDIS_KEY, JSON.stringify(normalized)]);
  }
  return normalized;
}

async function writeAccountsToRedis(
  config: { url: string; token: string },
  accounts: AuthenticatorAccount[]
): Promise<void> {
  await redisCommand(config, ["SET", REDIS_KEY, JSON.stringify(accounts)]);
}

// --- Local / /tmp filesystem backend ---

function isReadOnlyFsError(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException)?.code;
  return code === "EROFS" || code === "EACCES" || code === "EPERM";
}

function getActiveDataDir(): string {
  return forceTmpFallback ? TMP_DATA_DIR : PROJECT_DATA_DIR;
}

async function writeAccountsFile(accounts: AuthenticatorAccount[]): Promise<void> {
  const payload = JSON.stringify(accounts, null, 2);

  const attemptWrite = async (dir: string) => {
    await mkdir(dir, { recursive: true });
    const filePath = path.join(dir, "accounts.json");
    const tmpFile = `${filePath}.${process.pid}.${Date.now()}.tmp`;

    try {
      await writeFile(tmpFile, payload, "utf-8");
      await rename(tmpFile, filePath);
    } catch (renameErr) {
      if (isReadOnlyFsError(renameErr) && dir !== TMP_DATA_DIR) {
        throw renameErr;
      }
      await writeFile(filePath, payload, "utf-8");
    }
  };

  try {
    await attemptWrite(getActiveDataDir());
  } catch (err) {
    if (!forceTmpFallback && isReadOnlyFsError(err)) {
      forceTmpFallback = true;
      await attemptWrite(TMP_DATA_DIR);
      return;
    }
    throw err;
  }
}

async function readAccountsFromFile(): Promise<AuthenticatorAccount[]> {
  const filePath = path.join(getActiveDataDir(), "accounts.json");
  try {
    const raw = await readFile(filePath, "utf-8");
    const parsed = JSON.parse(raw);
    const normalized = normalizeAccountsList(parsed);
    if (Array.isArray(parsed) && normalized.length !== parsed.length) {
      await writeAccountsFile(normalized);
    }
    return normalized;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT") {
      const seeded = [...DEFAULT_ACCOUNTS];
      try {
        await writeAccountsFile(seeded);
      } catch (writeErr) {
        // Never crash GET even if filesystem write fails
        if (!isReadOnlyFsError(writeErr)) {
          throw writeErr;
        }
      }
      return seeded;
    }
    throw err;
  }
}

async function readAccountsUnsafe(): Promise<AuthenticatorAccount[]> {
  const redis = getRedisConfig();
  if (redis) {
    return readAccountsFromRedis(redis);
  }
  return readAccountsFromFile();
}

async function writeAccountsUnsafe(
  accounts: AuthenticatorAccount[]
): Promise<void> {
  const redis = getRedisConfig();
  if (redis) {
    await writeAccountsToRedis(redis, accounts);
    return;
  }
  await writeAccountsFile(accounts);
}

// --- Public API ---

export async function getAccounts(): Promise<{
  accounts: AuthenticatorAccount[];
  storageMode: StorageMode;
}> {
  return runSerialized(async () => {
    const accounts = await readAccountsUnsafe();
    return { accounts, storageMode: getStorageMode() };
  });
}

export async function addAccount(
  input: Partial<AuthenticatorAccount>
): Promise<{
  account: AuthenticatorAccount;
  accounts: AuthenticatorAccount[];
  storageMode: StorageMode;
}> {
  const sanitized = sanitizeAccount(input);
  if (!sanitized) {
    throw new Error(
      "Data akun tidak valid: pastikan nama akun dan secret Base32 terisi."
    );
  }

  return runSerialized(async () => {
    const current = await readAccountsUnsafe();
    const duplicate = current.find(
      (a) =>
        a.id === sanitized.id ||
        (a.secret === sanitized.secret &&
          a.account.toLowerCase() === sanitized.account.toLowerCase() &&
          a.issuer.toLowerCase() === sanitized.issuer.toLowerCase())
    );

    if (duplicate) {
      return {
        account: duplicate,
        accounts: current,
        storageMode: getStorageMode(),
      };
    }

    const updated = [sanitized, ...current];
    await writeAccountsUnsafe(updated);
    return {
      account: sanitized,
      accounts: updated,
      storageMode: getStorageMode(),
    };
  });
}

export async function deleteAccount(id: string): Promise<{
  accounts: AuthenticatorAccount[];
  storageMode: StorageMode;
}> {
  const cleanId = id.trim();
  if (!cleanId) {
    throw new Error("ID akun tidak valid.");
  }

  return runSerialized(async () => {
    const current = await readAccountsUnsafe();
    const target = current.find((a) => a.id === cleanId);
    if (!target) {
      return { accounts: current, storageMode: getStorageMode() };
    }
    if (target.pinned) {
      throw new Error("Akun utama (pinned) tidak dapat dihapus.");
    }

    const updated = current.filter((a) => a.id !== cleanId);
    const normalized = ensurePrimaryAccount(updated);
    await writeAccountsUnsafe(normalized);
    return { accounts: normalized, storageMode: getStorageMode() };
  });
}

export async function replaceAccounts(
  inputs: Partial<AuthenticatorAccount>[]
): Promise<{
  accounts: AuthenticatorAccount[];
  storageMode: StorageMode;
}> {
  const sanitized = inputs
    .map((item) => sanitizeAccount(item))
    .filter((item): item is AuthenticatorAccount => item !== null);

  if (sanitized.length === 0) {
    throw new Error("Daftar akun yang dipulihkan kosong atau tidak valid.");
  }

  const normalized = ensurePrimaryAccount(sanitized);

  return runSerialized(async () => {
    await writeAccountsUnsafe(normalized);
    return { accounts: normalized, storageMode: getStorageMode() };
  });
}

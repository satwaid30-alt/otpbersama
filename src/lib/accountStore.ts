import { mkdir, readFile, rename, writeFile } from "fs/promises";
import path from "path";
import { AuthenticatorAccount } from "./types";
import { DEFAULT_ACCOUNTS } from "./defaultAccounts";

const DATA_DIR = path.join(process.cwd(), "data");
const ACCOUNTS_FILE = path.join(DATA_DIR, "accounts.json");

// Serialize file writes in-process to prevent concurrent read-modify-write races.
let writeQueue: Promise<void> = Promise.resolve();

function runSerialized<T>(task: () => Promise<T>): Promise<T> {
  const result = writeQueue.then(task, task);
  writeQueue = result.then(
    () => undefined,
    () => undefined
  );
  return result;
}

export function sanitizeAccount(input: Partial<AuthenticatorAccount>): AuthenticatorAccount | null {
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
    color: typeof input.color === "string" && input.color.trim() ? input.color.trim() : "#1a73e8",
    icon: typeof input.icon === "string" && input.icon.trim() ? input.icon.trim() : undefined,
    createdAt: typeof input.createdAt === "number" && Number.isFinite(input.createdAt) ? input.createdAt : Date.now(),
    pinned: Boolean(input.pinned),
  };
}

function ensurePrimaryAccount(accounts: AuthenticatorAccount[]): AuthenticatorAccount[] {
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

async function writeAccountsFile(accounts: AuthenticatorAccount[]): Promise<void> {
  await mkdir(DATA_DIR, { recursive: true });
  const payload = JSON.stringify(accounts, null, 2);
  const tmpFile = `${ACCOUNTS_FILE}.${process.pid}.${Date.now()}.tmp`;

  try {
    await writeFile(tmpFile, payload, "utf-8");
    await rename(tmpFile, ACCOUNTS_FILE);
  } catch {
    // Fallback for Windows environments where rename over an existing file can briefly lock
    await writeFile(ACCOUNTS_FILE, payload, "utf-8");
  }
}

async function readAccountsUnsafe(): Promise<AuthenticatorAccount[]> {
  try {
    const raw = await readFile(ACCOUNTS_FILE, "utf-8");
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      throw new Error("Invalid accounts data format");
    }
    const valid = parsed
      .map((item) => sanitizeAccount(item))
      .filter((item): item is AuthenticatorAccount => item !== null);
    const normalized = ensurePrimaryAccount(valid);
    if (normalized.length !== valid.length) {
      await writeAccountsFile(normalized);
    }
    return normalized;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT") {
      const seeded = [...DEFAULT_ACCOUNTS];
      await writeAccountsFile(seeded);
      return seeded;
    }
    throw err;
  }
}

export async function getAccounts(): Promise<AuthenticatorAccount[]> {
  return runSerialized(() => readAccountsUnsafe());
}

export async function addAccount(
  input: Partial<AuthenticatorAccount>
): Promise<{ account: AuthenticatorAccount; accounts: AuthenticatorAccount[] }> {
  const sanitized = sanitizeAccount(input);
  if (!sanitized) {
    throw new Error("Data akun tidak valid: pastikan nama akun dan secret Base32 terisi.");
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
      return { account: duplicate, accounts: current };
    }

    const updated = [sanitized, ...current];
    await writeAccountsFile(updated);
    return { account: sanitized, accounts: updated };
  });
}

export async function deleteAccount(id: string): Promise<AuthenticatorAccount[]> {
  const cleanId = id.trim();
  if (!cleanId) {
    throw new Error("ID akun tidak valid.");
  }

  return runSerialized(async () => {
    const current = await readAccountsUnsafe();
    const target = current.find((a) => a.id === cleanId);
    if (!target) {
      return current;
    }
    if (target.pinned) {
      throw new Error("Akun utama (pinned) tidak dapat dihapus.");
    }

    const updated = current.filter((a) => a.id !== cleanId);
    const normalized = ensurePrimaryAccount(updated);
    await writeAccountsFile(normalized);
    return normalized;
  });
}

export async function replaceAccounts(
  inputs: Partial<AuthenticatorAccount>[]
): Promise<AuthenticatorAccount[]> {
  const sanitized = inputs
    .map((item) => sanitizeAccount(item))
    .filter((item): item is AuthenticatorAccount => item !== null);

  if (sanitized.length === 0) {
    throw new Error("Daftar akun yang dipulihkan kosong atau tidak valid.");
  }

  const normalized = ensurePrimaryAccount(sanitized);

  return runSerialized(async () => {
    await writeAccountsFile(normalized);
    return normalized;
  });
}

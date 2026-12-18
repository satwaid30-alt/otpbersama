"use client";

import React, { useState, useEffect, useMemo, useCallback } from "react";
import { AuthenticatorAccount, ThemeMode } from "../lib/types";
import { DEFAULT_ACCOUNTS } from "../lib/defaultAccounts";
import { AppHeader } from "../components/Header";
import { OtpCard } from "../components/OtpCard";
import { AddAccountModal } from "../components/AddAccountModal";
import { SecretDetailModal } from "../components/SecretDetailModal";
import { BackupModal } from "../components/BackupModal";
import { Toast } from "../components/Toast";
import { soundService } from "../lib/sound";

const STORAGE_KEY = "google_auth_accounts_v2"; // Local fallback cache
const MIGRATED_KEY = "google_auth_server_migrated_v1";
const THEME_KEY = "google_auth_theme_v1";
const SYNC_INTERVAL_MS = 5000;

// List of dummy IDs to cleanse
const DUMMY_IDS = new Set([
  "belajar-id-02",
  "google-workspace-03",
  "simpkb-04",
  "github-05",
  "cloudflare-06",
  "datadik-sso-01",
]);

export default function AuthenticatorApp() {
  const [accounts, setAccounts] = useState<AuthenticatorAccount[]>([]);
  const [isLoaded, setIsLoaded] = useState<boolean>(false);
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [theme, setTheme] = useState<ThemeMode>("dark");
  const [soundEnabled, setSoundEnabled] = useState<boolean>(true);

  // Time tracking state synced with real clock (initialized inside useEffect to prevent prerender warnings)
  const [timestamp, setTimestamp] = useState<number>(0);
  const [currentSecond, setCurrentSecond] = useState<number>(0);

  // Modals & Popups
  const [isAddModalOpen, setIsAddModalOpen] = useState<boolean>(false);
  const [isBackupModalOpen, setIsBackupModalOpen] = useState<boolean>(false);
  const [detailAccount, setDetailAccount] = useState<AuthenticatorAccount | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [hostUrl, setHostUrl] = useState<string>("http://10.10.10.138:3000");
  const [storageMode, setStorageMode] = useState<"redis" | "file" | "tmp" | null>(null);

  const cacheAccountsLocally = useCallback((nextAccounts: AuthenticatorAccount[]) => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(nextAccounts));
    } catch {
      // Ignore quota errors
    }
  }, []);

  const syncFromServer = useCallback(async (): Promise<AuthenticatorAccount[] | null> => {
    try {
      const res = await fetch("/api/accounts", { cache: "no-store" });
      if (!res.ok) return null;
      const data = await res.json();
      if (!Array.isArray(data?.accounts)) return null;

      const serverAccounts: AuthenticatorAccount[] = data.accounts;
      if (data?.storageMode) {
        setStorageMode(data.storageMode);
      }
      setAccounts((prev) => {
        if (JSON.stringify(prev) === JSON.stringify(serverAccounts)) {
          return prev;
        }
        return serverAccounts;
      });
      cacheAccountsLocally(serverAccounts);
      return serverAccounts;
    } catch {
      return null;
    }
  }, [cacheAccountsLocally]);

  // Load saved accounts from server (with one-time localStorage migration) & theme
  useEffect(() => {
    let active = true;

    const init = async () => {
      try {
        if (typeof window !== "undefined") {
          const origin = window.location.origin;
          setHostUrl(origin.includes("localhost") ? "http://10.10.10.138:3000" : origin);
        }

        const savedTheme = localStorage.getItem(THEME_KEY) as ThemeMode;
        if (savedTheme && active) {
          setTheme(savedTheme);
        }

        let serverAccounts = await syncFromServer();

        if (serverAccounts && !localStorage.getItem(MIGRATED_KEY)) {
          const rawLocal =
            localStorage.getItem(STORAGE_KEY) ||
            localStorage.getItem("google_auth_accounts_v1");

          if (rawLocal) {
            try {
              const parsedLocal: AuthenticatorAccount[] = JSON.parse(rawLocal);
              const extras = parsedLocal.filter(
                (localAcc) =>
                  !DUMMY_IDS.has(localAcc.id) &&
                  !serverAccounts!.some(
                    (srvAcc) =>
                      srvAcc.id === localAcc.id ||
                      (srvAcc.secret === localAcc.secret &&
                        srvAcc.account.toLowerCase() === localAcc.account.toLowerCase())
                  )
              );

              for (const extra of extras) {
                const postRes = await fetch("/api/accounts", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify(extra),
                });
                if (postRes.ok) {
                  const postData = await postRes.json();
                  if (Array.isArray(postData?.accounts)) {
                    serverAccounts = postData.accounts;
                  }
                }
              }

              if (active && serverAccounts) {
                setAccounts(serverAccounts);
                cacheAccountsLocally(serverAccounts);
              }
            } catch {
              // Ignore malformed legacy localStorage
            }
          }

          localStorage.setItem(MIGRATED_KEY, "1");
          localStorage.removeItem("google_auth_accounts_v1");
        }

        if (!serverAccounts && active) {
          // Offline/fallback read from localStorage
          const rawData =
            localStorage.getItem(STORAGE_KEY) ||
            localStorage.getItem("google_auth_accounts_v1");
          if (rawData) {
            const parsed: AuthenticatorAccount[] = JSON.parse(rawData);
            const cleanAccounts = parsed.filter((a) => !DUMMY_IDS.has(a.id));
            setAccounts(cleanAccounts.length > 0 ? cleanAccounts : DEFAULT_ACCOUNTS);
          } else {
            setAccounts(DEFAULT_ACCOUNTS);
          }
        }
      } catch {
        if (active) {
          setAccounts(DEFAULT_ACCOUNTS);
        }
      } finally {
        if (active) {
          setIsLoaded(true);
        }
      }
    };

    init();
    return () => {
      active = false;
    };
  }, [cacheAccountsLocally, syncFromServer]);

  // Periodically sync accounts from server so other devices stay up-to-date
  useEffect(() => {
    const handleVisibilityOrFocus = () => {
      if (document.visibilityState === "visible") {
        syncFromServer();
      }
    };

    const interval = setInterval(() => {
      if (document.visibilityState === "visible") {
        syncFromServer();
      }
    }, SYNC_INTERVAL_MS);

    window.addEventListener("focus", handleVisibilityOrFocus);
    document.addEventListener("visibilitychange", handleVisibilityOrFocus);

    return () => {
      clearInterval(interval);
      window.removeEventListener("focus", handleVisibilityOrFocus);
      document.removeEventListener("visibilitychange", handleVisibilityOrFocus);
    };
  }, [syncFromServer]);

  // Sync theme attribute to <html> tag
  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    localStorage.setItem(THEME_KEY, theme);
  }, [theme]);

  // Sync sound service
  useEffect(() => {
    soundService.enabled = soundEnabled;
  }, [soundEnabled]);

  // High precision clock updater for 30s TOTP countdown
  useEffect(() => {
    const updateTime = () => {
      const now = new Date();
      const nowMs = now.getTime();
      setTimestamp(nowMs);
      setCurrentSecond(Math.floor(nowMs / 1000) % 30);
    };

    updateTime();
    const timer = setInterval(updateTime, 500);
    return () => clearInterval(timer);
  }, []);

  // Filtered accounts based on search
  const filteredAccounts = useMemo(() => {
    if (!searchQuery.trim()) return accounts;
    const q = searchQuery.toLowerCase();
    return accounts.filter(
      (a) =>
        a.issuer.toLowerCase().includes(q) ||
        a.account.toLowerCase().includes(q)
    );
  }, [accounts, searchQuery]);

  const showToast = (msg: string) => {
    setToastMessage(msg);
    setTimeout(() => {
      setToastMessage((prev) => (prev === msg ? null : prev));
    }, 2800);
  };

  const handleAddAccount = async (newAcc: AuthenticatorAccount) => {
    const res = await fetch("/api/accounts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(newAcc),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data?.error || "Gagal menyimpan akun ke server.");
    }
    if (Array.isArray(data?.accounts)) {
      setAccounts(data.accounts);
      cacheAccountsLocally(data.accounts);
    }
  };

  const handleDeleteAccount = async (id: string, name: string) => {
    if (!confirm(`Hapus akun 2FA "${name}" untuk semua perangkat?`)) {
      return;
    }

    try {
      const res = await fetch(`/api/accounts/${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
      const data = await res.json();
      if (!res.ok) {
        showToast(data?.error || "Gagal menghapus akun dari server.");
        return;
      }
      if (Array.isArray(data?.accounts)) {
        setAccounts(data.accounts);
        cacheAccountsLocally(data.accounts);
      }
      showToast(`Akun "${name}" dihapus.`);
    } catch {
      showToast("Gagal terhubung ke server untuk menghapus akun.");
    }
  };

  const handleRestoreAccounts = async (restored: AuthenticatorAccount[]) => {
    const res = await fetch("/api/accounts", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ accounts: restored }),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data?.error || "Gagal memulihkan daftar akun ke server.");
    }
    if (Array.isArray(data?.accounts)) {
      setAccounts(data.accounts);
      cacheAccountsLocally(data.accounts);
    }
  };

  const handleToggleTheme = () => {
    setTheme((prev) => (prev === "dark" ? "light" : "dark"));
  };

  const handleToggleSound = () => {
    setSoundEnabled((prev) => !prev);
  };

  const handleShareTeam = () => {
    const shareUrl = hostUrl || (typeof window !== "undefined" ? window.location.origin : "");
    navigator.clipboard.writeText(shareUrl);
    soundService.playCopyChime();
    showToast(`Tautan tim disalin (${shareUrl})! Bagikan ke staf/rekan tim Anda.`);
  };

  return (
    <div>
      {/* Full Width Enterprise Header */}
      <AppHeader
        searchQuery={searchQuery}
        onSearchChange={setSearchQuery}
        theme={theme}
        onToggleTheme={handleToggleTheme}
        soundEnabled={soundEnabled}
        onToggleSound={handleToggleSound}
        onOpenAddModal={() => setIsAddModalOpen(true)}
        onOpenBackup={() => setIsBackupModalOpen(true)}
        onShareTeam={handleShareTeam}
      />

      {/* Main Responsive Dashboard View */}
      <main className="main-dashboard-container">
        {/* Multi-User Banner */}
        <section className="team-share-banner">
          <div className="banner-left">
            <span className="banner-badge">🌐 MULTI-USER AKTIF</span>
            <div>
              <div className="banner-text-main">
                Pusat Kode Otentikasi 2FA Siap Digunakan Bersama Rekan Tim
              </div>
              <div className="banner-text-sub">
                Rekan tim dapat membuka{" "}
                <code style={{ color: "var(--google-blue-dark)", fontWeight: 700 }}>
                  {hostUrl}
                </code>{" "}
                untuk melihat kode OTP verifikasi secara serentak dari laptop/ponsel masing-masing.
              </div>
              {storageMode === "tmp" && (
                <div
                  style={{
                    marginTop: 8,
                    padding: "8px 12px",
                    borderRadius: 10,
                    background: "rgba(245, 158, 11, 0.14)",
                    border: "1px solid rgba(245, 158, 11, 0.4)",
                    color: "var(--timer-warning)",
                    fontSize: "0.78rem",
                    fontWeight: 600,
                  }}
                >
                  ⚠️ Mode penyimpanan sementara (/tmp) aktif di Vercel. Hubungkan Upstash Redis / Vercel KV di Dashboard Vercel → Storage agar akun baru tersimpan permanen untuk semua perangkat.
                </div>
              )}
            </div>
          </div>

          <div className="banner-actions">
            <button className="btn-banner-action" onClick={handleShareTeam}>
              📋 Salin Link Tim
            </button>
          </div>
        </section>

        {/* Accounts Grid */}
        <section>
          {isLoaded && filteredAccounts.length === 0 ? (
            <div
              style={{
                padding: "80px 20px",
                textAlign: "center",
                color: "var(--text-secondary)",
                background: "var(--bg-card)",
                borderRadius: "20px",
                border: "1px solid var(--border-light)",
              }}
            >
              <p style={{ fontSize: "1.1rem", fontWeight: 600 }}>
                Tidak ada akun ditemukan
              </p>
              <p style={{ fontSize: "0.85rem", marginTop: 6 }}>
                Coba sesuaikan kata kunci pencarian atau klik tombol Tambah Akun di atas.
              </p>
            </div>
          ) : (
            <div className="accounts-grid">
              {filteredAccounts.map((account) => (
                <OtpCard
                  key={account.id}
                  account={account}
                  currentSecond={currentSecond}
                  timestamp={timestamp}
                  onCopy={(code, label) => showToast(`Kode ${code} disalin untuk ${label}`)}
                  onViewDetails={(acc) => setDetailAccount(acc)}
                  onDelete={handleDeleteAccount}
                />
              ))}
            </div>
          )}
        </section>
      </main>

      {/* Add Account Modal */}
      {isAddModalOpen && (
        <AddAccountModal
          isOpen={isAddModalOpen}
          onClose={() => setIsAddModalOpen(false)}
          onAddAccount={handleAddAccount}
          onToast={showToast}
        />
      )}

      {/* Secret & QR Code Detail Modal */}
      <SecretDetailModal
        account={detailAccount}
        onClose={() => setDetailAccount(null)}
        onToast={showToast}
      />

      {/* Backup & Restore Modal */}
      <BackupModal
        isOpen={isBackupModalOpen}
        accounts={accounts}
        onClose={() => setIsBackupModalOpen(false)}
        onRestore={handleRestoreAccounts}
        onToast={showToast}
      />

      {/* Toast Notification */}
      <Toast message={toastMessage} onClose={() => setToastMessage(null)} />
    </div>
  );
}

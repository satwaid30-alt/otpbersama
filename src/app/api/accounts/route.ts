import { connection, NextRequest } from "next/server";
import { addAccount, getAccounts, replaceAccounts } from "@/lib/accountStore";

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store, no-cache, must-revalidate",
};

export async function GET() {
  await connection();
  try {
    const accounts = await getAccounts();
    return Response.json({ accounts }, { headers: NO_STORE_HEADERS });
  } catch (error) {
    console.error("GET /api/accounts error:", error);
    return Response.json(
      { error: "Gagal memuat daftar akun dari server." },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const result = await addAccount(body ?? {});
    return Response.json(result, { status: 201, headers: NO_STORE_HEADERS });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Gagal menyimpan akun ke server.";
    const status = message.includes("tidak valid") ? 400 : 500;
    return Response.json({ error: message }, { status, headers: NO_STORE_HEADERS });
  }
}

export async function PUT(request: NextRequest) {
  try {
    const body = await request.json();
    if (!body || !Array.isArray(body.accounts)) {
      return Response.json(
        { error: "Format payload harus berupa { accounts: [...] }." },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    const accounts = await replaceAccounts(body.accounts);
    return Response.json({ accounts }, { headers: NO_STORE_HEADERS });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Gagal memulihkan daftar akun.";
    const status = message.includes("tidak valid") || message.includes("kosong") ? 400 : 500;
    return Response.json({ error: message }, { status, headers: NO_STORE_HEADERS });
  }
}

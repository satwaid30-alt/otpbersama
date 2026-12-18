import { NextRequest } from "next/server";
import { deleteAccount } from "@/lib/accountStore";

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store, no-cache, must-revalidate",
};

export async function DELETE(
  _request: NextRequest,
  ctx: RouteContext<"/api/accounts/[id]">
) {
  try {
    const { id } = await ctx.params;
    const accounts = await deleteAccount(decodeURIComponent(id));
    return Response.json({ accounts }, { headers: NO_STORE_HEADERS });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Gagal menghapus akun dari server.";
    const status = message.includes("tidak dapat dihapus") ? 403 : 400;
    return Response.json({ error: message }, { status, headers: NO_STORE_HEADERS });
  }
}

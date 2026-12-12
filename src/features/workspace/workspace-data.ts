import type { AppsScriptClient } from "@/lib/api/apps-script";
import type { RepairRecord } from "@/contracts/domain";
import { errorCode, isUnauthenticated, mapDashboard, mapRepair, type WorkspaceState } from "./workspace-model";

const PAGE_SIZE = 100;
const MAX_PAGES = 10;

/** Read every authorized page of repairs. Malformed rows are skipped and counted, never invented. */
export async function loadRepairs(client: AppsScriptClient): Promise<{ repairs: RepairRecord[]; skipped: number; truncated: boolean }> {
  const repairs: RepairRecord[] = [];
  let skipped = 0;
  let offset = 0;
  for (let page = 0; page < MAX_PAGES; page++) {
    const result = await client.call<{ items?: unknown; next_offset?: unknown }>("repairs.list", { offset, limit: PAGE_SIZE });
    const items = Array.isArray(result?.items) ? result.items : [];
    for (const item of items) {
      const mapped = mapRepair(item);
      if (mapped) repairs.push(mapped); else skipped++;
    }
    if (typeof result?.next_offset !== "number") return { repairs, skipped, truncated: false };
    offset = result.next_offset;
  }
  return { repairs, skipped, truncated: true };
}

/** Load the dashboard and every authorized page of repairs; an expired session returns to sign-in. */
export async function loadWorkspace(client: AppsScriptClient): Promise<WorkspaceState> {
  try {
    const dashboard = mapDashboard(await client.call<unknown>("dashboard.get"));
    if (!dashboard) return { status: "error", code: "INVALID_RESPONSE" };
    const { repairs, skipped, truncated } = await loadRepairs(client);
    return { status: "ready", repairs, dashboard, skipped, truncated };
  } catch (error) {
    if (isUnauthenticated(error)) return { status: "signed-out" };
    return { status: "error", code: errorCode(error) };
  }
}

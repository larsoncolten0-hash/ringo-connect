import { getDeliveryMonitor } from "@/lib/music/delivery/monitor";
import AdminMusicDeliveriesView from "@/components/admin/AdminMusicDeliveriesView";

// Same reason as every admin page: navigating back must not show a stale snapshot. The /admin layout is the role gate.
export const dynamic = "force-dynamic";

export default async function AdminMusicDeliveriesPage() {
  const monitor = await getDeliveryMonitor();
  return <AdminMusicDeliveriesView monitor={monitor} />;
}

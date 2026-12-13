import { requireShopProfile } from "@/lib/shopAuth";
import ShopTabs from "@/components/shop/ShopTabs";
import ShopSettingsCard from "@/components/shop/ShopSettingsCard";
import { profileHasCategory } from "@/lib/categories";

export const dynamic = "force-dynamic";

// Seller Shop section (product orders, fulfillment, earnings). Owner only, like Music - see shopAuth.ts.
export default async function ShopDashboardLayout({ children }: { children: React.ReactNode }) {
  const { profile } = await requireShopProfile();

  return (
    <div className="max-w-5xl">
      {profileHasCategory(profile, "music_entertainment") && <ShopSettingsCard username={profile.username} initialName={profile.shop_name ?? null} />}
      <ShopTabs />
      <div className="mt-5">{children}</div>
    </div>
  );
}

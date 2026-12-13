import { createClient } from "@/lib/supabase/server";
import { redirect } from "next/navigation";
import DashboardShell from "@/components/dashboard/DashboardShell";
import { profileHasCategory, profileHasTicketing } from "@/lib/categories";
import { getBrandingSettings } from "@/lib/branding";
import { listUserOrganizations, pickActiveOrganization } from "@/lib/team/access";
import { ASSOCIATION_PUBLIC } from "@/lib/association/publicVisibility";
import { getAssociationNavAccess } from "@/lib/association/access";
import { displayShopName } from "@/lib/shopName";
import { shopIsVisibleFor } from "@/lib/shopAuth";
import { documentsNavVisible } from "@/lib/documents/access";
import { inventoryNavVisible } from "@/lib/inventory/access";
import { reportsNavVisible } from "@/lib/reports/access";
import { customersNavVisible } from "@/lib/customers/access";
import { inboxNavVisible } from "@/lib/inbox/access";
import { staffInboxNavVisible } from "@/lib/inbox/actor";
import { salesNavVisible } from "@/lib/sales/access";
import { toolkitLockForNav, type ToolkitLock } from "@/lib/toolkitLock";
import { getLoyaltyOptions } from "@/lib/loyalty/categories";
import { getSubscriptionReminderSettings, getSubscriptionBannerState } from "@/lib/subscriptionReminderSettings";
import { countHidden } from "@/lib/planEntitlements";
import { getAffiliateSettings } from "@/lib/affiliateSettings";
import { getReferralPromo } from "@/lib/referralPromo";

// Per-creator PWA installability (manifest link, iOS home-screen name/
// icon, theme color) for the whole /dashboard/** tree — see
// src/lib/dashboardMetadata.ts.
export { generateMetadata, generateViewport } from "@/lib/dashboardMetadata";

// See src/app/admin/settings/page.tsx for why this matters — this layout
// is what feeds the sidebar's plan badge, so a stale cache here could
// keep showing "Free" right after an upgrade.
export const dynamic = "force-dynamic";

export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) redirect("/auth/login");

  const { data: userRow } = await supabase
    .from("users")
    .select("email, role, can_approve_requests, plan_expires_at, payment_provider, plans(name, max_links, max_products), onboarding_completed_at, onboarding_dismissed_at, affiliate_suspended")
    .eq("id", user.id)
    .single();

  // The "active organization" (see src/lib/team/access.ts) drives every
  // category/branding decision below — it's the user's own profile when
  // they own one (unchanged from before Team & Organization Management
  // existed), or whichever organization they're an active staff member of
  // and have switched into otherwise. A brand-new account always has its
  // own profile (the signup trigger creates one), so `orgs` is only ever
  // empty in a genuinely broken account state.
  const [orgs, branding, reminderSettings] = await Promise.all([
    listUserOrganizations(user.id),
    getBrandingSettings(),
    getSubscriptionReminderSettings(),
  ]);
  // Persistent "renew soon" banner — the signed-in person's OWN billing
  // state, independent of whichever organization is currently active
  // (staff acting inside someone else's business has nothing to renew
  // here; only an owner's own account ever carries plan_expires_at).
  const subscriptionBanner = getSubscriptionBannerState(
    { planExpiresAt: userRow?.plan_expires_at ?? null, paymentProvider: userRow?.payment_provider ?? null },
    reminderSettings
  );
  const active = pickActiveOrganization(orgs);
  const profile = active?.profile ?? null;
  // The signed-in person's OWN profile, independent of whichever
  // organization is currently active — every account has exactly one (the
  // signup trigger guarantees it), so `orgs` always has an isOwner entry
  // for it regardless of how many other organizations they're staff at.
  // Needed for AvatarMenu's "show my role on my profile" toggle below: that
  // preference belongs to the person, not to whichever business's
  // workspace they happen to be viewing right now.
  const ownProfile = orgs.find((o) => o.isOwner)?.profile ?? null;

  const planName = (userRow?.plans as any)?.name ?? "free";
  // Acting inside someone else's organization (not the owner) — this is
  // what DashboardShell uses to show the "which business am I working for"
  // banner (see the product spec's "WHO AM I? WHICH BUSINESS?" section).
  // An owner never sees it: for them there's no ambiguity, the business IS
  // their own account.
  const isActingAsStaff = !!active && !active.isOwner;
  // plan_expires_at lives on the signed-in person's OWN account — it's
  // meaningless while acting as staff inside someone else's organization
  // (there's nothing of theirs to renew from that context), so the banner
  // only ever shows for an owner looking at their own account/business.
  // Subscription controls access, never data retention (see planEntitlements.ts): when a downgrade
  // (by expiry, self-service, or an admin change) leaves the owner with more links/products than
  // their CURRENT plan shows publicly, nothing was deleted — surface that plainly here rather than
  // let the dashboard look broken with no explanation. Only ever computed for the owner's own
  // account, same scope as the time-based banner above, and only when there's nothing more urgent
  // (an active expiring-soon/grace-period banner) already showing.
  let contentHiddenBanner: { hiddenLinksCount: number; hiddenProductsCount: number } | null = null;
  if (!isActingAsStaff && ownProfile && !subscriptionBanner) {
    const ownerPlan = userRow?.plans as any;
    const [{ count: linksCount }, { count: productsCount }] = await Promise.all([
      supabase.from("links").select("id", { count: "exact", head: true }).eq("profile_id", ownProfile.id),
      supabase.from("products").select("id", { count: "exact", head: true }).eq("profile_id", ownProfile.id),
    ]);
    const hiddenLinksCount = countHidden(linksCount ?? 0, ownerPlan?.max_links ?? null);
    const hiddenProductsCount = countHidden(productsCount ?? 0, ownerPlan?.max_products ?? null);
    if (hiddenLinksCount > 0 || hiddenProductsCount > 0) {
      contentHiddenBanner = { hiddenLinksCount, hiddenProductsCount };
    }
  }
  const visibleSubscriptionBanner = isActingAsStaff
    ? null
    : subscriptionBanner
    ? subscriptionBanner
    : contentHiddenBanner
    ? { state: "content_hidden" as const, ...contentHiddenBanner }
    : null;
  // Team nav only ever shows for an Enterprise-plan organization (see
  // 2026-10-02_team_plan_gate.sql) — a Personal-plan owner never sees it,
  // even though they're the owner, and hiding it here is only the UX
  // half: /dashboard/team's own layout and every /api/team/* route
  // enforce the exact same two conditions server-side.
  const canManageTeam = !!active && active.teamEnabled && (active.isOwner || active.permissions.includes("staff.view"));
  // Church workspace (people, groups, leadership): the ACTIVE organization is a Churches & Ministries one and the viewer owns it or is a team member holding a church permission. Only a UX
  // gate: /dashboard/church/** and /api/church/** resolve the church and the permissions on the server, and the database decides what is read or written.
  const hasChurch = profileHasCategory(profile, "church_ministries") && !!active && (active.isOwner || (active.teamEnabled && active.permissions.some((p) => String(p).startsWith("church."))));
  // Association Program — entirely independent of Team's active-organization
  // concept (an Association Owner is just the normal profile owner; a
  // Partner is a totally separate relationship — see the migration's own
  // header). Always resolved against the signed-in person's OWN profile,
  // never whichever organization Team has switched into.
  const canManageAssociationP: PromiseLike<boolean> = ASSOCIATION_PUBLIC && ownProfile ? getAssociationNavAccess(user.id, ownProfile.id) : Promise.resolve(false);

  // Ringo Loyalty — available on every plan (no plan gate). Shown when the active organization's
  // category offers loyalty AND the viewer is its owner or holds a loyalty permission. Only a UX
  // gate: /dashboard/loyalty/** and /api/loyalty/** each re-check on the server.
  const canUseLoyalty =
    !!active &&
    getLoyaltyOptions(active.profile).availability !== "hidden" &&
    (active.isOwner || active.permissions.includes("loyalty.scan") || active.permissions.includes("loyalty.manage"));

  // Onboarding tour — gated on the signed-in person's own account state
  // (never completed AND never dismissed), and never shown while acting as
  // staff inside someone else's organization: the tour is about setting up
  // YOUR OWN page, which has nothing to do with whichever business's
  // workspace is currently active. Same "staff never sees this" reasoning
  // as visibleSubscriptionBanner above.
  const showOnboardingTour = !isActingAsStaff && !userRow?.onboarding_completed_at && !userRow?.onboarding_dismissed_at;

  // Seller Shop nav entry: the viewer's OWN profile only (owner-only, like Music). Hidden while platform
  // commerce is off unless the profile already has orders. Any failure just hides the entry.
  const hasShopP: PromiseLike<boolean> = !isActingAsStaff && ownProfile ? shopIsVisibleFor(supabase, ownProfile) : Promise.resolve(false);

  // Business Toolkit invoices nav entry: the viewer's OWN profile only (owner-only), entitled plan + category, and only once the Phase 2
  // tables exist. Any failure just hides the entry. UX only: /dashboard/documents/** and /api/documents/** enforce access themselves.
  const hasDocumentsP: PromiseLike<boolean> = !isActingAsStaff && ownProfile ? documentsNavVisible({ userId: user.id, profile: ownProfile }) : Promise.resolve(false);

  // Business Toolkit inventory nav entry: same owner-only gate and "tables exist" rule as Invoices. UX only; /api/inventory/** and the database enforce access.
  const hasInventoryP: PromiseLike<boolean> = !isActingAsStaff && ownProfile ? inventoryNavVisible({ userId: user.id, profile: ownProfile }) : Promise.resolve(false);

  // Business Toolkit reports nav entry: same owner-only gate as Invoices and Inventory. UX only; /api/reports/** and the database enforce access.
  const hasReportsP: PromiseLike<boolean> = !isActingAsStaff && ownProfile ? reportsNavVisible({ userId: user.id, profile: ownProfile }) : Promise.resolve(false);

  // Business Toolkit customers nav entry: same owner-only gate, shown once the Phase 3 contact table exists. UX only; /api/customers/** and the database enforce access.
  const hasCustomersP: PromiseLike<boolean> = !isActingAsStaff && ownProfile ? customersNavVisible({ userId: user.id, profile: ownProfile }) : Promise.resolve(false);

  // Inbox nav entry (WhatsApp, read-only): the owner's OWN profile, and only when it has a WhatsApp account. UX only; /dashboard/inbox/** and the database enforce access.
  const hasInboxP: PromiseLike<boolean> = !isActingAsStaff && ownProfile ? inboxNavVisible({ supabase, profileId: ownProfile.id }) : Promise.resolve(false);

  // Inbox nav entry for a TEAM MEMBER: only when they belong to an organization on a Team-enabled plan, and the database confirms an active role with
  // inbox.view in an organization that has WhatsApp. UX only: /dashboard/inbox/**, the routes and the database enforce access themselves.
  const hasStaffInboxP: PromiseLike<boolean> = orgs.some((o) => !o.isOwner && o.teamEnabled) ? staffInboxNavVisible(user.id) : Promise.resolve(false);

  // Business Toolkit Record Sale nav entry: same owner-only gate as Invoices, and only once the database function sale_record exists. UX only; /api/sales and the database enforce access.
  const hasSalesP: PromiseLike<boolean> = !isActingAsStaff && ownProfile ? salesNavVisible({ userId: user.id, profile: ownProfile }) : Promise.resolve(false);

  // The same business tools on a plan WITHOUT the toolkit (Free): shown in the menu locked, so an owner can see what Ringo offers and why to upgrade. Entitled
  // category + owner only (never staff); costs no database call outside an entitled category. The pages render an upgrade screen, never the tool.
  const toolkitLockP: PromiseLike<ToolkitLock> = !isActingAsStaff && ownProfile ? toolkitLockForNav({ userId: user.id, profile: ownProfile }) : Promise.resolve({ locked: false, inventoryLocked: false, unavailable: null, inventoryUnavailable: false } as ToolkitLock);

  // Ambassador Program — whether the signed-in person (not the active
  // organization) has their own ambassador_profiles row. RLS already
  // permits reading one's own row via the session client, so no admin
  // client is needed here. Safe to run before the Ambassador migrations
  // exist: a query against a not-yet-created table resolves with data:
  // null rather than throwing, so isAmbassador just stays false.
  const ambassadorProfileQ = supabase.from("ambassador_profiles").select("id").eq("user_id", user.id).maybeSingle();
  const ambassadorTeamQ = supabase.from("ambassador_teams").select("id").eq("team_leader_user_id", user.id).maybeSingle();

  // Referral banner: quotes the LIVE affiliate rate only while the existing Affiliate program is on
  // and this account isn't suspended from it. A settings-read failure just hides the banner.
  const affiliateSettingsP = getAffiliateSettings().then((v) => v, () => null);

  // Everything above that only reads (the menu entries, the lock state, the ambassador rows and the affiliate settings) was awaited one after another:
  // about twenty database round trips in a row on every dashboard load and every editor save's refresh. They are independent reads, each already
  // handles its own failure (a failed read just hides that entry), so they are started together and awaited once. Same conditions, same fallbacks.
  const [
    canManageAssociation, hasShop, hasDocuments, hasInventory, hasReports, hasCustomers, hasInbox, hasStaffInbox, hasSales, toolkitLock,
    { data: ambassadorProfile }, { data: ambassadorTeam }, affiliateSettings,
  ] = await Promise.all([
    canManageAssociationP, hasShopP, hasDocumentsP, hasInventoryP, hasReportsP, hasCustomersP, hasInboxP, hasStaffInboxP, hasSalesP, toolkitLockP,
    ambassadorProfileQ, ambassadorTeamQ, affiliateSettingsP,
  ]);
  const isAmbassador = !!ambassadorProfile;
  const isTeamLeader = !!ambassadorTeam;

  let referralPromo = null as ReturnType<typeof getReferralPromo>;
  try {
    if (affiliateSettings) {
      referralPromo = getReferralPromo({
        isActingAsStaff,
        affiliateEnabled: affiliateSettings.affiliateEnabled,
        affiliateSuspended: !!userRow?.affiliate_suspended,
        commissionRate: affiliateSettings.affiliateCommissionRate,
      });
    }
  } catch {
    referralPromo = null;
  }

  return (
    <DashboardShell
      userId={user.id}
      referralPromoRatePct={referralPromo?.ratePct ?? null}
      email={userRow?.email ?? user.email ?? ""}
      username={profile?.username ?? "you"}
      avatarUrl={profile?.avatar_url}
      planName={planName}
      isFreePlan={planName === "free"}
      isVerified={!!profile?.verified}
      canApproveRequests={userRow?.role === "admin" || !!userRow?.can_approve_requests}
      isRestaurant={profileHasCategory(profile, "restaurant_food")}
      isMusic={profileHasCategory(profile, "music_entertainment")}
      hasTicketing={profileHasTicketing(profile)}
      hasShop={hasShop}
      shopName={profileHasCategory(profile, "music_entertainment") ? displayShopName(profile) : undefined}
      hasDocuments={hasDocuments}
      hasInventory={hasInventory}
      hasReports={hasReports}
      hasSales={hasSales}
      lockedToolkit={toolkitLock.locked}
      lockedInventory={toolkitLock.inventoryLocked}
      unavailableToolkit={!!toolkitLock.unavailable}
      unavailableInventory={toolkitLock.inventoryUnavailable || !!toolkitLock.unavailable}
      hasCustomers={hasCustomers}
      hasInbox={hasInbox}
      hasStaffInbox={hasStaffInbox}
      hasChurch={hasChurch}
      canManageTeam={canManageTeam}
      canManageAssociation={canManageAssociation}
      canUseLoyalty={canUseLoyalty}
      isAmbassador={isAmbassador}
      isTeamLeader={isTeamLeader}
      organization={
        active
          ? {
              profileId: active.profile.id,
              name: active.profile.name || active.profile.username,
              roleName: active.roleName,
              isStaff: isActingAsStaff,
            }
          : null
      }
      organizations={orgs.map((o) => ({
        profileId: o.profile.id,
        name: o.profile.name || o.profile.username,
        isOwner: o.isOwner,
        roleName: o.roleName,
        // An owned profile that isn't itself an Enterprise business reads
        // as "Personal" in the switcher (see the product spec's own
        // example: "Personal Ringo → Personal") rather than showing its
        // profile name — it's just the person's individual account, not a
        // business workspace they manage a team for.
        teamEnabled: o.teamEnabled,
      }))}
      appName={branding.appName}
      logoUrl={branding.logoUrl}
      ownProfileId={ownProfile?.id ?? null}
      teamBadgesEnabled={ownProfile?.team_badges_enabled ?? true}
      subscriptionBanner={visibleSubscriptionBanner}
      isDemo={!!ownProfile?.is_demo}
      showOnboardingTour={showOnboardingTour}
      onboardingProfile={
        showOnboardingTour && ownProfile
          ? {
              category: ownProfile.category,
              categories: ownProfile.categories,
              community_enabled: ownProfile.community_enabled,
              bookings_enabled: ownProfile.bookings_enabled,
            }
          : null
      }
    >
      {children}
    </DashboardShell>
  );
}

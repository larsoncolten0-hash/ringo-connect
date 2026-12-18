import { assertCanApproveRequests } from "@/lib/assertAdmin";
import { resolveRequestAccess, validateAmbassadorApproval } from "@/lib/ambassador/requestReview";
import { createAdminClient } from "@/lib/supabase/server";
import { fapshiGetStatus } from "@/lib/fapshi";
import { getCategory, isCategoryId, sanitizeCategoryIds } from "@/lib/categories";
import { sendPushAndBellToAdmins } from "@/lib/push/withBell";
import { notifyAffiliateCommissionIfAny } from "@/lib/push/notifyAffiliateCommission";
import { notifyMilestoneEarned } from "@/lib/ambassador/notifications";
import { NextResponse } from "next/server";
import { isReservedUsername } from "@/lib/reservedUsernames";
import { notifyUser } from "@/lib/notifications";
import { emailShell } from "@/lib/email/emailShell";
import { sendEmail } from "@/lib/email/provider";
import { applyCardBundleGrant } from "@/lib/cardBundle";
import { defaultCurrencyForWhatsapp } from "@/lib/currency";
import { EMAIL_EXISTS_MESSAGE, isEmailExistsError } from "@/lib/auth/createUserError";

// Approving a paid signup checks the payment with Fapshi (up to about 22 s), writes several records and sends the welcome email. An explicit limit stops the host's default from cutting it short.
// Nothing about the request itself changes.
export const maxDuration = 60;

export async function POST(request: Request, { params }: { params: { id: string } }) {
  const admin = await assertCanApproveRequests();
  if (!admin) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const body = await request.json().catch(() => ({}));
  const { username, email, password, fullName, whatsappNumber, note, avatarUrl, planId, billingInterval, paymentMethod } = body;

  if (!username || !email || !password || !fullName || !whatsappNumber || !planId) {
    return NextResponse.json({ error: "Missing required fields." }, { status: 400 });
  }
  if (!["charge", "manual", "none"].includes(paymentMethod)) {
    return NextResponse.json({ error: "Invalid payment method." }, { status: 400 });
  }

  const adminClient = createAdminClient();

  const { data: signupRequest } = await adminClient
    .from("signup_requests")
    .select("*")
    .eq("id", params.id)
    .single();

  if (!signupRequest || signupRequest.status !== "pending") {
    return NextResponse.json({ error: "Request not found or already processed." }, { status: 404 });
  }
  // A non-admin reviewer only ever approves requests that are THEIRS — either
  // came in through their own affiliate link (super creator, unchanged) or are
  // their own Ambassador Program clients (an Ambassador's own, or a Team
  // Leader's team, from ambassador_sales). 404, not 403, so this doesn't
  // confirm to them that some other request exists at this id.
  const access = await resolveRequestAccess(adminClient, admin, signupRequest);
  if (!access) {
    return NextResponse.json({ error: "Request not found or already processed." }, { status: 404 });
  }
  // Ambassadors and Team Leaders are held to strictly narrower rules than an
  // admin or a legacy super creator: ONLY a request whose online payment is
  // already confirmed, ONLY for the plan/interval/email the client registered
  // with, and ONLY through the verified "charge" branch below (which re-checks
  // the payment with Fapshi itself before anything is created). Enforced here,
  // server-side — the review screen merely mirrors it.
  if (access === "ambassador") {
    const check = validateAmbassadorApproval(signupRequest, { planId, billingInterval, paymentMethod, email });
    if (!check.ok) return NextResponse.json({ error: check.error, code: check.code }, { status: 400 });
  }

  // Defense in depth — the UI already checks this, but re-verify
  // server-side before creating anything.
  const { data: existingProfile } = await adminClient
    .from("profiles")
    .select("id")
    .eq("username", username.toLowerCase())
    .maybeSingle();
  // A reserved system-route name (e.g. my-ringo) is unavailable exactly like a taken one.
  if (existingProfile || isReservedUsername(username)) {
    return NextResponse.json({ error: "That username is already taken." }, { status: 409 });
  }

  const { data: plan } = await adminClient.from("plans").select("*").eq("id", planId).single();
  if (!plan) return NextResponse.json({ error: "Plan not found." }, { status: 404 });

  // If a charge was made during review, re-verify it one final time
  // against Fapshi directly before trusting it enough to grant a paid
  // plan — never trust a client-reported "it succeeded" alone.
  if (paymentMethod === "charge") {
    if (!signupRequest.pending_fapshi_trans_id) {
      return NextResponse.json({ error: "No charge was started for this request." }, { status: 400 });
    }
    try {
      const tx = await fapshiGetStatus(signupRequest.pending_fapshi_trans_id);
      if (tx.status !== "SUCCESSFUL") {
        return NextResponse.json({ error: `Payment is not confirmed yet (status: ${tx.status}).` }, { status: 400 });
      }
    } catch (err: any) {
      return NextResponse.json({ error: "Could not verify the payment. Try again." }, { status: 502 });
    }
  }

  // Create the actual account — email_confirm: true is what skips email
  // verification entirely, which is only possible via this Admin API,
  // never through the normal client-side signUp() flow.
  //
  // ref carries whatever affiliate code the customer's browser had stored
  // when they filled out /get-started (see src/lib/referral.ts) — the
  // affiliate system's attribute_referral trigger reads it from here the
  // same way it reads it off a normal signUp().
  const { data: created, error: createError } = await adminClient.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: {
      username: username.toLowerCase(),
      ...(signupRequest.referral_code ? { ref: signupRequest.referral_code } : {}),
    },
  });

  // An auth user with this email already exists (an earlier sign-in attempt, a self-serve signup...): nothing was
  // created and the request stays pending, so say exactly that instead of a generic failure. No user is deleted here.
  if (isEmailExistsError(createError)) {
    return NextResponse.json({ error: EMAIL_EXISTS_MESSAGE, code: "email_exists" }, { status: 409 });
  }

  if (createError || !created.user) {
    return NextResponse.json({ error: createError?.message || "Could not create the account." }, { status: 500 });
  }

  const newUserId = created.user.id;

  // The signup trigger already created users + profiles rows (free plan,
  // username from metadata) — now fill in the rest from what was
  // submitted, and grant the actual chosen plan.
  //
  // The category picked on the /get-started form (see signupRequest.category)
  // never made it into that trigger either — same reason as the self-serve
  // /auth/signup path (see /auth/confirm) — so it's applied here instead,
  // on a profile that was only just created, which is why overwriting
  // default_whatsapp_message unconditionally is safe.
  const requestCategory = isCategoryId(signupRequest.category) ? signupRequest.category : null;
  const requestCategoryDefaults = requestCategory ? getCategory(requestCategory) : undefined;
  await adminClient
    .from("profiles")
    .update({
      name: fullName,
      avatar_url: avatarUrl || null,
      whatsapp_number: whatsappNumber,
      // A brand-new profile has no currency of its own yet (that's the
      // only reason this is safe to set unconditionally here, same as
      // default_whatsapp_message/theme below) — defaults every +237
      // WhatsApp number to XAF so all of this account's own pricing/
      // earnings displays start in the right currency, while still
      // leaving it a completely normal profile field the creator can
      // change to any other currency afterward from the editor.
      currency: defaultCurrencyForWhatsapp(whatsappNumber),
      about_long_bio: note || null,
      // Bookings default ON for any plan that includes the feature (every paid plan today — see
      // plans.bookings_feature_enabled), OFF for Free, exactly like every other category/theme
      // default above: safe to set unconditionally because this profile was only just created and
      // has no bookings_enabled choice of its own yet. The creator can still switch it off any time
      // from Bookings settings — this only changes the starting value, never removes the toggle.
      ...(plan.bookings_feature_enabled ? { bookings_enabled: true } : {}),
      ...(requestCategory
        ? {
            category: requestCategory,
            categories: [requestCategory, ...sanitizeCategoryIds(signupRequest.categories).filter((c) => c !== requestCategory)],
          }
        : {}),
      ...(requestCategoryDefaults?.defaults.whatsappMessage
        ? { default_whatsapp_message: requestCategoryDefaults.defaults.whatsappMessage.en }
        : {}),
      // Same reasoning as /auth/confirm: Music & Entertainment's curated
      // theme is only auto-applied here because this profile was created
      // moments ago and has no theme of its own to overwrite yet.
      ...(requestCategoryDefaults?.defaults.recommendedTheme
        ? {
            theme_color: requestCategoryDefaults.defaults.recommendedTheme.themeColor,
            background_style: requestCategoryDefaults.defaults.recommendedTheme.backgroundStyle,
            background_color: requestCategoryDefaults.defaults.recommendedTheme.backgroundColor,
            background_gradient_end: requestCategoryDefaults.defaults.recommendedTheme.backgroundGradientEnd,
            text_color: requestCategoryDefaults.defaults.recommendedTheme.textColor,
            button_style: requestCategoryDefaults.defaults.recommendedTheme.buttonStyle,
            button_radius: requestCategoryDefaults.defaults.recommendedTheme.buttonRadius,
          }
        : {}),
    })
    .eq("user_id", newUserId);

  const { data: newProfile } = await adminClient
    .from("profiles")
    .select("id")
    .eq("user_id", newUserId)
    .single();

  // Turn the staged JSONB content from the public form into real rows —
  // this only happens now, at approval, never earlier.
  if (newProfile) {
    const links = Array.isArray(signupRequest.requested_links) ? signupRequest.requested_links : [];
    if (links.length > 0) {
      await adminClient.from("links").insert(
        links.map((l: any, i: number) => ({
          profile_id: newProfile.id,
          title: l.title,
          url: l.url,
          sort_order: i,
        }))
      );
    }

    const products = Array.isArray(signupRequest.requested_products) ? signupRequest.requested_products : [];
    if (products.length > 0) {
      await adminClient.from("products").insert(
        products.map((p: any, i: number) => ({
          profile_id: newProfile.id,
          name: p.name,
          price: p.price ?? null,
          image_url: p.image_url || null,
          image_urls: p.image_url ? [p.image_url] : [],
          sort_order: i,
        }))
      );
    }

    const socialLinks = Array.isArray(signupRequest.requested_social_links)
      ? signupRequest.requested_social_links
      : [];
    if (socialLinks.length > 0) {
      await adminClient.from("social_links").insert(
        socialLinks.map((s: any, i: number) => ({
          profile_id: newProfile.id,
          platform: s.platform,
          url: s.url,
          sort_order: i,
        }))
      );
    }
  }

  const interval: "monthly" | "yearly" = billingInterval === "yearly" ? "yearly" : "monthly";
  const isPaidPlan = Number(plan.price_usd) > 0;

  const userUpdates: Record<string, any> = { plan_id: plan.id, billing_interval: interval };

  if (paymentMethod === "charge" && isPaidPlan) {
    userUpdates.payment_provider = "fapshi";
    const expires = new Date();
    expires.setDate(expires.getDate() + (interval === "yearly" ? 365 : 30));
    userUpdates.plan_expires_at = expires.toISOString();
  } else if (paymentMethod === "manual" && isPaidPlan) {
    userUpdates.payment_provider = "manual";
    const expires = new Date();
    expires.setDate(expires.getDate() + (interval === "yearly" ? 365 : 30));
    userUpdates.plan_expires_at = expires.toISOString();
  } else {
    userUpdates.payment_provider = null;
    userUpdates.plan_expires_at = null;
  }

  await adminClient.from("users").update(userUpdates).eq("id", newUserId);

  // Add-ons apply regardless of whether the plan itself is paid — a
  // required add-on (e.g. the physical card) on an otherwise-free plan
  // still needs to be charged/recorded, so this can't gate on isPaidPlan
  // alone.
  const addonIds: string[] = signupRequest.requested_addon_ids || [];
  let addonsXaf = 0;
  let addonsUsd = 0;
  if (addonIds.length > 0) {
    const { data: selectedAddons } = await adminClient
      .from("addons")
      .select("name, price_xaf, price_usd, grants_plan_name, grants_plan_duration_days")
      .in("id", addonIds);
    for (const a of selectedAddons || []) {
      addonsXaf += Number(a.price_xaf);
      addonsUsd += Number(a.price_usd);
    }

    // Card + Subscription bundles (grants_plan_name set) — applied AFTER
    // the account's own plan above, using the exact same never-downgrade/
    // extend rules a Fapshi bundle purchase from an existing user gets
    // (see applyCardBundleGrant's own comment). For a brand-new signup
    // this almost always just grants Basic on top of whatever plan was
    // just set (which stays Free unless the admin also picked a paid plan
    // for this approval) — the function still does the right thing either
    // way, including "don't downgrade" if the admin chose a higher plan
    // AND a bundle was requested together.
    for (const a of selectedAddons || []) {
      if (a.grants_plan_name && a.grants_plan_duration_days) {
        await applyCardBundleGrant(newUserId, a.grants_plan_name, a.grants_plan_duration_days);
      }
    }
  }

  // Tracked so a "new paid member"/affiliate-commission push can fire
  // below only when a real charge actually happened — see
  // notifyAffiliateCommissionIfAny's own comment for why it needs this
  // specific id (the commission trigger keys off payment_transactions).
  let paymentTransactionId: string | null = null;

  if (paymentMethod === "charge") {
    const amount = (interval === "yearly" ? Number(plan.price_xaf_yearly) : Number(plan.price_xaf)) + addonsXaf;
    if (amount > 0) {
      const { data: txRow } = await adminClient
        .from("payment_transactions")
        .insert({
          user_id: newUserId,
          provider: "fapshi",
          provider_transaction_id: signupRequest.pending_fapshi_trans_id,
          plan_name: plan.name,
          billing_interval: interval,
          amount,
          currency: "XAF",
          status: "success",
        })
        .select("id")
        .single();
      paymentTransactionId = txRow?.id ?? null;
    }
  } else if (paymentMethod === "manual") {
    const amount = (interval === "yearly" ? Number(plan.price_usd_yearly) : Number(plan.price_usd)) + addonsUsd;
    if (amount > 0) {
      const { data: txRow } = await adminClient
        .from("payment_transactions")
        .insert({
          user_id: newUserId,
          provider: "manual",
          provider_transaction_id: `manual-${signupRequest.id}`,
          plan_name: plan.name,
          billing_interval: interval,
          amount,
          currency: "USD",
          status: "success",
        })
        .select("id")
        .single();
      paymentTransactionId = txRow?.id ?? null;
    }
  }

  if (isPaidPlan && paymentTransactionId) {
    await sendPushAndBellToAdmins(adminClient, {
      category: "member_paid_new",
      title: "New paid member",
      body: `${fullName} joined on the ${plan.name} plan.`,
      url: `/admin/requests/${params.id}`,
    });
    await notifyAffiliateCommissionIfAny(adminClient, paymentTransactionId);
  }

  await adminClient
    .from("signup_requests")
    .update({
      status: "approved",
      created_user_id: newUserId,
      reviewed_by: admin.id,
      reviewed_at: new Date().toISOString(),
    })
    .eq("id", params.id);

  // Ambassador Program (Phase B) — Milestone 1 (sale + registration).
  // Registration is only genuinely complete here (the account itself was
  // created earlier via auth.admin.createUser(), but this status update
  // is the confirming gate the Ambassador business rule keys off).
  // Resolving which ambassador_sales row belongs to this signup request
  // is a plain FK lookup, not a business decision — the database
  // function itself is the sole authority on whether that sale is
  // actually locked, whether milestone 1 was already earned, who the
  // recipients are, and every percentage/amount (including the
  // no-Team-Leader case, where it creates only the Ambassador row).
  // Wholly independent of notifyAffiliateCommissionIfAny() below, which
  // remains untouched. A failure here must never undo the account that
  // was just successfully created — only logged for recovery, since
  // ambassador_evaluate_milestone_1() is itself safely re-callable later.
  try {
    const { data: ambassadorSale } = await adminClient
      .from("ambassador_sales")
      .select("id")
      .eq("signup_request_id", signupRequest.id)
      .maybeSingle();
    if (ambassadorSale?.id) {
      const { data: milestoneResult, error: milestoneError } = await adminClient.rpc("ambassador_evaluate_milestone_1", {
        p_sale_id: ambassadorSale.id,
        p_customer_user_id: newUserId,
      });
      if (milestoneError) console.error("ambassador_evaluate_milestone_1 failed:", milestoneError.message);
      // Phase G — ok:true only on the real locked -> milestone_1_earned
      // transition; recipients come from the ledger rows it just wrote.
      else if (milestoneResult?.ok) await notifyMilestoneEarned(adminClient, ambassadorSale.id, "sale_registration");
    }
  } catch (err: any) {
    console.error("ambassador milestone 1 evaluation threw unexpectedly:", err?.message);
  }

  await adminClient.from("admin_audit_log").insert({
    admin_id: admin.id,
    action: "approve_signup_request",
    target_user_id: newUserId,
    details: { requestId: signupRequest.id, planName: plan.name, paymentMethod },
  });

  // Best-effort, same reasoning as the notify/email fan-out in
  // /api/signup-requests — the account is already created and fully
  // usable at this point, so nothing here should turn that success into
  // an error response for the admin.
  const siteUrl = (process.env.NEXT_PUBLIC_SITE_URL || "https://ringoconnectltd.com").replace(/\/$/, "");
  const profileUrl = `${siteUrl}/${username.toLowerCase()}`;

  await Promise.allSettled([
    notifyUser(newUserId, {
      type: "request_approved",
      title: "Your page is live!",
      body: `ringoconnectltd.com/${username.toLowerCase()} is ready.`,
      link: "/dashboard",
    }),
    email
      ? sendEmail({
          to: email,
          subject: "You're approved — your Ringo Connect page is live!",
          html: emailShell(`
            <p style="font-size:14px; margin:0 0 12px;">Hi ${fullName},</p>
            <p style="font-size:14px; margin:0 0 12px;">Great news — your request was approved and your page is live at:</p>
            <p style="margin:0 0 16px;"><a href="${profileUrl}" style="color:#4F46E5; font-weight:500;">${profileUrl.replace(/^https?:\/\//, "")}</a></p>
            <p style="font-size:14px; margin:0 0 8px;">Log in any time to edit your links, catalog, and profile:</p>
            <table role="presentation" cellpadding="0" cellspacing="0" style="width:100%; margin:0 0 16px; border-collapse:collapse; background:#f8fafc; border:1px solid #e2e8f0; border-radius:8px;">
              <tr>
                <td style="padding:10px 14px; font-size:13px; color:#64748b; width:110px;">Username</td>
                <td style="padding:10px 14px; font-size:14px; font-weight:600; color:#0f172a;">${username.toLowerCase()}</td>
              </tr>
              <tr>
                <td style="padding:10px 14px; font-size:13px; color:#64748b; border-top:1px solid #e2e8f0;">Password</td>
                <td style="padding:10px 14px; font-size:14px; font-weight:600; color:#0f172a; border-top:1px solid #e2e8f0;">${password}</td>
              </tr>
            </table>
            <p style="font-size:12px; margin:0 0 16px; color:#64748b;">For your security, we recommend changing this password after you log in.</p>
            <a href="${siteUrl}/auth/login" style="display:inline-block; background:#4F46E5; color:#fff; text-decoration:none; padding:10px 18px; border-radius:8px; font-size:14px; font-weight:500;">Log in to your dashboard</a>
          `),
          log: { emailType: "signup_approved", resourceType: "user", resourceId: newUserId },
        })
      : Promise.resolve(),
  ]);

  return NextResponse.json({ ok: true, userId: newUserId, username: username.toLowerCase() });
}

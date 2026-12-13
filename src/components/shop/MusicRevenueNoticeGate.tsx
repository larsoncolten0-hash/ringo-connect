import { createClient } from "@/lib/supabase/server";
import { profileHasCategory } from "@/lib/categories";
import MusicRevenueNotice from "./MusicRevenueNotice";

// Renders the "song and ticket revenue is tracked separately" notice only for the signed-in owner of a Music & Entertainment profile (their OWN profile, read through
// their own session). Nothing else about the Toolkit screens changes, and for every other category it renders nothing.
export default async function MusicRevenueNoticeGate() {
  try {
    const supabase = createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return null;
    const { data: profile } = await supabase.from("profiles").select("category, categories").eq("user_id", user.id).maybeSingle();
    return profileHasCategory(profile as any, "music_entertainment") ? <MusicRevenueNotice /> : null;
  } catch {
    return null; // a notice must never break a Toolkit screen
  }
}

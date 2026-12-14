// How the artist's WhatsApp number (profiles.whatsapp_number, already shown publicly on the song page as a wa.me link) is printed on the flyer. Never invents a number or a country code:
// it reformats the digits that are stored. Returns null when there is nothing usable, so the flyer simply leaves the contact out.
export function formatWhatsappDisplay(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  let digits = raw.replace(/\D/g, "");
  if (digits.startsWith("00")) digits = digits.slice(2); // 00237... is the international prefix written the old way
  if (digits.length < 8 || digits.length > 15) return null;
  const group = (s: string, sizes: number[]) => {
    const out: string[] = [];
    let i = 0;
    for (const n of sizes) {
      if (i >= s.length) break;
      out.push(s.slice(i, i + n));
      i += n;
    }
    if (i < s.length) out.push(s.slice(i));
    return out.join(" ");
  };
  if (digits.startsWith("237") && digits.length === 12) return `+237 ${group(digits.slice(3), [3, 2, 2, 2])}`; // Cameroon: +237 677 12 34 56
  if (digits.length === 9 && digits.startsWith("6")) return group(digits, [3, 2, 2, 2]); // stored without a country code: shown as stored, no "+" invented
  if (digits.length >= 10) return `+${digits.slice(0, digits.length - 9)} ${group(digits.slice(-9), [3, 2, 2, 2])}`;
  return digits;
}

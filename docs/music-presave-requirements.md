# Ringo Connect pre-save: requirements and dependencies

**Status: not built.** This is a specification for a separate feature. The Promo Studio artwork work does not implement any of it, and no flyer says "pre-save" today.

## Why the flyer cannot say "PRE-SAVE" yet

Ringo Connect has no concept of an upcoming release:

- `tracks` has no release date and no status. A song is either on the artist's profile or it is not, and the studio only promotes songs that are published, available and priced, so every promotable song is already on sale.
- There is no table, route or page where a fan can register interest in, or "save", a song before it is released.
- There is nothing that tells a fan, or the artist, that release day has arrived.

A "PRE-SAVE ON RINGO CONNECT" line today would promise something a fan cannot do. So the New Music layout prints `NEW ON RINGO CONNECT` instead.

## What the artwork already has ready

- `PRESAVE_SUPPORTED` in `src/lib/music/promo/model.ts` (`false`). While it is `false`, the model never produces pre-save wording, whatever the caller passes.
- `PromoInput.presave?: boolean`: reserved. With `PRESAVE_SUPPORTED = true` and `presave: true`, the New Music banner switches to the `presaveBanner` text that already exists in EN and FR (`PRE-SAVE ON RINGO CONNECT` / `PRÉ-ENREGISTREZ SUR RINGO CONNECT`). It is the same banner slot, so the layout does not change.
- The QR code already opens the exact song page. The pre-save call to action would live on that page.

Turning it on later is a small change in the route (pass `presave` only for a genuinely upcoming song) plus flipping the constant. Everything below must exist first.

## Requirements for the real feature

1. **Release data (schema, needs owner approval).** A release date and an explicit state on the song (for example `draft`, `upcoming`, `released`), with rules for who may set them. Without a stored release date the studio can never know a song is upcoming, and it must not guess.
2. **Public upcoming song page.** The existing page `/m/<username>/track/<id>` must render an "upcoming" state: cover, title, artist, release date and a pre-save form, with the Buy button hidden or disabled until release (the checkout rules in `orders/route.ts` must refuse orders for an unreleased song as well, not only the UI).
3. **Pre-save registration (schema, needs owner approval).** A table of sign-ups per song: contact (email and/or phone), consent, language, timestamp. Duplicate and abuse protection (rate limit, one entry per contact per song), and RLS so only the owning artist can read their sign-ups.
4. **Privacy and consent.** What the fan agrees to (a message on release day), how they opt out, retention. This reuses the customer-consent work already built for the retention features.
5. **Release-day notification.** A scheduled job that sends the "your song is out" message (email and/or WhatsApp, following the platform's existing channel rules) and records that it was sent exactly once. The song moves from `upcoming` to `released` at the release time.
6. **Artist dashboard.** Set the release date, see the number of pre-saves, export the list (subject to consent).
7. **Promo Studio hook-up (small).** The route passes `presave: true` only when the song is `upcoming` and pre-save is enabled for it; the studio then offers New Music with the pre-save banner. Eligibility must also be extended: today `promoEligibility` rejects songs that are not yet buyable, so an upcoming song would be refused until that rule is revisited.
8. **Bilingual text.** Every new string in English and French.
9. **Tests.** A fan cannot buy an unreleased song; a pre-save is recorded once; the release-day message is sent once; a flyer never says pre-save for a released or non-pre-save song.

## Dependencies and risks

- Schema changes and migrations (items 1 and 3) need explicit owner approval; none are made by the artwork task.
- The Fapshi checkout, orders and customer records must not change for released songs.
- A date alone is not enough: the "upcoming" state has to be enforced on the server (orders and the public page), or a song could be bought before its release.
- Notification delivery depends on the platform's existing email and WhatsApp channels and their limits.

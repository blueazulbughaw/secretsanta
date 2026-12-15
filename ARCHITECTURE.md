# Secret Santa — Architecture & API Specification

A family gift-exchange platform built for elderly-friendly use, deployable on Namecheap shared hosting, and designed to scale to thousands of families.

---

## 1. Stack

| Layer | Choice | Why |
|---|---|---|
| Backend | Flask 3 + Gunicorn (Passenger on cPanel) | Matches your learning path and Namecheap's "Setup Python App" |
| Database | MySQL 8 (utf8mb4) | Included with Namecheap hosting |
| ORM | SQLAlchemy + Flask-Migrate (Alembic) | Schema versioning so production migrations are safe |
| Auth | Username → SMS OTP (Twilio) or password → JWT (httpOnly cookie) | SMS is optional per-user so login doesn't hard-depend on Twilio |
| Frontend | Vanilla JS + CSS (mobile-first) served by Flask templates | No build step on shared hosting; plays to your JS strengths |
| PWA | manifest.json + service worker | Installable, basic offline, push-ready |
| SMS | Twilio | OTP delivery |
| Email (optional, future) | Flask-Mail via Namecheap SMTP (or Resend free tier) | Reserved for non-auth notifications; not used for login |

## 2. Project structure

```
giftcircle/
├── app/
│   ├── __init__.py          # app factory, extensions
│   ├── config.py            # env-driven config
│   ├── models/              # SQLAlchemy models (one file per domain)
│   │   ├── user.py  family.py  event.py  wishlist.py
│   │   ├── message.py  notification.py
│   ├── api/                 # Blueprints (JSON API)
│   │   ├── auth.py  families.py  households.py  events.py
│   │   ├── assignments.py  wishlists.py  messages.py
│   │   ├── announcements.py  notifications.py
│   ├── services/            # business logic, no HTTP concerns
│   │   ├── otp_service.py
│   │   ├── matching_service.py
│   │   ├── notification_service.py
│   │   ├── sms_service.py
│   │   └── mail_service.py
│   ├── utils.py              # phone normalization, etc.
│   ├── middleware/
│   │   ├── auth.py          # @require_auth, @require_family_admin
│   │   └── rate_limit.py
│   ├── templates/           # index.html shell + page partials
│   └── static/
│       ├── css/app.css      # design tokens + components
│       ├── js/              # api.js, router.js, pages/*.js
│       ├── manifest.json
│       └── sw.js            # service worker
├── migrations/              # Alembic
├── tests/                   # pytest
├── .env.example
├── requirements.txt
├── passenger_wsgi.py        # cPanel entry point
└── run.py                   # local dev entry point
```

## 3. Roles & access control

Roles live on `family_members`, not `users` — a person can be admin of one family and member of another.

| Capability | Member | Family Admin |
|---|---|---|
| View own assignment, wishlists, announcements | ✅ | ✅ |
| Add/edit own wishlist items | ✅ | ✅ |
| Send anonymous messages to giver/giftee | ✅ | ✅ |
| Mark giftee's item purchased | ✅ | ✅ |
| Manage members, households, participants | ❌ | ✅ |
| Set event rules, generate assignments | ❌ | ✅ |
| View ALL wishlists, post announcements | ❌ | ✅ |

Enforced with two decorators: `@require_auth` (valid JWT) and `@require_family_admin(family_id)` (checks `family_members.role`). Admins can see all wishlists but **never** the assignment map (who drew whom stays secret even from admins — only "matching complete: 12/12" is shown).

## 4. Authentication flow (username-first, SMS OTP or password)

```
1. POST /api/auth/login-start   { username }
   → unknown username: { exists: false } (the UI then shows the create-account form)
   → existing account: { exists: true, has_phone, has_password }. It never sends a text.

1b. POST /api/auth/send-code    { username }   (only when the person asks for a code)
   → account has a phone: 6-digit code, stored as SHA-256(code + PEPPER), expires in 10
     min, texted via Twilio (rate limit: 3 requests / 15 min per phone) →
     { phone_hint: "••• 1234" }; no phone → 400 telling them to use their password

2a. POST /api/auth/verify-otp   { username, code }
    → check hash, attempts < 5, not expired, not used → issue JWT cookie
2b. POST /api/auth/login-password { username, password }
    → check password hash → issue JWT cookie

3. PATCH /api/auth/security     { password?, current_password?, phone? }  (authenticated)
   → set/reset password (>= 8 chars; resetting an existing password needs
   current_password, except a temporary admin-issued one) and/or phone (SMS
   consent required; the profile page no longer offers phone setup)

4. GET  /api/auth/me             → current user + families + can_create_family
5. POST /api/auth/logout         → clear cookie
```

Twilio's A2P 10DLC registration is an external dependency with no fixed
timeline, so login can't hard-depend on SMS delivery - the password path
above is what keeps accounts (including admins) usable while it's pending.

Elderly-friendly detail: the text message says only "Your verification code is
**482913**" in a short SMS. Each auth screen has one field and one big button.

## 5. API endpoints

All JSON, prefixed `/api`. 🔒 = auth required, 👑 = family admin.

**Auth** — `POST /auth/login-start` (does the username exist, and which sign-in options), `POST /auth/send-code` (texts a sign-in code on request), `POST /auth/verify-otp`, `POST /auth/login-password`, `GET /auth/me` 🔒, `PATCH /auth/me` 🔒 (name — clan admins only, except a first-time name — plus profile text: `about_me`, `likes`, `favorite_color`, `avoid_gifts`), `POST|DELETE /auth/me/photo` 🔒, `PATCH /auth/security` 🔒, `POST /auth/logout` 🔒

**Families**
- `POST /families` 🔒 — create family (creator becomes admin)
- `POST /families/join` 🔒 — `{ join_code }`: asks to join (`pending: true`); a clan admin approves first. Pending clans show in `/auth/me` as `pending_families`
- `GET /families/:id/join-requests` 👑, `POST /families/:id/join-requests/:rid/approve|decline` 👑 — let someone in (becomes a member) or decline (request deleted; they can ask again)
- `POST /families/:id/join-code` 👑 — a new clan code; the old one stops working
- `GET /families/:id/join-qr.png` 👑 — the registration link (`/join/CODE`) as a QR code PNG
- `GET /families/:id` 🔒 — details + my role
- `GET /families/:id/members` 🔒
- `PATCH /families/:id/members/:memberId` 👑 — set role / household
- `DELETE /families/:id/members/:memberId` 👑

**Households**
- `GET|POST /families/:id/households` 🔒 / 👑
- `PATCH|DELETE /households/:id` 👑

**Events**
- `POST /families/:id/events` 👑 — name, date, budget, wishlist_limit, use_codenames
- `GET /families/:id/events` 🔒 — members get only the events they're joining (`i_am_participating`), clan admins get all. Every event-scoped endpoint (event, attendees, dishes, messages, wishlists, assignments/mine) answers 403 "You're not part of this event." to a member who isn't joining it (`require_event_access`); `GET /events/:id/participants` (the whole guest list) is admin-only
- `GET|PATCH /events/:id` 🔒 / 👑 — besides name/date/budget/rules an event carries the details the clan admin sets for everyone: `event_time`, `location`, `theme`, `rules`, `what_to_bring`, `other_info`. Once names are drawn the matching rules (`wishlist_limit`, `use_codenames`, `allow_same_household`, participants) are locked, but the name, date, budget and all of those details stay editable until the event is completed
- `PATCH /events/:id` also takes `game_master_id` (null clears) — must be someone joining the event; changing who's joining drops a game master who's no longer in; editable after the draw
- `GET /events/:id/report` 👑 — `{ no_wishlist: [{user_id, name, household, nudged_at}], gift_card_attempts: [{name, household, typed, at}] }` for the event edit page
- `POST /events/:id/nudge/:userId` 👑 — reminds one person with an empty wishlist (notification type `nudge`, link `/events/:id/wishlist/new`, shown in the app as a popup); sets `event_participants.nudged_at`. 400 once they have a gift; refused on an archived event
- `GET /events/:id/dishes` 🔒 — everyone's dish sign-up, sorted by name: `[{ user, dishes: [{id, name}] }]`
- `PUT /events/:id/dishes/mine` 🔒 `{ dishes: [names] }` / `DELETE /events/:id/dishes/mine` 🔒 — the caller's single entry (replace / remove). Only people joining, before or after the draw, until the event is archived (dropping someone from the event drops their entry); max 10 dishes, blanks and repeats dropped
- `GET /events/:id/attendees` 🔒 — who's coming, for any family member: profile-safe fields only (`User.public_dict()`: no username/phone/email), sorted by name
- `DELETE /events/:id` 👑 — any event, however old or archived; permanently removes the event and everything scoped to it (participants, assignments, wishlists + photos, messages, its announcements)
- `POST /events/:id/complete` 👑 — **archives** the event (status `completed`); it drops out of `CURRENT_EVENT` selection so the next event starts with its own fresh wishlists (`WishlistItem` is already scoped by `event_id`, so nothing carries over). An archived event is view-only: every write endpoint scoped to it (messages, wishlists incl. reorder/purchase, dishes, PATCH event, participants, opt-out, re-draw) answers 400 "archived" (`archived_error` in `middleware/auth.py`), while every GET keeps working. `wishlists/mine` also returns `archived`.
- `PUT /events/:id/participants` 👑 — `{ user_ids: [...] }` (the checkbox screen)
- `POST /events/:id/participants/:userId/opt-out` 🔒 — self only, before matching

**Assignments**
- `POST /events/:id/assignments/generate` 👑 — runs validation + matcher (see §6). Every event has its OWN draw, and a draw avoids giver→giftee pairs from all of the clan's earlier exchanges (`solve_distinct`); if the group is too small for that it avoids at least the latest exchange's pairs, and the response's `repeated` says how many pairs still repeat an earlier one (0 normally)
- `GET /events/:id/assignments/mine` 🔒 — my giftee (name or codename, plus `giftee_user_id`); their wishlist is on their profile, i.e. `GET /events/:id/wishlists/clan` (there is no separate giver-only wishlist endpoint). It also says `revealed`: until the person has watched the 15-second countdown reveal (`/events/:id/my-person`, `playGifteeReveal` in app.js), the app shows "Reveal My Giftee" instead of the name. Looking it up never counts as peeking.
- `POST /events/:id/assignments/mine/reveal` 🔒 — the reveal has played; sets `revealed_at` (what the admin's "X of Y have peeked" counts). Refused on an archived event
- `DELETE /events/:id/assignments` 👑 — only while status ≠ completed; re-roll

**Wishlists**
- `GET /events/:id/wishlists/mine` 🔒 — never includes `is_purchased` or anything else that hints a gift was bought; also returns `budget_amount`, `currency`, `sales_tax_rate` for the gift form's total-with-tax and gift-amount reminder. Items carry `bundle` ([{name, description, link_url, price, photo_url}], [] if not a bundle), `currency`, `total_price` and `price_with_tax`; POST/PATCH take `price_estimate` and `bundle` (JSON list of {item_name, description, link_url, price_estimate, keep_photo}, or JSON text in a multipart form with files `part_photo_<n>`; "" clears it)
- `POST /events/:id/wishlists` 🔒 — enforces `wishlist_limit`; JSON or multipart (optional `photo`, max 8MB, stored shrunk to 1200px); `link_url` must be a valid web link and is saved as an absolute http(s) URL (`https://` is added when missing)
- `PATCH|DELETE /wishlists/:itemId` 🔒 — owner only; allowed even after someone else bought it (the buyer is notified of the change/removal), but refused (also reorder) once the list is frozen: wishlist deadline passed, or their own Secret Santa bought one of their gifts (`frozen` on GET .../mine says why)
- `PUT /events/:id/wishlists/order` 🔒 — `{ item_ids: [...] }`, every one of the caller's gifts for the event; position = priority (first = wanted most). There is no separate priority input: new gifts are appended, PATCH ignores `priority`, and all wishlist reads sort by (priority, id)
- `GET /events/:id/wishlists/clan` 🔒 — every participant's wishlist for the whole family (the event's My Clan page), sorted alphabetically by name; purchase status visible for everyone except the item's own owner. If the clan admin has turned off "Everyone can see and buy from every wishlist" (`families.open_wishlists`, `PATCH /families/:id {open_wishlists}` on Manage My Clan), a member gets items only for themselves and their giftee - everyone else comes back with `items: []` and `wishlist_hidden: true`, and `POST /wishlists/:id/purchase` refuses their gifts (403). Clan admins are limited the same way here; only `GET /events/:id/wishlists` (admin) still shows them every list
- `POST /wishlists/:itemId/purchase` 🔒 — any family member except the owner can mark/unmark purchased
- `GET /events/:id/wishlists` 👑 — all wishlists (admin view), same per-viewer purchase visibility as the event's My Clan page, sorted alphabetically

**Messages**
- `GET /events/:id/messages` 🔒 — my two threads (with my giver, with my giftee)
- `POST /events/:id/messages` 🔒 — `{ to: "giver"|"giftee", body }`
  Server resolves recipient from assignments; sender shown as "Your Secret Santa" or codename.

**Announcements** — `GET /families/:id/announcements` 🔒, `POST` 👑, `DELETE /announcements/:id` 👑

**App admin** — `POST /auth/admin-login` (the /ss-admin screen; only `is_app_admin` accounts, which `/auth/login-password` and `/auth/verify-otp` refuse), `GET /app-admin/clans` 🔒 (only `users.is_app_admin`; 403 for everyone else) — every clan: name, join code, event count, members (display name, username, household, role, active). Never assignments. Also lists `no_clan` (accounts in no clan). `DELETE /app-admin/clans/:id` (the clan and everything in it; accounts stay), `DELETE /app-admin/users/:id` (the account, from every clan; 400 while in a drawn event or a clan's only admin).

**Notifications** — `GET /notifications` 🔒, `POST /notifications/:id/read` 🔒, `POST /notifications/read-all` 🔒, `GET /push/key` 🔒 (VAPID public key, null = push off), `POST /push/subscribe` 🔒 (this device; reassigned to whoever signs in on it), `POST /push/unsubscribe` 🔒. Every notification is also sent by Web Push to the person's subscribed devices (services/push_service.py). Deleting an announcement, event or clan deletes the notifications about it

### Clan rules and wishlist deadlines
- `PATCH /families/:id` (clan admin) takes any of the switches on Manage My Clan's "Clan rules" card, each saved on its own: `open_wishlists`, `allow_gift_cards`, `show_past_events` (all default on).
- `allow_gift_cards` off: adding or editing a wishlist gift whose name, notes or link mention a gift card (`GIFT_CARD_RE` in api/wishlists.py: gift card / giftcard / gift-card / gift certificate / gift voucher) is refused with a 400 (`gift_card: true`), and every other clan admin gets a `gift_card` notification with who tried and exactly what they typed.
- `show_past_events` off: members don't see events that are over (archived, or the date has passed) - not in the event list, and `require_event_access` answers 403 for them. Clan admins still see everything.
- `events.wishlist_deadline` (optional, on the event form, editable after the draw): after that day no new gifts can be added (editing existing ones still works). Until then, every morning cron runs `flask send-reminders` (services/reminder_service.py): each person joining with an empty wishlist gets a `wishlist_reminder` (bell + phone), and the clan admins get one `wishlist_report` listing who that still is. Yesterday's copies are removed first, so the bell holds one current reminder. Live crontab: `0 9 * * *` in the repo folder with `FLASK_DEBUG=1` (see the deploy notes for why).

## 6. Matching algorithm

**Validation gate (runs first, returns human-readable errors):**
1. Event status must be `open`.
2. Every checked participant must belong to a household (skipped, with rule 5, when the clan has `families.skip_households`; that flag can only change while the clan has no events) → else: "Assign ___ to a household first."
3. Every participant must have `is_participating = 1`.
4. Minimum 3 participants (2-person "secret" santa isn't secret).
5. If `allow_same_household = 0`: no household may contain more than ⌊n/2⌋ participants, otherwise a valid matching is mathematically impossible → tell the admin exactly that.

**Matcher — randomized block-shift (guaranteed, O(n)):**

Shuffle members within each household, place the largest household's block
first, shuffle the remaining household blocks, lay everyone out in one line,
and have each person give to the person `m` seats ahead (wrapping around),
where `m` = size of the largest household.

This is always valid whenever `max household <= n/2` (which the validation
gate enforces): the shift is at least 1 (no self-match), every block is at
most `m` long so shifting by `m` always exits your own block, and the
wraparound lands inside the first (largest) block, which tail positions can
never belong to. Unlike backtracking, there are no pathological slow cases —
1,000 randomized 50-person draws complete in under 2 seconds in the test
suite. See `app/services/matching_service.py::solve` for the implementation
and proof sketch.

**Persistence & integrity:** insert all rows in one transaction. The DB itself enforces no-duplicates via `UNIQUE(event_id, giver_id)` and `UNIQUE(event_id, receiver_id)`, and no self-match via a CHECK constraint — so even a bug or a double-click can't corrupt the exchange. On success: set event `status='matched'`, generate codenames if enabled, and fan out an `assignment` notification to every participant.

**Scale note:** matching is per-event, so n is family-sized (5–200). Backtracking is instant at that scale even with thousands of families on the platform, because families never interact in the matcher.

## 7. Frontend structure (desktop web app, responsive)

Design tokens in `app.css`:

```css
:root {
  --bg: #FFFFFF;  --ink: #1A1A1A;
  --red: #C0392B;          /* primary actions */
  --green: #2E7D4F;        /* success, "purchased" */
  --yellow: #F5C518;       /* highlights, announcements */
  --touch: 44px;           /* button/input height — desktop-web density, not oversized */
  --radius: 8px;
  font-size: 17px;         /* base font */
}
```

Non-negotiable UX rules baked into every component:
- One primary action per screen, full-width red button, verb-first label: "See My Person", "Add a Gift Idea", "Send Message".
- Max ~8 words of instruction per screen. No jargon anywhere — "Sign in code" not "OTP", "Your person" not "assignee".
- Guided steps: wizard pattern (1 of 3 → 2 of 3) for anything multi-step, with a persistent "Go Back" button.
- WCAG AA contrast, focus outlines, `aria-live` for confirmations, works at 200% browser zoom.
- Sign in with a username, then either a texted 6-digit code (if a phone is on file) or a password.

Pages: Login (2 steps, centered like a normal sign-in screen) → persistent left sidebar nav + content pane. The sidebar stays mounted across every page — clicking a link swaps only the content pane, not the whole screen — and collapses behind a hamburger into a slide-out overlay drawer below ~780px width. Once signed in, the content pane fills the space beside the sidebar (not a narrow centered column); individual form controls/buttons are capped to a comfortable width instead. Top-level items: "My Dashboard" (the landing page right after login — a single page combining the My Giftee assignment/wishlist and Announcements, not a submenu), "My Wishlist", "My Clan" (every participating member's wishlist family-wide, with clan-wide purchase marking — see §5 Wishlists), "My Messages" (expandable submenu: Message to my Secret Santa, Message to my Giftee). Admins additionally get "Manage My Clan", the same expandable-submenu pattern (Members, Households, Events, Post Announcement) leading to the admin content: members, households, events, participants checklist, rules form, big "Draw Names" button, all-wishlists view, post-announcement form. "My Profile / Settings" and "Sign Out" sit at the top level below those two groups.

## 8. PWA

- `manifest.json`: name, icons (192/512), `display: standalone`, theme color `#C0392B`.
- `sw.js`: network-first for the shell/static assets and `/api/*` (so deploys and data are always fresh when online), cached copies as the offline fallback only.
- Push-ready: `push_subscriptions` table + `/api/push/subscribe` endpoint exist from day one; actually sending Web Push (pywebpush + VAPID keys) is a Phase-2 flip-of-a-switch, no schema change needed.

## 9. Security checklist

- OTP codes hashed (SHA-256 + server pepper), 10-min expiry, 5 attempts, rate-limited requests.
- JWT in httpOnly + Secure + SameSite=Lax cookie (not localStorage) → immune to XSS token theft.
- All queries via SQLAlchemy (parameterized) → no SQL injection.
- Jinja auto-escaping + never `innerHTML` untrusted content → XSS protection for wishlist/message text.
- Authorization on every endpoint: verify the user belongs to the family that owns the resource (multi-tenant isolation) — this is the #1 bug class in family apps.
- HTTPS enforced (free AutoSSL on Namecheap), HSTS header.
- `.env` never committed; secrets set in cPanel's Python app environment variables.


## Additions (2026-12-01)
- Sidebar: My Profile first, then My Dashboard ... Settings last (text size, notifications,
  password, join another clan).
- Live draw: `events.live_draw`, `events.reveal_at`; GET /api/live-draw
  (`{server_now, watching, draws:[{event_id, event_name, reveal_at}]}`, epoch ms). GET
  /events/:id/assignments/mine returns `waiting: true` (no name) until reveal_at.
- Phone sign-in switches: `app_settings` table (key/value; `phone_login`), GET/PATCH
  /api/app-admin/settings (app admin only), GET /api/auth/options (public),
  `families.allow_phone_login` (a Clan rules switch).
- GET /api/notifications and POST /api/notifications/read-all take `?family_id=` (the active clan).

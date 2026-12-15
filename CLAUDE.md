# CLAUDE.md
Secret Santa: family gift-exchange app. Flask + SQLAlchemy + MySQL + vanilla JS PWA.
- Follow ARCHITECTURE.md exactly (structure, endpoints, roles).
- Schema of record is schema.sql; models live in app/models.py. Use Flask-Migrate for changes.
- Sign-in page (pageLogin) opens with an "Email | Phone number" toggle (added at the user's
  request - older members remember their phone, not an email or password; NOT one combined
  box, the user rejected that). Email side: "Email" (labelled just Email at the user's
  request - an older account's username still works in it, silently; wrong = "Wrong email or
  password.") + password + Sign In. Phone side: mobile number + SMS consent + "Text Me a
  Sign-In Code" -> code entry - NO password on that side, the texted code is the sign-in.
  Tapping a side does NOT focus its box (focusing the email box pops up the browser's saved
  passwords before the person taps it - the user complained). The side last used is
  remembered per device (localStorage `signInWith`). There is no separate phone-entry screen
  and no "Forgot your username or password? Get a text code" link any more (removed at the
  user's request - the Phone number side is that); when texted codes are off there is no
  toggle and plain text "Forgot your password? Ask your clan admin to reset it." shows -
  never a dead end. Plus "New here? Join with a clan code". Enter / the phone keyboard's
  "Go" presses the VISIBLE main (.btn-primary) button on every signed-out
  screen (the keydown listener on $app in app.js - they aren't <form>s). The code-entry step shows
  the number masked, "•••-•••-0100" (`maskedPhone`, also in sms_optin.html) - never in full.
  Sign-up (pageRegisterStart, ONE screen - changed at the user's request) asks Email (required:
  it's what they sign in with; the username is made from it, `_username_from_email`),
  password, an OPTIONAL mobile number ("Add it if you'd rather sign in with your phone number than your email" - the sign-in page's Phone number side) and,
  when starting a clan, the Clan Name. One account per email (a couple sharing one: the second
  is added by the clan admin with a username - accepted by the user). The family sign-in box
  is "Email or username" (`_find_by_login_name`: an @ means email, else username - admin-added
  people and older accounts still use usernames); wrong = "Wrong email, username or password."
  The Display Name is NOT on the sign-up form: right after the account is made, boot() shows
  pageName ("What does <clan> call you?" + a yellow note that the family doesn't know them by
  their email/username), then an animated popup "Hello, <name>! Welcome to <clan>!" with ONE
  button, Set Up My Profile (showWelcomePopup -> /profile). My Profile greets "Hi, <Display
  Name>!" and shows "You sign in with: <email or username>". Starting a new clan is NOT on it (removed at the
  user's request) - send that person the /register link, which asks for a Clan Name (required)
  and makes them its clan admin; registering through a join link/code asks no clan name.
- Auth: email/password (POST /auth/login-password) or the sign-in page's Phone number side.
  The texted code is phone-first and needs no username - a family member who's forgotten their
  password (the actual problem this solves) still remembers their own phone number: enter it
  + an unchecked SMS-consent checkbox, POST /auth/send-code, then /auth/verify-otp. A code is
  only ever sent when asked for. /auth/send-code deliberately DOES say whether a number is on
  an account - NO_ACCOUNT_MESSAGE ("...contact your Clan Admin"), 404, vs. CODE_SENT_MESSAGE,
  200 (app/api/auth.py) - a considered tradeoff for a small trusted family group, not an
  oversight; see the comment above send_code(). enforce_ip_rate_limit (otp_service.py) is the
  main defense against that being walked to enumerate every number in the family - it still
  answers with the generic CODE_SENT_MESSAGE when it fires, the one case left deliberately
  unrevealing. Phone numbers are normalized with normalize_phone(raw, region)
  in app/utils.py (phonenumbers library): a leading "+" is always parsed as a full
  international number regardless of region; otherwise `region` (ISO 3166-1 alpha-2, default
  "US") says how to read a plain national number. Every phone-entry field pairs a country
  <select> (COUNTRY_CODES in static/js/app.js, defaulted to US) with the number input and
  sends both as `phone` + `phone_country`; the dropdown is just a convenience default, never a
  restriction. Public /privacy and /terms are server-rendered pages (they carry the SMS terms
  Twilio reviews); don't turn them back into SPA routes. The root URL (/) also server-renders
  a copy of the sign-in page with BOTH toggle sides shown (app/templates/_login_fallback.html, wired in
  app/__init__.py's landing() route) so the SMS opt-in CTA is visible to anything that fetches
  the page without running JavaScript - Twilio rejected the campaign (error 30909) because the
  raw page was an empty `<main id="app"></main>`. /sms-optin is a second, deliberately plain
  standalone (non-SPA) page with the same real, functional opt-in form, kept because Twilio's
  automated review flagged the main site's centered-card styling as looking like a chat
  widget/pop-up. Keep all three (pageLogin() in static/js/app.js,
  _login_fallback.html, sms_optin.html) in sync word for word - fields, button labels, consent
  text, and the country dropdown's option list; app.js overwrites the fallback on boot, so
  drift there is invisible in a real browser but visible to a non-JS reviewer. Every other
  route still serves the plain empty shell. Users set or reset their password from Settings
  (resetting asks for the current password, except for a temporary admin-issued one).
  My Profile also lets a member set/change their own phone number (PATCH
  /auth/security, same uniqueness check as everywhere else a phone is entered) and pick
  their own household (PATCH /families/:id/my-household - the one Members-table field a
  member can set for themselves; everything else there stays admin-only) - a clan admin
  can still set/change either for someone else from the Members page too. A new account
  missing a phone or household is nudged there by the dashboard's "Your next step" card
  (see Dashboard below); it just stops once both are set.
- Usernames: new or changed ones are small letters and numbers only, 3-60 (`new_username` in
  app/utils.py; mirrored by `usernameProblem`/`wireUsernameField` in app.js, which lowercases
  as they type and turns the hint red on a space or symbol). Spaces/symbols are refused, never
  silently dropped. Signing in still uses the older, looser `normalize_username`, so existing
  usernames with . _ - (e.g. ss_admin) keep working and save untouched on the Members page.
- Display name: it is the name the clan sees ("Display Name" in every label; where people type
  or see their own it reads "Display Name (what your family calls you)"), separate from
  the username. Asked right after sign-up (pageName; must differ from the username and email). After that
  everyone can change their own on My Profile (changed at the user's request - it used to be
  clan-admin only), still never equal to the username, for both `full_name` and
  `display_name` on PATCH /auth/me; a clan admin can also rename people on the Members page.
  My Profile's card greets "Hi, <Display Name>!" with "You sign in with: <email or username>", and shows Display
  Name and Household (ID cards show the household too).
- Every endpoint must verify the user belongs to the resource's family (see middleware/auth.py helpers).
- Wishlist privacy rule: owners NEVER see purchase status (who/when). Everyone else in
  the family can, and can toggle it — not just the assigned Secret Santa — via the event's My Clan page
  (`/events/:id/wishlists/clan`) and the admin all-wishlists view, so the whole clan can
  coordinate gifts beyond the one drawn assignment. A clan admin can turn that off with the
  "Everyone can see and buy from every wishlist" checkbox on Manage My Clan
  (`families.open_wishlists`, default on): then a member sees and buys only from their
  giftee's list (`_visible_owners` in api/wishlists.py; others' entries come back as
  `wishlist_hidden`) - clan admins too on My Clan; only the admin-only View
  Everyone's Wishlists still shows (and lets them buy from) every list. Nothing ever tells
  the owner a gift was bought - not even a lock: they can still edit or delete a bought gift
  exactly like any other (changed at the user's request - the old "can't edit, it's been
  bought" message spoiled the surprise), and the buyer gets a notification saying what
  changed or that it was removed (`_tell_buyer` in api/wishlists.py; codename-safe).
  The list then holds still (`_list_frozen`: no edit, delete or reorder; adding new ideas is
  still fine until the deadline) once EITHER the wishlist deadline has passed OR their own
  Secret Santa has marked one of their gifts bought - the owner is told "Your Secret Santa
  has started shopping", never which gift. The Secret Santa sees a gift someone else bought
  as "Someone bought this as an additional gift for your giftee." (`extra_gift`); one they
  bought themselves says "Bought by you".
- Assignment secrecy: admins see counts only, never who drew whom.
- UI: persistent left sidebar nav (hamburger drawer on mobile), desktop-web density
  throughout (base font ~17px, buttons/inputs ~44px tall, 8px radius) — not oversized
  touch targets. Signed-in pages fill the space beside the sidebar; pre-login pages
  stay centered. One primary action per screen, plain language ("sign-in code" not
  "OTP"). Every page is cards on a very light washed-red background (`--bg`): all
  cards white (`--card`), except a gift that's already been bought, which is very
  light grey (`--card-done`). Never put content directly on the bg or use bare
  `<hr>`-separated sections — wrap it in a card. #C0392B red, #2E7D4F green,
  #F5C518 yellow accents.
- Senior-friendly first: the family includes older people, so fewer buttons, plain words, one
  obvious next action. Don't add a button where a link or an existing page already does the job.
- Dashboard (`/`), top to bottom: plain greeting (not in a card), "Your next step" card (ONE
  action, `nextStep()` in app.js, in this order: Reveal My Giftee > Add a Gift Idea (empty
  wishlist, deadline not passed) > finish setting up the account (phone/household) > Find a
  gift for <giftee>; no card when there's nothing to do; while the Getting started card shows,
  only Reveal/Find a gift appear here - the setup ones are on the checklist), then a "Getting
  started" checklist for EVERY member (`memberStartCard`, added at the user's request: 1. Set
  up your profile - smaller items inside it: photo & likes, household (doesn't hold the step up while the clan has no households yet - "your clan admin will add these"), phone (marked optional,
  doesn't hold the step up), 2. Join an event, 3. Add a gift idea, 4. Reveal your giftee ("wait for your clan admin to draw names" until then) -
  each ticked when done, shown until every single one is done), Announcements card
  (a phone shows only the message text), ONE "My upcoming event(s)" card holding
  every upcoming event split by lines, then "Events you can join" (`joinableCard`), then the
  Admin card for clan admins. No shortcuts card
  (the profile is in the sidebar).
  Each event shows what / date / wishlist due / My Giftee, then My Wishlist (white with a red
  border and red text, `.btn-outline`), then a full-width View Event Details. Message My Secret
  Santa lives on My Wishlist (a "Your Secret Santa" card under the gifts, once names are drawn). The event name and
  giftee link to `/events/:id` and the giftee's profile; the giftee is NOT linked when the
  event uses codenames (the profile would reveal the real name).
- Announcements have one visibility switch, "Show on Clan Dashboard" (`is_published`);
  there is no pinning.
- Buttons (changed at the user's request, "green buttons are also welcome"): red with white
  text (`.btn-primary`/`.btn-secondary`) for most things; GREEN (`.btn-green`) for the
  "yes, do it" action - Save Changes, Create Event, Let In, Add Member, Send Them Their
  Sign-In Details, I Bought This, Add to My List; `.btn-quiet` is WHITE with a red outline, for backing out or
  anything risky (Cancel, Decline, Remove, Reset Password, Make a New Code, Delete Event,
  Select everyone/Clear). `.btn-outline` is the dashboard's My Wishlist. Every "are you
  sure?" uses the app's popup (`askFirst` / `confirmDialog`), never the browser's confirm().
  Cards that
  hold a form use `.form-card` (or render's `card:true` = `.page-card`): on desktop they are
  640px wide, centred, and their fields/buttons fill the card. Don't leave a form floating
  narrow on the left of a wide card.
- A new event gets different giver -> giftee pairs: `matching_service.solve_distinct`
  bans every pair from the clan's other events (falling back to just the latest event, then
  nothing, for tiny groups) and reports `repeated`. Don't draw with plain `solve`.
- Messages belong to one event: threads come from that event's draw and every
  thread page says which event it is. The event's Messages page shows the two threads as toggles,
  "Message to my Giftee (<name>)" and "Message to my Secret Santa"; opening one closes the
  other, and the one you just sent from stays open. Notifications are links to what they're about.
- Help: "Help & FAQ" (`/help`, `pageHelp` in app.js, everyone incl. not-in-a-clan) and "Admin
  Tutorials" (`/admin/tutorials`, last item under Manage My Clan, clan admins only) are
  tap-to-open question lists written for seniors: plain questions, numbered steps naming the
  exact button. When a button is renamed or a flow changes, update its answer there too.
- Sidebar look: the page you're on is a solid red bar; a group's pages (Manage My Clan, App
  Admin) sit on a lighter grey band. Settings, Help & FAQ and Sign Out sit together at the
  bottom of the menu (`bottom: true` in NAV).
- Sidebar order: My Dashboard first, then My Profile (changed at the user's request; photo, names, phone, household, about
  me, likes, colors, what not to give) ... Settings (bottom: text size, notifications on this
  device, password + Sign Out Other Devices, join another clan). Both are built by
  `pageSecuritySetup(forced, which)`; a brand-new account that must set up gets both on one
  page. `/security` only redirects to `/settings` (old links).
- Not in a clan yet (signed in, no clan, not the app admin): they still get the sidebar (My
  Dashboard, My Profile, Events, My Wishlist, My Messages, Settings). My Dashboard is two steps
  (`pageNoFamily`): "1. Set up your profile" then "2. Join your clan" - the clan code field
  stays locked until the profile has something in it (`profileStarted`: photo, about me,
  likes, colors or what not to give). Events/Wishlist/Messages show `pageNeedsClan`. While a
  join request waits, My Dashboard is `pageWaitingForApproval` (plus the profile step if it's
  still empty). There is no "start a clan" here - that's the /register link.
- One clan at a time, everywhere: every page reads FAMILY (the active clan) and the bell is
  scoped to it too (GET /notifications?family_id=X: that clan's plus ones about no clan). A
  tapped phone notification opens `/?clan=ID#/...` (sw.js, family_id in the push payload) and
  `pickFamily` switches to that clan. `navigate()` redraws if an older, slower page load
  finishes after a newer one (that's how the old clan's dashboard used to show after a switch).
- Live draw (event option "Draw names together, live", `events.live_draw`): for when everyone
  is in one room. Draw Names sets `events.reveal_at` = draw + 20s
  (`LIVE_DRAW_LEAD_SECONDS`); every open app polls GET /live-draw (every 2.5s while one of
  their live events waits for names, else every 30s, only while visible) and shows the same
  countdown (`startLiveReveal` -> `playGifteeReveal({endAt})`, synced with `server_now`),
  then each person's own giftee at the same moment. Until reveal_at, GET assignments/mine
  answers `waiting: true` with no name and POST .../reveal is a 409 - names never reach a
  phone early. Start Over clears reveal_at. The draw notification says "Names are being
  drawn now!" for these.
- Phone sign-in switches: the app admin's "People can sign in with a texted code" on All
  Clans (`app_settings` row `phone_login`, services/settings_service.py) turns texted codes
  off for everyone and hides the sign-in page's Email | Phone number toggle (GET /auth/options - which ALSO reports off when the server has no TWILIO_* settings, `sms_service.can_text`, so the live site never offers a text that can't be sent; on the live server the TWILIO_* keys are SetEnv lines in the site's .htaccess, not in .env)
  (GET
  /auth/options); each clan's "Members can sign in with a texted code" (Clan rules,
  `families.allow_phone_login`) turns it off for that clan. Someone in several clans may use
  a code if any of their clans allows it. send-code AND verify-otp both enforce this. The
  server-rendered fallback and /sms-optin pages still show the opt-in (Twilio reviews them).
- Server: SQLALCHEMY_ENGINE_OPTIONS pool_pre_ping + pool_recycle - the live MySQL drops idle
  connections, which made the first page load after a quiet spell fail ("MySQL server has
  gone away").
- Notifications also record what they're about (`family_id` / `event_id` /
  `announcement_id` on notifications): pass them to `notify()` / `notify_many()`
  (services/notification_service.py) for every new notification. Deleting an announcement,
  event (`purge_event`) or clan deletes its notifications from everyone's bell.
- Phone/computer notifications (Web Push): every notify() is also pushed
  (services/push_service.py, pywebpush, best-effort - a failed push never fails the request;
  404/410 subscriptions are forgotten). Keys VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY live in the
  server's .env (no keys = no push, bell still works). People turn it on per device on Profile
  & Security ("Notifications on this device"); iPhone/iPad only from the Home Screen app.
  A device belongs to whoever signed in on it last (resyncPush on boot); signing out stops it
  (signOut() in app.js - use it for every sign-out button). sw.js shows them and opens
  the link on tap. The worker is served at /sw.js (root scope - iPhones need it to cover
  the pages; the file is still app/static/sw.js) and old /static/ registrations are moved
  over silently on boot. "Send Me a Test" (POST /push/test) pushes to your own devices only,
  nothing in the bell. An Apple Watch shows them as the iPhone's while it's locked.
- A giftee's profile shows the Secret Santa a Message button with a note that it's anonymous.
- A giftee's wishlist is viewed on their profile (`/events/:id/clan/:userId`, top bar = their
  name); there is no separate "Their Wishlist" page (`/events/:id/giftee` only redirects, for
  old notifications). With codenames on, links go to the reveal page (`/my-person`) instead.
- Admins see an "Admin" card at the bottom of the dashboard (Manage My Clan). Manage My Clan
  (`/admin`) is a stack of centred cards: while the clan is new, a "Getting started" card
  FIRST (`gettingStartedCard`: 1. Invite your family, 2. Set up households (done once every
  member is in one - names can't be drawn before that; lists who's missing), 3. Create your
  first event, 4. Draw names - each ticked when done; every step not done says "Where: <link to the page>" except the
  next one, which has its button instead; the card goes away once all four are done - both checklists
  use `startStepsCard`), then clan name, clan rules, sales tax, name-only lists of events,
  members and households, each with its Manage... button underneath, then Post Announcement,
  and the registration code card LAST.
- Links (wishlist `link_url`) are validated and stored as absolute http(s) URLs to a real
  host name - no other schemes, user:password@, IP addresses, localhost or bare words
  (`normalize_link_url`; mirrored by `normalizeUrl` in app.js). Never put a raw
  user-typed URL in an href.
- Photos: real images only (Pillow), 8MB upload cap, gift photos shrunk to 1200px,
  profile photos cropped to a 512px square. Tests must upload real images.
- Members page (reworked at the user's request - it used to be a table of live text boxes):
  a PLAIN list (Display Name + "Clan admin" tag | Signs in with (email, else username) |
  Household | ONE Edit button). Edit opens a popup (`openMemberEditor`): Display Name, Email,
  Phone, Username, Household, Clan admin, green Save Changes, Cancel, and set apart below,
  Reset Password and Remove from Clan (each asks first). "Add a member" asks Display Name,
  phone, email (AT LEAST ONE of the two - that's how they sign in; changed at the user's
  request), household, clan admin - NO username (made from the display name, never shown).
  Phone only = they sign in on the Phone number side with a texted code: no password to send,
  must_change_password off, and it's refused (asks for an email) when texted codes are off for
  the clan or the server can't text. Adding someone or resetting a password shows
  `showSignInDetails`: website, then either "Sign in with: Phone number (555) 201-0100" (no
  password) or Email + temporary password, and ONE green "Send Them Their Sign-In
  Details" button (share sheet with the message written, else copy) - never "write this
  down". Joining is only ever set on the event - the Members page has no Joining column.
- Members page: "Add a Member" is ONE green button BELOW the list that opens a popup
  (`openAddMember` - changed at the user's request, it used to be a one-line card). Add
  household is still a one-line card on a desktop (`.inline-form`; stacked on a phone) above
  its table.
- Admin pages with a list (Households, Announcements): the add/post form card
  comes first at the top, the list below it (Members: list first, Add a Member button under it). Lists that show a household (Manage My Clan >
  Clan Members, Who's coming on the event page) put it in a right-hand column under a
  "Household" header.
- Joining an event yourself (added at the user's request): any clan member can join an event
  that's not drawn yet and not over - GET /families/:id/events/joinable (name + dates only of
  open, upcoming events they're not in) and POST /events/:id/join (refused once names are
  drawn or it's over; clan admins get an `event_joined` notification). Shown as "Events you
  can join" (green Join This Event) on the dashboard and the Events page, and as the checklist's
  Join an event step.
- Events are visible only to the people joining them (clan admins see all): a member's event
  list, event page, attendees, dishes, messages, wishlists and profiles-in-event are limited to
  events they're in (`require_event_access` in middleware/auth.py - use it for every new
  event-scoped endpoint). There is no clan-wide "My Clan" page in the sidebar: the people in an event are on
  that event's page / its event-scoped My Clan page (`/events/:id/clan`). The sidebar's My Wishlist and My Messages are event-aware
  (`eventChooser` in app.js, routes `/wishlist` and `/messages`): with one upcoming event
  they go straight to it; with several, a bare picker of cards showing only "<Event Name>
  Wishlist" / "<Event Name> Messages" (no giftee/date/theme/buttons - that full-detail layout
  is what the Events page and dashboard use, and is deliberately NOT shown here); with none,
  the "You're not joining any upcoming events..." message. Every event on the dashboard also
  has its own My Wishlist and View Event Details (a giftee is messaged from their profile, a
  Secret Santa from My Wishlist), and the event page has ONE button, My Wishlist (its Who's
  coming rows open each person's profile; a clan admin's Edit Details is in the Admin card). Only the admin's Manage My Clan lists every member.
- Joining with a clan code needs a clan admin's approval: POST /families/join only makes a
  `join_requests` row (kept OUT of family_members on purpose, so every membership check keeps
  meaning "really in") and notifies the clan admins. Until approved the person sees only a
  "Waiting for your clan admin" page (/auth/me `pending_families`) and nothing of the clan.
  Clan admins answer on the Members page ("Waiting for approval": Let In / Decline; Manage My
  Clan shows a "Waiting for you" card too). Declining just deletes the request; they can ask
  again. People a clan admin adds on the Members page, and whoever starts a clan, are in at
  once. "Make a New Code" (POST /families/:id/join-code) retires a leaked code.
  The code card on Manage My Clan also shows the registration link (/join/CODE, no #) as a QR
  code (GET /families/:id/join-qr.png, clan admin only, `qrcode` package, always https:// on
  the live site), with ONE share button: Share Registration Link (the phone's share sheet,
  else copy). No separate Copy Link / Share QR Code buttons (removed at the user's request):
  instead TAPPING the QR code shares the picture with the link in the text (joinQrHtml /
  wireJoinQr; saves it on a computer). The phone's long-press menu is off on it, because its
  "Share image" attaches the page address (/#/admin), not the registration link.
- A registration link (/join/CODE) opened by someone who ALREADY has an account: the "Is this
  the clan?" screen has "Already have an account? Sign in to join"; the sign-in page then says
  "Sign in to join <clan>", and after any sign-in (or if they were already signed in) boot()
  sends POST /families/join with the remembered PENDING_JOIN_CODE and shows the answer
  (JOIN_NOTICE) on the first page. If they're ALREADY in that clan, that clan opens
  (rememberClan) - not whichever clan the device used last. Never make them pick a second username.
- More than one clan: a person can be in several clans (Settings > "Join another
  clan": shows the code's clan name first, then asks to join - same approval). Settings >
  "Start a new clan" (added at the user's request) lets any signed-in account start its own
  clan and be its clan admin (POST /families; `can_start_clan` caps it at
  MAX_CLANS_STARTED = 5 started per account, app admin exempt), then opens it. The app shows one clan at a time: the sidebar
  brand becomes a "Clan" switcher once they're in 2+, and the choice is remembered per
  device (`pickFamily`/`switchClan` in app.js, localStorage `activeClanId`).
- App admin (`users.is_app_admin`, set in the database - not a clan role): sidebar "All
  Clans" (`/app-admin`, GET /app-admin/clans) lists every clan with its members, usernames,
  households, clan admins and the date and time each clan was created (no "start a clan" here);
  a clan can be renamed there (PATCH /app-admin/clans/:id). The sidebar's "App Admin" group also
  has All Events (`/app-admin/events`: every event in every clan - edit name/date, delete via
  `purge_event`) and All Users (`/app-admin/users`: every account - edit display name,
  username, phone, email with the Members page's rules (`apply_account_edits` in
  api/families.py), Reset Password (temporary, signs them out), Delete). Never anything about a
  draw. The app admin is its own account (`ss_admin`, in no clan) that signs in ONLY at
  /ss-admin (POST /auth/admin-login); the family sign-in and text-code sign-in refuse app
  admin accounts, and both answer the wrong kind of account with the same "Wrong username or
  password" (`_password_login` in api/auth.py). With no clan, its sidebar is just All Clans
  and nothing else - no profile; its "Change my password" card is on All Clans. (Unrelated
  to the old master-key /ss-admin, removed on purpose.) All Clans can delete a clan
  (DELETE /app-admin/clans/:id - everything in it, via `purge_event`; the people's accounts
  stay and show under "Not in any clan") and delete an account (DELETE /app-admin/users/:id
  - from every clan, refused while they're in a drawn event or are a clan's only admin).
- Wording: always say "event". Never "gift exchange" (user-facing text, errors, docs).
- Draw Names and Start Over each ask first in a popup (`confirmDialog` in app.js, Cancel is
  focused so a stray tap/Enter cancels): Draw Names lists who's joining and, in a yellow box,
  clan members NOT in the event yet ("Draw Names Anyway"); Start Over says it deletes the draw
  and the event's messages and asks "Are you sure?" ("Yes, Delete the Draw"). Use
  confirmDialog for other big, hard-to-undo actions too.
- There is no separate admin page for a single event. The event page (`/events/:id`) is the
  one place: for clan admins it ends with an Admin card (Draw Names / Start Over (Re-Draw
  Names), Archive Event, View Everyone's Wishlists, Delete Event). Event cards on
  Manage My Clan > Events open it (`/admin/events/:id` just redirects). Who's coming shows a
  household beside each name. Start Over also deletes the event's messages (kept, a
  reversed pair would reveal an old Secret Santa). A member who's in a drawn, unarchived
  event can't be removed from the clan until that draw is redone or archived; from
  not-yet-drawn events they're simply dropped.
- Any event can be deleted by the clan admin, old or archived, taking everything
  with it (draw, wishlists + photos, messages, dishes, its announcements) - that's how test
  data is cleaned up.
- Archiving (admin "Archive Event", status `completed`) turns an event into a
  view-only record. Everything stays readable (event page, dishes, messages, wishlists,
  profiles, purchase tags) but nothing can change: no messages, wishlist add/edit/delete/
  reorder, buy/unbuy, dishes, event edits, participants or re-draw. This is enforced
  server-side with `archived_error(ev)` (middleware/auth.py); every new write endpoint that
  belongs to an event must call it. The UI hides the controls too. Everyone finds archived
  (and any past) events on the sidebar's "Events" page (`/events`: upcoming on top, past below, one card
  per event laid out like the dashboard; `/past` redirects there). The admin's full list is
  Manage My Clan > Manage Events.
- Clan rules card on Manage My Clan: switches, each saving on tick - "Everyone can see and buy
  from every wishlist" (`open_wishlists`), "Gift cards are allowed on wishlists"
  (`allow_gift_cards`: off = a gift mentioning a gift card is refused and the other clan admins
  are notified with the exact words typed) and "Members can see past events"
  (`show_past_events`: off = members don't see events that are over, enforced in
  `require_event_access`; admins see all).
- Clans without households (added at the user's request, for groups of friends): the Clan rules
  switch "Don't use households" (`families.skip_households`, default off). On = no household
  anywhere (menu, both checklists, My Profile, Members, event pages and form, reports, help -
  `noHouses()` in app.js; use it for any new household UI), the draw needs none and anyone can
  draw anyone (`_ignores_households` in matching_service). It can only be changed while the clan
  has NO events (server-enforced, the checkbox is greyed out); household names/members
  themselves stay editable as before.
- Event edit page report (clan admins, under the form, `mountEventReport` in app.js, GET
  /events/:id/report): "No gifts on their wishlist yet" (Name | Household | Nudge, then "Nudge
  sent <date time>" from `event_participants.nudged_at`) and "Tried to add a gift card" (Name |
  Household | What they typed | When, from `gift_card_attempts`, written by
  `_refuse_gift_card`). POST /events/:id/nudge/:userId sends a `nudge` notification (bell +
  push) linked to Add a Gift Idea; the app shows an unread nudge as a popup
  (`showNudgePopup`, from refreshBadge - on boot, clan switch and when the app comes back
  into view). Purged with the event / the account.
- Wishlist deadline (`events.wishlist_deadline`, optional): no new gifts or changes after it; until then cron runs
  `flask send-reminders` each morning - a reminder to everyone with an empty wishlist, a list of
  them to the clan admins (services/reminder_service.py).
- Giftee reveal: nobody sees their giftee's name until they've watched the 15-second countdown on
  `/events/:id/my-person` (`playGifteeReveal`); until then every place that shows the giftee
  shows "Reveal My Giftee" instead (`gifteeLink`). Playing it calls
  POST /events/:id/assignments/mine/reveal; GET .../mine never counts as peeking.
- Wishlist priority is the order of the cards: no priority field anywhere; the owner
  long-presses a card on My Wishlist and drags it (`enableLongPressReorder`, saved with
  PUT /events/:id/wishlists/order). Everyone else sees that order, labelled Priority 1, 2...
  New gifts go to the bottom. The gift form is "What is it?" (always required - a photo
  alone is NOT a gift, removed at the user's request), "Notes" (multiline), "Web link", "Estimated
  price" (every gift), then an optional photo picker. "+ Bundle Up Another Thing" (its purpose, per the user: several smaller things
  added together as ONE gift so they make the gift amount - the hint and Help say so; no
  checkbox - changed at the user's request) adds another boxed thing with the SAME fields
  (What is it?, Notes, Web link, Estimated price, Photo; Remove link), up to 10 things in
  all: stored in `wishlists.bundle_parts` JSON (name, description, link_url, price,
  photo_path; a thing's photo is uploaded as `part_photo_<n>`, kept with `keep_photo`, which
  may only name that gift's own bundle photos). price_estimate stays the gift's own price;
  `total_price` = it + the bundled things'. It is ONE gift, bought as a whole; the card
  shows the bundled things under "Bundled with". Under the prices the form shows the
  estimated price with tax (the CLAN's `families.sales_tax_rate`, default 7.25 =
  California statewide, set once by the clan admin in the "Sales tax" card on Manage My Clan
  and used by every event - moved off the event form at the user's request; PATCH
  /families/:id `sales_tax_rate`) and a yellow reminder when that
  total is over the event's gift amount or under half of it - a reminder only, never
  blocks saving. Cards show "About $20.00 · $21.45 with tax" (`price_with_tax` of the total, rounded half-up
  in both server and app.js) and a bundle's contents.
- Event form (renderEventForm, reworked at the user's request): Event name, Date, Last day to
  add wishlist gifts, "People bring dishes to share", Who's joining - then everything optional
  (time, where, theme, game master, gift amount, Good to know, Name draw rules) under ONE
  tap-to-open "More options" (`details.more-options`, open when editing). Green Create
  Event / Save Changes; Cancel is a plain link. Same-household wording: "Family in the same
  household can draw each other".
- Event page extras: a Game master row (clan admin picks ONE attendee on the event form;
  editable after the draw) and a "Dishes to bring" card ONLY when the event has "People bring
  dishes to share" ticked (`events.dishes_enabled`, added at the user's request; new events
  from the form start unticked, existing events and API callers that don't say stay on;
  `_my_signup_error` refuses dish changes when it's off). Dish sign-up is open from the
  start, before and after the draw (changed at the user's request), and closes when the event
  is archived; someone taken off the event loses their entry; each attendee has ONE entry
  holding up to 10 dishes, which they can edit or remove (PUT/DELETE /events/:id/dishes/mine).
- Profile: photo, about me, likes, favorite colors, "what not to give me" live on
  `users` (PATCH /auth/me + /auth/me/photo) and are shown to the clan as an ID-style
  card on `/events/:id/clan/:userId` (photo beside details, wishlist cards below).
  The event's My Clan page (`/events/:id/clan`) is a name-sorted grid of photo + name tiles of the people joining THAT event (your own
  tile says "<Name> (You)").
  Favorite colors are up to 8 "#rrggbb" values picked with the browser's color picker
  (`favorite_colors` in the API, stored comma-joined in `users.favorite_color`) and shown as
  circles - never free text. Members only ever get `User.clan_dict()` for other people (no
  phone, email or username); `to_dict()` is for the user themselves and clan admins.
- Input validation: every endpoint reads its body with `json_body()` and cleans each field
  with the helpers in app/utils.py (`clean_text` with the field's max length, `normalize_email`,
  `parse_bool`, `parse_id`, `parse_amount`, `parse_colors`, `normalize_link_url`). They raise
  `InputError`, which create_app turns into a plain-language 400 - too-long text is refused,
  not silently cut. Page fields carry the same `maxlength`. Bad input must never be a 500
  (test_every_write_endpoint_rejects_bad_input_cleanly).
- "Larger text on this device" (Settings, localStorage `largeText`) sets
  `html.large-text` (root 21px instead of 17px); size new things in rem so they scale with it.
- Sessions last 90 days (`JWT_DAYS`) - being signed out is the hardest part for older family
  members. The cookie's JWT carries `users.session_version`; bumping it signs that person
  out everywhere (new password - which re-issues the current cookie - admin password reset,
  removal from the clan, "Sign Out Other Devices" on Settings). IP rate limits
  (`otp_service.check_ip_rate_limit`) are counted in the `rate_limit_hits` table because
  production runs several app processes; the app refuses to start outside debug/testing
  with config.py's placeholder secrets.
- Dropped connections: static/js/api.js never lets the browser's own "Failed to fetch" /
  "Load failed" reach the screen - a request that can't get through shows "We couldn't reach
  Secret Santa. Please check your internet connection and try again." GETs and sign-in
  (login-password, admin-login) are retried once after 1.5s; other writes are never resent
  automatically (a lost response could otherwise add a gift twice).
- Run pytest before declaring any task done.
- Deploy target: Namecheap cPanel Python app (passenger_wsgi.py entry).

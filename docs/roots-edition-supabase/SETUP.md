# My Kitchen sign-in: Supabase setup (Roots Edition)

Written 2026-12-08 for the code in build **v19** (`account.js`, `supabase-config.js`, `vendor/supabase.js`).
Status today: **not set up.** Live `supabase-config.js` has an empty URL and key, so sign-in is off and everything saves on the device only.

Supabase's screens change names now and then. Where a menu name below doesn't match, look for the nearest one. Lines marked **[VERIFY]** are things I could not check from here.

## What sign-in does once it's on
- A parent types their email, gets a code by email, and types the code. There are no passwords.
- What syncs: favorites, allergen filters, grocery list, age setting, household counts, weekly checks, and their own recipes.
- What does NOT sync unless the parent turns it on: the family's food needs (avoid list), because it can reveal a child's allergies.
- "Delete my synced data" removes their row from the database. It does **not** remove their login (their email stays in Supabase). See step 9.

## Before you start: costs and limits (free plan) [VERIFY on supabase.com/pricing]
- Free plan: up to 2 projects, 500 MB database, 50,000 monthly active users. No card needed.
- **A free project pauses after about a week with no activity.** While paused, sign-in and sync fail (the rest of the app keeps working). You restore it from the dashboard.
- **Supabase's built-in email sender is for testing only.** It sends only a few emails an hour and only to addresses on your Supabase team. For real families you need your own email sender (step 6).

## Steps

1. **Create the project.** At supabase.com, sign up (you do this, not Claude), then choose New project.
   - Name: `roots-edition`. Region: East US (closest to Providence).
   - Save the database password in your password manager. The app never uses it.

2. **Create the table.** Go to SQL Editor → New query, paste all of `01-roots_user_data.sql`, and press Run.
   - The results at the bottom should show `roots_user_data | true | 4` (Row Level Security on, 4 rules).

3. **Turn on email sign-in with a code.** Go to Authentication → Sign In / Providers → Email.
   - Email provider: **on**. Allow new users to sign up: **on**. Confirm email: **on**.
   - Email OTP length: **6** (the app says "6-digit code"; it accepts up to 10).
   - Email OTP expiry: 600 seconds (10 minutes) is plenty.

4. **Make the emails send a code, not a link.** Go to Authentication → Emails → Templates.
   - The app reads a typed code, so a link alone won't work. In **both** the "Magic Link" and the "Confirm signup" templates, show the code with `{{ .Token }}`.
   - Example body:
     `Your Roots Edition code is {{ .Token }}. It works for 10 minutes. If you didn't ask for it, ignore this email.`
   - Subject example: `Your Roots Edition code`

5. **Set the site address.** Go to Authentication → URL Configuration and set Site URL to `https://global-toddler-table.pages.dev`. The app doesn't use links that return to the site, so there are no redirect URLs to add.

6. **Add your own email sender** (needed before real families use it). Go to Authentication → Emails → SMTP Settings and turn on custom SMTP.
   - Free choices [VERIFY current limits]: Resend (free tier), Brevo (free tier). Both need a sending address on a domain you control, or their test domain.
   - Then raise Authentication → Rate Limits → emails per hour to something sensible (for example 30).

7. **Run the safety check** on this Mac, before anything goes live:
   ```bash
   bash ~/Downloads/roots-edition-supabase-setup/check-supabase.sh https://YOURPROJECT.supabase.co
   ```
   It asks for the **anon / publishable** key (Project Settings → API Keys, or the Connect button). Paste it and nothing shows on screen. Every line must say PASS: project answers, email on, sign-ups allowed, a stranger can't read rows, a stranger can't write.
   Never paste the `service_role` / secret key anywhere. The script refuses it.

8. **Switch sign-in on in the app.** In a copy of the live folder, edit `supabase-config.js`:
   ```js
   window.ROOTS_SUPABASE = {
     url: 'https://YOURPROJECT.supabase.co',
     anonKey: '<the anon / publishable key>'
   };
   ```
   The anon key is meant to be public; the table rules from step 2 are what protect the data.
   Bump the cache name in `sw.js` (v19 → v20) so phones pick up the change, then upload the **whole** folder to Cloudflare.
   Claude can prepare this folder for you once you give the URL. You paste the key yourself.

9. **Test it by hand** (two devices or two browsers):
   - Sign in on device A. The email arrives with a 6-digit code, and the code works.
   - Add a favorite and your own recipe on A. Sign in on B with the same email; they appear (B may reload once).
   - A wrong code shows "That code didn't work…".
   - "Delete my synced data" on A, then check Table Editor → `roots_user_data`: that person's row is gone.
   - In Authentication → Users, the email is still listed. To remove someone completely on request, delete them there (their row would also go, through `on delete cascade`).

## Before launch: decisions for you (not technical)
- A short privacy note in the app: what is stored (email, settings, own recipes; food needs only if the parent turns on sharing), where (Supabase, US region), how to delete it. Claude can draft it for your approval.
- Who handles "please delete my account" emails, and how fast.
- Whether to keep sign-in at all on the free plan, given the pause after a quiet week.

## Files in this folder
- `01-roots_user_data.sql`: the table, its 4 rules, a 1 MB per-person size cap, and a check query.
  Tested 2026-12-08 on Postgres 16 with a stand-in for Supabase's roles and `auth.uid()` (not on a real Supabase project):
  runs cleanly twice; 16/16 access checks pass (own row create/update/read/delete; no reading, writing, overwriting or
  taking over another person's row; signed-out visitor refused; 2 MB refused; deleting a login removes its row).
- `check-supabase.sh`: the outside-in safety check (step 7).
- `SETUP.md`: this guide.

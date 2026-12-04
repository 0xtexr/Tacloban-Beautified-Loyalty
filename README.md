# Tacloban Beautified Loyalty Club

A mobile-friendly six-visit loyalty website for Tacloban Beautified. Customers register and log in to view their personal loyalty card and QR code. Authorized clinic staff sign in separately, scan a customer's QR code, confirm a visit, and redeem rewards after six visits.

## What's included

- Real customer registration and sign-in using Supabase Auth (no demo accounts)
- Individual, authorized staff/admin logins
- A unique QR code for every customer
- Camera scanning and manual QR-code entry fallback
- One visit per member per Manila calendar day
- A maximum of six visits on each card
- Reward redemption and a new card cycle after the sixth visit
- Visit history, birthday list, monthly reports, member leaderboard, reward totals and staff-attributed activity
- Mobile-first customer and admin screens

## 1. Connect Supabase

1. Create a Supabase project at https://supabase.com/.
2. In Supabase, open **SQL Editor → New query**.
3. Open `supabase-schema.sql` in this repository, copy the entire file into SQL Editor, and click **Run**. It is designed to create the tables, authentication trigger, security policies and protected functions. It also includes safe upgrades for birthday fields, team attribution, reports and in-app notifications.
4. In **Authentication → Sign In / Providers**, enable Email sign-in. Keep email confirmation enabled for production and configure a reliable SMTP sender before inviting many customers.
5. In Supabase **Project Settings → API Keys**, copy the **Project URL** and **Publishable key** (older projects may label the browser-safe key `anon`).
6. The live repository is already connected to the active clinic project using its browser-safe Project URL and Publishable Key. Do not replace these with a secret key. If rebuilding the project elsewhere, put the matching Project URL and Publishable Key into `config.js`:
   ```js
   window.BEAUTIFIED_SUPABASE_URL = "https://YOUR-PROJECT.supabase.co";
   window.BEAUTIFIED_SUPABASE_ANON_KEY = "YOUR_SUPABASE_PUBLISHABLE_KEY";
   window.BEAUTIFIED_REWARD_NAME = "Exclusive Beauty Treat";
   window.BEAUTIFIED_PRODUCTION_MODE = true;
   ```
7. Commit the updated `config.js`. The URL and publishable/anon key are browser-safe only when Row Level Security remains enabled. **Never put a Supabase secret key or service_role key in this repository or any browser file.**

## 2. Publish with GitHub Pages

1. In this repository, open **Settings → Pages**.
2. Under **Build and deployment → Source**, choose **GitHub Actions**.
3. The workflow at `.github/workflows/pages.yml` deploys the root folder to GitHub Pages whenever a commit is pushed to `main`.
4. Open the **Actions** tab and wait for the **Deploy Tacloban Beautified Loyalty Club to GitHub Pages** workflow to finish successfully.
5. Your address will be:
   `https://0xtexr.github.io/Tacloban-Beautified-Loyalty/`

## 3. Configure Supabase redirects (one dashboard setting still required)

Open Supabase **Authentication → URL Configuration**:

- Site URL: `https://0xtexr.github.io/Tacloban-Beautified-Loyalty/`
- Add this exact address to Allowed Redirect URLs: `https://0xtexr.github.io/Tacloban-Beautified-Loyalty/`

The customer registration code sends email confirmation back to the current website URL. Supabase still needs the published address on its allow-list.

## 4. Create the owner's real admin account

1. Open the published website and choose **Register**.
2. Register with the owner's clinic email, name, mobile number and password. Verify the email and sign in once.
3. In Supabase SQL Editor, run this query after replacing the email with the exact registered email:
   ```sql
   insert into public.admins (user_id, display_name)
   select id, 'Desiree Costin'
   from auth.users
   where lower(email) = lower('OWNER-EMAIL@example.com')
   on conflict (user_id) do update
   set display_name = excluded.display_name;
   ```
4. Sign out and sign in again through the **Admin** tab using that email and password.

## 5. Give team members individual admin logins

Each team member should register their own account and verify their email. The owner can then authorize all team accounts in one query, replacing the sample names and emails:

```sql
insert into public.admins (user_id, display_name)
select u.id, team.display_name
from (values
  ('staff1@example.com', 'Staff Member One'),
  ('staff2@example.com', 'Staff Member Two'),
  ('reception@example.com', 'Receptionist')
) as team(email, display_name)
join auth.users u on lower(u.email) = lower(team.email)
on conflict (user_id) do update
set display_name = excluded.display_name;
```

Staff sign in with their own email and password through the **Admin** tab. Do not share the owner's password. To revoke a staff member's admin access, run:

```sql
delete from public.admins
where user_id = (
  select id from auth.users
  where lower(email) = lower('STAFF-EMAIL@example.com')
);
```

## 6. Daily clinic use

1. The customer signs in and opens her loyalty QR code.
2. Staff signs in using their authorized Admin account and taps **Scan with camera**.
3. Scan the member QR, verify the displayed customer and progress, then confirm the visit.
4. The database records the staff member, updates the card and posts an in-app notification.
5. A customer can receive one stamp per Manila calendar day and a maximum of six stamps per card. These rules are enforced by database functions.
6. When the card reaches six visits, redeem the reward to start the next card cycle.

## 7. Test before launch

- [ ] Complete the Supabase SQL setup successfully.
- [ ] Add the Supabase Project URL and publishable key to `config.js`.
- [ ] Enable GitHub Pages using GitHub Actions.
- [ ] Confirm the deployed page shows **LIVE • SECURE DATABASE**.
- [ ] Register and verify a test customer account.
- [ ] Promote the owner account in `public.admins`.
- [ ] Add each staff account individually.
- [ ] Test QR scanning on a phone using the HTTPS GitHub Pages URL.
- [ ] Test duplicate check-in blocking, six-visit limit, reward redemption and reporting.

## Notes

- GitHub Pages hosts the static HTML, CSS and JavaScript. Supabase stores customer accounts and loyalty records.
- The website is published with the database settings intentionally blank until the owner inserts the real Project URL and publishable key.
- Notifications in this build are in-app notices, not SMS, email or push notifications.
- Do not put Supabase secret/service-role keys in GitHub, HTML, JavaScript or any publicly served file.

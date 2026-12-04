# Tacloban Beautified Loyalty Club — Production Setup

A mobile-responsive six-visit loyalty-card website for Tacloban Beautified. This build is **production-first**: there are no demo admin/customer credentials and no browser-only demo sign-in. The registration and login forms stay disabled until a real Supabase project has been connected.

## What's included

### Customer experience
- Real account registration and login using Supabase Auth
- Optional birthday field for birthday greetings/offers
- Unique personal QR code and Save QR button
- Six-visit digital loyalty card and card-cycle number
- Visit history and in-app notifications after visits or reward redemption
- Notification read/mark-read control

### Clinic team experience
- Separate Admin login tab
- Individual admin accounts for each team member; no shared password
- QR camera scan and manual QR-code lookup fallback
- Review customer identity and stamp count before confirming a visit
- Database-enforced six-stamp maximum and one stamp per Manila calendar day
- Reward redemption and new six-visit card cycle
- Customer directory and per-member visit history
- Dashboard reports: today's check-ins, visits per month for the last six months, birthdays this month, top members by lifetime visits, total rewards redeemed, and recent staff-attributed activity
- Each new visit and redemption records the staff display name at the time of the action

## 1. Create and configure the Supabase project

1. Create a project at [Supabase](https://supabase.com/). Choose a nearby supported region, such as Singapore, if available.
2. Open **SQL Editor → New query**.
3. Open `supabase-schema.sql` from this project, copy the entire file, paste it into the SQL Editor, and run it. The file includes the original schema plus safe upgrades for birthdays, team attribution, in-app notifications, and dashboard reporting. It is designed to be run after the earlier schema too; the new columns use `IF NOT EXISTS`.
4. In **Authentication → Sign In / Providers**, enable Email. Keep email confirmation enabled for production so users must verify ownership of their email address. Configure custom SMTP in Supabase before launch if you need dependable customer confirmation emails at scale; the built-in email service may be rate-limited.
5. In **Project Settings → API Keys** (or the project's Connect/API page), copy the **Project URL** and **Publishable key**. Older projects may call the browser-safe key `anon`.
6. Open `config.js` and paste those two values:

   ```js
   window.BEAUTIFIED_SUPABASE_URL = "https://YOUR-PROJECT.supabase.co";
   window.BEAUTIFIED_SUPABASE_ANON_KEY = "YOUR_SUPABASE_PUBLISHABLE_KEY";
   window.BEAUTIFIED_REWARD_NAME = "Exclusive Beauty Treat";
   window.BEAUTIFIED_PRODUCTION_MODE = true;
   ```

   The publishable/anon key is meant for the browser **only when Row Level Security is enabled and configured**, as it is in the SQL file. Never place a Supabase secret or legacy `service_role` key in `config.js`, HTML, JavaScript, GitHub, or any browser file. Those keys bypass Row Level Security. See [Supabase API key guidance](https://supabase.com/docs/guides/getting-started/api-keys) and [data security guidance](https://supabase.com/docs/guides/database/secure-data).

7. Save `config.js`. The header badge will change from **SETUP REQUIRED** to **LIVE • SECURE DATABASE** once the project URL and publishable key are valid and the Supabase library loads.

## 2. Create the owner's real admin account

The owner should use a real clinic-controlled email address and a unique password.

1. Open the deployed site and choose **Register**.
2. Register using the owner's name, clinic email, mobile number, and password. Birthday is optional.
3. Verify the email using the Supabase confirmation email, then sign in once so you know the account works.
4. In the Supabase dashboard, open **SQL Editor → New query** and run the following. Replace the email with the exact email used in registration and change the display name:

   ```sql
   insert into public.admins (user_id, display_name)
   select id, 'Desiree Costin'
   from auth.users
   where lower(email) = lower('OWNER-EMAIL@example.com')
   on conflict (user_id) do update
   set display_name = excluded.display_name;
   ```

5. Sign out of the member account, choose the website's **Admin** tab, and sign in using the owner's same email and password. The account is now authorized for the staff dashboard.

If the SQL inserts zero rows, first check that the account exists in **Authentication → Users**, that the email is verified if confirmation is enabled, and that the SQL email matches exactly.

## 3. Give each team member their own admin login

Do not share the owner's email or password. Each staff member should have a separate login so the audit report can identify who performed each check-in or redemption.

1. Ask each team member to open the website's **Register** tab and create an account using their own clinic-approved email, full name, mobile number, and a private password.
2. They should verify their email and tell the owner once registration is complete. Until authorized, the account is an ordinary customer account and cannot access the Admin dashboard.
3. The owner runs this SQL in Supabase, replacing the sample rows with the actual team emails and display names:

   ```sql
   insert into public.admins (user_id, display_name)
   select u.id, team.display_name
   from (values
     ('owner@example.com', 'Desiree Costin'),
     ('staff1@example.com', 'Staff Member One'),
     ('staff2@example.com', 'Staff Member Two')
   ) as team(email, display_name)
   join auth.users u on lower(u.email) = lower(team.email)
   on conflict (user_id) do update
   set display_name = excluded.display_name;
   ```

4. Each person now signs in through the **Admin** tab with their own email and password. Only accounts in `public.admins` get admin privileges. Team accounts are excluded from the customer loyalty directory and member totals.
5. When a team member leaves, remove that account's admin access in Supabase SQL Editor:

   ```sql
   delete from public.admins
   where user_id = (select id from auth.users where lower(email) = lower('STAFF-EMAIL@example.com'));
   ```

   This removes admin access; it does not delete the underlying login. For complete offboarding, also disable/delete that user in **Authentication → Users** after confirming they no longer need access.

## 4. Publish the website with Netlify

This is a static website; the database and login service remain in Supabase. Netlify hosts the HTML/CSS/JavaScript files.

1. Download the project ZIP and extract it on your computer.
2. Confirm the extracted `tacloban-beautified-loyalty` folder contains `index.html`, `styles.css`, `app.js`, `config.js`, and `supabase-schema.sql`.
3. Log in to [Netlify](https://app.netlify.com/). Open [Netlify Drop](https://app.netlify.com/drop).
4. Drag the **extracted project folder** (not the ZIP itself) onto the deploy area. Netlify publishes it and gives you a URL ending in `.netlify.app`. Netlify's official instructions say to unzip first and drag the folder containing the website files. See [Netlify manual deploy documentation](https://docs.netlify.com/deploy/create-deploys/).
5. Open the new website URL on your phone. Check that the header says **LIVE • SECURE DATABASE** and that registration works.
6. In Supabase, open **Authentication → URL Configuration**. Set **Site URL** to your Netlify URL (for example, `https://your-site-name.netlify.app`). Add that same URL and `https://your-site-name.netlify.app/**` to the allowed Redirect URLs. These settings control where confirmation and password-reset links return. See [Supabase redirect URL guidance](https://supabase.com/docs/guides/auth/redirect-urls).
7. Test the whole customer and staff flow before announcing the site: register a test member, confirm email, log in, open their QR, sign in as admin on a separate phone, scan, confirm one visit, verify the customer notification, and confirm the admin report shows the correct staff name.
8. If you have a custom domain, connect it from Netlify's **Domain management** after the first site deployment, then update Supabase's Site URL and allowed Redirect URLs to the final domain.

Netlify's drag-and-drop upload is the simplest first publish. When you update the site later, upload the updated extracted folder again through the site's Deploys page, or connect a Git repository for automatic deployments.

## 5. How staff use it at the clinic

1. The customer signs in and opens her digital loyalty card.
2. The team member signs in using their own authorized account, taps **Scan with camera**, and scans the customer's QR.
3. Confirm the displayed customer and visit count, then tap **Confirm today's visit**.
4. The database adds one stamp, writes the staff member's name into the audit log, and creates an in-app notification for the customer.
5. A member can earn no more than one stamp per Manila calendar day and no more than six stamps on the active card. The database, not just the screen, enforces those limits.
6. At six visits, the Admin redeems the reward. The redemption is logged with the staff name, and the next card starts at zero visits.

## 6. What the reports mean

- **Today's check-ins:** visit stamps recorded on the current calendar day in Asia/Manila.
- **Visits by month:** all successful visit stamps in each of the last six calendar months, including visits from previous card cycles.
- **Birthdays this month:** registered customers who provided a birthday matching the current Manila month. Birthday is optional; ask customers before recording it and use it only for the clinic's stated loyalty purpose.
- **Top members:** the five customers with the most lifetime visit stamps; staff accounts are excluded.
- **Rewards redeemed:** total successful reward-redemption events.
- **Recent activity:** check-ins and redemptions with the staff name saved when each action was performed.
- **Customer notifications:** in-app updates visible the next time the member opens their loyalty account. These are not SMS, push notifications, or email notifications.

The earlier visit history from before this upgrade may not contain a staff name. New check-ins and redemptions after this SQL upgrade record the staff name.

## 7. Before launch checklist

- [ ] Supabase project created and SQL file executed successfully
- [ ] `config.js` contains the Project URL and publishable/anon key only
- [ ] Never put the Supabase secret/service-role key in front-end code
- [ ] Email confirmation is configured and tested
- [ ] Owner account registered, verified, and promoted in `public.admins`
- [ ] Every staff member has a separate account and is promoted in `public.admins`
- [ ] Customer accounts are not confused with staff accounts
- [ ] Netlify site is deployed over HTTPS
- [ ] Supabase Site URL and allowed Redirect URLs use the published site URL
- [ ] QR scan, one-per-day limit, six-visit cap, redemption, reports, and member notification are tested on actual phones
- [ ] Staff access is removed promptly when a person leaves the clinic

## Notes and limitations

- The ZIP is a website project, not a hosted service. The owner must create the Supabase and Netlify accounts and perform the setup steps above.
- This version creates in-app notifications. SMS, email visit confirmations, and push notifications require a separately configured notification provider/backend and are not claimed as enabled.
- The front-end code can contain the Supabase publishable key; it must never contain a secret/service-role key. The database authorization rules and RLS remain essential.
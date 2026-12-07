# Gmail welcome-email setup

This script sends registration-success emails from the clinic's Gmail account. The website never receives the Gmail password or webhook secret.

## 1. Create the Google Apps Script
1. Sign in to the clinic Gmail account and open https://script.google.com/home/start.
2. Replace the starter code with the contents of GoogleAppsScript.gs in this folder.
3. Open Project Settings, then Script Properties, and add WELCOME_EMAIL_WEBHOOK_SECRET with a long random value (at least 32 characters). Keep it private.

## 2. Deploy it as a web app
1. Click Deploy, then New deployment.
2. Select Web app.
3. Set Execute as to Me.
4. Set Who has access to Anyone.
5. Deploy and copy the Web app URL ending in /exec.

Google may ask you to authorize Gmail sending permissions. Approve this for the clinic Gmail account.

## 3. Add two private Supabase Edge Function secrets
Open https://supabase.com/dashboard/project/gagmfgjzmebndrmxhzui/functions/secrets and add:
- GOOGLE_APPS_SCRIPT_URL = the deployed Web app URL
- WELCOME_EMAIL_WEBHOOK_SECRET = exactly the same secret used in the Apps Script property

Do not place either value in GitHub, website code, or a public chat.

## 4. Test
Register a new test member using an inbox you can access. They should enter the loyalty dashboard immediately and then receive the welcome email from the clinic Gmail account.

If you edit the Apps Script, create a new deployment version and update the URL in Supabase if it changes.
/**
 * Tacloban Beautified Loyalty Club — Gmail registration welcome email.
 * Deploy as a Google Apps Script Web App. The secret is stored in Script Properties.
 */
const CLINIC_NAME = "Tacloban Beautified Aesthetic Clinic";
const CLINIC_EMAIL = "taclobanbeautified@gmail.com";
const LOYALTY_URL = "https://0xtexr.github.io/Tacloban-Beautified-Loyalty/";

function doPost(e) {
  try {
    const payload = JSON.parse((e && e.postData && e.postData.contents) || "{}");
    const expectedSecret = PropertiesService.getScriptProperties().getProperty("WELCOME_EMAIL_WEBHOOK_SECRET");
    if (!expectedSecret || !payload.secret || payload.secret !== expectedSecret) return jsonResponse({ sent: false, error: "Unauthorized request." });
    const to = String(payload.to || "").trim().toLowerCase();
    const name = String(payload.name || "there").trim().slice(0, 80) || "there";
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) return jsonResponse({ sent: false, error: "A valid recipient email is required." });
    const safeName = escapeHtml(name);
    const subject = "You are successfully registered — Tacloban Beautified Loyalty Club";
    const htmlBody =
      '<div style="margin:0;padding:32px 12px;background:#fffaf9;font-family:Arial,sans-serif;color:#302a2c">' +
      '<div style="max-width:560px;margin:0 auto;background:#fff;border:1px solid #f0e3e1;border-radius:16px;overflow:hidden">' +
      '<div style="padding:30px 28px 22px;text-align:center;background:#fff9f3">' +
      '<div style="font-family:Georgia,serif;font-size:28px;letter-spacing:2px;color:#b58a36">TB</div>' +
      '<div style="font-size:11px;letter-spacing:2px;color:#9a7478;margin-top:4px">TACLOBAN BEAUTIFIED</div>' +
      '<div style="font-size:9px;letter-spacing:3px;color:#a48a70;margin-top:5px">AESTHETIC CLINIC</div></div>' +
      '<div style="padding:30px 28px">' +
      '<p style="font-size:13px;color:#9a7478;letter-spacing:1.5px;font-weight:bold">WELCOME TO THE BEAUTY CLUB</p>' +
      '<h1 style="font-family:Georgia,serif;font-weight:normal;font-size:29px;line-height:1.2;margin:8px 0 16px">You are officially in, ' + safeName + '!</h1>' +
      '<p style="font-size:15px;line-height:1.8;color:#6f6568">Your Tacloban Beautified Loyalty Club registration was successful. Your account is ready, and you can now collect a loyalty stamp each time you visit.</p>' +
      '<div style="margin:24px 0;padding:18px;border:1px solid #efdfdd;border-radius:10px;background:#fffaf9">' +
      '<strong style="font-size:13px;color:#8f626a">Your loyalty journey starts here</strong>' +
      '<p style="font-size:13px;line-height:1.7;color:#756b6e;margin:8px 0 0">Collect 6 visits to unlock your beauty reward. Your progress and personal QR code are available inside your account.</p></div>' +
      '<p style="text-align:center;margin:26px 0"><a href="' + LOYALTY_URL + '" style="display:inline-block;padding:14px 22px;border-radius:7px;background:#b9828a;color:#fff;text-decoration:none;font-size:12px;font-weight:bold;letter-spacing:1px">OPEN MY LOYALTY ACCOUNT</a></p>' +
      '<p style="font-size:12px;line-height:1.7;color:#93888b">Thank you for choosing Tacloban Beautified. We look forward to seeing you!</p>' +
      '<p style="font-family:Georgia,serif;font-size:17px;color:#9b7379;margin-bottom:2px">With love,</p>' +
      '<p style="font-size:12px;color:#73686b;margin-top:0">Tacloban Beautified Aesthetic Clinic</p></div>' +
      '<div style="padding:16px 22px;text-align:center;background:#fff7f5;border-top:1px solid #f1e4e1;font-size:10px;color:#9b8c8e">This is an automatic membership email. For assistance, reply to this email or contact ' + CLINIC_EMAIL + '.</div></div></div>';
    GmailApp.sendEmail(to, subject, "Your Tacloban Beautified Loyalty Club registration was successful. Open your account: " + LOYALTY_URL, { htmlBody: htmlBody, name: CLINIC_NAME, replyTo: CLINIC_EMAIL });
    return jsonResponse({ sent: true });
  } catch (error) {
    console.error("Welcome email error:", error && error.message ? error.message : error);
    return jsonResponse({ sent: false, error: "The welcome email could not be sent." });
  }
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"]/g, function(ch) { return ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"' : "&quot;" })[ch]; });
}

function jsonResponse(payload) {
  return ContentService.createTextOutput(JSON.stringify(payload)).setMimeType(ContentService.MimeType.JSON);
}
/* Tacloban Beautified Loyalty Club — production client */
(() => {
  "use strict";
  const $ = (s) => document.querySelector(s);
  const MAX = 6;
  const rewardName = window.BEAUTIFIED_REWARD_NAME || "Exclusive Beauty Treat";
  const ready = !!(window.BEAUTIFIED_SUPABASE_URL && window.BEAUTIFIED_SUPABASE_ANON_KEY &&
    window.supabase && typeof window.supabase.createClient === "function");
  // Keep browser sessions on this device so members do not need to sign in on every visit.
  // Supabase stores the refresh token in localStorage and refreshes access tokens automatically.
  const authOptions = {
    auth: {
      storage: window.localStorage,
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true
    }
  };
  const db = ready ? window.supabase.createClient(
    window.BEAUTIFIED_SUPABASE_URL,
    window.BEAUTIFIED_SUPABASE_ANON_KEY,
    authOptions
  ) : null;
  let mode = "memberLogin", user = null, members = [], report = {}, membershipActivity = [], activityOffset = 0, activityHasMore = false, missedVisitMemberId = null, selectedPhotoMemberId = null, profilePhotoUrls = {}, scanner = null, scannerRunning = false, scanLock = false, scannerStarting = false, checkinInProgress = false, scanRequestSequence = 0, scanned = null, toastTimer = null, pendingConfirmationEmail = "";

  let canManageMembers = false;
  let qrRenderSequence = 0;
  const libraryPromises = Object.create(null);

  async function loadBrowserLibrary(globalName, sources) {
    if (typeof window[globalName] === "function") return window[globalName];
    if (libraryPromises[globalName]) return libraryPromises[globalName];

    libraryPromises[globalName] = (async () => {
      let lastError = null;
      for (const src of sources) {
        try {
          await new Promise((resolve, reject) => {
            const script = document.createElement("script");
            script.src = src;
            script.async = true;
            script.onload = resolve;
            script.onerror = () => reject(new Error("Could not load " + globalName));
            document.head.appendChild(script);
          });
          if (typeof window[globalName] === "function") return window[globalName];
          lastError = new Error(globalName + " did not initialize.");
        } catch (error) {
          lastError = error;
        }
      }
      throw lastError || new Error(globalName + " is unavailable.");
    })().finally(() => { libraryPromises[globalName] = null; });
    return libraryPromises[globalName];
  }

  const esc = (v) => String(v == null ? "" : v).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const initials = (n) => String(n || "TB").trim().split(/\s+/).slice(0,2).map(x => x[0] || "").join("").toUpperCase() || "TB";
  const date = (v) => { if (!v) return "—"; const d = new Date(v); return Number.isNaN(d.getTime()) ? "—" : d.toLocaleDateString("en-PH",{month:"short",day:"numeric",year:"numeric"}); };
  const birthday = (v) => { if (!v) return "Not provided"; const d = new Date(String(v).slice(0,10)+"T00:00:00"); return Number.isNaN(d.getTime()) ? "Not provided" : d.toLocaleDateString("en-PH",{month:"long",day:"numeric"}); };
  const fullBirthday = (v) => { if (!v) return "Not provided"; const d = new Date(String(v).slice(0,10)+"T00:00:00"); return Number.isNaN(d.getTime()) ? "Not provided" : d.toLocaleDateString("en-PH",{month:"short",day:"numeric",year:"numeric"}); };
  const dateTime = (v) => { if (!v) return "—"; const d = new Date(v); return Number.isNaN(d.getTime()) ? "—" : d.toLocaleString("en-PH",{timeZone:"Asia/Manila",month:"short",day:"numeric",year:"numeric",hour:"numeric",minute:"2-digit"}); };
  const isNewRegistration = (v) => { const t = v ? new Date(v).getTime() : NaN; return Number.isFinite(t) && Date.now() >= t && Date.now() - t < 7 * 24 * 60 * 60 * 1000; };
  const manilaToday = () => new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Manila",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
  function message(text, type) { $("#authMessage").textContent = text || ""; $("#authMessage").className = "form-message" + (type ? " " + type : ""); }
  function isEmailRateLimit(error) {
    const text = String(error?.message || "") + " " + String(error?.code || "");
    return Number(error?.status || error?.statusCode || 0) === 429 ||
      /over_email_send_rate_limit|email rate limit exceeded|too many requests/i.test(text);
  }

  function authFriendlyMessage(error) {
    if (isEmailRateLimit(error)) {
      return "Supabase's built-in email sender has reached its shared project limit of 2 emails per hour. This request was blocked before an email could be sent. Please do not keep pressing Register or Forgot password. The permanent fix is to connect a custom SMTP email provider for the clinic.";
    }
    const text = String(error?.message || "");
    if (/already registered|user already exists|already been registered/i.test(text)) {
      return "This email may already have an account. Please use Member login or Admin login instead. Use Forgot password if you no longer remember the password.";
    }
    if (/email not confirmed/i.test(text)) {
      return "Your email has not been confirmed yet. Open the newest confirmation email, or use Resend confirmation email on the Register tab.";
    }
    return text || "Something went wrong. Please try again.";
  }

  // Browser-side guard against accidental repeated email requests.
  // Supabase remains the authoritative rate limiter; this only prevents rapid taps
  // from the same browser and does not increase the provider's project-wide quota.
  function beginEmailCooldown(action, email) {
    const key = "tb_loyalty_email_cooldown_" + action + "_" + String(email || "").trim().toLowerCase();
    const now = Date.now();
    try {
      const until = Number(localStorage.getItem(key) || 0);
      if (until > now) {
        const seconds = Math.ceil((until - now) / 1000);
        throw new Error("Please wait " + seconds + " seconds before requesting another email for this address.");
      }
      localStorage.setItem(key, String(now + 60000));
    } catch (error) {
      if (error instanceof Error && /Please wait/.test(error.message)) throw error;
      // Continue if browser storage is blocked; Supabase still enforces its own limits.
    }
    return {
      success() {
        try { localStorage.setItem(key, String(Date.now() + 60000)); } catch (_) {}
      },
      failure(error) {
        try {
          if (isEmailRateLimit(error)) localStorage.setItem(key, String(Date.now() + 300000));
          else localStorage.removeItem(key);
        } catch (_) {}
      }
    };
  }

  async function resendConfirmationEmail() {
    if (!ready) throw new Error("The clinic database is not connected.");
    const email = String(pendingConfirmationEmail || "").trim().toLowerCase();
    if (!email) throw new Error("Register first, then use this button if your confirmation email expires.");
    const cooldown = beginEmailCooldown("signup", email);
    const redirectTo = window.BEAUTIFIED_SITE_URL || "https://0xtexr.github.io/Tacloban-Beautified-Loyalty/";
    try {
      const { error } = await db.auth.resend({
        type: "signup",
        email,
        options: { emailRedirectTo: redirectTo }
      });
      if (error) throw error;
      cooldown.success();
      message("A new confirmation email has been requested. Use the newest email only, and check your Spam folder too.", "success");
    } catch (error) {
      cooldown.failure(error);
      throw new Error(authFriendlyMessage(error));
    }
  }

  function toast(text) { const n=$("#toast"); n.textContent=text; n.classList.add("show"); clearTimeout(toastTimer); toastTimer=setTimeout(()=>n.classList.remove("show"),3200); }
  function setMode(next) {
    mode=next;
    document.querySelectorAll(".auth-tab").forEach(b=>{const on=b.dataset.mode===mode;b.classList.toggle("active",on);b.setAttribute("aria-selected",String(on));});
    const reg=mode==="register", admin=mode==="adminLogin";
    $("#formKicker").textContent=reg?"JOIN THE BEAUTY CLUB":admin?"STAFF ACCESS":"WELCOME BACK";
    $("#formTitle").innerHTML=reg?"Your rewards<br>start right here.":admin?"Welcome to the<br>back office.":"Your beauty<br>journey continues.";
    $("#formSubtitle").textContent=reg?"Create your account and receive your first loyalty visit automatically.":admin?"Sign in with your authorized clinic admin account.":"Sign in to see your loyalty card and visits.";
    $("#setupNotice").classList.toggle("hidden",ready);
    const submit=reg?"CREATE MY LOYALTY ACCOUNT":admin?"SIGN IN AS ADMIN":"SIGN IN TO MY ACCOUNT";
    const fields=reg
      ? '<div class="field"><label for="fullName">FULL NAME</label><input id="fullName" name="full_name" autocomplete="name" placeholder="e.g. Andrea Reyes" required maxlength="100"></div>'+
        '<div class="field"><label for="phone">MOBILE NUMBER</label><input id="phone" name="phone" type="tel" autocomplete="tel" placeholder="09XX XXX XXXX" required maxlength="25"></div>'+
        '<div class="field"><label for="address">HOME ADDRESS <span class="required-label">REQUIRED</span></label><textarea id="address" name="address" autocomplete="street-address" placeholder="House/Unit, Street, Barangay, City/Municipality, Province" required minlength="5" maxlength="400" rows="3"></textarea><small class="field-hint">Please include your barangay and city or municipality.</small></div>'+
        '<div class="field"><label for="birthday">BIRTHDAY <span class="required-label">REQUIRED</span></label><input id="birthday" name="birthday" type="date" autocomplete="bday" required max="'+new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Manila",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date())+'"></div>'+
        '<div class="field"><label for="email">EMAIL ADDRESS</label><input id="email" name="email" type="email" autocomplete="email" placeholder="you@example.com" required maxlength="254"></div>'+
        '<div class="field"><label for="password">CREATE PASSWORD</label><input id="password" name="password" type="password" autocomplete="new-password" placeholder="Enter a password" required></div>'+
        '<div class="form-meta">Birthday is required to create your membership. Choose a password you can remember. Avoid using your birthday or a password used on other accounts.</div>'
      : '<div class="field"><label for="email">EMAIL ADDRESS</label><input id="email" name="email" type="email" autocomplete="username" placeholder="you@example.com" required maxlength="254"></div>'+
        '<div class="field"><label for="password">PASSWORD</label><input id="password" name="password" type="password" autocomplete="current-password" placeholder="Enter your password" required></div>'+
        '<div class="form-meta">'+(admin?"For authorized clinic staff only. Log out after using a shared device.":"This browser will remember your sign-in, so you can return to your loyalty card without entering your password every time. Log out on shared devices.")+'</div>';
    $("#authForm").innerHTML=fields+'<button class="primary-button" type="submit" '+(ready?"":"disabled")+'>'+submit+'</button>'+(reg?'<button class="forgot-password resend-confirmation" id="resendConfirmationButton" type="button" '+(pendingConfirmationEmail?'':'hidden')+'>Resend confirmation email</button>':'<button class="forgot-password" id="forgotPasswordButton" type="button">Forgot password?</button>');
    $(".auth-tabs").classList.remove("hidden");
    addPasswordVisibilityControls($("#authForm"));
    message("");
  }
  function setPill() {
    const p=$("#modePill"); p.classList.toggle("live",ready); p.classList.toggle("setup-required",!ready);
    p.innerHTML=ready?"<i></i> LIVE • SECURE DATABASE":"<i></i> SETUP REQUIRED";
    $("#setupNotice").classList.toggle("hidden",ready);
  }
  function showAuth() {
    document.body.classList.remove("admin-mode");
    $("#authView").classList.remove("hidden"); $("#how-it-works").classList.remove("hidden");
    $("#memberDashboard").classList.add("hidden"); $("#adminDashboard").classList.add("hidden");
    $("#logoutButton").classList.add("hidden"); $("#historyModal").classList.add("hidden");
    user=null; setMode(mode); window.scrollTo({top:0,behavior:"smooth"});
  }
  function showDash(role) {
    document.body.classList.toggle("admin-mode",role==="admin");
    $("#authView").classList.add("hidden"); $("#how-it-works").classList.add("hidden");
    $("#memberDashboard").classList.toggle("hidden",role!=="member");
    $("#adminDashboard").classList.toggle("hidden",role!=="admin");
    $("#logoutButton").classList.toggle("hidden",role==="admin"); $("#adminLogoutButton").classList.toggle("hidden",role!=="admin"); window.scrollTo({top:0,behavior:"smooth"});
  }
  function addPasswordVisibilityControls(scope) {
    if (!scope) return;
    scope.querySelectorAll('input[type="password"]').forEach(input => {
      if (input.parentElement && input.parentElement.classList.contains("password-wrap")) return;
      const wrap = document.createElement("div");
      wrap.className = "password-wrap";
      input.parentNode.insertBefore(wrap, input);
      wrap.appendChild(input);
      const toggle = document.createElement("button");
      toggle.type = "button";
      toggle.className = "password-visibility";
      toggle.setAttribute("data-password-toggle", "true");
      toggle.setAttribute("aria-label", "Show password");
      toggle.setAttribute("aria-pressed", "false");
      toggle.textContent = "Show";
      wrap.appendChild(toggle);
    });
  }

  async function sendPasswordReset() {
    if (!ready) throw new Error("The clinic database is not connected.");
    const email = String($("#authForm #email")?.value || "").trim().toLowerCase();
    if (!email) {
      message("Enter your account email address first, then choose Forgot password.", "error");
      $("#authForm #email")?.focus();
      return;
    }
    const cooldown = beginEmailCooldown("password_reset", email);
    const redirectTo = window.BEAUTIFIED_SITE_URL || "https://0xtexr.github.io/Tacloban-Beautified-Loyalty/";
    try {
      const { error } = await db.auth.resetPasswordForEmail(email, { redirectTo });
      if (error) throw error;
      cooldown.success();
      message("If an account exists for that email, a password-reset link has been requested. Check Inbox and Spam. Wait at least 60 seconds before requesting another.", "success");
    } catch (error) {
      cooldown.failure(error);
      throw new Error(authFriendlyMessage(error));
    }
  }

  function showPasswordRecoveryForm() {
    mode = "passwordReset";
    $(".auth-tabs").classList.add("hidden");
    $("#formKicker").textContent = "SECURE ACCOUNT RECOVERY";
    $("#formTitle").innerHTML = "Choose a new<br>password.";
    $("#formSubtitle").textContent = "Create a new password for your Tacloban Beautified account.";
    $("#setupNotice").classList.add("hidden");
    $("#authForm").innerHTML =
      '<div class="field"><label for="newPassword">NEW PASSWORD</label><input id="newPassword" name="new_password" type="password" autocomplete="new-password" placeholder="Enter a password" required></div>' +
      '<div class="field"><label for="confirmPassword">CONFIRM NEW PASSWORD</label><input id="confirmPassword" name="confirm_password" type="password" autocomplete="new-password" placeholder="Enter it again" required></div>' +
      '<p class="form-meta">Choose a password you can remember.</p>' +
      '<button class="primary-button" type="submit">SAVE NEW PASSWORD</button>';
    addPasswordVisibilityControls($("#authForm"));
    message("Your recovery link is ready. Set your new password below.", "success");
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  async function saveRecoveredPassword(data) {
    const password = String(data.get("new_password") || "");
    const confirmPassword = String(data.get("confirm_password") || "");
    if (!password) throw new Error("Please enter your new password.");
    if (password !== confirmPassword) throw new Error("The two passwords do not match.");
    const { error } = await db.auth.updateUser({ password });
    if (error) throw error;
    await db.auth.signOut();
    mode = "adminLogin";
    showAuth();
    message("Your password has been changed. Sign in using your new password.", "success");
  }

  async function sendRegistrationWelcomeEmailOnce(authUser) {
    const metadata = authUser?.user_metadata || {};
    // Only send to accounts created through the new registration flow.
    if (!metadata.tb_registered_at || metadata.tb_welcome_email_sent_at) return false;
    try {
      const { data: mailData, error: mailError } = await db.functions.invoke("send-registration-welcome", { body: {} });
      if (mailError || !mailData?.sent) {
        console.warn("Registration welcome email was not sent:", mailError || mailData);
        return false;
      }
      const sentAt = new Date().toISOString();
      const { error: markerError } = await db.auth.updateUser({ data: { tb_welcome_email_sent_at: sentAt } });
      if (markerError) console.warn("Welcome email sent, but its sent marker could not be saved:", markerError);
      return true;
    } catch (error) {
      console.warn("Registration welcome email request failed:", error);
      return false;
    }
  }

  async function register(data) {
    if(!ready) throw new Error("The clinic database has not been connected yet.");
    const full=String(data.get("full_name")||"").trim(), phone=String(data.get("phone")||"").trim();
    const address=String(data.get("address")||"").trim();
    const bday=String(data.get("birthday")||"").trim(), email=String(data.get("email")||"").trim().toLowerCase(), pass=String(data.get("password")||"");
    if(full.length<2) throw new Error("Please enter your full name.");
    if(phone.length<7) throw new Error("Please enter a valid mobile number.");
    if(address.length<5) throw new Error("Please enter your complete home address.");
    if(!bday) throw new Error("Please enter your birthday. It is required for your membership.");
    if(Number.isNaN(new Date(bday+"T00:00:00").getTime())) throw new Error("Please enter a valid birthday.");
    const todayManila=new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Manila",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
    if(bday>todayManila) throw new Error("Birthday cannot be in the future.");
    if(!pass) throw new Error("Please enter a password.");
    const cooldown = beginEmailCooldown("signup", email);
    const redirectTo = window.BEAUTIFIED_SITE_URL || "https://0xtexr.github.io/Tacloban-Beautified-Loyalty/";
    try {
      const {data:res,error}=await db.auth.signUp({
        email,
        password:pass,
        options:{emailRedirectTo:redirectTo,data:{full_name:full,phone,address,birthday:bday,tb_registered_at:new Date().toISOString()}}
      });
      if(error) throw error;
      cooldown.success();
      if(res.session && res.user){
        pendingConfirmationEmail = "";
        user={id:res.user.id,email:res.user.email,role:"member"};
        await loadMember();
        showDash("member");
        const welcomeSent = await sendRegistrationWelcomeEmailOnce(res.user);
        if (welcomeSent) toast("Welcome to Tacloban Beautified! Your first loyalty visit has been added and your registration email has been sent.");
        else toast("Your account is ready and your first loyalty visit has been added automatically. We could not send the welcome email yet; please contact the clinic if it does not arrive.");
      } else {
        pendingConfirmationEmail = email;
        $("#resendConfirmationButton")?.removeAttribute("hidden");
        message("Your account has been created and your first loyalty visit has been added automatically! Please open the confirmation link sent to your email to activate your membership. After confirmation, we will send your Tacloban Beautified welcome email and take you to your loyalty account.", "success");
      }
    } catch(error) {
      cooldown.failure(error);
      throw new Error(authFriendlyMessage(error));
    }
  }

  async function login(data) {
    if(!ready) throw new Error("The clinic database has not been connected yet.");
    const email=String(data.get("email")||"").trim().toLowerCase(), password=String(data.get("password")||"");
    const expected=mode==="adminLogin"?"admin":"member";
    const {data:res,error}=await db.auth.signInWithPassword({email,password}); if(error) throw error;
    const {data:isAdmin,error:roleError}=await db.rpc("is_admin");
    if(roleError){await db.auth.signOut();throw new Error("Could not verify access. Please check the Supabase database setup.");}
    const actual=isAdmin===true?"admin":"member";
    if(actual!==expected){await db.auth.signOut();throw new Error(expected==="admin"?"This account does not have admin access.":"Please use the Admin tab for this account.");}
    user={id:res.user.id,email:res.user.email,role:actual};
    if(actual==="admin") await loadAdmin(); else await loadMember();
    showDash(actual);
  }
  async function loadMember() {
    const [p,c,l,n]=await Promise.all([
      db.from("profiles").select("id,full_name,email,phone,birthday,qr_token,created_at,photo_path,is_active").eq("id",user.id).single(),
      db.from("loyalty_cards").select("visits,cycle_number,rewards_available,updated_at").eq("customer_id",user.id).single(),
      db.from("visit_logs").select("id,action,visit_number,notes,staff_name,created_at,visit_date").eq("customer_id",user.id).order("created_at",{ascending:false}).limit(8),
      db.from("member_notifications").select("id,title,message,created_at,read_at").eq("customer_id",user.id).order("created_at",{ascending:false}).limit(8)
    ]);
    for(const x of [p,c,l,n]) if(x.error) throw x.error;
    if(p.data.is_active === false) {
      await db.auth.signOut();
      user = null;
      throw new Error("This loyalty account is inactive. Please contact Tacloban Beautified for assistance.");
    }
    let ownPhotoUrl="";
    if(p.data.photo_path){
      const {data:photoData,error:photoError}=await db.storage.from("member-profile-photos").createSignedUrl(p.data.photo_path,3600);
      if(photoError)console.warn("Your profile photo could not be loaded:",photoError.message);
      else ownPhotoUrl=photoData?.signedUrl||"";
    }
    renderMember(p.data,c.data,l.data||[],n.data||[],ownPhotoUrl);
  }
  function activity(log) {
    const redeem=log.action==="redeem_reward", title=redeem?"Reward given":"Visit "+(log.visit_number||"")+" collected";
    const actualDate=log.visit_date||log.created_at;
    const detail=redeem?"The clinic marked one waiting reward as given.":(Number(log.visit_number)===6?"Sixth visit completed; the next card started automatically.":"Card visit recorded")+(log.notes?" · "+esc(log.notes):"");
    const entered=log.created_at?" · Entered "+dateTime(log.created_at):"";
    return '<div class="activity-item"><span class="activity-dot">'+(redeem?"♡":"✦")+'</span><div class="activity-copy"><b>'+title+'</b><small>Visit date: '+date(actualDate)+entered+(log.staff_name?" · By "+esc(log.staff_name):"")+'</small><p>'+detail+'</p></div></div>';
  }
  function renderMember(p,c,logs,notices,ownPhotoUrl="") {
    const visits=Math.max(0,Math.min(MAX,Number(c.visits)||0)), pct=Math.round(visits/MAX*100), rewardsAvailable=Math.max(0,Number(c.rewards_available)||0);
    $("#memberFirstName").textContent=(p.full_name||"there").split(/\s+/)[0]; $("#memberFullName").textContent=p.full_name||"Member";
    $("#memberInitials").textContent=initials(p.full_name);
    const ownAvatar=$("#memberProfileAvatarImage");
    ownAvatar.src=ownPhotoUrl||"";
    ownAvatar.hidden=!ownPhotoUrl;
    $("#memberInitials").hidden=!!ownPhotoUrl;
    $("#memberPhotoButton").setAttribute("aria-label",ownPhotoUrl?"Change your profile photo":"Add a profile photo");
    $("#changeMemberProfilePhoto").textContent=ownPhotoUrl?"Change photo":"Add profile photo";
    $("#detailName").textContent=p.full_name||"—";
    $("#detailEmail").textContent=p.email||user.email||"—"; $("#detailPhone").textContent=p.phone||"—";
    $("#detailBirthday").textContent=birthday(p.birthday); $("#detailSince").textContent=date(p.created_at);
    $("#cyclePill").textContent="CARD "+String(c.cycle_number||1).padStart(2,"0");
    $("#memberStampGrid").innerHTML=Array.from({length:MAX},(_,i)=>'<div class="member-stamp'+(i<visits?" filled":"")+'"><span class="stamp-inner">'+(i<visits?"✦":(i===5?"♡":i+1))+'</span><span class="stamp-label">'+(i===5?"REWARD":"VISIT "+(i+1))+'</span></div>').join("");
    $("#progressText").textContent=visits+" of "+MAX+" visits collected"; $("#progressPercent").textContent=pct+"%"; $("#progressBar").style.width=pct+"%";
    const rewardReady=rewardsAvailable>0; $("#rewardBanner").classList.toggle("ready",rewardReady);
    $("#rewardTitle").textContent=rewardReady?(rewardsAvailable===1?"Your reward is ready!":rewardsAvailable+" rewards are ready!"):"Your reward is on its way";
    $("#rewardDescription").textContent=rewardReady
      ?"Your next loyalty card has already started at 0 of 6. Please ask our clinic team to give you "+(rewardsAvailable===1?"your waiting reward.":rewardsAvailable+" waiting rewards.")
      :(MAX-visits)+" more "+(MAX-visits===1?"visit":"visits")+" to unlock your "+rewardName.toLowerCase()+".";
    $("#memberActivity").innerHTML=logs.length?logs.map(activity).join(""):'<p class="muted small">No activity yet. Your first eligible visit will appear here.</p>';
    $("#memberNotifications").innerHTML=notices.length?notices.map(n=>'<div class="activity-item"><span class="activity-dot">♡</span><div class="activity-copy"><b>'+esc(n.title||"Clinic update")+'</b><small>'+date(n.created_at)+(n.read_at?"":" · NEW")+'</small><p>'+esc(n.message||"")+'</p></div></div>').join(""):'<p class="muted small">No notifications yet.</p>';
    $("#markNotificationsRead").disabled=!notices.some(n=>!n.read_at);
    renderQr(p.qr_token);
  }
  async function renderQr(token) {
    const box=$("#memberQr"), renderId=++qrRenderSequence;
    box.innerHTML="";
    $("#memberQrCode").textContent=token?"TBLOYALTY:"+token:"Your QR code is not available yet.";
    if(!token){box.textContent="Your QR code is not available yet.";return;}
    box.textContent="Preparing your secure QR code…";
    try {
      const QR=await loadBrowserLibrary("QRCode",[
        "https://cdn.jsdelivr.net/npm/qrcodejs@1.0.0/qrcode.min.js",
        "https://cdnjs.cloudflare.com/ajax/libs/qrcodejs/1.0.0/qrcode.min.js"
      ]);
      if(renderId!==qrRenderSequence)return;
      box.innerHTML="";
      new QR(box,{text:"TBLOYALTY:"+token,width:260,height:260,colorDark:"#302a2c",colorLight:"#fff",correctLevel:QR.CorrectLevel.M});
      const img=box.querySelector("img");
      if(img){img.alt="Your Tacloban Beautified loyalty QR code";img.style.imageRendering="pixelated";}
      if(!img&&!box.querySelector("canvas"))throw new Error("QR image was not generated.");
    } catch(error) {
      console.error("Loyalty QR generation failed:",error);
      if(renderId===qrRenderSequence)box.textContent="Your QR code could not load on this connection. Please refresh or ask our clinic team for help.";
    }
  }
  function saveQr() {
    const box=$("#memberQr"), canvas=box.querySelector("canvas"), img=box.querySelector("img"), url=canvas?canvas.toDataURL("image/png"):(img&&img.src);
    if(!url) return toast("Your QR code is still loading.");
    const a=document.createElement("a");a.href=url;a.download="Tacloban-Beautified-Loyalty-QR.png";document.body.appendChild(a);a.click();a.remove();toast("Your loyalty QR code has been saved.");
  }
  async function markRead() { const {error}=await db.rpc("customer_mark_notifications_read");if(error)return toast(error.message);await loadMember();toast("Your notifications are marked as read."); }

  async function loadAdmin() {
    const [m,r,a,permission]=await Promise.all([
      db.rpc("admin_list_members_v2"),
      db.rpc("admin_dashboard_report"),
      db.rpc("admin_list_membership_activity",{p_limit:100,p_offset:0}),
      db.rpc("admin_has_permission",{p_permission:"manage_members"})
    ]);
    if(m.error) throw m.error; if(r.error) throw r.error; if(a.error) throw a.error;
    canManageMembers=!permission.error && permission.data===true;
    members=(m.data||[]).map(x=>Object.assign({},x,{visits:Number(x.visits)||0,cycle_number:Number(x.cycle_number)||1,rewards_available:Number(x.rewards_available)||0,is_active:x.is_active!==false}));
    profilePhotoUrls={};
    const photoPaths=members.filter(x=>x.photo_path).map(x=>x.photo_path);
    if(photoPaths.length){
      const {data:photoLinks,error:photoError}=await db.storage.from("member-profile-photos").createSignedUrls(photoPaths,3600);
      if(photoError)console.warn("Member profile photos could not be loaded:",photoError.message);
      else{
        const linksByPath={};
        (photoLinks||[]).forEach(item=>{if(item.path&&item.signedUrl)linksByPath[item.path]=item.signedUrl;});
        members.forEach(member=>{if(member.photo_path&&linksByPath[member.photo_path])profilePhotoUrls[member.id]=linksByPath[member.photo_path];});
      }
    }
    report=r.data||{};
    membershipActivity=a.data||[];
    activityOffset=membershipActivity.length;
    activityHasMore=membershipActivity.length===100;
    $("#adminName").textContent=report.staff_name||"Clinic Team"; renderAdmin(); if($("#adminLastUpdated"))$("#adminLastUpdated").textContent="Updated "+dateTime(new Date().toISOString());
  }
  function renderAdmin() {
    const activeMembers=members.filter(m=>m.is_active!==false);
    $("#statMembers").textContent=activeMembers.length;
    $("#statVisits").textContent=activeMembers.reduce((s,m)=>s+Math.min(MAX,m.visits),0);
    $("#statRewards").textContent=activeMembers.filter(m=>m.rewards_available>0).length;
    $("#statRedeemed").textContent=Number(report.total_redemptions)||0;
    $("#reportTodayCheckins").textContent=Number(report.today_checkins)||0;
    const monthly=report.monthly_visits||[], max=Math.max(1,...monthly.map(x=>Number(x.visits)||0));
    $("#monthlyVisitsChart").innerHTML=monthly.length?monthly.map(x=>'<div class="month-bar-row"><span>'+esc(x.month)+'</span><div class="month-bar-track"><i style="width:'+Math.round((Number(x.visits)||0)/max*100)+'%"></i></div><b>'+Number(x.visits||0)+'</b></div>').join(""):'<p class="muted small">No monthly visit data yet.</p>';
    $("#birthdayList").innerHTML=(report.birthdays||[]).map(x=>'<div class="report-person-row"><span class="report-person-avatar">♡</span><span><b>'+esc(x.full_name)+'</b><small>'+birthday(x.birthday)+'</small></span><span class="report-person-extra">'+esc(x.phone||"")+'</span></div>').join("")||'<p class="muted small">No member birthdays recorded this month.</p>';
    $("#loyaltyLeaderboard").innerHTML=(report.leaderboard||[]).map((x,i)=>'<div class="report-person-row"><span class="rank-number">'+(i+1)+'</span><span><b>'+esc(x.full_name)+'</b><small>'+Number(x.total_visits||0)+' lifetime visits · '+Number(x.total_redemptions||0)+' rewards</small></span></div>').join("")||'<p class="muted small">Member rankings will appear after visits are recorded.</p>';
    $("#adminRecentActivity").innerHTML=(report.recent_activity||[]).map(x=>'<div class="activity-item"><span class="activity-dot">'+(x.action==="redeem_reward"?"♡":"✦")+'</span><div class="activity-copy"><b>'+esc(x.customer_name||"Member")+(x.action==="redeem_reward"?" redeemed a reward":" checked in · visit "+Number(x.visit_number||0))+'</b><small>Visit date: '+date(x.visit_date||x.created_at)+' · Entered '+dateTime(x.created_at)+' · By '+esc(x.staff_name||"Unavailable")+'</small><p>'+(x.action==="redeem_reward"?"Reward redemption recorded":"Visit recorded"+(x.notes?" · "+esc(x.notes):""))+'</p></div></div>').join("")||'<p class="muted small">No clinic activity has been recorded yet.</p>';
    renderRows($("#memberSearch").value||"");
    renderMembershipLog($("#activitySearch").value||"");
  }
  function renderRows(term) {
    const q=String(term||"").toLowerCase();
    const status=$("#memberStatusFilter")?.value||"active";
    const filtered=members.filter(m=>{
      const active=m.is_active!==false;
      const statusMatch=status==="all"||(status==="archived"?!active:active);
      const searchMatch=[m.full_name,m.email,m.phone,m.address,m.birthday,m.created_at].some(v=>String(v||"").toLowerCase().includes(q));
      return statusMatch&&searchMatch;
    });
    const sortBy=$("#memberSortBy")?.value||"newest";
    filtered.sort((a,b)=>{
      if(sortBy==="name")return String(a.full_name||"").localeCompare(String(b.full_name||""),"en");
      if(sortBy==="visits")return Number(b.visits||0)-Number(a.visits||0)||String(a.full_name||"").localeCompare(String(b.full_name||""),"en");
      if(sortBy==="rewards")return Number(b.rewards_available||0)-Number(a.rewards_available||0)||String(a.full_name||"").localeCompare(String(b.full_name||""),"en");
      if(sortBy==="oldest")return new Date(a.created_at||0)-new Date(b.created_at||0);
      return new Date(b.created_at||0)-new Date(a.created_at||0);
    });
    const newThisWeek=filtered.filter(m=>isNewRegistration(m.created_at)).length;
    $("#memberDirectoryCount").textContent=filtered.length+" "+(filtered.length===1?"member":"members")+" · "+newThisWeek+" new this week";
    $("#adminMemberRows").innerHTML=filtered.map(m=>{
      const active=m.is_active!==false;
      const ready=Number(m.rewards_available)>0;
      const stamps=Array.from({length:MAX},(_,i)=>'<i class="'+(i<m.visits?"on":"")+'"></i>').join("");
      const photo=profilePhotoUrls[m.id];
      const statusLabel=!active?"ARCHIVED":ready?"REWARD READY":(MAX-m.visits)+" TO GO";
      const statusClass=!active?" archived":ready?" ready":"";
      const visitActions=active
        ? '<button class="small-action" data-action="add" data-id="'+m.id+'" '+(m.visits>=MAX?"disabled":"")+'>+ Add visit</button><button class="small-action missed-visit-action" data-action="missed" data-id="'+m.id+'" '+(m.visits>=MAX?"disabled":"")+' title="Record a missed visit for an earlier date">Missed visit</button><button class="small-action redeem" data-action="redeem" data-id="'+m.id+'" '+(!ready?"disabled":"")+' title="Mark one waiting reward as given">'+(ready?(m.rewards_available>1?"Give reward ("+m.rewards_available+")":"Give reward"):"Give reward")+'</button><button class="small-action copy-member-code" data-action="copy-qr" data-id="'+m.id+'" title="Copy QR code for manual check-in">Copy QR</button>'
        : '';
      const statusAction=canManageMembers
        ? '<button class="small-action '+(active?"remove-member-action":"restore-member-action")+'" data-action="'+(active?"remove":"restore")+'" data-id="'+m.id+'">'+(active?"Remove member":"Restore member")+'</button>'
        : '';
      return '<tr class="'+(active?"":"archived-member-row")+'"><td><div class="person-cell"><button class="person-avatar profile-photo-button" type="button" data-action="photo" data-id="'+m.id+'" aria-label="'+(photo?"Change":"Add")+' profile photo for '+esc(m.full_name||"member")+'" title="'+(photo?"Change member photo":"Add member photo")+'">'+(photo?'<img src="'+esc(photo)+'" alt="" loading="lazy">':'<span class="profile-photo-initials">'+esc(initials(m.full_name))+'</span>')+'<span class="profile-photo-camera" aria-hidden="true">＋</span></button><span class="person-info"><b>'+esc(m.full_name||"Unnamed member")+'</b><small>'+esc(m.email||"")+(active?"":" · Archived")+'</small></span></div></td><td><span class="member-contact">'+esc(m.phone||"Not provided")+'</span></td><td><span class="member-address">'+esc(m.address||"Not provided")+'</span></td><td><span class="member-birthday">'+esc(fullBirthday(m.birthday))+'</span></td><td><span class="registration-date-time">'+esc(dateTime(m.created_at))+'</span>'+(isNewRegistration(m.created_at)?'<span class="new-member-badge">NEW</span>':'')+'</td><td><span class="visit-count">'+m.visits+' / '+MAX+'</span><span class="visit-mini">'+stamps+'</span></td><td><span class="status-pill'+statusClass+'">'+statusLabel+'</span></td><td><div class="action-buttons">'+visitActions+'<button class="small-action" data-action="history" data-id="'+m.id+'">History</button>'+statusAction+'</div></td></tr>';
    }).join("");
    $("#emptyMembers").classList.toggle("hidden",filtered.length!==0);
    $("#adminMemberRows").closest("table").classList.toggle("hidden",filtered.length===0);
  }
  async function setMemberActive(id,active) {
    if(!canManageMembers)return toast("You do not have permission to manage member accounts.");
    const member=members.find(item=>item.id===id);
    if(!member)return;
    const prompt=active
      ? "Restore "+member.full_name+" to the active loyalty list? Their existing visit history will be kept."
      : "Remove "+member.full_name+" from the active loyalty list? Their account and all visit/reward history will be kept and can be restored later.";
    if(!confirm(prompt))return;
    const {error}=await db.rpc("admin_set_member_active",{p_customer_id:id,p_active:active});
    if(error)return toast(error.message||"The member status could not be changed.");
    await loadAdmin();
    $("#memberStatusFilter").value=active?"active":"archived";
    renderRows($("#memberSearch").value||"");
    toast(active?"Member restored to the active loyalty list.":"Member removed from the active list. History was preserved.");
  }
  function csvCell(value) {
    let text=String(value==null?"":value);
    const unsafePrefixes="=+-@"+String.fromCharCode(9,13);
    if(unsafePrefixes.includes(text.charAt(0)))text=String.fromCharCode(39)+text;
    return '"'+text.replace(/"/g,'""')+'"';
  }
  function downloadMemberCsv() {
    const q=String($("#memberSearch").value||"").toLowerCase();
    const status=$("#memberStatusFilter").value||"active";
    const rows=members.filter(m=>{
      const active=m.is_active!==false;
      const statusMatch=status==="all"||(status==="archived"?!active:active);
      return statusMatch&&[m.full_name,m.email,m.phone,m.address,m.birthday,m.created_at].some(v=>String(v||"").toLowerCase().includes(q));
    });
    const sortBy=$("#memberSortBy").value||"newest";
    rows.sort((a,b)=>{
      if(sortBy==="name")return String(a.full_name||"").localeCompare(String(b.full_name||""),"en");
      if(sortBy==="visits")return Number(b.visits||0)-Number(a.visits||0);
      if(sortBy==="rewards")return Number(b.rewards_available||0)-Number(a.rewards_available||0);
      if(sortBy==="oldest")return new Date(a.created_at||0)-new Date(b.created_at||0);
      return new Date(b.created_at||0)-new Date(a.created_at||0);
    });
    const data=[
      ["Name","Email","Phone","Address","Birthday","Status","Visits on current card","Card cycle","Rewards waiting","Registered"],
      ...rows.map(m=>[m.full_name,m.email,m.phone,m.address,m.birthday,m.is_active===false?"Archived":"Active",m.visits,m.cycle_number,m.rewards_available,m.created_at])
    ];
    const csv="\uFEFF"+data.map(row=>row.map(csvCell).join(",")).join("\r\n");
    const blob=new Blob([csv],{type:"text/csv;charset=utf-8;"});
    const url=URL.createObjectURL(blob);
    const link=document.createElement("a");
    link.href=url;
    link.download="Tacloban-Beautified-Members-"+manilaToday()+".csv";
    document.body.appendChild(link);link.click();link.remove();URL.revokeObjectURL(url);
    toast("Exported "+rows.length+" member records.");
  }
  async function copyTextToClipboard(value,successMessage) {
    try {
      if(navigator.clipboard&&window.isSecureContext)await navigator.clipboard.writeText(value);
      else {
        const field=document.createElement("textarea");
        field.value=value;field.style.position="fixed";field.style.opacity="0";
        document.body.appendChild(field);field.select();
        const copied=document.execCommand("copy");field.remove();
        if(!copied)throw new Error("Copy was blocked by this browser.");
      }
      toast(successMessage);
    } catch(error) {
      console.warn("Clipboard action failed:",error);
      toast("Copy was blocked. Please select and copy the code manually.");
    }
  }
  async function copyMemberQrCode(id) {
    const member=members.find(m=>m.id===id);
    if(!member||member.is_active===false)return toast("Only active members can be checked in.");
    const token=String(member.qr_token||"").trim();
    if(!token)return toast("This member does not have a QR code.");
    await copyTextToClipboard("TBLOYALTY:"+token,"Member QR text copied for manual check-in.");
  }
  async function copyOwnQrCode() {
    const code=String($("#memberQrCode").textContent||"").trim();
    if(!code.startsWith("TBLOYALTY:"))return toast("Your secure QR code is still loading.");
    await copyTextToClipboard(code,"Your loyalty QR text has been copied.");
  }
  async function refreshAdminDashboard() {
    const button=$("#refreshAdminButton");
    if(button){button.disabled=true;button.classList.add("is-refreshing");button.textContent="Refreshing…";}
    try {
      await loadAdmin();
      toast("Dashboard refreshed with the latest member records.");
    } catch(error) {
      console.error("Dashboard refresh failed:",error);
      toast("Could not refresh the dashboard. Please try again.");
    } finally {
      if(button){button.disabled=false;button.classList.remove("is-refreshing");button.innerHTML='<span aria-hidden="true">↻</span> Refresh';}
    }
  }

  function renderMembershipLog(term) {
    const q=String(term||"").toLowerCase();
    const rows=membershipActivity.filter(x=>[x.customer_name,x.customer_phone,x.customer_email,x.staff_name,x.action,x.notes].some(v=>String(v||"").toLowerCase().includes(q)));
    $("#membershipActivityRows").innerHTML=rows.map(x=>{
      const redeem=x.action==="redeem_reward";
      const action=redeem?"Reward given":"Visit checked in";
      const detail=redeem?"Reward given to member":(Number(x.visit_number)===6?"Visit 6 · new card auto-started":("Visit "+Number(x.visit_number||0)+" of "+MAX));
      return '<tr><td><span class="activity-log-date">'+esc(date(x.visit_date||x.created_at))+'</span><small class="activity-log-detail">Entered '+esc(dateTime(x.created_at))+'</small></td><td><div class="person-info activity-member"><b>'+esc(x.customer_name||"Unnamed member")+'</b><small>'+esc(x.customer_email||"")+'</small></div></td><td><span class="member-contact">'+esc(x.customer_phone||"Not provided")+'</span></td><td><span class="activity-log-pill'+(redeem?" redeemed":"")+'">'+action+'</span><small class="activity-log-detail">'+detail+(x.notes?" · "+esc(x.notes):"")+'</small></td><td><span class="staff-name">'+esc(x.staff_name||"Unavailable")+'</span></td></tr>';
    }).join("");
    $("#emptyMembershipActivity").classList.toggle("hidden",rows.length!==0);
    $("#membershipActivityRows").closest("table").classList.toggle("hidden",rows.length===0);
    $("#activityLogCount").textContent="Showing "+membershipActivity.length+" membership record"+(membershipActivity.length===1?"":"s")+" loaded";
    $("#loadMoreActivityButton").classList.toggle("hidden",!activityHasMore);
  }
  async function loadMoreMembershipActivity() {
    if(!activityHasMore)return;
    const button=$("#loadMoreActivityButton");
    button.disabled=true;button.textContent="LOADING…";
    const {data,error}=await db.rpc("admin_list_membership_activity",{p_limit:100,p_offset:activityOffset});
    button.disabled=false;button.textContent="Load older activity";
    if(error)return toast(error.message);
    const next=data||[];
    membershipActivity=membershipActivity.concat(next);
    activityOffset+=next.length;
    activityHasMore=next.length===100;
    renderMembershipLog($("#activitySearch").value||"");
  }
  async function addVisit(id) {
    const m=members.find(x=>x.id===id);if(!m)return;
    if(m.visits>=MAX)return toast("This card already has six visits. Redeem the reward first.");
    if(!confirm("Add one visit for "+m.full_name+"?"))return;
    const {data,error}=await db.rpc("admin_add_visit",{p_customer_id:id,p_notes:null});if(error)return toast(error.message);
    await loadAdmin();
    toast(Number(data)===0
      ?m.full_name+" completed six visits. A new card has automatically started at 0 / 6; the reward is ready to give."
      :m.full_name+"'s visit was recorded ("+Number(data)+" / "+MAX+").");
  }
  function chooseMemberPhoto(id) {
    const member=members.find(x=>x.id===id);
    if(!member)return;
    selectedPhotoMemberId=id;
    $("#memberProfilePhotoInput").value="";
    $("#memberProfilePhotoInput").click();
  }
  async function cropProfilePhoto(file) {
    if(!file)throw new Error("Please choose a photo.");
    if(file.type&&!file.type.startsWith("image/"))throw new Error("Please choose an image file.");
    if(!file.size)throw new Error("That image is empty. Please choose another photo.");
    const objectUrl=URL.createObjectURL(file);
    try{
      const image=new Image();
      await new Promise((resolve,reject)=>{
        image.onload=resolve;
        image.onerror=()=>reject(new Error("That image could not be opened. Please choose another photo."));
        image.src=objectUrl;
      });
      if(!image.naturalWidth||!image.naturalHeight)throw new Error("That image appears to be empty.");
      const side=Math.min(image.naturalWidth,image.naturalHeight);
      const sx=(image.naturalWidth-side)/2, sy=(image.naturalHeight-side)/2;
      const canvas=document.createElement("canvas");
      canvas.width=512;canvas.height=512;
      const context=canvas.getContext("2d");
      if(!context)throw new Error("Your browser could not prepare this photo. Please try another browser.");
      context.drawImage(image,sx,sy,side,side,0,0,512,512);
      const blob=await new Promise(resolve=>canvas.toBlob(resolve,"image/webp",0.88));
      if(!blob)throw new Error("The photo could not be processed. Please try another image.");
      return blob;
    }finally{URL.revokeObjectURL(objectUrl);}
  }
  async function uploadOwnProfilePhoto(event) {
    const file=event.target.files&&event.target.files[0];
    if(!file||!user?.id)return;
    const buttons=[$("#memberPhotoButton"),$("#changeMemberProfilePhoto")].filter(Boolean);
    buttons.forEach(button=>{button.disabled=true;});
    try{
      const imageBlob=await cropProfilePhoto(file);
      const path=user.id+"/profile.webp";
      const {error:uploadError}=await db.storage.from("member-profile-photos").upload(path,imageBlob,{
        cacheControl:"3600",contentType:"image/webp",upsert:true
      });
      if(uploadError)throw uploadError;
      const {error:saveError}=await db.rpc("set_own_member_photo",{p_photo_path:path});
      if(saveError)throw saveError;
      await loadMember();
      toast("Your profile photo has been updated.");
    }catch(error){
      console.error("Own profile photo upload failed:",error);
      toast(error.message||"Your profile photo could not be saved.");
    }finally{
      buttons.forEach(button=>{button.disabled=false;});
      const input=$("#ownProfilePhotoInput");
      if(input)input.value="";
    }
  }
  async function uploadMemberPhoto(event) {
    const file=event.target.files&&event.target.files[0];
    const memberId=selectedPhotoMemberId;
    selectedPhotoMemberId=null;
    if(!file||!memberId)return;
    const member=members.find(x=>x.id===memberId);
    if(!member)return;
    const button=$('#adminMemberRows [data-action="photo"][data-id="'+memberId+'"]');
    if(button){button.disabled=true;button.classList.add("uploading");}
    try{
      const imageBlob=await cropProfilePhoto(file);
      const path=memberId+"/profile.webp";
      const {error:uploadError}=await db.storage.from("member-profile-photos").upload(path,imageBlob,{
        cacheControl:"3600",contentType:"image/webp",upsert:true
      });
      if(uploadError)throw uploadError;
      const {error:saveError}=await db.rpc("admin_set_member_photo",{
        p_customer_id:memberId,p_photo_path:path
      });
      if(saveError)throw saveError;
      await loadAdmin();
      toast("Profile photo saved for "+member.full_name+".");
    }catch(error){
      console.error("Member photo upload failed:",error);
      toast(error.message||"The profile photo could not be saved.");
    }finally{
      const input=$("#memberProfilePhotoInput");
      if(input)input.value="";
    }
  }
  function openMissedVisit(id) {
    const m=members.find(x=>x.id===id);
    if(!m)return;
    if(m.visits>=MAX)return toast("This card already has six visits. Redeem the reward before adding another.");
    missedVisitMemberId=id;
    $("#missedVisitMemberInfo").textContent=(m.full_name||"Member")+" · "+(m.phone||"No phone number")+" · Current card "+m.visits+" / "+MAX;
    $("#missedVisitDate").max=manilaToday();
    $("#missedVisitDate").value="";
    $("#missedVisitReason").value="";
    $("#missedVisitModal").classList.remove("hidden");
    $("#missedVisitDate").focus();
  }
  function closeMissedVisit() {
    $("#missedVisitModal").classList.add("hidden");
    missedVisitMemberId=null;
  }
  async function saveMissedVisit(event) {
    event.preventDefault();
    const m=members.find(x=>x.id===missedVisitMemberId);
    if(!m)return closeMissedVisit();
    const visitDate=$("#missedVisitDate").value;
    const reason=$("#missedVisitReason").value.trim();
    if(!visitDate)return toast("Choose the actual date the client visited.");
    if(visitDate>manilaToday())return toast("A visit date cannot be in the future.");
    if(reason.length<5)return toast("Please enter a short reason for this correction.");
    const button=$("#saveMissedVisitButton");
    button.disabled=true;button.textContent="SAVING CORRECTION…";
    try {
      const {data,error}=await db.rpc("admin_add_missed_visit",{
        p_customer_id:m.id,p_visit_date:visitDate,p_reason:reason
      });
      if(error)throw error;
      closeMissedVisit();
      await loadAdmin();
      toast(Number(data)===0
        ?m.full_name+"'s sixth visit was added. A new card has automatically started at 0 / 6; the reward is ready to give."
        :m.full_name+"'s missed visit was added. Card progress: "+Number(data)+" / "+MAX+".");
    } catch(error) {
      toast(error.message||"The missed visit could not be recorded.");
    } finally {
      if($("#saveMissedVisitButton")){button.disabled=false;button.textContent="ADD MISSED VISIT";}
    }
  }
  async function redeem(id) {
    const m=members.find(x=>x.id===id);if(!m||Number(m.rewards_available)<1)return;
    if(!confirm("Confirm that one loyalty reward has been given to "+m.full_name+"? Their new six-visit card is already active."))return;
    const {data,error}=await db.rpc("admin_redeem_reward",{p_customer_id:id});if(error)return toast(error.message);
    await loadAdmin();
    toast(Number(data)>0?"Reward marked as given. "+Number(data)+" reward(s) still waiting.":"Reward marked as given. No unclaimed rewards remain.");
  }
  async function history(id) {
    const m=members.find(x=>x.id===id);if(!m)return;
    const {data,error}=await db.rpc("admin_get_member_history",{p_customer_id:id});if(error)return toast(error.message);
    $("#historyTitle").textContent=m.full_name||"Member history";$("#historySubtitle").textContent=(m.phone||"No phone number")+" · "+(m.email||"")+" · Birthday: "+fullBirthday(m.birthday)+" · Card "+String(m.cycle_number||1).padStart(2,"0");
    $("#adminHistoryList").innerHTML=(data||[]).map(activity).join("")||'<p class="muted small">No recorded visits yet.</p>';
    $("#historyModal").classList.remove("hidden");
  }

  function normalizeToken(raw) {
    const v=String(raw||"").replace(/[\u200B-\u200D\uFEFF]/g,"").trim().replace(/^TBLOYALTY:/i,"").trim();
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v)?v:null;
  }
  function scanMessage(text) { scanRequestSequence++;scanned=null;const b=$("#scanResult");b.classList.remove("hidden","success");b.innerHTML='<p class="scan-message">'+esc(text)+'</p>'; }
  function showScanned(m,success) {
    scanned=m;const visits=Number(m.visits)||0,already=!!m.visited_today,done=!!success,full=visits>=MAX,b=$("#scanResult");
    b.classList.remove("hidden","success");if(done)b.classList.add("success");
    let html='<div class="scan-result-top"><span class="scan-result-avatar">'+esc(initials(m.full_name))+'</span><div class="scan-result-person"><span class="mini-kicker">'+(done?"CHECK-IN COMPLETE":"MEMBER FOUND")+'</span><h3>'+esc(m.full_name)+'</h3><p>'+esc(m.phone||m.email||"Registered member")+'</p></div><span class="scan-checkmark">'+(done||already?"✓":"♡")+'</span></div>';
    html+='<div class="scan-progress-row"><span>Current card progress</span><b>'+visits+' / '+MAX+' visits</b></div><div class="scan-mini-stamps">'+Array.from({length:MAX},(_,i)=>'<i class="'+(i<visits?"on":"")+'">'+(i<visits?"✓":i+1)+'</i>').join("")+'</div>';
    if(done)html+='<p class="scan-status-success">'+(visits===0?"Sixth visit recorded! A new six-visit card has automatically started at 0 / 6. The member still has a reward waiting.":"Visit successfully recorded. The member card has been updated.")+'</p>';
    else if(already)html+='<p class="scan-status-warning">A visit has already been recorded for this member today. No extra stamp was added.</p>';
    else if(full)html+='<p class="scan-status-warning">This card already has six visits. Redeem the reward before starting a new card.</p>';
    else html+='<button class="checkin-confirm-button" type="button" data-scan-checkin>✓ Confirm today’s visit (+1 stamp)</button>';
    html+='<button class="scan-reset-button" type="button" data-scan-reset>Scan another member</button>';b.innerHTML=html;
  }
  async function lookup(raw) {
    const requestId=++scanRequestSequence;
    scanned=null;
    const token=normalizeToken(raw);
    if(!token){
      if(requestId===scanRequestSequence)scanMessage("Invalid QR code. Scan the Tacloban Beautified loyalty QR or enter its full code.");
      return;
    }
    const resultBox=$("#scanResult");
    resultBox.classList.remove("hidden","success");
    resultBox.innerHTML='<p class="scan-message">Looking up member…</p>';
    try {
      const {data,error}=await db.rpc("admin_lookup_customer_by_qr",{p_qr_token:token});
      if(requestId!==scanRequestSequence)return;
      if(error)throw error;
      const m=Array.isArray(data)?data[0]:data;
      if(!m)throw new Error("No loyalty member was found for this QR code.");
      m.qr_token=token;
      showScanned(m,false);
    } catch(error) {
      if(requestId===scanRequestSequence)scanMessage(error?.message||"The member could not be looked up. Please try again.");
    }
  }
  async function confirmScanned() {
    if(checkinInProgress||!scanned)return;
    const member=Object.assign({},scanned);
    const requestId=scanRequestSequence;
    const isCurrentScan=()=>requestId===scanRequestSequence&&scanned?.customer_id===member.customer_id;
    if(Number(member.visits)>=MAX)return toast("This card already has six visits. Redeem first.");
    if(member.visited_today)return toast("A visit has already been recorded today.");
    if(!confirm("Confirm one clinic visit for "+member.full_name+"?"))return;
    checkinInProgress=true;
    const btn=$("[data-scan-checkin]");
    if(btn){btn.disabled=true;btn.textContent="RECORDING VISIT…";}
    try {
      const {data,error}=await db.rpc("admin_add_visit_by_qr",{p_qr_token:member.qr_token});
      if(error)throw error;
      await loadAdmin();
      if(!isCurrentScan())return;
      const updated=Object.assign({},member,{visits:Number(data),visited_today:true});
      showScanned(updated,true);
      toast(Number(data)===0?updated.full_name+" completed six visits. A new card started automatically; reward ready.":updated.full_name+"'s visit has been checked in.");
    } catch(error) {
      if(isCurrentScan()) {
        const currentButton=$("[data-scan-checkin]");
        if(currentButton){currentButton.disabled=false;currentButton.textContent="✓ Confirm today’s visit (+1 stamp)";}
        toast(error?.message||"The visit could not be recorded. Refresh the member and try again.");
      }
    } finally {
      checkinInProgress=false;
    }
  }
  async function stopScanner() {
    $("#scannerFrame").classList.add("hidden");$("#stopScannerButton").classList.add("hidden");$("#startScannerButton").classList.remove("hidden");
    const activeScanner=scanner;
    const wasRunning=scannerRunning;
    scanner=null;scannerRunning=false;
    if(activeScanner&&wasRunning){try{await activeScanner.stop();}catch(e){console.warn("Scanner stop:",e);}}
    if(activeScanner){try{await activeScanner.clear();}catch(e){console.warn("Scanner clear:",e);}}
  }
  async function startScanner() {
    if(checkinInProgress||scannerStarting||scannerRunning)return;
    scannerStarting=true;
    scanLock=false;
    scanRequestSequence++;
    scanned=null;
    $("#scanResult").classList.add("hidden");
    const startButton=$("#startScannerButton");
    if(startButton)startButton.disabled=true;
    let activeScanner=null;
    try {
      if(typeof window.Html5Qrcode!=="function") {
        await loadBrowserLibrary("Html5Qrcode",[
          "https://cdn.jsdelivr.net/npm/html5-qrcode@2.3.8/html5-qrcode.min.js",
          "https://unpkg.com/html5-qrcode@2.3.8/html5-qrcode.min.js"
        ]);
      }
      $("#scanResult").classList.add("hidden");
      $("#scannerFrame").classList.remove("hidden");
      $("#startScannerButton").classList.add("hidden");
      $("#stopScannerButton").classList.remove("hidden");
      activeScanner=new window.Html5Qrcode("qrReader");
      scanner=activeScanner;
      const decoded=async text=>{
        if(scanner!==activeScanner||scanLock||checkinInProgress)return;
        scanLock=true;
        try {
          await stopScanner();
          $("#manualQrInput").value=String(text||"").trim();
          await lookup(text);
        } catch(error) {
          scanMessage(error?.message||"The QR scan could not be completed. Please scan again.");
        } finally {
          scanLock=false;
        }
      };
      const config={
        fps:10,
        qrbox:(width,height)=>{
          const side=Math.max(150,Math.floor(Math.min(width,height)*0.70));
          return {width:Math.min(side,width),height:Math.min(side,height)};
        },
        aspectRatio:1,
        disableFlip:false
      };
      try {
        await activeScanner.start({facingMode:"environment"},config,decoded,()=>{});
      } catch(firstCameraError) {
        console.warn("Environment-facing camera unavailable; checking device cameras.",firstCameraError);
        const cameras=await window.Html5Qrcode.getCameras();
        if(!cameras||!cameras.length)throw firstCameraError;
        const preferred=cameras.find(camera=>/back|rear|environment|world/i.test(camera.label||""))||cameras[cameras.length-1];
        await activeScanner.start(preferred.id,config,decoded,()=>{});
      }
      if(scanner===activeScanner)scannerRunning=true;
      else {try{await activeScanner.stop();}catch(_){}try{await activeScanner.clear();}catch(_){}}
    } catch(error) {
      console.error("Loyalty camera start failed:",error);
      if(scanner===activeScanner){scanner=null;scannerRunning=false;}
      try{if(activeScanner)await activeScanner.clear();}catch(_){}
      $("#scannerFrame").classList.add("hidden");
      $("#startScannerButton").classList.remove("hidden");
      $("#stopScannerButton").classList.add("hidden");
      scanMessage(error.message||"Camera access unavailable. Allow camera permission, use HTTPS, or enter the QR code manually.");
    } finally {
      scannerStarting=false;
      if(startButton)startButton.disabled=false;
    }
  }
  async function logout() {
    await stopScanner();scanned=null;if(ready)await db.auth.signOut();user=null;members=[];$("#memberSearch").value="";showAuth();toast("You have been logged out.");
  }
  function connectEvents() {
    document.querySelectorAll(".auth-tab").forEach(b=>b.addEventListener("click",()=>setMode(b.dataset.mode)));
    $("#authForm").addEventListener("click", async e => {
      const toggle = e.target.closest("[data-password-toggle]");
      if (toggle) {
        const input = toggle.parentElement.querySelector("input");
        if (!input) return;
        const showing = input.type === "password";
        input.type = showing ? "text" : "password";
        toggle.textContent = showing ? "Hide" : "Show";
        toggle.setAttribute("aria-label", showing ? "Hide password" : "Show password");
        toggle.setAttribute("aria-pressed", String(showing));
        return;
      }
      if (e.target.closest("#forgotPasswordButton")) {
        const button = $("#forgotPasswordButton");
        button.disabled = true;
        button.textContent = "SENDING RESET LINK…";
        try { await sendPasswordReset(); }
        catch (err) { console.error(err); message(authFriendlyMessage(err), "error"); }
        finally {
          if ($("#forgotPasswordButton")) {
            $("#forgotPasswordButton").disabled = false;
            $("#forgotPasswordButton").textContent = "Forgot password?";
          }
        }
      }
      if (e.target.closest("#resendConfirmationButton")) {
        const button = $("#resendConfirmationButton");
        button.disabled = true;
        button.textContent = "SENDING CONFIRMATION…";
        try { await resendConfirmationEmail(); }
        catch (err) { console.error(err); message(authFriendlyMessage(err), "error"); }
        finally {
          if ($("#resendConfirmationButton")) {
            $("#resendConfirmationButton").disabled = false;
            $("#resendConfirmationButton").textContent = "Resend confirmation email";
          }
        }
      }
    });
    $("#authForm").addEventListener("submit",async e=>{
      e.preventDefault();const form=e.currentTarget,btn=form.querySelector("button[type=submit]"),data=new FormData(form);
      btn.disabled=true;btn.textContent="PLEASE WAIT…";message("");
      try{
        if(mode==="register") await register(data);
        else if(mode==="passwordReset") await saveRecoveredPassword(data);
        else await login(data);
      }
      catch(err){console.error(err);message(authFriendlyMessage(err),"error");}
      finally{
        const b=$("#authForm button[type=submit]");
        if(b){
          b.disabled=!ready;
          b.textContent=mode==="register"?"CREATE MY LOYALTY ACCOUNT":mode==="passwordReset"?"SAVE NEW PASSWORD":mode==="adminLogin"?"SIGN IN AS ADMIN":"SIGN IN TO MY ACCOUNT";
        }
      }
    });
    $("#logoutButton").addEventListener("click",logout);$("#adminLogoutButton").addEventListener("click",logout);$("#saveQrButton").addEventListener("click",saveQr);$("#copyQrCodeButton").addEventListener("click",copyOwnQrCode);
    const openOwnPhotoPicker=()=>$("#ownProfilePhotoInput").click();
    $("#memberPhotoButton").addEventListener("click",openOwnPhotoPicker);
    $("#changeMemberProfilePhoto").addEventListener("click",openOwnPhotoPicker);
    $("#ownProfilePhotoInput").addEventListener("change",uploadOwnProfilePhoto);
    $("#markNotificationsRead").addEventListener("click",markRead);
    $("#startScannerButton").addEventListener("click",startScanner);$("#stopScannerButton").addEventListener("click",stopScanner);
    $("#manualQrForm").addEventListener("submit",async e=>{
      e.preventDefault();
      if(checkinInProgress)return toast("Please wait for the current visit to finish recording.");
      await stopScanner();
      await lookup($("#manualQrInput").value);
    });
    $("#scanResult").addEventListener("click",async e=>{
      if(e.target.closest("[data-scan-checkin]"))await confirmScanned();
      if(e.target.closest("[data-scan-reset]")){
        if(checkinInProgress)return toast("Please wait for the current visit to finish recording.");
        scanRequestSequence++;
        scanned=null;
        scanLock=false;
        $("#manualQrInput").value="";
        $("#scanResult").classList.add("hidden");
        await startScanner();
      }
    });
    $("#memberSearch").addEventListener("input",e=>renderRows(e.target.value));
    $("#memberStatusFilter").addEventListener("change",()=>renderRows($("#memberSearch").value||""));
    $("#memberSortBy").addEventListener("change",()=>renderRows($("#memberSearch").value||""));
    $("#exportMembersButton").addEventListener("click",downloadMemberCsv);
    $("#refreshAdminButton").addEventListener("click",refreshAdminDashboard);
    document.querySelectorAll("[data-admin-jump]").forEach(button=>button.addEventListener("click",()=>{const target=$(button.dataset.adminJump);if(target)target.scrollIntoView({behavior:"smooth",block:"start"});}));
    $("#activitySearch").addEventListener("input",e=>renderMembershipLog(e.target.value));
    $("#loadMoreActivityButton").addEventListener("click",loadMoreMembershipActivity);
    $("#adminMemberRows").addEventListener("click",async e=>{const b=e.target.closest("button[data-action]");if(!b)return;const a=b.dataset.action,id=b.dataset.id;if(a==="photo")chooseMemberPhoto(id);if(a==="add")await addVisit(id);if(a==="missed")openMissedVisit(id);if(a==="redeem")await redeem(id);if(a==="history")await history(id);if(a==="remove")await setMemberActive(id,false);if(a==="restore")await setMemberActive(id,true);if(a==="copy-qr")await copyMemberQrCode(id);});
    $("#memberProfilePhotoInput").addEventListener("change",uploadMemberPhoto);
    $("#missedVisitForm").addEventListener("submit",saveMissedVisit);
    $("#missedVisitModal").addEventListener("click",e=>{if(e.target.closest("[data-close-missed-visit]"))closeMissedVisit();});
    $("#historyModal").addEventListener("click",e=>{if(e.target.closest("[data-close-history]"))$("#historyModal").classList.add("hidden");});
    document.addEventListener("keydown",e=>{if(e.key==="Escape"){$("#historyModal").classList.add("hidden");closeMissedVisit();}});
  }
  async function start() {
    $("#year").textContent=new Date().getFullYear();setPill();connectEvents();setMode("memberLogin");
    if(!ready)return;
    db.auth.onAuthStateChange((event) => {
      if (event === "PASSWORD_RECOVERY") showPasswordRecoveryForm();
    });
    const {data}=await db.auth.getSession();
    const urlHash = new URLSearchParams(window.location.hash.replace(/^#/, ""));
    if (urlHash.get("type") === "recovery" && data.session) {
      showPasswordRecoveryForm();
      return;
    }
    if(!data.session)return;
    const sessionUser=data.session.user,{data:isAdmin,error}=await db.rpc("is_admin");if(error)return;
    user={id:sessionUser.id,email:sessionUser.email,role:isAdmin===true?"admin":"member"};
    try{if(user.role==="admin")await loadAdmin();else {await loadMember();showDash(user.role);const welcomeSent=await sendRegistrationWelcomeEmailOnce(sessionUser);if(welcomeSent)toast("Welcome to Tacloban Beautified! Your registration email has been sent.");else if(sessionUser.user_metadata?.tb_registered_at&&!sessionUser.user_metadata?.tb_welcome_email_sent_at)toast("Your membership is active, but the welcome email could not be sent yet.");}if(user.role==="admin")showDash(user.role);}
    catch(e){console.error(e);await db.auth.signOut();showAuth();message(e.message||"We could not load your account. Check your database setup and try again.","error");}
  }
  document.addEventListener("DOMContentLoaded",start);
})();

/* Tacloban Beautified Loyalty Club — production client */
(() => {
  "use strict";
  const $ = (s) => document.querySelector(s);
  const MAX = 6;
  const rewardName = window.BEAUTIFIED_REWARD_NAME || "Exclusive Beauty Treat";
  const ready = !!(window.BEAUTIFIED_SUPABASE_URL && window.BEAUTIFIED_SUPABASE_ANON_KEY &&
    window.supabase && typeof window.supabase.createClient === "function");
  const db = ready ? window.supabase.createClient(window.BEAUTIFIED_SUPABASE_URL, window.BEAUTIFIED_SUPABASE_ANON_KEY) : null;
  let mode = "memberLogin", user = null, members = [], report = {}, scanner = null, scannerRunning = false, scanLock = false, scanned = null, toastTimer = null;

  const esc = (v) => String(v == null ? "" : v).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const initials = (n) => String(n || "TB").trim().split(/\s+/).slice(0,2).map(x => x[0] || "").join("").toUpperCase() || "TB";
  const date = (v) => { if (!v) return "—"; const d = new Date(v); return Number.isNaN(d.getTime()) ? "—" : d.toLocaleDateString("en-PH",{month:"short",day:"numeric",year:"numeric"}); };
  const birthday = (v) => { if (!v) return "Not provided"; const d = new Date(String(v).slice(0,10)+"T00:00:00"); return Number.isNaN(d.getTime()) ? "Not provided" : d.toLocaleDateString("en-PH",{month:"long",day:"numeric"}); };
  function message(text, type) { $("#authMessage").textContent = text || ""; $("#authMessage").className = "form-message" + (type ? " " + type : ""); }
  function toast(text) { const n=$("#toast"); n.textContent=text; n.classList.add("show"); clearTimeout(toastTimer); toastTimer=setTimeout(()=>n.classList.remove("show"),3200); }
  function setMode(next) {
    mode=next;
    document.querySelectorAll(".auth-tab").forEach(b=>{const on=b.dataset.mode===mode;b.classList.toggle("active",on);b.setAttribute("aria-selected",String(on));});
    const reg=mode==="register", admin=mode==="adminLogin";
    $("#formKicker").textContent=reg?"JOIN THE BEAUTY CLUB":admin?"STAFF ACCESS":"WELCOME BACK";
    $("#formTitle").innerHTML=reg?"Your rewards<br>start right here.":admin?"Welcome to the<br>back office.":"Your beauty<br>journey continues.";
    $("#formSubtitle").textContent=reg?"Create your account and start collecting visits.":admin?"Sign in with your authorized clinic admin account.":"Sign in to see your loyalty card and visits.";
    $("#setupNotice").classList.toggle("hidden",ready);
    const submit=reg?"CREATE MY LOYALTY ACCOUNT":admin?"SIGN IN AS ADMIN":"SIGN IN TO MY ACCOUNT";
    const fields=reg
      ? '<div class="field"><label for="fullName">FULL NAME</label><input id="fullName" name="full_name" autocomplete="name" placeholder="e.g. Andrea Reyes" required maxlength="100"></div>'+
        '<div class="field"><label for="phone">MOBILE NUMBER</label><input id="phone" name="phone" type="tel" autocomplete="tel" placeholder="09XX XXX XXXX" required maxlength="25"></div>'+
        '<div class="field"><label for="birthday">BIRTHDAY <span class="optional-label">OPTIONAL</span></label><input id="birthday" name="birthday" type="date" autocomplete="bday"></div>'+
        '<div class="field"><label for="email">EMAIL ADDRESS</label><input id="email" name="email" type="email" autocomplete="email" placeholder="you@example.com" required maxlength="254"></div>'+
        '<div class="field"><label for="password">CREATE PASSWORD</label><input id="password" name="password" type="password" autocomplete="new-password" placeholder="At least 8 characters" required minlength="8"></div>'+
        '<div class="form-meta">Birthday is optional and used only for clinic birthday greetings and offers.</div>'
      : '<div class="field"><label for="email">EMAIL ADDRESS</label><input id="email" name="email" type="email" autocomplete="username" placeholder="you@example.com" required maxlength="254"></div>'+
        '<div class="field"><label for="password">PASSWORD</label><input id="password" name="password" type="password" autocomplete="current-password" placeholder="Enter your password" required></div>'+
        '<div class="form-meta">'+(admin?"For authorized clinic staff only.":"Welcome back to your beauty club.")+'</div>';
    $("#authForm").innerHTML=fields+'<button class="primary-button" type="submit" '+(ready?"":"disabled")+'>'+submit+'</button>'+(reg?'':'<button class="forgot-password" id="forgotPasswordButton" type="button">Forgot password?</button>');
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
    $("#authView").classList.remove("hidden"); $("#how-it-works").classList.remove("hidden");
    $("#memberDashboard").classList.add("hidden"); $("#adminDashboard").classList.add("hidden");
    $("#logoutButton").classList.add("hidden"); $("#historyModal").classList.add("hidden");
    user=null; setMode(mode); window.scrollTo({top:0,behavior:"smooth"});
  }
  function showDash(role) {
    $("#authView").classList.add("hidden"); $("#how-it-works").classList.add("hidden");
    $("#memberDashboard").classList.toggle("hidden",role!=="member");
    $("#adminDashboard").classList.toggle("hidden",role!=="admin");
    $("#logoutButton").classList.remove("hidden"); window.scrollTo({top:0,behavior:"smooth"});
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
    const redirectTo = window.BEAUTIFIED_SITE_URL || "https://0xtexr.github.io/Tacloban-Beautified-Loyalty/";
    const { error } = await db.auth.resetPasswordForEmail(email, { redirectTo });
    if (error) throw error;
    message("If an account exists for that email, a password-reset link has been sent. Check your Inbox and Spam folder.", "success");
  }

  function showPasswordRecoveryForm() {
    mode = "passwordReset";
    $(".auth-tabs").classList.add("hidden");
    $("#formKicker").textContent = "SECURE ACCOUNT RECOVERY";
    $("#formTitle").innerHTML = "Choose a new<br>password.";
    $("#formSubtitle").textContent = "Create a new password for your Tacloban Beautified account.";
    $("#setupNotice").classList.add("hidden");
    $("#authForm").innerHTML =
      '<div class="field"><label for="newPassword">NEW PASSWORD</label><input id="newPassword" name="new_password" type="password" autocomplete="new-password" placeholder="Use at least 12 characters" required minlength="12"></div>' +
      '<div class="field"><label for="confirmPassword">CONFIRM NEW PASSWORD</label><input id="confirmPassword" name="confirm_password" type="password" autocomplete="new-password" placeholder="Enter it again" required minlength="12"></div>' +
      '<p class="form-meta">Use a unique password that you do not use for Facebook, email, or other accounts.</p>' +
      '<button class="primary-button" type="submit">SAVE NEW PASSWORD</button>';
    addPasswordVisibilityControls($("#authForm"));
    message("Your recovery link is ready. Set your new password below.", "success");
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  async function saveRecoveredPassword(data) {
    const password = String(data.get("new_password") || "");
    const confirmPassword = String(data.get("confirm_password") || "");
    if (password.length < 12) throw new Error("Use at least 12 characters for your new password.");
    if (password !== confirmPassword) throw new Error("The two passwords do not match.");
    const { error } = await db.auth.updateUser({ password });
    if (error) throw error;
    await db.auth.signOut();
    mode = "adminLogin";
    showAuth();
    message("Your password has been changed. Sign in using your new password.", "success");
  }

  async function register(data) {
    if(!ready) throw new Error("The clinic database has not been connected yet.");
    const full=String(data.get("full_name")||"").trim(), phone=String(data.get("phone")||"").trim();
    const bday=String(data.get("birthday")||"").trim()||null, email=String(data.get("email")||"").trim().toLowerCase(), pass=String(data.get("password")||"");
    if(full.length<2) throw new Error("Please enter your full name.");
    if(phone.length<7) throw new Error("Please enter a valid mobile number.");
    if(pass.length<8) throw new Error("Your password must contain at least 8 characters.");
    const {data:res,error}=await db.auth.signUp({email,password:pass,options:{emailRedirectTo:(window.BEAUTIFIED_SITE_URL || "https://0xtexr.github.io/Tacloban-Beautified-Loyalty/"),data:{full_name:full,phone,birthday:bday}}});
    if(error) throw error;
    if(res.session && res.user){user={id:res.user.id,email:res.user.email,role:"member"};await loadMember();showDash("member");}
    else message("Your account was created. Please check your email to confirm it, then sign in.","success");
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
      db.from("profiles").select("id,full_name,email,phone,birthday,qr_token,created_at").eq("id",user.id).single(),
      db.from("loyalty_cards").select("visits,cycle_number,updated_at").eq("customer_id",user.id).single(),
      db.from("visit_logs").select("id,action,visit_number,notes,staff_name,created_at").eq("customer_id",user.id).order("created_at",{ascending:false}).limit(8),
      db.from("member_notifications").select("id,title,message,created_at,read_at").eq("customer_id",user.id).order("created_at",{ascending:false}).limit(8)
    ]);
    for(const x of [p,c,l,n]) if(x.error) throw x.error;
    renderMember(p.data,c.data,l.data||[],n.data||[]);
  }
  function activity(log) {
    const redeem=log.action==="redeem_reward", title=redeem?"Reward redeemed":"Visit "+(log.visit_number||"")+" collected";
    const detail=redeem?"A new six-visit card has started.":"Card visit recorded"+(log.notes?" · "+esc(log.notes):"");
    return '<div class="activity-item"><span class="activity-dot">'+(redeem?"♡":"✦")+'</span><div class="activity-copy"><b>'+title+'</b><small>'+date(log.created_at)+(log.staff_name?" · "+esc(log.staff_name):"")+'</small><p>'+detail+'</p></div></div>';
  }
  function renderMember(p,c,logs,notices) {
    const visits=Math.max(0,Math.min(MAX,Number(c.visits)||0)), pct=Math.round(visits/MAX*100);
    $("#memberFirstName").textContent=(p.full_name||"there").split(/\s+/)[0]; $("#memberFullName").textContent=p.full_name||"Member";
    $("#memberInitials").textContent=initials(p.full_name); $("#detailName").textContent=p.full_name||"—";
    $("#detailEmail").textContent=p.email||user.email||"—"; $("#detailPhone").textContent=p.phone||"—";
    $("#detailBirthday").textContent=birthday(p.birthday); $("#detailSince").textContent=date(p.created_at);
    $("#cyclePill").textContent="CARD "+String(c.cycle_number||1).padStart(2,"0");
    $("#memberStampGrid").innerHTML=Array.from({length:MAX},(_,i)=>'<div class="member-stamp'+(i<visits?" filled":"")+'"><span class="stamp-inner">'+(i<visits?"✦":(i===5?"♡":i+1))+'</span><span class="stamp-label">'+(i===5?"REWARD":"VISIT "+(i+1))+'</span></div>').join("");
    $("#progressText").textContent=visits+" of "+MAX+" visits collected"; $("#progressPercent").textContent=pct+"%"; $("#progressBar").style.width=pct+"%";
    const full=visits===MAX; $("#rewardBanner").classList.toggle("ready",full);
    $("#rewardTitle").textContent=full?"Your reward is ready!":"Your reward is on its way";
    $("#rewardDescription").textContent=full?"You have completed all six visits. Ask our team to redeem your "+rewardName.toLowerCase()+".":(MAX-visits)+" more "+(MAX-visits===1?"visit":"visits")+" to unlock your "+rewardName.toLowerCase()+".";
    $("#memberActivity").innerHTML=logs.length?logs.map(activity).join(""):'<p class="muted small">No activity yet. Your first eligible visit will appear here.</p>';
    $("#memberNotifications").innerHTML=notices.length?notices.map(n=>'<div class="activity-item"><span class="activity-dot">♡</span><div class="activity-copy"><b>'+esc(n.title||"Clinic update")+'</b><small>'+date(n.created_at)+(n.read_at?"":" · NEW")+'</small><p>'+esc(n.message||"")+'</p></div></div>').join(""):'<p class="muted small">No notifications yet.</p>';
    $("#markNotificationsRead").disabled=!notices.some(n=>!n.read_at);
    renderQr(p.qr_token);
  }
  function renderQr(token) {
    const box=$("#memberQr"); box.innerHTML=""; $("#memberQrCode").textContent=token?"TBLOYALTY:"+token:"Your QR code is not available yet.";
    if(!token || typeof window.QRCode!=="function"){box.textContent="QR preview unavailable. Refresh while connected to the internet.";return;}
    new window.QRCode(box,{text:"TBLOYALTY:"+token,width:190,height:190,colorDark:"#302a2c",colorLight:"#fff",correctLevel:window.QRCode.CorrectLevel.H});
  }
  function saveQr() {
    const box=$("#memberQr"), canvas=box.querySelector("canvas"), img=box.querySelector("img"), url=canvas?canvas.toDataURL("image/png"):(img&&img.src);
    if(!url) return toast("Your QR code is still loading.");
    const a=document.createElement("a");a.href=url;a.download="Tacloban-Beautified-Loyalty-QR.png";document.body.appendChild(a);a.click();a.remove();toast("Your loyalty QR code has been saved.");
  }
  async function markRead() { const {error}=await db.rpc("customer_mark_notifications_read");if(error)return toast(error.message);await loadMember();toast("Your notifications are marked as read."); }

  async function loadAdmin() {
    const [m,r]=await Promise.all([db.rpc("admin_list_members"),db.rpc("admin_dashboard_report")]);
    if(m.error) throw m.error; if(r.error) throw r.error;
    members=(m.data||[]).map(x=>Object.assign({},x,{visits:Number(x.visits)||0,cycle_number:Number(x.cycle_number)||1}));
    report=r.data||{}; $("#adminName").textContent=report.staff_name||"Clinic Team"; renderAdmin();
  }
  function renderAdmin() {
    $("#statMembers").textContent=members.length;
    $("#statVisits").textContent=members.reduce((s,m)=>s+Math.min(MAX,m.visits),0);
    $("#statRewards").textContent=members.filter(m=>m.visits===MAX).length;
    $("#statRedeemed").textContent=Number(report.total_redemptions)||0;
    $("#reportTodayCheckins").textContent=Number(report.today_checkins)||0;
    const monthly=report.monthly_visits||[], max=Math.max(1,...monthly.map(x=>Number(x.visits)||0));
    $("#monthlyVisitsChart").innerHTML=monthly.length?monthly.map(x=>'<div class="month-bar-row"><span>'+esc(x.month)+'</span><div class="month-bar-track"><i style="width:'+Math.round((Number(x.visits)||0)/max*100)+'%"></i></div><b>'+Number(x.visits||0)+'</b></div>').join(""):'<p class="muted small">No monthly visit data yet.</p>';
    $("#birthdayList").innerHTML=(report.birthdays||[]).map(x=>'<div class="report-person-row"><span class="report-person-avatar">♡</span><span><b>'+esc(x.full_name)+'</b><small>'+birthday(x.birthday)+'</small></span><span class="report-person-extra">'+esc(x.phone||"")+'</span></div>').join("")||'<p class="muted small">No member birthdays recorded this month.</p>';
    $("#loyaltyLeaderboard").innerHTML=(report.leaderboard||[]).map((x,i)=>'<div class="report-person-row"><span class="rank-number">'+(i+1)+'</span><span><b>'+esc(x.full_name)+'</b><small>'+Number(x.total_visits||0)+' lifetime visits · '+Number(x.total_redemptions||0)+' rewards</small></span></div>').join("")||'<p class="muted small">Member rankings will appear after visits are recorded.</p>';
    $("#adminRecentActivity").innerHTML=(report.recent_activity||[]).map(x=>'<div class="activity-item"><span class="activity-dot">'+(x.action==="redeem_reward"?"♡":"✦")+'</span><div class="activity-copy"><b>'+esc(x.customer_name||"Member")+(x.action==="redeem_reward"?" redeemed a reward":" checked in · visit "+Number(x.visit_number||0))+'</b><small>'+date(x.created_at)+' · By '+esc(x.staff_name||"Unavailable")+'</small><p>'+(x.action==="redeem_reward"?"Reward redemption recorded":"Visit recorded"+(x.notes?" · "+esc(x.notes):""))+'</p></div></div>').join("")||'<p class="muted small">No clinic activity has been recorded yet.</p>';
    renderRows($("#memberSearch").value||"");
  }
  function renderRows(term) {
    const q=String(term||"").toLowerCase();
    const filtered=members.filter(m=>[m.full_name,m.email,m.phone].some(v=>String(v||"").toLowerCase().includes(q)));
    $("#adminMemberRows").innerHTML=filtered.map(m=>{
      const ready=m.visits===MAX, stamps=Array.from({length:MAX},(_,i)=>'<i class="'+(i<m.visits?"on":"")+'"></i>').join("");
      return '<tr><td><div class="person-cell"><span class="person-avatar">'+esc(initials(m.full_name))+'</span><span class="person-info"><b>'+esc(m.full_name||"Unnamed member")+'</b><small>'+esc(m.email||m.phone||"")+'</small></span></div></td><td><span class="visit-count">'+m.visits+' / '+MAX+'</span><span class="visit-mini">'+stamps+'</span></td><td><span class="status-pill'+(ready?" ready":"")+'">'+(ready?"REWARD READY":(MAX-m.visits)+" TO GO")+'</span></td><td><div class="action-buttons"><button class="small-action" data-action="add" data-id="'+m.id+'" '+(ready?"disabled":"")+'>+ Add visit</button><button class="small-action redeem" data-action="redeem" data-id="'+m.id+'" '+(!ready?"disabled":"")+'>Redeem</button><button class="small-action" data-action="history" data-id="'+m.id+'">History</button></div></td></tr>';
    }).join("");
    $("#emptyMembers").classList.toggle("hidden",filtered.length!==0);
    $("#adminMemberRows").closest("table").classList.toggle("hidden",filtered.length===0);
  }
  async function addVisit(id) {
    const m=members.find(x=>x.id===id);if(!m)return;
    if(m.visits>=MAX)return toast("This card already has six visits. Redeem the reward first.");
    if(!confirm("Add one visit for "+m.full_name+"?"))return;
    const {error}=await db.rpc("admin_add_visit",{p_customer_id:id,p_notes:null});if(error)return toast(error.message);
    await loadAdmin();toast(m.full_name+"'s visit was recorded.");
  }
  async function redeem(id) {
    const m=members.find(x=>x.id===id);if(!m||m.visits!==MAX)return;
    if(!confirm("Redeem "+m.full_name+"'s completed card and start a new six-visit card?"))return;
    const {error}=await db.rpc("admin_redeem_reward",{p_customer_id:id});if(error)return toast(error.message);
    await loadAdmin();toast("Reward redeemed. A new six-visit card has started.");
  }
  async function history(id) {
    const m=members.find(x=>x.id===id);if(!m)return;
    const {data,error}=await db.rpc("admin_get_member_history",{p_customer_id:id});if(error)return toast(error.message);
    $("#historyTitle").textContent=m.full_name||"Member history";$("#historySubtitle").textContent=(m.email||"")+" · Card "+String(m.cycle_number||1).padStart(2,"0");
    $("#adminHistoryList").innerHTML=(data||[]).map(activity).join("")||'<p class="muted small">No recorded visits yet.</p>';
    $("#historyModal").classList.remove("hidden");
  }

  function normalizeToken(raw) {
    const v=String(raw||"").trim().replace(/^TBLOYALTY:/i,"").trim();
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v)?v:null;
  }
  function scanMessage(text) { scanned=null;const b=$("#scanResult");b.classList.remove("hidden","success");b.innerHTML='<p class="scan-message">'+esc(text)+'</p>'; }
  function showScanned(m,success) {
    scanned=m;const visits=Number(m.visits)||0,already=!!m.visited_today,done=!!success,full=visits>=MAX,b=$("#scanResult");
    b.classList.remove("hidden","success");if(done)b.classList.add("success");
    let html='<div class="scan-result-top"><span class="scan-result-avatar">'+esc(initials(m.full_name))+'</span><div class="scan-result-person"><span class="mini-kicker">'+(done?"CHECK-IN COMPLETE":"MEMBER FOUND")+'</span><h3>'+esc(m.full_name)+'</h3><p>'+esc(m.phone||m.email||"Registered member")+'</p></div><span class="scan-checkmark">'+(done||already?"✓":"♡")+'</span></div>';
    html+='<div class="scan-progress-row"><span>Current card progress</span><b>'+visits+' / '+MAX+' visits</b></div><div class="scan-mini-stamps">'+Array.from({length:MAX},(_,i)=>'<i class="'+(i<visits?"on":"")+'">'+(i<visits?"✓":i+1)+'</i>').join("")+'</div>';
    if(done)html+='<p class="scan-status-success">Visit successfully recorded. The member card has been updated.</p>';
    else if(already)html+='<p class="scan-status-warning">A visit has already been recorded for this member today. No extra stamp was added.</p>';
    else if(full)html+='<p class="scan-status-warning">This card already has six visits. Redeem the reward before starting a new card.</p>';
    else html+='<button class="checkin-confirm-button" type="button" data-scan-checkin>✓ Confirm today’s visit (+1 stamp)</button>';
    html+='<button class="scan-reset-button" type="button" data-scan-reset>Scan another member</button>';b.innerHTML=html;
  }
  async function lookup(raw) {
    const token=normalizeToken(raw);if(!token)return scanMessage("Invalid QR code. Scan the Tacloban Beautified loyalty QR or enter its full code.");
    const {data,error}=await db.rpc("admin_lookup_customer_by_qr",{p_qr_token:token});if(error)return scanMessage(error.message);
    const m=Array.isArray(data)?data[0]:data;if(!m)return scanMessage("No loyalty member was found for this QR code.");
    m.qr_token=token;showScanned(m,false);
  }
  async function confirmScanned() {
    if(!scanned)return;
    if(Number(scanned.visits)>=MAX)return toast("This card already has six visits. Redeem first.");
    if(scanned.visited_today)return toast("A visit has already been recorded today.");
    if(!confirm("Confirm one clinic visit for "+scanned.full_name+"?"))return;
    const btn=$("[data-scan-checkin]");if(btn){btn.disabled=true;btn.textContent="RECORDING VISIT…";}
    const {data,error}=await db.rpc("admin_add_visit_by_qr",{p_qr_token:scanned.qr_token});
    if(error){if(btn){btn.disabled=false;btn.textContent="✓ Confirm today’s visit (+1 stamp)";}return scanMessage(error.message);}
    const updated=Object.assign({},scanned,{visits:Number(data),visited_today:true});await loadAdmin();showScanned(updated,true);toast(updated.full_name+"'s visit has been checked in.");
  }
  async function stopScanner() {
    $("#scannerFrame").classList.add("hidden");$("#stopScannerButton").classList.add("hidden");$("#startScannerButton").classList.remove("hidden");
    if(scanner&&scannerRunning){try{await scanner.stop();}catch(e){console.warn(e);}}
    if(scanner){try{await scanner.clear();}catch(e){console.warn(e);}}
    scanner=null;scannerRunning=false;scanLock=false;
  }
  async function startScanner() {
    if(typeof window.Html5Qrcode!=="function")return scanMessage("Camera scanner could not load. Use manual QR entry or refresh with an internet connection.");
    $("#scanResult").classList.add("hidden");$("#scannerFrame").classList.remove("hidden");$("#startScannerButton").classList.add("hidden");$("#stopScannerButton").classList.remove("hidden");
    scanner=new window.Html5Qrcode("qrReader");scanLock=false;
    const size=Math.max(180,Math.min(270,Math.floor(window.innerWidth-80)));
    try {
      await scanner.start({facingMode:"environment"},{fps:10,qrbox:{width:size,height:size},aspectRatio:1},async text=>{
        if(scanLock)return;scanLock=true;const found=text;await stopScanner();$("#manualQrInput").value=found;await lookup(found);
      },()=>{});
      scannerRunning=true;
    } catch(e) {try{if(scanner)await scanner.clear();}catch(_){}scanner=null;scannerRunning=false;$("#scannerFrame").classList.add("hidden");$("#startScannerButton").classList.remove("hidden");$("#stopScannerButton").classList.add("hidden");scanMessage(e.message||"Camera access unavailable. Allow camera access and use HTTPS, or enter the code manually.");}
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
        catch (err) { console.error(err); message(err.message || "Could not send the reset email.", "error"); }
        finally {
          if ($("#forgotPasswordButton")) {
            $("#forgotPasswordButton").disabled = false;
            $("#forgotPasswordButton").textContent = "Forgot password?";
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
      catch(err){console.error(err);message(err.message||"Something went wrong. Please try again.","error");}
      finally{
        const b=$("#authForm button[type=submit]");
        if(b){
          b.disabled=!ready;
          b.textContent=mode==="register"?"CREATE MY LOYALTY ACCOUNT":mode==="passwordReset"?"SAVE NEW PASSWORD":mode==="adminLogin"?"SIGN IN AS ADMIN":"SIGN IN TO MY ACCOUNT";
        }
      }
    });
    $("#logoutButton").addEventListener("click",logout);$("#saveQrButton").addEventListener("click",saveQr);
    $("#markNotificationsRead").addEventListener("click",markRead);
    $("#startScannerButton").addEventListener("click",startScanner);$("#stopScannerButton").addEventListener("click",stopScanner);
    $("#manualQrForm").addEventListener("submit",async e=>{e.preventDefault();await stopScanner();await lookup($("#manualQrInput").value);});
    $("#scanResult").addEventListener("click",async e=>{if(e.target.closest("[data-scan-checkin]"))await confirmScanned();if(e.target.closest("[data-scan-reset]")){scanned=null;$("#manualQrInput").value="";$("#scanResult").classList.add("hidden");}});
    $("#memberSearch").addEventListener("input",e=>renderRows(e.target.value));
    $("#adminMemberRows").addEventListener("click",async e=>{const b=e.target.closest("button[data-action]");if(!b)return;const a=b.dataset.action,id=b.dataset.id;if(a==="add")await addVisit(id);if(a==="redeem")await redeem(id);if(a==="history")await history(id);});
    $("#historyModal").addEventListener("click",e=>{if(e.target.closest("[data-close-history]"))$("#historyModal").classList.add("hidden");});
    document.addEventListener("keydown",e=>{if(e.key==="Escape")$("#historyModal").classList.add("hidden");});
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
    try{if(user.role==="admin")await loadAdmin();else await loadMember();showDash(user.role);}
    catch(e){console.error(e);await db.auth.signOut();showAuth();message("We could not load your account. Check your database setup and try again.","error");}
  }
  document.addEventListener("DOMContentLoaded",start);
})();

// =============================================================================
// 1. BOOTSTRAP & GLOBALS
// DOM roots, API base path, HTML-escape helper, money/date formatters,
// status lists, and the shared app state object.
// =============================================================================

"use strict";

// =============================================================================
// 2. SESSION / API HELPERS
// Toast messages, authenticated fetch wrapper, session clear, photo URL
// management, and small data accessors (get contact name, invoice total, etc.).
// =============================================================================
const root = document.querySelector("#app");
const toast = document.querySelector("#toast");
const apiRoot = "/dwellingsbydesign/portal-api/";
const e = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
const usd = (cents) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(
    (Number(cents) || 0) / 100,
  );
const today = () => {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: "America/Detroit",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    })
      .formatToParts(new Date())
      .map((p) => [p.type, p.value]),
  );
  return parts.year + "-" + parts.month + "-" + parts.day;
};
const ordinalDay = (n) => n + (n % 100 >= 11 && n % 100 <= 13 ? "th" : ({1:"st",2:"nd",3:"rd"}[n % 10] || "th"));
const shortMonths = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
const date = (value) => {
  if (!value) return "—";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return e(value);
  const [year, month, day] = value.split("-");
  return shortMonths[Number(month)-1] + " " + ordinalDay(Number(day)) + ", " + year;
};
const timestamp = (value) => {
  if (!value) return "—";
  const d = new Date(value * 1000);
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone:"America/Detroit",year:"numeric",month:"2-digit",day:"2-digit"
  }).formatToParts(d).map(p=>[p.type,p.value]));
  return date(parts.year+"-"+parts.month+"-"+parts.day) + " at " + d.toLocaleTimeString("en-US",{
    timeZone:"America/Detroit",hour:"numeric",minute:"2-digit"
  });
};
const displayDates = text => String(text || "").replace(/\b\d{4}-\d{2}-\d{2}\b/g, value => date(value));
const bookingLabel = b => b.kind === "Other" && b.label ? b.label : b.kind;
const bookingNotice = b => b.notifyCustomer ?? b.kind !== "Other";
const uuid = () => crypto.randomUUID();
const live = ["Active", "Renewal Active", "Contract Expiring", "Grace Period"];
const terminal = ["Concluded", "Cancelled"];
const outstanding = ["Sent", "Viewed", "Overdue"];
const state = {
  data: null,
  page: "home",
  detail: null,
  mode: "login",
  email: "",
  code: "",
  target: null,
  logo: "/dwellingsbydesign/portal/logo.jpg",
  busy: false,
  dialog: null,
  urls: [],
  baselinePreviewURLs: [],
  photoUrls: new Map(),
  notice: "",
  requestID: null,
  reportStart: null,
  reportEnd: null,
  contactSearch: "",
  contactArchived: false,
  allCompleted: false,
  calendarMonth: null,
  calendarDay: null,
  adminCalendarView: "pipeline",
  pipelineStart: null,
  expandedSettings: new Set(),
  mobileNavOpen: false,
};
let toastTimer, signature, preview, photoObserver;
const hash = location.hash.slice(1);
if (/^(job|gallery|baseline-gallery|invoice|application)\/[a-zA-Z0-9-]{16,64}$/.test(hash))
  state.target = hash;
else if (hash === "apply") state.mode = "apply";
else if (/^(invite|reset|confirm-email|application-confirm)\?/.test(hash)) {
  const [kind, query] = hash.split("?");
  const params = new URLSearchParams(query);
  state.mode = kind;
  state.email = params.get("email") || "";
  state.code = params.get("code") || "";
  history.replaceState(null, "", location.pathname);
}

// =============================================================================
// 3. UI PRIMITIVES
// Reusable HTML builders: buttons, headings, panels, metrics, tables, form
// fields, links, facts. Everything that returns a string of markup.
// =============================================================================

function message(text) {
  toast.textContent = text;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (toast.textContent = ""), 5500);
}
function err(error) {
  if (widgetID !== undefined && window.turnstile) { try { window.turnstile.reset(widgetID); } catch {} }
  message(error.message || String(error));
}
async function api(path, body = {}, binary = false) {
  const response = await fetch(apiRoot + path, {
    method: "POST",
    credentials: "same-origin",
    cache: "no-store",
    headers: { "Content-Type": "application/json", "X-DD-Portal": "1" },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    let text = "Request failed (" + response.status + ").";
    try {
      text = (await response.json()).error || text;
    } catch {}
    if (response.status === 401 && state.data) {
      const target = /^(job|gallery|invoice)\/[a-zA-Z0-9-]{16,64}$/.test(
        location.hash.slice(1),
      )
        ? location.hash.slice(1)
        : null;
      clearSession();
      if (target) {
        state.target = target;
        history.replaceState(null, "", location.pathname + "#" + target);
      }
      state.notice = "Your session expired. Please sign in again.";
      render();
    }
    const error = new Error(text);
    error.status = response.status;
    throw error;
  }
  return binary ? response.blob() : response.json();
}
function clearSession() {
  closeDialog();
  revokePhotos();
  state.data = null;
  state.page = "home";
  state.detail = null;
  state.mode = "login";
  state.code = "";
  state.target = null;
  state.contactSearch = "";
  state.contactArchived = false;
  state.calendarMonth = null;
  state.calendarDay = null;
  state.adminCalendarView = "pipeline";
  state.pipelineStart = null;
  state.expandedSettings.clear();
  state.mobileNavOpen = false;
  history.replaceState(null, "", location.pathname);
}
function stopPhotoObserver() {
  photoObserver?.disconnect();
  photoObserver = null;
}
function revokePhotos() {
  stopPhotoObserver();
  state.photoUrls.forEach((url) => URL.revokeObjectURL(url));
  state.photoUrls.clear();
}
function objectURL(blob) {
  const url = URL.createObjectURL(blob);
  state.urls.push(url);
  return url;
}
function from64(value) {
  const bytes = Uint8Array.from(atob(value), (c) => c.charCodeAt(0));
  return new Blob([bytes], { type: "application/pdf" });
}
function dataList(kind) {
  return state.data?.[kind] || [];
}
function get(kind, id) {
  return dataList(kind).find((item) => item.id === id);
}
function name(id) {
  return get("contacts", id)?.name || "Client";
}
function address(job) {
  return job?.location?.address || job?.title || "Property";
}
function invoiceTotal(i) {
  return (
    (i.lines || []).reduce((n, l) => n + l.price * l.quantity, 0) +
    (i.adjustment || 0) +
    (i.status === "Draft" ? 0 : i.tax || 0) -
    (i.discount || 0) +
    (i.lateFee || 0) -
    (i.credit || 0)
  );
}
function receipts(i) {
  if (i.payments?.length) return i.payments;
  return i.status === "Paid"
    ? [
        {
          date: i.paidDate || i.date,
          method: i.paymentMethod,
          checkNumber: i.checkNumber,
          amount: invoiceTotal(i),
        },
      ]
    : [];
}
function received(i) {
  return receipts(i).reduce((sum, p) => sum + p.amount, 0);
}
function balance(i) {
  return terminal.includes(i.status) || i.status === "Paid"
    ? 0
    : Math.max(0, invoiceTotal(i) - received(i));
}
function invoiceStatus(i) {
  return outstanding.includes(i.status) &&
    received(i) > 0 &&
    i.status !== "Overdue"
    ? "Partially paid"
    : i.status;
}
function contractProgress(job) {
  const stages = [
    "Created",
    "Ready for Approval",
    "Approved",
    "Ready for Staging",
    "Active",
    "Contract Expiring",
    "Grace Period",
    "De-Stage Ready",
    "Awaiting Settlement",
    "Concluded",
  ];
  const step =
    stages.indexOf(job.stage === "Renewal Active" ? "Active" : job.stage) + 1;
  if (!step) return "";
  const count = "Step " + step + " of " + stages.length;
  const segments = stages
    .map(
      (_, index) =>
        '<span class="' + (index < step ? "filled" : "") + '"></span>',
    )
    .join("");
  return (
    '<div class="contract-progress" role="progressbar" aria-label="Contract progress" aria-valuemin="1" ' +
    'aria-valuemax="' +
    stages.length +
    '" aria-valuenow="' +
    step +
    '" aria-valuetext="' +
    e(job.stage + " · " + count) +
    '"><div aria-hidden="true">' +
    segments +
    "</div><small>" +
    count +
    "</small></div>"
  );
}
function contractTotal(j) {
  return (j.value || 0) + (j.renewalFees || 0);
}
function status(value) {
  let color = [
    "Paid",
    "Approved",
    "Active",
    "Renewal Active",
    "Concluded",
    "Available",
  ].includes(value)
    ? "good"
    : [
          "Ready for Approval",
          "Overdue",
          "Partially paid",
          "Contract Expiring",
          "Grace Period",
          "Draft",
          "Awaiting Settlement",
        ].includes(value)
      ? "attn"
      : ["Cancelled", "Archived", "Disabled"].includes(value)
        ? "bad"
        : "";
  return '<span class="status ' + color + '">' + e(value) + "</span>";
}

// =============================================================================
// 4. NAVIGATION & DATA LOADING
// Hash routing, page navigation, initial snapshot load, and the generic
// change/mutate helpers that talk to the portal API.
// =============================================================================

function btn(label, action, id = "", style = "secondary") {
  return (
    '<button type="button" class="btn ' +
    style +
    '" data-action="' +
    e(action) +
    '" data-id="' +
    e(id) +
    '">' +
    e(label) +
    "</button>"
  );
}
function heading(title, subtitle = "", actions = "") {
  return (
    '<div class="heading"><div><h1>' +
    e(title) +
    "</h1>" +
    (subtitle ? '<p class="muted">' + e(subtitle) + "</p>" : "") +
    '</div><div class="actions">' +
    actions +
    "</div></div>"
  );
}
function panel(title, content, action = "") {
  return (
    '<section class="panel section"><div class="section-head"><h2>' +
    e(title) +
    "</h2>" +
    action +
    "</div>" +
    content +
    "</section>"
  );
}
function metric(label, value, detail = "", drill = "") {
  return (
    '<div class="panel metric"><span class="muted">' +
    e(label) +
    "</span><strong>" +
    (drill ? link(value, "report-drill", drill) : e(value)) +
    "</strong><small>" +
    e(detail) +
    "</small></div>"
  );
}
function empty(text) {
  return '<p class="empty">' + e(text) + "</p>";
}
function table(headers, rows) {
  const records = headers.length >= 4;
  return rows.length
    ? '<div class="table-wrap"><table role="table" class="table ' + (records ? "table-records" : "table-compact") +
        '"><thead role="rowgroup"><tr role="row">' +
        headers.map((h) => '<th scope="col" role="columnheader">' + e(h) + "</th>").join("") +
        '</tr></thead><tbody role="rowgroup">' +
        rows.map(r => '<tr role="row">' + r.map((c, index) =>
          '<td role="cell">' + (records ? '<span class="table-cell-label" aria-hidden="true">' + e(headers[index]) + '</span>' : '') +
          '<div class="table-cell-value">' + c + '</div></td>').join("") + "</tr>").join("") +
        "</tbody></table></div>"
    : empty("No records to display.");
}

function link(text, action, id) {
  return (
    '<button type="button" class="link" data-action="' +
    e(action) +
    '" data-id="' +
    e(id) +
    '">' +
    e(text) +
    "</button>"
  );
}
function fact(label, value, className = "") {
  return (
    "<div" + (className ? ' class="' + e(className) + '"' : "") + "><span>" +
    e(label) +
    "</span><strong>" +
    e(value || "—") +
    "</strong></div>"
  );
}
function field(label, key, value = "", type = "text", attributes = "") {
  return (
    '<label class="field">' +
    e(label) +
    '<input name="' +
    e(key) +
    '" type="' +
    type +
    '" value="' +
    e(value) +
    '" ' +
    attributes +
    "></label>"
  );
}
function area(label, key, value = "", attributes = "") {
  return (
    '<label class="field">' +
    e(label) +
    '<textarea name="' +
    e(key) +
    '" ' +
    attributes +
    ">" +
    e(value) +
    "</textarea></label>"
  );
}
function select(label, key, options, value, attributes = "") {
  return (
    '<label class="field">' +
    e(label) +
    '<select name="' +
    e(key) +
    '" ' +
    attributes +
    ">" +
    options
      .map((o) => {
        const [v, t] = Array.isArray(o) ? o : [o, o];
        return (
          '<option value="' +
          e(v) +
          '" ' +
          (String(v) === String(value) ? "selected" : "") +
          ">" +
          e(t) +
          "</option>"
        );
      })
      .join("") +
    "</select></label>"
  );
}
function check(label, key, value) {
  return (
    '<label class="check"><input type="checkbox" name="' +
    e(key) +
    '" ' +
    (value ? "checked" : "") +
    "><span>" +
    e(label) +
    "</span></label>"
  );
}
function submits(label) {
  return (
    '<div class="actions full">' +
    '<button class="btn" type="submit">' +
    e(label) +
    "</button></div>"
  );
}
function form(kind, fields, label) {
  return (
    '<form class="stack" data-form="' +
    e(kind) +
    '">' +
    fields +
    submits(label) +
    "</form>"
  );
}
function formValues(form) {
  return Object.fromEntries(new FormData(form));
}
function number(value) {
  return Number(value);
}
function cents(value) {
  return Math.round(Number(value) * 100);
}
function todayPlus(days) {
  const current = new Date(today() + "T12:00:00Z");
  current.setUTCDate(current.getUTCDate() + days);
  return current.toISOString().slice(0, 10);
}

// =============================================================================
// 5. AUTH SCREEN
// Login / invite / reset password UI (shown when there is no session).
// =============================================================================

function setHash() {
  if (
    state.detail &&
    ["job", "invoice", "gallery", "baseline-gallery"].includes(state.page)
  )
    history.replaceState(
      null,
      "",
      location.pathname + "#" + state.page + "/" + state.detail,
    );
  else history.replaceState(null, "", location.pathname);
}
function navigate(page, id = null) {
  closeDialog();
  state.mobileNavOpen = false;
  state.page = page;
  state.detail = id;
  setHash();
  render();
  window.scrollTo(0, 0);
}
async function load() {
  state.data = await api("snapshot");
  if (!state.reportStart) {
    state.reportStart = today().slice(0, 4) + "-01-01";
    state.reportEnd = today();
  }
  if (state.target) {
    const [kind, id] = state.target.split("/");
    state.target = null;
    if (kind === "application" && state.data.admin) { state.page = "applications"; state.detail = id; }
    else if (get(kind === "invoice" ? "invoices" : "jobs", id)) {
      state.page = kind;
      state.detail = id;
      if (kind === "invoice" && !state.data.admin) await api("view", { id });
    } else {
      message("This item is not available to your account.");
      setHash();
    }
  }
  render();
}
async function refresh() {
  await load();
}
async function change(action, body) {
  await api("change", {
    operation: uuid(),
    action,
    body,
    resetVersion: state.data.resetVersion || "",
  });
}
async function mutate(action, body) {
  return api("contract", {
    id: state.detail,
    revision: get("jobs", state.detail).revision,
    action,
    ...body,
  });
}
async function done(text) {
  closeDialog();
  await refresh();
  message(text);
}
function policyText(p) {
  if (!p) return "Billing policy is not yet quoted.";
  let fee = p.lateFeeEnabled
    ? "A one-time late fee of " +
      (p.feePercent
        ? p.feeValue / 100 + "% of the unpaid balance"
        : usd(p.feeValue)) +
      " will be applied automatically after past due."
    : "No late fee.";
  let discount = p.specialDiscount
    ? (p.specialDiscount.label || "Discount") +
      ": " +
      (p.specialDiscount.kind === "percentage"
        ? p.specialDiscount.value / 100 + "%"
        : usd(p.specialDiscount.value)) +
      (p.grandfathered
        ? " (retained when late)."
        : " (expires when payment is past due).")
    : "No special discount.";
  return (
    "Net " +
    p.netDays +
    " days • " +
    (p.invoiceTrigger === "Active"
      ? "At staging completion"
      : "At de-staging completion") +
    "\n" +
    fee +
    "\n" +
    discount
  );
}

// =============================================================================
// 6. SHELL & ROUTING
// Admin vs client nav, main layout render, and the big switch that picks
// which page function to call.
// =============================================================================

let botSiteKey = null, botConfigFailed = false, widgetID, botScript;
function challengeMarkup() {
  return botSiteKey ? '<div id="bot-challenge"></div>' : botConfigFailed ? '<p class="info">Security verification unavailable. Refresh and try again.</p>' : '';
}
function mountChallenge(action) {
  if (widgetID !== undefined && window.turnstile) { try { window.turnstile.remove(widgetID); } catch {} widgetID = undefined; }
  if (!botSiteKey) return;
  const container = document.querySelector("#bot-challenge");
  if (!container) return;
  const mount = () => {
    if (container.isConnected) widgetID = window.turnstile.render(container, {sitekey: botSiteKey, action, theme:"light"});
  };
  if (window.turnstile) mount();
  else {
    if (!botScript) botScript = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
      script.onload = resolve; script.onerror = reject; document.head.appendChild(script);
    });
    botScript.then(mount).catch(() => message("Security verification failed to load. Refresh and try again."));
  }
}
function challenge(action) {
  if (botConfigFailed) throw new Error("Security verification unavailable. Refresh and try again.");
  if (!botSiteKey) return "";
  const token = window.turnstile?.getResponse(widgetID);
  if (!token) throw new Error("Complete the security verification.");
  return token;
}
function auth() {
  if (state.mode === "apply" || state.mode === "application-confirm") {
    const confirming = state.mode === "application-confirm";
    root.innerHTML = '<div class="auth confirmation-auth"><main class="auth-main"><section class="panel"><h2>' +
      (confirming ? "Verify your application" : "Work with us") + '</h2><p class="muted">' +
      (confirming ? "Confirm your email to send your application to our team." : "Tell us about yourself and the property you would like staged. We will review your application after you verify your email.") +
      '</p>' + (state.notice ? '<div class="info">'+e(state.notice)+'</div>' : '') +
      form(confirming ? "application-confirm" : "application-submit", confirming ? '<p>'+e(state.email)+'</p>' :
        field("Full name","name","","text",'required maxlength="120" autocomplete="name"') +
        field("Email","email",state.email,"email",'required maxlength="254" autocomplete="email"') +
        field("Phone","phone","","tel",'required maxlength="40" autocomplete="tel"') +
        field("Company (optional)","company","","text",'maxlength="120" autocomplete="organization"') +
        field("Property address","address","","text",'required maxlength="512"') +
        '<label class="field">Tell us about your staging needs<textarea name="notes" maxlength="2000" rows="4"></textarea></label>'+
        '<div class="application-trap" aria-hidden="true"><label>Website<input name="website" tabindex="-1" autocomplete="off"></label></div>' +
        (botSiteKey ? challengeMarkup() : '<p class="info">Online applications are temporarily unavailable. Please contact us directly.</p>'), confirming ? "Verify email" : "Submit application") +
      '<div class="auth-links"><button data-action="auth-mode" data-id="login">Back to sign in</button></div></section></main></div>';
    if (!confirming) {
      mountChallenge("application-submit");
      if (!botSiteKey) { const submit = document.querySelector('[data-form="application-submit"] button[type="submit"]'); if (submit) submit.disabled = true; }
    }
    return;
  }
  if (state.mode === "confirm-email") {
    root.innerHTML = '<div class="auth confirmation-auth"><main class="auth-main"><section class="panel"><h2>Confirm your new email</h2><p class="muted">Confirm '+e(state.email)+' as your account email. You will need to sign in again using this address.</p>' +
      form("confirm-email", '<p>Your old email stays active until you confirm.</p>', "Confirm email address") +
      '<div class="auth-links"><button data-action="auth-mode" data-id="login">Back to sign in</button></div></section></main></div>';
    return;
  }
  const mode = state.mode,
    reset = mode === "reset",
    invite = mode === "invite",
    forgot = mode === "forgot";
  const title = forgot
    ? "Reset your password"
    : reset
      ? "Set a new password"
      : invite
        ? "Accept your invitation"
        : "Welcome back";
  const subtitle = invite
    ? "Create your account with the invitation from Dwellings by Design."
    : reset
      ? "Enter your reset code and choose a new password."
      : forgot
        ? "We’ll email a password reset link if an account exists."
        : "Sign in with your existing Dwellings by Design account.";
  const fields =
    field(
      "Email address",
      "email",
      state.email,
      "email",
      'required autocomplete="email" maxlength="254"',
    ) +
    (invite || reset
      ? field(
          "Invitation or reset code",
          "code",
          state.code,
          "text",
          'required autocomplete="off"',
        )
      : "") +
    (!forgot
      ? field(
          reset || invite ? "New password" : "Password",
          "password",
          "",
          "password",
          "required " +
            (reset || invite
              ? 'minlength="12" autocomplete="new-password"'
              : 'autocomplete="current-password"') +
            ' maxlength="256"',
        )
      : "");
  const links =
    mode === "login"
      ? '<button data-action="auth-mode" data-id="forgot">Forgot password?</button><button data-action="auth-mode" data-id="invite">I have an invitation</button><button data-action="auth-mode" data-id="apply">Work with us</button>'
      : '<button data-action="auth-mode" data-id="login">Back to sign in</button>' +
        (forgot
          ? '<button data-action="auth-mode" data-id="reset">I have a reset code</button>'
          : "");
  root.innerHTML =
    '<div class="auth"><section class="auth-brand"><img src="' +
    e(state.logo) +
    '" alt="Dwellings by Design"><div><h1>Beautiful spaces.<br>Thoughtfully managed.</h1><p>Your staging contracts and invoices, all in one place.</p></div><small>Dwellings by Design</small></section><main class="auth-main"><section class="panel"><h2>' +
    e(title) +
    '</h2><p class="muted">' +
    e(subtitle) +
    "</p>" +
    (state.notice ? '<div class="info">' + e(state.notice) + "</div>" : "") +
    '<form class="stack" data-form="auth">' +
    fields + challengeMarkup() +
    '<button class="btn" type="submit">' +
    (forgot
      ? "Email reset link"
      : reset
        ? "Set password"
        : invite
          ? "Accept invitation"
          : "Sign in") +
    '</button></form><div class="auth-links">' +
    links +
    "</div>" +
    ((invite || reset) && state.code
      ? '<div class="section"><a href="' +
        e(
          "delightfuldesigns://" +
            (reset ? "reset" : "invite") +
            "?" +
            new URLSearchParams({ email: state.email, code: state.code }),
        ) +
        '">Open in the iPhone / iPad app</a></div>'
      : "") +
    (state.target?.startsWith("job/")
      ? '<div class="section"><a href="dwellingsbydesign://' +
        e(state.target) +
        '">Open this contract in the app</a></div>'
      : "") +
    "</section></main></div>";
  mountChallenge(forgot ? "reset-request" : reset ? "reset-password" : "login");
}

// =============================================================================
// 7. PAGE VIEWS
// One function per portal page: dashboard, contracts, job detail, gallery,
// invoices, contacts, calendar, services, inventory, expenses, reports,
// settings.
// =============================================================================

const adminNav = [
  ["home", "Overview"],
  ["jobs", "Contracts"],
  ["invoices", "Invoices"],
  ["contacts", "Clients"],
  ["applications", "Applications"],
  ["calendar", "Calendar"],
  ["services", "Services"],
  ["items", "Inventory"],
  ["expenses", "Expenses"],
  ["reports", "Reports"],
  ["settings", "Manage"],
];
const clientNav = [
  ["home", "Overview"],
  ["jobs", "My contracts"],
  ["calendar", "My calendar"],
  ["invoices", "Invoices"],
  ["my-settings", "My Settings"],
];
function render() {
  stopPhotoObserver();
  const closedExpanded = !!document.querySelector(".closed-contracts[open]");
  const existingSettings = document.querySelectorAll("details[data-settings-section]");
  if (existingSettings.length) state.expandedSettings = new Set([...existingSettings].filter(el => el.open).map(el => el.dataset.settingsSection));
  if (!state.data) {
    revokePhotos();
    auth();
    return;
  }
  const admin = state.data.admin,
    nav = admin ? adminNav : clientNav;
  const active =
    {
      job: "jobs",
      invoice: "invoices",
      gallery: "jobs",
      "baseline-gallery": "jobs",
      contact: "contacts",
    }[state.page] || state.page;
  root.innerHTML =
    '<div class="layout"><aside class="sidebar' + (state.mobileNavOpen ? ' menu-open' : '') + '"><div class="brand"><img src="' +
    e(state.logo) +
    '" alt="Dwellings by Design"><button type="button" class="btn secondary mobile-menu" data-action="toggle-menu" aria-controls="portal-nav" aria-expanded="' +
    state.mobileNavOpen + '"><span class="menu-current">' + e(nav.find(([id]) => id === active)?.[1] || "Menu") +
    '</span><span class="menu-icon" aria-hidden="true">☰</span><span class="sr-only">Navigation menu</span></button></div><nav id="portal-nav" class="nav" aria-label="Portal navigation">' +
    nav
      .map(
        ([id, label]) =>
          '<button class="' +
          (active === id ? "active" : "") +
          '" data-action="nav" data-id="' +
          id +
          '" ' +
          (active === id ? 'aria-current="page"' : "") +
          ">" +
          e(label) +
          "</button>",
      )
      .join("") +
    '</nav><div class="account"><small>' +
    e(admin ? "Administrator" : "Client") +
    "</small><p>" +
    e(state.data.email) +
    "</p>" +
    btn("Sign out", "logout") +
    '</div></aside><main class="main"><div class="topline"><span class="eyebrow">' +
    (admin ? "Business portal" : "Client portal") +
    '</span><div class="right">' +
    btn("Refresh", "refresh", "", "small secondary") +
    '</div></div><div id="content"></div></main></div><div class="dialog" id="dialog" hidden><section class="panel" role="dialog" aria-modal="true" aria-labelledby="dialog-title"><div class="dialog-head"><h2 id="dialog-title"></h2>' +
    btn("Close", "close", "", "small secondary") +
    '</div><div id="dialog-body"></div></section></div>';
  let content = "";
  if (
    !admin &&
    ![
      "home",
      "jobs",
      "job",
      "gallery",
      "baseline-gallery",
      "invoices",
      "invoice",
      "calendar",
      "my-settings",
    ].includes(state.page)
  )
    state.page = "home";
  switch (state.page) {
    case "home":
      content = dashboard();
      break;
    case "jobs":
      content = jobs();
      break;
    case "job":
      content = jobDetail();
      break;
    case "gallery":
    case "baseline-gallery":
      content = gallery(state.page === "baseline-gallery");
      break;
    case "invoices":
      content = invoices();
      break;
    case "invoice":
      content = invoiceDetail();
      break;
    case "applications":
      content = applications();
      break;
    case "contacts":
      content = contacts();
      break;
    case "contact":
      content = contactDetail();
      break;
    case "calendar":
      content = calendar();
      break;
    case "services":
      content = services();
      break;
    case "items":
      content = items();
      break;
    case "expenses":
      content = expenses();
      break;
    case "reports":
      content = reports();
      break;
    case "settings":
      content = settings();
      break;
    case "my-settings":
      content = mySettings();
      break;
  }
  document.querySelector("#content").innerHTML = content;
  if (state.page === "calendar") {
    // Set CSS properties individually (not inline style attributes). The
    // portal CSP blocks style attributes; built-in palette classes work
    // without any JavaScript styling, including grid placement.
    document.querySelectorAll("[data-cal-color]").forEach((el) => {
      el.style.setProperty("--contract-color", el.dataset.calColor);
    });
  }
  if (closedExpanded && state.page === "contact") {
    const group = document.querySelector(".closed-contracts");
    if (group) group.open = true;
  }
  loadPhotos();
}
function coverPhoto(jobID) {
  const photos = dataList("photos").filter(
    (p) => p.owner === jobID && p.gallery !== "baseline",
  );
  return photos.find((p) => p.isCover === true) || photos[0];
}
function coverThumbnail(jobID) {
  const photo = coverPhoto(jobID);
  return (
    '<span class="contract-cover" aria-hidden="true"><span class="cover-placeholder">⌂</span>' +
    (photo
      ? '<img data-photo="' + e(photo.id) + '" alt="" decoding="async">'
      : "") +
    "</span>"
  );
}
function contractCards(list) {
  return list.length
    ? '<div class="cards">' +
        list
          .map(
            (j) =>
              '<button class="panel contract" data-action="job" data-id="' +
              e(j.id) +
              '"><div class="meta"><small>' +
              e(j.number) +
              "</small>" +
              status(j.stage) +
              "</div>" +
              contractProgress(j) +
              '<div class="contract-card-main">' +
              coverThumbnail(j.id) +
              "<h4>" +
              e(address(j)) +
              '</h4></div><div class="meta"><span class="muted">' +
              e(state.data.admin ? name(j.contacts?.[0]) : "Contract") +
              "</span><strong>" +
              usd(contractTotal(j)) +
              "</strong></div></button>",
          )
          .join("") +
        "</div>"
    : empty("No contracts yet.");
}

function invoiceTable(list) {
  return table(
    ["Invoice", "Client / property", "Due date", "Status", "Amount"],
    list.map((i) => [
      link(i.number, "invoice", i.id),
      e(state.data.admin ? name(i.customer) : address(get("jobs", i.job))),
      date(i.due),
      status(invoiceStatus(i)),
      "<strong>" +
        usd(outstanding.includes(i.status) ? balance(i) : invoiceTotal(i)) +
        "</strong>" +
        (outstanding.includes(i.status) && received(i)
          ? "<br><small>Remaining</small>"
          : ""),
    ]),
  );
}

function dashboard() {
  const admin = state.data.admin,
    list = dataList("jobs"),
    open = list.filter((j) => !terminal.includes(j.stage)),
    due = dataList("invoices").filter((i) => outstanding.includes(i.status)),
    approvals = list.filter((j) => j.stage === "Ready for Approval");
  const person = dataList("contacts")[0],
    greeting = admin
      ? "Overview"
      : "Welcome" + (person?.name ? ", " + person.name.split(" ")[0] : "");
  return (
    heading(
      greeting,
      admin
        ? "Manage your staging business in one place."
        : "Keep track of your staging contracts and payments.",
      btn(
        admin ? "New contract" : "Request staging",
        admin ? "edit-job" : "request",
        "",
        "",
      ),
    ) +
    (admin && dataList("applications").some(a=>a.status==="Pending") ? panel("Applications",btn(dataList("applications").filter(a=>a.status==="Pending").length+" pending applications","nav","applications","secondary")) : "") +
    '<div class="metrics">' +
    metric("Open contracts", open.length, "Current contracts") +
    metric("Awaiting approval", approvals.length, "Contracts to review") +
    metric(
      "Open invoices",
      usd(due.reduce((n, i) => n + balance(i), 0)),
      due.length + " issued invoices",
    ) +
    "</div>" +
    '<div class="section-head"><h2>' +
    (admin ? "Recent contracts" : "Your contracts") +
    "</h2>" +
    btn("View all", "nav", "jobs", "small secondary") +
    "</div>" +
    contractCards(open.slice(0, 6)) +
    panel(
      "Open invoices",
      invoiceTable(due.slice(0, 8)),
      btn("View all", "nav", "invoices", "small secondary"),
    )
  );
}
const contractOrder = [
  "Created",
  "Ready for Approval",
  "Approved",
  "Ready for Staging",
  "Active",
  "Renewal Active",
  "Contract Expiring",
  "Grace Period",
  "De-Stage Ready",
  "Awaiting Settlement",
];
function currentContracts(list) {
  return list
    .filter((j) => !terminal.includes(j.stage))
    .sort(
      (a, b) =>
        contractOrder.indexOf(a.stage) - contractOrder.indexOf(b.stage) ||
        String(b.date).localeCompare(String(a.date)),
    );
}
function completionMonth(j) {
  if (j.completedOn) return j.completedOn.slice(0, 7);
  const stamp =
    j.history?.find((h) => h.status === j.stage)?.time ?? j.updatedAt;
  if (!stamp) return "";
  const d = new Date(typeof stamp === "number" ? stamp * 1000 : stamp);
  if (!Number.isFinite(d.getTime())) return "";
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Detroit",
    year: "numeric",
    month: "2-digit",
  }).formatToParts(d);
  return (
    parts.find((p) => p.type === "year").value +
    "-" +
    parts.find((p) => p.type === "month").value
  );
}
function completedContracts(list, filtered = true) {
  return list
    .filter(
      (j) =>
        terminal.includes(j.stage) &&
        (!filtered ||
          state.allCompleted ||
          completionMonth(j) === today().slice(0, 7)),
    )
    .sort(
      (a, b) =>
        completionMonth(b).localeCompare(completionMonth(a)) ||
        Number(b.history?.find((h) => h.status === b.stage)?.time || 0) -
          Number(a.history?.find((h) => h.status === a.stage)?.time || 0),
    );
}
function completedToggle() {
  return btn(
    state.allCompleted ? "Show current month" : "Show all completed",
    "completed-filter",
    "",
    "small secondary",
  );
}
function jobs() {
  return (
    heading(
      state.data.admin ? "Contracts" : "My contracts",
      "View current and past staging agreements.",
      btn(
        state.data.admin ? "New contract" : "Request staging",
        state.data.admin ? "edit-job" : "request",
        "",
        "",
      ) +
        (state.data.admin && state.data.contractImportEnabled === true
          ? btn("Import existing contract", "import-existing", "", "secondary")
          : ""),
    ) +
    '<div class="section-head"><h2>Current contracts</h2></div>' +
    contractCards(currentContracts(dataList("jobs"))) +
    panel(
      "Completed",
      contractCards(completedContracts(dataList("jobs"), !state.data.admin)),
      state.data.admin ? "" : completedToggle(),
    )
  );
}
function linesTable(lines) {
  return table(
    ["Service", "Qty", "Rate", "Amount"],
    (lines || []).map((l) => [
      e(l.chargeCategory ? l.chargeCategory + " · " + l.title : l.title) +
        (l.includedServices?.length
          ? "<br><small>" + l.includedServices.map(e).join(" · ") + "</small>"
          : ""),
      e(l.quantity),
      usd(l.price),
      usd(l.price * l.quantity),
    ]),
  );
}
// Display-only reconciliation: the signed base price and accumulated renewal
// fees already belong to the contract total; never persist these synthetic rows.
function contractServiceLines(job) {
  const lines = [...(job.services || [])];
  const base = job.value || 0;
  if (!lines.length && base) {
    lines.push({ title: job.scope || "Staging services", quantity: 1, price: base });
  }
  const adjustment = base - lines.reduce((sum, line) => sum + line.price * line.quantity, 0);
  if (adjustment) {
    lines.push({ title: job.overridePrice != null ? "Price override" : "Area adjustment", quantity: 1, price: adjustment });
  }
  if (job.renewalFees > 0) {
    lines.push({ title: "Renewal fees", quantity: 1, price: job.renewalFees });
  }
  return lines;
}
function historyList(entries, contractActivity = false) {
  return entries?.length
    ? '<div class="history">' +
        entries
          .map(
            (x) =>
              "<div><strong>" +
              e(displayDates(x.status)) +
              "</strong><small>" +
              (contractActivity
                ? (x.actor ? e(x.actor) + " | " : "") + timestamp(x.time)
                : timestamp(x.time) + (x.actor ? " · " + e(x.actor) : "")) +
              "</small></div>",
          )
          .join("") +
        "</div>"
    : empty("No activity recorded.");
}
function cleanZillowLink(input) {
  const text = String(input || "").trim();
  if (!text) return "";
  const canonical = (value) => {
    try {
      const href = value.startsWith("/homedetails/")
        ? "https://www.zillow.com" + value
        : value;
      const url = new URL(href);
      const zillow =
        url.protocol === "https:" &&
        ["zillow.com", "www.zillow.com"].includes(url.hostname) &&
        !url.port;
      const pathOnly = url.protocol === "file:" && !url.hostname;
      if (
        (!zillow && !pathOnly) ||
        url.username ||
        url.password ||
        !/^\/homedetails\/(?:[^/]+\/)?[0-9]+_zpid\/?$/.test(url.pathname) ||
        url.pathname.length > 950
      )
        return null;
      return "https://www.zillow.com" + url.pathname.replace(/\/$/, "") + "/";
    } catch {
      return null;
    }
  };
  const direct = canonical(text);
  if (direct) return direct;
  const links = new Set(
    (text.match(/https:\/\/[^\s<>"']+/gi) || []).map(canonical).filter(Boolean),
  );
  return links.size === 1 ? [...links][0] : null;
}

const listingColors = {
  Listed: "green",
  "Under Contract": "orange",
  Pending: "red",
  Sold: "purple",
  Inactive: "blue",
};

function listingCheckButton(job, listing) {
  const pending =
    !listing.manual && ["queued", "running"].includes(listing.checkState);
  const label = listing.manual
    ? "Check listing & reset to automatic"
    : "Check listing now";
  const action = listing.manual ? "reset-listing" : "check-listing";
  const unavailable = listing.provider === "Bright Data" && !listing.zillowURL;
  return (
    '<button type="button" class="btn secondary listing-check" data-action="' +
    action +
    '" data-id="' +
    e(job.id) +
    '"' +
    (pending || unavailable ? " disabled" : "") +
    (pending ? ' aria-busy="true"' : "") +
    "><span> " +
    e(pending ? "Checking listing…" : label) +
    (listing.checkedAt
      ? "<small>Last checked " + timestamp(listing.checkedAt) + "</small>"
      : "") +
    "</span></button>"
  );
}

function listingPanel(job) {
  return panel(
    "Property listing",
    '<div class="stack" data-listing-panel>' + listingContents(job) + "</div>",
  );
}

function listingContents(job) {
  const listing = state.data.listingStatuses?.[job.id] || {};
  const value = listing.manual || listing.status || "Not checked";
  const pending = ["queued", "running"].includes(listing.checkState);
  return (
    '<div class="actions"><span class="status listing-badge ' +
    (listingColors[value] || "") +
    '">' +
    e(value) +
    "</span>" +
    (listing.manual ? "<small>Set manually</small>" : "") +
    "</div>" +
    '<div class="actions">' +
    (listing.zillowURL
      ? '<a href="' +
        e(listing.zillowURL) +
        '" rel="noopener noreferrer" target="_blank">Open Zillow listing</a>'
      : btn("Add Zillow property link", "listing-url", job.id)) +
    btn("Edit listing", "edit-listing", job.id) +
    "</div>" +
    (listing.manual ? "" : listingCheckButton(job, listing)) +
    (!listing.manual && !pending && listing.issue
      ? "<small>" + e(listing.issue) + "</small>"
      : "")
  );
}

function contractBillingSummary(p) {
  if (!p) return policyText(null);
  let summary = "Payment is due within " + p.netDays + " days of the invoice date. The invoice is issued " +
    (p.invoiceTrigger === "Active" ? "at staging completion" : "at de-staging completion") + ".";
  summary += p.lateFeeEnabled ? " A one-time late fee of " +
    (p.feePercent ? p.feeValue / 100 + "% of the unpaid balance" : usd(p.feeValue)) +
    " applies after " + p.graceDays + " days past due." : " No late fee applies.";
  if (p.specialDiscount) {
    summary += " " + (p.specialDiscount.label || "Discount") + ": " +
      (p.specialDiscount.kind === "percentage" ? p.specialDiscount.value / 100 + "%" : usd(p.specialDiscount.value)) + ".";
    summary += p.grandfathered ? " The discount is retained if payment is late." : " The discount expires after five days past due.";
  }
  return summary;
}
function contractDate(value) { return date(value); }
function contractTiming(j, bookings, admin) {
  const completedStage = live.includes(j.stage) || ["Staging Complete", "De-Stage Ready", "Awaiting Settlement", "Concluded"].includes(j.stage);
  const completedDestage = ["Awaiting Settlement", "Concluded"].includes(j.stage);
  const related = bookings.filter(b => b.job === j.id);
  const milestone = (kind, completedLabel, completedDate, completed) =>
    completedDate || completed
      ? fact(completedLabel, completedDate ? contractDate(completedDate) : "Date not recorded", "contract-timing")
      : fact((kind === "De-Staging" ? "De-staging" : kind) + " schedule", related.filter(b => b.kind === kind && !b.done)
          .sort((a, b) => a.start - b.start).map(b => timestamp(b.start)).join("\n") || "Not scheduled", "contract-timing");
  return fact("Term", j.staged ? contractDate(j.start) + " – " + contractDate(j.end) : "Not started", "contract-timing") +
    milestone("Staging", "Staging completed", j.staged, completedStage) +
    milestone("De-Staging", "De-staging completed", j.destagedOn, completedDestage) +
    related.filter(b => b.kind === "Other")
      .map(b => fact(bookingLabel(b), timestamp(b.start) + (admin && b.team ? " · " + b.team : ""), "contract-timing")).join("");
}
function jobDetail() {
  const j = get("jobs", state.detail);
  if (!j) return heading("Contract unavailable");
  const admin = state.data.admin,
    actions = [];
  let nextAction = "";
  if (admin) {
    if (j.stage !== "Cancelled")
      actions.push(btn("Edit", "edit-job", j.id, "secondary"));
    if (
      j.externalBilling &&
      j.stage === "Awaiting Settlement" &&
      dataList("invoices")
        .filter((i) => i.job === j.id && i.status !== "Cancelled")
        .every((i) => i.status === "Paid")
    )
      actions.push(
        btn("Confirm external settlement", "external-settlement", j.id),
      );
    const targets = {
      Created: "Ready for Approval",
      "Ready for Approval": "Approved",
      Approved: "Ready for Staging",
      "Ready for Staging": "Active",
      "De-Stage Ready": "Awaiting Settlement",
    };
    const next =
      targets[j.stage] || (live.includes(j.stage) ? "De-Stage Ready" : null);
    if (j.stage === "Ready for Approval")
      actions.push(btn("Share signature request", "share-signature", j.id));
    if (next)
      nextAction = btn(
          next === "Approved"
            ? "Record manual approval"
            : next === "Active"
              ? "Mark staging complete"
              : next === "Awaiting Settlement"
                ? "Complete de-staging"
                : next,
          "stage",
          next,
          "",
        );
    if (
      [
        "Created",
        "Ready for Approval",
        "Approved",
        "Ready for Staging",
      ].includes(j.stage)
    )
      actions.push(btn("Cancel contract", "cancel", j.id, "danger"));
  } else {
    if (j.stage === "Ready for Approval") {
      nextAction = btn("Review and sign", "sign", j.id, "");
      actions.push(
        '<a class="btn secondary" href="dwellingsbydesign://job/' +
          e(j.id) +
          '">Open in app</a>',
      );
    }
    if (j.stage === "Approved")
      nextAction = btn("Ready for staging", "ready", "Ready for Staging", "");
    if (live.includes(j.stage)) {
      nextAction = btn("Ready for de-staging", "ready", "De-Stage Ready", "");
      if (
        j.end &&
        today() >=
          new Date(new Date(j.end + "T12:00:00Z").getTime() - 7 * 86400000)
            .toISOString()
            .slice(0, 10) &&
        today() <= j.end
      )
        actions.push(btn("Renew for 14 days", "renew", j.id));
    }
  }
  const photos = dataList("photos").filter(
      (p) => p.owner === j.id && p.gallery !== "baseline",
    ),
    baseline = dataList("photos").filter(
      (p) => p.owner === j.id && p.gallery === "baseline",
    ),
    docs = dataList("documents").filter((p) => p.owner === j.id),
    invoices = dataList("invoices").filter((i) => i.job === j.id);
  return (
    btn("← All contracts", "nav", "jobs", "small secondary") +
    '<div class="section">' +
    heading(address(j), "", actions.join("")) +
    "</div>" +
    '<div class="split"><div><section class="panel"><div class="section-head"><h2>Contract details</h2>' +
    status(j.stage) +
    "</div>" +
    contractProgress(j) +
    (nextAction ? '<div class="contract-next"><strong>Next step</strong>' + nextAction + '</div>' : '') +
    (j.importedExisting
      ? '<p class="muted">Imported existing agreement' +
        (j.externalBilling ? " · original billing managed separately" : "") +
        "</p>"
      : "") +
    '<div class="facts">' +
    '<div class="contract-identity"><strong>Contract # ' + e(j.number) + '</strong><span>Created ' + e(contractDate(j.date)) + '</span></div>' +
    contractTiming(j, dataList("bookings"), admin) +
    "</div>" +
    "</section>" +
    panel("Client", (j.contacts || []).map(id => {
      const customer = get("contacts", id);
      if (!customer) return "";
      const phoneText = String(customer.phone || "").trim();
      const phone = phoneText.replace(/[^+0-9]/g, "");
      const email = String(customer.email || "").trim();
      const contactDetails = [
        phoneText ? (phone ? '<a href="tel:' + e(phone) + '">' + e(phoneText) + '</a>' : e(phoneText)) : "",
        email ? '<a href="mailto:' + e(encodeURIComponent(email)) + '">' + e(email) + '</a>' : "",
      ].filter(Boolean).join(' <span class="contract-contact-separator" aria-hidden="true">|</span> ');
      return '<div class="contract-customer"><div class="contract-contact-info"><strong>' + e(customer.name) + '</strong>' +
        (contactDetails ? '<div class="contract-contact-details">' + contactDetails + '</div>' : "") +
        '</div>' +
        (admin ? '<div class="actions">' + contactActionLinks(customer) + '</div>' : "") + '</div>';
    }).join("")) +
    panel("Property details",
          '<div class="facts">' + fact("Service property", address(j)) + (j.squareFeet != null ? fact("Square feet", j.squareFeet) : "") + '</div>' +
          (admin && j.propertyAccess ? '<p class="preline"><strong>Property access</strong><br>' + e(j.propertyAccess) + '</p>' : "") +
          (admin && j.propertyNotes ? '<p class="preline">' + e(j.propertyNotes) + '</p>' : "") +
          (j.completion && !(j.propertyNotes || "").includes("Staging notes: " + j.completion) ? '<p class="preline">' + e("Staging notes: " + j.completion) + '</p>' : "")) +
    panel("Services",
      linesTable(contractServiceLines(j)) +
      '<div class="total"><span>Contract value</span><span>' +
      usd(contractTotal(j)) + "</span></div>"
    ) +
    panel(
      "Documents",
      (!j.importedExisting && !docs.some((d) => d.signedContract)
        ? '<div class="actions">' +
          btn("Contract PDF", "contract-pdf", j.id, "small secondary") +
          btn("Terms & conditions PDF", "terms-pdf", j.id, "small secondary") +
          "</div>"
        : "") +
        (docs.some((d) => d.signedContract) && !docs.some((d) => d.signedTerms)
          ? '<p class="muted">The original signed contract contains the terms and conditions.</p>'
          : "") +
        (docs.length
          ? '<div class="stack">' +
            docs
              .map(
                (d) =>
                  '<div class="notice"><div><strong>' +
                  e(d.name) +
                  "</strong>" +
                  (d.signedContract || d.signedTerms
                    ? ' <span class="status good">Signed</span>'
                    : "") +
                  (d.description
                    ? '<p class="preline">' + e(d.description) + "</p>"
                    : "") +
                  '</div><div class="actions">' +
                  btn("Download PDF", "document", d.id, "small secondary") +
                  (admin &&
                  !d.locked &&
                  (!terminal.includes(j.stage) || j.importedExisting)
                    ? btn(
                        "Edit details",
                        "edit-document",
                        d.id,
                        "small secondary",
                      )
                    : "") +
                  "</div></div>",
              )
              .join("") +
            "</div>"
          : ""),
      admin && (!terminal.includes(j.stage) || j.importedExisting)
        ? btn("Attach PDF", "attach-document", j.id, "small secondary")
        : "",
    ) +
    (admin && j.location ? listingPanel(j) : "") +
    panel(
      "Billing",
      '<p class="section">' + e(contractBillingSummary(j.billingPolicy)) + '</p>' +
      (j.billingPolicy?.legacy ? '<p class="muted">Legacy policy recorded during upgrade; not part of the original signed document.</p>' : "") +
      (j.externalBilling
        ? '<p class="muted">Original billing managed outside the app.</p>'
        : "") + invoiceTable(invoices),
      admin && !["Created", "Ready for Approval", "Cancelled"].includes(j.stage)
        ? btn("Add additional charge", "charge", j.id) : "",
    ) +
    '</div><div>' +
    panel(
      "Pre-Staging Baseline",
      baseline.length
        ? '<div class="gallery">' +
            baseline.slice(0, 4).map(photoCard).join("") +
            "</div>"
        : empty("No baseline photos available."),
      (baseline.length
        ? btn("View gallery", "baseline-gallery", j.id, "small secondary")
        : "") +
        (admin && !terminal.includes(j.stage)
          ? btn("Upload photos", "upload-baseline", j.id, "small secondary")
          : ""),
    ) +
    panel(
      "Staging photos",
      photos.length
        ? '<div class="gallery">' +
            [...photos]
              .sort(
                (a, b) =>
                  Number(b.isCover === true) - Number(a.isCover === true),
              )
              .slice(0, 4)
              .map(photoCard)
              .join("") +
            "</div>"
        : empty("No staging photos available."),
      (photos.length
        ? btn("View gallery", "gallery", j.id, "small secondary")
        : "") +
        (admin && !terminal.includes(j.stage)
          ? btn("Upload photo", "upload-photo", j.id, "small secondary")
          : ""),
    ) +
    panel("Activity", historyList(j.history, true)) +
    "</div></div>"
  );
}
function photoCard(p) {
  return (
    '<button class="panel photo" data-action="photo" data-id="' +
    e(p.id) +
    '"><img data-photo="' +
    e(p.id) +
    '" alt="' +
    e(
      p.caption ||
        p.group ||
        (p.gallery === "baseline" ? "Baseline photo" : "Staging photo"),
    ) +
    '" decoding="async"><span>' +
    e(
      p.caption ||
        p.group ||
        (p.gallery === "baseline" ? "Baseline photo" : "Staging photo"),
    ) +
    "</span>" +
    (p.isCover ? '<span class="photo-cover-badge">★ Cover</span>' : "") +
    "</button>"
  );
}
function showPhoto(element, url) {
  element.addEventListener("load", () => element.classList.add("is-loaded"), {
    once: true,
  });
  element.src = url;
  if (element.complete && element.naturalWidth)
    element.classList.add("is-loaded");
}
async function loadPhoto(element) {
  if (!element.isConnected) return;
  const id = element.dataset.photo;
  try {
    let url = state.photoUrls.get(id);
    if (!url) {
      const blob = await api("image", { id }, true);
      if (!element.isConnected || !state.data || !get("photos", id)) return;
      url = state.photoUrls.get(id);
      if (!url) {
        url = URL.createObjectURL(blob);
        state.photoUrls.set(id, url);
      }
    }
    if (element.isConnected) showPhoto(element, url);
  } catch {
    if (element.isConnected && element.alt) element.alt = "Photo unavailable";
  }
}
function loadPhotos() {
  const photos = [...document.querySelectorAll("[data-photo]")];
  const visibleIDs = new Set(photos.map((element) => element.dataset.photo));
  // Keep only images used by this screen and still authorized by the latest snapshot.
  for (const [id, url] of state.photoUrls) {
    if (!visibleIDs.has(id) || !get("photos", id)) {
      URL.revokeObjectURL(url);
      state.photoUrls.delete(id);
    }
  }
  if (typeof IntersectionObserver === "function") {
    photoObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries)
          if (entry.isIntersecting) {
            photoObserver?.unobserve(entry.target);
            loadPhoto(entry.target);
          }
      },
      { rootMargin: "160px" },
    );
    for (const element of photos) {
      const cached = state.photoUrls.get(element.dataset.photo);
      if (cached) showPhoto(element, cached);
      else photoObserver.observe(element);
    }
  } else {
    (async () => {
      for (const element of photos) await loadPhoto(element);
    })();
  }
}

function gallery(baseline = false) {
  const job = get("jobs", state.detail);
  if (!job) return heading("Gallery unavailable");
  const photos = dataList("photos").filter(
    (p) => p.owner === job.id && (p.gallery === "baseline") === baseline,
  );
  const groups = [...new Set(photos.map((p) => p.group || "Other"))];
  return (
    btn("← Contract", "job", job.id, "small secondary") +
    '<div class="section">' +
    heading(
      baseline ? "Pre-Staging Baseline" : "Staging gallery",
      address(job),
      state.data.admin && !terminal.includes(job.stage)
        ? btn(
            "Upload photos",
            baseline ? "upload-baseline" : "upload-photo",
            job.id,
            "small secondary",
          )
        : "",
    ) +
    "</div>" +
    (groups.length
      ? groups
          .map((g) =>
            panel(
              g,
              '<div class="gallery">' +
                photos
                  .filter((p) => (p.group || "Other") === g)
                  .map(photoCard)
                  .join("") +
                "</div>",
            ),
          )
          .join("")
      : empty("No photos available."))
  );
}
function invoices() {
  return (
    heading(
      "Invoices",
      state.data.admin
        ? "Review billing and record payments."
        : "View your issued invoices and payment history.",
      state.data.admin ? btn("New draft", "edit-invoice", "", "") : "",
    ) +
    panel(
      "Open",
      invoiceTable(
        dataList("invoices").filter((i) => outstanding.includes(i.status)),
      ),
    ) +
    (state.data.admin
      ? panel(
          "Drafts",
          invoiceTable(
            dataList("invoices").filter((i) => i.status === "Draft"),
          ),
        )
      : "") +
    panel(
      "Paid and cancelled",
      invoiceTable(
        dataList("invoices").filter((i) =>
          ["Paid", "Cancelled"].includes(i.status),
        ),
      ),
    )
  );
}
function invoiceDetail() {
  const i = get("invoices", state.detail);
  if (!i) return heading("Invoice unavailable");
  let actions = btn("Download PDF", "invoice-pdf", i.id);
  if (state.data.admin) {
    if (i.status === "Draft") {
      if (!i.additionalOnly) actions += btn("Edit draft", "edit-invoice", i.id);
      actions += btn("Send invoice", "issue", i.id, "");
    }
    if (outstanding.includes(i.status) && i.emailStatus !== "Pending")
      actions += btn("Resend invoice", "issue", i.id);
    if (outstanding.includes(i.status) && balance(i) > 0)
      actions += btn("Record payment", "payment", i.id, "");
    if (
      i.status === "Draft" ||
      (outstanding.includes(i.status) && !receipts(i).length)
    )
      actions += btn("Cancel invoice", "cancel-invoice", i.id, "danger");
  } else if (
    outstanding.includes(i.status) &&
    /^https:\/\/[a-zA-Z0-9.-]+(?:[/?#][^\s]*)?$/.test(
      state.data.workflow?.paymentURL || "",
    )
  ) {
    actions +=
      '<a class="btn" href="' +
      e(state.data.workflow.paymentURL) +
      '" target="_blank" rel="noopener noreferrer">Pay online</a>';
  }
  const rows = [
    ["Adjustment", i.adjustment],
    [
      i.specialDiscount?.label?.trim() ||
        i.billingPolicy?.specialDiscount?.label?.trim() ||
        "Discount",
      -(i.discount || 0),
    ],
    ["Tax", i.status === "Draft" ? 0 : i.tax],
    ["Late fee", i.lateFee],
    ["Credit", -(i.credit || 0)],
  ].filter(([, v]) => v);
  return (
    btn("← Invoices", "nav", "invoices", "small secondary") +
    '<div class="section">' +
    heading(i.number, address(get("jobs", i.job)), actions) +
    '</div><div class="split"><section class="panel"><div class="section-head"><h2>Invoice details</h2>' +
    status(invoiceStatus(i)) +
    '</div><div class="facts">' +
    fact("Issued", date(i.date)) +
    fact("Due", date(i.due)) +
    fact("Terms", i.terms) +
    fact("Client", name(i.customer)) +
    "</div>" +
    linesTable(i.lines) +
    rows
      .map(
        ([k, v]) =>
          '<div class="notice"><span>' +
          e(k) +
          "</span><strong>" +
          usd(v) +
          "</strong></div>",
      )
      .join("") +
    '<div class="total"><span>Invoice total</span><span>' +
    usd(invoiceTotal(i)) +
    "</span></div>" +
    (received(i)
      ? '<div class="notice"><span>Payments received</span><strong>' +
        usd(received(i)) +
        "</strong></div>"
      : "") +
    '<div class="total"><span>Balance due</span><span>' +
    usd(balance(i)) +
    "</span></div>" +
    (state.data.admin && i.emailStatus
      ? '<p class="section">Email: ' +
        e(i.emailStatus) +
        (i.emailSentAt ? " · " + timestamp(i.emailSentAt) : "") +
        (i.emailError ? " · " + e(i.emailError) : "") +
        "</p>"
      : "") +
    (receipts(i).length
      ? '<h3 class="section">Payments</h3>' +
        table(
          ["Date", "Method", "Amount"],
          receipts(i).map((p) => [
            date(p.date),
            e(
              (p.method || "Payment") +
                (p.checkNumber ? " · #" + p.checkNumber : ""),
            ),
            usd(p.amount),
          ]),
        )
      : "") +
    '</section><div><section class="panel"><h2>Billing policy</h2><p class="section preline">' +
    e(policyText(i.billingPolicy)) +
    "</p></section>" +
    panel("Activity", historyList(i.history)) +
    "</div></div>"
  );
}
function filteredContacts() {
  const query = state.contactSearch.trim().toLocaleLowerCase();
  return dataList("contacts").filter(
    (c) =>
      Boolean(c.archived) === state.contactArchived &&
      (!query ||
        [c.name, c.company, c.email, c.tags]
          .join(" ")
          .toLocaleLowerCase()
          .includes(query)),
  );
}
function contactsTable() {
  const matches = filteredContacts();
  return matches.length
    ? table(
        ["Name", "Company", "Email", "Account", "Action"],
        matches.map((c) => [
          link(c.name, "contact", c.id),
          e(c.company),
          e(c.email),
          status(
            c.archived
              ? "Archived"
              : c.registered
                ? "Registered"
                : "Not registered",
          ),
          btn("Edit", "edit-contact", c.id, "small secondary"),
        ]),
      )
    : empty(
        state.contactSearch.trim()
          ? "No clients match your search."
          : state.contactArchived
            ? "No archived clients."
            : "No active clients.",
      );
}
function applications() {
  const list = dataList("applications");
  const pending = list.filter(a => a.status === "Pending");
  const rows = items => items.map(a => '<section class="panel stack"><div class="section-head"><h3>'+e(a.name)+'</h3><span class="badge">'+e(a.status)+'</span></div>'+
    '<p>'+e(a.email)+' · '+e(a.phone)+'</p><p>'+e(a.company)+'</p><p><strong>Property:</strong> '+e(a.address)+'</p><p class="muted">'+e(a.notes)+'</p>'+
    (a.status === "Pending" ? '<div class="actions">'+btn("Approve & invite","application-approve",a.id,"")+btn("Reject","application-reject",a.id,"secondary")+'</div>' :
      (a.contactID ? btn("View client","contact",a.contactID,"secondary") : "") + (a.jobID ? btn("View contract","job",a.jobID,"secondary") : ""))+'</section>').join("");
  return heading("Applications","Verified requests to work with Dwellings by Design.") +
    panel("Pending ("+pending.length+")",rows(pending)||empty("No pending applications.")) +
    panel("Reviewed",rows(list.filter(a=>a.status!=="Pending"))||empty("No reviewed applications."));
}
function contacts() {
  return (
    heading(
      "Clients",
      "Manage client accounts and invitations.",
      btn("Add client", "edit-contact", "", ""),
    ) +
    panel(
      "Clients",
      '<div class="contact-filters"><label class="field contact-search">Search clients<input type="search" name="contactSearch" data-contact-filter="search" value="' +
        e(state.contactSearch) +
        '" placeholder="Name, company, email or tags"></label><label class="check contact-archive"><input type="checkbox" data-contact-filter="archive" ' +
        (state.contactArchived ? "checked" : "") +
        '>Archived clients</label></div><p class="muted contact-count" id="contact-count" aria-live="polite">' +
        filteredContacts().length +
        " " +
        (filteredContacts().length === 1 ? "client" : "clients") +
        '</p><div id="contact-results">' +
        contactsTable() +
        "</div>",
    )
  );
}
function contactContracts(id) {
  const contracts = dataList("jobs").filter((j) => j.contacts.includes(id));
  const active = currentContracts(contracts),
    closed = completedContracts(contracts);
  return (
    (active.length ? contractCards(active) : empty("No active contracts.")) +
    completedToggle() +
    (closed.length
      ? '<details class="closed-contracts"><summary>Concluded &amp; cancelled contracts (' +
        closed.length +
        ")</summary>" +
        contractCards(closed) +
        "</details>"
      : "")
  );
}

// Use the same communication shortcuts on contracts and contact profiles.
function contactActionLinks(customer, emailLabel = "Message") {
  const phone = String(customer.phone || "").replace(/[^+0-9]/g, "");
  const email = String(customer.email || "").trim();
  return (phone ? '<a class="btn secondary small" href="tel:' + e(phone) + '">Call</a>' +
    '<a class="btn secondary small" href="sms:' + e(phone) + '">Text</a>' : "") +
    (email ? '<a class="btn secondary small" href="mailto:' + e(encodeURIComponent(email)) + '">' + e(emailLabel) + '</a>' : "");
}

function contactDetail() {
  const c = get("contacts", state.detail);
  if (!c) return heading("Client unavailable");
  const communication = state.data.admin ? contactActionLinks(c, "Email") : "";
  return (
    btn("← Clients", "nav", "contacts", "small secondary") +
    '<div class="section">' +
    heading(
      c.name,
      c.company,
      btn("Edit client", "edit-contact", c.id) +
        (!c.archived && !c.registered ? btn("Invite", "invite", c.id, "") : ""),
    ) +
    '</div><section class="panel">' +
    (communication ? '<div class="actions">' + communication + '</div>' : "") +
    '<div class="facts">' +
    fact("Email", c.email) +
    fact("Phone", c.phone) +
    fact("Address", c.address) +
    fact("Payment terms", "Net " + c.netDays) +
    fact("Account", c.registered ? "Registered" : "Not registered") +
    fact("Credit", usd(c.credit)) +
    "</div>" +
    e(c.notes) +
    "</section>" +
    panel("Contracts", contactContracts(c.id)) +
    panel(
      "Invoices",
      invoiceTable(dataList("invoices").filter((i) => i.customer === c.id)),
    )
  );
}
// Match the native calendar's palette and stable, account-wide order.
// Keep concluded and cancelled contracts in the allocation, even if hidden.
const calendarPalette = [
  "#26619C",
  "#28765C",
  "#A05429",
  "#75539C",
  "#A83757",
  "#0C737A",
  "#88630C",
  "#596678",
  "#906047",
  "#3D56A1",
  "#557126",
  "#8B407D",
];
function calendarContractColor(index) {
  return (
    calendarPalette[index] ||
    "hsl(" +
      (((index - calendarPalette.length) * 137.508 + 19) % 360) +
      " 58% 32%)"
  );
}
function calendarAccountOrder(a, b) {
  const sequence = (j) => {
    const suffix = String(j.number || "")
      .split("-")
      .pop();
    return /^\d+$/.test(suffix) ? Number(suffix) : Number.MAX_SAFE_INTEGER;
  };
  return (
    sequence(a) - sequence(b) ||
    String(a.date || "").localeCompare(String(b.date || "")) ||
    String(a.id).toLowerCase().localeCompare(String(b.id).toLowerCase())
  );
}
function calendarDateKey(d) {
  return d.toISOString().slice(0, 10);
}
function calendarBookingDate(stamp) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: "America/Detroit",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    })
      .formatToParts(new Date(stamp * 1000))
      .map((p) => [p.type, p.value]),
  );
  return parts.year + "-" + parts.month + "-" + parts.day;
}
function calendarAddDays(key, days) {
  const d = new Date(key + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return calendarDateKey(d);
}
function calendarCurrentStage(stage) {
  return [
    "Ready for Staging",
    "Ready to Stage",
    "De-Stage Ready",
    "Ready to De-Stage",
    "DeStage Ready",
    ...live,
  ].includes(stage);
}
function calendarEntryKind(entry, key) {
  const events = entry.events.filter(
    (b) => calendarBookingDate(b.start) === key,
  );
  const staging =
      entry.j.staged === key || events.some((b) => b.kind === "Staging"),
    destaging = events.some((b) => b.kind === "De-Staging");
  if (staging && destaging) return "both";
  if (staging) return "staging";
  if (destaging) return "destaging";
  if (entry.admin && entry.end === key) return "ending";
  if (events.some(b => b.kind === "Other")) return "other";
  if (entry.from && entry.end && entry.from <= key && key <= entry.end)
    return "lease";
  return null;
}
function calendarWeekSegments(entry, days, month) {
  const segments = [];
  days.forEach((key, index) => {
    if (key.slice(0, 7) !== month) return;
    const kind = calendarEntryKind(entry, key);
    if (!kind) return;
    const previous = segments[segments.length - 1];
    if (
      kind === "lease" &&
      previous?.kind === "lease" &&
      previous.start + previous.length === index
    )
      previous.length++;
    else segments.push({ kind, start: index, length: 1 });
  });
  return segments;
}
function calendarCurrentEntries(jobs, bookings, admin = false) {
  return [...jobs]
    .sort(calendarAccountOrder)
    .map((j, index) => {
      const events = bookings
        .filter(
          (b) => b.job === j.id,
        )
        .sort((a, b) => a.start - b.start);
      const staging = events.find((b) => b.kind === "Staging");
      const from = j.staged
        ? j.start
        : staging
          ? calendarAddDays(calendarBookingDate(staging.start), 5)
          : "";
      const end = from ? (j.staged ? j.end : calendarAddDays(from, 45)) : "";
      return {
        j,
        admin,
        events,
        from,
        end,
        projected: !j.staged,
        color: calendarContractColor(index),
        colorClass: "cal-color-" + (index % calendarPalette.length),
      };
    })
    .filter((x) => calendarCurrentStage(x.j.stage) || (admin && x.j.stage === "Approved" && x.events.some(b => b.kind === "Staging" && !b.done)) ||
      (!terminal.includes(x.j.stage) && x.j.stage !== "Awaiting Settlement" && x.events.some(b => b.kind === "Other")));
}
function calendarEntryInMonth(x, month) {
  const first = month + "-01";
  const next = new Date(first + "T12:00:00Z");
  next.setUTCMonth(next.getUTCMonth() + 1);
  const last = calendarDateKey(next);
  return (
    x.j.staged?.slice(0, 7) === month ||
    x.events.some((b) => calendarBookingDate(b.start).slice(0, 7) === month) ||
    Boolean(x.from && x.end && x.from < last && x.end >= first)
  );
}
function calendarMonthEntries(jobs, bookings, month) {
  return calendarCurrentEntries(jobs, bookings).filter((x) =>
    calendarEntryInMonth(x, month),
  );
}
function customerCalendar(admin = false) {
  const current = state.calendarMonth || today().slice(0, 7);
  const selected =
    state.calendarDay?.slice(0, 7) === current
      ? state.calendarDay
      : today().slice(0, 7) === current
        ? today()
        : current + "-01";
  const first = new Date(current + "-01T12:00:00Z");
  const last = new Date(first);
  last.setUTCMonth(last.getUTCMonth() + 1);
  const start = new Date(first);
  start.setUTCDate(start.getUTCDate() - start.getUTCDay());
  const end = new Date(last);
  end.setUTCDate(end.getUTCDate() + ((7 - end.getUTCDay()) % 7));
  const allEntries = calendarCurrentEntries(
    dataList("jobs"),
    dataList("bookings"),
    admin,
  );
  const entries = allEntries.filter((x) => calendarEntryInMonth(x, current));
  const otherEntries = allEntries.filter(
    (x) => !calendarEntryInMonth(x, current),
  );
  const kindTitles = {
    lease: "Contract",
    ending: "Contract end",
    staging: "Staging",
    destaging: "De-staging",
    both: "Staging and de-staging",
    other: "Scheduled activity",
  };
  const icons = { staging: "↓", destaging: "↑", both: "↕", ending: "⚑", other: "•" };
  const cardTitle = (x) => x.j.number + " · " + address(x.j);
  let weeks =
    '<div class="cal-weekdays">' +
    ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]
      .map((d) => '<div class="cal-week">' + d + "</div>")
      .join("") +
    "</div>";
  for (
    let weekStart = new Date(start);
    weekStart < end;
    weekStart.setUTCDate(weekStart.getUTCDate() + 7)
  ) {
    const days = Array.from({ length: 7 }, (_, i) =>
      calendarAddDays(calendarDateKey(weekStart), i),
    );
    const numbers = days
      .map(
        (key) =>
          '<button type="button" class="cal-date ' +
          (key === selected ? "selected " : "") +
          (key.slice(0, 7) !== current ? "outside" : "") +
          '" data-action="calendar-day" data-id="' +
          e(key) +
          '" aria-label="' +
          e(date(key)) +
          '" aria-pressed="' +
          (key === selected) +
          '">' +
          Number(key.slice(-2)) +
          "</button>",
      )
      .join("");
    const lanes = entries
      .map((x) => {
        const segments = calendarWeekSegments(x, days, current);
        if (!segments.length) return "";
        const buttons = segments
          .map((bar) => {
            const text =
              bar.kind === "lease"
                ? bar.length >= 3
                  ? cardTitle(x)
                  : String(x.j.number || "Contract")
                      .split("-")
                      .pop()
                : icons[bar.kind];
            const activityTitle = bar.kind === "other"
              ? x.events.filter(b => b.kind === "Other" && calendarBookingDate(b.start) === days[bar.start]).map(bookingLabel).join(" · ")
              : kindTitles[bar.kind];
            const label =
              cardTitle(x) +
              " · " +
              activityTitle +
              " · " +
              date(days[bar.start]) +
              (bar.length > 1
                ? " – " + date(days[bar.start + bar.length - 1])
                : "");
            return (
              '<button type="button" class="cal-bar ' +
              (bar.kind === "lease" ? "contract" : "activity") +
              " " +
              x.colorClass +
              " cal-col-" +
              (bar.start + 1) +
              " cal-span-" +
              bar.length +
              '" data-cal-color="' +
              e(x.color) +
              '" data-action="job" data-id="' +
              e(x.j.id) +
              '" title="' +
              e(label) +
              '" aria-label="Open ' +
              e(label) +
              '">' +
              e(text) +
              (bar.kind !== "lease"
                ? '<span class="cal-activity-name"> ' +
                  e(activityTitle) +
                  "</span>"
                : "") +
              "</button>"
            );
          })
          .join("");
        return '<div class="cal-lane">' + buttons + "</div>";
      })
      .join("");
    weeks +=
      '<div class="cal-week-row"><div class="cal-dates">' +
      numbers +
      "</div>" +
      lanes +
      "</div>";
  }
  const leaseDetails = (x) =>
    x.from && x.end
      ? (x.projected ? "Projected contract: " : "Contract: ") +
        date(x.from) +
        " – " +
        date(x.end) +
        " (" +
        Math.round((new Date(x.end) - new Date(x.from)) / 86400000) +
        " days)"
      : "Contract not scheduled";
  const entryRow = (x, details) =>
    '<div class="notice cal-contract"><span class="cal-swatch ' +
    x.colorClass +
    '" data-cal-color="' +
    e(x.color) +
    '" aria-hidden="true"></span><div class="cal-contract-info"><strong>' +
    link(address(x.j), "job", x.j.id) +
    '</strong><small class="muted">' +
    e(x.j.number) +
    " · " +
    e(x.j.stage) +
    (admin ? " · " + e((x.j.contacts || []).map(name).join(", ")) : "") +
    "</small>" +
    details +
    "</div>" +
    btn("Open contract", "job", x.j.id, "small secondary cal-open") +
    "</div>";
  const selectedEntries = entries.filter((x) => calendarEntryKind(x, selected));
  const selectedRows = selectedEntries
    .map((x) => {
      const active = x.from && x.end && x.from <= selected && selected <= x.end;
      return entryRow(
        x,
        (x.j.staged === selected &&
        !x.events.some(
          (b) =>
            b.kind === "Staging" && calendarBookingDate(b.start) === selected,
        )
          ? "<div>Staging completed</div>"
          : "") +
          (active
            ? "<p>" +
              e(x.projected ? "Projected Contract" : "Contract in progress") +
              "</p>"
            : "") +
          (admin && x.end === selected ? "<div>"+e(x.projected ? "Projected contract end" : "Contract ends")+"</div>" : "") +
          x.events
            .filter((b) => calendarBookingDate(b.start) === selected)
            .map(
              (b) =>
                "<div>" +
                e(bookingLabel(b)) +
                ": " +
                timestamp(b.start) +
                " – " +
                timestamp(b.end) +
                "</div>",
            )
            .join(""),
      );
    })
    .join("");
  const contractRows = (list) =>
    list
      .map((x) =>
        entryRow(
          x,
          "<p>" +
            e(leaseDetails(x)) +
            "</p>" +
            ["Staging", "De-Staging"]
              .map((kind) => {
                const events = x.events.filter((b) => b.kind === kind);
                return (
                  "<div>" +
                  e(kind) +
                  ": " +
                  (events.length
                    ? events.map((b) => timestamp(b.start)).join(" · ")
                    : kind === "Staging" && x.j.staged
                      ? date(x.j.staged) + " · Completed"
                      : "Not scheduled") +
                  "</div>"
                );
              })
              .join("") + x.events.filter(b => b.kind === "Other").map(b =>
                "<div>" + e(bookingLabel(b)) + ": " + timestamp(b.start) + "</div>").join(""),
        ),
      )
      .join("");
  return (
    (admin ? "" : heading("My calendar", "Contract periods and scheduled staging activities.")) +
    panel(
      first.toLocaleDateString("en-US", {
        month: "long",
        year: "numeric",
        timeZone: "UTC",
      }),
      '<div class="customer-calendar">' +
        weeks +
        '</div><div class="cal-legend"><span>↓ Staging</span><span>↑ De-staging</span><span>• Activity</span>' + (admin ? '<span>⚑ Contract end</span>' : "") + '</div><p class="muted">Each color is a contract. Select a bar to open it, or select a date to see all contracts that day.</p>',
      btn("← Previous", "calendar-shift", "-1", "small secondary") +
        btn("Next →", "calendar-shift", "1", "small secondary"),
    ) +
    panel(
      date(selected),
      selectedRows || empty("No contracts or scheduled activities."),
    ) +
    panel(
      "Contracts this month",
      contractRows(entries) || empty("No contracts scheduled this month."),
    ) +
    (otherEntries.length
      ? panel(
          "Other current contracts",
          '<p class="muted">Ready for staging, active, or ready for de-staging, but with dates outside this month or not yet scheduled.</p>' +
            contractRows(otherEntries),
        )
      : "")
  );
}
function pipelineWeekStart(key) {
  const d = new Date(key + "T12:00:00Z");
  return calendarAddDays(key, -d.getUTCDay());
}
function pipelineWeeks(start) {
  return Array.from({length:8}, (_,i)=>calendarAddDays(start,i*7));
}
function pipelineInWeek(key, week) {
  return !!key && key >= week && key < calendarAddDays(week,7);
}
function pipelineNearby(entry, entries, now) {
  if (entry.projected || !entry.end || entry.end < now) return 0;
  return entries.filter(x=>x.j.id!==entry.j.id && !x.projected && x.end && x.end>=now &&
    Math.abs((Date.parse(x.end)-Date.parse(entry.end))/86400000)<=7).length;
}
function pipelineWeekCell(entry, week) {
  const end=calendarAddDays(week,7);
  return {
    active:!!(entry.from && entry.end && entry.from<end && entry.end>=week),
    staging:pipelineInWeek(entry.j.staged,week) || entry.events.some(b=>b.kind==="Staging" && pipelineInWeek(calendarBookingDate(b.start),week)),
    ending:pipelineInWeek(entry.end,week),
    destaging:entry.events.some(b=>b.kind==="De-Staging" && pipelineInWeek(calendarBookingDate(b.start),week))
  };
}
function pipelineShort(key) {
  return new Date(key+"T12:00:00Z").toLocaleDateString("en-US",{month:"short",day:"numeric",timeZone:"UTC"});
}
function adminPipeline() {
  const now=today();
  const start=state.pipelineStart || pipelineWeekStart(now);
  const weeks=pipelineWeeks(start);
  const all=calendarCurrentEntries(dataList("jobs"),dataList("bookings"),true)
    .filter(x => calendarCurrentStage(x.j.stage) || (x.j.stage === "Approved" && x.events.some(b => b.kind === "Staging" && !b.done)));
  const sorted=[...all].sort((a,b)=>(a.end||"9999-12-31").localeCompare(b.end||"9999-12-31") || calendarAccountOrder(a.j,b.j));
  const overdue=all.filter(x=>!x.projected && x.end && x.end<now).length;
  const counts=weeks.map(week=>all.filter(x=>!x.projected && pipelineInWeek(x.end,week)).length);
  const header='<div class="pipeline-row pipeline-header"><div>Property / contract</div>'+weeks.map((week,i)=>
    '<div><small>'+e(pipelineShort(week))+'</small><strong class="'+(counts[i]>1?"pipeline-warning":"")+'">'+counts[i]+'</strong><small>ending</small></div>').join("")+'</div>';
  const days=sorted.map(x=>{
    const nearby=pipelineNearby(x,all,now);
    const staging=x.events.find(b=>b.kind==="Staging"&&!b.done);
    const destaging=x.events.find(b=>b.kind==="De-Staging"&&!b.done);
    const dates=x.end?(x.projected?"Projected: ":"Contract: ")+date(x.from)+" – "+date(x.end):"Contract dates not set";
    const title=address(x.j);
    const label='<button type="button" class="pipeline-name" data-action="job" data-id="'+e(x.j.id)+'">'+
      '<span class="pipeline-dot '+x.colorClass+'" data-cal-color="'+e(x.color)+'"></span><span><strong>'+e(title)+'</strong><small>'+e((x.j.contacts||[]).map(name).join(", ") || x.j.number)+' · '+e(x.j.stage)+'</small>'+
      '<small>'+e(dates)+'</small><small>Staging: '+e(x.j.staged?date(x.j.staged):staging?timestamp(staging.start):"Not scheduled")+'</small>'+
      '<small>De-staging: '+e(destaging?timestamp(destaging.start):"Not scheduled")+'</small>'+
      (nearby?'<small class="pipeline-warning">'+nearby+' other contract'+(nearby===1?" ends":"s end")+' within 7 days</small>':"")+'</span></button>';
    const cells=weeks.map(week=>{
      const c=pipelineWeekCell(x,week);
      const marks=(c.staging?"↓":"")+(c.ending?"⚑":"")+(c.destaging?"↑":"");
      const active=c.active||!!marks;
      const label=title+" · Week of "+pipelineShort(week)+(c.staging?" · Staging":"")+(c.ending?" · Contract end":"")+(c.destaging?" · De-staging":"")+(c.active?" · Contract in progress":"");
      if(!active) return '<div class="pipeline-cell" aria-hidden="true"></div>';
      return '<button type="button" class="pipeline-cell pipeline-active '+x.colorClass+(x.projected&&c.active?" pipeline-projected":"")+'" data-cal-color="'+e(x.color)+'" data-action="job" data-id="'+e(x.j.id)+'" aria-label="'+e(label)+'" title="'+e(label)+'">'+e(marks)+'</button>';
    }).join("");
    return '<div class="pipeline-row">'+label+cells+'</div>';
  }).join("");
  return panel("Contract pipeline · "+date(start)+" – "+date(calendarAddDays(start,55)),
    '<div class="cal-legend"><span>'+all.length+' current contracts</span>'+(overdue?'<span class="pipeline-warning">'+overdue+' contract term(s) already ended</span>':"")+
    '<span>↓ Staging</span><span>⚑ Contract end</span><span>↑ De-staging</span><span>Faded = projected</span></div>'+
    '<p class="muted">Confirmed endings are counted by week. Contracts ending within seven days of one another are flagged; projected dates do not count as confirmed.</p>'+
    (days?'<div class="pipeline-scroll"><div class="pipeline-grid">'+header+days+'</div></div>':empty("No current contracts.")),
    btn("← Previous 8 weeks","pipeline-shift","-1","small secondary")+
    btn("This week","pipeline-shift","0","small secondary")+
    btn("Next 8 weeks →","pipeline-shift","1","small secondary"));
}
function calendar() {
  if (!state.data.admin) return customerCalendar();
  const view=state.adminCalendarView || "pipeline";
  const tabs='<div class="actions section" role="group" aria-label="Calendar view">'+
    [["pipeline","Pipeline"],["contracts","Contract calendar"],["appointments","Appointments"]].map(([key,label])=>
      btn(label,"admin-calendar-view",key,view===key?"":"secondary")).join("")+'</div>';
  const title=heading("Calendar", "Staging, de-staging and contract planning.", btn("Schedule activity","edit-booking","",""));
  if (view==="pipeline") return title+tabs+adminPipeline();
  if (view==="contracts") return title+tabs+customerCalendar(true);
  const list = [...dataList("bookings")].sort((a,b)=>a.start-b.start);
  return title+tabs+panel("Scheduled activities", table(
    ["Activity","Property","Start","End","Team","Status"],
    list.map(b=>[e(bookingLabel(b)),link(address(get("jobs",b.job)),"job",b.job),timestamp(b.start),timestamp(b.end),e(b.team || "—"),
      status(b.done?"Completed":"Scheduled")+(b.done?"":btn("Edit","edit-booking",b.id,"small secondary"))])
  ));
}
function services() {
  return (
    heading(
      "Services",
      "Shared staging service catalog.",
      btn("Add service", "edit-service", "", ""),
    ) +
    panel(
      "Catalog",
      table(
        ["Service", "Type", "Price", "Action"],
        dataList("services").map((s) => [
          e(s.name),
          s.bundle ? "Bundle" : "Service",
          usd(s.price),
          btn("Edit", "edit-service", s.id, "small secondary"),
        ]),
      ),
    )
  );
}
function items() {
  return (
    heading(
      "Inventory",
      "Track furnishings and availability.",
      btn("Add item", "edit-item", "", ""),
    ) +
    panel(
      "Inventory",
      table(
        ["Item", "Category", "Quantity", "Status", "Cost", "Action"],
        dataList("items").map((i) => [
          e(i.name),
          e(i.category),
          e(i.quantity),
          status(i.status),
          usd(i.cost),
          btn("Edit", "edit-item", i.id, "small secondary"),
        ]),
      ),
    )
  );
}
function expenses() {
  return (
    heading(
      "Expenses",
      "Track business expenses.",
      btn("Add expense", "edit-expense", "", ""),
    ) +
    panel(
      "Expenses",
      table(
        ["Vendor", "Category", "Date", "Amount", "Action"],
        dataList("expenses").map((i) => [
          e(i.vendor),
          e(i.category),
          date(i.date),
          usd(i.amount),
          btn("Edit", "edit-expense", i.id, "small secondary"),
        ]),
      ),
    )
  );
}

// --- Reports page -----------------------------------------------------------
// Period controls, prior-period comparison, revenue/expense/jobs metrics,
// monthly bar charts (CSP-safe width classes), pipeline, completed jobs,
// expenses list, and receivables.
// ---------------------------------------------------------------------------
function reportDrill(kind) {
  const within = (value) =>
    value && value >= state.reportStart && value <= state.reportEnd;
  const paid = dataList("invoices").filter((i) =>
    receipts(i).some((p) => within(p.date)),
  );
  const expenses = dataList("expenses").filter(
    (x) =>
      within(x.date) &&
      (!kind.startsWith("expense:") || x.category === kind.slice(8)),
  );
  const expenseRows = () =>
    table(
      ["Date", "Vendor", "Category", "Amount"],
      expenses.map((x) => [
        date(x.date),
        link(x.vendor, "edit-expense", x.id),
        e(x.category),
        usd(x.amount),
      ]),
    );
  const payments = () =>
    table(
      ["Invoice", "Date", "Amount received"],
      paid.flatMap((i) =>
        receipts(i)
          .filter((p) => within(p.date))
          .map((p) => [
            link(i.number, "invoice", i.id),
            date(p.date),
            usd(p.amount),
          ]),
      ),
    );
  if (kind === "paid" || kind === "open" || kind.startsWith("open:")) {
    const customer = kind.startsWith("open:") ? kind.slice(5) : null;
    openDialog(
      kind === "paid"
        ? "Payments in period"
        : customer
          ? name(customer)
          : "Open invoices",
      kind === "paid"
        ? payments()
        : invoiceTable(
            dataList("invoices").filter(
              (i) =>
                outstanding.includes(i.status) &&
                (!customer || i.customer === customer),
            ),
          ),
    );
  } else if (kind === "expenses" || kind.startsWith("expense:")) {
    openDialog(
      kind.startsWith("expense:") ? kind.slice(8) : "Expenses in period",
      expenseRows() + btn("New expense", "edit-expense"),
    );
  } else if (kind === "inventory") {
    openDialog(
      "Active inventory",
      table(
        ["Item", "Category", "Quantity", "Cost"],
        dataList("items")
          .filter((i) => i.status !== "Retired")
          .map((i) => [
            link(i.name, "edit-item", i.id),
            e(i.category),
            e(i.quantity),
            usd(i.cost * i.quantity),
          ]),
      ),
    );
  } else if (kind === "net") {
    openDialog(
      "Net business activity",
      "<h3>Payments received</h3>" +
        payments() +
        "<h3>Expenses</h3>" +
        expenseRows(),
    );
  } else {
    const jobs = dataList("jobs").filter((j) =>
      kind === "staged"
        ? within(j.staged)
        : kind === "new"
          ? within(j.date)
          : kind.startsWith("stage:")
            ? j.stage === kind.slice(6)
            : kind.startsWith("customer:") &&
              within(j.date) &&
              j.contacts.includes(kind.slice(9)),
    );
    const title =
      kind === "staged"
        ? "Jobs staged"
        : kind === "new"
          ? "New contracts"
          : kind.startsWith("stage:")
            ? kind.slice(6)
            : "Contracts by client";
    openDialog(
      title,
      table(
        ["Contract", "Property", "Status"],
        jobs.map((j) => [
          e(j.number),
          link(address(j), "job", j.id),
          status(j.stage),
        ]),
      ),
    );
  }
}
function reports() {
  // Defaults
  if (!state.reportStart) state.reportStart = today().slice(0, 4) + "-01-01";
  if (!state.reportEnd) state.reportEnd = today();

  const start = state.reportStart;
  const end = state.reportEnd;

  // ---- helpers ----
  const sum = (arr, f) => arr.reduce((n, x) => n + f(x), 0);
  const inRange = (d, a, b) => d && d >= a && d <= b;

  // Prior period of equal length ending the day before start
  function priorRange(s, e) {
    const sDate = new Date(s + "T12:00:00");
    const eDate = new Date(e + "T12:00:00");
    const days = Math.round((eDate - sDate) / 86400000);
    const priorEnd = new Date(sDate);
    priorEnd.setDate(priorEnd.getDate() - 1);
    const priorStart = new Date(priorEnd);
    priorStart.setDate(priorStart.getDate() - days);
    const fmt = (d) => d.toISOString().slice(0, 10);
    return { start: fmt(priorStart), end: fmt(priorEnd) };
  }
  const prior = priorRange(start, end);

  // ---- filtered data ----
  const payments = dataList("invoices").flatMap(receipts);
  const paid = payments.filter((p) => inRange(p.date, start, end));
  const priorPaid = payments.filter((p) =>
    inRange(p.date, prior.start, prior.end),
  );
  const expenses = dataList("expenses").filter((x) =>
    inRange(x.date, start, end),
  );
  const priorExpenses = dataList("expenses").filter((x) =>
    inRange(x.date, prior.start, prior.end),
  );
  const completed = dataList("jobs")
    .filter((j) => j.staged && inRange(j.staged, start, end))
    .sort((a, b) => b.staged.localeCompare(a.staged));
  const priorCompleted = dataList("jobs").filter(
    (j) => j.staged && inRange(j.staged, prior.start, prior.end),
  );
  const periodJobs = dataList("jobs").filter((j) =>
    inRange(j.date, start, end),
  );
  const outstandingInvoices = dataList("invoices").filter((i) =>
    outstanding.includes(i.status),
  );

  const revenue = sum(paid, (p) => p.amount);
  const expenseTotal = sum(expenses, (x) => x.amount);
  const net = revenue - expenseTotal;
  const priorRevenue = sum(priorPaid, (p) => p.amount);
  const priorExpenseTotal = sum(priorExpenses, (x) => x.amount);
  const priorNet = priorRevenue - priorExpenseTotal;

  const inventoryCost = sum(
    dataList("items").filter((i) => i.status !== "Retired"),
    (i) => (i.cost || 0) * (i.quantity || 0),
  );

  // Pipeline counts (current snapshot, not date-filtered)
  const stages = [
    "Created",
    "Ready for Approval",
    "Approved",
    "Ready for Staging",
    "Active",
    "Renewal Active",
    "Contract Expiring",
    "Grace Period",
    "De-Stage Ready",
    "Awaiting Settlement",
    "Concluded",
    "Cancelled",
  ];
  const pipeline = stages
    .map((s) => ({
      stage: s,
      count: dataList("jobs").filter((j) => j.stage === s).length,
    }))
    .filter((x) => x.count > 0);

  // Expense categories
  const categories = [
    ...new Set([
      ...(state.data.categories || []),
      ...expenses.map((x) => x.category),
    ]),
  ]
    .filter(Boolean)
    .sort((a, b) => a.localeCompare(b));
  const expenseByCat = categories
    .map((cat) => ({
      category: cat,
      amount: sum(
        expenses.filter((x) => x.category === cat),
        (x) => x.amount,
      ),
    }))
    .filter((x) => x.amount > 0)
    .sort((a, b) => b.amount - a.amount);

  // Customers with activity in period
  const customerRows = dataList("contacts")
    .map((c) => ({
      contact: c,
      count: periodJobs.filter((j) => (j.contacts || []).includes(c.id)).length,
    }))
    .filter((x) => x.count > 0)
    .sort((a, b) => b.count - a.count);

  // Monthly buckets for simple charts
  function monthKey(d) {
    return d ? d.slice(0, 7) : "";
  }
  const months = {};
  paid.forEach((i) => {
    const k = monthKey(i.date);
    if (!k) return;
    months[k] = months[k] || { rev: 0, exp: 0, staged: 0 };
    months[k].rev += i.amount;
  });
  expenses.forEach((x) => {
    const k = monthKey(x.date);
    if (!k) return;
    months[k] = months[k] || { rev: 0, exp: 0, staged: 0 };
    months[k].exp += x.amount;
  });
  completed.forEach((j) => {
    const k = monthKey(j.staged);
    if (!k) return;
    months[k] = months[k] || { rev: 0, exp: 0, staged: 0 };
    months[k].staged += 1;
  });
  const monthKeys = Object.keys(months).sort();
  const maxRevExp = Math.max(
    1,
    ...monthKeys.map((k) => Math.max(months[k].rev, months[k].exp)),
  );
  const maxStaged = Math.max(1, ...monthKeys.map((k) => months[k].staged));

  // Comparison helper
  function deltaHtml(current, prior, invert = false) {
    const d = current - prior;
    if (prior === 0 && current > 0) return '<span class="delta up">New</span>';
    if (prior === 0) return '<span class="muted">—</span>';
    const pct = Math.round((d / prior) * 100);
    const positive = invert ? d < 0 : d > 0;
    const cls = d === 0 ? "muted" : positive ? "up" : "down";
    return (
      '<span class="delta ' + cls + '">' + (d > 0 ? "+" : "") + pct + "%</span>"
    );
  }

  // Simple CSS bar
  function bar(value, max, color) {
    if (!max || value <= 0) return "";
    const pct = Math.min(100, Math.round((value / max) * 100));
    const stepped = Math.max(5, Math.round(pct / 5) * 5);
    return (
      '<div class="report-bar"><div class="report-bar-fill ' +
      color +
      " w-" +
      stepped +
      '"></div></div>'
    );
  }

  // ---- UI ----
  const periodControls =
    '<form class="report-period" data-form="report-period">' +
    '<div class="formgrid">' +
    field("From", "reportStart", start, "date", "required") +
    field("Through", "reportEnd", end, "date", "required") +
    "</div>" +
    '<div class="actions">' +
    '<button type="button" class="btn small secondary" data-action="report-preset" data-id="ytd">YTD</button>' +
    '<button type="button" class="btn small secondary" data-action="report-preset" data-id="90">Last 90</button>' +
    '<button type="button" class="btn small secondary" data-action="report-preset" data-id="month">This month</button>' +
    '<button type="submit" class="btn small">Apply</button>' +
    "</div>" +
    "</form>";

  const metricsHtml =
    '<div class="metrics section">' +
    metric(
      "Payments received",
      usd(revenue),
      "Prior " + usd(priorRevenue),
      "paid",
    ) +
    metric(
      "Expenses",
      usd(expenseTotal),
      "Prior " + usd(priorExpenseTotal),
      "expenses",
    ) +
    metric("Net", usd(net), "Prior " + usd(priorNet), "net") +
    metric(
      "Jobs staged",
      completed.length,
      "Prior " + priorCompleted.length,
      "staged",
    ) +
    metric("New contracts", periodJobs.length, start + " – " + end, "new") +
    metric(
      "Open",
      usd(sum(outstandingInvoices, balance)),
      outstandingInvoices.length + " invoices",
      "open",
    ) +
    "</div>";

  const comparisonHtml = panel(
    "vs prior period (" + date(prior.start) + " – " + date(prior.end) + ")",
    '<div class="facts">' +
      "<div><span>Revenue</span><strong>" +
      e(usd(revenue)) +
      " " +
      deltaHtml(revenue, priorRevenue) +
      "</strong></div>" +
      "<div><span>Expenses</span><strong>" +
      e(usd(expenseTotal)) +
      " " +
      deltaHtml(expenseTotal, priorExpenseTotal, true) +
      "</strong></div>" +
      "<div><span>Net</span><strong>" +
      e(usd(net)) +
      " " +
      deltaHtml(net, priorNet) +
      "</strong></div>" +
      "<div><span>Jobs staged</span><strong>" +
      e(String(completed.length)) +
      " " +
      deltaHtml(completed.length, priorCompleted.length) +
      "</strong></div>" +
      "</div>",
  );

  // Charts
  const monthRows = monthKeys.map((k) => {
    const m = months[k];
    const monthLabel = new Date(k + "-01T12:00:00").toLocaleDateString(
      "en-US",
      {
        month: "short",
        year: "2-digit",
      },
    );
    return [
      e(monthLabel),
      '<div class="report-cell">' +
        e(usd(m.rev)) +
        bar(m.rev, maxRevExp, "green") +
        "</div>",
      '<div class="report-cell">' +
        e(usd(m.exp)) +
        bar(m.exp, maxRevExp, "warn") +
        "</div>",
    ];
  });

  const stagedRows = monthKeys.map((k) => {
    const m = months[k];
    const monthLabel = new Date(k + "-01T12:00:00").toLocaleDateString(
      "en-US",
      {
        month: "short",
        year: "2-digit",
      },
    );
    return [
      e(monthLabel),
      '<div class="report-cell">' +
        e(String(m.staged)) +
        bar(m.staged, maxStaged, "accent") +
        "</div>",
    ];
  });

  const chartsHtml =
    panel(
      "Revenue & expenses by month",
      table(["Month", "Revenue", "Expenses"], monthRows),
    ) +
    panel("Jobs staged by month", table(["Month", "Jobs staged"], stagedRows));

  const pipelineHtml = panel(
    "Contract pipeline (current)",
    pipeline.length
      ? table(
          ["Stage", "Count"],
          pipeline.map((p) => [
            e(p.stage),
            link(p.count, "report-drill", "stage:" + p.stage),
          ]),
        )
      : empty("No contracts."),
  );

  // const inventoryHtml = panel(
  //   "Inventory",
  //   '<div class="facts">' +
  //     "<div><span>Active inventory cost</span><strong>" +
  //     link(usd(inventoryCost), "report-drill", "inventory") +
  //     "</strong></div>" +
  //     "<div><span>Active items</span><strong>" +
  //     link(
  //       dataList("items").filter((i) => i.status !== "Retired").length,
  //       "report-drill",
  //       "inventory",
  //     ) +
  //     "</strong></div>" +
  //     "</div>",
  // );

  const expensesHtml = panel(
    "Expenses by category",
    expenseByCat.length
      ? table(
          ["Category", "Amount"],
          expenseByCat
            .map((c) => [
              e(c.category),
              link(usd(c.amount), "report-drill", "expense:" + c.category),
            ])
            .concat([
              [
                "<strong>Total</strong>",
                "<strong>" +
                  link(usd(expenseTotal), "report-drill", "expenses") +
                  "</strong>",
              ],
            ]),
        )
      : empty("No expenses in this period."),
    btn("New expense", "edit-expense"),
  );

  const customersHtml = panel(
    "Contracts by client",
    customerRows.length
      ? table(
          ["Client", "Contracts"],
          customerRows.map((r) => [
            link(r.contact.name, "contact", r.contact.id),
            link(r.count, "report-drill", "customer:" + r.contact.id),
          ]),
        )
      : empty("No contracts in this period."),
  );

  const receivables = new Map();
  for (const invoice of outstandingInvoices) {
    const row = receivables.get(invoice.customer) || { count: 0, amount: 0 };
    row.count += 1;
    row.amount += balance(invoice);
    receivables.set(invoice.customer, row);
  }
  const receivableRows = [...receivables]
    .sort((a, b) => b[1].amount - a[1].amount)
    .map(([id, row]) => [
      link(name(id), "contact", id),
      link(row.count, "report-drill", "open:" + id),
      link(usd(row.amount), "report-drill", "open:" + id),
    ]);
  const receivablesHtml = panel(
    "Receivables",
    receivableRows.length
      ? table(
          ["Client", "Open invoices", "Open balance"],
          [
            ...receivableRows,
            [
              "<strong>Total</strong>",
              link(outstandingInvoices.length, "report-drill", "open"),
              link(
                usd(sum(outstandingInvoices, balance)),
                "report-drill",
                "open",
              ),
            ],
          ],
        )
      : empty("No open invoices."),
  );

  return (
    heading(
      "Reports",
      "Period-filtered business metrics and trends.",
      btn("Download PDF", "report-pdf"),
    ) +
    panel("Period", periodControls) +
    metricsHtml +
    comparisonHtml +
    chartsHtml +
    pipelineHtml +
    // inventoryHtml +
    expensesHtml +
    customersHtml +
    receivablesHtml +
    '<p class="muted section">Figures use payment dates and expense dates within the selected range. Pipeline is a current snapshot. This is an operational view, not a formal accounting report.</p>'
  );
}
const workflowDefaults = {
  autoClose: true,
  requireApproval: true,
  reminders: false,
  reminderBefore: 3,
  reminderAfter: 1,
  repeatDays: 7,
  lateFeeEnabled: false,
  graceDays: 5,
  feePercent: false,
  feeValue: 0,
  paymentURL: "",
  defaultNetDays: 45,
  defaultInvoiceTrigger: "Active",
};
function mySettings() {
  const c = state.data.contacts?.[0], n = state.data.customerSettings;
  if (!c || !n) return heading("My Settings") + '<p class="muted">Profile settings are unavailable. Refresh or sign in again.</p>';
  const appRegistered = n.appRegistered || n.invoiceAppAvailable === true;
  const checkbox = (key, label, channel) => {
    const {email, push} = customerNotificationChannels(n, key);
    const checked = channel === "customerEmail" ? email : push;
    const disabled = channel === "customerPush" ? !appRegistered : key === "invoice" && !n.invoiceAppAvailable;
    return '<input type="checkbox" name="'+e(key+"_"+channel)+'" aria-label="'+e(label+" "+(channel === "customerEmail" ? "Email" : "App"))+'" data-initial="'+checked+'"'+(checked ? ' checked' : '')+(disabled ? ' disabled' : '')+'>';
  };
  return heading("My Settings", "Manage your profile and how you receive updates.") +
    panel("Profile", form("customer-profile", '<div class="formgrid">'+
      field("Full name","name",c.name,"text",'required maxlength="200"')+
      field("Company","company",c.company,"text",'maxlength="200"')+
      field("Phone number","phone",c.phone,"tel",'maxlength="200"')+
      '<div class="full">'+area("Mailing address","address",c.address,'maxlength="1000"')+'</div></div>', "Save profile")) +
    panel("Email address", '<p>Current email: <strong>'+e(state.data.email)+'</strong></p>'+
      (n.pendingEmail ? '<p class="info">Awaiting confirmation from '+e(n.pendingEmail)+'.</p>' : '')+
      form("customer-email", '<p class="muted">We will send a confirmation link to your new address. Your current address remains active until you confirm. Then sign in again using the new address.</p>'+
        field("New email address","email",n.pendingEmail || "","email",'required maxlength="254" autocomplete="email"')+
        field("Current password","password","","password",'required maxlength="256" autocomplete="current-password"'),"Send confirmation link"))+
    panel("Notifications", form("customer-preferences",
      '<p class="muted">Choose how you receive each alert. Reminder timing is set by Dwellings by Design.</p>'+
      '<p class="info" data-app-notice'+(appRegistered ? ' hidden' : '')+'>Sign in to the iPhone or iPad app to enable App preferences.</p>'+
      '<div class="customer-notification-list"><div class="customer-notification-row customer-notification-header"><strong>Alert</strong><strong>Email</strong><strong>App</strong></div>'+
      notificationEvents.map(([key,label]) => '<div class="customer-notification-row"><span>'+e(label)+'</span>'+
        checkbox(key,label,"customerEmail")+checkbox(key,label,"customerPush")+'</div>').join("")+'</div>'+
      '<p class="muted" data-invoice-notice>'+invoiceNotificationNotice(n)+'</p>', "Save notification preferences"));
}
function customerNotificationChannels(n, key) {
  const rule = n.rules?.[key] || {}, defaults = n.defaults.rules[key] || {};
  let email = rule.customerEmail ?? defaults.customerEmail ?? false;
  const push = rule.customerPush ?? defaults.customerPush ?? false;
  if (key === "invoice" && (!n.invoiceAppAvailable || !push)) email = true;
  return {email, push};
}
function invoiceNotificationNotice(n) {
  return n.invoiceAppAvailable ? "Invoice issued: at least one delivery method is required." :
    "Invoice issued: email is required until an active app notification device is available.";
}
async function refreshCustomerNotificationAvailability() {
  if (state.page !== "my-settings" || !state.data?.customerSettings) return;
  const email = state.data.email;
  const current = await api("customer-settings");
  if (state.page !== "my-settings" || state.data?.email !== email) return;
  const n = state.data.customerSettings;
  n.appRegistered = current.appRegistered;
  n.invoiceAppAvailable = current.invoiceAppAvailable;
  const formEl = document.querySelector('[data-form="customer-preferences"]');
  if (!formEl) return;
  for (const [key] of notificationEvents) {
    formEl.elements.namedItem(key+"_customerPush").disabled = !(n.appRegistered || n.invoiceAppAvailable);
  }
  const invoiceEmail = formEl.elements.namedItem("invoice_customerEmail");
  invoiceEmail.disabled = !n.invoiceAppAvailable;
  if (invoiceEmail.disabled) invoiceEmail.checked = true;
  formEl.querySelector("[data-app-notice]").hidden = !!(n.appRegistered || n.invoiceAppAvailable);
  formEl.querySelector("[data-invoice-notice]").textContent = invoiceNotificationNotice(n);
}

function settingsPanel(title, content, action = "") {
  return '<details class="panel settings-section" data-settings-section="'+e(title)+'"'+(state.expandedSettings.has(title) ? ' open' : '')+'><summary><span>'+e(title)+'</span></summary><div class="settings-body">'+(action ? '<div class="actions section">'+action+'</div>' : '')+content+'</div></details>';
}
function categorySettings(kind, title, key) {
  return settingsPanel(
    title,
    table(
      ["Category", "Action"],
      dataList(key).map((name) => [
        e(name),
        btn("Rename", "category-rename", kind + ":" + name, "small secondary") +
          " " +
          btn("Remove", "category-remove", kind + ":" + name, "small danger"),
      ]),
    ),
    btn("Add category", "category-add", kind),
  );
}
function documentTemplateSettings(kind, title) {
  const t = {
    accentColor: "351D14",
    textColor: "351D14",
    headingFont: "Spectral",
    bodyFont: "Spectral",
    footer: "",
    ...state.data[kind],
  };
  const faces = [
    "Spectral",
    "Georgia",
    "Helvetica",
    "Avenir",
    "Times",
    "System",
  ];
  return settingsPanel(
    title,
    form(
      "document-template",
      '<input type="hidden" name="kind" value="' +
        e(kind) +
        '"><div class="formgrid">' +
        field("Accent color", "accentColor", "#" + t.accentColor, "color") +
        field("Text color", "textColor", "#" + t.textColor, "color") +
        select("Heading font", "headingFont", faces, t.headingFont) +
        select("Body font", "bodyFont", faces, t.bodyFont) +
        '<div class="full">' +
        area("Footer text", "footer", t.footer, 'maxlength="180"') +
        "</div></div>",
      "Save template",
    ),
  );
}
function pricingSettings() {
  const rates = state.data.pricingRates || [-25, -15, 0, 10, 15, 25];
  const bands = [
    "0–999",
    "1,000–1,199",
    "1,200–1,500",
    "1,501–2,000",
    "2,001–3,000",
    "3,001+",
  ];
  return settingsPanel(
    "Competitive pricing",
    form(
      "pricing",
      '<div class="formgrid">' +
        bands
          .map((band, i) =>
            field(
              band + " sq ft (%)",
              "rate" + i,
              rates[i],
              "number",
              i === 2 ? "readonly" : 'required min="-100" max="100"',
            ),
          )
          .join("") +
        "</div>",
      "Save pricing",
    ),
  );
}
const resetScopes = {
  contracts: [
    "Delete all Contracts",
    "DELETE CONTRACTS",
    "Deletes contracts, schedules, photos and documents. Existing invoices are retained without a linked contract. Expenses are retained.",
  ],
  invoices: [
    "Delete all Invoices",
    "DELETE INVOICES",
    "Deletes all invoices and payment history. Contracts remain.",
  ],
  inventory: [
    "Delete all Inventory",
    "DELETE INVENTORY",
    "Deletes inventory, photos and assignments. Services and contracts remain.",
  ],
  contacts: [
    "Delete all Clients",
    "DELETE CLIENTS",
    "Deletes clients and their login access. Delete contracts and invoices first.",
  ],
  all: [
    "Master Reset (DELETE ALL)",
    "DELETE ALL",
    "Deletes all business records, settings and files. Administrator accounts remain.",
  ],
  numbers: [
    "Reset invoice and contract numbers",
    "RESET NUMBERS",
    "Restarts numbering at DD-0001 and INV-0001. Delete contracts and invoices first.",
  ],
};
function systemResetSettings() {
  return settingsPanel(
    "System Reset",
    '<p class="muted">Permanent changes to both the app and portal. Administrator password and typed confirmation required.</p><div class="actions">' +
      Object.entries(resetScopes)
        .map(([key, entry]) => btn(entry[0], "system-reset", key, "danger"))
        .join("") +
      "</div>",
  );
}
const notificationEvents = [
  ["request", "New contract request"],
  ["approvalRequest", "Ready for approval"],
  ["approval", "Contract approved"],
  ["readiness", "Client confirms readiness"],
  ["schedule", "Staging / de-staging scheduled"],
  ["staging", "Staging complete"],
  ["expiry", "Contract expiration"],
  ["renewal", "Contract renewed"],
  ["destaging", "De-staging complete"],
  ["cancellation", "Contract cancelled"],
  ["invoice", "Invoice issued"],
  ["reminder", "Payment reminder"],
  ["payment", "Payment recorded"],
];
const notificationChannels = [
  ["adminEmail", "Admin email"],
  ["adminPush", "Admin app"],
  ["customerEmail", "Client email"],
  ["customerPush", "Client app"],
];
function notificationMessagePreview(preview) {
  if (!preview) return "";
  const line = (label, message) =>
    "<div><strong>" +
    e(label) +
    '</strong><div class="muted preline">' +
    e(message) +
    "</div></div>";
  return (
    '<div class="stack section">' +
    (preview.admin ? line("Admin app & email", preview.admin) : "") +
    line(
      preview.customerEmail ? "Client app" : "Client app & email",
      preview.customer,
    ) +
    (preview.customerEmail
      ? "<details><summary>Client email template</summary>" +
        line("Subject", preview.customerEmail.subject) +
        '<p class="muted preline">' +
        e(preview.customerEmail.body) +
        "</p></details>"
      : "") +
    "</div>"
  );
}
function notificationPanel() {
  const n = state.data.notificationSettings;
  if (!n) return "";
  return settingsPanel(
    "Notification settings",
    form(
      "notification-settings",
      '<div class="formgrid">' +
        field(
          "Contract expiration lead (days)",
          "expiryDays",
          n.expiryDays,
          "number",
          'required min="0" max="45"',
        ) +
        check("Enable payment reminders", "reminders", n.reminders) +
        field(
          "Before due (days)",
          "reminderBefore",
          n.reminderBefore,
          "number",
          'required min="0" max="365"',
        ) +
        field(
          "After due (days)",
          "reminderAfter",
          n.reminderAfter,
          "number",
          'required min="0" max="365"',
        ) +
        field(
          "Repeat (days; 0 disables)",
          "repeatDays",
          n.repeatDays,
          "number",
          'required min="0" max="365"',
        ) +
        '</div><p class="muted">Other alerts are queued when the event occurs. General emails use these messages in the editable notification email template; invoice messages include a property only when linked. Manual payments never alert administrators.</p>' +
        notificationEvents
          .map(
            ([key, label]) =>
              '<details class="notification-rule" data-settings-section="notification-' + e(key) + '"' + (state.expandedSettings.has('notification-'+key) ? ' open' : '') + '><summary>' +
              e(label) +
              '</summary><div class="formgrid">' +
              notificationChannels
                .filter(
                  ([channel]) =>
                    key !== "payment" || !channel.startsWith("admin"),
                )
                .map(([channel, title]) =>
                  check(title, key + "_" + channel, n.rules?.[key]?.[channel]),
                )
                .join("") +
              "</div>" +
              (key === "invoice" ? '<p class="muted">Invoice notices require at least one delivery channel. Email is used when app-only delivery is unavailable.</p>' : "") +
              notificationMessagePreview(n.messageTemplates?.[key]) +
              "</details>",
          )
          .join(""),
      "Save notification settings",
    ),
  );
}
function settings() {
  const w = { ...workflowDefaults, ...state.data.workflow };
  return (
    heading("Manage", "Shared business settings and account access.") +
    notificationPanel() +
    settingsPanel(
      "Contract onboarding",
      form(
        "contract-import-settings",
        check(
          "Enable existing contract imports",
          "enabled",
          state.data.contractImportEnabled === true,
        ) +
          '<p class="muted">Turn on temporarily to enter historical contracts. Turning it off hides imports without affecting existing contracts or date corrections.</p>',
        "Save import settings",
      ),
    ) +
    '<h2 class="section">Business</h2>' +
    settingsPanel(
      "Business information",
      form(
        "business",
        field(
          "Business name",
          "name",
          state.data.business?.name || "Dwellings by Design",
          "text",
          "required maxlength=100",
        ) +
          area("Address", "address", state.data.business?.address || "") +
          field("Phone", "phone", state.data.business?.phone || "", "tel") +
          field(
            "Billing email",
            "email",
            state.data.business?.email || "",
            "email",
          ) +
          field("Website", "website", state.data.business?.website || "") +
          '<img class="settings-logo" src="' +
          e(state.logo) +
          '" alt="Business logo">' +
          '<label class="field">Replace business logo<input name="logoFile" type="file" accept="image/*"></label>' +
          check("Restore default logo", "resetLogo", false),
        "Save business information",
      ),
    ) +
    settingsPanel(
      "Payment terms & late fee policy",
      form(
        "workflow",
        '<div class="formgrid">' +
          field(
            "Default net days",
            "defaultNetDays",
            w.defaultNetDays,
            "number",
            'required min="0" max="3650"',
          ) +
          select(
            "Create invoice",
            "defaultInvoiceTrigger",
            [
              ["Active", "Staging completion"],
              ["Contract Complete", "De-staging completion"],
            ],
            w.defaultInvoiceTrigger,
          ) +
          '<div class="full"><h3>Open invoice reminders</h3></div>' +
          check("Payment reminders", "reminders", w.reminders) +
          field(
            "Before due date (days)",
            "reminderBefore",
            w.reminderBefore,
            "number",
            'required min="0" max="365"',
          ) +
          field(
            "After due date (days)",
            "reminderAfter",
            w.reminderAfter,
            "number",
            'required min="0" max="365"',
          ) +
          field(
            "Repeat (days)",
            "repeatDays",
            w.repeatDays,
            "number",
            'required min="0" max="365"',
          ) +
          '<div class="full"><h3>Late fees</h3></div>' +
          check("Enable late fee", "lateFeeEnabled", w.lateFeeEnabled) +
          field(
            "Grace days",
            "graceDays",
            w.graceDays,
            "number",
            'required min="0" max="365"',
          ) +
          select(
            "Fee type",
            "feePercent",
            [
              ["false", "Fixed dollar amount"],
              ["true", "Percentage"],
            ],
            String(w.feePercent),
          ) +
          field(
            "Fee amount or percent",
            "feeValue",
            w.feeValue / 100,
            "number",
            'required min="0" step=".01"',
          ) +
          '<div class="full">' +
          field("Online payment URL", "paymentURL", w.paymentURL, "url") +
          "</div></div>",
        "Save policy",
      ),
    ) +
    settingsPanel(
      "Terms and conditions",
      form(
        "terms",
        area(
          "Contract terms",
          "text",
          state.data.contractTerms?.text,
          'required maxlength="30000"',
        ),
        "Save terms",
      ),
    ) +
    '<h2 class="section">Templates</h2>' +
    settingsPanel(
      "Email templates",
      table(
        ["Template", "Subject", "Action"],
        Object.entries(state.data.emailTemplates || {}).map(([kind, t]) => [
          e(kind),
          e(t.subject),
          btn("Edit", "edit-template", kind, "small secondary"),
        ]),
      ),
    ) +
    documentTemplateSettings("invoiceTemplate", "Invoice template") +
    documentTemplateSettings("contractTemplate", "Contract template") +
    '<h2 class="section">Account access</h2>' +
    settingsPanel(
      "Administrators",
      table(
        ["Full name", "Email", "Access", "Action"],
        dataList("adminUsers").map((a) => [
          e(a.name || "Administrator") +
            " " +
            btn(
              a.name ? "Edit name" : "Add full name",
              "admin-name",
              a.email,
              "small secondary",
            ),
          e(a.email),
          status(a.invited ? "Invited" : a.disabled ? "Disabled" : "Active"),
          a.email === state.data.email
            ? "Current account"
            : btn(
                a.invited
                  ? "Revoke invitation"
                  : a.disabled
                    ? "Enable"
                    : "Disable",
                "admin-access",
                a.email,
                "small secondary",
              ),
        ]),
      ),
      btn("Invite administrator", "invite-admin", "", "small secondary"),
    ) +
    '<h2 class="section">Categories</h2>' +
    categorySettings("photo", "Photo categories", "photoCategories") +
    categorySettings("expense", "Expense categories", "categories") +
    categorySettings(
      "inventory",
      "Inventory categories",
      "inventoryCategories",
    ) +
    '<h2 class="section">Operations</h2>' +
    pricingSettings() +
    '<h2 class="section">Development</h2>' +
    systemResetSettings()
  );
}

// =============================================================================
// 8. DIALOGS & EDITORS
// Modal open/close, request form, contact/job/service/item/expense/invoice
// editors, booking editor, photo upload, signature pad + PDF preview.
// =============================================================================

function openDialog(title, body) {
  closeDialog();
  const dialog = document.querySelector("#dialog");
  if (!dialog) return;
  state.dialog = true;
  document.querySelector("#dialog-title").textContent = title;
  document.querySelector("#dialog-body").innerHTML = body;
  dialog.hidden = false;
  dialog.querySelector("input,select,textarea,button")?.focus();
}
function closeDialog() {
  const dialog = document.querySelector("#dialog");
  if (dialog) {
    dialog.hidden = true;
    document.querySelector("#dialog-body").innerHTML = "";
  }
  state.dialog = null;
  state.urls.forEach((url) => URL.revokeObjectURL(url));
  state.urls = [];
  releaseBaselinePreviews();
  signature = null;
  preview = null;
}
function requestDialog() {
  state.requestID = uuid();
  openDialog(
    "Request staging",
    form(
      "request",
      field(
        "Property address",
        "address",
        "",
        "text",
        'required maxlength="512" placeholder="Street, city, state, ZIP"',
      ) +
        field(
          "Square feet",
          "squareFeet",
          "",
          "number",
          'min="0" max="1000000"',
        ) +
        area("Property access instructions", "propertyAccess", "") +
        area("Property notes", "propertyNotes", "") +
        baselineFilesInput() +
        '<p class="muted">Select an Apple Maps suggestion or enter your address manually.</p>',
      "Submit request",
    ),
  );
}
function contactEditor(id) {
  const c = get("contacts", id) || {
    id: uuid(),
    name: "",
    email: "",
    company: "",
    phone: "",
    address: "",
    notes: "",
    tags: "",
    archived: false,
    usesBusinessTerms: true,
    netDays: state.data.workflow?.defaultNetDays ?? 45,
    invoiceTrigger: state.data.workflow?.defaultInvoiceTrigger ?? "Active",
  };
  state.editor = c;
  const fees = c.lateFeePolicy || state.data.workflow || workflowDefaults;
  openDialog(
    id ? "Edit client" : "Add client",
    form(
      "contact",
      '<div class="formgrid">' +
        field("Full name", "name", c.name, "text", "required") +
        field("Email", "email", c.email, "email", "required") +
        field("Company", "company", c.company) +
        field("Phone", "phone", c.phone, "tel") +
        '<div class="full">' +
        area("Mailing address", "address", c.address) +
        "</div>" +
        field("Tags", "tags", c.tags) +
        '<div class="full">' +
        area("Internal notes", "notes", c.notes) +
        "</div>" +
        check(
          "Use business billing policy",
          "usesBusinessTerms",
          c.usesBusinessTerms,
        ) +
        check("Archive client", "archived", c.archived) +
        '<p class="muted full">Archiving disables app and portal access and cancels pending notifications. Restoring allows a fresh sign-in and future notifications.</p>' +
        field(
          "Custom net days",
          "netDays",
          c.netDays,
          "number",
          'min="0" max="3650" required',
        ) +
        select(
          "Custom invoice timing",
          "invoiceTrigger",
          [
            ["Active", "Staging completion"],
            ["Contract Complete", "De-staging completion"],
          ],
          c.invoiceTrigger,
        ) +
        '<div class="full"><h3>Custom late fee</h3><p class="muted">Applies only when using a custom billing policy. Existing quoted contracts stay unchanged.</p></div>' +
        check(
          "Set or update client-specific late fee",
          "customFee",
          !!c.lateFeePolicy,
        ) +
        check("Charge late fee", "lateFeeEnabled", !!fees.lateFeeEnabled) +
        field(
          "Grace days",
          "graceDays",
          fees.graceDays ?? 5,
          "number",
          "required min=0 max=365",
        ) +
        select(
          "Fee type",
          "feePercent",
          [
            ["false", "Fixed dollar amount"],
            ["true", "Percentage"],
          ],
          String(!!fees.feePercent),
        ) +
        field(
          "Fee amount or percent",
          "feeValue",
          (fees.feeValue || 0) / 100,
          "number",
          "required min=0 step=.01",
        ) +
        '<div class="full"><h3>Discounts</h3></div>' +
        select(
          "Special discount",
          "discountKind",
          [
            ["", "None"],
            ["percentage", "Percentage"],
            ["fixed", "Dollar amount"],
          ],
          c.specialDiscount?.kind || "",
        ) +
        field(
          "Discount amount or percent",
          "discountValue",
          (c.specialDiscount?.value || 0) / 100,
          "number",
          'min="0" step=".01"',
        ) +
        field(
          "Discount label (optional)",
          "discountLabel",
          c.specialDiscount?.label || "",
          "text",
          'maxlength="60"',
        ) +
        check("Keep discounts when late", "grandfathered", !!c.grandfathered) +
        "</div>",
      "Save client",
    ),
  );
}
function lineEditor(line) {
  return (
    '<div class="line-editor" data-line="' +
    e(line.id) +
    '">' +
    field("Description", "lineTitle", line.title, "text", "required") +
    field(
      "Qty",
      "lineQty",
      line.quantity,
      "number",
      'required min="1" max="10000"',
    ) +
    field(
      "Price",
      "linePrice",
      line.price / 100,
      "number",
      'required min="0" step=".01"',
    ) +
    btn("×", "remove-line", line.id, "small danger") +
    "</div>"
  );
}
function historicalContractEditor(id) {
  const j = id ? get("jobs", id) : null;
  state.editor = j || { id: uuid() };
  const status = j?.stage || "Concluded";
  const actualCompletion =
    j?.completedOn ||
    (j?.stage === "Concluded"
      ? j.history?.find((h) => h.status === "Concluded")?.time || j.updatedAt
      : "");
  const completion =
    typeof actualCompletion === "number"
      ? calendarBookingDate(actualCompletion)
      : actualCompletion;
  const dates =
    field(
      "Original contract date",
      "date",
      j?.date || today(),
      "date",
      "required",
    ) +
    field("Actual staging date", "staged", j?.staged || "", "date") +
    field("Contract begins", "start", j?.staged ? j.start : "", "date") +
    field("Contract ends", "end", j?.staged ? j.end : "", "date") +
    field(
      "Actual de-staging date (if known)",
      "destagedOn",
      j?.destagedOn || "",
      "date",
    ) +
    field(
      "Concluded date (for concluded contracts)",
      "completedOn",
      completion || "",
      "date",
    );
  const details = j
    ? ""
    : select(
        "Client",
        "contact",
        [
          ["", "Choose client"],
          ...dataList("contacts")
            .filter((c) => !c.archived)
            .map((c) => [c.id, c.name]),
        ],
        "",
        "required",
      ) +
      field("Property address", "address", "", "text", "required") +
      field("Original contract number (optional)", "number") +
      field(
        "Original contract value",
        "value",
        "",
        "number",
        'required min=".01" step=".01"',
      ) +
      select(
        "Current status",
        "stage",
        [
          "Concluded",
          "Awaiting Settlement",
          "Active",
          "Ready for Staging",
          "De-Stage Ready",
        ],
        status,
      );
  openDialog(
    j ? "Adjust contract dates" : "Import existing contract",
    form(
      j ? "adjust-dates" : "import-existing",
      '<p class="muted">' +
        (j
          ? "Updates the contract record only. Signed PDFs, invoices and scheduled appointments are unchanged."
          : "Imports without requesting approval or sending onboarding notifications. Attach the original agreement after importing.") +
        "</p>" +
        '<div class="formgrid">' +
        details +
        dates +
        "</div>" +
        '<p class="muted">Active and ready-to-de-stage contracts require all three staging and contract dates. For concluded or awaiting-settlement records, leave all three blank if unknown. Schedule future appointments separately.</p>' +
        (j
          ? ""
          : check(
              "Create draft invoice for original amount (not for concluded contracts)",
              "createDraft",
              false,
            ) +
            '<p class="muted">Only select this if the entire original amount is unpaid. Current billing terms and discounts apply; review the draft before sending. Otherwise original billing remains outside the app.</p>') +
        area(
          j ? "Reason for correction" : "Internal notes (optional)",
          "reason",
          "",
          j ? "required maxlength=500" : "",
        ),
      j ? "Save dates" : "Import contract",
    ),
  );
}
function jobEditor(id) {
  const existing = get("jobs", id);
  if (existing && !["Created", "Ready for Approval"].includes(existing.stage)) {
    openDialog("Edit contract",
      '<h3>Contract number and dates</h3><div class="facts">' +
      fact("Contract #", existing.number) + fact("Created", contractDate(existing.date)) +
      fact("Term", existing.staged ? contractDate(existing.start) + " – " + contractDate(existing.end) : "Not started") +
      '</div>' + btn("Adjust contract dates", "adjust-dates", id));
    return;
  }
  const j = existing || {
    id: uuid(),
    title: "",
    number: "",
    scope: "",
    notes: "",
    propertyAccess: "",
    propertyNotes: "",
    date: today(),
    start: today(),
    end: todayPlus(45),
    staged: "",
    completion: "",
    contacts: [],
    services: [],
    value: 0,
    stage: "Created",
    revision: 0,
  };
  state.editor = j;
  state.lineMap = new Map((j.services || []).map((l) => [l.id, l]));
  const available = dataList("contacts").filter(
    (c) => !c.archived || j.contacts.includes(c.id),
  );
  const cust = select(
    "Billing client",
    "contact",
    [["", "Choose a client"], ...available.map((c) => [c.id, c.name])],
    j.contacts[0],
    "required",
  );
  openDialog(
    id ? "Edit contract quote" : "New contract",
    form(
      "job",
      '<div class="formgrid">' +
        cust +
        '<div class="full">' +
        field(
          "Property address",
          "title",
          address(j) === "Property" && !j.title ? "" : address(j),
          "text",
          'required maxlength="512"',
        ) +
        "</div>" +
        field(
          "Square feet (optional)",
          "squareFeet",
          j.squareFeet ?? "",
          "number",
          'min="0" max="1000000"',
        ) +
        field(
          "Override total price (optional)",
          "overridePrice",
          j.overridePrice != null ? j.overridePrice / 100 : "",
          "number",
          'min="0" step=".01"',
        ) +
        '<div class="full">' +
        area("Property access", "propertyAccess", j.propertyAccess) +
        area("Property notes", "propertyNotes", j.propertyNotes) +
        area("Internal notes", "notes", j.notes) +
        '</div></div><h3>Service lines</h3><div id="lines" class="stack">' +
        (j.services || []).map(lineEditor).join("") +
        '</div><div class="actions catalog-actions">' +
        select(
          "Add from catalog",
          "catalog",
          [
            ["", "Choose a service"],
            ...dataList("services").map((s) => [
              s.id,
              s.name + " · " + usd(s.price),
            ]),
          ],
          "",
        ) +
        btn("Add service", "add-service") +
        btn("Custom line", "add-line") +
        '</div><p class="muted">The server calculates square-foot pricing and preserves existing quoted service details. The service address syncs to the app immediately. Select an Apple Maps suggestion to include the map pin.</p>' +
        '<h3>Contract number and dates</h3>' + field("Contract number (optional)", "number", j.number) +
        (id ? '<p>Created ' + e(contractDate(j.date)) + '</p><p class="muted">Save any other edits before adjusting dates.</p>' + btn("Adjust contract dates", "adjust-dates", id) : ""),
      "Save contract",
    ),
  );
}
function serviceEditor(id) {
  const s = get("services", id) || {
    id: uuid(),
    name: "",
    price: 0,
    icon: "house",
  };
  state.editor = s;
  openDialog(
    id ? "Edit service" : "Add service",
    form(
      "service",
      field("Name", "name", s.name, "text", 'required maxlength="200"') +
        (s.bundle
          ? '<p class="info">Bundle composition and pricing are managed in the iOS app.</p>'
          : field(
              "Price",
              "price",
              s.price / 100,
              "number",
              'required min="0" step=".01"',
            )),
      "Save service",
    ),
  );
}
function itemEditor(id) {
  const i = get("items", id) || {
    id: uuid(),
    name: "",
    category: "",
    notes: "",
    date: today(),
    status: "Available",
    cost: 0,
    quantity: 1,
    serviceIDs: [],
  };
  state.editor = i;
  openDialog(
    id ? "Edit inventory item" : "Add inventory item",
    form(
      "item",
      '<div class="formgrid">' +
        field("Name", "name", i.name, "text", "required") +
        select(
          "Category",
          "category",
          [
            ["", "New category…"],
            ...new Set(
              [i.category, ...dataList("inventoryCategories")].filter(Boolean),
            ),
          ],
          i.category,
        ) +
        field(
          "New category name",
          "newCategory",
          "",
          "text",
          'maxlength="60"',
        ) +
        field(
          "Quantity",
          "quantity",
          i.quantity,
          "number",
          'required min="1" max="10000"',
        ) +
        field(
          "Cost",
          "cost",
          i.cost / 100,
          "number",
          'required min="0" step=".01"',
        ) +
        field("Date", "date", i.date, "date", "required") +
        select(
          "Status",
          "status",
          ["Available", "In Use", "Retired"],
          i.status,
        ) +
        '<div class="full">' +
        area("Notes", "notes", i.notes) +
        "</div></div>",
      "Save item",
    ),
  );
  const picker = document.querySelector("[name=category]"),
    custom = document.querySelector("[name=newCategory]");
  const update = () => {
    custom.closest("label").hidden = picker.value !== "";
    custom.required = picker.value === "";
  };
  picker.addEventListener("change", update);
  update();
}
function expenseEditor(id) {
  const i = get("expenses", id) || {
    id: uuid(),
    vendor: "",
    category: "Materials",
    notes: "",
    job: "",
    date: today(),
    amount: 0,
  };
  state.editor = i;
  openDialog(
    id ? "Edit expense" : "Add expense",
    form(
      "expense",
      '<div class="formgrid">' +
        field("Vendor", "vendor", i.vendor, "text", "required") +
        select(
          "Category",
          "category",
          [...new Set([i.category, ...(state.data.categories || [])])],
          i.category,
        ) +
        field(
          "Amount",
          "amount",
          i.amount / 100,
          "number",
          'required min=".01" step=".01"',
        ) +
        field("Date", "date", i.date, "date", "required") +
        '<div class="full">' +
        area("Notes", "notes", i.notes) +
        "</div></div>",
      "Save expense",
    ),
  );
}
function invoiceEditor(id) {
  const old = get("invoices", id),
    i = old || {
      id: uuid(),
      job: "",
      customer: "",
      number: "",
      date: today(),
      due: todayPlus(45),
      terms: "Net 45",
      lines: [],
      discount: 0,
      tax: 0,
      status: "Draft",
      revision: 0,
    };
  state.editor = i;
  state.lineMap = new Map((i.lines || []).map((l) => [l.id, l]));
  const clients = dataList("contacts").filter(
    (c) => !c.archived || c.id === i.customer,
  );
  openDialog(
    id ? "Edit invoice draft" : "New standalone invoice",
    form(
      "invoice-edit",
      '<div class="formgrid">' +
        select(
          "Billing client",
          "customer",
          [["", "Choose client"], ...clients.map((c) => [c.id, c.name])],
          i.customer,
          "required " + (i.job ? "disabled" : ""),
        ) +
        field(
          "Invoice date",
          "date",
          i.date,
          "date",
          "required " + (i.job ? "readonly" : ""),
        ) +
        '</div><p class="muted">Payment terms are taken from the client or quoted contract. Linked invoices are created automatically by the existing staging workflow.</p><h3>Invoice lines</h3><div id="lines" class="stack">' +
        (i.lines || []).map(lineEditor).join("") +
        '</div><div class="actions catalog-actions">' +
        select(
          "Add from catalog",
          "catalog",
          [
            ["", "Choose service"],
            ...dataList("services").map((s) => [
              s.id,
              s.name + " · " + usd(s.price),
            ]),
          ],
          "",
        ) +
        btn("Add service", "add-service") +
        btn("Custom line", "add-line") +
        "</div>",
      "Save draft",
    ),
  );
}
function localDateTime(seconds) {
  const d = new Date(seconds * 1000);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 16);
}
function bookingEditor(id) {
  const current = Math.floor(Date.now() / 1000),
    b = get("bookings", id) || {
      id: uuid(),
      job: "",
      kind: "Staging",
      team: "",
      start: current,
      end: current + 7200,
      done: false,
      revision: 0,
    };
  state.editor = b;
  openDialog(
    id ? "Edit activity" : "Schedule activity",
    form(
      "booking",
      select(
        "Property",
        "job",
        [
          ["", "Choose property"],
          ...dataList("jobs")
            .filter((j) => !terminal.includes(j.stage) || j.id === b.job)
            .map((j) => [j.id, address(j)]),
        ],
        b.job,
        "required " + (id ? "disabled" : ""),
      ) +
        select("Type", "kind", ["Staging", "De-Staging", "Other"], b.kind) +
        '<div data-other-label' + (b.kind === "Other" ? "" : " hidden") + '>' +
          field("Activity label", "label", b.label || "", "text", 'maxlength="50"' + (b.kind === "Other" && (!id || b.label) ? " required" : "")) + "</div>" +
        '<fieldset><legend>Team members</legend>' +
          (!b.teamMembers && b.team ? '<p class="muted">Existing assignment: ' + e(b.team) + '</p>' : "") +
          dataList("adminUsers").filter(a => !a.invited && (!a.disabled || (b.teamMembers || []).includes(a.email))).map(a =>
            '<label class="check"><input name="teamMembers" type="checkbox" value="' + e(a.email) + '"' +
            ((b.teamMembers || []).includes(a.email) ? " checked" : "") + '><span>' + e(a.name || a.email) + '</span></label>').join("") +
          '</fieldset>' +
        check("Notify client", "notifyCustomer", bookingNotice(b)) +
        '<p class="muted">Delivery follows Manage notification settings. Other activities are visible to the client only when notification is enabled.</p>' +
        field(
          "Starts (device local time)",
          "start",
          localDateTime(b.start),
          "datetime-local",
          "required",
        ) +
        field(
          "Ends (device local time)",
          "end",
          localDateTime(b.end),
          "datetime-local",
          "required",
        ) +
        '<p class="muted">Calendar timestamps are displayed in Eastern time.</p>',
      "Save activity",
    ),
  );
}
function templateEditor(kind) {
  const t = state.data.emailTemplates?.[kind];
  if (!t) return;
  state.editor = { kind };
  openDialog(
    "Edit " + kind + " email",
    form(
      "email-template",
      field("Subject", "subject", t.subject, "text", "required maxlength=180") +
        area("Message", "body", t.body, "required maxlength=5000") +
        '<p class="muted">Keep the existing placeholder field names. The server appends the action link.</p>' +
        btn("Restore default", "reset-email-template", kind),
      "Save template",
    ),
  );
}
function baselineFilesInput() {
  return '<div class="stack"><h3>Pre-Staging Baseline</h3><label class="field">Choose up to 10 photos (optional)<input type="file" name="baselineFiles" multiple accept="image/*"></label><div data-baseline-details></div></div>';
}
function releaseBaselinePreviews() {
  state.baselinePreviewURLs.forEach(url => URL.revokeObjectURL(url));
  state.baselinePreviewURLs = [];
}
function baselineFileDetails(input) {
  const box = input.closest("form")?.querySelector("[data-baseline-details]");
  if (!box) return;
  // The file picker replaces its selection. Release the previous previews,
  // independent of the PDF and gallery object URLs used by other views.
  releaseBaselinePreviews();
  if (input.files.length > 10) {
    input.value = "";
    box.innerHTML = "";
    message("Choose up to 10 photos.");
    return;
  }
  const rooms = [
    ...new Set([
      ...(state.data.photoCategories || [
        "Living Room",
        "Bedroom",
        "Kitchen",
        "Foyer",
        "Dining Room",
        "Bathroom",
      ]),
      "Other",
    ]),
  ];
  box.innerHTML = [...input.files].map((file, index) => {
    let url = "";
    try {
      url = URL.createObjectURL(file);
      state.baselinePreviewURLs.push(url);
    } catch {
      // Metadata can still be entered if the browser cannot preview a file.
    }
    return '<div class="baseline-file">' +
      '<div class="baseline-preview">' +
      (url ? '<img data-baseline-preview src="' + e(url) + '" alt="Preview of ' + e(file.name) + '" decoding="async">' : '') +
      '<span class="baseline-preview-fallback"' + (url ? ' hidden' : '') + '>Preview unavailable</span></div>' +
      '<div class="stack baseline-fields"><strong>' + e(file.name) + '</strong>' +
      select("Room", "baselineRoom" + index, rooms, "Other") +
      field("Caption (optional)", "baselineCaption" + index, "", "text", "maxlength=500") +
      "</div></div>";
  }).join("");
}

async function baselineJPEG(file) {
  if (!file || file.size > 30000000)
    throw new Error("Choose a photo under 30 MB.");
  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error("Could not read " + file.name + ". Choose a JPEG or PNG.");
  }
  try {
    const canvas = document.createElement("canvas"),
      ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Could not prepare photo.");
    for (const max of [1920, 1440, 1024, 720]) {
      const scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height));
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      for (const quality of [0.76, 0.62, 0.48]) {
        const blob = await new Promise((resolve) =>
          canvas.toBlob(resolve, "image/jpeg", quality),
        );
        if (blob && blob.size <= 500000) return file64(blob);
      }
    }
    throw new Error("Could not compress " + file.name + ".");
  } finally {
    bitmap.close();
  }
}
async function baselinePayload(formEl, owner) {
  const files = [
    ...(formEl.querySelector("[name=baselineFiles]")?.files || []),
  ];
  if (files.length > 10) throw new Error("Choose up to 10 photos.");
  const values = formValues(formEl),
    uploads = [];
  for (const [index, file] of files.entries()) {
    uploads.push({
      photo: {
        id: uuid(),
        owner,
        gallery: "baseline",
        time: new Date().toISOString(),
        group: values["baselineRoom" + index] || "Other",
        caption: values["baselineCaption" + index] || "",
      },
      image: await baselineJPEG(file),
    });
  }
  return uploads;
}
function baselineUpload(id) {
  state.editor = { id };
  openDialog(
    "Upload Pre-Staging Baseline",
    form("upload-baseline", baselineFilesInput(), "Upload photos"),
  );
}
function photoUpload(id) {
  state.editor = { id };
  openDialog(
    "Upload staging photo",
    form(
      "upload-photo",
      '<label class="field">JPEG image<input type="file" name="image" accept="image/jpeg" required></label>' +
        select(
          "Room",
          "group",
          state.data.photoCategories || [
            "Living Room",
            "Bedroom",
            "Kitchen",
            "Foyer",
            "Dining Room",
            "Bathroom",
            "Other",
          ],
          "Living Room",
        ) +
        field("Caption", "caption"),
      "Upload photo",
    ),
  );
}
async function logoPNG(file) {
  if (!file.type.startsWith("image/") || file.size > 20000000)
    throw new Error("Choose a readable image under 20 MB.");
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement("canvas");
    for (const max of [1024, 640, 400]) {
      const scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height));
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      canvas
        .getContext("2d")
        .drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise((resolve) =>
        canvas.toBlob(resolve, "image/png"),
      );
      if (blob && blob.size <= 2000000) return file64(blob);
    }
    throw new Error("Choose a smaller logo.");
  } finally {
    bitmap.close();
  }
}
function file64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1]);
    reader.onerror = () => reject(new Error("Could not read file."));
    reader.readAsDataURL(file);
  });
}
function signDialog(id) {
  const j = get("jobs", id),
    person = dataList("contacts")[0];
  const terms = j.quotedTerms || state.data.contractTerms;
  if (!terms?.version || !j.billingPolicy?.version) {
    message("Refresh the quote to load its terms and billing policy.");
    return;
  }
  openDialog(
    "Review and sign contract",
    '<div class="stack"><div class="info">' +
      e(j.number) +
      " · " +
      e(address(j)) +
      " · <strong>" +
      usd(j.value) +
      '</strong></div><form class="stack" data-form="sign">' +
      field(
        "Your full legal name",
        "signer",
        person?.name || "",
        "text",
        'required maxlength="120"',
      ) +
      '<h3>Quoted billing policy</h3><p class="preline">' +
      e(policyText(j.billingPolicy)) +
      '</p><h3>Terms and conditions</h3><div class="terms">' +
      e(terms.text) +
      '</div><div class="actions">' +
      btn("Generate both PDFs", "preview", id, "") +
      '</div><div id="preview-box"></div><h3>Draw your signature</h3><canvas id="signature" class="signature" aria-label="Draw your signature here"></canvas><div class="actions">' +
      btn("Clear signature", "clear-signature") +
      "</div>" +
      check(
        "I have reviewed both PDFs and agree to the services, price, billing policy and terms and conditions. My signature applies to both documents.",
        "accepted",
        false,
      ) +
      '<button id="sign-submit" class="btn" type="submit" disabled>Sign and approve</button></form></div>',
  );
  initSignature();
  document
    .querySelector("[name=signer]")
    .addEventListener("input", invalidatePreview);
  document
    .querySelector("[name=accepted]")
    .addEventListener("change", signState);
}
function invalidatePreview() {
  preview = null;
  const box = document.querySelector("#preview-box");
  if (box) box.innerHTML = "";
  const checked = document.querySelector("[name=accepted]");
  if (checked) checked.checked = false;
  signState();
}
function signState() {
  const button = document.querySelector("#sign-submit");
  if (!button) return;
  button.disabled =
    !preview ||
    !signature?.strokes.some((s) => s.length > 1) ||
    !document.querySelector("[name=accepted]").checked;
}
function initSignature() {
  const canvas = document.querySelector("#signature"),
    ctx = canvas.getContext("2d");
  // Match the visible pad's aspect ratio at the start of signing. CSS gives
  // the canvas an automatic height so a later window resize scales both axes
  // together rather than stretching handwriting.
  const density = Math.min(3, Math.max(1, window.devicePixelRatio || 1));
  canvas.width = Math.round(Math.max(1, canvas.clientWidth) * density);
  canvas.height = Math.round(160 * density);
  const aspect = canvas.width / canvas.height;
  signature = { strokes: [], current: null, canvas, ctx, aspect };
  const point = (event) => {
    const r = canvas.getBoundingClientRect();
    return [
      Math.max(
        0,
        Math.min(
          1,
          (event.clientX - r.left - canvas.clientLeft) /
            Math.max(1, canvas.clientWidth),
        ),
      ),
      Math.max(
        0,
        Math.min(
          1,
          (event.clientY - r.top - canvas.clientTop) /
            Math.max(1, canvas.clientHeight),
        ),
      ),
    ];
  };
  const draw = () => {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.strokeStyle = "#35251f";
    ctx.lineWidth = 2.2 * density;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    for (const stro of signature.strokes) {
      ctx.beginPath();
      stro.forEach(([x, y], i) =>
        i
          ? ctx.lineTo(x * canvas.width, y * canvas.height)
          : ctx.moveTo(x * canvas.width, y * canvas.height),
      );
      ctx.stroke();
    }
  };
  signature.draw = draw;
  canvas.addEventListener("pointerdown", (event) => {
    if (signature.current || signature.strokes.length >= 100) return;
    event.preventDefault();
    canvas.setPointerCapture(event.pointerId);
    signature.current = [point(event)];
    signature.strokes.push(signature.current);
    signature.pointer = event.pointerId;
  });
  canvas.addEventListener("pointermove", (event) => {
    if (
      signature.current &&
      signature.pointer === event.pointerId &&
      signature.current.length < 2000
    ) {
      signature.current.push(point(event));
      draw();
    }
  });
  const finish = (event) => {
    if (!signature.current || signature.pointer !== event.pointerId) return;
    if (signature.current.length < 2) signature.strokes.pop();
    signature.current = null;
    draw();
    signState();
  };
  canvas.addEventListener("pointerup", finish);
  canvas.addEventListener("pointercancel", finish);
  canvas.addEventListener("lostpointercapture", finish);
}
function signPayload() {
  const j = get("jobs", state.detail);
  return {
    id: j.id,
    revision: j.revision,
    termsVersion: (j.quotedTerms || state.data.contractTerms).version,
    billingVersion: j.billingPolicy.version,
    signer: document.querySelector("[name=signer]").value.trim(),
  };
}
async function generatePreview() {
  const fields = signPayload();
  if (!fields.signer) throw new Error("Enter your full name.");
  const result = await api("portal-preview", fields);
  if (
    !state.dialog ||
    document.querySelector("[name=signer]")?.value.trim() !== fields.signer
  )
    return;
  preview = { ...fields, fingerprint: result.fingerprint };
  document.querySelector("#preview-box").innerHTML = [
    ["Contract", result.pdf],
    ["Terms and conditions", result.termsPDF],
  ]
    .map(([label, bytes]) => {
      const url = objectURL(from64(bytes));
      return (
        '<div class="stack"><h3>' +
        e(label) +
        '</h3><a class="btn secondary" href="' +
        e(url) +
        '" target="_blank" rel="noopener" download="' +
        e(label) +
        '-review.pdf">Download ' +
        e(label) +
        ' PDF</a><iframe class="pdf-frame" src="' +
        e(url) +
        '" title="' +
        e(label) +
        ' PDF"></iframe></div>'
      );
    })
    .join("");
  document.querySelector("[name=accepted]").checked = false;
  signState();
}
async function download(path, id, filename) {
  const blob = await api(path, { id }, true);
  downloadBlob(blob, filename);
}
function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename.replace(/[^a-zA-Z0-9._ -]/g, "_") + ".pdf";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
function confirmDialog(title, text, kind, fields = "", label = "Confirm") {
  openDialog(
    title,
    '<p class="muted">' +
      e(text) +
      '</p><div class="section">' +
      form(kind, fields, label) +
      "</div>",
  );
}
function inviteDialog(email, id, admin = false) {
  state.inviteTarget = { email, id, admin };
  confirmDialog(
    "Send invitation",
    "An invitation lets this person register using the same account in the app or browser. It expires in seven days.",
    "invite",
    (admin
      ? field(
          "Full name",
          "adminName",
          "",
          "text",
          'required maxlength="120" autocomplete="name"',
        )
      : "") +
      field(
        "Email",
        "email",
        email,
        "email",
        admin ? "required" : "required readonly",
      ),
    "Create and email invitation",
  );
}

// =============================================================================
// 9. EVENT ROUTING
// Click handler (routeClick) and form submit handler. These map data-action /
// data-form values to the corresponding API calls and UI updates.
// =============================================================================

async function routeClick(action, id) {
  switch (action) {
    case "auth-mode":
      state.email =
        document.querySelector("[name=email]")?.value || state.email;
      state.mode = id;
      state.notice = "";
      state.code = "";
      auth();
      return;
    case "application-approve":
    case "application-reject": {
      const approve = action === "application-approve";
      if (!confirm(approve ? "Approve this application, create a client and pending contract, and send an invitation?" : "Reject this application and notify the applicant?")) return;
      const reply = await api("application-decision", {id, decision: approve ? "approve" : "reject"});
      await refresh();
      message(reply.emailError ? "Decision saved. Email failed: "+reply.emailError : approve ? "Approved. Invitation sent." : "Application rejected.");
      return;
    }
    case "logout":
      await api("logout");
      clearSession();
      render();
      return;
    case "refresh":
      await refresh();
      message("Up to date.");
      return;
    case "nav":
      navigate(id);
      if (id === "my-settings") await refreshCustomerNotificationAvailability();
      return;
    case "job":
    case "contact":
    case "gallery":
    case "baseline-gallery":
      navigate(action, id);
      return;
    case "invoice":
      if (!state.data.admin) {
        await api("view", { id });
        state.data = await api("snapshot");
      }
      navigate("invoice", id);
      return;
    case "request":
      requestDialog();
      return;
    case "edit-contact":
      contactEditor(id);
      return;
    case "import-existing":
      if (!state.data.admin || state.data.contractImportEnabled !== true)
        throw new Error("Enable existing contract imports in Manage.");
      historicalContractEditor();
      return;
    case "adjust-dates":
      if (document.querySelector('form[data-form="job"]') && !window.confirm("Open date corrections without saving other edits?")) return;
      historicalContractEditor(id);
      return;
    case "external-settlement":
      confirmDialog(
        "Confirm external settlement",
        "Confirm the original billing has been fully settled outside the app. This concludes the contract without recording a payment.",
        "external-settlement",
        "",
        "Conclude contract",
      );
      return;
    case "edit-job":
      jobEditor(id);
      return;
    case "edit-service":
      serviceEditor(id);
      return;
    case "edit-item":
      itemEditor(id);
      return;
    case "edit-expense":
      expenseEditor(id);
      return;
    case "edit-invoice":
      invoiceEditor(id);
      return;
    case "report-drill":
      reportDrill(id);
      return;
    case "report-pdf": {
      const blob = await api(
        "portal-report",
        { start: state.reportStart, end: state.reportEnd },
        true,
      );
      downloadBlob(blob, "Business-report");
      return;
    }
    case "category-add":
    case "category-rename": {
      const [kind, ...parts] = id.split(":");
      const old = parts.join(":");
      state.pending = { kind, old };
      openDialog(
        old ? "Rename " + kind + " category" : "New " + kind + " category",
        form(
          "inventory-category",
          field(
            "Category name",
            "name",
            old,
            "text",
            'required maxlength="60"',
          ),
          "Save category",
        ),
      );
      return;
    }
    case "category-remove": {
      const [kind, ...parts] = id.split(":");
      state.pending = { kind, old: parts.join(":") };
      confirmDialog(
        "Remove " + kind + " category",
        "Existing records retain their category. It will no longer appear in the picker for new records.",
        "inventory-category-remove",
        "",
        "Remove category",
      );
      return;
    }
    case "system-reset": {
      const entry = resetScopes[id];
      if (!entry) return;
      state.pending = { scope: id };
      confirmDialog(
        entry[0],
        entry[2],
        "system-reset",
        field(
          "Type " + entry[1],
          "confirmation",
          "",
          "text",
          'required autocomplete="off"',
        ) +
          field(
            "Administrator password",
            "password",
            "",
            "password",
            'required autocomplete="current-password"',
          ),
        entry[0],
      );
      return;
    }
    case "edit-booking":
      bookingEditor(id);
      return;
    case "edit-template":
      templateEditor(id);
      return;
    case "reset-email-template": {
      const defaults = state.data.emailDefaults?.[id];
      const form = document.querySelector('form[data-form="email-template"]');
      if (defaults && form) {
        form.elements.subject.value = defaults.subject;
        form.elements.body.value = defaults.body;
      }
      return;
    }
    case "upload-baseline":
      baselineUpload(id);
      return;
    case "upload-photo":
      photoUpload(id);
      return;
    case "close":
      closeDialog();
      return;
    case "edit-listing": {
      const job = get("jobs", id);
      if (!state.data.admin || !job?.location) return;
      const listing = state.data.listingStatuses?.[id] || {};
      state.editor = job;
      openDialog(
        "Edit listing",
        '<div class="stack">' +
          btn(
            listing.zillowURL ? "Edit Zillow link" : "Add Zillow property link",
            "listing-url",
            job.id,
          ) +
          form(
            "listing-status",
            select(
              "Listing status",
              "status",
              [["", "Keep current status"], ...Object.keys(listingColors)],
              listing.manual || "",
            ),
            "Save status",
          ) +
          (listing.manual ? listingCheckButton(job, listing) : "") +
          "</div>",
      );
      return;
    }
    case "listing-url": {
      const job = get("jobs", id);
      if (!state.data.admin || !job?.location) return;
      state.editor = job;
      openDialog(
        "Zillow property link",
        form(
          "listing-url",
          '<p class="muted">Paste the direct property details link ending in _zpid/. Leave blank to remove.</p>' +
            field(
              "Zillow URL",
              "url",
              state.data.listingStatuses?.[id]?.zillowURL || "",
              "text",
              'inputmode="url" data-zillow-link',
            ),
          "Save link",
        ),
      );
      return;
    }
    case "reset-listing":
    case "check-listing": {
      const job = get("jobs", id);
      if (!state.data.admin || !job?.location) return;
      const request = { id, address: job.location.address };
      if (action === "reset-listing") request.resetManual = "yes";
      const result = await api("listing", request);
      closeDialog();
      await refresh();
      if (result.listing?.manual) message("The manual status is still active.");
      return;
    }
    case "share-signature": {
      const job = get("jobs", id);
      if (!state.data.admin || job?.stage !== "Ready for Approval") return;
      const url = new URL(location.origin + location.pathname);
      url.hash = "job/" + job.id;
      const text =
        "Your Dwellings by Design staging contract " +
        job.number +
        " is ready for review and signature.";
      if (navigator.share) {
        try {
          await navigator.share({ text, url: url.href });
          return;
        } catch (error) {
          if (error.name === "AbortError") return;
        }
      }
      const body = text + " " + url.href;
      openDialog(
        "Share signature request",
        "<p>Send this link to the client. They must sign in to their own account to sign.</p>" +
          '<textarea readonly rows="4">' +
          e(body) +
          '</textarea><div class="actions">' +
          '<a class="btn" href="sms:?&body=' +
          encodeURIComponent(body) +
          '">Text message</a>' +
          btn("Copy message", "copy-signature", job.id) +
          "</div>",
      );
      return;
    }
    case "copy-signature": {
      const body = document.querySelector(".dialog textarea[readonly]");
      if (body) {
        try {
          await navigator.clipboard.writeText(body.value);
          message("Signature request copied.");
        } catch {
          body.select();
          message("Select and copy the message.");
        }
      }
      return;
    }
    case "sign":
      signDialog(id);
      return;
    case "preview":
      await generatePreview();
      return;
    case "clear-signature":
      if (signature) {
        signature.strokes = [];
        signature.current = null;
        signature.draw();
        signState();
      }
      return;
    case "photo": {
      const photo = get("photos", id);
      if (!photo) return;
      const blob = await api("image", { id }, true);
      openDialog(
        photo.caption ||
          photo.group ||
          (photo.gallery === "baseline" ? "Baseline photo" : "Staging photo"),
        "",
      );
      const url = objectURL(blob),
        job = get("jobs", photo.owner);
      const canSet =
        state.data.admin &&
        job &&
        !terminal.includes(job.stage) &&
        !photo.isCover &&
        photo.gallery !== "baseline";
      document.querySelector("#dialog-body").innerHTML =
        '<img class="photo-large" src="' +
        e(url) +
        '" alt="' +
        e(
          photo.caption ||
            (photo.gallery === "baseline" ? "Baseline photo" : "Staging photo"),
        ) +
        '">' +
        (photo.isCover
          ? '<p class="section muted">★ Contract cover</p>'
          : canSet
            ? '<div class="section actions">' +
              btn("Set as contract cover", "set-cover", id, "") +
              "</div>"
            : "");
      return;
    }
    case "report-preset": {
      const now = today();
      if (id === "ytd") {
        state.reportStart = now.slice(0, 4) + "-01-01";
        state.reportEnd = now;
      } else if (id === "90") {
        const d = new Date(now + "T12:00:00");
        d.setDate(d.getDate() - 90);
        state.reportStart = d.toISOString().slice(0, 10);
        state.reportEnd = now;
      } else if (id === "month") {
        state.reportStart = now.slice(0, 8) + "01";
        state.reportEnd = now;
      }
      render();
      return;
    }
    case "set-cover": {
      const photo = get("photos", id),
        job = photo && get("jobs", photo.owner);
      if (!state.data.admin || !photo || !job || terminal.includes(job.stage))
        throw new Error("Cover selection is unavailable.");
      await change("setCover", { id: photo.id, owner: job.id });
      await done("Contract cover updated.");
      return;
    }
    case "completed-filter":
      state.allCompleted = !state.allCompleted;
      render();
      return;
    case "admin-calendar-view":
      if (state.data.admin && ["pipeline","contracts","appointments"].includes(id)) {
        state.adminCalendarView=id;
        render();
      }
      return;
    case "pipeline-shift":
      if (state.data.admin && ["-1","0","1"].includes(id)) {
        state.pipelineStart=id==="0"?null:calendarAddDays(state.pipelineStart||pipelineWeekStart(today()),Number(id)*56);
        render();
      }
      return;
    case "calendar-day":
      if (/^\d{4}-\d{2}-\d{2}$/.test(id)) {
        state.calendarDay = id;
        state.calendarMonth = id.slice(0, 7);
        render();
      }
      return;
    case "calendar-shift": {
      const d = new Date(
        (state.calendarMonth || today().slice(0, 7)) + "-01T12:00:00Z",
      );
      d.setUTCMonth(d.getUTCMonth() + Number(id));
      state.calendarMonth = d.toISOString().slice(0, 7);
      state.calendarDay = state.calendarMonth + "-01";
      render();
      return;
    }
    case "contract-pdf":
    case "terms-pdf": {
      const kind = action === "terms-pdf" ? "terms" : "contract";
      downloadBlob(
        await api("portal-contract", { id, kind }, true),
        (get("jobs", id)?.number || "Contract") + "-" + kind,
      );
      return;
    }
    case "attach-document":
      state.attachmentOwner = id;
      openDialog(
        "Attach PDF",
        form(
          "attach-document",
          field("Label", "name", "", "text", "required maxlength=160") +
            area("Description", "description", "", "maxlength=2000") +
            '<label class="field">PDF file<input type="file" name="pdf" accept="application/pdf" required></label>',
          "Attach",
        ),
      );
      return;
    case "edit-document": {
      const d = get("documents", id);
      if (!d || d.locked) return;
      state.attachmentID = id;
      openDialog(
        "Edit attachment",
        form(
          "edit-document",
          field("Label", "name", d.name, "text", "required maxlength=160") +
            area(
              "Description",
              "description",
              d.description || "",
              "maxlength=2000",
            ),
          "Save",
        ),
      );
      return;
    }
    case "document": {
      const d = get("documents", id);
      await download("document", id, d?.name || "Document");
      return;
    }
    case "invoice-pdf":
      await download(
        "portal-invoice",
        id,
        get("invoices", id)?.number || "Invoice",
      );
      return;
    case "invite":
      inviteDialog(get("contacts", id).email, id);
      return;
    case "invite-admin":
      inviteDialog("", "", true);
      return;
    case "admin-name": {
      const a = dataList("adminUsers").find((x) => x.email === id);
      if (!a) return;
      confirmDialog(
        "Administrator name",
        a.email,
        "admin-name",
        field(
          "Full name",
          "name",
          a.name || "",
          "text",
          'required maxlength="120"',
        ) +
          '<input type="hidden" name="email" value="' +
          e(a.email) +
          '">',
        "Save",
      );
      return;
    }
    case "admin-access": {
      const a = dataList("adminUsers").find((x) => x.email === id);
      if (!a) return;
      state.pending = {
        email: id,
        action: a.invited ? "revoke" : a.disabled ? "enable" : "disable",
      };
      confirmDialog(
        "Manage administrator",
        state.pending.action + " access for " + id + "?",
        "admin-access",
      );
      return;
    }
    case "stage":
      state.pending = { stage: id };
      confirmDialog(
        id === "Approved" ? "Record manual approval" : "Update contract status",
        id === "Approved"
          ? "Only continue if external client approval has already been obtained. This records manual approval, not a digital signature."
          : "Move this contract to " + id + "?",
        "stage",
        id === "Active" ? area("Staging notes", "activityNotes") :
          id === "Awaiting Settlement" ? area("De-staging notes", "activityNotes") : "",
        "Confirm status",
      );
      return;
    case "ready":
      state.pending = { stage: id };
      confirmDialog(
        "Confirm readiness",
        "Notify the staging team that the property is " +
          id.toLowerCase() +
          "?",
        "ready",
      );
      return;
    case "renew": {
      const j = get("jobs", id);
      confirmDialog(
        "Renew contract",
        "Extend your contract by 14 days for " +
          usd(Math.floor((j.value + 5) / 10)) +
          "? The fee will be added to settlement.",
        "renew",
        "",
        "Accept renewal",
      );
      return;
    }
    case "cancel":
      confirmDialog(
        "Cancel contract",
        "This preserves the record and creates a separate invoice for any cancellation fee.",
        "cancel",
        area("Reason", "reason", "", "required") +
          field(
            "Cancellation fee",
            "fee",
            0,
            "number",
            'required min="0" step=".01"',
          ),
        "Cancel contract",
      );
      return;
    case "charge":
      confirmDialog(
        "Additional charge",
        "Record a separate supplemental invoice.",
        "charge",
        select(
          "Category",
          "category",
          ["Damage", "Mileage", "Overage", "Return service", "Other"],
          "Damage",
        ) +
          area("Description", "description", "", "required") +
          field(
            "Charge amount",
            "fee",
            "",
            "number",
            'required min=".01" step=".01"',
          ),
        "Add charge",
      );
      return;
    case "issue": {
      const invoice = get("invoices", id);
      const contact = get("contacts", invoice.customer);
      if (!contact || contact.archived || !contact.email)
        throw new Error("Check the billing client before sending.");
      const resend = invoice.status !== "Draft";
      const title = resend ? "Resend invoice" : "Send invoice";
      state.pending = { ...invoice, email: contact.email };
      confirmDialog(
        title,
        "Send " +
          invoice.number +
          " as a PDF attachment to " +
          contact.email +
          ".",
        "issue",
        area(
          "Optional message",
          "invoiceNote",
          "",
          'rows="4" maxlength="2000"',
        ) +
          "<small>Appears after the invoice email template for this send only.</small>" +
          (resend
            ? ""
            : check(
                "Allow early issuance before the billing milestone (if applicable)",
                "sendEarly",
                false,
              )),
        title,
      );
      return;
    }
    case "payment":
      state.pending = get("invoices", id);
      confirmDialog(
        "Record payment",
        "Balance due " + usd(balance(state.pending)),
        "payment",
        field(
          "Amount received",
          "amount",
          (balance(state.pending) / 100).toFixed(2),
          "number",
          'required min="0.01" step="0.01" max="' +
            (balance(state.pending) / 100).toFixed(2) +
            '"',
        ) +
          '<p class="muted" data-remaining>Remaining balance ' +
          usd(0) +
          "</p>" +
          select(
            "Payment method",
            "paymentMethod",
            ["Cash", "Check", "Online payment"],
            "Cash",
          ) +
          "<div hidden data-check-number>" +
          field("Check number", "checkNumber", "", "text", 'maxlength="64"') +
          "</div>",
        "Record payment",
      );
      return;
    case "cancel-invoice":
      state.pending = get("invoices", id);
      confirmDialog(
        "Cancel invoice",
        "Cancel " +
          state.pending.number +
          "? This preserves its record and returns applied referral credit.",
        "cancel-invoice",
        "",
        "Cancel invoice",
      );
      return;
    case "add-service":
    case "add-line": {
      const selectEl = document.querySelector("[name=catalog]");
      const s =
        action === "add-service" ? get("services", selectEl?.value) : null;
      if (action === "add-service" && !s) throw new Error("Choose a service.");
      const line = {
        id: uuid(),
        title: s?.name || "",
        quantity: 1,
        price: s?.price || 0,
        ...(s ? { serviceID: s.id, icon: s.icon } : {}),
      };
      state.lineMap.set(line.id, line);
      document
        .querySelector("#lines")
        .insertAdjacentHTML("beforeend", lineEditor(line));
      if (selectEl) selectEl.value = "";
      return;
    }
    case "remove-line": {
      const el = [...document.querySelectorAll("[data-line]")].find(
        (x) => x.dataset.line === id,
      );
      el?.remove();
      state.lineMap.delete(id);
      return;
    }
  }
}
async function submit(formEl) {
  const v = formValues(formEl),
    kind = formEl.dataset.form;
  const addressMatch = window.DDAddress?.match(formEl, kind === "job" ? "title" : "address") || null;
  switch (kind) {
    case "confirm-email": {
      await api("email-confirm", {email: state.email, code: state.code});
      const email = state.email;
      clearSession();
      state.email = email;
      state.notice = "Email confirmed. Sign in with your new email address.";
      render();
      return;
    }
    case "customer-profile": {
      await api("profile", {name:v.name,company:v.company,phone:v.phone,address:v.address, ...(addressMatch ? {addressVerified:true} : {})});
      await done("Profile updated.");
      return;
    }
    case "customer-email": {
      const reply = await api("email-change", {email:v.email,password:v.password});
      await done(reply.emailError || "Check your new email for the confirmation link. Your current email is still active.");
      return;
    }
    case "customer-preferences": {
      const n = state.data.customerSettings;
      const rules = {};
      for (const [key] of notificationEvents) {
        const rule = {...n.rules?.[key]};
        for (const channel of ["customerEmail", "customerPush"]) {
          const input = formEl.elements.namedItem(key+"_"+channel);
          if (!input.disabled && input.checked !== (input.dataset.initial === "true")) rule[channel] = input.checked;
        }
        if (key === "invoice") {
          const email = formEl.elements.namedItem("invoice_customerEmail");
          const push = formEl.elements.namedItem("invoice_customerPush");
          if (!email.checked && (!push.checked || !n.invoiceAppAvailable)) throw new Error("Choose at least one delivery method for invoices.");
          if ((!email.disabled && email.checked !== (email.dataset.initial === "true")) ||
              (!push.disabled && push.checked !== (push.dataset.initial === "true"))) {
            rule.customerEmail = email.checked;
            if (!push.disabled) rule.customerPush = push.checked;
          }
          if ((!n.invoiceAppAvailable || !push.checked) && (rule.customerEmail ?? n.defaults.rules.invoice.customerEmail) === false) rule.customerEmail = true;
        }
        if (Object.keys(rule).length) rules[key] = rule;
      }
      await api("customer-preferences", {rules});
      await done("Notification preferences saved.");
      return;
    }
    case "application-submit": {
      const reply = await api("application-submit", {...v, ...(addressMatch ? {location:addressMatch} : {}), challenge:challenge("application-submit")});
      state.mode = "login";
      state.notice = reply.emailError ? "Unable to send verification email. Please try again later." : "If eligible, check your email to verify your application.";
      auth();
      return;
    }
    case "application-confirm":
      await api("application-confirm", {email:state.email,code:state.code});
      state.mode = "login"; state.code = ""; state.notice = "Email verified. Your application is awaiting review.";
      auth(); return;
    case "auth": {
      state.email = v.email;
      state.code = v.code || "";
      if (state.mode === "forgot") {
        await api("reset-request", { email: v.email, challenge:challenge("reset-request") });
        state.notice =
          "If this email has an account, check your inbox for a reset link.";
        state.mode = "login";
        auth();
        return;
      }
      if (state.mode === "reset") {
        await api("reset-password", {
          email: v.email,
          code: v.code,
          password: v.password, challenge:challenge("reset-password"),
        });
        state.mode = "login";
        state.code = "";
        state.notice = "Password updated. Sign in with your new password.";
        auth();
        return;
      }
      await api("login", {
        email: v.email,
        password: v.password,
        code: state.mode === "invite" ? v.code : "", challenge:challenge("login"),
      });
      state.mode = "login";
      state.code = "";
      state.notice = "";
      await load();
      return;
    }
    case "report-period": {
      state.reportStart = v.reportStart;
      state.reportEnd = v.reportEnd;
      render();
      return;
    }
    case "request":
      await api("contract", {
        action: "create",
        id: state.requestID,
        address: v.address,
        ...(addressMatch ? {location:addressMatch} : {}),
        squareFeet: v.squareFeet ? number(v.squareFeet) : null,
        propertyAccess: v.propertyAccess,
        propertyNotes: v.propertyNotes,
        baselinePhotos: await baselinePayload(formEl, state.requestID),
      });
      await done("Staging request submitted.");
      navigate("job", state.requestID);
      return;
    case "listing-status": {
      const job = state.editor;
      if (
        v.status &&
        v.status !== state.data.listingStatuses?.[job.id]?.manual
      ) {
        await change("listingStatus", {
          id: job.id,
          address: job.location.address,
          status: v.status,
        });
        await done("Listing status saved.");
      } else closeDialog();
      return;
    }
    case "listing-url": {
      const job = state.editor;
      const url = cleanZillowLink(v.url);
      if (url === null)
        throw new Error(
          "Paste the exact Zillow property details link ending in _zpid/.",
        );
      await change("listingURL", {
        id: job.id,
        address: job.location.address,
        url,
      });
      await done("Zillow link saved.");
      return;
    }
    case "contact": {
      const c = {
        ...state.editor,
        ...v,
        netDays: number(v.netDays),
        usesBusinessTerms: !!v.usesBusinessTerms,
        archived: !!v.archived,
      };
      c.specialDiscount = v.discountKind
        ? {
            kind: v.discountKind,
            value: cents(v.discountValue),
            label: v.discountLabel.trim(),
          }
        : null;
      c.grandfathered = !!v.grandfathered;
      if (addressMatch) c.addressVerified = true;
      else if (c.address !== state.editor.address) c.addressVerified = false;
      if (!c.usesBusinessTerms && (v.customFee || state.editor.lateFeePolicy))
        c.lateFeePolicy = {
          lateFeeEnabled: !!v.lateFeeEnabled,
          graceDays: number(v.graceDays),
          feePercent: v.feePercent === "true",
          feeValue: cents(v.feeValue),
        };
      for (const key of [
        "customFee",
        "lateFeeEnabled",
        "graceDays",
        "feePercent",
        "feeValue",
        "discountKind",
        "discountValue",
        "discountLabel",
      ])
        delete c[key];
      await change("contacts", c);
      await done("Client saved.");
      return;
    }
    case "import-existing": {
      const id = state.editor.id;
      await api("contract", {
        ...v,
        id,
        action: "importExisting",
        ...(addressMatch ? {location:addressMatch} : {}),
        value: cents(v.value),
        createDraft: !!v.createDraft,
        notes: v.reason,
      });
      await done("Existing contract imported.");
      navigate("job", id);
      return;
    }
    case "adjust-dates": {
      const j = state.editor;
      await api("contract", {
        ...v,
        id: j.id,
        revision: j.revision,
        action: "adjustDates",
      });
      await done("Contract dates updated.");
      return;
    }
    case "external-settlement":
      await mutate("externalSettlement", {});
      await done("Contract concluded.");
      return;
    case "job": {
      const old = state.editor;
      const entries = [...formEl.querySelectorAll("[data-line]")].map((el) => ({
        ...state.lineMap.get(el.dataset.line),
        title: el.querySelector("[name=lineTitle]").value.trim(),
        quantity: number(el.querySelector("[name=lineQty]").value),
        price: cents(el.querySelector("[name=linePrice]").value),
      }));
      const contacts = [
        v.contact,
        ...old.contacts.filter(
          (id) => id !== old.contacts[0] && id !== v.contact,
        ),
      ];
      const j = {
        ...old,
        number: v.number,
        title: v.title.trim(),
        contacts,
        services: entries,
        propertyAccess: v.propertyAccess,
        propertyNotes: v.propertyNotes,
        notes: v.notes,
        squareFeet: v.squareFeet ? number(v.squareFeet) : null,
        overridePrice: v.overridePrice === "" ? null : cents(v.overridePrice),
        location:
          addressMatch || (old.location && v.title.trim() === address(old)
            ? old.location
            : { address: v.title.trim(), latitude: null, longitude: null }),
      };
      await change("jobs", j);
      await done("Contract saved.");
      navigate("job", j.id);
      return;
    }
    case "service": {
      const s = { ...state.editor, name: v.name };
      if (!s.bundle) s.price = cents(v.price);
      await change("services", s);
      await done("Service saved.");
      return;
    }
    case "item": {
      const { newCategory, category, ...fields } = v;
      await change("items", {
        ...state.editor,
        ...fields,
        category: category || newCategory.trim(),
        quantity: number(v.quantity),
        cost: cents(v.cost),
      });
      await done("Inventory saved.");
      return;
    }
    case "inventory-category":
      await change("category", {
        kind: state.pending.kind,
        old: state.pending.old,
        name: v.name.trim(),
      });
      await done("Category saved.");
      return;
    case "inventory-category-remove":
      await change("category", {
        kind: state.pending.kind,
        old: state.pending.old,
        name: "",
      });
      await done("Category removed.");
      return;
    case "system-reset": {
      const scope = state.pending.scope;
      if (v.confirmation !== resetScopes[scope][1])
        throw new Error("Type the exact confirmation phrase.");
      await api("system-reset", {
        scope,
        confirmation: v.confirmation,
        password: v.password,
        resetVersion: state.data.resetVersion || "",
      });
      revokePhotos();
      state.page = "settings";
      state.detail = null;
      await done("System reset completed.");
      return;
    }
    case "expense":
      await change("expenses", {
        ...state.editor,
        ...v,
        job: "",
        amount: cents(v.amount),
      });
      await done("Expense saved.");
      return;
    case "invoice-edit": {
      const i = state.editor;
      const customer = get("contacts", v.customer || i.customer);
      if (!customer) throw new Error("Choose a client.");
      const entries = [...formEl.querySelectorAll("[data-line]")].map((el) => ({
        ...state.lineMap.get(el.dataset.line),
        title: el.querySelector("[name=lineTitle]").value.trim(),
        quantity: number(el.querySelector("[name=lineQty]").value),
        price: cents(el.querySelector("[name=linePrice]").value),
      }));
      const policy = i.billingPolicy || { netDays: customer.netDays };
      const dateValue = v.date;
      const dueDate = new Date(dateValue + "T12:00:00Z");
      dueDate.setUTCDate(dueDate.getUTCDate() + policy.netDays);
      await change("invoices", {
        ...i,
        customer: customer.id,
        date: dateValue,
        due: dueDate.toISOString().slice(0, 10),
        terms: "Net " + policy.netDays,
        lines: entries,
        tax: 0,
      });
      await done("Invoice draft saved.");
      navigate("invoice", i.id);
      return;
    }
    case "booking":
      await change("bookings", {
        ...state.editor,
        job: v.job || state.editor.job,
        kind: v.kind,
        label: v.kind === "Other" ? v.label.trim() : "",
        notifyCustomer: !!v.notifyCustomer,
        ...(state.editor.teamMembers || formEl.querySelector('[name="teamMembers"]:checked') ? {
          teamMembers: [...formEl.querySelectorAll('[name="teamMembers"]:checked')].map(el => el.value)
        } : {}),
        start: Math.floor(new Date(v.start).getTime() / 1000),
        end: Math.floor(new Date(v.end).getTime() / 1000),
      });
      await done("Activity saved.");
      return;
    case "business": {
      const file = formEl.querySelector("[name=logoFile]").files[0];
      const body = {
        name: v.name,
        address: v.address,
        phone: v.phone,
        email: v.email,
        website: v.website,
      };
      if (v.resetLogo) body.logo = null;
      else if (file) body.logo = await logoPNG(file);
      await change("business", body);
      const logo = await api("logo");
      state.logo = logo.image
        ? "data:image/png;base64," + logo.image
        : "logo.jpg";
      await done("Business information saved.");
      return;
    }
    case "document-template":
      await change(v.kind, {
        accentColor: v.accentColor.slice(1),
        textColor: v.textColor.slice(1),
        headingFont: v.headingFont,
        bodyFont: v.bodyFont,
        footer: v.footer,
      });
      await done("Document template saved.");
      return;
    case "pricing":
      await change("pricing", {
        rates: Array.from({ length: 6 }, (_, i) => number(v["rate" + i])),
      });
      await done("Competitive pricing saved.");
      return;
    case "email-template":
      await change("emailTemplate", { kind: state.editor.kind, ...v });
      await done("Email template saved.");
      return;
    case "upload-baseline": {
      const photos = await baselinePayload(formEl, state.editor.id);
      if (!photos.length) throw new Error("Choose at least one photo.");
      await change("uploadBaseline", {
        owner: state.editor.id,
        baselinePhotos: photos,
      });
      await done("Baseline photos uploaded.");
      return;
    }
    case "upload-photo": {
      const file = formEl.querySelector("[name=image]").files[0];
      if (!file || file.type !== "image/jpeg" || file.size > 8000000)
        throw new Error("Choose a JPEG photo under 8 MB.");
      await change("upload", {
        photo: {
          id: uuid(),
          owner: state.editor.id,
          time: new Date().toISOString(),
          group: v.group,
          caption: v.caption,
        },
        image: await file64(file),
      });
      await done("Photo uploaded.");
      return;
    }
    case "attach-document": {
      const file = v.pdf;
      if (!file || file.size > 8000000)
        throw new Error("Choose a PDF under 8 MB.");
      await change("attach", {
        document: {
          id: crypto.randomUUID(),
          owner: state.attachmentOwner,
          name: v.name.trim(),
          description: v.description.trim(),
        },
        content: await file64(file),
      });
      await done("Attachment saved.");
      return;
    }
    case "edit-document":
      await change("attachmentMetadata", {
        id: state.attachmentID,
        name: v.name.trim(),
        description: v.description.trim(),
      });
      await done("Attachment details saved.");
      return;
    case "contract-import-settings":
      await change("contractImportSettings", { enabled: !!v.enabled });
      await done("Contract import settings saved.");
      return;
    case "notification-settings": {
      const rules = Object.fromEntries(
        notificationEvents.map(([key]) => [
          key,
          Object.fromEntries(
            notificationChannels.map(([channel]) => [
              channel,
              !!v[key + "_" + channel],
            ]),
          ),
        ]),
      );
      await change("notificationSettings", {
        rules,
        expiryDays: number(v.expiryDays),
        reminders: !!v.reminders,
        reminderBefore: number(v.reminderBefore),
        reminderAfter: number(v.reminderAfter),
        repeatDays: number(v.repeatDays),
      });
      await done("Notification settings saved.");
      return;
    }
    case "workflow":
      await change("workflow", {
        ...workflowDefaults,
        ...state.data.workflow,
        defaultNetDays: number(v.defaultNetDays),
        defaultInvoiceTrigger: v.defaultInvoiceTrigger,
        reminders: !!v.reminders,
        reminderBefore: number(v.reminderBefore),
        reminderAfter: number(v.reminderAfter),
        repeatDays: number(v.repeatDays),
        lateFeeEnabled: !!v.lateFeeEnabled,
        graceDays: number(v.graceDays),
        feePercent: v.feePercent === "true",
        feeValue: cents(v.feeValue),
        paymentURL: v.paymentURL,
      });
      await done("Billing policy saved.");
      return;
    case "terms":
      await change("contractTerms", {
        text: v.text,
        version: state.data.contractTerms.version,
      });
      await done("Contract terms saved.");
      return;
    case "invite": {
      const target = state.inviteTarget;
      const result = await api(
        "invite",
        target.admin
          ? {
              adminEmail: v.email,
              adminName: v.adminName.trim(),
              sendEmail: "yes",
            }
          : { id: target.id, sendEmail: "yes" },
      );
      const link =
        location.origin +
        "/dwellingsbydesign/portal/#invite?" +
        new URLSearchParams({ email: v.email, code: result.code });
      await refresh();
      openDialog(
        "Invitation created",
        '<div class="stack"><p>' +
          e(
            result.emailError
              ? "Email not delivered: " + result.emailError
              : "Invitation email sent.",
          ) +
          "</p>" +
          field("Shareable link", "shareLink", link, "text", "readonly") +
          btn("Copy link", "copy-link") +
          "<small>Only share this single-use link with the intended recipient.</small></div>",
      );
      return;
    }
    case "admin-name":
      await change("adminAccess", {
        action: "rename",
        email: v.email,
        name: v.name.trim(),
      });
      await done("Administrator name saved.");
      return;
    case "admin-access":
      await change("adminAccess", state.pending);
      await done("Account access updated.");
      return;
    case "stage":
      await change("stage", {
        id: state.detail,
        revision: get("jobs", state.detail).revision,
        stage: state.pending.stage,
        ...(v.activityNotes !== undefined ? { activityNotes: v.activityNotes } : {}),
      });
      await done("Contract status updated.");
      return;
    case "ready":
      await mutate("ready", state.pending);
      await done("Readiness confirmed.");
      return;
    case "renew":
      await mutate("renew", {});
      await done("Contract renewed.");
      return;
    case "cancel":
      await mutate("cancel", { reason: v.reason, fee: cents(v.fee) });
      await done("Contract cancelled.");
      return;
    case "charge":
      await mutate("charge", {
        category: v.category,
        description: v.description,
        fee: cents(v.fee),
      });
      await done("Additional charge recorded.");
      return;
    case "issue":
      await api("portal-issue", {
        id: state.pending.id,
        revision: state.pending.revision,
        email: state.pending.email,
        emailNoticeID: state.pending.emailNoticeID,
        resend: state.pending.status !== "Draft",
        invoiceNote: v.invoiceNote.trim(),
        sendEarly: !!v.sendEarly,
      });
      await done("Invoice email queued.");
      return;
    case "payment": {
      const amount = cents(v.amount);
      if (
        !Number.isSafeInteger(amount) ||
        amount < 1 ||
        amount > balance(state.pending)
      )
        throw new Error("Enter an amount up to the outstanding balance.");
      await change("issue", {
        id: state.pending.id,
        revision: state.pending.revision,
        status: "Payment",
        amount,
        paymentMethod: v.paymentMethod,
        checkNumber: v.paymentMethod === "Check" ? v.checkNumber.trim() : null,
      });
      await done("Payment recorded.");
      return;
    }
    case "cancel-invoice":
      await change("issue", {
        id: state.pending.id,
        revision: state.pending.revision,
        status: "Cancelled",
      });
      await done("Invoice cancelled.");
      return;
    case "sign":
      if (!preview || !signature || !v.accepted)
        throw new Error(
          "Review the PDF, draw your signature and accept the terms.",
        );
      await api("portal-sign", {
        ...preview,
        accepted: true,
        strokes: signature.strokes.filter((s) => s.length > 1),
        signatureAspect: signature.aspect,
      });
      await done("Contract signed and approved.");
      return;
  }
}

// =============================================================================
// 10. LIFECYCLE
// Busy-state wrapper, global click/submit/keydown listeners, background
// refresh on focus/interval, and the start() entry point.
// =============================================================================

async function run(work, button) {
  if (state.busy) return;
  state.busy = true;
  if (button) {
    button.disabled = true;
    if (button.classList.contains("listing-check"))
      button.setAttribute("aria-busy", "true");
  }
  try {
    await work();
  } catch (error) {
    err(error);
  } finally {
    state.busy = false;
    if (button?.isConnected) {
      button.disabled = false;
      button.removeAttribute("aria-busy");
    }
    signState();
  }
}
// Decode failures (for example HEIC in some browsers) must not hide the
// filename or prevent assigning its category and caption.
root.addEventListener("error", event => {
  const image = event.target;
  if (!image.matches?.("[data-baseline-preview]")) return;
  image.hidden = true;
  const fallback = image.parentElement.querySelector(".baseline-preview-fallback");
  if (fallback) fallback.hidden = false;
}, true);
root.addEventListener("invalid", event => {
  let details = event.target.closest("details");
  while (details) { details.open = true; details = details.parentElement.closest("details"); }
}, true);
function setMobileMenu(open) {
  state.mobileNavOpen = open;
  document.querySelector(".sidebar")?.classList.toggle("menu-open", open);
  document.querySelector('[data-action="toggle-menu"]')?.setAttribute("aria-expanded", String(open));
}
root.addEventListener("click", (event) => {
  const button = event.target.closest("[data-action]");
  if (!button) return;
  const { action, id } = button.dataset;
  if (action === "toggle-menu") {
    setMobileMenu(!state.mobileNavOpen);
    return;
  }
  if (action === "copy-link") {
    const input = document.querySelector("[name=shareLink]");
    input.select();
    navigator.clipboard
      .writeText(input.value)
      .then(() => message("Invitation copied."))
      .catch(() => message("Select and copy the invitation link."));
    return;
  }
  run(() => routeClick(action, id), button);
});
root.addEventListener("input", (event) => {
  const payment = event.target.closest('form[data-form="payment"]');
  if (payment) {
    const check = payment.elements.paymentMethod.value === "Check";
    payment.querySelector("[data-check-number]").hidden = !check;
    payment.elements.checkNumber.required = check;
    const remaining =
      balance(state.pending) - cents(payment.elements.amount.value);
    payment.querySelector("[data-remaining]").textContent =
      remaining >= 0
        ? "Remaining balance " + usd(remaining)
        : "Amount exceeds the balance.";
  }
  if (event.target.matches("[data-zillow-link]")) {
    const value = event.target.value;
    if (/[?#\s]/.test(value)) {
      const clean = cleanZillowLink(value);
      if (clean) event.target.value = clean;
    }
  }
  const kind = event.target.dataset.contactFilter;
  if (!kind) return;
  if (kind === "search") state.contactSearch = event.target.value;
  if (kind === "archive") state.contactArchived = event.target.checked;
  const results = document.querySelector("#contact-results"),
    count = document.querySelector("#contact-count");
  if (results && count) {
    const size = filteredContacts().length;
    results.innerHTML = contactsTable();
    count.textContent = size + " " + (size === 1 ? "client" : "clients");
  }
});
root.addEventListener("change", (event) => {
  if (event.target.form?.dataset.form === "customer-preferences" && event.target.name.startsWith("invoice_")) {
    const formEl = event.target.form;
    if (!formEl.elements.namedItem("invoice_customerEmail").checked && !formEl.elements.namedItem("invoice_customerPush").checked) {
      event.target.checked = true;
      message("Choose at least one delivery method for invoices.");
    }
  }
  if (event.target.name === "baselineFiles") baselineFileDetails(event.target);
  if (event.target.name === "kind" && event.target.form?.dataset.form === "booking") {
    const form = event.target.form;
    const other = event.target.value === "Other";
    form.querySelector("[data-other-label]").hidden = !other;
    form.querySelector('[name="label"]').required = other;
    form.querySelector('[name="notifyCustomer"]').checked = !other;
  }
});
root.addEventListener("submit", (event) => {
  event.preventDefault();
  const formEl = event.target;
  if (!formEl.matches("[data-form]")) return;
  run(() => submit(formEl), formEl.querySelector("[type=submit]"));
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !state.busy) {
    if (state.dialog) closeDialog();
    else if (state.mobileNavOpen) {
      setMobileMenu(false);
      document.querySelector('[data-action="toggle-menu"]')?.focus();
    }
  }
});
function backgroundRefresh() {
  if (state.page === "my-settings" && state.data?.customerSettings && !state.busy && !state.dialog && document.visibilityState === "visible") {
    run(() => refreshCustomerNotificationAvailability());
    return;
  }
  if (
    state.data &&
    !state.busy &&
    !state.dialog &&
    document.visibilityState === "visible" &&
    [
      "home",
      "jobs",
      "job",
      "gallery",
      "baseline-gallery",
      "contact",
      "invoices",
      "invoice",
      "calendar",
      "reports",
    ].includes(state.page)
  )
    run(() => refresh());
}
window.addEventListener("focus", backgroundRefresh);
setInterval(backgroundRefresh, 30000);
setInterval(() => {
  if (
    !state.data?.admin ||
    state.page !== "job" ||
    state.dialog ||
    document.hidden
  )
    return;
  const job = get("jobs", state.detail);
  const listing = state.data.listingStatuses?.[state.detail];
  if (
    !job?.location ||
    listing?.manual ||
    !["queued", "running"].includes(listing?.checkState)
  )
    return;
  run(async () => {
    const result = await api("listing", {
      id: job.id,
      address: job.location.address,
      poll: "yes",
    });
    if (!result.listing || state.detail !== job.id || state.page !== "job")
      return;
    state.data.listingStatuses[job.id] = result.listing;
    const panel = document.querySelector("[data-listing-panel]");
    if (panel) panel.innerHTML = listingContents(job);
  });
}, 5000);
window.addEventListener("pagehide", () => {
  revokePhotos();
  releaseBaselinePreviews();
  state.urls.forEach((url) => URL.revokeObjectURL(url));
});
window.addEventListener("pageshow", (event) => {
  if (event.persisted && state.data) run(() => refresh());
});
async function start() {
  try { botSiteKey = (await api("bot-config")).siteKey || null; }
  catch { botConfigFailed = true; }

  try {
    const data = await api("logo");
    if (data.image)
      state.logo =
        "data:image/" +
        (data.image.startsWith("iVBOR") ? "png" : "jpeg") +
        ";base64," +
        data.image;
  } catch {}
  if (state.mode !== "login") {
    render();
    return;
  }
  try {
    await load();
  } catch (error) {
    if (error.status !== 401) state.notice = error.message;
    render();
  }
}
start();

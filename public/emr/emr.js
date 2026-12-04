(() => {
  "use strict";

  const CONFIG = window.EMR_CONFIG || {};
  const SCOPES = [
    "https://www.googleapis.com/auth/drive.file",
    "https://www.googleapis.com/auth/userinfo.email",
    "https://www.googleapis.com/auth/userinfo.profile"
  ].join(" ");
  const AUTH_SESSION_KEY = "prithvi_emr_google_session";
  const ROOT_NAME = "Dr_Prithvi_Private_EMR";
  const app = document.getElementById("app");
  const topbar = document.getElementById("topbar");
  const modalRoot = document.getElementById("modal-root");
  const toastRoot = document.getElementById("toast-root");
  let pendingBridge = null;
  const state = {
    token: "",
    user: null,
    rootFolderId: "",
    patientsFolderId: "",
    indexFileId: "",
    index: [],
    screen: "home",
    patient: null,
    visits: [],
    attachments: [],
    tab: "visits",
    showUpcoming: false,
    query: "",
    locked: false,
    resumeRequired: false,
    installPrompt: null,
    previewUrl: ""
  };
  let tokenClient = null;
  let pendingAuthRequest = null;
  let refreshPromise = null;
  let renewalTimer = null;

  const escapeHtml = (value) => String(value == null ? "" : value)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  const localDate = (date) => {
    const d = date || new Date();
    return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0")].join("-");
  };
  const addDays = (count) => {
    const date = new Date();
    date.setDate(date.getDate() + count);
    return localDate(date);
  };
  const showError = (error) => {
    console.error(error);
    toast(error && error.message ? error.message : "Something went wrong. Please try again.", "error");
  };
  const icon = (name, extra = "") => `<i data-lucide="${escapeHtml(name)}" class="${extra}"></i>`;
  const refreshIcons = () => {
    if (window.lucide) window.lucide.createIcons();
  };
  const toast = (message, type = "success") => {
    const item = document.createElement("div");
    item.className = `toast-enter rounded-xl border px-4 py-3 text-sm font-medium shadow-lg ${type === "error" ? "border-red-200 bg-red-50 text-red-900" : "border-teal-200 bg-white text-slate-800"}`;
    item.textContent = message;
    toastRoot.appendChild(item);
    window.setTimeout(() => item.remove(), 4800);
  };

  function render() {
    if (state.locked) {
      topbar.classList.remove("hidden");
      document.getElementById("settings-button").classList.add("hidden");
      document.getElementById("lock-button").classList.add("hidden");
      app.innerHTML = `<section class="mx-auto grid min-h-[70vh] max-w-md place-items-center">
        <div class="emr-card w-full p-7 text-center sm:p-9">
          <span class="mx-auto mb-4 grid h-14 w-14 place-items-center rounded-2xl bg-slate-100 text-slate-700">${icon("lock-keyhole")}</span>
          <h1 class="text-2xl font-bold">Privacy lock</h1>
          <p class="mt-2 text-sm text-slate-600">Your records are hidden. Enter your 4-digit PIN to continue.</p>
          <form id="unlock-form" class="mt-6 space-y-4">
            <label class="sr-only" for="unlock-pin">4-digit PIN</label>
            <input id="unlock-pin" class="emr-input text-center text-2xl tracking-[.6em]" type="password" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" autocomplete="off" required>
            <button class="emr-btn emr-btn-primary w-full" type="submit">Unlock EMR</button>
          </form>
          <button class="mt-4 text-sm font-semibold text-slate-600 underline" type="button" data-action="sign-out">Sign out</button>
        </div>
      </section>`;
      refreshIcons();
      return;
    }

    if (state.screen === "denied") {
      topbar.classList.add("hidden");
      app.innerHTML = `<section class="mx-auto grid min-h-[75vh] max-w-xl place-items-center">
        <div class="emr-card w-full border-red-200 p-8 text-center sm:p-10">
          <span class="mx-auto mb-5 grid h-14 w-14 place-items-center rounded-2xl bg-red-50 text-red-700">${icon("shield-alert")}</span>
          <h1 class="text-2xl font-bold text-red-900">Access Denied: Authorized Doctor Account Only</h1>
          <p class="mt-3 text-slate-600">This EMR is restricted to the authorized doctor account. The sign-in session has been cleared.</p>
          <button class="emr-btn emr-btn-secondary mt-6" type="button" data-action="return-login">Return to sign in</button>
        </div>
      </section>`;
      refreshIcons();
      return;
    }

    if (!state.token) {
      topbar.classList.add("hidden");
      renderLogin();
      return;
    }

    topbar.classList.remove("hidden");
    document.getElementById("settings-button").classList.remove("hidden");
    document.getElementById("lock-button").classList.remove("hidden");
    const avatar = document.getElementById("doctor-avatar");
    avatar.textContent = state.user && state.user.name
      ? state.user.name.split(/\s+/).slice(0, 2).map((part) => part[0]).join("").toUpperCase()
      : "PS";
    avatar.title = state.user && state.user.email ? state.user.email : "Doctor profile";
    if (state.screen === "detail" && state.patient) renderDetail();
    else renderHome();
    refreshIcons();
    if (state.resumeRequired) showResumeBanner();
  }

  function renderLogin() {
    const missingClientId = !CONFIG.GOOGLE_CLIENT_ID || !CONFIG.GOOGLE_CLIENT_ID.trim();
    app.innerHTML = `<section class="mx-auto grid min-h-[75vh] max-w-2xl place-items-center">
      <div class="emr-card w-full overflow-hidden">
        <div class="bg-teal-800 px-6 py-8 text-white sm:px-10 sm:py-10">
          <div class="flex items-center gap-3">
            <span class="grid h-12 w-12 place-items-center rounded-xl bg-white/15">${icon("brain")}</span>
            <div><p class="text-sm font-semibold text-teal-100">Private clinical workspace</p><h1 class="mt-1 text-2xl font-bold sm:text-3xl">${escapeHtml(CONFIG.CLINIC_NAME || "Prithvi Private EMR")}</h1></div>
          </div>
          <p class="mt-4 text-teal-50">${escapeHtml(CONFIG.DOCTOR_NAME || "Dr. Prithvi Nath Singh")}</p>
        </div>
        <div class="p-6 sm:p-10">
          ${missingClientId ? `<div class="rounded-xl border border-amber-200 bg-amber-50 p-5 text-amber-950">
              <h2 class="flex items-center gap-2 font-bold">${icon("wrench")} Complete Google sign-in setup</h2>
              <p class="mt-2 text-sm leading-6">Add a Google OAuth 2.0 Web application Client ID to <code class="rounded bg-amber-100 px-1.5 py-0.5">public/emr/config.js</code> as the <code>GOOGLE_CLIENT_ID</code> value. In Google Cloud Console, enable the Google Drive API, configure the OAuth consent screen, and add this site's origin to Authorized JavaScript origins. Add the authorized doctor's email to <code>ALLOWED_DOCTOR_EMAIL</code> to enforce doctor-only access.</p>
            </div>` : `<div class="text-center">
              <p class="text-slate-600">Sign in with the personal Google account used for the doctor's private Drive.</p>
              <button id="google-signin" class="emr-btn emr-btn-primary mt-6 w-full sm:w-auto" type="button">${icon("log-in")} Sign in with Google</button>
            </div>`}
          ${state.resumeRequired ? `<div class="mt-4 rounded-lg border border-amber-300 bg-amber-50 p-4 text-left" role="status"><p class="text-sm text-amber-950">Resume the saved doctor session${getSavedSession() ? ` for ${escapeHtml(getSavedSession().email)}` : ""}.</p><button class="emr-btn emr-btn-primary mt-3" data-action="resume-session" type="button">${icon("refresh-cw")} Resume Session</button></div>` : ""}
          <div class="mt-7 flex items-start gap-3 rounded-xl border border-teal-100 bg-teal-50 p-4 text-left">
            <span class="mt-0.5 shrink-0 text-teal-800">${icon("shield-check")}</span>
            <p class="text-sm leading-5 text-teal-950"><strong>Stored Exclusively in Your Personal Google Drive.</strong> Patient data is not sent to this website's server. The app shell does not cache clinical records.</p>
          </div>
          <p class="mt-5 text-center text-xs text-slate-500">Use only on a trusted device. Configure your Google OAuth consent and authorized account before adding real patient data.</p>
        </div>
      </div>
    </section>`;
    refreshIcons();
  }

  function renderHome() {
    const today = localDate();
    const upcoming = state.index.filter((patient) => isUpcoming(patient.nextFollowUpDate, today));
    const filtered = state.index.filter((patient) => {
      const match = `${patient.name || ""} ${patient.phone || ""} ${patient.primaryDiagnosis || ""}`.toLowerCase().includes(state.query.toLowerCase());
      return match && (!state.showUpcoming || isUpcoming(patient.nextFollowUpDate, today));
    });
    app.innerHTML = `<section>
      <div class="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
        <div><p class="text-sm font-semibold text-teal-700">${escapeHtml(state.user && state.user.name ? `Welcome, ${state.user.name}` : "Private clinical workspace")}</p>
          <h1 class="mt-1 text-3xl font-bold tracking-tight text-slate-900">Patient dashboard</h1>
          <p class="mt-2 text-sm text-slate-600">${escapeHtml(state.user ? state.user.email : "")}</p></div>
        <button class="emr-btn emr-btn-primary" data-action="new-patient" type="button">${icon("user-plus")} New Patient</button>
      </div>
      <div class="mt-6 grid gap-3 sm:grid-cols-3">
        ${statCard("Total Patients", state.index.length, "users", "All patient records")}
        ${statCard("Visits This Month", state.monthVisits || 0, "calendar-check", "Across all patients")}
        ${statCard("Due / Upcoming", upcoming.length, "calendar-clock", "Today through 3 days")}
      </div>
      <section class="mt-7">
        <div class="flex flex-col gap-3 sm:flex-row">
          <label class="relative block flex-1">
            <span class="sr-only">Search patients by name, phone, or diagnosis</span>
            <span class="pointer-events-none absolute inset-y-0 left-3 flex items-center text-slate-400">${icon("search")}</span>
            <input id="patient-search" class="emr-input pl-10" type="search" placeholder="Search name, phone, or diagnosis" value="${escapeHtml(state.query)}" autocomplete="off">
          </label>
          <button class="emr-btn ${state.showUpcoming ? "bg-teal-100 text-teal-900" : "emr-btn-secondary"}" data-action="toggle-upcoming" type="button" aria-pressed="${state.showUpcoming}">${icon("calendar-clock")} Upcoming Follow-ups</button>
        </div>
        ${filtered.length ? `<div class="mt-4 grid gap-3 md:grid-cols-2 xl:grid-cols-3">${filtered.map(patientCard).join("")}</div>` :
          `<div class="emr-card mt-4 px-5 py-12 text-center"><span class="mx-auto grid h-12 w-12 place-items-center rounded-xl bg-slate-100 text-slate-500">${icon("users")}</span>
            <h2 class="mt-4 font-bold">${state.index.length ? "No patients match this search" : "No patient records yet"}</h2>
            <p class="mt-1 text-sm text-slate-600">${state.index.length ? "Try another name, phone number, or diagnosis." : "Create a patient record to begin the private EMR."}</p>
            ${state.index.length ? "" : `<button class="emr-btn emr-btn-primary mt-5" data-action="new-patient" type="button">${icon("user-plus")} New Patient</button>`}
          </div>`}
      </section>
    </section>`;
    refreshIcons();
  }

  function statCard(label, value, iconName, caption) {
    return `<article class="emr-card flex items-center gap-4 p-4 sm:p-5"><span class="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-teal-50 text-teal-800">${icon(iconName)}</span>
      <div><p class="text-sm text-slate-600">${label}</p><p class="text-2xl font-bold">${escapeHtml(value)}</p><p class="text-xs text-slate-500">${caption}</p></div></article>`;
  }

  function patientCard(patient) {
    return `<button type="button" class="emr-card w-full p-4 text-left transition hover:border-teal-300 hover:shadow-md" data-action="open-patient" data-folder-id="${escapeHtml(patient.folderId)}">
      <div class="flex items-start justify-between gap-3"><div class="min-w-0"><h2 class="truncate text-lg font-bold">${escapeHtml(patient.name)}</h2>
      <p class="mt-1 text-sm text-slate-600">${escapeHtml(patient.phone)}${patient.age ? ` · ${escapeHtml(patient.age)} yrs` : ""}${patient.sex ? ` · ${escapeHtml(patient.sex)}` : ""}</p></div>
      ${patient.nextFollowUpDate && isUpcoming(patient.nextFollowUpDate) ? `<span class="shrink-0 rounded-full bg-amber-100 px-2.5 py-1 text-xs font-bold text-amber-900">Follow-up due</span>` : ""}</div>
      <p class="mt-3 line-clamp-2 min-h-5 text-sm text-slate-700">${escapeHtml(patient.primaryDiagnosis || "Diagnosis not recorded")}</p>
      <p class="mt-3 flex items-center gap-1 text-xs text-slate-500">${icon("calendar-days")} Last visit: ${escapeHtml(patient.lastVisitDate || "Not recorded")}</p>
    </button>`;
  }

  function isUpcoming(date, today = localDate()) {
    if (!date) return false;
    const candidate = new Date(`${date}T00:00:00`);
    const start = new Date(`${today}T00:00:00`);
    const diff = Math.round((candidate - start) / 86400000);
    return diff >= 0 && diff <= 3;
  }

  function renderDetail() {
    const patient = state.patient;
    app.innerHTML = `<section>
      <button class="mb-4 inline-flex min-h-11 items-center gap-2 text-sm font-semibold text-slate-600 hover:text-teal-800" type="button" data-action="back-home">${icon("arrow-left")} All patients</button>
      <article class="emr-card p-5 sm:p-7">
        <div class="flex flex-col justify-between gap-5 lg:flex-row lg:items-start">
          <div class="min-w-0">
            <div class="flex flex-wrap items-center gap-2"><h1 class="text-2xl font-bold sm:text-3xl">${escapeHtml(patient.name)}</h1>
              ${patient.primaryDiagnosis ? `<span class="rounded-full bg-teal-50 px-3 py-1 text-sm font-semibold text-teal-900">${escapeHtml(patient.primaryDiagnosis)}</span>` : ""}
            </div>
            <p class="mt-2 text-slate-600">${patient.age ? `${escapeHtml(patient.age)} years` : "Age not recorded"}${patient.sex ? ` · ${escapeHtml(patient.sex)}` : ""} <span class="mx-1">·</span> ${escapeHtml(patient.phone)}</p>
            ${patient.address ? `<p class="mt-1 text-sm text-slate-500">${escapeHtml(patient.address)}</p>` : ""}
            ${patient.bloodGroup ? `<p class="mt-1 text-sm text-slate-500">Blood group: ${escapeHtml(patient.bloodGroup)}</p>` : ""}
          </div>
          <div class="flex flex-wrap gap-2">
            <a class="emr-btn emr-btn-secondary no-underline" href="tel:${escapeHtml(patient.phone)}">${icon("phone")} Call</a>
            <a class="emr-btn emr-btn-secondary no-underline" href="https://wa.me/91${escapeHtml(patient.phone)}" target="_blank" rel="noopener noreferrer">${icon("message-circle")} WhatsApp</a>
            <button class="emr-btn emr-btn-secondary" data-action="edit-patient" type="button">${icon("user-round-pen")} Edit Patient</button>
            <button class="emr-btn emr-btn-danger" data-action="delete-patient" type="button">${icon("trash-2")} Delete Patient</button>
            <button class="emr-btn emr-btn-primary" data-action="create-rx" type="button">${icon("file-plus-2")} Create Digital Rx</button>
          </div>
        </div>
        ${patient.allergies ? `<div class="mt-5 flex items-start gap-3 rounded-xl border border-amber-300 bg-amber-50 p-4 text-amber-950">${icon("triangle-alert")}<div><p class="font-bold">Allergies / Red Flags</p><p class="mt-1 whitespace-pre-wrap text-sm">${escapeHtml(patient.allergies)}</p></div></div>` : ""}
      </article>
      <div class="hide-scrollbar mt-5 flex overflow-x-auto border-b border-slate-200" role="tablist" aria-label="Patient record sections">
        ${tabButton("visits", "Clinical Visits & Notes", "notebook-pen")}
        ${tabButton("attachments", "Prescriptions & Reports", "files")}
        ${tabButton("summary", "Clinical Summary", "clipboard-list")}
      </div>
      <section class="mt-5">${state.tab === "visits" ? renderVisits() : state.tab === "attachments" ? renderAttachments() : renderClinicalSummary()}</section>
    </section>`;
    refreshIcons();
  }

  function tabButton(key, label, iconName) {
    return `<button class="emr-tab flex min-h-12 items-center gap-2 px-4 text-sm text-slate-600" role="tab" aria-selected="${state.tab === key}" data-action="select-tab" data-tab="${key}" type="button">${icon(iconName)} ${label}</button>`;
  }

  function renderVisits() {
    const sorted = [...state.visits].sort((a, b) => String(b.visitDate || "").localeCompare(String(a.visitDate || "")));
    return `<div class="flex flex-col justify-between gap-3 sm:flex-row sm:items-center"><div><h2 class="text-xl font-bold">Clinical visits & private notes</h2><p class="mt-1 text-sm text-slate-600">Confidential clinical information stored in this patient's private Drive folder.</p></div>
      <button class="emr-btn emr-btn-primary" data-action="new-visit" type="button">${icon("plus")} Add Visit / Clinical Note</button></div>
      ${sorted.length ? `<div class="mt-4 space-y-3">${sorted.map(visitCard).join("")}</div>` : `<div class="emr-card mt-4 p-8 text-center"><p class="font-semibold">No visits recorded yet</p><p class="mt-1 text-sm text-slate-600">Add a clinical visit or private note to begin the timeline.</p></div>`}`;
  }

  function visitCard(visit) {
    const vitals = visit.vitals || {};
    return `<article class="emr-card p-5">
      <div class="flex flex-col justify-between gap-3 sm:flex-row sm:items-start"><div>
        <div class="flex flex-wrap items-center gap-2"><h3 class="font-bold">${escapeHtml(visit.visitDate || "Date not recorded")}</h3><span class="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-semibold text-slate-700">${escapeHtml(visit.visitMode || "Visit")}</span></div>
        ${visit.chiefComplaints ? `<p class="mt-2 text-sm"><strong>Chief complaints:</strong> ${escapeHtml(visit.chiefComplaints)}</p>` : ""}
      </div><div class="flex gap-2">
        <button class="emr-btn emr-btn-secondary min-h-10 px-3 text-sm" data-action="edit-visit" data-id="${escapeHtml(visit.id)}" type="button">${icon("pencil")} Edit</button>
        <button class="emr-btn emr-btn-danger min-h-10 px-3 text-sm" data-action="delete-visit" data-id="${escapeHtml(visit.id)}" type="button" aria-label="Delete visit">${icon("trash-2")}</button>
      </div></div>
      ${visit.privateClinicalNotes ? `<div class="mt-4 rounded-lg bg-slate-50 p-4"><p class="text-xs font-bold uppercase tracking-wide text-slate-500">Confidential psychiatric & clinical notes</p><p class="mt-2 whitespace-pre-wrap text-sm leading-6 text-slate-800">${escapeHtml(visit.privateClinicalNotes)}</p></div>` : ""}
      <div class="mt-4 grid gap-2 text-sm sm:grid-cols-2 lg:grid-cols-4">
        ${vitals.bp ? `<p><span class="text-slate-500">BP:</span> ${escapeHtml(vitals.bp)}</p>` : ""}
        ${vitals.pr ? `<p><span class="text-slate-500">PR:</span> ${escapeHtml(vitals.pr)}</p>` : ""}
        ${vitals.temp ? `<p><span class="text-slate-500">Temp:</span> ${escapeHtml(vitals.temp)}</p>` : ""}
        ${vitals.weight ? `<p><span class="text-slate-500">Weight:</span> ${escapeHtml(vitals.weight)}</p>` : ""}
      </div>
      ${visit.diagnosis ? `<p class="mt-3 text-sm"><strong>Diagnosis:</strong> ${escapeHtml(visit.diagnosis)}</p>` : ""}
      ${visit.medicinesSummary ? `<p class="mt-2 whitespace-pre-wrap text-sm"><strong>Medicines:</strong> ${escapeHtml(visit.medicinesSummary)}</p>` : ""}
      ${visit.followUpDate ? `<p class="mt-3 flex items-center gap-2 text-sm font-semibold text-teal-800">${icon("calendar-clock")} Follow-up: ${escapeHtml(visit.followUpDate)}</p>` : ""}
    </article>`;
  }

  function renderAttachments() {
    return `<div class="flex flex-col justify-between gap-3 sm:flex-row sm:items-center"><div><h2 class="text-xl font-bold">Prescriptions & reports</h2><p class="mt-1 text-sm text-slate-600">Files are uploaded to this patient's private Drive attachments folder.</p></div>
      <div class="flex flex-wrap gap-2">
        <label class="emr-btn emr-btn-secondary cursor-pointer">${icon("camera")} Snap Offline Rx (Camera)<input class="sr-only" data-file-upload type="file" accept="image/*" capture="environment"></label>
        <label class="emr-btn emr-btn-primary cursor-pointer">${icon("file-up")} Upload PDF / Lab Report<input class="sr-only" data-file-upload type="file" accept=".pdf,image/*"></label>
      </div></div>
      ${state.attachments.length ? `<div class="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">${state.attachments.map(attachmentCard).join("")}</div>` : `<div class="emr-card mt-4 p-8 text-center"><span class="mx-auto grid h-12 w-12 place-items-center rounded-xl bg-slate-100 text-slate-500">${icon("files")}</span><p class="mt-3 font-semibold">No files uploaded</p><p class="mt-1 text-sm text-slate-600">Capture an offline prescription or upload a PDF or image report.</p></div>`}
      <p class="mt-3 text-xs text-slate-500">Upload one file at a time. Avoid uploading files from untrusted sources.</p>`;
  }

  function attachmentCard(file) {
    const isPdf = file.mimeType === "application/pdf" || /\.pdf$/i.test(file.name || "");
    const isImage = (file.mimeType || "").startsWith("image/");
    const fileIcon = isPdf ? "file-text" : isImage ? "image" : "file-code-2";
    const date = file.modifiedTime ? new Date(file.modifiedTime).toLocaleDateString() : "Date unavailable";
    return `<article class="emr-card p-4">
      <button class="flex min-h-14 w-full items-center gap-3 text-left" data-action="preview-file" data-id="${escapeHtml(file.id)}" type="button">
        <span class="grid h-11 w-11 shrink-0 place-items-center rounded-xl ${isPdf ? "bg-red-50 text-red-700" : "bg-teal-50 text-teal-800"}">${icon(fileIcon)}</span>
        <span class="min-w-0 flex-1"><span class="block truncate font-semibold">${escapeHtml(file.name)}</span><span class="mt-1 block text-xs text-slate-500">${escapeHtml(date)}</span></span>
      </button>
      <div class="mt-3 flex items-center justify-between gap-2 border-t border-slate-100 pt-3">
        ${file.webViewLink ? `<a class="inline-flex min-h-10 items-center gap-1 text-sm font-semibold text-teal-800 underline" href="${escapeHtml(file.webViewLink)}" target="_blank" rel="noopener noreferrer">${icon("external-link")} Open in Drive</a>` : `<span class="text-xs text-slate-500">Drive preview available</span>`}
        <button class="emr-btn emr-btn-danger min-h-10 px-3 text-sm" data-action="delete-file" data-id="${escapeHtml(file.id)}" type="button">${icon("trash-2")} Delete</button>
      </div></article>`;
  }

  function renderClinicalSummary() {
    const latestVisit = [...state.visits].sort((a, b) => String(b.visitDate || "").localeCompare(String(a.visitDate || "")))[0];
    const vitals = latestVisit && latestVisit.vitals ? latestVisit.vitals : {};
    return `<div class="flex flex-col justify-between gap-3 sm:flex-row sm:items-center"><div><h2 class="text-xl font-bold">Clinical summary</h2><p class="mt-1 text-sm text-slate-600">Concise, printable overview for this patient's record.</p></div>
      <div class="no-print flex gap-2"><button class="emr-btn emr-btn-secondary" data-action="copy-summary" type="button">${icon("copy")} Copy Summary</button><button class="emr-btn emr-btn-primary" data-action="print-summary" type="button">${icon("printer")} Print</button></div></div>
      <article id="clinical-summary" class="emr-card mt-4 space-y-5 p-5 sm:p-8">
        <header class="border-b border-slate-200 pb-4"><p class="text-xs font-bold uppercase tracking-wider text-teal-800">${escapeHtml(CONFIG.CLINIC_NAME || "Prithvi Private EMR")}</p><h3 class="mt-2 text-2xl font-bold">${escapeHtml(state.patient.name)}</h3><p class="mt-1 text-sm text-slate-600">${escapeHtml(state.patient.age || "Age not recorded")} ${state.patient.age ? "years" : ""}${state.patient.sex ? ` · ${escapeHtml(state.patient.sex)}` : ""} · ${escapeHtml(state.patient.phone)}</p>
          <p class="mt-1 text-sm text-slate-600">${escapeHtml(state.patient.address || "Address not recorded")}${state.patient.bloodGroup ? ` · Blood group: ${escapeHtml(state.patient.bloodGroup)}` : ""}</p></header>
        <section><h4 class="font-bold">Primary diagnosis</h4><p class="mt-1 text-sm">${escapeHtml(state.patient.primaryDiagnosis || "Not recorded")}</p></section>
        <section><h4 class="font-bold text-amber-900">Allergies / red flags</h4><p class="mt-1 whitespace-pre-wrap text-sm">${escapeHtml(state.patient.allergies || "None recorded")}</p></section>
        <section><h4 class="font-bold">Latest vitals${latestVisit ? ` · ${escapeHtml(latestVisit.visitDate)}` : ""}</h4>
          <div class="mt-2 grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">${summaryVital("BP", vitals.bp)}${summaryVital("Pulse", vitals.pr)}${summaryVital("Temperature", vitals.temp)}${summaryVital("Weight", vitals.weight)}</div></section>
        <section><h4 class="font-bold">Recent visits</h4>${state.visits.length ? `<div class="mt-2 space-y-3">${[...state.visits].sort((a, b) => String(b.visitDate || "").localeCompare(String(a.visitDate || ""))).slice(0, 5).map((visit) => `<div class="border-l-2 border-teal-600 pl-3"><p class="text-sm font-semibold">${escapeHtml(visit.visitDate)}${visit.diagnosis ? ` · ${escapeHtml(visit.diagnosis)}` : ""}</p><p class="mt-1 whitespace-pre-wrap text-sm text-slate-600">${escapeHtml(visit.chiefComplaints || visit.privateClinicalNotes || "No visit notes")}</p></div>`).join("")}</div>` : `<p class="mt-1 text-sm text-slate-600">No visits recorded.</p>`}</section>
      </article>`;
  }

  function summaryVital(label, value) {
    return `<div class="rounded-lg bg-slate-50 p-3"><p class="text-xs text-slate-500">${label}</p><p class="mt-1 font-semibold">${escapeHtml(value || "—")}</p></div>`;
  }

  function summaryText() {
    const patient = state.patient;
    const latest = [...state.visits].sort((a, b) => String(b.visitDate || "").localeCompare(String(a.visitDate || "")))[0];
    const v = latest && latest.vitals ? latest.vitals : {};
    const recent = [...state.visits].sort((a, b) => String(b.visitDate || "").localeCompare(String(a.visitDate || ""))).slice(0, 5);
    return [
      CONFIG.CLINIC_NAME || "Prithvi Private EMR",
      `Patient: ${patient.name}`,
      `Age/Sex: ${patient.age || "Not recorded"}${patient.sex ? ` / ${patient.sex}` : ""}`,
      `Phone: ${patient.phone}`,
      `Address: ${patient.address || "Not recorded"}`,
      `Blood group: ${patient.bloodGroup || "Not recorded"}`,
      `Primary diagnosis: ${patient.primaryDiagnosis || "Not recorded"}`,
      `Allergies / red flags: ${patient.allergies || "None recorded"}`,
      `Latest vitals${latest ? ` (${latest.visitDate})` : ""}: BP ${v.bp || "—"}, PR ${v.pr || "—"}, Temp ${v.temp || "—"}, Weight ${v.weight || "—"}`,
      "Recent visits:",
      ...(recent.length ? recent.map((visit) => `- ${visit.visitDate}: ${visit.diagnosis || visit.chiefComplaints || "Visit recorded"}`) : ["- None recorded"])
    ].join("\n");
  }

  function renderModal(title, content, wide = false) {
    modalRoot.innerHTML = `<div class="modal-backdrop" data-action="backdrop-close"><section class="modal-panel ${wide ? "max-w-3xl" : ""}" role="dialog" aria-modal="true" aria-labelledby="modal-title">
      <header class="sticky top-0 z-10 flex items-center justify-between gap-3 border-b border-slate-200 bg-white px-5 py-4"><h2 id="modal-title" class="text-xl font-bold">${title}</h2><button class="grid h-10 w-10 place-items-center rounded-lg text-slate-500 hover:bg-slate-100" data-action="close-modal" type="button" aria-label="Close dialog">${icon("x")}</button></header>
      <div class="p-5 sm:p-6">${content}</div></section></div>`;
    refreshIcons();
    const focusable = modalRoot.querySelector("input, textarea, select, button");
    if (focusable) focusable.focus();
  }

  function patientForm(patient = null, editing = Boolean(patient)) {
    renderModal(editing ? "Edit Patient" : "New Patient", `<form id="patient-form" class="space-y-4" data-editing="${editing}">
      <div><label class="emr-label" for="p-name">Full Name <span class="text-red-700">*</span></label><input id="p-name" name="name" class="emr-input" required maxlength="120" value="${escapeHtml(patient && patient.name)}"></div>
      <div class="grid gap-4 sm:grid-cols-2"><div><label class="emr-label" for="p-phone">Phone <span class="text-red-700">*</span></label><input id="p-phone" name="phone" class="emr-input" type="tel" inputmode="tel" autocomplete="tel" required value="${escapeHtml(patient && patient.phone)}" placeholder="10-digit mobile number">
        <div id="existing-patient-banner" class="existing-patient-banner mt-3 hidden" role="status"><p class="text-sm font-semibold">Patient already exists in EMR</p><button id="open-existing-patient" class="emr-btn emr-btn-secondary mt-2 min-h-10 px-3 text-sm" type="button" data-action="open-existing-patient">Open Existing Record</button></div>
      </div>
        <div><label class="emr-label" for="p-age">Age</label><input id="p-age" name="age" class="emr-input" type="number" min="0" max="120" value="${escapeHtml(patient && patient.age)}"></div>
        <div><label class="emr-label" for="p-sex">Sex</label><select id="p-sex" name="sex" class="emr-input"><option value="">Not specified</option>${["M", "F", "Other"].map((sex) => `<option value="${sex}" ${patient && patient.sex === sex ? "selected" : ""}>${sex === "M" ? "Male" : sex === "F" ? "Female" : "Other"}</option>`).join("")}</select></div>
        <div><label class="emr-label" for="p-blood">Blood Group</label><input id="p-blood" name="bloodGroup" class="emr-input" maxlength="8" value="${escapeHtml(patient && patient.bloodGroup)}" placeholder="e.g. O+"></div></div>
      <div><label class="emr-label" for="p-address">Address / City</label><textarea id="p-address" name="address" class="emr-input" rows="2" maxlength="500">${escapeHtml(patient && patient.address)}</textarea></div>
      <div><label class="emr-label" for="p-allergies">Allergies / Red Flags</label><textarea id="p-allergies" name="allergies" class="emr-input" rows="2" maxlength="2000">${escapeHtml(patient && patient.allergies)}</textarea></div>
      <div><label class="emr-label" for="p-diagnosis">Primary Diagnosis</label><input id="p-diagnosis" name="primaryDiagnosis" class="emr-input" maxlength="300" value="${escapeHtml(patient && patient.primaryDiagnosis)}"></div>
      <div class="flex flex-col-reverse justify-end gap-2 border-t border-slate-100 pt-4 sm:flex-row"><button class="emr-btn emr-btn-secondary" data-action="close-modal" type="button">Cancel</button><button class="emr-btn emr-btn-primary" type="submit">${editing ? "Save Changes" : "Create Patient Record"}</button></div>
    </form>`);
    const form = document.getElementById("patient-form");
    const phone = form.elements.namedItem("phone");
    const current = state.index.find((item) => normalizePhone(item.phone) === normalizePhone(phone.value));
    if (!editing && current) showExistingPatient(current);
  }

  function showExistingPatient(patient) {
    const banner = document.getElementById("existing-patient-banner");
    const button = document.getElementById("open-existing-patient");
    const submit = document.querySelector("#patient-form button[type='submit']");
    if (!banner || !button || !submit) return;
    banner.classList.remove("hidden");
    button.dataset.folderId = patient.folderId;
    submit.disabled = true;
    submit.title = "Open the existing patient record instead of creating a duplicate.";
  }

  function visitForm(visit = null, editing = Boolean(visit)) {
    const vitals = visit && visit.vitals ? visit.vitals : {};
    renderModal(editing ? "Edit Clinical Visit" : "Add Visit / Clinical Note", `<form id="visit-form" class="space-y-4">
      <div class="grid gap-4 sm:grid-cols-2"><div><label class="emr-label" for="v-date">Visit Date</label><input id="v-date" name="visitDate" class="emr-input" type="date" required value="${escapeHtml(visit && visit.visitDate || localDate())}"></div>
        <div><label class="emr-label" for="v-mode">Visit Mode</label><select id="v-mode" name="visitMode" class="emr-input"><option ${!visit || visit.visitMode === "In-clinic" ? "selected" : ""}>In-clinic</option><option ${visit && visit.visitMode === "Online" ? "selected" : ""}>Online</option></select></div></div>
      <div><label class="emr-label" for="v-complaints">Chief Complaints</label><textarea id="v-complaints" name="chiefComplaints" class="emr-input" rows="2" maxlength="3000">${escapeHtml(visit && visit.chiefComplaints)}</textarea></div>
      <div><label class="emr-label" for="v-notes">Confidential Psychiatric & Clinical Notes</label><textarea id="v-notes" name="privateClinicalNotes" class="emr-input" rows="6" maxlength="12000" placeholder="Private clinical observations, assessment, and plan...">${escapeHtml(visit && visit.privateClinicalNotes)}</textarea></div>
      <fieldset><legend class="emr-label">Vitals</legend><div class="grid grid-cols-2 gap-3 sm:grid-cols-4">
        ${vitalInput("BP", "bp", vitals.bp, "mmHg")}${vitalInput("PR", "pr", vitals.pr, "bpm")}${vitalInput("Temp", "temp", vitals.temp, "°C")}${vitalInput("Weight", "weight", vitals.weight, "kg")}</div></fieldset>
      <div><label class="emr-label" for="v-diagnosis">Diagnosis</label><input id="v-diagnosis" name="diagnosis" class="emr-input" maxlength="500" value="${escapeHtml(visit && visit.diagnosis)}"></div>
      <div><label class="emr-label" for="v-medicines">Prescribed Medicines Summary</label><textarea id="v-medicines" name="medicinesSummary" class="emr-input" rows="3" maxlength="4000">${escapeHtml(visit && visit.medicinesSummary)}</textarea></div>
      <div><label class="emr-label" for="v-followup">Follow-up Date</label><div class="mb-2 flex flex-wrap gap-2">
        <button class="emr-btn emr-btn-secondary min-h-10 px-3 text-sm" type="button" data-followup-days="7">+7 Days</button>
        <button class="emr-btn emr-btn-secondary min-h-10 px-3 text-sm" type="button" data-followup-days="15">+15 Days</button>
        <button class="emr-btn emr-btn-secondary min-h-10 px-3 text-sm" type="button" data-followup-days="30">+1 Month</button></div>
        <input id="v-followup" name="followUpDate" class="emr-input" type="date" value="${escapeHtml(visit && visit.followUpDate)}"></div>
      <div class="flex flex-col-reverse justify-end gap-2 border-t border-slate-100 pt-4 sm:flex-row"><button class="emr-btn emr-btn-secondary" data-action="close-modal" type="button">Cancel</button><button class="emr-btn emr-btn-primary" type="submit">${editing ? "Save Visit" : "Save Visit Note"}</button></div>
    </form>`, true);
  }

  function vitalInput(label, name, value, unit) {
    return `<div><label class="emr-label" for="v-${name}">${label} <span class="font-normal text-slate-500">(${unit})</span></label><input id="v-${name}" name="vital_${name}" class="emr-input" maxlength="30" value="${escapeHtml(value)}"></div>`;
  }

  function renderSettings() {
    const pinSet = Boolean(localStorage.getItem("prithvi_emr_pin_hash"));
    renderModal("Privacy & Drive Settings", `<div class="space-y-5">
      <div class="rounded-xl border border-teal-100 bg-teal-50 p-4"><p class="font-semibold text-teal-950">Signed in as ${escapeHtml(state.user && state.user.email)}</p><p class="mt-1 text-sm text-teal-900">Patient records and attachments are stored in this account's Google Drive.</p></div>
      <section><h3 class="font-bold">Quick Privacy Lock PIN</h3><p class="mt-1 text-sm text-slate-600">${pinSet ? "A PIN is configured on this device." : "Optional. Set a 4-digit PIN saved on this device."}</p>
        <form id="pin-form" class="mt-3 flex flex-col gap-2 sm:flex-row"><input class="emr-input sm:max-w-xs" type="password" name="pin" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" autocomplete="new-password" placeholder="New 4-digit PIN" required>
          <button class="emr-btn emr-btn-secondary" type="submit">${pinSet ? "Change PIN" : "Set PIN"}</button>
          ${pinSet ? `<button class="emr-btn emr-btn-danger" data-action="remove-pin" type="button">Remove PIN</button>` : ""}</form></section>
      <section class="border-t border-slate-200 pt-4"><h3 class="font-bold">Drive index</h3><p class="mt-1 text-sm text-slate-600">Rebuild the master patient index by reading patient folders in the app's Drive workspace.</p><button class="emr-btn emr-btn-secondary mt-3" data-action="rebuild-index" type="button">${icon("refresh-cw")} Rebuild Index from Drive</button></section>
      <section class="border-t border-red-200 pt-4"><h3 class="font-bold text-red-900">Destructive actions</h3><p class="mt-1 text-sm text-slate-600">Move every patient folder in this EMR to Google Drive trash and clear the patient index.</p><button class="emr-btn emr-btn-danger mt-3" data-action="reset-emr-data" type="button">${icon("trash-2")} Reset / Clear All EMR Data</button></section>
      <section class="border-t border-slate-200 pt-4"><button class="emr-btn emr-btn-secondary" data-action="sign-out" type="button">${icon("log-out")} Sign out</button></section>
    </div>`);
  }

  function setBusy(form, busy, label) {
    const button = form.querySelector('button[type="submit"]');
    if (!button) return;
    if (busy) {
      button.dataset.originalText = button.textContent;
      button.disabled = true;
      button.innerHTML = `<span class="inline-flex items-center gap-2">${icon("loader-circle")} ${escapeHtml(label)}</span>`;
      refreshIcons();
    } else {
      button.disabled = false;
      if (button.dataset.originalText) button.textContent = button.dataset.originalText;
    }
  }

  function normalizePhone(value) {
    const digits = String(value || "").replace(/\D/g, "");
    return digits.length >= 10 ? digits.slice(-10) : digits;
  }

  function patientForPhone(phone) {
    return state.index.find((patient) => normalizePhone(patient.phone) === phone) || null;
  }

  async function createDrivePatientRecord(data, phone) {
    const name = String(data.name || "").trim();
    if (!name || !/^\d{10}$/.test(phone)) throw new Error("A patient name and valid 10-digit phone number are required.");
    const folderName = `${phone}_${name.replace(/[^a-zA-Z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 80) || "Patient"}`;
    const folder = await createFolder(folderName, state.patientsFolderId);
    await createFolder("attachments", folder.id);
    const now = new Date().toISOString();
    const patient = {
      id: folder.id,
      folderId: folder.id,
      name,
      phone,
      age: data.age || "",
      sex: data.sex || "",
      address: data.address || "",
      bloodGroup: data.bloodGroup || "",
      allergies: data.allergies || "",
      primaryDiagnosis: data.primaryDiagnosis || "",
      createdAt: now,
      updatedAt: now
    };
    await createJsonFile("patient.json", patient, folder.id);
    await createJsonFile("visits.json", [], folder.id);
    await saveIndexEntry({
      folderId: folder.id,
      name: patient.name,
      phone,
      age: patient.age,
      sex: patient.sex,
      primaryDiagnosis: patient.primaryDiagnosis,
      lastVisitDate: "",
      nextFollowUpDate: ""
    });
    return patient;
  }

  function medicineSummary(medicines, advice) {
    const lines = (Array.isArray(medicines) ? medicines : []).map((medicine, index) => {
      const name = String(medicine.name || "").trim();
      if (!name) return "";
      return `${index + 1}. ${name} — ${medicine.dose || "—"} | ${medicine.timing || "—"} | ${medicine.duration || "—"}`;
    }).filter(Boolean);
    if (advice) lines.push(`Advice: ${advice}`);
    return lines.join("\n");
  }

  function clinicalRxHtml(patient, payload, visit, summary) {
    const medicines = (Array.isArray(payload.medicines) ? payload.medicines : []).map((medicine, index) =>
      `<tr><td>${index + 1}. ${escapeHtml(medicine.name || "")}</td><td>${escapeHtml(medicine.dose || "—")}</td><td>${escapeHtml(medicine.timing || "—")}</td><td>${escapeHtml(medicine.duration || "—")}</td></tr>`
    ).join("");
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Prescription - ${escapeHtml(patient.name)}</title><style>
      *{box-sizing:border-box}body{margin:0;padding:32px;background:#f1f5f9;color:#0f172a;font:15px/1.55 Arial,sans-serif}.sheet{max-width:780px;margin:auto;padding:36px;background:#fff;border:1px solid #cbd5e1;border-radius:16px}.head{border-bottom:2px solid #0f766e;padding-bottom:18px}.clinic{color:#0f766e;font-size:12px;font-weight:bold;letter-spacing:2px}.doctor{margin:5px 0;font-size:24px}.muted{color:#475569}.section{margin-top:22px}.section h2{margin:0 0 8px;font-size:16px}.grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:7px 20px}.vitals{padding:12px;background:#f8fafc;border-radius:8px}table{width:100%;border-collapse:collapse}th,td{text-align:left;border-bottom:1px solid #e2e8f0;padding:9px 6px;font-size:14px}.advice{white-space:pre-wrap}@media print{body{padding:0;background:#fff}.sheet{border:0;border-radius:0;max-width:none;padding:20px}}</style></head>
      <body><main class="sheet"><header class="head"><div class="clinic">NEURO-PSYCHIATRY CLINIC · GORAKHPUR</div><h1 class="doctor">Dr. Prithvi Nath Singh</h1><div class="muted">Consultant Neuropsychiatrist · Private clinical prescription</div></header>
      <section class="section"><h2>Patient Details</h2><div class="grid"><div><b>Name:</b> ${escapeHtml(patient.name)}</div><div><b>Phone:</b> ${escapeHtml(patient.phone)}</div><div><b>Age / Sex:</b> ${escapeHtml(patient.age || "—")} / ${escapeHtml(patient.sex || "—")}</div><div><b>Date:</b> ${escapeHtml(visit.visitDate)}</div><div><b>Address:</b> ${escapeHtml(patient.address || "—")}</div><div><b>Patient No.:</b> ${escapeHtml(payload.patientNo || "—")}</div></div></section>
      <section class="section"><h2>Vitals</h2><div class="vitals">BP: ${escapeHtml(visit.vitals.bp || "—")} &nbsp; · &nbsp; PR: ${escapeHtml(visit.vitals.pr || "—")} &nbsp; · &nbsp; Temp: ${escapeHtml(visit.vitals.temp || "—")}</div></section>
      <section class="section"><h2>Chief Complaints / Diagnosis</h2><div>${escapeHtml(visit.chiefComplaints || "—")}</div></section>
      <section class="section"><h2>Medicines</h2>${medicines ? `<table><thead><tr><th>Medicine</th><th>Dose</th><th>Timing</th><th>Duration</th></tr></thead><tbody>${medicines}</tbody></table>` : `<p class="muted">No medicines listed.</p>`}</section>
      ${payload.advice ? `<section class="section"><h2>Advice</h2><div class="advice">${escapeHtml(payload.advice)}</div></section>` : ""}
      ${visit.followUpDate ? `<section class="section"><h2>Next Follow-up</h2><div>${escapeHtml(visit.followUpDate)}</div></section>` : ""}
      <section class="section"><h2>Prescription Summary</h2><div class="advice">${escapeHtml(summary || "—")}</div></section>
      <footer class="section muted">Please do not change or stop medicines without consulting your doctor.</footer></main></body></html>`;
  }

  async function importOnlinePrescription(payload) {
    const phone = normalizePhone(payload.phone);
    if (!/^\d{10}$/.test(phone)) throw new Error("Online prescription import requires a valid 10-digit phone number.");
    if (!String(payload.name || "").trim()) throw new Error("Online prescription import requires a patient name.");

    const existing = patientForPhone(phone);
    let patient;
    let visits;
    if (existing) {
      const patientFile = await getChildFile(existing.folderId, "patient.json");
      const visitsFile = await getChildFile(existing.folderId, "visits.json");
      if (!patientFile || !visitsFile) throw new Error("Existing patient's Drive data files are missing.");
      patient = await readJsonFile(patientFile.id);
      visits = await readJsonFile(visitsFile.id);
      if (!Array.isArray(visits)) throw new Error("Existing patient's visits.json is not a valid visit list.");
      patient.folderId = existing.folderId;
    } else {
      patient = await createDrivePatientRecord({
        name: payload.name,
        age: payload.age,
        sex: payload.sex,
        address: payload.address,
        primaryDiagnosis: payload.complaints
      }, phone);
      visits = [];
    }

    patient.age = patient.age || payload.age || "";
    patient.sex = patient.sex || payload.sex || "";
    patient.address = patient.address || payload.address || "";
    patient.primaryDiagnosis = patient.primaryDiagnosis || payload.complaints || "";
    const date = /^\d{4}-\d{2}-\d{2}$/.test(String(payload.date || "")) ? payload.date : localDate();
    const medicines = Array.isArray(payload.medicines) ? payload.medicines : [];
    const summary = medicineSummary(medicines, payload.advice);
    const now = new Date().toISOString();
    const visit = {
      id: crypto.randomUUID(),
      visitDate: date,
      visitMode: "Online",
      chiefComplaints: payload.complaints || "",
      privateClinicalNotes: "",
      vitals: { bp: payload.bp || "", pr: payload.pr || "", temp: payload.temp || "", weight: "" },
      diagnosis: payload.complaints || "",
      medicinesSummary: summary,
      followUpDate: payload.followUpDate || "",
      createdAt: now
    };
    visits = [...visits, visit];
    patient.updatedAt = now;
    const visitsFile = await getChildFile(patient.folderId, "visits.json");
    if (!visitsFile) throw new Error("Could not find visits.json for this patient.");
    await updateJsonFile(visitsFile.id, visits);
    state.patient = patient;
    state.visits = visits;
    await updatePatientFiles(patient);

    const attachmentFolder = await findOrCreateFolder("attachments", patient.folderId);
    const safeName = patient.name.replace(/[^a-zA-Z0-9_-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 80) || "Patient";
    const safeDate = date.replace(/[^0-9-]/g, "");
    const html = clinicalRxHtml(patient, payload, visit, summary);
    await uploadMultipart(
      { name: `Rx_${safeName}_${safeDate}.html`, mimeType: "text/html", parents: [attachmentFolder.id] },
      new Blob([html], { type: "text/html" }),
      "text/html"
    );

    state.patient = patient;
    state.visits = visits;
    state.screen = "detail";
    state.tab = "attachments";
    await loadAttachments();
    await refreshDashboardStats();
    render();
    toast("Online Prescription saved to Patient EMR");
  }

  async function onPatientSubmit(form) {
    const data = Object.fromEntries(new FormData(form).entries());
    const phone = normalizePhone(data.phone);
    if (!/^\d{10}$/.test(phone)) {
      form.elements.phone.setCustomValidity("Enter a valid 10-digit phone number.");
      form.elements.phone.reportValidity();
      form.elements.phone.setCustomValidity("");
      return;
    }
    const editing = state.screen === "detail" && state.patient && form.dataset.editing === "true";
    const existing = editing ? state.patient : null;
    if (state.index.some((item) => item.phone === phone && (!existing || item.folderId !== existing.folderId))) {
      form.elements.phone.setCustomValidity("A patient record with this phone number already exists.");
      form.elements.phone.reportValidity();
      form.elements.phone.setCustomValidity("");
      return;
    }
    setBusy(form, true, editing ? "Saving..." : "Creating folders...");
    try {
      const now = new Date().toISOString();
      let patient;
      if (editing) {
        patient = { ...existing, ...data, phone, age: data.age || "", updatedAt: now };
        await updatePatientFiles(patient);
        state.patient = patient;
      } else {
        const folderName = `${phone}_${String(data.name).trim().replace(/[^a-zA-Z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 80) || "Patient"}`;
        const folder = await createFolder(folderName, state.patientsFolderId);
        await createFolder("attachments", folder.id);
        patient = { id: folder.id, folderId: folder.id, ...data, name: String(data.name).trim(), phone, age: data.age || "", createdAt: now, updatedAt: now };
        await createJsonFile("patient.json", patient, folder.id);
        await createJsonFile("visits.json", [], folder.id);
        await saveIndexEntry({ folderId: folder.id, name: patient.name, phone, age: patient.age, sex: patient.sex, primaryDiagnosis: patient.primaryDiagnosis, lastVisitDate: "", nextFollowUpDate: "" });
        state.patient = patient;
        state.visits = [];
        state.attachments = [];
        state.tab = "visits";
      }
      modalRoot.innerHTML = "";
      state.screen = "detail";
      await refreshDashboardStats();
      toast(editing ? "Patient details updated." : "Patient record created in Google Drive.");
      render();
    } catch (error) {
      setBusy(form, false);
      showError(error);
    }
  }

  async function updatePatientFiles(patient) {
    const file = await getChildFile(patient.folderId, "patient.json");
    if (!file) throw new Error("Could not find this patient's patient.json in Drive.");
    await updateJsonFile(file.id, patient);
    await saveIndexEntry(summaryFor(patient));
  }

  function summaryFor(patient) {
    const visits = state.patient && state.patient.folderId === patient.folderId ? state.visits : [];
    const latest = [...visits].sort((a, b) => String(b.visitDate || "").localeCompare(String(a.visitDate || "")))[0];
    return {
      folderId: patient.folderId,
      name: patient.name,
      phone: patient.phone,
      age: patient.age || "",
      sex: patient.sex || "",
      primaryDiagnosis: patient.primaryDiagnosis || "",
      lastVisitDate: latest ? latest.visitDate : "",
      nextFollowUpDate: latest ? latest.followUpDate || "" : ""
    };
  }

  async function onVisitSubmit(form) {
    const data = Object.fromEntries(new FormData(form).entries());
    const now = new Date().toISOString();
    const visit = {
      id: form.dataset.visitId || crypto.randomUUID(),
      visitDate: data.visitDate,
      visitMode: data.visitMode,
      chiefComplaints: data.chiefComplaints,
      privateClinicalNotes: data.privateClinicalNotes,
      vitals: { bp: data.vital_bp, pr: data.vital_pr, temp: data.vital_temp, weight: data.vital_weight },
      diagnosis: data.diagnosis,
      medicinesSummary: data.medicinesSummary,
      followUpDate: data.followUpDate,
      createdAt: form.dataset.createdAt || now
    };
    setBusy(form, true, "Saving securely...");
    const previousVisits = [...state.visits];
    let visitsSaved = false;
    try {
      const existingIndex = state.visits.findIndex((item) => item.id === visit.id);
      if (existingIndex >= 0) state.visits = state.visits.map((item) => item.id === visit.id ? visit : item);
      else state.visits = [...state.visits, visit];
      const visitsFile = await getChildFile(state.patient.folderId, "visits.json");
      if (!visitsFile) throw new Error("Could not find visits.json in the patient Drive folder.");
      await updateJsonFile(visitsFile.id, state.visits);
      visitsSaved = true;
      state.patient.updatedAt = now;
      await updatePatientFiles(state.patient);
      await refreshDashboardStats();
      modalRoot.innerHTML = "";
      toast("Clinical visit saved to Google Drive.");
      render();
    } catch (error) {
      if (!visitsSaved) state.visits = previousVisits;
      showError(error);
      setBusy(form, false);
    }
  }

  async function openPatient(folderId) {
    try {
      const patientFile = await getChildFile(folderId, "patient.json");
      const visitsFile = await getChildFile(folderId, "visits.json");
      if (!patientFile || !visitsFile) throw new Error("Patient data files are missing from Google Drive.");
      state.patient = await readJsonFile(patientFile.id);
      state.visits = await readJsonFile(visitsFile.id);
      if (!Array.isArray(state.visits)) throw new Error("The patient's visits.json is not a valid visit list.");
      state.patient.folderId = folderId;
      state.screen = "detail";
      state.tab = "visits";
      await loadAttachments();
      render();
      return true;
    } catch (error) {
      showError(error);
      return false;
    }
  }

  async function loadAttachments() {
    const folders = await listFiles(`'${queryEscape(state.patient.folderId)}' in parents and name = 'attachments' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`);
    if (!folders.length) throw new Error("The patient's attachments folder is missing from Drive.");
    const folderId = folders[0].id;
    state.attachments = await listFiles(`'${queryEscape(folderId)}' in parents and trashed = false`);
    state.attachments.sort((a, b) => String(b.modifiedTime || "").localeCompare(String(a.modifiedTime || "")));
  }

  async function saveIndexEntry(entry) {
    const position = state.index.findIndex((item) => item.folderId === entry.folderId);
    if (position < 0) state.index.push(entry);
    else state.index[position] = { ...state.index[position], ...entry };
    await writeIndex();
  }

  async function writeIndex() {
    if (!state.indexFileId) throw new Error("The Drive index file is not initialized.");
    await updateJsonFile(state.indexFileId, state.index);
  }

  async function refreshDashboardStats() {
    const month = localDate().slice(0, 7);
    let count = 0;
    for (const patient of state.index) {
      const file = await getChildFile(patient.folderId, "visits.json");
      if (!file) throw new Error(`Could not find visits.json for ${patient.name || patient.folderId}.`);
      const visits = await readJsonFile(file.id);
      if (Array.isArray(visits)) count += visits.filter((visit) => String(visit.visitDate || "").startsWith(month)).length;
    }
    state.monthVisits = count;
  }

  async function rebuildIndex() {
    toast("Rebuilding patient index...");
    const folders = await listFiles(`'${queryEscape(state.patientsFolderId)}' in parents and mimeType = 'application/vnd.google-apps.folder' and trashed = false`);
    const rebuilt = [];
    for (const folder of folders) {
      const patientFile = await getChildFile(folder.id, "patient.json");
      if (!patientFile) throw new Error(`Could not find patient.json in Drive folder ${folder.name}.`);
      const patient = await readJsonFile(patientFile.id);
      const visitFile = await getChildFile(folder.id, "visits.json");
      const visits = visitFile ? await readJsonFile(visitFile.id) : [];
      const sorted = Array.isArray(visits) ? [...visits].sort((a, b) => String(b.visitDate || "").localeCompare(String(a.visitDate || ""))) : [];
      rebuilt.push({
        folderId: folder.id, name: patient.name || folder.name, phone: patient.phone || "",
        age: patient.age || "", sex: patient.sex || "", primaryDiagnosis: patient.primaryDiagnosis || "",
        lastVisitDate: sorted[0] ? sorted[0].visitDate || "" : "",
        nextFollowUpDate: sorted[0] ? sorted[0].followUpDate || "" : ""
      });
    }
    state.index = rebuilt;
    await writeIndex();
    await refreshDashboardStats();
    modalRoot.innerHTML = "";
    render();
    toast(`Index rebuilt: ${rebuilt.length} patient${rebuilt.length === 1 ? "" : "s"} found.`);
  }

  async function uploadAttachment(file) {
    if (!file || !state.patient) return;
    const isPdf = file.type === "application/pdf" || /\.pdf$/i.test(file.name || "");
    if (!isPdf && !file.type.startsWith("image/")) {
      throw new Error("Choose a PDF or image file.");
    }
    const dirs = await listFiles(`'${queryEscape(state.patient.folderId)}' in parents and name = 'attachments' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`);
    if (!dirs.length) throw new Error("The patient's attachments folder is missing from Drive.");
    const attachmentFolderId = dirs[0].id;
    const name = `${new Date().toISOString().slice(0, 10)}_${String(file.name || "upload").replace(/[\\/:*?"<>|]+/g, "_").slice(0, 150)}`;
    await uploadMultipart({ name, mimeType: file.type || "application/octet-stream", parents: [attachmentFolderId] }, file, file.type || "application/octet-stream");
    await loadAttachments();
    render();
    toast("File uploaded to the patient's Drive folder.");
  }

  async function previewFile(fileId) {
    const file = state.attachments.find((item) => item.id === fileId);
    if (!file) throw new Error("This attachment is no longer available.");
    const response = await driveFetch(`/files/${encodeURIComponent(fileId)}?alt=media`);
    const blob = await response.blob();
    state.previewUrl = URL.createObjectURL(blob);
    const isPdf = file.mimeType === "application/pdf" || /\.pdf$/i.test(file.name || "");
    const isHtml = file.mimeType === "text/html" || /\.html?$/i.test(file.name || "");
    renderModal(escapeHtml(file.name), `<div class="space-y-4">
      <div class="flex items-center justify-between gap-3"><p class="text-sm text-slate-600">${escapeHtml(file.mimeType || "File")} · ${escapeHtml(file.modifiedTime ? new Date(file.modifiedTime).toLocaleString() : "Date unavailable")}</p>
        ${file.webViewLink ? `<a class="text-sm font-semibold text-teal-800 underline" href="${escapeHtml(file.webViewLink)}" target="_blank" rel="noopener noreferrer">Open in Drive</a>` : ""}</div>
      ${isPdf || isHtml ? `<iframe class="h-[65vh] w-full rounded-lg border border-slate-200 bg-white" src="${state.previewUrl}" title="${isPdf ? "PDF" : "Clinical prescription"} preview" ${isHtml ? 'sandbox=""' : ""}></iframe>` : `<img class="mx-auto max-h-[68vh] max-w-full rounded-lg object-contain" src="${state.previewUrl}" alt="${escapeHtml(file.name)}">`}
    </div>`, true);
  }

  async function deleteFile(fileId) {
    const file = state.attachments.find((item) => item.id === fileId);
    if (!file || !window.confirm(`Permanently delete "${file.name}" from Google Drive?`)) return;
    await driveFetch(`/files/${encodeURIComponent(fileId)}`, { method: "DELETE" });
    state.attachments = state.attachments.filter((item) => item.id !== fileId);
    render();
    toast("Attachment deleted from Google Drive.");
  }

  async function deleteVisit(visitId) {
    const visit = state.visits.find((item) => item.id === visitId);
    if (!visit || !window.confirm(`Delete the clinical visit dated ${visit.visitDate || "without a date"}? This cannot be undone.`)) return;
    const previous = state.visits;
    state.visits = state.visits.filter((item) => item.id !== visitId);
    try {
      const file = await getChildFile(state.patient.folderId, "visits.json");
      if (!file) throw new Error("Could not find visits.json in the patient Drive folder.");
      await updateJsonFile(file.id, state.visits);
      await updatePatientFiles(state.patient);
      await refreshDashboardStats();
      render();
      toast("Visit deleted from Google Drive.");
    } catch (error) {
      state.visits = previous;
      showError(error);
    }
  }

  async function deletePatient() {
    const patient = state.patient;
    if (!patient || !window.confirm(`Move ${patient.name}'s complete patient folder to Google Drive trash? This cannot be undone from this app.`)) return;
    await driveFetch(`/files/${encodeURIComponent(patient.folderId)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ trashed: true })
    });
    state.index = state.index.filter((entry) => entry.folderId !== patient.folderId);
    await writeIndex();
    state.patient = null;
    state.visits = [];
    state.attachments = [];
    state.screen = "home";
    await refreshDashboardStats();
    render();
    toast("Patient folder moved to Drive trash.");
  }

  async function resetAllEmrData() {
    if (!window.confirm("Move ALL patient folders in this EMR to Google Drive trash and clear index.json?")) return;
    if (!window.confirm("Final confirmation: this will remove every patient from the EMR dashboard. Continue?")) return;
    const folders = await listFiles(`'${queryEscape(state.patientsFolderId)}' in parents and mimeType = 'application/vnd.google-apps.folder' and trashed = false`);
    for (const folder of folders) {
      await driveFetch(`/files/${encodeURIComponent(folder.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ trashed: true })
      });
    }
    state.index = [];
    await writeIndex();
    state.patient = null;
    state.visits = [];
    state.attachments = [];
    state.monthVisits = 0;
    state.screen = "home";
    render();
    toast(`EMR reset complete. ${folders.length} patient folder${folders.length === 1 ? "" : "s"} moved to Drive trash.`);
  }

  function queryEscape(value) {
    return String(value).replace(/\\/g, "\\\\").replace(/'/g, "\\'");
  }

  function parseBridgePayload(raw) {
    const candidates = [raw];
    try { candidates.push(decodeURIComponent(raw)); } catch (_) {}
    for (const candidate of candidates) {
      try {
        const value = JSON.parse(candidate);
        if (value && typeof value === "object" && !Array.isArray(value)) return value;
      } catch (_) {}
    }

    const encoded = String(raw || "").replace(/ /g, "+").replace(/-/g, "+").replace(/_/g, "/");
    try {
      const binary = atob(encoded);
      const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
      const value = JSON.parse(new TextDecoder().decode(bytes));
      if (value && typeof value === "object" && !Array.isArray(value)) return value;
    } catch (_) {}
    throw new Error("The shared patient or prescription link is invalid or incomplete.");
  }

  function clearBridgeHash() {
    history.replaceState(null, "", `${location.pathname}${location.search}`);
  }

  function readBridgeHash() {
    if (!location.hash || location.hash.length < 2) return null;
    const params = new URLSearchParams(location.hash.slice(1));
    const type = params.has("rx") ? "rx" : params.has("patient") ? "patient" : "";
    if (!type) return null;

    try {
      const payload = parseBridgePayload(params.get(type));
      clearBridgeHash();
      return { type, payload };
    } catch (error) {
      clearBridgeHash();
      throw error;
    }
  }

  function captureIncomingHash() {
    try {
      pendingBridge = readBridgeHash();
    } catch (error) {
      showError(error);
    }
  }

  async function handleIncomingHash() {
    let incoming = pendingBridge;
    pendingBridge = null;
    if (!incoming) {
      try {
        incoming = readBridgeHash();
      } catch (error) {
        showError(error);
        return;
      }
    }
    if (!incoming) return;
    const { type, payload } = incoming;

    try {
      if (type === "rx") {
        await importOnlinePrescription(payload);
        return;
      }

      const phone = normalizePhone(payload.phone);
      if (!/^\d{10}$/.test(phone) || !String(payload.name || "").trim()) {
        throw new Error("Patient auto-fill requires a name and valid 10-digit phone number.");
      }
      const existing = patientForPhone(phone);
      if (existing) {
        const opened = await openPatient(existing.folderId);
        if (opened && (payload.date || payload.mode || payload.concern)) {
          visitForm({
            visitDate: /^\d{4}-\d{2}-\d{2}$/.test(String(payload.date || "")) ? payload.date : localDate(),
            visitMode: /online/i.test(payload.mode || "") ? "Online" : "In-clinic",
            chiefComplaints: payload.concern || ""
          }, false);
        }
      } else {
        state.screen = "home";
        patientForm({
          name: String(payload.name).trim(),
          phone,
          primaryDiagnosis: payload.concern || ""
        }, false);
      }
    } catch (error) {
      showError(error);
    }
  }

  async function listFiles(query) {
    const files = [];
    let pageToken = "";
    do {
      const params = new URLSearchParams({
        q: query,
        fields: "nextPageToken,files(id,name,mimeType,modifiedTime,webViewLink,size)",
        pageSize: "1000",
        orderBy: "name"
      });
      if (pageToken) params.set("pageToken", pageToken);
      const result = await driveFetch(`/files?${params.toString()}`);
      files.push(...(result.files || []));
      pageToken = result.nextPageToken || "";
    } while (pageToken);
    return files;
  }

  async function getChildFile(parentId, name) {
    const files = await listFiles(`'${queryEscape(parentId)}' in parents and name = '${queryEscape(name)}' and trashed = false`);
    return files.find((file) => file.name === name) || null;
  }

  async function createFolder(name, parentId) {
    const metadata = { name, mimeType: "application/vnd.google-apps.folder" };
    if (parentId) metadata.parents = [parentId];
    return driveFetch("/files", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(metadata)
    });
  }

  async function createJsonFile(name, value, parentId) {
    return uploadMultipart({ name, mimeType: "application/json", parents: [parentId] }, new Blob([JSON.stringify(value, null, 2)], { type: "application/json" }), "application/json");
  }

  async function updateJsonFile(fileId, value) {
    return uploadMultipart({}, new Blob([JSON.stringify(value, null, 2)], { type: "application/json" }), "application/json", fileId);
  }

  async function uploadMultipart(metadata, media, mimeType, fileId = "") {
    const boundary = `emr_boundary_${crypto.randomUUID().replace(/-/g, "")}`;
    const jsonMetadata = JSON.stringify(metadata);
    const prefix = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${jsonMetadata}\r\n--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`;
    const suffix = `\r\n--${boundary}--`;
    const body = new Blob([prefix, media, suffix]);
    const url = fileId
      ? `/upload/drive/v3/files/${encodeURIComponent(fileId)}?uploadType=multipart&fields=id,name,mimeType,modifiedTime,webViewLink,size`
      : `/upload/drive/v3/files?uploadType=multipart&fields=id,name,mimeType,modifiedTime,webViewLink,size`;
    return driveFetch(url, {
      method: fileId ? "PATCH" : "POST",
      headers: { "Content-Type": `multipart/related; boundary=${boundary}` },
      body
    });
  }

  async function readJsonFile(fileId) {
    return driveFetch(`/files/${encodeURIComponent(fileId)}?alt=media`);
  }

  async function parseJsonResponse(res) {
    if (typeof res?.json !== "function") {
      throw new TypeError("Expected a Fetch API Response while parsing a Google API response.");
    }
    if (!res.ok) {
      const contentType = res.headers && res.headers.get("content-type") || "";
      let detail = res.statusText || "Request failed.";
      if (contentType.toLowerCase().includes("json")) {
        try {
          const errorBody = await res.json();
          detail = errorBody.error && errorBody.error.message ? errorBody.error.message : JSON.stringify(errorBody);
        } catch (_) {
          detail = "The server returned an unreadable error response.";
        }
      } else {
        try {
          detail = (await res.text()) || detail;
        } catch (_) {
          detail = "The server returned an unreadable error response.";
        }
      }
      throw new Error(`Google API request failed (${res.status}): ${detail}`);
    }

    if (res.status === 204) return null;
    const contentType = res.headers && res.headers.get("content-type") || "";
    if (!contentType.toLowerCase().includes("json")) return res;
    return await res.json();
  }

  async function driveFetch(path, options = {}, retried = false) {
    if (!state.token) throw new Error("Your Google sign-in session has expired. Sign in again.");
    const endpoint = path.startsWith("/upload/") ? `https://www.googleapis.com${path}` : `https://www.googleapis.com/drive/v3${path}`;
    const response = await fetch(endpoint, {
      ...options,
      headers: { ...(options.headers || {}), Authorization: `Bearer ${state.token}` }
    });
    if (response.status === 401) {
      if (retried) {
        showResumeBanner();
        throw new Error("Google session could not be refreshed. Select Resume Session to continue.");
      }
      try {
        await renewAccessToken();
      } catch (_) {
        showResumeBanner();
        throw new Error("Google session needs your approval. Select Resume Session to continue.");
      }
      return driveFetch(path, options, true);
    }
    return parseJsonResponse(response);
  }

  async function initializeDrive() {
    const root = await findOrCreateFolder(ROOT_NAME, "");
    state.rootFolderId = root.id;
    const patients = await findOrCreateFolder("Patients", root.id);
    state.patientsFolderId = patients.id;
    let indexFile = await getChildFile(root.id, "index.json");
    if (!indexFile) indexFile = await createJsonFile("index.json", [], root.id);
    state.indexFileId = indexFile.id;
    const index = await readJsonFile(indexFile.id);
    if (!Array.isArray(index)) throw new Error("Drive index.json is not a valid patient list. Restore the JSON array or rebuild it from Drive.");
    state.index = index;
    await refreshDashboardStats();
    state.screen = "home";
    render();
  }

  function getSavedSession() {
    try {
      const session = JSON.parse(localStorage.getItem(AUTH_SESSION_KEY) || "null");
      return session && typeof session === "object" ? session : null;
    } catch (_) {
      return null;
    }
  }

  function saveVerifiedSession(tokenResponse, user) {
    const expiresIn = Number(tokenResponse.expires_in) || 3600;
    const session = {
      email: user.email,
      name: user.name || "",
      picture: user.picture || "",
      accessToken: tokenResponse.access_token,
      expiresAt: Date.now() + expiresIn * 1000,
      verified: true
    };
    localStorage.setItem(AUTH_SESSION_KEY, JSON.stringify(session));
    scheduleSessionRenewal(session);
    return session;
  }

  function scheduleSessionRenewal(session) {
    window.clearTimeout(renewalTimer);
    if (!session || !session.expiresAt) return;
    const delay = Math.max(0, Number(session.expiresAt) - Date.now() - 5 * 60 * 1000);
    renewalTimer = window.setTimeout(() => {
      renewAccessToken().catch(() => showResumeBanner());
    }, delay);
  }

  function showResumeBanner() {
    state.resumeRequired = true;
    if (!state.token) {
      renderLogin();
      return;
    }
    if (document.getElementById("resume-session-banner")) return;
    const session = getSavedSession();
    app.insertAdjacentHTML("afterbegin", `<div id="resume-session-banner" class="mb-5 flex flex-col justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 p-4 text-amber-950 sm:flex-row sm:items-center" role="status">
      <p class="text-sm">Your session needs a quick refresh${session && session.email ? ` for ${escapeHtml(session.email)}` : ""}.</p>
      <button class="emr-btn emr-btn-primary" data-action="resume-session" type="button">${icon("refresh-cw")} Resume Session</button>
    </div>`);
    refreshIcons();
  }

  async function waitForGoogleIdentity() {
    for (let attempt = 0; attempt < 50; attempt += 1) {
      if (window.google && window.google.accounts && window.google.accounts.oauth2) return true;
      await new Promise((resolve) => window.setTimeout(resolve, 100));
    }
    return false;
  }

  function ensureTokenClient() {
    if (tokenClient) return true;
    if (!CONFIG.GOOGLE_CLIENT_ID || !window.google || !window.google.accounts || !window.google.accounts.oauth2) return false;
    tokenClient = window.google.accounts.oauth2.initTokenClient({
      client_id: CONFIG.GOOGLE_CLIENT_ID,
      scope: SCOPES,
      callback: handleTokenResponse,
      error_callback: handleTokenError
    });
    return true;
  }

  function requestAccessToken(prompt, hint, mode) {
    if (!ensureTokenClient()) return Promise.reject(new Error("Google sign-in is not ready."));
    if (pendingAuthRequest) return Promise.reject(new Error("A Google sign-in request is already in progress."));
    return new Promise((resolve, reject) => {
      pendingAuthRequest = { resolve, reject, mode };
      try {
        tokenClient.requestAccessToken({ prompt, hint });
      } catch (error) {
        pendingAuthRequest = null;
        reject(error);
      }
    });
  }

  async function handleTokenResponse(tokenResponse) {
    const request = pendingAuthRequest;
    pendingAuthRequest = null;
    if (!request) return;
    if (tokenResponse.error || !tokenResponse.access_token) {
      const error = new Error(tokenResponse.error_description || tokenResponse.error || "Google sign-in did not return an access token.");
      if (request.mode === "renew" || request.mode === "resume" || request.mode === "restore") showResumeBanner();
      else showError(error);
      request.reject(error);
      return;
    }

    try {
      const userResponse = await fetch("https://www.googleapis.com/oauth2/v3/userinfo", {
        headers: { Authorization: `Bearer ${tokenResponse.access_token}` }
      });
      const user = await parseJsonResponse(userResponse);
      const allowedEmail = String(CONFIG.ALLOWED_DOCTOR_EMAIL || "").trim().toLowerCase();
      if (allowedEmail && String(user.email || "").toLowerCase() !== allowedEmail) {
        const error = new Error("This EMR is restricted to the authorized doctor account.");
        if (request.mode === "signin") {
          state.token = tokenResponse.access_token;
          await denyAccess();
          request.reject(error);
          return;
        }
        throw error;
      }

      state.token = tokenResponse.access_token;
      state.user = user;
      state.resumeRequired = false;
      saveVerifiedSession(tokenResponse, user);
      if (request.mode !== "renew") {
        await initializeDrive();
        await handleIncomingHash();
      }
      request.resolve(tokenResponse);
    } catch (error) {
      if (request.mode === "renew" || request.mode === "resume" || request.mode === "restore") {
        if (request.mode === "restore") state.token = "";
        showResumeBanner();
      } else {
        showError(error);
      }
      request.reject(error);
    }
  }

  function handleTokenError(error) {
    const request = pendingAuthRequest;
    pendingAuthRequest = null;
    const authError = new Error(error && error.message ? error.message : "Google sign-in was blocked.");
    if (request && (request.mode === "renew" || request.mode === "resume" || request.mode === "restore")) showResumeBanner();
    else showError(authError);
    if (request) request.reject(authError);
  }

  async function renewAccessToken() {
    if (refreshPromise) return refreshPromise;
    const session = getSavedSession();
    if (!session || session.verified !== true || !session.email) throw new Error("No verified doctor session is available.");
    refreshPromise = (async () => {
      if (!await waitForGoogleIdentity()) throw new Error("Google sign-in is not ready.");
      return requestAccessToken("", session.email, "renew");
    })();
    try {
      return await refreshPromise;
    } finally {
      refreshPromise = null;
    }
  }

  async function resumeSession() {
    const session = getSavedSession();
    if (!session || session.verified !== true || !session.email) {
      state.resumeRequired = false;
      renderLogin();
      return;
    }
    state.token = "";
    state.user = { email: session.email, name: session.name || "", picture: session.picture || "" };
    state.resumeRequired = true;
    renderLogin();
    try {
      if (!ensureTokenClient() && !await waitForGoogleIdentity()) throw new Error("Google sign-in is not ready.");
      await requestAccessToken("", session.email, "resume");
    } catch (_) {
      state.resumeRequired = true;
      renderLogin();
    }
  }

  async function restoreSavedSession() {
    const session = getSavedSession();
    const allowedEmail = String(CONFIG.ALLOWED_DOCTOR_EMAIL || "").trim().toLowerCase();
    if (!session || session.verified !== true || !session.email || String(session.email).toLowerCase() !== allowedEmail) return;

    state.token = session.accessToken || "";
    state.user = { email: session.email, name: session.name || "", picture: session.picture || "" };
    state.resumeRequired = false;
    render();
    try {
      if (!await waitForGoogleIdentity()) throw new Error("Google sign-in is not ready.");
      if (!ensureTokenClient()) throw new Error("Google sign-in is not configured.");
      if (!session.accessToken || Number(session.expiresAt) <= Date.now() + 5 * 60 * 1000) {
        await requestAccessToken("", session.email, "restore");
      } else {
        scheduleSessionRenewal(session);
        await initializeDrive();
        await handleIncomingHash();
      }
    } catch (error) {
      if (!state.token || Number(session.expiresAt) <= Date.now() + 5 * 60 * 1000) {
        state.token = "";
        showResumeBanner();
      } else {
        showError(error);
      }
    }
  }

  async function findOrCreateFolder(name, parentId) {
    const parentClause = parentId ? `'${queryEscape(parentId)}' in parents and ` : "'root' in parents and ";
    const results = await listFiles(`${parentClause}name = '${queryEscape(name)}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`);
    if (results.length) return results[0];
    return createFolder(name, parentId);
  }

  async function initializeAuth() {
    if (!CONFIG.GOOGLE_CLIENT_ID || !await waitForGoogleIdentity()) {
      toast("Google sign-in could not load. Check your connection and configuration.", "error");
      return;
    }
    try {
      await requestAccessToken("consent", "", "signin");
    } catch (_) {}
  }

  async function denyAccess() {
    const token = state.token;
    clearSession();
    state.screen = "denied";
    render();
    if (token) await revokeToken(token);
  }

  async function revokeToken(token) {
    const response = await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(token)}`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" }
    });
    await parseJsonResponse(response);
  }

  async function signOut(shouldRender = true) {
    const token = state.token;
    localStorage.removeItem(AUTH_SESSION_KEY);
    window.clearTimeout(renewalTimer);
    clearSession();
    if (token) {
      try {
        await revokeToken(token);
      } catch (error) {
        console.error("Could not revoke Google token", error);
        toast("Signed out locally, but Google could not confirm token revocation.", "error");
      }
    }
    if (shouldRender) render();
  }

  function clearSession() {
    state.token = "";
    state.user = null;
    state.rootFolderId = "";
    state.patientsFolderId = "";
    state.indexFileId = "";
    state.index = [];
    state.patient = null;
    state.visits = [];
    state.attachments = [];
    state.locked = false;
    state.resumeRequired = false;
    state.monthVisits = 0;
    if (state.previewUrl) URL.revokeObjectURL(state.previewUrl);
    state.previewUrl = "";
    modalRoot.innerHTML = "";
  }

  async function hashPin(pin) {
    const bytes = new TextEncoder().encode(`prithvi-private-emr:${pin}`);
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(digest)).map((byte) => byte.toString(16).padStart(2, "0")).join("");
  }

  async function handleClick(event) {
    const followup = event.target.closest("[data-followup-days]");
    if (followup) {
      const input = document.getElementById("v-followup");
      if (input) input.value = addDays(Number(followup.dataset.followupDays));
      return;
    }
    const button = event.target.closest("[data-action]");
    if (!button) return;
    const action = button.dataset.action;
    try {
      if (action === "backdrop-close" && event.target !== button) return;
      if (action === "close-modal" || action === "backdrop-close") {
        if (state.previewUrl) URL.revokeObjectURL(state.previewUrl);
        state.previewUrl = "";
        modalRoot.innerHTML = "";
      } else if (action === "new-patient") patientForm();
      else if (action === "edit-patient") {
        patientForm(state.patient);
        const form = document.getElementById("patient-form");
        form.dataset.editing = "true";
      } else if (action === "open-patient") {
        app.innerHTML = `<div class="grid min-h-64 place-items-center text-slate-600">${icon("loader-circle")} Loading patient record from Drive...</div>`;
        await openPatient(button.dataset.folderId);
      } else if (action === "open-existing-patient") {
        modalRoot.innerHTML = "";
        await openPatient(button.dataset.folderId);
      } else if (action === "create-rx") {
        const patient = state.patient;
        const payload = {
          name: patient.name || "",
          phone: patient.phone || "",
          age: patient.age || "",
          sex: patient.sex || "",
          address: patient.address || "",
          complaints: patient.primaryDiagnosis || ""
        };
        window.open(`/rx.html#rx=${encodeURIComponent(JSON.stringify(payload))}`, "_blank", "noopener");
      } else if (action === "focus-search") {
        if (state.screen !== "home") {
          state.screen = "home";
          render();
        }
        const search = document.getElementById("patient-search");
        if (search) search.focus();
      } else if (action === "sync-drive") {
        const index = await readJsonFile(state.indexFileId);
        if (!Array.isArray(index)) throw new Error("Drive index.json is not a valid patient list.");
        state.index = index;
        await refreshDashboardStats();
        render();
        toast("Drive records synced.");
      } else if (action === "back-home") {
        state.screen = "home";
        state.patient = null;
        render();
      } else if (action === "select-tab") {
        state.tab = button.dataset.tab;
        render();
      } else if (action === "new-visit") visitForm();
      else if (action === "edit-visit") {
        const visit = state.visits.find((item) => item.id === button.dataset.id);
        if (visit) {
          visitForm(visit);
          const form = document.getElementById("visit-form");
          form.dataset.visitId = visit.id;
          form.dataset.createdAt = visit.createdAt || "";
        }
      } else if (action === "delete-visit") await deleteVisit(button.dataset.id);
      else if (action === "delete-patient") await deletePatient();
      else if (action === "reset-emr-data") await resetAllEmrData();
      else if (action === "toggle-upcoming") {
        state.showUpcoming = !state.showUpcoming;
        render();
      } else if (action === "settings") renderSettings();
      else if (action === "resume-session") await resumeSession();
      else if (action === "rebuild-index") await rebuildIndex();
      else if (action === "remove-pin") {
        localStorage.removeItem("prithvi_emr_pin_hash");
        renderSettings();
        toast("Privacy PIN removed from this device.");
      } else if (action === "sign-out") await signOut();
      else if (action === "return-login") {
        state.screen = "home";
        render();
      } else if (action === "preview-file") {
        app.setAttribute("aria-busy", "true");
        await previewFile(button.dataset.id);
        app.removeAttribute("aria-busy");
      } else if (action === "delete-file") await deleteFile(button.dataset.id);
      else if (action === "copy-summary") {
        await navigator.clipboard.writeText(summaryText());
        toast("Clinical summary copied.");
      } else if (action === "print-summary") window.print();
    } catch (error) {
      app.removeAttribute("aria-busy");
      showError(error);
    }
  }

  async function handleSubmit(event) {
    event.preventDefault();
    const form = event.target;
    if (form.id === "patient-form") await onPatientSubmit(form);
    else if (form.id === "visit-form") await onVisitSubmit(form);
    else if (form.id === "pin-form") {
      const pin = new FormData(form).get("pin");
      if (!/^\d{4}$/.test(String(pin))) {
        showError(new Error("PIN must contain exactly four digits."));
        return;
      }
      localStorage.setItem("prithvi_emr_pin_hash", await hashPin(String(pin)));
      renderSettings();
      toast("Quick Privacy Lock PIN saved on this device.");
    } else if (form.id === "unlock-form") {
      const input = form.elements.namedItem("pin");
      const saved = localStorage.getItem("prithvi_emr_pin_hash");
      if (saved && await hashPin(input.value) === saved) {
        state.locked = false;
        render();
      } else {
        input.value = "";
        input.setCustomValidity("Incorrect PIN.");
        input.reportValidity();
        input.setCustomValidity("");
        input.focus();
      }
    }
  }

  async function handleChange(event) {
    if (event.target.matches("[data-file-upload]")) {
      const file = event.target.files && event.target.files[0];
      if (!file) return;
      if (file.size > 25 * 1024 * 1024) {
        toast("File is larger than 25 MB. Choose a smaller file.", "error");
        event.target.value = "";
        return;
      }
      const actions = document.querySelectorAll("[data-file-upload]");
      actions.forEach((input) => { input.disabled = true; });
      toast("Uploading file to Google Drive...");
      try {
        await uploadAttachment(file);
      } catch (error) {
        showError(error);
      } finally {
        actions.forEach((input) => { input.disabled = false; });
      }
    }
  }

  document.addEventListener("click", (event) => { handleClick(event); });
  document.addEventListener("submit", (event) => { handleSubmit(event); });
  document.addEventListener("change", (event) => { handleChange(event); });
  document.addEventListener("input", (event) => {
    if (event.target.id === "patient-search") {
      state.query = event.target.value;
      const selection = event.target.selectionStart;
      renderHome();
      const input = document.getElementById("patient-search");
      input.focus();
      input.setSelectionRange(selection, selection);
    } else if (event.target.id === "p-phone") {
      const phone = normalizePhone(event.target.value);
      const existing = /^\d{10}$/.test(phone) ? patientForPhone(phone) : null;
      const banner = document.getElementById("existing-patient-banner");
      const button = document.getElementById("open-existing-patient");
      const submit = document.querySelector("#patient-form button[type='submit']");
      if (banner && button && submit && !document.getElementById("patient-form").dataset.editing.includes("true")) {
        if (existing) showExistingPatient(existing);
        else {
          banner.classList.add("hidden");
          button.removeAttribute("data-folder-id");
          submit.disabled = false;
          submit.removeAttribute("title");
        }
      }
    }
  });

  document.getElementById("lock-button").addEventListener("click", () => {
    if (!localStorage.getItem("prithvi_emr_pin_hash")) {
      toast("Set a 4-digit PIN in Settings before using the Privacy Lock.", "error");
      return;
    }
    state.locked = true;
    render();
  });
  document.getElementById("settings-button").addEventListener("click", () => renderSettings());
  document.getElementById("install-button").addEventListener("click", async () => {
    if (!state.installPrompt) return;
    state.installPrompt.prompt();
    await state.installPrompt.userChoice;
    state.installPrompt = null;
    document.getElementById("install-button").classList.add("hidden");
  });

  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    state.installPrompt = event;
    document.getElementById("install-button").classList.remove("hidden");
  });
  window.addEventListener("appinstalled", () => {
    state.installPrompt = null;
    document.getElementById("install-button").classList.add("hidden");
    toast("Prithvi Private EMR installed.");
  });

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    const session = getSavedSession();
    if (session && session.verified === true && Number(session.expiresAt) <= Date.now() + 5 * 60 * 1000) {
      renewAccessToken().catch(() => showResumeBanner());
    }
  });

  if ("serviceWorker" in navigator && location.protocol !== "file:") {
    navigator.serviceWorker.register("/emr/sw.js", { scope: "/emr/" }).catch(showError);
  }

  document.addEventListener("click", (event) => {
    if (event.target.closest("#google-signin")) initializeAuth();
  });
  captureIncomingHash();
  render();
  restoreSavedSession();
})();

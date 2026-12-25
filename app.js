// Daily Todo on the phone: Today, Tomorrow, Projects, Archive and Groceries, kept in step with the Macs
// through the cloud copy in Supabase. The rules (what goes on Today, quick add, merge) are in core.js,
// shared line for line with the Mac app; this file is only the screens and the sync loop.
//
// Data lives in localStorage too, so the app opens and edits offline; edits are merged into the
// cloud copy when the connection is back (merging is record by record, so nothing is lost).

import * as C from "./core.js";
import { CloudSync, Supabase } from "./cloud.js";
import { SUPABASE_KEY, SUPABASE_URL } from "./config.js";

const KEY_DATA = "dailytodo.data";
const KEY_SESSION = "dailytodo.session";
const KEY_STORE = "dailytodo.store"; // grocery store last looked at: in the store, that's the one you want
const SYNC_EVERY_MS = 5000; // while the app is on screen; an unchanged document costs an empty reply
const configured = Boolean(SUPABASE_URL && SUPABASE_KEY);

const state = {
  data: loadData(),
  today: C.dayOf(),
  route: { name: "today" }, // today | tomorrow | projects | project (id) | archive | groceries
  sheet: null, // {kind: "item" | "project" | "grocery" | "store", draft}
  toast: null, // {text, revert, until}
  archiveTab: "archived",
  quick: {}, // quick-add text per screen (groceries: per store, "grocery:<store>")
  store: localStorage.getItem(KEY_STORE), // groceriesScreen falls back to the first if it's gone
  sync: { status: "idle", message: "" }, // idle | ok | saving | offline | error
  signIn: { email: "", password: "", error: "", busy: false },
};

let cloud = null; // CloudSync while signed in
let syncBusy = false, syncAgain = false, syncTimer = null;
let editCount = 0, syncedCount = 0; // local edits made / included in a successful round
const unsynced = () => editCount > syncedCount;

// ---------------------------------------------------------------------------------------------
// Storage

function loadData() {
  try {
    const raw = localStorage.getItem(KEY_DATA);
    // a fresh phone starts with only an epoch-stamped Inbox, so the synced Inbox wins the merge
    if (raw) return C.ensureInbox(C.normalize(JSON.parse(raw)));
  } catch { /* corrupt cache: start empty and let the cloud refill it */ }
  return C.ensureInbox({ version: 1, projects: [], items: [], groceries: [], stores: [] });
}

function setData(d) {
  state.data = d;
  localStorage.setItem(KEY_DATA, JSON.stringify(d));
}

function loadSession() {
  try { return JSON.parse(localStorage.getItem(KEY_SESSION)); } catch { return null; }
}

function saveSession(s) {
  if (s) localStorage.setItem(KEY_SESSION, JSON.stringify(s)); else localStorage.removeItem(KEY_SESSION);
}

// ---------------------------------------------------------------------------------------------
// Sync loop

function startCloud() {
  const session = loadSession();
  cloud = configured && session
    ? new CloudSync(new Supabase(SUPABASE_URL, SUPABASE_KEY, session, saveSession), (d) => C.normalize(d))
    : null;
  if (cloud) syncNow();
}

function scheduleSync(delay = 300) {
  clearTimeout(syncTimer);
  syncTimer = setTimeout(syncNow, delay);
}

/** One round; edits made while it runs are merged on top when it returns (they're newer). */
async function syncNow() {
  if (!cloud) return;
  if (syncBusy) { syncAgain = true; return; }
  syncBusy = true;
  const round = cloud, upTo = editCount;
  try {
    const fromCloud = await round.round(state.data, new Date());
    if (round !== cloud) return; // signed out meanwhile
    const merged = C.merge(state.data, fromCloud);
    if (!C.isEmptyRevert(C.revert(state.data, merged))) { setData(merged); render(); }
    const wasSaving = unsynced();
    syncedCount = upTo;
    if (state.sync.status === "ok" && wasSaving && !unsynced()) render(); // "Saving…" -> "Synced"
    setSync("ok");
  } catch (e) {
    if (e.kind === "signedOut") {
      cloud = null;
      render();
    } else {
      setSync(navigator.onLine === false || e instanceof TypeError ? "offline" : "error", e.message);
    }
  } finally {
    syncBusy = false;
    if (syncAgain) { syncAgain = false; syncNow(); }
  }
}

function setSync(status, message = "") {
  if (state.sync.status === status && state.sync.message === message) return;
  state.sync = { status, message };
  render();
}

setInterval(() => { if (document.visibilityState === "visible") syncNow(); }, SYNC_EVERY_MS);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") { render(); syncNow(); }
});
window.addEventListener("online", () => syncNow());
setInterval(() => { if (C.dayOf() !== state.today) render(); }, 30e3); // midnight: tomorrow becomes today

// ---------------------------------------------------------------------------------------------
// Editing: every change is stamped, undoable from the toast, saved and synced

function edit(change, { toast = true } = {}) {
  const before = state.data;
  const d = C.clone(before);
  const label = change(d);
  const after = C.stamp(before, d, new Date());
  const r = C.revert(before, after);
  if (C.isEmptyRevert(r)) return false;
  setData(after);
  state.toast = toast && label ? { text: label, revert: r, until: Date.now() + 5000 } : null;
  if (state.toast) {
    const shown = state.toast;
    // remove only the toast: a full re-render could swallow a tap that is under way
    setTimeout(() => { if (state.toast === shown) { state.toast = null; app.querySelector(".toast")?.remove(); } }, 5000);
  }
  editCount++;
  scheduleSync();
  render();
  return true;
}

function undo() {
  if (!state.toast) return;
  setData(C.applyRevert(state.toast.revert, state.data, new Date()));
  state.toast = null;
  editCount++;
  scheduleSync();
  render();
}

// ---------------------------------------------------------------------------------------------
// Small pieces of HTML

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const color = (p) => `var(--c${(p ? p.colorIndex : 0) % C.PROJECT_COLOR_COUNT})`;
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

const svg = (body) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
const ICON = {
  sun: svg('<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4"/>'),
  sunFill: svg('<circle cx="12" cy="12" r="4.5" fill="currentColor"/><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4"/>'),
  moon: svg('<path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5Z"/>'),
  folder: svg('<path d="M3.5 7.5a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2Z"/>'),
  box: svg('<rect x="3" y="4" width="18" height="5" rx="1.5"/><path d="M5 9v9a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V9M10 13h4"/>'),
  check: svg('<path d="M5 12.5l4.5 4.5L19 7.5" stroke-width="3"/>'),
  plus: svg('<path d="M12 5v14M5 12h14"/>'),
  more: svg('<circle cx="5.5" cy="12" r="1.2" fill="currentColor"/><circle cx="12" cy="12" r="1.2" fill="currentColor"/><circle cx="18.5" cy="12" r="1.2" fill="currentColor"/>'),
  chev: svg('<path d="M9.5 6l6 6-6 6"/>'),
  cart: svg('<path d="M3 4h2.2l2.1 10.2a1.6 1.6 0 0 0 1.6 1.3h8.4a1.6 1.6 0 0 0 1.6-1.2L20.5 8H6.1"/><circle cx="9.5" cy="19.5" r="1.3"/><circle cx="17" cy="19.5" r="1.3"/>'),
};

/** "Today", "Tomorrow", "Yesterday", "Fri", or "Dec 20" (Day.relativeName in the Mac app). */
function relativeDay(day) {
  const n = C.daysBetween(state.today, day);
  if (n === 0) return "Today";
  if (n === 1) return "Tomorrow";
  if (n === -1) return "Yesterday";
  const date = C.dayStart(day);
  if (n >= 2 && n <= 6) return date.toLocaleDateString(undefined, { weekday: "short" });
  const sameYear = day.slice(0, 4) === state.today.slice(0, 4);
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric", ...(sameYear ? {} : { year: "numeric" }) });
}

function syncLabel() {
  const s = state.sync.status;
  if (unsynced() && s !== "offline" && s !== "error") return `<button class="sync busy" data-act="sync">Saving…</button>`;
  if (s === "ok") return `<button class="sync" data-act="sync">Synced</button>`;
  if (s === "offline") return `<button class="sync warn" data-act="sync">Offline · saved on this phone</button>`;
  if (s === "error") return `<button class="sync warn" data-act="sync-error">Sync problem</button>`;
  return `<button class="sync busy" data-act="sync">Connecting…</button>`;
}

function hero(eyebrow, title, sub, extra = "") {
  return `<header class="hero">
    <div class="eyebrow-row"><span class="eyebrow">${eyebrow}</span>${syncLabel()}</div>
    <h1>${title}</h1>
    ${sub ? `<p class="sub">${sub}</p>` : ""}
    ${extra ? `<div class="hero-actions">${extra}</div>` : ""}
  </header>`;
}

function quickAdd(ctx, placeholder, hint = "") {
  return `<form class="quickadd" data-ctx="${ctx}">
      <span class="plus">+</span>
      <input id="qa-${ctx.replace(":", "-")}" data-quick="${ctx}" value="${esc(state.quick[ctx] || "")}" placeholder="${esc(placeholder)}"
        autocomplete="off" autocorrect="on" enterkeyhint="${ctx.startsWith("grocery:") ? "enter" : "done"}">
    </form>${hint ? `<p class="hint">${hint}</p>` : ""}`;
}

function empty(title, text) {
  return `<div class="empty"><div class="sunball">${ICON.sun}</div><h2>${title}</h2><p>${text}</p></div>`;
}

function section(head, body, count = null) {
  return `<section class="section"><div class="section-head"><span class="eyebrow">${head}${count != null ? `<b>${count}</b>` : ""}</span></div>${body}</section>`;
}

/**
 * One task row. opts.project: show the project tag; opts.act: the right-hand button
 * ("today" sun toggle, "tomorrow" add-to-tomorrow, "restore").
 */
function row(i, opts = {}) {
  const today = state.today;
  const p = C.project(state.data, i.projectID);
  const done = Boolean(i.completedAt);
  const tags = [];
  if (opts.project && p) tags.push(`<span class="tag"><span class="dot" style="background:${color(p)}"></span>${esc(p.name)}</span>`);
  const carried = C.carriedDays(i, today);
  if (carried) tags.push(`<span class="tag warn">Carried over · ${plural(carried, "day")}</span>`);
  const overdue = C.overdueDays(i, today);
  if (overdue) tags.push(`<span class="tag bad">Overdue · ${plural(overdue, "day")}</span>`);
  else if (i.dueDate && !done) tags.push(`<span class="tag">Due ${relativeDay(i.dueDate)}</span>`);
  if (opts.planned && i.plannedDay && C.isActive(i)) {
    const label = i.plannedDay <= today ? "Today" : relativeDay(i.plannedDay);
    tags.push(`<span class="tag">${i.plannedDay <= today ? ICON.sun.replace("<svg", '<svg width="12" height="12"') : ""}${label}</span>`);
  }
  if (i.notes) tags.push(`<span class="tag">Notes</span>`);
  let act = "";
  if (opts.act === "today") {
    const on = C.isOnToday(i, today);
    act = `<button class="act ${on ? "on" : ""}" data-act="today" data-id="${i.id}" aria-label="${on ? "Remove from Today" : "Do today"}">${on ? ICON.sunFill : ICON.sun}</button>`;
  } else if (opts.act === "tomorrow" || opts.act === "tomorrow-off") {
    const on = i.plannedDay === C.addDays(today, 1);
    act = `<button class="act moon ${on ? "on" : ""}" data-act="tomorrow" data-id="${i.id}" aria-label="${on ? "Remove from Tomorrow" : "Plan for tomorrow"}">${ICON.moon}</button>`;
  } else if (opts.act === "restore") {
    act = `<button class="act text" data-act="restore" data-id="${i.id}">Restore</button>`;
  }
  return `<div class="row p${i.priority} ${done ? "done" : ""}" data-act="open" data-id="${i.id}">
    <span class="pbar"></span>
    <button class="check ${done ? "on" : ""}" data-act="complete" data-id="${i.id}" aria-label="${done ? "Mark not done" : "Complete"}">${done ? ICON.check : ""}</button>
    <div class="body"><div class="title">${esc(i.title)}</div>${tags.length ? `<div class="meta">${tags.join("")}</div>` : ""}</div>
    ${act}
  </div>`;
}

const list = (items, opts) => `<div class="list">${items.map((i) => row(i, opts)).join("")}</div>`;

// ---------------------------------------------------------------------------------------------
// Screens

function todayScreen() {
  const d = state.data, today = state.today;
  const items = C.todayList(d, today), done = C.doneToday(d, today);
  const date = C.dayStart(today);
  const hour = new Date().getHours();
  const greet = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
  const sub = items.length ? `${greet}. ${items.length} to do${done.length ? `, ${done.length} done` : ""}.`
    : `${greet}. ${done.length ? "All done for today." : "Nothing planned yet."}`;
  const top = C.highlights(d);
  return hero(date.toLocaleDateString(undefined, { weekday: "long" }),
      esc(date.toLocaleDateString(undefined, { month: "long", day: "numeric" })), sub,
      `<button class="pillbtn" data-act="go" data-route="tomorrow">${ICON.moon} Plan tomorrow</button>`)
    + quickAdd("today", "Add to today…", items.length ? "" : `Try “Fix plot #paper !1 ^fri”`)
    + (items.length ? list(items, { project: true, act: "today" })
      : done.length ? "" : empty("A clear day", "Add something above, or tap ☀︎ on an item below."))
    + (done.length ? section("Done today", list(done, { project: true }), done.length) : "")
    + (top.length ? `<section class="section"><div class="section-head"><span class="eyebrow">Across projects</span></div>
        <div class="section-title">Top priorities</div>
        ${top.map(({ project: p, items: hi, open }) => `<div class="card">
          <div class="card-head" data-act="go" data-route="project" data-id="${p.id}">
            <span class="swatch" style="background:${color(p)}"></span><span class="name">${esc(p.name)}</span>
            <span class="count">${open} open</span><span class="chev">${ICON.chev.replace("<svg", '<svg width="14" height="14"')}</span>
          </div>
          ${hi.length ? hi.map((i) => row(i, { act: "today" })).join("") : `<div class="none">Nothing High or Medium.</div>`}
        </div>`).join("")}</section>` : "");
}

function tomorrowScreen() {
  const d = state.data, today = state.today;
  const tmrw = C.addDays(today, 1);
  const items = C.tomorrowList(d, today);
  const pick = C.pickable(d, today);
  const date = C.dayStart(tmrw);
  return hero("Tomorrow", esc(date.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" })),
      items.length ? `${items.length} lined up. They move to Today at midnight.` : "Nothing lined up yet.")
    + quickAdd("tomorrow", "Add to tomorrow…")
    + (items.length ? list(items, { project: true, act: "tomorrow-off" }) : "")
    + (pick.length ? `<section class="section"><div class="section-head"><span class="eyebrow">Pick from your projects</span></div>
        ${pick.map(({ project: p, items: its }) => `<div class="card">
          <div class="card-head" data-act="go" data-route="project" data-id="${p.id}">
            <span class="swatch" style="background:${color(p)}"></span><span class="name">${esc(p.name)}</span>
            <span class="count">${its.length}</span>
          </div>
          ${its.map((i) => row(i, { act: "tomorrow" })).join("")}
        </div>`).join("")}</section>`
      : items.length ? "" : empty("Nothing to plan", "Add tasks to a project first."));
}

function projectsScreen() {
  const d = state.data;
  const ps = C.liveProjects(d);
  const open = (p) => C.projectItems(d, p.id).length;
  const total = ps.reduce((n, p) => n + open(p), 0);
  const email = loadSession()?.email;
  return hero("Projects", "Projects", `${plural(total, "open task")}`,
      `<button class="pillbtn" data-act="new-project">${ICON.plus} New project</button>`)
    + `<div class="list projects">${ps.map((p) => `<div class="row" data-act="go" data-route="project" data-id="${p.id}">
        <span class="swatch" style="background:${color(p)}"></span>
        <div class="body"><div class="title">${esc(p.name)}</div></div>
        <span class="count">${open(p) || ""}</span><span class="chev">${ICON.chev.replace("<svg", '<svg width="16" height="16"')}</span>
      </div>`).join("")}</div>`
    + `<div class="footer">
        <span>Signed in as ${esc(email || "?")}. Syncs with your Macs every few seconds while open.</span>
        <button data-act="sync">Sync now</button>
        <button data-act="sign-out">Sign out of this phone</button>
      </div>`;
}

function projectScreen(id) {
  const d = state.data;
  const p = C.project(d, id);
  if (!p) { state.route = { name: "projects" }; return projectsScreen(); }
  const items = C.projectItems(d, id);
  const groups = [C.HIGH, C.MEDIUM, C.LOW].map((pr) => [pr, items.filter((i) => i.priority === pr)]).filter(([, g]) => g.length);
  return hero(`<button class="back" data-act="go" data-route="projects">‹ Projects</button>`,
      `<span class="swatch" style="background:${color(p)};width:16px;height:16px;border-radius:4px"></span>${esc(p.name)}`,
      `${items.length} open`,
      `<button class="pillbtn" data-act="edit-project" data-id="${p.id}">${ICON.more} Edit project</button>`)
    + quickAdd(`project:${p.id}`, `Add to ${p.name}…`, `Try “Draft section 3 !1 ^12/20”`)
    + (groups.length ? groups.map(([pr, g]) => section(C.PRIORITY_NAMES[pr], list(g, { act: "today", planned: true }), g.length)).join("")
      : empty("All clear", "Nothing open in this project."));
}

function archiveScreen() {
  const d = state.data;
  const tab = state.archiveTab;
  const items = tab === "archived" ? C.archived(d) : C.completed(d);
  return hero("Archive", "Archive", tab === "archived" ? "Archived tasks. Restore puts them back as open." : "Finished tasks. Tap the circle to reopen.")
    + `<div class="seg">
        <button class="${tab === "archived" ? "on" : ""}" data-act="archive-tab" data-tab="archived">Archived</button>
        <button class="${tab === "completed" ? "on" : ""}" data-act="archive-tab" data-tab="completed">Completed</button>
      </div>`
    + (items.length ? list(items, { project: true, act: tab === "archived" ? "restore" : "" })
      : empty("Nothing here", tab === "archived" ? "Archived tasks show up here." : "Completed tasks show up here."));
}

// ---------------------------------------------------------------------------------------------
// Groceries: one list per store; tick into the cart, clear the cart when done, buy again from history

/** A list's color, which its circles and quantity pills pick up. */
const storeColor = (s) => `style="--pc:${color(s)}"`;

function groceryRow(g, s) {
  const inCart = Boolean(g.checkedAt);
  return `<div class="row grocery ${inCart ? "done" : ""}" ${storeColor(s)} data-act="open-grocery" data-id="${g.id}">
    <button class="check ${inCart ? "on" : ""}" data-act="tick" data-id="${g.id}" aria-label="${inCart ? "Back on the list" : C.isCustomStore(g.store) ? "Done" : "In the cart"}">${inCart ? ICON.check : ""}</button>
    <div class="body"><div class="title">${esc(g.name)}${g.qty > 1 ? ` <span class="qty">x${g.qty}</span>` : ""}</div>
      ${g.note ? `<div class="note">${esc(g.note)}</div>` : ""}</div>
  </div>`;
}

/** Things bought here before, as one-tap chips; narrowed to what's being typed in the add field. */
function buyAgainHTML(store) {
  const q = state.quick[`grocery:${store}`] || "";
  const gs = C.buyAgain(state.data, store, q);
  const [again, before] = C.isCustomStore(store) ? ["Add again", "Used before"] : ["Buy again", "Bought before"];
  return `<div class="buyagain">${gs.length ? `<div class="section-head"><span class="eyebrow">${q.trim() ? before : again}</span></div>
    <div class="chips">${gs.map((g) => `<button class="chip" data-act="rebuy" data-id="${g.id}">+ ${esc(g.name)}</button>`).join("")}</div>` : ""}</div>`;
}

function groceriesScreen() {
  const d = state.data, all = C.stores(d);
  const s = all.find((x) => x.key === state.store) || all[0];
  const store = state.store = s.key;
  const custom = C.isCustomStore(store); // may not be for shopping, so its wording is neutral
  const list = C.groceryList(d, store), cart = C.groceryCart(d, store);
  const total = C.openCount(d);
  const sub = total ? `${plural(total, "thing")} on your lists.` : "Nothing on your lists right now.";
  return hero("Groceries", "Shopping list", sub,
      `<button class="pillbtn" data-act="new-store">${ICON.plus} New list</button>`
      + (custom ? `<button class="pillbtn" data-act="edit-store" data-store="${store}">${ICON.more} Edit list</button>` : ""))
    + `<div class="seg stores">${all.map((x) => {
      const n = C.groceryList(d, x.key).length;
      return `<button class="${x.key === store ? "on" : ""}" ${storeColor(x)} data-act="store" data-store="${x.key}">${esc(x.short)}${n ? `<b>${n}</b>` : ""}</button>`;
    }).join("")}</div>`
    + quickAdd(`grocery:${store}`, custom ? "Add…  try “cookies x2”" : `Add to ${s.short}…  try “bok choy x2”`)
    + (list.length ? `<div class="list">${list.map((g) => groceryRow(g, s)).join("")}</div>`
      : cart.length ? "" : `<p class="none">Nothing on the ${esc(s.name)} list.</p>`)
    + buyAgainHTML(store)
    + (cart.length ? `<section class="section"><div class="section-head"><span class="eyebrow">${custom ? "Done" : "In cart"}<b>${cart.length}</b></span>
        <button class="clear" data-act="clear-cart" data-store="${store}">${custom ? "Clear done" : "Clear cart"}</button></div>
        <div class="list">${cart.map((g) => groceryRow(g, s)).join("")}</div></section>` : "");
}

function tabbar() {
  const r = state.route.name;
  const tab = (name, label, icon, on) => `<button class="tab ${on ? "on" : ""}" data-act="go" data-route="${name}">${icon}${label}</button>`;
  return `<nav class="tabbar"><div class="tabs">
    ${tab("today", "Today", ICON.sun, r === "today")}
    ${tab("tomorrow", "Tomorrow", ICON.moon, r === "tomorrow")}
    ${tab("projects", "Projects", ICON.folder, r === "projects" || r === "project")}
    ${tab("archive", "Archive", ICON.box, r === "archive")}
    ${tab("groceries", "Groceries", ICON.cart, r === "groceries")}
  </div></nav>`;
}

// ---------------------------------------------------------------------------------------------
// Sheets: item editor and project editor (edit a draft; Done applies it as one undoable edit)

function itemSheet(dr) {
  const today = state.today, tmrw = C.addDays(today, 1);
  const ps = C.liveProjects(state.data);
  const done = Boolean(dr.completedAt), arch = Boolean(dr.archivedAt);
  return `<div class="sheet-bar"><button data-act="close-sheet">Cancel</button><b>Task</b><button class="strong" data-act="save-item">Done</button></div>
    <div class="field"><textarea id="f-title" data-draft="title" rows="2" placeholder="Title">${esc(dr.title)}</textarea></div>
    <div class="field"><span class="label">Priority</span><div class="seg prio">
      ${[C.HIGH, C.MEDIUM, C.LOW].map((pr) => `<button class="p${pr} ${dr.priority === pr ? "on" : ""}" data-act="draft-priority" data-p="${pr}">${C.PRIORITY_NAMES[pr]}</button>`).join("")}
    </div></div>
    <div class="field"><label for="f-project">Project</label><select id="f-project" data-draft="projectID">
      ${ps.map((p) => `<option value="${p.id}" ${p.id === dr.projectID ? "selected" : ""}>${esc(p.name)}</option>`).join("")}
    </select></div>
    <div class="field"><span class="label">Do on</span><div class="inline">
      <button class="chip ${dr.plannedDay && dr.plannedDay <= today ? "on" : ""}" data-act="draft-plan" data-day="${today}">Today</button>
      <button class="chip ${dr.plannedDay === tmrw ? "on" : ""}" data-act="draft-plan" data-day="${tmrw}">Tomorrow</button>
      ${dr.plannedDay ? `<button class="chip" data-act="draft-plan" data-day="">Clear</button>` : ""}
    </div><div class="inline" style="margin-top:8px">
      <input type="date" id="f-planned" data-draft="plannedDay" value="${dr.plannedDay || ""}" aria-label="Do on date">
    </div></div>
    <div class="field"><span class="label">Due</span><div class="inline">
      <input type="date" id="f-due" data-draft="dueDate" value="${dr.dueDate || ""}">
      ${dr.dueDate ? `<button class="chip" data-act="draft-due-clear">Clear</button>` : ""}
    </div></div>
    <div class="field"><label for="f-notes">Notes</label><textarea id="f-notes" data-draft="notes" rows="4">${esc(dr.notes || "")}</textarea></div>
    <div class="actions">
      <button class="btn" data-act="sheet-complete" data-id="${dr.id}">${done ? "Mark not done" : "Complete"}</button>
      <button class="btn" data-act="${arch ? "sheet-restore" : "sheet-archive"}" data-id="${dr.id}">${arch ? "Restore" : "Archive"}</button>
      <button class="btn danger" data-act="sheet-delete" data-id="${dr.id}">Delete</button>
    </div>`;
}

function grocerySheet(dr) {
  const inCart = Boolean(dr.checkedAt);
  return `<div class="sheet-bar"><button data-act="close-sheet">Cancel</button><b>${C.isCustomStore(dr.store) ? "Item" : "Grocery"}</b><button class="strong" data-act="save-grocery">Done</button></div>
    <div class="field"><label for="f-gname">Name</label><input type="text" id="f-gname" data-draft="name" value="${esc(dr.name)}" autocomplete="off"></div>
    <div class="field"><span class="label">Quantity</span><div class="inline stepper">
      <button class="chip" data-act="draft-qty" data-step="-1" aria-label="Fewer">−</button><b>${dr.qty}</b>
      <button class="chip" data-act="draft-qty" data-step="1" aria-label="More">+</button></div></div>
    <div class="field"><label for="f-gnote">Note</label><input type="text" id="f-gnote" data-draft="note" value="${esc(dr.note || "")}" placeholder="pork and chive, the big bag" autocomplete="off"></div>
    <div class="field"><span class="label">List</span><div class="seg stores">
      ${C.stores(state.data).map((x) => `<button class="${dr.store === x.key ? "on" : ""}" ${storeColor(x)} data-act="draft-store" data-store="${x.key}">${esc(x.short)}</button>`).join("")}
    </div></div>
    <div class="actions">
      ${dr.clearedAt ? "" : `<button class="btn" data-act="sheet-tick" data-id="${dr.id}">${inCart ? "Back on the list" : C.isCustomStore(dr.store) ? "Mark done" : "Put in the cart"}</button>`}
      <button class="btn danger" data-act="sheet-delete-grocery" data-id="${dr.id}">Delete${dr.timesBought ? " (and forget it)" : ""}</button>
    </div>`;
}

/** Color picker for the open sheet's draft. */
const swatches = (dr) => `<div class="field"><span class="label">Color</span><div class="swatches">
      ${Array.from({ length: C.PROJECT_COLOR_COUNT }, (_, k) => `<button class="${dr.colorIndex === k ? "on" : ""}" style="background:var(--c${k})" data-act="draft-color" data-k="${k}" aria-label="Color ${k}"></button>`).join("")}
    </div></div>`;

function storeSheet(dr) {
  const isNew = !dr.id;
  return `<div class="sheet-bar"><button data-act="close-sheet">Cancel</button><b>${isNew ? "New list" : "List"}</b>
      <button class="strong" data-act="save-store">${isNew ? "Add" : "Done"}</button></div>
    <div class="field"><label for="f-sname">Name</label><input type="text" id="f-sname" data-draft="name" value="${esc(dr.name)}" placeholder="H Mart, or Bring this weekend" autocomplete="off"></div>
    ${swatches(dr)}
    ${isNew ? "" : `<div class="actions"><button class="btn danger" data-act="delete-store" data-store="${dr.id}">Delete list and everything on it</button></div>`}`;
}

function projectSheet(dr) {
  const isNew = !dr.id, isInbox = dr.id === C.INBOX_ID;
  return `<div class="sheet-bar"><button data-act="close-sheet">Cancel</button><b>${isNew ? "New project" : "Project"}</b>
      <button class="strong" data-act="save-project">${isNew ? "Add" : "Done"}</button></div>
    <div class="field"><label for="f-name">Name</label><input type="text" id="f-name" data-draft="name" value="${esc(dr.name)}" autocomplete="off"></div>
    ${swatches(dr)}
    ${isNew || isInbox ? "" : `<div class="actions">
      <div class="inline"><button class="btn" data-act="project-up" data-id="${dr.id}">Move up</button><button class="btn" data-act="project-down" data-id="${dr.id}">Move down</button></div>
      <button class="btn danger" data-act="delete-project" data-id="${dr.id}">Delete project and its tasks</button>
    </div>`}`;
}

// ---------------------------------------------------------------------------------------------
// Sign in / setup

function setupScreen() {
  return `<div class="signin"><img src="icons/icon-180.png" alt=""><h1>Daily Todo</h1>
    <p>Not connected yet: put your Supabase project URL and publishable key in <code>config.js</code>.</p></div>`;
}

function signInScreen() {
  const s = state.signIn;
  return `<div class="signin"><img src="icons/icon-180.png" alt=""><h1>Daily Todo</h1>
    <p>Sign in to sync with your Macs.</p>
    <form data-form="sign-in">
      <div class="field"><label for="f-email">Email</label><input type="email" id="f-email" data-signin="email" value="${esc(s.email)}" autocomplete="username" autocapitalize="off"></div>
      <div class="field"><label for="f-password">Password</label><input type="password" id="f-password" data-signin="password" autocomplete="current-password"></div>
      ${s.error ? `<div class="error">${esc(s.error)}</div>` : ""}
      <button class="btn primary" type="submit" ${s.busy ? "disabled" : ""}>${s.busy ? "Signing in…" : "Sign in"}</button>
    </form></div>`;
}

async function signIn() {
  const s = state.signIn;
  s.busy = true; s.error = ""; render();
  try {
    const client = new Supabase(SUPABASE_URL, SUPABASE_KEY, null, saveSession);
    await client.signIn(s.email.trim(), s.password);
    s.password = "";
    startCloud();
  } catch (e) {
    s.error = e.kind === "auth" ? e.message : `Can't reach the server (${e.message}).`;
  }
  s.busy = false;
  render();
}

// ---------------------------------------------------------------------------------------------
// Render (whole page from state; focus and caret survive re-renders, so typing isn't interrupted)

/** The open sheet, sliding in only the first time it is drawn. */
function sheetHTML() {
  const sh = state.sheet;
  if (!sh) return "";
  const enter = sh.drawn ? "" : "enter";
  sh.drawn = true;
  return `<div class="scrim ${enter}" data-act="close-sheet"></div><div class="sheet ${enter}" role="dialog">
    ${sh.kind === "item" ? itemSheet(sh.draft) : sh.kind === "grocery" ? grocerySheet(sh.draft)
      : sh.kind === "store" ? storeSheet(sh.draft) : projectSheet(sh.draft)}</div>`;
}

function toastHTML() {
  const t = state.toast;
  if (!t || t.until <= Date.now()) return "";
  const enter = t.drawn ? "" : "enter";
  t.drawn = true;
  return `<div class="toast ${enter}">${esc(t.text)}<button data-act="undo">Undo</button></div>`;
}

const app = document.getElementById("app");

function render() {
  state.today = C.dayOf();
  const active = document.activeElement;
  const focus = active && active.id && app.contains(active)
    ? { id: active.id, start: active.selectionStart, end: active.selectionEnd } : null;
  let html;
  if (!configured) html = setupScreen();
  else if (!cloud) html = signInScreen();
  else {
    const r = state.route;
    html = (r.name === "tomorrow" ? tomorrowScreen() : r.name === "projects" ? projectsScreen()
      : r.name === "project" ? projectScreen(r.id) : r.name === "archive" ? archiveScreen()
      : r.name === "groceries" ? groceriesScreen() : todayScreen())
      + tabbar()
      + sheetHTML() + toastHTML();
  }
  app.innerHTML = html;
  if (focus) {
    const el = document.getElementById(focus.id);
    if (el) {
      el.focus({ preventScroll: true });
      try { el.setSelectionRange(focus.start, focus.end); } catch { /* date and select inputs have no caret */ }
    }
  }
  document.body.style.overflow = state.sheet ? "hidden" : "";
}

// ---------------------------------------------------------------------------------------------
// Events (delegated: every control carries data-act)

function go(route) {
  state.route = route;
  state.sheet = null;
  render();
  window.scrollTo(0, 0);
}

function openItem(id) {
  const i = state.data.items.find((x) => x.id === id);
  if (i) { state.sheet = { kind: "item", draft: C.clone(i) }; render(); }
}

function openProject(id) {
  const p = id && C.project(state.data, id);
  state.sheet = { kind: "project", draft: p ? C.clone(p) : { id: null, name: "", colorIndex: C.nextColor(state.data) } };
  render();
  if (!p) document.getElementById("f-name")?.focus();
}

function saveItem() {
  const dr = state.sheet.draft;
  const title = dr.title.trim().replace(/\s*\n\s*/g, " ");
  if (!title) return document.getElementById("f-title")?.focus();
  state.sheet = null;
  if (!edit((d) => C.updateItem(d, { ...dr, title }))) render();
}

function openGrocery(id) {
  const g = (state.data.groceries || []).find((x) => x.id === id);
  if (g) { state.sheet = { kind: "grocery", draft: C.clone(g) }; render(); }
}

function saveGrocery() {
  const dr = state.sheet.draft;
  const name = dr.name.trim();
  if (!name) return document.getElementById("f-gname")?.focus();
  state.sheet = null;
  if (!edit((d) => C.updateGrocery(d, { ...dr, name, note: (dr.note || "").trim() }))) render();
}

function saveProject() {
  const dr = state.sheet.draft;
  const name = dr.name.trim();
  if (!name) return document.getElementById("f-name")?.focus();
  state.sheet = null;
  if (dr.id) { if (!edit((d) => C.updateProject(d, dr.id, name, dr.colorIndex))) render(); }
  else edit((d) => { C.addProject(d, name, dr.colorIndex); return "Project added"; });
}

function selectStore(key) {
  state.store = key;
  localStorage.setItem(KEY_STORE, key);
}

function openStore(key) {
  const s = key && (state.data.stores || []).find((x) => x.id === key);
  state.sheet = { kind: "store", draft: s ? C.clone(s) : { id: null, name: "", colorIndex: C.nextStoreColor(state.data) } };
  render();
  if (!s) document.getElementById("f-sname")?.focus();
}

function saveStore() {
  const dr = state.sheet.draft;
  const name = dr.name.trim();
  if (!name) return document.getElementById("f-sname")?.focus();
  state.sheet = null;
  if (dr.id) { if (!edit((d) => C.updateStore(d, dr.id, name, dr.colorIndex))) render(); }
  else edit((d) => { selectStore(C.addStore(d, name, dr.colorIndex)); return "List added"; });
}

/** Item actions from a sheet close it first, so the toast and list show the result. */
function sheetAction(change) {
  state.sheet = null;
  if (!edit(change)) render();
}

document.addEventListener("click", (e) => {
  const el = e.target.closest("[data-act]");
  if (!el) return;
  const { act, id } = el.dataset;
  const ids = id ? [id] : [];
  const today = state.today;
  const draft = state.sheet?.draft;
  switch (act) {
    case "go": return go(el.dataset.route === "project" ? { name: "project", id } : { name: el.dataset.route });
    case "open": return openItem(id);
    case "complete": return edit((d) => C.toggleComplete(d, ids));
    case "today": return edit((d) => C.toggleToday(d, ids, today));
    case "tomorrow": return edit((d) => C.toggleTomorrow(d, ids, today));
    case "restore": return edit((d) => C.restore(d, ids));
    case "undo": return undo();
    case "store": selectStore(el.dataset.store); return render();
    case "new-store": return openStore(null);
    case "edit-store": return openStore(el.dataset.store);
    case "save-store": return saveStore();
    case "delete-store": {
      const key = el.dataset.store, s = C.stores(state.data).find((x) => x.key === key);
      if (!s || !confirm(`Delete “${s.name}” and everything on it? You can undo right after.`)) return;
      return sheetAction((d) => C.deleteStore(d, key));
    }
    case "tick": return edit((d) => C.toggleGrocery(d, ids), { toast: false }); // tap again to undo
    case "clear-cart": return edit((d) => C.clearCart(d, el.dataset.store));
    case "rebuy": state.quick[`grocery:${state.store}`] = ""; return edit((d) => C.rebuy(d, ids), { toast: false });
    case "open-grocery": return openGrocery(id);
    case "save-grocery": return saveGrocery();
    case "draft-qty": draft.qty = Math.max(1, draft.qty + +el.dataset.step); return render();
    case "draft-store": draft.store = el.dataset.store; return render();
    case "sheet-tick": return sheetAction((d) => C.toggleGrocery(d, ids));
    case "sheet-delete-grocery": return sheetAction((d) => C.deleteGroceries(d, ids));
    case "archive-tab": state.archiveTab = el.dataset.tab; return render();
    case "sync": return syncNow();
    case "sync-error": alert(state.sync.message || "Sync problem"); return syncNow();
    case "sign-out":
      if (!confirm("Sign out of this phone? Your tasks stay on your Macs and in the cloud.")) return;
      saveSession(null); cloud = null; return render();
    case "new-project": return openProject(null);
    case "edit-project": return openProject(id);
    case "close-sheet": state.sheet = null; return render();
    case "save-item": return saveItem();
    case "save-project": return saveProject();
    case "draft-priority": draft.priority = +el.dataset.p; return render();
    case "draft-plan": if (el.dataset.day) draft.plannedDay = el.dataset.day; else delete draft.plannedDay; return render();
    case "draft-due-clear": delete draft.dueDate; return render();
    case "draft-color": draft.colorIndex = +el.dataset.k; return render();
    case "sheet-complete": return sheetAction((d) => C.toggleComplete(d, ids));
    case "sheet-archive": return sheetAction((d) => C.archive(d, ids));
    case "sheet-restore": return sheetAction((d) => C.restore(d, ids));
    case "sheet-delete": return sheetAction((d) => C.deleteItems(d, ids));
    case "project-up": return edit((d) => C.moveProject(d, id, -1), { toast: false });
    case "project-down": return edit((d) => C.moveProject(d, id, +1), { toast: false });
    case "delete-project": {
      const p = C.project(state.data, id);
      if (!p || !confirm(`Delete “${p.name}” and its ${plural(C.projectItems(state.data, id).length, "open task")}? You can undo right after.`)) return;
      state.sheet = null;
      state.route = { name: "projects" };
      return edit((d) => C.deleteProject(d, id));
    }
  }
});

// typing: quick-add text, sheet drafts and the sign-in form update state without re-rendering
document.addEventListener("input", (e) => {
  const el = e.target;
  if (el.dataset.quick) {
    state.quick[el.dataset.quick] = el.value;
    // narrow the buy-again chips as you type; only that part is redrawn, so the keyboard stays put
    const chips = app.querySelector(".buyagain");
    if (chips && el.dataset.quick.startsWith("grocery:")) chips.outerHTML = buyAgainHTML(el.dataset.quick.slice(8));
  }
  else if (el.dataset.signin) state.signIn[el.dataset.signin] = el.value;
  else if (el.dataset.draft && state.sheet) {
    if (el.value === "" && ["plannedDay", "dueDate"].includes(el.dataset.draft)) delete state.sheet.draft[el.dataset.draft];
    else state.sheet.draft[el.dataset.draft] = el.value;
    if (el.type === "date") render(); // show or hide the Clear chip
  }
});

document.addEventListener("submit", (e) => {
  e.preventDefault();
  const form = e.target;
  if (form.dataset.form === "sign-in") return signIn();
  const ctxName = form.dataset.ctx;
  if (!ctxName) return;
  const text = (state.quick[ctxName] || "").trim();
  if (!text) return;
  if (ctxName.startsWith("grocery:")) {
    // the field empties even if the thing was already on the list; quiet, so adding many is quick
    state.quick[ctxName] = "";
    if (!edit((d) => C.addGrocery(d, text, ctxName.slice(8)), { toast: false })) render();
    return;
  }
  const ctx = ctxName.startsWith("project:") ? { kind: "project", id: ctxName.slice(8) } : { kind: ctxName };
  if (edit((d) => (C.addFromText(d, text, ctx, state.today) ? "Added" : ""))) {
    state.quick[ctxName] = "";
    render();
  }
});

// ---------------------------------------------------------------------------------------------
// Start

if ("serviceWorker" in navigator && location.protocol === "https:") navigator.serviceWorker.register("sw.js");
startCloud();
render();

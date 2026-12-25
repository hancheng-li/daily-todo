// Daily Todo core logic for the web app: a line-by-line port of Sources/DailyTodoCore (Swift).
// Same data as todo-data.json: {version, projects: [...], items: [...], groceries: [...], stores: [...]}, with
//   times  "2026-12-13T22:01:54Z"  (UTC, whole seconds; Swift's .iso8601)
//   days   "2026-12-20"            (local calendar day)
//   ids    uppercase UUID strings  (Swift writes them uppercase; compared as strings here)
// Records are plain objects; a field that is unset is left out (never null), as Swift writes it.

export const INBOX_ID = "00000000-0000-0000-0000-000000000001";
export const HIGH = 1, MEDIUM = 2, LOW = 3;
export const PRIORITY_NAMES = { 1: "High", 2: "Medium", 3: "Low" };
export const PROJECT_COLOR_COUNT = 11; // Theme.projectColors; index 0 is the Inbox's gray
export const TOMBSTONE_LIFETIME_MS = 30 * 86400e3; // a deletion is remembered for 30 days

// ---------------------------------------------------------------------------------------------
// Times and days

/** ISO time to whole seconds, e.g. "2026-12-13T22:01:54Z". */
export function isoTime(date = new Date()) {
  return new Date(Math.floor(date.getTime() / 1000) * 1000).toISOString().replace(".000Z", "Z");
}

const ms = (iso) => Date.parse(iso);
const pad = (n, w = 2) => String(n).padStart(w, "0");

/** Local calendar day of a Date, "yyyy-MM-dd". */
export function dayOf(date = new Date()) {
  return `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** "yyyy-MM-dd" -> [y, m, d], or null if malformed (Day(string:) in Swift). */
export function parseDay(s) {
  if (typeof s !== "string") return null;
  const p = s.split("-").map(Number);
  if (p.length !== 3 || p.some(isNaN) || p[1] < 1 || p[1] > 12 || p[2] < 1 || p[2] > 31) return null;
  return p;
}

/** Local midnight at the start of a day. */
export function dayStart(day) {
  const [y, m, d] = parseDay(day);
  return new Date(y, m - 1, d);
}

export function addDays(day, n) {
  const [y, m, d] = parseDay(day);
  return dayOf(new Date(y, m - 1, d + n)); // Date rolls months and years over, DST-safe at midnight
}

/** Whole days from a to b (positive if b is later). Done in UTC so DST changes don't matter. */
export function daysBetween(a, b) {
  const [ya, ma, da] = parseDay(a), [yb, mb, db] = parseDay(b);
  return Math.round((Date.UTC(yb, mb - 1, db) - Date.UTC(ya, ma - 1, da)) / 86400e3);
}

// "yyyy-MM-dd" strings are zero-padded, so plain string comparison orders days.

// ---------------------------------------------------------------------------------------------
// Records

export function newID() {
  return crypto.randomUUID().toUpperCase();
}

export function isActive(item) {
  return !item.completedAt && !item.archivedAt && !item.deletedAt;
}

/** Record with keys sorted and unset fields dropped: two records are equal iff these strings are. */
function canonical(r) {
  return JSON.stringify(Object.keys(r).filter((k) => r[k] != null).sort().map((k) => [k, r[k]]));
}

export const sameRecord = (a, b) => canonical(a) === canonical(b);

/** Fill defaults and normalise ids and times, like the tolerant Swift decoder. Returns a new object. */
export function normalize(raw, now = new Date()) {
  const t = isoTime(now);
  const time = (s) => (s && !isNaN(ms(s)) ? isoTime(new Date(ms(s))) : undefined);
  const day = (s) => (parseDay(s) ? dayOf(dayStart(s)) : undefined);
  const clean = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v != null));
  const projects = (raw.projects || []).filter((p) => typeof p.name === "string").map((p) => clean({
    id: (p.id || newID()).toUpperCase(),
    name: p.name,
    colorIndex: p.colorIndex ?? 0,
    sortOrder: p.sortOrder ?? 0,
    createdAt: time(p.createdAt) ?? t,
    modifiedAt: time(p.modifiedAt) ?? t,
    deletedAt: time(p.deletedAt),
  }));
  const items = (raw.items || []).filter((i) => typeof i.title === "string").map((i) => clean({
    id: (i.id || newID()).toUpperCase(),
    title: i.title,
    notes: i.notes ?? "",
    projectID: (i.projectID || INBOX_ID).toUpperCase(),
    priority: [HIGH, MEDIUM, LOW].includes(i.priority) ? i.priority : MEDIUM,
    dueDate: day(i.dueDate),
    plannedDay: day(i.plannedDay),
    completedAt: time(i.completedAt),
    archivedAt: time(i.archivedAt),
    createdAt: time(i.createdAt) ?? t,
    modifiedAt: time(i.modifiedAt) ?? t,
    deletedAt: time(i.deletedAt),
  }));
  const count = (n, min) => (Number.isInteger(n) && n >= min ? n : min);
  const groceries = [...(raw.groceries || []), ...(raw.customGroceries || [])].filter((g) => typeof g.name === "string").map((g) => clean({
    id: (g.id || newID()).toUpperCase(),
    name: g.name,
    store: STORE_KEYS.includes(g.store) ? g.store : isID(g.store) ? g.store.toUpperCase() : STORE_KEYS[0],
    qty: count(g.qty, 1),
    note: g.note ?? "",
    timesBought: count(g.timesBought, 0),
    addedAt: time(g.addedAt) ?? time(g.createdAt) ?? t,
    checkedAt: time(g.checkedAt),
    clearedAt: time(g.clearedAt),
    createdAt: time(g.createdAt) ?? t,
    modifiedAt: time(g.modifiedAt) ?? t,
    deletedAt: time(g.deletedAt),
  }));
  const stores = (raw.stores || []).filter((s) => typeof s.name === "string").map((s) => clean({
    id: (s.id || newID()).toUpperCase(),
    name: s.name,
    colorIndex: count(s.colorIndex ?? 1, 0),
    createdAt: time(s.createdAt) ?? t,
    modifiedAt: time(s.modifiedAt) ?? t,
    deletedAt: time(s.deletedAt),
  }));
  return { version: raw.version ?? 1, projects, items, groceries, stores };
}

/**
 * The document as written to the cloud (TodoData.encode in Swift). Groceries on added lists go under
 * their own key: app versions from before added lists would read them as Costco's and save them that
 * way; a key they don't know they just leave out, and the merge puts it back.
 */
export function toDocument(data) {
  const { groceries = [], stores = [], ...rest } = data;
  const doc = { ...rest, groceries: groceries.filter((g) => !isCustomStore(g.store)) };
  const custom = groceries.filter((g) => isCustomStore(g.store));
  if (custom.length) doc.customGroceries = custom;
  if (stores.length) doc.stores = stores;
  return doc;
}

export function emptyData(now = new Date()) {
  const t = isoTime(now);
  return {
    version: 1,
    projects: [{ id: INBOX_ID, name: "Inbox", colorIndex: 0, sortOrder: -1, createdAt: t, modifiedAt: t }],
    items: [],
    groceries: [],
    stores: [],
  };
}

export function clone(data) {
  return JSON.parse(JSON.stringify(data));
}

/** Make sure the Inbox exists; a made-up one is stamped at the epoch so any synced Inbox wins. */
export function ensureInbox(data, now = new Date()) {
  const inbox = data.projects.find((p) => p.id === INBOX_ID);
  if (inbox) {
    if (inbox.deletedAt) {
      delete inbox.deletedAt;
      inbox.modifiedAt = isoTime(now);
    }
  } else {
    data.projects.unshift({ id: INBOX_ID, name: "Inbox", colorIndex: 0, sortOrder: -1,
      createdAt: isoTime(now), modifiedAt: "1970-01-01T00:00:00Z" });
  }
  return data;
}

/** Drop tombstones older than the cutoff (ms since epoch). Mutates and returns data. */
export function purgeTombstones(data, cutoffMs) {
  data.items = data.items.filter((i) => !(i.deletedAt && ms(i.deletedAt) < cutoffMs));
  data.projects = data.projects.filter((p) => !(p.deletedAt && ms(p.deletedAt) < cutoffMs && p.id !== INBOX_ID));
  data.groceries = (data.groceries || []).filter((g) => !(g.deletedAt && ms(g.deletedAt) < cutoffMs));
  data.stores = (data.stores || []).filter((s) => !(s.deletedAt && ms(s.deletedAt) < cutoffMs));
  return data;
}

// ---------------------------------------------------------------------------------------------
// Merge (Merge.swift): record-level last-writer-wins

/**
 * Newer modifiedAt wins per record; on a tie, remote wins. Keeps remote order, then appends
 * records only local has. Nothing is ever dropped (deletions are tombstones).
 */
export function merge(local, remote) {
  return {
    version: Math.max(local.version, remote.version),
    projects: mergeRecords(local.projects, remote.projects),
    items: mergeRecords(local.items, remote.items),
    groceries: mergeRecords(local.groceries || [], remote.groceries || []),
    stores: mergeRecords(local.stores || [], remote.stores || []),
  };
}

function mergeRecords(local, remote) {
  const localByID = new Map();
  for (const l of local) {
    const prev = localByID.get(l.id);
    if (!prev || ms(l.modifiedAt) > ms(prev.modifiedAt)) localByID.set(l.id, l);
  }
  const seen = new Set();
  const out = [];
  for (const r of remote) {
    if (seen.has(r.id)) continue;
    seen.add(r.id);
    const l = localByID.get(r.id);
    out.push(l && ms(l.modifiedAt) > ms(r.modifiedAt) ? l : r);
  }
  for (const l of local) {
    if (seen.has(l.id)) continue;
    seen.add(l.id);
    out.push(localByID.get(l.id));
  }
  return out;
}

/** The records that differ between before and after, as [old, new] pairs (undefined = absent). */
export function changes(before, after) {
  const b = new Map(before.map((r) => [r.id, r]));
  const a = new Map(after.map((r) => [r.id, r]));
  const out = [];
  for (const id of new Set([...b.keys(), ...a.keys()])) {
    const old = b.get(id), now = a.get(id);
    if (!old || !now || !sameRecord(old, now)) out.push([old, now]);
  }
  return out;
}

/** Same records in any order (an order difference alone isn't worth a write). */
export function sameRecords(a, b) {
  const same = (x, y) => {
    if (x.length !== y.length) return false;
    const m = new Map(y.map((r) => [r.id, r]));
    return x.every((r) => m.has(r.id) && sameRecord(r, m.get(r.id)));
  };
  return a.version === b.version && same(a.items, b.items) && same(a.projects, b.projects)
    && same(a.groceries || [], b.groceries || []) && same(a.stores || [], b.stores || []);
}

// ---------------------------------------------------------------------------------------------
// Edits (Edits.swift): stamping and undo

/** Give every record that changed between before and after a new modifiedAt. Returns a new object. */
export function stamp(before, after, now = new Date()) {
  const out = clone(after);
  const t = isoTime(now);
  const changedItems = new Set(changes(before.items, after.items).filter(([, n]) => n).map(([, n]) => n.id));
  const changedProjects = new Set(changes(before.projects, after.projects).filter(([, n]) => n).map(([, n]) => n.id));
  const changedGroceries = new Set(changes(before.groceries || [], after.groceries || []).filter(([, n]) => n).map(([, n]) => n.id));
  const changedStores = new Set(changes(before.stores || [], after.stores || []).filter(([, n]) => n).map(([, n]) => n.id));
  for (const i of out.items) if (changedItems.has(i.id)) i.modifiedAt = t;
  for (const p of out.projects) if (changedProjects.has(p.id)) p.modifiedAt = t;
  for (const g of out.groceries || []) if (changedGroceries.has(g.id)) g.modifiedAt = t;
  for (const s of out.stores || []) if (changedStores.has(s.id)) s.modifiedAt = t;
  return out;
}

/** What to put back to undo before -> after. */
export function revert(before, after) {
  return { items: changes(before.items, after.items), projects: changes(before.projects, after.projects),
    groceries: changes(before.groceries || [], after.groceries || []), stores: changes(before.stores || [], after.stores || []) };
}

/** True if the revert has nothing to put back (the edit changed nothing). */
export function isEmptyRevert(r) {
  return !r.items.length && !r.projects.length && !r.groceries.length && !r.stores.length;
}

/**
 * Undo on the current data: changed records go back to their old version with a fresh timestamp
 * (so the undo also wins the sync merge), records the edit created get a tombstone.
 */
export function applyRevert(r, data, now = new Date()) {
  const out = clone(data);
  const t = isoTime(now);
  const put = (pairs, records) => {
    for (const [old] of pairs) {
      if (!old) continue;
      const restored = { ...clone(old), modifiedAt: t };
      const i = records.findIndex((x) => x.id === old.id);
      if (i >= 0) records[i] = restored; else records.push(restored);
    }
    for (const [old, created] of pairs) {
      if (old || !created) continue;
      const x = records.find((y) => y.id === created.id);
      if (x) { x.deletedAt = t; x.modifiedAt = t; }
    }
  };
  out.groceries = out.groceries || [];
  out.stores = out.stores || [];
  put(r.items, out.items);
  put(r.projects, out.projects);
  put(r.groceries || [], out.groceries);
  put(r.stores || [], out.stores);
  return out;
}

// ---------------------------------------------------------------------------------------------
// Agenda (Agenda.swift): what goes on which list, derived from the data and today's date

/** Priority, then earliest due date, then oldest first. */
export function ordered(items) {
  const key = (i) => [i.priority, i.dueDate ?? "9999", ms(i.createdAt)];
  return [...items].sort((a, b) => {
    const ka = key(a), kb = key(b);
    for (let k = 0; k < 3; k++) if (ka[k] !== kb[k]) return ka[k] < kb[k] ? -1 : 1;
    return 0;
  });
}

export function liveProjects(data) {
  return data.projects.filter((p) => !p.deletedAt)
    .sort((a, b) => a.sortOrder - b.sortOrder || ms(a.createdAt) - ms(b.createdAt));
}

export function project(data, id) {
  return data.projects.find((p) => p.id === id && !p.deletedAt);
}

/** On Today: due today or earlier, or planned for today or an earlier day (rolled over). */
export function isOnToday(item, today) {
  if (!isActive(item)) return false;
  return (item.dueDate && item.dueDate <= today) || (item.plannedDay && item.plannedDay <= today) || false;
}

export function todayList(data, today) {
  return ordered(data.items.filter((i) => isOnToday(i, today)));
}

/** Finished today and not archived: shown struck through under Today. */
export function doneToday(data, today) {
  return data.items
    .filter((i) => !i.deletedAt && !i.archivedAt && i.completedAt && dayOf(new Date(ms(i.completedAt))) === today)
    .sort((a, b) => ms(b.completedAt) - ms(a.completedAt));
}

/** Lined up for tomorrow (planned or due tomorrow) and not already on Today. */
export function tomorrowList(data, today) {
  const tmrw = addDays(today, 1);
  return ordered(data.items.filter((i) =>
    isActive(i) && !isOnToday(i, today) && (i.plannedDay === tmrw || i.dueDate === tmrw)));
}

/** Days an item has been carried over: planned for an earlier day and still not done. */
export function carriedDays(item, today) {
  if (!isActive(item) || !item.plannedDay || !(item.plannedDay < today)) return null;
  return daysBetween(item.plannedDay, today);
}

export function overdueDays(item, today) {
  if (!isActive(item) || !item.dueDate || !(item.dueDate < today)) return null;
  return daysBetween(item.dueDate, today);
}

/** Open items of one project, highest priority first. */
export function projectItems(data, projectID) {
  return ordered(data.items.filter((i) => isActive(i) && i.projectID === projectID));
}

/** For each project: all its High items, or its Medium items if it has no High. */
export function highlights(data) {
  return liveProjects(data).flatMap((p) => {
    const open = projectItems(data, p.id);
    if (!open.length) return [];
    const high = open.filter((i) => i.priority === HIGH);
    return [{ project: p, items: high.length ? high : open.filter((i) => i.priority === MEDIUM), open: open.length }];
  });
}

/** Open items not yet lined up for today or tomorrow, by project: what the planner offers. */
export function pickable(data, today) {
  const tmrw = new Set(tomorrowList(data, today).map((i) => i.id));
  return liveProjects(data).flatMap((p) => {
    const items = projectItems(data, p.id).filter((i) => !isOnToday(i, today) && !tmrw.has(i.id));
    return items.length ? [{ project: p, items }] : [];
  });
}

export function archived(data) {
  return data.items.filter((i) => !i.deletedAt && i.archivedAt).sort((a, b) => ms(b.archivedAt) - ms(a.archivedAt));
}

export function completed(data) {
  return data.items.filter((i) => !i.deletedAt && !i.archivedAt && i.completedAt)
    .sort((a, b) => ms(b.completedAt) - ms(a.completedAt));
}

// ---------------------------------------------------------------------------------------------
// Quick add (QuickAdd.swift): "Fix plots #paper !1 ^fri @today"

const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"]; // Date.getDay() 0...6

function priorityToken(s) {
  if (["1", "h", "high"].includes(s)) return HIGH;
  if (["2", "m", "med", "medium"].includes(s)) return MEDIUM;
  if (["3", "l", "low"].includes(s)) return LOW;
  return null;
}

function dateToken(s, today) {
  if (["today", "tod"].includes(s)) return today;
  if (["tom", "tomorrow", "tmr"].includes(s)) return addDays(today, 1);
  // weekday: the next one strictly after today ("^fri" on a Friday means next week)
  const w = s.length >= 3 ? WEEKDAYS.indexOf(s.slice(0, 3)) : -1;
  if (w >= 0) {
    const delta = (w - dayStart(today).getDay() + 7) % 7 || 7;
    return addDays(today, delta);
  }
  // relative: 3d, 2w
  const rel = /^(\d+)([dw])$/.exec(s);
  if (rel) return addDays(today, rel[2] === "d" ? +rel[1] : 7 * rel[1]);
  // ISO date
  if (s.split("-").length === 3 && parseDay(s)) return dayOf(dayStart(s));
  // month/day: the next such date on or after today
  const md = s.split("/").map(Number);
  if (md.length === 2 && !md.some(isNaN) && md[0] >= 1 && md[0] <= 12 && md[1] >= 1 && md[1] <= 31) {
    const year = +today.slice(0, 4);
    const thisYear = `${pad(year, 4)}-${pad(md[0])}-${pad(md[1])}`;
    return thisYear >= today ? thisYear : `${pad(year + 1, 4)}-${pad(md[0])}-${pad(md[1])}`;
  }
  return null;
}

/** Parse one quick-add line. Tokens that don't parse stay in the title. */
export function parseQuickAdd(text, today) {
  const q = { title: "", projectName: null, priority: null, dueDate: null, plannedDay: null };
  const words = [];
  for (const token of text.split(" ").filter(Boolean)) {
    const body = token.slice(1).toLowerCase();
    const c = token[0];
    if (c === "#" && body) q.projectName = token.slice(1);
    else if (c === "!" && priorityToken(body)) q.priority = priorityToken(body);
    else if (c === "^" && dateToken(body, today)) q.dueDate = dateToken(body, today);
    else if (c === "@" && ["today", "tod"].includes(body)) q.plannedDay = today;
    else if (c === "@" && ["tom", "tomorrow", "tmr"].includes(body)) q.plannedDay = addDays(today, 1);
    else words.push(token);
  }
  q.title = words.join(" ");
  return q;
}

/** Match a typed project name: exact (ignoring case, spaces, - and _), else a unique prefix. */
export function resolveProject(name, projects) {
  const norm = (s) => s.toLowerCase().replace(/[ \-_]/g, "");
  const key = norm(name);
  const exact = projects.find((p) => norm(p.name) === key);
  if (exact) return exact;
  const prefixed = projects.filter((p) => norm(p.name).startsWith(key));
  return prefixed.length === 1 ? prefixed[0] : null;
}

// ---------------------------------------------------------------------------------------------
// Actions (Store.swift): each changes `d` in place; the caller stamps and records undo

export function nextColor(d) {
  const max = Math.max(0, ...liveProjects(d).map((p) => p.colorIndex));
  return (max % (PROJECT_COLOR_COUNT - 1)) + 1;
}

export function nextSort(d) {
  return Math.max(0, ...liveProjects(d).map((p) => p.sortOrder)) + 1;
}

function newProject(name, colorIndex, sortOrder, now) {
  const t = isoTime(now);
  return { id: newID(), name, colorIndex, sortOrder, createdAt: t, modifiedAt: t };
}

/**
 * Add from a quick-add line. context: {kind: "today" | "tomorrow" | "project" | "inbox", id?}.
 * Returns false if there was no title.
 */
export function addFromText(d, text, context, today, now = new Date()) {
  const q = parseQuickAdd(text, today);
  if (!q.title) return false;
  let projectID = context.kind === "project" ? context.id : INBOX_ID;
  if (q.projectName) {
    const p = resolveProject(q.projectName, liveProjects(d));
    if (p) projectID = p.id;
    else {
      // unknown #name: make the project (dashes and underscores read as spaces)
      const np = newProject(q.projectName.replace(/[-_]/g, " "), nextColor(d), nextSort(d), now);
      d.projects.push(np);
      projectID = np.id;
    }
  }
  let planned = q.plannedDay;
  if (!planned && context.kind === "today") planned = today;
  if (!planned && context.kind === "tomorrow") planned = addDays(today, 1);
  const t = isoTime(now);
  const item = { id: newID(), title: q.title, notes: "", projectID, priority: q.priority ?? MEDIUM,
    createdAt: t, modifiedAt: t };
  if (q.dueDate) item.dueDate = q.dueDate;
  if (planned) item.plannedDay = planned;
  d.items.push(item);
  return true;
}

const pick = (d, ids) => d.items.filter((i) => ids.includes(i.id) && !i.deletedAt);

export function toggleComplete(d, ids, now = new Date()) {
  const allDone = pick(d, ids).every((i) => i.completedAt);
  for (const i of pick(d, ids)) {
    if (allDone) delete i.completedAt; else i.completedAt = isoTime(now);
  }
  return allDone ? "Marked not done" : "Completed";
}

export function archive(d, ids, now = new Date()) {
  for (const i of pick(d, ids)) i.archivedAt = isoTime(now);
  return "Archived";
}

/** Back to open: clears both archived and completed. */
export function restore(d, ids) {
  for (const i of pick(d, ids)) { delete i.archivedAt; delete i.completedAt; }
  return "Restored";
}

/** Put on Today, or take off if all are already planned for today or earlier. */
export function toggleToday(d, ids, today) {
  const all = pick(d, ids).every((i) => i.plannedDay && i.plannedDay <= today);
  for (const i of pick(d, ids)) {
    if (all) delete i.plannedDay; else i.plannedDay = today;
  }
  return all ? "Removed from Today" : "Moved to Today";
}

export function toggleTomorrow(d, ids, today) {
  const t = addDays(today, 1);
  const all = pick(d, ids).every((i) => i.plannedDay === t);
  for (const i of pick(d, ids)) {
    if (all) delete i.plannedDay; else i.plannedDay = t;
  }
  return all ? "Removed from Tomorrow" : "Planned for tomorrow";
}

export function setPriority(d, ids, p) {
  for (const i of pick(d, ids)) i.priority = p;
  return "Priority changed";
}

export function deleteItems(d, ids, now = new Date()) {
  for (const i of pick(d, ids)) i.deletedAt = isoTime(now);
  return "Deleted";
}

/** Replace an item's editable fields (title, notes, project, priority, due, planned). */
export function updateItem(d, edited) {
  const i = d.items.findIndex((x) => x.id === edited.id);
  // unset fields are left out; an empty day field means "none", empty notes stay ""
  if (i >= 0) d.items[i] = Object.fromEntries(Object.entries(edited)
    .filter(([k, v]) => v != null && (v !== "" || k === "notes")));
  return "Edited";
}

export function addProject(d, name, colorIndex = null, now = new Date()) {
  const p = newProject(name, colorIndex ?? nextColor(d), nextSort(d), now);
  d.projects.push(p);
  return p.id;
}

export function updateProject(d, id, name, colorIndex) {
  const p = d.projects.find((x) => x.id === id);
  if (p) { p.name = name; p.colorIndex = colorIndex; }
  return "Project edited";
}

/** Deletes the project and its items (undoable). */
export function deleteProject(d, id, now = new Date()) {
  if (id === INBOX_ID) return "";
  const t = isoTime(now);
  const p = d.projects.find((x) => x.id === id);
  if (p) p.deletedAt = t;
  for (const i of d.items) if (i.projectID === id && !i.deletedAt) i.deletedAt = t;
  return "Project deleted";
}

/** Move a project up (-1) or down (+1) among the non-Inbox projects. */
export function moveProject(d, id, offset) {
  const order = liveProjects(d).filter((p) => p.id !== INBOX_ID);
  const i = order.findIndex((p) => p.id === id), j = i + offset;
  if (i < 0 || j < 0 || j >= order.length) return "";
  [order[i], order[j]] = [order[j], order[i]];
  order.forEach((p, n) => { d.projects.find((x) => x.id === p.id).sortOrder = n + 1; });
  return "Projects reordered";
}

// ---------------------------------------------------------------------------------------------
// Groceries (Groceries.swift): one shopping list per store, plus "buy again" from past trips.
// A grocery record is on the list (to buy), in the cart (checkedAt), or bought (clearedAt: kept as
// history for "buy again"). Re-adding a name the store has seen revives that record, so each
// store keeps one record per thing ever bought, and the history stays small.

export const STORES = [ // built in; you can add more lists (records in data.stores)
  { key: "costco", name: "Costco", short: "Costco", colorIndex: 9 },
  { key: "ranch99", name: "99 Ranch", short: "99 Ranch", colorIndex: 4 },
  { key: "tjwf", name: "Trader Joe's / Whole Foods", short: "TJ's / WF", colorIndex: 5 },
];
const STORE_KEYS = STORES.map((s) => s.key);
const isID = (s) => typeof s === "string" && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(s);

/** A list you added: its key is its record's id. */
export const isCustomStore = (key) => !STORE_KEYS.includes(key);

/** Every list, left to right: the built-in stores, then the ones you added, oldest first. */
export function stores(d) {
  const added = (d.stores || []).filter((s) => !s.deletedAt)
    .sort((a, b) => ms(a.createdAt) - ms(b.createdAt) || (a.id < b.id ? -1 : 1));
  return [...STORES, ...added.map((s) => ({ key: s.id, name: s.name, short: s.name, colorIndex: s.colorIndex }))];
}

/** Things still to get, over all lists. */
export function openCount(d) {
  return stores(d).reduce((n, s) => n + groceryList(d, s.key).length, 0);
}

/** The first color no list has yet. */
export function nextStoreColor(d) {
  const used = stores(d).map((s) => s.colorIndex);
  for (let k = 1; k < PROJECT_COLOR_COUNT; k++) if (!used.includes(k)) return k;
  return 1;
}

/** Returns the new list's key. */
export function addStore(d, name, colorIndex = null, now = new Date()) {
  const t = isoTime(now);
  const s = { id: newID(), name, colorIndex: colorIndex ?? nextStoreColor(d), createdAt: t, modifiedAt: t };
  d.stores = [...(d.stores || []), s];
  return s.id;
}

export function updateStore(d, key, name, colorIndex) {
  const s = (d.stores || []).find((x) => x.id === key);
  if (s) { s.name = name; s.colorIndex = colorIndex; }
  return "List edited";
}

/** Delete a list you added and everything on it, history included. */
export function deleteStore(d, key, now = new Date()) {
  const s = (d.stores || []).find((x) => x.id === key);
  if (!s) return "";
  s.deletedAt = isoTime(now);
  deleteGroceries(d, liveGroceries(d).filter((g) => g.store === key).map((g) => g.id), now);
  return "List deleted";
}

const liveGroceries = (d) => (d.groceries || []).filter((g) => !g.deletedAt);
const nameKey = (s) => s.trim().toLowerCase().replace(/\s+/g, " ");

/** To buy at a store, in the order added. */
export function groceryList(d, store) {
  return liveGroceries(d).filter((g) => g.store === store && !g.clearedAt && !g.checkedAt)
    .sort((a, b) => ms(a.addedAt) - ms(b.addedAt));
}

/** In the cart at a store, in the order ticked. */
export function groceryCart(d, store) {
  return liveGroceries(d).filter((g) => g.store === store && !g.clearedAt && g.checkedAt)
    .sort((a, b) => ms(a.checkedAt) - ms(b.checkedAt));
}

/** Bought before and not on the list now: most often bought first, then most recent. Filtered by typed text. */
export function buyAgain(d, store, query = "", limit = 12) {
  const q = nameKey(query);
  return liveGroceries(d).filter((g) => g.store === store && g.clearedAt && (!q || nameKey(g.name).includes(q)))
    .sort((a, b) => b.timesBought - a.timesBought || ms(b.clearedAt) - ms(a.clearedAt))
    .slice(0, limit);
}

/** "bok choy x2, the big bag" -> {name: "bok choy", qty: 2, note: "the big bag"}; qty and note null if not typed. */
export function parseGrocery(text) {
  const comma = text.indexOf(",");
  const head = (comma >= 0 ? text.slice(0, comma) : text).trim();
  const note = comma >= 0 ? text.slice(comma + 1).trim() : "";
  let qty = null;
  const words = head.split(/\s+/).filter(Boolean).filter((w) => {
    const m = /^(?:[x×](\d+)|(\d+)[x×])$/i.exec(w);
    if (m && qty === null && +(m[1] || m[2]) > 0) { qty = +(m[1] || m[2]); return false; }
    return true;
  });
  return { name: words.join(" "), qty, note: note || null };
}

/**
 * Add from the store's add field. A name already on this store's list (or in its cart) is put back
 * on the list; one from its history is revived; else a new record. Returns "" if there was no name.
 */
export function addGrocery(d, text, store, now = new Date()) {
  const q = parseGrocery(text);
  if (!q.name) return "";
  const t = isoTime(now);
  d.groceries = d.groceries || [];
  const g = d.groceries.find((x) => !x.deletedAt && x.store === store && nameKey(x.name) === nameKey(q.name));
  if (g) {
    const wasBought = Boolean(g.clearedAt);
    delete g.checkedAt;
    delete g.clearedAt; // the name keeps its first spelling: "eggs" doesn't rename "Eggs"
    g.qty = q.qty ?? (wasBought ? 1 : g.qty); // a quantity is per trip; a note ("pork and chive") is kept
    if (q.note) g.note = q.note;
    if (wasBought) g.addedAt = t;
    return wasBought ? "Added" : "Already on the list";
  }
  d.groceries.push({ id: newID(), name: q.name, store, qty: q.qty ?? 1, note: q.note ?? "", timesBought: 0,
    addedAt: t, createdAt: t, modifiedAt: t });
  return "Added";
}

const pickGroceries = (d, ids) => liveGroceries(d).filter((g) => ids.includes(g.id));

/** Into the cart, or back on the list if all are in the cart already. */
export function toggleGrocery(d, ids, now = new Date()) {
  const all = pickGroceries(d, ids).every((g) => g.checkedAt);
  for (const g of pickGroceries(d, ids)) {
    if (all) delete g.checkedAt; else g.checkedAt = isoTime(now);
  }
  const custom = pickGroceries(d, ids).every((g) => isCustomStore(g.store));
  return all ? "Back on the list" : custom ? "Done" : "In the cart";
}

/** Done shopping at a store: what's in the cart counts as bought and moves to "buy again". */
export function clearCart(d, store, now = new Date()) {
  const cart = groceryCart(d, store);
  for (const g of cart) {
    delete g.checkedAt;
    g.clearedAt = isoTime(now);
    g.timesBought += 1;
  }
  return !cart.length ? "" : isCustomStore(store) ? "Cleared" : "Cart cleared";
}

/** Put bought things back on the list (from "buy again"). */
export function rebuy(d, ids, now = new Date()) {
  for (const g of pickGroceries(d, ids)) {
    delete g.clearedAt;
    delete g.checkedAt;
    g.qty = 1;
    g.addedAt = isoTime(now);
  }
  return "Added";
}

/** Replace a grocery's editable fields (name, qty, note, store). */
export function updateGrocery(d, edited) {
  const g = (d.groceries || []).find((x) => x.id === edited.id);
  if (g) {
    g.name = edited.name;
    g.qty = Math.max(1, Math.round(+edited.qty) || 1);
    g.note = edited.note ?? "";
    g.store = stores(d).some((s) => s.key === edited.store) ? edited.store : g.store;
  }
  return "Edited";
}

/** Delete for good, history included (tombstones, so it syncs). */
export function deleteGroceries(d, ids, now = new Date()) {
  for (const g of pickGroceries(d, ids)) g.deletedAt = isoTime(now);
  return "Deleted";
}

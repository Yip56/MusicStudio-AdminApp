// Custom roles: a sysadmin names a role and picks, per page, none / view / manage.
// Built-in roles (teacher, admin, sysadmin) stay fixed. A custom role can only be given the pages below —
// each needs matching rules in firestore.rules / storage.rules before it can be listed here.
// `levels` = what a role may be given on that page ("manage" lets the account change data, so only pages
// whose writes are covered by firestore.rules offer it).
export const ASSIGNABLE_PAGES = [
  { id: "calendar", label: "Calendar",      hint: "The whole studio's timetable, read only (no attendance, booking or deferring)", levels: ["view"] },
  { id: "students", label: "Students",      hint: "Every student and class, read only. No phone, notes, fees or deposits", levels: ["view"] },
  { id: "products", label: "Products",      hint: "Items for sale on the website, photos and Excel import", levels: ["view", "manage"] },
  { id: "grades",   label: "Grades & Fees", hint: "The fee schedule and instrument list", levels: ["view", "manage"] },
];

export const LEVELS = ["none", "view", "manage"];

const PAGES = Object.fromEntries(ASSIGNABLE_PAGES.map(p => [p.id, p]));

/** Keep only known pages with a level that page allows ("none" is stored as absence). */
export function cleanPermissions(p = {}) {
  return Object.fromEntries(Object.entries(p).filter(([k, v]) => PAGES[k]?.levels.includes(v)));
}

/** Level a custom role grants on a page: "none" | "view" | "manage". */
export const levelOf = (role, page) => cleanPermissions(role?.permissions)[page] ?? "none";

/** Error messages for saving a role (empty = ok). `roles` = existing ones, `ignoreId` = the one being edited. */
export function validateRole({ name, permissions }, roles = [], ignoreId = null) {
  const errors = [];
  const n = (name ?? "").trim();
  if (!n) errors.push("Give the role a name.");
  else if (roles.some(r => r.id !== ignoreId && (r.name ?? "").trim().toLowerCase() === n.toLowerCase())) errors.push("A role with that name already exists.");
  if (Object.keys(cleanPermissions(permissions)).length === 0) errors.push("Give the role access to at least one page.");
  return errors;
}

/** Accounts and pending invites that use a role. */
export const roleUsage = (roleId, users = [], invites = []) =>
  [...users, ...invites].filter(u => u.role === "custom" && u.customRoleId === roleId);

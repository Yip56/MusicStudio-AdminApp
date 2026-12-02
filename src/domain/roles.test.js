import { describe, it, expect } from "vitest";
import { cleanPermissions, levelOf, validateRole, roleUsage } from "./roles.js";

describe("custom roles", () => {
  it("drops unknown pages and 'none' levels", () => {
    expect(cleanPermissions({ products: "manage", grades: "none", users: "manage", payroll: "view" })).toEqual({ products: "manage" });
  });
  it("calendar and students are read-only pages: manage is dropped", () => {
    expect(cleanPermissions({ calendar: "view", students: "manage" })).toEqual({ calendar: "view" });
  });
  it("reads a level, defaulting to none", () => {
    expect(levelOf({ permissions: { products: "view" } }, "products")).toBe("view");
    expect(levelOf({ permissions: { products: "view" } }, "grades")).toBe("none");
    expect(levelOf(undefined, "products")).toBe("none");
  });
  it("needs a unique name and at least one page", () => {
    const existing = [{ id: "a", name: "Marketing" }];
    expect(validateRole({ name: " ", permissions: { products: "view" } })).toHaveLength(1);
    expect(validateRole({ name: "marketing", permissions: { products: "view" } }, existing)).toHaveLength(1);
    expect(validateRole({ name: "Marketing", permissions: { products: "view" } }, existing, "a")).toEqual([]);
    expect(validateRole({ name: "Ops", permissions: { users: "manage" } })).toHaveLength(1);
  });
  it("counts accounts and invites on a role", () => {
    expect(roleUsage("r1", [{ role: "custom", customRoleId: "r1" }, { role: "admin" }], [{ role: "custom", customRoleId: "r1" }, { role: "custom", customRoleId: "r2" }])).toHaveLength(2);
  });
});

import { describe, it, expect } from "vitest";
import { validateProgram, programProgress, programPayroll, programFields } from "./programs.js";

describe("programs", () => {
  it("validates name, lessons and price", () => {
    expect(validateProgram({ name: "Starter", lessons: 6, price: 500 }, [])).toEqual([]);
    expect(validateProgram({ name: " ", lessons: 0, price: "" }, [])).toHaveLength(3);
    expect(validateProgram({ name: "starter", lessons: 6, price: 1 }, [{ id: "a", name: "Starter" }])).toHaveLength(1);
    expect(validateProgram({ name: "starter", lessons: 6, price: 1 }, [{ id: "a", name: "Starter" }], "a")).toEqual([]);
  });

  it("counts only Present lessons towards completion", () => {
    const e = { id: "e1", programLessons: 2 };
    const att = [
      { enrolmentId: "e1", status: "present", date: "2026-12-01" },
      { enrolmentId: "e1", status: "absent", date: "2026-12-08" },
      { enrolmentId: "e2", status: "present", date: "2026-12-08" },
    ];
    expect(programProgress(e, att)).toMatchObject({ attended: 1, total: 2, done: false });
    const done = programProgress(e, [...att, { enrolmentId: "e1", status: "present", date: "2026-12-15" }]);
    expect(done).toMatchObject({ attended: 2, done: true, lastDate: "2026-12-15" });
  });

  it("sums sign-ups per teacher in the sign-up month only", () => {
    const p = programFields({ id: "p1", name: "Starter", lessons: "6", price: "500" });
    const es = [
      { id: "a", teacherId: "t1", startDate: "2026-12-03", ...p },
      { id: "b", teacherId: "t1", startDate: "2026-12-20", ...p },
      { id: "c", teacherId: "t2", startDate: "2026-11-30", ...p },
      { id: "d", teacherId: "t1", startDate: "2026-12-05" },
    ];
    expect(programPayroll(es, "2026-12")).toEqual([{ teacherId: "t1", enrolments: [es[0], es[1]], total: 1000 }]);
  });
});

describe("programs with deferred classes", () => {
  it("counts a deferred class present on its new date, not the moved original", () => {
    const e = { id: "e1", programLessons: 3 };
    const att = [
      { enrolmentId: "e1", status: "present", date: "2026-12-01" },
      { enrolmentId: "e1", status: "absent", date: "2026-12-08" },
    ];
    const def = [{ enrolmentId: "e1", originalDate: "2026-12-08", makeupDate: "2026-12-10", makeupStatus: "present" }];
    expect(programProgress(e, att, def)).toMatchObject({ attended: 2, lastDate: "2026-12-10" });
    expect(programProgress(e, att, [{ ...def[0], makeupStatus: null }]).attended).toBe(1);
  });
});

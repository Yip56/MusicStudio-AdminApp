import { describe, it, expect } from "vitest";
import { summariseAttendance } from "./attendanceReport.js";

const enr = (id, teacherId) => ({
  id, teacherId, studentId: "s" + id, status: "active", startDate: "2026-01-01", endDate: null,
  schedule: { dayOfWeek: 6, startTime: "09:00", endTime: "10:00", duration: "60", roomId: "r" },
});
const att = (enrolmentId, date, status) => ({ enrolmentId, date, status });

describe("summariseAttendance", () => {
  // Saturdays in Aug 2026: 1, 8, 15, 22, 29
  const ctx = {
    enrolments: [enr("a", "t1"), enr("b", "t2")], teachers: [{ id: "t1", name: "Ann" }, { id: "t2", name: "Bo" }],
    attendance: [att("a", "2026-08-01", "present"), att("a", "2026-08-08", "absent"), att("b", "2026-08-01", "present"), att("b", "2026-08-08", "present")],
    calendar: undefined,
  };
  it("splits overall and per teacher for a past month", () => {
    const r = summariseAttendance(ctx, "2026-08-01", "2026-08-31", "2026-12-02");
    expect(r.overall).toMatchObject({ attended: 3, absent: 1 });
    expect(r.teachers[0]).toMatchObject({ name: "Ann", attended: 1, absent: 1 });
    expect(r.teachers[1]).toMatchObject({ name: "Bo", attended: 2, absent: 0 });
    expect(r.overall.rate).toBeCloseTo(r.overall.attended / r.overall.scheduled);
  });
  it("moves a deferred lesson from its month to the make-up month", () => {
    const d = [{ enrolmentId: "a", originalDate: "2026-08-08", makeupDate: "2026-09-05", makeupStatus: "present" }];
    const aug = summariseAttendance({ ...ctx, deferrals: d }, "2026-08-01", "2026-08-31", "2026-12-02");
    const sep = summariseAttendance({ ...ctx, deferrals: d }, "2026-09-01", "2026-09-30", "2026-12-02");
    const none = summariseAttendance(ctx, "2026-09-01", "2026-09-30", "2026-12-02");
    // 5th-week rule: August 2026 has 4 countable lessons
    expect(aug.teachers[0].scheduled).toBe(3);
    expect(sep.teachers[0].scheduled).toBe(none.teachers[0].scheduled + 1);
    expect(sep.teachers[0].attended).toBe(1);
  });
  it("leaves a same-month make-up net zero", () => {
    const d = [{ enrolmentId: "a", originalDate: "2026-08-08", makeupDate: "2026-08-12" }];
    const r = summariseAttendance({ ...ctx, deferrals: d }, "2026-08-01", "2026-08-31", "2026-12-02");
    expect(r.teachers[0].scheduled).toBe(4);
  });
  it("counts a same-day deferral as one lesson even if the original was marked absent", () => {
    const d = [{ enrolmentId: "a", originalDate: "2026-08-08", makeupDate: "2026-08-08", makeupStatus: "present" }];
    const r = summariseAttendance({ ...ctx, deferrals: d }, "2026-08-01", "2026-08-31", "2026-12-02");
    // Ann: lesson on 08-01 present, 08-08 deferred to later that day and attended -> 2 attended, 0 absent
    expect(r.teachers[0]).toMatchObject({ scheduled: 4, attended: 2, absent: 0 });
  });
  it("only counts lessons already due when the range is still running", () => {
    const r = summariseAttendance(ctx, "2026-08-01", "2026-08-31", "2026-08-09");
    expect(r.teachers[0].scheduled).toBe(2);
    expect(r.teachers[0].total).toBe(4); // the whole month, held or not
  });
});

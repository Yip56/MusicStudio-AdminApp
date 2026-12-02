import { describe, it, expect } from "vitest";
import {
  getSessionsForDate, getMergedSessionsForDate, findScheduleConflicts, validateEnrolment,
  newEnrolmentDoc, stopEnrolmentPatch, needsCollectedFeeWarning, getScheduledCountForMonth,
  defaultMakeupSlot, findMakeupConflicts, scheduleOn, buildSchedulePatch, getPeriodRange, getScheduledCountInRange, getAttendedCountInRange, isFinishedLearning, deleteBlocker, findDuplicateEnrolment,
} from "./enrolments.js";
import { buildCalendar } from "./calendar.js";

const sched = (dayOfWeek, startTime, endTime, roomId, duration = "60") => ({ dayOfWeek, startTime, endTime, roomId, duration });

// 2026-08-08 is a Saturday (dayOfWeek 6)
const SAT = "2026-08-08";

const piano = { id: "e1", studentId: "s1", instrument: "Piano", teacherId: "t1", status: "active", startDate: "2026-01-01", schedule: sched(6, "09:00", "10:00", "r1") };
const drum  = { id: "e2", studentId: "s1", instrument: "Drum",  teacherId: "t2", status: "active", startDate: "2026-01-01", schedule: sched(6, "11:00", "12:00", "r4") };

describe("multi-instrument schedule rendering", () => {
  it("renders one entry per enrolment, so a two-instrument student appears twice at each class's own time", () => {
    const sessions = getSessionsForDate(SAT, [piano, drum]);
    expect(sessions).toHaveLength(2);
    const mine = sessions.filter(s => s.studentId === "s1");
    expect(mine.map(s => s.startTime).sort()).toEqual(["09:00", "11:00"]);
    expect(mine.map(s => s.roomId).sort()).toEqual(["r1", "r4"]);
    expect(new Set(mine.map(s => s.id)).size).toBe(2);
  });

  it("groups by teacher, room and day from the same enrolments", () => {
    const sessions = getSessionsForDate(SAT, [piano, drum]);
    expect(sessions.filter(s => s.teacherId === "t1")).toHaveLength(1);
    expect(sessions.filter(s => s.roomId === "r4")).toHaveLength(1);
    expect(getSessionsForDate("2026-08-09", [piano, drum])).toHaveLength(0); // Sunday
  });

  it("attendance is tracked per enrolment, not per student", () => {
    const att = [{ enrolmentId: "e1", date: SAT, status: "present" }];
    const merged = getMergedSessionsForDate(SAT, [piano, drum], att);
    expect(merged.find(s => s.enrolmentId === "e1").status).toBe("present");
    expect(merged.find(s => s.enrolmentId === "e2").status).toBe("pending");
  });

  it("does not render before startDate or after endDate", () => {
    const e = { ...piano, startDate: "2026-08-15", endDate: "2026-08-31" };
    expect(getSessionsForDate(SAT, [e])).toHaveLength(0);
    expect(getSessionsForDate("2026-08-22", [e])).toHaveLength(1);
    expect(getSessionsForDate("2026-09-05", [e])).toHaveLength(0);
  });

  it("scheduled class count respects the enrolment's date range", () => {
    expect(getScheduledCountForMonth(piano, 2026, 7)).toBe(4); // 5 Saturdays in Aug 2026, the 5th is off
    expect(getScheduledCountForMonth({ ...piano, endDate: "2026-08-15" }, 2026, 7)).toBe(3); // Aug 1, 8, 15
  });

  it("no class on a Malaysian public holiday", () => {
    const fri = { ...piano, schedule: sched(5, "09:00", "10:00", "r1") };
    expect(getSessionsForDate("2026-05-01", [fri])).toHaveLength(0); // Labour Day (Friday)
    expect(getSessionsForDate("2026-05-08", [fri])).toHaveLength(1);
  });

  it("the 5th lesson of a month is off, counted per student from their own first lesson", () => {
    const AUG29 = "2026-08-29"; // 5th Saturday
    expect(getSessionsForDate(AUG29, [piano])).toHaveLength(0);
    expect(getSessionsForDate("2026-08-22", [piano])).toHaveLength(1);
    // Started Aug 8 → lessons Aug 8, 15, 22, 29 = only 4, so Aug 29 runs
    expect(getSessionsForDate(AUG29, [{ ...piano, startDate: "2026-08-08" }])).toHaveLength(1);
    // Started Aug 1 → 5 lessons, the 5th is off; same day, same slot, different outcome per student
    expect(getSessionsForDate(AUG29, [{ ...piano, startDate: "2026-08-01" }, { ...drum, startDate: "2026-08-08" }])).toHaveLength(1);
  });

  it("a holiday in a 5-week month leaves 4 lessons, so nothing else is cancelled", () => {
    const sun = { ...piano, schedule: sched(5, "09:00", "10:00", "r1") };
    // Fridays in May 2026: 1 (Labour Day), 8, 15, 22, 29 → 4 real lessons
    expect(getScheduledCountForMonth(sun, 2026, 4)).toBe(4);
    expect(getSessionsForDate("2026-05-29", [sun])).toHaveLength(1);
  });
});

describe("conflict detection", () => {
  const existing = [piano, drum];

  it("blocks the same student in two overlapping classes (even in different rooms/teachers)", () => {
    const c = { studentId: "s1", teacherId: "t9", schedule: sched(6, "09:30", "10:30", "r9") };
    const kinds = findScheduleConflicts(c, existing).map(x => x.kind);
    expect(kinds).toEqual(["student"]);
  });

  it("blocks a double-booked room", () => {
    const c = { studentId: "s2", teacherId: "t9", schedule: sched(6, "09:30", "10:30", "r1") };
    expect(findScheduleConflicts(c, existing).map(x => x.kind)).toEqual(["room"]);
  });

  it("blocks a double-booked teacher", () => {
    const c = { studentId: "s2", teacherId: "t1", schedule: sched(6, "09:00", "09:30", "r9", "30") };
    expect(findScheduleConflicts(c, existing).map(x => x.kind)).toEqual(["teacher"]);
  });

  it("reports every rule that is broken", () => {
    const c = { studentId: "s1", teacherId: "t1", schedule: sched(6, "09:00", "10:00", "r1") };
    expect(findScheduleConflicts(c, existing).map(x => x.kind).sort()).toEqual(["room", "student", "teacher"]);
  });

  it("allows back-to-back classes and other weekdays", () => {
    const back = { studentId: "s1", teacherId: "t1", schedule: sched(6, "10:00", "11:00", "r1") };
    expect(findScheduleConflicts(back, existing)).toEqual([]);
    const otherDay = { studentId: "s1", teacherId: "t1", schedule: sched(3, "09:00", "10:00", "r1") };
    expect(findScheduleConflicts(otherDay, existing)).toEqual([]);
  });

  it("ignores the enrolment being edited", () => {
    const c = { studentId: "s1", teacherId: "t1", schedule: sched(6, "09:00", "10:00", "r1") };
    expect(findScheduleConflicts(c, existing, { ignoreId: "e1" }).map(x => x.with.id)).toEqual([]);
  });

  it("ignores stopped enrolments whose last day has passed", () => {
    const stopped = { ...piano, status: "stopped", endDate: "2026-06-30" };
    const c = { studentId: "s2", teacherId: "t1", schedule: sched(6, "09:00", "10:00", "r1") };
    expect(findScheduleConflicts(c, [stopped], { asOf: "2026-08-01" })).toEqual([]);
    expect(findScheduleConflicts(c, [stopped], { asOf: "2026-06-15" })).not.toEqual([]);
  });
});

describe("validation", () => {
  const rooms = [{ id: "r1", name: "Piano Room", types: ["Piano"] }, { id: "r4", name: "Drum Room", types: ["Drum", "Guitar"] }];
  const teachers = [{ id: "t1", name: "Ms Lin", instruments: ["Piano"] }];
  const ctx = { rooms, teachers, instruments: ["Piano", "Drum", "Guitar"] };
  const good = { studentId: "s1", instrument: "Piano", syllabus: "classical", grade: "Grade 2", teacherId: "t1", schedule: sched(6, "09:00", "10:00", "r1") };

  it("accepts a valid enrolment", () => expect(validateEnrolment(good, ctx)).toEqual([]));

  it("a class can only use a room whose types include its instrument", () => {
    const errs = validateEnrolment({ ...good, schedule: sched(6, "09:00", "10:00", "r4") }, ctx);
    expect(errs.join(" ")).toMatch(/not set up for Piano/);
    expect(validateEnrolment({ ...good, instrument: "Guitar", teacherId: "", schedule: sched(6, "09:00", "10:00", "r4") }, ctx).join(" ")).not.toMatch(/not set up/);
  });

  it("rejects instruments that are not on the Grades & Fees page", () => {
    expect(validateEnrolment({ ...good, instrument: "Flute" }, ctx).join(" ")).toMatch(/not on the Grades & Fees page/);
  });

  it("checks the grade belongs to the syllabus", () => {
    expect(validateEnrolment({ ...good, syllabus: "contemporary", grade: "Grade 2" }, ctx).join(" ")).toMatch(/grade/i);
    expect(validateEnrolment({ ...good, syllabus: "contemporary", grade: "Advanced" }, ctx)).toEqual([]);
  });

  it("rejects a teacher who does not teach the instrument", () => {
    expect(validateEnrolment({ ...good, instrument: "Drum", schedule: sched(6, "09:00", "10:00", "r4") }, ctx).join(" ")).toMatch(/does not teach Drum/);
  });
});

describe("lifecycle", () => {
  it("creates an active enrolment with a monthly term from its start month", () => {
    const e = newEnrolmentDoc({ studentId: "s1", instrument: "Piano", grade: "Beginner", teacherId: "t1", schedule: sched(6, "09:00", "10:00", "r1") }, { today: "2026-08-08" });
    expect(e.status).toBe("active");
    expect(e.billingTerm).toBe("monthly");
    expect(e.termChanges).toEqual([{ from: "2026-08", term: "monthly" }]);
    expect(e.commissionPct).toBeNull();
    expect(e.feeOverride).toBeNull();
    expect(e.schedule.endTime).toBe("10:00");
  });

  it("stopping sets the last lesson day to the end of the chosen month", () => {
    expect(stopEnrolmentPatch(piano, "2026-09")).toEqual({ status: "stopped", endDate: "2026-09-30" });
    expect(() => stopEnrolmentPatch(piano, "2025-12")).toThrow();
  });

  it("warns only when grade/duration changes after the fee was collected", () => {
    const next = { ...piano, grade: "Grade 3" };
    expect(needsCollectedFeeWarning(piano, next, true)).toBe(true);
    expect(needsCollectedFeeWarning(piano, next, false)).toBe(false);
    expect(needsCollectedFeeWarning(piano, { ...piano, teacherId: "t2" }, true)).toBe(false);
    expect(needsCollectedFeeWarning(piano, { ...piano, schedule: { ...piano.schedule, duration: "45" } }, true)).toBe(true);
  });
});

describe("make-up slots", () => {
  it("defaults to the slot right after the original class, same length", () => {
    expect(defaultMakeupSlot("12:30", "13:00")).toEqual({ startTime: "13:00", endTime: "13:30" });
    expect(defaultMakeupSlot("09:00", "09:45")).toEqual({ startTime: "09:45", endTime: "10:30" });
    expect(defaultMakeupSlot("14:00", "15:00")).toEqual({ startTime: "15:00", endTime: "16:00" });
  });

  it("blocks student, teacher and room overlaps but allows back-to-back", () => {
    const on = [{ studentId: "s9", teacherId: "t9", roomId: "r1", startTime: "13:00", endTime: "13:30" }];
    const cand = { studentId: "s1", teacherId: "t1", roomId: "r1", startTime: "13:00", endTime: "13:30" };
    expect(findMakeupConflicts(cand, on).map(c => c.kind)).toEqual(["room"]);
    expect(findMakeupConflicts({ ...cand, startTime: "13:30", endTime: "14:00" }, on)).toEqual([]);
    expect(findMakeupConflicts({ ...cand, studentId: "s9", roomId: "r2" }, on).map(c => c.kind)).toEqual(["student"]);
  });
});

describe("attendance chart periods", () => {
  it("week is Mon–Sun, month and year are the calendar month and year", () => {
    expect(getPeriodRange("week", SAT)).toEqual({ from: "2026-08-03", to: "2026-08-09" });
    expect(getPeriodRange("week", "2026-08-09")).toEqual({ from: "2026-08-03", to: "2026-08-09" }); // Sunday stays in its week
    expect(getPeriodRange("month", SAT)).toEqual({ from: "2026-08-01", to: "2026-08-31" });
    expect(getPeriodRange("year", SAT)).toEqual({ from: "2026-01-01", to: "2026-12-31" });
  });

  it("counts lessons due and lessons attended inside the range only", () => {
    expect(getScheduledCountInRange(piano, "2026-08-03", SAT)).toBe(1);
    expect(getScheduledCountInRange(piano, "2026-08-01", SAT)).toBe(2);
    expect(getScheduledCountInRange(piano, "2026-12-28", "2027-01-10")).toBe(2); // spans a year boundary
    expect(getScheduledCountInRange(piano, SAT, "2026-08-01")).toBe(0);
    const att = [
      { enrolmentId: "e1", date: SAT, status: "present" },
      { enrolmentId: "e1", date: "2026-08-01", status: "absent" },
      { enrolmentId: "e2", date: SAT, status: "present" },
    ];
    expect(getAttendedCountInRange("e1", "2026-08-01", SAT, att)).toBe(1);
    expect(getAttendedCountInRange("e1", "2026-08-03", SAT, att)).toBe(1);
  });
});

describe("dated class time changes", () => {
  const e = { id: "e1", studentId: "s1", teacherId: "t1", status: "active", startDate: "2026-01-01", endDate: null,
    schedule: sched(6, "09:00", "10:00", "r1") }; // Saturdays 09:00
  const moved = { ...e, ...buildSchedulePatch(e, { dayOfWeek: 5, startTime: "15:00", roomId: "r2", duration: "60" }, "2026-08-14") };

  it("keeps the old slot before the effective date and uses the new one from it", () => {
    expect(scheduleOn(moved, "2026-08-08")).toMatchObject({ dayOfWeek: 6, startTime: "09:00", roomId: "r1" });
    expect(scheduleOn(moved, "2026-08-14")).toMatchObject({ dayOfWeek: 5, startTime: "15:00", endTime: "16:00", roomId: "r2" });
  });
  it("renders past Saturdays at the old time and later Fridays at the new one", () => {
    expect(getSessionsForDate("2026-08-08", [moved])[0]).toMatchObject({ startTime: "09:00", roomId: "r1" });
    expect(getSessionsForDate("2026-08-15", [moved])).toHaveLength(0);
    expect(getSessionsForDate("2026-08-21", [moved])[0]).toMatchObject({ startTime: "15:00", roomId: "r2" });
  });
  it("rejects a missing date, a finalized month and a start before the student start date", () => {
    const to = { dayOfWeek: 5, startTime: "15:00", roomId: "r1", duration: "60" };
    expect(() => buildSchedulePatch(e, to, "")).toThrow();
    expect(() => buildSchedulePatch(e, to, "2026-08-14", { finalizedMonths: ["2026-08"] })).toThrow(/finalized/);
    expect(() => buildSchedulePatch(e, to, "2025-12-01")).toThrow();
  });
  it("a length-only change needs no date", () => {
    expect(buildSchedulePatch(e, { ...e.schedule, duration: "45" }, "").schedule.endTime).toBe("09:45");
  });
});

describe("program enrolments", () => {
  const e = { id: "p1", programId: "p", programLessons: 6, startDate: "2026-09-01", endDate: null, status: "active",
    schedule: { dayOfWeek: 2, startTime: "10:00", endTime: "11:00", duration: "60", roomId: "r" } };
  const dates = (cal) => { const out = []; for (let d = new Date(2026, 7, 1); d < new Date(2027, 1, 1); d.setDate(d.getDate() + 1)) {
    const s = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    if (getSessionsForDate(s, [e], cal).length) out.push(s); } return out; };
  it("runs the 5th week and shows exactly its lessons", () => {
    const d = dates();
    expect(d).toHaveLength(6);
    expect(d).toContain("2026-09-29"); // 5th Tuesday of September would be off for a normal student
  });
  it("a holiday pushes the last lesson back instead of shortening the program", () => {
    expect(dates(buildCalendar([{ kind: "day", status: "closed", id: "2026-09-08" }]))).toHaveLength(6);
  });
});

describe("conflicts and continued programs", () => {
  const s = { dayOfWeek: 2, startTime: "10:00", endTime: "11:00", duration: "60", roomId: "r1" };
  const cand = { studentId: "s1", teacherId: "t1", schedule: s };
  const prog = { id: "p", studentId: "s1", teacherId: "t1", schedule: s, status: "stopped", endDate: "2099-01-01" };
  it("a continued program is only a record and never clashes with its successor", () => {
    expect(findScheduleConflicts(cand, [prog], { asOf: "2026-01-01" }).length).toBeGreaterThan(0);
    expect(findScheduleConflicts(cand, [{ ...prog, programContinued: true }], { asOf: "2026-01-01" })).toEqual([]);
  });
});

describe("isFinishedLearning", () => {
  const e = { id: "e", status: "stopped", startDate: "2026-09-01", endDate: "2026-09-30",
    schedule: { dayOfWeek: 2, startTime: "10:00", endTime: "11:00", duration: "60", roomId: "r" } };
  const today = "2026-09-17"; // Wed; last Tuesday lesson so far is 09-15
  it("waits for the last lesson to be marked Present", () => {
    expect(isFinishedLearning(e, [], [], undefined, today)).toBe(false);
    expect(isFinishedLearning(e, [{ enrolmentId: "e", date: "2026-09-22", status: "present" }], [], undefined, today)).toBe(true);
    expect(isFinishedLearning(e, [{ enrolmentId: "e", date: "2026-09-22", status: "absent" }], [], undefined, today)).toBe(false);
  });
  it("is finished once the end date has passed, and never while active", () => {
    expect(isFinishedLearning(e, [], [], undefined, "2026-10-01")).toBe(true);
    expect(isFinishedLearning({ ...e, status: "active" }, [], [], undefined, "2026-10-01")).toBe(false);
  });
});

describe("findDuplicateEnrolment", () => {
  const live = { id: "a", studentId: "s1", instrument: "Piano", status: "active" };
  it("blocks the same instrument or program while the first is live", () => {
    expect(findDuplicateEnrolment({ studentId: "s1", instrument: "Piano" }, [live])).toMatch(/already enrolled in Piano/);
    expect(findDuplicateEnrolment({ studentId: "s1", instrument: "Drum", programId: "p" }, [{ ...live, instrument: "Violin", programId: "p", programName: "Starter" }])).toMatch(/Starter program/);
  });
  it("allows it for another student, another instrument, after stopping, or when replacing it", () => {
    expect(findDuplicateEnrolment({ studentId: "s2", instrument: "Piano" }, [live])).toBeNull();
    expect(findDuplicateEnrolment({ studentId: "s1", instrument: "Drum" }, [live])).toBeNull();
    expect(findDuplicateEnrolment({ studentId: "s1", instrument: "Piano" }, [{ ...live, status: "stopped", endDate: "2026-01-31" }], { asOf: "2026-02-01" })).toBeNull();
    expect(findDuplicateEnrolment({ studentId: "s1", instrument: "Piano" }, [live], { ignoreId: "a" })).toBeNull();
  });
});

it("an ended program is finished at once, even with lessons left", () => {
  const p = { id: "p", status: "stopped", programEnded: true, startDate: "2026-09-01", endDate: "2026-09-17",
    schedule: { dayOfWeek: 2, startTime: "10:00", endTime: "11:00", duration: "60", roomId: "r" } };
  expect(isFinishedLearning(p, [], [], undefined, "2026-09-17")).toBe(true);
});

describe("ended programs", () => {
  const s = { dayOfWeek: 2, startTime: "10:00", endTime: "11:00", duration: "60", roomId: "r1" };
  const ended = { id: "p", studentId: "s1", teacherId: "t1", schedule: s, status: "stopped", programEnded: true, endDate: "2099-01-01" };
  it("an ended program neither clashes nor counts as a duplicate", () => {
    expect(findScheduleConflicts({ studentId: "s1", teacherId: "t1", schedule: s }, [ended], { asOf: "2026-01-01" })).toEqual([]);
    expect(findDuplicateEnrolment({ studentId: "s1", instrument: "Piano" }, [{ ...ended, instrument: "Piano" }], { asOf: "2026-01-01" })).toBeNull();
  });
});

describe("isFinishedLearning after an earlier program", () => {
  const sc = { dayOfWeek: 2, startTime: "10:00", endTime: "11:00", duration: "60", roomId: "r" };
  const ended = { id: "p", status: "stopped", programEnded: true, startDate: "2026-08-04", endDate: "2026-08-11", schedule: sc };
  const later = { id: "m", status: "stopped", startDate: "2026-09-16", endDate: "2026-09-30", schedule: sc };
  const all = (att, today) => [ended, later].every(x => isFinishedLearning(x, att, [], undefined, today));
  it("the newer enrolment decides: no delete until its last lesson is Present", () => {
    expect(all([], "2026-09-17")).toBe(false); // final lesson 09-22 not marked
    expect(all([{ enrolmentId: "m", date: "2026-09-29", status: "present" }], "2026-09-17")).toBe(true); // marked ahead of the date
  });
});

describe("deleteBlocker", () => {
  const sc = { dayOfWeek: 2, startTime: "10:00", endTime: "11:00", duration: "60", roomId: "r" };
  const stopped = { id: "m", status: "stopped", startDate: "2026-09-01", endDate: "2026-09-30", schedule: sc };
  it("says why a student can't be deleted yet", () => {
    expect(deleteBlocker({ ...stopped, status: "active" }, [], [], undefined, "2026-09-17")).toEqual({ kind: "active" });
    // stopped at the end of September: its final lesson is 09-22 (the 5th Tuesday is off), even though that is still ahead of "today"
    expect(deleteBlocker(stopped, [], [], undefined, "2026-09-17")).toEqual({ kind: "unmarked", date: "2026-09-22" });
    expect(deleteBlocker(stopped, [{ enrolmentId: "m", date: "2026-09-22", status: "present" }], [], undefined, "2026-09-17")).toBeNull();
    expect(deleteBlocker({ ...stopped, startDate: "2026-09-30", endDate: "2026-09-30" }, [], [], undefined, "2026-09-17")).toBeNull(); // no lesson in its window
  });
});

it("a program with every lesson attended can be deleted without ending it first", () => {
  const p = { id: "p", status: "active", programId: "x", programLessons: 2, startDate: "2026-09-01", endDate: null,
    schedule: { dayOfWeek: 2, startTime: "10:00", endTime: "11:00", duration: "60", roomId: "r" } };
  const att = [{ enrolmentId: "p", date: "2026-09-01", status: "present" }, { enrolmentId: "p", date: "2026-09-08", status: "present" }];
  expect(deleteBlocker(p, att.slice(0, 1), [], undefined, "2026-09-17")).toEqual({ kind: "active" });
  expect(deleteBlocker(p, att, [], undefined, "2026-09-17")).toBeNull();
});

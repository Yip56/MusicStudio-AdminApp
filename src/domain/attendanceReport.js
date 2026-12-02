import { getScheduledCountInRange } from "./enrolments.js";

/**
 * Attendance for any date range, overall and per teacher. Counts lessons already due (up to `today`),
 * per enrolment, so a two-instrument student counts once per class. rate = attended / scheduled.
 * `total` = every lesson in the range, held or not yet; `scheduled` (the rate's base) = only those already due.
 * A make-up (class_deferrals) moves a lesson: the original date's month loses one, the make-up date's month
 * gains one (same month = no change), and the make-up's own present/absent status (makeupStatus) is counted.
 */
export function summariseAttendance({ enrolments, teachers, attendance, calendar, deferrals = [] }, from, to, today) {
  const upTo = to < today ? to : today;
  const line = list => {
    const ids = new Set(list.map(e => e.id));
    const defs = deferrals.filter(d => ids.has(d.enrolmentId));
    // A deferred lesson is one lesson: its outcome is the make-up's, so a mark left on the original date is ignored
    const deferredOn = new Set(defs.map(d => `${d.enrolmentId}_${d.originalDate}`));
    const inRange = attendance.filter(a => ids.has(a.enrolmentId) && a.date >= from && a.date <= upTo && !deferredOn.has(`${a.enrolmentId}_${a.date}`));
    const makeups = defs.filter(d => d.makeupDate >= from && d.makeupDate <= upTo);
    // lessons in [from, limit], make-ups moved from their original date to the make-up date
    const lessonsUpTo = limit => list.reduce((n, e) => n + getScheduledCountInRange(e, from, limit, calendar), 0)
      - defs.filter(d => d.originalDate >= from && d.originalDate <= limit).length
      + defs.filter(d => d.makeupDate >= from && d.makeupDate <= limit).length;
    const scheduled = lessonsUpTo(upTo);
    const total = lessonsUpTo(to);
    const attended = inRange.filter(a => a.status === "present").length + makeups.filter(d => d.makeupStatus === "present").length;
    const absent = inRange.filter(a => a.status === "absent").length + makeups.filter(d => d.makeupStatus === "absent").length;
    return { attended, absent, scheduled, total, rate: scheduled > 0 ? attended / scheduled : 0 };
  };
  return {
    overall: line(enrolments),
    teachers: teachers.map(t => ({ id: t.id, name: t.name, ...line(enrolments.filter(e => e.teacherId === t.id)) })),
  };
}

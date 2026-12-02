// Programs: a fixed number of lessons for one lump-sum price (usually for new students).
// A program student has an ordinary enrolment carrying programId/programName/programLessons/programPrice
// (copied at sign-up so later edits to the program don't change what they bought). No grade, fee,
// billing term or deposit — those are chosen if they continue as a monthly student.
import { ymOfDate } from "./time.js";

export function validateProgram(p, programs = [], ignoreId = null) {
  const errors = [];
  const name = (p.name ?? "").trim();
  if (!name) errors.push("Program name is required.");
  else if (programs.some(x => x.id !== ignoreId && x.name.trim().toLowerCase() === name.toLowerCase())) errors.push("A program with this name already exists.");
  if (!Number.isInteger(Number(p.lessons)) || Number(p.lessons) < 1) errors.push("Number of lessons must be a whole number, at least 1.");
  if (p.price === "" || p.price == null || !(Number(p.price) >= 0)) errors.push("Enter a price (RM).");
  return errors;
}

/** The fields copied onto an enrolment at sign-up. */
export const programFields = p => ({ programId: p.id, programName: p.name, programLessons: Number(p.lessons), programPrice: Number(p.price) });

/**
 * Lessons attended so far (marked Present) against the program's lesson count. A deferred class is
 * attended on its new date: that status lives on the deferral (makeupStatus), and any mark on the
 * original date is ignored, as that lesson moved.
 */
export function programProgress(e, attendance, deferrals = []) {
  const mine = deferrals.filter(d => d.enrolmentId === e.id);
  const moved = new Set(mine.map(d => d.originalDate));
  const dates = [
    ...attendance.filter(a => a.enrolmentId === e.id && a.status === "present" && !moved.has(a.date)).map(a => a.date),
    ...mine.filter(d => d.makeupStatus === "present").map(d => d.makeupDate),
  ].sort();
  return { attended: dates.length, total: e.programLessons, done: dates.length >= e.programLessons, lastDate: dates.at(-1) ?? null };
}

/** Program sign-ups paid in `ym` (the lump sum counts in the sign-up month), grouped by teacher. */
export function programPayroll(enrolments, ym) {
  const by = new Map();
  for (const e of enrolments) {
    if (!e.programId || !e.startDate || ymOfDate(e.startDate) !== ym) continue;
    const g = by.get(e.teacherId) ?? { teacherId: e.teacherId, enrolments: [], total: 0 };
    g.enrolments.push(e);
    g.total += e.programPrice ?? 0;
    by.set(e.teacherId, g);
  }
  return [...by.values()];
}

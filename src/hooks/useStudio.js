import { useState, useEffect, useMemo } from "react";
import {
  collection, addDoc, getDocs, doc, setDoc, updateDoc, deleteDoc, deleteField, arrayUnion, arrayRemove, writeBatch, runTransaction, onSnapshot, serverTimestamp,
} from "firebase/firestore";
import { ref as storageRef, uploadBytes, getDownloadURL, deleteObject } from "firebase/storage";
import { db, storage } from "../firebase.js";
import { useCollection } from "./useCollection.js";
import { logActivity } from "../data/activity.js";
import { diffFields } from "../domain/audit.js";
import {
  validateEnrolment, findDuplicateEnrolment, findScheduleConflicts, describeConflict, newEnrolmentDoc, stopEnrolmentPatch,
} from "../domain/enrolments.js";
import { assertCommissionPct, getBillingPeriod, validateDiscount } from "../domain/billing.js";
import { newDeposit, collectDeposit, applyDeposit, forfeitDeposit, editDepositAmount, defaultDepositAmount } from "../domain/deposits.js";
import { buildEnrolmentRow, buildCollectionSnapshot } from "../domain/payroll.js";
import { validateProgram, programProgress } from "../domain/programs.js";
import { getInstruments, findUnavailableInstrumentRefs } from "../domain/instruments.js";
import { ymOfDate } from "../domain/time.js";
import { shrinkImage } from "../utils/image.js";
import { validateProduct, normalizeProduct, validateImageFile, safeFileName } from "../domain/products.js";
import { buildCalendar, fifthKey, validateDayOverride, dayStatus } from "../domain/calendar.js";
import { TODAY } from "../data/seed.js";

const strip = ({ id, ...rest }) => rest; // never write the doc id into the doc body

/**
 * The studio's data store. Everything that used to live in App state (students, teachers, rooms,
 * attendance, one-off sessions…) is a Firestore collection now; this hook subscribes to all of
 * them and exposes the write actions, each of which validates and writes an activity-log entry.
 *
 *   students/{id}            person: name, phone, notes
 *   enrolments/{id}          student + instrument: teacher, slot, grade, fee, term, commission (see domain/enrolments)
 *   deposits/{enrolmentId}   one registration deposit per enrolment (see domain/deposits)
 *   products/{id}            item for sale on the website (photos in Storage; see domain/products)
 *   teachers/{id}  rooms/{id}  attendance/{enrolmentId_date}  one_off_sessions/{id}  discounts/{id}
 *   settings/studio          { adminFlatFee }
 *   month_snapshots/{ym}     immutable finalized month     month_revisions/{id}  corrections to a finalized month
 */
export function useStudio({ enabled, actor, fees, contemporaryFees, perms = {}, deferrals = [] }) {
  // A custom role is not staff: it reads only the collections its pages need (see firestore.rules customCan)
  const custom = actor?.role === "custom";
  const studioView = custom && !!(perms.calendar || perms.students);   // read-only look at the whole studio
  const staff  = enabled && (!custom || studioView);
  const students   = useCollection("students",         staff);
  const enrolments = useCollection("enrolments",       staff);
  // Admin-only collections (see firestore.rules) — teachers never subscribe to them
  const isAdmin    = enabled && (actor?.role === "admin" || actor?.role === "sysadmin");
  const deposits   = useCollection("deposits",         isAdmin);
  const teachers   = useCollection("teachers",         staff);
  const rooms      = useCollection("rooms",            staff);
  const attendance = useCollection("attendance",       staff);
  const oneOffs    = useCollection("one_off_sessions", staff);
  const remarks    = useCollection("class_remarks",    enabled && !custom); // internal notes: staff only
  const overrides  = useCollection("calendar_overrides", staff);
  const discounts  = useCollection("discounts",        isAdmin);
  const programs   = useCollection("programs",         isAdmin);
  const products   = useCollection("products",         isAdmin || (custom && !!perms.products));
  const snapshots  = useCollection("month_snapshots",  isAdmin);
  const revisions  = useCollection("month_revisions",  isAdmin);

  const [settings, setSettings] = useState({ adminFlatFee: 5 });
  useEffect(() => {
    if (!staff) return;
    return onSnapshot(doc(db, "settings", "studio"), s => { if (s.exists()) setSettings(p => ({ ...p, ...s.data() })); }, () => {});
  }, [staff]);

  const calendar    = useMemo(() => buildCalendar(overrides.items), [overrides.items]);
  const tables      = useMemo(() => ({ fees, contemporaryFees }), [fees, contemporaryFees]);
  const instruments = useMemo(() => getInstruments(fees, contemporaryFees), [fees, contemporaryFees]);

  const log = (entry) => logActivity(entry, actor);
  const nameOf = id => students.items.find(s => s.id === id)?.name ?? "student";

  // ── validation shared by every enrolment write ──────────────────────────────
  function checkEnrolment(candidate, ignoreId = null, { conflicts: checkClashes = true, duplicates = true } = {}) {
    const errors = validateEnrolment(candidate, { rooms: rooms.items, teachers: teachers.items, instruments });
    if (errors.length) throw new Error(errors.join(" "));
    const dup = duplicates && findDuplicateEnrolment(candidate, enrolments.items, { ignoreId, asOf: TODAY });
    if (dup) throw new Error(dup);
    if (!checkClashes) return;
    const conflicts = findScheduleConflicts(candidate, enrolments.items, { ignoreId, asOf: TODAY });
    if (conflicts.length) {
      const ctx = { students: students.items, teachers: teachers.items, rooms: rooms.items, anonymous: actor?.role === "teacher" };
      // Teachers get one plain message per clashing class (room first), never who else is involved
      const shown = ctx.anonymous
        ? conflicts.filter(c => c.kind === "room" || !conflicts.some(o => o.kind === "room" && o.with === c.with))
        : conflicts;
      throw new Error(shown.map(c => describeConflict(c, ctx)).join(" "));
    }
  }

  // ── students & enrolments ───────────────────────────────────────────────────
  async function registerStudent({ student, enrolment: form, depositAmount, collectNow = false }) {
    if (!student.name?.trim()) throw new Error("Student name is required.");
    const studentRef = doc(collection(db, "students"));
    const enrolRef   = doc(collection(db, "enrolments"));
    const e = newEnrolmentDoc({ ...form, studentId: studentRef.id }, { today: TODAY });
    checkEnrolment(e);
    // Program students pay the program's lump sum instead: no deposit
    let dep = e.programId ? null : newDeposit({ enrolmentId: enrolRef.id, studentId: studentRef.id, amount: depositAmount });
    if (dep && collectNow) dep = collectDeposit(dep, { by: actor.uid, at: serverTimestamp() });

    const batch = writeBatch(db);
    batch.set(studentRef, { name: student.name.trim(), phone: student.phone ?? "", notes: student.notes ?? "", createdAt: serverTimestamp() });
    batch.set(enrolRef, { ...e, createdAt: serverTimestamp() });
    if (dep) batch.set(doc(db, "deposits", enrolRef.id), { ...dep, createdAt: serverTimestamp() });
    await batch.commit();
    await log({ type: "student", action: "register", summary: `Registered ${student.name.trim()} for ${e.programId ? `${e.programName} program (${e.instrument}, RM ${e.programPrice})` : e.instrument}`, entity: { kind: "student", id: studentRef.id } });
    if (dep) await log({ type: "deposit", action: collectNow ? "collect" : "create", summary: `Deposit RM ${dep.amount} for ${student.name.trim()} (${e.instrument}) — ${dep.status}`, entity: { kind: "enrolment", id: enrolRef.id } });
    return { studentId: studentRef.id, enrolmentId: enrolRef.id };
  }

  /** A second (third…) instrument for an existing student. */
  async function addEnrolment({ studentId, enrolment: form, depositAmount, collectNow = false, endsProgram = null }) {
    const enrolRef = doc(collection(db, "enrolments"));
    const e = newEnrolmentDoc({ ...form, studentId }, { today: TODAY });
    checkEnrolment(e, endsProgram?.id ?? null);   // the program class being replaced doesn't clash with its successor
    let dep = newDeposit({ enrolmentId: enrolRef.id, studentId, amount: depositAmount });
    if (collectNow) dep = collectDeposit(dep, { by: actor.uid, at: serverTimestamp() });
    const batch = writeBatch(db);
    if (endsProgram) batch.update(doc(db, "enrolments", endsProgram.id), { ...endProgramPatch(endsProgram), programContinued: true }); // kept only as a record (Payroll → Programs)
    batch.set(enrolRef, { ...e, createdAt: serverTimestamp() });
    batch.set(doc(db, "deposits", enrolRef.id), { ...dep, createdAt: serverTimestamp() });
    await batch.commit();
    await log({ type: "enrolment", action: "create", summary: `New enrolment: ${nameOf(studentId)} — ${e.instrument}`, entity: { kind: "enrolment", id: enrolRef.id } });
    await log({ type: "deposit", action: collectNow ? "collect" : "create", summary: `Deposit RM ${dep.amount} for ${nameOf(studentId)} (${e.instrument}) — ${dep.status}`, entity: { kind: "enrolment", id: enrolRef.id } });
    return enrolRef.id;
  }

  // A program ends on the day of its last attended lesson (today if none); its lessons stay on the calendar until then.
  const endProgramPatch = e => ({ status: "stopped", endDate: programProgress(e, attendance.items, deferrals).lastDate ?? TODAY, programEnded: true });

  /** Admin ends a program student's program without continuing. */
  async function endProgram(e) {
    await updateDoc(doc(db, "enrolments", e.id), endProgramPatch(e));
    await log({ type: "enrolment", action: "stop", summary: `Ended ${e.programName} program for ${nameOf(e.studentId)}`, entity: { kind: "enrolment", id: e.id } });
  }

  async function saveProgram(id, data) {
    const errors = validateProgram(data, programs.items, id);
    if (errors.length) throw new Error(errors.join(" "));
    const body = { name: data.name.trim(), description: (data.description ?? "").trim(), lessons: Number(data.lessons), price: Number(data.price) };
    if (id) await updateDoc(doc(db, "programs", id), body);
    else id = (await addDoc(collection(db, "programs"), { ...body, createdAt: serverTimestamp() })).id;
    await log({ type: "settings", action: "update", summary: `Saved program "${body.name}" (${body.lessons} lessons, RM ${body.price})`, entity: { kind: "program", id } });
  }

  async function removeProgram(p) {
    await deleteDoc(doc(db, "programs", p.id));
    await log({ type: "settings", action: "delete", summary: `Deleted program "${p.name}"`, entity: { kind: "program", id: p.id } });
  }

  async function saveStudent(id, data) {
    if (!data.name?.trim()) throw new Error("Student name is required.");
    const prev = students.items.find(s => s.id === id);
    await updateDoc(doc(db, "students", id), { name: data.name.trim(), phone: data.phone ?? "", notes: data.notes ?? "" });
    await log({ type: "student", action: "update", summary: `Edited student ${data.name.trim()}`, entity: { kind: "student", id }, changes: diffFields(prev, data, ["name", "phone", "notes"]) });
  }

  /**
   * Edit an enrolment. `patch` may contain schedule/teacher/grade/… and the billing fields
   * produced by buildBillingPatch (feeOverride, termChanges+billingTerm, commissionPct).
   * Fee, term and commission edits each get their own history entry.
   */
  async function updateEnrolment(prev, patch) {
    const next = { ...prev, ...patch };
    if (["schedule", "teacherId", "instrument", "grade", "syllabus"].some(k => k in patch)) {
      // Clashes only matter when the class itself moved: editing a fee or deposit must not re-check an unchanged slot
      const moved = ["dayOfWeek", "startTime", "endTime", "roomId"].some(k => next.schedule?.[k] !== prev.schedule?.[k])
        || next.teacherId !== prev.teacherId || next.instrument !== prev.instrument;
      checkEnrolment(next, prev.id, { conflicts: moved, duplicates: next.instrument !== prev.instrument });
    }
    if ("commissionPct" in patch && patch.commissionPct !== null) assertCommissionPct(patch.commissionPct);
    await updateDoc(doc(db, "enrolments", prev.id), patch);

    // The deposit defaults to the monthly fee: if it still equals the old fee, it follows the new one (a custom amount is left alone)
    const dep = deposits.items.find(d => d.id === prev.id);
    if (dep && ["pending", "held"].includes(dep.status)) {
      const oldFee = defaultDepositAmount(prev, "9999-99", fees, contemporaryFees);
      const newFee = defaultDepositAmount(next, "9999-99", fees, contemporaryFees);
      if (newFee > 0 && newFee !== oldFee && Number(dep.amount) === oldFee) await editDepositFor(prev.id, newFee);
    }

    const who = `${nameOf(prev.studentId)} (${prev.instrument ?? "no instrument"})`;
    const entity = { kind: "enrolment", id: prev.id };
    const groups = [
      ["fee", ["feeOverride", "rateHistory"], "Fee / grade history"],
      ["term", ["termChanges"], "Billing term"],
      ["commission", ["commissionPct"], "Commission rate"],
      ["enrolment", ["grade", "syllabus", "teacherId", "attendanceBased", "schedule", "instrument", "status", "startDate", "endDate"], "Enrolment"],
    ];
    for (const [type, keys, label] of groups) {
      const changes = diffFields(prev, next, keys.filter(k => k in patch));
      if (changes.length) await log({ type, action: "update", summary: `${label} changed for ${who}`, entity, changes });
    }
  }

  // Reads the deposit + the final fee's ledger entry, writes the deposit, the ledger and (optionally)
  // the enrolment — all in one transaction so a deposit can never be applied twice.
  async function applyDepositTx(enrolment, extraWrites) {
    const period = getBillingPeriod(enrolment, ymOfDate(enrolment.endDate));
    if (!period.active) throw new Error("This enrolment has no final billing period.");
    const depRef    = doc(db, "deposits", enrolment.id);
    const ledgerRef = doc(db, "payroll_months", period.startYM);
    return runTransaction(db, async tx => {
      const depSnap = await tx.get(depRef);
      const ledSnap = await tx.get(ledgerRef);
      let outcome = { applied: false, reason: "No held deposit." };

      if (depSnap.exists() && depSnap.data().status === "held") {
        const ledger = ledSnap.exists() ? ledSnap.data().feeStatus ?? {} : {};
        if (ledger[enrolment.id]?.collected) {
          outcome = { applied: false, reason: "The final month's fee is already marked collected. Un-collect it, then apply the deposit." };
        } else {
          const row = buildEnrolmentRow(
            { ym: period.startYM, ledger, teachers: teachers.items, tables, adminFlatFee: settings.adminFlatFee, attendance: attendance.items, calendar },
            enrolment,
          );
          const { deposit, plan } = applyDeposit(depSnap.data(), { finalFeeDue: row.net, yearMonth: period.startYM, by: actor.uid, at: serverTimestamp() });
          const entry = { depositApplied: { depositId: enrolment.id, amount: plan.applied } };
          if (plan.balanceDue === 0 && row.net > 0) {
            Object.assign(entry, { collected: true, collectedAt: serverTimestamp(), collectedBy: "deposit", snap: buildCollectionSnapshot(row) });
          }
          tx.update(depRef, deposit);
          tx.set(ledgerRef, { feeStatus: { [enrolment.id]: entry } }, { merge: true });
          outcome = { applied: true, plan, deposit, yearMonth: period.startYM, autoCollected: plan.balanceDue === 0 && row.net > 0 };
        }
      }
      extraWrites?.(tx);
      return outcome;
    });
  }

  /** Stop an enrolment after lesson month `lastYM`; a held deposit is applied to the final fee automatically. */
  async function stopEnrolment(enrolment, lastYM) {
    const patch   = stopEnrolmentPatch(enrolment, lastYM);
    const stopped = { ...enrolment, ...patch };
    const outcome = await applyDepositTx(stopped, tx => tx.update(doc(db, "enrolments", enrolment.id), patch));
    const who = `${nameOf(enrolment.studentId)} (${enrolment.instrument})`;
    await log({ type: "enrolment", action: "stop", summary: `Stopped ${who} after ${lastYM}`, entity: { kind: "enrolment", id: enrolment.id }, changes: diffFields(enrolment, stopped, ["status", "endDate"]) });
    if (outcome.applied) {
      await log({ type: "deposit", action: "apply", summary: `Deposit RM ${outcome.deposit.amount} applied to ${who}'s final fee (${outcome.yearMonth}): offset RM ${outcome.plan.applied}, student pays RM ${outcome.plan.balanceDue}`, entity: { kind: "enrolment", id: enrolment.id }, meta: outcome.plan });
    }
    return outcome;
  }

  /** Manual "Apply deposit" for an already-stopped enrolment (e.g. the fee was un-collected first). */
  async function applyDepositNow(enrolment) {
    if (enrolment.status !== "stopped") throw new Error("Stop the enrolment first.");
    const outcome = await applyDepositTx(enrolment);
    if (outcome.applied) {
      await log({ type: "deposit", action: "apply", summary: `Deposit applied to ${nameOf(enrolment.studentId)} (${enrolment.instrument}) final fee (${outcome.yearMonth}): offset RM ${outcome.plan.applied}, student pays RM ${outcome.plan.balanceDue}`, entity: { kind: "enrolment", id: enrolment.id }, meta: outcome.plan });
    }
    return outcome;
  }

  async function removeStudent(id) {
    // Deleting a student removes all of their data: enrolments, deposits (any status), attendance,
    // make-up deferrals and one-off bookings. Finalized month snapshots/revisions are immutable
    // records and are left as they are.
    const mine = enrolments.items.filter(e => e.studentId === id);
    const eids = new Set(mine.map(e => e.id));
    const name = nameOf(id);
    const deferralDocs = (await getDocs(collection(db, "class_deferrals"))).docs
      .filter(d => d.data().studentId === id || eids.has(d.data().enrolmentId));
    const refs = [
      ...mine.map(e => doc(db, "enrolments", e.id)),
      ...deposits.items.filter(d => eids.has(d.id) || d.studentId === id).map(d => doc(db, "deposits", d.id)),
      ...attendance.items.filter(a => eids.has(a.enrolmentId)).map(a => doc(db, "attendance", a.id)),
      ...oneOffs.items.filter(s => s.studentId === id || eids.has(s.enrolmentId)).map(s => doc(db, "one_off_sessions", s.id)),
      ...deferralDocs.map(d => d.ref),
      doc(db, "students", id),
    ];
    for (let i = 0; i < refs.length; i += 400) {            // batches are limited to 500 writes
      const batch = writeBatch(db);
      refs.slice(i, i + 400).forEach(r => batch.delete(r));
      await batch.commit();
    }
    await log({ type: "student", action: "delete", summary: `Deleted student ${name}, ${mine.length} enrolment(s) and ${refs.length - mine.length - 1} related record(s)`, entity: { kind: "student", id } });
  }

  // Deletes ONE instrument (enrolment) with its deposit, attendance, make-ups and one-off bookings.
  // The student and their other instruments are kept; if it was their only enrolment, the student goes too.
  async function removeEnrolment(id) {
    const e = enrolments.items.find(x => x.id === id);
    if (!e) return;
    if (!enrolments.items.some(x => x.studentId === e.studentId && x.id !== id)) return removeStudent(e.studentId);
    const deferralDocs = (await getDocs(collection(db, "class_deferrals"))).docs.filter(d => d.data().enrolmentId === id);
    const refs = [
      doc(db, "enrolments", id),
      ...deposits.items.filter(d => d.id === id).map(d => doc(db, "deposits", d.id)),
      ...attendance.items.filter(a => a.enrolmentId === id).map(a => doc(db, "attendance", a.id)),
      ...oneOffs.items.filter(s => s.enrolmentId === id).map(s => doc(db, "one_off_sessions", s.id)),
      ...deferralDocs.map(d => d.ref),
    ];
    for (let i = 0; i < refs.length; i += 400) {
      const batch = writeBatch(db);
      refs.slice(i, i + 400).forEach(r => batch.delete(r));
      await batch.commit();
    }
    await log({ type: "enrolment", action: "delete", summary: `Deleted ${e.instrument ?? "instrument"} enrolment of ${nameOf(e.studentId)} and ${refs.length - 1} related record(s)`, entity: { kind: "enrolment", id } });
  }

  // ── deposits ────────────────────────────────────────────────────────────────
  async function runDepositTx(enrolmentId, fn) {
    const ref = doc(db, "deposits", enrolmentId);
    return runTransaction(db, async tx => {
      const snap = await tx.get(ref);
      if (!snap.exists()) throw new Error("No deposit record for this enrolment.");
      const next = fn(snap.data());
      tx.update(ref, next);
      return next;
    });
  }
  const depLabel = enrolmentId => {
    const e = enrolments.items.find(x => x.id === enrolmentId);
    return e ? `${nameOf(e.studentId)} (${e.instrument})` : enrolmentId;
  };

  async function collectDepositFor(enrolmentId) {
    const d = await runDepositTx(enrolmentId, dep => collectDeposit(dep, { by: actor.uid, at: serverTimestamp() }));
    await log({ type: "deposit", action: "collect", summary: `Deposit RM ${d.amount} collected — ${depLabel(enrolmentId)}. Registration complete.`, entity: { kind: "enrolment", id: enrolmentId } });
  }

  async function editDepositFor(enrolmentId, amount) {
    const before = deposits.items.find(d => d.id === enrolmentId);
    const d = await runDepositTx(enrolmentId, dep => editDepositAmount(dep, amount));
    await log({ type: "deposit", action: "edit", summary: `Deposit amount changed — ${depLabel(enrolmentId)}`, entity: { kind: "enrolment", id: enrolmentId }, changes: [{ field: "amount", from: before?.amount ?? null, to: d.amount }] });
  }

  async function forfeitDepositFor(enrolmentId, reason) {
    await runDepositTx(enrolmentId, dep => forfeitDeposit(dep, { by: actor.uid, at: serverTimestamp(), reason }));
    await log({ type: "deposit", action: "forfeit", summary: `Deposit forfeited — ${depLabel(enrolmentId)}${reason ? `: ${reason}` : ""}`, entity: { kind: "enrolment", id: enrolmentId } });
  }

  /** Admin backfill for enrolments that pre-date deposits. */
  async function backfillDeposit(enrolment, amount, collected = true) {
    const ref = doc(db, "deposits", enrolment.id);
    await runTransaction(db, async tx => {
      if ((await tx.get(ref)).exists()) throw new Error("This enrolment already has a deposit record.");
      let dep = newDeposit({ enrolmentId: enrolment.id, studentId: enrolment.studentId, amount });
      if (collected) dep = collectDeposit(dep, { by: actor.uid, at: serverTimestamp() });
      tx.set(ref, { ...dep, backfilled: true, createdAt: serverTimestamp() });
    });
    await log({ type: "deposit", action: "backfill", summary: `Deposit RM ${amount} backfilled — ${depLabel(enrolment.id)}${collected ? " (collected)" : " (pending)"}`, entity: { kind: "enrolment", id: enrolment.id } });
  }

  // ── teachers & rooms ────────────────────────────────────────────────────────
  async function saveTeacher(id, data) {
    if (!data.name?.trim()) throw new Error("Teacher name is required.");
    const pct = assertCommissionPct(data.commissionPct);
    const picked = data.instruments ?? [];
    const bad = picked.filter(i => !instruments.includes(i));
    if (bad.length) throw new Error(`Not offered any more: ${bad.join(", ")}.`);
    const body = { name: data.name.trim(), instruments: picked, commissionPct: pct };
    const ref = id ? doc(db, "teachers", id) : doc(collection(db, "teachers"));
    const prev = teachers.items.find(t => t.id === id);
    await setDoc(ref, body, { merge: true });
    await log({
      type: id ? "commission" : "teacher", action: id ? "update" : "create",
      summary: id ? `Edited teacher ${body.name}` : `Added teacher ${body.name}`,
      entity: { kind: "teacher", id: ref.id }, changes: id ? diffFields(prev, body, ["name", "instruments", "commissionPct"]) : [],
    });
    return ref.id;
  }

  async function removeTeacher(id) {
    const t = teachers.items.find(x => x.id === id);
    const live = enrolments.items.filter(e => e.teacherId === id && (e.status !== "stopped" || e.endDate >= TODAY));
    if (live.length) throw new Error(`${t?.name ?? "This teacher"} still has ${live.length} active enrolment(s). Reassign them first.`);
    await deleteDoc(doc(db, "teachers", id));
    await log({ type: "teacher", action: "delete", summary: `Removed teacher ${t?.name ?? id}`, entity: { kind: "teacher", id } });
  }

  async function saveRoom(id, data) {
    if (!data.name?.trim()) throw new Error("Room name is required.");
    if (!data.types?.length) throw new Error("Pick at least one room type.");
    const body = { name: data.name.trim(), types: data.types, color: data.color };
    const ref = id ? doc(db, "rooms", id) : doc(collection(db, "rooms"));
    const prev = rooms.items.find(r => r.id === id);
    await setDoc(ref, body, { merge: true });
    await log({ type: "room", action: id ? "update" : "create", summary: `${id ? "Edited" : "Added"} room ${body.name}`, entity: { kind: "room", id: ref.id }, changes: id ? diffFields(prev, body, ["name", "types", "color"]) : [] });
  }

  async function removeRoom(id) {
    const r = rooms.items.find(x => x.id === id);
    const live = enrolments.items.filter(e => e.schedule?.roomId === id && (e.status !== "stopped" || e.endDate >= TODAY));
    if (live.length) throw new Error(`${r?.name ?? "This room"} is used by ${live.length} active enrolment(s). Move them first.`);
    await deleteDoc(doc(db, "rooms", id));
    await log({ type: "room", action: "delete", summary: `Removed room ${r?.name ?? id}`, entity: { kind: "room", id } });
  }

  // ── products (sold on the public website) ───────────────────────────────────
  /**
   * `images` is the final, ordered photo list (first = cover): saved photos as { url, path }, new
   * ones as { file }. New files are uploaded; saved photos dropped from the list are deleted.
   */
  async function saveProduct(id, data, images = [], onProgress = () => {}) {
    const errors = validateProduct(data, { imageCount: images.length });
    if (errors.length) throw new Error(errors.join(" "));
    images.filter(i => i.file).forEach(i => { const e = validateImageFile(i.file); if (e) throw new Error(e); });

    const body = normalizeProduct(data);
    const docRef = id ? doc(db, "products", id) : doc(collection(db, "products"));
    const prev = products.items.find(p => p.id === id);

    // Shrink and upload all new photos at once (not one after another), keeping the chosen order
    const total = images.filter(i => i.file).length;
    let done = 0;
    if (total) onProgress(`Uploading photos 0/${total}…`);
    const final = await Promise.all(images.map(async (img, i) => {
      if (!img.file) return { url: img.url, path: img.path };
      try {
        const blob = await shrinkImage(img.file);
        const safe = safeFileName(img.file.name);
        const ext  = blob.type === "image/jpeg" ? ".jpg" : (safe.match(/\.[a-z0-9]+$/)?.[0] ?? "");
        const path = `products/${docRef.id}/${Date.now()}-${i}-${safe.replace(/\.[a-z0-9]+$/, "")}${ext}`;
        const r = storageRef(storage, path);
        await uploadBytes(r, blob, { contentType: blob.type || img.file.type });
        const url = await getDownloadURL(r);
        onProgress(`Uploading photos ${++done}/${total}…`);
        return { url, path };
      } catch (e) {
        throw new Error(`Photo upload failed (${e.code ?? e.message}). Check that Firebase Storage is enabled and its rules are deployed.`);
      }
    }));
    onProgress("Saving…");

    await setDoc(docRef, { ...body, images: final, updatedAt: serverTimestamp(), ...(id ? {} : { createdAt: serverTimestamp() }) }, { merge: true });

    const kept = new Set(final.map(i => i.path));
    await Promise.all((prev?.images ?? []).filter(i => !kept.has(i.path)).map(i => deleteObject(storageRef(storage, i.path)).catch(() => {})));

    await log({
      type: "product", action: id ? "update" : "create",
      summary: `${id ? "Edited" : "Added"} product ${body.name}`, entity: { kind: "product", id: docRef.id },
      changes: id ? diffFields(prev, body, ["name", "description", "category", "price", "stock", "status", "published"]) : [],
    });
  }

  /**
   * Bulk create/update from an Excel plan (`planProductImport(...).items`, all error-free).
   * Photos of updated products are untouched. Written in batches of 400, logged as one entry.
   */
  async function importProducts(items) {
    const bad = items.find(i => i.errors?.length);
    if (bad) throw new Error(bad.errors[0]);
    if (!items.length) throw new Error("Nothing to import.");
    for (let i = 0; i < items.length; i += 400) {
      const batch = writeBatch(db);
      items.slice(i, i + 400).forEach(it => {
        const body = normalizeProduct(it.data);
        const ref = it.id ? doc(db, "products", it.id) : doc(collection(db, "products"));
        batch.set(ref, { ...body, ...(it.id ? {} : { images: [], createdAt: serverTimestamp() }), updatedAt: serverTimestamp() }, { merge: true });
      });
      await batch.commit();
    }
    const created = items.filter(i => !i.id).length;
    await log({
      type: "product", action: "import",
      summary: `Imported products from Excel: ${created} new, ${items.length - created} updated`,
      entity: { kind: "product", id: null },
    });
  }

  async function removeProduct(id) {
    const p = products.items.find(x => x.id === id);
    await deleteDoc(doc(db, "products", id));
    await Promise.all((p?.images ?? []).map(i => deleteObject(storageRef(storage, i.path)).catch(() => {})));
    await log({ type: "product", action: "delete", summary: `Removed product ${p?.name ?? id}`, entity: { kind: "product", id } });
  }

  // ── attendance & one-off bookings ───────────────────────────────────────────
  async function setAttendance(enrolmentId, date, status, notes = "") {
    const ref = doc(db, "attendance", `${enrolmentId}_${date}`);
    if (!status || status === "pending") await deleteDoc(ref).catch(() => {});
    else await setDoc(ref, { enrolmentId, date, status, notes });
  }
  // One remark per lesson on one date; doc id = the session id (recurring_<enrolment>_<date>, makeup_<id>, one-off id).
  // Blank text removes it. teacherId is stored so the rules can let a teacher edit only their own classes.
  async function setRemark(sess, text) {
    const ref = doc(db, "class_remarks", sess.id);
    const t = (text ?? "").trim();
    if (!t) await deleteDoc(ref).catch(() => {});
    else await setDoc(ref, { sessionId: sess.id, enrolmentId: sess.enrolmentId ?? null, teacherId: sess.teacherId ?? null, date: sess.date, text: t.slice(0, 500) });
  }
  async function addOneOff(session) {
    const ref = session.id ? doc(db, "one_off_sessions", session.id) : doc(collection(db, "one_off_sessions"));
    await setDoc(ref, strip(session));
    return ref.id;
  }
  const updateOneOff = (id, patch) => updateDoc(doc(db, "one_off_sessions", id), patch);
  const deleteOneOff = id => deleteDoc(doc(db, "one_off_sessions", id));

  // ── calendar overrides (public holidays, studio closures, 5th-week lessons) — admin only ──
  const actorRef = () => ({ uid: actor.uid, name: actor.displayName || actor.email });
  // Changing a day alters that month's scheduled-lesson counts, so a finalized month must be revised instead.
  function assertMonthOpen(date) {
    if (snapshots.items.some(s => s.yearMonth === date.slice(0, 7))) {
      throw new Error(`${date.slice(0, 7)} is already finalized. A sysadmin can revise it from Archive.`);
    }
  }

  /** status "open" = run classes on a public holiday; "closed" = add a studio closure (name required). */
  async function setDayOverride(date, status, name = "") {
    const errors = validateDayOverride({ date, status, name });
    if (errors.length) throw new Error(errors.join(" "));
    assertMonthOpen(date);
    const before = dayStatus(date, calendar);
    await setDoc(doc(db, "calendar_overrides", date), { kind: "day", date, status, name: name.trim(), by: actorRef(), at: serverTimestamp() });
    await log({
      type: "calendar", action: status === "open" ? "run" : "close", entity: { kind: "date", id: date },
      summary: status === "open" ? `Classes will run on ${date} (${before.builtin})` : `Closed the studio on ${date}: ${name.trim()}`,
    });
  }

  /** Remove an override: a public holiday closes again, a custom closure disappears. */
  async function clearDayOverride(date) {
    assertMonthOpen(date);
    const before = dayStatus(date, calendar);
    await deleteDoc(doc(db, "calendar_overrides", date));
    await log({ type: "calendar", action: "clear", entity: { kind: "date", id: date }, summary: `Removed the calendar override on ${date}${before.builtin ? ` (${before.builtin})` : ""}` });
  }

  /** Run the 5th-week lesson of each listed enrolment on `date`. */
  async function runFifthLessons(date, enrolmentIds) {
    if (!enrolmentIds.length) return;
    assertMonthOpen(date);
    const batch = writeBatch(db);
    enrolmentIds.forEach(id => batch.set(doc(db, "calendar_overrides", fifthKey(id, date)), { kind: "fifth", enrolmentId: id, date, by: actorRef(), at: serverTimestamp() }));
    await batch.commit();
    const names = enrolmentIds.map(id => nameOf(enrolments.items.find(e => e.id === id)?.studentId)).join(", ");
    await log({ type: "calendar", action: "run-fifth", entity: { kind: "date", id: date }, summary: `Running the 5th-week lesson on ${date}: ${names}` });
  }

  async function clearFifthLesson(date, enrolmentId) {
    assertMonthOpen(date);
    await deleteDoc(doc(db, "calendar_overrides", fifthKey(enrolmentId, date)));
    const e = enrolments.items.find(x => x.id === enrolmentId);
    await log({ type: "calendar", action: "clear-fifth", entity: { kind: "date", id: date }, summary: `No class on ${date} for ${nameOf(e?.studentId)} (5th-week lesson restored)` });
  }

  /**
   * Instruments that were removed from Grades & Fees may still be referenced by teachers, rooms or
   * enrolments. Replace those references with null / drop them (no fee, no duration) so nothing
   * keeps pointing at an instrument the studio no longer teaches.
   */
  async function cleanupInstruments() {
    const { teacherPatches, enrolmentPatches, roomPatches } = findUnavailableInstrumentRefs(
      instruments, { teachers: teachers.items, enrolments: enrolments.items, rooms: rooms.items },
    );
    const total = teacherPatches.length + enrolmentPatches.length + roomPatches.length;
    if (!total) return 0;
    const batch = writeBatch(db);
    teacherPatches.forEach(({ id, ...p }) => batch.update(doc(db, "teachers", id), p));
    enrolmentPatches.forEach(({ id, ...p }) => batch.update(doc(db, "enrolments", id), p));
    roomPatches.forEach(({ id, ...p }) => batch.update(doc(db, "rooms", id), p));
    await batch.commit();
    await log({ type: "instrument", action: "cleanup", summary: `Removed references to instruments no longer offered: ${teacherPatches.length} teacher(s), ${enrolmentPatches.length} enrolment(s), ${roomPatches.length} room(s)` });
    return total;
  }

  // ── discounts & settings ────────────────────────────────────────────────────
  async function saveDiscount(id, data) {
    const errors = validateDiscount(data);
    if (errors.length) throw new Error(errors.join(" "));
    const body = { name: data.name.trim(), type: data.type, value: Number(data.value), startMonth: data.startMonth, durationMonths: Number(data.durationMonths), note: data.note ?? "" };
    const ref = id ? doc(db, "discounts", id) : doc(collection(db, "discounts"));
    await setDoc(ref, body, { merge: true });
    await log({ type: "discount", action: id ? "update" : "create", summary: `${id ? "Edited" : "Created"} discount "${body.name}" (${body.type === "percent" ? body.value + "%" : "RM " + body.value})`, entity: { kind: "discount", id: ref.id } });
  }
  async function deleteDiscount(id) {
    const d = discounts.items.find(x => x.id === id);
    await deleteDoc(doc(db, "discounts", id));
    await log({ type: "discount", action: "delete", summary: `Deleted discount "${d?.name ?? id}"`, entity: { kind: "discount", id } });
  }

  /** Record (ym) or clear (null) the fee month a discount was first applied to an enrolment — its N months count from there. */
  async function setDiscountGrant(enrolmentId, discountId, ym) {
    await updateDoc(doc(db, "enrolments", enrolmentId), { [`discountGrants.${discountId}`]: ym ?? deleteField() });
  }

  async function saveAdminFlatFee(value) {
    const n = Number(value);
    if (!Number.isFinite(n) || n < 0) throw new Error("Admin fee must be zero or more.");
    await setDoc(doc(db, "settings", "studio"), { adminFlatFee: n }, { merge: true });
    await log({ type: "settings", action: "update", summary: `Admin flat fee set to RM ${n}`, changes: [{ field: "adminFlatFee", from: settings.adminFlatFee, to: n }] });
  }

  // ── finalized months ────────────────────────────────────────────────────────
  async function finalizeMonth(ym, { rows, totals, summary, payoutStatus }) {
    const ref = doc(db, "month_snapshots", ym);
    await runTransaction(db, async tx => {
      if ((await tx.get(ref)).exists()) throw new Error(`${ym} is already finalized.`);
      tx.set(ref, {
        yearMonth: ym, rows, totals, payoutStatus: payoutStatus ?? {},
        counts: { total: summary.total, collected: summary.collected, uncollected: summary.uncollected, deferredOut: summary.deferredOut },
        finalizedBy: { uid: actor.uid, name: actor.displayName || actor.email }, finalizedAt: serverTimestamp(),
      });
    });
    await log({ type: "month", action: "finalize", summary: `Finalized ${ym}: ${summary.collected}/${summary.total} collected, ${summary.uncollected} uncollected`, entity: { kind: "month", id: ym }, meta: { gross: totals.gross, teacher: totals.teacher, admin: totals.admin } });
  }

  /**
   * `deferrals` (from domain/months deferralChanges) are applied to the old/new target months'
   * ledgers. A finalized target is rule-locked, so it is left alone and returned in `skipped` —
   * it stays highlighted in the Archive and needs its own revision.
   */
  async function saveRevision(ym, { rows, totals, changes, affected, reason, deferrals = [] }) {
    if (!reason?.trim()) throw new Error("Give a reason for the revision.");
    if (!changes.length) throw new Error("Nothing was changed.");
    const revisionNo = revisions.items.filter(r => r.yearMonth === ym).length + 1;
    const ref = doc(collection(db, "month_revisions"));
    await setDoc(ref, { yearMonth: ym, revisionNo, reason: reason.trim(), rows, totals, changes, affectedMonths: affected, createdBy: { uid: actor.uid, name: actor.displayName || actor.email }, createdAt: serverTimestamp() });

    const finalized = new Set(snapshots.items.map(s => s.yearMonth));
    const batch = writeBatch(db), rewritten = [], skipped = [];
    const touch = (target, eid, fields) => {
      if (finalized.has(target)) { if (!skipped.includes(target)) skipped.push(target); return; }
      batch.set(doc(db, "payroll_months", target), { feeStatus: { [eid]: fields } }, { merge: true });
      if (!rewritten.includes(target)) rewritten.push(target);
    };
    for (const d of deferrals) {
      if (d.from) touch(d.from, d.eid, { deferredFromMonths: arrayRemove(ym), deferredFromAmounts: { [ym]: deleteField() } });
      if (d.to)   touch(d.to,   d.eid, { deferredFromMonths: arrayUnion(ym),  deferredFromAmounts: { [ym]: d.amount } });
    }
    if (rewritten.length) await batch.commit();

    await log({
      type: "month", action: "revise", summary: `Revision ${revisionNo} of ${ym}: ${changes.length} change(s). ${reason.trim()}`,
      entity: { kind: "month", id: ym },
      meta: { affected, deferrals: deferrals.map(d => ({ enrolmentId: d.eid, from: d.from, to: d.to, amount: d.amount })), rewritten, skipped },
    });
    return { revisionNo, rewritten, skipped };
  }

  return {
    students: students.items, enrolments: enrolments.items, deposits: deposits.items,
    teachers: teachers.items, rooms: rooms.items, attendance: attendance.items,
    oneOffSessions: oneOffs.items, remarks: remarks.items, discounts: discounts.items, programs: programs.items, products: products.items,
    monthSnapshots: snapshots.items, monthRevisions: revisions.items,
    adminFlatFee: settings.adminFlatFee, instruments, tables, calendar,
    loaded: (!staff || [students, enrolments, teachers, rooms].every(c => c.loaded)) && (!custom || !perms.products || products.loaded),
    log,
    actions: {
      registerStudent, addEnrolment, endProgram, saveProgram, removeProgram, saveStudent, updateEnrolment, stopEnrolment, applyDepositNow, removeStudent, removeEnrolment,
      collectDepositFor, editDepositFor, forfeitDepositFor, backfillDeposit,
      saveTeacher, removeTeacher, saveRoom, removeRoom, saveProduct, removeProduct, importProducts,
      setDayOverride, clearDayOverride, runFifthLessons, clearFifthLesson,
      setAttendance, setRemark, addOneOff, updateOneOff, deleteOneOff,
      saveDiscount, deleteDiscount, setDiscountGrant, saveAdminFlatFee, finalizeMonth, saveRevision, cleanupInstruments,
      checkEnrolment, defaultDepositAmount: (e, ym) => defaultDepositAmount(e, ym, fees, contemporaryFees),
    },
  };
}

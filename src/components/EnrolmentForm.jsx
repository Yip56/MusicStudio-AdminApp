import { useState, useMemo } from "react";
import TimeSelect from "./TimeSelect.jsx";
import { Inp, Sel, Btn, Checkbox, ShakeBox, Modal } from "./UI.jsx";
import { DAYS_OF_WEEK, SYLLABI, TODAY } from "../data/seed.js";
import {
  DURATIONS, gradesFor, roomSupportsInstrument, findScheduleConflicts, describeConflict,
  withEndTime, needsCollectedFeeWarning, buildSchedulePatch,
} from "../domain/enrolments.js";
import { BILLING_TERMS, TERM_LABEL, standardMonthlyFee, buildBillingPatch, buildRatePatch, ratesForMonth } from "../domain/billing.js";
import { programFields } from "../domain/programs.js";
import { addMonths, monthsBetween, ymOfDate, formatYMLong } from "../domain/time.js";

const warnBox = (T, color = "#FDB52A") => ({
  fontSize: 12, color, background: color + "14", border: `0.6px solid ${color}55`,
  borderRadius: 6, padding: "8px 11px", lineHeight: 1.6,
});

// Module-level: a component defined inside EnrolmentForm is a new type each render, remounting the inputs and dropping focus.
const Step = ({ T, n, title, children }) => (
  <div style={{ background: T.panel2, border: `0.6px solid ${T.border2}`, borderRadius: 10, padding: 14 }}>
    <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 12 }}>
      <span style={{ width: 20, height: 20, borderRadius: 10, background: T.accent + "22", color: T.accent, fontSize: 11, fontWeight: 700, display: "grid", placeItems: "center" }}>{n}</span>
      <span style={{ fontSize: 13, fontWeight: 700, color: T.text }}>{title}</span>
    </div>
    <div style={{ display: "flex", flexDirection: "column", gap: 11 }}>{children}</div>
  </div>
);

/**
 * One form for all three enrolment flows:
 *   mode "register" – new student + first enrolment + deposit
 *   mode "add"      – another instrument for an existing student (own teacher/room/time/deposit)
 *   mode "edit"     – change an existing enrolment (grade, slot, fee, term, commission…)
 *   `program` (with mode "register") signs a new student up to a program: lessons only, no grade/fee/deposit.
 *   `endsProgram` (with mode "add") continues a finished program student: the program enrolment is ended on save.
 *
 * Grade lock was replaced by Finalize Month: editing grade / duration after this period's fee was
 * collected is allowed, but needs an explicit acknowledgement here.
 */
export default function EnrolmentForm({
  T, mode, student, enrolment, enrolments, students, teachers, rooms, instruments, tables,
  deposit, feeCollectedThisPeriod = false, finalizedMonths = [], actions, onDone, onCancel, setDirty, program = null, endsProgram = null,
}) {
  const editing = mode === "edit";
  const isProgram = !!program || !!enrolment?.programId;
  const startYM = ymOfDate(enrolment?.startDate ?? TODAY);
  const curYM   = ymOfDate(TODAY);

  const [name,  setName]  = useState(student?.name ?? "");
  const [phone, setPhone] = useState(student?.phone ?? "");
  const [f, setF] = useState(() => editing ? {
    startDate: enrolment.startDate ?? TODAY,
    instrument: enrolment.instrument ?? "", syllabus: enrolment.syllabus, grade: enrolment.grade,
    teacherId: enrolment.teacherId, attendanceBased: !!enrolment.attendanceBased, schedule: { ...enrolment.schedule },
    billingTerm: enrolment.billingTerm ?? "monthly",
    ...(r => ({ syllabus: r.syllabus, grade: r.grade, feeAmount: r.fee ?? "", commissionPct: r.commissionPct ?? "" }))(ratesForMonth(enrolment, "9999-99")),
    effectiveFrom: curYM, onlyThisMonth: false, termEffectiveFrom: addMonths(curYM, 1), scheduleEffectiveFrom: TODAY,
  } : {
    startDate: TODAY,
    instrument: endsProgram?.instrument ?? instruments[0] ?? "", syllabus: "classical", grade: "Beginner", teacherId: endsProgram?.teacherId ?? "", attendanceBased: false,
    schedule: endsProgram ? { ...endsProgram.schedule } : { dayOfWeek: 6, startTime: "09:00", duration: "60", roomId: "" }, // continuing keeps their class slot
    billingTerm: "monthly", commissionPct: "", feeAmount: "", effectiveFrom: curYM, onlyThisMonth: false, termEffectiveFrom: curYM,
  });
  const [depositInput,  setDepositInput]  = useState(null);   // null = untouched: follows the monthly fee
  // Editing a registered student: the deposit amount can be changed while it is pending or held
  const depositEditable = editing && ["pending", "held"].includes(deposit?.status);
  const [depositAmountEdit, setDepositAmountEdit] = useState(deposit ? String(deposit.amount) : "");
  const [collectNow,    setCollectNow]    = useState(true);
  const [ack,           setAck]           = useState(false);
  const [error,         setError]         = useState(null);
  const [errShake,      setErrShake]      = useState(0);
  const fail = msg => { if (error) setErrShake(n => n + 1); setError(msg); };
  const [busy,          setBusy]          = useState(false);

  const [confirmDates, setConfirmDates] = useState(false); // "takes effect from" modal, shown after Save Changes

  const set = (k, v) => { setDirty?.(true); setF(p => ({ ...p, [k]: v })); };
  const setSched = (k, v) => { setDirty?.(true); setF(p => ({ ...p, schedule: { ...p.schedule, [k]: v } })); };

  const syllabusGrades = gradesFor(f.syllabus);
  const teacherOptions = teachers.filter(t => !f.instrument || (t.instruments ?? []).includes(f.instrument));
  const roomOptions    = rooms.filter(r => roomSupportsInstrument(r, f.instrument));
  const schedule       = withEndTime({ ...f.schedule, dayOfWeek: Number(f.schedule.dayOfWeek) });

  const candidate = {
    ...(enrolment ?? {}), studentId: student?.id ?? enrolment?.studentId ?? "__new__",
    instrument: f.instrument, syllabus: f.syllabus, grade: f.grade, teacherId: f.teacherId,
    attendanceBased: f.attendanceBased, schedule, startDate: f.startDate || TODAY,
  };

  // Editing something else (fee, deposit…) on an unchanged class can't create a clash
  const classMoved = !editing || f.teacherId !== enrolment.teacherId || f.instrument !== (enrolment.instrument ?? "")
    || ["dayOfWeek", "startTime", "endTime", "roomId"].some(k => schedule[k] !== enrolment.schedule?.[k]);
  const conflicts = useMemo(
    // not while saving: the new enrolment arrives from Firestore before the save finishes and would clash with itself
    () => classMoved && !busy ? findScheduleConflicts(candidate, enrolments, { ignoreId: enrolment?.id ?? null, asOf: TODAY }) : [],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [classMoved, busy, f.teacherId, f.instrument, JSON.stringify(schedule), enrolments],
  );

  // The deposit defaults to the monthly fee (the fee override if set, else the Grades & Fees price) and follows it until typed over
  const defaultDeposit = f.feeAmount !== "" ? Number(f.feeAmount) || 0 : standardMonthlyFee({ instrument: f.instrument, syllabus: f.syllabus, grade: f.grade, schedule }, tables?.fees, tables?.contemporaryFees);
  const depositValue = depositInput ?? String(defaultDeposit);

  const gradeWarn = editing && f.effectiveFrom <= curYM && needsCollectedFeeWarning(
    enrolment, { ...enrolment, grade: f.grade, syllabus: f.syllabus, schedule }, feeCollectedThisPeriod,
  );

  const monthOpts = Array.from({ length: 13 }, (_, i) => { const ym = addMonths(curYM, i); return { ym, label: formatYMLong(ym) }; });
  // Rate changes may start in any month from the enrolment's first (max 3 years back) to a year ahead
  const firstYM = startYM > addMonths(curYM, -36) ? startYM : addMonths(curYM, -36);
  const rateMonthOpts = Array.from({ length: monthsBetween(firstYM, curYM) + 13 }, (_, i) => addMonths(firstYM, i))
    .map(ym => ({ ym, label: formatYMLong(ym), locked: finalizedMonths.includes(ym) }));

  const rateChanged = editing && !isProgram && (() => {
    const l = ratesForMonth(enrolment, "9999-99");
    return f.syllabus !== l.syllabus || f.grade !== l.grade || (f.feeAmount === "" ? null : Number(f.feeAmount)) !== l.fee
      || (f.commissionPct === "" ? null : Number(f.commissionPct)) !== l.commissionPct;
  })();
  const slotChanged = editing && (Number(f.schedule.dayOfWeek) !== enrolment.schedule.dayOfWeek
    || f.schedule.startTime !== enrolment.schedule.startTime || f.schedule.roomId !== enrolment.schedule.roomId);
  const termChanged = editing && !isProgram && f.billingTerm !== (enrolment.billingTerm ?? "monthly");

  async function submit() {
    if (busy) return;
    setError(null);
    if (!editing && mode === "register" && !name.trim()) { fail("Student name is required."); return; }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(f.startDate)) { fail("Choose a start date."); return; }
    if (editing && enrolment.endDate && f.startDate > enrolment.endDate) { fail("The start date can't be after the last lesson date."); return; }
    if (gradeWarn && !ack) { fail("Tick the box to confirm you understand the fee was already collected."); return; }
    setBusy(true);
    try {
      if (editing) {
        const patch = {
          instrument: f.instrument || null, teacherId: f.teacherId,
          attendanceBased: f.attendanceBased,
          ...buildSchedulePatch(enrolment, schedule, f.scheduleEffectiveFrom, { finalizedMonths }),
          ...(isProgram ? {} : {
            ...buildBillingPatch(enrolment, { billingTerm: f.billingTerm, termEffectiveFrom: f.termEffectiveFrom }),
            ...buildRatePatch(enrolment, {
              syllabus: f.syllabus, grade: f.grade, feeAmount: f.feeAmount, commissionPct: f.commissionPct,
              effectiveFrom: f.effectiveFrom, onlyThisMonth: f.onlyThisMonth, finalizedMonths,
            }),
          }),
        };
        if (f.startDate !== enrolment.startDate) {
          patch.startDate = f.startDate;
          // the first billing-term entry starts with the enrolment, so it moves with the start date
          const oldYM = ymOfDate(enrolment.startDate);
          patch.termChanges = (patch.termChanges ?? enrolment.termChanges ?? []).map(t => t.from === oldYM ? { ...t, from: ymOfDate(f.startDate) } : t);
        }
        await actions.updateEnrolment(enrolment, patch);
        if (depositEditable && Number(depositAmountEdit) !== Number(deposit.amount)) {
          await actions.editDepositFor(enrolment.id, depositAmountEdit);
        }
      } else {
        const form = {
          instrument: f.instrument, syllabus: f.syllabus, grade: f.grade, teacherId: f.teacherId,
          attendanceBased: f.attendanceBased, schedule, billingTerm: f.billingTerm, startDate: f.startDate,
          feeAmount: f.feeAmount, commissionPct: f.commissionPct, ...(program ? programFields(program) : {}),
        };
        if (mode === "register") await actions.registerStudent({ student: { name, phone }, enrolment: form, depositAmount: depositValue, collectNow });
        else await actions.addEnrolment({ studentId: student.id, enrolment: form, depositAmount: depositValue, collectNow, endsProgram });
      }
      setDirty?.(false);
      onDone?.();
    } catch (e) {
      fail(e.message);
    }
    setBusy(false);
  }

  const noInstruments = instruments.length === 0;
  const row = { display: "flex", gap: 11, flexWrap: "wrap" };
  const col = { display: "flex", flexDirection: "column", gap: 11 };
  const hint = { fontSize: 11, color: T.muted, lineHeight: 1.6 };
  const studentName = student?.name ?? students.find(s => s.id === enrolment?.studentId)?.name;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      {noInstruments && <div style={warnBox(T, "#FF5A65")}>No instruments are set up yet. Add them on the Grades & Fees page first.</div>}

      <Step T={T} n={1} title={mode === "register" ? "Student" : `Student — ${studentName ?? ""}`}>
        {mode === "register" ? (
          <div style={row}>
            <Inp T={T} label="Full Name" value={name} onChange={e => { setDirty?.(true); setName(e.target.value); }} />
            <Inp T={T} label="Phone (optional)" value={phone} onChange={e => { setDirty?.(true); setPhone(e.target.value); }} />
          </div>
        ) : <div style={hint}>{editing ? "Editing this instrument's enrolment." : endsProgram ? `Continuing after the ${endsProgram.programName} program, with the same teacher and class time (change them if needed). Choose the grade, fee and deposit below. The program is kept only as a record.` : "Adding another instrument for this student."}</div>}
        {program && <div style={hint}>Program: <span style={{ color: T.text }}>{program.name}</span> · {program.lessons} lessons · RM {program.price} paid once. No deposit.</div>}
        <Inp T={T} label="Start date (no lessons before this day)" type="date" value={f.startDate} onChange={e => set("startDate", e.target.value)} />
      </Step>

      <Step T={T} n={2} title="Lessons">
        <div style={row}>
          <Sel T={T} label="Instrument" value={f.instrument} onChange={e => { set("instrument", e.target.value); set("teacherId", ""); setSched("roomId", ""); }}>
            {editing && !f.instrument && <option value="">— none —</option>}
            {instruments.map(i => <option key={i}>{i}</option>)}
          </Sel>
          <Sel T={T} label="Teacher" value={f.teacherId} onChange={e => set("teacherId", e.target.value)}>
            <option value="">— Select teacher —</option>
            {teacherOptions.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
          </Sel>
        </div>
        {f.instrument && teacherOptions.length === 0 && <div style={warnBox(T)}>No teacher is set up to teach {f.instrument}.</div>}
        <div style={row}>
          <Sel T={T} label="Day" value={f.schedule.dayOfWeek} onChange={e => setSched("dayOfWeek", Number(e.target.value))}>
            {DAYS_OF_WEEK.map((d, i) => <option key={d} value={i}>{d}</option>)}
          </Sel>
          <label style={{ display: "flex", flexDirection: "column", gap: 5, flex: 1 }}>
            <span style={{ fontSize: 11, color: T.muted, textTransform: "uppercase", letterSpacing: "0.06em" }}>Start</span>
            <TimeSelect value={f.schedule.startTime} onChange={v => setSched("startTime", v)}
              style={{ background: T.input, border: `0.6px solid ${T.border2}`, borderRadius: 4, color: T.text, fontSize: 12, padding: "9px 10px", fontFamily: "inherit", outline: "none" }} />
          </label>
          <Sel T={T} label="Length" value={f.schedule.duration} onChange={e => setSched("duration", e.target.value)}>
            {DURATIONS.map(d => <option key={d} value={d}>{d} min</option>)}
          </Sel>
        </div>
        <div style={hint}>Ends at <span style={{ color: T.text }}>{schedule.endTime}</span></div>
        <Sel T={T} label={`Room${f.instrument ? ` (${f.instrument} rooms)` : ""}`} value={f.schedule.roomId} onChange={e => setSched("roomId", e.target.value)}>
          <option value="">— Select room —</option>
          {roomOptions.map(r => <option key={r.id} value={r.id}>{r.name} — {(r.types ?? []).join(", ")}</option>)}
        </Sel>
        {f.instrument && roomOptions.length === 0 && <div style={warnBox(T)}>No room is set up for {f.instrument}. Add the type to a room on the Rooms page.</div>}
        {conflicts.length > 0 && (
          <div style={warnBox(T, "#FF5A65")}>
            <strong>Clash — this slot can't be saved:</strong>
            {conflicts.map((c, i) => <div key={i}>• {describeConflict(c, { students, teachers, rooms })}</div>)}
          </div>
        )}
      </Step>

      {!isProgram && <Step T={T} n={3} title="Grade, fee & commission">
        <div style={row}>
          <Sel T={T} label="Syllabus" value={f.syllabus} onChange={e => { set("syllabus", e.target.value); set("grade", gradesFor(e.target.value)[0]); }}>
            {SYLLABI.map(s => <option key={s.value} value={s.value}>{s.label}</option>)}
          </Sel>
          <Sel T={T} label="Grade / Level" value={f.grade} onChange={e => set("grade", e.target.value)}>
            {syllabusGrades.map(g => <option key={g}>{g}</option>)}
          </Sel>
        </div>
        <div style={row}>
          <Inp T={T} label="Monthly fee (RM)" type="number" min={0} placeholder="Blank = Grades & Fees price"
            value={f.feeAmount} onChange={e => set("feeAmount", e.target.value)} />
          <Inp T={T} label="Commission % (blank = teacher's)" type="number" min={0} max={100} placeholder={teachers.find(t => t.id === f.teacherId)?.commissionPct ?? "default"}
            value={f.commissionPct} onChange={e => set("commissionPct", e.target.value)} />
        </div>
        {gradeWarn && (
          <div style={warnBox(T)}>
            This enrolment's fee for the current period has already been collected. The collected amount will
            <strong> not</strong> change — the new lesson length only affects future fees.
            <div style={{ marginTop: 6 }}><Checkbox T={T} label="I understand" checked={ack} onChange={() => setAck(a => !a)} /></div>
          </div>
        )}
        <div style={row}>
          <Sel T={T} label="Billing term" value={f.billingTerm} onChange={e => set("billingTerm", e.target.value)}>
            {BILLING_TERMS.map(t => <option key={t} value={t}>{TERM_LABEL[t]}</option>)}
          </Sel>
        </div>
        <div>
          <Checkbox T={T} label="Attendance-based fee (prorated by classes attended)" checked={f.attendanceBased} onChange={() => set("attendanceBased", !f.attendanceBased)} />
        </div>
        <div style={hint}>Collected fees keep the amount and rate they were collected at.</div>
      </Step>}

      {!editing && !isProgram && (
        <Step T={T} n={4} title="Registration deposit">
          <Inp T={T} label="Deposit (RM)" type="number" min={0}
            value={depositValue} onChange={e => { setDirty?.(true); setDepositInput(e.target.value); }} />
          <Checkbox T={T} label="Deposit received now (registration is complete once collected)" checked={collectNow} onChange={() => setCollectNow(c => !c)} />
          <div style={hint}>Starts as the monthly fee (RM {defaultDeposit}) and follows it until you type a different amount. Not refundable. Kept as a liability and used for the final month's fee when this enrolment stops.</div>
        </Step>
      )}

      {editing && !isProgram && deposit && (
        <Step T={T} n={4} title="Deposit">
          {depositEditable ? (
            <>
              <Inp T={T} label={`Deposit (RM) — ${deposit.status}`} type="number" min={0} value={depositAmountEdit}
                onChange={e => { setDirty?.(true); setDepositAmountEdit(e.target.value); }} />
              <div style={hint}>A held deposit is a liability, not income, so changing it doesn't affect fees or payroll. Locked once applied or forfeited.</div>
            </>
          ) : <div style={{ fontSize: 12, color: T.muted }}>RM {deposit.amount} — {deposit.status} (locked)</div>}
        </Step>
      )}

      {confirmDates && (
        <Modal T={T} title="Takes effect from" width={420} onClose={() => setConfirmDates(false)}>
          <div style={col}>
            {rateChanged && <>
              <div style={hint}>Grade, fee or commission changed. Earlier months keep what they had.</div>
              <Sel T={T} label="Takes effect from" value={f.effectiveFrom} onChange={e => set("effectiveFrom", e.target.value)}>
                {rateMonthOpts.map(o => <option key={o.ym} value={o.ym} disabled={o.locked}>{o.label}{o.locked ? " (finalized)" : ""}</option>)}</Sel>
              <Checkbox T={T} label="Only for that month (revert from the month after)" checked={f.onlyThisMonth} onChange={() => set("onlyThisMonth", !f.onlyThisMonth)} />
            </>}
            {slotChanged && <>
              <div style={hint}>Day, time or room changed. Lessons before this date stay at the old time.</div>
              <Inp T={T} label="Class time changes from (date)" type="date" value={f.scheduleEffectiveFrom} onChange={e => set("scheduleEffectiveFrom", e.target.value)} />
            </>}
            {termChanged && (
              <Sel T={T} label="Billing term changes from" value={f.termEffectiveFrom} onChange={e => set("termEffectiveFrom", e.target.value)}>
                {monthOpts.map(o => <option key={o.ym} value={o.ym}>{o.label}</option>)}</Sel>
            )}
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 9 }}>
              <Btn T={T} variant="ghost" onClick={() => setConfirmDates(false)}>Cancel</Btn>
              <Btn T={T} onClick={() => { setConfirmDates(false); submit(); }}>Confirm & Save</Btn>
            </div>
          </div>
        </Modal>
      )}
      {error && <ShakeBox shake={errShake} style={warnBox(T, "#FF5A65")}>{error}</ShakeBox>}

      <div style={{ display: "flex", justifyContent: "flex-end", gap: 9 }}>
        <Btn T={T} variant="ghost" onClick={onCancel}>Cancel</Btn>
        <Btn T={T} disabled={busy || noInstruments || conflicts.length > 0} onClick={rateChanged || termChanged || slotChanged ? () => setConfirmDates(true) : submit}>
          {busy ? "Saving…" : program ? "Sign Up" : endsProgram ? "Continue as Monthly" : mode === "register" ? "Register Student" : mode === "add" ? "Add Enrolment" : "Save Changes"}
        </Btn>
      </div>
    </div>
  );
}

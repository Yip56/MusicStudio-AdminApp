import { useSearchIntent } from "../hooks/useSearchIntent.js";
import { useState, useMemo, useEffect } from "react";
import { Avatar, Badge, Card, Inp, Sel, Btn, Modal, THead, ShakeBox } from "../components/UI.jsx";
import EnrolmentForm from "../components/EnrolmentForm.jsx";
import TimeSelect from "../components/TimeSelect.jsx";
import { DAYS_OF_WEEK, TODAY } from "../data/seed.js";
import { gradesFor, buildSchedulePatch, deleteBlocker } from "../domain/enrolments.js";
import { TERM_LABEL, getBillingPeriod, resolveMonthlyFee } from "../domain/billing.js";
import { isRegistrationComplete } from "../domain/deposits.js";
import { programProgress } from "../domain/programs.js";
import { addMonths, ymOfDate, formatYMLong, toMinutes, addMinutes } from "../domain/time.js";
import { usePayrollMonth } from "../hooks/usePayrollMonth.js";

const DEP_META = {
  pending:   { label: "Deposit pending",  color: "#FDB52A" },
  held:      { label: "Deposit held",     color: "#14CA74" },
  applied:   { label: "Deposit applied",  color: "#9A91FB" },
  forfeited: { label: "Deposit forfeited", color: "#FF5A65" },
};

const errBox = { fontSize: 12, color: "#FF5A65", background: "rgba(255,90,101,0.08)", border: "0.6px solid rgba(255,90,101,0.35)", borderRadius: 6, padding: "8px 11px", lineHeight: 1.6 };

// Wrapper so the edit form knows whether this period's fee has been collected
function EditModal({ enrolment, ...props }) {
  const curYM = ymOfDate(TODAY);
  const period = getBillingPeriod(enrolment, curYM);
  const { feeStatus } = usePayrollMonth(period.active ? period.startYM : curYM);
  const collected = period.active && !!feeStatus[enrolment.id]?.collected;
  return <EnrolmentForm {...props} mode="edit" enrolment={enrolment} feeCollectedThisPeriod={collected} />;
}

export default function Students({
  students, enrolments, deposits, teachers, rooms, instruments, tables, actions, programs = [], attendance = [], deferrals = [], calendar, goToDate,
  T, currentUser, sendGradeRequest, isMobile, monthSnapshots = [], setDirty, focusStudentId, onFocusHandled, intent,
}) {
  const [search,      setSearch]      = useState("");
  const [open,        setOpen]        = useState(false);  // filter suggestions dropdown
  const [modal,       setModal]       = useState(null);   // {kind:"register"} | {kind:"add"|"edit"|"stop"|"deposit"|"delete"|"grade", ...}
  const [selectedId,  setSelectedId]  = useState(null);   // enrolment shown in the detail panel / sheet
  const [filters,     setFilters]     = useState([]);     // "inst:<Instrument>" | "teacher:<id>" | "pending" | "stopped" | "mine"
  const [error,       setError]       = useState(null);
  const [errShake,    setErrShake]    = useState(0);
  const [busy,        setBusy]        = useState(false);
  const [stopYM,      setStopYM]      = useState(ymOfDate(TODAY));
  const [depInput,    setDepInput]    = useState("");
  const [forfeitWhy,  setForfeitWhy]  = useState("");
  const [gradeForm,   setGradeForm]   = useState({ requestedGrade: "", reason: "" });
  const [gradeOk,     setGradeOk]     = useState(null);
  const [timeForm,    setTimeForm]    = useState({ dayOfWeek: 0, startTime: "09:00", effectiveFrom: TODAY });
  const [notice,      setNotice]      = useState(null);
  const [progId,      setProgId]      = useState("");     // program chosen in the Program Sign-up modal

  const isTeacher  = currentUser?.role === "teacher";
  const isViewer   = currentUser?.role === "custom";   // custom role: read-only look at the whole studio
  const isElevated = !isTeacher && !isViewer;
  // An admin who also has a teacher profile can narrow the list to their own students (still an admin otherwise)
  const canMyOnly = isElevated && !!currentUser?.teacherId;
  const mineOnly  = isTeacher || filters.includes("mine");
  const studentOf  = id => students.find(s => s.id === id);
  const depositOf  = id => deposits.find(d => d.id === id);

  const live = e => e.status !== "stopped" || (e.endDate && e.endDate >= TODAY);
  const count = useMemo(() => {
    const c = {};
    enrolments.filter(live).forEach(e => { c[e.studentId] = (c[e.studentId] ?? 0) + 1; });
    return c;
  }, [enrolments]);

  const rows = enrolments
    .filter(e => mineOnly ? e.teacherId === currentUser.teacherId : true)
    .filter(e => !e.programContinued)   // a continued program is just a record (Payroll → Programs), not a second instrument
    .filter(e => filters.includes("stopped") ? e.status === "stopped" : live(e))
    .filter(e => !filters.includes("pending") || depositOf(e.id)?.status === "pending")
    // several instruments (or teachers) widen the list; different categories narrow it
    .filter(e => { const k = filters.filter(f => f.startsWith("inst:")); return !k.length || k.includes("inst:" + e.instrument); })
    .filter(e => { const k = filters.filter(f => f.startsWith("teacher:")); return !k.length || k.includes("teacher:" + e.teacherId); })
    .filter(e => {
      const q = search.toLowerCase();
      return (studentOf(e.studentId)?.name ?? "").toLowerCase().includes(q) || (e.instrument ?? "").toLowerCase().includes(q);
    })
    .sort((a, b) => (studentOf(a.studentId)?.name ?? "").localeCompare(studentOf(b.studentId)?.name ?? "") || (a.instrument ?? "").localeCompare(b.instrument ?? ""));

  // Quick search (Ctrl+K) asked us to show a particular student
  useEffect(() => {
    if (!focusStudentId) return;
    const e = enrolments.find(x => x.studentId === focusStudentId && live(x)) ?? enrolments.find(x => x.studentId === focusStudentId);
    if (e) { setSelectedId(e.id); if (e.status === "stopped") setFilters(f => f.includes("stopped") ? f : [...f, "stopped"]); }
    onFocusHandled?.();
  }, [focusStudentId]);

  const close = () => { setModal(null); setError(null); setNotice(null); setDirty?.(false); };

  // Quick search: open the register form, or select a student so the per-student buttons are on screen
  useSearchIntent(intent, "students", {
    register: () => { setError(null); setModal({ kind: "register" }); },
    selectFirst: () => {
      const mine = isTeacher ? enrolments.filter(e => e.teacherId === currentUser.teacherId) : enrolments;
      const e = mine.find(live) ?? mine[0];
      if (e) setSelectedId(e.id);
    },
  });
  async function run(fn, after) {
    setBusy(true); setError(null);
    try { const r = await fn(); after?.(r); } catch (e) { if (error) setErrShake(n => n + 1); setError(e.message); }
    setBusy(false);
  }

  const shared = { T, students, enrolments, teachers, rooms, instruments, tables, actions, setDirty, finalizedMonths: monthSnapshots.map(m => m.yearMonth) };

  // ── modals ────────────────────────────────────────────────────────────────
  const formModal = modal && ["register", "add", "edit", "program", "continue"].includes(modal.kind) && isElevated && (
    <Modal T={T} width={560} onClose={close} spot="students.form"
      title={{ register: "Register Student", program: "Program Sign-up", continue: `Continue as monthly — ${modal.student?.name}`, add: `New Enrolment — ${modal.student?.name}` }[modal.kind] ?? "Edit Enrolment"}>
      {modal.kind === "edit" ? <EditModal {...shared} enrolment={modal.enrolment} deposit={depositOf(modal.enrolment.id)} onDone={close} onCancel={close} />
        : modal.kind === "program" ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <Sel T={T} label="Program" value={progId} onChange={ev => setProgId(ev.target.value)}>
              {programs.map(p => <option key={p.id} value={p.id}>{p.name} — {p.lessons} lessons, RM {p.price}</option>)}
            </Sel>
            <EnrolmentForm key={progId} {...shared} mode="register" program={programs.find(p => p.id === progId)} deposit={null} onDone={close} onCancel={close} />
          </div>
        )
        : modal.kind === "continue"
          ? <EnrolmentForm {...shared} enrolments={enrolments.filter(x => x.id !== modal.enrolment.id)} mode="add" student={modal.student} endsProgram={modal.enrolment} deposit={null} onDone={close} onCancel={close} />
          : <EnrolmentForm {...shared} mode={modal.kind} student={modal.student} deposit={null} onDone={close} onCancel={close} />}
    </Modal>
  );

  const stopModal = modal?.kind === "stop" && (() => {
    const e = modal.enrolment, dep = depositOf(e.id);
    const fee = resolveMonthlyFee(e, stopYM, tables.fees, tables.contemporaryFees);
    return (
      <Modal T={T} title={`Stop enrolment — ${studentOf(e.studentId)?.name} (${e.instrument})`} width={460} onClose={close}>
        <div style={{ display: "flex", flexDirection: "column", gap: 13 }}>
          <Sel T={T} label="Last lesson month" value={stopYM} onChange={ev => setStopYM(ev.target.value)}>
            {Array.from({ length: 14 }, (_, i) => addMonths(ymOfDate(TODAY), i - 1)).map(ym => <option key={ym} value={ym}>{formatYMLong(ym)}</option>)}
          </Sel>
          <div style={{ fontSize: 12, color: T.muted, lineHeight: 1.7 }}>
            Lessons stop after <strong style={{ color: T.text }}>{formatYMLong(stopYM)}</strong>.
            {dep?.status === "held"
              ? <> The held deposit of <strong style={{ color: T.text }}>RM {dep.amount}</strong> will be deducted from the final fee automatically (monthly fee RM {fee}
                  {fee > dep.amount ? <> — the student pays the remaining <strong style={{ color: T.text }}>RM {fee - dep.amount}</strong></> : fee === dep.amount ? " — the student pays nothing" : <> — the extra RM {dep.amount - fee} is forfeited</>}).</>
              : dep?.status === "pending" ? " The deposit was never collected, so nothing will be deducted."
              : " There is no held deposit to apply."}
          </div>
          {notice && <div style={{ ...errBox, color: "#FDB52A", background: "#FDB52A14", border: "0.6px solid #FDB52A55" }}>{notice}</div>}
          {error && <ShakeBox shake={errShake} style={errBox}>{error}</ShakeBox>}
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 9 }}>
            <Btn T={T} variant="ghost" onClick={close}>Cancel</Btn>
            <Btn T={T} variant="danger" disabled={busy} onClick={() => run(() => actions.stopEnrolment(e, stopYM), r => {
              if (r.applied || !dep || dep.status !== "held") close(); else setNotice(`Enrolment stopped. ${r.reason}`);
            })}>{busy ? "Stopping…" : "Stop enrolment"}</Btn>
          </div>
        </div>
      </Modal>
    );
  })();

  const depositModal = modal?.kind === "deposit" && (() => {
    const e = modal.enrolment, dep = depositOf(e.id), who = `${studentOf(e.studentId)?.name} (${e.instrument})`;
    const meta = dep && DEP_META[dep.status];
    return (
      <Modal T={T} title={`Deposit — ${who}`} width={440} onClose={close}>
        <div style={{ display: "flex", flexDirection: "column", gap: 13 }}>
          {!dep ? (
            <>
              <div style={{ fontSize: 12, color: T.muted, lineHeight: 1.7 }}>This enrolment pre-dates deposits and has none on record. Backfill one if the student paid a deposit.</div>
              <Inp T={T} label="Deposit (RM)" type="number" min={0} value={depInput} onChange={ev => setDepInput(ev.target.value)} />
              {error && <ShakeBox shake={errShake} style={errBox}>{error}</ShakeBox>}
              <div style={{ display: "flex", justifyContent: "flex-end", gap: 9 }}>
                <Btn T={T} variant="ghost" onClick={() => run(() => actions.backfillDeposit(e, depInput, false), close)}>Record as pending</Btn>
                <Btn T={T} disabled={busy} onClick={() => run(() => actions.backfillDeposit(e, depInput, true), close)}>Record as collected</Btn>
              </div>
            </>
          ) : (
            <>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <div style={{ fontSize: 22, fontWeight: 700, color: T.text }}>RM {dep.amount}</div>
                <Badge label={meta.label} color={meta.color} bg={meta.color + "22"} />
              </div>
              {dep.status === "applied" && (
                <div style={{ fontSize: 12, color: T.muted, lineHeight: 1.7 }}>
                  Applied to the {dep.appliedToMonth} fee: RM {dep.appliedAmount} offset (final fee RM {dep.finalFeeDue})
                  {dep.forfeitedAmount > 0 ? `, RM ${dep.forfeitedAmount} forfeited` : ""}. A deposit can only be applied once.
                </div>
              )}
              {dep.status === "forfeited" && <div style={{ fontSize: 12, color: T.muted }}>Forfeited{dep.forfeitReason ? `: ${dep.forfeitReason}` : ""}.</div>}
              {["pending", "held"].includes(dep.status) && (
                <div style={{ display: "flex", gap: 8, alignItems: "flex-end" }}>
                  <Inp T={T} label="Change amount (RM)" type="number" min={0} value={depInput} placeholder={String(dep.amount)} onChange={ev => setDepInput(ev.target.value)} />
                  <Btn T={T} variant="ghost" disabled={busy || !depInput} onClick={() => run(() => actions.editDepositFor(e.id, depInput), () => setDepInput(""))}>Update</Btn>
                </div>
              )}
              {dep.status === "pending" && (
                <Btn T={T} disabled={busy} onClick={() => run(() => actions.collectDepositFor(e.id), close)}>Mark deposit as collected</Btn>
              )}
              {dep.status === "held" && e.status === "stopped" && (
                <Btn T={T} disabled={busy} onClick={() => run(() => actions.applyDepositNow(e), r => (r.applied ? close() : setError(r.reason)))}>Apply deposit to final fee</Btn>
              )}
              {dep.status === "held" && (
                <div style={{ display: "flex", gap: 8, alignItems: "flex-end" }}>
                  <Inp T={T} label="Forfeit deposit — reason" value={forfeitWhy} onChange={ev => setForfeitWhy(ev.target.value)} />
                  <Btn T={T} variant="danger" disabled={busy || !forfeitWhy.trim()} onClick={() => run(() => actions.forfeitDepositFor(e.id, forfeitWhy.trim()), close)}>Forfeit</Btn>
                </div>
              )}
              {error && <ShakeBox shake={errShake} style={errBox}>{error}</ShakeBox>}
            </>
          )}
        </div>
      </Modal>
    );
  })();

  const deleteModal = modal?.kind === "delete" && (
    <Modal T={T} title="Delete student?" width={400} onClose={close}>
      <p style={{ fontSize: 13, color: T.textSub, lineHeight: 1.7, marginBottom: 16 }}>
        <strong style={{ color: T.text }}>{modal.student.name}</strong> and all of their data will be permanently removed: enrolments, deposits (including any held deposit), attendance, deferred classes and one-off bookings. This cannot be undone. Finalized months are not changed.
      </p>
      {error && <ShakeBox shake={errShake} style={{ ...errBox, marginBottom: 12 }}>{error}</ShakeBox>}
      <div style={{ display: "flex", justifyContent: "flex-end", gap: 9 }}>
        <Btn T={T} variant="ghost" onClick={close}>Cancel</Btn>
        <Btn T={T} variant="danger" disabled={busy} onClick={() => run(() => actions.removeStudent(modal.student.id), close)}>Delete</Btn>
      </div>
    </Modal>
  );

  const deleteBlockedModal = modal?.kind === "deleteBlocked" && (
    <Modal T={T} title="Can't delete yet" width={440} onClose={close}>
      <p style={{ fontSize: 13, color: T.textSub, lineHeight: 1.7, marginBottom: 12 }}>
        <strong style={{ color: T.text }}>{modal.student.name}</strong> can be deleted once every instrument and program is finished: stopped, with its last lesson marked Present.
      </p>
      <div style={{ display: "flex", flexDirection: "column", gap: 9, marginBottom: 16 }}>
        {modal.blockers.map(({ enrolment: x, kind, date }) => (
          <div key={x.id} style={{ fontSize: 12, lineHeight: 1.6, color: T.textSub, background: T.bg, border: `0.6px solid ${T.border2}`, borderRadius: 8, padding: "9px 12px" }}>
            <strong style={{ color: T.text }}>{x.programName ?? x.instrument ?? "Class"}</strong>
            {x.programName && x.instrument ? ` · ${x.instrument}` : ""}
            <div>{kind === "active" ? (x.programId ? "Still running. End the program first." : "Still running. Stop it first.")
              : `Its last lesson (${date}) isn't marked Present yet.`}</div>
            {kind === "unmarked" && <Btn T={T} style={{ padding: "6px 12px", fontSize: 11, marginTop: 7 }} onClick={() => { close(); goToDate?.(date); }}>Go to last lesson</Btn>}
          </div>
        ))}
      </div>
      <div style={{ display: "flex", justifyContent: "flex-end" }}><Btn T={T} variant="ghost" onClick={close}>Close</Btn></div>
    </Modal>
  );

  const endProgramModal = modal?.kind === "endProgram" && (() => {
    const e = modal.enrolment, p = programProgress(e, attendance, deferrals);
    return (
      <Modal T={T} title={`End ${e.programName} program?`} width={420} onClose={close}>
        <p style={{ fontSize: 13, color: T.textSub, lineHeight: 1.7, marginBottom: 12 }}>
          This ends <strong style={{ color: T.text }}>{e.programName}</strong> for <strong style={{ color: T.text }}>{studentOf(e.studentId)?.name}</strong>. Their lessons stop after the last one attended, and they will not continue as a monthly student.
        </p>
        <div style={{ fontSize: 12, lineHeight: 1.6, borderRadius: 6, padding: "8px 11px", marginBottom: 14, color: p.done ? "#14CA74" : "#FDB52A", background: (p.done ? "#14CA74" : "#FDB52A") + "14", border: `0.6px solid ${p.done ? "#14CA74" : "#FDB52A"}55` }}>
          {p.done ? `All ${p.total} lessons attended. To keep them as a permanent student, cancel and use Continue as monthly instead.`
            : `Only ${p.attended} of ${p.total} lessons attended so far. Ending now means the rest of the program is not delivered.`}
        </div>
        {error && <ShakeBox shake={errShake} style={{ ...errBox, marginBottom: 12 }}>{error}</ShakeBox>}
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 9 }}>
          <Btn T={T} variant="ghost" onClick={close}>Cancel</Btn>
          <Btn T={T} variant="danger" disabled={busy} onClick={() => run(() => actions.endProgram(e), close)}>End program</Btn>
        </div>
      </Modal>
    );
  })();

  const gradeModal = modal?.kind === "grade" && (
    <Modal T={T} title="Update Grade" width={420} onClose={close}>
      <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        <div style={{ background: T.bg, border: `0.6px solid ${T.border2}`, borderRadius: 9, padding: "11px 14px" }}>
          <div style={{ fontSize: 11, color: T.muted, marginBottom: 4, textTransform: "uppercase", letterSpacing: "0.06em" }}>Student · Instrument</div>
          <div style={{ fontSize: 14, fontWeight: 600, color: T.text }}>{studentOf(modal.enrolment.studentId)?.name} · {modal.enrolment.instrument}</div>
          <div style={{ marginTop: 6 }}><Badge label={`Now: ${modal.enrolment.grade}`} color={T.accent} bg={T.accent + "18"} /></div>
        </div>
        <Sel T={T} label="Requested Grade" value={gradeForm.requestedGrade} onChange={ev => setGradeForm(f => ({ ...f, requestedGrade: ev.target.value }))}>
          {!gradeForm.requestedGrade && <option value="">— Select grade —</option>}
          {gradesFor(modal.enrolment.syllabus).filter(g => g !== modal.enrolment.grade).map(g => <option key={g}>{g}</option>)}
        </Sel>
        <label style={{ display: "flex", flexDirection: "column", gap: 5 }}>
          <span style={{ fontSize: 11, color: T.muted, textTransform: "uppercase", letterSpacing: "0.06em" }}>Reason</span>
          <textarea value={gradeForm.reason} onChange={ev => setGradeForm(f => ({ ...f, reason: ev.target.value }))} placeholder="Explain why the grade should be updated…"
            style={{ background: T.input, border: `1px solid ${T.border2}`, borderRadius: 8, color: T.text, padding: "9px 11px", fontSize: 13, outline: "none", fontFamily: "inherit", resize: "vertical", minHeight: 80 }} />
        </label>
        {error && <ShakeBox shake={errShake} style={errBox}>{error}</ShakeBox>}
        {gradeOk ? <div style={{ fontSize: 12, color: "#4ade80", textAlign: "center" }}>{gradeOk}</div>
                 : <div style={{ fontSize: 11, color: T.muted }}>This request will be sent to the admin for approval.</div>}
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 9 }}>
          <Btn T={T} variant="ghost" onClick={() => { close(); setGradeOk(null); }}>Close</Btn>
          {!gradeOk && <Btn T={T} disabled={busy} onClick={() => {
            const problem = !gradeForm.requestedGrade ? "Select the grade you are requesting."
              : !gradeForm.reason.trim() ? "Write a reason for the grade update before sending the request." : null;
            if (problem) { if (error) setErrShake(n => n + 1); setError(problem); return; }
            run(
              () => sendGradeRequest({ fromTeacherId: currentUser.teacherId, studentId: modal.enrolment.studentId, enrolmentId: modal.enrolment.id, requestedGrade: gradeForm.requestedGrade, reason: gradeForm.reason }),
              () => setGradeOk("Grade update sent to admin. You'll get a reply here when it's approved or rejected.")
            );
          }}>Send Request</Btn>}
        </div>
      </div>
    </Modal>
  );

  // Teachers can move a class to another day/start time; the length (duration) and room stay as they are.
  const timeModal = modal?.kind === "time" && (() => {
    const e = modal.enrolment, sc = e.schedule;
    const len = toMinutes(sc.endTime) - toMinutes(sc.startTime);
    const endTime = addMinutes(timeForm.startTime, len);
    const unchanged = Number(timeForm.dayOfWeek) === sc.dayOfWeek && timeForm.startTime === sc.startTime;
    const selStyle = { background: T.input, border: `0.6px solid ${T.border2}`, borderRadius: 4, color: T.text, fontSize: 12, padding: "8px 8px", fontFamily: "inherit", outline: "none" };
    return (
      <Modal T={T} title="Change Class Time" width={420} onClose={close}>
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <div style={{ background: T.bg, border: `0.6px solid ${T.border2}`, borderRadius: 9, padding: "11px 14px" }}>
            <div style={{ fontSize: 14, fontWeight: 600, color: T.text }}>{studentOf(e.studentId)?.name} · {e.instrument}</div>
            <div style={{ fontSize: 12, color: T.muted, marginTop: 4 }}>Now: {DAYS_OF_WEEK[sc.dayOfWeek]}, {sc.startTime}–{sc.endTime} ({sc.duration} min)</div>
          </div>
          <Sel T={T} label="Day" value={timeForm.dayOfWeek} onChange={ev => setTimeForm(f => ({ ...f, dayOfWeek: Number(ev.target.value) }))}>
            {DAYS_OF_WEEK.map((d, i) => <option key={d} value={i}>{d}</option>)}
          </Sel>
          <div>
            <div style={{ fontSize: 11, color: T.muted, textTransform: "uppercase", letterSpacing: "0.06em", marginBottom: 5 }}>Start time</div>
            <div style={{ display: "flex" }}><TimeSelect value={timeForm.startTime} onChange={v => setTimeForm(f => ({ ...f, startTime: v }))} style={selStyle} /></div>
            <div style={{ fontSize: 11, color: T.muted, marginTop: 6 }}>Ends {endTime} — the class length ({sc.duration} min) can't be changed.</div>
          </div>
          <Inp T={T} label="Effective from (date)" type="date" value={timeForm.effectiveFrom} onChange={ev => setTimeForm(f => ({ ...f, effectiveFrom: ev.target.value }))} />
          <div style={{ fontSize: 11, color: T.muted, marginTop: -6 }}>Lessons before this date stay at the old time. Pick a future date to schedule the change.</div>
          {error && <ShakeBox shake={errShake} style={errBox}>{error}</ShakeBox>}
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 9 }}>
            <Btn T={T} variant="ghost" onClick={close}>Cancel</Btn>
            <Btn T={T} disabled={busy || unchanged} onClick={() => run(
              () => actions.updateEnrolment(e, buildSchedulePatch(e, { ...sc, dayOfWeek: Number(timeForm.dayOfWeek), startTime: timeForm.startTime }, timeForm.effectiveFrom, { finalizedMonths: monthSnapshots.map(m => m.yearMonth) })),
              close
            )}>Save</Btn>
          </div>
        </div>
      </Modal>
    );
  })();

  const modals = <>{formModal}{stopModal}{depositModal}{deleteModal}{deleteBlockedModal}{endProgramModal}{gradeModal}{timeModal}</>;

  // ── shared bits ───────────────────────────────────────────────────────────
  // The current grade can't be requested; default to the next grade up (blank if already at the top)
  const openGrade = e => { const all = gradesFor(e.syllabus); setGradeForm({ requestedGrade: all[all.indexOf(e.grade) + 1] ?? "", reason: "" }); setGradeOk(null); setError(null); setModal({ kind: "grade", enrolment: e }); };
  const openTime = e => { setTimeForm({ dayOfWeek: e.schedule.dayOfWeek, startTime: e.schedule.startTime, effectiveFrom: TODAY }); setError(null); setModal({ kind: "time", enrolment: e }); };
  const openDeposit = e => { setDepInput(""); setForfeitWhy(""); setError(null); setModal({ kind: "deposit", enrolment: e }); };
  const openStop = e => { setStopYM(ymOfDate(TODAY)); setError(null); setNotice(null); setModal({ kind: "stop", enrolment: e }); };

  const depText = e => {
    if (!isElevated || e.programId) return null;
    const dep = depositOf(e.id);
    return dep ? `${DEP_META[dep.status].label.replace("Deposit ", "")} · RM ${dep.amount}` : "No deposit record";
  };
  const statusText = e => e.status === "stopped"
    ? `Stopped · last ${ymOfDate(e.endDate)}`
    : (isElevated && depositOf(e.id) && !isRegistrationComplete(depositOf(e.id))) ? "Registration incomplete" : null;
  const timeCell = e => <>{e.schedule?.startTime}{e.schedule?.duration && ` · ${e.schedule.duration} min`}</>;
  // Clicking the open row again closes its details
  const toggleSelected = id => setSelectedId(cur => (cur === id ? null : id));
  const openEdit = e => { setError(null); setModal({ kind: "edit", enrolment: e }); };
  const actionsFor = e => {
    const b = { padding: "9px 14px", fontSize: 12 };
    return (
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        {isElevated && <>
          {e.status !== "stopped" && <Btn T={T} data-search="students.edit" style={b} onClick={() => openEdit(e)}>Edit</Btn>}
          {!e.programId && e.status !== "stopped" && <Btn T={T} data-search="students.deposit" variant="ghost" style={b} onClick={() => openDeposit(e)}>Deposit</Btn>}
          {e.status === "stopped" && depositOf(e.id)?.status === "held" && <Btn T={T} style={b} onClick={() => openDeposit(e)}>Apply deposit</Btn>}
          {e.programId && e.status !== "stopped" && programProgress(e, attendance, deferrals).done &&
            <Btn T={T} style={b} onClick={() => { setError(null); setModal({ kind: "continue", enrolment: e, student: studentOf(e.studentId) }); }}>Continue as monthly</Btn>}
          {!e.programId && e.status !== "stopped" && <Btn T={T} data-search="students.stop" variant="danger" style={{ ...b, marginLeft: "auto" }} onClick={() => openStop(e)}>Stop</Btn>}
          {/* ending is destructive, pushed to the far end so it isn't hit by accident */}
          {e.programId && e.status !== "stopped" && <Btn T={T} variant="ghost" style={{ ...b, color: "#FF5A65", marginLeft: "auto" }} disabled={busy} onClick={() => { setError(null); setModal({ kind: "endProgram", enrolment: e }); }}>End program</Btn>}
        </>}
        {isTeacher && <Btn T={T} data-search="students.grade" style={b} onClick={() => openGrade(e)}>Update Grade</Btn>}
        {isTeacher && e.status !== "stopped" && e.schedule && <Btn T={T} data-search="students.time" variant="ghost" style={b} onClick={() => openTime(e)}>Change Time</Btn>}
      </div>
    );
  };

  // ── detail view: modal on desktop, bottom sheet on mobile ───────
  const selected = rows.find(r => r.id === selectedId) ?? null;
  const detailBody = (e, compact = false) => {
    const s = studentOf(e.studentId), teacher = teachers.find(t => t.id === e.teacherId), room = rooms.find(r => r.id === e.schedule?.roomId);
    const line = (k, v) => v == null || v === false ? null : (
      <div key={k} style={{ display: "flex", justifyContent: "space-between", gap: 14, padding: "10px 0", borderBottom: `0.6px solid ${T.border}`, fontSize: 12 }}>
        <span style={{ color: T.muted }}>{k}</span><span style={{ color: T.text, textAlign: "right", fontWeight: 500 }}>{v}</span>
      </div>
    );
    return (
      <div>
        {!compact && <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 12 }}>
          <Avatar name={s?.name ?? "?"} size={44} />
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 17, fontWeight: 700, color: T.text, letterSpacing: "-0.01em" }}>{s?.name ?? "—"}</div>
            <div style={{ fontSize: 12, color: e.instrument ? T.muted : "#FDB52A" }}>{e.instrument ?? "No longer offered"} · {e.programId ? e.programName : e.grade}</div>
          </div>
        </div>}
        {line("Instrument", e.instrument ?? "No longer offered")}
        {e.programId && line("Program", `${e.programName} · RM ${e.programPrice}`)}
        {e.programId && (p => line("Progress", `${p.attended} / ${p.total} lessons attended${p.done ? " · completed" : ""}`))(programProgress(e, attendance, deferrals))}
        {line("Grade", e.grade)}
        {isElevated && line("Deposit", depText(e))}
        {line("Status", statusText(e))}
        {isElevated && line("Teacher", teacher?.name ?? "—")}
        {line("Class", <>{DAYS_OF_WEEK[e.schedule?.dayOfWeek ?? 0]}, {timeCell(e)}</>)}
        {line("Room", room?.name)}
        {(isTeacher || isViewer) && line("Teacher", teacher?.name ?? "—")}
        {!e.programId && line("Syllabus", e.syllabus === "contemporary" ? "Contemporary" : "Classical")}
        {line("Started", e.startDate)}
        {e.endDate && line("Last lesson", e.endDate)}
        {isElevated && !e.programId && line("Billing", TERM_LABEL[e.billingTerm ?? "monthly"])}
        {!e.programId && line("Fee type", e.attendanceBased ? "Attendance based" : "Full fee")}
        {!compact && isElevated && line("Phone", s?.phone || null)}
        {!compact && isElevated && s?.notes && <div style={{ fontSize: 12, color: T.textSub, lineHeight: 1.6, padding: "10px 0", borderBottom: `0.6px solid ${T.border}` }}><span style={{ color: T.muted }}>Notes: </span>{s.notes}</div>}
        <div style={{ marginTop: 16 }}>{actionsFor(e)}</div>
      </div>
    );
  };

  const header = (
    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: isMobile ? 14 : 18, gap: 10, flexWrap: "wrap" }}>
      <h2 style={{ fontSize: isMobile ? 18 : 24, fontWeight: 700, color: T.text, fontFamily: "'Red Hat Display', 'Plus Jakarta Sans', sans-serif" }}>Students <span title="Students shown" style={{ fontSize: isMobile ? 12 : 14, fontWeight: 600, color: T.muted, fontFamily: "'Plus Jakarta Sans', sans-serif", marginLeft: 6 }}>{new Set(rows.map(r => r.studentId)).size}</span></h2>
      <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
        {isElevated && <Btn T={T} data-search="students.register" onClick={() => { setError(null); setModal({ kind: "register" }); }} style={isMobile ? { padding: "7px 14px", fontSize: 12 } : {}}>{isMobile ? "+ Add" : "+ Register Student"}</Btn>}
        {isElevated && programs.length > 0 && <Btn T={T} variant="ghost" onClick={() => { setError(null); setProgId(programs[0].id); setModal({ kind: "program" }); }} style={isMobile ? { padding: "7px 14px", fontSize: 12 } : {}}>{isMobile ? "+ Program" : "+ Program Sign-up"}</Btn>}
      </div>
    </div>
  );
  const options = [
    ...instruments.map(i => ({ key: "inst:" + i, group: "Instrument", label: i })),
    ...(isElevated ? teachers.map(t => ({ key: "teacher:" + t.id, group: "Teacher", label: t.name })) : []),
    ...(isElevated ? [{ key: "pending", group: "Deposit", label: "Pending" }] : []),
    { key: "stopped", group: "Status", label: "Stopped" },
    ...(canMyOnly ? [{ key: "mine", group: "Show", label: "My students only" }] : []),
  ];
  const optOf = k => options.find(o => o.key === k);
  const q = search.trim().toLowerCase();
  const suggestions = options.filter(o => !filters.includes(o.key) && (!q || `${o.group} ${o.label}`.toLowerCase().includes(q)));
  const addFilter = k => { setFilters(f => [...f, k]); setSearch(""); };
  const chips = (
    <div data-search="students.filters" style={{ position: "relative", marginBottom: 12 }}>
      <div onClick={ev => ev.currentTarget.querySelector("input").focus()} style={{
        display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6, minHeight: 42, padding: "5px 10px 5px 34px", position: "relative", cursor: "text",
        background: T.input, border: `0.6px solid ${open ? T.accent : T.border2}`, borderRadius: 4,
        boxShadow: open ? "0 0 0 2px rgba(203,60,255,0.15)" : "none",
      }}>
        <span style={{ position: "absolute", left: 11, top: 12, fontSize: 14, pointerEvents: "none", color: T.muted }}>🔍</span>
        {filters.map(k => { const o = optOf(k); return o && (
          <span key={k} style={{ display: "inline-flex", alignItems: "center", gap: 6, padding: "4px 6px 4px 10px", borderRadius: 99, fontSize: 12, fontWeight: 600, background: T.accent + "22", color: T.accent, border: `0.6px solid ${T.accent}` }}>
            <span style={{ fontWeight: 500, opacity: 0.75 }}>{o.group}:</span>{o.label}
            <button type="button" aria-label={`Remove filter ${o.group} ${o.label}`} onClick={() => setFilters(f => f.filter(x => x !== k))}
              style={{ border: "none", background: "transparent", color: "inherit", cursor: "pointer", width: 18, height: 18, padding: 0, display: "grid", placeItems: "center" }}>
              <svg width="8" height="8" viewBox="0 0 8 8" aria-hidden="true"><path d="M1 1l6 6M7 1L1 7" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>
            </button>
          </span>
        ); })}
        <input data-search="students.search" value={search} onChange={ev => setSearch(ev.target.value)}
          onFocus={() => setOpen(true)} onBlur={() => setOpen(false)}
          onKeyDown={ev => {
            if (ev.key === "Backspace" && !search && filters.length) setFilters(f => f.slice(0, -1));
            if (ev.key === "Enter" && suggestions.length && q) addFilter(suggestions[0].key);
            if (ev.key === "Escape") ev.currentTarget.blur();
          }}
          placeholder={filters.length ? "Add filter or search…" : "Search name, or filter by instrument, teacher, status…"}
          style={{ flex: 1, minWidth: 120, background: "transparent", border: "none", outline: "none", color: T.text, fontSize: 12, fontFamily: "inherit", height: 30 }} />
        {(filters.length > 0 || search) && (
          <button type="button" onClick={() => { setFilters([]); setSearch(""); }} style={{ border: "none", background: "transparent", color: T.muted, cursor: "pointer", fontSize: 11, fontWeight: 600, fontFamily: "inherit", padding: "4px 6px" }}>Clear all</button>
        )}
      </div>
      {open && suggestions.length > 0 && (
        <div style={{ position: "absolute", zIndex: 20, left: 0, right: 0, top: "calc(100% + 4px)", maxHeight: 240, overflowY: "auto", background: T.panel, border: `0.6px solid ${T.border2}`, borderRadius: 8, boxShadow: "0 12px 24px rgba(1,5,17,0.25)", padding: 4 }}>
          {suggestions.map(o => (
            <div key={o.key} role="option" onMouseDown={ev => { ev.preventDefault(); addFilter(o.key); }}
              style={{ display: "flex", gap: 10, alignItems: "baseline", padding: "8px 10px", borderRadius: 6, fontSize: 12, cursor: "pointer", color: T.text }}
              onMouseEnter={ev => (ev.currentTarget.style.background = T.hover)} onMouseLeave={ev => (ev.currentTarget.style.background = "transparent")}>
              <span style={{ color: T.muted, width: 68, flexShrink: 0, fontSize: 11 }}>{o.group}</span>{o.label}
            </div>
          ))}
        </div>
      )}
    </div>
  );
  const toolbar = isElevated && instruments.length === 0
    ? <div style={{ marginBottom: 12 }}><span style={{ fontSize: 11, color: "#FDB52A" }}>Add instruments on Grades & Fees before registering students.</span></div>
    : null;
  const multi = e => (count[e.studentId] ?? 0) > 1 && <Badge label={`${count[e.studentId]} instruments`} color="#9A91FB" bg="rgba(154,145,251,0.15)" />;

  // One row per student: their enrolments are listed together, comma separated
  const groups = [];
  rows.forEach(e => { const g = groups[groups.length - 1]; g?.studentId === e.studentId ? g.list.push(e) : groups.push({ studentId: e.studentId, list: [e] }); });
  const selectedGroup = selected && groups.find(g => g.studentId === selected.studentId);

  const detailModal = selectedGroup && !modal && (() => {
        const s = studentOf(selectedGroup.studentId);
        return (
          <Modal T={T} title="Student" width={460} onClose={() => setSelectedId(null)}>
            <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 8 }}>
              <Avatar name={s?.name ?? "?"} size={44} />
              <div style={{ fontSize: 17, fontWeight: 700, color: T.text }}>{s?.name ?? "—"}</div>
            </div>
            {isElevated && s?.phone && <div style={{ fontSize: 12, color: T.textSub, padding: "8px 0" }}><span style={{ color: T.muted }}>Phone: </span>{s.phone}</div>}
            {isElevated && s?.notes && <div style={{ fontSize: 12, color: T.textSub, lineHeight: 1.6, padding: "8px 0" }}><span style={{ color: T.muted }}>Notes: </span>{s.notes}</div>}
            {selectedGroup.list.map(e => (
              <div key={e.id} style={{ background: T.panel2, border: `0.6px solid ${T.border2}`, borderRadius: 8, marginTop: 12, padding: "4px 14px 14px" }}>
                {detailBody(e, true)}
              </div>
            ))}
            {isElevated && <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap", marginTop: 16 }}>
              {/* student-level actions: shown once, not per instrument */}
              <Btn T={T} data-search="students.instrument" variant="ghost" style={{ padding: "9px 14px", fontSize: 12 }} onClick={() => { setError(null); setModal({ kind: "add", student: s }); }}>+ New enrolment</Btn>
              {/* Faded until every instrument/program is finished (stopped + last lesson Present); clicking then says what's missing */}
              {(blockers => (
                <Btn T={T} data-search="students.delete" variant="ghost" style={{ padding: "9px 14px", fontSize: 12, color: "#FF5A65", opacity: blockers.length ? 0.4 : 1 }}
                  onClick={() => { setError(null); setModal(blockers.length ? { kind: "deleteBlocked", student: s, blockers } : { kind: "delete", student: s }); }}>Delete student</Btn>
              ))(enrolments.filter(x => x.studentId === s.id).map(x => ({ enrolment: x, ...deleteBlocker(x, attendance, deferrals, calendar, TODAY) })).filter(x => x.kind))}
            </div>}
          </Modal>
        );
      })();

  // ── mobile ────────────────────────────────────────────────────────────────
  if (isMobile) {
    return (
      <div>
        {header}{toolbar}{chips}
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          {groups.map(({ studentId, list }) => {
            const s = studentOf(studentId), first = list[0];
            return (
              <div key={studentId} className="sos-press" role="button" tabIndex={0} onClick={() => toggleSelected(first.id)}
                onKeyDown={ev => { if (ev.key === "Enter") toggleSelected(first.id); }}
                style={{ background: T.panel, border: `0.6px solid ${T.border2}`, borderRadius: 16, opacity: list.every(e => e.status === "stopped") ? 0.7 : 1 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 12, padding: "13px 14px", minHeight: 64 }}>
                  <Avatar name={s?.name ?? "?"} size={38} />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 14, fontWeight: 600, color: T.text, marginBottom: 3 }}>{s?.name ?? "—"}</div>
                    <div style={{ fontSize: 12, color: T.textSub }}>{list.map(e => e.instrument ?? "—").join(", ")}</div>
                    <div style={{ fontSize: 11, color: T.muted, marginTop: 3 }}>{list.map(e => e.programId ? e.programName : e.grade).join(", ")}</div>
                  </div>
                  <span style={{ color: T.muted, fontSize: 18 }}>›</span>
                </div>
              </div>
            );
          })}
          {groups.length === 0 && <div style={{ textAlign: "center", padding: "30px 0", color: T.muted, fontSize: 13 }}>No students found.</div>}
        </div>
        {detailModal}
        {modals}
      </div>
    );
  }

  // ── desktop ───────────────────────────────────────────────────────────────
  const cols = ["Student", "Instrument", "Grade", ""];
  return (
    <div>
      {header}{toolbar}{chips}
      <Card T={T} spot="students.table" style={{ padding: 0, overflow: "hidden", border: `0.6px solid ${T.border2}`, borderRadius: 12 }}>
        <table style={{ width: "100%", borderCollapse: "collapse" }}>
          <THead T={T} cols={cols} />
          <tbody>
            {groups.map(({ studentId, list }) => {
              const s = studentOf(studentId), first = list[0], sel = selected?.studentId === studentId;
              return (
                <tr key={studentId} data-search={`students.row.${first.id}`} className={"sos-row" + (sel ? " sos-row--sel" : "")} tabIndex={0} aria-selected={sel}
                  onClick={() => toggleSelected(first.id)} onKeyDown={ev => { if (ev.key === "Enter") toggleSelected(first.id); }}
                  style={{ borderBottom: `0.6px solid ${T.border}`, opacity: list.every(e => e.status === "stopped") ? 0.65 : 1, cursor: "pointer" }}>
                  <td style={{ padding: "11px 14px" }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 9 }}>
                      <Avatar name={s?.name ?? "?"} size={30} />
                      <span style={{ fontSize: 12, color: T.text, fontWeight: 500 }}>{s?.name ?? "—"}</span>
                    </div>
                  </td>
                  <td style={{ padding: "11px 14px", fontSize: 12, color: T.muted }}>{list.map(e => e.instrument ?? "No longer offered").join(", ")}</td>
                  <td style={{ padding: "11px 14px", fontSize: 12, color: T.muted }}>{list.map(e => e.programId ? e.programName : e.grade).join(", ")}</td>
                  <td style={{ padding: "11px 14px", textAlign: "right" }}>
                    <Btn T={T} variant="ghost" style={{ padding: "5px 11px", fontSize: 11 }} onClick={ev => { ev.stopPropagation(); toggleSelected(first.id); }}>Details</Btn>
                  </td>
                </tr>
              );
            })}
            {groups.length === 0 && <tr><td colSpan={cols.length} style={{ padding: "20px 14px", textAlign: "center", color: T.muted, fontSize: 13 }}>No students found.</td></tr>}
          </tbody>
        </table>
      </Card>
      {detailModal}
      {isElevated && rows.length > 0 && (
        <div style={{ marginTop: 10, fontSize: 11, color: T.muted }}>
          A student with two instruments is one row; open it to see each instrument's own teacher, room, time, fee and deposit, and to use Edit, Deposit, Stop and Delete. "Delete" removes the student and all of their enrolments; "Stop" ends one enrolment and keeps the history.
        </div>
      )}
      {modals}
    </div>
  );
}

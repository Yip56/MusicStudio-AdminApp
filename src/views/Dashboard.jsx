import { useState } from "react";
import { Stat, Card, Avatar, Badge, SectionTitle, Btn, FilterChip, Modal, Sel } from "../components/UI.jsx";
import { getMergedSessionsForDate, getPeriodRange } from "../domain/enrolments.js";
import { summariseAttendance } from "../domain/attendanceReport.js";
import { addMonths, ymOfDate, lastDayOfMonth, formatYMLong } from "../domain/time.js";
import { buildMonthRows } from "../domain/payroll.js";
import { snapshotRowToDisplay } from "../domain/months.js";
import { summariseDeposits } from "../domain/deposits.js";
import { TODAY, STATUS_META } from "../data/seed.js";
import { usePayrollMonth } from "../hooks/usePayrollMonth.js";

function AttendanceBarChart({ data, T }) {
  if (!data.length) return <div style={{ color: T.muted, fontSize: 12, padding: 20, textAlign: "center" }}>No data</div>;
  const barW   = Math.min(60, Math.floor(280 / data.length));
  const gap    = Math.max(4, Math.floor(20 / data.length));
  const chartW = data.length * (barW + gap) - gap;
  const chartH = 160;
  return (
    <svg viewBox={`0 -16 ${Math.max(chartW, 200)} ${chartH + 46}`} style={{ width: "100%", maxHeight: 200, overflow: "visible" }}>
      {data.map((d, i) => {
        const rate  = d.scheduled > 0 ? d.attended / d.scheduled : 0;
        const barH  = rate * chartH;
        const x     = i * (barW + gap);
        const y     = chartH - barH;
        const color = rate >= 0.8 ? "#14CA74" : rate >= 0.5 ? "#FDB52A" : "#FF5A65";
        return (
          <g key={i}>
            <rect x={x} y={0} width={barW} height={chartH} fill={T.border} rx="2" opacity="0.3" />
            <rect x={x} y={y} width={barW} height={barH} fill={color} rx="2" opacity="0.85" />
            <text x={x + barW / 2} y={y - 4} textAnchor="middle" fontSize="9" fill={color} fontWeight="600">
              {Math.round(rate * 100)}%
            </text>
            <text x={x + barW / 2} y={chartH + 14} textAnchor="middle" fontSize="8" fill="#AEB9E1">
              {d.label.length > 8 ? d.label.slice(0, 7) + "…" : d.label}
            </text>
            <text x={x + barW / 2} y={chartH + 24} textAnchor="middle" fontSize="7" fill="#AEB9E1" opacity="0.7">
              {d.attended}/{d.scheduled}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

const rateColor = r => r >= 0.8 ? "#14CA74" : r >= 0.5 ? "#FDB52A" : "#FF5A65";

// Attendance for any past month, overall and per teacher
function AttendanceDetail({ T, onClose, ctx }) {
  const curYM = ymOfDate(TODAY);
  const [ym, setYm] = useState(curYM);
  const months = Array.from({ length: 24 }, (_, i) => addMonths(curYM, -i));
  const r = summariseAttendance(ctx, `${ym}-01`, lastDayOfMonth(ym), TODAY);
  const cell = { padding: "9px 10px", fontSize: 12, color: T.text, borderBottom: `0.6px solid ${T.border}` };
  const head = { ...cell, fontSize: 10, fontWeight: 600, color: T.muted, textTransform: "uppercase", background: T.panel2 };
  const pct = x => `${Math.round(x * 100)}%`;
  const rows = [{ id: "all", name: "Overall", ...r.overall }, ...r.teachers];
  return (
    <Modal T={T} title="Attendance — detailed info" width={620} onClose={onClose}>
      <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        <Sel T={T} label="Month" value={ym} onChange={e => setYm(e.target.value)}>
          {months.map(m => <option key={m} value={m}>{formatYMLong(m)}</option>)}
        </Sel>
        <div style={{ display: "flex", alignItems: "baseline", gap: 10 }}>
          <span style={{ fontSize: 28, fontWeight: 600, color: rateColor(r.overall.rate) }}>{pct(r.overall.rate)}</span>
          <span style={{ fontSize: 12, color: T.muted }}>{r.overall.attended} attended of {r.overall.scheduled} lessons held so far · {r.overall.total} in the month · {r.overall.absent} marked absent</span>
        </div>
        <div style={{ overflowX: "auto", border: `0.6px solid ${T.border2}`, borderRadius: 8 }}>
          <table style={{ width: "100%", borderCollapse: "collapse", minWidth: 420 }}>
            <thead><tr>{["Teacher", "Attended", "Absent", "Lessons", "Rate"].map((h, i) => <th key={h} style={{ ...head, textAlign: i ? "right" : "left" }}>{h}</th>)}</tr></thead>
            <tbody>
              {rows.map(t => (
                <tr key={t.id} style={t.id === "all" ? { fontWeight: 700 } : undefined}>
                  <td style={cell}>{t.name}</td>
                  <td style={{ ...cell, textAlign: "right" }}>{t.attended}</td>
                  <td style={{ ...cell, textAlign: "right" }}>{t.absent}</td>
                  <td style={{ ...cell, textAlign: "right" }}>{t.total}</td>
                  <td style={{ ...cell, textAlign: "right", color: t.total ? rateColor(t.rate) : T.text, fontWeight: 600 }}>{t.total ? pct(t.rate) : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div style={{ fontSize: 11, color: T.muted }}>Lessons = every lesson in the month, including ones not held yet. Rate = attended ÷ lessons already due; unmarked ones count as not attended.</div>
      </div>
    </Modal>
  );
}

export default function Dashboard({
  students, enrolments, deposits, teachers, instruments, tables, attendance, calendar, deferrals, adminFlatFee,
  monthSnapshots, monthRevisions, T, isMobile, currentUser,
}) {
  const now = new Date();
  const todaySessions = getMergedSessionsForDate(TODAY, enrolments, attendance, calendar)
    .filter(s => !(deferrals ?? []).some(d => d.enrolmentId === s.enrolmentId && d.originalDate === TODAY)); // deferred classes happen on their make-up day
  const present = todaySessions.filter(s => s.status === "present").length;

  const liveEnrolments = enrolments.filter(e => e.status !== "stopped" || (e.endDate && e.endDate >= TODAY));
  const byInst = instruments.map(i => ({ i, n: liveEnrolments.filter(e => e.instrument === i).length })).filter(x => x.n > 0);

  const now_year  = now.getFullYear();
  const now_month = now.getMonth();
  const yearMonth = `${now_year}-${String(now_month + 1).padStart(2, "0")}`;
  const { feeStatus } = usePayrollMonth(yearMonth);

  // Attendance chart: this week / month / year, counting lessons already due (up to today).
  // Per enrolment, so a two-instrument student counts once per class.
  const [period, setPeriod] = useState("month");
  const [detailOpen, setDetailOpen] = useState(false);
  const range = getPeriodRange(period, TODAY);
  const attCtx = { enrolments, teachers: teachers ?? [], attendance, calendar, deferrals };
  const att = summariseAttendance(attCtx, range.from, range.to, TODAY);
  const attendanceRate = att.overall.rate;

  // Revenue: a finalized month is read from its snapshot (latest revision wins); otherwise live.
  // Applied deposits are recognised once, through the final fee they offset — never on top of it.
  const snap   = monthSnapshots.find(m => m.yearMonth === yearMonth);
  const rev    = monthRevisions.filter(r => r.yearMonth === yearMonth).sort((a, b) => b.revisionNo - a.revisionNo)[0];
  const ctx    = { ym: yearMonth, ledger: feeStatus, teachers, tables, adminFlatFee, attendance, calendar };
  const rows   = snap ? (rev ?? snap).rows.map(snapshotRowToDisplay) : buildMonthRows(ctx, enrolments);
  const potentialRows = snap ? rows : buildMonthRows({ ...ctx, ledger: Object.fromEntries(enrolments.map(e => [e.id, { ...(feeStatus[e.id] ?? {}), collected: true, snap: null }])) }, enrolments);

  const potentialGross  = potentialRows.reduce((a, d) => a + d.gross, 0);
  const totalCollected  = rows.reduce((a, d) => a + d.gross, 0);
  const totalTeacherPay = rows.filter(d => !d.deferredToMonth).reduce((a, d) => a + d.teacherCut, 0);
  const totalAdminRev   = rows.filter(d => !d.deferredToMonth).reduce((a, d) => a + d.adminCut, 0);
  const depositSummary  = summariseDeposits(deposits);
  const incomplete      = deposits.filter(d => d.status === "pending").length;

  const teacherChartData = att.teachers.map(t => ({ label: t.name.split(" ").slice(-1)[0], attended: t.attended, scheduled: t.scheduled }));

  const firstName = currentUser?.displayName?.split(" ")[0] || "Admin";

  return (
    <div>
      {detailOpen && <AttendanceDetail T={T} onClose={() => setDetailOpen(false)} ctx={attCtx} />}
      {/* Page header */}
      <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", marginBottom: 24, flexWrap: "wrap", gap: 12 }}>
        <div>
          <h2 style={{
            fontFamily: "'Red Hat Display', 'Plus Jakarta Sans', sans-serif",
            fontSize: isMobile ? 20 : 24, fontWeight: 700, color: T.text,
            lineHeight: "32px", marginBottom: 4
          }}>Welcome back, {firstName}</h2>
          <p style={{ color: T.muted, fontSize: 12 }}>
            {now.toLocaleDateString("en-MY", { weekday: "long", year: "numeric", month: "long", day: "numeric" })}
          </p>
        </div>
        {!isMobile && (
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <Btn T={T} variant="ghost">Export data</Btn>
            <Btn T={T} variant="primary">Create report</Btn>
          </div>
        )}
      </div>

      {/* Stat cards */}
      {isMobile ? (
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, marginBottom: 16 }}>
          <Stat T={T} spot="dashboard.students" icon="👥" label="Students"        value={students.length}  sub="+0" />
          <Stat T={T} spot="dashboard.teachers" icon="♪"  label="Teachers"        value={teachers.length}  sub="+0" />
          <Stat T={T} spot="dashboard.today" icon="✓"  label="Today's Classes" value={`${present}/${todaySessions.length}`} />
          <Stat T={T} spot="dashboard.collected" icon="₿"  label="Fees Collected"  value={`RM ${totalCollected.toFixed(2)}`} />
          <Stat T={T} spot="dashboard.deposits" icon="⌂"  label="Deposits Held"   value={`RM ${depositSummary.liability.toFixed(2)}`} />
        </div>
      ) : (
        <div style={{ display: "flex", gap: 12, flexWrap: "wrap", marginBottom: 24 }}>
          <Stat T={T} spot="dashboard.students" icon="👥" label="Total Students"  value={students.length}  sub="+0" />
          <Stat T={T} spot="dashboard.teachers" icon="♪"  label="Teachers"        value={teachers.length}  sub="+0" />
          <Stat T={T} spot="dashboard.today" icon="✓"  label="Today's Classes" value={`${present}/${todaySessions.length}`} />
          <Stat T={T} spot="dashboard.collected" icon="₿"  label="Fees Collected"  value={`RM ${totalCollected.toFixed(2)}`} />
          <Stat T={T} spot="dashboard.deposits" icon="⌂"  label="Deposits Held (liability)" value={`RM ${depositSummary.liability.toFixed(2)}`} />
        </div>
      )}
      {incomplete > 0 && (
        <div style={{ fontSize: 12, color: "#FDB52A", background: "rgba(253,181,42,0.08)", border: "0.6px solid rgba(253,181,42,0.4)", borderRadius: 6, padding: "8px 12px", marginBottom: 16 }}>
          {incomplete} registration(s) are incomplete — the deposit hasn't been marked as collected yet (Students page → Deposit).
        </div>
      )}

      {/* Main two-column area */}
      <div style={{ display: "grid", gridTemplateColumns: isMobile ? "1fr" : "1.8fr 1fr", gap: 16, marginBottom: 16 }}>
        {/* Revenue / attendance chart card */}
        <div style={{
          background: T.panel, border: `0.6px solid ${T.border2}`, borderRadius: 12,
          padding: isMobile ? 18 : 24, boxShadow: "1px 1px 1px 0px rgba(16,25,52,0.4)",
          display: "flex", flexDirection: "column", gap: 18, minWidth: 0,
        }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 10 }}>
            <span style={{ fontSize: 16, fontWeight: 500, color: T.text }}>Attendance Overview</span>
            <div data-search="dashboard.attendance-period" style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
              {[["week", "Week"], ["month", "Month"], ["year", "Year"]].map(([k, label]) => (
                <FilterChip key={k} T={T} label={label} active={period === k} onClick={() => setPeriod(k)} />
              ))}
            </div>
          </div>
          <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: "6px 10px" }}>
            <div style={{ fontSize: 28, fontWeight: 600, color: T.text, lineHeight: 1.1 }}>
              {Math.round(attendanceRate * 100)}%
            </div>
            <span style={{
              fontSize: 10, fontWeight: 500, padding: "2px 6px", borderRadius: 2,
              background: "rgba(5,193,104,0.2)", color: "#14CA74", border: "0.6px solid rgba(5,193,104,0.2)"
            }}>Attendance this {period}</span>
          </div>
          <div style={{ height: 200 }}>
            <AttendanceBarChart data={teacherChartData} T={T} />
          </div>
          <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: "4px 16px", fontSize: 11 }}>
            <span style={{ color: T.muted }}>Potential: RM {potentialGross.toFixed(2)}</span>
            <span style={{ color: "#14CA74" }}>Collected: RM {totalCollected.toFixed(2)}</span>
          </div>
          <div style={{ borderTop: `0.6px solid ${T.border}`, paddingTop: 16 }}>
            <Btn T={T} variant="ghost" style={{ width: "100%", padding: "10px 16px" }} onClick={() => setDetailOpen(true)}>Detailed info</Btn>
          </div>
        </div>

        {/* Right mini-cards */}
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          <div style={{
            background: T.panel, border: `0.6px solid ${T.border2}`, borderRadius: 12,
            padding: "20px 24px", boxShadow: "1px 1px 1px 0px rgba(16,25,52,0.4)", flex: 1
          }}>
            <div style={{ fontSize: 12, color: T.muted, marginBottom: 8 }}>Teacher Payouts</div>
            <div style={{ fontSize: 24, fontWeight: 600, color: T.text }}>RM {totalTeacherPay.toFixed(2)}</div>
            <div style={{ fontSize: 12, color: T.muted }}>Total teacher commissions this month</div>
          </div>
          <div style={{
            background: T.panel, border: `0.6px solid ${T.border2}`, borderRadius: 12,
            padding: "20px 24px", boxShadow: "1px 1px 1px 0px rgba(16,25,52,0.4)", flex: 1
          }}>
            <div style={{ fontSize: 12, color: T.muted, marginBottom: 8 }}>Admin Revenue</div>
            <div style={{ fontSize: 24, fontWeight: 600, color: T.text }}>RM {totalAdminRev.toFixed(2)}</div>
            <div style={{ fontSize: 12, color: T.muted }}>{todaySessions.length} sessions today</div>
          </div>
        </div>
      </div>

      {/* Bottom two-column */}
      <div style={{ display: "grid", gridTemplateColumns: isMobile ? "1fr" : "1fr 1fr", gap: 16 }}>
        {/* Students by instrument */}
        <div style={{
          background: T.panel, border: `0.6px solid ${T.border2}`, borderRadius: 12,
          padding: 24, boxShadow: "1px 1px 1px 0px rgba(16,25,52,0.4)"
        }}>
          <div style={{ fontSize: 16, fontWeight: 500, color: T.text, marginBottom: 16 }}>Students by Instrument</div>
          {byInst.map(x => (
            <div key={x.i} style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 10 }}>
              <span style={{ width: 68, fontSize: 12, color: T.muted }}>{x.i}</span>
              <div style={{ flex: 1, height: 5, background: T.dim, borderRadius: 3, overflow: "hidden" }}>
                <div style={{ width: `${(x.n / Math.max(1, liveEnrolments.length)) * 100}%`, height: "100%", background: "#CB3CFF", borderRadius: 3 }} />
              </div>
              <span style={{ fontSize: 12, color: T.muted, width: 16, textAlign: "right" }}>{x.n}</span>
            </div>
          ))}
          {byInst.length === 0 && <p style={{ fontSize: 12, color: T.muted }}>No students enrolled.</p>}
          <p style={{ fontSize: 11, color: T.muted, marginTop: 10 }}>Counts enrolments — a student learning two instruments counts once for each.</p>
        </div>

        {/* Today's sessions */}
        <div style={{
          background: T.panel, border: `0.6px solid ${T.border2}`, borderRadius: 12,
          padding: 24, boxShadow: "1px 1px 1px 0px rgba(16,25,52,0.4)"
        }}>
          <div style={{ fontSize: 16, fontWeight: 500, color: T.text, marginBottom: 16 }}>Today's Sessions</div>
          {todaySessions.length === 0 && (
            <p style={{ color: T.muted, fontSize: 12 }}>No sessions scheduled today.</p>
          )}
          {todaySessions.slice(0, 6).map((sess, i) => {
            const st = students.find(s => s.id === sess.studentId);
            const sm = STATUS_META[sess.status] ?? { color: T.muted, bg: T.dim, border: T.border };
            return (
              <div key={sess.id} style={{
                display: "flex", alignItems: "center", gap: 10,
                padding: "10px 0",
                borderBottom: i < Math.min(todaySessions.length, 6) - 1 ? `0.6px solid ${T.border}` : "none"
              }}>
                <span style={{ width: 8, height: 8, borderRadius: "50%", background: sm.color, flexShrink: 0 }} />
                {st && <Avatar name={st.name} size={28} />}
                <span style={{ flex: 1, fontSize: 12, color: T.text }}>{st?.name ?? "?"}{sess.instrument && <span style={{ color: T.muted }}> · {sess.instrument}</span>}</span>
                <span style={{ fontSize: 12, color: T.muted }}>{sess.startTime}</span>
                {sess.status !== "pending"
                  ? <Badge label={sm.label} color={sm.color} bg={sm.bg} border={sm.border} />
                  : <span style={{ fontSize: 10, color: T.muted }}>—</span>
                }
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

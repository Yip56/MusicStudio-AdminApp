import { useState, useEffect, useRef } from "react";
import { collection, onSnapshot, doc, updateDoc, deleteDoc, setDoc, addDoc, deleteField, serverTimestamp } from "firebase/firestore";
import { db } from "../firebase.js";
import { Avatar, Badge, Card, Inp, Sel, Btn, Modal, Stat, SectionTitle, THead, Checkbox, ShakeBox, FilterChip } from "../components/UI.jsx";
import { useShakeError } from "../hooks/useShakeError.js";

const ROLE_COLOR = {
  teacher:  { color: "#60a5fa", bg: "#60a5fa18" },
  admin:    { color: "#c084fc", bg: "#c084fc18" },
  sysadmin: { color: "#e8b84b", bg: "#e8b84b18" },
  student:  { color: "#4ade80", bg: "#4ade8018" },
  custom:   { color: "#2dd4bf", bg: "#2dd4bf18" },
};

const BLANK_AUTH    = { displayName: "", email: "", alsoTeacher: false, instruments: [], commissionPct: 60 };   // alsoTeacher: an admin who also teaches
const BLANK_TEACHER = { displayName: "", email: "", instruments: [], commissionPct: 60 };
function blankForRole(role) {
  if (role === "teacher") return { ...BLANK_TEACHER };
  return { ...BLANK_AUTH };
}

export default function UserManagement({ teachers, enrolments, students, instruments, actions, goTo, T, currentUser, isMobile, setDirty, roles = [] }) {
  const [users,           setUsers]           = useState([]);
  const [invites,         setInvites]         = useState([]);
  const [formRole,        setFormRole]        = useState("admin");
  const [form,            setForm]            = useState({ ...BLANK_AUTH });
  const [saving,          setSaving]          = useState(false);
  const [success,         setSuccess]         = useState(null);
  const [error, setError, errShake] = useShakeError();
  const [editModal,       setEditModal]       = useState(null);
  const [editForm,        setEditForm]        = useState({});
  const [deleteModal,     setDeleteModal]     = useState(null);
  const [transferTarget,  setTransferTarget]  = useState(null);
  const [transferConfirm, setTransferConfirm] = useState(null);
  const [roleFilter,      setRoleFilter]      = useState("all");
  const [search,          setSearch]          = useState("");

  const formCardRef = useRef(null);

  useEffect(() => {
    const unsubUsers   = onSnapshot(collection(db, "users"),   snap => setUsers(snap.docs.map(d => ({ id: d.id, ...d.data(), _type: "user" }))));
    const unsubInvites = onSnapshot(collection(db, "invites"), snap => setInvites(snap.docs.map(d => ({ id: d.id, ...d.data(), _type: "invite" }))));
    return () => { unsubUsers(); unsubInvites(); };
  }, []);

  function handleRoleChange(role) {
    setFormRole(role);
    setForm(blankForRole(role));
    setTransferTarget(null);
    setError(null);
    setSuccess(null);
  }

  function markDirty() { setDirty?.(true); }

  function toggleInstrument(inst) {
    markDirty();
    setForm(f => {
      const has = f.instruments?.includes(inst);
      return { ...f, instruments: has ? f.instruments.filter(i => i !== inst) : [...f.instruments, inst] };
    });
  }

  function startTransfer(entry) { setTransferConfirm(entry); }

  function confirmTransfer(entry) {
    const role = entry.role;
    setFormRole(role);
    setTransferTarget(entry);
    setError(null);
    setSuccess(null);

    if (role === "teacher") {
      const profile = teachers.find(t => t.id === entry.teacherId);
      setForm({
        displayName:   entry.displayName ?? "",
        email:         "",
        instruments:   profile?.instruments  ?? [],
        commissionPct: profile?.commissionPct ?? 60,
      });
    } else {
      const profile = teachers.find(t => t.id === entry.teacherId);
      setForm({
        displayName: entry.displayName ?? "", email: "", alsoTeacher: !!profile,
        instruments: profile?.instruments ?? [], commissionPct: profile?.commissionPct ?? 60,
      });
    }

    setTransferConfirm(null);
    markDirty();
    setTimeout(() => formCardRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
  }

  function cancelTransfer() {
    setTransferTarget(null);
    setForm(blankForRole(formRole));
    setError(null);
    setSuccess(null);
    setDirty?.(false);
  }

  async function createAccount() {
    setError(null); setSuccess(null);

    // ── Teacher / Admin / Sysadmin: create invite in Firestore ───────────────
    const name  = form.displayName?.trim();
    const email = form.email?.trim().toLowerCase();
    if (!name || !email) { setError("Name and email are required."); return; }
    if (formRole === "custom" && !roles.some(r => r.id === form.customRoleId)) { setError("Pick which custom role this account gets. Create roles on the Roles page."); return; }
    const needsProfile = formRole === "teacher" || (formRole !== "teacher" && form.alsoTeacher);
    if (needsProfile && (!form.instruments || form.instruments.length === 0)) {
      setError("Select at least one instrument."); return;
    }

    // Check email not already active or pending
    const emailTaken = [...users, ...invites].some(u => u.email?.toLowerCase() === email);
    if (emailTaken && !transferTarget) { setError("An account with this email already exists."); return; }

    setSaving(true);
    try {
      let teacherId = null;

      if (needsProfile) {
        // Reuse the existing teacher profile on transfer, otherwise create one (admins can have one too: "Also a teacher")
        teacherId = await actions.saveTeacher(transferTarget?.teacherId ?? null, {
          name, instruments: form.instruments, commissionPct: form.commissionPct,
        });
      }

      // Write invite to Firestore (no Firebase Auth account created)
      await addDoc(collection(db, "invites"), {
        email, displayName: name,
        role:      formRole,
        ...(formRole === "custom" ? { customRoleId: form.customRoleId } : {}),
        teacherId,
        createdAt: serverTimestamp(),
        createdBy: currentUser.uid,
      });

      // If transfer: delete old account
      if (transferTarget) {
        if (transferTarget._type === "user") {
          await deleteDoc(doc(db, "users", transferTarget.id));
        } else {
          await deleteDoc(doc(db, "invites", transferTarget.id));
        }
        setSuccess(`Transfer complete. Invite sent to ${email}. They sign in with Google using their new Gmail — the old account has been removed.`);
        setTransferTarget(null);
      } else {
        setSuccess(`Invite created for ${email}. They sign in with Google using that Gmail to activate their account.`);
      }

      setForm(blankForRole(formRole));
      setDirty?.(false);
    } catch (err) {
      setError(err.message);
    }
    setSaving(false);
  }

  // A Teacher-role account only counts as a teacher (pickers, Payroll) if its teacherId points at a real profile
  const hasProfile = id => !!id && teachers.some(t => t.id === id);

  async function saveEdit() {
    if (editModal._type === "teacher_profile") {
      try {
        await actions.saveTeacher(editModal.id, { name: editForm.displayName, instruments: editForm.instruments ?? [], commissionPct: editForm.commissionPct });
      } catch (err) { setError(err.message); return; }
      setEditModal(null);
      setDirty?.(false);
      return;
    }
    const isInvite = editModal._type === "invite";
    const ref = isInvite
      ? doc(db, "invites", editModal.id)
      : doc(db, "users",   editModal.id);
    // Anyone with the Teacher role must have a teacher profile, or they never appear in teacher pickers / payroll.
    let teacherId = editForm.teacherId || null;
    // An admin/sysadmin keeps a teacher profile only while "Also a teacher" is ticked
    const alsoTeacher = editForm.role !== "custom" && (editForm.role === "teacher" || (editForm.alsoTeacher ?? hasProfile(teacherId)));
    if (!alsoTeacher) teacherId = null;
    if (alsoTeacher && !hasProfile(teacherId)) {
      if (!editForm.instruments?.length) { setError("Select at least one instrument for this teacher."); return; }
      try {
        teacherId = await actions.saveTeacher(null, {
          name: editForm.displayName, instruments: editForm.instruments, commissionPct: editForm.commissionPct ?? 60,
        });
      } catch (err) { setError(err.message); return; }
    }
    if (editForm.role === "custom" && !roles.some(r => r.id === editForm.customRoleId)) { setError("Pick which custom role this account gets."); return; }
    await updateDoc(ref, {
      displayName: editForm.displayName,
      role:        editForm.role,
      customRoleId: editForm.role === "custom" ? editForm.customRoleId : deleteField(),
      teacherId,
    });
    setError(null);
    setEditModal(null);
    setDirty?.(false);
  }

  async function deleteAccount() {
    if (deleteModal._type === "teacher_profile") {
      try { await actions.removeTeacher(deleteModal.id); } catch (err) { setError(err.message); }
      setDeleteModal(null);
      return;
    }
    const isInvite = deleteModal._type === "invite";
    await deleteDoc(doc(db, isInvite ? "invites" : "users", deleteModal.id));
    setDeleteModal(null);
  }

  const counts = users.reduce((acc, u) => { acc[u.role] = (acc[u.role] || 0) + 1; return acc; }, {});

  const studentRows = students.map(s => ({
    id: s.id, _type: "student",
    displayName: s.name, email: null, role: "student",
    enrolmentSummary: enrolments
      .filter(e => e.studentId === s.id && (e.status !== "stopped"))
      .map(e => `${e.instrument ?? "—"} · ${e.grade}`).join("  /  "),
  }));

  const teacherRows = teachers.map(t => ({
    id: t.id, _type: "teacher_profile",
    displayName: t.name, email: null, role: "teacher",
    instruments: t.instruments, commissionPct: t.commissionPct,
  }));

  // Merge: firebase users with teacher role already show their linked profile via teacherId;
  // show unlinked teacher profiles as separate rows.
  const linkedTeacherIds = new Set([...users, ...invites].map(u => u.teacherId).filter(Boolean));
  const unlinkedTeacherRows = teacherRows.filter(t => !linkedTeacherIds.has(t.id));

  const allRows = [...users, ...invites, ...studentRows, ...unlinkedTeacherRows]
    .sort((a, b) => (a.displayName || "").localeCompare(b.displayName || ""));

  const FILTERS = [
    { key: "all",      label: "All",      count: allRows.length },
    { key: "student",  label: "Students", count: allRows.filter(e => e._type === "student").length },
    { key: "teacher",  label: "Teachers", count: allRows.filter(e => e.role === "teacher" || e._type === "teacher_profile").length },
    { key: "admin",    label: "Admins",   count: allRows.filter(e => e.role === "admin").length },
    { key: "sysadmin", label: "Sysadmin", count: allRows.filter(e => e.role === "sysadmin").length },
    { key: "pending",  label: "Pending",  count: invites.length },
  ];

  const displayedRows = allRows
    .filter(e => {
      if (roleFilter === "student")  return e._type === "student";
      if (roleFilter === "teacher")  return e.role === "teacher" || e._type === "teacher_profile";
      if (roleFilter === "admin")    return e.role === "admin";
      if (roleFilter === "sysadmin") return e.role === "sysadmin";
      if (roleFilter === "pending")  return e._type === "invite";
      return true;
    })
    .filter(e => {
      if (!search.trim()) return true;
      const q = search.toLowerCase();
      return (e.displayName ?? "").toLowerCase().includes(q) || (e.email ?? "").toLowerCase().includes(q);
    });

  const isAdminOrSys = formRole === "admin" || formRole === "sysadmin";
  const roleSelect = (value, onChange) => (
    <>
      <Sel T={T} label="Custom role" value={value ?? ""} onChange={e => onChange(e.target.value)}>
        <option value="">— Select role —</option>
        {roles.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}
      </Sel>
      {roles.length === 0 && <div style={{ fontSize: 11, color: "#fbbf24" }}>No custom roles yet — create one on the Roles page first.</div>}
    </>
  );

  // Instrument chips + default commission, shared by the "Also a teacher" sections
  const teacherFields = (st, setSt) => (
    <>
      <div style={{ fontSize: 11, color: T.muted, textTransform: "uppercase", letterSpacing: "0.06em" }}>Instruments taught (creates their teacher profile)</div>
      <div style={{ display: "flex", gap: 7, flexWrap: "wrap" }}>
        {instruments.map(inst => {
          const active = st.instruments?.includes(inst);
          return (
            <button key={inst} type="button" onClick={() => {
              setDirty?.(true);
              setSt(f => ({ ...f, instruments: f.instruments?.includes(inst) ? f.instruments.filter(i => i !== inst) : [...(f.instruments ?? []), inst] }));
            }} style={{
              padding: "5px 12px", borderRadius: 7, border: "none", cursor: "pointer", fontFamily: "inherit", fontSize: 12, fontWeight: 600,
              background: active ? T.accent + "22" : T.dim, color: active ? T.accent : T.muted, outline: active ? `1px solid ${T.accent}55` : "none",
            }}>{inst}</button>
          );
        })}
      </div>
      <Inp T={T} label="Default Commission % (0–100)" type="number" min={0} max={100} value={st.commissionPct ?? 60}
        onChange={e => { setDirty?.(true); setSt(f => ({ ...f, commissionPct: e.target.value })); }} />
    </>
  );
  const alsoTeacherBox = (checked, onChange) => (
    <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, color: T.text, cursor: "pointer" }}>
      <input type="checkbox" checked={checked} onChange={e => { setDirty?.(true); onChange(e.target.checked); }} />
      Also a teacher <span style={{ fontSize: 11, color: T.muted }}>— still an admin; appears in teacher lists and Payroll</span>
    </label>
  );
  const fieldRow = { display: "flex", gap: 11, flexDirection: isMobile ? "column" : "row" };

  // Shared by the desktop table and the mobile card list
  const rowInfo = entry => {
    const isPending = entry._type === "invite", isStudent = entry._type === "student", isTeacherProfile = entry._type === "teacher_profile";
    let emailCell = entry.email ?? "—";
    if (isStudent)        emailCell = entry.enrolmentSummary || "No active enrolment";
    if (isTeacherProfile) emailCell = `${entry.instruments?.join(", ") ?? "—"} · ${entry.commissionPct}% comm`;
    const own = entry.role !== "teacher" && !isStudent && !isTeacherProfile && teachers.find(t => t.id === entry.teacherId);
    if (own) emailCell = `${emailCell} · also teaches ${own.instruments?.join(", ") || "—"}`;
    return { isPending, isStudent, isTeacherProfile, emailCell, rc: ROLE_COLOR[entry.role] ?? { color: T.muted, bg: T.dim } };
  };
  const rowAvatar = (entry, { isPending, isStudent, isTeacherProfile }) =>
    !isPending && !isStudent && !isTeacherProfile && entry.photoURL
      ? <img src={entry.photoURL} alt="" style={{ width: 30, height: 30, borderRadius: "50%", flexShrink: 0 }} />
      : <Avatar name={entry.displayName || entry.email || "?"} size={30} />;
  const rowStatus = ({ isPending, isStudent, isTeacherProfile }) => isStudent
    ? <Badge label="Enrolled" color="#4ade80" bg="#052e16" />
    : isTeacherProfile ? <Badge label="Profile Only" color="#60a5fa" bg="#60a5fa18" />
    : isPending ? <Badge label="Pending Sign-in" color="#94a3b8" bg="#1e293b" />
    : <Badge label="Active" color="#4ade80" bg="#052e16" />;
  const rowNoProfile = entry => entry.role === "teacher" && entry._type !== "teacher_profile" && !hasProfile(entry.teacherId);
  const rowActions = (entry, { isPending, isStudent, isTeacherProfile }) => (
    <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
      {isStudent
        ? <Btn T={T} variant="ghost" style={{ padding: "4px 9px", fontSize: 11 }} onClick={() => goTo?.("students")}>Manage in Students</Btn>
        : <Btn T={T} variant="ghost" style={{ padding: "4px 9px", fontSize: 11 }}
            onClick={() => { setEditModal(entry); setEditForm({ ...entry }); }}>Edit</Btn>}
      {!isStudent && !isTeacherProfile && (isPending || entry.id !== currentUser.uid) && (
        <Btn T={T} variant="ghost" style={{ padding: "4px 9px", fontSize: 11, color: "#4ade80", borderColor: "#4ade8030" }}
          onClick={() => startTransfer(entry)}>Transfer</Btn>
      )}
      {(isTeacherProfile || isPending || (!isStudent && entry.id !== currentUser.uid)) && (
        <Btn T={T} variant="danger" style={{ padding: "4px 9px", fontSize: 11 }}
          onClick={() => setDeleteModal(entry)}>Delete</Btn>
      )}
    </div>
  );

  return (
    <div>
      <h2 style={{ fontSize: isMobile ? 18 : 24, fontWeight: 700, color: T.text, marginBottom: 18, fontFamily: "'Red Hat Display', 'Plus Jakarta Sans', sans-serif" }}>User Management</h2>

      <div style={isMobile
        ? { display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, marginBottom: 18 }
        : { display: "flex", gap: 12, marginBottom: 22, flexWrap: "wrap" }}>
        <Stat T={T} label="Active Users"    value={users.length} />
        <Stat T={T} label="Students"        value={students.length} color="#4ade80" />
        <Stat T={T} label="Teachers"        value={counts.teacher  ?? 0} color="#60a5fa" />
        <Stat T={T} label="Admins"          value={counts.admin    ?? 0} color="#c084fc" />
        <Stat T={T} label="Sysadmins"       value={counts.sysadmin ?? 0} color={T.accent} />
        <Stat T={T} label="Pending Invites" value={invites.length} color="#94a3b8" />
      </div>

      {/* ── Create / Transfer Account ────────────────────────────────────────── */}
      <Card T={T} spot="users.form" style={{ marginBottom: 22, border: `0.6px solid ${T.border2}`, borderRadius: 12 }} ref={formCardRef}>

        {transferTarget ? (
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", background: "#1a2a1a", border: "1px solid #4ade8040", borderRadius: 10, padding: "10px 14px", marginBottom: 16 }}>
            <div>
              <div style={{ fontSize: 12, fontWeight: 700, color: "#4ade80", marginBottom: 2 }}>Transferring account</div>
              <div style={{ fontSize: 12, color: T.muted }}>
                Info from <strong style={{ color: T.text }}>{transferTarget.displayName || transferTarget.email}</strong> is pre-filled.
                Enter the new Gmail, review everything, then click Create &amp; Transfer. The old account is removed automatically.
              </div>
            </div>
            <button onClick={cancelTransfer}
              style={{ background: "none", border: "none", color: T.muted, fontSize: 16, cursor: "pointer", flexShrink: 0, marginLeft: 14 }}>✕</button>
          </div>
        ) : (
          <SectionTitle T={T}>Create Account</SectionTitle>
        )}

        <div style={{ display: "flex", flexDirection: "column", gap: 13 }}>

          <Sel T={T} data-search="users.role" label="Role" value={formRole} onChange={e => handleRoleChange(e.target.value)} disabled={!!transferTarget}>
            <option value="admin">Admin</option>
            <option value="sysadmin">Sysadmin</option>
            <option value="teacher">Teacher</option>
            <option value="custom">Custom role</option>
          </Sel>

          {/* ── Custom role: name, Gmail and which role ──────────────────────── */}
          {formRole === "custom" && (
            <>
              <div style={fieldRow}>
                <Inp T={T} label="Full Name" value={form.displayName}
                  onChange={e => { markDirty(); setForm(f => ({ ...f, displayName: e.target.value })); }} />
                <Inp T={T} label="Gmail Address" type="email" value={form.email}
                  onChange={e => { markDirty(); setError(null); setForm(f => ({ ...f, email: e.target.value })); }} />
              </div>
              {roleSelect(form.customRoleId, v => { markDirty(); setForm(f => ({ ...f, customRoleId: v })); })}
            </>
          )}

          {/* ── Admin / Sysadmin ─────────────────────────────────────────────── */}
          {isAdminOrSys && (
            <>
              <div style={fieldRow}>
                <Inp T={T} label="Full Name" value={form.displayName}
                  onChange={e => { markDirty(); setForm(f => ({ ...f, displayName: e.target.value })); }} />
                <div style={{ flex: 1 }}>
                  <Inp T={T} label="Gmail Address" type="email" value={form.email}
                    style={transferTarget ? { border: `1px solid ${T.accent}` } : {}}
                    onChange={e => { markDirty(); setError(null); setForm(f => ({ ...f, email: e.target.value })); }} />
                  {transferTarget && <div style={{ fontSize: 11, color: T.accent, marginTop: 4 }}>Enter the new Gmail address above</div>}
                </div>
              </div>
              {form.email && !form.email.toLowerCase().includes("@gmail.com") && (
                <div style={{ fontSize: 11, color: "#fbbf24", background: "#451a0340", borderRadius: 7, padding: "7px 11px" }}>
                  Note: not a @gmail.com address — Google Sign-In requires a Gmail account.
                </div>
              )}
              {alsoTeacherBox(!!form.alsoTeacher, v => setForm(f => ({ ...f, alsoTeacher: v })))}
              {form.alsoTeacher && teacherFields(form, setForm)}
            </>
          )}

          {/* ── Teacher ──────────────────────────────────────────────────────── */}
          {formRole === "teacher" && (
            <>
              <div style={fieldRow}>
                <Inp T={T} label="Full Name" value={form.displayName}
                  onChange={e => { markDirty(); setForm(f => ({ ...f, displayName: e.target.value })); }} />
                <div style={{ flex: 1 }}>
                  <Inp T={T} label="Gmail Address" type="email" value={form.email}
                    style={transferTarget ? { border: `1px solid ${T.accent}` } : {}}
                    onChange={e => { markDirty(); setError(null); setForm(f => ({ ...f, email: e.target.value })); }} />
                  {transferTarget && <div style={{ fontSize: 11, color: T.accent, marginTop: 4 }}>Enter the new Gmail address above</div>}
                </div>
              </div>
              {form.email && !form.email.toLowerCase().includes("@gmail.com") && (
                <div style={{ fontSize: 11, color: "#fbbf24", background: "#451a0340", borderRadius: 7, padding: "7px 11px" }}>
                  Note: not a @gmail.com address — Google Sign-In requires a Gmail account.
                </div>
              )}
              <div>
                <div style={{ fontSize: 11, color: T.muted, textTransform: "uppercase", letterSpacing: "0.06em", marginBottom: 8 }}>
                  Instruments (select all that apply)
                </div>
                <div style={{ display: "flex", gap: 7, flexWrap: "wrap" }}>
                  {instruments.map(inst => {
                    const active = form.instruments?.includes(inst);
                    return (
                      <button key={inst} onClick={() => toggleInstrument(inst)}
                        style={{
                          padding: "5px 12px", borderRadius: 7, border: "none", cursor: "pointer",
                          fontFamily: "inherit", fontSize: 12, fontWeight: 600,
                          background: active ? T.accent + "22" : T.dim,
                          color: active ? T.accent : T.muted,
                          outline: active ? `1px solid ${T.accent}55` : "none",
                        }}>{inst}</button>
                    );
                  })}
                </div>
              </div>
              <Inp T={T} label="Commission %" type="number" min={0} max={100}
                value={form.commissionPct}
                onChange={e => { markDirty(); setForm(f => ({ ...f, commissionPct: e.target.value })); }} />
            </>
          )}

          {formRole === "teacher" && instruments.length === 0 && (
            <div style={{ fontSize: 11, color: "#fbbf24" }}>No instruments exist yet — add them on the Grades & Fees page first.</div>
          )}
          <div style={{ fontSize: 11, color: T.muted }}>
            Students are registered on the Students page (name, instrument, teacher, class time and deposit), not here.
          </div>

          {error   && <ShakeBox shake={errShake} style={{ fontSize: 12, color: "#f87171" }}>{error}</ShakeBox>}
          {success && <div style={{ fontSize: 12, color: "#4ade80", lineHeight: 1.6 }}>{success}</div>}

          <div style={{ display: "flex", gap: 9 }}>
            <Btn T={T} data-search="users.invite" onClick={createAccount} style={{ background: "#CB3CFF", color: "#fff", borderRadius: 4, padding: "8px 16px", fontSize: 12, fontWeight: 500, border: "none" }}>
              {saving ? "Saving…" : transferTarget ? "Create & Transfer" : "Create Invite"}
            </Btn>
            {transferTarget && <Btn T={T} variant="ghost" onClick={cancelTransfer}>Cancel Transfer</Btn>}
          </div>
        </div>
      </Card>

      {allRows.some(rowNoProfile) && (
        <div style={{ fontSize: 12, color: "#FDB52A", background: "#FDB52A14", border: "0.6px solid #FDB52A55", borderRadius: 6, padding: "8px 11px", lineHeight: 1.6, marginBottom: 12 }}>
          {allRows.filter(rowNoProfile).length} teacher account(s) have no teacher profile, so they don't appear in Payroll or when registering students.
          Click <strong>Edit</strong> on them, pick their instruments and save to create the profile.
        </div>
      )}

      {/* ── Filter bar ──────────────────────────────────────────────────────── */}
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 10, flexWrap: "wrap" }}>
        <div style={{ display: "flex", gap: 5, flexWrap: "wrap", flex: 1 }}>
          {FILTERS.map(f => <FilterChip key={f.key} T={T} label={f.label} count={f.count} active={roleFilter === f.key} onClick={() => setRoleFilter(f.key)} />)}
        </div>
        <div style={{ position: "relative", width: isMobile ? "100%" : "auto" }}>
          <span style={{ position: "absolute", left: 10, top: "50%", transform: "translateY(-50%)", fontSize: 13, pointerEvents: "none", color: T.muted }}>🔍</span>
          <input data-search="users.search" value={search} onChange={e => setSearch(e.target.value)} placeholder="Search name or email…"
            style={{ background: T.input, border: `0.6px solid ${T.border2}`, borderRadius: 6, color: T.text, padding: "7px 12px 7px 32px", fontSize: isMobile ? 16 : 12, outline: "none", fontFamily: "inherit", width: isMobile ? "100%" : 200, boxSizing: "border-box" }} />
        </div>
      </div>

      {/* ── Users + Invites: table on desktop, cards on mobile ───────────────── */}
      {isMobile ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          {displayedRows.map(entry => {
            const info = rowInfo(entry);
            const isTransferSource = transferTarget?.id === entry.id;
            return (
              <Card key={`${entry._type}-${entry.id}`} T={T}
                style={{ padding: 12, border: `0.6px solid ${isTransferSource ? "#4ade8060" : T.border2}`, borderRadius: 10, background: isTransferSource ? "#4ade8010" : undefined }}>
                <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 8 }}>
                  {rowAvatar(entry, info)}
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ fontSize: 13, color: T.text, fontWeight: 600, overflowWrap: "anywhere" }}>{entry.displayName}</div>
                    <div style={{ fontSize: 11, color: T.muted, overflowWrap: "anywhere" }}>{info.emailCell}</div>
                  </div>
                </div>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center", marginBottom: 10 }}>
                  <Badge label={entry.role === "custom" ? (roles.find(r => r.id === entry.customRoleId)?.name ?? "custom") : entry.role} color={info.rc.color} bg={info.rc.bg} />
                  {rowStatus(info)}
                  {rowNoProfile(entry) && <Badge label="No teacher profile" color="#FF5A65" bg="rgba(255,90,101,0.15)" />}
                </div>
                {rowActions(entry, info)}
              </Card>
            );
          })}
          {allRows.length === 0 && <div style={{ padding: "20px 14px", textAlign: "center", color: T.muted, fontSize: 13 }}>No users yet.</div>}
        </div>
      ) : (
      <Card T={T} spot="users.table" style={{ padding: 0, overflow: "hidden", border: `0.6px solid ${T.border2}`, borderRadius: 12 }}>
        <table style={{ width: "100%", borderCollapse: "collapse" }}>
          <THead T={T} cols={["User", "Email / Details", "Role", "Status", "Actions"]} />
          <tbody>
            {displayedRows.map((entry) => {
              const info = rowInfo(entry);
              const isTransferSource = transferTarget?.id === entry.id;

              return (
                <tr key={`${entry._type}-${entry.id}`}
                  onPointerEnter={e => { if (e.pointerType === "mouse" && !isTransferSource) e.currentTarget.style.background = T.hover; }}
                  onMouseLeave={e => { e.currentTarget.style.background = isTransferSource ? "#4ade8010" : "transparent"; }}
                  style={{
                    borderBottom: `0.6px solid ${T.border}`,
                    background: isTransferSource ? "#4ade8010" : "transparent",
                  }}>
                  <td style={{ padding: "11px 14px" }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 9 }}>
                      {rowAvatar(entry, info)}
                      <span style={{ fontSize: 12, color: T.text, fontWeight: 500 }}>{entry.displayName}</span>
                    </div>
                  </td>
                  <td style={{ padding: "11px 14px", fontSize: 12, color: T.muted }}>{info.emailCell}</td>
                  <td style={{ padding: "11px 14px" }}>
                    <Badge label={entry.role === "custom" ? (roles.find(r => r.id === entry.customRoleId)?.name ?? "custom") : entry.role} color={info.rc.color} bg={info.rc.bg} />
                  </td>
                  <td style={{ padding: "11px 14px" }}>{rowStatus(info)}{rowNoProfile(entry) && <div style={{ marginTop: 4 }}><Badge label="No teacher profile" color="#FF5A65" bg="rgba(255,90,101,0.15)" /></div>}</td>
                  <td style={{ padding: "11px 14px" }}>{rowActions(entry, info)}</td>
                </tr>
              );
            })}
            {allRows.length === 0 && (
              <tr><td colSpan={6} style={{ padding: "20px 14px", textAlign: "center", color: T.muted, fontSize: 13 }}>No users yet.</td></tr>
            )}
          </tbody>
        </table>
      </Card>
      )}

      {/* ── Transfer confirm modal ───────────────────────────────────────────── */}
      {transferConfirm && (
        <Modal T={T} title="Transfer Account" onClose={() => setTransferConfirm(null)}>
          <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
            <div style={{ background: T.panel2, border: `0.6px solid ${T.border2}`, borderRadius: 10, padding: "13px 16px" }}>
              <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 10 }}>
                <Avatar name={transferConfirm.displayName || transferConfirm.email || "?"} size={34} />
                <div>
                  <div style={{ fontSize: 14, fontWeight: 600, color: T.text }}>{transferConfirm.displayName}</div>
                  <div style={{ fontSize: 12, color: T.muted }}>{transferConfirm.email}</div>
                </div>
                <Badge label={transferConfirm.role} color={ROLE_COLOR[transferConfirm.role]?.color} bg={ROLE_COLOR[transferConfirm.role]?.bg} />
              </div>
              <div style={{ fontSize: 12, color: T.muted, lineHeight: 1.6 }}>
                Their info will be pre-filled. Enter the new Gmail address, review everything, then click Create &amp; Transfer.
                The old account is removed automatically once the invite is created.
              </div>
            </div>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 9 }}>
              <Btn T={T} variant="ghost" onClick={() => setTransferConfirm(null)}>Cancel</Btn>
              <Btn T={T} onClick={() => confirmTransfer(transferConfirm)}>Continue to Form</Btn>
            </div>
          </div>
        </Modal>
      )}

      {/* ── Edit modal ───────────────────────────────────────────────────────── */}
      {editModal && editModal._type === "teacher_profile" && (
        <Modal T={T} title="Edit Teacher" onClose={() => { setEditModal(null); setDirty?.(false); }}>
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <Inp T={T} label="Full Name" value={editForm.displayName ?? ""}
              onChange={e => { setDirty?.(true); setEditForm(f => ({ ...f, displayName: e.target.value })); }} />
            <div>
              <div style={{ fontSize: 11, color: T.muted, textTransform: "uppercase", letterSpacing: "0.06em", marginBottom: 8 }}>Instruments</div>
              <div style={{ display: "flex", gap: 7, flexWrap: "wrap" }}>
                {instruments.map(inst => {
                  const active = editForm.instruments?.includes(inst);
                  return (
                    <button key={inst} onClick={() => {
                      setDirty?.(true);
                      setEditForm(f => {
                        const has = f.instruments?.includes(inst);
                        return { ...f, instruments: has ? f.instruments.filter(i => i !== inst) : [...(f.instruments ?? []), inst] };
                      });
                    }} style={{
                      padding: "5px 12px", borderRadius: 7, border: "none", cursor: "pointer",
                      fontFamily: "inherit", fontSize: 12, fontWeight: 600,
                      background: active ? T.accent + "22" : T.dim,
                      color: active ? T.accent : T.muted,
                      outline: active ? `1px solid ${T.accent}55` : "none",
                    }}>{inst}</button>
                  );
                })}
              </div>
            </div>
            <Inp T={T} label="Default Commission % (0–100)" type="number" min={0} max={100}
              value={editForm.commissionPct ?? 60}
              onChange={e => { setDirty?.(true); setEditForm(f => ({ ...f, commissionPct: e.target.value })); }} />
            {error && <ShakeBox shake={errShake} style={{ fontSize: 12, color: "#f87171" }}>{error}</ShakeBox>}
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 9 }}>
              <Btn T={T} variant="ghost" onClick={() => { setEditModal(null); setDirty?.(false); }}>Cancel</Btn>
              <Btn T={T} onClick={saveEdit}>Save Changes</Btn>
            </div>
          </div>
        </Modal>
      )}

      {editModal && editModal._type !== "student" && editModal._type !== "teacher_profile" && (
        <Modal T={T} title={editModal._type === "invite" ? "Edit Invite" : "Edit User"} onClose={() => { setEditModal(null); setDirty?.(false); }}>
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <Inp T={T} label="Display Name" value={editForm.displayName ?? ""}
              onChange={e => { setDirty?.(true); setEditForm(f => ({ ...f, displayName: e.target.value })); }} />
            {editModal._type === "invite" && (
              <Inp T={T} label="Gmail Address" type="email" value={editForm.email ?? ""}
                onChange={e => { setDirty?.(true); setEditForm(f => ({ ...f, email: e.target.value })); }} />
            )}
            <Sel T={T} label="Role" value={editForm.role ?? "teacher"}
              onChange={e => { setDirty?.(true); setEditForm(f => ({ ...f, role: e.target.value })); }}>
              <option value="teacher">Teacher</option>
              <option value="admin">Admin</option>
              <option value="sysadmin">Sysadmin</option>
              <option value="custom">Custom role</option>
            </Sel>
            {editForm.role === "custom" && roleSelect(editForm.customRoleId, v => { setDirty?.(true); setEditForm(f => ({ ...f, customRoleId: v })); })}
            {editForm.role !== "teacher" && editForm.role !== "custom" && (() => {
              const linked = hasProfile(editForm.teacherId);
              const also = editForm.alsoTeacher ?? linked;
              return (
                <>
                  {alsoTeacherBox(also, v => setEditForm(f => ({ ...f, alsoTeacher: v })))}
                  {also && !linked && teacherFields(editForm, setEditForm)}
                  {also && linked && <div style={{ fontSize: 11, color: T.muted }}>Teacher profile linked. Edit its instruments and commission from the teacher's own row.</div>}
                  {!also && linked && <div style={{ fontSize: 11, color: "#fbbf24" }}>Saving unlinks the teacher profile. The profile and its students stay; remove it from the list if it's no longer needed.</div>}
                </>
              );
            })()}
            {editForm.role === "teacher" && !hasProfile(editForm.teacherId) && (
              <>
                <div style={{ fontSize: 11, color: T.muted, textTransform: "uppercase", letterSpacing: "0.06em" }}>Instruments (creates their teacher profile)</div>
                <div style={{ display: "flex", gap: 7, flexWrap: "wrap" }}>
                  {instruments.map(inst => {
                    const active = editForm.instruments?.includes(inst);
                    return (
                      <button key={inst} onClick={() => {
                        setDirty?.(true);
                        setEditForm(f => ({ ...f, instruments: f.instruments?.includes(inst) ? f.instruments.filter(i => i !== inst) : [...(f.instruments ?? []), inst] }));
                      }} style={{
                        padding: "5px 12px", borderRadius: 7, border: "none", cursor: "pointer", fontFamily: "inherit", fontSize: 12, fontWeight: 600,
                        background: active ? T.accent + "22" : T.dim, color: active ? T.accent : T.muted, outline: active ? `1px solid ${T.accent}55` : "none",
                      }}>{inst}</button>
                    );
                  })}
                </div>
                <Inp T={T} label="Default Commission % (0–100)" type="number" min={0} max={100} value={editForm.commissionPct ?? 60}
                  onChange={e => { setDirty?.(true); setEditForm(f => ({ ...f, commissionPct: e.target.value })); }} />
              </>
            )}
            {error && <ShakeBox shake={errShake} style={{ fontSize: 12, color: "#f87171" }}>{error}</ShakeBox>}
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 9 }}>
              <Btn T={T} variant="ghost" onClick={() => { setEditModal(null); setDirty?.(false); }}>Cancel</Btn>
              <Btn T={T} onClick={saveEdit}>Save Changes</Btn>
            </div>
          </div>
        </Modal>
      )}

      {/* ── Delete modal ─────────────────────────────────────────────────────── */}
      {deleteModal && (
        <Modal T={T}
          title={
            deleteModal._type === "invite"          ? "Cancel Invite"   :
            deleteModal._type === "student"         ? "Remove Student"  :
            deleteModal._type === "teacher_profile" ? "Remove Teacher"  : "Delete Account"
          }
          onClose={() => setDeleteModal(null)}>
          <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
            <div style={{ background: "#2d0a0a", border: "1px solid #f8717140", borderRadius: 10, padding: "13px 16px" }}>
              <div style={{ fontSize: 13, color: "#f87171", fontWeight: 600, marginBottom: 6 }}>
                {deleteModal._type === "invite"          ? "This will cancel the pending invite."          :
                 deleteModal._type === "student"         ? "This will permanently remove this student."    :
                 deleteModal._type === "teacher_profile" ? "This will permanently remove this teacher."    :
                                                          "This will permanently remove their access."}
              </div>
              <div style={{ fontSize: 12, color: T.muted, lineHeight: 1.6 }}>
                <strong style={{ color: T.text }}>{deleteModal.displayName || deleteModal.email}</strong>
                {deleteModal._type === "invite"          ? " will no longer be able to activate their account by signing in."  :
                 deleteModal._type === "student"         ? " will be removed from all schedules and payroll."                  :
                 deleteModal._type === "teacher_profile" ? " will be removed from payroll. Their students will need reassigning." :
                                                          " will be immediately locked out of StudioOS. Their Google account is not affected."}
              </div>
            </div>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 9 }}>
              <Btn T={T} variant="ghost" onClick={() => setDeleteModal(null)}>Cancel</Btn>
              <Btn T={T} variant="danger" onClick={deleteAccount}>
                {deleteModal._type === "invite"          ? "Cancel Invite"  :
                 deleteModal._type === "student"         ? "Remove Student" :
                 deleteModal._type === "teacher_profile" ? "Remove Teacher" : "Delete Account"}
              </Btn>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

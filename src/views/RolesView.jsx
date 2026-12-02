import { useState, useEffect } from "react";
import { collection, onSnapshot, addDoc, updateDoc, deleteDoc, doc, serverTimestamp } from "firebase/firestore";
import { db } from "../firebase.js";
import { Card, Btn, Badge, Modal, Inp, Sel, ShakeBox } from "../components/UI.jsx";
import { useShakeError } from "../hooks/useShakeError.js";
import { ASSIGNABLE_PAGES, cleanPermissions, validateRole, roleUsage } from "../domain/roles.js";

const errBox = { fontSize: 12, color: "#FF5A65", background: "rgba(255,90,101,0.08)", border: "0.6px solid rgba(255,90,101,0.35)", borderRadius: 6, padding: "7px 10px" };
const LEVEL_LABEL = { none: "No access", view: "View only", manage: "View & manage" };

/**
 * Sysadmin: create custom roles. A role is a name plus, for each page it may use, none / view / manage.
 * Accounts are given a role from User Mgmt → Role → "Custom role". Teacher / admin / sysadmin are fixed.
 */
export default function RolesView({ roles = [], log, T, isMobile, setDirty }) {
  const [users,   setUsers]   = useState([]);
  const [invites, setInvites] = useState([]);
  const [modal,   setModal]   = useState(null);   // "add" | role
  const [form,    setForm]    = useState({ name: "", permissions: {} });
  const [removing, setRemoving] = useState(null);
  const [error, setError, errShake] = useShakeError();
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const u = onSnapshot(collection(db, "users"),   s => setUsers(s.docs.map(d => ({ id: d.id, ...d.data() }))), () => {});
    const i = onSnapshot(collection(db, "invites"), s => setInvites(s.docs.map(d => ({ id: d.id, ...d.data() }))), () => {});
    return () => { u(); i(); };
  }, []);

  const open = r => {
    setError(null);
    setForm(r === "add" ? { name: "", permissions: {} } : { name: r.name, permissions: cleanPermissions(r.permissions) });
    setModal(r);
  };
  const close = () => { setModal(null); setDirty?.(false); };
  const setLevel = (page, level) => { setDirty?.(true); setForm(f => ({ ...f, permissions: cleanPermissions({ ...f.permissions, [page]: level }) })); };

  async function save() {
    const editing = modal !== "add" ? modal : null;
    const errors = validateRole(form, roles, editing?.id);
    if (errors.length) { setError(errors.join(" ")); return; }
    setBusy(true);
    try {
      const data = { name: form.name.trim(), permissions: cleanPermissions(form.permissions) };
      if (editing) await updateDoc(doc(db, "roles", editing.id), data);
      else await addDoc(collection(db, "roles"), { ...data, createdAt: serverTimestamp() });
      await log?.({ type: "settings", action: editing ? "update" : "create", summary: `${editing ? "Updated" : "Created"} role "${data.name}"`, entity: { kind: "role", id: editing?.id ?? data.name }, meta: data.permissions });
      close();
    } catch (e) { setError(e.message); }
    setBusy(false);
  }

  async function remove() {
    setBusy(true);
    try {
      await deleteDoc(doc(db, "roles", removing.id));
      await log?.({ type: "settings", action: "delete", summary: `Deleted role "${removing.name}"`, entity: { kind: "role", id: removing.id } });
      setRemoving(null);
    } catch (e) { setError(e.message); }
    setBusy(false);
  }

  const usageOf = r => roleUsage(r.id, users, invites);
  const removeUsers = removing ? usageOf(removing) : [];

  return (
    <div>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 10, marginBottom: 6 }}>
        <h2 style={{ fontFamily: "'Red Hat Display', 'Plus Jakarta Sans', sans-serif", fontSize: isMobile ? 20 : 24, fontWeight: 700, color: T.text }}>Roles</h2>
        <Btn T={T} onClick={() => open("add")}>+ New Role</Btn>
      </div>
      <p style={{ fontSize: 12, color: T.muted, marginBottom: 16, maxWidth: 640 }}>
        Make a role for someone who should only see and manage certain pages (for example marketing). Then pick it under
        User Mgmt → Role → Custom role. Teacher, Admin and Sysadmin are built in and can't be changed here.
      </p>

      {roles.length === 0 && <Card T={T}><div style={{ fontSize: 12, color: T.muted }}>No custom roles yet.</div></Card>}
      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        {roles.map(r => {
          const perms = cleanPermissions(r.permissions);
          const n = usageOf(r).length;
          return (
            <Card key={r.id} T={T}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", flexWrap: "wrap", gap: 10 }}>
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 14, fontWeight: 600, color: T.text }}>{r.name}</div>
                  <div style={{ fontSize: 11, color: T.muted, margin: "3px 0 8px" }}>{n === 0 ? "No accounts yet" : `${n} account${n === 1 ? "" : "s"}`}</div>
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                    {ASSIGNABLE_PAGES.filter(p => perms[p.id]).map(p => (
                      <Badge key={p.id} label={`${p.label} · ${perms[p.id] === "manage" ? "manage" : "view"}`} color={perms[p.id] === "manage" ? "#14CA74" : T.accent} bg={(perms[p.id] === "manage" ? "#14CA74" : T.accent) + "22"} />
                    ))}
                  </div>
                </div>
                <div style={{ display: "flex", gap: 6 }}>
                  <Btn T={T} variant="ghost" style={{ padding: "4px 10px", fontSize: 11 }} onClick={() => open(r)}>Edit</Btn>
                  <Btn T={T} variant="danger" style={{ padding: "4px 10px", fontSize: 11 }} onClick={() => { setError(null); setRemoving(r); }}>Delete</Btn>
                </div>
              </div>
            </Card>
          );
        })}
      </div>

      {modal && (
        <Modal T={T} title={modal === "add" ? "New Role" : `Edit — ${modal.name}`} width={480} onClose={close}>
          <div style={{ display: "flex", flexDirection: "column", gap: 13 }}>
            <Inp T={T} label="Role name" placeholder="e.g. Marketing" value={form.name} onChange={e => { setDirty?.(true); setForm(f => ({ ...f, name: e.target.value })); }} />
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              {ASSIGNABLE_PAGES.map(p => (
                <div key={p.id} style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
                  <div style={{ flex: "1 1 180px", minWidth: 0 }}>
                    <div style={{ fontSize: 13, fontWeight: 600, color: T.text }}>{p.label}</div>
                    <div style={{ fontSize: 11, color: T.muted }}>{p.hint}</div>
                  </div>
                  <div style={{ width: 150 }}>
                    <Sel T={T} value={form.permissions[p.id] ?? "none"} onChange={e => setLevel(p.id, e.target.value)}>
                      {["none", ...p.levels].map(k => <option key={k} value={k}>{LEVEL_LABEL[k]}</option>)}
                    </Sel>
                  </div>
                </div>
              ))}
            </div>
            <div style={{ fontSize: 11, color: T.muted }}>Only the pages listed here can be given to a custom role. Everything else stays hidden and is blocked by the database rules.</div>
            {error && <ShakeBox shake={errShake} style={errBox}>{error}</ShakeBox>}
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 9 }}>
              <Btn T={T} variant="ghost" onClick={close} disabled={busy}>Cancel</Btn>
              <Btn T={T} onClick={save} disabled={busy}>{busy ? "Saving…" : "Save Role"}</Btn>
            </div>
          </div>
        </Modal>
      )}

      {removing && (
        <Modal T={T} title="Delete role" width={420} onClose={() => !busy && setRemoving(null)}>
          <div style={{ display: "flex", flexDirection: "column", gap: 13 }}>
            {removeUsers.length > 0
              ? <div style={errBox}>{removeUsers.length} account(s) still use <strong>{removing.name}</strong>. Change or delete them in User Mgmt first, otherwise they would lose all access.</div>
              : <div style={{ fontSize: 13, color: T.text }}>Delete the role <strong>{removing.name}</strong>? This cannot be undone.</div>}
            {error && <ShakeBox shake={errShake} style={errBox}>{error}</ShakeBox>}
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 9 }}>
              <Btn T={T} variant="ghost" onClick={() => setRemoving(null)} disabled={busy}>Cancel</Btn>
              <Btn T={T} variant="danger" onClick={remove} disabled={busy || removeUsers.length > 0}>{busy ? "Deleting…" : "Delete role"}</Btn>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

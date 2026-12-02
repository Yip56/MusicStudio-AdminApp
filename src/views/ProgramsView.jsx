import { useState } from "react";
import { Card, Btn, Modal, Inp, THead, ShakeBox } from "../components/UI.jsx";
import { useShakeError } from "../hooks/useShakeError.js";
import { validateProgram } from "../domain/programs.js";

const errBox = { fontSize: 12, color: "#FF5A65", background: "rgba(255,90,101,0.08)", border: "0.6px solid rgba(255,90,101,0.35)", borderRadius: 6, padding: "8px 11px", lineHeight: 1.6 };
const blank = { name: "", description: "", lessons: "", price: "" };

/**
 * Programs: a fixed number of lessons sold for one lump sum, for new students. Sign a student up from
 * Students → + Program Sign-up; when they've attended all the lessons the admin can continue them as a
 * monthly student or end the program there.
 */
export default function ProgramsView({ programs = [], enrolments = [], actions, T, isMobile, setDirty }) {
  const [modal, setModal] = useState(null);   // "add" | program
  const [form,  setForm]  = useState(blank);
  const [error, setError, errShake] = useShakeError();
  const [busy,  setBusy]  = useState(false);

  const set = (k, v) => { setDirty?.(true); setForm(f => ({ ...f, [k]: v })); };
  const close = () => { setModal(null); setDirty?.(false); };
  const signedUp = p => enrolments.filter(e => e.programId === p.id).length;
  const rows = [...programs].sort((a, b) => a.name.localeCompare(b.name));

  async function save() {
    setError(null);
    const errs = validateProgram(form, programs, modal === "add" ? null : modal.id);
    if (errs.length) { setError(errs.join(" ")); return; }
    setBusy(true);
    try { await actions.saveProgram(modal === "add" ? null : modal.id, form); close(); } catch (e) { setError(e.message); }
    setBusy(false);
  }

  async function remove(p) {
    if (!confirm(`Delete "${p.name}"? Students already signed up keep their program.`)) return;
    try { await actions.removeProgram(p); } catch (e) { setError(e.message); }
  }

  const cell = { padding: "11px 14px", fontSize: 12 };

  return (
    <div>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 18, gap: 10, flexWrap: "wrap" }}>
        <h2 style={{ fontSize: isMobile ? 18 : 24, fontWeight: 700, color: T.text, fontFamily: "'Red Hat Display', 'Plus Jakarta Sans', sans-serif" }}>Programs</h2>
        <Btn T={T} onClick={() => { setError(null); setForm(blank); setModal("add"); }}>+ New Program</Btn>
      </div>
      <p style={{ fontSize: 12, color: T.muted, lineHeight: 1.7, marginBottom: 16, maxWidth: 640 }}>
        A program is a set number of lessons for one lump-sum price, usually for new students. Sign a student up from <strong style={{ color: T.text }}>Students → + Program Sign-up</strong>.
        Only lessons marked Present count. Once they've attended them all, you can continue them as a monthly student or end the program.
        Changing a program's price or lessons doesn't affect students already signed up.
      </p>
      {error && !modal && <ShakeBox shake={errShake} style={{ ...errBox, marginBottom: 14 }}>{error}</ShakeBox>}

      <Card T={T} style={{ padding: 0, overflow: "hidden", border: `0.6px solid ${T.border2}`, borderRadius: 12 }}>
        <div style={{ overflowX: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <THead T={T} cols={["Program", "Description", "Lessons", "Price", "Signed up", ""]} />
            <tbody>
              {rows.map(p => (
                <tr key={p.id} style={{ borderBottom: `0.6px solid ${T.border}` }}>
                  <td style={{ ...cell, color: T.text, fontWeight: 600 }}>{p.name}</td>
                  <td style={{ ...cell, color: T.muted }}>{p.description || "—"}</td>
                  <td style={{ ...cell, color: T.text }}>{p.lessons}</td>
                  <td style={{ ...cell, color: "#4ade80", fontWeight: 600 }}>RM {p.price}</td>
                  <td style={{ ...cell, color: T.muted }}>{signedUp(p)}</td>
                  <td style={cell}>
                    <div style={{ display: "flex", gap: 6 }}>
                      <Btn T={T} variant="ghost" style={{ padding: "4px 9px", fontSize: 11 }} onClick={() => { setError(null); setForm({ ...blank, ...p }); setModal(p); }}>Edit</Btn>
                      <Btn T={T} variant="danger" style={{ padding: "4px 9px", fontSize: 11 }} onClick={() => remove(p)}>Delete</Btn>
                    </div>
                  </td>
                </tr>
              ))}
              {rows.length === 0 && <tr><td colSpan={6} style={{ padding: "20px 14px", textAlign: "center", color: T.muted, fontSize: 13 }}>No programs yet.</td></tr>}
            </tbody>
          </table>
        </div>
      </Card>

      {modal && (
        <Modal T={T} title={modal === "add" ? "New Program" : "Edit Program"} width={460} onClose={close}>
          <div style={{ display: "flex", flexDirection: "column", gap: 13 }}>
            <Inp T={T} label="Program name" value={form.name} placeholder="e.g. 6-lesson starter" onChange={e => set("name", e.target.value)} />
            <Inp T={T} label="Description (optional)" value={form.description} onChange={e => set("description", e.target.value)} />
            <div style={{ display: "flex", gap: 11 }}>
              <Inp T={T} label="Number of lessons" type="number" min={1} value={form.lessons} onChange={e => set("lessons", e.target.value)} />
              <Inp T={T} label="Price (RM, paid once)" type="number" min={0} value={form.price} onChange={e => set("price", e.target.value)} />
            </div>
            {error && <ShakeBox shake={errShake} style={errBox}>{error}</ShakeBox>}
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 9 }}>
              <Btn T={T} variant="ghost" onClick={close}>Cancel</Btn>
              <Btn T={T} disabled={busy} onClick={save}>{modal === "add" ? "Create" : "Save"}</Btn>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

import { useState, useRef, useEffect } from "react";
import { createPortal } from "react-dom";

// Hour + minute pickers; minutes move in 5-minute steps (00, 05, 10 … 55).
// Custom lists (not native <select>) so every list drops down at the same, short size.
const MINUTE_STEPS = Array.from({ length: 12 }, (_, i) => i * 5);
const pad = n => String(n).padStart(2, "0");
const LIST_H = 150;

function Pick({ value, options, onChange, style }) {
  const [rect, setRect] = useState(null); // button position while open
  const btn = useRef(null);
  const list = useRef(null);
  const open = !!rect;

  useEffect(() => {
    if (!open) return;
    list.current?.querySelector("[data-sel]")?.scrollIntoView({ block: "center" });
    const close = e => { if (e.type === "keydown" ? e.key === "Escape" : !list.current?.contains(e.target) && !btn.current?.contains(e.target)) setRect(null); };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    window.addEventListener("resize", () => setRect(null), { once: true });
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", close); };
  }, [open]);

  const toggle = () => {
    if (open) { setRect(null); return; }
    const r = btn.current.getBoundingClientRect();
    setRect({ left: r.left, width: r.width, top: r.bottom + LIST_H > window.innerHeight ? r.top - LIST_H - 2 : r.bottom + 2 });
  };

  return (
    <>
      <button type="button" ref={btn} onClick={toggle} style={{ ...style, flex: 1, minWidth: 0, textAlign: "left", cursor: "pointer" }}>{value}</button>
      {open && createPortal( // body-level: transformed / blurred modal sheets would otherwise offset a fixed list
        <div ref={list} style={{
          position: "fixed", left: rect.left, top: rect.top, width: rect.width, height: LIST_H, overflowY: "auto", zIndex: 1000,
          background: style.background, border: style.border, borderRadius: style.borderRadius, boxShadow: "0 8px 24px rgba(0,0,0,0.35)",
        }}>
          {options.map(o => (
            <div key={o} {...(o === value ? { "data-sel": true } : {})} onClick={() => { onChange(o); setRect(null); }}
              style={{ padding: style.padding, fontSize: style.fontSize, color: o === value ? "#CB3CFF" : style.color, fontWeight: o === value ? 700 : 400, cursor: "pointer" }}
              onMouseEnter={e => { e.currentTarget.style.background = "rgba(203,60,255,0.15)"; }}
              onMouseLeave={e => { e.currentTarget.style.background = "transparent"; }}>{o}</div>
          ))}
        </div>, document.body)}
    </>
  );
}

export default function TimeSelect({ value, onChange, style }) {
  const [h, m] = value.split(":");
  return (
    <div style={{ display: "flex", gap: 3, flex: 1 }}>
      <Pick value={h} options={Array.from({ length: 24 }, (_, i) => pad(i))} onChange={v => onChange(`${v}:${m}`)} style={style} />
      <Pick value={m} options={MINUTE_STEPS.map(pad)} onChange={v => onChange(`${h}:${v}`)} style={style} />
    </div>
  );
}

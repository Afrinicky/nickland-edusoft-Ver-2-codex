// Nickland Edusoft — the icon set, drawn rather than fetched.
// Copyright © 2026 Nickland Sales. All rights reserved.
//
// Every icon here is built from plain Views: rounded rectangles, rings, bars
// and border-trick triangles. That is a deliberate choice over two easier ones.
//
//   Emoji — what the app used — are somebody else's artwork. They differ on
//   Android, iOS and every desktop browser, they carry their own colour, and a
//   navigation bar of them reads as a chat message rather than as a school's
//   system.
//
//   An SVG library would draw these in a tenth of the code, but it is a native
//   dependency, and this project ships one bundle to a phone APK, a desktop
//   installer and a Vercel deploy. A geometric set costs nothing at runtime,
//   renders identically everywhere, and inherits `color` like text does.
//
// Each icon is drawn inside a square of `size`, so a caller only ever sets
// `size` and `color`. Stroke weight scales with the box, so a 16px icon in a
// pill and a 26px icon in the sidebar both look drawn by the same hand.

//
// ── In a browser, real strokes ──────────────────────────────────────────────
//
// That trade was right for the phone and wrong for the browser, where SVG is
// not a dependency at all — it is the platform. Rectangles and border-trick
// triangles cannot join a curve to a corner, so half the set read as blobs: a
// house with its roof slipped off, a chevron in two pieces. A browser now
// draws PATHS, below: one 24-unit grid, one stroke weight, round caps, no
// fills except dots. The phone keeps the drawn set, and both take the same
// names, so no caller knows which one it got.

import React from 'react';
import { View, Platform } from 'react-native';

const S = (size) => Math.max(1.4, Math.round(size / 12));   // stroke weight

function Box({ size, children, style }) {
  return <View style={[{ width: size, height: size }, style]}>{children}</View>;
}

// An absolutely-placed rounded rectangle, in fractions of the box.
function R({ x, y, w, h, size, color, fill, radius = 0.16, opacity = 1, rotate }) {
  const s = S(size);
  return (
    <View
      pointerEvents="none"
      style={{
        position: 'absolute',
        left: x * size, top: y * size, width: w * size, height: h * size,
        borderRadius: radius * size,
        borderWidth: fill ? 0 : s,
        borderColor: color,
        backgroundColor: fill ? color : 'transparent',
        opacity,
        transform: rotate ? [{ rotate: `${rotate}deg` }] : undefined,
      }}
    />
  );
}

// A bar — a filled rectangle whose thickness follows the stroke weight.
function Bar({ x, y, w, size, color, opacity = 1, rotate, thickness }) {
  const s = thickness || S(size);
  return (
    <View
      pointerEvents="none"
      style={{
        position: 'absolute',
        left: x * size, top: y * size, width: w * size, height: s,
        borderRadius: s, backgroundColor: color, opacity,
        transform: rotate ? [{ rotate: `${rotate}deg` }] : undefined,
      }}
    />
  );
}

function Ring({ cx, cy, r, size, color, fill, opacity = 1 }) {
  const s = S(size);
  const d = r * 2 * size;
  return (
    <View
      pointerEvents="none"
      style={{
        position: 'absolute',
        left: (cx - r) * size, top: (cy - r) * size, width: d, height: d,
        borderRadius: d / 2,
        borderWidth: fill ? 0 : s,
        borderColor: color,
        backgroundColor: fill ? color : 'transparent',
        opacity,
      }}
    />
  );
}

// Triangles have no primitive, so they are drawn with the border trick: a
// zero-sized box whose two side borders are transparent.
function Tri({ x, y, w, h, size, color, rotate = 0, opacity = 1 }) {
  return (
    <View
      pointerEvents="none"
      style={{
        position: 'absolute',
        left: x * size, top: y * size,
        width: 0, height: 0,
        borderLeftWidth: (w * size) / 2, borderRightWidth: (w * size) / 2,
        borderBottomWidth: h * size,
        borderLeftColor: 'transparent', borderRightColor: 'transparent',
        borderBottomColor: color,
        opacity,
        transform: rotate ? [{ rotate: `${rotate}deg` }] : undefined,
      }}
    />
  );
}

const DRAW = {
  // Overview
  // A pitched roof over a body — the front door of the app. The roof is a
  // triangle and the body a rounded rectangle tucked under it, so at 19px in a
  // sidebar it still reads as a house rather than as an arrow on a box.
  home: (p) => (<>
    <Tri {...p} x={0.50} y={0.14} w={0.84} h={0.34} />
    <R {...p} x={0.18} y={0.46} w={0.64} h={0.40} radius={0.06} />
    <R {...p} x={0.41} y={0.62} w={0.18} h={0.24} radius={0.03} fill />
  </>),
  grid: (p) => (<>
    <R {...p} x={0.10} y={0.10} w={0.33} h={0.33} radius={0.08} fill />
    <R {...p} x={0.57} y={0.10} w={0.33} h={0.33} radius={0.08} fill opacity={0.55} />
    <R {...p} x={0.10} y={0.57} w={0.33} h={0.33} radius={0.08} fill opacity={0.55} />
    <R {...p} x={0.57} y={0.57} w={0.33} h={0.33} radius={0.08} fill />
  </>),

  // People
  users: (p) => (<>
    <Ring {...p} cx={0.40} cy={0.30} r={0.17} fill />
    <R {...p} x={0.12} y={0.56} w={0.56} h={0.32} radius={0.16} fill />
    <Ring {...p} cx={0.76} cy={0.34} r={0.12} fill opacity={0.5} />
    <R {...p} x={0.64} y={0.60} w={0.28} h={0.26} radius={0.13} fill opacity={0.5} />
  </>),
  user: (p) => (<>
    <Ring {...p} cx={0.5} cy={0.31} r={0.18} fill />
    <R {...p} x={0.16} y={0.58} w={0.68} h={0.32} radius={0.16} fill />
  </>),

  // The register
  check: (p) => (<>
    <R {...p} x={0.08} y={0.10} w={0.84} h={0.80} radius={0.20} />
    <Bar {...p} x={0.24} y={0.52} w={0.20} rotate={45} />
    <Bar {...p} x={0.38} y={0.44} w={0.36} rotate={-45} />
  </>),
  tick: (p) => (<>
    <Bar {...p} x={0.14} y={0.55} w={0.26} rotate={45} />
    <Bar {...p} x={0.32} y={0.46} w={0.56} rotate={-45} />
  </>),

  // Marks and results
  chart: (p) => (<>
    <R {...p} x={0.10} y={0.60} w={0.18} h={0.30} radius={0.05} fill opacity={0.5} />
    <R {...p} x={0.41} y={0.38} w={0.18} h={0.52} radius={0.05} fill opacity={0.75} />
    <R {...p} x={0.72} y={0.16} w={0.18} h={0.74} radius={0.05} fill />
  </>),
  layers: (p) => (<>
    <R {...p} x={0.14} y={0.14} w={0.72} h={0.16} radius={0.07} fill />
    <R {...p} x={0.14} y={0.42} w={0.52} h={0.16} radius={0.07} fill opacity={0.7} />
    <R {...p} x={0.14} y={0.70} w={0.66} h={0.16} radius={0.07} fill opacity={0.45} />
  </>),
  award: (p) => (<>
    <Ring {...p} cx={0.5} cy={0.36} r={0.26} />
    <Bar {...p} x={0.20} y={0.76} w={0.26} rotate={-24} />
    <Bar {...p} x={0.54} y={0.76} w={0.26} rotate={24} />
  </>),
  // A mortarboard: the flat board as a rotated square, the cap under it, and
  // the tassel down the right. Academics is the module the desktop draws with
  // one, and a rosette in its place reads as "prize giving" rather than "marks".
  cap: (p) => (<>
    {/* The board, seen from in front: two flat triangles making one wide
        diamond. A rotated square reads as a blob at 19px; this does not. */}
    <Tri {...p} x={0.03} y={0.14} w={0.94} h={0.21} />
    <Tri {...p} x={0.03} y={0.35} w={0.94} h={0.21} rotate={180} />
    {/* The cap under it, and the tassel down the right. */}
    <View pointerEvents="none" style={{
      position: 'absolute', left: 0.28 * p.size, top: 0.48 * p.size,
      width: 0.44 * p.size, height: 0.26 * p.size,
      borderWidth: S(p.size), borderTopWidth: 0, borderColor: p.color,
      borderBottomLeftRadius: 0.14 * p.size, borderBottomRightRadius: 0.14 * p.size,
    }} />
    <Bar {...p} x={0.74} y={0.46} w={0.24} rotate={90} />
    <Ring {...p} cx={0.855} cy={0.76} r={0.065} fill />
  </>),

  // Work
  book: (p) => (<>
    <R {...p} x={0.14} y={0.10} w={0.72} h={0.80} radius={0.12} />
    <Bar {...p} x={0.30} y={0.34} w={0.40} />
    <Bar {...p} x={0.30} y={0.52} w={0.28} />
  </>),
  note: (p) => (<>
    <R {...p} x={0.16} y={0.08} w={0.68} h={0.84} radius={0.12} />
    <Bar {...p} x={0.30} y={0.32} w={0.40} />
    <Bar {...p} x={0.30} y={0.50} w={0.40} />
    <Bar {...p} x={0.30} y={0.68} w={0.22} />
  </>),
  calendar: (p) => (<>
    <R {...p} x={0.10} y={0.16} w={0.80} h={0.74} radius={0.14} />
    <Bar {...p} x={0.10} y={0.36} w={0.80} />
    <Bar {...p} x={0.28} y={0.06} w={0.001} thickness={S(p.size)} />
    <R {...p} x={0.28} y={0.60} w={0.12} h={0.12} radius={0.05} fill />
    <R {...p} x={0.60} y={0.60} w={0.12} h={0.12} radius={0.05} fill opacity={0.55} />
  </>),
  clock: (p) => (<>
    <Ring {...p} cx={0.5} cy={0.5} r={0.40} />
    <Bar {...p} x={0.50} y={0.50} w={0.22} rotate={-60} />
    <Bar {...p} x={0.50} y={0.50} w={0.28} rotate={10} />
  </>),

  // Money and food
  wallet: (p) => (<>
    <R {...p} x={0.08} y={0.22} w={0.84} h={0.58} radius={0.16} />
    <Ring {...p} cx={0.72} cy={0.51} r={0.09} fill />
  </>),
  // A school bus in side view: a body, a windscreen band and two wheels under
  // it. Transport is the one module whose subject is a vehicle, so it gets one.
  bus: (p) => (<>
    <R {...p} x={0.10} y={0.20} w={0.80} h={0.50} radius={0.12} />
    <Bar {...p} x={0.14} y={0.40} w={0.72} />
    <Ring {...p} cx={0.30} cy={0.78} r={0.10} fill />
    <Ring {...p} cx={0.70} cy={0.78} r={0.10} fill />
  </>),
  // A payslip: a sheet with a column rule down it and two ruled lines, which is
  // what a salary schedule looks like on paper in every school office.
  payroll: (p) => (<>
    <R {...p} x={0.12} y={0.14} w={0.76} h={0.72} radius={0.10} />
    <Bar {...p} x={0.12} y={0.36} w={0.76} />
    <Bar {...p} x={0.36} y={0.36} w={0.50} rotate={90} />
    <Bar {...p} x={0.52} y={0.52} w={0.28} />
    <Bar {...p} x={0.52} y={0.66} w={0.20} />
  </>),
  bowl: (p) => (<>
    <Bar {...p} x={0.14} y={0.36} w={0.72} />
    <View pointerEvents="none" style={{
      position: 'absolute', left: 0.16 * p.size, top: 0.44 * p.size,
      width: 0.68 * p.size, height: 0.34 * p.size,
      borderWidth: S(p.size), borderTopWidth: 0, borderColor: p.color,
      borderBottomLeftRadius: 0.34 * p.size, borderBottomRightRadius: 0.34 * p.size,
    }} />
  </>),

  // Talking
  chat: (p) => (<>
    <R {...p} x={0.08} y={0.14} w={0.84} h={0.58} radius={0.18} />
    <Tri {...p} x={0.24} y={0.66} w={0.22} h={0.22} rotate={180} />
    <Ring {...p} cx={0.34} cy={0.43} r={0.055} fill />
    <Ring {...p} cx={0.50} cy={0.43} r={0.055} fill />
    <Ring {...p} cx={0.66} cy={0.43} r={0.055} fill />
  </>),
  bell: (p) => (<>
    <View pointerEvents="none" style={{
      position: 'absolute', left: 0.18 * p.size, top: 0.14 * p.size,
      width: 0.64 * p.size, height: 0.50 * p.size,
      borderWidth: S(p.size), borderBottomWidth: 0, borderColor: p.color,
      borderTopLeftRadius: 0.32 * p.size, borderTopRightRadius: 0.32 * p.size,
    }} />
    <Bar {...p} x={0.10} y={0.64} w={0.80} />
    <Ring {...p} cx={0.5} cy={0.84} r={0.09} fill />
  </>),
  send: (p) => (<>
    <Tri {...p} x={0.20} y={0.10} w={0.60} h={0.62} rotate={90} />
  </>),

  // The teacher themselves
  badge: (p) => (<>
    <R {...p} x={0.12} y={0.12} w={0.76} h={0.76} radius={0.18} />
    <Ring {...p} cx={0.5} cy={0.40} r={0.12} fill />
    <Bar {...p} x={0.28} y={0.66} w={0.44} />
  </>),
  gear: (p) => (<>
    <Ring {...p} cx={0.5} cy={0.5} r={0.24} />
    <Bar {...p} x={0.46} y={0.04} w={0.001} thickness={S(p.size)} />
    <R {...p} x={0.44} y={0.02} w={0.12} h={0.16} radius={0.05} fill />
    <R {...p} x={0.44} y={0.82} w={0.12} h={0.16} radius={0.05} fill />
    <R {...p} x={0.02} y={0.44} w={0.16} h={0.12} radius={0.05} fill />
    <R {...p} x={0.82} y={0.44} w={0.16} h={0.12} radius={0.05} fill />
  </>),
  logout: (p) => (<>
    <View pointerEvents="none" style={{
      position: 'absolute', left: 0.08 * p.size, top: 0.12 * p.size,
      width: 0.46 * p.size, height: 0.76 * p.size,
      borderWidth: S(p.size), borderRightWidth: 0, borderColor: p.color,
      borderTopLeftRadius: 0.16 * p.size, borderBottomLeftRadius: 0.16 * p.size,
    }} />
    <Bar {...p} x={0.46} y={0.49} w={0.44} />
    <Bar {...p} x={0.70} y={0.36} w={0.20} rotate={45} />
    <Bar {...p} x={0.70} y={0.62} w={0.20} rotate={-45} />
  </>),

  // Utility
  search: (p) => (<>
    <Ring {...p} cx={0.43} cy={0.43} r={0.31} />
    <Bar {...p} x={0.63} y={0.74} w={0.26} rotate={45} />
  </>),
  plus: (p) => (<>
    <Bar {...p} x={0.16} y={0.49} w={0.68} />
    <Bar {...p} x={0.16} y={0.49} w={0.68} rotate={90} />
  </>),
  close: (p) => (<>
    <Bar {...p} x={0.14} y={0.49} w={0.72} rotate={45} />
    <Bar {...p} x={0.14} y={0.49} w={0.72} rotate={-45} />
  </>),
  chevron: (p) => (<>
    <Bar {...p} x={0.34} y={0.34} w={0.34} rotate={45} />
    <Bar {...p} x={0.34} y={0.64} w={0.34} rotate={-45} />
  </>),
  back: (p) => (<>
    <Bar {...p} x={0.14} y={0.49} w={0.72} />
    <Bar {...p} x={0.14} y={0.36} w={0.26} rotate={-45} />
    <Bar {...p} x={0.14} y={0.62} w={0.26} rotate={45} />
  </>),
  filter: (p) => (<>
    <Bar {...p} x={0.10} y={0.24} w={0.80} />
    <Bar {...p} x={0.22} y={0.49} w={0.56} />
    <Bar {...p} x={0.36} y={0.74} w={0.28} />
  </>),
  refresh: (p) => (<>
    <View pointerEvents="none" style={{
      position: 'absolute', left: 0.14 * p.size, top: 0.14 * p.size,
      width: 0.72 * p.size, height: 0.72 * p.size,
      borderRadius: 0.36 * p.size,
      borderWidth: S(p.size), borderColor: p.color, borderTopColor: 'transparent',
    }} />
    <Tri {...p} x={0.56} y={0.02} w={0.26} h={0.22} rotate={135} />
  </>),
  alert: (p) => (<>
    <Tri {...p} x={0.06} y={0.14} w={0.88} h={0.72} />
    <Bar {...p} x={0.47} y={0.45} w={0.001} thickness={S(p.size)} />
    <R {...p} x={0.455} y={0.42} w={0.09} h={0.24} radius={0.05} fill />
  </>),
  sparkle: (p) => (<>
    <R {...p} x={0.38} y={0.06} w={0.24} h={0.88} radius={0.12} fill />
    <R {...p} x={0.06} y={0.38} w={0.88} h={0.24} radius={0.12} fill />
  </>),
  school: (p) => (<>
    <Tri {...p} x={0.04} y={0.10} w={0.92} h={0.34} />
    <R {...p} x={0.16} y={0.46} w={0.68} h={0.44} radius={0.10} />
    <R {...p} x={0.42} y={0.64} w={0.16} h={0.26} radius={0.05} fill />
  </>),
  phone: (p) => (<>
    <R {...p} x={0.26} y={0.06} w={0.48} h={0.88} radius={0.16} />
    <Bar {...p} x={0.40} y={0.80} w={0.20} />
  </>),
  mail: (p) => (<>
    <R {...p} x={0.06} y={0.20} w={0.88} h={0.60} radius={0.14} />
    <Bar {...p} x={0.14} y={0.34} w={0.42} rotate={26} />
    <Bar {...p} x={0.46} y={0.34} w={0.42} rotate={-26} />
  </>),
  pin: (p) => (<>
    <Ring {...p} cx={0.5} cy={0.40} r={0.30} />
    <Ring {...p} cx={0.5} cy={0.40} r={0.10} fill />
    <Tri {...p} x={0.32} y={0.64} w={0.36} h={0.30} rotate={180} />
  </>),
  download: (p) => (<>
    <Bar {...p} x={0.49} y={0.10} w={0.46} rotate={90} />
    <Bar {...p} x={0.28} y={0.46} w={0.24} rotate={45} />
    <Bar {...p} x={0.48} y={0.46} w={0.24} rotate={-45} />
    <Bar {...p} x={0.14} y={0.84} w={0.72} />
  </>),

  // ── added for the report cards, the daily collection and the chat button ──
  // A printer: the paper going in at the top, the body, the sheet coming out.
  print: (p) => (<>
    <R {...p} x={0.28} y={0.08} w={0.44} h={0.20} radius={0.03} />
    <R {...p} x={0.12} y={0.30} w={0.76} h={0.36} radius={0.07} />
    <Ring {...p} cx={0.74} cy={0.42} r={0.045} fill />
    <R {...p} x={0.28} y={0.62} w={0.44} h={0.30} radius={0.03} />
  </>),
  // A speech bubble with a tail, distinct from `chat` so "message the school"
  // and "messages" are not the same mark doing two jobs.
  whatsapp: (p) => (<>
    <Ring {...p} cx={0.5} cy={0.47} r={0.36} />
    <Tri {...p} x={0.16} y={0.72} w={0.24} h={0.22} rotate={0} />
    <Bar {...p} x={0.34} y={0.40} w={0.32} />
    <Bar {...p} x={0.34} y={0.55} w={0.22} />
  </>),
  // A banknote — used where a figure is money rather than a mark.
  cash: (p) => (<>
    <R {...p} x={0.08} y={0.26} w={0.84} h={0.48} radius={0.06} />
    <Ring {...p} cx={0.5} cy={0.50} r={0.13} />
  </>),
  // A rising line: a trend, a term-on-term comparison.
  trend: (p) => (<>
    <Bar {...p} x={0.10} y={0.62} w={0.28} rotate={-28} />
    <Bar {...p} x={0.36} y={0.50} w={0.24} rotate={22} />
    <Bar {...p} x={0.56} y={0.40} w={0.32} rotate={-38} />
    <Ring {...p} cx={0.86} cy={0.22} r={0.075} fill />
  </>),
  // A ticked list — a register, a roll being marked.
  list: (p) => (<>
    <Bar {...p} x={0.36} y={0.24} w={0.52} />
    <Bar {...p} x={0.36} y={0.50} w={0.52} />
    <Bar {...p} x={0.36} y={0.76} w={0.52} />
    <Ring {...p} cx={0.18} cy={0.25} r={0.07} fill />
    <Ring {...p} cx={0.18} cy={0.51} r={0.07} fill />
    <Ring {...p} cx={0.18} cy={0.77} r={0.07} fill />
  </>),
  // A shield — conduct, standing, anything about character rather than marks.
  shield: (p) => (<>
    <R {...p} x={0.20} y={0.10} w={0.60} h={0.52} radius={0.06} />
    <Tri {...p} x={0.24} y={0.58} w={0.52} h={0.32} rotate={180} />
  </>),
  // An open box — nothing here yet, a cleared list.
  box: (p) => (<>
    <R {...p} x={0.12} y={0.32} w={0.76} h={0.52} radius={0.06} />
    <Bar {...p} x={0.12} y={0.46} w={0.76} />
  </>),

  // ── the drawer, the onboarding, the pupil's day ──
  // Three rules. The middle one is shorter, which is what stops it reading as
  // a stack of list items.
  menu: (p) => (<>
    <Bar {...p} x={0.16} y={0.28} w={0.68} />
    <Bar {...p} x={0.16} y={0.49} w={0.48} />
    <Bar {...p} x={0.16} y={0.70} w={0.68} />
  </>),
  // An arrow leading on — "Next", "Get started".
  arrow: (p) => (<>
    <Bar {...p} x={0.14} y={0.49} w={0.60} />
    <Bar {...p} x={0.56} y={0.34} w={0.26} rotate={45} />
    <Bar {...p} x={0.56} y={0.64} w={0.26} rotate={-45} />
  </>),
  // A crown — the school's own standing, a top place in class.
  crown: (p) => (<>
    <Tri {...p} x={0.08} y={0.24} w={0.28} h={0.30} />
    <Tri {...p} x={0.36} y={0.16} w={0.28} h={0.38} />
    <Tri {...p} x={0.64} y={0.24} w={0.28} h={0.30} />
    <R {...p} x={0.12} y={0.60} w={0.76} h={0.20} radius={0.04} fill />
  </>),
  // A padlock — a password field, anything held shut.
  lock: (p) => (<>
    <R {...p} x={0.18} y={0.44} w={0.64} h={0.42} radius={0.08} />
    <Ring {...p} cx={0.5} cy={0.34} r={0.20} />
    <R {...p} x={0.28} y={0.26} w={0.44} h={0.22} radius={0} fill opacity={0} />
  </>),
  // An open eye — reveal what was typed.
  eye: (p) => (<>
    <Ring {...p} cx={0.5} cy={0.5} r={0.20} />
    <Ring {...p} cx={0.5} cy={0.5} r={0.07} fill />
    <Bar {...p} x={0.06} y={0.36} w={0.24} rotate={26} />
    <Bar {...p} x={0.70} y={0.36} w={0.24} rotate={-26} />
    <Bar {...p} x={0.06} y={0.64} w={0.24} rotate={-26} />
    <Bar {...p} x={0.70} y={0.64} w={0.24} rotate={26} />
  </>),
  // A rosette — a school, an achievement, the app's own mark at rest.
  spark: (p) => (<>
    <Ring {...p} cx={0.5} cy={0.42} r={0.26} />
    <Ring {...p} cx={0.5} cy={0.42} r={0.10} fill />
    <Bar {...p} x={0.30} y={0.80} w={0.18} rotate={70} />
    <Bar {...p} x={0.52} y={0.80} w={0.18} rotate={-70} />
  </>),
};

// Each entry is one or more path strings on a 24 x 24 grid, stroked, never
// filled. A dot is a zero-length line with a round cap, so it scales with the
// stroke rather than needing a fill of its own.
const PATHS = {
  home: ['M3.5 10.8 12 3.6l8.5 7.2', 'M5.6 9.2V19a1.4 1.4 0 0 0 1.4 1.4h10a1.4 1.4 0 0 0 1.4-1.4V9.2', 'M9.8 20.2v-5.4a1 1 0 0 1 1-1h2.4a1 1 0 0 1 1 1v5.4'],
  grid: ['M4.8 3.8h4.4a1 1 0 0 1 1 1v4.4a1 1 0 0 1-1 1H4.800a1 1 0 0 1-1-1V4.800a1 1 0 0 1 1-1Z', 'M14.8 3.800h4.400a1 1 0 0 1 1 1v4.400a1 1 0 0 1-1 1h-4.400a1 1 0 0 1-1-1V4.800a1 1 0 0 1 1-1Z', 'M4.8 13.800h4.400a1 1 0 0 1 1 1v4.400a1 1 0 0 1-1 1H4.800a1 1 0 0 1-1-1v-4.400a1 1 0 0 1 1-1Z', 'M14.8 13.800h4.400a1 1 0 0 1 1 1v4.400a1 1 0 0 1-1 1h-4.400a1 1 0 0 1-1-1v-4.400a1 1 0 0 1 1-1Z'],

  users: ['M9 11.200a3.6 3.6 0 1 0 0-7.2 3.6 3.6 0 0 0 0 7.200Z', 'M2.8 19.600c.3-3.1 2.9-5.2 6.2-5.200s5.9 2.1 6.2 5.2', 'M15.8 4.400a3.3 3.3 0 0 1 0 6.4', 'M17.8 14.800c2 .7 3.3 2.4 3.5 4.8'],
  user: ['M12 11.600a3.9 3.9 0 1 0 0-7.8 3.9 3.9 0 0 0 0 7.800Z', 'M4.8 20.200c.4-3.5 3.4-5.6 7.2-5.600s6.8 2.1 7.2 5.6'],
  badge: ['M6.4 5.800h11.200A1.9 1.9 0 0 1 19.5 7.700v10.900a1.9 1.9 0 0 1-1.9 1.900H6.400a1.9 1.9 0 0 1-1.9-1.900V7.700a1.9 1.9 0 0 1 1.9-1.900Z', 'M10 5.800V3.600h4v2.2', 'M12 13.200a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z', 'M8.6 17.200c.5-1.3 1.8-2 3.4-2s2.9.7 3.4 2'],

  check: ['M6 3.800h12A2.2 2.2 0 0 1 20.2 6v12a2.2 2.2 0 0 1-2.2 2.200H6A2.2 2.2 0 0 1 3.8 18V6A2.2 2.2 0 0 1 6 3.800Z', 'm8 12.3 2.8 2.800L16.2 9.4'],
  tick: ['m4.8 12.6 4.7 4.700L19.4 7'],
  list: ['M9.6 6.200h10.6', 'M9.6 12h10.6', 'M9.6 17.800h10.6', 'm3.6 6.2.9.9 1.7-1.9', 'm3.6 12 .9.9 1.7-1.9', 'm3.6 17.8.9.9 1.7-1.9'],

  chart: ['M4 20.200h16', 'M6.6 16.800v-4.6', 'M12 16.800V5', 'M17.4 16.800V9'],
  trend: ['m3.8 16.8 5.4-5.6 3.7 3.6 7-7.2', 'M15.4 7.400h4.700v4.7'],
  layers: ['m12 3.6 8.6 4.500L12 12.6 3.4 8.1 12 3.600Z', 'm3.8 12.2 8.2 4.3 8.2-4.3', 'm3.8 16.2 8.2 4.3 8.2-4.3'],
  award: ['M12 14.400a5.3 5.3 0 1 0 0-10.6 5.3 5.3 0 0 0 0 10.600Z', 'm8.9 13.5-1.3 6.9 4.4-2.3 4.4 2.3-1.3-6.9'],
  cap: ['M12 4.6 2.6 9.2 12 13.800l9.4-4.600L12 4.600Z', 'M6.4 11.200v4.900c1.5 1.5 3.4 2.2 5.6 2.200s4.1-.7 5.6-2.200v-4.9', 'M21.4 9.200v5.4'],

  book: ['M5 5.800A2 2 0 0 1 7 3.800h12v13H7a2 2 0 0 0-2 2V5.800Z', 'M5 18.600a1.8 1.8 0 0 0 1.8 1.800H19v-3.6', 'M9 8h6'],
  note: ['M7 3.600h7.200L18.8 8v10.600a1.8 1.8 0 0 1-1.8 1.800H7a1.8 1.8 0 0 1-1.8-1.800V5.400A1.8 1.8 0 0 1 7 3.600Z', 'M14 3.800V8.200h4.6', 'M8.6 12.400h6.8', 'M8.6 16h4.6'],
  calendar: ['M5.8 5.200h12.400a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H5.800a2 2 0 0 1-2-2v-11a2 2 0 0 1 2-2Z', 'M3.8 10h16.4', 'M8.2 3.400v3.4', 'M15.8 3.400v3.4', 'M8.2 14h.01', 'M12 14h.01', 'M15.8 14h.01'],
  clock: ['M12 20.400a8.4 8.4 0 1 0 0-16.8 8.4 8.4 0 0 0 0 16.800Z', 'M12 7.400V12l3.2 2'],

  wallet: ['M17.6 7.200V5.600a1.4 1.4 0 0 0-1.4-1.400H6a2.2 2.2 0 0 0-2.2 2.200v11.200A2.2 2.2 0 0 0 6 19.800h12.200a2 2 0 0 0 2-2V9.200a2 2 0 0 0-2-2H6.2', 'M20.2 11.400h-3.800a2.1 2.1 0 0 0 0 4.200h3.8', 'M16.6 13.500h.01'],
  cash: ['M4.6 6.200h14.800a1.4 1.4 0 0 1 1.4 1.400v8.800a1.4 1.4 0 0 1-1.4 1.400H4.600a1.4 1.4 0 0 1-1.4-1.400V7.600a1.4 1.4 0 0 1 1.4-1.400Z', 'M12 14.600a2.6 2.6 0 1 0 0-5.2 2.6 2.6 0 0 0 0 5.200Z', 'M6.6 12h.01', 'M17.4 12h.01'],
  payroll: ['M6 3.800h12a1.4 1.4 0 0 1 1.4 1.400v15.200l-2.5-1.5-2.4 1.5-2.5-1.5-2.5 1.5-2.4-1.5-2.5 1.500V5.200A1.4 1.4 0 0 1 6 3.800Z', 'M8.6 8.400h6.8', 'M8.6 12.200h6.8'],
  bus: ['M6.2 4.200h11.600a2 2 0 0 1 2 2v9.600a1.6 1.6 0 0 1-1.6 1.600H5.800a1.6 1.6 0 0 1-1.6-1.600V6.200a2 2 0 0 1 2-2Z', 'M4.2 11.400h15.6', 'M12 4.400v6.8', 'M7.6 14.400h.01', 'M16.4 14.400h.01', 'M7 17.600v2.2', 'M17 17.600v2.2'],
  bowl: ['M3.6 11.600h16.800a8.4 8.4 0 0 1-5.2 7.700v1.100H8.800v-1.100a8.4 8.4 0 0 1-5.2-7.700Z', 'M9 8.400c-.9-1 .9-2 0-3.4', 'M12.4 8.400c-.9-1 .9-2 0-3.4', 'M15.8 8.400c-.9-1 .9-2 0-3.4'],
  box: ['m12 3.4 8 4.400v8.400l-8 4.4-8-4.400V7.800l8-4.400Z', 'm4.2 8 7.8 4.300L19.8 8', 'M12 12.300v8.1'],

  chat: ['M6 4.400h12a2.2 2.2 0 0 1 2.2 2.200v7.600a2.2 2.2 0 0 1-2.2 2.200h-6.400L7 20.200v-3.800H6a2.2 2.2 0 0 1-2.2-2.200V6.600A2.2 2.2 0 0 1 6 4.400Z', 'M8.2 10.400h.01', 'M12 10.400h.01', 'M15.8 10.400h.01'],
  whatsapp: ['M12 4a8 8 0 0 0-6.9 12L4 20l4.1-1.100A8 8 0 1 0 12 4Z', 'M8.8 10.400h6.4', 'M8.8 13.600h4'],
  bell: ['M6.2 10a5.8 5.8 0 0 1 11.6 0c0 5 2 6.4 2 6.400H4.200s2-1.4 2-6.400Z', 'M10 19.400a2.2 2.2 0 0 0 4 0'],
  send: ['M20.4 3.8 3.6 10.200l6.6 2.9 2.9 6.7 7.3-16Z', 'm10.2 13.1 4.4-4.3'],
  mail: ['M5.2 5.400h13.600a1.8 1.8 0 0 1 1.8 1.800v9.600a1.8 1.8 0 0 1-1.8 1.800H5.200a1.8 1.8 0 0 1-1.8-1.800V7.200a1.8 1.8 0 0 1 1.8-1.800Z', 'm3.8 7.4 8.2 5.6 8.2-5.6'],
  phone: ['M8 3.800H5.600a1.8 1.8 0 0 0-1.8 2c.7 7.6 6.8 13.7 14.4 14.400a1.8 1.8 0 0 0 2-1.800V16l-4.2-1.7-2 2a12.8 12.8 0 0 1-6.3-6.300l2-2L8 3.800Z'],

  gear: ['M12 15.200a3.2 3.2 0 1 0 0-6.4 3.2 3.2 0 0 0 0 6.400Z', 'M10.3 3.600h3.400l.5 2.5 1.7 1 2.4-.9 1.7 3-1.9 1.700v2.200l1.9 1.7-1.7 3-2.4-.9-1.7 1-.5 2.500h-3.400l-.5-2.5-1.7-1-2.4.9-1.7-3 1.9-1.700v-2.200L4 9.200l1.7-3 2.4.9 1.7-1 .5-2.500Z'],
  logout: ['M10 20.200H6a2 2 0 0 1-2-2V5.800a2 2 0 0 1 2-2h4', 'M15.6 16.4 20 12l-4.4-4.4', 'M19.8 12H9.6'],
  search: ['M10.8 17.600a6.8 6.8 0 1 0 0-13.6 6.8 6.8 0 0 0 0 13.600Z', 'm15.8 15.8 4.4 4.4'],
  plus: ['M12 5v14', 'M5 12h14'],
  close: ['m6 6 12 12', 'M18 6 6 18'],
  chevron: ['m9.2 5.6 6.4 6.4-6.4 6.4'],
  back: ['M19.6 12H4.6', 'm10.8 5.8-6.2 6.2 6.2 6.2'],
  arrow: ['M4.4 12h15', 'm13.2 5.8 6.2 6.2-6.2 6.2'],
  filter: ['M4 6.600h16', 'M7 12h10', 'M10 17.400h4'],
  menu: ['M4 6.600h16', 'M4 12h16', 'M4 17.400h16'],
  refresh: ['M19.8 11.400A8 8 0 0 0 5.6 7.200L4 9', 'M4 4.600V9h4.4', 'M4.2 12.600a8 8 0 0 0 14.2 4.200L20 15', 'M20 19.400V15h-4.4'],
  download: ['M12 4v11', 'm7.4 10.8 4.6 4.4 4.6-4.4', 'M4.4 19.800h15.2'],
  print: ['M7.4 8.600V3.800h9.200v4.8', 'M7.4 17H5.600a1.8 1.8 0 0 1-1.8-1.800v-4.800a1.8 1.8 0 0 1 1.8-1.800h12.800a1.8 1.8 0 0 1 1.8 1.800v4.800a1.8 1.8 0 0 1-1.8 1.800h-1.8', 'M7.4 13.800h9.200v6.400H7.400v-6.400Z'],

  alert: ['M10.5 4.7 3.2 17.400a1.7 1.7 0 0 0 1.5 2.600h14.600a1.7 1.7 0 0 0 1.5-2.600L13.5 4.700a1.7 1.7 0 0 0-3 0Z', 'M12 9.400v4.2', 'M12 16.700h.01'],
  shield: ['M12 3.6 5 6.200v5.400c0 4.4 2.9 7.4 7 8.8 4.1-1.4 7-4.4 7-8.800V6.200l-7-2.600Z', 'm9.2 11.9 2 2 3.7-3.9'],
  lock: ['M6.6 10.800h10.800a1.6 1.6 0 0 1 1.6 1.600v6.200a1.6 1.6 0 0 1-1.6 1.600H6.600A1.6 1.6 0 0 1 5 18.600v-6.200a1.6 1.6 0 0 1 1.6-1.600Z', 'M8.2 10.600V7.800a3.8 3.8 0 0 1 7.6 0v2.8'],
  eye: ['M2.8 12S6 5.8 12 5.8 21.2 12 21.2 12 18 18.2 12 18.2 2.8 12 2.8 12Z', 'M12 14.800a2.8 2.8 0 1 0 0-5.6 2.8 2.8 0 0 0 0 5.600Z'],
  pin: ['M12 20.600s6.8-5.5 6.8-10.600a6.8 6.8 0 0 0-13.6 0c0 5.1 6.8 10.6 6.8 10.600Z', 'M12 12.400a2.4 2.4 0 1 0 0-4.8 2.4 2.4 0 0 0 0 4.800Z'],
  school: ['m12 3.6 8.4 4.600H3.600L12 3.600Z', 'M5.4 8.400v11.8', 'M18.6 8.400v11.8', 'M3.6 20.200h16.8', 'M10 20v-4.400h4V20', 'M9.2 12h.01', 'M14.8 12h.01'],
  crown: ['m3.8 7.6 3.9 3.600L12 5l4.3 6.2 3.9-3.6-1.5 9.200H5.300L3.8 7.600Z', 'M5.4 20h13.2'],
  sparkle: ['M12 3.800c.7 4.7 3.5 7.5 8.2 8.2-4.7.7-7.5 3.5-8.2 8.2-.7-4.7-3.5-7.5-8.2-8.2 4.7-.7 7.5-3.5 8.2-8.200Z'],
  spark: ['M12 14.400a5.3 5.3 0 1 0 0-10.6 5.3 5.3 0 0 0 0 10.600Z', 'm8.9 13.5-1.3 6.9 4.4-2.3 4.4 2.3-1.3-6.9', 'M12 9.100h.01'],
};

// The stroke is set in the icon's own pixels, not scaled with the box: a 16px
// icon in a button and a 24px one in the bottom bar sit beside text of nearly
// the same weight, and have to look it.
function strokeFor(size, weight) {
  const px = size <= 14 ? 1.5 : size <= 20 ? 1.7 : size <= 28 ? 1.9 : 2.1;
  return ((px + (weight === 'bold' ? 0.4 : 0)) * 24) / size;
}

function SvgIcon({ paths, size, color, weight }) {
  return React.createElement('svg', {
    width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
    stroke: 'currentColor', strokeWidth: strokeFor(size, weight),
    strokeLinecap: 'round', strokeLinejoin: 'round',
    // Decoration: whatever is beside it, or the button's own label, says it.
    'aria-hidden': true, focusable: 'false',
    style: { display: 'block', color },
  }, paths.map((d, i) => React.createElement('path', { key: i, d })));
}

/**
 * A single icon.
 *
 * @param {string} name   one of the keys in DRAW
 * @param {number} size   the square it is drawn in (default 22)
 * @param {string} color  inherited like text colour
 * @param {string} weight 'bold' for the one that says "you are here"
 */
export function Icon({ name, size = 22, color = '#0B1220', style, weight }) {
  if (Platform.OS === 'web' && PATHS[name]) {
    return (
      <Box size={size} style={style}>
        <SvgIcon paths={PATHS[name]} size={size} color={color} weight={weight} />
      </Box>
    );
  }
  const draw = DRAW[name];
  if (!draw) return <Box size={size} style={style} />;
  return <Box size={size} style={style}>{draw({ size, color })}</Box>;
}

export const iconNames = Object.keys(DRAW);
export default Icon;

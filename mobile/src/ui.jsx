// Nickland Edusoft — the shared interface.
// Copyright © 2026 Nickland Sales. All rights reserved.
//
// Every screen in the phone app and the browser app is assembled from these.
// The shapes come from one reference language and are used consistently:
//
//   A surface is white, hairline-bordered, and 20px round. Structure is carried
//   by borders, not by shadow — shadow is reserved for things that genuinely
//   sit above the page (a sheet, a drawer, the floating action).
//
//   A row inside a surface is 12px round and 44px tall at minimum, because it
//   is tapped by a thumb while its owner is holding something else.
//
//   Violet means "act" or "you are here". It is never decorative. A screen with
//   six accent colours has told the reader nothing.
//
//   Nothing a person reads sits below 4.5:1. `colors.faint` is under the floor
//   and is barred from text — it draws icons and rules and nothing else.
//
// Three things this file deliberately does NOT do, each of which it used to:
//   • a coloured 3px stripe down the left edge of a card (an accent that is
//     never a deliberate choice — it is what you reach for when the hierarchy
//     is not working),
//   • gradients behind body text,
//   • cards nested inside cards.

import React, { createContext, useCallback, useContext, useMemo, useRef, useState } from 'react';
import {
  View, Text as RNText, TextInput, TouchableOpacity,
  StyleSheet, ScrollView, Platform, Modal as RNModal, Pressable, Image, Animated, Easing,
} from 'react-native';
import { colors, palette, gradients, type, fontFamily, spacing, radius, shadow, motion, z } from './theme';
import { useLayout, pageWidth } from './responsive';
import { Icon } from './icons';
import {
  Appear, EASE_OUT, Pop, Press, useArrival, useCountUp, useEased, useReducedMotion,
} from './motion';

// ── gradients without a native dependency ───────────────────────────────────
// The browser gets a real CSS gradient. The phone gets the base colour with a
// soft band laid over it, which reads as the same object without pulling in a
// native module for the sake of a header.
export function Gradient({ colors: stops = gradients.brand, angle = 135, style, children, pointerEvents }) {
  const [from, to] = stops;
  const web = Platform.OS === 'web'
    ? { backgroundImage: `linear-gradient(${angle}deg, ${from} 0%, ${to} 100%)` }
    : null;
  return (
    <View pointerEvents={pointerEvents} style={[{ backgroundColor: from, overflow: 'hidden' }, web, style]}>
      {Platform.OS !== 'web' && (
        <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: to, opacity: 0.5 }]} />
      )}
      {children}
    </View>
  );
}

// ── text ────────────────────────────────────────────────────────────────────
// The three that name something carry the heading role, so somebody listening to
// the page can jump from one to the next instead of hearing all of it.
export function Display({ children, style, color, numberOfLines }) { return <RNText accessibilityRole="header" aria-level={1} numberOfLines={numberOfLines} style={[type.display, { color: color || colors.text }, style]}>{children}</RNText>; }
export function Title({ children, style, color, numberOfLines }) { return <RNText accessibilityRole="header" aria-level={1} numberOfLines={numberOfLines} style={[type.title, { color: color || colors.text }, style]}>{children}</RNText>; }
export function Heading({ children, style, color, numberOfLines }) { return <RNText accessibilityRole="header" aria-level={2} numberOfLines={numberOfLines} style={[type.heading, { color: color || colors.text }, style]}>{children}</RNText>; }
export function Body({ children, style, color, numberOfLines }) { return <RNText numberOfLines={numberOfLines} style={[type.body, { color: color || colors.textSoft }, style]}>{children}</RNText>; }
export function Muted({ children, style, numberOfLines }) { return <RNText numberOfLines={numberOfLines} style={[type.small, { color: colors.muted }, style]}>{children}</RNText>; }
export function Micro({ children, style, color }) { return <RNText style={[type.micro, { color: color || colors.muted }, style]}>{children}</RNText>; }
export function Figure({ children, style, color, numberOfLines, fit }) {
  return (
    <RNText
      numberOfLines={numberOfLines}
      style={[type.numeric, fit ? { fontSize: figureSize(children) } : null, { color: color || colors.text }, style]}
    >{children}</RNText>
  );
}

// Kept so screens written against the first version still render.
export const H1 = Title;
export const H2 = Heading;

/**
 * The size a figure has to be to fit the space it is given.
 *
 * "GHS 1,240.00" set at 24px in a 118px-wide tile truncates to "GHS 1,2…",
 * and a balance a parent cannot read is a broken screen — worse than a broken
 * one, because it looks fine. Long figures step down rather than being cut.
 * Money is never wrapped or abbreviated: "GHS 1.2k" on a school fee is not an
 * answer to "how much do I owe".
 */
export function figureSize(value, base = 24) {
  const n = String(value ?? '').length;
  if (n <= 6) return base;
  if (n <= 9) return Math.round(base * 0.9);
  if (n <= 12) return Math.round(base * 0.82);
  if (n <= 13) return Math.round(base * 0.75);
  if (n <= 15) return Math.round(base * 0.67);
  return Math.round(base * 0.58);
}

// ── page frame ──────────────────────────────────────────────────────────────
// Set by a module page around the tab it is showing. See Screen, below, for
// what it changes and why.
const EmbeddedCtx = createContext(false);
/** True when this screen is a tab of a module page, which already has a gutter. */
export const useEmbedded = () => useContext(EmbeddedCtx);

/** Mark everything inside as a tab within a page rather than a page itself. */
export function Embedded({ children }) {
  return <EmbeddedCtx.Provider value>{children}</EmbeddedCtx.Provider>;
}

/**
 * The body of a screen.
 *
 * `variant` decides how wide it is allowed to get on a large window:
 *   page     the default — a working width, up to 1240px
 *   reading  a single column of prose or a form, up to 760px
 *   full     edge to edge; for a table or a chat thread that owns the width
 */
export function Screen({ children, scroll = true, refreshControl, variant = 'page', padded = true, style, footer }) {
  const layout = useLayout();
  const embedded = useContext(EmbeddedCtx);
  // Embedded: this screen is a TAB inside a module page, which already has a
  // heading, a tab strip, a scroller and a gutter around it. Left as-is it
  // would nest a second scroller inside the first — two scroll bars, a mouse
  // wheel that stops working halfway down the page, and a gutter applied twice.
  //
  // So an embedded screen becomes a plain box and lets the page own the
  // scrolling and the margins. Nothing else about it changes, which is what
  // makes it possible for one screen to be both a phone route and a desktop
  // tab without being written twice.
  if (embedded) {
    return (
      <View style={[styles.screenBody, { width: '100%', gap: spacing.md }, style]}>
        {children}
        {footer}
      </View>
    );
  }
  const width = variant === 'full' ? { width: '100%' } : pageWidth(layout, variant);
  const pad = padded ? { padding: layout.gutter, gap: spacing.md } : null;
  const Body = scroll ? ScrollView : View;
  const props = scroll
    ? { contentContainerStyle: [styles.screenBody, width, pad, style], refreshControl, showsVerticalScrollIndicator: false, keyboardShouldPersistTaps: 'handled' }
    : { style: [styles.screenBody, width, pad, style] };
  return (
    <View style={styles.screen}>
      <Body style={styles.screenScroll} {...props}>{children}</Body>
      {footer}
    </View>
  );
}

// ── surfaces ────────────────────────────────────────────────────────────────
/**
 * A white surface with a hairline border.
 *
 * `tone` used to draw a 3px coloured stripe down the left edge. It doesn't any
 * more: a side stripe is what you reach for when the hierarchy is not working,
 * and it never is the answer. A toned card now tints its whole border and
 * background very slightly, so the emphasis reads as a property of the card
 * rather than as a bar stuck to it.
 */
//
// A card inside a card is not drawn as one. Whatever is already on a white
// surface sits on it directly: a border within a border is a box around
// nothing, and there were twenty-six of them.
const OnSurfaceCtx = createContext(false);
export function OnSurface({ children }) {
  return <OnSurfaceCtx.Provider value>{children}</OnSurfaceCtx.Provider>;
}

export function Card({ children, style, tone, padded = true, onPress, elevated, appear }) {
  const inside = useContext(OnSurfaceCtx);
  const toned = {
    accent:  { borderColor: colors.primaryLine, backgroundColor: colors.card },
    danger:  { borderColor: '#EFC9CB', backgroundColor: '#FFFAFA' },
    success: { borderColor: '#C2E3D0', backgroundColor: '#F8FDFA' },
    data:    { borderColor: '#BFE0E0', backgroundColor: '#F7FCFC' },
    primary: { borderColor: colors.primaryLine, backgroundColor: colors.primarySoft },
  }[tone] || null;

  const arriving = useArrival(!inside && !appear);
  const body = (
    <Animated.View style={inside
      ? [styles.cardFlat, toned && styles.cardTint, toned, style]
      : [styles.card, elevated ? shadow.raised : shadow.rest, padded && styles.cardPad, toned, style, arriving]}>
      <OnSurface>{children}</OnSurface>
    </Animated.View>
  );
  const wrapped = onPress
    ? <Press onPress={onPress} accessibilityRole="button">{body}</Press>
    : body;
  return appear ? <Appear delay={appear === true ? 0 : appear}>{wrapped}</Appear> : wrapped;
}

/** What a page is about, set on the page rather than in a tinted box of its own. */
export function PageTitle({ title, sub, children }) {
  return (
    <View style={{ gap: 2 }}>
      {title ? <Title numberOfLines={2}>{title}</Title> : null}
      {sub ? <Muted>{sub}</Muted> : null}
      {children}
    </View>
  );
}

// A titled block. Saves every screen re-inventing "heading, optional action,
// then content" and keeps the spacing between them identical everywhere.
//
// `icon` is accepted and no longer drawn. A tinted tile in front of every
// heading decorated the page without telling anybody anything the heading had
// not already said, and pushed the words that matter in by 46px.
export function Section({ title, subtitle, action, children, style, tone, icon, padded = true, appear }) {
  return (
    <Card style={style} tone={tone} padded={padded} appear={appear}>
      {(title || action) && (
        <View style={styles.sectionHead}>
          <View style={{ flex: 1, minWidth: 0 }}>
            {title ? <Heading numberOfLines={2}>{title}</Heading> : null}
            {subtitle ? <Muted style={{ marginTop: 2 }}>{subtitle}</Muted> : null}
          </View>
          {action ? <View style={{ flexShrink: 0 }}>{action}</View> : null}
        </View>
      )}
      {children}
    </Card>
  );
}

// A small square holding an icon, giving a row a fixed left edge so a list of
// them reads as a column. Grey unless the colour is a judgement — good, wrong,
// needs attention. Five pastel tiles down one list was five colours meaning
// nothing at all.
const TILE_TONES = {
  primary: { bg: colors.borderSoft, fg: colors.textSoft },
  gold:    { bg: colors.borderSoft, fg: colors.textSoft },
  success: { bg: palette.green100,  fg: palette.green600 },
  danger:  { bg: palette.red100,    fg: palette.red600 },
  warning: { bg: palette.amber100,  fg: palette.amber600 },
  info:    { bg: colors.borderSoft, fg: colors.textSoft },
  violet:  { bg: colors.borderSoft, fg: colors.textSoft },
  pink:    { bg: colors.borderSoft, fg: colors.textSoft },
  data:    { bg: colors.borderSoft, fg: colors.textSoft },
  brand:   { bg: colors.primarySoft, fg: colors.primary },
  neutral: { bg: colors.borderSoft, fg: colors.muted },
  chrome:  { bg: 'rgba(255,255,255,0.13)', fg: '#FFFFFF' },
};

const JUDGED = new Set(['success', 'danger', 'warning', 'chrome', 'neutral']);

export function IconTile({ name, size = 38, tone = 'primary', color }) {
  const layout = useLayout();
  // The school's colour on a phone, where a tile is what the eye finds first;
  // grey on a desk, where there are forty rows of them. A judgement keeps its own.
  const t = TILE_TONES[!layout.isDesktop && !JUDGED.has(tone) ? 'brand' : tone] || TILE_TONES.primary;
  return (
    <View style={{
      width: size, height: size, borderRadius: Math.round(size * 0.32),
      backgroundColor: t.bg, alignItems: 'center', justifyContent: 'center', flexShrink: 0,
    }}>
      <Icon name={name} size={Math.round(size * 0.52)} color={color || t.fg} />
    </View>
  );
}

// A numbered circle. The reference's own device for an ordered list, and the
// only place a number is set in a filled disc.
export function StepNumber({ n, size = 28, tone = 'primary' }) {
  const t = TILE_TONES[tone] || TILE_TONES.primary;
  return (
    <View style={{
      width: size, height: size, borderRadius: size / 2,
      backgroundColor: tone === 'primary' ? colors.primary : t.fg,
      alignItems: 'center', justifyContent: 'center', flexShrink: 0,
    }}>
      <RNText style={{ ...type.small, fontWeight: '700', color: '#fff', fontSize: size * 0.46 }}>{n}</RNText>
    </View>
  );
}

// ── buttons ─────────────────────────────────────────────────────────────────
const BUTTON_TONES = {
  primary: { bg: colors.primary,     fg: '#fff',           border: 'transparent', hover: colors.primaryDark },
  gold:    { bg: palette.gold500,    fg: '#241900',        border: 'transparent' },
  danger:  { bg: colors.danger,      fg: '#fff',           border: 'transparent' },
  success: { bg: colors.success,     fg: '#fff',           border: 'transparent' },
  outline: { bg: colors.card,        fg: colors.text,      border: palette.ink200, hover: colors.surfaceAlt },
  subtle:  { bg: colors.primarySoft, fg: colors.primary,   border: 'transparent', hover: colors.borderSoft },
  ghost:   { bg: 'transparent',      fg: colors.primary,   border: 'transparent', hover: colors.primarySoft },
  chrome:  { bg: 'rgba(255,255,255,0.14)', fg: '#fff',     border: 'rgba(255,255,255,0.22)' },
};

/**
 * `label`/`tone` are accepted alongside `title`/`variant`.
 *
 * Not a nicety. The kit settled on `title` and `variant`; thirty-six calls
 * across the office screens were written with `label` and `tone` and nobody
 * noticed, because a Button with no `title` renders as an empty primary
 * button rather than as an error. A row of blank buttons on the collections
 * screen is a thing a school reports as "the app is broken" — correctly.
 *
 * Accepting both is one line here against thirty-six edits that would go
 * stale the next time somebody writes the other one from memory.
 */
export function Button({
  title, label, onPress, disabled, busy, variant, tone, size = 'md',
  icon, iconRight, full = true, style, accessibilityLabel,
}) {
  const text = title ?? label;
  const t = BUTTON_TONES[variant || tone] || BUTTON_TONES.primary;
  const layout = useLayout();
  const [hover, setHover] = useState(false);
  // Under a thumb nothing is shorter than 44, however small it is drawn; under
  // a mouse the small one can be.
  const touch = !layout.isDesktop;
  const dims = size === 'sm'
    ? { h: touch ? 44 : 34, ph: 12, fs: 13, icon: 16 }
    : size === 'lg'
      ? { h: 50, ph: 20, fs: 16, icon: 19 }
      : { h: touch ? 46 : 40, ph: 16, fs: touch ? 15 : 14, icon: 17 };
  const off = disabled || busy;

  return (
    <Press
      onPress={off ? undefined : onPress}
      disabled={off}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel || text}
      accessibilityState={{ disabled: !!off, busy: !!busy }}
      onHoverIn={() => setHover(true)} onHoverOut={() => setHover(false)}
      style={{ alignSelf: full ? 'stretch' : 'flex-start', maxWidth: '100%' }}
    >
      <View
        style={[
          styles.btn,
          {
            backgroundColor: hover && !off ? (t.hover || t.bg) : t.bg,
            borderColor: t.border,
            borderWidth: t.border === 'transparent' ? 0 : 1,
            paddingVertical: 6,
            paddingHorizontal: dims.ph,
            minHeight: dims.h,
            borderRadius: radius.control,
            opacity: off ? 0.45 : 1,
          },
          style,
        ]}
      >
        {busy
          ? <Spinner size={dims.icon} color={t.fg} track={(variant || tone || 'primary') === 'primary' ? 'rgba(255,255,255,0.32)' : colors.border} />
          : (icon ? <Icon name={icon} size={dims.icon} color={t.fg} /> : null)}
        <RNText numberOfLines={1} style={{ ...type.body, color: t.fg, fontWeight: '600', fontSize: dims.fs, lineHeight: dims.fs + 5, flexShrink: 1 }}>
          {text}
        </RNText>
        {iconRight ? <Icon name={iconRight} size={dims.icon} color={t.fg} /> : null}
      </View>
    </Press>
  );
}

export function IconButton({ name, onPress, tone = 'subtle', size = 40, color, disabled, label, badge }) {
  const layout = useLayout();
  const [hover, setHover] = useState(false);
  // Drawn at `size`, pressed at 44 on anything with a thumb over it.
  const reach = layout.isDesktop ? size : Math.max(44, size);
  const t = tone === 'chrome'
    ? { bg: 'rgba(255,255,255,0.13)', fg: '#fff' }
    : tone === 'plain'
      ? { bg: 'transparent', fg: colors.muted }
      : tone === 'surface'
        ? { bg: colors.card, fg: colors.text }
        : { bg: 'transparent', fg: colors.textSoft };
  return (
    <Press
      onHoverIn={() => setHover(true)} onHoverOut={() => setHover(false)}
      onPress={disabled ? undefined : onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={{ opacity: disabled ? 0.45 : 1 }}
    >
      <View style={{
        width: reach, height: reach, borderRadius: radius.control,
        backgroundColor: hover && !disabled && tone !== 'chrome' && !color ? colors.borderSoft : t.bg,
        alignItems: 'center', justifyContent: 'center',
      }}>
        <Icon name={name} size={Math.max(16, Math.round(size * 0.52))} color={color || t.fg} />
        {badge ? <View style={styles.dotBadge} /> : null}
      </View>
    </Press>
  );
}

// Floating action — the phone's "add one". On a desktop the same action is a
// button in the section header, so this only draws where it belongs.
export function Fab({ name = 'plus', label, onPress }) {
  const layout = useLayout();
  if (!layout.isPhone) return null;
  return (
    <Appear from="down" distance={16} delay={120}>
      <Press onPress={onPress} accessibilityRole="button" accessibilityLabel={label} style={styles.fabWrap}>
        <View style={[styles.fab, shadow.floating]}>
          <Icon name={name} size={22} color="#fff" />
          {label ? <RNText style={{ ...type.body, color: '#fff', fontWeight: '700' }}>{label}</RNText> : null}
        </View>
      </Press>
    </Appear>
  );
}

// ── inputs ──────────────────────────────────────────────────────────────────
//
// `date` turns the field into the browser's own date picker. Asking somebody to
// type "2026-09-14" in that order, with those dashes, is asking them to fill in
// a database column. A phone still gets the typed field, with a number pad.
export function Field({ label, value, onChangeText, hint, error, icon, right, style, inputStyle, date, ...rest }) {
  const [focused, setFocused] = useState(false);
  const picker = date && Platform.OS === 'web';
  const spoken = rest.accessibilityLabel || label || rest.placeholder;
  return (
    <View style={[{ marginBottom: spacing.md }, style]}>
      {label ? (
        <RNText style={[type.small, { color: colors.textSoft, fontWeight: '500', marginBottom: 6 }]}>{label}</RNText>
      ) : null}
      <View style={[
        styles.inputWrap,
        focused && styles.inputOn,
        error && { borderColor: colors.danger },
      ]}>
        {icon ? <Icon name={icon} size={17} color={focused ? colors.primary : colors.faint} /> : null}
        {picker ? React.createElement('input', {
          type: 'date', value: value || '', 'aria-label': spoken,
          disabled: rest.editable === false,
          onChange: (e) => onChangeText && onChangeText(e.target.value),
          onFocus: () => setFocused(true), onBlur: () => setFocused(false),
          style: DATE_INPUT,
        }) : (
          <TextInput
            value={value}
            onChangeText={onChangeText}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            placeholderTextColor={colors.muted}
            {...(date ? { placeholder: 'YYYY-MM-DD', maxLength: 10, keyboardType: 'numbers-and-punctuation' } : null)}
            style={[styles.input, inputStyle]}
            {...rest}
            accessibilityLabel={spoken}
          />
        )}
        {right || null}
      </View>
      {error
        ? <RNText style={[type.small, { color: colors.danger, marginTop: 5 }]}>{error}</RNText>
        : hint ? <Muted style={{ marginTop: 5 }}>{hint}</Muted> : null}
    </View>
  );
}

export function TextArea(props) {
  return (
    <Field
      {...props}
      multiline
      numberOfLines={props.numberOfLines || 4}
      inputStyle={[{ minHeight: (props.numberOfLines || 4) * 21, paddingTop: 10, textAlignVertical: 'top' }, props.inputStyle]}
    />
  );
}

/**
 * A choice, as a field that opens a panel.
 *
 * This used to be a wall of pills. It read acceptably with four options and
 * badly with eleven: the form lost its shape, every class in the school shouted
 * at the same volume, and on a phone the "Class" and "Subject" pickers together
 * pushed the actual work off the bottom of the screen.
 *
 * So a Select is now one closed row that states the current answer, and a panel
 * that opens over the page to change it. The panel is a bottom sheet on a phone
 * — the thumb is at the bottom of the phone, not the top — and a popover
 * anchored under the field on a tablet or a desktop, where there is a pointer
 * and the field has a fixed position on screen worth pointing back at.
 *
 * Inside the panel each option is a row, not a pill: a leading marker, the name
 * at reading weight, whatever qualifies it underneath in muted text, and a tick
 * on the one in force. Rows can be searched once there are more than eight of
 * them, and grouped when the options come with a `group`.
 *
 * Props are unchanged from the pill version, so every existing call site keeps
 * working; `columns` is accepted and ignored.
 */
export function Select({
  label, value, options, onChange, hint, error,
  empty = 'Nothing to choose from.',
  placeholder = 'Choose…',
  loading, loadingLabel = 'Loading…',
  title, icon, groups, searchable, disabled,
  last, // nothing follows it in its card, so it brings no space of its own
  columns, // accepted for compatibility with the pill version; no longer used
}) {
  const list = options || [];
  const layout = useLayout();
  const reduced = useReducedMotion();
  const triggerRef = useRef(null);
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState(null);
  const [query, setQuery] = useState('');
  const [group, setGroup] = useState(null);
  const t = useRef(new Animated.Value(0)).current;

  const selected = useMemo(
    () => list.find(o => String(o.value) === String(value)) || null,
    [list, value],
  );

  const groupList = useMemo(() => {
    if (groups && groups.length) return groups;
    const seen = [];
    for (const o of list) {
      if (o.group && !seen.some(g => g.value === o.group)) seen.push({ value: o.group, label: o.group });
    }
    return seen.length > 1 ? seen : [];
  }, [groups, list]);

  // The reference has no search box, and for a school it does not need one: a
  // basic school has eleven or twelve classes and the level tabs already cut
  // that to three or four. The box only appears for a list long enough that
  // scanning it is genuinely work — a roll of pupils, not a rack of classes.
  const showSearch = searchable != null ? searchable : list.length > 14;
  const showGroups = groupList.length > 1 && list.length > 6;

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return list.filter(o => {
      if (group && o.group !== group) return false;
      if (!q) return true;
      return `${o.label || ''} ${o.note || ''}`.toLowerCase().includes(q);
    });
  }, [list, query, group]);

  const close = useCallback(() => setOpen(false), []);

  const openPanel = useCallback(() => {
    if (disabled || list.length === 0) return;
    setQuery('');
    const node = triggerRef.current;
    if (node && node.measureInWindow) {
      node.measureInWindow((x, y, width, height) => {
        setAnchor({ x, y, width, height });
        setOpen(true);
      });
    } else {
      setAnchor(null);
      setOpen(true);
    }
  }, [disabled, list.length]);

  React.useEffect(() => {
    if (!open) return undefined;
    t.setValue(reduced ? 1 : 0);
    const a = Animated.timing(t, {
      toValue: 1, duration: reduced ? 0 : motion.fast,
      easing: EASE_OUT, useNativeDriver: Platform.OS !== 'web',
    });
    a.start();
    return () => a.stop();
  }, [open, t, reduced]);

  // Escape closes it in a browser, as every other dropdown on the machine does.
  React.useEffect(() => {
    if (!open || Platform.OS !== 'web' || typeof document === 'undefined') return undefined;
    const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); } };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [open]);

  const choose = useCallback((o) => {
    setOpen(false);
    if (onChange) onChange(o.value);
  }, [onChange]);

  const emptied = list.length === 0;

  return (
    <View style={{ marginBottom: last ? 0 : spacing.md }}>
      {label ? (
        <RNText style={[type.small, { color: colors.textSoft, fontWeight: '500', marginBottom: 6 }]}>{label}</RNText>
      ) : null}

      {loading ? (
        // The second half of a cascade, waiting on the first. The field keeps
        // its place in the form and says what it is doing, rather than being
        // absent and then shoving the rest of the screen down when it arrives.
        <View style={[styles.selectTrigger, styles.selectTriggerOff]}>
          <Spinner size={18} />
          <RNText numberOfLines={1} style={{ ...type.body, color: colors.muted, flex: 1 }}>{loadingLabel}</RNText>
        </View>
      ) : emptied ? (
        <View style={[styles.selectTrigger, styles.selectTriggerOff]}>
          <RNText numberOfLines={2} style={{ ...type.small, color: colors.muted, flex: 1 }}>{empty}</RNText>
        </View>
      ) : (
        <View ref={triggerRef} collapsable={false}>
          <Press onPress={openPanel} disabled={disabled}
            accessibilityRole="button"
            accessibilityLabel={label || title ? `${label || title}: ${selected ? selected.label : placeholder}` : (selected ? selected.label : placeholder)}
            accessibilityState={{ expanded: open, disabled: !!disabled }}>
            <View style={[
              styles.selectTrigger,
              open && styles.selectTriggerOpen,
              disabled && styles.selectTriggerOff,
            ]}>
              {icon ? <Icon name={icon} size={17} color={colors.muted} /> : null}
              <View style={{ flex: 1, minWidth: 0 }}>
                <RNText numberOfLines={1} style={{
                  ...type.body, fontWeight: selected ? '500' : '400',
                  color: selected ? colors.text : colors.muted,
                }}>{selected ? selected.label : placeholder}</RNText>
                {selected && selected.note ? (
                  <RNText numberOfLines={1} style={{ ...type.small, color: colors.muted, marginTop: 1 }}>
                    {selected.note}
                  </RNText>
                ) : null}
              </View>
              <View style={styles.selectCaret}>
                <Icon name="chevron" size={14} color={open ? colors.primary : colors.textSoft}
                  style={{ transform: [{ rotate: open ? '270deg' : '90deg' }] }} />
              </View>
            </View>
          </Press>
        </View>
      )}

      {error
        ? <RNText style={[type.small, { color: colors.danger, marginTop: 5 }]}>{error}</RNText>
        : hint ? <Muted style={{ marginTop: 6 }}>{hint}</Muted> : null}

      {open ? (
        <SelectPanel
          t={t} layout={layout} anchor={anchor} onClose={close}
          title={title || label || 'Choose'}
          showSearch={showSearch} query={query} onQuery={setQuery}
          groups={showGroups ? groupList : null} group={group} onGroup={setGroup}
          options={shown} value={value} onChoose={choose}
        />
      ) : null}
    </View>
  );
}

/**
 * The panel itself: a white card of rows, under the field it belongs to.
 *
 * Two things it deliberately is not:
 *
 *   It is not a bottom sheet on a phone. It was, and rising from the bottom of
 *   the screen put the list as far as it is possible to get from the field you
 *   tapped — you press "Class" at the top of a form and the answer appears by
 *   your other thumb. It is anchored under the field on every screen size.
 *
 *   It is not held to a fixed height. It takes the room that is actually below
 *   the field, down to a margin off the bottom of the window. A list of eleven
 *   classes on a tall phone shows eleven classes; the same list on a short
 *   laptop scrolls. Capping it at 420px made every panel scroll on a screen
 *   with space to spare.
 */
function SelectPanel({
  t, layout, anchor, onClose, title,
  showSearch, query, onQuery, groups, group, onGroup,
  options, value, onChoose,
}) {
  // Where it sits: under the field if there is any room, above it when there
  // genuinely is not, and never past the edge of the window on either side.
  const frame = useMemo(() => {
    const gap = 6;
    const margin = spacing.md;
    if (!anchor) {
      return {
        left: margin, right: margin,
        top: Math.round(layout.height * 0.12),
        maxHeight: Math.round(layout.height * 0.7),
      };
    }
    // As wide as the field, so the open panel reads as the field expanding
    // rather than as a separate object that happens to be nearby. Clamped so a
    // full-width desktop form does not produce a menu the width of a cinema.
    const width = Math.min(
      Math.max(anchor.width, 260), 460,
      Math.max(240, layout.width - margin * 2),
    );
    const left = Math.min(
      Math.max(margin, anchor.x),
      Math.max(margin, layout.width - width - margin),
    );
    const below = layout.height - (anchor.y + anchor.height) - gap - margin;
    const above = anchor.y - gap - margin;
    const flip = below < 220 && above > below;
    return {
      left, width,
      top: flip ? undefined : anchor.y + anchor.height + gap,
      bottom: flip ? layout.height - anchor.y + gap : undefined,
      maxHeight: Math.max(180, flip ? above : below),
    };
  }, [anchor, layout.width, layout.height]);

  const tabs = groups ? [{ value: null, label: 'All' }, ...groups] : null;

  return (
    <RNModal transparent animationType="none" visible onRequestClose={onClose}>
      <Animated.View style={[StyleSheet.absoluteFill, {
        backgroundColor: 'rgba(14,11,36,0.10)', opacity: t,
      }]}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityLabel="Close" />
      </Animated.View>

      <View pointerEvents="box-none" style={StyleSheet.absoluteFill}>
        <Animated.View
          style={[
            { position: 'absolute' }, frame,
            {
              opacity: t,
              transform: [
                { translateY: t.interpolate({ inputRange: [0, 1], outputRange: [-6, 0] }) },
                { scale: t.interpolate({ inputRange: [0, 1], outputRange: [0.985, 1] }) },
              ],
            },
          ]}>

          {/* One plain card, opening from the field. Where the list has groups
              they sit across the top as the same underlined tabs every module
              uses. Tapping anywhere outside closes it. */}
          <View style={[styles.selectCard, shadow.floating]}>
            {tabs ? (
              <View style={styles.selectTabs}>
                <TabRail value={group || ''} onChange={(v) => onGroup(v || null)}
                  tabs={tabs.map(g => ({ id: g.value || '', label: groupName(g.label) }))} />
              </View>
            ) : null}
            {showSearch ? (
              <View style={{ paddingHorizontal: spacing.md, paddingTop: spacing.md }}>
                <SearchField value={query} onChangeText={onQuery} placeholder="Type to narrow the list…"
                  onClear={() => onQuery('')} />
              </View>
            ) : null}

            <ScrollView
              style={{ flexGrow: 0, flexShrink: 1 }}
              contentContainerStyle={{ paddingVertical: 6 }}
              keyboardShouldPersistTaps="handled">
              {options.length === 0 ? (
                <View style={{ padding: spacing.xl, alignItems: 'center' }}>
                  <Muted>Nothing here matches that.</Muted>
                </View>
              ) : options.map((o, i) => {
                const on = String(o.value) === String(value);
                return (
                  <Press key={`${String(o.value)}-${i}`} onPress={() => onChoose(o)}
                    accessibilityRole="radio" accessibilityState={{ selected: on }}>
                    <View style={styles.optionRow}>
                      <View style={[styles.optionMark, on && styles.optionMarkOn]}>
                        {o.icon
                          ? <Icon name={o.icon} size={17} color={on ? '#fff' : colors.textSoft} />
                          : (
                            <RNText numberOfLines={1} style={{
                              ...type.small, fontWeight: '600', fontSize: 12,
                              color: on ? '#fff' : colors.textSoft,
                            }}>{o.mark || initialsOf(o.label)}</RNText>
                          )}
                      </View>
                      <View style={{ flex: 1, minWidth: 0 }}>
                        <RNText numberOfLines={1} style={{
                          ...type.body, fontWeight: on ? '600' : '500',
                          color: on ? colors.primary : colors.text,
                        }}>{o.label}</RNText>
                        {o.note ? (
                          <RNText numberOfLines={1} style={{ ...type.small, color: colors.muted, marginTop: 2 }}>
                            {o.note}
                          </RNText>
                        ) : null}
                      </View>
                      {o.meta ? (
                        <RNText numberOfLines={1} style={{ ...type.small, color: colors.muted }}>{o.meta}</RNText>
                      ) : null}
                      {on ? <Icon name="tick" size={18} color={colors.primary} /> : null}
                    </View>
                    {/* Inset rule: it starts where the text starts, so the run
                        of circles down the left edge is unbroken. */}
                    {i < options.length - 1 ? <View style={styles.optionRule} /> : null}
                  </Press>
                );
              })}
            </ScrollView>
          </View>
        </Animated.View>
      </View>
    </RNModal>
  );
}

// The school's levels are stored in lower case; JHS is an abbreviation.
const groupName = (l) => (/^(jhs|shs)$/i.test(l) ? String(l).toUpperCase() : l);

// The fallback marker on an option row, used when the option carries no `mark`
// of its own. Word initials, plus a trailing number when the name ends in one:
// "Basic 4" → B4, "Nursery 1" → N1, "English Language" → EL, "Cash" → CA.
//
// It reads the FIRST letter of each word. Reading whatever letter happened to
// sit before the digit is how "Basic 1" once came out as "C1".
function initialsOf(label) {
  const s = String(label || '').trim();
  if (!s) return '—';
  const words = s.split(/\s+/).filter(Boolean);
  const tail = words.length > 1 && /^\d+$/.test(words[words.length - 1])
    ? words.pop()
    : null;
  const letters = words
    .map(w => (w.match(/[A-Za-z0-9]/) || [''])[0])
    .join('')
    .toUpperCase();
  if (tail) return `${letters.slice(0, 2)}${tail}`.slice(0, 3);
  if (letters.length > 1) return letters.slice(0, 2);
  return s.replace(/[^A-Za-z0-9]/g, '').slice(0, 2).toUpperCase() || '—';
}

export function SearchField({ value, onChangeText, placeholder = 'Search…', onClear }) {
  const [focused, setFocused] = useState(false);
  return (
    <View style={[styles.search, focused && styles.inputOn]}>
      <Icon name="search" size={17} color={colors.faint} />
      <TextInput
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={colors.muted}
        onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
        style={styles.input}
        returnKeyType="search"
        accessibilityLabel={placeholder}
      />
      {value ? (
        <IconButton name="close" size={26} tone="plain" color={colors.muted}
          onPress={() => (onClear ? onClear() : onChangeText(''))} label="Clear search" />
      ) : null}
    </View>
  );
}

export function DateField({ label, value, onChange, hint }) {
  return (
    <Field date label={label} value={value} onChangeText={onChange} hint={hint}
      icon={Platform.OS === 'web' ? undefined : 'calendar'} />
  );
}

// ── rows, lists and tables ──────────────────────────────────────────────────
export function Row({ left, right, onPress, style }) {
  const body = (
    <View style={[styles.row, style]}>
      <View style={{ flex: 1, minWidth: 0 }}>{left}</View>
      <View style={{ alignItems: 'flex-end' }}>{right}</View>
    </View>
  );
  return onPress ? <Press onPress={onPress}>{body}</Press> : body;
}

/**
 * The workhorse row: a mark on the left, a name and a line of detail, and
 * whatever the row is worth on the right. A face beats an icon wherever there
 * is one — a teacher scanning a roll recognises the photograph long before the
 * name.
 */
export function ListRow({ title, subtitle, meta, icon, iconTone, right, actions, onPress, badge, avatar, style, last }) {
  // Two buttons beside a name leave the name four words wide on a handset, so
  // there they go on a line of their own.
  const below = useLayout().isPhone;
  const body = (
    <View style={[styles.listRow, !last && styles.listRowDivider, style]}>
      {avatar || (icon ? <IconTile name={icon} tone={iconTone} size={38} /> : null)}
      <View style={{ flex: 1, minWidth: 0 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <RNText numberOfLines={2} style={{ ...type.body, fontWeight: '600', color: colors.text, flexShrink: 1 }}>{title}</RNText>
          {badge ? <View style={{ flexShrink: 0 }}>{badge}</View> : null}
        </View>
        {subtitle ? <Muted numberOfLines={1} style={{ marginTop: 2 }}>{subtitle}</Muted> : null}
        {meta ? <View style={{ marginTop: 6 }}>{meta}</View> : null}
        {actions && below ? <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8 }}>{actions}</View> : null}
      </View>
      {right ? <View style={{ alignItems: 'flex-end', flexShrink: 0 }}>{right}</View> : null}
      {actions && !below ? <View style={{ flexDirection: 'row', gap: 8, flexShrink: 0 }}>{actions}</View> : null}
      {onPress ? <Icon name="chevron" size={16} color={colors.faint} /> : null}
    </View>
  );
  return onPress ? <Press onPress={onPress} hover accessibilityRole="button">{body}</Press> : body;
}

/**
 * A settings-style row: tinted icon, label, chevron. Distinct from ListRow —
 * this one is navigation, so it has no subtitle, no figure, and a fixed height
 * that makes a column of them scan as a menu rather than as data.
 */
export function MenuRow({ icon, label, iconTone = 'primary', onPress, right, danger, last, hint }) {
  return (
    <Press onPress={onPress} hover accessibilityRole="button" accessibilityLabel={label}>
      <View style={[styles.menuRow, !last && styles.listRowDivider]}>
        <IconTile name={icon} tone={danger ? 'danger' : iconTone} size={34} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <RNText numberOfLines={1} style={{
            ...type.body, fontWeight: '500',
            color: danger ? colors.danger : colors.text,
          }}>{label}</RNText>
          {hint ? <Muted numberOfLines={1} style={{ marginTop: 1 }}>{hint}</Muted> : null}
        </View>
        {right || null}
        {onPress && !danger ? <Icon name="chevron" size={15} color={colors.faint} /> : null}
      </View>
    </Press>
  );
}

export function Divider({ style }) { return <View style={[styles.divider, style]} />; }

/**
 * A table where there is room for one, and stacked rows where there is not.
 * A broadsheet of thirteen subjects has to be readable on a handset, and a
 * table squeezed to 360px is not it.
 */
export function DataTable({ columns, rows, keyExtractor, onRowPress, empty = 'Nothing to show.', dense }) {
  const layout = useLayout();
  const key = keyExtractor || ((r, i) => String(r.id ?? i));

  if (!rows || rows.length === 0) {
    return <View style={{ paddingVertical: spacing.lg }}><Muted>{empty}</Muted></View>;
  }

  if (!layout.canTable) {
    return (
      <View>
        {rows.map((r, i) => (
          <StackRow key={key(r, i)} order={i} columns={columns} row={r}
            last={i === rows.length - 1} onPress={onRowPress} />
        ))}
      </View>
    );
  }

  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ minWidth: '100%' }}>
      <View style={{ flex: 1, minWidth: '100%' }}>
        <View style={styles.tableHead}>
          {columns.map(c => (
            <View key={c.key} style={{ width: c.width, flex: c.width ? undefined : 1, alignItems: align(c.align) }}>
              <Micro color={colors.muted}>{c.label}</Micro>
            </View>
          ))}
        </View>
        {rows.map((r, i) => {
          const body = (
            <View style={[styles.tableRow, dense && { paddingVertical: 8 }]}>
              {columns.map(c => (
                <View key={c.key} style={{ width: c.width, flex: c.width ? undefined : 1, alignItems: align(c.align) }}>
                  {inked(c.render ? c.render(r) : (r[c.key] ?? '—'), c)}
                </View>
              ))}
            </View>
          );
          return onRowPress
            ? <Press key={key(r, i)} hover onPress={() => onRowPress(r)}>{body}</Press>
            : <View key={key(r, i)}>{body}</View>;
        })}
      </View>
    </ScrollView>
  );
}

// A column's renderer may hand back plain text. Dropped into a View as it is, a
// browser sets it in its own serif — so it is wrapped here, once.
const isBlank = (v) => v == null || v === '' || v === '—' || v === false
  || (React.isValidElement(v) && v.type === RNText && isBlank(v.props.children));

// `canteen_supplies` is what the ledger stores, not what a person reads.
const sentence = (s) => { const t = String(s).replace(/_/g, ' '); return t.charAt(0).toUpperCase() + t.slice(1); };

function inked(v, c = {}, style) {
  if (c.key === 'category' && typeof v === 'string') v = sentence(v);
  if (typeof v !== 'string' && typeof v !== 'number') return v;
  return (
    <RNText numberOfLines={2} style={[
      type.small, { color: colors.textSoft, textAlign: c.align === 'right' ? 'right' : 'left' },
      c.align === 'right' && { color: colors.text, fontVariant: ['tabular-nums'] }, style,
    ]}>{v}</RNText>
  );
}

const TITLE_KEYS = /^(name|full_name|student|student_name|pupil|staff|staff_name|person|title|subject|item|item_name|description|label|payee)$/i;

/**
 * A table's row on a phone: what it is on the left, what it comes to on the
 * right, the rest on a line beneath, and anything to press under that.
 *
 * It used to be a bordered card per row with every column on its own line —
 * eight lines for one member of staff, five people to a screen, and a card
 * inside a card. This is a list, so a thumb can run down it.
 *
 * Which column is which is worked out from the columns themselves: the name is
 * the one that names, the figure is the last right-aligned one, a column with
 * no heading holds buttons. A table that knows better says so with
 * `phone: 'title' | 'value' | 'hide'`.
 */
// A badge that says Active, or a class name, needs no word under it.
const SELF_EVIDENT = /^time$|^(status|class_name|class|amount|state)$/;

function StackRow({ columns, row, onPress, last, order }) {
  const cells = columns
    .filter(c => c.phone !== 'hide')
    .map(c => ({ c, v: c.render ? c.render(row) : row[c.key] }))
    .filter(x => !isBlank(x.v));
  const actions = cells.filter(x => !x.c.label && x.c.phone !== 'title');
  const named = cells.filter(x => x.c.label || x.c.phone === 'title');
  const title = named.find(x => x.c.phone === 'title')
    || named.find(x => TITLE_KEYS.test(x.c.key)) || named[0];
  const value = named.find(x => x.c.phone === 'value')
    || [...named].reverse().find(x => x !== title && x.c.align === 'right');
  const rest = named.filter(x => x !== title && x !== value);

  const body = (
    <View style={[styles.stackRow, !last && styles.listRowDivider]}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.md }}>
        <View style={{ flex: 1, minWidth: 0 }}>
          {title ? inked(title.v, {}, { ...type.body, fontWeight: '600', color: colors.text }) : null}
        </View>
        {value ? (
          <View style={{ alignItems: 'flex-end', flexShrink: 0, maxWidth: '50%' }}>
            {inked(value.v, value.c, { ...type.body, fontWeight: '600' })}
            {SELF_EVIDENT.test(value.c.key) ? null : <RNText numberOfLines={1} style={{ ...type.micro, fontWeight: '400', color: colors.muted }}>{value.c.label}</RNText>}
          </View>
        ) : null}
        {onPress ? <Icon name="chevron" size={16} color={colors.faint} /> : null}
      </View>
      {rest.length ? (
        <View style={styles.stackRest}>
          {rest.map(x => (
            <View key={x.c.key} style={styles.stackPair}>
              <RNText style={{ ...type.small, color: colors.muted }}>{x.c.label}</RNText>
              <View style={{ flexShrink: 1, minWidth: 0 }}>{inked(x.v, {}, { color: colors.text })}</View>
            </View>
          ))}
        </View>
      ) : null}
      {actions.length ? (
        <View style={styles.stackActions}>
          {actions.map(x => <View key={x.c.key}>{inked(x.v, x.c)}</View>)}
        </View>
      ) : null}
    </View>
  );
  const shown = onPress ? <Press onPress={() => onPress(row)} accessibilityRole="button">{body}</Press> : body;
  // The rows a person can see come in one after another; the hundredth does not.
  return order < 10 ? <Appear delay={Math.min(order, motion.staggerMax) * motion.stagger}>{shown}</Appear> : shown;
}

const align = (a) => (a === 'right' ? 'flex-end' : a === 'center' ? 'center' : 'flex-start');

// ── figures ─────────────────────────────────────────────────────────────────
/**
 * A figure that counts up to itself once: 140, GHS 36,770.00, 50%. Anything
 * with words or two numbers in it ("0 of 12", "First Term") is left alone.
 */
function useFigure(value) {
  const m = /^(GHS |-)?([\d,]+)(\.\d+)?(%)?$/.exec(String(value ?? ''));
  const n = m ? Number((m[2] + (m[3] || '')).replace(/,/g, '')) : 0;
  const at = useCountUp(n, { enabled: !!m && n > 0 });
  if (!m || at === n) return value;
  const places = m[3] ? m[3].length - 1 : 0;
  const [whole, part] = at.toFixed(places).split('.');
  const grouped = m[2].includes(',') || n < 1000 ? whole.replace(/\B(?=(\d{3})+$)/g, ',') : whole;
  return `${m[1] || ''}${grouped}${part ? `.${part}` : ''}${m[4] || ''}`;
}

/** "0", "GHS 0.00", "0%", "—": a figure with nothing wrong with it. */
const isNothing = (v) => v == null || !/[1-9]/.test(String(v));

/**
 * One figure, its name above it and what qualifies it below.
 *
 * The figure is ink. It turns red or amber only when it is bad news AND there
 * is some of it: "GHS 0.00 outstanding" in red is an alarm about nothing, and
 * a row of four figures in four colours has told the reader nothing either.
 */
export function StatCard({ label, value, tone, icon, note, action, extra, onPress, style }) {
  const inside = useContext(OnSurfaceCtx);
  const layout = useLayout();
  const shown = useFigure(value);
  const fg = isNothing(value) ? colors.text
    : tone === 'danger' ? colors.danger
    : tone === 'warning' ? colors.warning
    : colors.text;
  const body = (
    <View style={[styles.stat, inside && styles.statFlat, style]}>
      <View style={{ flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 8 }}>
        <RNText numberOfLines={2} style={{ ...type.small, color: colors.muted, flexShrink: 1 }}>{label}</RNText>
        {icon ? (!layout.isDesktop && !inside
          ? <IconTile name={icon} size={32} />
          : <Icon name={icon} size={17} color={colors.faint} />) : null}
      </View>
      <RNText
        // Shrinks to fit on a phone app. A browser cannot, so there it may wrap:
        // half an amount of money is worse than two lines of it.
        numberOfLines={Platform.OS === 'web' ? 2 : 1} adjustsFontSizeToFit minimumFontScale={0.6}
        style={{ ...type.numeric, fontSize: figureSize(value), lineHeight: 30, color: fg, marginTop: 4 }}
        // Read out as it ends up, not as it counts.
        accessibilityLabel={shown === value ? undefined : String(value)}
      >{shown}</RNText>
      {note ? <RNText numberOfLines={2} style={{ ...type.micro, fontWeight: '400', color: colors.muted, marginTop: 2 }}>{note}</RNText> : null}
      {extra || null}
      {typeof action === 'string'
        ? <RNText style={{ ...type.small, color: colors.primary, fontWeight: '600', marginTop: 8 }}>{action}</RNText>
        : action || null}
    </View>
  );
  return onPress
    ? <Press onPress={onPress} accessibilityRole="button" style={{ flexGrow: 1 }} fill>{body}</Press>
    : body;
}

/**
 * Lays cards out in the number of columns the window can take.
 *
 * The width is measured rather than expressed as a percentage. A percentage
 * basis of 25% for four columns plus three 12px gaps comes to more than the
 * container, so the fourth card wrapped onto its own line and every four-card
 * row in the app rendered as three-and-one.
 */
export function Grid({ children, min = 168, gap = spacing.md, columns, stagger = true }) {
  const layout = useLayout();
  const [width, setWidth] = useState(0);
  const items = React.Children.toArray(children).filter(Boolean);
  const most = columns || layout.columns;
  // Four in a row of three leaves one on its own under them. Two and two.
  const wanted = !columns && most === 3 && items.length === 4 ? 2 : most;

  const fit = width > 0 ? Math.max(1, Math.floor((width + gap) / (min + gap))) : wanted;
  const cols = Math.max(1, Math.min(wanted, fit, items.length || 1));
  const basis = width > 0 ? (width - gap * (cols - 1)) / cols : undefined;

  return (
    <View onLayout={e => setWidth(e.nativeEvent.layout.width)} style={{ flexDirection: 'row', flexWrap: 'wrap', gap }}>
      {items.map((child, i) => {
        const cell = (
          <View
            key={i}
            style={basis
              ? { width: basis, flexGrow: 0, flexShrink: 0 }
              : { flexGrow: 1, flexBasis: `${Math.floor(1000 / cols) / 10}%`, minWidth: min }}
          >
            {child}
          </View>
        );
        return stagger
          ? <Appear key={i} delay={Math.min(i, motion.staggerMax) * motion.stagger} distance={6} fill
              style={basis ? { width: basis } : { flexGrow: 1, flexBasis: `${Math.floor(1000 / cols) / 10}%`, minWidth: min }}>
              {child}
            </Appear>
          : cell;
      })}
    </View>
  );
}

export function ProgressBar({ value, max = 100, tone = 'primary', height = 9, label }) {
  const pct = Math.max(0, Math.min(100, max > 0 ? (value / max) * 100 : 0));
  const w = useEased(pct);
  const fill = tone === 'success' ? colors.success : tone === 'danger' ? colors.danger
    : tone === 'warning' ? colors.warning : colors.primary;
  return (
    <View>
      {label ? (
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginBottom: 6, gap: 8 }}>
          <Muted numberOfLines={1} style={{ flexShrink: 1 }}>{label}</Muted>
          <RNText style={{ ...type.small, fontWeight: '700', color: colors.text, fontVariant: ['tabular-nums'] }}>{Math.round(pct)}%</RNText>
        </View>
      ) : null}
      <View
        accessibilityRole="progressbar"
        accessibilityValue={{ min: 0, max: 100, now: Math.round(pct) }}
        style={{ height, borderRadius: height, backgroundColor: colors.borderSoft, overflow: 'hidden' }}
      >
        <Animated.View style={{
          width: w.interpolate({ inputRange: [0, 100], outputRange: ['0%', '100%'] }),
          height: '100%', borderRadius: height, backgroundColor: fill,
        }} />
      </View>
    </View>
  );
}

/**
 * A proportion as a ring, for the one figure a screen is really about.
 *
 * Drawn as a dial of segments rather than as two clipped half-discs. The
 * half-disc trick is the usual way to do this without SVG and it needs
 * `transformOrigin`, which the React Native version this app ships does not
 * support — the first build of this component rendered a full ring at 0%,
 * which is the worst possible failure for a progress indicator. Segments have
 * no such trap: each one is a bar placed by trigonometry, so what you compute
 * is exactly what is drawn, on a handset and in a browser alike.
 */
export function ProgressRing({ value = 0, size = 76, thickness = 8, tone = 'primary', label, spoken, segments = 44 }) {
  const reduced = useReducedMotion();
  const pct = Math.max(0, Math.min(100, Number(value) || 0));
  const fill = tone === 'success' ? colors.success : tone === 'danger' ? colors.danger
    : tone === 'warning' ? colors.warning : tone === 'chrome' ? '#fff' : colors.primary;
  const track = tone === 'chrome' ? 'rgba(255,255,255,0.24)' : colors.borderSoft;

  // Sweeps up to its value once, so the figure lands rather than appears.
  const [shown, setShown] = useState(reduced ? pct : 0);
  const raf = useRef(null);
  React.useEffect(() => {
    if (reduced) { setShown(pct); return undefined; }
    const from = shown; const t0 = Date.now();
    const tick = () => {
      const p = Math.min(1, (Date.now() - t0) / motion.slow);
      setShown(from + (pct - from) * (1 - Math.pow(1 - p, 4)));
      if (p < 1) raf.current = requestAnimationFrame(tick);
    };
    raf.current = requestAnimationFrame(tick);
    return () => { if (raf.current) cancelAnimationFrame(raf.current); };
    // `shown` is read once as a starting point, deliberately not a dependency.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pct, reduced]);

  const lit = Math.round((shown / 100) * segments);
  const r = (size - thickness) / 2;
  const round = 2 * Math.PI * r;
  const ring = (stroke, dash) => React.createElement('circle', {
    cx: size / 2, cy: size / 2, r, fill: 'none', stroke, strokeWidth: thickness,
    strokeLinecap: 'round', strokeDasharray: dash, transform: `rotate(-90 ${size / 2} ${size / 2})`,
  });
  const len = Math.max(4, thickness * 1.05);

  return (
    <View
      style={{ width: size, height: size }}
      accessibilityRole="progressbar"
      accessibilityLabel={spoken || label}
      accessibilityValue={{ min: 0, max: 100, now: Math.round(pct) }}
    >
      {/* A browser draws the arc itself; the phone, with no SVG to draw it
          with, places the segments described above. */}
      {Platform.OS === 'web' ? React.createElement('svg', {
        width: size, height: size, 'aria-hidden': true, style: { display: 'block' },
      }, ring(track), shown > 0.5 ? ring(fill, `${(shown / 100) * round} ${round}`) : null)
      : Array.from({ length: segments }).map((_, i) => {
        // Twelve o'clock is 0 and it runs clockwise, the way a person reads a
        // dial rather than the way trigonometry numbers one.
        const a = (i / segments) * Math.PI * 2 - Math.PI / 2;
        return (
          <View
            key={i}
            style={{
              position: 'absolute',
              left: size / 2 + Math.cos(a) * r - len / 2,
              top: size / 2 + Math.sin(a) * r - thickness / 2,
              width: len, height: thickness, borderRadius: thickness / 2,
              backgroundColor: i < lit ? fill : track,
              transform: [{ rotateZ: `${(a * 180) / Math.PI + 90}deg` }],
            }}
          />
        );
      })}
      <View style={{ ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center' }}>
        <RNText style={{
          ...type.body, fontWeight: '700', fontSize: Math.round(size * 0.25),
          color: tone === 'chrome' ? '#fff' : colors.text, fontVariant: ['tabular-nums'],
        }}>{Math.round(shown)}%</RNText>
        {label ? (
          <RNText numberOfLines={1} style={{
            ...type.small, fontSize: 12,
            color: tone === 'chrome' ? 'rgba(255,255,255,0.72)' : colors.muted,
          }}>{label}</RNText>
        ) : null}
      </View>
    </View>
  );
}

// ── labels ──────────────────────────────────────────────────────────────────
const BADGE_TONES = {
  neutral: { bg: colors.borderSoft,  fg: colors.textSoft },
  primary: { bg: colors.primarySoft, fg: colors.primary },
  success: { bg: palette.green100,   fg: palette.green700 },
  danger:  { bg: palette.red100,     fg: palette.red700 },
  warning: { bg: palette.amber100,   fg: palette.amber700 },
  info:    { bg: colors.primarySoft, fg: colors.primary },
  gold:    { bg: palette.gold100,    fg: palette.gold700 },
  data:    { bg: palette.teal100,    fg: palette.teal700 },
  pink:    { bg: palette.pink100,    fg: palette.pink600 },
  chrome:  { bg: 'rgba(255,255,255,0.16)', fg: '#fff' },
};

export function Badge({ label, tone = 'neutral', icon, style }) {
  const t = BADGE_TONES[tone] || BADGE_TONES.neutral;
  return (
    <View style={[styles.badge, { backgroundColor: t.bg }, style]}>
      {icon ? <Icon name={icon} size={11} color={t.fg} /> : null}
      <RNText numberOfLines={1} style={{ ...type.small, fontSize: 12, color: t.fg, fontWeight: '600' }}>{label}</RNText>
    </View>
  );
}

// Work a teacher has done that has not reached the school's computer yet. It
// gets its own mark everywhere it appears, because "saved" and "saved here,
// waiting" are not the same promise.
export function PendingBadge({ label = 'Waiting to sync' }) {
  return <Badge tone="data" icon="refresh" label={label} />;
}

/**
 * Two to four mutually exclusive views, with the selection sliding rather than
 * jumping. Above four, use `Tabs` — this one divides its width evenly and at
 * five options nothing is readable.
 */
export function SegmentedControl({ value, options, onChange, style }) {
  const [w, setW] = useState(0);
  const idx = Math.max(0, options.findIndex(o => String(o.value) === String(value)));
  const x = useEased(idx);
  const cell = options.length ? (w - 6) / options.length : 0;

  return (
    <View style={[styles.segment, style]} onLayout={e => setW(e.nativeEvent.layout.width)}>
      {cell > 0 ? (
        <Animated.View
          pointerEvents="none"
          style={[styles.segmentThumb, shadow.rest, {
            width: cell,
            transform: [{ translateX: x.interpolate({ inputRange: [0, 1], outputRange: [0, cell] }) }],
          }]}
        />
      ) : null}
      {options.map(o => {
        const on = String(o.value) === String(value);
        return (
          <Pressable
            key={String(o.value)} accessibilityRole="tab" accessibilityState={{ selected: on }}
            onPress={() => onChange(o.value)} style={styles.segmentItem}
          >
            {o.icon ? <Icon name={o.icon} size={15} color={on ? colors.text : colors.muted} /> : null}
            <RNText numberOfLines={1} style={{ ...type.small, fontWeight: on ? '600' : '500', color: on ? colors.text : colors.muted }}>
              {o.label}
            </RNText>
          </Pressable>
        );
      })}
    </View>
  );
}

/**
 * Many views. Scrolls instead of squeezing — a child's record has eight
 * sections and a segmented control at eight is unreadable.
 */
export function Tabs({ value, options, onChange, style }) {
  return (
    <TabRail variant="chip" value={value} onChange={onChange} contentStyle={style}
      tabs={options.map(o => ({ id: o.value, label: o.label, icon: o.icon, badge: o.count, quiet: true }))} />
  );
}

/**
 * Every row of tabs in the app: a module's, the ones inside a tab, a filter.
 *
 * One line, always. Where they do not fit they scroll, and the one you are on
 * is brought into view — the strip used to open at its left-hand end, so a
 * bookmark to Finance → Audit showed eleven tabs none of which was lit. With a
 * mouse there is nothing to swipe, so an arrow appears at whichever end has
 * more.
 *
 *   line  a module's own tabs. The rule under the chosen one slides to it.
 *   chip  a level down: filled when chosen, so it cannot be mistaken for the
 *         strip above it.
 */
export function TabRail({ tabs, value, onChange, variant = 'line', style, contentStyle }) {
  const layout = useLayout();
  const reduced = useReducedMotion();
  const scroller = useRef(null);
  const boxes = useRef({});
  const placed = useRef(false);
  const x = useRef(new Animated.Value(0)).current;
  const w = useRef(new Animated.Value(0)).current;
  const [view, setView] = useState(0);
  const [content, setContent] = useState(0);
  const [at, setAt] = useState(0);
  const line = variant === 'line';

  const settle = useCallback(() => {
    const b = boxes.current[String(value)];
    if (!b || !view) return;
    const first = !placed.current; placed.current = true;
    if (scroller.current && content > view) {
      const to = Math.max(0, Math.min(content - view, b.x + b.width / 2 - view / 2));
      scroller.current.scrollTo({ x: to, y: 0, animated: !first && !reduced });
      setAt(to);
    }
    if (!line) return;
    if (first || reduced) { x.setValue(b.x); w.setValue(b.width); return; }
    Animated.parallel([
      Animated.timing(x, { toValue: b.x, duration: motion.medium, easing: EASE_OUT, useNativeDriver: false }),
      Animated.timing(w, { toValue: b.width, duration: motion.medium, easing: EASE_OUT, useNativeDriver: false }),
    ]).start();
  }, [value, view, content, line, reduced, x, w]);
  React.useEffect(() => { settle(); }, [settle]);

  const by = (dir) => {
    const to = Math.max(0, Math.min(content - view, at + dir * view * 0.7));
    if (scroller.current) scroller.current.scrollTo({ x: to, y: 0, animated: !reduced });
    setAt(to);
  };
  const more = layout.isDesktop && content > view + 4;

  return (
    <View style={[line && styles.railLine, style]} accessibilityRole="tablist">
      <ScrollView
        ref={scroller} horizontal showsHorizontalScrollIndicator={false} scrollEventThrottle={32}
        onLayout={e => setView(e.nativeEvent.layout.width)}
        onContentSizeChange={(cw) => setContent(cw)}
        onScroll={e => setAt(e.nativeEvent.contentOffset.x)}
        contentContainerStyle={[line ? styles.railLineBody : styles.railChipBody, contentStyle]}
      >
        {tabs.map(t => {
          const on = String(t.id) === String(value);
          const ink = line ? (on ? colors.primary : colors.muted) : (on ? '#fff' : colors.textSoft);
          return (
            <Pressable
              key={String(t.id)} onPress={() => onChange(t.id)}
              accessibilityRole="tab" accessibilityState={{ selected: on }} aria-selected={on}
              onLayout={e => {
                boxes.current[String(t.id)] = e.nativeEvent.layout;
                if (on) settle();
              }}
              style={line ? styles.railTab : [styles.tab, !layout.isDesktop && { minHeight: 44 }, on && styles.tabOn]}
            >
              {t.icon ? <Icon name={t.icon} size={15} color={ink} /> : null}
              <RNText numberOfLines={1} style={{ ...type.small, fontSize: line ? 14 : 13, fontWeight: on ? '600' : '500', color: ink }}>
                {t.label}
              </RNText>
              {t.badge ? (
                <View style={[styles.tabCount, !t.quiet && { backgroundColor: colors.danger }, on && !line && { backgroundColor: 'rgba(255,255,255,0.24)' }]}>
                  <RNText style={{ ...type.micro, fontWeight: '600', color: on || !t.quiet ? '#fff' : colors.textSoft }}>{t.badge}</RNText>
                </View>
              ) : null}
            </Pressable>
          );
        })}
        {line ? <Animated.View pointerEvents="none" style={[styles.railMark, { width: w, transform: [{ translateX: x }] }]} /> : null}
      </ScrollView>
      {more && at > 4 ? <RailArrow side="left" onPress={() => by(-1)} /> : null}
      {more && at < content - view - 4 ? <RailArrow side="right" onPress={() => by(1)} /> : null}
    </View>
  );
}

function RailArrow({ side, onPress }) {
  return (
    <View style={[styles.railArrow, side === 'left' ? { left: 0 } : { right: 0 }]}>
      <Pressable onPress={onPress} accessibilityRole="button" style={styles.railArrowBtn}
        accessibilityLabel={side === 'left' ? 'Earlier tabs' : 'More tabs'}>
        <Icon name="chevron" size={16} color={colors.textSoft}
          style={side === 'left' ? { transform: [{ rotate: '180deg' }] } : null} />
      </Pressable>
    </View>
  );
}

// The pager dots under an onboarding slide. The active one is a stadium, not a
// bigger circle — it reads as "you are here" rather than as a different dot.
export function Dots({ count, index, tone = 'primary' }) {
  const on = tone === 'chrome' ? '#fff' : colors.primary;
  const off = tone === 'chrome' ? 'rgba(255,255,255,0.34)' : colors.primaryLine;
  return (
    <View style={{ flexDirection: 'row', gap: 6, alignItems: 'center' }} accessibilityLabel={`Step ${index + 1} of ${count}`}>
      {Array.from({ length: count }).map((_, i) => (
        <View key={i} style={{
          height: 7, width: i === index ? 22 : 7, borderRadius: 7,
          backgroundColor: i === index ? on : off,
        }} />
      ))}
    </View>
  );
}

// ── selection ───────────────────────────────────────────────────────────────
// A tick box that is a real target: the whole row is pressable, not a 16px
// square a teacher has to aim at while forty children file past.
export function CheckRow({ checked, onToggle, title, subtitle, right, avatar, disabled, tone }) {
  return (
    <Press
      onPress={disabled ? undefined : onToggle} disabled={disabled}
      accessibilityRole="checkbox" accessibilityState={{ checked: !!checked, disabled: !!disabled }}
    >
      <View style={[styles.checkRow, checked && styles.checkRowOn, disabled && { opacity: 0.5 }]}>
        <Pop on={!!checked}>
          <View style={[styles.box, checked && { backgroundColor: colors.primary, borderColor: colors.primary }]}>
            {checked ? <Icon name="tick" size={13} color="#fff" /> : null}
          </View>
        </Pop>
        {avatar || null}
        <View style={{ flex: 1, minWidth: 0 }}>
          <RNText numberOfLines={1} style={{ ...type.body, fontWeight: '700', color: colors.text }}>{title}</RNText>
          {subtitle ? <Muted numberOfLines={1}>{subtitle}</Muted> : null}
        </View>
        {right || null}
      </View>
    </Press>
  );
}

/** One of several mutually exclusive options, as a bordered row with a radio. */
export function ChoiceRow({ selected, onSelect, title, subtitle, right, badge, disabled }) {
  return (
    <Press onPress={disabled ? undefined : onSelect} disabled={disabled}
      accessibilityRole="radio" accessibilityState={{ selected: !!selected, disabled: !!disabled }}>
      <View style={[styles.choiceRow, selected && styles.choiceRowOn, disabled && { opacity: 0.5 }]}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
            <RNText numberOfLines={1} style={{ ...type.body, fontWeight: '700', color: colors.text, flexShrink: 1 }}>{title}</RNText>
            {badge || null}
          </View>
          {subtitle ? <Muted numberOfLines={2} style={{ marginTop: 2 }}>{subtitle}</Muted> : null}
        </View>
        {right || null}
        <View style={[styles.radio, selected && { borderColor: colors.primary }]}>
          {selected ? <View style={styles.radioDot} /> : null}
        </View>
      </View>
    </Press>
  );
}

// ── people ──────────────────────────────────────────────────────────────────
/**
 * A face where there is one, initials where there is not. The `photo` prop was
 * on this component from the first version and never read: every pupil and
 * every teacher in the app was two letters in a circle while their photograph
 * sat on the school's hard disk. A photograph that fails to decode falls back
 * to the initials rather than to an empty hole.
 */
export function Avatar({ name, photo, size = 40, tone = 'primary', ring, square }) {
  const [broken, setBroken] = useState(false);
  const initials = useMemo(() => String(name || '?')
    .split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]).join('').toUpperCase() || '?', [name]);
  const bg = tone === 'chrome' ? 'rgba(255,255,255,0.18)' : colors.borderSoft;
  const fg = tone === 'chrome' ? '#fff' : colors.textSoft;
  const show = photo && !broken;
  return (
    <View style={{
      width: size, height: size, borderRadius: square ? size * 0.28 : size / 2,
      backgroundColor: bg, alignItems: 'center', justifyContent: 'center',
      overflow: 'hidden', flexShrink: 0,
      ...(ring ? {
        borderWidth: Math.max(2, Math.round(size * 0.045)),
        borderColor: tone === 'chrome' ? 'rgba(255,255,255,0.34)' : colors.card,
      } : null),
    }}>
      {show ? (
        <Image
          source={{ uri: photo }} onError={() => setBroken(true)}
          accessibilityLabel={name ? `Photograph of ${name}` : 'Photograph'}
          style={{ width: '100%', height: '100%' }} resizeMode="cover"
        />
      ) : (
        <RNText style={{ ...type.body, color: fg, fontWeight: '600', fontSize: Math.max(12, Math.round(size * 0.36)), lineHeight: undefined }}>{initials}</RNText>
      )}
    </View>
  );
}

/**
 * The school's crest. Falls back to the app's own mark, so a school that has
 * never uploaded one gets something deliberate rather than a gap.
 */
// `tone` used to default to 'chrome' — a near-transparent white tile with a
// pale violet mark on it, which was right when this only ever sat on a dark
// header. There is no dark header any more, and the default rendered as an
// invisible white square on the sign-in page of a school with no crest set.
export function Crest({ logo, name, size = 40, tone = 'light', rounded = true }) {
  const [broken, setBroken] = useState(false);
  const ok = logo && !broken;
  const bg = ok
    ? '#fff'
    : tone === 'chrome' ? 'rgba(255,255,255,0.13)' : colors.primarySoft;
  const fg = tone === 'chrome' ? '#fff' : colors.primary;
  return (
    <View style={{
      width: size, height: size, borderRadius: rounded ? size * 0.28 : 0,
      backgroundColor: bg, alignItems: 'center', justifyContent: 'center',
      overflow: 'hidden', padding: ok ? size * 0.08 : 0, flexShrink: 0,
    }}>
      {ok ? (
        <Image source={{ uri: logo }} onError={() => setBroken(true)} accessibilityLabel="School crest"
          style={{ width: '100%', height: '100%' }} resizeMode="contain" />
      ) : (
        // No crest uploaded yet: the school's own initials rather than a
        // picture of somebody else's building.
        name ? (
          <RNText style={{ ...type.heading, color: fg, fontSize: Math.round(size * 0.38), lineHeight: undefined }}>
            {String(name).split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]).join('').toUpperCase()}
          </RNText>
        ) : <Icon name="school" size={Math.round(size * 0.55)} color={fg} />
      )}
    </View>
  );
}

// ── states ──────────────────────────────────────────────────────────────────
/**
 * The spinner. A ring in the hairline colour with one arc in violet, turning
 * once every three-quarters of a second — fast enough to read as working,
 * slow enough not to buzz.
 *
 * It is drawn from a border rather than an SVG or a platform indicator, so it
 * is the same object on the phone and in the browser and costs nothing to
 * render. The platform `ActivityIndicator` was the previous answer and it is
 * grey, differently shaped on each OS, and belongs to no design system.
 *
 * Under `prefers-reduced-motion` it stops turning and shows the ring at rest;
 * the label beside it is doing the talking by then anyway.
 */
export function Spinner({ size = 22, color = colors.primary, track = colors.primaryLine, style }) {
  const reduced = useReducedMotion();
  const spin = useRef(new Animated.Value(0)).current;
  React.useEffect(() => {
    if (reduced) return undefined;
    spin.setValue(0);
    const loop = Animated.loop(Animated.timing(spin, {
      toValue: 1, duration: 760, easing: Easing.linear, useNativeDriver: Platform.OS !== 'web',
    }));
    loop.start();
    return () => loop.stop();
  }, [spin, reduced]);

  const bw = Math.max(2, Math.round(size * 0.115));
  return (
    <Animated.View
      accessibilityRole="progressbar"
      style={[{
        width: size, height: size, borderRadius: size / 2,
        borderWidth: bw, borderColor: track, borderTopColor: color, borderRightColor: color,
        transform: reduced ? undefined : [{
          rotate: spin.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] }),
        }],
      }, style]}
    />
  );
}

/**
 * Three dots that rise in sequence. Used where a spinner would be too loud —
 * beside a line of text, inside a row that is refreshing itself in place.
 */
export function LoadingDots({ size = 6, color = colors.primary, style }) {
  const reduced = useReducedMotion();
  const dots = [useRef(new Animated.Value(0)).current, useRef(new Animated.Value(0)).current, useRef(new Animated.Value(0)).current];
  React.useEffect(() => {
    if (reduced) return undefined;
    const runs = dots.map((d, i) => Animated.loop(Animated.sequence([
      Animated.delay(i * 140),
      Animated.timing(d, { toValue: 1, duration: 320, easing: EASE_OUT, useNativeDriver: Platform.OS !== 'web' }),
      Animated.timing(d, { toValue: 0, duration: 320, easing: EASE_OUT, useNativeDriver: Platform.OS !== 'web' }),
      Animated.delay((2 - i) * 140),
    ])));
    runs.forEach(r => r.start());
    return () => runs.forEach(r => r.stop());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reduced]);

  return (
    <View accessibilityRole="progressbar" accessibilityLabel="Loading"
      style={[{ flexDirection: 'row', alignItems: 'center', gap: size * 0.7 }, style]}>
      {dots.map((d, i) => (
        <Animated.View key={i} style={{
          width: size, height: size, borderRadius: size / 2, backgroundColor: color,
          opacity: reduced ? 0.5 : d.interpolate({ inputRange: [0, 1], outputRange: [0.35, 1] }),
          transform: reduced ? undefined : [{
            translateY: d.interpolate({ inputRange: [0, 1], outputRange: [0, -size * 0.7] }),
          }],
        }} />
      ))}
    </View>
  );
}

/**
 * The whole-screen wait. It fades in over 180ms rather than appearing at once,
 * so a request that comes back in 80ms — which on the school's own Wi-Fi most
 * of them do — never flashes a spinner at the reader.
 */
export function Loading({ label, size = 30 }) {
  return (
    <Appear>
      <View style={styles.center}>
        <Spinner size={size} />
        {label ? <Muted style={{ marginTop: spacing.md }}>{label}</Muted> : null}
      </View>
    </Appear>
  );
}

/**
 * Shown while a list loads, in the shape the list will take. A spinner tells a
 * teacher on a slow phone nothing about what is coming. It breathes rather than
 * sweeps: a shimmer that travels is a second thing moving on a screen that is
 * already waiting.
 */
export function Skeleton({ rows = 4, height = 56 }) {
  const reduced = useReducedMotion();
  const pulse = useRef(new Animated.Value(0)).current;
  React.useEffect(() => {
    if (reduced) return undefined;
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(pulse, { toValue: 1, duration: 720, easing: EASE_OUT, useNativeDriver: Platform.OS !== 'web' }),
      Animated.timing(pulse, { toValue: 0, duration: 720, easing: EASE_OUT, useNativeDriver: Platform.OS !== 'web' }),
    ]));
    loop.start();
    return () => loop.stop();
  }, [pulse, reduced]);

  // Each row breathes a beat behind the one above it. One block blinking reads
  // as a broken screen; a run of rows offset by a fraction reads as a list on
  // its way. The offset is capped so a twenty-row skeleton does not end up
  // with a row that is out of phase with every other.
  return (
    <View style={{ gap: 10 }} accessibilityRole="progressbar" accessibilityLabel="Loading">
      {Array.from({ length: rows }).map((_, i) => {
        const phase = (i % 4) * 0.14;
        const opacity = reduced ? 1 : pulse.interpolate({
          inputRange: [0, 1],
          outputRange: [0.48 + phase, 0.94 + phase * 0.06],
        });
        return (
          <Animated.View key={i} style={{
            height, borderRadius: radius.sm, backgroundColor: colors.borderSoft, opacity,
          }} />
        );
      })}
    </View>
  );
}

export function EmptyState({ icon = 'note', title, message, action }) {
  return (
    <View style={{ alignItems: 'center', paddingVertical: spacing.xl, gap: 7 }}>
      <Icon name={icon} size={28} color={colors.faint} />
      {title ? <Heading style={{ marginTop: 6, textAlign: 'center' }}>{title}</Heading> : null}
      {message ? <Muted style={{ textAlign: 'center', maxWidth: 420 }}>{message}</Muted> : null}
      {action ? <View style={{ marginTop: 10 }}>{action}</View> : null}
    </View>
  );
}

/**
 * A small tinted line saying what just happened.
 *
 * Two rules about where one of these goes, both learned the hard way:
 *
 *   It belongs beside the thing it is about. These used to be rendered at the
 *   top of the screen — so a teacher pressing Save at the bottom of a register
 *   of forty pupils got "Saved" somewhere above the fold, out of sight, and
 *   pressed Save again. Put it against the button, the field or the card that
 *   caused it.
 *
 *   It is small. A full-width slab with a paragraph in it reads as a warning
 *   about the app; a short line with a round icon reads as an answer to what
 *   you just did.
 */
function Note({ message, tone, icon, style }) {
  if (!message) return null;
  const t = BADGE_TONES[tone] || BADGE_TONES.neutral;
  return (
    <Appear distance={5}>
      <View
        style={[styles.note, { backgroundColor: t.bg }, style]}
        accessibilityRole={tone === 'danger' ? 'alert' : 'text'}
        accessibilityLiveRegion={tone === 'danger' ? 'assertive' : 'polite'}
      >
        <Icon name={icon} size={16} color={t.fg} />
        <RNText style={{ ...type.small, color: t.fg, flex: 1, fontWeight: '500', lineHeight: 18 }}>{message}</RNText>
      </View>
    </Appear>
  );
}

export function ErrorNote({ message, style }) { return <Note message={message} tone="danger" icon="alert" style={style} />; }
export function InfoNote({ message, style }) { return <Note message={message} tone="primary" icon="note" style={style} />; }
export function SuccessNote({ message, style }) { return <Note message={message} tone="success" icon="tick" style={style} />; }
export function WarningNote({ message, style }) { return <Note message={message} tone="warning" icon="alert" style={style} />; }

/**
 * The pair of them, for the common case: a screen holds one `error` and one
 * `success` and wants whichever is set shown next to the action.
 *
 * A success clears itself after a few seconds — it has been read by then, and
 * "Saved" still sitting there five minutes later makes the reader wonder
 * whether it means the last save or this one. An error stays until something
 * is done about it.
 */
export function Flash({ error, success, info, warning, onClear, style }) {
  React.useEffect(() => {
    if (!success || !onClear) return undefined;
    const id = setTimeout(onClear, 4200);
    return () => clearTimeout(id);
  }, [success, onClear]);

  if (error) return <ErrorNote message={error} style={style} />;
  if (success) return <SuccessNote message={success} style={style} />;
  if (warning) return <WarningNote message={warning} style={style} />;
  if (info) return <InfoNote message={info} style={style} />;
  return null;
}

// ── modal ───────────────────────────────────────────────────────────────────
// A centred panel on a desktop, a sheet rising from the bottom on a phone —
// the same component, because the content is identical and only the gesture
// people expect differs.
export function Sheet({ visible, onClose, title, children, footer, width = 560 }) {
  const layout = useLayout();
  const reduced = useReducedMotion();
  const t = useRef(new Animated.Value(0)).current;

  React.useEffect(() => {
    if (!visible) return undefined;
    t.setValue(reduced ? 1 : 0);
    const a = Animated.timing(t, {
      toValue: 1, duration: reduced ? 0 : motion.medium,
      easing: require('./motion').EASE_OUT, useNativeDriver: Platform.OS !== 'web',
    });
    a.start(); return () => a.stop();
  }, [visible, t, reduced]);

  if (!visible) return null;
  const rise = layout.isPhone ? 40 : 14;

  return (
    <RNModal transparent animationType="none" visible onRequestClose={onClose}>
      <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: 'rgba(14,11,36,0.46)', opacity: t }]}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityLabel="Close" />
      </Animated.View>
      <View pointerEvents="box-none" style={[
        StyleSheet.absoluteFill,
        { justifyContent: layout.isPhone ? 'flex-end' : 'center', alignItems: 'center', padding: layout.isPhone ? 0 : spacing.xl },
      ]}>
        <Animated.View style={[
          styles.sheet, shadow.floating,
          { opacity: t, transform: [{ translateY: t.interpolate({ inputRange: [0, 1], outputRange: [rise, 0] }) }] },
          layout.isPhone
            ? { width: '100%', borderBottomLeftRadius: 0, borderBottomRightRadius: 0, maxHeight: '90%' }
            : { width: '100%', maxWidth: width, maxHeight: '86%' },
        ]}>
          {layout.isPhone ? <View style={styles.grabber} /> : null}
          <View style={styles.sheetHead}>
            <Heading style={{ flex: 1 }} numberOfLines={2}>{title}</Heading>
            <IconButton name="close" size={34} tone="plain" color={colors.muted} onPress={onClose} label="Close" />
          </View>
          <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: spacing.sm }} keyboardShouldPersistTaps="handled">
            {children}
          </ScrollView>
          {footer ? <View style={styles.sheetFoot}>{footer}</View> : null}
        </Animated.View>
      </View>
    </RNModal>
  );
}

// ── the school, at the top of a screen ──────────────────────────────────────
export function Hero({ crest, eyebrow, title, subtitle, right, tone = 'brand', children }) {
  const layout = useLayout();
  return (
    <Appear distance={12}>
      <Gradient colors={gradients[tone] || gradients.brand} angle={128} style={styles.hero}>
        <View style={{
          flexDirection: layout.isPhone ? 'column' : 'row',
          alignItems: layout.isPhone ? 'flex-start' : 'center', gap: spacing.lg,
        }}>
          {crest ? <View>{crest}</View> : null}
          <View style={{ flex: 1, minWidth: 0 }}>
            {eyebrow ? (
              <RNText numberOfLines={1} style={{ ...type.micro, color: 'rgba(255,255,255,0.82)' }}>
                {eyebrow}
              </RNText>
            ) : null}
            <RNText numberOfLines={2} style={{
              ...type.title, color: '#fff', fontSize: layout.isPhone ? 23 : 29, marginTop: 4,
            }}>{title}</RNText>
            {subtitle ? (
              <RNText style={{ ...type.small, color: 'rgba(255,255,255,0.78)', fontWeight: '600', marginTop: 5 }}>
                {subtitle}
              </RNText>
            ) : null}
          </View>
          {right || null}
        </View>
        {children ? <View style={{ marginTop: spacing.lg }}>{children}</View> : null}
      </Gradient>
    </Appear>
  );
}

// A figure carved out of a hero — white on violet, so it belongs to the header
// rather than sitting on it.
export function HeroStat({ label, value, tone = 'light', note }) {
  return (
    <View style={styles.heroStat}>
      <RNText style={{ ...type.micro, color: 'rgba(255,255,255,0.8)' }}>{label}</RNText>
      <RNText numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.65} style={{
        ...type.body, color: tone === 'danger' ? palette.gold400 : '#fff',
        fontSize: figureSize(value, 19), fontWeight: '700', marginTop: 3, fontVariant: ['tabular-nums'],
      }}>{value}</RNText>
      {note ? <RNText style={{ ...type.small, fontSize: 12, color: 'rgba(255,255,255,0.64)', marginTop: 1 }}>{note}</RNText> : null}
    </View>
  );
}

export function Toolbar({ children, style }) {
  return <View style={[{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: spacing.sm }, style]}>{children}</View>;
}

// ── key/value ───────────────────────────────────────────────────────────────
export function KeyValue({ items, columns }) {
  const layout = useLayout();
  const cols = columns || (layout.isPhone ? 2 : 3);
  const rows = (items || []).filter(i => i && i.value != null && i.value !== '');
  if (!rows.length) return null;
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.md }}>
      {rows.map((i, n) => (
        <View key={n} style={{ flexGrow: 1, flexBasis: `${Math.floor(100 / cols) - 2}%`, minWidth: 128 }}>
          <Micro>{i.label}</Micro>
          <RNText style={{ ...type.body, color: colors.text, fontWeight: '600', marginTop: 3 }}>{i.value}</RNText>
        </View>
      ))}
    </View>
  );
}

// In a browser a colour change is a short fade rather than a cut. The global
// stylesheet drops it for anybody who has asked for less motion.
const EASE_WEB = Platform.OS === 'web'
  ? { transitionProperty: 'background-color, border-color, box-shadow', transitionDuration: '140ms' }
  : null;

const DATE_INPUT = {
  flex: 1, minWidth: 0, width: '100%', boxSizing: 'border-box', height: 44, padding: 0,
  border: 0, outline: 'none', background: 'transparent',
  font: 'inherit', fontFamily, fontSize: 16, color: colors.text,
};

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  screenScroll: { flex: 1 },
  screenBody: { flexGrow: 1 },

  card: {
    backgroundColor: colors.card, borderRadius: radius.lg,
    borderWidth: 1, borderColor: colors.borderSoft,
  },
  cardFlat: { gap: spacing.sm },
  cardTint: { padding: spacing.md, borderRadius: radius.control, borderWidth: 1 },
  cardPad: { padding: spacing.lg },
  sectionHead: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, marginBottom: spacing.md },

  btn: { alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 7, ...EASE_WEB },
  fabWrap: { position: 'absolute', right: spacing.lg, bottom: spacing.lg + 6 },
  fab: {
    backgroundColor: colors.primary, borderRadius: radius.md,
    paddingVertical: 15, paddingHorizontal: 19,
    flexDirection: 'row', alignItems: 'center', gap: 8,
  },
  dotBadge: {
    position: 'absolute', top: 7, right: 7, width: 8, height: 8, borderRadius: 4,
    backgroundColor: colors.danger, borderWidth: 1.5, borderColor: colors.card,
  },

  inputWrap: {
    flexDirection: 'row', alignItems: 'center', gap: 9,
    backgroundColor: colors.card, borderWidth: 1, borderColor: palette.ink200,
    borderRadius: radius.control, paddingHorizontal: 12, minHeight: 46, ...EASE_WEB,
  },
  inputOn: {
    borderColor: colors.primary, backgroundColor: colors.card,
    ...(Platform.OS === 'web' ? { boxShadow: `0 0 0 3px ${colors.primaryLine}` } : null),
  },
  input: {
    flex: 1, minWidth: 0, paddingVertical: Platform.OS === 'web' ? 11 : 10,
    // 16 and no smaller: below it an iPhone zooms the page on focus.
    fontSize: 16, fontWeight: '400', color: colors.text, fontFamily,
    ...(Platform.OS === 'web' ? { outlineStyle: 'none' } : null),
  },
  search: {
    flexDirection: 'row', alignItems: 'center', gap: 9,
    backgroundColor: colors.card, borderWidth: 1, borderColor: palette.ink200,
    borderRadius: radius.control, paddingHorizontal: 12, minHeight: 46, ...EASE_WEB,
  },
  // ── the dropdown: a closed field, and the panel it opens ──────────────────
  selectTrigger: {
    flexDirection: 'row', alignItems: 'center', gap: 11,
    minHeight: 46, paddingLeft: 12, paddingRight: 8, paddingVertical: 6,
    borderRadius: radius.control, backgroundColor: colors.card,
    borderWidth: 1, borderColor: palette.ink200, ...EASE_WEB,
  },
  selectTriggerOpen: { borderColor: colors.primary },
  selectTriggerOff: { backgroundColor: colors.surfaceAlt, opacity: 0.75 },
  selectCaret: {
    width: 26, height: 26, borderRadius: 8,
    alignItems: 'center', justifyContent: 'center',
  },
  // The strip across the top: a recessed ground carrying folder tabs. The tab
  // in force is raised — white, square-shouldered at the bottom so it joins the
  // card below it — and carries a rule under its label.
  selectTabs: { borderBottomWidth: 1, borderBottomColor: colors.borderSoft },
  selectCard: {
    backgroundColor: colors.card,
    borderRadius: radius.lg,
    borderWidth: 1, borderColor: colors.border, overflow: 'hidden',
    flexShrink: 1,
  },
  optionRow: {
    flexDirection: 'row', alignItems: 'center', gap: 14,
    minHeight: 52, paddingVertical: 8, paddingHorizontal: spacing.md,
  },
  // Round, as the reference has them. A circle beside a name reads as a person
  // or a place; a rounded square reads as another button on a screen that
  // already has enough of those.
  optionMark: {
    width: 34, height: 34, borderRadius: 17, backgroundColor: colors.borderSoft,
    alignItems: 'center', justifyContent: 'center',
  },
  optionMarkOn: { backgroundColor: colors.primary },
  // Starts where the text starts, so the run of circles down the left is
  // unbroken by rules cutting across it.
  optionRule: {
    height: 1, backgroundColor: colors.borderSoft,
    marginLeft: spacing.md + 34 + 14, marginRight: spacing.md,
  },

  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingVertical: 10 },
  listRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingVertical: 11, minHeight: 56 },
  listRowDivider: { borderBottomWidth: 1, borderBottomColor: colors.borderSoft },
  menuRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingVertical: 11, minHeight: 54 },
  divider: { height: 1, backgroundColor: colors.borderSoft, marginVertical: spacing.md },

  tableHead: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.md,
    paddingBottom: 8, borderBottomWidth: 1, borderBottomColor: colors.border,
  },
  tableRow: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.md,
    paddingVertical: 11, borderBottomWidth: 1, borderBottomColor: colors.borderSoft,
  },
  stackRow: { paddingVertical: 11, gap: 5, minHeight: 56, justifyContent: 'center' },
  stackRest: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 14, rowGap: 3 },
  stackPair: { flexDirection: 'row', alignItems: 'center', gap: 5, maxWidth: '100%' },
  stackActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 3 },

  statFlat: { borderWidth: 0, paddingHorizontal: 0, paddingVertical: 4, minHeight: 0, shadowOpacity: 0, elevation: 0 },
  stat: {
    backgroundColor: colors.card, borderRadius: radius.md,
    borderWidth: 1, borderColor: colors.borderSoft, paddingVertical: 14, paddingHorizontal: 14,
    minHeight: 96, ...shadow.rest, flexGrow: 1,
  },

  badge: {
    flexDirection: 'row', alignItems: 'center', gap: 4,
    paddingHorizontal: 8, paddingVertical: 2, borderRadius: radius.xs, alignSelf: 'flex-start',
  },

  segment: {
    flexDirection: 'row', backgroundColor: colors.borderSoft, borderRadius: radius.control,
    padding: 3,
  },
  segmentThumb: {
    position: 'absolute', top: 3, bottom: 3, left: 3,
    borderRadius: radius.xs, backgroundColor: colors.card,
  },
  segmentItem: {
    flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
    gap: 6, paddingVertical: 6, paddingHorizontal: 10, borderRadius: radius.xs, minHeight: 38,
  },

  tab: {
    flexDirection: 'row', alignItems: 'center', gap: 6,
    paddingVertical: 6, paddingHorizontal: 15, borderRadius: radius.pill,
    backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border, minHeight: 34, ...EASE_WEB,
  },
  railLine: { borderBottomWidth: 1, borderBottomColor: colors.border },
  railLineBody: { flexDirection: 'row', gap: 2, position: 'relative' },
  railChipBody: { flexDirection: 'row', gap: 8, paddingVertical: 2 },
  railTab: {
    flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44, paddingHorizontal: 11,
  },
  railMark: { position: 'absolute', left: 0, bottom: 0, height: 3, borderRadius: 3, backgroundColor: colors.primary },
  railArrow: {
    position: 'absolute', top: 0, bottom: 1, width: 40, justifyContent: 'center', alignItems: 'center',
    backgroundColor: colors.bg,
  },
  railArrowBtn: { width: 34, height: 34, alignItems: 'center', justifyContent: 'center', borderRadius: radius.control },
  tabOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  tabCount: {
    minWidth: 19, paddingHorizontal: 5, borderRadius: 9,
    backgroundColor: colors.borderSoft, alignItems: 'center',
  },

  checkRow: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.md,
    paddingVertical: 11, paddingHorizontal: 12, borderRadius: radius.sm,
    borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card, minHeight: 56,
  },
  checkRowOn: { borderColor: colors.primary, backgroundColor: colors.primarySoft },
  box: {
    width: 22, height: 22, borderRadius: 6, borderWidth: 1.5,
    borderColor: colors.faint, alignItems: 'center', justifyContent: 'center',
    backgroundColor: colors.card, flexShrink: 0,
  },

  choiceRow: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.md,
    paddingVertical: 14, paddingHorizontal: 15, borderRadius: radius.sm,
    borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card,
    marginBottom: 8, minHeight: 62,
  },
  choiceRowOn: { borderColor: colors.primary, backgroundColor: colors.primarySoft },
  radio: {
    width: 22, height: 22, borderRadius: 11, borderWidth: 1.5,
    borderColor: colors.faint, alignItems: 'center', justifyContent: 'center', flexShrink: 0,
  },
  radioDot: { width: 11, height: 11, borderRadius: 6, backgroundColor: colors.primary },

  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: spacing.xl },
  note: {
    flexDirection: 'row', alignItems: 'center', gap: 9,
    paddingVertical: 9, paddingHorizontal: 11,
    borderRadius: radius.sm, marginBottom: spacing.sm,
  },

  sheet: {
    backgroundColor: colors.card, borderRadius: radius.xl,
    borderWidth: 1, borderColor: colors.border, overflow: 'hidden',
  },
  grabber: {
    alignSelf: 'center', width: 40, height: 4, borderRadius: 4,
    backgroundColor: colors.border, marginTop: 10,
  },
  sheetHead: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.sm,
    paddingHorizontal: spacing.lg, paddingVertical: spacing.md,
    borderBottomWidth: 1, borderBottomColor: colors.borderSoft,
  },
  sheetFoot: {
    flexDirection: 'row', justifyContent: 'flex-end', gap: spacing.sm,
    paddingHorizontal: spacing.lg, paddingVertical: spacing.md,
    borderTopWidth: 1, borderTopColor: colors.borderSoft, backgroundColor: colors.surfaceAlt,
  },

  hero: { borderRadius: radius.lg, padding: spacing.lg + 4, overflow: 'hidden' },
  heroStat: {
    backgroundColor: 'rgba(255,255,255,0.13)', borderRadius: radius.sm,
    paddingVertical: 10, paddingHorizontal: 13, minWidth: 108,
    borderWidth: 1, borderColor: 'rgba(255,255,255,0.16)',
  },
});

export default {
  Screen, Card, Section, Button, Field, ListRow, MenuRow, Badge, Avatar, Crest,
  Tabs, SegmentedControl, Dots, ProgressRing, ChoiceRow, Hero, Sheet,
};

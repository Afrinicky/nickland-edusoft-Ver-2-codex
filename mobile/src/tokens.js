// Nickland Edusoft — the raw values, with nothing imported.
// Copyright © 2026 Nickland Sales. All rights reserved.
//
// The palette, the token names and the font stack, in a file that imports
// NOTHING. That is the whole point of it: src/theme.js wraps these for React
// Native, which means importing `react-native`, which means the values cannot
// be read by anything that is not a running app — not the contrast checker,
// not the test suite, not src/skin.js, which has to derive a school's shades
// long before there is a renderer.
//
// So the numbers live here and the framework lives next door. See src/theme.js
// for what each one is FOR; this file is deliberately just the values.

export const palette = {
  // Violet, taken deep. The action colour. It used to be #5B3FE0 — the bright
  // purple every generated interface reaches for, which is not what a school's
  // paperwork looks like. Same hue family, most of the neon taken out: it reads
  // as ink that happens to be violet. 600 is 9:1 on white, so one value works
  // as a button fill AND as a text colour.
  violet50:  '#F2F2FA',
  violet100: '#E5E5F5',
  violet200: '#CCCCEA',
  violet300: '#A6A6DA',
  violet400: '#7E7EC6',
  violet500: '#5C5CB2',
  violet600: '#3D3D9E',   // primary
  violet700: '#313182',   // pressed
  violet800: '#262664',
  violet900: '#1A1A47',

  // Ink. Near-black with a violet cast, so text sits in the same family as the
  // accent rather than looking like it was pasted in from another design.
  ink950: '#15132B',   // chrome: splash, sidebar, profile header
  ink900: '#14142B',   // headings, figures            15.8:1 on white
  ink800: '#26263F',
  ink700: '#3A3A55',   // body                          9.6:1
  ink600: '#4C4C69',
  ink500: '#5C5C73',   // muted — still passes as body  6.4:1
  ink400: '#8A8AA3',   // DECORATION AND ICONS ONLY     3.4:1
  ink300: '#B4B4C8',
  ink200: '#D6D5E4',

  line:      '#E3E3EB',
  lineSoft:  '#EEEEF3',
  surface:   '#FFFFFF',
  surfaceAlt:'#F9F9FB',
  canvas:    '#F6F6F9',

  // Judgement. Each of these means something; none is decorative. The 600s are
  // text as well as fills, so each clears 4.5:1 on white, on the canvas AND on
  // a hovered row — they used to clear it on white alone.
  green700: '#0B6B3C', green600: '#0F7A43', green500: '#1CA85E', green100: '#DCF5E7',
  amber700: '#8A4B04', amber600: '#9E5604', amber500: '#E08A0B', amber100: '#FDF0D8',
  red700:   '#9F262B', red600:   '#BE2F35', red500:   '#E14B51', red100:   '#FDE4E5',
  teal700:  '#0A6E6E', teal600:  '#0B7878', teal500:  '#14A8A8', teal100:  '#D6F2F2',
  pink600:  '#C43B7A', pink500:  '#E1568F', pink100:  '#FCE3EE',
  gold700:  '#7A5810', gold600:  '#A0761A', gold500:  '#C99A25', gold400:  '#E3B845', gold100:  '#FBF0D5',
};

export const TOKEN_DEFAULTS = {
  primary:     palette.violet600,
  primaryDark: palette.violet700,
  primarySoft: palette.violet50,
  primaryLine: palette.violet200,
  accent:      palette.gold500,
  accentSoft:  palette.gold100,

  bg:         palette.canvas,
  card:       palette.surface,
  surfaceAlt: palette.surfaceAlt,

  text:     palette.ink900,
  textSoft: palette.ink700,
  muted:    palette.ink500,
  faint:    palette.ink400,   // never body text

  border:     palette.line,
  borderSoft: palette.lineSoft,

  success: palette.green600,
  warning: palette.amber600,
  danger:  palette.red600,
  info:    palette.violet600,
  data:    palette.teal600,

  // Chrome — the dark shell the app is framed in.
  chrome:        palette.ink950,
  chromeAlt:     '#221D45',
  chromeLine:    'rgba(255,255,255,0.09)',
  onChrome:      '#FFFFFF',
  onChromeMuted: 'rgba(255,255,255,0.64)',
  onChromeFaint: 'rgba(255,255,255,0.40)',
};

export const FONT_STACK = [
  'Segoe UI Variable Text', 'Segoe UI', 'system-ui', '-apple-system',
  'Roboto', 'Helvetica Neue', 'Arial', 'sans-serif',
].join(', ');

export default { palette, TOKEN_DEFAULTS, FONT_STACK };

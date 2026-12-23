// Home — everything this account can open, on one screen.
// Copyright © 2026 Nickland Sales. All rights reserved.
//
// The installed application opens here rather than on a dashboard, and it is
// right to. A dashboard is an answer to a question; a grid of the eleven things
// you are allowed to do is the question itself, and it is the better first
// screen for somebody who has just sat down with a job in mind.
//
// It is also the plainest possible statement of the product's rule. Two people
// signing in on the same PC see two different grids, and neither is shown a
// card that would refuse them. There is no greyed-out tile, no padlock, no
// "upgrade to see this" — a school's system is not a shop.

import React from 'react';
import { View, Text, StyleSheet, Platform } from 'react-native';
import { useRouter } from 'expo-router';
import { colors, type, spacing, radius, shadow, motion } from '../../src/theme';
import { useLayout } from '../../src/responsive';
import { Icon } from '../../src/icons';
import { Press, Appear } from '../../src/motion';
import { useAuth } from '../../src/auth';
import { useModules } from '../../src/appshell';
import MyDay from '../../src/screens/staff/index';
import { firstName } from '../../src/api';

export default function Home() {
  const layout = useLayout();

  // Two homes, and both of them are the design that was asked for.
  //
  // On a wide screen this is the installed application's Home: a welcome and
  // the grid of what you may open, nothing else. On a phone the app keeps the
  // home it already had — the day, its jobs and today's lessons — and the grid
  // goes underneath it. A teacher at ten past seven wants the register, not a
  // menu; somebody at a desk with a mouse wants the menu.
  if (layout.isDesktop) return <ModuleGrid welcome />;
  return <MyDay grid={<ModuleGrid />} />;
}

/**
 * Everything this account can open, as tiles.
 *
 * `welcome` draws the installed app's greeting above it. Without it the grid
 * is a section on somebody else's page and introduces itself quietly.
 */
function ModuleGrid({ welcome = false }) {
  const router = useRouter();
  const layout = useLayout();
  const { profile } = useAuth();
  const { items } = useModules();

  // Home itself is not a card on Home, and neither is Account — a grid whose
  // first tile takes you to the grid you are looking at is a grid nobody
  // designed. "My work" stays: a payslip and a clock-in are a real destination.
  const cards = items.filter(m => m.key !== 'home' && m.key !== 'account');
  const who = firstName(profile?.user?.full_name || '', 'there');

  // The installed application lays the grid out in columns capped at
  // 1120px and centres it in the window. Cards that grow to fill a 27-inch
  // monitor stop looking like a menu and start looking like a wall.
  const columns = layout.isDesktop ? 4 : layout.isTablet ? 7 : 4;

  return (
    <View style={{ width: '100%' }}>
      {welcome ? (
        <View style={styles.hero}>
          <Text accessibilityRole="header" aria-level={1} style={styles.welcome}>Welcome, {who}</Text>
          <Text style={styles.ask}>What would you like to do today?</Text>
        </View>
      ) : (
        <Text accessibilityRole="header" aria-level={2} style={styles.sectionTitle}>Modules</Text>
      )}

      <View style={[styles.grid, layout.isDesktop && styles.gridWide]}>
        {cards.map((m, i) => (
          <Appear key={m.key} delay={Math.min(i, 8) * motion.stagger} distance={6}
                  style={cellStyle(columns, layout.isDesktop)}>
            <ModuleCard module={m} compact={!layout.isDesktop}
                        onPress={() => router.push(m.href)} />
          </Appear>
        ))}
      </View>

      {cards.length === 0 ? (
        <View style={styles.none}>
          <Text style={styles.noneTitle}>Nothing has been assigned to you yet</Text>
          <Text style={styles.noneBody}>
            Your account is active, but no part of the system has been opened to it.
            Ask the school office to set your access, then sign in again.
          </Text>
        </View>
      ) : null}

      {welcome && layout.isDesktop ? (
        <Text style={styles.copyright}>
          {`© ${new Date().getFullYear()} Nickland Edusoft by Nickland Sales. All rights reserved.`}
        </Text>
      ) : null}
    </View>
  );
}

// One cell of the grid. `flexBasis` rather than a fixed width so the last row
// of a short grid lines up with the rows above it instead of centring itself.
function cellStyle(columns, isDesktop) {
  return { flexGrow: 0, flexShrink: 0, flexBasis: `${100 / columns}%`, padding: isDesktop ? 7 : 2 };
}

/**
 * One way in: an icon, the module's name and, where there is a mouse and the
 * room, a line saying what is behind it.
 *
 * Set to the left like the list it is. Eleven centred columns of icon-over-
 * title-over-text have no edge for an eye to run down.
 */
function ModuleCard({ module, onPress, compact = false }) {
  const [hover, setHover] = React.useState(false);
  return (
    <Press
      fill onPress={onPress} accessibilityRole="link" accessibilityLabel={module.label}
      onHoverIn={() => setHover(true)} onHoverOut={() => setHover(false)} style={{ flexGrow: 1 }}
    >
      <View style={[styles.card, compact && styles.cardCompact, hover && styles.cardHover]}>
        <View style={[styles.cardIcon, compact && styles.cardIconCompact]}>
          <Icon name={module.icon} size={compact ? 25 : 22} color={colors.primary} />
        </View>
        {/* On a phone the short name: "Fees", not "Fees Management". Two
            words wrapping to two lines make a row of tiles ragged, and the
            sidebar and the bottom bar already use the short name. */}
        <View style={compact ? null : { flex: 1, minWidth: 0 }}>
          <Text numberOfLines={2} style={[styles.cardTitle, compact && styles.cardTitleCompact]}>
            {compact ? (module.short || module.label) : module.label}
          </Text>
          {compact ? null : <Text numberOfLines={2} style={styles.cardSub}>{module.sub}</Text>}
        </View>
      </View>
    </Press>
  );
}

const styles = StyleSheet.create({
  hero: { width: '100%', maxWidth: 1106, marginHorizontal: 'auto', gap: 2, paddingTop: spacing.lg, paddingBottom: spacing.xl },
  welcome: { ...type.display, color: colors.text },
  ask: { ...type.body, color: colors.muted, fontSize: 16 },
  sectionTitle: { ...type.heading, color: colors.text, marginBottom: spacing.sm },

  grid: { flexDirection: 'row', flexWrap: 'wrap', marginHorizontal: -4 },
  // Four across, 1120 wide, centred. `gap` gives way to per-cell padding so a
  // percentage basis still adds up.
  gridWide: { width: '100%', maxWidth: 1120, marginLeft: 'auto', marginRight: 'auto' },
  copyright: {
    ...type.small, fontSize: 12, color: colors.muted, textAlign: 'center',
    marginTop: spacing.xxl, paddingBottom: spacing.lg,
  },
  card: {
    flexGrow: 1, flexDirection: 'row', gap: 14, minHeight: 112,
    backgroundColor: colors.card, borderRadius: radius.md,
    borderWidth: 1, borderColor: colors.border, padding: 18,
    ...(Platform.OS === 'web' ? { transitionProperty: 'border-color, box-shadow', transitionDuration: '160ms' } : null),
  },
  cardCompact: {
    flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
    gap: 7, minHeight: 88, paddingHorizontal: 0, paddingVertical: 6,
    backgroundColor: 'transparent', borderWidth: 0,
  },
  cardHover: { borderColor: colors.primaryLine, ...shadow.raised },
  cardIcon: {
    width: 40, height: 40, borderRadius: radius.control,
    backgroundColor: colors.primarySoft, alignItems: 'center', justifyContent: 'center',
  },
  cardIconCompact: { width: 58, height: 58, borderRadius: 19, backgroundColor: colors.card, ...shadow.rest },
  cardTitle: { ...type.heading, color: colors.text, fontSize: 15 },
  cardTitleCompact: { ...type.small, fontWeight: '500', textAlign: 'center', lineHeight: 16 },
  cardSub: { ...type.small, color: colors.muted, marginTop: 3 },

  none: {
    marginTop: spacing.xl, padding: spacing.xl, alignItems: 'center', gap: 6,
    backgroundColor: colors.card, borderRadius: radius.md,
    borderWidth: 1, borderColor: colors.border,
  },
  noneTitle: { ...type.heading, color: colors.text, textAlign: 'center' },
  noneBody: { ...type.body, color: colors.muted, textAlign: 'center', maxWidth: 460 },
});

// My day — the phone's home, before anything else.
// Copyright © 2026 Nickland Sales. All rights reserved.
//
// Ordered by what a teacher actually opens the app for at ten past seven in the
// morning, which is not "how many pupils does this school have".
//
//   1. Who they are, and one figure: how much of today is done.
//   2. What today still needs — the register untaken, the canteen uncollected,
//      the lesson note due. Each row is the job, its state, and a way into it.
//   3. Today's lessons.
//   4. Notices, and the school's numbers last.
//
// "Today's progress" is a real count, not decoration: it is the share of the
// day's jobs this account has actually finished. A ring that always reads 100%
// would be worse than no ring.
import React, { useCallback, useMemo, useState } from 'react';
import { View, Text, RefreshControl } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { useAuth } from '../../auth';
import { useBranding } from '../../brand';
import { api, money, firstName } from '../../api';
import {
  Screen, Card, Section, Grid, StatCard, Heading, Title, Body, Muted, Micro,
  Button, Badge, ErrorNote, Skeleton, IconTile, EmptyState, ListRow, Divider,
  ProgressBar, Avatar, Crest, Toolbar, MenuRow,
  ProgressRing,
} from '../../ui';
import { ContactSchool } from '../../actions';
import { Appear, Pop, Press, TabSlide } from '../../motion';
import { Icon } from '../../icons';
import { can } from '../../guard';
import { useLayout } from '../../responsive';
import { radius, motion, colors, spacing, type } from '../../theme';

const DAY = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function greeting() {
  const h = new Date().getHours();
  if (h < 12) return 'Good morning';
  if (h < 17) return 'Good afternoon';
  return 'Good evening';
}

export default function MyDay({ grid = null }) {
  const { token, profile, mode } = useAuth();
  const router = useRouter();
  const layout = useLayout();
  const brand = useBranding();
  const [data, setData] = useState(null);
  const [timetable, setTimetable] = useState(null);
  const [hr, setHr] = useState(null);
  const [notices, setNotices] = useState(null);
  const [error, setError] = useState(null);
  const [refreshing, setRefreshing] = useState(false);
  const [clocking, setClocking] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    // Each panel fails on its own. One refused module must not blank the
    // whole screen — a teacher without fees still has a register to take.
    const settle = (p, fallback) => p.then(r => r).catch(() => fallback);
    const [d, t, h, n] = await Promise.all([
      settle(api.dashboard(token), { metrics: {}, denied: true }),
      settle(api.myTimetable(token), { days: [], today: null }),
      settle(api.hrMe(token), { has_staff: false }),
      settle(api.announcements(token), { announcements: [], denied: true }),
    ]);
    setData(d); setTimetable(t); setHr(h); setNotices(n.announcements || []);
  }, [token]);

  useFocusEffect(useCallback(() => { load(); }, [load]));

  async function punch(direction) {
    setClocking(true);
    try {
      await api.clock(token, direction);
      setHr(await api.hrMe(token).catch(() => hr));
    } catch (e) { setError(e.message); }
    finally { setClocking(false); }
  }


  // ── what today still needs ──
  // Derived rather than fetched: every fact here is already on the screen.
  const today = timetable?.today;
  const lessons = (today?.periods || []).filter(p => !p.is_break);
  const clockedIn = hr?.today?.attendance?.clock_in;
  const clockedOut = hr?.today?.attendance?.clock_out;
  // What this account may actually do, asked of the permission map itself.
  // The day's list is not a menu — a job offered to somebody who would be
  // refused it is the failure the whole product is written against.
  const has = (module, action = 'view') => can(profile, module, action);

  const jobs = useMemo(() => {
    const out = [];
    if (hr?.has_staff) {
      out.push({
        key: 'clock', icon: 'clock', label: 'Sign in for the day',
        state: clockedOut ? 'done' : clockedIn ? 'doing' : 'todo',
        note: clockedIn ? `On duty since ${String(clockedIn).slice(0, 5)}` : 'Not clocked in yet',
        onPress: clockedIn || clockedOut ? null : () => punch('in'),
      });
    }
    if (has('students', 'edit') || has('academics', 'edit')) {
      out.push({
        key: 'attendance', icon: 'check', label: "Take today's register",
        state: 'todo', note: lessons.length ? `${lessons.length} lesson${lessons.length === 1 ? '' : 's'} today` : 'Whichever class is yours',
        href: '/app/students?tab=register',
      });
    }
    if (has('canteen', 'create')) {
      out.push({
        key: 'canteen', icon: 'bowl', label: 'Canteen collection',
        state: 'todo', note: 'Quick pay — a class in one pass',
        href: '/app/canteen?tab=quickpay',
      });
    }
    if (has('academics', 'view')) {
      out.push({
        key: 'notes', icon: 'note', label: 'Lesson note',
        state: 'todo', note: "Write today's and submit it",
        href: '/app/staff?tab=lessonnotes',
      });
    }
    if (has('academics', 'edit')) {
      out.push({
        key: 'scores', icon: 'chart', label: 'Enter exam marks',
        state: 'todo', note: 'A class and a subject at a time',
        href: '/app/academics?tab=examscores',
      });
    }
    return out;
  }, [hr, clockedIn, clockedOut, lessons.length, profile]);

  const doneCount = jobs.filter(j => j.state === 'done').length;
  const pct = jobs.length ? Math.round((doneCount / jobs.length) * 100) : 0;

  if (data === null) {
    return <Screen><Skeleton rows={1} height={150} /><Skeleton rows={3} height={64} /></Screen>;
  }

  const m = data.metrics || {};
  const now = new Date();
  const name = profile?.user?.full_name;

  return (
    <Screen refreshControl={
      <RefreshControl refreshing={refreshing} tintColor={colors.primary}
        onRefresh={async () => { setRefreshing(true); await load(); setRefreshing(false); }} />
    }>
      <ErrorNote message={error} />

      <DayHead
        name={name} photo={profile?.photo} now={now} term={data.term?.label}
        pct={pct} done={doneCount} total={jobs.length}
        next={jobs.find(j => j.state !== 'done')}
        clock={hr?.has_staff && !clockedOut ? {
          busy: clocking, title: clockedIn ? 'Clock out' : 'Clock in',
          onPress: () => punch(clockedIn ? 'out' : 'in'),
        } : null}
      />

      {/* What today needs. Each row is a job, its state, and a way into it. */}
      {jobs.length > 0 && (
        <Section title="Today" style={layout.isPhone ? { marginTop: -(LAP + spacing.md) } : null}>
          {/* Signing in for the day is the button in the head, above. */}
          {jobs.filter(j => j.key !== 'clock').map((j, i, list) => (
              <Appear key={j.key} delay={(i + 1) * motion.stagger}>
                <ListRow
                  icon={j.icon}
                  iconTone={j.state === 'done' ? 'success' : 'primary'}
                  title={j.label}
                  subtitle={j.note}
                  last={i === list.length - 1}
                  badge={
                    j.state === 'done' ? <Badge tone="success" label="Done" icon="tick" />
                      : j.state === 'doing' ? <Badge tone="warning" label="In progress" /> : null
                  }
                  onPress={j.href ? () => router.push(j.href) : j.onPress || undefined}
                />
              </Appear>
          ))}
        </Section>
      )}

      {/* Everything this account can open. */}
      {grid}

      <Week timetable={timetable} onFull={() => router.push('/app/academics?tab=timetable')} />

      {/* The school's numbers — last, and only the ones this account may see. */}
      {!data.denied && (
        <Grid min={150}>
          {m.students != null && <StatCard label="Active pupils" value={m.students} />}
          {m.staff != null && <StatCard label="Active staff" value={m.staff} />}
          {m.fees_collected != null && <StatCard label="Fees collected" value={money(m.fees_collected)} />}
          {m.fees_outstanding != null && <StatCard label="Fees outstanding" value={money(m.fees_outstanding)} />}
        </Grid>
      )}

      {notices && notices.length > 0 && (
        <Section
          title="Notices" icon="bell"
          action={<Button size="sm" variant="ghost" title="All notices" onPress={() => router.push('/app/notifications?tab=notices')} full={false} />}
        >
          {notices.slice(0, 3).map((a, i, arr) => (
            <View key={a.id ?? i} style={{ paddingVertical: 9, borderBottomWidth: i === arr.length - 1 ? 0 : 1, borderBottomColor: colors.borderSoft }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
                <Text numberOfLines={1} style={{ ...type.body, fontWeight: '700', color: colors.text, flexShrink: 1 }}>{a.title}</Text>
                {a.pending ? <Badge tone="data" label="Waiting to sync" /> : null}
              </View>
              <Muted numberOfLines={2} style={{ marginTop: 2 }}>{a.body}</Muted>
            </View>
          ))}
        </Section>
      )}

      {/* The school itself, and a way to reach the office. */}
      <Card>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.md, flexWrap: 'wrap' }}>
          <Crest logo={brand.logo} name={brand.school?.name} size={44} tone="light" />
          <View style={{ flex: 1, minWidth: 150 }}>
            <Heading numberOfLines={1}>{brand.school?.name || profile?.school?.name || 'Your school'}</Heading>
            {brand.school?.motto ? <Muted numberOfLines={1}>{brand.school.motto}</Muted> : null}
          </View>
          <ContactSchool variant="subtle" size="sm" title="Message the school" icon="whatsapp" />
        </View>
      </Card>

      {mode === 'cloud' && (
        <Muted style={{ textAlign: 'center', paddingVertical: spacing.sm }}>
          Signed in over the internet. Figures are the school's last sync; anything you write is
          queued and applied when its computer next connects.
        </Muted>
      )}
    </Screen>
  );
}

// How far the first card rides up over the coloured head.
const LAP = 34;

/**
 * The head of the day: who you are, and how far the day has got.
 *
 * On a phone it is the one block of colour in the app, joined to the bar above
 * it, with the day's list riding up over its edge. On a tablet, where there is
 * no bar to join, it is a card.
 */
function DayHead({ name, photo, now, term, pct, done, total, next, clock }) {
  const layout = useLayout();
  const phone = layout.isPhone;
  return (
    <View style={[
      { backgroundColor: colors.hero },
      phone
        ? { marginHorizontal: -layout.gutter, marginTop: -layout.gutter, paddingHorizontal: layout.gutter + 4,
            paddingTop: spacing.md, paddingBottom: LAP + spacing.xl,
            borderBottomLeftRadius: 30, borderBottomRightRadius: 30 }
        : { borderRadius: radius.xl, padding: spacing.xl },
    ]}>
      <Appear distance={10}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.md }}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={{ ...type.small, color: 'rgba(255,255,255,0.86)' }}>
              {now.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })}{term ? ` · ${term}` : ''}
            </Text>
            <Text accessibilityRole="header" aria-level={2} numberOfLines={2} style={{ ...type.display, fontSize: 25, lineHeight: 31, color: '#fff', marginTop: 2 }}>
              {greeting()}, {firstName(name)}
            </Text>
          </View>
          <Avatar name={name || 'Teacher'} photo={photo} size={50} tone="chrome" />
        </View>
      </Appear>

      {total > 0 ? (
        <Appear distance={14} delay={90}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.md, marginTop: spacing.lg }}>
            <ProgressRing value={pct} size={58} thickness={6} tone="chrome" spoken="How much of today is done" />
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={{ ...type.body, fontWeight: '600', color: '#fff' }}>
                {done === total ? 'All done for today' : `${done} of ${total} done today`}
              </Text>
              {next ? (
                <Text numberOfLines={1} style={{ ...type.small, color: 'rgba(255,255,255,0.86)', marginTop: 1 }}>Next: {next.label}</Text>
              ) : null}
            </View>
            {clock ? (
              <Press onPress={clock.busy ? undefined : clock.onPress} accessibilityRole="button">
                <View style={{ minHeight: 44, paddingHorizontal: 16, borderRadius: 22, backgroundColor: '#fff', flexDirection: 'row', alignItems: 'center', gap: 7 }}>
                  <Icon name="clock" size={17} color={colors.hero} />
                  <Text style={{ ...type.small, fontSize: 14, fontWeight: '600', color: colors.hero }}>{clock.busy ? 'Saving…' : clock.title}</Text>
                </View>
              </Press>
            ) : null}
          </View>
        </Appear>
      ) : null}
    </View>
  );
}

/** The dates of this week's Monday to Friday; at a weekend, the week coming. */
function weekDates() {
  const d = new Date(); const day = d.getDay();
  const monday = new Date(d.getFullYear(), d.getMonth(), d.getDate() + (day === 0 ? 1 : day === 6 ? 2 : 1 - day));
  return [0, 1, 2, 3, 4].map(i => new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + i));
}

/**
 * The week as five days to tap, with the chosen day's lessons under it. The
 * single most-asked question of the school day, and tomorrow's is the second.
 */
function Week({ timetable, onFull }) {
  const dates = weekDates();
  const today = new Date().getDay();
  const [pick, setPick] = useState(today >= 1 && today <= 5 ? today : 1);
  const day = (timetable?.days || []).find(d => d.value === pick);
  const lessons = (day?.periods || []).filter(p => !p.is_break);

  // Nobody to have lessons: an account in the office, not a teacher.
  if (timetable?.has_staff === false) return null;

  return (
    <Section
      title="Lessons"
      action={<Button size="sm" variant="ghost" title="Full week" onPress={onFull} full={false} />}
    >
      <View style={{ flexDirection: 'row', gap: 6, marginBottom: spacing.sm }} accessibilityRole="tablist">
        {dates.map((d, i) => {
          const on = pick === i + 1;
          return (
            <Press key={i} onPress={() => setPick(i + 1)} style={{ flex: 1 }}
              accessibilityRole="tab" accessibilityState={{ selected: on }} aria-selected={on}
              accessibilityLabel={d.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })}>
              <Pop on={on} from={0.9}>
                <View style={{
                  alignItems: 'center', paddingVertical: 9, borderRadius: radius.md, minHeight: 60,
                  backgroundColor: on ? colors.primary : 'transparent',
                }}>
                  <Text style={{ ...type.micro, color: on ? '#fff' : colors.muted }}>{d.toLocaleDateString('en-GB', { weekday: 'short' })}</Text>
                  <Text style={{ ...type.heading, fontSize: 17, color: on ? '#fff' : colors.text, fontVariant: ['tabular-nums'] }}>{d.getDate()}</Text>
                  <View style={{ width: 4, height: 4, borderRadius: 2, marginTop: 1, backgroundColor: i + 1 === today ? (on ? '#fff' : colors.primary) : 'transparent' }} />
                </View>
              </Pop>
            </Press>
          );
        })}
      </View>
      <TabSlide index={pick}>
        {lessons.length === 0 ? <Muted style={{ paddingVertical: spacing.md }}>No lessons on this day.</Muted>
          : lessons.map((p, i) => (
            <View key={i} style={{ flexDirection: 'row', gap: spacing.md, paddingVertical: 10, borderBottomWidth: i === lessons.length - 1 ? 0 : 1, borderBottomColor: colors.borderSoft }}>
              <View style={{ width: 46 }}>
                <Text style={{ ...type.small, fontWeight: '600', color: colors.text, fontVariant: ['tabular-nums'] }}>{p.start_time}</Text>
                <Text style={{ ...type.micro, fontWeight: '400', color: colors.muted, fontVariant: ['tabular-nums'] }}>{p.end_time}</Text>
              </View>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text numberOfLines={1} style={{ ...type.body, fontWeight: '600', color: colors.text }}>{p.subject_name || 'Lesson'}</Text>
                <Muted numberOfLines={1}>{[p.class_name, p.period_label].filter(Boolean).join(' · ')}</Muted>
              </View>
            </View>
          ))}
      </TabSlide>
    </Section>
  );
}

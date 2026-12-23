// Sign in — one box, whoever you are.
// Copyright © 2026 Nickland Sales. All rights reserved.
//
// The old screen asked "parent or staff?" before it asked who you were. Nobody
// answers that question at a school gate, and choosing the wrong tab came back
// as "invalid username or password" — which reads as a forgotten password, not
// a wrong tab. The credential decides now: the server matches a staff username
// first, then a parent's phone or email, and the app goes where the account
// belongs.
//
// This screen used to carry a dark panel down one side with the product's
// pitch on it: a headline, a paragraph about everything the app does, and eight
// chips naming its features. None of that was for the person in front of it. A
// teacher opening this at 6am already owns the software; a parent following a
// link from the school does not need to be sold it. It is gone, and with it the
// "or" divider, the two secondary buttons, the help sheet and the paragraph of
// small print underneath. What is left is a crest, a name, two boxes and a
// button — plus one quiet line for the two people the button cannot help: the
// teacher who has forgotten a password, and the parent who has no account yet.
import React, { useState } from 'react';
import { ScrollView, View, Text, Platform } from 'react-native';
import { router } from 'expo-router';
import { useAuth } from '../src/auth';
import { landingHref } from '../src/modules';
import { api, setRole } from '../src/api';
import {
  Card, Title, Muted, Field, Button, IconButton, ErrorNote, InfoNote, Crest,
} from '../src/ui';
import { Appear } from '../src/motion';
import { useBranding, useSkin } from '../src/brand';
import { useLayout } from '../src/responsive';
import { radius, colors, spacing, type } from '../src/theme';

// Shown in the desktop's paired-devices list, so it should read like the thing
// the person is actually holding.
const DEVICE = Platform.OS === 'web' ? 'web browser' : Platform.OS + ' app';

export default function Login() {
  const { signIn } = useAuth();
  const layout = useLayout();
  // The same colours the school will be in once they are through the door.
  useSkin(layout.isDesktop ? 'desk' : 'app');
  const phone = layout.isPhone;
  const brand = useBranding();
  // Whose sign-in page this is. A parent opening a link should recognise their
  // child's school immediately; falling back to the product's own name is for
  // the first run, before a connection has been made.
  const schoolName = brand.school?.name || 'Nickland Edusoft';

  // 'signin' | 'forgot' | 'claim'
  //
  // There was a 'register' stage. A parent typed the phone number the school
  // had for their child and got an account linked to it — which proved only
  // that they knew the number. Accounts are created by the school now; see
  // electron/server/parents.js.
  const [stage, setStage] = useState('signin');
  const [form, setForm] = useState({ identifier: '', password: '' });
  const [reset, setReset] = useState({ username: '', reason: '', code: '', next: '', confirm: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);
  const [reveal, setReveal] = useState(false);

  const set = (k, v) => setForm(p => ({ ...p, [k]: v }));
  const setR = (k, v) => setReset(p => ({ ...p, [k]: v }));
  const goto = (next) => { setError(null); setNotice(null); setStage(next); };

  async function submit() {
    setBusy(true); setError(null);
    try {
      const res = await api.signIn(form.identifier, form.password, DEVICE);

      // Staff only since the parent portal was removed. The role is still set
      // because the API layer reads it to choose an endpoint.
      setRole('staff');
      const me = await api.me(res.token);
      await signIn(res.token, me);

      // An account on a password somebody else chose stops here, exactly as
      // the desktop does. Letting it through would leave a temporary password
      // working forever on the one device nobody supervises.
      //
      // Everybody else lands in the same place — the school, with the modules
      // they hold on it. There is no longer a most-capable-portal to choose
      // between: a bursar and a head teacher open the same home and see
      // different things on it, exactly as they do on the desktop.
      router.replace(
        me.must_change_password ? '/app/account?changePassword=1' : landingHref(me));
    } catch (e) {
      setError(e.message || 'Sign in failed.');
    } finally { setBusy(false); }
  }

  async function askForReset() {
    if (!reset.username.trim()) { setError('Enter your staff username.'); return; }
    setBusy(true); setError(null);
    try {
      await api.requestPasswordReset({ username: reset.username.trim(), reason: reset.reason });
      setNotice('Request sent. An Administrator approves it and gives you a 6-digit code.');
      setStage('claim');
    } catch (e) { setError(e.message || 'Could not send the request.'); }
    finally { setBusy(false); }
  }

  async function redeemCode() {
    if (!reset.username.trim()) { setError('Enter your staff username.'); return; }
    if (!reset.code.trim()) { setError('Enter the approval code.'); return; }
    if (reset.next.length < 6) { setError('Password must be at least 6 characters.'); return; }
    if (reset.next !== reset.confirm) { setError('The two passwords do not match.'); return; }
    setBusy(true); setError(null);
    try {
      await api.completePasswordReset({
        username: reset.username.trim(), code: reset.code.trim(), newPassword: reset.next,
      });
      setReset({ username: reset.username, reason: '', code: '', next: '', confirm: '' });
      set('identifier', reset.username);
      set('password', '');
      setStage('signin');
      setNotice('Your password has been changed. Sign in with it now.');
    } catch (e) { setError(e.message || 'Could not reset the password.'); }
    finally { setBusy(false); }
  }

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: phone ? colors.hero : colors.bg }} keyboardShouldPersistTaps="handled"
      contentContainerStyle={{
        flexGrow: 1, justifyContent: phone ? 'flex-end' : 'center', alignItems: 'center',
        paddingHorizontal: phone ? 0 : spacing.lg, paddingVertical: phone ? 0 : spacing.xl,
      }}>
        <View style={phone ? { width: '100%', flexGrow: 1 } : { width: '100%', maxWidth: 400 }}>

          {/* The school, quietly. A crest and a name — no motto, no address,
              no strapline. The person already knows where they are. */}
          <View style={phone
            ? { alignItems: 'center', justifyContent: 'center', flexGrow: 1, minHeight: 210, paddingHorizontal: spacing.xl, gap: 14 }
            : { alignItems: 'center', marginBottom: spacing.lg, gap: 10 }}>
            <Crest logo={brand.logo} name={schoolName} size={phone ? 76 : 60} tone={phone ? 'chrome' : 'light'} />
            <Text numberOfLines={2} style={{
              ...type.heading, fontSize: phone ? 22 : 18, lineHeight: phone ? 28 : 24, color: phone ? '#fff' : colors.text, textAlign: 'center',
            }}>{schoolName}</Text>
          </View>

          <Appear distance={phone ? 40 : 14}>
            {/* On a phone the form is a sheet that rises from the bottom, where
                a thumb is. Wider than that it is a card. */}
            <Card appear={false} style={phone ? {
              borderWidth: 0, borderRadius: 0, borderTopLeftRadius: radius.xl, borderTopRightRadius: radius.xl,
              paddingHorizontal: spacing.xl, paddingTop: 28, paddingBottom: spacing.xxl, minHeight: 430,
            } : { padding: 28 }}>
              <View style={{ gap: spacing.md }}>

                {stage === 'signin' && (
                  <>
                    <Title>Sign in</Title>
                    <InfoNote message={notice} />
                    <Field
                      label="Username, phone or email"
                      value={form.identifier}
                      onChangeText={v => set('identifier', v)}
                      placeholder="Staff username, or 0244…"
                      icon="user"
                      autoComplete="username"
                      returnKeyType="next"
                    />
                    <Field
                      label="Password"
                      value={form.password}
                      onChangeText={v => set('password', v)}
                      secureTextEntry={!reveal}
                      placeholder="Your password"
                      autoComplete="current-password"
                      returnKeyType="go"
                      onSubmitEditing={submit}
                      icon="lock"
                      right={(
                        <IconButton
                          name="eye" size={30} tone="plain"
                          color={reveal ? colors.primary : colors.faint}
                          onPress={() => setReveal(r => !r)}
                          label={reveal ? 'Hide the password' : 'Show the password'}
                        />
                      )}
                    />
                    <ErrorNote message={error} />
                    <Button title={busy ? 'Signing in…' : 'Sign in'} onPress={submit} busy={busy} size="lg" />

                    {/* The two people the button cannot help, on one line and
                        in small type. Everything else that used to live here —
                        a second row of buttons, a help sheet, a paragraph of
                        small print — has gone. */}
                    <View style={{
                      flexDirection: 'row', justifyContent: 'center', alignItems: 'center',
                      gap: spacing.md, marginTop: 2,
                    }}>
                      <Button title="Forgot password?" variant="ghost" size="sm" full={false} onPress={() => goto('forgot')} />
                    </View>
                  </>
                )}

                {(stage === 'forgot' || stage === 'claim') && (
                  <>
                    <Title>
                      {stage === 'forgot' ? 'Forgot password' : 'New password'}
                    </Title>
                    <Muted>
                      {stage === 'forgot'
                        ? 'For staff. The school approves it and gives you a code.'
                        : 'Enter the code the school gave you.'}
                    </Muted>
                    <InfoNote message={notice} />
                    <Field label="Staff username" value={reset.username} onChangeText={v => setR('username', v)} placeholder="Your staff username" icon="user" />
                    {stage === 'forgot' ? null : (
                      <>
                        <Field label="Code" value={reset.code} onChangeText={v => setR('code', v)}
                          placeholder="6 digits" keyboardType="number-pad" maxLength={6} />
                        <Field label="New password" value={reset.next} onChangeText={v => setR('next', v)} secureTextEntry placeholder="At least 6 characters" icon="lock" />
                        <Field label="Type it again" value={reset.confirm} onChangeText={v => setR('confirm', v)} secureTextEntry icon="lock" />
                      </>
                    )}
                    <ErrorNote message={error} />
                    <Button
                      title={busy ? 'Please wait…' : stage === 'forgot' ? 'Send request' : 'Save password'}
                      onPress={stage === 'forgot' ? askForReset : redeemCode} busy={busy} size="lg"
                    />
                    <View style={{ alignItems: 'center' }}>
                      <Button title={stage === 'forgot' ? 'I already have a code' : 'I need a code'}
                        variant="ghost" size="sm" full={false}
                        onPress={() => goto(stage === 'forgot' ? 'claim' : 'forgot')} />
                    </View>
                    <BackToSignIn onPress={() => goto('signin')} />
                  </>
                )}

              </View>
            </Card>
          </Appear>
        </View>
    </ScrollView>
  );
}

function BackToSignIn({ onPress }) {
  return (
    <View style={{ alignItems: 'center' }}>
      <Button title="Back to sign in" variant="ghost" size="sm" full={false} onPress={onPress} />
    </View>
  );
}

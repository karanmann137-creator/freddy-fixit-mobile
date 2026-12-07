// The PAYOUTS card on Account and Earnings (PLAN 5.3): web's "Finish payout setup"
// banner (ContractorDashboard ~2113), with Stripe onboarding in the in-app browser.
// Copy is web's, including why it matters: contract_ready() needs payouts on, so
// until then a client can't be charged for this pro's jobs at all.
import React, { useEffect, useState } from "react";
import { View } from "react-native";
import { Button, Card, Row, Txt, notify, rgba, useTheme } from "@/kit";
import { needsFor, pendingText, disabledText } from "@/lib/stripeRequirements";
import { refreshConnectStatus, runPayoutSetup, type ConnectStatus } from "@/features/payments/connect";

type Contractor = { stripe_account_id?: string | null; stripe_payouts_enabled?: boolean | null } | null | undefined;

export function PayoutsCard({ contractor, reload }: { contractor: Contractor; reload: () => Promise<void> }) {
  const { t } = useTheme();
  const [needs, setNeeds] = useState<ConnectStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const hasAccount = !!contractor?.stripe_account_id;
  const on = !!contractor?.stripe_payouts_enabled;

  // Web syncs live status on load when an account exists but payouts are off (no webhook for it).
  useEffect(() => {
    if (!hasAccount || on) return;
    let alive = true;
    void refreshConnectStatus().then((s) => {
      if (!alive || !s) return;
      setNeeds(s);
      if (s.payoutsEnabled) void reload();
    });
    return () => { alive = false; };
  }, [hasAccount, on, reload]);

  if (on) return <Card><Row icon="check-circle" tone="good" title="Connected" sub="You're set up to receive payouts." /></Card>;

  const steps = needsFor(needs?.requirements);
  const waiting = pendingText(needs?.pending);
  const blocked = disabledText(needs?.disabledReason);
  const onlyWaiting = steps.length === 0 && !!waiting;

  const start = async () => {
    setBusy(true);
    try {
      const r = await runPayoutSetup();
      if ("reason" in r) { notify("Payout setup failed: " + r.reason, "danger"); return; }
      if (r.status) {
        setNeeds(r.status);
        if (r.status.payoutsEnabled) notify("Payouts are on. Money for completed jobs can now reach you.");
      }
      await reload();
    } finally { setBusy(false); }
  };

  const muted = rgba(t.muted, 0.8);
  return (
    <Card style={{ padding: t.s4 }}>
      <Txt variant="bodyBold">{onlyWaiting ? "Payout setup is being reviewed" : "Finish payout setup to get paid"}</Txt>
      <Txt size={0.84} lh={1.5} color={muted} style={{ marginTop: t.s2 }}>
        {onlyWaiting
          ? waiting
          : hasAccount
            ? (steps.length > 0
                ? "You're almost there — Stripe still needs " + (steps.length === 1 ? "one thing" : steps.length + " things") + " before money for completed jobs can reach you:"
                : "Your bank connection isn't finished yet. Until it is, money for completed jobs can't be sent to you.")
            : "You haven't connected a bank account. Until you do, your clients can't be charged for your jobs at all — so a job you win can't start, and messaging on it stays locked."}
      </Txt>
      {!onlyWaiting && steps.map((n, i) => (
        <View key={i} style={{ marginTop: t.s2 }}>
          <Txt variant="bodyBold" size={0.84}>{n.label}</Txt>
          <Txt size={0.8} lh={1.45} color={muted}>{n.detail}</Txt>
        </View>
      ))}
      {!onlyWaiting && waiting ? <Txt size={0.8} lh={1.45} color={muted} style={{ marginTop: t.s2 }}>{waiting}</Txt> : null}
      {blocked ? <Txt size={0.8} lh={1.45} color={muted} style={{ marginTop: t.s2 }}>{blocked}</Txt> : null}
      {onlyWaiting ? null : (
        <View style={{ marginTop: t.s3 }}>
          {/* Secondary, not orange: the screens hosting this card may already have their one primary. */}
          <Button full loading={busy} onPress={() => void start()}>{hasAccount ? "Continue payout setup" : "Set up payouts"}</Button>
          <Txt size={0.78} lh={1.5} color={rgba(t.muted, 0.65)} style={{ marginTop: t.s2 }}>Opens Stripe, our payments partner, to connect your bank. Tap Done when you&apos;re finished to come back.</Txt>
        </View>
      )}
    </Card>
  );
}

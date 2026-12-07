// Recurring plans (PLAN step 4.15): port of web pages/client/ClientRecurringTab.tsx
// plus ClientDashboard's togglePlan / prepayPlan.
//
// MONEY: touches none of the payout guards. Pool money lives on recurring_prepayments,
// never on funded_amount. Prepay opens create-recurring-prepayment's Checkout in the
// in-app browser with { plan_request_id, occurrences, return: "app" } (E2); the server
// prices it, and the plan row's prepay_status is the only proof it was paid. The
// "N of M visits" line counts visits, not money.
//
// Kit rule: web paints both Prepay buttons orange on every plan; here none is, because a
// screen gets at most one orange call to action and nothing on this screen is overdue.
import React, { useState } from "react";
import { View } from "react-native";
import { Button, Card, DeadEnd, Group, Pill, Row, Screen, ScreenHeader, SkRow, Txt, askConfirm, notify, rgba, useDelayed, useTheme } from "@/kit";
import { supabase } from "@/lib/supabase";
import { freqLabel } from "@/lib/recurrence";
import { invokeReason } from "@/features/job/reads";
import { openCheckout, pollAfterCheckout } from "@/features/payments/checkout";
import { useClientData } from "./data";

const pooled = (pl: any) => !!pl?.prepay_id && (pl.prepay_status === "held" || pl.prepay_status === "partially_released");

export function RecurringScreen() {
  const { t } = useTheme();
  const { state, reload } = useClientData();
  const [busyPlan, setBusyPlan] = useState<string | null>(null);
  const showSkeleton = useDelayed();

  if (state.kind === "error" && !state.last) {
    return <DeadEnd msg="We couldn't load your recurring plans. Check your connection, then try again." onRetry={() => void reload()} />;
  }
  const d = state.kind === "ok" ? state.data : state.kind === "error" ? state.last : null;
  if (!d) {
    return (
      <Screen>
        <ScreenHeader title="Recurring plans" />
        {showSkeleton ? <View style={{ gap: t.s4, paddingTop: t.s4 }}><SkRow /><SkRow /></View> : null}
      </Screen>
    );
  }
  // A failed plans read with nothing to show is never "no plans".
  if (d.plansFailed && d.plans.length === 0) {
    return <DeadEnd msg="We couldn't load your recurring plans. Check your connection, then try again." onRetry={() => void reload()} />;
  }

  const togglePlan = async (pl: any) => {
    const next = pl.recurring_plan_status === "active" ? "paused" : "active";
    setBusyPlan(pl.request_id);
    try {
      const { error } = await supabase.rpc("set_recurring_plan_status", { p_request: pl.request_id, p_status: next });
      if (error) { notify("Couldn't update plan: " + error.message, "danger"); return; }
      await reload();
    } finally { setBusyPlan(null); }
  };

  const prepayPlan = async (pl: any, n: number) => {
    if (!(await askConfirm({
      title: `Prepay ${n} visit${n === 1 ? "" : "s"}?`,
      message: "You'll go to a secure checkout for the total. Each visit is held securely and released to your pro one at a time as it's completed. Unused visits are refundable.",
      confirmLabel: "Continue to checkout",
      danger: false,
    }))) return;
    setBusyPlan(pl.request_id);
    try {
      let url: unknown;
      try {
        const { data, error } = await supabase.functions.invoke("create-recurring-prepayment", { body: { plan_request_id: pl.request_id, occurrences: n, return: "app" } });
        const reason = await invokeReason(error, data, "Could not start checkout");
        if (reason) { notify("Prepay couldn't start: " + reason, "danger"); return; }
        url = (data as { url?: unknown } | null)?.url;
      } catch (e) {
        notify("Prepay couldn't start: " + String((e as Error)?.message ?? e), "danger");
        return;
      }
      if (typeof url !== "string" || !url.startsWith("https://")) { notify("Prepay couldn't start: Could not start checkout", "danger"); return; }
      if ((await openCheckout(url)) === "failed") { notify("Couldn't open the checkout. Check your connection and try again.", "danger"); return; }
      // Proof is the plan's pool (the webhook), never the browser's return.
      const landed = await pollAfterCheckout(async () => {
        const { data, error } = await supabase.rpc("list_my_recurring_plans");
        if (error || !Array.isArray(data)) return false;
        return pooled((data as any[]).find((x) => x.request_id === pl.request_id));
      });
      if (landed) notify(`Prepaid ${n} visits — held securely and released one visit at a time.`);
      await reload();
    } finally { setBusyPlan(null); }
  };

  return (
    <Screen onRefresh={reload}>
      <ScreenHeader title="Recurring plans" />
      {d.plansFailed ? <Txt size={0.8} color={t.warn} style={{ marginTop: t.s3 }}>{"Couldn't refresh your plans. Showing the last ones we loaded — pull down to try again."}</Txt> : null}
      {d.plans.length === 0 ? (
        <View style={{ alignItems: "center", paddingVertical: t.s8, gap: t.s2 }}>
          <Txt variant="display" size={1.5}>No recurring plans</Txt>
          <Txt size={0.9} color={rgba(t.muted, 0.6)} style={{ textAlign: "center" }}>{"Book a job as recurring and we'll line up each visit automatically — you can manage and prepay them here."}</Txt>
        </View>
      ) : (
        <Group label={"RECURRING PLANS · " + d.plans.length}>
          <Txt size={0.8} color={rgba(t.muted, 0.6)} style={{ marginBottom: t.s3 }}>{"We'll line up each visit automatically. Prepay ahead to lock it in — held securely, released one visit at a time."}</Txt>
          <View style={{ gap: t.s3 }}>
            {d.plans.map((pl: any) => {
              const paused = pl.recurring_plan_status !== "active";
              const cadence = pl.recurring_frequency === "per_km"
                ? (pl.recurring_interval_km ? `Every ~${Number(pl.recurring_interval_km).toLocaleString()} km` : "By distance")
                : (freqLabel(pl.recurring_frequency) || "Recurring");
              const hasPool = pooled(pl);
              const remaining = hasPool ? Math.max(0, Number(pl.prepay_total || 0) - Number(pl.prepay_released || 0)) : 0;
              const busy = busyPlan === pl.request_id;
              const sub = cadence + (pl.contractor_company ? ` · ${pl.contractor_company}` : "")
                + (pl.next_due ? ` · next ${new Date(pl.next_due).toLocaleDateString("en-CA", { timeZone: "America/Edmonton" })}` : "");
              return (
                <Card key={pl.request_id}>
                  <Row icon="calendar" tone={paused ? "warn" : "good"} title={pl.service_needed} sub={sub}
                    right={<Pill tone={paused ? "warn" : "good"}>{paused ? "Paused" : "Active"}</Pill>} />
                  {hasPool ? (
                    <Txt size={0.8} color={t.success} style={{ paddingHorizontal: t.s4, paddingBottom: t.s2 }}>
                      {`✓ ${remaining} of ${pl.prepay_total} prepaid visit${Number(pl.prepay_total) === 1 ? "" : "s"} remaining.`}
                    </Txt>
                  ) : null}
                  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: t.s2, padding: t.s3, borderTopWidth: t.hairW, borderTopColor: t.hair }}>
                    {!hasPool && !paused ? [2, 3].map((n) => (
                      <Button key={n} loading={busy} disabled={busyPlan != null && !busy} onPress={() => void prepayPlan(pl, n)}>{`Prepay ${n} visits`}</Button>
                    )) : null}
                    <Button variant="ghost" disabled={busyPlan != null} onPress={() => void togglePlan(pl)}>{paused ? "Resume plan" : "Pause plan"}</Button>
                  </View>
                </Card>
              );
            })}
          </View>
        </Group>
      )}
    </Screen>
  );
}

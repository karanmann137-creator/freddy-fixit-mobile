// Stage payments, the CLIENT's half of web components/MilestonePanel.tsx (PLAN 4.9).
// The contractor's half is features/contractor/job/MilestonePanel.tsx.
//
//   approve the plan   approve_milestone_schedule, then the contract copy email
//   fund a stage       create-milestone-payment with { milestone_id, return: "app" }
//                      in the in-app browser (E2); the stage ROW is the proof, never the return
//   approve + release  approve_milestone, then release-payment { milestone_id }
//   dispute a stage    dispute_milestone
//
// MONEY: the app computes nothing. Web previews the stage fee from platform_fee_rate()
// with money.ts; here the fee is not shown as a number at all, because the app may not
// compute a charge (PLAN §0) and no server preview covers a stage yet. Checkout shows the
// exact total before anything is paid. "Release $X" is the row's own contractor_payout.
import React, { useCallback, useEffect, useState } from "react";
import { View } from "react-native";
import { Button, Field, Txt, askConfirm, notify, rgba, useTheme } from "@/kit";
import { supabase } from "@/lib/supabase";
import { sendContractCopy, CONTRACT_COPY_FAILED } from "@/lib/contractCopy";
import { serverReason } from "./reads";
import { openCheckout, pollAfterCheckout, startCheckout } from "@/features/payments/checkout";
import { ErrLine, OkLine, P, Panel, PanelHead, defer } from "@/features/contractor/job/parts";

type Milestone = { id: string; seq: number; title: string; amount: number; contractor_payout: number; status: string };

const money = (n: number) => "$" + (Math.round(n * 100) / 100).toFixed(2);
const STATUS_LABEL: Record<string, string> = {
  pending: "Not funded", funded: "Funded — in progress", completed: "Done — awaiting your OK",
  released: "Paid out", disputed: "Disputed", refunded: "Refunded to client",
};

export function ClientMilestonePanel({ job, contractBlocked, onUpdated }: { job: any; contractBlocked: boolean; onUpdated: () => Promise<unknown> | void }) {
  const { t } = useTheme();
  const total = Number(job?.amount ?? 0);
  const jobId: string = job.id;
  const [rows, setRows] = useState<Milestone[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [disputeFor, setDisputeFor] = useState<string | null>(null);
  const [disputeText, setDisputeText] = useState("");
  // The job row's status, overridden locally between our approve and the re-read.
  const [schedOverride, setSchedOverride] = useState<string | null>(null);
  const schedStatus: string | null = schedOverride ?? job?.milestone_schedule_status ?? null;

  /** Returns the fresh rows (null = couldn't read). A failed read is never "no plan yet". */
  const load = useCallback(async (): Promise<Milestone[] | null> => {
    const { data, error } = await supabase.rpc("get_job_milestones", { p_job_id: jobId });
    if (error) { setLoadFailed(true); setRows((r) => r ?? []); return null; }
    const next = (data ?? []) as unknown as Milestone[];
    setLoadFailed(false);
    setRows(next);
    return next;
  }, [jobId]);
  useEffect(() => { defer(load); }, [load]);

  if (rows === null) return <View style={{ marginTop: t.s4 }}><Panel tone="accent"><PanelHead icon="clipboard-list">MILESTONE PAYMENTS</PanelHead><P>Loading the payment plan…</P></Panel></View>;
  if (loadFailed) {
    return (
      <View style={{ marginTop: t.s4 }}>
        <Panel tone="accent">
          <PanelHead icon="alert-triangle">MILESTONE PAYMENTS</PanelHead>
          <P>{"We couldn't load the payment plan for this job just now. Nothing has changed and no payment has been affected. If it keeps happening, email hello@freddyfixit.ca."}</P>
          <Button onPress={() => { setRows(null); void load(); }}>Try again</Button>
        </Panel>
      </View>
    );
  }

  if (rows.length === 0) {
    // web: the plan isn't here yet (a "proposed" status with no rows renders nothing on web either).
    if (schedStatus === "proposed") return null;
    return (
      <View style={{ marginTop: t.s4 }}>
        <Panel tone="accent">
          <PanelHead icon="clipboard-list">MILESTONE PAYMENTS</PanelHead>
          <P>{"This is a big job (" + money(total) + "). Your contractor is setting up a stage-by-stage payment plan so you only pay as work gets done. You'll be able to review and approve it here shortly."}</P>
        </Panel>
      </View>
    );
  }

  const busy = busyKey !== null;
  const run = async (key: string, fn: () => Promise<void>) => {
    if (busyKey) return;
    setBusyKey(key); setErr(null); setMsg(null);
    try { await fn(); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } finally { setBusyKey(null); }
  };
  const after = async () => { await load(); await onUpdated(); };

  const anyDisputed = rows.some((m) => m.status === "disputed");
  const firstPending = rows.find((m) => m.status === "pending")?.id ?? null;
  // Refunded is terminal too (web; matches release-payment / refund-milestone).
  const earlierDone = (seq: number) => rows.filter((m) => m.seq < seq).every((m) => m.status === "released" || m.status === "refunded");
  // The plan must be approved before any stage is funded (web shows Fund only then, via the server's gate).
  const planApproved = schedStatus !== "proposed";

  const approvePlan = () => run("plan", async () => {
    const { error } = await supabase.rpc("approve_milestone_schedule", { p_job_id: jobId });
    if (error) throw new Error(error.message);
    // Alberta: the written contract copy starts the 10-day cancellation clock. Never blocks the approval.
    void sendContractCopy(jobId).then((ok) => { if (!ok) setMsg(CONTRACT_COPY_FAILED); });
    setSchedOverride("approved");
    setMsg("Plan approved — you can fund the first stage.");
    await after();
  });

  const fund = (m: Milestone) => run(m.id, async () => {
    if (contractBlocked) throw new Error("Please sign the service agreement above before funding this stage.");
    const start = await startCheckout("create-milestone-payment", { milestone_id: m.id });
    if ("reason" in start) throw new Error(start.reason);
    if ((await openCheckout(start.url)) === "failed") throw new Error("Couldn't open the checkout. Check your connection and try again.");
    // Proof is the stage row leaving "pending" (the webhook), never the browser's return.
    const landed = await pollAfterCheckout(async () => {
      const fresh = await load();
      return !!fresh?.find((x) => x.id === m.id && x.status !== "pending");
    });
    if (landed) setMsg("Stage funded — it's held securely until you approve the work.");
    await onUpdated();
  });

  const approveRelease = async (m: Milestone) => {
    if (!(await askConfirm({
      title: "Release " + money(m.contractor_payout) + " for “" + m.title + "”?",
      message: "Only release once you're happy with this stage's work. Released money goes to your contractor and can't be pulled back from the app.",
      confirmLabel: "Approve & release",
      danger: false,
    }))) return;
    return run(m.id, async () => {
      const { error } = await supabase.rpc("approve_milestone", { p_milestone: m.id });
      if (error) throw new Error(error.message);
      // Approved but not yet paid out: the server's reason if it gave one, else web's wording.
      // reconcile-payouts retries the release either way.
      const FALLBACK = "We approved the stage but couldn't release the payment just now. Pull down to refresh — if it still hasn't gone through, email hello@freddyfixit.ca.";
      // A non-JSON body or a network failure is NOT a reason: the client must still hear that
      // the approval itself went through (web's fallback), never "non-2xx status code".
      let failed: string | null = null;
      try {
        const { data, error: rErr } = await supabase.functions.invoke("release-payment", { body: { milestone_id: m.id } });
        if (rErr || (data as { error?: unknown } | null)?.error) {
          const why = await serverReason(rErr, data);
          failed = why ? "We approved the stage, but the payment couldn't be released yet: " + why : FALLBACK;
        }
      } catch { failed = FALLBACK; }
      if (failed) { await after(); throw new Error(failed); }
      setMsg("Approved — payment released for this stage.");
      await after();
    });
  };

  const submitDispute = (m: Milestone) => run(m.id, async () => {
    const why = disputeText.trim();
    if (!why) throw new Error("Please tell us what went wrong so we can review it.");
    const { error } = await supabase.rpc("dispute_milestone", { p_milestone: m.id, p_reason: why });
    if (error) throw new Error(error.message);
    setDisputeFor(null); setDisputeText("");
    notify("Stage disputed — its payment is frozen while we review.");
    await after();
  });

  return (
    <View style={{ marginTop: t.s4 }}>
      <Panel tone="accent">
        <PanelHead icon="clipboard-list">{"MILESTONE PAYMENTS — " + money(total) + " IN " + rows.length + " STAGES"}</PanelHead>
        <ErrLine>{err}</ErrLine>
        <OkLine>{msg}</OkLine>

        {!planApproved ? (
          <View style={{ gap: t.s2 }}>
            <P>Your contractor proposed this plan. You only pay each stage right before it starts — nothing is charged until you approve and fund the first stage.</P>
            <Button loading={busyKey === "plan"} disabled={busy} onPress={() => void approvePlan()}>Approve this plan</Button>
          </View>
        ) : null}

        {anyDisputed ? <Txt size={0.82} lh={1.5} color={t.danger}>A stage is under dispute. The rest of the plan is paused until our team resolves it.</Txt> : null}

        {rows.map((m) => {
          const nextToFund = planApproved && m.id === firstPending && earlierDone(m.seq) && !anyDisputed;
          return (
            <View key={m.id} style={{ padding: t.s3, gap: t.s2, borderRadius: t.r2, backgroundColor: rgba(t.fg, 0.04), borderWidth: t.hairW, borderColor: rgba(t.fg, 0.08) }}>
              <View style={{ flexDirection: "row", justifyContent: "space-between", gap: t.s2 }}>
                <Txt variant="bodyMedium" size={0.9} style={{ flex: 1 }}>{m.seq + ". " + m.title}</Txt>
                <Txt variant="bodyMedium" size={0.9} color={t.success}>{money(m.amount)}</Txt>
              </View>
              <Txt size={0.76} variant="bodyMedium" color={m.status === "released" ? t.success : m.status === "disputed" ? t.danger : m.status === "completed" ? t.warn : rgba(t.muted, 0.8)}>{"● " + (STATUS_LABEL[m.status] ?? m.status)}</Txt>

              {m.status === "pending" && nextToFund ? (
                <View style={{ gap: t.s2 }}>
                  <Txt size={0.78} lh={1.45} color={rgba(t.muted, 0.75)}>{"Pay " + money(m.amount) + " plus the service fee — checkout shows the exact total before you pay. Held securely until you approve this stage."}</Txt>
                  {contractBlocked ? <Txt size={0.76} color={t.warn}>Please sign the service agreement above before funding this stage.</Txt> : null}
                  <Button loading={busyKey === m.id} disabled={busy || contractBlocked} onPress={() => void fund(m)}>Fund this stage</Button>
                </View>
              ) : null}
              {m.status === "pending" && !nextToFund && planApproved ? <Txt size={0.76} color={rgba(t.muted, 0.6)}>Unlocks once the previous stage is released.</Txt> : null}
              {m.status === "funded" ? <Txt size={0.76} color={rgba(t.muted, 0.6)}>Funded and held. Your contractor is doing the work.</Txt> : null}

              {m.status === "completed" ? (
                <View style={{ gap: t.s2 }}>
                  <Button loading={busyKey === m.id && disputeFor !== m.id} disabled={busy} onPress={() => void approveRelease(m)}>{"Approve & release " + money(m.contractor_payout)}</Button>
                  <Button variant="ghost" disabled={busy} onPress={() => { setDisputeFor(disputeFor === m.id ? null : m.id); setDisputeText(""); setErr(null); }}>{"Something's wrong"}</Button>
                  {disputeFor === m.id ? (
                    <View style={{ padding: t.s3, borderRadius: t.r2, backgroundColor: rgba(t.dangerRgb, 0.06), borderWidth: t.hairW, borderColor: rgba(t.dangerRgb, 0.25) }}>
                      <Txt size={0.78} lh={1.5} color={rgba(t.muted, 0.8)}>{"Tell us what's wrong with this stage. Its payment stays frozen — nothing is released to your contractor — while our team reviews it."}</Txt>
                      <Field label="What's wrong" multiline value={disputeText} onChangeText={setDisputeText} placeholder="What's wrong with the work in this stage?" />
                      <View style={{ flexDirection: "row", gap: t.s2, marginTop: t.s3 }}>
                        <Button loading={busyKey === m.id} disabled={busy || !disputeText.trim()} onPress={() => void submitDispute(m)}>Report this stage</Button>
                        <Button variant="ghost" disabled={busy} onPress={() => { setDisputeFor(null); setDisputeText(""); }}>Cancel</Button>
                      </View>
                    </View>
                  ) : null}
                </View>
              ) : null}
            </View>
          );
        })}
      </Panel>
    </View>
  );
}

// Stripe Connect payout setup in the app (PLAN 5.3, web change E2).
//
// Same AccountLink the website opens (create-connect-account); the body carries
// only `return: "app"`, which the edge function turns into
// https://freddyfixit.ca/app/return/connect?stripe=connected|refresh.
//
// ⚠️ `stripe=connected` IS NOT "PAYOUTS ARE ON". It is Stripe saying the browser
// left the onboarding form. Only refresh-connect-status (which re-reads the
// account from Stripe and writes contractors.stripe_payouts_enabled) says that,
// so the return is never read: when the sheet closes we ask the server.
import { supabase } from "@/lib/supabase";
import { invokeReason } from "@/features/job/reads";
import { openCheckout } from "./checkout";

export type ConnectStatus = {
  payoutsEnabled: boolean;
  requirements: string[];
  pending: string[];
  disabledReason: string | null;
};

const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

/** Live status from Stripe via the server, or null when it couldn't be read (then say nothing specific). */
export async function refreshConnectStatus(): Promise<ConnectStatus | null> {
  try {
    const { data, error } = await supabase.functions.invoke("refresh-connect-status", { body: {} });
    const d = data as { payouts_enabled?: unknown; requirements?: unknown; pending_verification?: unknown; disabled_reason?: unknown } | null;
    if (error || !d || d.payouts_enabled == null) return null;
    return {
      payoutsEnabled: !!d.payouts_enabled,
      requirements: strings(d.requirements),
      pending: strings(d.pending_verification),
      disabledReason: typeof d.disabled_reason === "string" ? d.disabled_reason : null,
    };
  } catch {
    return null;
  }
}

/**
 * Opens Stripe's onboarding, then asks the server what changed.
 * Returns a refusal to show verbatim, or the fresh status (null = couldn't read it).
 */
export async function runPayoutSetup(): Promise<{ reason: string } | { status: ConnectStatus | null }> {
  let url: unknown;
  try {
    const { data, error } = await supabase.functions.invoke("create-connect-account", { body: { return: "app" } });
    const reason = await invokeReason(error, data, "Could not start payout setup");
    if (reason) return { reason };
    url = (data as { url?: unknown } | null)?.url;
  } catch (e) {
    return { reason: String((e as Error)?.message ?? e) };
  }
  if (typeof url !== "string" || !url.startsWith("https://")) return { reason: "Could not start payout setup" };
  if ((await openCheckout(url)) === "failed") return { reason: "Couldn't open Stripe. Check your connection and try again." };
  return { status: await refreshConnectStatus() };
}

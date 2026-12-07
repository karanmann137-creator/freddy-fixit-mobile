// In-app checkout (PLAN 4.7 / 4.8, web change E2).
//
// The app opens the SAME Stripe Checkout Session the website does. The only
// difference is `return: "app"` in the request body, which the edge function
// (web supabase/functions/_shared/returnTo.ts) turns into
// https://freddyfixit.ca/app/return/payment?status=…&job=… instead of the
// dashboard. It is an enum, never a URL: we send nothing else.
//
// ⚠️ THE RETURN IS NEVER PROOF OF PAYMENT. `status=success` is Stripe saying the
// browser finished, not our webhook saying funded_amount moved. So this module
// never reads the return URL at all: when the browser sheet closes, the caller
// re-reads the job (and realtime keeps it live). Until universal links (web W3c)
// ship, the sheet does not close itself on return; the person taps Done, and the
// web AppReturn page tells them to come back to the app.
//
// ⚠️ ANDROID: Custom Tabs resolve openBrowserAsync as soon as the tab OPENS, not
// when it closes. So "closed" waits for the app to come back to the foreground
// before the caller polls. iOS resolves on Done, when the app is already active.
import { AppState, Platform } from "react-native";
import * as WebBrowser from "expo-web-browser";
import { supabase } from "@/lib/supabase";
import { invokeReason } from "@/features/job/reads";

export type CheckoutFn = "create-payment-intent" | "create-balance-payment";

/** Asks the server for a Checkout URL. The server sets amount, fee and split; the app sends only the job. */
export async function startCheckout(fn: CheckoutFn, jobId: string): Promise<{ url: string } | { reason: string }> {
  try {
    const { data, error } = await supabase.functions.invoke(fn, { body: { job_id: jobId, return: "app" } });
    const reason = await invokeReason(error, data, "Could not start checkout");
    if (reason) return { reason };
    const url = (data as { url?: unknown } | null)?.url;
    // https only, but NOT pinned to checkout.stripe.com: a Stripe custom domain would then make
    // every job unpayable in the app, and a fail-closed pay gate has done that twice on web.
    if (typeof url === "string" && url.startsWith("https://")) return { url };
    return { reason: "Could not start checkout" };
  } catch (e) {
    return { reason: String((e as Error)?.message ?? e) };
  }
}

/** Resolves once the person is back in the app (sheet closed, or app foregrounded on Android). */
function backInApp(): Promise<void> {
  return new Promise((resolve) => {
    let left = AppState.currentState !== "active";
    const done = () => { sub.remove(); clearTimeout(cap); resolve(); };
    const sub = AppState.addEventListener("change", (s) => {
      if (s !== "active") left = true;
      else if (left) done();
    });
    // If the tab never took the app to the background (split screen, a fast fail), don't hang forever.
    const cap = setTimeout(done, 10 * 60_000);
  });
}

/** Opens Checkout in the in-app browser. "failed" = it never opened (no charge can have started from it). */
export async function openCheckout(url: string): Promise<"closed" | "failed"> {
  try {
    const waiting = Platform.OS === "android" ? backInApp() : null;
    await WebBrowser.openBrowserAsync(url, { dismissButtonStyle: "done", createTask: false });
    if (waiting) await waiting;
    return "closed";
  } catch {
    return "failed";
  }
}

const POLL_MS = [0, 2500, 4000, 7000];

/**
 * Re-reads until `settled()` says the webhook has landed, or the schedule runs out.
 * The webhook is usually a second or two behind the redirect; realtime covers the rest.
 */
export async function pollAfterCheckout(read: () => Promise<boolean>): Promise<boolean> {
  for (const ms of POLL_MS) {
    if (ms) await new Promise((r) => setTimeout(r, ms));
    if (await read().catch(() => false)) return true;
  }
  return false;
}

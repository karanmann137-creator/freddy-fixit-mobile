// E3: deleting an account (owner rules, 2026-12-19). PLAN.md §0: the app adds no rule.
// The rule is public.account_deletion_blockers() (docs/server/…_account_deletion_blockers.sql):
// no open job or request, no money owed or held, no problem report still being reviewed.
// The delete-account edge function enforces the same function and refuses with 409, so this
// read is only so the person sees WHY first; it is never what makes deletion safe.
import { Platform } from "react-native";
import * as AppleAuthentication from "expo-apple-authentication";
import { supabase } from "@/lib/supabase";
import { invokeReason } from "@/features/job/reads";

export type Blocker = { code: string; message: string; job_id?: string | null; request_id?: string | null };
export type BlockersRead = { kind: "ok"; blockers: Blocker[] } | { kind: "error" };

// account_deletion_blockers is new (2026-12-19) and database.types.ts is generated only by the
// web repo, which Claude can't push to yet. Until the next `npm run sync` brings the type, call it
// through this one narrow signature. Delete this shim once the generated type has the function.
type BlockersRpc = (fn: "account_deletion_blockers") => PromiseLike<{ data: unknown; error: unknown }>;

/** Three outcomes, as every read: a failure is "couldn't check", never "nothing in the way". */
export async function readBlockers(): Promise<BlockersRead> {
  try {
    const rpc = supabase.rpc.bind(supabase) as unknown as BlockersRpc;
    const { data, error } = await rpc("account_deletion_blockers");
    if (error || !Array.isArray(data)) return { kind: "error" };
    // One line per thing in the way (a stage and its job can both name the same job).
    const seen = new Set<string>();
    const blockers = (data as Blocker[]).filter((b) => {
      const k = `${b.code}:${b.job_id ?? ""}:${b.request_id ?? ""}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
    return { kind: "ok", blockers };
  } catch {
    return { kind: "error" };
  }
}

/** Signed in with Apple? Then Apple must be told when the account goes (App Store rule 5.1.1(v)). */
async function usesApple(): Promise<boolean> {
  if (Platform.OS !== "ios") return false;
  const { data } = await supabase.auth.getSession();
  const providers = (data.session?.user.app_metadata?.providers as string[] | undefined) ?? [];
  return providers.includes("apple") || data.session?.user.app_metadata?.provider === "apple";
}

export type DeleteResult = { ok: true; warning?: string } | { ok: false; cancelled: true } | { ok: false; cancelled?: false; message: string };

export async function deleteMyAccount(): Promise<DeleteResult> {
  // A fresh Apple code lets the server revoke the Apple sign-in. Cancelling it cancels the delete:
  // it doubles as "are you really you".
  let appleCode: string | undefined;
  if (await usesApple()) {
    try {
      const cred = await AppleAuthentication.signInAsync({ requestedScopes: [] });
      appleCode = cred.authorizationCode ?? undefined;
    } catch (e) {
      if ((e as { code?: string })?.code === "ERR_REQUEST_CANCELED") return { ok: false, cancelled: true };
      return { ok: false, message: "Apple didn't confirm it's you. Nothing was deleted. Try again." };
    }
  }
  try {
    const { data, error } = await supabase.functions.invoke("delete-account", { body: appleCode ? { apple_authorization_code: appleCode } : {} });
    const reason = await invokeReason(error, data, "We couldn't delete your account just now. Try again.");
    if (reason) return { ok: false, message: reason };
    const warning = (data as { warning?: unknown } | null)?.warning;
    return { ok: true, warning: typeof warning === "string" ? warning : undefined };
  } catch {
    return { ok: false, message: "We couldn't reach Freddy Fix It. Check your connection, then try again." };
  }
}

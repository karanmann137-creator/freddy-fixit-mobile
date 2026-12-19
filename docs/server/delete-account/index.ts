import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";

const SUPABASE_URL     = Deno.env.get("SUPABASE_URL")!;
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const ANON_KEY         = Deno.env.get("SUPABASE_ANON_KEY")!;

// Review scores are on a 1-10 scale. Average below this (with >=1 review)
// marks a deleted contractor as "poor" for re-signup flagging. Tune freely.
const BAD_RATING_MAX = 6.0;

// The deletion rule lives in the DB: public.account_deletion_blockers() (E3, owner 2026-12-19).
// No open job or request, no money owed or held, no claim or report still being reviewed.
// The delete itself is public.delete_my_account_data(): it re-checks the rule in the same
// transaction, so it is all-or-nothing and nothing booked meanwhile is destroyed.

// Sign in with Apple: Apple requires apps to revoke the user's token when the account is deleted.
// The app sends a fresh `apple_authorization_code` (it asks Apple for one at delete time). Needs
// the secrets APPLE_TEAM_ID, APPLE_KEY_ID, APPLE_PRIVATE_KEY (.p8 contents); without them, or
// with no code, revoking is skipped and deletion still goes ahead.
const APPLE_CLIENT_ID = Deno.env.get("APPLE_CLIENT_ID") ?? "ca.freddyfixit.app";
const STORAGE_BUCKETS = ["portfolio-photos", "completion-photos", "problem-photos"];

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
}
const b64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** ES256 client secret for Apple's token endpoints, signed with the .p8 key. */
async function appleClientSecret(teamId: string, keyId: string, p8: string): Promise<string> {
  const pem = p8.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
  const der = Uint8Array.from(atob(pem), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("pkcs8", der, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const now = Math.floor(Date.now() / 1000);
  const enc = (o: unknown) => b64url(new TextEncoder().encode(JSON.stringify(o)));
  const head = enc({ alg: "ES256", kid: keyId });
  const body = enc({ iss: teamId, iat: now, exp: now + 300, aud: "https://appleid.apple.com", sub: APPLE_CLIENT_ID });
  const sig = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, new TextEncoder().encode(`${head}.${body}`)));
  return `${head}.${body}.${b64url(sig)}`;
}

/** Best effort: exchange the fresh code for a refresh token, then revoke it. Returns what happened. */
async function revokeApple(code: string): Promise<"revoked" | "skipped" | "failed"> {
  const teamId = Deno.env.get("APPLE_TEAM_ID"), keyId = Deno.env.get("APPLE_KEY_ID"), p8 = Deno.env.get("APPLE_PRIVATE_KEY");
  if (!teamId || !keyId || !p8) return "skipped";
  try {
    const secret = await appleClientSecret(teamId, keyId, p8);
    const form = (o: Record<string, string>) => new URLSearchParams(o).toString();
    // Apple must never hold up a deletion: 5s per call, then give up (the account still goes).
    const tok = await fetch("https://appleid.apple.com/auth/token", {
      signal: AbortSignal.timeout(5000),
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form({ client_id: APPLE_CLIENT_ID, client_secret: secret, code, grant_type: "authorization_code" }),
    });
    const t = await tok.json().catch(() => ({}));
    const token = t.refresh_token ?? t.access_token;
    if (!tok.ok || !token) return "failed";
    const rev = await fetch("https://appleid.apple.com/auth/revoke", {
      signal: AbortSignal.timeout(5000),
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form({ client_id: APPLE_CLIENT_ID, client_secret: secret, token, token_type_hint: t.refresh_token ? "refresh_token" : "access_token" }),
    });
    return rev.ok ? "revoked" : "failed";
  } catch (_) { return "failed"; }
}

const normEmail = (e?: string | null) => (e ?? "").trim().toLowerCase();
const normPhone = (p?: string | null) => (p ?? "").replace(/\D/g, "");
const normName  = (f?: string | null, l?: string | null) =>
  [f ?? "", l ?? ""].join(" ").trim().toLowerCase().replace(/\s+/g, " ");

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });

  try {
    const authHeader = req.headers.get("Authorization") ?? "";
    const caller = createClient(SUPABASE_URL, ANON_KEY, {
      global: { headers: { Authorization: authHeader } },
    });
    const { data: { user }, error: userErr } = await caller.auth.getUser();
    if (userErr || !user) return json({ error: "You must be signed in to delete your account." }, 401);
    const uid = user.id;

    const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY);

    // Every read before the delete must succeed: a silent failure would skip the poor-rating
    // tombstone and let a badly rated contractor re-sign up clean.
    const cantCheck = () => json({ error: "We couldn't check your account just now, so nothing was deleted. Please try again." }, 503);
    const { data: profile, error: profReadErr } = await admin
      .from("profiles")
      .select("id, role, email, first_name, last_name, phone")
      .eq("id", uid)
      .maybeSingle();
    if (profReadErr) return cantCheck();

    // The rule (DB). Fails closed: if we can't check, we don't delete.
    const { data: blockers, error: blkErr } = await admin.rpc("account_deletion_blockers", { p_user: uid });
    if (blkErr || !Array.isArray(blockers)) return cantCheck();
    if (blockers.length > 0) {
      return json({ error: String(blockers[0].message), blockers }, 409);
    }

    // Read what the poor-rating tombstone needs BEFORE the data goes (written only once it has).
    const { data: contractor, error: conErr } = await admin
      .from("contractors").select("id").eq("id", uid).maybeSingle();
    if (conErr) return cantCheck();
    let tombstone: Record<string, unknown> | null = null;
    if (contractor) {
      const { data: revs, error: revErr } = await admin
        .from("reviews")
        .select("price_score, experience_score, result_score")
        .eq("contractor_id", uid);
      if (revErr) return cantCheck();
      if (revs && revs.length > 0) {
        const avg = revs.reduce(
          (sum, r) => sum + ((r.price_score + r.experience_score + r.result_score) / 3), 0,
        ) / revs.length;
        if (avg < BAD_RATING_MAX) {
          const email = normEmail(profile?.email);
          const phone = normPhone(profile?.phone);
          const name  = normName(profile?.first_name, profile?.last_name);
          tombstone = {
            email_hash:   email ? await sha256Hex(email) : null,
            phone_hash:   phone ? await sha256Hex(phone) : null,
            name_hash:    name  ? await sha256Hex(name)  : null,
            review_count: revs.length,
            avg_score:    Number(avg.toFixed(2)),
            was_poor:     true,
          };
        }
      }
    }

    // One transaction: re-check the rule, scrub requests, delete sent messages and the profile.
    // Anything booked since the check above makes it return the blockers and change nothing.
    const { data: still, error: delErr } = await admin.rpc("delete_my_account_data", { p_user: uid });
    if (delErr || !Array.isArray(still)) {
      return json({ error: "We couldn't delete your account just now. Nothing was deleted. Please try again, or email hello@freddyfixit.ca." }, 500);
    }
    if (still.length > 0) {
      return json({ error: String(still[0].message), blockers: still }, 409);
    }

    if (tombstone) {
      // Best effort (the account is already gone), but never invisible.
      const { error: tErr } = await admin.from("deleted_account_flags").insert(tombstone);
      if (tErr) console.error("delete-account: poor-rating tombstone not written", tErr.message);
    }

    // Apple token revoke (best effort, time-boxed), now that the data is gone and before the login goes.
    let body: { apple_authorization_code?: string } = {};
    try { body = await req.json(); } catch (_) { /* no body is fine */ }
    const apple = body.apple_authorization_code ? await revokeApple(String(body.apple_authorization_code)) : "skipped";

    // Best-effort storage sweep (only catches files stored under a `${uid}/` folder).
    for (const bucket of STORAGE_BUCKETS) {
      try {
        const { data: files } = await admin.storage.from(bucket).list(uid, { limit: 1000 });
        if (files && files.length > 0) {
          await admin.storage.from(bucket).remove(files.map((f) => `${uid}/${f.name}`));
        }
      } catch (_) { /* never block deletion on storage cleanup */ }
    }

    // Remove the auth login (the profile row is already gone).
    const { error: authErr } = await admin.auth.admin.deleteUser(uid);
    if (authErr) {
      return json({
        ok: true,
        warning: "Your data was deleted, but the login record couldn't be removed automatically. Email hello@freddyfixit.ca and we'll finish it.",
      }, 200);
    }

    return json({ ok: true, apple }, 200);
  } catch (e) {
    console.error("delete-account: unexpected", e);
    return json({ error: "Something went wrong while deleting your account. Please email hello@freddyfixit.ca and we'll check it for you." }, 500);
  }
});


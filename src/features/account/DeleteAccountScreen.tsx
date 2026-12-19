// E3: Delete account, in the app (App Store rule 5.1.1(v)). Owner rules, 2026-12-19:
// not while a job or request is open, money is owed or held, or a problem report is still
// being reviewed. The server decides (account_deletion_blockers + delete-account, 409);
// this screen shows the answer first, and each thing in the way opens where it's fixed.
import React, { useCallback, useEffect, useState } from "react";
import { Linking, View } from "react-native";
import { router } from "expo-router";
import { Button, Card, DeadEnd, Group, Row, Screen, ScreenHeader, SkRow, Stack, Txt, askConfirm, notify, rgba, useDelayed, useTheme } from "@/kit";
import { signOut } from "@/features/auth/flow";
import { deleteMyAccount, readBlockers, type Blocker, type BlockersRead } from "./deletion";

const SUPPORT_EMAIL = "hello@freddyfixit.ca";
type Role = "client" | "contractor";

/** Where each blocker is fixed. A request only exists on the client side. */
function hrefFor(b: Blocker, role: Role): (() => void) | undefined {
  if (b.job_id) {
    const id = b.job_id;
    return role === "client"
      ? () => router.push({ pathname: "/client/job/[id]", params: { id } })
      : () => router.push({ pathname: "/contractor/job/[id]", params: { id } });
  }
  if (b.request_id && role === "client") {
    const id = b.request_id;
    return () => router.push({ pathname: "/client/request/[id]", params: { id } });
  }
  return undefined;
}

export function DeleteAccountScreen({ role }: { role: Role }) {
  const { t } = useTheme();
  const showSkeleton = useDelayed();
  const [read, setRead] = useState<BlockersRead | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const [nonce, setNonce] = useState(0);
  // A read in flight when the screen goes (or is superseded) must not land.
  useEffect(() => {
    let live = true;
    readBlockers().then((r) => { if (live) setRead(r); });
    return () => { live = false; };
  }, [nonce]);
  const load = useCallback(async () => {
    const r = await readBlockers();
    setRead(r);
  }, []);

  const onDelete = async () => {
    const yes = await askConfirm({
      title: "Delete your account?",
      message: "This can't be undone. Your profile, photos, the messages you sent and your sign-in are deleted.",
      confirmLabel: "Delete account",
      danger: true,
    });
    if (!yes) return;
    setBusy(true);
    setFailure(null);
    const r = await deleteMyAccount();
    setBusy(false);
    if (r.ok) {
      await signOut(); // the session's user no longer exists; clear it here too
      notify(r.warning ?? "Your account has been deleted.", "neutral");
      router.replace("/");
      return;
    }
    if (r.cancelled) return;
    setFailure(r.message);
    void load(); // a 409 means something changed since this screen loaded: show what
  };

  if (read?.kind === "error") {
    return <DeadEnd msg="We couldn't check your account just now, so nothing can be deleted yet. Check your connection, then try again." onRetry={() => { setRead(null); setNonce((n) => n + 1); }} />;
  }

  return (
    <Screen onRefresh={load}>
      <ScreenHeader title="Delete account" />
      {read === null ? (
        showSkeleton ? <View style={{ paddingTop: t.s4, gap: t.s4 }} accessibilityLabel="Checking your account"><SkRow /><SkRow /></View> : null
      ) : read.blockers.length > 0 ? (
        <>
          <Txt lh={1.5} color={rgba(t.muted, 0.8)} style={{ marginTop: t.s4 }}>
            You can delete your account once nothing is still open or owed. Sort these out first:
          </Txt>
          <Group label="STILL OPEN">
            <Card>
              {read.blockers.map((b) => {
                const go = hrefFor(b, role);
                return (
                  <Row key={`${b.code}:${b.job_id ?? ""}:${b.request_id ?? ""}`} icon="alert-triangle" tone="warn"
                    title={b.message} chevron={!!go} onPress={go}
                    accessibilityLabel={go ? b.message + ". Opens it" : undefined} />
                );
              })}
            </Card>
          </Group>
          <Group label="NEED A HAND?">
            <Card>
              <Row icon="mail" tone="neutral" title="Email us" sub={SUPPORT_EMAIL} chevron
                onPress={() => Linking.openURL(`mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent("Deleting my account")}`)
                  .catch(() => notify(`Couldn't open your email app. Write to ${SUPPORT_EMAIL}.`, "danger"))} />
            </Card>
          </Group>
        </>
      ) : (
        <>
          <Group label="WHAT'S DELETED">
            <Card>
              <Row icon="trash" tone="neutral" title="Your profile, photos and sign-in" sub="Including your saved addresses, favourites and the messages you sent." />
            </Card>
          </Group>
          <Group label="WHAT'S KEPT">
            <Card>
              <Row icon="file" tone="neutral" title="Job, payment, agreement and claim records"
                sub="Kept for legal and tax records, as our Privacy Policy explains. A signed agreement keeps the name it was signed with." />
            </Card>
          </Group>
          {failure ? <Txt color={t.danger} lh={1.5} style={{ marginTop: t.s4 }} accessibilityLiveRegion="polite">{failure}</Txt> : null}
          <Stack>
            <Button variant="danger" full loading={busy} onPress={() => void onDelete()}>Delete my account</Button>
          </Stack>
        </>
      )}
    </Screen>
  );
}

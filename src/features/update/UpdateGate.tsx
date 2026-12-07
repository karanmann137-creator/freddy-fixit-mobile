// The update wall (PLAN step 7.2, web change D3). Mounted once in the root layout.
//
// Shipped apps run old JavaScript for weeks (CLAUDE.md, backward compatibility).
// When a server change finally has to drop something an old build reads, the
// owner raises `min_app_version` and every older build lands here instead of on
// a screen that half-works.
//
// ⚠️ THIS FAILS OPEN, ON PURPOSE. appUpdateRequired (synced web platformStatus.ts)
// is false for a missing floor, a failed read, or either version unparseable.
// A wrong wall is an uninstall; a missed wall is one more day on the old build.
// So nothing here waits for the read: the app renders while it is in flight.
import React, { useEffect } from "react";
import { AppState, Linking, Platform } from "react-native";
import Constants from "expo-constants";
import { Button, DeadEnd } from "@/kit";
import { appUpdateRequired, usePlatformStatus } from "@/lib/platformStatus";

/** The JS that is RUNNING (an EAS Update carries its own app version), which is what the floor protects. */
const RUNNING = Constants.expoConfig?.version ?? null;

const ANDROID_ID = "ca.freddyfixit.app";
// The App Store id only exists once the listing does. Without it the button opens the
// App Store's search for the app, which still gets the person to the update.
const IOS_ID = process.env.EXPO_PUBLIC_IOS_APP_STORE_ID;

function openStore() {
  const url = Platform.OS === "android"
    ? `market://details?id=${ANDROID_ID}`
    : IOS_ID ? `itms-apps://apps.apple.com/app/id${IOS_ID}` : "itms-apps://apps.apple.com/search?term=Freddy%20Fix%20It";
  const web = Platform.OS === "android"
    ? `https://play.google.com/store/apps/details?id=${ANDROID_ID}`
    : "https://freddyfixit.ca";
  Linking.openURL(url).catch(() => Linking.openURL(web).catch(() => {}));
}

export function UpdateGate({ children }: { children: React.ReactNode }) {
  const { status, refresh } = usePlatformStatus();
  const wall = appUpdateRequired(status, RUNNING);

  // Coming back from the store (or after the owner lowers the floor): ask again.
  useEffect(() => {
    if (!wall) return;
    const sub = AppState.addEventListener("change", (s) => { if (s === "active") refresh(); });
    return () => sub.remove();
  }, [wall, refresh]);

  if (!wall) return <>{children}</>;
  return (
    <DeadEnd
      msg="This version of Freddy Fix It is out of date. Update the app to keep using it. Your jobs, messages and payments are all safe."
      onRetry={refresh}
      alt={<Button variant="primary" onPress={openStore}>{Platform.OS === "android" ? "Update on Google Play" : "Update on the App Store"}</Button>}
    />
  );
}

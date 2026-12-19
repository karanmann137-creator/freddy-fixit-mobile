#!/usr/bin/env node
// Layer 1 of the review gates (PLAN.md §8a): mechanical rules, on every push.
// Each rule maps to a real failure on the web platform. Don't weaken one to get
// a build through: fix the code. A line that genuinely needs an exception carries
// `rule-ok: <reason>` (3+ words) in a comment on that line.
//
// Built on the TypeScript parser (scripts/lib/source.mjs), so strings, regexes,
// JSX text and comments can't fool it. Only files listed in shared.lock.json are
// skipped. They are web copies, reviewed in the web repo and proven unedited
// by check:shared.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, dirname, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { blankComments, browserGlobalRefs, lineOf, parse, walk } from "./lib/source.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SRC = join(ROOT, "src");
const LOCKED = new Set(Object.keys(JSON.parse(readFileSync(join(ROOT, "shared.lock.json"), "utf8")).files));

function walkDir(dir) {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walkDir(p) : /\.(ts|tsx)$/.test(n) ? [p] : [];
  });
}

const problems = [];
const RULE_OK = /rule-ok:\s*\S+(\s+\S+){2,}/;

// ---------------------------------------------------------------- rule tables
const LINE_RULES = [ // run on the comment-blanked text, line by line
  { rule: "No `as any` on a Supabase call: the typed client is the point", test: (l) => /(supabase\.|\.rpc\(|functions\.invoke)/.test(l) && /\bas any\b/.test(l) },
  { rule: "No colour literal outside the tokens: use useTheme().t / rgba()",
    test: (l) => /(["'`])#[0-9a-fA-F]{3,8}\1|\b(rgba?|hsla?)\(\s*\d/.test(l), skip: (rel) => rel === "src/kit/theme.tsx" },
  { rule: "Consumer wording: say \"held securely\", never \"escrow\"", test: (l) => /escrow/i.test(l) },
  { rule: "The inbox hooks run ONCE per area (ChatInboxProvider): read useChatInbox(). A second caller subscribes the same fixed realtime topic and throws",
    test: (l) => /\b(useConversations|useBidThreads)\(/.test(l), skip: (rel) => rel === "src/features/chat/inbox.tsx" },
  { rule: "PLAN §0: show get_job_fee / jobFunding figures (features/job/reads.ts shownTotal, shownBalance), never estimateJobTotal / estimateJobBalance",
    test: (l) => /\bestimateJob(Total|Balance)\(/.test(l) },
  { rule: "PLAN §0 (owner 2026-11-27): price previews come from price_preview (features/job/pricePreview.ts); no priceChangeMath and no local commission maths in the app",
    test: (l) => /\bpriceChangeMath\(|\(1\s*-\s*(commission|rate)\)\s*\*|\*\s*\(1\s*-\s*(commission|rate)\)|\.funded\s*-\s*\w+\.newTotal/.test(l) },
  { rule: "Use PressableScale (kit), not a raw Pressable: every tap gets the same press scale, spring and haptic",
    test: (l) => /<Pressable[\s>]/.test(l), skip: (rel) => !/^src\/(features|app)\//.test(rel) },
  { rule: "A realtime channel needs a fresh topic (+ nextTopic()): supabase-js hands back a channel still leaving, which silently receives nothing",
    test: (l) => /supabase\.channel\(/.test(l) && !/nextTopic\(\)/.test(l) },
];

// Money: a rate-looking number in a statement whose identifiers include a money word.
// Identifiers are split into words (platformFee → platform, fee; FEE_RATE → fee, rate),
// so "center", "accent" or "percentage" never count.
const MONEY_WORDS = new Set(["fee", "fees", "rate", "rates", "commission", "payout", "payouts", "amount", "price",
  "total", "cents", "deposit", "balance", "charge", "earn", "earned", "earnings", "subtotal", "tax", "net"]);
const RATE_VALUES = new Set([0.93, 0.07, 0.03, 0.4]);
const words = (id) => id.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z]+/).filter(Boolean);

// Kit sizes: a non-zero number literal as a style value, JSX prop or default param in src/kit.
// These keys are not sizes, so numbers are fine there. <Txt size> is a rem type scale.
const NOT_A_SIZE = new Set(["flex", "flexGrow", "flexShrink", "opacity", "zIndex", "shadowOpacity", "aspectRatio",
  "numberOfLines", "duration", "delay", "ms", "after", "stopOpacity", "scale", "rotate", "lh", "ls", "damping", "dampingRatio", "stiffness", "mass", "max", "lines", "scaleLarge", "initialNumToRender", "windowSize"]);

// ---------------------------------------------------------------- per file
const files = walkDir(SRC)
  .map((abs) => ({ rel: relative(ROOT, abs).split(sep).join("/"), text: readFileSync(abs, "utf8") })) // "/" on every OS
  .filter((f) => !LOCKED.has(f.rel));

for (const f of files) {
  const sf = parse(f.text, f.rel);
  const raw = f.text.split("\n");
  const code = blankComments(f.text, sf).split("\n");
  // The comment text on each line = the characters blanking removed. rule-ok only counts there,
  // so a string that happens to contain "rule-ok:" exempts nothing.
  const comments = raw.map((l, i) => {
    const c = code[i] ?? "";
    let j = 0;
    while (j < l.length && l[j] === c[j]) j++;
    return j < l.length ? l.slice(j) : ""; // from the first blanked character: the comment
  });
  const ok = (line) => RULE_OK.test(comments[line] ?? "");
  const report = (line, rule) => { if (!ok(line)) problems.push(`${f.rel}:${line + 1}  ${rule}\n      ${(raw[line] ?? "").trim().slice(0, 140)}`); };
  const at = (node) => lineOf(sf, node.getStart(sf));
  const inKit = f.rel.startsWith("src/kit/") && f.rel !== "src/kit/theme.tsx";

  comments.forEach((c, i) => { if (/rule-ok:/.test(c) && !RULE_OK.test(c)) problems.push(`${f.rel}:${i + 1}  rule-ok needs a reason (3+ words)\n      ${raw[i].trim()}`); });
  code.forEach((l, i) => { for (const r of LINE_RULES) if ((!r.skip || !r.skip(f.rel)) && r.test(l)) report(i, r.rule); });

  for (const { node } of browserGlobalRefs(sf)) report(at(node), "No browser globals in app code (window/document/localStorage): use src/platform");

  walk(sf, (n, parents) => {
    // .single() (incl. .single<Row>() and split lines): web rule, .single() errors on zero rows
    if (ts.isCallExpression(n) && (ts.isPropertyAccessExpression(n.expression)) && n.expression.name.text === "single") {
      report(at(n.expression.name), "Use .maybeSingle(), never .single() (web rule: .single() errors on zero rows)");
    }

    // Banned imports (they read window.location)
    if (ts.isImportSpecifier(n) && /^(readDashNavFromUrl|clearDashNavFromUrl)$/.test((n.propertyName ?? n.name).text)) {
      report(at(n), "Banned import: readDashNavFromUrl/clearDashNavFromUrl read window.location. Use platform/links.ts");
    }

    // onAuthStateChange: no await, no supabase.* call inside the callback (auth-lock deadlock)
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === "onAuthStateChange") {
      let bad = false;
      n.arguments.forEach((arg) => walk(arg, (m) => {
        if (ts.isAwaitExpression(m)) bad = true;
        if (ts.isCallExpression(m) && /^supabase\./.test(m.expression.getText(sf))) bad = true;
      }));
      if (bad) report(at(n), "No Supabase call or await inside onAuthStateChange: it deadlocks the auth lock. Set a flag; react to it elsewhere");
    }

    // DeadEnd retry={false} must carry alt= (a refusal needs a way out)
    if ((ts.isJsxSelfClosingElement(n) || ts.isJsxOpeningElement(n)) && n.tagName.getText(sf) === "DeadEnd") {
      const attrs = n.attributes.properties.filter(ts.isJsxAttribute);
      const retry = attrs.find((a) => a.name.getText(sf) === "retry");
      let v = retry?.initializer && ts.isJsxExpression(retry.initializer) ? retry.initializer.expression : undefined;
      while (v && (ts.isAsExpression(v) || ts.isParenthesizedExpression(v))) v = v.expression;
      if (v && v.kind === ts.SyntaxKind.FalseKeyword && !attrs.some((a) => a.name.getText(sf) === "alt")) {
        report(at(n), "DeadEnd retry={false} needs alt= (a way out)");
      }
    }

    // Money rates
    const num = ts.isNumericLiteral(n) ? Number(n.text) : null;
    const pct = ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.SlashToken && ts.isNumericLiteral(n.left) &&
      ts.isNumericLiteral(n.right) && n.right.text === "100" && ["93", "7", "3", "40"].includes(n.left.text);
    const parentNode = parents[parents.length - 1];
    const nearestKey = [...parents].reverse().find((a) => ts.isPropertyAssignment(a));
    const styleValue = nearestKey && NOT_A_SIZE.has(nearestKey.name.getText(sf)) && nearestKey.initializer === n;
    const callArg = parentNode && ts.isCallExpression(parentNode) && parentNode.arguments.includes(n) &&
      /^(rgba|withTiming|withSpring|withDelay|bezier|Easing\.\w+)$/.test(parentNode.expression.getText(sf).replace(/^.*\./, ""));
    if (((num !== null && RATE_VALUES.has(num)) || pct) && !styleValue && !callArg) {
      // Context = the arithmetic the number is in (amount * 0.07) plus the NAMES it is
      // assigned to, all the way up (const rates = { platform: 0.07 } → rates, platform).
      // Not siblings: opacity: 0.4 next to an unrelated `amount` prop is not money.
      const ids = [];
      let k = parents.length - 1;
      while (k >= 0 && (ts.isBinaryExpression(parents[k]) || ts.isParenthesizedExpression(parents[k]) || ts.isPrefixUnaryExpression(parents[k]))) k--;
      walk(parents[k + 1] ?? n, (m) => { if (ts.isIdentifier(m)) ids.push(m.text); });
      for (const a of parents) {
        if ((ts.isVariableDeclaration(a) || ts.isPropertyAssignment(a) || ts.isPropertyDeclaration(a) || ts.isParameter(a)) && a.name) ids.push(a.name.getText(sf));
        if (ts.isBinaryExpression(a) && a.operatorToken.kind === ts.SyntaxKind.EqualsToken) ids.push(a.left.getText(sf));
      }
      if (ids.some((id) => words(id).some((w) => MONEY_WORDS.has(w)))) report(at(n), "No hard-coded money rate: rates come from platformRates.ts / get_job_fee");
    }

    // Kit sizes
    if (inKit && ts.isNumericLiteral(n) && Number(n.text) !== 0) {
      let i = parents.length - 1, child = n;
      if (ts.isPrefixUnaryExpression(parents[i])) { child = parents[i]; i--; }
      const host = parents[i];
      let key = null;
      if (host && ts.isPropertyAssignment(host) && host.initializer === child) key = host.name.getText(sf);
      else if (host && (ts.isParameter(host) || ts.isBindingElement(host)) && host.initializer === child) key = host.name.getText(sf);
      else if (host && ts.isJsxExpression(host) && ts.isJsxAttribute(parents[i - 1])) {
        const attr = parents[i - 1], el = parents[i - 3];
        const tag = el && (ts.isJsxSelfClosingElement(el) || ts.isJsxOpeningElement(el)) ? el.tagName.getText(sf) : "";
        key = tag === "Txt" && attr.name.getText(sf) === "size" ? null : attr.name.getText(sf);
      }
      if (key && !NOT_A_SIZE.has(key)) report(at(n), `No literal size in the kit (${key}): use t.* or ui.* (kit/theme.tsx)`);
    }
  });
}

// ---------------------------------------------------------------- mounts
// MIN_COUNTS: things whose absence would fail SILENTLY (web check_mounts.py's test:
// "if this line vanished, would anything error?" If not, it belongs here).
// Counted on comment-blanked text, so a commented-out mount doesn't count. Grows per phase.
const MOUNTS = [
  // E3 account deletion (2026-12-19). Apple rejects an app with sign-in and no in-app delete; none of these errors if missing.
  { file: "src/features/client/AccountScreen.tsx", needle: 'router.push("/client/delete-account")', min: 1, why: "the client's way into in-app account deletion (App Store 5.1.1(v))" },
  { file: "src/features/contractor/AccountScreen.tsx", needle: 'router.push("/contractor/delete-account")', min: 1, why: "the contractor's way into in-app account deletion (App Store 5.1.1(v))" },
  { file: "src/features/account/deletion.ts", needle: '"account_deletion_blockers"', min: 2, why: "the screen shows the server's deletion rule before the button" },
  { file: "src/features/account/deletion.ts", needle: 'functions.invoke("delete-account"', min: 1, why: "the only call that deletes; the server re-checks the rule (409)" },
  { file: "src/features/account/deletion.ts", needle: "apple_authorization_code", min: 1, why: "Apple sign-in users: the code lets the server revoke the Apple token (App Store 5.1.1(v))" },
  // Motion pass (2026-12-19): each of these failing would error nowhere, only feel worse.
  { file: "src/kit/Toast.tsx", needle: "haptic.success()", min: 1, why: "a confirmation toast is the success haptic for every operation in the app" },
  { file: "src/kit/Toast.tsx", needle: "haptic.error()", min: 1, why: "a failure toast is the error haptic for every operation in the app" },
  { file: "src/kit/Button.tsx", needle: "haptic.tap()", min: 1, why: "the primary button's commit haptic" },
  { file: "src/features/contractor/AvailableScreen.tsx", needle: "<Card animate={false}>", min: 1, why: "a Card in a virtualised row replays its fade on every scroll (recycled rows)" },
  { file: "src/app/_layout.tsx", needle: 'reduceMotion ? "fade"', min: 1, why: "reduced motion swaps the screen slide for a fade" },
  { file: "app.json", needle: "CADisableMinimumFrameDurationOnPhone", min: 1, why: "without it iPhone ProMotion caps app animations at 60fps" },
  { file: "src/app/_layout.tsx", needle: "SplashScreen.hideAsync", min: 1, why: "without it the app sits on the splash forever, with no error" },
  { file: "src/app/_layout.tsx", needle: "fontError", min: 1, why: "a font that fails to load must not hold the splash" },
  { file: "src/app/_layout.tsx", needle: "<ConfirmHost", min: 1, why: "without it every askConfirm() resolves false: Pay/Delete buttons silently do nothing" },
  { file: "src/features/legal/TermsHost.tsx", needle: "onClose={keepOpen}", min: 1, why: "the terms sheet must not close on a scrim tap or back press: that silently drops the bid being placed (web rule)" },
  { file: "src/features/contractor/OnboardingScreen.tsx", needle: "if (!keepLock) onUnlock()", min: 1, why: "a failed submit must release the lock, or a later Google/Apple sign-in is never re-checked" },
  { file: "src/features/auth/flow.ts", needle: "kvRemove(CONTRACTOR_DRAFT_KEY)", min: 1, why: "sign-out must clear the contractor onboarding draft (PII) so the next person on the phone never sees it" },
  { file: "src/app/_layout.tsx", needle: "<TermsHost", min: 1, why: "without it ensureTermsAccepted() fails open: a bid/request goes through without the person seeing changed terms" },
  { file: "src/app/_layout.tsx", needle: "<ToastHost", min: 1, why: "without it notify() confirmations vanish silently" },
  { file: "src/app/_layout.tsx", needle: '"@/platform/polyfills"', min: 1, why: "without it the password breach check silently never runs (no crypto.subtle)" },
  // Phase 3: every way in goes through the one pipeline, and the pipeline asks for the code.
  { file: "src/features/auth/flow.ts", needle: "await mfaOwed()", min: 1, why: "without it two-step sign-in is silently skipped on every route" },
  { file: "src/features/auth/OAuthButtons.tsx", needle: "continueAfterSignIn(", min: 1, why: "Google/Apple would skip the code and the role rules (web 2026-11-04)" },
  { file: "src/features/auth/screens.tsx", needle: "continueAfterSignIn(", min: 3, why: "password sign-in, email link and new password must each go through the pipeline" },
  { file: "src/features/auth/RootGate.tsx", needle: "continueAfterSignIn()", min: 1, why: "the launch gate must ask the server for an owed two-step code (PLAN §4.2 step 2)" },
  { file: "src/features/auth/OAuthButtons.tsx", needle: "beginSignIn(", min: 1, why: "the pending record must exist BEFORE the provider creates a session" },
  { file: "src/features/auth/screens.tsx", needle: "beginSignIn(", min: 2, why: "password sign-in and every email link record the pending sign-in first" },
  { file: "src/features/auth/destination.ts", needle: 'role === "admin"', min: 3, why: "an established admin must win on EVERY funnel branch (web 2026-11-09 demotion)" },
  { file: "src/app/contractor/_layout.tsx", needle: "<ContractorDataProvider", min: 1, why: "every contractor tab reads it; without it the tabs throw on first open" },
  { file: "src/features/contractor/data.tsx", needle: "prof.error || con.error || jobs.error || disp.error || open.error", min: 1, why: "web's five load-bearing reads are checked BEFORE the self-repair (a timeout is never 'repaired')" },
  // Phase 5.4 / 5.9: contractor Account and Earnings.
  { file: "src/features/contractor/AccountScreen.tsx", needle: "<DeadEnd", min: 1, why: "the Account tab's load-error branch: without it a failed read is a blank tab" },
  { file: "src/features/contractor/AccountScreen.tsx", needle: "rows.length === 0", min: 3, why: "a zero-row update/delete throws nothing: without the check 'Saved' / 'Removed' is a lie (profile, portfolio delete, contractor updates)" },
  { file: "src/features/contractor/AccountScreen.tsx", needle: "<TwoStepCard", min: 1, why: "without it a person who turned two-step on has no way back out of it in the app" },
  { file: "src/features/contractor/AccountScreen.tsx", needle: "signOut()", min: 1, why: "the only sign-out in the contractor app: without it nobody can leave an account on this phone" },
  { file: "src/features/contractor/AccountScreen.tsx", needle: 'profile: "photo"', min: 1, why: "portfolio photos use the `photo` compress profile (web compressImage(file, \"photo\"))" },
  { file: "src/features/contractor/AccountScreen.tsx", needle: "portfolioFailed", min: 2, why: "a failed portfolio read must say so, never 'No portfolio items yet'" },
  { file: "src/features/contractor/AccountScreen.tsx", needle: "next.end <= next.start", min: 1, why: "availability with end at/before start must be refused before the write (web saveAvail)" },
  { file: "src/features/contractor/EarningsScreen.tsx", needle: "<DeadEnd", min: 1, why: "the Earnings tab's load-error branch: without it a failed read is a blank tab" },
  { file: "src/features/contractor/EarningsScreen.tsx", needle: "earnStatsFailed", min: 1, why: "a failed earnings-stats read must say couldn't load + retry, never $0" },
  { file: "src/features/contractor/EarningsScreen.tsx", needle: "getCommissionRate", min: 2, why: "the commission rate comes from platformRates only (never a literal); no rate means no payout estimate" },
  { file: "src/features/contractor/EarningsScreen.tsx", needle: "awaitingUnknown", min: 2, why: "the 'coming your way' total is withheld when any estimate is unknown, never shown short" },
  { file: "src/features/contractor/JobsScreen.tsx", needle: "<DeadEnd", min: 1, why: "the Jobs tab's load-error branch: without it a failed read is a blank tab" },
  // Phase 5.5: Available tab + submit bid.
  { file: "src/features/contractor/AvailableScreen.tsx", needle: "<DeadEnd", min: 1, why: "a failed list_open_jobs read must say couldn't load, never 'No open jobs right now'" },
  { file: "src/features/contractor/AvailableScreen.tsx", needle: 'status !== "active"', min: 1, why: "an unapproved pro must see web's under-review reason, not an empty list (list_open_jobs returns nothing to them)" },
  { file: "src/features/contractor/OpenJobScreen.tsx", needle: "<DeadEnd", min: 2, why: "the open-job screen's failed read and its job-gone branch: without them the screen is blank" },
  { file: "src/features/contractor/OpenJobScreen.tsx", needle: '"Couldn\'t place bid: " + error.message', min: 1, why: "place_bid's refusal is a readable server sentence (cap, reserved, not active); without it Place bid silently does nothing" },
  { file: "src/features/contractor/OpenJobScreen.tsx", needle: '"Couldn\'t hide this job: " + error.message', min: 1, why: "a failed hidden_jobs insert must be said, or the job silently comes back" },
  { file: "src/features/contractor/OpenJobScreen.tsx", needle: 'ensureTermsAccepted("bid")', min: 1, why: "the terms gate before a bid (web placeBid); without it nothing errors" },
  { file: "src/features/contractor/OpenJobScreen.tsx", needle: "await reload()", min: 1, why: "after a bid the card must re-read my_amount, or the pro sees the empty form again and bids twice" },
  { file: "src/features/contractor/bid.ts", needle: "if (!wt && total == null && r.my_amount != null)", min: 1, why: "web's fallback to the saved amount: without it editing only the message is refused" },
  { file: "src/app/client/_layout.tsx", needle: "<ClientDataProvider", min: 1, why: "every client tab reads it; without it the tabs throw at runtime on first open" },
  { file: "src/features/client/data.tsx", needle: "return fail()", min: 4, why: "a failed profile/requests read must render couldn't-load, never a confident 'no requests' (web loadError)" },
  { file: "src/features/client/AccountScreen.tsx", needle: 'state.kind === "error" ? state.last', min: 1, why: "a failed refresh keeps the Account tab mounted: unmounting it loses one-time recovery codes TwoStepCard is showing (CodeRabbit #6)" },
  { file: "src/features/client/TwoStepCard.tsx", needle: "!codesPending &&", min: 2, why: "issued recovery codes render whatever the status refresh says; they can never be shown again (CodeRabbit #6)" },
  { file: "src/features/client/NewRequestScreen.tsx", needle: "saveable && ", min: 1, why: "a draft storage READ failure must not let autosave overwrite the draft it never saw" },
  { file: "src/features/request/GetStartedScreen.tsx", needle: "saveable && ", min: 1, why: "a draft storage READ failure must not let autosave overwrite the draft it never saw" },
  { file: "src/features/client/RequestsScreen.tsx", needle: "<DeadEnd", min: 1, why: "the Requests tab's load-error branch: without it a failed read is a blank tab" },
  { file: "src/features/client/rules.ts", needle: 'kind === "error"', min: 1, why: "the pass must say 'couldn't check' on a failed job read, never guess a state" },
  // Phase 5 steps 5.10/5.11: Reviews, Guide, public pro profile.
  { file: "src/features/contractor/ReviewsScreen.tsx", needle: "d.reviewsFailed", min: 1, why: "a failed reviews read must say couldn't-load + retry, never 'No reviews yet'" },
  { file: "src/features/contractor/ReviewsScreen.tsx", needle: "<DeadEnd", min: 1, why: "the Reviews screen's load-error branch: without it a failed read is a blank screen" },
  { file: "src/features/contractor/GuideScreen.tsx", needle: "CONTRACTOR_GUIDE_MD", min: 1, why: "the guide renders the synced content; without it the screen is silently empty" },
  { file: "src/features/pro/ProProfileScreen.tsx", needle: "retry={false}", min: 1, why: "a missing pro is a refusal with a way home, not a retry loop" },
  { file: "src/features/pro/ProProfileScreen.tsx", needle: "onRetry={retry}", min: 1, why: "a failed profile read must offer retry, never read as 'contractor not found'" },
  { file: "src/features/pro/ProProfileScreen.tsx", needle: 'cur.reviews.kind === "error"', min: 1, why: "failed reviews read must say so, never read as no reviews" },
  { file: "src/features/pro/ProProfileScreen.tsx", needle: ".maybeSingle()", min: 2, why: "never .single(): the profile and price-grade RPCs may legitimately return nothing" },
  // Phase 4 step 4.17/4.19: Account and Notifications.
  { file: "src/features/client/ReferralCard.tsx", needle: "takeReferralError()", min: 1, why: "the Requests tab's 'referral code didn't apply' row sends people here; without the read-and-clear the explanation never appears" },
  { file: "src/features/client/ReferralCard.tsx", needle: "apply_referral_code", min: 1, why: "the enter-a-friend's-code box: without the call it is a button that does nothing" },
  { file: "src/features/client/AccountScreen.tsx", needle: "<ReferralCard", min: 1, why: "the referral box (and the refused-code explanation) must be mounted on the Account tab" },
  { file: "src/features/client/AccountScreen.tsx", needle: "<TwoStepCard", min: 1, why: "without it a person who turned two-step on has no way back out of it in the app" },
  { file: "src/features/client/AccountScreen.tsx", needle: "signOut()", min: 1, why: "the only sign-out in the client app: without it nobody can leave an account on this phone" },
  { file: "src/features/client/AccountScreen.tsx", needle: "clientNav(", min: 1, why: "History/Recurring rows must follow the same counts as web's nav, not be always-on or always-off" },
  { file: "src/features/client/RequestsScreen.tsx", needle: 'label="Notifications"', min: 1, why: "the bell on the Requests pass: without it the notifications list is unreachable, with no error" },
  { file: "src/features/client/NotificationsScreen.tsx", needle: "noteTarget(", min: 1, why: "a tapped notification must land where the web bell sends it" },
  { file: "src/features/client/NotificationsScreen.tsx", needle: "<DeadEnd", min: 2, why: "a failed notifications read must say couldn't load, never 'you're all caught up'" },
  { file: "src/features/client/NotificationsScreen.tsx", needle: 'read_at: now', min: 2, why: "tapping a notification and 'Mark all read' must write read_at, or the badge never clears" },
  // Phase 4.3: new request (signed in).
  { file: "src/features/client/NewRequestScreen.tsx", needle: "clearDraft(NEWREQUEST_DRAFT_KEY)", min: 1, why: "a posted request left in the draft is offered back next time: a duplicate post waiting to happen" },
  { file: "src/features/client/NewRequestScreen.tsx", needle: "!submitting && !done", min: 1, why: "autosave must stop once the insert starts, or a pending write resurrects the cleared draft" },
  { file: "src/features/client/NewRequestScreen.tsx", needle: "await reload()", min: 1, why: "without it the Requests tab doesn't show the request just posted (it looks like the post failed)" },
  { file: "src/features/client/NewRequestScreen.tsx", needle: 'acceptTerms("new-request")', min: 1, why: "the form's terms tick is the legal record of acceptance (web terms.ts)" },
  { file: "src/features/client/NewRequestScreen.tsx", needle: "<DeadEnd", min: 1, why: "a failed load must be couldn't-load + retry, never a blank form that posts half a request" },
  { file: "src/features/client/NewRequestScreen.tsx", needle: "formatApproxLocation(", min: 1, why: "location must carry postal code AND area token, or the request ranks out-of-zone for every pro (calgaryAreas.ts)" },
  { file: "src/platform/upload.ts", needle: "blocked: true", min: 1, why: "a refused photo must be told apart from a failed upload, or it is re-sent on every Submit" },
  { file: "src/features/auth/flow.ts", needle: "clearDraft(NEWREQUEST_DRAFT_KEY)", min: 1, why: "the signed-in draft (a description of someone's home) must not outlive the session on a shared phone" },
  // Phase 4.4: client signup funnel. Same pipeline as every other way in.
  { file: "src/features/auth/screens.tsx", needle: '"/get-started"', min: 1, why: "Welcome's 'Get a repair done' must open the native funnel" },
  { file: "src/features/request/GetStartedScreen.tsx", needle: 'beginSignIn("client")', min: 1, why: "the pending record (client intent) must exist BEFORE signUp can create a session" },
  { file: "src/features/request/GetStartedScreen.tsx", needle: "continueAfterSignIn()", min: 1, why: "the funnel must enter through the pipeline: two-step code and the never-demote role rules" },
  { file: "src/features/request/GetStartedScreen.tsx", needle: "abandonSignIn()", min: 3, why: "a failed or session-less signup must drop the pending record (duplicate, no-session, error)" },
  { file: "src/features/request/GetStartedScreen.tsx", needle: 'stashTermsConsent("signup-client")', min: 1, why: "the terms tick must survive the email-confirmation detour: it is the legal record" },
  { file: "src/features/request/GetStartedScreen.tsx", needle: "redeemStashedTermsConsent()", min: 1, why: "with a session, the tick is recorded at once (web)" },
  { file: "src/features/request/GetStartedScreen.tsx", needle: "stashReferralCode(form.referralCode)", min: 1, why: "a typed referral code is silently lost on the email-confirmation path without it (web)" },
  { file: "src/features/request/GetStartedScreen.tsx", needle: "applyReferralAtSignup(", min: 1, why: "the referral is applied at signup when a session exists (web)" },
  { file: "src/features/request/GetStartedScreen.tsx", needle: "clearDraft(ONBOARDING_DRAFT_KEY)", min: 2, why: "both terminal screens clear the draft: the request exists now (no session and session paths)" },
  { file: "src/features/request/GetStartedScreen.tsx", needle: "identities?.length", min: 1, why: "email-confirm mode answers an existing email with a fake success; without the check it reads as a new signup" },
  { file: "src/features/auth/destination.ts", needle: "applyReferralAtSignup(", min: 2, why: "the stashed referral is applied on the client funnel AND the no-intent sign-in after a web email link (review G4a #1)" },
  // Phase 5.2: contractor signup + onboarding. Same pipeline, same rows as web.
  { file: "src/features/auth/screens.tsx", needle: '"/contractor-onboarding"', min: 1, why: "Welcome's 'Join as a contractor' must open the native funnel" },
  { file: "src/app/contractor-onboarding.tsx", needle: "ContractorOnboardingScreen", min: 1, why: "the route contractorHome sends new contractors to must be the real screen, not a placeholder" },
  { file: "src/features/contractor/OnboardingScreen.tsx", needle: 'beginSignIn("contractor")', min: 1, why: "the pending record (contractor intent) must exist BEFORE signUp can create a session" },
  { file: "src/features/contractor/OnboardingScreen.tsx", needle: "continueAfterSignIn()", min: 1, why: "a new signup must enter through the pipeline: two-step code and the never-demote role rules" },
  { file: "src/features/contractor/OnboardingScreen.tsx", needle: "abandonSignIn()", min: 3, why: "a failed or session-less signup must drop the pending record (duplicate, no-session, error)" },
  { file: "src/features/contractor/OnboardingScreen.tsx", needle: "identities?.length", min: 1, why: "email-confirm mode answers an existing email with a fake success; without the check it reads as a new signup" },
  { file: "src/features/contractor/OnboardingScreen.tsx", needle: 'stashTermsConsent("signup-contractor")', min: 2, why: "the terms tick is the legal record: stashed on BOTH branches (signup survives the email detour; signed-in redeems at once)" },
  { file: "src/features/contractor/OnboardingScreen.tsx", needle: "redeemStashedTermsConsent()", min: 1, why: "with a session, the tick is recorded at once (web)" },
  { file: "src/features/contractor/OnboardingScreen.tsx", needle: 'setMyRole(userId, "contractor")', min: 1, why: "the signed-in branch's role write goes through setMyRole (role_change_block asked first), never a bare update" },
  { file: "src/features/contractor/OnboardingScreen.tsx", needle: "contractorHome(", min: 2, why: "'already onboarded?' and 'done, go home' must be destination.ts's test, or the screen and the pipeline loop" },
  { file: "src/features/contractor/OnboardingScreen.tsx", needle: 'bucket: "contractor-docs"', min: 1, why: "verification documents go to the private contractor-docs bucket the reviewer reads" },
  { file: "src/features/contractor/OnboardingScreen.tsx", needle: 'profile: "document"', min: 1, why: "documents use the gentle compress profile so small print survives for the reviewer (G5a)" },
  { file: "src/features/contractor/OnboardingScreen.tsx", needle: 'functions.invoke("review-contractor", { body: { contractor_id: userId } })', min: 1, why: "uploaded documents are never reviewed without the call, and nothing errors" },
  { file: "src/features/contractor/OnboardingScreen.tsx", needle: 'from("contractors").upsert(', min: 1, why: "the signed-in branch's answers (and doc_urls) land only through this write" },
  { file: "src/features/contractor/OnboardingScreen.tsx", needle: "kvRemove(CONTRACTOR_DRAFT_KEY)", min: 2, why: "both terminal screens clear the draft, or a finished signup is offered back as unfinished" },
  { file: "src/features/contractor/OnboardingScreen.tsx", needle: "!busy.current", min: 1, why: "the screen's own signUp must not re-run the auth check under a form that is mid-save" },
  // Phase 5.8: Jobs calendar.
  { file: "src/features/contractor/calendarRules.ts", needle: "timeZone: TZ", min: 1, why: "the calendar buckets days on the Calgary clock; without the zone a 9pm job lands on the wrong day by device or UTC (web CLAUDE.md timezone rule)" },
  { file: "src/features/contractor/JobsScreen.tsx", needle: "nav.calendar", min: 2, why: "the List/Calendar toggle must follow web's visibleNav (a job with scheduled_at); always-on shows an empty month" },
  { file: "src/features/contractor/JobsScreen.tsx", needle: "<CalendarView", min: 1, why: "without it the Calendar toggle selects nothing and no error shows" },
  // Phase 4.6: pick link. 4.13: rating, job-done ask.
  { file: "src/features/client/PickScreen.tsx", needle: "own.data.user_id === who.userId", min: 1, why: "ownership is the id comparison, never 'the RLS-filtered read returned a row' (web 2026-11-09: the admin's blanket policy returned every token)" },
  { file: "src/features/client/PickScreen.tsx", needle: ".maybeSingle()", min: 1, why: "never .single(): an unknown token legitimately returns nothing" },
  { file: "src/features/client/PickScreen.tsx", needle: "retry={false}", min: 2, why: "a bad or spent link is a refusal with a way on, not a retry loop" },
  { file: "src/features/client/PickScreen.tsx", needle: "onRetry={retry}", min: 1, why: "a failed read must offer retry, never read as 'expired link' or 'no estimates'" },
  { file: "src/features/client/PickScreen.tsx", needle: 'rpc("accept_bid_by_token", { p_token: token,', min: 1, why: "Choose decides through the token (web PickPro); without it Choose does nothing, with no error" },
  { file: "src/features/client/PickScreen.tsx", needle: "setErr(error.message)", min: 1, why: "accept_bid_by_token's refusal (taken, expired) is a readable server sentence; without it Choose silently does nothing" },
  { file: "src/features/client/PickScreen.tsx", needle: "if (picked) {", min: 1, why: "the booked-in confirmation renders above already-matched, or a pick flips to 'already chosen' with no acknowledgement (web)" },
  // Phase 4.5: request detail, estimates, pick, remove.
  { file: "src/app/client/request/[id].tsx", needle: "RequestDetailScreen", min: 1, why: "the route the Requests tab sends 'See estimates' to must be the real screen" },
  { file: "src/features/client/RequestsScreen.tsx", needle: '"/client/request/[id]"', min: 1, why: "the 'See estimates' row and the request card must open the request screen, or estimates are unreachable in the app" },
  { file: "src/features/client/RequestsScreen.tsx", needle: "onOpen={() => openRequest(req.id)}", min: 1, why: "the request card is the way in to estimates, pick and delete" },
  { file: "src/features/client/RequestDetailScreen.tsx", needle: 'est.kind === "error"', min: 1, why: "a failed bids read must say couldn't load + retry, never 'No estimates yet' (web bidsFailed): Choose is the only way forward" },
  { file: "src/features/client/RequestDetailScreen.tsx", needle: "await askConfirm(PICK_CONFIRM)", min: 1, why: "the confirm before accept_bid (web pickBid): it assigns the job and declines every other bid" },
  { file: "src/features/client/RequestDetailScreen.tsx", needle: 'rpc("accept_bid", { p_bid_id: b.id })', min: 1, why: "without it Choose does nothing, with no error" },
  { file: "src/features/client/RequestDetailScreen.tsx", needle: '"Couldn\'t select: " + error.message', min: 1, why: "accept_bid's refusal is a readable server sentence; without it Choose silently does nothing" },
  { file: "src/features/client/RequestDetailScreen.tsx", needle: 'job.kind === "ok" && canRemoveRequest(req, job.value)', min: 1, why: "Delete only where remove_client_request can succeed, and never on a failed job read (canRemoveRequest reads null as 'no job')" },
  { file: "src/features/client/RequestDetailScreen.tsx", needle: "await askConfirm(removeConfirm(", min: 1, why: "the confirm before remove_client_request: a delete is permanent" },
  { file: "src/features/client/RequestDetailScreen.tsx", needle: '"Couldn\'t remove request: " + error.message', min: 1, why: "remove_client_request's refusal (money held) is a readable server sentence; without it Delete silently does nothing" },
  { file: "src/features/contractor/job/JobScreen.tsx", needle: 'jobChatHref("contractor", job.id)', min: 1, why: "the contractor's message link must open the job chat, not a hand-spelled path" },
  { file: "src/features/contractor/JobsScreen.tsx", needle: 'jobChatHref("contractor", act.jobId)', min: 1, why: "the time-suggested and unread-message attention rows must open the job chat" },
  { file: "src/features/chat/JobChatScreen.tsx", needle: 'pathname: "/contractor/job/[id]", params: { id: jobId }', min: 1, why: "Open the job from chat must land on the job screen, for both roles" },
  { file: "src/features/chat/JobChatScreen.tsx", needle: 'pathname: "/client/job/[id]", params: { id: jobId }', min: 1, why: "Open the job from chat must land on the job screen, for both roles" },
  { file: "src/features/job/reads.ts", needle: 'rpc("get_job_fee"', min: 1, why: "PLAN §0: a pre-charge total is get_job_fee's (the server applies the referral waiver); a local sum shows a waived client the full fee" },
  { file: "src/features/job/ClientJobScreen.tsx", needle: "shownTotal(job, data.fee)", min: 1, why: "the job total shown is get_job_fee's or the stored charge, never app arithmetic" },
  { file: "src/features/client/rules.ts", needle: "shownBalance(j, x.fee)", min: 1, why: "the balance sentence reads jobFunding / get_job_fee, the same figure the job screen shows" },
  { file: "src/features/job/ClientJobScreen.tsx", needle: 'jobChatHref("client", job.id)', min: 1, why: "Message your pro must open the job chat; a hand-spelled path lands on not-found with no error" },
  { file: "src/features/client/RequestDetailScreen.tsx", needle: 'bidChatHref("client", b.request_id, b.contractor_id)', min: 1, why: "Ask a question opens that pro's bid thread in the app; without it a client can't ask before choosing" },
  { file: "src/features/client/RequestDetailScreen.tsx", needle: "await reload()", min: 3, why: "after a pick or delete the client's data must be re-read, or the Requests tab shows the old request (pull, pick, remove)" },
  { file: "src/features/client/RequestDetailScreen.tsx", needle: "if (leaving)", min: 1, why: "a successful pick/delete must not flash 'not found' while the re-read removes the request" },
  { file: "src/features/client/ReviewScreen.tsx", needle: "req.user_id === userId", min: 1, why: "the request must be the signed-in person's own: compare ids, don't trust that the read returned it" },
  { file: "src/features/client/ReviewScreen.tsx", needle: '"Couldn\'t submit rating: " + error.message', min: 1, why: "submit_review's refusal (already rated, not your job) is a readable server sentence; without it Submit silently does nothing" },
  { file: "src/features/client/ReviewScreen.tsx", needle: "if (rv.error) return", min: 1, why: "a failed reviews read must not read as 'not rated yet' (it would offer a second rating)" },
  { file: "src/features/client/ReviewScreen.tsx", needle: "requestCompletionThanks(", min: 1, why: "the job-done review/referral ask: without the call it never appears, with no error" },
  { file: "src/features/client/HistoryScreen.tsx", needle: "/client/review/[requestId]", min: 1, why: "the in-app rating entry for a completed request (replaced the website handoff)" },
  { file: "src/app/_layout.tsx", needle: "<CompletionThanksHost", min: 1, why: "without it the job-done ask stamps its cooldown and shows nothing, so the person is never asked again" },
  { file: "src/features/client/CompletionThanksHost.tsx", needle: "on(COMPLETION_THANKS_EVENT", min: 1, why: "the host must listen, or requestCompletionThanks emits to nobody" },
  // Phase 4.10–4.12: JobChat, BidChat, the Messages inbox (gate G4c).
  { file: "src/app/client/_layout.tsx", needle: "<ClientChatInbox", min: 1, why: "the Messages tab, its badge and every chat screen read it; without it they throw on first open" },
  { file: "src/app/contractor/_layout.tsx", needle: "<ContractorChatInbox", min: 1, why: "the Messages tab, its badge and every chat screen read it; without it they throw on first open" },
  { file: "src/app/client/(tabs)/_layout.tsx", needle: "tabBarBadge: unreadBadge(totalUnread)", min: 1, why: "without the badge a new message shows up nowhere until the tab is opened (web 2026-09-16)" },
  { file: "src/app/contractor/(tabs)/_layout.tsx", needle: "tabBarBadge: unreadBadge(totalUnread)", min: 1, why: "without the badge a client's pre-hire question shows up nowhere (web 2026-09-16)" },
  { file: "src/features/chat/inbox.tsx", needle: "totalUnread: totalUnread + bidUnread", min: 1, why: "the badge counts BOTH halves (job + bid threads), or a pre-hire question makes no badge" },
  { file: "src/features/chat/inbox.tsx", needle: "started.map((t) => bidToConversation(t, meId))", min: 1, why: "bid threads must join the inbox, or a pro has no way to reply to a client who wrote first (web 2026-09-16)" },
  { file: "src/features/chat/InboxScreen.tsx", needle: "const failedBranch = inbox.error || (rows.length === 0 && inbox.partial)", min: 1, why: "a failed conversations read must say couldn't load + retry, never 'No conversations yet'" },
  { file: "src/features/chat/InboxScreen.tsx", needle: 'if (c.kind === "bid")', min: 1, why: "a bid row opens BidChat before any job lookup: its job_id is the synthetic bid:<req>:<pro> key" },
  { file: "src/features/chat/JobChatScreen.tsx", needle: "supabase.removeChannel(channel)", min: 1, why: "the job chat's realtime channel must be removed on blur/unmount, or it leaks and keeps marking messages read" },
  { file: "src/features/chat/BidChatScreen.tsx", needle: "supabase.removeChannel(channel)", min: 1, why: "the bid chat's realtime channel must be removed on blur/unmount, or it leaks and keeps marking messages read" },
  { file: "src/features/chat/JobChatScreen.tsx", needle: "setErr(blockedReason(saved.flag_reasons)", min: 1, why: "a message the chat guard blocked must say why to the sender; otherwise it looks sent and the other side never sees it" },
  { file: "src/features/chat/parts.tsx", needle: "blockedReason(m.flag_reasons)", min: 1, why: "a blocked bubble shows the server's reason and 'only you can see this', never a silent drop" },
  { file: "src/features/chat/JobChatScreen.tsx", needle: "chatReadOnly(job, ctx)", min: 1, why: "the one rule for 'can I still write' (finished+paid, cancelled, the payout lock); without it the composer shows on a closed job" },
  { file: "src/features/chat/JobChatScreen.tsx", needle: "if (readOnly) return;", min: 1, why: "the lock guards the write itself, not only the rendering of the composer (web 2026-11-03)" },
  { file: "src/features/chat/JobChatScreen.tsx", needle: "markJob(jobId)", min: 3, why: "opening (focus), a live message and returning to the app must mark the thread read, or the badge never clears" },
  { file: "src/features/chat/BidChatScreen.tsx", needle: "markBid(requestId, contractorId)", min: 3, why: "opening (focus), a live message and returning to the app must mark the thread read, or the badge never clears" },
  { file: "src/features/chat/JobChatScreen.tsx", needle: '"chat_propose_time"', min: 1, why: "schedule-from-chat: without it a typed day + time never reaches the other side's prompt" },
  { file: "src/features/chat/JobChatScreen.tsx", needle: "<ChatTimePrompt", min: 1, why: "a time the other side suggested must be answerable from the chat, or it waits forever" },
  { file: "src/features/chat/JobChatScreen.tsx", needle: "announceChatChange()", min: 2, why: "after a send the sender's own inbox row must refresh (web BidChat note)" },
  { file: "src/features/chat/BidChatScreen.tsx", needle: "announceChatChange()", min: 1, why: "after a send the sender's own inbox row must refresh (web BidChat note)" },
  { file: "src/features/chat/JobChatScreen.tsx", needle: "scan: pending.kind === \"image\"", min: 1, why: "a chat photo is safety-scanned between upload and insert; a video is not (the scanner can't see one)" },
  { file: "src/features/chat/BidChatScreen.tsx", needle: "requestId + \"/\" + contractorId + \"/\"", min: 1, why: "bid media must be <request>/<contractor>/<file>: bid_media_path_ok refuses anything else" },
  { file: "src/features/chat/inbox.tsx", needle: "useEffect(() => { curRef.current = cur; }, [cur]);", min: 1, why: "markJob/markBid must keep a stable identity, or each chat screen re-subscribes and re-marks in a loop" },
  { file: "src/lib/imageCompress.ts", needle: 't === "application/pdf"', min: 1, why: "PDFs must pass through compressImage untouched (web: the document profile never re-encodes a PDF)" },
  // Phase 4.7: client job detail. THE FAIL-CLOSED PAYMENT GATE (gate G4b).
  { file: "src/app/client/job/[id].tsx", needle: "ClientJobScreen", min: 1, why: "the route every job-stage attention row lands on must be the real job screen" },
  { file: "src/features/job/ClientJobScreen.tsx", needle: "<ContractPanel job={job}", min: 1, why: "without it the client has nowhere to sign, the charge functions 428 forever, and every job is unpayable with no error (web 2026-08 outage)" },
  { file: "src/features/job/ContractPanel.tsx", needle: "<Shell", min: 5, why: "every render branch (loading, failed read, signed, not sent, sent) carries the contract anchor, or 'Review & sign' scrolls to nothing" },
  { file: "src/features/job/ContractPanel.tsx", needle: "<Anchor id={CONTRACT_ANCHOR}>", min: 1, why: "the Shell every branch renders in is what carries the anchor" },
  { file: "src/features/job/ContractPanel.tsx", needle: '"contract-sign"', min: 1, why: "the client signature goes through the same edge function as web; without it Sign does nothing" },
  { file: "src/features/job/reads.ts", needle: '!(g.kind === "ok" && g.signed === true)', min: 1, why: "contractBlocked starts TRUE: loading and a failed check are blocked; only a positive contract_signed() clears it" },
  { file: "src/features/job/reads.ts", needle: "signed: s.data === true", min: 1, why: "only an exact true from contract_signed() counts as signed (a null or a failed read is never 'signed')" },
  { file: "src/features/job/ClientJobScreen.tsx", needle: "contractBlockedBy(data.gate)", min: 1, why: "the screen's pay gate must be the fail-closed derivation, never a default-false flag" },
  { file: "src/features/job/payGates.ts", needle: "contractBlocked || addressMissing(job)", min: 1, why: "the deposit button is disabled for the same reasons as web: unsigned agreement OR no confirmed address" },
  { file: "src/features/job/payGates.ts", needle: "contractBlocked || !!job?.price_change_pending", min: 1, why: "the balance button is disabled while unsigned or while a price change is pending (web)" },
  { file: "src/features/job/ClientJobScreen.tsx", needle: "depositDisabled(job, contractBlocked)", min: 1, why: "the deposit button must read the mirrored gate" },
  { file: "src/features/job/ClientJobScreen.tsx", needle: "balanceDisabled(job, contractBlocked)", min: 1, why: "the balance button must read the mirrored gate" },
  { file: "src/features/job/ClientJobScreen.tsx", needle: "disabled={confirmDisabled(job)}", min: 1, why: "Confirm & release stays disabled while part-funded or a price change is pending (confirm_job_completion raises)" },
  { file: "src/features/job/ClientJobScreen.tsx", needle: "payRefusal(job, contractBlocked, checkFailed, what)", min: 1, why: "a tap on a blocked Pay button says why, in web's words" },
  { file: "src/features/job/ClientJobScreen.tsx", needle: "\"Couldn't confirm: \" + error.message", min: 1, why: "confirm_job_completion raises with the exact balance owed: shown verbatim, or Confirm silently does nothing" },
  { file: "src/features/job/ClientJobScreen.tsx", needle: "<ConfirmAddress", min: 1, why: "the address-confirm panel: without it the deposit button is disabled forever with nowhere to fix it" },
  { file: "src/features/job/ConfirmAddress.tsx", needle: "<Anchor id={ADDRESS_ANCHOR}>", min: 2, why: "both branches (needs confirming, confirmed) carry the address anchor the attention row lands on" },
  { file: "src/features/job/ConfirmAddress.tsx", needle: '"confirm_job_address"', min: 1, why: "the address is saved only through this RPC; its refusal is shown verbatim" },
  { file: "src/features/job/ClientJobScreen.tsx", needle: "await openOnWeb(webJobPath(job.id));", min: 1, why: "a price top-up (adjust-payment, not in E2) is paid on the website: the job is RE-READ when the browser closes" },
  { file: "src/features/job/ClientJobScreen.tsx", needle: "await pollAfterCheckout(", min: 1, why: "after in-app Checkout the job is RE-READ (poll + realtime): the return URL is never proof of payment" },
  { file: "src/app/_layout.tsx", needle: "<UpdateGate>", min: 1, why: "D3: without it raising min_app_version does nothing and old builds keep calling what the server dropped" },
  { file: "src/features/payments/connect.ts", needle: '{ body: { return: "app" } }', min: 1, why: "E2 for Connect: without the enum Stripe returns the pro to the web dashboard, stranded in the browser sheet" },
  { file: "src/features/payments/connect.ts", needle: "return { status: await refreshConnectStatus() };", min: 1, why: "stripe=connected is not payouts-on: only refresh-connect-status writes stripe_payouts_enabled" },
  { file: "src/features/contractor/AccountScreen.tsx", needle: "<PayoutsCard", min: 1, why: "the payouts attention row lands on the Account tab: without the card there it is a dead end" },
  { file: "src/features/contractor/EarningsScreen.tsx", needle: "<PayoutsCard", min: 1, why: "Earnings shows payout status where web does; without it a pro with payouts off is told nothing there" },
  { file: "src/features/contractor/PayoutsCard.tsx", needle: "void refreshConnectStatus().then(", min: 1, why: "no account.updated webhook: without the on-load sync a pro who finished on Stripe still reads 'not connected'" },
  { file: "src/features/contractor/JobsScreen.tsx", needle: 'router.push("/contractor/account")', min: 2, why: "the payouts attention row and the 'one step left' row both land on the PayoutsCard" },
  { file: "src/features/job/ClientJobScreen.tsx", needle: "<ClientMilestonePanel", min: 1, why: "4.9: a milestone job's stages are funded and released only here; without it the job is unpayable in the app" },
  { file: "src/features/job/ClientMilestonePanel.tsx", needle: 'x.id === m.id && x.status !== "pending"', min: 1, why: "a stage is funded when its ROW leaves pending (webhook), never when the checkout returns" },
  { file: "src/features/job/ClientMilestonePanel.tsx", needle: '"release-payment", { body: { milestone_id: m.id } }', min: 1, why: "approve_milestone only marks the stage: release-payment moves the money (web runs both)" },
  { file: "src/features/client/RecurringScreen.tsx", needle: "occurrences: n, return: \"app\" }", min: 1, why: "E2 for prepay: without the enum the pool checkout returns to the web dashboard" },
  { file: "src/features/client/RecurringScreen.tsx", needle: "return pooled((data as any[]).find(", min: 1, why: "a prepay is paid when the plan's pool is held (webhook), never when the checkout returns" },
  { file: "src/features/job/ClientMilestonePanel.tsx", needle: "if (loadFailed) {", min: 1, why: "a failed stage read must say 'couldn't load', never 'your contractor is setting up a plan'" },
  { file: "src/features/job/ClientMilestonePanel.tsx", needle: "disabled={busy || contractBlocked}", min: 1, why: "no stage is funded before both sides sign the agreement (web; the 428 is only the backstop)" },
  { file: "src/features/job/ClientMilestonePanel.tsx", needle: "await serverReason(rErr, data)", min: 1, why: "after approve, a release failure must still say the approval went through, never a bare transport error" },
  { file: "src/features/client/RecurringScreen.tsx", needle: "if (d.plansFailed && d.plans.length === 0)", min: 1, why: "a failed plans read is never 'No recurring plans'" },
  { file: "src/features/payments/checkout.ts", needle: 'return: "app"', min: 1, why: "E2: without the enum Stripe returns to the web dashboard and the person is stranded in the browser sheet" },
  { file: "src/features/payments/checkout.ts", needle: "android.opened(); await android.done;", min: 1, why: "Android Custom Tabs resolve on OPEN: without waiting for the foreground the poll runs out before anyone has paid" },
  { file: "src/features/job/ClientJobScreen.tsx", needle: '"release-payment"', min: 1, why: "after confirming, release is attempted at once as on web; reconcile-payouts is only the retry" },
  { file: "src/features/job/ClientJobScreen.tsx", needle: '"decline_price_change"', min: 1, why: "the only way to refuse a pending price change: without it a held job with a pending change has no exit (web check_mounts)" },
  { file: "src/features/job/ClientJobScreen.tsx", needle: '"adjust-payment"', min: 1, why: "the only way to approve a pending price change (web check_mounts approvePriceChange)" },
  { file: "src/features/job/ClientJobScreen.tsx", needle: "<PriceChangePanel", min: 1, why: "the pending price-change panel: the approve/decline controls live in it" },
  { file: "src/features/job/ClaimScreen.tsx", needle: "evidence: true", min: 1, why: "claim photos are evidence: a gore verdict must not block the photo that proves an injury (web)" },
  { file: "src/app/client/claim/[id].tsx", needle: "ClaimScreen", min: 1, why: "'File a claim' must open the real claim form" },
  { file: "src/features/client/RequestsScreen.tsx", needle: 'r.action === "job"', min: 1, why: "a job-stage attention row must open the job screen, or the row is a button that does nothing" },
  { file: "src/features/client/RequestsScreen.tsx", needle: 'pathname: "/client/job/[id]"', min: 2, why: "the attention rows and the job row both open the job screen" },
  { file: "src/features/client/RequestsScreen.tsx", needle: "await readJobExtras(", min: 1, why: "the gate and re-post answer arrive WITH the job, so no row is derived from an unread gate" },
  // Phase 5.6 / 5.7: contractor Jobs tab attention chain + job screen.
  { file: "src/features/contractor/rules.ts", needle: "} else if (job.", min: 6, why: "the per-job attention rows are web's else-if chain: flattening it into ifs shows overlapping rows and evicts money rows from the 4 slots" },
  { file: "src/features/contractor/rules.ts", needle: "!o.contractsFailed && !payoutLocked && jobIsLive(job)", min: 1, why: "a failed job_contracts read must never assert 'send the agreement', and the row is a dead control while payouts are off (web)" },
  { file: "src/features/contractor/data.tsx", needle: "contractsFailed = true", min: 1, why: "a failed job_contracts read is recorded, never read as 'nothing sent yet'" },
  { file: "src/features/contractor/JobsScreen.tsx", needle: "<AttentionCard max={4}>", min: 1, why: "the contractor shows FOUR rows (web): with the kit default of 3, a claim + agreement + photos + balance silently drops one money gate" },
  { file: "src/features/contractor/JobsScreen.tsx", needle: "contractorAttention(", min: 1, why: "the card, the pass and the switcher dots must read the one chain" },
  { file: "src/features/contractor/JobsScreen.tsx", needle: "focus: act.anchor", min: 1, why: "an attention row must land on the control it names, not the top of the job" },
  { file: "src/features/contractor/CalendarView.tsx", needle: "onOpen(j.id)", min: 1, why: "a calendar visit opens the in-app job screen; without it the tap does nothing" },
  { file: "src/app/contractor/job/[id].tsx", needle: "ContractorJobScreen", min: 1, why: "every Jobs row, attention row and calendar visit routes here" },
  { file: "src/features/contractor/job/anchors.tsx", needle: "scrollToAnchor(focus", min: 1, why: "the route's focus param must scroll to the section, or every attention row lands on the top of the screen" },
  { file: "src/features/contractor/job/JobScreen.tsx", needle: "<ContractPanel", min: 1, why: "without the contractor's agreement panel no agreement can be sent and the job can never be paid, with no error anywhere (web fa5e2b5)" },
  { file: "src/features/contractor/job/ContractPanel.tsx", needle: "<Anchor id={CONTRACT_ANCHOR}>", min: 1, why: "the one wrapper that puts CONTRACT_ANCHOR on every branch, loading included" },
  { file: "src/features/contractor/job/ContractPanel.tsx", needle: "if (loadFailed)", min: 1, why: "fail closed: a failed get_job_contract read is couldn't-load + retry, never the signed or compose branch" },
  { file: "src/features/contractor/job/ContractPanel.tsx", needle: 'ensureTermsAccepted("sign-contract")', min: 1, why: "the terms gate before signing (web contractorSign)" },
  { file: "src/features/contractor/job/ContractPanel.tsx", needle: "context?.json?.()", min: 1, why: "contract-sign's refusal reason is in the response body, which functions.invoke drops" },
  { file: "src/features/contractor/job/JobScreen.tsx", needle: "disabled={busy || miss.length > 0}", min: 1, why: "Mark complete is disabled while photosMissing(job) names a photo (web)" },
  { file: "src/features/contractor/job/JobScreen.tsx", needle: "if (photosMissing(job).length)", min: 1, why: "markComplete re-checks photosMissing before the RPC (web)" },
  { file: "src/features/contractor/job/JobForms.tsx", needle: "if (!canWithdraw(job)) return null;", min: 1, why: "Withdraw only renders when canWithdraw (mirrors job_money_block, stricter): a control that can never succeed is worse than none" },
  { file: "src/features/contractor/job/JobScreen.tsx", needle: "<WithdrawButton", min: 1, why: "withdraw on a scheduled / in-progress unpaid job (web)" },
  { file: "src/features/contractor/job/JobForms.tsx", needle: "<WithdrawButton", min: 1, why: "withdraw beside the time & price proposal (web)" },
  { file: "src/features/contractor/job/JobForms.tsx", needle: "calgaryWallToIso(", min: 2, why: "proposed times are read on the Calgary clock, never the phone's zone (walkthrough + schedule)" },
  { file: "src/features/contractor/job/JobPhotos.tsx", needle: "evidence: true", min: 1, why: "job photos are evidence: only sexual/hate block (web shouldBlock(scan, { evidence: true }))" },
  { file: "src/features/contractor/job/JobPhotos.tsx", needle: "save_job_photo", min: 1, why: "an uploaded photo is not on the job until save_job_photo records it; without it Mark complete stays blocked" },
  { file: "src/features/contractor/job/JobPhotos.tsx", needle: "failed[p]", min: 1, why: "a saved photo whose link failed says so, never 'not uploaded yet'" },
  { file: "src/features/contractor/job/JobTools.tsx", needle: "est.pc ? est.pc.newPayout", min: 1, why: "the uncharged-job payout estimate is price_preview's (PLAN §0), never a local commission sum" },
  { file: "src/features/job/refreshEpoch.ts", needle: "useSyncExternalStore(subscribe", min: 1, why: "the pull-to-refresh signal that lets a failed preview or agreement read recover; without it 'pull down to try again' does nothing" },
  { file: "src/features/job/pricePreview.ts", needle: "useJobReadsEpoch()", min: 1, why: "a failed price preview re-reads on pull-to-refresh (gate review 2026-11-27)" },
  { file: "src/features/job/ContractPanel.tsx", needle: "[apply, jobId, epoch]", min: 1, why: "the client agreement panel re-reads on every pull" },
  { file: "src/features/contractor/job/ContractPanel.tsx", needle: "[load, epoch]", min: 1, why: "the contractor agreement panel re-reads on every pull" },
  { file: "src/features/job/ClientJobScreen.tsx", needle: "bumpJobReads(); await reload();", min: 2, why: "pull-to-refresh and every action re-read the job's side panels" },
  { file: "src/features/contractor/job/JobScreen.tsx", needle: "bumpJobReads(); await reload();", min: 1, why: "the contractor's pull-to-refresh re-reads the job's side panels" },
  { file: "src/features/contractor/EarningsScreen.tsx", needle: "readPricePreview(id, null))?.newPayout", min: 1, why: "an uncharged job's payout estimate is the server's (PLAN §0), never amount * (1 - rate)" },
  { file: "src/features/job/pricePreview.ts", needle: 'rpc("price_preview"', min: 1, why: "every price preview figure (both roles) comes from the server; without it the panels show nothing or drift" },
  { file: "src/features/job/PricePanels.tsx", needle: "usePricePreview(job?.id, null, previewStamp(job))", min: 2, why: "the pending-change and hike panels read the server preview (PLAN §0)" },
  { file: "src/features/contractor/job/JobForms.tsx", needle: ".newPayout : null", min: 2, why: "the pro's 'your payout' lines are price_preview's new_payout, never n * (1 - commission)" },
  // CodeRabbit round 10: chat catch-up, the contractor agreement's fail-closed gates.
  { file: "src/features/chat/parts.tsx", needle: "export function mergeMsgs(", min: 1, why: "the one reconcile for a history read; without it a message that arrived during the read vanishes until the next focus" },
  { file: "src/features/chat/JobChatScreen.tsx", needle: "setMsgs((prev) => mergeMsgs(prev, snap))", min: 1, why: "the job chat's history read merges, never replaces: a replace drops live messages silently" },
  { file: "src/features/chat/BidChatScreen.tsx", needle: "setMsgs((prev) => mergeMsgs(prev, snap))", min: 1, why: "the bid chat's history read merges, never replaces: a replace drops live messages silently" },
  { file: "src/features/chat/JobChatScreen.tsx", needle: 'if (status === "SUBSCRIBED") void load()', min: 1, why: "catch up once realtime is live (and after a reconnect), or a message in the gap is never shown" },
  { file: "src/features/chat/BidChatScreen.tsx", needle: 'if (status === "SUBSCRIBED") void load()', min: 1, why: "catch up once realtime is live (and after a reconnect), or a message in the gap is never shown" },
  { file: "src/features/chat/JobChatScreen.tsx", needle: "void loadJob()", min: 1, why: "a live message re-reads the job, or a suggested time's Accept-or-change prompt never appears while the chat is open" },
  { file: "src/features/contractor/job/ContractPanel.tsx", needle: 'ready.kind === "ok" && ready.reason === null && bodyReady', min: 1, why: "fail closed: a pending or failed contract_ready check, or an unloaded generated agreement, is never signable" },
  { file: "src/features/contractor/job/ContractPanel.tsx", needle: "disabled={busy || !canSign}", min: 1, why: "the Sign button reads the readiness + preview gate; without it a failed check reads as ready" },
  { file: "src/features/contractor/job/ContractPanel.tsx", needle: 'source === "uploaded" || !!body', min: 1, why: "the generated agreement can't be signed until build_contract_body (or the saved body) has loaded" },
  { file: "src/features/contractor/job/ContractPanel.tsx", needle: "inFlight.current = false", min: 1, why: "the sign guard is released in finally, or a declined terms check leaves Sign dead with no error" },
];

// ORDER: the attention rows are capped at 3 (AttentionCard max), so the money-gating
// rows must come FIRST. A reorder errors nowhere: it only hides the agreement or the
// balance behind conversational rows (web 2026-11). Each list must appear in order.
const ORDER = [
  { file: "src/features/client/rules.ts", needles: ['go("contract"', 'go("address"', 'go("release"', 'go("balance"', 'go("price"', 'go("hike"', 'go("confirm"', 'go("sched"', 'go("walkthrough"', 'go("repost"'],
    why: "web's money-first order: agreement, address, failed release, balance, price, hike/confirm, then scheduling" },
  { file: "src/features/client/rules.ts", needles: ["? jobStageRows(", 'key: "bids"', 'key: "photo"', 'key: "refcode"', 'key: "chattime"', 'key: "msg-"'],
    why: "job-stage (money) rows go before the estimates, photo and referral rows" },
  { file: "src/features/contractor/rules.ts", why: "web ContractorDashboard.tsx:1748-1858 attention order", needles: [
    'key: "payout-lock"', 'key: "claim-"', 'key: "resched-"', 'key: "wt-"', 'key: "wtdone-"', 'key: "slot-"', 'key: "propose-"', 'key: "soon-"',
    'key: "bal-"', 'key: "contract-"', 'key: "photo-"', 'key: "reserved"', 'key: "chattime-"', 'key: "msg-"',
  ] },
];
for (const o of ORDER) {
  let text = "";
  try { const t = readFileSync(join(ROOT, o.file), "utf8"); text = blankComments(t, parse(t, o.file)); } catch { /* missing file */ }
  let at = -1;
  for (const nd of o.needles) {
    const i = text.indexOf(nd, at + 1);
    if (i < 0 || i < at) { problems.push(`${o.file}  attention order broken at "${nd}": ${o.why}`); break; }
    at = i;
  }
}
for (const m of MOUNTS) {
  let text = "";
  try { const t = readFileSync(join(ROOT, m.file), "utf8"); text = blankComments(t, parse(t, m.file)); } catch { /* missing file = 0 */ }
  const n = text.split(m.needle).length - 1;
  if (n < m.min) problems.push(`${m.file}  missing mount "${m.needle}" (need ${m.min}, found ${n}): ${m.why}`);
}

if (problems.length) {
  console.error(`check:rules FAILED (${problems.length}):\n  ` + problems.join("\n  "));
  process.exit(1);
}
console.log(`check:rules ok (${files.length} files, ${MOUNTS.length} mounts)`);

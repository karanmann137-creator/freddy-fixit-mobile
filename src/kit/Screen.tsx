// Native counterparts of web DashShell / DashContent / DashCard.
// Screen owns the safe area, the page background, pull-to-refresh and the
// keyboard-avoiding view, so no screen re-derives them.
//
// Pull-to-refresh IS the native "refresh". Web rule "if a refresh fixes it, say
// so": a failed read shows a message that says pull down (or a Retry button),
// never a confident zero.
import React, { useState } from "react";
import { FlatList, KeyboardAvoidingView, Platform, RefreshControl, ScrollView, View, type ListRenderItem, type ScrollViewInstance, type ViewStyle } from "react-native";
import { SafeAreaView, type Edge } from "react-native-safe-area-context";
import { useTheme } from "./theme";

/** Pull-to-refresh, shared by Screen and ListScreen. */
function useRefresh(onRefresh?: () => Promise<unknown>) {
  const { t } = useTheme();
  const [refreshing, setRefreshing] = useState(false);
  return onRefresh ? (
    <RefreshControl refreshing={refreshing} tintColor={t.text}
      onRefresh={async () => {
        setRefreshing(true);
        // The screen's own reads render their failure state; the spinner must just stop.
        try { await onRefresh(); } catch { /* shown by the screen */ } finally { setRefreshing(false); }
      }} />
  ) : undefined;
}

function Frame({ edges, children }: { edges: Edge[]; children: React.ReactNode }) {
  const { t } = useTheme();
  return (
    <SafeAreaView edges={edges} style={{ flex: 1, backgroundColor: t.bg }}>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        {children}
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

export function Screen({
  children, onRefresh, scroll = true, edges = ["top", "left", "right"], contentStyle, scrollRef,
}: {
  children: React.ReactNode;
  /** The ScrollView, for a screen that scrolls to a control it was sent to (web: an anchor id). */
  scrollRef?: React.Ref<ScrollViewInstance>;
  /** Re-run the screen's reads. Shows the native pull-to-refresh spinner while it runs. */
  onRefresh?: () => Promise<unknown>;
  scroll?: boolean;
  edges?: Edge[];
  contentStyle?: ViewStyle;
}) {
  const { t } = useTheme();
  const refreshControl = useRefresh(onRefresh);
  const pad: ViewStyle = { paddingHorizontal: t.s4, paddingBottom: t.s10, ...contentStyle };
  return (
    <Frame edges={edges}>
      {scroll ? (
        <ScrollView ref={scrollRef} contentContainerStyle={pad} keyboardShouldPersistTaps="handled" refreshControl={refreshControl}>
          {children}
        </ScrollView>
      ) : <View style={[{ flex: 1 }, pad]}>{children}</View>}
    </Frame>
  );
}

/** A Screen whose body is a list that can grow without limit (inbox, open jobs, reviews).
 *  Only the rows on screen are mounted (FlatList), so a long list scrolls as smoothly as a short one.
 *  `children` is everything above the list. Rows must not use `entering`: they are recycled. */
export function ListScreen<T>({
  children, data, renderItem, keyExtractor, footer, onRefresh, edges = ["top", "left", "right"], contentStyle,
}: {
  children?: React.ReactNode;
  data: readonly T[];
  renderItem: ListRenderItem<T>;
  keyExtractor: (item: T) => string;
  /** Below the list, or in its place when `data` is empty (empty and failure states). */
  footer?: React.ReactNode;
  onRefresh?: () => Promise<unknown>;
  edges?: Edge[];
  contentStyle?: ViewStyle;
}) {
  const { t } = useTheme();
  const refreshControl = useRefresh(onRefresh);
  const pad: ViewStyle = { paddingHorizontal: t.s4, paddingBottom: t.s10, ...contentStyle };
  return (
    <Frame edges={edges}>
      <FlatList
        data={data}
        renderItem={renderItem}
        keyExtractor={keyExtractor}
        ListHeaderComponent={<>{children}</>}
        ListFooterComponent={footer ? <>{footer}</> : undefined}
        contentContainerStyle={pad}
        keyboardShouldPersistTaps="handled"
        refreshControl={refreshControl}
        initialNumToRender={8}
        windowSize={7}
      />
    </Frame>
  );
}

export function DashCard({ children, style }: { children: React.ReactNode; style?: ViewStyle }) {
  const { t } = useTheme();
  return (
    <View style={[{ backgroundColor: t.cardBg, borderWidth: t.hairW, borderColor: t.cardBorder, borderRadius: t.r4, padding: t.s4, marginTop: t.s4 }, style]}>
      {children}
    </View>
  );
}

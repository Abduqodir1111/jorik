export interface AutoReadState {
  selected: string | null;
  page: string;
  historyLoading: boolean;
  selectedUnread: number;
  manualUnreadId: string | null;
  visibleIncomingId?: string;
  lastIncomingAt?: string | null;
}

export function shouldAutoMarkRead(state: AutoReadState): {
  shouldMark: boolean;
  throughId?: string;
} {
  if (
    !state.selected ||
    state.page !== "inbox" ||
    state.historyLoading ||
    state.selectedUnread <= 0 ||
    state.manualUnreadId === state.selected
  ) {
    return { shouldMark: false };
  }
  if (state.visibleIncomingId) {
    return { shouldMark: true, throughId: state.visibleIncomingId };
  }
  if (!state.lastIncomingAt) {
    return { shouldMark: true };
  }
  return { shouldMark: false };
}

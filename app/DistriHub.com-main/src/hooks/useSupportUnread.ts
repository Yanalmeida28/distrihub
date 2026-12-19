import { authenticatedRealtime } from '../lib/authenticatedRealtime';
import { useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';

export function useSupportUnread(actorId: string | undefined, admin = false) {
  const [snapshot, setSnapshot] = useState<{actorId: string; total: number; conversations: Record<string, number>}>({actorId: '', total: 0, conversations: {}});
  useEffect(() => {
    if (!supabase || !actorId) return;
    const client = supabase;
    let live = true, busy = false, queued = false, connectedOnce = false, lastReturnRefresh = 0, lastReturnSource = '';
    let subscribed = false, lastCheck = 0;
    async function refresh() {
      if (busy) { queued = true; return; }
      busy = true;
      lastCheck = Date.now();
      try {
        const {data, error} = await client.rpc('get_support_unread_counts', {p_admin: admin});
        if (!error && live && data && Number.isSafeInteger(Number(data.total))) {
          const conversations: Record<string, number> = {};
          for (const row of data.conversations ?? []) conversations[row.user_id] = Number(row.unread_count);
          setSnapshot({actorId: actorId!, total: Number(data.total), conversations});
        }
      } catch { /* Keep the last confirmed counter during a connection failure. */ }
      finally { busy = false; if (queued && live) { queued = false; void refresh(); } }
    }
    const update = () => { void refresh(); };
    const stopRealtime = authenticatedRealtime(client, () => client.channel('support-unread-' + actorId + '-' + admin).on('postgres_changes', {event: 'INSERT', schema: 'public', table: 'support_messages', ...(admin ? {} : {filter: 'user_id=eq.' + actorId})}, update), { label: 'support-unread', expectedUserId: actorId, onStatus: status => {
      // The mount refresh already covered the first subscription; only refresh after a reconnection.
      subscribed = status === 'SUBSCRIBED';
      if (!subscribed) return;
      if (connectedOnce) update();
      connectedOnce = true;
    } });
    update();
    // Keep a fallback for missed events, with fewer reads while Realtime is healthy.
    // Avoid background-tab requests, but refresh immediately when the tab returns.
    const interval = window.setInterval(() => {
      // A timer is not evidence of a new message: don't queue a second
      // read behind a slow one. Realtime/read events still queue a refresh.
      if (!busy && document.visibilityState === 'visible' &&
          (typeof navigator === 'undefined' || navigator.onLine !== false) &&
          (!subscribed || Date.now() - lastCheck >= 60_000)) update();
    }, 20_000);
    window.addEventListener('distrihub:support-read', update);
    // Returning to the app fires both focus and visibilitychange; refresh once.
    const onReturn = (source: string) => {
      const now = Date.now();
      if (source !== lastReturnSource && now - lastReturnRefresh < 1000) return;
      lastReturnRefresh = now; lastReturnSource = source;
      update();
    };
    const onFocus = () => onReturn('focus');
    window.addEventListener('focus', onFocus);
    const onOnline = () => { if (document.visibilityState === 'visible') update(); };
    window.addEventListener('online', onOnline);
    const onVisibilityChange = () => { if (document.visibilityState === 'visible') onReturn('visibility'); };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => { live = false; window.clearInterval(interval); window.removeEventListener('distrihub:support-read', update); window.removeEventListener('focus', onFocus); window.removeEventListener('online', onOnline); document.removeEventListener('visibilitychange', onVisibilityChange); stopRealtime(); };
  }, [actorId, admin]);
  return snapshot.actorId === actorId ? snapshot : {total: 0, conversations: {}};
}

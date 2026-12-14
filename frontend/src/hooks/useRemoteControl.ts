import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { RemoteCommand, RemoteStatePayload } from "@/types/studywhisper";
import { apiPushRemoteState } from "@/lib/api";

interface UseRemoteControlOptions {
  enabled: boolean;
  isOnline: boolean;
  onCommand: (cmd: RemoteCommand) => void;
  buildStatePayload: () => RemoteStatePayload;
}

export function useRemoteControl({
  enabled,
  isOnline,
  onCommand,
  buildStatePayload,
}: UseRemoteControlOptions) {
  const [connected, setConnected] = useState(false);

  const eventSourceRef = useRef<EventSource | null>(null);
  const reconnectTimerRef = useRef<number | null>(null);
  const reconnectDelayRef = useRef(1500);
  const stateTimerRef = useRef<number | null>(null);
  const lastCmdIdRef = useRef("");
  const hiddenSinceRef = useRef<number | null>(null);
  const connectRef = useRef<() => void>(() => {});

  const onCommandRef = useRef(onCommand);
  const buildStateRef = useRef(buildStatePayload);
  const enabledRef = useRef(enabled);
  const isOnlineRef = useRef(isOnline);

  useLayoutEffect(() => {
    onCommandRef.current = onCommand;
    buildStateRef.current = buildStatePayload;
    enabledRef.current = enabled;
    isOnlineRef.current = isOnline;
  });

  const pushRemoteState = useCallback((immediate = false) => {
    if (!enabledRef.current || !isOnlineRef.current) return;
    const sendNow = () => {
      if (!enabledRef.current || !isOnlineRef.current) return;
      void apiPushRemoteState(buildStateRef.current());
    };
    if (stateTimerRef.current !== null) {
      window.clearTimeout(stateTimerRef.current);
      stateTimerRef.current = null;
    }
    if (immediate) {
      sendNow();
      return;
    }
    stateTimerRef.current = window.setTimeout(sendNow, 300);
  }, []);

  const disconnect = useCallback(() => {
    if (reconnectTimerRef.current !== null) {
      window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    if (eventSourceRef.current) {
      try {
        eventSourceRef.current.close();
      } catch {
        // ignore
      }
      eventSourceRef.current = null;
    }
    setConnected(false);
  }, []);

  const connect = useCallback(() => {
    if (typeof EventSource === "undefined") return;
    if (!enabledRef.current || !isOnlineRef.current) {
      disconnect();
      return;
    }
    disconnect();

    try {
      const es = new EventSource("/api/remote/stream");
      eventSourceRef.current = es;

      es.onopen = () => {
        reconnectDelayRef.current = 1500;
        setConnected(true);
        pushRemoteState(true);
      };

      es.onmessage = (event) => {
        if (!event.data || !event.data.trim()) return;
        try {
          const cmd = JSON.parse(event.data) as RemoteCommand;
          if (!cmd || !cmd.action) return;
          if (cmd.id && cmd.id === lastCmdIdRef.current) return;
          if (cmd.id) lastCmdIdRef.current = cmd.id;
          onCommandRef.current(cmd);
        } catch {
          // ignore malformed SSE payloads
        }
      };

      es.onerror = () => {
        setConnected(false);
        try {
          es.close();
        } catch {
          // ignore
        }
        eventSourceRef.current = null;
        if (!enabledRef.current || !isOnlineRef.current) return;
        const delay = reconnectDelayRef.current;
        reconnectDelayRef.current = Math.min(8000, Math.round(delay * 1.5));
        if (reconnectTimerRef.current !== null) window.clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = window.setTimeout(() => connectRef.current(), delay);
      };
    } catch {
      setConnected(false);
    }
  }, [disconnect, pushRemoteState]);

  useLayoutEffect(() => {
    connectRef.current = connect;
  }, [connect]);

  useEffect(() => {
    if (enabled && isOnline) {
      connect();
    } else {
      disconnect();
    }
    return () => disconnect();
  }, [enabled, isOnline, connect, disconnect]);

  useEffect(() => {
    const maybeReconnect = (forceIfLongBackground: boolean) => {
      if (!enabledRef.current || !isOnlineRef.current) return;
      const es = eventSourceRef.current;
      const bgMs = hiddenSinceRef.current !== null ? Date.now() - hiddenSinceRef.current : 0;
      const wasBackgroundLong = forceIfLongBackground && hiddenSinceRef.current !== null && bgMs >= 20000;
      hiddenSinceRef.current = null;
      if (!es || es.readyState !== EventSource.OPEN || wasBackgroundLong) {
        reconnectDelayRef.current = 1500;
        connectRef.current();
      }
    };

    const onVisibility = () => {
      if (document.visibilityState === "hidden") {
        hiddenSinceRef.current = Date.now();
        return;
      }
      if (document.visibilityState === "visible") {
        maybeReconnect(true);
      }
    };

    const onPageShow = () => {
      maybeReconnect(true);
    };

    const onOnline = () => {
      maybeReconnect(false);
    };

    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pageshow", onPageShow);
    window.addEventListener("online", onOnline);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pageshow", onPageShow);
      window.removeEventListener("online", onOnline);
    };
  }, []);

  return {
    remoteConnected: connected,
    pushRemoteState,
    reconnectRemote: connect,
    disconnectRemote: disconnect,
  };
}

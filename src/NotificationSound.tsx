import { useEffect, useRef, useState } from "react";

export function useNotificationSound(authenticated = true) {
  const [enabled, setEnabled] = useState(() => {
    try {
      return localStorage.getItem("jorik-sound") !== "off";
    } catch {
      return true;
    }
  });
  const [status, setStatus] = useState("");
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  const context = useRef<AudioContext | null>(null);
  const buffer = useRef<AudioBuffer | null>(null);
  const loading = useRef<Promise<AudioBuffer | null> | null>(null);
  const last = useRef(0);

  async function ensureReady() {
    let ctx = context.current;
    if (!ctx) {
      ctx = new AudioContext();
      context.current = ctx;
    }
    if (buffer.current) return { ctx, audio: buffer.current };
    loading.current ??= fetch("/audio/incoming.wav")
      .then((r) => {
        if (!r.ok) throw new Error("audio");
        return r.arrayBuffer();
      })
      .then((b) => ctx!.decodeAudioData(b))
      .then((decoded) => {
        if (context.current === ctx) buffer.current = decoded;
        return decoded;
      })
      .catch(() => {
        setStatus("Не удалось загрузить звук. Обновите страницу.");
        return null;
      })
      .finally(() => {
        loading.current = null;
      });
    const audio = await loading.current;
    return { ctx, audio };
  }

  useEffect(() => {
    if (!authenticated || !enabled) return;
    const ctx = context.current ?? new AudioContext();
    context.current = ctx;
    let active = true;
    loading.current = fetch("/audio/incoming.wav")
      .then((r) => {
        if (!r.ok) throw new Error("audio");
        return r.arrayBuffer();
      })
      .then((b) => ctx.decodeAudioData(b))
      .then((b) => {
        if (active) buffer.current = b;
        return b;
      })
      .catch(() => {
        if (active) setStatus("Не удалось загрузить звук. Обновите страницу.");
        return null;
      })
      .finally(() => {
        loading.current = null;
      });

    const removeUnlock = () => {
      window.removeEventListener("pointerdown", unlock);
      window.removeEventListener("keydown", unlock);
    };
    const unlock = () => {
      if (ctx.state === "running") {
        removeUnlock();
        return;
      }
      if (ctx.state === "suspended") {
        void ctx
          .resume()
          .then(() => {
            if (ctx.state === "running") removeUnlock();
          })
          .catch(() => {});
      }
    };
    if (ctx.state !== "running") {
      window.addEventListener("pointerdown", unlock, { passive: true });
      window.addEventListener("keydown", unlock, { passive: true });
    }
    return () => {
      active = false;
      removeUnlock();
      loading.current = null;
      buffer.current = null;
      if (context.current === ctx) context.current = null;
      void ctx.close().catch(() => {});
    };
  }, [authenticated, enabled]);

  useEffect(
    () => () => {
      const ctx = context.current;
      context.current = null;
      buffer.current = null;
      loading.current = null;
      if (ctx) void ctx.close().catch(() => {});
    },
    [],
  );

  const play = (preview = false) => {
    const trigger = (ctx: AudioContext, audio: AudioBuffer) => {
      if (ctx.state !== "running") return;
      const source = ctx.createBufferSource();
      source.buffer = audio;
      source.connect(ctx.destination);
      source.start();
      last.current = Date.now();
      if (preview) setStatus("Пример: мягкий двойной сигнал.");
    };
    if (preview) {
      void ensureReady()
        .then(async ({ ctx, audio }) => {
          if (!audio) return;
          await ctx.resume();
          trigger(ctx, audio);
        })
        .catch(() =>
          setStatus(
            "Браузер заблокировал звук. Разрешите воспроизведение для сайта.",
          ),
        );
      return;
    }
    const ctx = context.current;
    const audio = buffer.current;
    if (!ctx || !audio || !enabledRef.current) return;
    if (ctx.state !== "running" || Date.now() - last.current < 1500) return;
    trigger(ctx, audio);
  };

  const setSoundEnabled = (value: boolean) => {
    setEnabled(value);
    try {
      localStorage.setItem("jorik-sound", value ? "on" : "off");
    } catch {}
  };

  return {
    play,
    enabled,
    setEnabled: setSoundEnabled,
    status,
  };
}

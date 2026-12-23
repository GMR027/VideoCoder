import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type AudioHTMLAttributes,
  type VideoHTMLAttributes,
} from "react";

/** Archivo que reproduce un `<video>` del editor y qué tramo del original cubre. */
export type PreviewMedia = {
  url: string;
  proxy: boolean;
  /** Segundo del original en el que empieza el archivo (0 si es el original). */
  startSec: number;
  durationSec: number;
};

/** Cuánto se conserva lo anterior mientras WebKit pinta el video nuevo. */
export const HANDOFF_MS = 150;
/** Si el video nuevo tiene imagen pero no avisa, se muestra igualmente. */
const SWAP_TIMEOUT_MS = 4000;

const mediaByVideo = new WeakMap<HTMLVideoElement, PreviewMedia>();
/** Contador de fotogramas presentados por cada video (requestVideoFrameCallback). */
const frameSerials = new WeakMap<HTMLVideoElement, number>();
const frameHandles = new WeakMap<HTMLVideoElement, number>();

type FrameCallbackVideo = HTMLVideoElement & {
  requestVideoFrameCallback?: (callback: () => void) => number;
  cancelVideoFrameCallback?: (handle: number) => void;
};

export function mediaOf(video: HTMLVideoElement): PreviewMedia | undefined {
  return mediaByVideo.get(video);
}

export function frameSerial(video: HTMLVideoElement): number | undefined {
  return frameSerials.get(video);
}

/** Pasa un tiempo del archivo original al tiempo del archivo que se reproduce. */
export function mediaTimeAt(
  video: HTMLVideoElement,
  sourceTime: number,
): number {
  const media = mediaByVideo.get(video);
  return media?.proxy
    ? Math.max(0, Math.min(media.durationSec, sourceTime - media.startSec))
    : sourceTime;
}

function watchFrames(video: HTMLVideoElement): void {
  const element = video as FrameCallbackVideo;
  if (typeof element.requestVideoFrameCallback !== "function") {
    return;
  }
  const onFrame = () => {
    frameSerials.set(video, (frameSerials.get(video) ?? 0) + 1);
    request();
  };
  const request = () => {
    const handle = element.requestVideoFrameCallback?.(onFrame);
    if (handle !== undefined) {
      frameHandles.set(video, handle);
    }
  };
  request();
}

/**
 * Cierra la tubería de GStreamer del elemento. Quitarlo del DOM no basta: con
 * un requestVideoFrameCallback pendiente WebKitGTK lo conserva junto con sus
 * descriptores (~12 por video) hasta agotar el límite del proceso.
 */
function releaseMedia(media: HTMLMediaElement): void {
  if (media instanceof HTMLVideoElement) {
    const handle = frameHandles.get(media);
    if (handle !== undefined) {
      (media as FrameCallbackVideo).cancelVideoFrameCallback?.(handle);
      frameHandles.delete(media);
    }
  }
  media.pause();
  media.removeAttribute("src");
  media.load();
}

type PooledVideoProps = VideoHTMLAttributes<HTMLVideoElement> & {
  media: PreviewMedia;
  onAttach: (video: HTMLVideoElement) => void;
  onDetach: (video: HTMLVideoElement) => void;
};

/** `<video>` que libera sus recursos al desmontarse. `media` no debe cambiar. */
export function PooledVideo({
  media,
  onAttach,
  onDetach,
  ...props
}: PooledVideoProps) {
  const ref = useRef<HTMLVideoElement>(null);
  const callbacks = useRef({ media, onAttach, onDetach });
  callbacks.current = { media, onAttach, onDetach };

  useLayoutEffect(() => {
    const video = ref.current;
    if (!video) {
      return;
    }
    mediaByVideo.set(video, callbacks.current.media);
    watchFrames(video);
    callbacks.current.onAttach(video);
    return () => {
      callbacks.current.onDetach(video);
      releaseMedia(video);
    };
  }, []);

  return (
    <video
      {...props}
      ref={ref}
      src={media.url}
      crossOrigin="anonymous"
      preload="auto"
      playsInline
    />
  );
}

type PooledAudioProps = AudioHTMLAttributes<HTMLAudioElement> & {
  onAttach: (audio: HTMLAudioElement) => void;
  onDetach: (audio: HTMLAudioElement) => void;
};

/** `<audio>` que libera sus recursos al desmontarse. */
export function PooledAudio({ onAttach, onDetach, ...props }: PooledAudioProps) {
  const ref = useRef<HTMLAudioElement>(null);
  const callbacks = useRef({ onAttach, onDetach });
  callbacks.current = { onAttach, onDetach };

  useLayoutEffect(() => {
    const audio = ref.current;
    if (!audio) {
      return;
    }
    callbacks.current.onAttach(audio);
    return () => {
      callbacks.current.onDetach(audio);
      releaseMedia(audio);
    };
  }, []);

  return <audio {...props} ref={ref} preload="auto" />;
}

type ClipVideoProps = {
  media: PreviewMedia;
  className: string;
  muted: boolean;
  /** El video pasa a ser el que se ve (al montar o al relevar al anterior). */
  onShow: (video: HTMLVideoElement, previous: HTMLVideoElement | null) => void;
  onDetach: (video: HTMLVideoElement) => void;
  /** Eventos del video visible. */
  onReady: (video: HTMLVideoElement, metadata: boolean) => void;
  /**
   * Coloca en el cabezal un video que aún no se ve. Devuelve `true` si ya
   * estaba en su sitio y puede mostrarse.
   */
  onAlign: (video: HTMLVideoElement) => boolean;
  onError: (
    video: HTMLVideoElement,
    media: PreviewMedia,
    shown: boolean,
  ) => void;
};

/**
 * Video de un clip con relevo sin parpadeo: al cambiar de archivo (original →
 * proxy, proxy nuevo…) el anterior sigue en pantalla hasta que el siguiente
 * tiene el fotograma del cabezal.
 */
export function ClipVideo({ media, ...rest }: ClipVideoProps) {
  const [stack, setStack] = useState<PreviewMedia[]>([media]);
  const shownRef = useRef<{ url: string; video: HTMLVideoElement | null }>({
    url: media.url,
    video: null,
  });
  const retireTimerRef = useRef<number | null>(null);
  const alignTriesRef = useRef(new WeakMap<HTMLVideoElement, number>());
  const callbacks = useRef(rest);
  callbacks.current = rest;

  useLayoutEffect(() => {
    // Solo conviven el visible y el último pedido; los intermedios se liberan.
    setStack((current) => {
      if (
        current[current.length - 1].url === media.url &&
        current.length <= 2
      ) {
        return current;
      }
      const shown = current.filter((item) => item.url === shownRef.current.url);
      return shownRef.current.url === media.url ? shown : [...shown, media];
    });
  }, [media]);

  useEffect(
    () => () => {
      if (retireTimerRef.current !== null) {
        window.clearTimeout(retireTimerRef.current);
      }
    },
    [],
  );

  const show = useCallback((video: HTMLVideoElement, url: string) => {
    const previous = shownRef.current.video;
    shownRef.current = { url, video };
    callbacks.current.onShow(video, previous);
    if (retireTimerRef.current !== null) {
      window.clearTimeout(retireTimerRef.current);
    }
    retireTimerRef.current = window.setTimeout(() => {
      retireTimerRef.current = null;
      setStack((current) => {
        const index = current.findIndex(
          (item) => item.url === shownRef.current.url,
        );
        return index > 0 ? current.slice(index) : current;
      });
    }, HANDOFF_MS);
  }, []);

  const handleEvent = (
    video: HTMLVideoElement,
    item: PreviewMedia,
    metadata: boolean,
  ) => {
    if (shownRef.current.video === video) {
      callbacks.current.onReady(video, metadata);
      return;
    }
    // Un video ya relevado sigue emitiendo eventos hasta desmontarse.
    if (item.url !== media.url || video.seeking) {
      return;
    }
    // Un archivo algo más corto de lo previsto nunca llega al punto exacto.
    const tries = alignTriesRef.current.get(video) ?? 0;
    if (tries < 4 && !callbacks.current.onAlign(video)) {
      alignTriesRef.current.set(video, tries + 1);
      return;
    }
    if (video.readyState >= 2) {
      show(video, item.url);
    }
  };

  return stack.map((item) => (
    <PooledVideo
      key={item.url}
      media={item}
      className={rest.className}
      muted={rest.muted}
      onAttach={(video) => {
        if (item.url === shownRef.current.url) {
          shownRef.current.video = video;
          callbacks.current.onShow(video, null);
          return;
        }
        window.setTimeout(() => {
          if (
            video.isConnected &&
            shownRef.current.video !== video &&
            shownRef.current.url !== item.url &&
            video.readyState >= 2
          ) {
            show(video, item.url);
          }
        }, SWAP_TIMEOUT_MS);
      }}
      onDetach={(video) => callbacks.current.onDetach(video)}
      onLoadedMetadata={(event) =>
        handleEvent(event.currentTarget, item, true)
      }
      onLoadedData={(event) => handleEvent(event.currentTarget, item, false)}
      onCanPlay={(event) => handleEvent(event.currentTarget, item, false)}
      onSeeked={(event) => handleEvent(event.currentTarget, item, false)}
      onError={(event) =>
        callbacks.current.onError(
          event.currentTarget,
          item,
          shownRef.current.video === event.currentTarget,
        )
      }
    />
  ));
}

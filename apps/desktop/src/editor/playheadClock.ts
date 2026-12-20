/**
 * Reloj del cabezal durante la reproducción.
 *
 * El motor de la vista previa publica aquí el tiempo en cada fotograma; los
 * elementos que deben moverse con fluidez (el cabezal de la línea de tiempo)
 * se suscriben y actualizan el DOM directamente. Así el estado de React del
 * editor solo se toca unas pocas veces por segundo y el hilo principal queda
 * libre para pintar el video, como hacen los editores nativos.
 */
type Listener = (time: number, playing: boolean) => void;

const listeners = new Set<Listener>();
let currentTime = 0;
let currentPlaying = false;

export const playheadClock = {
  time(): number {
    return currentTime;
  },
  playing(): boolean {
    return currentPlaying;
  },
  publish(time: number, playing: boolean): void {
    currentTime = time;
    currentPlaying = playing;
    for (const listener of listeners) {
      listener(time, playing);
    }
  },
  subscribe(listener: Listener): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
};

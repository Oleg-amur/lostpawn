import type { Game } from './types';

type Analyse = (game: Game, signal: AbortSignal) => Promise<void>;

/** Reviews many games one after another while the user does something else. */
export class Batch {
  total = 0;
  done = 0;
  failed = 0;
  running = false;
  /** Whose games these are; another player may be picked while they wait. */
  nick = '';
  private queue: Game[] = [];
  private current?: AbortController;
  private paused = false;
  private wake?: () => void;
  private spent = 0;

  constructor(
    private analyse: Analyse,
    private changed: () => void,
  ) {}

  /** Seconds left, once at least one game has been timed. */
  get eta(): number | undefined {
    return this.done ? Math.round((this.spent / this.done / 1000) * (this.total - this.done - this.failed)) : undefined;
  }

  async start(games: Game[], nick = '') {
    if (this.running || !games.length) return;
    this.nick = nick;
    this.queue = [...games];
    this.total = games.length;
    this.done = this.failed = this.spent = 0;
    this.running = true;
    this.changed();
    while (this.queue.length) {
      if (this.paused) await new Promise<void>((r) => (this.wake = r));
      const game = this.queue[0];
      if (!game) break;
      this.current = new AbortController();
      const { signal } = this.current;
      const started = Date.now();
      try {
        await this.analyse(game, signal);
        this.done++;
        this.spent += Date.now() - started;
      } catch (e) {
        // Paused or stopped: the queue already says what to do next.
        if (signal.aborted) continue;
        console.error(e);
        this.failed++;
      }
      this.queue.shift();
      this.changed();
    }
    this.running = false;
    this.changed();
  }

  stop() {
    this.queue = [];
    this.current?.abort();
    this.resume();
  }

  /** Frees the processor for a game the user has just opened; that game starts over later. */
  pause() {
    this.paused = true;
    if (this.running) this.current?.abort();
  }

  resume() {
    this.paused = false;
    this.wake?.();
    this.wake = undefined;
  }
}

import { t } from './i18n';
import type { Line, Score } from './types';

export type Position = { startFen: string; moves: string[]; blackToMove: boolean };

/** Parses one UCI `info` line. Returns null for lines without a usable score. */
export function parseInfo(text: string, blackToMove: boolean): (Line & { index: number }) | null {
  if (!text.startsWith('info ') || / (lower|upper)bound /.test(text)) return null;
  const score = / score (cp|mate) (-?\d+)/.exec(text);
  const pv = / pv (.+)$/.exec(text);
  if (!score || !pv) return null;
  const sign = blackToMove ? -1 : 1;
  return {
    index: Number(/ multipv (\d+)/.exec(text)?.[1] ?? 1),
    depth: Number(/ depth (\d+)/.exec(text)?.[1] ?? 0),
    score: { type: score[1] as Score['type'], v: Number(score[2]) * sign },
    pv: pv[1].trim().split(/\s+/),
  };
}

const DOWNLOAD_LIMIT = 60_000;
let files: Promise<void> | undefined;

/** A worker that cannot download its engine stays silent, so the page fetches the file first and can say what is wrong. */
const download = () =>
  (files ??= fetch('engine/stockfish.wasm', { signal: AbortSignal.timeout(DOWNLOAD_LIMIT) })
    .then(async (res) => {
      if (!res.ok) throw new Error(String(res.status));
      await res.arrayBuffer();
    })
    .catch(() => {
      files = undefined;
      throw new Error(t.errors.engine);
    }));

/** With the file already here, starting takes well under a second. */
const START_LIMIT = 30_000;
/** A search reports many times a second. Counted in ticks: after a laptop wakes up, one late tick must not look like a long silence. */
const TICK = 5_000;
const SILENT_TICKS = 6;

export class Engine {
  private worker?: Worker;
  private disposed = false;
  private onLine: (line: string) => void = () => {};
  private onFail: (e: Error) => void = () => {};
  private timer?: ReturnType<typeof setTimeout>;
  private watch?: ReturnType<typeof setInterval>;
  private chain: Promise<unknown>;
  private width = 2;

  constructor() {
    this.chain = download().then(() => this.start());
    // Failures reach the caller through analyse(); this only silences the bare promise.
    this.chain.catch(() => {});
  }

  private async start() {
    if (this.disposed) return;
    this.worker = new Worker('engine/stockfish.js');
    this.worker.onmessage = (e) => {
      if (typeof e.data === 'string') for (const l of e.data.split('\n')) this.onLine(l);
    };
    this.worker.onerror = (e) => {
      e.preventDefault();
      this.onFail(new Error(t.errors.engine));
    };
    await this.wait('uci', 'uciok');
    this.send('setoption name MultiPV value 2');
    this.send('setoption name Hash value 16');
    await this.wait('isready', 'readyok');
  }

  private send(cmd: string) {
    this.worker?.postMessage(cmd);
  }

  private wait(cmd: string, answer: string) {
    return new Promise<void>((resolve, reject) => {
      this.timer = setTimeout(() => reject(new Error(t.errors.engine)), START_LIMIT);
      this.onFail = reject;
      this.onLine = (l) => l.startsWith(answer) && resolve();
      this.send(cmd);
    }).finally(() => clearTimeout(this.timer));
  }

  /** Drops what the engine remembers of earlier positions. */
  forget() {
    this.chain = this.chain.then(() => this.send('ucinewgame'));
    this.chain.catch(() => {});
  }

  /** Searches one position for its `width` best moves. Calls are queued, so results never mix. */
  analyse(pos: Position, nodes: number, onUpdate?: (lines: Line[]) => void, width = 2): Promise<Line[]> {
    const run = this.chain.then(
      () =>
        new Promise<Line[]>((resolve, reject) => {
          const lines: Line[] = [];
          let quiet = 0;
          this.watch = setInterval(() => ++quiet >= SILENT_TICKS && reject(new Error(t.errors.stalled)), TICK);
          this.onFail = reject;
          this.onLine = (text) => {
            quiet = 0;
            if (text.startsWith('bestmove')) return resolve(lines.filter(Boolean));
            const info = parseInfo(text, pos.blackToMove);
            if (!info) return;
            const { index, ...line } = info;
            lines[index - 1] = line;
            if (index === 1) onUpdate?.(lines.filter(Boolean));
          };
          const moves = pos.moves.length ? ` moves ${pos.moves.join(' ')}` : '';
          if (width !== this.width) this.send(`setoption name MultiPV value ${width}`);
          this.width = width;
          this.send(`position fen ${pos.startFen}${moves}`);
          this.send(`go nodes ${nodes}`);
        }).finally(() => clearInterval(this.watch)),
    );
    this.chain = run;
    run.catch(() => {});
    return run;
  }

  /** Ends the current search early; its analyse() resolves with what it has. */
  stop() {
    this.send('stop');
  }

  dispose() {
    this.disposed = true;
    clearTimeout(this.timer);
    clearInterval(this.watch);
    this.worker?.terminate();
  }
}

/** Spreads positions over several workers. Results come back in input order. */
export async function analyseAll(
  positions: (Position | Line[])[],
  nodes: number,
  onProgress: (done: number) => void,
  signal: AbortSignal,
): Promise<Line[][]> {
  const cores = navigator.hardwareConcurrency || 2;
  const size = Math.max(1, Math.min(6, Math.floor(cores / 2)));
  const results: Line[][] = new Array(positions.length);
  const engines: Engine[] = [];
  let next = 0;
  let done = 0;

  const work = async () => {
    const engine = new Engine();
    engines.push(engine);
    while (next < positions.length && !signal.aborted) {
      const i = next++;
      const job = positions[i];
      // Which worker gets which position is chance. Without memory of the others the same game always gets the same grades.
      engine.forget();
      results[i] = Array.isArray(job) ? job : await engine.analyse(job, nodes);
      onProgress(++done);
    }
  };

  const aborted = new Promise<never>((_, reject) => {
    signal.addEventListener('abort', () => reject(new DOMException('Cancelled', 'AbortError')), { once: true });
  });
  try {
    await Promise.race([Promise.all(Array.from({ length: size }, work)), aborted]);
    return results;
  } finally {
    for (const e of engines) e.dispose();
  }
}

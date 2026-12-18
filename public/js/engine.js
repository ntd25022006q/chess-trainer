// Stockfish Web Worker UCI Interface with Multi-PV and Game Review Analysis
export class StockfishEngine {
  constructor() {
    this.worker = null;
    this.isReady = false;
    this.isAnalyzing = false;
    this.isReviewMode = false; // True during async game review to block handleMessage
    this.currentFen = null;
    this.activeTurn = 'w';
    this.multiPvCount = 3; // Default 3 analysis lines

    this.onReadyCallback = null;
    this.onAnalysisCallback = null;
    this.onBestMoveCallback = null;
    this.targetBotCallback = null;

    // Multi-PV lines storage
    this.pvLines = {};
    // Fast transposition evaluation cache
    this.evalCache = new Map();
    // Parallel worker pool for fast, deep Game Review analysis
    this._poolWorkers = [];
    this._poolReady = false;
    this._poolInitPromise = null;

    this.init();
  }

  static cpToWinChance(scoreWhite, isMate = false, mateInWhite = 0) {
    if (isMate) {
      return mateInWhite > 0 ? 100 : (mateInWhite < 0 ? 0 : 50);
    }
    const rawWin = 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * scoreWhite)) - 1);
    return +Math.max(0, Math.min(100, rawWin)).toFixed(2);
  }

  static _extractBestTwoFromDepths(linesByDepth, fallbackBestMove = null) {
    const depths = Object.keys(linesByDepth).map(Number).filter(n => !isNaN(n)).sort((a, b) => b - a);
    let l1 = null;
    let bestDepth = -1;
    for (const d of depths) {
      if (linesByDepth[d]?.[1]) {
        l1 = linesByDepth[d][1];
        bestDepth = d;
        break;
      }
    }
    const bm = l1?.bestMove || fallbackBestMove || null;
    let l2 = null;
    if (bestDepth >= 0 && linesByDepth[bestDepth]?.[2]?.bestMove && linesByDepth[bestDepth][2].bestMove !== bm) {
      l2 = linesByDepth[bestDepth][2];
    } else {
      for (const d of depths) {
        const cand = linesByDepth[d]?.[2];
        if (cand && cand.bestMove && cand.bestMove !== bm) {
          l2 = cand;
          break;
        }
      }
    }
    return {
      scoreWhite: l1?.scoreWhite ?? 0,
      winChance: l1?.winChance ?? 50,
      bestMove: bm,
      pv: l1?.pv ?? '',
      depth: l1?.depth ?? 0,
      isMate: l1?.isMate ?? false,
      mateInWhite: l1?.mateInWhite ?? 0,
      secondBestMove: l2?.bestMove ?? null,
      secondWinChance: l2?.winChance ?? null,
      secondScoreWhite: l2?.scoreWhite ?? null
    };
  }

  init() {
    try {
      this.worker = new Worker('/engine/stockfish.js');
      this.worker.onmessage = (e) => this.handleMessage(e.data);
      this.worker.onerror = (err) => {
        console.error('Stockfish Worker Error:', err);
      };

      this.sendCommand('uci');
    } catch (err) {
      console.error('Failed to initialize Stockfish worker:', err);
    }
  }

  sendCommand(cmd) {
    if (this.worker) {
      this.worker.postMessage(cmd);
    }
  }

  setMultiPv(count) {
    this.multiPvCount = Math.max(1, Math.min(5, count));
    this.sendCommand(`setoption name MultiPV value ${this.multiPvCount}`);
  }

  // Restore engine state after async game review (reset MultiPV, clear hash)
  restoreAfterReview() {
    this.isAnalyzing = false;
    this.isReviewMode = false;
    this._reviewMultiPv = null;
    this.pvLines = {};
    this.sendCommand('ucinewgame');
    this.setMultiPv(this.multiPvCount); // restore to configured MultiPV (default 3)
    this.sendCommand('isready');
  }

  handleMessage(line) {
    if (typeof line !== 'string') return;

    if (line === 'uciok') {
      // Stockfish 19 Lite WASM NNUE configuration
      this.sendCommand('setoption name Threads value 1');
      this.sendCommand('setoption name Hash value 64');
      this.sendCommand('setoption name UCI_ShowWDL value true');
      this.setMultiPv(this.multiPvCount);
      this.sendCommand('isready');
      return;
    }

    if (line === 'readyok') {
      this.isReady = true;
      if (this.onReadyCallback) {
        this.onReadyCallback();
      }
      return;
    }

    // Parse info output: ignore incomplete fail-low/fail-high aspiration bounds
    if (line.startsWith('info') && line.includes('score')) {
      if (!this.isAnalyzing || this.isReviewMode) return; // Skip during review mode
      if (line.includes('lowerbound') || line.includes('upperbound')) return;
      this.parseInfo(line);
      return;
    }

    // Parse bestmove: e.g. "bestmove e2e4 ponder e7e5"
    if (line.startsWith('bestmove')) {
      if (this.isReviewMode) return; // Review mode handles bestmove via tempHandler
      this.isAnalyzing = false;
      const parts = line.split(' ');
      const bestMove = parts[1];
      const ponder = parts[3] || null;

      if (this.targetBotCallback) {
        const cb = this.targetBotCallback;
        this.targetBotCallback = null;
        cb(bestMove);
      } else if (this.onBestMoveCallback) {
        this.onBestMoveCallback(bestMove, ponder);
      }
    }
  }

  parseInfo(line) {
    const depthMatch = line.match(/\bdepth\s+(\d+)/);
    const nodesMatch = line.match(/\bnodes\s+(\d+)/);
    const npsMatch = line.match(/\bnps\s+(\d+)/);
    const pvMatch = line.match(/\bpv\s+(.+)$/);
    const multiPvMatch = line.match(/\bmultipv\s+(\d+)/);

    const multipvIndex = multiPvMatch ? parseInt(multiPvMatch[1], 10) : 1;

    let score = 0;
    let isMate = false;
    let mateIn = 0;

    const cpMatch = line.match(/\bscore\s+cp\s+(-?\d+)/);
    const mateMatch = line.match(/\bscore\s+mate\s+(-?\d+)/);

    if (cpMatch) {
      score = parseInt(cpMatch[1], 10);
      isMate = false;
    } else if (mateMatch) {
      isMate = true;
      mateIn = parseInt(mateMatch[1], 10);
    }

    // Convert to White's perspective
    let scoreWhite = score;
    let mateInWhite = mateIn;
    if (this.activeTurn === 'b') {
      scoreWhite = -score;
      mateInWhite = -mateIn;
    }

    // Chess.com / Lichess logistic Expected Points curve (prevents NNUE WDL saturation at ±3.5)
    const winChance = StockfishEngine.cpToWinChance(scoreWhite, isMate, mateInWhite);

    const depth = depthMatch ? parseInt(depthMatch[1], 10) : 0;
    const nodes = nodesMatch ? parseInt(nodesMatch[1], 10) : 0;
    const nps = npsMatch ? parseInt(npsMatch[1], 10) : 0;
    const pv = pvMatch ? pvMatch[1].trim() : '';
    const firstPvMove = pv ? pv.split(' ')[0] : null;

    // Store line info
    this.pvLines[multipvIndex] = {
      index: multipvIndex,
      depth,
      scoreRaw: score,
      scoreWhite,
      isMate,
      mateIn,
      mateInWhite,
      winChance,
      pv,
      bestMove: firstPvMove
    };

    if (this.onAnalysisCallback && this.isAnalyzing) {
      this.onAnalysisCallback({
        depth,
        scoreRaw: score,
        scoreWhite,
        isMate,
        mateIn,
        mateInWhite,
        winChance,
        nodes,
        nps,
        pv,
        bestMove: this.pvLines[1] ? this.pvLines[1].bestMove : firstPvMove,
        activeTurn: this.activeTurn,
        lines: Object.values(this.pvLines)
      });
    }
  }

  analyzePosition(fen, depth = 16) {
    if (!this.isReady) return;
    this.stop();

    this.pvLines = {};
    this.currentFen = fen;
    const parts = fen.split(' ');
    this.activeTurn = parts[1] || 'w';

    this.sendCommand(`position fen ${fen}`);
    this.sendCommand(`go depth ${depth}`);
    this.isAnalyzing = true;
  }

  getBotMove(fen, level = 3, callback) {
    if (!this.isReady) return;
    this.stop();

    this.targetBotCallback = callback;
    const parts = fen.split(' ');
    this.activeTurn = parts[1] || 'w';

    let skillLevel = 20;
    let depth = 12;
    let moveTime = 600;

    switch (level) {
      case 1: // 400 Elo (Beginner)
        skillLevel = 0;
        depth = 1;
        moveTime = 100;
        break;
      case 2: // 800 Elo
        skillLevel = 3;
        depth = 2;
        moveTime = 200;
        break;
      case 3: // 1200 Elo
        skillLevel = 7;
        depth = 4;
        moveTime = 350;
        break;
      case 4: // 1600 Elo (Club player)
        skillLevel = 11;
        depth = 7;
        moveTime = 600;
        break;
      case 5: // 2000 Elo (Expert)
        skillLevel = 15;
        depth = 11;
        moveTime = 900;
        break;
      case 6: // 2400 Elo (Master)
        skillLevel = 19;
        depth = 15;
        moveTime = 1300;
        break;
      case 7: // 2700+ Stockfish God Mode
      default:
        skillLevel = 20;
        depth = 18;
        moveTime = 1800;
        break;
    }

    this.sendCommand(`setoption name Skill Level value ${skillLevel}`);
    this.sendCommand(`position fen ${fen}`);
    this.sendCommand(`go depth ${depth} movetime ${moveTime}`);
  }

  _ensureWorkerReadyBarrier(worker) {
    return new Promise((resolve) => {
      if (!worker) return resolve();
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        worker.removeEventListener('message', onReady);
        resolve();
      };
      const onReady = (e) => {
        if (e.data === 'readyok') finish();
      };
      const timer = setTimeout(finish, 4000);
      worker.addEventListener('message', onReady);
      worker.postMessage('isready');
    });
  }

  _evalOnWorker(worker, fen, depth = 15, maxTimeMs = 280, isPoolWorker = false) {
    return new Promise((resolve) => {
      const emptyRes = {
        scoreWhite: 0,
        winChance: 50,
        bestMove: null,
        pv: '',
        depth: 0,
        isMate: false,
        mateInWhite: 0,
        secondBestMove: null,
        secondWinChance: null,
        secondScoreWhite: null
      };
      if (!worker) return resolve(emptyRes);

      const fenKey = fen.split(' ').slice(0, 4).join(' ');
      if (this.evalCache && this.evalCache.has(fenKey)) {
        return resolve(this.evalCache.get(fenKey));
      }

      const turn = fen.split(' ')[1] || 'w';
      if (!isPoolWorker) {
        if (this.isAnalyzing) {
          worker.postMessage('stop');
          this.isAnalyzing = false;
        }
        this.isReviewMode = true;
      }

      const linesByDepth = {};
      let resolved = false;
      let safetyTimer = null;

      const finish = (resObj) => {
        if (resolved) return;
        resolved = true;
        if (safetyTimer) clearTimeout(safetyTimer);
        worker.removeEventListener('message', tempHandler);
        if (!isPoolWorker) this.isReviewMode = false;
        if (this.evalCache && resObj.bestMove) {
          if (this.evalCache.size >= 1500) {
            const oldKey = this.evalCache.keys().next().value;
            if (oldKey) this.evalCache.delete(oldKey);
          }
          this.evalCache.set(fenKey, resObj);
        }
        resolve(resObj);
      };

      const tempHandler = (e) => {
        const line = e.data;
        if (typeof line !== 'string') return;

        if (line.startsWith('bestmove')) {
          const bm = line.split(' ')[1] || null;
          finish(StockfishEngine._extractBestTwoFromDepths(linesByDepth, bm === '(none)' ? null : bm));
        } else if (line.startsWith('info') && line.includes('score')) {
          if (line.includes('lowerbound') || line.includes('upperbound')) return;
          const cpMatch = line.match(/\bscore\s+cp\s+(-?\d+)/);
          const mateMatch = line.match(/\bscore\s+mate\s+(-?\d+)/);
          const pvMatch = line.match(/\bpv\s+(.+)$/);
          const mpvMatch = line.match(/\bmultipv\s+(\d+)/);
          const depthMatch = line.match(/\bdepth\s+(\d+)/);
          const mpvIndex = mpvMatch ? parseInt(mpvMatch[1], 10) : 1;
          const curDepth = depthMatch ? parseInt(depthMatch[1], 10) : 0;

          let score = 0;
          let isMate = false;
          let mateIn = 0;

          if (cpMatch) score = parseInt(cpMatch[1], 10);
          else if (mateMatch) { isMate = true; mateIn = parseInt(mateMatch[1], 10); }

          const scoreWhite = (turn === 'b') ? -score : score;
          const mateInWhite = (turn === 'b') ? -mateIn : mateIn;
          const winChance = StockfishEngine.cpToWinChance(scoreWhite, isMate, mateInWhite);

          const pv = pvMatch ? pvMatch[1].trim() : '';
          if (!linesByDepth[curDepth]) linesByDepth[curDepth] = {};
          linesByDepth[curDepth][mpvIndex] = {
            depth: curDepth,
            scoreWhite,
            isMate,
            mateInWhite,
            winChance,
            pv,
            bestMove: pv ? pv.split(' ')[0] : null
          };
        }
      };

      const startSearch = () => {
        worker.addEventListener('message', tempHandler);
        if (isPoolWorker) {
          if (!worker._mpv2Set) {
            worker.postMessage('setoption name MultiPV value 2');
            worker._mpv2Set = true;
          }
        } else if (this._reviewMultiPv !== 2) {
          worker.postMessage('setoption name MultiPV value 2');
          this._reviewMultiPv = 2;
        }
        worker.postMessage(`position fen ${fen}`);
        if (maxTimeMs) {
          worker.postMessage(`go depth ${depth} movetime ${maxTimeMs}`);
        } else {
          worker.postMessage(`go depth ${depth}`);
        }

        const timeoutMs = Math.max(1200, (maxTimeMs || 250) * 5);
        safetyTimer = setTimeout(async () => {
          if (resolved) return;
          worker.postMessage('stop');
          await this._ensureWorkerReadyBarrier(worker);
          finish(StockfishEngine._extractBestTwoFromDepths(linesByDepth, null));
        }, timeoutMs);
      };

      // Barrier guarantees no stale info/bestmove leaks from a previously timed-out search
      if (!isPoolWorker && worker._needsDrain) {
        worker._needsDrain = false;
        worker.postMessage('stop');
        this._ensureWorkerReadyBarrier(worker).then(startSearch);
      } else {
        startSearch();
      }
    });
  }

  evaluatePositionAsync(fen, depth = 16, maxTimeMs = 280) {
    return this._evalOnWorker(this.worker, fen, depth, maxTimeMs, false);
  }

  async initReviewPool(size = null) {
    if (this._poolReady && this._poolWorkers.length > 0) return this._poolWorkers;
    if (this._poolInitPromise) return this._poolInitPromise;
    if (typeof Worker === 'undefined') return [];

    const hw = (typeof navigator !== 'undefined' && navigator.hardwareConcurrency) ? navigator.hardwareConcurrency : 4;
    const targetCount = size || Math.min(4, Math.max(2, Math.floor(hw / 2)));

    this._poolInitPromise = (async () => {
      const workers = [];
      const initOne = () => new Promise((resolve) => {
        try {
          const w = new Worker('/engine/stockfish.js');
          let done = false;
          const finish = (ok) => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            w.removeEventListener('message', onMsg);
            if (ok) resolve(w);
            else {
              try { w.terminate(); } catch (_) {}
              resolve(null);
            }
          };
          const timer = setTimeout(() => finish(false), 10000);
          const onMsg = (e) => {
            if (e.data === 'uciok') {
              w.postMessage('setoption name Threads value 1');
              w.postMessage('setoption name Hash value 32');
              w.postMessage('setoption name MultiPV value 2');
              w._mpv2Set = true;
              w.postMessage('isready');
            } else if (e.data === 'readyok') {
              finish(true);
            }
          };
          w.addEventListener('message', onMsg);
          w.onerror = () => finish(false);
          w.postMessage('uci');
        } catch (_) {
          resolve(null);
        }
      });

      const created = await Promise.all(Array.from({ length: targetCount }, () => initOne()));
      for (const w of created) {
        if (w) workers.push(w);
      }
      this._poolWorkers = workers;
      this._poolReady = workers.length > 0;
      return workers;
    })();
    return this._poolInitPromise;
  }

  async evaluateBatchAsync(jobs, isCancelled = null, onProgress = null) {
    const total = jobs.length;
    const results = new Array(total).fill(null);
    let doneCount = 0;

    let pool = [];
    if (typeof Worker !== 'undefined' && total >= 6) {
      pool = await this.initReviewPool();
    }

    if (pool.length >= 2) {
      let nextIdx = 0;
      const runWorkerLoop = async (worker) => {
        while (true) {
          if (isCancelled && isCancelled()) {
            worker.postMessage('stop');
            await this._ensureWorkerReadyBarrier(worker);
            return;
          }
          const idx = nextIdx++;
          if (idx >= total) return;
          const job = jobs[idx];
          results[idx] = await this._evalOnWorker(worker, job.fen, job.depth, job.maxTimeMs, true);
          doneCount++;
          if (onProgress) onProgress(doneCount, total);
        }
      };
      await Promise.all(pool.map(w => runWorkerLoop(w)));
      return results;
    }

    // Single-worker sequential fallback
    for (let i = 0; i < total; i++) {
      if (isCancelled && isCancelled()) return null;
      const job = jobs[i];
      results[i] = await this.evaluatePositionAsync(job.fen, job.depth, job.maxTimeMs);
      doneCount++;
      if (onProgress) onProgress(doneCount, total);
    }
    return results;
  }

  stop() {
    if (this.isAnalyzing) {
      this.sendCommand('stop');
      this.isAnalyzing = false;
    }
  }

  newGame() {
    this.stop();
    this.sendCommand('ucinewgame');
    this.sendCommand('isready');
  }

  destroy() {
    this.stop();
    if (this.worker) {
      try {
        this.worker.terminate();
      } catch (_) {}
      this.worker = null;
    }
    if (this._poolWorkers && this._poolWorkers.length > 0) {
      for (const w of this._poolWorkers) {
        try { w.terminate(); } catch (_) {}
      }
      this._poolWorkers = [];
      this._poolReady = false;
      this._poolInitPromise = null;
    }
    if (this.evalCache) {
      this.evalCache.clear();
    }
  }
}

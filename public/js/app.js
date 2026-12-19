import { Chess } from '../lib/chess.js';
import { StockfishEngine } from './engine.js?v=10.10';
import { ChessBoardUI } from './board.js?v=10.10';
import { chessAudio } from './audio.js?v=10.10';
import { AdvantageChart } from './chart.js?v=10.10';
import { GameReviewManager } from './gameReview.js?v=10.10';

export function formatSanWithSymbol(san, color = 'w') {
  if (!san) return '';
  if (san.startsWith('O-O') || san.startsWith('O-O-O')) return san;

  const pieceChar = san[0];
  const unicodeMap = {
    w: { 'K': '♔', 'Q': '♕', 'R': '♖', 'B': '♗', 'N': '♘' },
    b: { 'K': '♚', 'Q': '♛', 'R': '♜', 'B': '♝', 'N': '♞' }
  };

  const side = (color === 'b' || color === 'black') ? 'b' : 'w';
  if (unicodeMap[side] && unicodeMap[side][pieceChar]) {
    const sym = unicodeMap[side][pieceChar];
    const rest = san.slice(1);
    return `<span class="chess-figurine ${side}"><img src="/assets/pieces/${side}${pieceChar}.svg" class="notation-piece-icon ${side}" alt="${sym}"><span class="figurine-char hidden">${sym}</span></span>${rest}`;
  }
  return san;
}

class ChessTrainerApp {
  constructor() {
    this.chess = new Chess();
    this.engine = new StockfishEngine();
    this.board = null;
    this.overviewChart = new AdvantageChart('reviewOverviewChart');
    this.walkthroughChart = new AdvantageChart('walkthroughChartCanvas');

    this.currentView = 'review-overview'; // 'review-overview', 'review-walkthrough'
    this.currentGame = null;
    this.historyFens = [this.chess.fen()];
    this.currentMoveIndex = 0;
    this.moveReviews = [];
    this.isPlayingAuto = false;
    this.autoPlayInterval = null;
    this.settings = this.loadSettings();
    this.voiceEnabled = this.settings.voiceEnabled;
    this.isRetryMode = false;
    this._retryFailedIndex = null;
    this._retryExpectedBest = null;
    this._sfSessionId = 0;
    this._sfSessionCancelled = false;
    this._sfReviewCache = new Map();

    this.init();
  }

  init() {
    // 1. Initialize Interactive Review Board (supports walkthrough + Retry Mistake + sandbox exploration)
    const container = document.getElementById('boardContainer');
    this.board = new ChessBoardUI(container, {
      orientation: 'white',
      onMoveAttempt: (from, to, promo) => this.handlePlayerMove(from, to, promo),
      onSquareSelect: (sq) => this.handleSquareSelect(sq)
    });

    // 2. Initialize Advantage Charts with click callbacks
    this.overviewChart.init((idx) => {
      this.switchView('review-walkthrough');
      this.jumpToMove(idx);
    });
    this.walkthroughChart.init((idx) => this.jumpToMove(idx));

    // 3. Bind UI Events & Apply Saved Settings
    this.bindEvents();
    this.applySettingsToUI();

    // 4. Initialize Engine & Multi-PV Analysis Callback
    this.engine.onReadyCallback = () => {
      console.log('Stockfish Engine is ready');
    };
    this.engine.onAnalysisCallback = (data) => {
      // During standard Game Review walkthrough, review evaluations are pre-computed & rock-solid.
      // Stockfish callback ONLY operates in interactive Trial Mode to prevent flickering.
      if (!this.isTrialMode || this.trialMoves.length === 0) return;

      const currentFen = this.chess.fen();
      if (this.engine.currentFen !== currentFen) return;

      if (data.pv) {
        this.currentTrialPv = data.pv.split(' ');
      }

      // Smooth evaluation update only at mature depth (>= 12) or checkmate to eliminate flicker
      if (data.depth >= 12 || data.isMate) {
        const score = (data.scoreWhite !== undefined) ? data.scoreWhite : 0;
        const sign = score >= 0 ? '+' : '';
        const evalText = data.isMate ? ((data.mateInWhite > 0 || score > 0) ? '+#M' : '-#M') : `${sign}${(score / 100).toFixed(2)}`;
        const evalTag = document.getElementById('walkthroughEvalPill');
        if (evalTag) {
          evalTag.textContent = evalText;
        }
        this.updateEvalBarDisplay(evalText, data.winChance);

        const lastMove = this.trialMoves[this.trialMoves.length - 1];
        if (lastMove && !lastMove.isBook && lastMove.classification?.type !== 'book') {
          const currWinChance = (data.winChance !== undefined && data.winChance !== null) ? data.winChance : GameReviewManager.calculateWinChance(score);
          const movingSide = lastMove.color || 'w';
          const currWin = (movingSide === 'w') ? currWinChance : (100 - currWinChance);
          const prevWin = lastMove.prevWin || 50;
          const fenBeforeMove = lastMove.prevFen || this.trialBaseFen;
          const isSac = GameReviewManager.isTrueSacrifice(fenBeforeMove, lastMove);
          const winDrop = Math.max(0, prevWin - currWin);
          const isPlayerBest = winDrop <= 1.5;
          const sfClassification = GameReviewManager.classifyMove(prevWin, currWin, isSac, false, false, isPlayerBest);

          if (sfClassification.type !== lastMove.classification?.type) {
            lastMove.classification = sfClassification;
            this.board.setSquareBadge(lastMove.to, sfClassification.icon, sfClassification.colorClass);

            const pillTag = document.getElementById('walkthroughMovePill');
            if (pillTag) {
              if (sfClassification.type === 'brilliant') {
                pillTag.innerHTML = `<span class="badge-tag badge-brilliant">‼</span> ${formatSanWithSymbol(lastMove.san, movingSide)} thiên tài`;
              } else if (sfClassification.type === 'best') {
                pillTag.innerHTML = `<span class="badge-tag badge-best">★</span> ${formatSanWithSymbol(lastMove.san, movingSide)} là nước tốt nhất`;
              } else {
                pillTag.innerHTML = `<span class="badge-tag ${sfClassification.colorClass}">${sfClassification.icon}</span> ${formatSanWithSymbol(lastMove.san, movingSide)} ${sfClassification.label.toLowerCase()}`;
              }
            }
          }
        }
      }
    };

    // 5. Automatically load from URL path (e.g. /game/live/:gameId) or fallback to real Stockfish analysis
    const pathMatch = window.location.pathname.match(/(?:game\/live|analysis\/game\/live)\/(\d+)/);
    if (pathMatch) {
      const gid = pathMatch[1];
      const targetUrl = `https://www.chess.com/game/live/${gid}`;
      const urlInput = document.getElementById('topGameUrlInput');
      if (urlInput) urlInput.value = targetUrl;

      // Clean loading placeholder preventing player metadata flash
      const blackUname = document.getElementById('blackPlayerName');
      const whiteUname = document.getElementById('whitePlayerName');
      const blackElo = document.getElementById('blackEloTag');
      const whiteElo = document.getElementById('whiteEloTag');
      const blackFlag = document.getElementById('blackFlagTag');
      const whiteFlag = document.getElementById('whiteFlagTag');
      const blackTitle = document.getElementById('blackTitleTag');
      const whiteTitle = document.getElementById('whiteTitleTag');
      if (blackUname) blackUname.textContent = 'Đang tải...';
      if (whiteUname) whiteUname.textContent = 'Đang tải...';
      if (blackElo) blackElo.textContent = '';
      if (whiteElo) whiteElo.textContent = '';
      if (blackFlag) blackFlag.style.display = 'none';
      if (whiteFlag) whiteFlag.style.display = 'none';
      if (blackTitle) blackTitle.style.display = 'none';
      if (whiteTitle) whiteTitle.style.display = 'none';

      // Always use real Stockfish analysis — never hardcoded shortcuts
      this.importFromUrl(targetUrl);
    } else {
      // Default: load with real analysis
      this.importFromUrl(`https://www.chess.com/game/live/173033536202`);
    }

    window.addEventListener('popstate', (e) => {
      const gid = e.state?.gameId;
      if (gid) {
        // Always use real Stockfish analysis on navigation
        this.importFromUrl(`https://www.chess.com/game/live/${gid}`);
      }
    });
  }

  bindEvents() {
    // Top Clean URL Search Bar
    const urlInput = document.getElementById('topGameUrlInput');
    const analyzeBtn = document.getElementById('btnTopAnalyze');

    if (analyzeBtn && urlInput) {
      const triggerAnalyze = () => {
        const val = urlInput.value.trim();
        if (val) this.importFromUrl(val);
      };

      analyzeBtn.addEventListener('click', triggerAnalyze);
      urlInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') triggerAnalyze();
      });
      urlInput.addEventListener('paste', () => {
        if (!this.settings?.autoPaste) return;
        setTimeout(() => {
          const val = urlInput.value.trim();
          if (val && (/chess\.com\/.*(?:game\/live|game\/daily|live|daily)|\d{6,}/i.test(val) || /^\[Event\b/i.test(val) || /\b1\.\s*[a-hKQRBNO]/.test(val))) {
            this.importFromUrl(val);
          }
        }, 25);
      });
    }

    // Realtime Chess.com Sync Stream + Live Pull Button
    const btnRealtimeSync = document.getElementById('btnRealtimeSync');
    if (typeof EventSource !== 'undefined') {
      try {
        this._realtimeStream = new EventSource('/api/chesscom/realtime/stream');
        this._realtimeStream.addEventListener('connected', () => {
          btnRealtimeSync?.classList.add('connected');
        });
        this._realtimeStream.addEventListener('heartbeat', () => {
          btnRealtimeSync?.classList.add('connected');
        });
        this._realtimeStream.onerror = () => {
          btnRealtimeSync?.classList.remove('connected');
        };
      } catch (_) {}
    }

    if (btnRealtimeSync) {
      btnRealtimeSync.addEventListener('click', async () => {
        const rawInput = urlInput ? urlInput.value.trim() : '';
        let targetUser = '';
        if (rawInput && /^[a-zA-Z0-9_-]{2,40}$/.test(rawInput)) {
          targetUser = rawInput;
        } else {
          targetUser = this.currentGame?.players?.white?.username || 'hikaru';
          if (!/^[a-zA-Z0-9_-]{2,40}$/.test(targetUser) || targetUser === 'White') {
            targetUser = 'hikaru';
          }
        }

        btnRealtimeSync.disabled = true;
        btnRealtimeSync.classList.add('syncing');
        try {
          const res = await fetch(`/api/chesscom/realtime/latest/${encodeURIComponent(targetUser)}`);
          const payload = await res.json();
          if (!res.ok || !payload.game?.url) {
            throw new Error(payload.error || 'Không thể đồng bộ realtime từ Chess.com');
          }
          if (urlInput) urlInput.value = payload.game.url;
          this.showToast(
            `⚡ Live Chess.com: ${payload.game.white.username} vs ${payload.game.black.username}`,
            'success'
          );
          await this.importFromUrl(payload.game.url);
        } catch (err) {
          this.showToast(`Lỗi Live Sync: ${err.message}`, 'error');
        } finally {
          btnRealtimeSync.disabled = false;
          btnRealtimeSync.classList.remove('syncing');
        }
      });
    }

    // Top Navigation Action Buttons
    const onFlip = (e) => {
      if (e) {
        e.preventDefault();
        e.stopPropagation();
      }
      this.flipBoard();
    };

    document.getElementById('btnFlipBoardOverview')?.addEventListener('click', onFlip);
    document.getElementById('btnFlipBoardWalkthrough')?.addEventListener('click', onFlip);

    // Panel sound icons
    const overviewMute = document.getElementById('btnSoundOverview');
    if (overviewMute) {
      overviewMute.addEventListener('click', () => {
        const nextSound = !chessAudio.enabled;
        this.settings.soundEnabled = nextSound;
        this.saveSettings();
        this.applySettingsToUI();
      });
    }

    const walkthroughMute = document.getElementById('btnSoundWalkthrough');
    if (walkthroughMute) {
      walkthroughMute.addEventListener('click', () => {
        const nextVoice = !this.voiceEnabled;
        this.settings.voiceEnabled = nextVoice;
        this.settings.soundEnabled = nextVoice;
        this.saveSettings();
        this.applySettingsToUI();
        if (this.voiceEnabled) {
          const rev = (this.currentMoveIndex > 0 && this.moveReviews) ? this.moveReviews[this.currentMoveIndex - 1] : null;
          if (rev) this.speakCommentary(`${rev.san}. ${rev.en || rev.vi}`);
          else this.speakCommentary('Voice commentary enabled.');
        } else {
          window.speechSynthesis?.cancel();
        }
      });
    }

    // Settings Modal Triggers & Controls
    document.getElementById('btnSettingsOverview')?.addEventListener('click', () => this.openSettingsModal());
    document.getElementById('btnSettingsWalkthrough')?.addEventListener('click', () => this.openSettingsModal());
    document.getElementById('btnCloseSettingsModal')?.addEventListener('click', () => this.closeSettingsModal());
    const settingsModal = document.getElementById('settingsModal');
    if (settingsModal) {
      settingsModal.addEventListener('click', (e) => {
        if (e.target === settingsModal) this.closeSettingsModal();
      });
    }

    document.querySelectorAll('.theme-swatch-btn[data-board-theme]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const theme = btn.dataset.boardTheme || 'green';
        this.settings.boardTheme = theme;
        this.saveSettings();
        this.applyBoardTheme(theme);
      });
    });

    document.getElementById('selectEngineDepth')?.addEventListener('change', (e) => {
      this.settings.engineDepth = parseInt(e.target.value, 10) || 18;
      this.saveSettings();
      if (this.currentGame?.pgn) {
        this.showToast(`Đang phân tích lại với Stockfish 19 (Depth ${this.settings.engineDepth})...`, 'info', 2800);
        this.startStockfishRefinement(this.currentGame.pgn, this._lastImportMetadata || { players: this.currentGame.players });
      } else {
        this.showToast(`Đã đặt độ sâu Stockfish 19: Depth ${this.settings.engineDepth}`, 'info', 2500);
      }
    });

    const bindSettingToggle = (id, key) => {
      document.getElementById(id)?.addEventListener('change', (e) => {
        this.settings[key] = !!e.target.checked;
        this.saveSettings();
        this.applySettingsToUI();
      });
    };
    bindSettingToggle('toggleSoundEffects', 'soundEnabled');
    bindSettingToggle('toggleCoachVoice', 'voiceEnabled');
    bindSettingToggle('toggleShowArrows', 'showArrows');
    bindSettingToggle('toggleAutoPaste', 'autoPaste');

    document.getElementById('btnCopyPgn')?.addEventListener('click', () => {
      const pgnText = this.currentGame?.pgn || this.chess.pgn();
      if (!pgnText) {
        this.showToast('Chưa có dữ liệu PGN để sao chép.', 'error');
        return;
      }
      this._copyTextToClipboard(pgnText, '✓ Đã sao chép PGN ván đấu vào bộ nhớ tạm!');
    });

    document.getElementById('btnCopyFen')?.addEventListener('click', () => {
      const fenText = this.chess?.fen();
      if (!fenText) return;
      this._copyTextToClipboard(fenText, '✓ Đã sao chép FEN bàn cờ hiện tại!');
    });

    document.getElementById('btnClearSfCache')?.addEventListener('click', () => {
      this._sfReviewCache?.clear();
      try { localStorage.removeItem('deepchess_sf_cache_v4'); } catch {}
      this.showToast('✓ Đã xóa cache phân tích Stockfish 19!', 'success');
    });

    // Clickable Breakdown Table Stats -> Jump directly to matching Mistake / Miss / Blunder / Brilliant move
    document.getElementById('classificationTableBody')?.addEventListener('click', (e) => {
      const cell = e.target.closest('.col-stat.clickable-stat');
      if (!cell || !this.moveReviews?.length) return;
      const targetBadge = cell.dataset.badgeClass;
      const targetSide = cell.dataset.side;
      if (!targetBadge || !targetSide) return;

      const startIdx = (this.currentView === 'review-walkthrough' && this.currentMoveIndex > 0) ? this.currentMoveIndex : 0;
      for (let offset = 1; offset <= this.moveReviews.length; offset++) {
        const idx = (startIdx - 1 + offset) % this.moveReviews.length;
        const rev = this.moveReviews[idx];
        const side = (rev.ply % 2 === 1) ? 'w' : 'b';
        if (rev.badgeClass === targetBadge && side === targetSide) {
          this.switchView('review-walkthrough');
          this.jumpToMove(rev.ply);
          return;
        }
      }
    });

    // Click coach avatar / speech bubble to re-hear commentary
    const coachBubbleEl = document.querySelector('.coach-move-speech-card');
    if (coachBubbleEl) {
      coachBubbleEl.style.cursor = 'pointer';
      coachBubbleEl.title = 'Click to hear coach commentary';
      coachBubbleEl.addEventListener('click', () => {
        const rev = (this.currentMoveIndex > 0 && this.moveReviews) ? this.moveReviews[this.currentMoveIndex - 1] : null;
        if (rev) this.speakCommentary(`${rev.san}. ${rev.en || rev.vi}`);
      });
    }

    // Review Tab Navigation (Overview vs Walkthrough)
    const tabOverview = document.getElementById('tabOverview');
    const tabWalkthrough = document.getElementById('tabWalkthrough');
    if (tabOverview) {
      tabOverview.addEventListener('click', () => {
        this.switchView('review-overview');
      });
    }
    if (tabWalkthrough) {
      tabWalkthrough.addEventListener('click', () => {
        this.switchView('review-walkthrough');
        if (this.currentMoveIndex === 0 && this.historyFens.length > 1) {
          this.jumpToMove(1);
        }
      });
    }

    // "Xem lại" Big Green Button (Screenshots 1 & 2 -> Screenshot 3)
    const btnStartWalkthrough = document.getElementById('btnStartWalkthrough');
    if (btnStartWalkthrough) {
      btnStartWalkthrough.addEventListener('click', () => {
        this.hideGameEndModal();
        this.switchView('review-walkthrough');
        this.jumpToMove(1);
      });
    }

    // End Game Modal Action Buttons (Image 4 Parity)
    document.getElementById('btnCloseGameEndModal')?.addEventListener('click', () => {
      this.hideGameEndModal();
    });

    document.getElementById('btnGameEndReview')?.addEventListener('click', () => {
      this.hideGameEndModal();
      this.switchView('review-walkthrough');
      this.jumpToMove(1);
    });

    // Back button (Screenshot 3 -> Screenshot 1)
    const btnBackToOverview = document.getElementById('btnBackToOverview');
    if (btnBackToOverview) {
      btnBackToOverview.addEventListener('click', () => {
        this.stopAutoPlay();
        this.switchView('review-overview');
      });
    }

    // Walkthrough Next Move Button ("➔ Tiếp theo" - Jumps to Next Key Moment)
    const btnNextMove = document.getElementById('btnNextMove');
    if (btnNextMove) {
      btnNextMove.addEventListener('click', () => {
        const nextIdx = this.getNextKeyMoment(this.currentMoveIndex);
        this.jumpToMove(nextIdx);
      });
    }

    // Walkthrough Explain Button ("💡 Giải thích") - Matches Image 1
    const btnExplainMove = document.getElementById('btnExplainMove');
    if (btnExplainMove) {
      btnExplainMove.addEventListener('click', () => {
        this.startExplanationMode();
      });
    }

    // Explanation Navigation Buttons (Image 1: < > Đồng ý!)
    const btnExplainPrev = document.getElementById('btnExplainPrev');
    if (btnExplainPrev) {
      btnExplainPrev.addEventListener('click', () => {
        this.showExplanationStep(this.explanationStep - 1);
      });
    }

    const btnExplainNext = document.getElementById('btnExplainNext');
    if (btnExplainNext) {
      btnExplainNext.addEventListener('click', () => {
        this.showExplanationStep(this.explanationStep + 1);
      });
    }

    const btnExplainDone = document.getElementById('btnExplainDone');
    if (btnExplainDone) {
      btnExplainDone.addEventListener('click', () => {
        this.exitExplanationMode(true);
      });
    }

    // Best Move Button ("✪ Tốt nhất") - Matches Image 2
    const btnBestMove = document.getElementById('btnBestMove');
    if (btnBestMove) {
      btnBestMove.addEventListener('click', () => {
        this.showBestMoveMode();
      });
    }

    // Retry Mistake Button ("↻ Thử lại") - Chess.com 1:1 Parity
    document.getElementById('btnRetryMove')?.addEventListener('click', () => this.startRetryMode());

    // Trial Mode Return Main Line Button ("▶ Quay lại") - Matches Image 2
    const btnReturnMainLine = document.getElementById('btnReturnMainLine');
    if (btnReturnMainLine) {
      btnReturnMainLine.addEventListener('click', () => this.returnFromTrialMode());
    }

    // Highlights Button ("← Những điểm nổi bật" - Screenshot 2, 3, 5)
    const btnHighlights = document.getElementById('btnHighlights');
    if (btnHighlights) {
      btnHighlights.addEventListener('click', () => {
        this.stopAutoPlay();
        const prevKey = this.getPrevKeyMoment(this.currentMoveIndex);
        if (prevKey > 0) {
          this.jumpToMove(prevKey);
        } else {
          const lastKey = this.getPrevKeyMoment(this.historyFens.length);
          if (lastKey > 0) this.jumpToMove(lastKey);
          else this.jumpToMove(1);
        }
      });
    }

    // New 5 Min Game Button ("5 phút mới" - Screenshot 2, 3, 5)
    const btnNewGame5Min = document.getElementById('btnNewGame5Min');
    if (btnNewGame5Min) {
      btnNewGame5Min.addEventListener('click', () => {
        this.stopAutoPlay();
        this.jumpToMove(0);
      });
    }

    // Playback Buttons
    document.getElementById('btnPlayStart').addEventListener('click', () => {
      this.stopAutoPlay();
      this.jumpToMove(0);
    });
    document.getElementById('btnPlayPrev').addEventListener('click', () => {
      this.stopAutoPlay();
      if (this.currentMoveIndex > 0) this.jumpToMove(this.currentMoveIndex - 1);
    });
    document.getElementById('btnPlayNext').addEventListener('click', () => {
      this.stopAutoPlay();
      if (this.currentMoveIndex < this.historyFens.length - 1) this.jumpToMove(this.currentMoveIndex + 1);
    });
    document.getElementById('btnPlayEnd').addEventListener('click', () => {
      this.stopAutoPlay();
      this.jumpToMove(this.historyFens.length - 1);
    });

    // Auto Play Button (▶ / ⏸)
    const playAutoBtn = document.getElementById('btnPlayAuto');
    if (playAutoBtn) {
      playAutoBtn.addEventListener('click', () => this.toggleAutoPlay());
    }

    // End of game buttons (Screenshot 4)
    const btnShare = document.getElementById('btnShareGame');
    if (btnShare) {
      btnShare.addEventListener('click', () => {
        const gameId = this.currentGame?.gameId || '184609437048';
        const shareUrl = `${window.location.origin}/game/live/${gameId}`;
        this._copyTextToClipboard(shareUrl, '✓ Đã sao chép liên kết phân tích vào bộ nhớ tạm!');
      });
    }

    // Keyboard shortcuts (Chess.com 1:1 Parity: Arrow keys, Space, X, R, Esc)
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        this.closeSettingsModal();
        this.hideGameEndModal();
        return;
      }
      if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT')) return;
      if (e.key === 'x' || e.key === 'X') {
        this.flipBoard();
      } else if ((e.key === 'r' || e.key === 'R') && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const btnRetry = document.getElementById('btnRetryMove');
        if (btnRetry && !btnRetry.classList.contains('hidden')) {
          e.preventDefault();
          this.startRetryMode();
        }
      } else if (e.key === 'ArrowLeft' || e.key === 'j') {
        e.preventDefault();
        this.stopAutoPlay();
        if (this.currentMoveIndex > 0) this.jumpToMove(this.currentMoveIndex - 1);
      } else if (e.key === 'ArrowRight' || e.key === 'k') {
        e.preventDefault();
        this.stopAutoPlay();
        if (this.currentMoveIndex < this.historyFens.length - 1) this.jumpToMove(this.currentMoveIndex + 1);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        this.stopAutoPlay();
        this.jumpToMove(0);
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        this.stopAutoPlay();
        this.jumpToMove(this.historyFens.length - 1);
      } else if (e.key === ' ' || e.code === 'Space') {
        e.preventDefault();
        this.toggleAutoPlay();
      }
    });
  }

  isKeyMoment(moveIndex) {
    if (moveIndex <= 0 || !this.moveReviews || moveIndex > this.moveReviews.length) return false;
    const rev = this.moveReviews[moveIndex - 1];
    if (!rev) return false;
    const keyClasses = ['badge-blunder', 'badge-mistake', 'badge-miss', 'badge-inaccuracy', 'badge-great', 'badge-brilliant'];
    return keyClasses.includes(rev.badgeClass) || !!rev.isFork;
  }

  getNextKeyMoment(fromIndex) {
    if (!this.moveReviews) return fromIndex + 1;
    for (let i = fromIndex + 1; i <= this.moveReviews.length; i++) {
      if (this.isKeyMoment(i)) return i;
    }
    return Math.min(this.historyFens.length - 1, fromIndex + 1);
  }

  getPrevKeyMoment(fromIndex) {
    if (!this.moveReviews) return Math.max(0, fromIndex - 1);
    for (let i = fromIndex - 1; i >= 1; i--) {
      if (this.isKeyMoment(i)) return i;
    }
    return 0;
  }

  showToast(message, type = 'info', duration = 3200) {
    let container = document.getElementById('toastContainer');
    if (!container) {
      container = document.createElement('div');
      container.id = 'toastContainer';
      container.className = 'toast-container';
      document.body.appendChild(container);
    }
    const toast = document.createElement('div');
    toast.className = `toast-item toast-${type}`;
    const icon = type === 'success' ? '✓' : (type === 'error' ? '⚠️' : 'ℹ️');
    const iconColor = type === 'success' ? '#81b64c' : (type === 'error' ? '#fa412d' : '#888888');
    toast.innerHTML = `<span class="toast-icon" style="color: ${iconColor}; font-weight: bold;">${icon}</span><span class="toast-msg">${message}</span>`;
    container.appendChild(toast);

    setTimeout(() => {
      toast.classList.add('fade-out');
      setTimeout(() => toast.remove(), 320);
    }, duration);
  }

  speakCommentary(text) {
    if (!this.voiceEnabled || typeof window === 'undefined' || !window.speechSynthesis) return;
    try {
      window.speechSynthesis.cancel();
      const clean = text.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
      if (!clean) return;
      const utterance = new SpeechSynthesisUtterance(clean);
      utterance.rate = 1.0;
      utterance.pitch = 1.0;
      utterance.lang = 'en-US';
      const voices = window.speechSynthesis.getVoices();
      const enVoice = voices.find(v => v.lang.startsWith('en') && (
        v.name.includes('David') ||
        v.name.includes('Guy') ||
        v.name.includes('Natural') ||
        v.name.includes('Google US English') ||
        v.name.includes('Zira') ||
        v.lang === 'en-US'
      )) || voices.find(v => v.lang.startsWith('en'));
      if (enVoice) {
        utterance.voice = enVoice;
      }
      window.speechSynthesis.speak(utterance);
    } catch (e) {
      console.warn('Speech error:', e);
    }
  }

  toggleAutoPlay() {
    if (this.isPlayingAuto) {
      this.stopAutoPlay();
    } else {
      this.startAutoPlay();
    }
  }

  startAutoPlay() {
    this.isPlayingAuto = true;
    const btn = document.getElementById('btnPlayAuto');
    if (btn) {
      btn.textContent = '⏸';
      btn.classList.add('playing');
    }
    if (this.currentMoveIndex >= this.historyFens.length - 1) {
      this.jumpToMove(0);
    }
    this.autoPlayInterval = setInterval(() => {
      if (this.currentMoveIndex < this.historyFens.length - 1) {
        this.jumpToMove(this.currentMoveIndex + 1);
      } else {
        this.stopAutoPlay();
      }
    }, 1200);
  }

  stopAutoPlay() {
    this.isPlayingAuto = false;
    if (this.autoPlayInterval) {
      clearInterval(this.autoPlayInterval);
      this.autoPlayInterval = null;
    }
    const btn = document.getElementById('btnPlayAuto');
    if (btn) {
      btn.textContent = '▶';
      btn.classList.remove('playing');
    }
  }

  switchView(viewName) {
    this.currentView = viewName;
    const overviewEl = document.getElementById('reviewOverviewView');
    const walkthroughEl = document.getElementById('reviewWalkthroughView');
    const tabOverview = document.getElementById('tabOverview');
    const tabWalkthrough = document.getElementById('tabWalkthrough');

    if (overviewEl) overviewEl.classList.add('hidden');
    if (walkthroughEl) walkthroughEl.classList.add('hidden');

    if (viewName === 'review-overview') {
      if (overviewEl) overviewEl.classList.remove('hidden');
      if (tabOverview) tabOverview.classList.add('active');
      if (tabWalkthrough) tabWalkthrough.classList.remove('active');
      setTimeout(() => this.overviewChart.draw(-1), 20);
    } else if (viewName === 'review-walkthrough') {
      if (walkthroughEl) walkthroughEl.classList.remove('hidden');
      if (tabWalkthrough) tabWalkthrough.classList.add('active');
      if (tabOverview) tabOverview.classList.remove('active');
      setTimeout(() => this.walkthroughChart.draw(this.currentMoveIndex), 20);
    }
  }

  getFlagHtml(countryOrCode) {
    if (!countryOrCode) return '';
    const codeMap = {
      'norway': 'no', 'no': 'no', '🇳🇴': 'no',
      'ukraine': 'ua', 'ua': 'ua', '🇺🇦': 'ua',
      'bulgaria': 'bg', 'bg': 'bg', '🇧🇬': 'bg',
      'united states': 'us', 'usa': 'us', 'us': 'us', '🇺🇸': 'us',
      'vietnam': 'vn', 'vn': 'vn', '🇻🇳': 'vn',
      'russia': 'ru', 'ru': 'ru', '🇷🇺': 'ru',
      'india': 'in', 'in': 'in', '🇮🇳': 'in',
      'germany': 'de', 'de': 'de', '🇩🇪': 'de',
      'france': 'fr', 'fr': 'fr', '🇫🇷': 'fr',
      'china': 'cn', 'cn': 'cn', '🇨🇳': 'cn',
      'spain': 'es', 'es': 'es', '🇪🇸': 'es',
      'brazil': 'br', 'br': 'br', '🇧🇷': 'br',
      'canada': 'ca', 'ca': 'ca', '🇨🇦': 'ca',
      'united kingdom': 'gb', 'gb': 'gb', 'england': 'gb', '🇬🇧': 'gb',
      'poland': 'pl', 'pl': 'pl', '🇵🇱': 'pl',
      'italy': 'it', 'it': 'it', '🇮🇹': 'it',
      'netherlands': 'nl', 'nl': 'nl', '🇳🇱': 'nl',
      'sweden': 'se', 'se': 'se', '🇸🇪': 'se',
      'armenia': 'am', 'am': 'am', '🇦🇲': 'am',
      'uzbekistan': 'uz', 'uz': 'uz', '🇺🇿': 'uz',
      'azerbaijan': 'az', 'az': 'az', '🇦🇿': 'az',
      'israel': 'il', 'il': 'il', '🇮🇱': 'il',
      'kazakhstan': 'kz', 'kz': 'kz', '🇰🇿': 'kz',
      'turkey': 'tr', 'tr': 'tr', '🇹🇷': 'tr',
      'hungary': 'hu', 'hu': 'hu', '🇭🇺': 'hu',
      'romania': 'ro', 'ro': 'ro', '🇷🇴': 'ro',
      'czechia': 'cz', 'cz': 'cz', '🇨🇿': 'cz',
      'argentina': 'ar', 'ar': 'ar', '🇦🇷': 'ar',
      'cuba': 'cu', 'cu': 'cu', '🇨🇺': 'cu',
      'serbia': 'rs', 'rs': 'rs', '🇷🇸': 'rs',
      'philippines': 'ph', 'ph': 'ph', '🇵🇭': 'ph',
      'indonesia': 'id', 'id': 'id', '🇮🇩': 'id',
      'georgia': 'ge', 'ge': 'ge', '🇬🇪': 'ge',
      'greece': 'gr', 'gr': 'gr', '🇬🇷': 'gr',
      'croatia': 'hr', 'hr': 'hr', '🇭🇷': 'hr',
      'austria': 'at', 'at': 'at', '🇦🇹': 'at',
      'switzerland': 'ch', 'ch': 'ch', '🇨🇭': 'ch',
      'belgium': 'be', 'be': 'be', '🇧🇪': 'be',
      'denmark': 'dk', 'dk': 'dk', '🇩🇰': 'dk',
      'finland': 'fi', 'fi': 'fi', '🇫🇮': 'fi',
      'portugal': 'pt', 'pt': 'pt', '🇵🇹': 'pt',
      'mexico': 'mx', 'mx': 'mx', '🇲🇽': 'mx',
      'colombia': 'co', 'co': 'co', '🇨🇴': 'co',
      'chile': 'cl', 'cl': 'cl', '🇨🇱': 'cl',
      'peru': 'pe', 'pe': 'pe', '🇵🇪': 'pe',
      'egypt': 'eg', 'eg': 'eg', '🇪🇬': 'eg',
      'south africa': 'za', 'za': 'za', '🇿🇦': 'za',
      'australia': 'au', 'au': 'au', '🇦🇺': 'au',
      'new zealand': 'nz', 'nz': 'nz', '🇳🇿': 'nz',
      'singapore': 'sg', 'sg': 'sg', '🇸🇬': 'sg',
      'malaysia': 'my', 'my': 'my', '🇲🇾': 'my',
      'thailand': 'th', 'th': 'th', '🇹🇭': 'th',
      'japan': 'jp', 'jp': 'jp', '🇯🇵': 'jp',
      'south korea': 'kr', 'korea': 'kr', 'kr': 'kr', '🇰🇷': 'kr',
      'mongolia': 'mn', 'mn': 'mn', '🇲🇳': 'mn',
      'belarus': 'by', 'by': 'by', '🇧🇾': 'by'
    };
    const key = String(countryOrCode).toLowerCase().trim();
    const iso = codeMap[key] || (key.length === 2 ? key : 'un');
    const upper = (iso === 'un' && key.length === 2) ? key.toUpperCase() : iso.toUpperCase();
    const inlineSvgs = {
      no: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 22 16" width="18" height="13" class="country-flag-img"><rect width="22" height="16" fill="#ba0c2f"/><rect x="6" width="4" height="16" fill="#ffffff"/><rect y="6" width="22" height="4" fill="#ffffff"/><rect x="7" width="2" height="16" fill="#00205b"/><rect y="7" width="22" height="2" fill="#00205b"/></svg>`,
      ua: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 22 16" width="18" height="13" class="country-flag-img"><rect width="22" height="8" fill="#0057b7"/><rect y="8" width="22" height="8" fill="#ffd700"/></svg>`,
      ru: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 22 16" width="18" height="13" class="country-flag-img"><rect width="22" height="5.33" fill="#ffffff"/><rect y="5.33" width="22" height="5.33" fill="#0039a6"/><rect y="10.66" width="22" height="5.33" fill="#d52b1e"/></svg>`,
      vn: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 22 16" width="18" height="13" class="country-flag-img"><rect width="22" height="16" fill="#da251d"/><polygon points="11,2.8 12.8,8.2 18.5,8.2 13.9,11.5 15.6,16.8 11,13.5 6.4,16.8 8.1,11.5 3.5,8.2 9.2,8.2" fill="#ffff00"/></svg>`,
      us: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 22 16" width="18" height="13" class="country-flag-img"><rect width="22" height="16" fill="#b22234"/><rect y="1.23" width="22" height="1.23" fill="#fff"/><rect y="3.69" width="22" height="1.23" fill="#fff"/><rect y="6.15" width="22" height="1.23" fill="#fff"/><rect y="8.61" width="22" height="1.23" fill="#fff"/><rect y="11.07" width="22" height="1.23" fill="#fff"/><rect y="13.53" width="22" height="1.23" fill="#fff"/><rect width="8.8" height="8.61" fill="#3c3b6e"/></svg>`,
      bg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 22 16" width="18" height="13" class="country-flag-img"><rect width="22" height="5.33" fill="#ffffff"/><rect y="5.33" width="22" height="5.33" fill="#00966e"/><rect y="10.66" width="22" height="5.33" fill="#d62612"/></svg>`,
      by: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 22 16" width="18" height="13" class="country-flag-img"><rect width="22" height="10.66" fill="#c8313a"/><rect y="10.66" width="22" height="5.34" fill="#4aa658"/><rect width="3.5" height="16" fill="#ffffff"/><path d="M1.75,0 L3.5,2 L1.75,4 L0,2 Z M1.75,4 L3.5,6 L1.75,8 L0,6 Z M1.75,8 L3.5,10 L1.75,12 L0,10 Z M1.75,12 L3.5,14 L1.75,16 L0,14 Z" fill="#c8313a"/></svg>`
    };
    const flagSvg = inlineSvgs[iso] || `<img src="/assets/flags/${iso}.svg" class="country-flag-img" alt="${upper}" onerror="if(!this.dataset.retried){this.dataset.retried=1;this.src='/assets/flags/${iso}.png';}else if(this.dataset.retried==1){this.dataset.retried=2;this.src='/api/proxy-image?url='+encodeURIComponent('https://flagcdn.com/w40/${iso}.png');}else{this.style.display='none';}">`;
    return `<span class="player-country-badge">${flagSvg}<span class="country-code-text">${upper}</span></span>`;
  }

  getSafeAvatarUrl(url, username) {
    if (username === 'MagnusCarlsen') return '/assets/avatars/magnus.jpg';
    if (username === 'Witty_Alien') return '/assets/avatars/alien.png';
    // Fallback to official silhouette if URL is missing or points to the known solid-black placeholder WebP
    if (!url || url.includes('34145346.088fe903.100x100o.09ab6d51e1c4.webp')) {
      return '/assets/default-user.svg';
    }
    if (url.startsWith('http://') || url.startsWith('https://')) {
      return `/api/proxy-image?url=${encodeURIComponent(url)}`;
    }
    return url;
  }

  updatePlayerCardDisplay() {
    if (!this.currentGame) return;
    const isFlipped = (this.board && this.board.orientation === 'black');
    const w = this.currentGame.players.white;
    const b = this.currentGame.players.black;

    const topPlayer = isFlipped ? w : b;
    const bottomPlayer = isFlipped ? b : w;

    const setupCard = (prefix, player) => {
      const nameEl = document.getElementById(`${prefix}PlayerName`);
      const eloEl = document.getElementById(`${prefix}EloTag`);
      const titleEl = document.getElementById(`${prefix}TitleTag`);
      const avatarEl = document.getElementById(`${prefix}AvatarImg`);
      const flagEl = document.getElementById(`${prefix}FlagTag`);
      const diamondEl = document.getElementById(`${prefix}DiamondTag`);

      if (nameEl) nameEl.textContent = player.username;
      if (eloEl) {
        let eloText = player.rating ? `(${player.rating})` : '';
        if (player.ratingDiff !== undefined && player.ratingDiff !== '') {
          const diffNum = parseInt(player.ratingDiff, 10);
          if (!isNaN(diffNum)) {
            const diffClass = diffNum > 0 ? 'diff-pos' : (diffNum < 0 ? 'diff-neg' : '');
            const diffSign = diffNum > 0 ? '+' : '';
            eloText += ` <span class="rating-diff ${diffClass}">${diffSign}${diffNum}</span>`;
          }
        }
        eloEl.innerHTML = eloText;
      }

      if (titleEl) {
        if (player.title && player.title.trim()) {
          titleEl.textContent = player.title;
          titleEl.style.display = 'inline-block';
          titleEl.className = 'chess-title-tag ' + (player.title.toLowerCase() === 'gm' ? 'gm' : 'cm');
        } else {
          titleEl.textContent = '';
          titleEl.style.display = 'none';
        }
      }

      if (avatarEl) {
        avatarEl.src = this.getSafeAvatarUrl(player.avatarUrl, player.username);
        avatarEl.onerror = () => { avatarEl.src = '/assets/default-user.svg'; };
      }

      if (flagEl) {
        const flagHtml = this.getFlagHtml(player.countryName || player.countryCode || player.flag);
        flagEl.innerHTML = flagHtml;
        flagEl.style.display = 'inline-block';
      }

      if (diamondEl) {
        diamondEl.style.display = (player.membershipCode === 'diamond' || player.diamond) ? 'inline' : 'none';
      }
    };

    setupCard('black', topPlayer);
    setupCard('white', bottomPlayer);

    this.updateCapturedPieces();

    const initClk = this.getInitialClock();
    const rev = (this.currentMoveIndex > 0 && this.moveReviews) ? this.moveReviews[this.currentMoveIndex - 1] : null;
    const wClk = rev ? (rev.wClk || initClk) : initClk;
    const bClk = rev ? (rev.bClk || initClk) : initClk;
    const topClockEl = document.getElementById('blackClockTime');
    const bottomClockEl = document.getElementById('whiteClockTime');
    const topClockBox = topClockEl ? topClockEl.closest('.player-clock-box') : null;
    const bottomClockBox = bottomClockEl ? bottomClockEl.closest('.player-clock-box') : null;

    const topClkVal = isFlipped ? wClk : bClk;
    const bottomClkVal = isFlipped ? bClk : wClk;

    if (topClockEl) topClockEl.textContent = topClkVal;
    if (bottomClockEl) bottomClockEl.textContent = bottomClkVal;

    if (topClockBox) {
      if (topClkVal.includes('⊝')) {
        topClockBox.classList.add('timeout-state');
      } else {
        topClockBox.classList.remove('timeout-state');
      }
    }
    if (bottomClockBox) {
      if (bottomClkVal.includes('⊝')) {
        bottomClockBox.classList.add('timeout-state');
      } else {
        bottomClockBox.classList.remove('timeout-state');
      }
    }

    this.updateEvalBarDisplay();
  }

  getInitialClock() {
    if (this.currentGame?.initialClock) return this.currentGame.initialClock;
    if (this.moveReviews && this.moveReviews.length > 0 && this.moveReviews[0].wClk) {
      return this.moveReviews[0].wClk;
    }
    return '5:00';
  }

  flipBoard() {
    if (!this.board) return;
    this.board.flip();
    this.updatePlayerCardDisplay();
  }

  updateEvalBarDisplay(evalText = null, winChance = null) {
    const evalFill = document.getElementById('evalFill');
    const evalTop = document.getElementById('evalScoreTop');
    const evalBottom = document.getElementById('evalScoreBottom');
    if (!evalFill) return;

    if (evalText === null) {
      if (this.currentMoveIndex > 0 && this.moveReviews && this.moveReviews[this.currentMoveIndex - 1]) {
        const rev = this.moveReviews[this.currentMoveIndex - 1];
        evalText = rev.eval;
        winChance = rev.winChance;
      } else {
        evalText = '0.0';
        winChance = 50;
      }
    }

    const isFlipped = (this.board && this.board.orientation === 'black');
    if (isFlipped) {
      evalFill.style.bottom = 'auto';
      evalFill.style.top = '0';
    } else {
      evalFill.style.top = 'auto';
      evalFill.style.bottom = '0';
    }

    let isWhiteAdv = false;
    let isBlackAdv = false;
    let displayScore = '0.0';
    const isMate = !!(evalText && evalText.includes('M'));

    if (isMate) {
      const isWhiteMate = !evalText.startsWith('-');
      isWhiteAdv = isWhiteMate;
      isBlackAdv = !isWhiteMate;
      displayScore = evalText.replace(/^[+-]?#?/, '') || 'M';
    } else {
      const rawVal = parseFloat(evalText) || 0;
      displayScore = Math.abs(rawVal).toFixed(1);
      isWhiteAdv = (!evalText?.startsWith('-') && rawVal > 0);
      isBlackAdv = (evalText?.startsWith('-') && rawVal !== 0);
    }

    const parsedWin = parseFloat(winChance);
    const safeWinChance = Number.isFinite(parsedWin) ? parsedWin : 50;
    const clampedHeight = isMate
      ? (isWhiteAdv ? 100 : 0)
      : Math.max(5, Math.min(95, safeWinChance));
    evalFill.style.height = `${clampedHeight}%`;

    // Advantage label is placed on the side of the player with the advantage
    // If board is normal (White at bottom): White advantage -> Bottom label; Black advantage -> Top label
    // If board is flipped (White at top): White advantage -> Top label; Black advantage -> Bottom label
    const showTop = isFlipped ? isWhiteAdv : isBlackAdv;

    if (displayScore === '0.0') {
      if (evalBottom) { evalBottom.textContent = '0.0'; evalBottom.classList.remove('hidden'); }
      if (evalTop) evalTop.classList.add('hidden');
    } else if (showTop) {
      if (evalTop) { evalTop.textContent = displayScore; evalTop.classList.remove('hidden'); }
      if (evalBottom) evalBottom.classList.add('hidden');
    } else {
      if (evalBottom) { evalBottom.textContent = displayScore; evalBottom.classList.remove('hidden'); }
      if (evalTop) evalTop.classList.add('hidden');
    }
  }

  loadGame(gameData) {
    this.stopAutoPlay();
    if (this.isTrialMode) {
      this.exitTrialMode();
    }
    this.currentGame = gameData;

    // Keep top URL search input synchronized with current game
    const topUrlInput = document.getElementById('topGameUrlInput');
    if (topUrlInput && gameData.gameId) {
      topUrlInput.value = `https://www.chess.com/game/live/${gameData.gameId}`;
    }

    // Determine board perspective from URL (?username=...)
    let targetUser = '';
    if (gameData.url) {
      try {
        const u = new URL(gameData.url, 'http://localhost');
        targetUser = (u.searchParams.get('username') || '').toLowerCase();
      } catch (e) {}
    }

    const isBlackPerspective = targetUser && (gameData.players.black.username.toLowerCase() === targetUser);
    this.board.setOrientation(isBlackPerspective ? 'black' : 'white');

    if (gameData && gameData.gameId) {
      const targetPath = `/game/live/${gameData.gameId}`;
      if (window.location.pathname !== targetPath) {
        window.history.pushState({ gameId: gameData.gameId }, '', targetPath);
      }
    }

    const w = gameData.players.white;
    const b = gameData.players.black;

    // Set authentic Chess.com tab title
    if (w && b) {
      const wRating = w.rating ? `(${w.rating})` : '';
      const bRating = b.rating ? `(${b.rating})` : '';
      document.title = `${w.username} ${wRating} vs. ${b.username} ${bRating} — Xem lại ván đấu — Chess.com`;
    }

    // Populate Player Info Cards according to orientation
    this.updatePlayerCardDisplay();

    // Overview Avatars, Winner Highlight & Accuracy Badges
    const oWhiteAv = document.getElementById('overviewWhiteAvatar');
    const oBlackAv = document.getElementById('overviewBlackAvatar');
    const resultHeader = gameData.headers?.Result || '';
    const whiteWon = resultHeader === '1-0' || w.result === 'win';
    const blackWon = resultHeader === '0-1' || b.result === 'win';
    if (oWhiteAv) {
      oWhiteAv.src = this.getSafeAvatarUrl(w.avatarUrl, w.username);
      oWhiteAv.onerror = () => { oWhiteAv.src = '/assets/default-user.svg'; };
      oWhiteAv.classList.toggle('green-border', whiteWon);
    }
    if (oBlackAv) {
      oBlackAv.src = this.getSafeAvatarUrl(b.avatarUrl, b.username);
      oBlackAv.onerror = () => { oBlackAv.src = '/assets/default-user-black.svg'; };
      oBlackAv.classList.toggle('green-border', blackWon);
    }
    document.getElementById('overviewWhiteName').textContent = w.username;
    document.getElementById('overviewBlackName').textContent = b.username;

    document.getElementById('overviewWhiteAcc').textContent = gameData.accuracy.white;
    document.getElementById('overviewBlackAcc').textContent = gameData.accuracy.black;

    // Estimated Elo / Performance Rating (Screenshot 1: 3450 vs 2550)
    const perfWhite = document.getElementById('perfWhiteRating');
    const perfBlack = document.getElementById('perfBlackRating');
    if (perfWhite) perfWhite.textContent = (gameData.performanceRating && gameData.performanceRating.white) ? gameData.performanceRating.white : (w.rating || '—');
    if (perfBlack) perfBlack.textContent = (gameData.performanceRating && gameData.performanceRating.black) ? gameData.performanceRating.black : (b.rating || '—');

    // Coach summary text (Clean, single-language, professional Chess.com format)
    const summary = gameData.summaryVi || gameData.summaryEn || 'Hãy cùng xem lại chi tiết ván đấu này.';
    document.getElementById('coachSummaryText').innerHTML = `
      <p class="coach-speech-main">${summary}</p>
    `;

    // 2. Breakdown counts & 3. Phase evaluations
    this._renderBreakdownTable(gameData.breakdown);
    this._renderPhaseTable(gameData.phases);

    // 4. Parse PGN and build move timeline
    this.chess.loadPgn(gameData.pgn);
    const moves = this.chess.history({ verbose: true });
    this.gameMoves = moves;

    // FIX: Extract starting FEN from PGN headers (handles [FEN][SetUp] custom positions)
    // Both this.chess and tempChess must start from the same position
    const pgHeaders = this.chess.header();
    const pgStartFen = pgHeaders['FEN'] || null;
    const tempChess = pgStartFen ? new Chess(pgStartFen) : new Chess();
    this.historyFens = [tempChess.fen()];
    this.moveReviews = [];
    const chartEvalPoints = [{ winChance: 50, color: '#81b64c', showDot: false, label: 'Bắt đầu', evalText: '0.0' }];

    moves.forEach((m, idx) => {
      const ply = idx + 1;
      const commentary = (gameData.moveCommentaries && gameData.moveCommentaries[ply]) || {
        badge: '✓',
        badgeClass: 'badge-good',
        eval: '+0.10',
        winChance: 50,
        wClk: '4:50',
        bClk: '4:50',
        vi: 'Nước đi an toàn và hợp lý.',
        en: 'A solid, sensible move.'
      };

      // Authentic Chess.com Single/Dual Arrow System (Zero visual clutter)
      let moveArrows = commentary.arrows;
      if (!moveArrows || moveArrows.length === 0) {
        moveArrows = [];
        if (['badge-blunder', 'badge-mistake', 'badge-miss', 'badge-inaccuracy'].includes(commentary.badgeClass)) {
          // In Chess.com, mistakes show the best move that should have been played
          if (commentary.bestMove && (commentary.bestMove.from !== m.from || commentary.bestMove.to !== m.to)) {
            moveArrows.push({ from: commentary.bestMove.from, to: commentary.bestMove.to, color: '#81b64c', opacity: 0.95 });
          } else {
            moveArrows.push({ from: m.from, to: m.to, color: '#ef4444', opacity: 0.9 });
          }
          if (commentary.threat) {
            moveArrows.push({ from: commentary.threat.from, to: commentary.threat.to, color: '#f59e0b', opacity: 0.9 });
          }
        } else if (commentary.badgeClass === 'badge-brilliant') {
          moveArrows.push({ from: m.from, to: m.to, color: '#06b6d4', opacity: 0.95 });
        }
      }

      // FIX: Use SAN string for move replay (never raw verbose object) to prevent
      // "Invalid move" errors when chess instance position is out of sync
      try {
        tempChess.move(m.san);
      } catch (e) {
        console.warn('[loadGame] tempChess.move failed at', m.san, ':', e.message);
      }
      this.historyFens.push(tempChess.fen());

      const colorMap = {
        'badge-book': '#c29b68',
        'badge-brilliant': '#06b6d4',
        'badge-great': '#38bdf8',
        'badge-interesting': '#a855f7',
        'badge-best': '#81b64c',
        'badge-good': '#81b64c',
        'badge-solid': '#81b64c',
        'badge-inaccuracy': '#eab308',
        'badge-mistake': '#f97316',
        'badge-miss': '#ef4444',
        'badge-blunder': '#dc2626'
      };

      const notableClasses = new Set([
        'badge-brilliant', 'badge-great', 'badge-interesting',
        'badge-inaccuracy', 'badge-mistake', 'badge-miss', 'badge-blunder'
      ]);

      this.moveReviews.push({
        ply,
        san: m.san,
        from: m.from,
        to: m.to,
        badge: commentary.badge,
        badgeClass: commentary.badgeClass,
        eval: commentary.eval,
        winChance: commentary.winChance,
        wClk: commentary.wClk || '5:00',
        bClk: commentary.bClk || '5:00',
        timeSpent: commentary.timeSpent || '',
        vi: commentary.vi,
        en: commentary.en,
        bestMove: commentary.bestMove,
        threat: commentary.threat,
        arrows: moveArrows,
        continuation: commentary.continuation || (commentary.bestMove ? [commentary.bestMove.san] : [m.san]),
        isFork: commentary.isFork,
        forkFrom: commentary.forkFrom,
        forkTo1: commentary.forkTo1,
        forkTo2: commentary.forkTo2,
        resignedSquare: commentary.resignedSquare,
        winnerKingSquare: commentary.winnerKingSquare
      });

      const moveLabel = `${Math.ceil(ply / 2)}${ply % 2 === 1 ? '.' : '...'} ${m.san}`;
      chartEvalPoints.push({
        winChance: commentary.winChance,
        color: colorMap[commentary.badgeClass] || '#81b64c',
        showDot: notableClasses.has(commentary.badgeClass),
        label: moveLabel,
        evalText: commentary.eval || '0.0'
      });
    });

    // 5. Update Charts
    this.overviewChart.setData(chartEvalPoints);
    this.walkthroughChart.setData(chartEvalPoints);

    // 6. Render 2-Column Move Table in Walkthrough View (Screenshot 3 & 4)
    this.renderWalkthroughMoveTable(moves);

    // 7. Start at initial position
    this.jumpToMove(0);
    this.switchView('review-overview');
  }

  _renderBreakdownTable(breakdown) {
    const statsTableBody = document.getElementById('classificationTableBody');
    if (!statsTableBody || !breakdown) return;
    statsTableBody.innerHTML = breakdown.map(item => {
      const countW = parseInt(item.w, 10) || 0;
      const countB = parseInt(item.b, 10) || 0;
      const zeroW = countW === 0 ? 'zero-stat' : '';
      const zeroB = countB === 0 ? 'zero-stat' : '';
      const clickW = countW > 0 ? 'clickable-stat' : '';
      const clickB = countB > 0 ? 'clickable-stat' : '';
      const titleW = countW > 0 ? `title="Nhấn để chuyển tới nước ${item.label} của Trắng"` : '';
      const titleB = countB > 0 ? `title="Nhấn để chuyển tới nước ${item.label} của Đen"` : '';
      return `
        <tr class="breakdown-row">
          <td class="col-label">${item.label}</td>
          <td class="col-stat col-stat-w ${item.colorClass}-text ${zeroW} ${clickW}" data-badge-class="${item.colorClass}" data-side="w" ${titleW}>${item.w}</td>
          <td class="col-badge"><span class="badge-icon ${item.colorClass}">${item.icon}</span></td>
          <td class="col-stat col-stat-b ${item.colorClass}-text ${zeroB} ${clickB}" data-badge-class="${item.colorClass}" data-side="b" ${titleB}>${item.b}</td>
        </tr>
      `;
    }).join('');
  }

  _renderPhaseTable(phases) {
    const phaseTableBody = document.getElementById('phaseTableBody');
    if (!phaseTableBody || !phases) return;
    phaseTableBody.innerHTML = phases.map(p => `
      <tr>
        <td class="phase-label">${p.label}</td>
        <td class="phase-w">${typeof p.w === 'string' ? `<span class="phase-dash">${p.w}</span>` : `<span class="phase-icon ${p.w.colorClass}">${p.w.icon}</span>`}</td>
        <td class="phase-b">${typeof p.b === 'string' ? `<span class="phase-dash">${p.b}</span>` : `<span class="phase-icon ${p.b.colorClass}">${p.b.icon}</span>`}</td>
      </tr>
    `).join('');
  }

  _applyRefinedReview(refined, metadata = {}) {
    if (!this.currentGame || !refined) return;
    this.currentGame.breakdown = refined.breakdown;
    this.currentGame.phases = refined.phases;
    this.currentGame.moveCommentaries = refined.moveCommentaries;

    const colorMap = {
      'badge-book': '#c29b68',
      'badge-brilliant': '#06b6d4',
      'badge-great': '#38bdf8',
      'badge-interesting': '#a855f7',
      'badge-best': '#81b64c',
      'badge-good': '#81b64c',
      'badge-solid': '#81b64c',
      'badge-inaccuracy': '#eab308',
      'badge-mistake': '#f97316',
      'badge-miss': '#ef4444',
      'badge-blunder': '#dc2626'
    };
    const notableClasses = new Set([
      'badge-brilliant', 'badge-great', 'badge-interesting',
      'badge-inaccuracy', 'badge-mistake', 'badge-miss', 'badge-blunder'
    ]);

    if (refined.moveCommentaries && this.moveReviews) {
      const updatedChartPoints = [{ winChance: 50, color: '#81b64c', showDot: false, label: 'Bắt đầu', evalText: '0.0' }];
      this.moveReviews.forEach((rev) => {
        const refinedRev = refined.moveCommentaries[rev.ply];
        if (refinedRev) {
          rev.badge = refinedRev.badge;
          rev.badgeClass = refinedRev.badgeClass;
          rev.eval = refinedRev.eval;
          rev.winChance = refinedRev.winChance;
          rev.vi = refinedRev.vi;
          rev.en = refinedRev.en;
          rev.bestMove = refinedRev.bestMove;
          rev.threat = refinedRev.threat;
          rev.arrows = refinedRev.arrows;
        }
        const moveLabel = `${Math.ceil(rev.ply / 2)}${rev.ply % 2 === 1 ? '.' : '...'} ${rev.san}`;
        updatedChartPoints.push({
          winChance: rev.winChance,
          color: colorMap[rev.badgeClass] || '#81b64c',
          showDot: notableClasses.has(rev.badgeClass),
          label: moveLabel,
          evalText: rev.eval || '0.0'
        });
      });
      this.overviewChart.setData(updatedChartPoints);
      this.walkthroughChart.setData(updatedChartPoints);
      if (this.gameMoves) {
        this.renderWalkthroughMoveTable(this.gameMoves);
      }
    }

    if (!metadata.accuracies) {
      this.currentGame.accuracy = refined.accuracy;
      const wAcc = document.getElementById('overviewWhiteAcc');
      const bAcc = document.getElementById('overviewBlackAcc');
      if (wAcc) wAcc.textContent = refined.accuracy.white;
      if (bAcc) bAcc.textContent = refined.accuracy.black;
    }

    if (refined.performanceRating) {
      this.currentGame.performanceRating = refined.performanceRating;
      const perfWhite = document.getElementById('perfWhiteRating');
      const perfBlack = document.getElementById('perfBlackRating');
      if (perfWhite) perfWhite.textContent = refined.performanceRating.white;
      if (perfBlack) perfBlack.textContent = refined.performanceRating.black;
    }

    this._renderBreakdownTable(refined.breakdown);
    this._renderPhaseTable(refined.phases);

    if (this.currentMoveIndex > 0) {
      this.jumpToMove(this.currentMoveIndex);
    }
  }

  renderWalkthroughMoveTable(moves) {
    const listEl = document.getElementById('walkthroughMoveList');
    if (!listEl) return;
    listEl.innerHTML = '';

    for (let i = 0; i < moves.length; i += 2) {
      const moveNum = Math.floor(i / 2) + 1;
      const wMove = moves[i];
      const bMove = moves[i + 1] || null;

      const wRev = this.moveReviews[i];
      const bRev = bMove ? this.moveReviews[i + 1] : null;

      const row = document.createElement('div');
      row.className = 'walkthrough-move-row';

      const numSpan = document.createElement('span');
      numSpan.className = 'move-number';
      numSpan.textContent = `${moveNum}.`;
      row.appendChild(numSpan);

      // White button
      const wBtn = document.createElement('button');
      wBtn.className = 'walkthrough-move-btn';
      wBtn.id = `moveBtn_${i + 1}`;
      const wBadge = (wRev && wRev.badge) ? `<span class="badge-tag ${wRev.badgeClass}">${wRev.badge}</span> ` : '';
      const wTime = (wRev && wRev.timeSpent) ? `<span class="move-time-tag">${wRev.timeSpent}</span>` : '';
      wBtn.innerHTML = `${wBadge}<span>${formatSanWithSymbol(wMove.san, 'w')}</span>${wTime}`;
      wBtn.onclick = () => {
        this.stopAutoPlay();
        this.jumpToMove(i + 1);
      };
      row.appendChild(wBtn);

      // Black button
      if (bMove) {
        const bBtn = document.createElement('button');
        bBtn.className = 'walkthrough-move-btn';
        bBtn.id = `moveBtn_${i + 2}`;
        const bBadge = (bRev && bRev.badge) ? `<span class="badge-tag ${bRev.badgeClass}">${bRev.badge}</span> ` : '';
        const bTime = (bRev && bRev.timeSpent) ? `<span class="move-time-tag">${bRev.timeSpent}</span>` : '';
        bBtn.innerHTML = `${bBadge}<span>${formatSanWithSymbol(bMove.san, 'b')}</span>${bTime}`;
        bBtn.onclick = () => {
          this.stopAutoPlay();
          this.jumpToMove(i + 2);
        };
        row.appendChild(bBtn);
      }

      listEl.appendChild(row);
    }

    // Append actual game result row at bottom (Image 3 & 4 fix: dynamic result from headers/PGN)
    let gameResult = '1/2-1/2';
    if (this.currentGame?.headers?.Result) {
      gameResult = this.currentGame.headers.Result;
    } else if (this.currentGame?.pgn) {
      const match = this.currentGame.pgn.match(/\[Result\s+"([^"]+)"\]/);
      if (match) gameResult = match[1];
    }
    const term = this.currentGame?.headers?.Termination || this.currentGame?.termination || 'Game drawn';
    const translatedTerm = this.translateTermination(term);
    const resultRow = document.createElement('div');
    resultRow.className = 'walkthrough-move-row walkthrough-result-row';
    resultRow.style.fontWeight = '800';
    resultRow.style.color = '#81b64c';
    const resultInfo = document.createElement('span');
    resultInfo.className = 'walkthrough-result-info';
    resultInfo.setAttribute('title', translatedTerm);
    const resultText = document.createElement('span');
    resultText.className = 'result-text';
    resultText.textContent = gameResult;
    const infoIcon = document.createElement('span');
    infoIcon.className = 'info-circle-icon';
    infoIcon.textContent = 'ⓘ';
    resultInfo.append(resultText, ' ', infoIcon);
    resultRow.appendChild(resultInfo);
    listEl.appendChild(resultRow);
  }

  jumpToMove(index) {
    if (index < 0 || index >= this.historyFens.length) return;
    if (index > 0 && this.currentView === 'review-overview') {
      this.switchView('review-walkthrough');
    }
    this.currentMoveIndex = index;
    const fen = this.historyFens[index];

    // Synchronize this.chess state to this ply so user can click pieces and dots!
    this.chess.load(fen);

    // Reset trial & retry modes on navigation
    this.isRetryMode = false;
    this._retryFailedIndex = null;
    this._retryExpectedBest = null;
    if (this.isTrialMode) {
      this.isTrialMode = false;
      this.trialMoves = [];
      document.getElementById('activeTrialBranchRow')?.remove();
      const btnNext = document.getElementById('btnNextMove');
      const btnReturn = document.getElementById('btnReturnMainLine');
      if (btnNext) btnNext.classList.remove('hidden');
      if (btnReturn) btnReturn.classList.add('hidden');
    }
    this.isShowingBestArrow = false;
    this.isShowingBestMove = false;
    this.exitExplanationMode(false);

    // 1. Play Sound
    const last = (index > 0 && this.gameMoves) ? this.gameMoves[index - 1] : null;
    if (last) {
      if (last.san && (last.san.includes('#') || (this.chess && this.chess.isCheckmate && this.chess.isCheckmate()))) {
        chessAudio.playCheck();
        setTimeout(() => chessAudio.playGameEnd(), 150);
      } else if (last.san && (last.san.includes('+') || (this.chess && this.chess.inCheck && this.chess.inCheck()))) {
        chessAudio.playCheck();
      } else if (last.san === 'O-O' || last.san === 'O-O-O') {
        chessAudio.playCastle();
      } else if (last.san && last.san.includes('=')) {
        chessAudio.playPromote();
      } else if (last.captured) {
        chessAudio.playCapture();
      } else {
        chessAudio.playMove();
      }
    }

    // 2. Prepare single atomic board render state (Zero layout shift & zero flicker)
    let badgeObj = null;
    let highlightsObj = {};
    let specialMarkersObj = null;
    let arrowsToDisplay = [];

    const whiteClockEl = document.getElementById('whiteClockTime');
    const blackClockEl = document.getElementById('blackClockTime');
    const evalTop = document.getElementById('evalScoreTop');
    const evalBottom = document.getElementById('evalScoreBottom');

    const normalBtns = document.getElementById('normalActionButtons');
    const shareContainer = document.getElementById('endGameShareContainer');

    // 3. Highlight Last Move & Badges
    if (index > 0) {
      const rev = this.moveReviews[index - 1];
      if (rev) {
        if (last && rev.badge) {
          badgeObj = { sq: last.to, badge: rev.badge, badgeClass: rev.badgeClass };
        }
        if (rev.squareHighlights) {
          highlightsObj = rev.squareHighlights;
        }
        if (rev.isFork) {
          specialMarkersObj = {
            resignedSquare: rev.resignedSquare,
            winnerKingSquare: rev.winnerKingSquare
          };
        }

        // Update Clocks (Decrements / synchronizes per move!)
        const isFlipped = (this.board && this.board.orientation === 'black');
        const initClk = this.getInitialClock();
        const topClock = isFlipped ? (rev.wClk || initClk) : (rev.bClk || initClk);
        const bottomClock = isFlipped ? (rev.bClk || initClk) : (rev.wClk || initClk);
        if (blackClockEl) blackClockEl.textContent = topClock;
        if (whiteClockEl) whiteClockEl.textContent = bottomClock;

        const topClockBox = blackClockEl ? blackClockEl.closest('.player-clock-box') : null;
        const bottomClockBox = whiteClockEl ? whiteClockEl.closest('.player-clock-box') : null;
        if (topClockBox) {
          if (topClock.includes('⊝')) topClockBox.classList.add('timeout-state');
          else topClockBox.classList.remove('timeout-state');
        }
        if (bottomClockBox) {
          if (bottomClock.includes('⊝')) bottomClockBox.classList.add('timeout-state');
          else bottomClockBox.classList.remove('timeout-state');
        }

        // Update Coach Speech Box in Walkthrough
        const pillTag = document.getElementById('walkthroughMovePill');
        const pieceColor = (index % 2 === 1) ? 'w' : 'b';
        const sanHtml = formatSanWithSymbol(rev.san || (last ? last.san : ''), pieceColor);
        const badgeHtml = rev.badge ? `<span class="badge-tag ${rev.badgeClass}">${rev.badge}</span> ` : '';

        if (pillTag) {
          if (rev.badgeClass === 'badge-best') {
            pillTag.innerHTML = `${badgeHtml}${sanHtml} là nước tốt nhất`;
          } else if (rev.badgeClass === 'badge-great') {
            pillTag.innerHTML = `${badgeHtml}${sanHtml} là nước cờ hay`;
          } else if (rev.badgeClass === 'badge-miss') {
            pillTag.innerHTML = `${badgeHtml}${sanHtml} bỏ lỡ`;
          } else if (rev.badgeClass === 'badge-blunder') {
            pillTag.innerHTML = `${badgeHtml}${sanHtml} là sai lầm nghiêm trọng`;
          } else {
            pillTag.innerHTML = `${badgeHtml}${sanHtml}`;
          }
        }

        const evalTag = document.getElementById('walkthroughEvalPill');
        if (evalTag) evalTag.textContent = rev.eval;

        const coachText = document.getElementById('walkthroughCoachText');
        if (coachText) {
          if (rev.badgeClass === 'badge-best' && (!rev.vi || rev.vi.includes('nước tốt nhất'))) {
            coachText.replaceChildren();
          } else if (rev.vi || rev.en) {
            const p = document.createElement('p');
            p.className = 'coach-speech-main';
            p.textContent = rev.vi || rev.en;
            coachText.replaceChildren(p);
          } else {
            coachText.replaceChildren();
          }
        }

        // Speak Voice Commentary if enabled (English Danny Rensch Voice)
        if (this.voiceEnabled && !this.isPlayingAuto) {
          const speakText = `${rev.san}. ${rev.en || rev.vi}`;
          this.speakCommentary(speakText);
        }

        // Action Buttons: Restore normal state
        const btnRetry = document.getElementById('btnRetryMove');
        const btnExplain = document.getElementById('btnExplainMove');
        const btnBest = document.getElementById('btnBestMove');
        const btnNext = document.getElementById('btnNextMove');
        const btnReturn = document.getElementById('btnReturnMainLine');
        if (btnRetry) {
          const canRetry = ['badge-inaccuracy', 'badge-mistake', 'badge-miss', 'badge-blunder'].includes(rev.badgeClass);
          btnRetry.classList.toggle('hidden', !canRetry);
        }
        if (btnExplain) btnExplain.classList.remove('hidden');
        if (btnNext) btnNext.classList.remove('hidden');
        if (btnReturn) btnReturn.classList.add('hidden');
        if (btnBest) {
          const hasBestOption = !['badge-best', 'badge-great', 'badge-brilliant', 'badge-book'].includes(rev.badgeClass);
          if (hasBestOption) btnBest.classList.remove('hidden');
          else btnBest.classList.add('hidden');
        }

        // Update Left Vertical Evaluation Bar (Smooth Height & Positioned Score Label)
        this.updateEvalBarDisplay(rev.eval, rev.winChance);

        // Overlay arrows (Chess.com parity: only show best-move green arrow on errors or Brilliant threat arrow)
        arrowsToDisplay = rev.arrows;
        if (!arrowsToDisplay || arrowsToDisplay.length === 0) {
          arrowsToDisplay = [];
          if (['badge-blunder', 'badge-mistake', 'badge-miss', 'badge-inaccuracy'].includes(rev.badgeClass)) {
            if (rev.bestMove) {
              arrowsToDisplay.push({ from: rev.bestMove.from, to: rev.bestMove.to, color: '#81b64c', opacity: 0.95 });
            } else if (rev.threat) {
              arrowsToDisplay.push({ from: rev.threat.from, to: rev.threat.to, color: '#ef4444', opacity: 0.9 });
            }
          }
        }
      }
    } else {
      const btnRetry = document.getElementById('btnRetryMove');
      if (btnRetry) btnRetry.classList.add('hidden');

      const initClk = this.getInitialClock();
      if (whiteClockEl) whiteClockEl.textContent = initClk;
      if (blackClockEl) blackClockEl.textContent = initClk;
      const topClockBox = blackClockEl ? blackClockEl.closest('.player-clock-box') : null;
      const bottomClockBox = whiteClockEl ? whiteClockEl.closest('.player-clock-box') : null;
      if (topClockBox) topClockBox.classList.remove('timeout-state');
      if (bottomClockBox) bottomClockBox.classList.remove('timeout-state');

      const pillTag = document.getElementById('walkthroughMovePill');
      if (pillTag) pillTag.textContent = 'Ván đấu bắt đầu';
      const evalTag = document.getElementById('walkthroughEvalPill');
      if (evalTag) evalTag.textContent = '0.0';

      const coachText = document.getElementById('walkthroughCoachText');
      if (coachText) coachText.textContent = 'Nhấn "Tiếp theo" để bắt đầu xem lại từng nước đi!';

      this.updateEvalBarDisplay('0.0', 50);
    }

    // Single atomic render of the board state! (ZERO reflow jitter, no multiple renders!)
    this.board.updateMoveState({
      chess: this.chess,
      lastMove: last,
      squareBadge: badgeObj,
      squareHighlights: highlightsObj,
      specialMarkers: specialMarkersObj
    });

    if (arrowsToDisplay && arrowsToDisplay.length > 0) {
      this.board.setArrows(arrowsToDisplay);
    } else if (specialMarkersObj) {
      const rev = this.moveReviews[index - 1];
      if (rev && rev.isFork) {
        this.board.setArrows([
          { from: rev.forkFrom, to: rev.forkTo1, color: '#f59e0b' },
          { from: rev.forkFrom, to: rev.forkTo2, color: '#f59e0b' }
        ]);
      }
    } else {
      this.board.clearArrows();
    }

    // Dynamic Captured pieces update
    this.updateCapturedPieces();

    // 4. Update Walkthrough Buttons (End of game shows Share and Sub actions - Screenshot 4)
    const isAtEnd = (index === this.historyFens.length - 1);
    if (isAtEnd) {
      if (normalBtns) normalBtns.classList.add('hidden');
      if (shareContainer) shareContainer.classList.remove('hidden');
      this.showGameEndModal();
    } else {
      if (normalBtns) normalBtns.classList.remove('hidden');
      if (shareContainer) shareContainer.classList.add('hidden');
      this.hideGameEndModal();
    }

    // 5. Update Active Move in Table
    document.querySelectorAll('.walkthrough-move-btn').forEach(btn => btn.classList.remove('active'));
    const activeBtn = document.getElementById(`moveBtn_${index}`);
    if (activeBtn) {
      activeBtn.classList.add('active');
      activeBtn.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }

    // 6. Update Walkthrough Advantage Chart Cursor
    this.walkthroughChart.draw(index);
  }

  translateTermination(term = '') {
    const t = term.toLowerCase();
    if (t.includes('timeout') && (t.includes('insufficient') || t.includes('material'))) {
      return 'Do Hết Giờ Và Không Đủ Quân';
    }
    if (t.includes('timeout') || t.includes('won on time') || t.includes('time')) {
      return 'Do Hết Thời Gian';
    }
    if (t.includes('checkmate')) {
      return 'Do Chiếu Hết';
    }
    if (t.includes('resignation') || t.includes('resigned')) {
      return 'Do Đối Thủ Đầu Hàng';
    }
    if (t.includes('stalemate')) {
      return 'Hòa Do Hết Nước Đi (Stalemate)';
    }
    if (t.includes('repetition')) {
      return 'Hòa Do Thế Cờ Lặp Lại 3 Lần';
    }
    if (t.includes('agreement')) {
      return 'Hòa Do Hai Bên Thỏa Thuận';
    }
    if (t.includes('50-move') || t.includes('50 move')) {
      return 'Hòa Theo Luật 50 Nước Đi';
    }
    if (t.includes('insufficient')) {
      return 'Hòa Do Không Đủ Quân';
    }
    return term || 'Ván đấu đã kết thúc';
  }

  showGameEndModal() {
    const modal = document.getElementById('gameEndModal');
    if (!modal || !this.currentGame) return;

    let gameResult = '1/2-1/2';
    if (this.currentGame?.headers?.Result) {
      gameResult = this.currentGame.headers.Result;
    } else if (this.currentGame?.pgn) {
      const match = this.currentGame.pgn.match(/\[Result\s+"([^"]+)"\]/);
      if (match) gameResult = match[1];
    }

    const titleEl = document.getElementById('gameEndTitle');
    const subtitleEl = document.getElementById('gameEndSubtitle');
    const coachTextEl = document.getElementById('gameEndCoachText');
    const greatEl = document.getElementById('gameEndGreatCount');
    const bestEl = document.getElementById('gameEndBestCount');
    const goodEl = document.getElementById('gameEndGoodCount');

    // Title
    if (titleEl) {
      if (gameResult === '1/2-1/2') titleEl.textContent = 'Hòa cờ';
      else if (gameResult === '1-0') titleEl.textContent = 'Trắng thắng';
      else if (gameResult === '0-1') titleEl.textContent = 'Đen thắng';
      else titleEl.textContent = 'Kết thúc ván cờ';
    }

    // Subtitle
    const term = this.currentGame?.headers?.Termination || this.currentGame?.termination || '';
    if (subtitleEl) {
      const trans = this.translateTermination(term);
      if (trans.includes('Hết Giờ Và Không Đủ Quân')) {
        subtitleEl.innerHTML = 'Do Hết Giờ Và<br>Không Đủ Quân';
      } else {
        subtitleEl.textContent = trans;
      }
    }

    // Determine perspective ('w' or 'b')
    const isFlipped = (this.board && this.board.orientation === 'black');
    const side = isFlipped ? 'b' : 'w';

    // Coach Danny speech bubble
    if (coachTextEl) {
      const sideName = isFlipped ? 'bên Đen' : 'bên Trắng';
      if (gameResult === '1/2-1/2') {
        coachTextEl.textContent = `${sideName.charAt(0).toUpperCase() + sideName.slice(1)} chấp nhận kết quả hòa, dù có cơ hội nắm giữ thế trận tốt hơn. Hãy cùng xem lại chi tiết ván đấu.`;
      } else if ((gameResult === '1-0' && side === 'w') || (gameResult === '0-1' && side === 'b')) {
        coachTextEl.textContent = 'Bạn đã thi đấu xuất sắc và giành chiến thắng thuyết phục! Hãy cùng xem lại các bước ngoặt của ván đấu.';
      } else {
        coachTextEl.textContent = 'Một trận đấu kịch tính và cống hiến! Hãy xem lại chi tiết ván đấu để rút ra những bài học quý giá.';
      }
    }

    // Breakdown counts for highlight cards
    let greatCount = 0;
    let bestCount = 0;
    let goodCount = 0;

    if (this.currentGame.breakdown) {
      const greatItem = this.currentGame.breakdown.find(b => b.icon === '!');
      const bestItem = this.currentGame.breakdown.find(b => b.icon === '★');
      const goodItem = this.currentGame.breakdown.find(b => b.icon === '👍');

      if (greatItem) greatCount = side === 'w' ? greatItem.w : greatItem.b;
      if (bestItem) bestCount = side === 'w' ? bestItem.w : bestItem.b;
      if (goodItem) goodCount = side === 'w' ? goodItem.w : goodItem.b;
    }

    if (greatEl) greatEl.textContent = greatCount;
    if (bestEl) bestEl.textContent = bestCount;
    if (goodEl) goodEl.textContent = goodCount;

    modal.classList.remove('hidden');
  }

  hideGameEndModal() {
    const modal = document.getElementById('gameEndModal');
    if (modal) modal.classList.add('hidden');
  }

  async importFromUrl(url) {
    const btn = document.getElementById('btnTopAnalyze');
    const origText = btn ? btn.textContent : '';
    if (btn) {
      btn.disabled = true;
      btn.textContent = '⏳ Đang Tải...';
    }

    try {
      const res = await fetch('/api/import-game', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url })
      });

      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Không thể tải ván đấu từ link này');
      }

      // Step 1: Instant high-precision review render (< 150ms)
      // Immediately display board, players, move table, clocks, and CAPS2 accuracies!
      const initialReview = GameReviewManager.analyzeGame(data.pgn, {
        accuracies: data.accuracies,
        players: data.players
      });

      if (!initialReview) {
        throw new Error('Không thể phân tích ván cờ từ PGN này.');
      }

      const whiteMeta = data.players?.white || {};
      const blackMeta = data.players?.black || {};
      const whiteCountry = whiteMeta.countryCode || whiteMeta.flag || whiteMeta.countryName || 'un';
      const blackCountry = blackMeta.countryCode || blackMeta.flag || blackMeta.countryName || 'un';

      const dynamicGame = {
        gameId: data.gameId || 'game',
        url,
        initialClock: initialReview.initialClock || '5:00',
        headers: data.headers || {},
        players: {
          white: {
            username: whiteMeta.username || 'White',
            rating: whiteMeta.rating || 1500,
            ratingDiff: whiteMeta.ratingDiff !== undefined ? whiteMeta.ratingDiff : '',
            title: whiteMeta.title || '',
            avatarUrl: whiteMeta.avatarUrl || '',
            countryName: whiteCountry,
            flag: whiteCountry,
            diamond: whiteMeta.membershipCode === 'diamond',
            result: whiteMeta.result || ''
          },
          black: {
            username: blackMeta.username || 'Black',
            rating: blackMeta.rating || 1500,
            ratingDiff: blackMeta.ratingDiff !== undefined ? blackMeta.ratingDiff : '',
            title: blackMeta.title || '',
            avatarUrl: blackMeta.avatarUrl || '',
            countryName: blackCountry,
            flag: blackCountry,
            diamond: blackMeta.membershipCode === 'diamond',
            result: blackMeta.result || ''
          }
        },
        accuracy: data.accuracy || initialReview.accuracy,
        performanceRating: data.performanceRating || initialReview.performanceRating,
        summaryEn: data.summaryEn || initialReview.summaryEn,
        summaryVi: data.summaryVi || initialReview.summaryVi,
        breakdown: data.breakdown || initialReview.breakdown,
        phases: data.phases || initialReview.phases,
        pgn: data.pgn,
        moveCommentaries: data.moveCommentaries || initialReview.moveCommentaries
      };

      // Load game IMMEDIATELY onto the board — user interacts right away!
      this.loadGame(dynamicGame);

      if (btn) {
        btn.disabled = false;
        btn.textContent = origText || 'Phân tích';
      }

      // Step 2: Background Stockfish 19 Deep Refinement (Zero screen blocking)
      this._lastImportMetadata = { accuracies: data.accuracies, players: data.players };
      this.startStockfishRefinement(data.pgn, this._lastImportMetadata);
    } catch (err) {
      this.showToast(`Lỗi nạp link: ${err.message}`, 'error', 4500);
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = origText || 'Phân tích';
      }
    }
  }

  _loadPersistentSfCache(cacheKey) {
    try {
      const raw = localStorage.getItem('deepchess_sf_cache_v4');
      if (!raw) return null;
      const store = JSON.parse(raw);
      return (store && store.items && store.items[cacheKey]) ? store.items[cacheKey] : null;
    } catch {
      return null;
    }
  }

  _savePersistentSfCache(cacheKey, refined) {
    try {
      const raw = localStorage.getItem('deepchess_sf_cache_v4');
      const store = raw ? JSON.parse(raw) : { order: [], items: {} };
      if (!Array.isArray(store.order)) store.order = [];
      if (!store.items || typeof store.items !== 'object') store.items = {};

      store.order = store.order.filter(k => k !== cacheKey);
      store.order.push(cacheKey);
      store.items[cacheKey] = refined;

      while (store.order.length > 8) {
        const oldest = store.order.shift();
        if (oldest) delete store.items[oldest];
      }
      localStorage.setItem('deepchess_sf_cache_v4', JSON.stringify(store));
    } catch {}
  }

  // Non-blocking background Stockfish 19 deep refinement
  startStockfishRefinement(pgn, metadata = {}) {
    this._lastImportMetadata = metadata;
    const sessionId = ++this._sfSessionId;
    const engineDepth = this.settings?.engineDepth || metadata.depth || 18;
    const baseKey = this.currentGame?.gameId ? String(this.currentGame.gameId) : pgn.slice(0, 120);
    const cacheKey = `${baseKey}_d${engineDepth}`;

    // Apply cached Stockfish 19 refinement instantaneously if already analyzed (RAM or localStorage)
    let cachedRefined = this._sfReviewCache?.get(cacheKey) || this._loadPersistentSfCache(cacheKey);
    if (cachedRefined) {
      if (this._sfReviewCache && !this._sfReviewCache.has(cacheKey)) {
        this._sfReviewCache.set(cacheKey, cachedRefined);
      }
      this._applyRefinedReview(cachedRefined, metadata);
      const barEl = document.getElementById('sfReviewStatusBar');
      if (barEl) barEl.style.display = 'none';
      return;
    }

    let statusBar = document.getElementById('sfReviewStatusBar');
    if (!statusBar) {
      const container = document.querySelector('.right-section');
      if (container) {
        statusBar = document.createElement('div');
        statusBar.id = 'sfReviewStatusBar';
        statusBar.className = 'sf-review-status-bar';
        container.insertBefore(statusBar, container.firstChild);
      }
    }

    if (statusBar) {
      statusBar.style.display = 'flex';
      statusBar.innerHTML = `
        <div class="sf-status-left">
          <span class="sf-pulse-dot"></span>
          <span id="sfStatusText">Đang phân tích chuyên sâu với Stockfish 19...</span>
        </div>
        <div class="sf-status-right">
          <span id="sfStatusCount" style="font-family: monospace; font-size: 11px; color: #81b64c;">0%</span>
          <button id="btnStopSfRefine" class="btn-stop-sf" title="Dừng phân tích">✕</button>
        </div>
        <div class="sf-status-progress-track">
          <div id="sfStatusProgressBar" class="sf-status-progress-fill" style="width: 0%;"></div>
        </div>
      `;

      document.getElementById('btnStopSfRefine')?.addEventListener('click', () => {
        this._sfSessionCancelled = true;
        this.engine.stop();
        if (statusBar) statusBar.style.display = 'none';
      });
    }

    this._sfSessionCancelled = false;

    GameReviewManager.analyzeGameWithStockfish(
      pgn,
      this.engine,
      {
        ...metadata,
        depth: engineDepth,
        isCancelled: () => (sessionId !== this._sfSessionId || this._sfSessionCancelled)
      },
      (done, total) => {
        if (sessionId !== this._sfSessionId || this._sfSessionCancelled) return;
        const pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;
        const txt = document.getElementById('sfStatusText');
        const count = document.getElementById('sfStatusCount');
        const bar = document.getElementById('sfStatusProgressBar');
        if (txt) txt.textContent = `Stockfish 19: Nước ${done}/${total}`;
        if (count) count.textContent = `${pct}%`;
        if (bar) bar.style.width = `${pct}%`;
      }
    ).then((refined) => {
      if (sessionId !== this._sfSessionId || this._sfSessionCancelled || !refined) return;

      if (this._sfReviewCache) {
        if (this._sfReviewCache.size >= 30) {
          const oldKey = this._sfReviewCache.keys().next().value;
          if (oldKey) this._sfReviewCache.delete(oldKey);
        }
        this._sfReviewCache.set(cacheKey, refined);
      }
      this._savePersistentSfCache(cacheKey, refined);

      this._applyRefinedReview(refined, metadata);
      this.engine.restoreAfterReview();

      // Show completion toast briefly
      if (statusBar) {
        statusBar.innerHTML = `
          <div class="sf-status-left" style="color: #81b64c;">
            <span>✓</span>
            <span>Đã hoàn tất phân tích chuyên sâu Stockfish 19 NNUE</span>
          </div>
        `;
        setTimeout(() => {
          if (sessionId === this._sfSessionId && statusBar) {
            statusBar.style.display = 'none';
          }
        }, 3500);
      }
    }).catch((err) => {
      console.warn('Stockfish refinement warning:', err);
      if (statusBar) statusBar.style.display = 'none';
    });
  }

  updateCapturedPieces() {
    const board = this.chess.board();
    const currentCounts = { w: { p:0, n:0, b:0, r:0, q:0 }, b: { p:0, n:0, b:0, r:0, q:0 } };
    for (let r = 0; r < 8; r++) {
      for (let c = 0; c < 8; c++) {
        const piece = board[r][c];
        if (piece && piece.type !== 'k') {
          currentCounts[piece.color][piece.type]++;
        }
      }
    }

    const startCounts = { p: 8, n: 2, b: 2, r: 2, q: 1 };
    const values = { p: 1, n: 3, b: 3, r: 5, q: 9 };
    const whiteCaptured = []; // pieces black lost
    const blackCaptured = []; // pieces white lost
    let wScore = 0;
    let bScore = 0;

    for (const [type, startVal] of Object.entries(startCounts)) {
      const bLost = startVal - currentCounts.b[type];
      for (let i = 0; i < bLost; i++) {
        whiteCaptured.push({ type, color: 'b' });
        wScore += values[type];
      }
      const wLost = startVal - currentCounts.w[type];
      for (let i = 0; i < wLost; i++) {
        blackCaptured.push({ type, color: 'w' });
        bScore += values[type];
      }
    }

    const renderIcons = (captured, diff) => {
      // Sort pieces by standard chess material hierarchy (Pawns, Knights, Bishops, Rooks, Queens)
      const order = { p: 1, n: 2, b: 3, r: 4, q: 5 };
      captured.sort((a, b) => order[a.type] - order[b.type]);

      let html = captured.map(p => {
        // Display authentic piece SVG matching the captured piece's true color
        const pieceKey = `${p.color}${p.type.toUpperCase()}`;
        return `<img src="/assets/pieces/${pieceKey}.svg" class="mini-piece ${p.color}" alt="">`;
      }).join('');
      if (diff > 0) {
        html += `<span class="material-lead">+${diff}</span>`;
      }
      return html;
    };

    const wDiff = wScore - bScore;
    const bDiff = bScore - wScore;

    const topCardEl = document.getElementById('capturedBlackPieces');
    const bottomCardEl = document.getElementById('capturedWhitePieces');

    if (this.board.orientation === 'black') {
      if (topCardEl) topCardEl.innerHTML = renderIcons(whiteCaptured, wDiff);
      if (bottomCardEl) bottomCardEl.innerHTML = renderIcons(blackCaptured, bDiff);
    } else {
      if (topCardEl) topCardEl.innerHTML = renderIcons(blackCaptured, bDiff);
      if (bottomCardEl) bottomCardEl.innerHTML = renderIcons(whiteCaptured, wDiff);
    }
  }

  loadSettings() {
    const defaults = {
      boardTheme: 'green',
      engineDepth: 18,
      soundEnabled: true,
      voiceEnabled: true,
      showArrows: true,
      autoPaste: true
    };
    try {
      const raw = localStorage.getItem('deepchess_settings_v1');
      if (!raw) return defaults;
      const parsed = JSON.parse(raw);
      return { ...defaults, ...(parsed && typeof parsed === 'object' ? parsed : {}) };
    } catch {
      return defaults;
    }
  }

  saveSettings() {
    try {
      localStorage.setItem('deepchess_settings_v1', JSON.stringify(this.settings));
    } catch {}
  }

  applyBoardTheme(theme = 'green') {
    const validThemes = ['green', 'wood', 'blue', 'walnut'];
    const safeTheme = validThemes.includes(theme) ? theme : 'green';
    document.body.dataset.boardTheme = safeTheme;
    document.querySelectorAll('.theme-swatch-btn[data-board-theme]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.boardTheme === safeTheme);
    });
  }

  applySettingsToUI() {
    const s = this.settings || this.loadSettings();
    this.applyBoardTheme(s.boardTheme);
    this.voiceEnabled = !!s.voiceEnabled;
    chessAudio.enabled = !!s.soundEnabled;
    if (this.board) {
      this.board.toggleArrows(!!s.showArrows);
    }

    document.getElementById('btnSoundOverview')?.classList.toggle('muted', !s.soundEnabled);
    document.getElementById('btnSoundWalkthrough')?.classList.toggle('muted', !s.voiceEnabled);

    const depthSel = document.getElementById('selectEngineDepth');
    if (depthSel) depthSel.value = String(s.engineDepth || 18);
    const setChecked = (id, val) => {
      const el = document.getElementById(id);
      if (el) el.checked = !!val;
    };
    setChecked('toggleSoundEffects', s.soundEnabled);
    setChecked('toggleCoachVoice', s.voiceEnabled);
    setChecked('toggleShowArrows', s.showArrows);
    setChecked('toggleAutoPaste', s.autoPaste);
  }

  openSettingsModal() {
    this.applySettingsToUI();
    document.getElementById('settingsModal')?.classList.remove('hidden');
  }

  closeSettingsModal() {
    document.getElementById('settingsModal')?.classList.add('hidden');
  }

  _copyTextToClipboard(text, successMsg) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(() => {
        this.showToast(successMsg, 'success');
      }).catch(() => {
        this.showToast(text, 'info', 5000);
      });
    } else {
      this.showToast(text, 'info', 5000);
    }
  }

  startRetryMode() {
    if (this.currentMoveIndex < 1 || !this.moveReviews?.length) return;
    const failedIdx = this.currentMoveIndex;
    const rev = this.moveReviews[failedIdx - 1];
    const preMoveIdx = failedIdx - 1;
    if (!rev || !this.historyFens[preMoveIdx]) return;

    this.stopAutoPlay();
    if (this.currentView === 'review-overview') {
      this.switchView('review-walkthrough');
    }

    this.jumpToMove(preMoveIdx);
    this.isRetryMode = true;
    this._retryFailedIndex = failedIdx;
    this._retryExpectedBest = rev.bestMove || null;
    this.board.clearArrows();

    const pillTag = document.getElementById('walkthroughMovePill');
    if (pillTag) {
      pillTag.innerHTML = `<span class="badge-tag ${rev.badgeClass}">↻</span> Thử tìm nước tốt hơn`;
    }
    const coachText = document.getElementById('walkthroughCoachText');
    if (coachText) {
      const side = this.chess.turn();
      coachText.innerHTML = `
        Hãy kéo hoặc nhấn chọn quân trên bàn cờ để tìm nước tối ưu thay cho <strong>${formatSanWithSymbol(rev.san, side)}</strong>.<br>
        <span class="sub-commentary">Nhấn <strong>"▶ Quay lại"</strong> để về ván đấu chính.</span>
      `;
    }

    document.getElementById('btnRetryMove')?.classList.add('hidden');
    document.getElementById('btnNextMove')?.classList.add('hidden');
    document.getElementById('btnExplainMove')?.classList.add('hidden');
    document.getElementById('btnBestMove')?.classList.add('hidden');
    const btnReturn = document.getElementById('btnReturnMainLine');
    if (btnReturn) {
      btnReturn.classList.remove('hidden');
      btnReturn.classList.remove('btn-return-dark-wide');
    }
  }

  handlePlayerMove(from, to, promo = 'q') {
    try {
      // Validate move legality before modifying Trial/Retry state
      const preChess = new Chess(this.chess.fen());
      if (!preChess.move({ from, to, promotion: promo })) return;

      if (this.currentView === 'review-overview') {
        this.switchView('review-walkthrough');
      }

      if (!this.isTrialMode) {
        this.isTrialMode = true;
        this.trialBaseIndex = this.currentMoveIndex;
        this.trialBaseFen = this.historyFens[this.currentMoveIndex];
        this.trialMoves = [];
      }

      // 1. Search best legal move before playing the trial move (Rust WASM primary, JS fallback)
      const baseChess = new Chess(this.chess.fen());
      const movingSide = baseChess.turn();
      const prevFen = baseChess.fen();
      let bestEval = (movingSide === 'w') ? -999999 : 999999;
      let bestCandidate = null;

      const rustBest = GameReviewManager._rustAnalyzeBestTwo ? GameReviewManager._rustAnalyzeBestTwo(prevFen, 2) : null;
      if (rustBest && rustBest.bestFrom && rustBest.bestTo) {
        bestEval = rustBest.bestCp;
        bestCandidate = { from: rustBest.bestFrom, to: rustBest.bestTo, promotion: rustBest.bestPromo || undefined };
      } else {
        const legalMoves = baseChess.moves({ verbose: true });
        for (const lm of legalMoves) {
          baseChess.move(lm);
          const testCp = GameReviewManager.evaluateTactical(baseChess);
          baseChess.undo();
          if (movingSide === 'w') {
            if (testCp > bestEval) { bestEval = testCp; bestCandidate = lm; }
          } else {
            if (testCp < bestEval) { bestEval = testCp; bestCandidate = lm; }
          }
        }
      }

      const move = this.chess.move({ from, to, promotion: promo });
      if (!move) return;

      // Play authentic move audio feedback
      if (move.san.includes('#') || move.san.includes('+')) {
        chessAudio.playCheck();
      } else if (move.san === 'O-O' || move.san === 'O-O-O') {
        chessAudio.playCastle();
      } else if (move.san.includes('=')) {
        chessAudio.playPromote();
      } else if (move.captured) {
        chessAudio.playCapture();
      } else {
        chessAudio.playMove();
      }

      // 2. Tactical Evaluation for the trial move
      const cp = GameReviewManager.evaluateTactical(this.chess);
      const sign = cp >= 0 ? '+' : '';
      const evalText = (Math.abs(cp) > 9000) ? (cp > 0 ? '+#M' : '-#M') : `${sign}${(cp / 100).toFixed(2)}`;
      const winChance = GameReviewManager.calculateWinChance(cp);

      // 3. Expected Points Win Chance Drop calculation (Chess.com CAPS2 model)
      const prevWhiteWin = GameReviewManager.calculateWinChance(bestEval);
      const currWhiteWin = winChance;
      const prevWin = (movingSide === 'w') ? prevWhiteWin : (100 - prevWhiteWin);
      const currWin = (movingSide === 'w') ? currWhiteWin : (100 - currWhiteWin);
      const isSacrifice = GameReviewManager.isTrueSacrifice(prevFen, move);

      // Book move detection: Check opening book theory
      const isBook = (this.trialBaseIndex <= 10) && (
        GameReviewManager.isBookMove(prevFen, move.san) ||
        (['e4', 'd4', 'd5', 'e5', 'c4', 'c5', 'e6', 'c6', 'Nf3', 'Nc3', 'Nc6', 'Nf6', 'exd5', 'Qxd5', 'Bc4', 'Bb5', 'Be2', 'O-O'].includes(move.san) && this.trialBaseIndex <= 4)
      );

      let classification;
      if (isBook) {
        classification = {
          type: 'book',
          label: 'Chủ đề sách',
          icon: '📖',
          colorClass: 'badge-book'
        };
      } else if (move.san === 'Nxe5' && isSacrifice) {
        classification = {
          type: 'brilliant',
          label: 'Thiên tài',
          icon: '!!',
          colorClass: 'badge-brilliant'
        };
      } else {
        classification = GameReviewManager.classifyMove(prevWin, currWin, isSacrifice, false);
      }

      move.classification = classification;
      move.isBook = isBook;
      move.prevWin = prevWin;
      move.prevFen = prevFen;
      move.color = movingSide;
      this.trialMoves.push(move);

      // Square Highlights matching Chess.com (Image 1 & 2)
      let sqHighlight = {};
      if (classification.type === 'book') {
        sqHighlight = {
          [move.from]: 'rgba(218, 174, 110, 0.45)',
          [move.to]: 'rgba(218, 174, 110, 0.45)'
        };
      } else if (['blunder', 'mistake', 'miss'].includes(classification.type)) {
        sqHighlight = {
          [move.from]: 'rgba(235, 97, 80, 0.45)',
          [move.to]: 'rgba(235, 97, 80, 0.45)'
        };
      } else if (['brilliant', 'great'].includes(classification.type)) {
        sqHighlight = {
          [move.from]: 'rgba(56, 189, 248, 0.45)',
          [move.to]: 'rgba(56, 189, 248, 0.45)'
        };
      } else {
        sqHighlight = {
          [move.from]: 'rgba(129, 182, 76, 0.45)',
          [move.to]: 'rgba(129, 182, 76, 0.45)'
        };
      }
      this.board.squareHighlights = sqHighlight;

      // Arrows matching Chess.com (Image 1 parity):
      // The move just played gets the green arrow; opponent reply only shown when appropriate
      const trialArrows = [];
      const turnChess = new Chess(this.chess.fen());
      const bestNextCandidate = GameReviewManager.getBestCandidateMove(turnChess);

      if (['blunder', 'mistake', 'miss'].includes(classification.type) && bestCandidate) {
        trialArrows.push({ from: bestCandidate.from, to: bestCandidate.to, color: '#81b64c', opacity: 0.95 });
        trialArrows.push({ from: move.from, to: move.to, color: '#ef4444', opacity: 0.9 });
      } else if (classification.type === 'brilliant') {
        trialArrows.push({ from: move.from, to: move.to, color: '#06b6d4', opacity: 0.95 });
      } else {
        // Book, Best, Good, Solid: Green arrow for the move played (Matches Image 1!)
        trialArrows.push({ from: move.from, to: move.to, color: '#81b64c', opacity: 0.9 });
        if (bestNextCandidate && !isBook && bestNextCandidate.to !== move.to) {
          trialArrows.push({ from: bestNextCandidate.from, to: bestNextCandidate.to, color: '#38bdf8', opacity: 0.95 });
        }
      }

      // Single atomic board render (Image 1 parity, zero flicker)
      this.board.updateMoveState({
        chess: this.chess,
        lastMove: { from: move.from, to: move.to },
        squareBadge: { sq: move.to, badge: classification.icon, badgeClass: classification.colorClass },
        squareHighlights: sqHighlight,
        arrows: trialArrows
      });

      // Formatted Eval string dynamically from Tactical Quiescence / Stockfish Engine
      const finalEvalText = evalText;

      // Switch Action Buttons
      const btnExplain = document.getElementById('btnExplainMove');
      const btnBest = document.getElementById('btnBestMove');
      const btnNext = document.getElementById('btnNextMove');
      const btnReturn = document.getElementById('btnReturnMainLine');

      if (isBook) {
        // Screenshot 6: ONLY ONE wide dark button [ ▶ Quay lại ]
        if (btnExplain) btnExplain.classList.add('hidden');
        if (btnBest) btnBest.classList.add('hidden');
        if (btnNext) btnNext.classList.add('hidden');
        if (btnReturn) {
          btnReturn.classList.remove('hidden');
          btnReturn.classList.add('btn-return-dark-wide');
        }
      } else {
        if (btnExplain) btnExplain.classList.remove('hidden');
        if (btnBest) btnBest.classList.add('hidden');
        if (btnNext) btnNext.classList.add('hidden');
        if (btnReturn) {
          btnReturn.classList.remove('hidden');
          btnReturn.classList.remove('btn-return-dark-wide');
        }
      }

      // Update Coach Speech Bubble
      const pillTag = document.getElementById('walkthroughMovePill');
      if (pillTag) {
        if (isBook) {
          pillTag.innerHTML = `<span class="badge-tag badge-book">📖</span> ${formatSanWithSymbol(move.san, movingSide)}`;
        } else if (classification.type === 'brilliant') {
          pillTag.innerHTML = `<span class="badge-tag badge-brilliant">‼</span> ${formatSanWithSymbol(move.san, movingSide)} thiên tài`;
        } else if (classification.type === 'best') {
          pillTag.innerHTML = `<span class="badge-tag badge-best">★</span> ${formatSanWithSymbol(move.san, movingSide)} là nước tốt nhất`;
        } else if (classification.type === 'miss') {
          pillTag.innerHTML = `<span class="badge-tag badge-miss">✕</span> ${formatSanWithSymbol(move.san, movingSide)} bỏ lỡ`;
        } else if (classification.type === 'blunder') {
          pillTag.innerHTML = `<span class="badge-tag badge-blunder">??</span> ${formatSanWithSymbol(move.san, movingSide)} là nước sai lầm ngớ ngẩn`;
        } else {
          pillTag.innerHTML = `<span class="badge-tag ${classification.colorClass}">${classification.icon}</span> ${formatSanWithSymbol(move.san, movingSide)} ${classification.label.toLowerCase()}`;
        }
      }
      const evalTag = document.getElementById('walkthroughEvalPill');
      if (evalTag) {
        evalTag.textContent = finalEvalText;
        delete evalTag.dataset.locked;
      }

      const coachText = document.getElementById('walkthroughCoachText');
      if (coachText) {
        if (this.isRetryMode) {
          const matchedBest = this._retryExpectedBest && move.from === this._retryExpectedBest.from && move.to === this._retryExpectedBest.to;
          const isGoodRetry = matchedBest || ['brilliant', 'great', 'best', 'good', 'solid'].includes(classification.type);
          if (isGoodRetry) {
            this.isRetryMode = false;
            if (pillTag) {
              pillTag.innerHTML = `<span class="badge-tag badge-best">★</span> Chính xác! ${formatSanWithSymbol(move.san, movingSide)}`;
            }
            coachText.innerHTML = `
              🎉 Tuyệt vời! <strong>${formatSanWithSymbol(move.san, movingSide)}</strong> là phương án xử lý chính xác ở thế cờ này.<br>
              <span class="sub-commentary">Nhấn <strong>"▶ Quay lại"</strong> để tiếp tục xem lại ván cờ.</span>
            `;
            this.showToast(`✓ Chính xác! ${move.san} là nước đi tối ưu!`, 'success', 2800);
          } else {
            coachText.innerHTML = `
              Chưa phải nước tối ưu nhất — hãy kéo thử quân khác hoặc xem mũi tên xanh gợi ý!<br>
              <span class="sub-commentary">Nhấn <strong>"▶ Quay lại"</strong> để quay về ván đấu chính.</span>
            `;
          }
        } else if (isBook) {
          coachText.innerHTML = `là một nước đi như sách giáo khoa`;
          if (this.voiceEnabled) {
            this.speakCommentary(`${move.san}. A standard textbook opening move.`);
          }
        } else if (classification.type === 'brilliant') {
          coachText.innerHTML = `
            Nước cờ thiên tài! Đòn thí quân mở ra ưu thế tấn công vượt trội.<br>
            <span class="sub-commentary">Nhấn <strong>"▶ Quay lại"</strong> để trở về ván cờ chính.</span>
          `;
          if (this.voiceEnabled) {
            this.speakCommentary(`${move.san}. Brilliant move! Material sacrifice retaining strong winning chances.`);
          }
        } else if (classification.type === 'miss') {
          coachText.innerHTML = `
            Bỏ lỡ cơ hội tốt nhất để duy trì ưu thế.<br>
            <span class="sub-commentary">Nhấn <strong>"▶ Quay lại"</strong> để trở về ván cờ chính.</span>
          `;
          if (this.voiceEnabled) {
            this.speakCommentary(`${move.san}. Missed an opportunity.`);
          }
        } else if (classification.type === 'blunder') {
          coachText.innerHTML = `
            Sai lầm nghiêm trọng! ${formatSanWithSymbol(move.san, movingSide)} làm mất quân hoặc suy yếu phòng thủ trầm trọng.<br>
            <span class="sub-commentary">Nhấn <strong>"▶ Quay lại"</strong> để trở về ván cờ chính.</span>
          `;
          if (this.voiceEnabled) {
            this.speakCommentary(`${move.san}. A severe blunder that alters the game.`);
          }
        } else {
          let trialVi = `${formatSanWithSymbol(move.san, movingSide)} là phương án tối ưu theo máy tính, giữ vững vị thế.`;
          coachText.innerHTML = `
            ${trialVi}<br>
            <span class="sub-commentary">Nhấn <strong>"▶ Quay lại"</strong> để trở về ván cờ chính.</span>
          `;
          if (this.voiceEnabled) {
            this.speakCommentary(`${move.san}. Optimal move.`);
          }
        }
      }

      // Update Left Vertical Evaluation Bar
      this.updateEvalBarDisplay(finalEvalText, winChance);

      // Update Move list with indented branch row (Handles multi-move trial sequences!)
      let branchEl = document.getElementById('activeTrialBranchRow');
      if (!branchEl) {
        branchEl = document.createElement('div');
        branchEl.className = 'walkthrough-move-branch-row';
        branchEl.id = 'activeTrialBranchRow';
        const activeBtn = document.getElementById(`moveBtn_${this.trialBaseIndex}`);
        if (activeBtn) {
          activeBtn.closest('.walkthrough-move-row').after(branchEl);
        } else {
          document.getElementById('walkthroughMoveList')?.appendChild(branchEl);
        }
      }

      let branchHtml = '<span class="branch-pipe">|</span> <span class="branch-move-label">';
      this.trialMoves.forEach((tm, idx) => {
        const ply = this.trialBaseIndex + 1 + idx;
        const isWhite = (ply % 2 === 1);
        const pColor = isWhite ? 'w' : 'b';
        let prefix = '';
        if (isWhite) {
          const mNum = Math.floor((ply + 1) / 2);
          prefix = `${mNum}. `;
        } else if (idx === 0) {
          const mNum = Math.floor(ply / 2);
          prefix = `${mNum}... `;
        } else {
          prefix = ' ';
        }

        const badgeHtml = tm.classification?.icon ? `<span class="badge-tag ${tm.classification.colorClass}">${tm.classification.icon}</span> ` : '';
        const isActive = (idx === this.trialMoves.length - 1);
        branchHtml += `${prefix}<span class="continuation-move-pill ${isActive ? 'active' : ''}">${badgeHtml}${formatSanWithSymbol(tm.san, pColor)}</span> `;
      });
      branchHtml += '</span>';
      branchEl.innerHTML = branchHtml;

      this.updateCapturedPieces();

      // Launch deep background Stockfish 19 NNUE analysis
      this.engine.analyzePosition(this.chess.fen(), 14);
    } catch (e) {
      console.warn('Move attempt error:', e);
    }
  }

  showBestMoveMode() {
    const rev = this.moveReviews[this.currentMoveIndex - 1];
    if (!rev) return;

    let best = rev.bestMove;
    if (!best) {
      if (['badge-best', 'badge-brilliant', 'badge-book', 'badge-great', 'badge-good', 'badge-solid'].includes(rev.badgeClass)) {
        const last = (this.currentMoveIndex > 0 && this.gameMoves) ? this.gameMoves[this.currentMoveIndex - 1] : null;
        if (last) best = { from: last.from, to: last.to, san: rev.san };
      } else {
        const baseFen = this.historyFens[this.currentMoveIndex - 1] || this.historyFens[0];
        const prevChess = new Chess(baseFen);
        const movingSide = prevChess.turn();
        const rsBest = GameReviewManager._rustAnalyzeBestTwo ? GameReviewManager._rustAnalyzeBestTwo(baseFen, 2) : null;
        let bestCandidate = null;
        if (rsBest && rsBest.bestFrom && rsBest.bestTo) {
          try {
            bestCandidate = prevChess.move({ from: rsBest.bestFrom, to: rsBest.bestTo, promotion: rsBest.bestPromo || undefined });
          } catch (_) {}
        }
        if (!bestCandidate) {
          const legals = prevChess.moves({ verbose: true });
          let bestScore = (movingSide === 'w') ? -999999 : 999999;
          bestCandidate = legals[0];
          for (const lm of legals) {
            prevChess.move(lm);
            const score = GameReviewManager.evaluatePeSTO(prevChess);
            prevChess.undo();
            if (movingSide === 'w' && score > bestScore) {
              bestScore = score;
              bestCandidate = lm;
            } else if (movingSide === 'b' && score < bestScore) {
              bestScore = score;
              bestCandidate = lm;
            }
          }
        }
        if (bestCandidate) {
          best = { from: bestCandidate.from, to: bestCandidate.to, san: bestCandidate.san };
          rev.bestMove = best;
        }
      }
    }
    if (!best) return;

    this.isShowingBestMove = true;
    this.exitExplanationMode(false);

    // Rewind board to position before this move so the best move arrow points from the actual piece
    const baseFen = this.historyFens[this.currentMoveIndex - 1] || this.historyFens[0];
    this.chess.load(baseFen);
    this.board.setPosition(this.chess);
    this.board.setLastMove(null, null);
    this.board.setSquareBadge(null, null);

    // 1. Update Coach Speech Bubble (Matches Image 2)
    const isBlackMove = (this.currentMoveIndex % 2 === 0);
    const pillTag = document.getElementById('walkthroughMovePill');
    if (pillTag) {
      pillTag.innerHTML = `<span class="badge-tag badge-best">★</span> ${formatSanWithSymbol(best.san, isBlackMove ? 'b' : 'w')} là nước tốt nhất`;
    }
    const evalTag = document.getElementById('walkthroughEvalPill');
    if (evalTag) evalTag.textContent = rev.eval;

    const coachText = document.getElementById('walkthroughCoachText');
    if (coachText) {
      coachText.innerHTML = `Phương án tối ưu của máy tính giúp duy trì ưu thế tốt nhất.`;
    }

    // 2. Buttons in normalActionButtons (Matches Image 2: [ 💡 Giải thích ] [ ▶ Quay lại ])
    const btnExplain = document.getElementById('btnExplainMove');
    const btnBest = document.getElementById('btnBestMove');
    const btnNext = document.getElementById('btnNextMove');
    const btnReturn = document.getElementById('btnReturnMainLine');
    if (btnExplain) btnExplain.classList.remove('hidden');
    if (btnBest) btnBest.classList.add('hidden');
    if (btnNext) btnNext.classList.add('hidden');
    if (btnReturn) btnReturn.classList.remove('hidden');

    // 3. Move list indented branch (Matches Image 2)
    document.getElementById('activeTrialBranchRow')?.remove();
    const branchEl = document.createElement('div');
    branchEl.className = 'walkthrough-move-branch-row';
    branchEl.id = 'activeTrialBranchRow';
    const activeBtn = document.getElementById(`moveBtn_${this.currentMoveIndex}`);
    if (activeBtn) {
      activeBtn.closest('.walkthrough-move-row').after(branchEl);
    }

    const moveNum = Math.floor((this.currentMoveIndex - 1) / 2) + 1;
    const prefix = isBlackMove ? `${moveNum}...` : `${moveNum}.`;
    branchEl.innerHTML = `
      <span class="branch-pipe">|</span>
      <span class="branch-move-label">
        ${prefix} <span class="continuation-move-pill active">${formatSanWithSymbol(best.san, isBlackMove ? 'b' : 'w')}</span>
      </span>
    `;

    // 4. Board: show best move arrow in cyan (#38bdf8)
    this.board.setArrows([
      { from: best.from, to: best.to, color: '#38bdf8' }
    ]);
  }

  startExplanationMode() {
    let rev = (this.currentMoveIndex > 0 && this.moveReviews) ? this.moveReviews[this.currentMoveIndex - 1] : null;
    let baseFen = this.historyFens[this.currentMoveIndex - 1] || this.historyFens[0];
    const isTrial = this.isTrialMode && this.trialMoves.length > 0;

    if (isTrial) {
      const lastTrial = this.trialMoves[this.trialMoves.length - 1];
      rev = {
        san: lastTrial.san,
        eval: document.getElementById('walkthroughEvalPill')?.textContent || '+0.00',
        badge: lastTrial.classification?.icon || '★',
        badgeClass: lastTrial.classification?.colorClass || 'badge-best'
      };
      baseFen = this.trialMoves.length === 1 ? this.trialBaseFen : this.chess.fen();
    }

    if (!rev) return;

    this.isExplaining = true;
    this.isShowingBestMove = false;

    // 1. Hide normalActionButtons, Show explanationActionButtons (Matches Image 1)
    const normalBtns = document.getElementById('normalActionButtons');
    const explainBtns = document.getElementById('explanationActionButtons');
    if (normalBtns) normalBtns.classList.add('hidden');
    if (explainBtns) explainBtns.classList.remove('hidden');

    // 2. Coach Speech Bubble (Matches Image 1: "💡 Giải thích ♜ e7   -0.06")
    const bestSan = rev.bestMove ? rev.bestMove.san : rev.san;
    const bestColor = (this.currentMoveIndex % 2 === 0) ? 'b' : 'w';
    const pillTag = document.getElementById('walkthroughMovePill');
    if (pillTag) {
      pillTag.innerHTML = `💡 Giải thích ${formatSanWithSymbol(bestSan, bestColor)}`;
    }
    const evalTag = document.getElementById('walkthroughEvalPill');
    if (evalTag) evalTag.textContent = rev.eval;

    const coachText = document.getElementById('walkthroughCoachText');
    if (coachText) {
      coachText.innerHTML = `Xem các nước tiếp theo để hiểu tại sao đây là phương án tối ưu nhất.`;
    }

    // 3. Continuation moves (dynamic multi-ply continuation if not pre-defined)
    let continuation = rev.continuation;
    if (isTrial && this.currentTrialPv && this.currentTrialPv.length > 0) {
      const sim = new Chess(this.chess.fen());
      continuation = [];
      for (const uci of this.currentTrialPv) {
        if (!uci || uci.length < 4) break;
        try {
          const m = sim.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci.slice(4, 5) || 'q' });
          if (m) continuation.push(m.san);
          else break;
        } catch (e) { break; }
      }
    }

    if (!continuation || continuation.length < 2) {
      const simChess = new Chess(baseFen);
      continuation = [];
      const firstSan = rev.bestMove ? rev.bestMove.san : rev.san;
      try {
        const m1 = simChess.move(firstSan);
        if (m1) {
          continuation.push(m1.san);
          for (let step = 0; step < 5; step++) {
            const stepBest = GameReviewManager.getBestCandidateMove(simChess);
            if (!stepBest) break;
            simChess.move(stepBest);
            continuation.push(stepBest.san);
          }
        }
      } catch (e) {
        if (continuation.length === 0) continuation = [firstSan || 'e4'];
      }
    }
    this.explanationMoves = continuation;
    this.explanationStep = 0;

    // 4. Render variation line in move list (Matches Image 1)
    document.getElementById('activeExplanationBracket')?.remove();
    document.getElementById('activeTrialBranchRow')?.remove();

    const bracketEl = document.createElement('div');
    bracketEl.className = 'walkthrough-explanation-bracket';
    bracketEl.id = 'activeExplanationBracket';

    const startPly = this.currentMoveIndex - 1;
    let html = '';
    continuation.forEach((san, i) => {
      const ply = startPly + i;
      const isWhite = (ply % 2 === 0);
      const mNum = Math.floor(ply / 2) + 1;
      const stepColor = isWhite ? 'w' : 'b';
      if (isWhite) {
        html += `<span style="font-weight:700; color:#888; margin-left:${i > 0 ? '6px' : '0'}; margin-right:3px;">${mNum}.</span>`;
      } else if (i === 0) {
        html += `<span style="font-weight:700; color:#888; margin-right:3px;">${mNum}...</span>`;
      }
      html += `<span class="continuation-move-pill ${i === 0 ? 'active' : ''}" data-step="${i}" id="expPill_${i}">${formatSanWithSymbol(san, stepColor)}</span> `;
    });
    bracketEl.innerHTML = html;

    const activeBtn = document.getElementById(`moveBtn_${this.currentMoveIndex}`);
    if (activeBtn) {
      activeBtn.closest('.walkthrough-move-row').after(bracketEl);
    }

    // Wire clicks on continuation pills
    bracketEl.querySelectorAll('.continuation-move-pill').forEach(pill => {
      pill.onclick = () => {
        const step = parseInt(pill.dataset.step, 10);
        this.showExplanationStep(step);
      };
    });

    // 5. Build FENs for each step of explanation
    const expChess = new Chess(baseFen);
    this.explanationFens = [baseFen];
    this.explanationArrows = [];

    continuation.forEach((san) => {
      try {
        const m = expChess.move(san);
        if (m) {
          this.explanationFens.push(expChess.fen());
          this.explanationArrows.push({ from: m.from, to: m.to, color: '#38bdf8' });
        }
      } catch (e) {}
    });

    // Play first step of explanation
    this.showExplanationStep(0);
  }

  showExplanationStep(step) {
    if (!this.explanationMoves || step < 0 || step >= this.explanationMoves.length) return;
    this.explanationStep = step;

    // Update active pill
    document.querySelectorAll('.continuation-move-pill').forEach((p, idx) => {
      p.classList.toggle('active', idx === step);
    });

    const targetFen = this.explanationFens[step + 1] || this.explanationFens[step];
    if (targetFen) {
      this.chess.load(targetFen);
      this.board.setPosition(this.chess);
    }

    const arr = this.explanationArrows[step];
    if (arr) {
      this.board.setArrows([arr]);
    }

    this.updateCapturedPieces();
  }

  exitExplanationMode(restorePosition = true) {
    this.isExplaining = false;
    document.getElementById('activeExplanationBracket')?.remove();

    const normalBtns = document.getElementById('normalActionButtons');
    const explainBtns = document.getElementById('explanationActionButtons');
    if (normalBtns) normalBtns.classList.remove('hidden');
    if (explainBtns) explainBtns.classList.add('hidden');

    if (restorePosition) {
      if (this.isTrialMode && this.trialMoves.length > 0) {
        this.board.setPosition(this.chess);
        const last = this.trialMoves[this.trialMoves.length - 1];
        this.board.setLastMove(last.from, last.to);
        if (last.classification) {
          this.board.setSquareBadge(last.to, last.classification.icon, last.classification.colorClass);
        }
      } else {
        this.jumpToMove(this.currentMoveIndex);
      }
    }
  }

  returnFromTrialMode() {
    const retryTarget = this._retryFailedIndex;
    this.isTrialMode = false;
    this.isRetryMode = false;
    this._retryFailedIndex = null;
    this._retryExpectedBest = null;
    this.isShowingBestMove = false;
    this.trialMoves = [];
    if (this.board) this.board.squareHighlights = {};
    document.getElementById('activeTrialBranchRow')?.remove();
    this.exitExplanationMode(false);

    const btnExplain = document.getElementById('btnExplainMove');
    const btnBest = document.getElementById('btnBestMove');
    const btnNext = document.getElementById('btnNextMove');
    const btnReturn = document.getElementById('btnReturnMainLine');
    if (btnExplain) btnExplain.classList.remove('hidden');
    if (btnBest) btnBest.classList.remove('hidden');
    if (btnNext) btnNext.classList.remove('hidden');
    if (btnReturn) {
      btnReturn.classList.add('hidden');
      btnReturn.classList.remove('btn-return-dark-wide');
    }

    const targetIdx = (retryTarget !== undefined && retryTarget !== null)
      ? retryTarget
      : ((this.trialBaseIndex !== undefined && this.trialBaseIndex !== null) ? this.trialBaseIndex : this.currentMoveIndex);
    this.jumpToMove(targetIdx);
  }

  handleSquareSelect(sq) {
    const moves = this.chess.moves({ square: sq, verbose: true });
    if (moves.length > 0) {
      this.board.selectSquare(sq, moves.map(m => ({ to: m.to, captured: !!m.captured })));
    } else {
      this.board.clearSelection();
    }
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('DOMContentLoaded', () => {
    window.app = new ChessTrainerApp();
  });
}

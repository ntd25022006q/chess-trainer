// Robust Chessboard UI Component
export class ChessBoardUI {
  constructor(containerEl, options = {}) {
    this.container = containerEl;
    this.orientation = options.orientation || 'white';
    this.onMoveAttempt = options.onMoveAttempt || null;
    this.onSquareSelect = options.onSquareSelect || null;
    this.onSquareClick = options.onSquareClick || null;

    this.selectedSquare = null;
    this.legalDestinations = [];
    this.lastMove = null;
    this.checkSquare = null;
    this.squareBadge = null; // { sq, badge, badgeClass }
    this.squareHighlights = {}; // { [sq]: colorString }
    this.specialMarkers = null; // { resignedSquare, winnerKingSquare }
    this.arrows = [];
    this.userArrows = [];
    this.userHighlights = {};
    this._rightDragFrom = null;
    this.showArrows = true;

    this.pieces = {};
    this.draggedPiece = null;

    this.createDom();
    this.bindEvents();
  }

  createDom() {
    this.container.innerHTML = `
      <div class="chessboard-wrapper">
        <div class="chessboard-inner" id="chessboardGrid"></div>
        <svg class="chessboard-arrow-overlay" id="arrowOverlay" viewBox="0 0 800 800"></svg>
        <div class="promotion-modal hidden" id="promotionModal">
          <div class="promotion-choices" id="promotionChoices"></div>
        </div>
      </div>
    `;

    this.gridEl = this.container.querySelector('#chessboardGrid');
    this.arrowSvg = this.container.querySelector('#arrowOverlay');
    this.promoModal = this.container.querySelector('#promotionModal');
    this.promoChoices = this.container.querySelector('#promotionChoices');

    this.renderBoard();
  }

  renderBoard() {
    if (!this.gridEl) return;

    const files = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
    const ranks = ['8', '7', '6', '5', '4', '3', '2', '1'];

    const displayRanks = this.orientation === 'white' ? ranks : [...ranks].reverse();
    const displayFiles = this.orientation === 'white' ? files : [...files].reverse();

    // If grid not initialized or orientation changed, build the 64 squares once
    if (!this.squareMap || this.lastRenderOrientation !== this.orientation) {
      this.gridEl.innerHTML = '';
      this.squareMap = {};
      this.lastRenderOrientation = this.orientation;

      for (let r = 0; r < 8; r++) {
        for (let f = 0; f < 8; f++) {
          const file = displayFiles[f];
          const rank = displayRanks[r];
          const sq = file + rank;
          const isLight = (file.charCodeAt(0) - 97 + parseInt(rank, 10)) % 2 !== 0;

          const sqEl = document.createElement('div');
          sqEl.className = `board-square ${isLight ? 'light' : 'dark'}`;
          sqEl.dataset.square = sq;

          if (f === 0) {
            const rankLabel = document.createElement('span');
            rankLabel.className = 'coord-label rank-label';
            rankLabel.textContent = rank;
            sqEl.appendChild(rankLabel);
          }
          if (r === 7) {
            const fileLabel = document.createElement('span');
            fileLabel.className = 'coord-label file-label';
            fileLabel.textContent = file;
            sqEl.appendChild(fileLabel);
          }

          this.gridEl.appendChild(sqEl);
          this.squareMap[sq] = sqEl;
        }
      }
    }

    // Update each existing square in-place (ZERO layout shift, zero DOM flickering!)
    for (const sq in this.squareMap) {
      const sqEl = this.squareMap[sq];

      // Highlights (user right-click annotations take visual priority)
      if (this.userHighlights && this.userHighlights[sq]) {
        sqEl.style.backgroundColor = this.userHighlights[sq];
      } else if (this.squareHighlights && this.squareHighlights[sq]) {
        sqEl.style.backgroundColor = this.squareHighlights[sq];
      } else {
        sqEl.style.backgroundColor = '';
      }

      sqEl.classList.toggle('selected', this.selectedSquare === sq);
      sqEl.classList.toggle('last-move', !!(this.lastMove && (this.lastMove.from === sq || this.lastMove.to === sq)));
      sqEl.classList.toggle('in-check', this.checkSquare === sq);

      // Piece element
      let pieceEl = sqEl.querySelector('.chess-piece');
      const piece = this.pieces[sq];
      if (piece) {
        const pieceKey = `${piece.color}${piece.type.toUpperCase()}`;
        if (!pieceEl) {
          pieceEl = document.createElement('div');
          pieceEl.className = 'chess-piece';
          pieceEl.dataset.square = sq;
          pieceEl.draggable = !!this.onMoveAttempt;
          sqEl.appendChild(pieceEl);
        }
        if (pieceEl.dataset.pieceKey !== pieceKey) {
          pieceEl.dataset.pieceKey = pieceKey;
          pieceEl.style.backgroundImage = `url('/assets/pieces/${pieceKey}.svg')`;
        }
      } else if (pieceEl) {
        pieceEl.remove();
      }

      // Floating Move Badge on Square
      let badgeEl = sqEl.querySelector('.square-badge-icon');
      if (this.squareBadge && this.squareBadge.sq === sq) {
        if (!badgeEl) {
          badgeEl = document.createElement('div');
          sqEl.appendChild(badgeEl);
        }
        badgeEl.className = `square-badge-icon ${this.squareBadge.badgeClass || ''}`;
        badgeEl.textContent = this.squareBadge.badge;
      } else if (badgeEl) {
        badgeEl.remove();
      }

      // Special Markers (Flag / Crown)
      let flagEl = sqEl.querySelector('.square-resigned-flag');
      let crownEl = sqEl.querySelector('.square-winner-crown');
      if (this.specialMarkers) {
        if (this.specialMarkers.resignedSquare === sq) {
          if (!flagEl) {
            flagEl = document.createElement('div');
            flagEl.className = 'square-resigned-flag';
            flagEl.textContent = '🚩';
            sqEl.appendChild(flagEl);
          }
        } else if (flagEl) {
          flagEl.remove();
        }
        if (this.specialMarkers.winnerKingSquare === sq) {
          if (!crownEl) {
            crownEl = document.createElement('div');
            crownEl.className = 'square-winner-crown';
            crownEl.textContent = '👑';
            sqEl.appendChild(crownEl);
          }
        } else if (crownEl) {
          crownEl.remove();
        }
      } else {
        if (flagEl) flagEl.remove();
        if (crownEl) crownEl.remove();
      }

      // Legal move hints
      let hintEl = sqEl.querySelector('.capture-hint, .move-hint');
      const legalDest = this.legalDestinations.find(d => d.to === sq);
      if (legalDest) {
        const expectedClass = legalDest.captured ? 'capture-hint' : 'move-hint';
        if (!hintEl || !hintEl.classList.contains(expectedClass)) {
          hintEl?.remove();
          hintEl = document.createElement('div');
          hintEl.className = expectedClass;
          sqEl.appendChild(hintEl);
        }
      } else if (hintEl) {
        hintEl.remove();
      }
    }

    this.renderArrows();
  }

  setPosition(chess) {
    this.pieces = {};
    if (!chess) return;
    const board = chess.board();
    for (let r = 0; r < 8; r++) {
      for (let c = 0; c < 8; c++) {
        const p = board[r][c];
        if (p) {
          const sq = String.fromCharCode(97 + c) + (8 - r);
          this.pieces[sq] = { type: p.type, color: p.color };
        }
      }
    }

    this.checkSquare = null;
    if (chess.inCheck && chess.inCheck()) {
      const turn = chess.turn();
      for (let sq in this.pieces) {
        if (this.pieces[sq].type === 'k' && this.pieces[sq].color === turn) {
          this.checkSquare = sq;
          break;
        }
      }
    }

    this.selectedSquare = null;
    this.legalDestinations = [];
    this.renderBoard();
  }

  setLastMove(from, to) {
    this.lastMove = (from && to) ? { from, to } : null;
    this.renderBoard();
  }

  setSquareBadge(sq, badge, badgeClass = '') {
    this.squareBadge = (sq && badge) ? { sq, badge, badgeClass } : null;
    this.renderBoard();
  }

  setSpecialMarkers(markers) {
    this.specialMarkers = markers || null;
    this.renderBoard();
  }

  setSquareHighlights(highlights) {
    this.squareHighlights = highlights || {};
    this.renderBoard();
  }

  // Atomic batch update for move navigation: updates pieces, lastMove, badge, markers, highlights with a SINGLE renderBoard()
  updateMoveState({ chess = null, lastMove = null, squareBadge = null, squareHighlights = null, specialMarkers = null } = {}) {
    if (chess && typeof chess.board === 'function') {
      this.pieces = {};
      const boardArr = chess.board();
      const files = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
      for (let r = 0; r < 8; r++) {
        for (let c = 0; c < 8; c++) {
          const p = boardArr[r][c];
          if (p) {
            const sq = `${files[c]}${8 - r}`;
            this.pieces[sq] = { type: p.type, color: p.color };
          }
        }
      }
    }
    this.lastMove = lastMove ? { from: lastMove.from, to: lastMove.to } : null;
    this.squareBadge = squareBadge ? { sq: squareBadge.sq, badge: squareBadge.badge, badgeClass: squareBadge.badgeClass || '' } : null;
    this.squareHighlights = squareHighlights || {};
    this.userArrows = [];
    this.userHighlights = {};
    this.specialMarkers = specialMarkers || null;
    this.renderBoard();
  }

  setArrows(arrowList) {
    this.arrows = arrowList || [];
    this.renderArrows();
  }

  selectSquare(sq, legalDests = []) {
    this.selectedSquare = sq;
    this.legalDestinations = legalDests;
    this.renderBoard();
  }

  clearSelection() {
    this.selectedSquare = null;
    this.legalDestinations = [];
    this.renderBoard();
  }

  clearHighlights() {
    this.lastMove = null;
    this.checkSquare = null;
    this.squareBadge = null;
    this.renderBoard();
  }

  setBestMoveArrow(from, to, color = '#10b981') {
    this.arrows = [{ from, to, color }];
    this.renderArrows();
  }

  clearArrows() {
    this.arrows = [];
    this.renderArrows();
  }

  toggleArrows(show) {
    this.showArrows = show;
    this.renderArrows();
  }

  setOrientation(color) {
    if (this.orientation !== color) {
      this.orientation = color;
      this.renderBoard();
    }
  }

  flip() {
    this.setOrientation(this.orientation === 'white' ? 'black' : 'white');
  }

  getSquareCoords(sq) {
    const files = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
    const ranks = ['8', '7', '6', '5', '4', '3', '2', '1'];
    const displayRanks = this.orientation === 'white' ? ranks : [...ranks].reverse();
    const displayFiles = this.orientation === 'white' ? files : [...files].reverse();

    const col = displayFiles.indexOf(sq[0]);
    const row = displayRanks.indexOf(sq[1]);
    if (col === -1 || row === -1) return null;

    const squareSize = 100;
    return {
      x: col * squareSize + squareSize / 2,
      y: row * squareSize + squareSize / 2
    };
  }

  createArrowPath(fromCoord, toCoord, shaftWidth = 16, headSize = 36) {
    const dx = toCoord.x - fromCoord.x;
    const dy = toCoord.y - fromCoord.y;
    const absDx = Math.abs(dx);
    const absDy = Math.abs(dy);

    // Authentic Chess.com 90-degree L-shaped arrow for Knight moves (100x200 or 200x100 on 800x800 grid)
    if ((absDx === 100 && absDy === 200) || (absDx === 200 && absDy === 100)) {
      const ux1 = absDx === 200 ? Math.sign(dx) : 0;
      const uy1 = absDy === 200 ? Math.sign(dy) : 0;
      const ux2 = absDx === 100 ? Math.sign(dx) : 0;
      const uy2 = absDy === 100 ? Math.sign(dy) : 0;

      const halfShaft = shaftWidth / 2;
      const halfHead = (headSize * 1.1) / 2;
      const barbOffset = headSize * 0.15;
      const sx = fromCoord.x + ux1 * 22;
      const sy = fromCoord.y + uy1 * 22;
      const cx = fromCoord.x + ux1 * 200;
      const cy = fromCoord.y + uy1 * 200;
      const bx = toCoord.x - ux2 * headSize;
      const by = toCoord.y - uy2 * headSize;
      const barbX = bx + ux2 * barbOffset;
      const barbY = by + uy2 * barbOffset;

      return `M ${sx - ux2 * halfShaft} ${sy - uy2 * halfShaft} ` +
             `L ${cx - ux2 * halfShaft + ux1 * halfShaft} ${cy - uy2 * halfShaft + uy1 * halfShaft} ` +
             `L ${barbX + ux1 * halfShaft} ${barbY + uy1 * halfShaft} ` +
             `L ${bx + ux1 * halfHead} ${by + uy1 * halfHead} ` +
             `L ${toCoord.x - ux2 * 4} ${toCoord.y - uy2 * 4} ` +
             `L ${bx - ux1 * halfHead} ${by - uy1 * halfHead} ` +
             `L ${barbX - ux1 * halfShaft} ${barbY - uy1 * halfShaft} ` +
             `L ${cx + ux2 * halfShaft - ux1 * halfShaft} ${cy + uy2 * halfShaft - uy1 * halfShaft} ` +
             `L ${sx + ux2 * halfShaft} ${sy + uy2 * halfShaft} Z`;
    }

    const len = Math.hypot(dx, dy);
    if (len < headSize) return '';
    const ux = dx / len;
    const uy = dy / len;
    const px = -uy;
    const py = ux;

    const bx = toCoord.x - ux * headSize;
    const by = toCoord.y - uy * headSize;
    const halfShaft = shaftWidth / 2;
    const halfHead = (headSize * 1.1) / 2;

    // Barbed arrowhead indentation
    const barbOffset = headSize * 0.15;
    const barbX = bx + ux * barbOffset;
    const barbY = by + uy * barbOffset;

    const startOffset = 22;
    const sx = fromCoord.x + ux * startOffset;
    const sy = fromCoord.y + uy * startOffset;

    return `M ${sx + px * halfShaft} ${sy + py * halfShaft} ` +
           `L ${barbX + px * halfShaft} ${barbY + py * halfShaft} ` +
           `L ${bx + px * halfHead} ${by + py * halfHead} ` +
           `L ${toCoord.x - ux * 4} ${toCoord.y - uy * 4} ` +
           `L ${bx - px * halfHead} ${by - py * halfHead} ` +
           `L ${barbX - px * halfShaft} ${barbY - py * halfShaft} ` +
           `L ${sx - px * halfShaft} ${sy - py * halfShaft} Z`;
  }

  _drawArrowObj(arr) {
    const fromCoord = this.getSquareCoords(arr.from);
    const toCoord = this.getSquareCoords(arr.to);
    if (!fromCoord || !toCoord) return;

    const pathData = this.createArrowPath(fromCoord, toCoord, arr.width || 16, arr.headSize || 36);
    if (!pathData) return;

    const pathEl = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    pathEl.setAttribute('d', pathData);
    pathEl.setAttribute('fill', arr.color || '#81b64c');
    pathEl.setAttribute('opacity', arr.opacity || '0.85');
    this.arrowSvg.appendChild(pathEl);
  }

  renderArrows() {
    if (!this.arrowSvg) return;
    this.arrowSvg.innerHTML = '';

    if (this.showArrows && this.arrows && this.arrows.length > 0) {
      this.arrows.forEach((arr) => this._drawArrowObj(arr));
    }
    if (this.userArrows && this.userArrows.length > 0) {
      this.userArrows.forEach((arr) => this._drawArrowObj(arr));
    }
  }

  bindEvents() {
    // Chess.com Right-Click Annotations (Highlights + User Arrows)
    this.gridEl.addEventListener('contextmenu', (e) => e.preventDefault());

    this.gridEl.addEventListener('mousedown', (e) => {
      if (e.button === 2) {
        const sqEl = e.target.closest('.board-square');
        this._rightDragFrom = sqEl ? sqEl.dataset.square : null;
      }
    });

    this.gridEl.addEventListener('mouseup', (e) => {
      if (e.button !== 2 || !this._rightDragFrom) return;
      const sqEl = e.target.closest('.board-square');
      const toSq = sqEl ? sqEl.dataset.square : null;
      const fromSq = this._rightDragFrom;
      this._rightDragFrom = null;
      if (!toSq) return;

      const color = e.shiftKey
        ? 'rgba(129, 182, 76, 0.72)'
        : (e.altKey ? 'rgba(56, 189, 248, 0.72)' : (e.ctrlKey ? 'rgba(245, 158, 11, 0.72)' : 'rgba(235, 97, 80, 0.72)'));

      if (fromSq === toSq) {
        if (this.userHighlights[toSq] === color) {
          delete this.userHighlights[toSq];
        } else {
          this.userHighlights[toSq] = color;
        }
        this.renderBoard();
      } else {
        const arrowColor = e.shiftKey ? '#81b64c' : (e.altKey ? '#38bdf8' : 'rgba(255, 170, 0, 0.9)');
        const idx = this.userArrows.findIndex(a => a.from === fromSq && a.to === toSq);
        if (idx >= 0) {
          this.userArrows.splice(idx, 1);
        } else {
          this.userArrows.push({ from: fromSq, to: toSq, color: arrowColor, opacity: '0.88' });
        }
        this.renderArrows();
      }
    });

    this.gridEl.addEventListener('click', (e) => {
      if (e.button === 0 && (this.userArrows.length > 0 || Object.keys(this.userHighlights).length > 0)) {
        this.userArrows = [];
        this.userHighlights = {};
        this.renderArrows();
        this.renderBoard();
      }
      const sqEl = e.target.closest('.board-square');
      if (!sqEl) return;
      const clickedSq = sqEl.dataset.square;

      if (this.onSquareClick) {
        const handled = this.onSquareClick(clickedSq);
        if (handled) return;
      }

      if (!this.onMoveAttempt) {
        return;
      }

      if (this.selectedSquare && this.selectedSquare !== clickedSq) {
        const isLegal = this.legalDestinations.some(d => d.to === clickedSq);
        if (isLegal && this.onMoveAttempt) {
          this.onMoveAttempt(this.selectedSquare, clickedSq, 'q');
          return;
        }
      }

      if (this.pieces[clickedSq] && this.onSquareSelect) {
        this.onSquareSelect(clickedSq);
      } else {
        this.selectedSquare = null;
        this.legalDestinations = [];
        this.renderBoard();
      }
    });

    this.gridEl.addEventListener('dragstart', (e) => {
      if (!this.onMoveAttempt) {
        e.preventDefault();
        return;
      }
      const pieceEl = e.target.closest('.chess-piece');
      if (!pieceEl) return;
      const sq = pieceEl.dataset.square;
      e.dataTransfer.setData('text/plain', sq);
      this.draggedPiece = sq;
      if (this.onSquareSelect) this.onSquareSelect(sq);
    });

    this.gridEl.addEventListener('dragover', (e) => e.preventDefault());

    this.gridEl.addEventListener('drop', (e) => {
      e.preventDefault();
      if (!this.onMoveAttempt) return;
      const sqEl = e.target.closest('.board-square');
      if (!sqEl || !this.draggedPiece) return;
      const targetSq = sqEl.dataset.square;
      if (this.draggedPiece !== targetSq && this.onMoveAttempt) {
        this.onMoveAttempt(this.draggedPiece, targetSq, 'q');
      }
      this.draggedPiece = null;
    });

    // Mobile Touch Drag-and-Drop Support (Chess.com mobile parity)
    this.touchDragFrom = null;
    this.touchGhost = null;

    const cleanupTouchGhost = () => {
      if (this.touchGhost) {
        this.touchGhost.remove();
        this.touchGhost = null;
      }
      this.touchDragFrom = null;
    };

    this.gridEl.addEventListener('touchstart', (e) => {
      if (!this.onMoveAttempt || !e.touches || e.touches.length !== 1) return;
      const pieceEl = e.target.closest('.chess-piece');
      if (!pieceEl) return;
      const sq = pieceEl.dataset.square;
      if (!sq) return;

      this.touchDragFrom = sq;
      if (this.onSquareSelect) this.onSquareSelect(sq);

      const touch = e.touches[0];
      const rect = pieceEl.getBoundingClientRect();
      const ghost = document.createElement('div');
      ghost.className = 'touch-drag-ghost';
      ghost.style.width = `${rect.width * 1.15}px`;
      ghost.style.height = `${rect.height * 1.15}px`;
      ghost.style.backgroundImage = pieceEl.style.backgroundImage;
      ghost.style.transform = `translate3d(${touch.clientX - (rect.width * 1.15) / 2}px, ${touch.clientY - (rect.height * 1.15) / 2}px, 0)`;
      document.body.appendChild(ghost);
      this.touchGhost = ghost;
    }, { passive: true });

    this.gridEl.addEventListener('touchmove', (e) => {
      if (!this.touchDragFrom || !this.touchGhost || !e.touches || e.touches.length !== 1) return;
      e.preventDefault();
      const touch = e.touches[0];
      const w = this.touchGhost.offsetWidth || 56;
      const h = this.touchGhost.offsetHeight || 56;
      this.touchGhost.style.transform = `translate3d(${touch.clientX - w / 2}px, ${touch.clientY - h / 2}px, 0)`;
    }, { passive: false });

    this.gridEl.addEventListener('touchend', (e) => {
      if (!this.touchDragFrom) return;
      const fromSq = this.touchDragFrom;
      const touch = e.changedTouches && e.changedTouches[0];
      cleanupTouchGhost();
      if (!touch || !this.onMoveAttempt) return;
      const hit = document.elementFromPoint(touch.clientX, touch.clientY);
      const targetEl = hit ? hit.closest('.board-square') : null;
      const targetSq = targetEl ? targetEl.dataset.square : null;
      if (targetSq && targetSq !== fromSq) {
        const isLegal = this.legalDestinations.some(d => d.to === targetSq);
        if (isLegal) {
          this.onMoveAttempt(fromSq, targetSq, 'q');
        }
      }
    });

    this.gridEl.addEventListener('touchcancel', cleanupTouchGhost);
  }
}

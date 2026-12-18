// Ultra-Fast Rust WebAssembly Chess Engine & PeSTO Tapered Evaluator
// 1:1 Mathematical Parity with GameReviewManager (PeSTO + 3-ply Alpha-Beta Quiescence)

const EMPTY: u8 = 0;
const PAWN: u8 = 1;
const KNIGHT: u8 = 2;
const BISHOP: u8 = 3;
const ROOK: u8 = 4;
const QUEEN: u8 = 5;
const KING: u8 = 6;

const WHITE: u8 = 0;
const BLACK: u8 = 1;

const FLAG_NONE: u8 = 0;
const FLAG_EP: u8 = 1;
const FLAG_CASTLE: u8 = 2;
const FLAG_DOUBLE_PUSH: u8 = 3;

const PESTO_MG_VALUE: [i32; 7] = [0, 82, 337, 365, 477, 1025, 0];
const PESTO_EG_VALUE: [i32; 7] = [0, 94, 281, 297, 512, 936, 0];
const PESTO_PHASE_INC: [i32; 7] = [0, 0, 1, 1, 2, 4, 0];
const PIECE_VALUES: [i32; 7] = [0, 100, 320, 330, 500, 900, 20000];

const MG_PAWN: [i32; 64] = [
      0,   0,   0,   0,   0,   0,  0,   0,
     98, 134,  61,  95,  68, 126, 34, -11,
     -6,   7,  26,  31,  65,  56, 25, -20,
    -14,  13,   6,  21,  23,  12, 17, -23,
    -27,  -2,  -5,  12,  17,   6, 10, -25,
    -26,  -4,  -4, -10,   3,   3, 33, -12,
    -35,  -1, -20, -23, -15,  24, 38, -22,
      0,   0,   0,   0,   0,   0,  0,   0,
];
const MG_KNIGHT: [i32; 64] = [
    -167, -89, -34, -49,  61, -97, -15, -107,
     -73, -41,  72,  36,  23,  62,   7,  -17,
     -47,  60,  37,  65,  84, 129,  73,   44,
      -9,  17,  19,  53,  37,  69,  18,   22,
     -13,   4,  16,  13,  28,  19,  21,   -8,
     -23,  -9,  12,  10,  19,  17,  25,  -16,
     -29, -53, -12,  -3,  -1,  18, -14,  -19,
    -105, -21, -58, -33, -17, -28, -19,  -23,
];
const MG_BISHOP: [i32; 64] = [
    -29,   4, -82, -37, -25, -42,   7,  -8,
    -26,  16, -18, -13,  30,  59,  18, -47,
    -16,  37,  43,  40,  35,  50,  37,  -2,
     -4,   5,  19,  50,  37,  37,   7,  -2,
     -6,  13,  13,  26,  34,  12,  10,   4,
      0,  15,  15,  15,  14,  27,  18,  10,
      4,  15,  16,   0,   7,  21,  33,   1,
    -33,  -3, -14, -21, -13, -12, -39, -21,
];
const MG_ROOK: [i32; 64] = [
     32,  42,  32,  51, 63,  9,  31,  43,
     27,  32,  58,  62, 80, 67,  26,  44,
     -5,  19,  26,  36, 17, 45,  61,  16,
    -24, -11,   7,  26, 24, 35,  -8, -20,
    -36, -26, -12,  -1,  9, -7,   6, -23,
    -45, -25, -16, -17,  3,  0,  -5, -33,
    -44, -16, -20,  -9, -1, 11,  -6, -71,
    -19, -13,   1,  17, 16,  7, -37, -26,
];
const MG_QUEEN: [i32; 64] = [
    -28,   0,  29,  12,  59,  44,  43,  45,
    -24, -39,  -5,   1, -16,  57,  28,  54,
    -13, -17,   7,   8,  29,  56,  47,  57,
    -27, -27, -16, -16,  -1,  17,  -2,   1,
     -9, -26,  -9, -10,  -2,  -4,   3,  -3,
    -14,   2, -11,  -2,  -5,   2,  14,   5,
    -35,  -8,  11,   2,   8,  15,  -3,   1,
     -1, -18,  -9,  10, -15, -25, -31, -50,
];
const MG_KING: [i32; 64] = [
    -65,  23,  16, -15, -56, -34,   2,  13,
     29,  -1, -20,  -7,  -8,  -4, -38, -29,
     -9,  24,   2, -16, -20,   6,  22, -22,
    -17, -20, -12, -27, -30, -25, -14, -36,
    -49,  -1, -27, -39, -46, -44, -33, -51,
    -14, -14, -22, -46, -44, -30, -15, -27,
      1,   7,  -8, -64, -43, -16,   9,   8,
    -15,  36,  12, -54,   8, -28,  24,  14,
];

const EG_PAWN: [i32; 64] = [
      0,   0,   0,   0,   0,   0,   0,   0,
    178, 173, 158, 134, 147, 132, 165, 187,
     94, 100,  85,  67,  56,  53,  82,  84,
     32,  24,  13,   5,  -2,   4,  17,  17,
     13,   9,  -3,  -7,  -7,  -8,   3,  -1,
      4,   7,  -6,   1,   0,  -5,  -1,  -8,
     13,   8,   8,  10,  13,   0,   2,  -7,
      0,   0,   0,   0,   0,   0,   0,   0,
];
const EG_KNIGHT: [i32; 64] = [
    -58, -38, -13, -28, -31, -27, -63, -99,
    -25,  -8, -25,  -2,  -9, -25, -24, -52,
    -24, -20,  10,   9,  -1,  -9, -19, -41,
    -17,   3,  22,  22,  22,  11,   8, -18,
    -18,  -6,  16,  25,  16,  17,   4, -18,
    -23,  -3,  -1,  15,  10,  -3, -20, -22,
    -42, -20, -10,  -5,  -2, -20, -23, -44,
    -29, -51, -23, -15, -22, -18, -50, -64,
];
const EG_BISHOP: [i32; 64] = [
    -14, -21, -11,  -8,  -7,  -9, -17, -24,
     -8,  -4,   7, -12,  -3, -13,  -4, -14,
      2,  -8,   0,  -1,  -2,   6,   0,   4,
     -3,   9,  12,   9,  14,  10,   3,   2,
     -6,   3,  13,  19,   7,  10,  -3,  -9,
     -3,   9,  10,  11,  13,  10,  11,  -3,
     -7,  -4,   5,  -7,   5,  -3,  -7, -10,
    -18,  -6,  -9,  -9, -13,  -7, -11, -13,
];
const EG_ROOK: [i32; 64] = [
     13,  10,  18,  15,  12,  12,   8,   5,
     11,  13,  13,  11,  -3,   3,   8,   3,
      7,   7,   7,   5,   4,  -3,  -5,  -3,
      4,   3,  13,   1,   2,   1,  -1,   2,
      3,   5,   8,   4,  -5,  -6,  -8, -11,
     -4,   0,  -5,  -1,  -7, -12,  -8, -16,
     -6,  -6,   0,   2,  -9,  -9, -11,  -3,
     -9,   2,   3,  -1,  -5, -13,   4, -20,
];
const EG_QUEEN: [i32; 64] = [
     -9,  22,  22,  27,  27,  19,  10,  20,
    -17,  20,  32,  41,  58,  25,  30,   0,
    -20,   6,   9,  49,  47,  35,  19,   9,
      3,  22,  24,  45,  57,  40,  57,  36,
    -18,  28,  19,  47,  31,  34,  39,  18,
    -16, -27,  15,   6,   9,  17,  10,   5,
    -22, -23, -30, -16, -16, -23, -36, -32,
    -33, -28, -22, -43,  -5, -32, -20, -41,
];
const EG_KING: [i32; 64] = [
    -74, -35, -18, -18, -11,  15,   4, -17,
    -12,  17,  14,  17,  17,  38,  23,  11,
     10,  17,  23,  15,  20,  45,  44,  13,
     -8,  22,  24,  27,  26,  33,  26,   3,
    -18,  -4,  21,  24,  27,  23,   9, -11,
    -19,  -3,  11,  21,  23,  16,   7,  -9,
    -27, -11,   4,  13,  14,   4,  -5, -17,
    -53, -34, -21, -11, -28, -14, -24, -43,
];

#[inline(always)]
fn mg_table(ptype: u8, sq: usize) -> i32 {
    match ptype {
        PAWN => MG_PAWN[sq],
        KNIGHT => MG_KNIGHT[sq],
        BISHOP => MG_BISHOP[sq],
        ROOK => MG_ROOK[sq],
        QUEEN => MG_QUEEN[sq],
        KING => MG_KING[sq],
        _ => 0,
    }
}

#[inline(always)]
fn eg_table(ptype: u8, sq: usize) -> i32 {
    match ptype {
        PAWN => EG_PAWN[sq],
        KNIGHT => EG_KNIGHT[sq],
        BISHOP => EG_BISHOP[sq],
        ROOK => EG_ROOK[sq],
        QUEEN => EG_QUEEN[sq],
        KING => EG_KING[sq],
        _ => 0,
    }
}

#[derive(Copy, Clone, Default)]
struct Move {
    from: u8,
    to: u8,
    promo: u8,
    flags: u8,
    captured: u8,
    piece: u8,
}

#[derive(Copy, Clone)]
struct Undo {
    captured: u8,
    castling: u8,
    ep_sq: i8,
    halfmove: u16,
    king_sq: [u8; 2],
}

#[derive(Clone)]
struct Board {
    sq: [u8; 64],
    turn: u8,
    castling: u8, // bit 0: K, bit 1: Q, bit 2: k, bit 3: q
    ep_sq: i8,
    halfmove: u16,
    king_sq: [u8; 2],
}

impl Board {
    fn from_fen(fen: &[u8]) -> Option<Self> {
        let mut b = Board {
            sq: [EMPTY; 64],
            turn: WHITE,
            castling: 0,
            ep_sq: -1,
            halfmove: 0,
            king_sq: [60, 4],
        };

        let mut i = 0;
        let n = fen.len();
        while i < n && fen[i] == b' ' {
            i += 1;
        }

        // 1. Piece placement
        let mut r: usize = 0;
        let mut c: usize = 0;
        while i < n && fen[i] != b' ' {
            let ch = fen[i];
            i += 1;
            if ch == b'/' {
                r += 1;
                c = 0;
            } else if ch >= b'1' && ch <= b'8' {
                c += (ch - b'0') as usize;
            } else {
                if r >= 8 || c >= 8 {
                    return None;
                }
                let idx = r * 8 + c;
                let piece = match ch {
                    b'P' => PAWN,
                    b'N' => KNIGHT,
                    b'B' => BISHOP,
                    b'R' => ROOK,
                    b'Q' => QUEEN,
                    b'K' => {
                        b.king_sq[WHITE as usize] = idx as u8;
                        KING
                    }
                    b'p' => 8 | PAWN,
                    b'n' => 8 | KNIGHT,
                    b'b' => 8 | BISHOP,
                    b'r' => 8 | ROOK,
                    b'q' => 8 | QUEEN,
                    b'k' => {
                        b.king_sq[BLACK as usize] = idx as u8;
                        8 | KING
                    }
                    _ => return None,
                };
                b.sq[idx] = piece;
                c += 1;
            }
        }

        // 2. Active color
        while i < n && fen[i] == b' ' {
            i += 1;
        }
        if i >= n {
            return None;
        }
        b.turn = if fen[i] == b'b' { BLACK } else { WHITE };
        while i < n && fen[i] != b' ' {
            i += 1;
        }

        // 3. Castling
        while i < n && fen[i] == b' ' {
            i += 1;
        }
        while i < n && fen[i] != b' ' {
            match fen[i] {
                b'K' => b.castling |= 1,
                b'Q' => b.castling |= 2,
                b'k' => b.castling |= 4,
                b'q' => b.castling |= 8,
                _ => {}
            }
            i += 1;
        }

        // 4. En passant
        while i < n && fen[i] == b' ' {
            i += 1;
        }
        if i < n && fen[i] != b'-' {
            if i + 1 < n && fen[i] >= b'a' && fen[i] <= b'h' && fen[i + 1] >= b'1' && fen[i + 1] <= b'8' {
                let f = (fen[i] - b'a') as i8;
                let rk = (8 - (fen[i + 1] - b'0')) as i8;
                b.ep_sq = rk * 8 + f;
            }
        }
        while i < n && fen[i] != b' ' {
            i += 1;
        }

        // 5. Halfmove clock
        while i < n && fen[i] == b' ' {
            i += 1;
        }
        let mut hm: u16 = 0;
        while i < n && fen[i] >= b'0' && fen[i] <= b'9' {
            hm = hm.saturating_mul(10).saturating_add((fen[i] - b'0') as u16);
            i += 1;
        }
        b.halfmove = hm;

        Some(b)
    }

    #[inline(always)]
    fn is_square_attacked(&self, sq_idx: u8, by_color: u8) -> bool {
        let r = (sq_idx / 8) as i32;
        let c = (sq_idx % 8) as i32;
        let color_bit = if by_color == BLACK { 8 } else { 0 };

        // Pawns
        if by_color == WHITE {
            if r + 1 < 8 {
                if c - 1 >= 0 && self.sq[((r + 1) * 8 + (c - 1)) as usize] == (PAWN) {
                    return true;
                }
                if c + 1 < 8 && self.sq[((r + 1) * 8 + (c + 1)) as usize] == (PAWN) {
                    return true;
                }
            }
        } else {
            if r - 1 >= 0 {
                if c - 1 >= 0 && self.sq[((r - 1) * 8 + (c - 1)) as usize] == (8 | PAWN) {
                    return true;
                }
                if c + 1 < 8 && self.sq[((r - 1) * 8 + (c + 1)) as usize] == (8 | PAWN) {
                    return true;
                }
            }
        }

        // Knights
        const KNIGHT_DELTAS: [(i32, i32); 8] = [
            (-2, -1), (-2, 1), (-1, -2), (-1, 2),
            (1, -2), (1, 2), (2, -1), (2, 1),
        ];
        let target_n = color_bit | KNIGHT;
        for (dr, dc) in KNIGHT_DELTAS {
            let nr = r + dr;
            let nc = c + dc;
            if nr >= 0 && nr < 8 && nc >= 0 && nc < 8 {
                if self.sq[(nr * 8 + nc) as usize] == target_n {
                    return true;
                }
            }
        }

        // King
        const KING_DELTAS: [(i32, i32); 8] = [
            (-1, -1), (-1, 0), (-1, 1),
            (0, -1),           (0, 1),
            (1, -1),  (1, 0),  (1, 1),
        ];
        let target_k = color_bit | KING;
        for (dr, dc) in KING_DELTAS {
            let nr = r + dr;
            let nc = c + dc;
            if nr >= 0 && nr < 8 && nc >= 0 && nc < 8 {
                if self.sq[(nr * 8 + nc) as usize] == target_k {
                    return true;
                }
            }
        }

        // Orthogonal sliders (Rook, Queen)
        const ORTHO_DIRS: [(i32, i32); 4] = [(-1, 0), (1, 0), (0, -1), (0, 1)];
        let target_r = color_bit | ROOK;
        let target_q = color_bit | QUEEN;
        for (dr, dc) in ORTHO_DIRS {
            let mut nr = r + dr;
            let mut nc = c + dc;
            while nr >= 0 && nr < 8 && nc >= 0 && nc < 8 {
                let p = self.sq[(nr * 8 + nc) as usize];
                if p != EMPTY {
                    if p == target_r || p == target_q {
                        return true;
                    }
                    break;
                }
                nr += dr;
                nc += dc;
            }
        }

        // Diagonal sliders (Bishop, Queen)
        const DIAG_DIRS: [(i32, i32); 4] = [(-1, -1), (-1, 1), (1, -1), (1, 1)];
        let target_b = color_bit | BISHOP;
        for (dr, dc) in DIAG_DIRS {
            let mut nr = r + dr;
            let mut nc = c + dc;
            while nr >= 0 && nr < 8 && nc >= 0 && nc < 8 {
                let p = self.sq[(nr * 8 + nc) as usize];
                if p != EMPTY {
                    if p == target_b || p == target_q {
                        return true;
                    }
                    break;
                }
                nr += dr;
                nc += dc;
            }
        }

        false
    }

    #[inline(always)]
    fn in_check(&self, side: u8) -> bool {
        self.is_square_attacked(self.king_sq[side as usize], side ^ 1)
    }

    fn make_move(&mut self, m: Move) -> Undo {
        let undo = Undo {
            captured: m.captured,
            castling: self.castling,
            ep_sq: self.ep_sq,
            halfmove: self.halfmove,
            king_sq: self.king_sq,
        };

        let us = self.turn;
        let p = self.sq[m.from as usize];
        let ptype = p & 7;

        self.sq[m.from as usize] = EMPTY;
        if m.promo != 0 {
            self.sq[m.to as usize] = (if us == BLACK { 8 } else { 0 }) | m.promo;
        } else {
            self.sq[m.to as usize] = p;
        }

        if m.flags == FLAG_EP {
            let cap_sq = if us == WHITE { m.to + 8 } else { m.to - 8 };
            self.sq[cap_sq as usize] = EMPTY;
        } else if m.flags == FLAG_CASTLE {
            if m.to == 62 {
                self.sq[61] = self.sq[63];
                self.sq[63] = EMPTY;
            } else if m.to == 58 {
                self.sq[59] = self.sq[56];
                self.sq[56] = EMPTY;
            } else if m.to == 6 {
                self.sq[5] = self.sq[7];
                self.sq[7] = EMPTY;
            } else if m.to == 2 {
                self.sq[3] = self.sq[0];
                self.sq[0] = EMPTY;
            }
        }

        if ptype == KING {
            self.king_sq[us as usize] = m.to;
        }

        // Update castling rights
        const CASTLING_MASK: [u8; 64] = {
            let mut mask = [15u8; 64];
            mask[0] = 15 ^ 8;  // a8
            mask[4] = 15 ^ 12; // e8
            mask[7] = 15 ^ 4;  // h8
            mask[56] = 15 ^ 2; // a1
            mask[60] = 15 ^ 3; // e1
            mask[63] = 15 ^ 1; // h1
            mask
        };
        self.castling &= CASTLING_MASK[m.from as usize] & CASTLING_MASK[m.to as usize];

        if m.flags == FLAG_DOUBLE_PUSH {
            self.ep_sq = if us == WHITE { (m.to + 8) as i8 } else { (m.to - 8) as i8 };
        } else {
            self.ep_sq = -1;
        }

        if ptype == PAWN || m.captured != 0 {
            self.halfmove = 0;
        } else {
            self.halfmove += 1;
        }

        self.turn ^= 1;
        undo
    }

    fn unmake_move(&mut self, m: Move, undo: Undo) {
        self.turn ^= 1;
        let us = self.turn;

        self.castling = undo.castling;
        self.ep_sq = undo.ep_sq;
        self.halfmove = undo.halfmove;
        self.king_sq = undo.king_sq;

        let moved_piece = if m.promo != 0 {
            (if us == BLACK { 8 } else { 0 }) | PAWN
        } else {
            self.sq[m.to as usize]
        };

        self.sq[m.from as usize] = moved_piece;

        if m.flags == FLAG_EP {
            self.sq[m.to as usize] = EMPTY;
            let cap_sq = if us == WHITE { m.to + 8 } else { m.to - 8 };
            self.sq[cap_sq as usize] = (if us == WHITE { 8 } else { 0 }) | PAWN;
        } else {
            self.sq[m.to as usize] = undo.captured;
            if m.flags == FLAG_CASTLE {
                if m.to == 62 {
                    self.sq[63] = self.sq[61];
                    self.sq[61] = EMPTY;
                } else if m.to == 58 {
                    self.sq[56] = self.sq[59];
                    self.sq[59] = EMPTY;
                } else if m.to == 6 {
                    self.sq[7] = self.sq[5];
                    self.sq[5] = EMPTY;
                } else if m.to == 2 {
                    self.sq[0] = self.sq[3];
                    self.sq[3] = EMPTY;
                }
            }
        }
    }

    fn generate_pseudo_legal(&self, out: &mut [Move; 256]) -> usize {
        let mut count = 0usize;
        let us = self.turn;
        let us_bit = if us == BLACK { 8 } else { 0 };

        macro_rules! push_move {
            ($from:expr, $to:expr, $promo:expr, $flags:expr, $cap:expr, $piece:expr) => {
                if count < 256 {
                    out[count] = Move {
                        from: $from,
                        to: $to,
                        promo: $promo,
                        flags: $flags,
                        captured: $cap,
                        piece: $piece,
                    };
                    count += 1;
                }
            };
        }

        for sq in 0..64 {
            let p = self.sq[sq];
            if p == EMPTY || (p & 8) != us_bit {
                continue;
            }
            let ptype = p & 7;
            let r = (sq / 8) as i32;
            let c = (sq % 8) as i32;
            let sq_u8 = sq as u8;

            match ptype {
                PAWN => {
                    let dir: i32 = if us == WHITE { -1 } else { 1 };
                    let start_r: i32 = if us == WHITE { 6 } else { 1 };
                    let promo_r: i32 = if us == WHITE { 0 } else { 7 };

                    let nr = r + dir;
                    if nr >= 0 && nr < 8 {
                        let fwd = (nr * 8 + c) as usize;
                        if self.sq[fwd] == EMPTY {
                            if nr == promo_r {
                                for pr in [QUEEN, ROOK, BISHOP, KNIGHT] {
                                    push_move!(sq_u8, fwd as u8, pr, FLAG_NONE, EMPTY, PAWN);
                                }
                            } else {
                                push_move!(sq_u8, fwd as u8, 0, FLAG_NONE, EMPTY, PAWN);
                                if r == start_r {
                                    let fwd2 = ((r + 2 * dir) * 8 + c) as usize;
                                    if self.sq[fwd2] == EMPTY {
                                        push_move!(sq_u8, fwd2 as u8, 0, FLAG_DOUBLE_PUSH, EMPTY, PAWN);
                                    }
                                }
                            }
                        }

                        // Captures
                        for dc in [-1i32, 1i32] {
                            let nc = c + dc;
                            if nc >= 0 && nc < 8 {
                                let cap_sq = (nr * 8 + nc) as usize;
                                let target = self.sq[cap_sq];
                                if target != EMPTY && (target & 8) != us_bit {
                                    if nr == promo_r {
                                        for pr in [QUEEN, ROOK, BISHOP, KNIGHT] {
                                            push_move!(sq_u8, cap_sq as u8, pr, FLAG_NONE, target, PAWN);
                                        }
                                    } else {
                                        push_move!(sq_u8, cap_sq as u8, 0, FLAG_NONE, target, PAWN);
                                    }
                                } else if self.ep_sq == cap_sq as i8 {
                                    let ep_cap = (if us == WHITE { 8 } else { 0 }) | PAWN;
                                    push_move!(sq_u8, cap_sq as u8, 0, FLAG_EP, ep_cap, PAWN);
                                }
                            }
                        }
                    }
                }
                KNIGHT => {
                    const KNIGHT_DELTAS: [(i32, i32); 8] = [
                        (-2, -1), (-2, 1), (-1, -2), (-1, 2),
                        (1, -2), (1, 2), (2, -1), (2, 1),
                    ];
                    for (dr, dc) in KNIGHT_DELTAS {
                        let nr = r + dr;
                        let nc = c + dc;
                        if nr >= 0 && nr < 8 && nc >= 0 && nc < 8 {
                            let to = (nr * 8 + nc) as usize;
                            let target = self.sq[to];
                            if target == EMPTY || (target & 8) != us_bit {
                                push_move!(sq_u8, to as u8, 0, FLAG_NONE, target, KNIGHT);
                            }
                        }
                    }
                }
                BISHOP | ROOK | QUEEN => {
                    const DIAG: [(i32, i32); 4] = [(-1, -1), (-1, 1), (1, -1), (1, 1)];
                    const ORTHO: [(i32, i32); 4] = [(-1, 0), (1, 0), (0, -1), (0, 1)];
                    if ptype == BISHOP || ptype == QUEEN {
                        for (dr, dc) in DIAG {
                            let mut nr = r + dr;
                            let mut nc = c + dc;
                            while nr >= 0 && nr < 8 && nc >= 0 && nc < 8 {
                                let to = (nr * 8 + nc) as usize;
                                let target = self.sq[to];
                                if target == EMPTY {
                                    push_move!(sq_u8, to as u8, 0, FLAG_NONE, EMPTY, ptype);
                                } else {
                                    if (target & 8) != us_bit {
                                        push_move!(sq_u8, to as u8, 0, FLAG_NONE, target, ptype);
                                    }
                                    break;
                                }
                                nr += dr;
                                nc += dc;
                            }
                        }
                    }
                    if ptype == ROOK || ptype == QUEEN {
                        for (dr, dc) in ORTHO {
                            let mut nr = r + dr;
                            let mut nc = c + dc;
                            while nr >= 0 && nr < 8 && nc >= 0 && nc < 8 {
                                let to = (nr * 8 + nc) as usize;
                                let target = self.sq[to];
                                if target == EMPTY {
                                    push_move!(sq_u8, to as u8, 0, FLAG_NONE, EMPTY, ptype);
                                } else {
                                    if (target & 8) != us_bit {
                                        push_move!(sq_u8, to as u8, 0, FLAG_NONE, target, ptype);
                                    }
                                    break;
                                }
                                nr += dr;
                                nc += dc;
                            }
                        }
                    }
                }
                KING => {
                    const KING_DELTAS: [(i32, i32); 8] = [
                        (-1, -1), (-1, 0), (-1, 1),
                        (0, -1),           (0, 1),
                        (1, -1),  (1, 0),  (1, 1),
                    ];
                    for (dr, dc) in KING_DELTAS {
                        let nr = r + dr;
                        let nc = c + dc;
                        if nr >= 0 && nr < 8 && nc >= 0 && nc < 8 {
                            let to = (nr * 8 + nc) as usize;
                            let target = self.sq[to];
                            if target == EMPTY || (target & 8) != us_bit {
                                push_move!(sq_u8, to as u8, 0, FLAG_NONE, target, KING);
                            }
                        }
                    }

                    // Castling
                    let them = us ^ 1;
                    if us == WHITE && sq == 60 {
                        if (self.castling & 1) != 0
                            && self.sq[61] == EMPTY
                            && self.sq[62] == EMPTY
                            && self.sq[63] == ROOK
                            && !self.is_square_attacked(60, them)
                            && !self.is_square_attacked(61, them)
                            && !self.is_square_attacked(62, them)
                        {
                            push_move!(60, 62, 0, FLAG_CASTLE, EMPTY, KING);
                        }
                        if (self.castling & 2) != 0
                            && self.sq[59] == EMPTY
                            && self.sq[58] == EMPTY
                            && self.sq[57] == EMPTY
                            && self.sq[56] == ROOK
                            && !self.is_square_attacked(60, them)
                            && !self.is_square_attacked(59, them)
                            && !self.is_square_attacked(58, them)
                        {
                            push_move!(60, 58, 0, FLAG_CASTLE, EMPTY, KING);
                        }
                    } else if us == BLACK && sq == 4 {
                        if (self.castling & 4) != 0
                            && self.sq[5] == EMPTY
                            && self.sq[6] == EMPTY
                            && self.sq[7] == (8 | ROOK)
                            && !self.is_square_attacked(4, them)
                            && !self.is_square_attacked(5, them)
                            && !self.is_square_attacked(6, them)
                        {
                            push_move!(4, 6, 0, FLAG_CASTLE, EMPTY, KING);
                        }
                        if (self.castling & 8) != 0
                            && self.sq[3] == EMPTY
                            && self.sq[2] == EMPTY
                            && self.sq[1] == EMPTY
                            && self.sq[0] == (8 | ROOK)
                            && !self.is_square_attacked(4, them)
                            && !self.is_square_attacked(3, them)
                            && !self.is_square_attacked(2, them)
                        {
                            push_move!(4, 2, 0, FLAG_CASTLE, EMPTY, KING);
                        }
                    }
                }
                _ => {}
            }
        }
        count
    }

    fn has_any_legal_move(&mut self) -> bool {
        let mut buf = [Move::default(); 256];
        let count = self.generate_pseudo_legal(&mut buf);
        let us = self.turn;
        for i in 0..count {
            let m = buf[i];
            let undo = self.make_move(m);
            let legal = !self.in_check(us);
            self.unmake_move(m, undo);
            if legal {
                return true;
            }
        }
        false
    }

    fn evaluate_pesto(&mut self) -> i32 {
        let in_chk = self.in_check(self.turn);
        if in_chk && !self.has_any_legal_move() {
            return if self.turn == WHITE { -20000 } else { 20000 };
        }
        if self.halfmove >= 100 {
            return 0;
        }

        let mut mg_white = 0i32;
        let mut mg_black = 0i32;
        let mut eg_white = 0i32;
        let mut eg_black = 0i32;
        let mut game_phase = 0i32;

        for r in 0..8 {
            for c in 0..8 {
                let p = self.sq[r * 8 + c];
                if p == EMPTY {
                    continue;
                }
                let ptype = p & 7;
                game_phase += PESTO_PHASE_INC[ptype as usize];
                if (p & 8) == 0 {
                    let sq_idx = r * 8 + c;
                    mg_white += PESTO_MG_VALUE[ptype as usize] + mg_table(ptype, sq_idx);
                    eg_white += PESTO_EG_VALUE[ptype as usize] + eg_table(ptype, sq_idx);
                } else {
                    let sq_idx = (7 - r) * 8 + c;
                    mg_black += PESTO_MG_VALUE[ptype as usize] + mg_table(ptype, sq_idx);
                    eg_black += PESTO_EG_VALUE[ptype as usize] + eg_table(ptype, sq_idx);
                }
            }
        }

        let mg_score = mg_white - mg_black;
        let eg_score = eg_white - eg_black;
        let mg_phase = if game_phase < 24 { game_phase } else { 24 };
        let eg_phase = 24 - mg_phase;

        // Exact JS Math.round((mgScore * mgPhase + egScore * egPhase) / 24)
        let num = (mg_score * mg_phase + eg_score * eg_phase) as f64;
        let mut score = ((num / 24.0) + 0.5).floor() as i32;

        if (self.castling & 1) != 0 { score += 50; }
        if (self.castling & 2) != 0 { score += 50; }
        if (self.castling & 4) != 0 { score -= 50; }
        if (self.castling & 8) != 0 { score -= 50; }

        if in_chk {
            score += if self.turn == WHITE { -60 } else { 60 };
        }
        score
    }

    fn quiescence(&mut self, mut alpha: i32, mut beta: i32, depth: i32, max_depth: i32) -> i32 {
        let in_chk = self.in_check(self.turn);
        if !self.has_any_legal_move() {
            if in_chk {
                return if self.turn == WHITE { -20000 } else { 20000 };
            }
            return 0; // Stalemate
        }
        if self.halfmove >= 100 {
            return 0;
        }

        let stand_pat = self.evaluate_pesto();
        if depth >= max_depth {
            return stand_pat;
        }

        let us = self.turn;
        if us == WHITE {
            if stand_pat >= beta {
                return beta;
            }
            if stand_pat > alpha {
                alpha = stand_pat;
            }
        } else {
            if stand_pat <= alpha {
                return alpha;
            }
            if stand_pat < beta {
                beta = stand_pat;
            }
        }

        let mut buf = [Move::default(); 256];
        let count = self.generate_pseudo_legal(&mut buf);

        // Filter and score captures/checks with MVV-LVA
        let mut q_moves: [(Move, i32); 256] = [(Move::default(), 0); 256];
        let mut q_len = 0usize;

        for i in 0..count {
            let m = buf[i];
            let undo = self.make_move(m);
            let legal = !self.in_check(us);
            let gives_check = if legal && depth < 2 && m.captured == EMPTY && !in_chk {
                self.in_check(self.turn)
            } else {
                false
            };
            self.unmake_move(m, undo);

            if !legal {
                continue;
            }
            if m.captured != EMPTY || in_chk || gives_check {
                let cap_t = (m.captured & 7) as usize;
                let mv_t = (m.piece & 7) as usize;
                let mvv_lva = PIECE_VALUES[cap_t] * 10 - PIECE_VALUES[mv_t];
                q_moves[q_len] = (m, mvv_lva);
                q_len += 1;
            }
        }

        // Insertion sort by MVV-LVA descending
        for i in 1..q_len {
            let key = q_moves[i];
            let mut j = i;
            while j > 0 && q_moves[j - 1].1 < key.1 {
                q_moves[j] = q_moves[j - 1];
                j -= 1;
            }
            q_moves[j] = key;
        }

        for i in 0..q_len {
            let m = q_moves[i].0;
            let undo = self.make_move(m);
            let score = self.quiescence(alpha, beta, depth + 1, max_depth);
            self.unmake_move(m, undo);

            if us == WHITE {
                if score >= beta {
                    return beta;
                }
                if score > alpha {
                    alpha = score;
                }
            } else {
                if score <= alpha {
                    return alpha;
                }
                if score < beta {
                    beta = score;
                }
            }
        }

        if us == WHITE { alpha } else { beta }
    }
}

static mut IO_BUF: [u8; 4096] = [0; 4096];

#[no_mangle]
pub extern "C" fn get_io_ptr() -> *mut u8 {
    core::ptr::addr_of_mut!(IO_BUF) as *mut u8
}

#[no_mangle]
pub extern "C" fn eval_pesto_from_fen(fen_len: usize) -> i32 {
    if fen_len == 0 || fen_len > 4096 {
        return 0;
    }
    let slice = unsafe { &IO_BUF[..fen_len] };
    if let Some(mut b) = Board::from_fen(slice) {
        b.evaluate_pesto()
    } else {
        0
    }
}

#[no_mangle]
pub extern "C" fn quiescence_from_fen(fen_len: usize, max_depth: i32) -> i32 {
    if fen_len == 0 || fen_len > 4096 {
        return 0;
    }
    let slice = unsafe { &IO_BUF[..fen_len] };
    if let Some(mut b) = Board::from_fen(slice) {
        b.quiescence(-30000, 30000, 0, max_depth)
    } else {
        0
    }
}

fn analyze_best_two_internal(fen_len: usize, q_depth: i32) -> i32 {
    if fen_len == 0 || fen_len > 4096 {
        return 0;
    }
    let slice = unsafe { &IO_BUF[..fen_len] };
    let mut b = match Board::from_fen(slice) {
        Some(board) => board,
        None => return 0,
    };

    let us = b.turn;
    let mut buf = [Move::default(); 256];
    let count = b.generate_pseudo_legal(&mut buf);

    let mut has_best = false;
    let mut best_move = Move::default();
    let mut best_cp: i32 = if us == WHITE { -999999 } else { 999999 };

    let mut has_second = false;
    let mut second_move = Move::default();
    let mut second_cp: i32 = if us == WHITE { -999999 } else { 999999 };

    let mut legal_count: u8 = 0;

    for i in 0..count {
        let m = buf[i];
        let undo = b.make_move(m);
        let legal = !b.in_check(us);
        if legal {
            if legal_count < 255 {
                legal_count += 1;
            }
            let cp = if q_depth > 0 {
                b.quiescence(-30000, 30000, 0, q_depth)
            } else {
                b.evaluate_pesto()
            };
            let better_than_best = if !has_best {
                true
            } else if us == WHITE {
                cp > best_cp
            } else {
                cp < best_cp
            };

            if better_than_best {
                if has_best {
                    has_second = true;
                    second_move = best_move;
                    second_cp = best_cp;
                }
                has_best = true;
                best_move = m;
                best_cp = cp;
            } else {
                let better_than_second = if !has_second {
                    true
                } else if us == WHITE {
                    cp > second_cp
                } else {
                    cp < second_cp
                };
                if better_than_second {
                    has_second = true;
                    second_move = m;
                    second_cp = cp;
                }
            }
        }
        b.unmake_move(m, undo);
    }

    if !has_best {
        return 0;
    }

    unsafe {
        let b_bytes = best_cp.to_le_bytes();
        IO_BUF[0..4].copy_from_slice(&b_bytes);
        let s_bytes = second_cp.to_le_bytes();
        IO_BUF[4..8].copy_from_slice(&s_bytes);
        IO_BUF[8] = best_move.from;
        IO_BUF[9] = best_move.to;
        IO_BUF[10] = best_move.promo;
        IO_BUF[11] = if has_second { 1 } else { 0 };
        IO_BUF[12] = second_move.from;
        IO_BUF[13] = second_move.to;
        IO_BUF[14] = second_move.promo;
        IO_BUF[15] = legal_count;
    }

    1
}

#[no_mangle]
pub extern "C" fn analyze_best_two_from_fen(fen_len: usize) -> i32 {
    analyze_best_two_internal(fen_len, 0)
}

#[no_mangle]
pub extern "C" fn analyze_best_two_tactical_from_fen(fen_len: usize, q_depth: i32) -> i32 {
    let depth = if q_depth > 0 { q_depth } else { 2 };
    analyze_best_two_internal(fen_len, depth)
}

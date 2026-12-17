const { randomUUID } = require('node:crypto');

const ROWS = 6;
const COLUMNS = 7;

function emptyBoard() {
  return Array.from({ length: ROWS }, () => Array(COLUMNS).fill(0));
}

function getBoard(match) {
  try {
    const board = JSON.parse(match.board_json);
    return Array.isArray(board) && board.length === ROWS
      ? board
      : emptyBoard();
  } catch {
    return emptyBoard();
  }
}

function getWinner(board) {
  for (let row = 0; row < ROWS; row += 1) {
    for (let column = 0; column < COLUMNS; column += 1) {
      const value = board[row][column];
      if (!value) continue;
      if (column <= COLUMNS - 4
        && board[row][column + 1] === value
        && board[row][column + 2] === value
        && board[row][column + 3] === value) return value;
      if (row <= ROWS - 4
        && board[row + 1][column] === value
        && board[row + 2][column] === value
        && board[row + 3][column] === value) return value;
      if (row <= ROWS - 4 && column <= COLUMNS - 4
        && board[row + 1][column + 1] === value
        && board[row + 2][column + 2] === value
        && board[row + 3][column + 3] === value) return value;
      if (row >= 3 && column <= COLUMNS - 4
        && board[row - 1][column + 1] === value
        && board[row - 2][column + 2] === value
        && board[row - 3][column + 3] === value) return value;
    }
  }
  return null;
}

function dropPiece(board, column, playerNumber) {
  if (!Number.isInteger(column) || column < 0 || column >= COLUMNS) return { ok: false, reason: 'column' };
  for (let row = ROWS - 1; row >= 0; row -= 1) {
    if (board[row][column] === 0) {
      const next = board.map((line) => [...line]);
      next[row][column] = playerNumber;
      return { ok: true, board: next };
    }
  }
  return { ok: false, reason: 'full' };
}

function createChallenge(db, guildId, hostId, entryFee, timerSeconds, now = new Date()) {
  if (!Number.isSafeInteger(entryFee) || entryFee < 0 || entryFee > 1_000_000_000) throw new Error('Entry fee is invalid.');
  if (timerSeconds !== null && ![30, 60, 120, 300].includes(timerSeconds)) throw new Error('Turn timer is invalid.');
  const matchId = randomUUID();
  const nowIso = now.toISOString();
  db.prepare(`
    INSERT INTO connect_four_matches
      (match_id, guild_id, host_id, opponent_id, entry_fee, prize_pool, timer_seconds,
       turn_user_id, board_json, move_count, status, winner_id, channel_id, message_id,
       turn_started_at, add_funds_json, payout_status, refund_status, post_status, created_at, updated_at, resolved_at)
    VALUES (?, ?, ?, NULL, ?, 0, ?, NULL, ?, 0, 'waiting', NULL, NULL, NULL, NULL, '{}', 'none', 'none', 'none', ?, ?, NULL)
  `).run(matchId, guildId, hostId, entryFee, timerSeconds, JSON.stringify(emptyBoard()), nowIso, nowIso);
  return db.prepare('SELECT * FROM connect_four_matches WHERE match_id = ?').get(matchId);
}

module.exports = { ROWS, COLUMNS, emptyBoard, getBoard, getWinner, dropPiece, createChallenge };

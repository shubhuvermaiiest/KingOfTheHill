const express = require('express');
const http = require('http');
const path = require('path');
const { WebSocketServer } = require('ws');

const app = express();
const server = http.createServer(app);
const wss = new WebSocketServer({ server });

const fs = require('fs');
app.use(express.static(path.join(__dirname, 'public')));
app.use(express.static(__dirname));
app.get('/', (req, res) => {
  const inPublic = path.join(__dirname, 'public', 'index.html');
  const inRoot = path.join(__dirname, 'index.html');
  res.sendFile(fs.existsSync(inPublic) ? inPublic : inRoot);
});

const BOARD_SIZE = 11;
const CENTER = { r: 5, c: 5 };
const MAX_TURNS = 400;

const SEAT_DEFS = [
  { id: 0, name: 'Red',    edge: 'Bottom', start: { r: 10, c: 5 }, color: '#ef4444', light: '#fca5a5' },
  { id: 1, name: 'Green',  edge: 'Left',   start: { r: 5,  c: 0 }, color: '#22c55e', light: '#86efac' },
  { id: 2, name: 'Blue',   edge: 'Top',    start: { r: 0,  c: 5 }, color: '#3b82f6', light: '#93c5fd' },
  { id: 3, name: 'Yellow', edge: 'Right',  start: { r: 5,  c: 10}, color: '#facc15', light: '#fef08a' }
];

const rooms = new Map();

function genCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  do {
    code = Array.from({ length: 4 }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
  } while (rooms.has(code));
  return code;
}

function create2D(rows, cols, val) {
  return Array.from({ length: rows }, () => Array(cols).fill(val));
}

function inBounds(r, c) {
  return r >= 0 && r < BOARD_SIZE && c >= 0 && c < BOARD_SIZE;
}

function isBlocked(r1, c1, r2, c2, hWalls, vWalls) {
  if (!inBounds(r1, c1) || !inBounds(r2, c2)) return true;
  if (r2 === r1 + 1 && c2 === c1) return (c1 < 10 && hWalls[r1][c1]) || (c1 > 0 && hWalls[r1][c1 - 1]);
  if (r2 === r1 - 1 && c2 === c1) return (c1 < 10 && hWalls[r2][c1]) || (c1 > 0 && hWalls[r2][c1 - 1]);
  if (c2 === c1 + 1 && r2 === r1) return (r1 < 10 && vWalls[r1][c1]) || (r1 > 0 && vWalls[r1 - 1][c1]);
  if (c2 === c1 - 1 && r2 === r1) return (r1 < 10 && vWalls[r1][c2]) || (r1 > 0 && vWalls[r1 - 1][c2]);
  return true;
}

function computeDist(hWalls, vWalls) {
  const dist = create2D(BOARD_SIZE, BOARD_SIZE, Infinity);
  const q = [[CENTER.r, CENTER.c]];
  dist[CENTER.r][CENTER.c] = 0;
  let head = 0;
  const dirs = [[-1, 0], [1, 0], [0, -1], [0, 1]];
  while (head < q.length) {
    const [r, c] = q[head++];
    const d = dist[r][c] + 1;
    for (const [dr, dc] of dirs) {
      const nr = r + dr, nc = c + dc;
      if (inBounds(nr, nc) && dist[nr][nc] === Infinity && !isBlocked(r, c, nr, nc, hWalls, vWalls)) {
        dist[nr][nc] = d;
        q.push([nr, nc]);
      }
    }
  }
  return dist;
}

function getValidMoves(room, player) {
  if (!player || player.eliminated) return [];
  const moves = [];
  const seen = new Set();
  const occupied = (r, c) => room.game.players.some(p => !p.eliminated && p.id !== player.id && p.r === r && p.c === c);
  const add = (r, c, kind) => {
    const k = r * 100 + c;
    if (!seen.has(k)) { seen.add(k); moves.push({ r, c, kind }); }
  };
  const dirs = [[-1, 0], [1, 0], [0, -1], [0, 1]];
  for (const [dr, dc] of dirs) {
    const nr = player.r + dr, nc = player.c + dc;
    if (!inBounds(nr, nc) || isBlocked(player.r, player.c, nr, nc, room.game.hWalls, room.game.vWalls)) continue;
    if (!occupied(nr, nc)) {
      add(nr, nc, 'step');
    } else {
      const jr = nr + dr, jc = nc + dc;
      const straight = inBounds(jr, jc) && !isBlocked(nr, nc, jr, jc, room.game.hWalls, room.game.vWalls) && !occupied(jr, jc);
      if (straight) {
        add(jr, jc, 'jump');
      } else {
        for (const [pdr, pdc] of [[-dc, dr], [dc, -dr]]) {
          const dr2 = nr + pdr, dc2 = nc + pdc;
          if (inBounds(dr2, dc2) && !isBlocked(nr, nc, dr2, dc2, room.game.hWalls, room.game.vWalls) && !occupied(dr2, dc2)) {
            add(dr2, dc2, 'diag');
          }
        }
      }
    }
  }
  return moves;
}

function validateWall(room, type, r, c, player) {
  const { hWalls, vWalls, players } = room.game;
  if (!player || player.wallsLeft <= 0) return { valid: false, reason: 'No barricades remaining' };
  if (r < 0 || r >= 10 || c < 0 || c >= 10) return { valid: false, reason: 'Out of bounds' };
  if (hWalls[r][c] || vWalls[r][c]) return { valid: false, reason: 'Overlaps or crosses an existing barricade' };
  if (type === 'H' && ((c > 0 && hWalls[r][c - 1]) || (c < 9 && hWalls[r][c + 1]))) {
    return { valid: false, reason: 'Overlaps an existing horizontal barricade' };
  }
  if (type === 'V' && ((r > 0 && vWalls[r - 1][c]) || (r < 9 && vWalls[r + 1][c]))) {
    return { valid: false, reason: 'Overlaps an existing vertical barricade' };
  }
  if (type === 'H') hWalls[r][c] = true; else vWalls[r][c] = true;
  const dist = computeDist(hWalls, vWalls);
  let cutOff = null;
  for (const p of players) {
    if (!p.eliminated && dist[p.r][p.c] === Infinity) { cutOff = p; break; }
  }
  if (type === 'H') hWalls[r][c] = false; else vWalls[r][c] = false;
  if (cutOff) return { valid: false, reason: `Cannot cut ${cutOff.name} off from the centre` };
  return { valid: true, reason: '' };
}

function send(ws, payload) {
  if (ws && ws.readyState === 1) {
    ws.send(JSON.stringify(payload));
  }
}

function broadcast(room, payload) {
  const msg = JSON.stringify(payload);
  for (const client of room.clients.values()) {
    if (client.ws.readyState === 1) client.ws.send(msg);
  }
}

function lobbySnapshot(room) {
  return {
    code: room.code,
    hostClientId: room.hostClientId,
    started: room.started,
    turnSeconds: room.turnSeconds,
    startingWalls: room.startingWalls,
    seats: room.seats.map((s, idx) => ({
      seatId: idx,
      name: SEAT_DEFS[idx].name,
      color: SEAT_DEFS[idx].color,
      edge: SEAT_DEFS[idx].edge,
      clientId: s.clientId,
      playerName: s.playerName,
      isBot: s.isBot
    }))
  };
}

function gameSnapshot(room) {
  return {
    players: room.game.players,
    hWalls: room.game.hWalls,
    vWalls: room.game.vWalls,
    wallList: room.game.wallList,
    currentIdx: room.game.currentIdx,
    turnCount: room.game.turnCount,
    turnSeconds: room.turnSeconds,
    startingWalls: room.startingWalls,
    timeLeft: Math.max(0, (room.game.turnEndsAt - Date.now()) / 1000),
    gameOver: room.game.gameOver,
    winnerIds: room.game.winnerIds,
    winReason: room.game.winReason,
    lastEvent: room.game.lastEvent || null
  };
}

function startGame(room) {
  clearTimeout(room.turnTimer);
  clearTimeout(room.botTimer);
  room.started = true;
  room.game = {
    players: SEAT_DEFS.map((def, idx) => ({
      id: def.id,
      name: room.seats[idx].playerName || def.name,
      seatName: def.name,
      edge: def.edge,
      color: def.color,
      light: def.light,
      isBot: !room.seats[idx].clientId,
      r: def.start.r,
      c: def.start.c,
      wallsLeft: room.startingWalls,
      consecutiveTimeouts: 0,
      eliminated: false
    })),
    hWalls: create2D(10, 10, false),
    vWalls: create2D(10, 10, false),
    wallList: [],
    currentIdx: 0,
    turnCount: 0,
    turnEndsAt: Date.now() + room.turnSeconds * 1000,
    gameOver: false,
    winnerIds: [],
    winReason: '',
    lastEvent: { type: 'start', text: 'Online match started — race to the centre crown!' }
  };

  broadcast(room, { type: 'game_state', lobby: lobbySnapshot(room), state: gameSnapshot(room) });
  scheduleTurnTimers(room);
}

function scheduleTurnTimers(room) {
  clearTimeout(room.turnTimer);
  clearTimeout(room.botTimer);
  if (!room.game || room.game.gameOver) return;

  room.game.turnEndsAt = Date.now() + room.turnSeconds * 1000;
  room.turnTimer = setTimeout(() => handleTimeout(room), room.turnSeconds * 1000 + 80);

  const cur = room.game.players[room.game.currentIdx];
  if (cur && cur.isBot && !cur.eliminated) {
    room.botTimer = setTimeout(() => runBotTurn(room, cur), 550);
  }
}

function finishTurn(room, eventObj) {
  clearTimeout(room.turnTimer);
  clearTimeout(room.botTimer);
  const g = room.game;
  g.turnCount += 1;
  g.lastEvent = eventObj;

  const cur = g.players[g.currentIdx];
  if (!cur.eliminated && cur.r === CENTER.r && cur.c === CENTER.c) {
    g.gameOver = true;
    g.winnerIds = [cur.id];
    g.winReason = `${cur.name} reached the centre crown on Turn ${g.turnCount}!`;
    broadcast(room, { type: 'game_state', lobby: lobbySnapshot(room), state: gameSnapshot(room) });
    return;
  }

  const active = g.players.filter(p => !p.eliminated);
  if (active.length <= 1) {
    g.gameOver = true;
    g.winnerIds = active.map(p => p.id);
    g.winReason = active.length === 1
      ? `${active[0].name} is the last player standing on Turn ${g.turnCount}!`
      : 'All players were eliminated.';
    broadcast(room, { type: 'game_state', lobby: lobbySnapshot(room), state: gameSnapshot(room) });
    return;
  }

  if (g.turnCount >= MAX_TURNS) {
    const dist = computeDist(g.hWalls, g.vWalls);
    let minD = Infinity;
    for (const p of active) minD = Math.min(minD, dist[p.r][p.c]);
    let contenders = active.filter(p => dist[p.r][p.c] === minD);
    if (contenders.length > 1) {
      let minM = Infinity;
      for (const p of contenders) minM = Math.min(minM, Math.abs(p.r - CENTER.r) + Math.abs(p.c - CENTER.c));
      contenders = contenders.filter(p => Math.abs(p.r - CENTER.r) + Math.abs(p.c - CENTER.c) === minM);
    }
    g.gameOver = true;
    g.winnerIds = contenders.map(p => p.id);
    g.winReason = `400 turns reached — ${contenders.map(p => p.name).join(' & ')} finished closest to the centre!`;
    broadcast(room, { type: 'game_state', lobby: lobbySnapshot(room), state: gameSnapshot(room) });
    return;
  }

  let next = (g.currentIdx + 1) % 4;
  while (g.players[next].eliminated) next = (next + 1) % 4;
  g.currentIdx = next;

  scheduleTurnTimers(room);
  broadcast(room, { type: 'game_state', lobby: lobbySnapshot(room), state: gameSnapshot(room) });
}

function handleTimeout(room) {
  if (!room.game || room.game.gameOver) return;
  const g = room.game;
  const p = g.players[g.currentIdx];
  p.consecutiveTimeouts += 1;

  if (p.consecutiveTimeouts >= 2) {
    p.eliminated = true;
    finishTurn(room, { type: 'eliminate', playerId: p.id, text: `${p.name} timed out twice in a row — ELIMINATED!` });
    return;
  }

  const moves = getValidMoves(room, p);
  const dist = computeDist(g.hWalls, g.vWalls);
  if (moves.length > 0) {
    let best = moves[0], bestScore = Infinity;
    for (const m of moves) {
      const score = dist[m.r][m.c] * 100 + Math.abs(m.r - CENTER.r) + Math.abs(m.c - CENTER.c);
      if (score < bestScore) { bestScore = score; best = m; }
    }
    const fromR = p.r, fromC = p.c;
    p.r = best.r; p.c = best.c;
    finishTurn(room, { type: 'timeout_step', playerId: p.id, fromR, fromC, toR: best.r, toC: best.c, text: `${p.name} timed out → auto-stepped toward centre (1/2)` });
  } else {
    finishTurn(room, { type: 'timeout_step', playerId: p.id, text: `${p.name} timed out (1/2)` });
  }
}

function runBotTurn(room, bot) {
  if (!room.game || room.game.gameOver || room.game.currentIdx !== bot.id) return;
  const g = room.game;
  const dist = computeDist(g.hWalls, g.vWalls);
  const moves = getValidMoves(room, bot);
  const winMove = moves.find(m => m.r === CENTER.r && m.c === CENTER.c);
  if (winMove) {
    const fromR = bot.r, fromC = bot.c;
    bot.r = winMove.r; bot.c = winMove.c; bot.consecutiveTimeouts = 0;
    finishTurn(room, { type: 'move', playerId: bot.id, fromR, fromC, toR: bot.r, toC: bot.c, kind: winMove.kind, text: `${bot.name} reached the crown!` });
    return;
  }

  const myDist = dist[bot.r][bot.c];
  const opps = g.players.filter(o => !o.eliminated && o.id !== bot.id);
  let leader = null, leaderDist = Infinity;
  for (const o of opps) {
    if (dist[o.r][o.c] < leaderDist) { leaderDist = dist[o.r][o.c]; leader = o; }
  }

  if (bot.wallsLeft > 0 && leader && (leaderDist <= myDist || leaderDist <= 3)) {
    let bestWall = null;
    for (let dr = -2; dr <= 1; dr++) {
      for (let dc = -2; dc <= 1; dc++) {
        const wr = leader.r + dr, wc = leader.c + dc;
        if (wr < 0 || wr >= 10 || wc < 0 || wc >= 10) continue;
        for (const type of ['H', 'V']) {
          if (!validateWall(room, type, wr, wc, bot).valid) continue;
          if (type === 'H') g.hWalls[wr][wc] = true; else g.vWalls[wr][wc] = true;
          const nd = computeDist(g.hWalls, g.vWalls);
          const gain = nd[leader.r][leader.c] - leaderDist;
          const pen = nd[bot.r][bot.c] - myDist;
          const val = gain * 1.4 - pen * 1.5 + Math.random() * 0.3;
          if (type === 'H') g.hWalls[wr][wc] = false; else g.vWalls[wr][wc] = false;
          if (gain >= 2 && val >= 1.6 && (!bestWall || val > bestWall.val)) {
            bestWall = { type, r: wr, c: wc, val };
          }
        }
      }
    }
    if (bestWall && (leaderDist <= 2 || bestWall.val >= 2.5 || Math.random() < 0.6)) {
      if (bestWall.type === 'H') g.hWalls[bestWall.r][bestWall.c] = true;
      else g.vWalls[bestWall.r][bestWall.c] = true;
      bot.wallsLeft -= 1;
      bot.consecutiveTimeouts = 0;
      g.wallList.push({ type: bestWall.type, r: bestWall.r, c: bestWall.c, owner: bot.id, color: bot.color, light: bot.light });
      finishTurn(room, { type: 'wall', playerId: bot.id, text: `${bot.name} placed a barricade (${bot.wallsLeft} left)` });
      return;
    }
  }

  if (moves.length > 0) {
    let best = moves[0], bestScore = Infinity;
    for (const m of moves) {
      const score = dist[m.r][m.c] * 100 + (Math.abs(m.r - CENTER.r) + Math.abs(m.c - CENTER.c)) * 3 + Math.random();
      if (score < bestScore) { bestScore = score; best = m; }
    }
    const fromR = bot.r, fromC = bot.c;
    bot.r = best.r; bot.c = best.c; bot.consecutiveTimeouts = 0;
    finishTurn(room, { type: 'move', playerId: bot.id, fromR, fromC, toR: bot.r, toC: bot.c, kind: best.kind, text: `${bot.name} moved` });
  } else {
    finishTurn(room, { type: 'pass', playerId: bot.id, text: `${bot.name} had no legal move` });
  }
}

let nextClientId = 1;

wss.on('connection', (ws) => {
  const clientId = 'c_' + (nextClientId++);
  let currentRoom = null;

  send(ws, { type: 'welcome', clientId });

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }

    if (msg.type === 'create_room') {
      const code = genCode();
      const playerName = String(msg.playerName || 'Player 1').trim().slice(0, 14) || 'Player 1';
      const room = {
        code,
        hostClientId: clientId,
        started: false,
        turnSeconds: Number(msg.turnSeconds) || 20,
        startingWalls: Number(msg.startingWalls) || 7,
        clients: new Map([[clientId, { ws, playerName }]]),
        seats: SEAT_DEFS.map((_, i) => ({
          clientId: i === 0 ? clientId : null,
          playerName: i === 0 ? playerName : null,
          isBot: i !== 0
        })),
        game: null,
        turnTimer: null,
        botTimer: null
      };
      rooms.set(code, room);
      currentRoom = room;
      send(ws, { type: 'room_joined', clientId, mySeat: 0, lobby: lobbySnapshot(room) });
      return;
    }

    if (msg.type === 'join_room') {
      const code = String(msg.code || '').trim().toUpperCase();
      const room = rooms.get(code);
      if (!room) {
        send(ws, { type: 'error', message: `Room "${code}" not found.` });
        return;
      }
      if (room.started) {
        send(ws, { type: 'error', message: 'Match already in progress.' });
        return;
      }
      const openSeat = room.seats.findIndex(s => !s.clientId);
      if (openSeat === -1) {
        send(ws, { type: 'error', message: 'Room is full (4/4 players).' });
        return;
      }
      const playerName = String(msg.playerName || `Player ${openSeat + 1}`).trim().slice(0, 14);
      room.clients.set(clientId, { ws, playerName });
      room.seats[openSeat] = { clientId, playerName, isBot: false };
      currentRoom = room;
      send(ws, { type: 'room_joined', clientId, mySeat: openSeat, lobby: lobbySnapshot(room) });
      broadcast(room, { type: 'lobby_update', lobby: lobbySnapshot(room) });
      return;
    }

    if (!currentRoom) return;

    if (msg.type === 'pick_seat' && !currentRoom.started) {
      const targetSeat = Number(msg.seatId);
      if (targetSeat < 0 || targetSeat > 3) return;
      if (currentRoom.seats[targetSeat].clientId) return;
      const oldSeat = currentRoom.seats.findIndex(s => s.clientId === clientId);
      const info = currentRoom.clients.get(clientId);
      if (oldSeat !== -1) {
        currentRoom.seats[oldSeat] = { clientId: null, playerName: null, isBot: true };
      }
      currentRoom.seats[targetSeat] = { clientId, playerName: info.playerName, isBot: false };
      send(ws, { type: 'seat_assigned', mySeat: targetSeat });
      broadcast(currentRoom, { type: 'lobby_update', lobby: lobbySnapshot(currentRoom) });
      return;
    }

    if (msg.type === 'start_game' && currentRoom.hostClientId === clientId) {
      if (msg.turnSeconds) currentRoom.turnSeconds = Number(msg.turnSeconds);
      if (msg.startingWalls) currentRoom.startingWalls = Number(msg.startingWalls);
      startGame(currentRoom);
      return;
    }

    if (msg.type === 'move_pawn' && currentRoom.started && currentRoom.game && !currentRoom.game.gameOver) {
      const g = currentRoom.game;
      const cur = g.players[g.currentIdx];
      if (currentRoom.seats[cur.id].clientId !== clientId) return;
      const valid = getValidMoves(currentRoom, cur).find(m => m.r === msg.r && m.c === msg.c);
      if (!valid) { send(ws, { type: 'error', message: 'Illegal move.' }); return; }
      const fromR = cur.r, fromC = cur.c;
      cur.r = valid.r; cur.c = valid.c; cur.consecutiveTimeouts = 0;
      finishTurn(currentRoom, { type: 'move', playerId: cur.id, fromR, fromC, toR: cur.r, toC: cur.c, kind: valid.kind, text: `${cur.name} moved` });
      return;
    }

    if (msg.type === 'place_wall' && currentRoom.started && currentRoom.game && !currentRoom.game.gameOver) {
      const g = currentRoom.game;
      const cur = g.players[g.currentIdx];
      if (currentRoom.seats[cur.id].clientId !== clientId) return;
      const check = validateWall(currentRoom, msg.wallType, msg.r, msg.c, cur);
      if (!check.valid) { send(ws, { type: 'error', message: check.reason }); return; }
      if (msg.wallType === 'H') g.hWalls[msg.r][msg.c] = true;
      else g.vWalls[msg.r][msg.c] = true;
      cur.wallsLeft -= 1;
      cur.consecutiveTimeouts = 0;
      g.wallList.push({ type: msg.wallType, r: msg.r, c: msg.c, owner: cur.id, color: cur.color, light: cur.light });
      finishTurn(currentRoom, { type: 'wall', playerId: cur.id, text: `${cur.name} placed a barricade (${cur.wallsLeft} left)` });
      return;
    }
  });

  ws.on('close', () => {
    if (!currentRoom) return;
    currentRoom.clients.delete(clientId);
    const seatIdx = currentRoom.seats.findIndex(s => s.clientId === clientId);
    if (seatIdx !== -1) {
      currentRoom.seats[seatIdx] = { clientId: null, playerName: null, isBot: true };
      if (currentRoom.started && currentRoom.game && !currentRoom.game.gameOver) {
        // Convert disconnected player into a Bot so the match continues smoothly
        const p = currentRoom.game.players[seatIdx];
        p.isBot = true;
        if (currentRoom.game.currentIdx === seatIdx) {
          scheduleTurnTimers(currentRoom);
        }
        broadcast(currentRoom, { type: 'game_state', lobby: lobbySnapshot(currentRoom), state: gameSnapshot(currentRoom) });
      }
    }
    if (currentRoom.clients.size === 0) {
      clearTimeout(currentRoom.turnTimer);
      clearTimeout(currentRoom.botTimer);
      rooms.delete(currentRoom.code);
    } else {
      if (currentRoom.hostClientId === clientId) {
        currentRoom.hostClientId = currentRoom.clients.keys().next().value;
      }
      broadcast(currentRoom, { type: 'lobby_update', lobby: lobbySnapshot(currentRoom) });
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`King of the Hill Online running on http://localhost:${PORT}`);
});

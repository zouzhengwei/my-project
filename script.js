(() => {
  'use strict';

  const MIN = 1;
  const MAX = 6;
  const ROLL_MS = 1200;        // 摇盅时长（1~1.5s 之间）
  const SETTLE_MS = 520;       // 骰子落定过渡时长（藏在盅里完成）
  const REVEAL_HOLD = 380;     // 开盖后到显示总和的延迟

  // 面 -> 点数（对面点数之和为 7）
  const FACE_VALUE = { front: 1, back: 6, right: 3, left: 4, top: 2, bottom: 5 };
  const FACE_CLASSES = ['front', 'back', 'right', 'left', 'top', 'bottom'];

  // 让某个点数面朝向观众所需的 rotateX / rotateY（度）
  const FACE_ROT = {
    1: [0, 0],
    2: [-90, 0],
    3: [0, -90],
    4: [0, 90],
    5: [90, 0],
    6: [0, 180],
  };

  // 每个点数在 3x3 网格中的点位（1..9，从左到右、从上到下）
  const PIPS = {
    1: [5],
    2: [1, 9],
    3: [1, 5, 9],
    4: [1, 3, 7, 9],
    5: [1, 3, 5, 7, 9],
    6: [1, 3, 4, 6, 7, 9],
  };

  // ---------- DOM ----------
  const diceTray = document.getElementById('diceTray');
  const cupStage = document.getElementById('cupStage');
  const cup = document.getElementById('cup');
  const totalDisplay = document.getElementById('totalDisplay');
  const countDisplay = document.getElementById('countDisplay');
  const rollBtn = document.getElementById('rollBtn');
  const minusBtn = document.getElementById('minusBtn');
  const plusBtn = document.getElementById('plusBtn');

  // ---------- 状态 ----------
  let diceCount = 1;
  let rolls = [];               // [{ slot, cube, value }]
  // idle | rolling | ready | revealing | covering | revealed
  let phase = 'idle';

  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  // ============================================================
  // 音效（Web Audio API 合成，无外部文件）
  // ============================================================
  let audioCtx = null;
  let noiseBuffer = null;

  function ensureAudio() {
    if (!audioCtx) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return null;
      audioCtx = new Ctx();
    }
    if (audioCtx.state === 'suspended') audioCtx.resume();
    return audioCtx;
  }

  function getNoiseBuffer(ctx) {
    if (noiseBuffer) return noiseBuffer;
    const len = Math.floor(ctx.sampleRate * 0.05);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    noiseBuffer = buf;
    return buf;
  }

  // 单次「咔哒/碰撞」：带通白噪声 + 快速衰减
  function playClick(time) {
    const ctx = audioCtx;
    if (!ctx) return;
    const dur = 0.04;
    const src = ctx.createBufferSource();
    src.buffer = getNoiseBuffer(ctx);

    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 1200 + Math.random() * 2200;
    bp.Q.value = 1.2;

    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, time);
    g.gain.linearRampToValueAtTime(0.22, time + 0.002);
    g.gain.exponentialRampToValueAtTime(0.0008, time + dur);

    src.connect(bp).connect(g).connect(ctx.destination);
    src.start(time);
    src.stop(time + dur + 0.01);
  }

  // 摇盅期间：连续播放咔哒，模拟骰子在盅内翻滚碰撞
  function startRattle(durationMs) {
    const ctx = audioCtx;
    if (!ctx) return;
    let t = ctx.currentTime + 0.02;
    const end = t + durationMs / 1000;
    while (t < end) {
      playClick(t);
      t += 0.04 + Math.random() * 0.05 + (t - ctx.currentTime) * 0.02;
    }
  }

  // 揭盅「叮」声：多个高频正弦叠加，快速衰减
  function playReveal() {
    const ctx = audioCtx;
    if (!ctx) return;
    const t = ctx.currentTime;
    [1046.5, 1568.0, 2093.0].forEach((f, i) => {
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(f, t);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.2 / (i + 1), t + 0.008);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.72);
      osc.connect(g).connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.74);
    });
  }

  // ============================================================
  // 骰子构建
  // ============================================================
  function buildCube() {
    const cube = document.createElement('div');
    cube.className = 'cube';
    FACE_CLASSES.forEach((cls) => {
      const face = document.createElement('div');
      face.className = 'face ' + cls;
      const value = FACE_VALUE[cls];
      PIPS[value].forEach((pos) => {
        const pip = document.createElement('div');
        pip.className = 'pip';
        pip.style.gridColumn = ((pos - 1) % 3) + 1;
        pip.style.gridRow = Math.floor((pos - 1) / 3) + 1;
        face.appendChild(pip);
      });
      cube.appendChild(face);
    });
    return cube;
  }

  function faceTransform(value) {
    const [x, y] = FACE_ROT[value];
    return `rotateX(${x}deg) rotateY(${y}deg)`;
  }

  function buildDice(n) {
    diceTray.innerHTML = '';
    rolls = [];
    for (let i = 0; i < n; i++) {
      const slot = document.createElement('div');
      slot.className = 'dice-slot';
      const d3 = document.createElement('div');
      d3.className = 'dice-3d';
      const cube = buildCube();
      d3.appendChild(cube);
      slot.appendChild(d3);
      diceTray.appendChild(slot);

      const startValue = 1 + Math.floor(Math.random() * 6);
      cube.style.transform = faceTransform(startValue);
      rolls.push({ slot, cube, value: startValue });
    }
  }

  // ============================================================
  // 阶段控制
  // ============================================================
  function setPhase(p) {
    phase = p;
    rollBtn.classList.remove('rolling');

    // 仅 idle 阶段允许调整数量
    const countEnabled = p === 'idle';
    minusBtn.disabled = !countEnabled || diceCount <= MIN;
    plusBtn.disabled = !countEnabled || diceCount >= MAX;

    switch (p) {
      case 'idle':
        rollBtn.textContent = '摇骰盅';
        rollBtn.disabled = false;
        break;
      case 'rolling':
        rollBtn.textContent = '摇动中…';
        rollBtn.disabled = true;
        rollBtn.classList.add('rolling');
        totalDisplay.textContent = '—';
        break;
      case 'ready':
        rollBtn.textContent = '揭盅';
        rollBtn.disabled = false;
        break;
      case 'revealing':
        rollBtn.textContent = '揭盅中…';
        rollBtn.disabled = true;
        break;
      case 'covering':
        rollBtn.textContent = '盖回中…';
        rollBtn.disabled = true;
        break;
      case 'revealed':
        rollBtn.textContent = '再摇一次';
        rollBtn.disabled = false;
        break;
    }
  }

  // ============================================================
  // 流程：摇盅
  // ============================================================
  async function startRoll() {
    if (phase !== 'idle') return;
    setPhase('rolling');
    ensureAudio();
    totalDisplay.textContent = '—';

    // 骰子先给个随机姿态（藏在盅里，玩家看不到）
    rolls.forEach((r) => {
      r.cube.style.transition = 'none';
      const v = 1 + Math.floor(Math.random() * 6);
      const [x, y] = FACE_ROT[v];
      r.cube.style.transform = `rotateX(${x}deg) rotateY(${y}deg)`;
    });

    cupStage.classList.add('shaking');
    startRattle(ROLL_MS);

    await wait(ROLL_MS);
    cupStage.classList.remove('shaking');

    // 落定：确定为最终点数（仍藏在盅里）
    rolls.forEach((r) => {
      const v = 1 + Math.floor(Math.random() * 6);
      r.value = v;
      const [tx, ty] = FACE_ROT[v];
      r.cube.style.transition = `transform ${SETTLE_MS / 1000}s cubic-bezier(0.15, 0.85, 0.3, 1)`;
      r.cube.style.transform = `rotateX(${tx + 720}deg) rotateY(${ty + 720}deg)`;
    });

    await wait(SETTLE_MS + 20);
    setPhase('ready'); // 出现「揭盅」按钮
  }

  // ============================================================
  // 流程：揭盅
  // ============================================================
  async function reveal() {
    if (phase !== 'ready') return;
    setPhase('revealing');

    cup.classList.add('open');   // 盖子抬起 / 掀开
    playReveal();

    await wait(REVEAL_HOLD);
    const sum = rolls.reduce((acc, r) => acc + r.value, 0);
    totalDisplay.textContent = sum;
    totalDisplay.classList.remove('pop');
    void totalDisplay.offsetWidth;
    totalDisplay.classList.add('pop');

    await wait(320);
    setPhase('revealed');
  }

  // ============================================================
  // 流程：再摇一次 —— 盖回骰盅、隐藏结果，回到「可调数量」的 idle 状态
  // ============================================================
  async function coverToIdle() {
    if (phase !== 'revealed') return;
    setPhase('covering');
    cup.classList.remove('open');       // 盖子盖回去，重新隐藏骰子
    totalDisplay.textContent = '—';
    totalDisplay.classList.remove('pop');
    await wait(520);                    // 等盖回动画
    setPhase('idle');                   // 回到可调状态（数量加减重新可用）
  }

  // ============================================================
  // 主按钮分发
  // ============================================================
  rollBtn.addEventListener('click', () => {
    if (phase === 'idle') startRoll();
    else if (phase === 'ready') reveal();
    else if (phase === 'revealed') coverToIdle();
  });

  // ============================================================
  // 数量控制（idle 状态下可靠增减，1~6）
  // ============================================================
  function setCount(n) {
    if (phase !== 'idle') return;
    diceCount = Math.min(MAX, Math.max(MIN, n));
    countDisplay.textContent = diceCount;
    minusBtn.disabled = diceCount <= MIN;
    plusBtn.disabled = diceCount >= MAX;
    buildDice(diceCount);              // 立即重建盅内骰子个数
    totalDisplay.textContent = '—';
  }

  minusBtn.addEventListener('click', () => setCount(diceCount - 1));
  plusBtn.addEventListener('click', () => setCount(diceCount + 1));

  window.addEventListener('keydown', (e) => {
    if ((e.code === 'Space' || e.code === 'Enter') && document.activeElement === document.body) {
      e.preventDefault();
      rollBtn.click();
    }
  });

  // 初始化
  setPhase('idle');
  setCount(1);
})();

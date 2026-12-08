// Движок таймера. Считает реальное время через performance.now(),
// setInterval используется только как «тик» для отрисовки.

export const PHASE = {
  IDLE: 'idle',
  PREPARE: 'prepare',
  WORK: 'work',
  REST: 'rest',
  SET_REST: 'setrest',
  FINISH: 'finish',
};

const PHASE_LABELS = {
  prepare: 'Готовность',
  work: 'Работа',
  rest: 'Отдых',
  setrest: 'Отдых между сетами',
  finish: 'Готово',
};

export class TabataTimer {
  constructor(settings, callbacks = {}) {
    this.settings = settings;
    this.cb = callbacks;

    this.phase = PHASE.IDLE;
    this.round = 0;          // 1..rounds
    this.set = 1;            // 1..sets
    this.phaseDuration = 0;  // мс
    this.phaseElapsed = 0;   // мс
    this._phaseStart = 0;    // performance.now() при старте фазы
    this._pausedAt = 0;      // performance.now() при паузе
    this._tickId = null;
    this._running = false;
    this._paused = false;

    // Предрассчитанная последовательность фаз и общая длительность.
    this.plan = this._buildPlan();
    this.totalDuration = this.plan.reduce((sum, p) => sum + p.duration, 0);
    this._totalElapsedBeforePhase = 0;
    this._cumulative = [];
    let acc = 0;
    for (const p of this.plan) {
      this._cumulative.push(acc);
      acc += p.duration;
    }
  }

  _buildPlan() {
    const s = this.settings;
    const plan = [];
    const push = (phase, duration, meta = {}) => {
      plan.push({ phase, duration: Math.max(0, duration) * 1000, ...meta });
    };

    if (s.prepare > 0) push(PHASE.PREPARE, s.prepare);

    for (let set = 1; set <= s.sets; set++) {
      for (let round = 1; round <= s.rounds; round++) {
        push(PHASE.WORK, s.work, { round, set });
        if (round < s.rounds) {
          if (s.rest > 0) push(PHASE.REST, s.rest, { round, set });
        } else {
          // конец сета
          if (set < s.sets && s.setRest > 0) {
            push(PHASE.SET_REST, s.setRest, { round, set });
          }
        }
      }
    }

    push(PHASE.FINISH, 0);
    return plan;
  }

  get phaseLabel() {
    return PHASE_LABELS[this.phase] || '';
  }

  get isRunning() {
    return this._running && !this._paused;
  }

  get isPaused() {
    return this._paused;
  }

  get isIdle() {
    return this.phase === PHASE.IDLE;
  }

  get isFinished() {
    return this.phase === PHASE.FINISH;
  }

  get roundDisplay() {
    if (this.phase === PHASE.IDLE) return { current: 0, total: this.settings.rounds };
    if (this.phase === PHASE.FINISH) return { current: this.settings.rounds, total: this.settings.rounds };
    if (this.phase === PHASE.PREPARE) return { current: 0, total: this.settings.rounds };
    return {
      current: this._currentStep?.round ?? this.round,
      total: this.settings.rounds,
    };
  }

  get setDisplay() {
    if (this.phase === PHASE.IDLE) return { current: 1, total: this.settings.sets };
    if (this.phase === PHASE.FINISH) return { current: this.settings.sets, total: this.settings.sets };
    if (this.phase === PHASE.PREPARE) return { current: 1, total: this.settings.sets };
    return {
      current: this._currentStep?.set ?? this.set,
      total: this.settings.sets,
    };
  }

  // Оставшееся время текущей фазы в мс.
  remaining() {
    if (this.phase === PHASE.IDLE || this.phase === PHASE.FINISH) return 0;
    const elapsed = this._currentElapsed();
    return Math.max(0, this.phaseDuration - elapsed);
  }

  // Общий прогресс 0..1
  totalProgress() {
    if (this.phase === PHASE.FINISH) return 1;
    if (this.phase === PHASE.IDLE) return 0;
    const idx = this._stepIndex ?? 0;
    const before = this._cumulative[idx] || 0;
    const elapsed = this._currentElapsed();
    return Math.min(1, (before + elapsed) / this.totalDuration);
  }

  // Общее оставшееся время в мс (включая текущую фазу).
  totalRemaining() {
    if (this.phase === PHASE.FINISH) return 0;
    if (this.phase === PHASE.IDLE) return this.totalDuration;
    const idx = this._stepIndex ?? 0;
    const before = this._cumulative[idx] || 0;
    const elapsed = this._currentElapsed();
    return Math.max(0, this.totalDuration - (before + elapsed));
  }

  _currentElapsed() {
    if (this.phase === PHASE.IDLE || this.phase === PHASE.FINISH) return 0;
    if (this._paused) return this._pausedElapsed ?? 0;
    return performance.now() - this._phaseStart;
  }

  start() {
    if (this._running && !this._paused) return;
    if (this.phase === PHASE.IDLE || this.phase === PHASE.FINISH) {
      // старт с начала
      this._stepIndex = 0;
      this._enterStep(0);
    } else if (this._paused) {
      this._resume();
      return;
    }
    this._running = true;
    this._paused = false;
    this._startTicking();
    this._emit('onStart');
  }

  pause() {
    if (!this._running || this._paused) return;
    this._paused = true;
    this._pausedElapsed = performance.now() - this._phaseStart;
    this._stopTicking();
    this._emit('onPause');
    this._emit('onTick', this._snapshot());
  }

  _resume() {
    this._paused = false;
    this._phaseStart = performance.now() - (this._pausedElapsed || 0);
    this._pausedElapsed = 0;
    this._running = true;
    this._startTicking();
    this._emit('onResume');
  }

  stop() {
    this._stopTicking();
    this._running = false;
    this._paused = false;
    this.phase = PHASE.IDLE;
    this._stepIndex = null;
    this._currentStep = null;
    this.phaseDuration = 0;
    this._pausedElapsed = 0;
    this._emit('onStop');
    this._emit('onTick', this._snapshot());
  }

  skip() {
    if (this.phase === PHASE.IDLE || this.phase === PHASE.FINISH) return;
    const next = (this._stepIndex ?? 0) + 1;
    if (next >= this.plan.length) {
      this._finish();
      return;
    }
    this._enterStep(next);
    if (this._paused) {
      // остаёмся на паузе, но фаза сменилась
      this._emit('onTick', this._snapshot());
    }
  }

  _enterStep(index) {
    const step = this.plan[index];
    this._stepIndex = index;
    this._currentStep = step;
    this.phase = step.phase;
    this.phaseDuration = step.duration;
    this._phaseStart = performance.now();
    this._pausedElapsed = 0;

    if (step.round) this.round = step.round;
    if (step.set) this.set = step.set;

    this._emit('onPhaseChange', this._snapshot());
    this._emit('onTick', this._snapshot());

    if (step.phase === PHASE.FINISH) {
      this._finish();
    }
  }

  _finish() {
    this._stopTicking();
    this._running = false;
    this._paused = false;
    this.phase = PHASE.FINISH;
    this._currentStep = { phase: PHASE.FINISH };
    this._stepIndex = this.plan.length - 1;
    this._emit('onFinish');
    this._emit('onTick', this._snapshot());
  }

  _startTicking() {
    this._stopTicking();
    this._lastRemainingSec = null;
    const tick = () => {
      if (!this._running || this._paused) return;
      const elapsed = performance.now() - this._phaseStart;
      const remaining = this.phaseDuration - elapsed;

      if (remaining <= 0) {
        const next = (this._stepIndex ?? 0) + 1;
        if (next >= this.plan.length) {
          this._finish();
          return;
        }
        this._enterStep(next);
        return;
      }

      // Бип на последних 3 секундах фазы (по смене секунды)
      const sec = Math.ceil(remaining / 1000);
      if (sec !== this._lastRemainingSec) {
        this._lastRemainingSec = sec;
        if (sec > 0 && sec <= 3 && this.phase !== PHASE.PREPARE) {
          this._emit('onCountdown', sec);
        }
      }

      this._emit('onTick', this._snapshot());
    };
    this._tickId = setInterval(tick, 100);
    tick();
  }

  _stopTicking() {
    if (this._tickId != null) {
      clearInterval(this._tickId);
      this._tickId = null;
    }
  }

  _snapshot() {
    const rd = this.roundDisplay;
    const sd = this.setDisplay;
    return {
      phase: this.phase,
      phaseLabel: this.phaseLabel,
      remainingMs: this.remaining(),
      totalRemainingMs: this.totalRemaining(),
      totalProgress: this.totalProgress(),
      phaseProgress: this.phaseDuration > 0
        ? Math.min(1, this._currentElapsed() / this.phaseDuration)
        : 0,
      round: rd.current,
      rounds: rd.total,
      set: sd.current,
      sets: sd.total,
      paused: this._paused,
      running: this._running,
      finished: this.isFinished,
    };
  }

  _emit(name, payload) {
    const fn = this.cb[name];
    if (typeof fn === 'function') fn(payload);
  }

  destroy() {
    this._stopTicking();
  }
}

export function formatMs(ms) {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

// Mirrors design/mascot/manifest.json, the source of truth; the Astro build imports it instead.
const ORDER = ["hello", "search", "found", "remember", "secure", "invite"];
const FRAMES = 16;
const COLS = 4;
const BASE = 800;
const ORIGIN_Y = 0.82;
const SPRING = { k: 70, zeta: 0.58 };
const SQUASH = { k: 340, zeta: 0.28 };
const CROUCH_SECONDS = 0.12;
const POSE_SECONDS = 0.55;
const STICKER_SPLITS = [0.36, 0.7];

const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
const echo = document.getElementById("echo");
const seats = [...document.querySelectorAll(".seat")];
const skills = document.getElementById("skills");
const stickerSeats = seats.filter((seat) => seat.dataset.pin !== undefined);
const sections = [...new Set(seats.map((seat) => seat.closest("section")))];
const coverage = new Map();

const st = { x: 0, y: 0, s: 0, vx: 0, vy: 0, vs: 0, sq: 0, vsq: 0, flying: false, crouch: 0 };
const motion = { target: seats[0], from: seats[0], pose: "hello", steps: [], step: null };
const loop = { last: 0, running: false };

const damping = ({ k, zeta }) => 2 * Math.sqrt(k) * zeta;
const visibleHeight = (el) => {
  const r = el.getBoundingClientRect();
  return Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, 0));
};
const still = (pose) => ({ image: `url(img/${pose}.webp)`, pos: "0 0", size: "100% 100%" });

function preload() {
  const sprites = !reduceMotion && !navigator.connection?.saveData;
  ORDER.forEach((pose, i) => {
    new Image().src = `img/${pose}.webp`;
    if (sprites && i) new Image().src = `sprites/${ORDER[i - 1]}-${pose}-512.avif`;
  });
}

function poseNow() {
  const step = motion.step;
  if (!step) return motion.pose;
  return step.rev ? step.a : step.b;
}

function stickerSeat() {
  const run = skills.offsetHeight - innerHeight;
  const progress = -skills.getBoundingClientRect().top / run;
  const index = STICKER_SPLITS.filter((split) => progress >= split).length;
  return stickerSeats[index];
}

function pickSeat() {
  let best = null;
  let most = 0;
  for (const section of sections) {
    const seen = coverage.get(section) ? visibleHeight(section) : 0;
    if (seen > most) {
      most = seen;
      best = section;
    }
  }
  if (!best) return;
  go(best === skills ? stickerSeat() : seats.find((seat) => seat.closest("section") === best));
}

function box(seat) {
  const r = seat.getBoundingClientRect();
  const size = Math.max(r.width, r.height) * Number(seat.dataset.size || 1);
  return {
    x: r.left + r.width / 2 + size * Number(seat.dataset.dx || 0),
    y: r.top + r.height / 2 + size * Number(seat.dataset.dy || 0) + scrollY,
    s: size,
  };
}

function poseSteps(from, to) {
  const i = ORDER.indexOf(from);
  const j = ORDER.indexOf(to);
  const steps = [];
  for (let k = i; k < j; k++) steps.push({ a: ORDER[k], b: ORDER[k + 1], rev: false });
  for (let k = i; k > j; k--) steps.push({ a: ORDER[k - 1], b: ORDER[k], rev: true });
  const dur = Math.max(0.2, POSE_SECONDS / Math.max(1, steps.length));
  return steps.map((step) => ({ ...step, dur }));
}

function clearHere() {
  for (const el of document.querySelectorAll(".here")) el.classList.remove("here");
}

function markHere(seat) {
  clearHere();
  seat.parentElement.classList.add("here");
  seat.closest(".sticker")?.classList.add("here");
}

function go(seat) {
  if (seat === motion.target) return;
  motion.from = motion.target;
  motion.target = seat;
  clearHere();
  for (const sticker of document.querySelectorAll(".sticker")) {
    sticker.classList.toggle("on", sticker.contains(seat));
  }
  if (reduceMotion) {
    teleport(seat);
    return;
  }
  motion.steps = poseSteps(poseNow(), seat.dataset.pose);
  st.crouch = CROUCH_SECONDS;
  wake();
}

function teleport(seat) {
  echo.style.opacity = "0";
  setTimeout(() => {
    Object.assign(st, box(seat), { vx: 0, vy: 0, vs: 0 });
    motion.pose = seat.dataset.pose;
    markHere(seat);
    draw();
    echo.style.opacity = "1";
  }, 220);
}

function launch() {
  const target = box(motion.target);
  const distance = Math.hypot(target.x - st.x, target.y - st.y);
  st.vy -= Math.min(1300, 380 + distance * 0.55);
  st.vsq += 2.4;
  st.flying = true;
}

function springTo(target, dt) {
  const { k } = SPRING;
  const c = damping(SPRING);
  st.vx += (k * (target.x - st.x) - c * st.vx) * dt;
  st.vy += (k * (target.y - st.y) - c * st.vy) * dt;
  st.vs += (k * (target.s - st.s) - c * st.vs) * dt;
  st.x += st.vx * dt;
  st.y += st.vy * dt;
  st.s += st.vs * dt;
  const squashTarget = st.crouch > 0 ? -0.13 : 0;
  st.vsq += (SQUASH.k * (squashTarget - st.sq) - damping(SQUASH) * st.vsq) * dt;
  st.sq += st.vsq * dt;
}

function physics(dt) {
  if (st.crouch > 0) {
    st.crouch -= dt;
    if (st.crouch <= 0) launch();
  }
  const target = box(st.crouch > 0 ? motion.from : motion.target);
  springTo(target, dt);
  const distance = Math.hypot(target.x - st.x, target.y - st.y);
  const speed = Math.hypot(st.vx, st.vy);
  if (st.flying && distance < 10 && speed < 160) {
    st.flying = false;
    st.vsq -= 2.2;
    markHere(motion.target);
  }
  return { distance, speed };
}

function poseFrame(now) {
  if (!motion.step && motion.steps.length && st.crouch <= 0.06) {
    motion.step = { ...motion.steps.shift(), t0: now };
  }
  const step = motion.step;
  if (!step) return still(motion.pose);
  const progress = Math.min(1, (now - step.t0) / 1000 / step.dur);
  if (progress >= 1) {
    motion.pose = step.rev ? step.a : step.b;
    motion.step = null;
    return still(motion.pose);
  }
  const n = Math.round(progress * (FRAMES - 1));
  const frame = step.rev ? FRAMES - 1 - n : n;
  const col = frame % COLS;
  const row = Math.floor(frame / COLS);
  return {
    image: `url(sprites/${step.a}-${step.b}-512.avif)`,
    pos: `${(col * 100) / (COLS - 1)}% ${(row * 100) / (COLS - 1)}%`,
    size: `${COLS * 100}% ${COLS * 100}%`,
  };
}

function bodyTransform() {
  const speed = Math.hypot(st.vx, st.vy);
  const stretch = st.flying ? Math.min(0.12, speed / 7000) : 0;
  const sy = 1 + st.sq + stretch;
  const sx = 1 - st.sq * 0.7 - stretch * 0.6;
  const lean = Math.max(-14, Math.min(14, st.vx / 55));
  const k = st.s / BASE;
  const oy = BASE * ORIGIN_Y;
  const ky = k * sy;
  const ty = st.y - scrollY - oy + ky * (oy - BASE / 2);
  return `translate3d(${st.x - BASE / 2}px, ${ty}px, 0) rotate(${lean}deg) scale(${k * sx}, ${ky})`;
}

function draw(now = performance.now()) {
  echo.style.transform = bodyTransform();
  const frame = poseFrame(now);
  if (echo.style.backgroundImage !== frame.image) echo.style.backgroundImage = frame.image;
  echo.style.backgroundPosition = frame.pos;
  echo.style.backgroundSize = frame.size;
}

function isCalm({ distance, speed }) {
  const posing = motion.step || motion.steps.length;
  const squashing = Math.abs(st.sq) > 0.002 || Math.abs(st.vsq) > 0.02;
  return !st.flying && st.crouch <= 0 && distance < 0.5 && speed < 2 && !squashing && !posing;
}

function tick(now) {
  const dt = Math.min(1 / 30, (now - loop.last) / 1000 || 1 / 60);
  loop.last = now;
  const state = physics(dt);
  draw(now);
  if (isCalm(state)) {
    loop.running = false;
    return;
  }
  requestAnimationFrame(tick);
}

function wake() {
  if (loop.running) return;
  loop.running = true;
  loop.last = performance.now();
  requestAnimationFrame(tick);
}

function place() {
  Object.assign(st, box(motion.target));
  markHere(motion.target);
  draw();
}

function watchSections() {
  const thresholds = Array.from({ length: 21 }, (_, i) => i / 20);
  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        coverage.set(entry.target, entry.isIntersecting ? visibleHeight(entry.target) : 0);
      }
      pickSeat();
    },
    { threshold: thresholds },
  );
  for (const section of sections) observer.observe(section);
}

function watchScroll() {
  let queued = false;
  const onFrame = () => {
    queued = false;
    if (coverage.get(skills)) pickSeat();
    if (!loop.running) draw();
  };
  addEventListener(
    "scroll",
    () => {
      if (queued) return;
      queued = true;
      requestAnimationFrame(onFrame);
    },
    { passive: true },
  );
  addEventListener("resize", () => {
    pickSeat();
    wake();
  });
}

watchSections();
watchScroll();
addEventListener("load", () => {
  place();
  preload();
});
document.fonts?.ready.then(place);
place();

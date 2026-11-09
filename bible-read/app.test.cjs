const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const test = require("node:test");

const source = fs.readFileSync(__dirname + "/app.js", "utf8");
const bible = JSON.parse(fs.readFileSync(__dirname + "/../data/bible_db.json", "utf8"));
const plan = JSON.parse(fs.readFileSync(__dirname + "/data.json", "utf8"));
const boot = source.indexOf("  (async () => {", source.indexOf("// 10) Boot"));
assert.ok(boot > 0, "Keep the application boot out of the isolated playback test");

function setup(readings = plan[0].readings) {
  const listeners = new Map();
  const timers = [];
  const played = [];
  const alerts = [];
  const storage = new Map();
  const text = new Map();
  const classes = new Map();
  const properties = new Map();
  const events = new Map();
  const positions = [];
  let loads = 0;
  const audio = {
    src: "", readyState: 2, isConnected: true, currentTime: 0, loop: false,
    setAttribute() {},
    load() { loads++; this.currentTime = 0; },
    pause() { this.paused = true; },
    removeAttribute(name) { if (name === "src") this.src = ""; },
    play() { played.push(this.src); positions.push(this.currentTime); this.paused = false; return Promise.resolve(); },
    addEventListener(name, callback) {
      if (!listeners.has(name)) listeners.set(name, []);
      listeners.get(name).push(callback);
    },
  };
  const ui = (selector) => ({
    length: 1,
    text(value) { text.set(selector, value); return this; },
    html() { return this; }, val() { return this; },
    addClass(name) { classes.set(selector + ":" + name, true); return this; },
    removeClass(name) { classes.set(selector + ":" + name, false); return this; },
    toggleClass(name, enabled) { classes.set(selector + ":" + name, enabled); return this; },
    hasClass(name) { return classes.get(selector + ":" + name) || false; },
    prop(name, value) {
      if (arguments.length === 1) return properties.get(selector + ":" + name);
      properties.set(selector + ":" + name, value); return this;
    },
    attr(name, value) { properties.set(selector + ":" + name, value); return this; },
    off(name) { events.delete(selector + ":" + name); return this; },
    on(name, callback) { events.set(selector + ":" + name, callback); return this; },
  });
  const context = vm.createContext({
    window: {}, document: { getElementById: () => audio }, $: ui, console, navigator: { userAgent: "test" },
    alert: (message) => alerts.push(message),
    localStorage: { getItem: (key) => storage.get(key), setItem: (key, value) => storage.set(key, value) },
    fetch: async () => ({ ok: true, json: async () => bible }),
    setTimeout: (callback) => { timers.push(callback); return timers.length; }, clearTimeout() {},
  });
  vm.runInContext(source.slice(0, boot) +
    "window.playbackTest = { openBibleModal, playGoodtvDayQueue, resetGoodtvForDayChange, goodtvDayRuntime, bindGoodtvControls, toggleGoodtvPanel, closeBibleModal }; })();", context);
  const api = context.window.playbackTest;
  const state = { PLAN: [{ readings }], selectedDay: 1, cycle: 1, days: 1 };
  api.bindGoodtvControls(state);
  return {
    ...api, state, played, alerts, text, storage, audio, properties, positions,
    openBibleModal: (token) => api.openBibleModal(token, state),
    click: () => events.get("#goodtv-play:click")(),
    repeat: () => events.get("#goodtv-repeat:click")(),
    loads: () => loads,
    emit(name) { for (const callback of listeners.get(name) || []) callback(); },
    async ended() {
      // HTML audio loops internally without dispatching ended while loop is enabled.
      if (audio.loop && audio.src && !audio.paused) {
        audio.currentTime = 0;
        await audio.play();
        return;
      }
      audio.paused = true;
      for (const callback of listeners.get("ended") || []) callback();
      while (timers.length) timers.shift()();
      await new Promise(setImmediate);
    },
    chapters() { return played.map((url) => url.split("/").slice(-2).join("/")); },
  };
}

for (const [label, token, expected] of [
  ["first", "창1", ["1/001.mp3", "40/001.mp3", "15/001.mp3", "44/001.mp3"]],
  ["middle", "스1", ["15/001.mp3", "44/001.mp3"]],
  ["last", "행1", ["44/001.mp3"]],
]) {
  test(label + " selection plays only through the end of its day", async () => {
    const h = setup();
    await h.openBibleModal(token);
    await h.playGoodtvDayQueue(h.state);
    for (let i = 0; i < expected.length; i++) await h.ended();
    assert.deepEqual(h.chapters(), expected);
    assert.equal(h.goodtvDayRuntime.playing, false);
    assert.match(h.text.get("#goodtv-day-status"), label === "first" ? /전체 분량 재생 완료/ : /남은 분량을 모두 들었습니다/);
    const progress = JSON.parse(h.storage.get("bibleRead:progress:v2") || "{}");
    assert.equal(progress.cycles?.["1"]?.completed?.["1"] === true, label === "first");
  });
}

test("a multi-chapter selection keeps chapter and book order", async () => {
  const h = setup(["창1", "출11,12:1-28", "눅14"]);
  await h.openBibleModal("출11,12:1-28");
  await h.playGoodtvDayQueue(h.state);
  await h.ended();
  await h.ended();
  await h.ended();
  assert.deepEqual(h.chapters(), ["2/011.mp3", "2/012.mp3", "42/014.mp3"]);
});

test("verse selections distinguish repeated chapters and use chapter audio", async () => {
  const h = setup(["눅1:1-38", "눅1:39-80", "욥14"]);
  await h.openBibleModal("눅1:39-80");
  await h.playGoodtvDayQueue(h.state);
  assert.equal(h.goodtvDayRuntime.queue.length, 2);
  assert.equal(h.goodtvDayRuntime.queue[0].token, "눅1:39-80");
  await h.ended();
  await h.ended();
  assert.deepEqual(h.chapters(), ["42/001.mp3", "18/014.mp3"]);
});

test("restarting uses the frozen selection range", async () => {
  const h = setup();
  await h.openBibleModal("마1");
  await h.playGoodtvDayQueue(h.state);
  await h.ended();
  await h.playGoodtvDayQueue(h.state);
  await h.ended();
  await h.ended();
  assert.deepEqual(h.chapters(), ["40/001.mp3", "15/001.mp3", "40/001.mp3", "15/001.mp3", "44/001.mp3"]);
});

test("missing or stale selections never restart from the first chapter", async () => {
  for (const token of [null, "창2"]) {
    const h = setup();
    if (token) await h.openBibleModal(token);
    await h.playGoodtvDayQueue(h.state);
    assert.deepEqual(h.played, []);
    assert.equal(h.alerts.length, 1);
  }
});

test("changing days stops the old queue and requires a fresh selection", async () => {
  const h = setup();
  await h.openBibleModal("스1");
  await h.playGoodtvDayQueue(h.state);
  h.state.PLAN.push(plan[1]);
  h.state.selectedDay = 2;
  h.resetGoodtvForDayChange();
  await h.ended();
  await h.playGoodtvDayQueue(h.state);
  assert.deepEqual(h.chapters(), ["15/001.mp3"]);
  assert.equal(h.goodtvDayRuntime.playing, false);
  assert.equal(h.alerts.length, 1);
});


test("a single button starts the selected range and pauses/resumes without seeking", async () => {
  const h = setup();
  await h.openBibleModal("스1");
  assert.equal(h.text.get("#goodtv-play-range"), "스1 → 행1까지 이어서 재생");
  assert.deepEqual(h.played, []);
  await h.click();
  assert.deepEqual(h.chapters(), ["15/001.mp3"]);
  assert.equal(h.text.get("#goodtv-play"), "❚❚ 일시정지");
  h.audio.currentTime = 47.5;
  const loads = h.loads();
  await h.click();
  assert.equal(h.audio.paused, true);
  assert.equal(h.audio.currentTime, 47.5);
  assert.equal(h.goodtvDayRuntime.playing, true);
  assert.equal(h.text.get("#goodtv-play"), "▶ 재생");
  await h.click();
  assert.equal(h.audio.currentTime, 47.5);
  assert.equal(h.positions.at(-1), 47.5);
  assert.equal(h.loads(), loads);
  await h.ended();
  assert.equal(h.chapters().at(-1), "44/001.mp3");
  await h.ended();
  assert.equal(h.goodtvDayRuntime.playing, false);
  assert.equal(h.text.get("#goodtv-play"), "▶ 재생");
});

test("range preview changes with selection, including a single last chapter", async () => {
  const h = setup();
  await h.openBibleModal("마1");
  assert.equal(h.text.get("#goodtv-play-range"), "마1 → 행1까지 이어서 재생");
  await h.openBibleModal("행1");
  assert.equal(h.text.get("#goodtv-play-range"), "행1 재생");
  await h.click();
  assert.deepEqual(h.chapters(), ["44/001.mp3"]);
});

test("panel toggles preserve a paused track and the range", async () => {
  const h = setup();
  await h.openBibleModal("스1");
  await h.click();
  h.audio.currentTime = 32;
  await h.click();
  const loads = h.loads();
  await h.toggleGoodtvPanel();
  await h.toggleGoodtvPanel();
  await h.click();
  assert.equal(h.positions.at(-1), 32);
  assert.equal(h.loads(), loads);
  assert.equal(h.text.get("#goodtv-play-range"), "스1 → 행1까지 이어서 재생");
});

test("audio failure can be retried with the same button", async () => {
  const h = setup();
  await h.openBibleModal("스1");
  await h.click();
  h.emit("error");
  assert.equal(h.goodtvDayRuntime.playing, false);
  assert.equal(h.text.get("#goodtv-play"), "▶ 재생");
  await h.click();
  await h.ended();
  assert.equal(h.chapters().at(-1), "44/001.mp3");
});

test("closing while paused clears playback and the range", async () => {
  const h = setup();
  await h.openBibleModal("스1");
  await h.click();
  h.audio.currentTime = 32;
  await h.click();
  h.closeBibleModal();
  assert.equal(h.goodtvDayRuntime.playing, false);
  assert.equal(h.text.get("#goodtv-play-range"), "");
  assert.equal(h.audio.src, "");
});

test("audio panel contains exactly one play control and a range below it", () => {
  const html = fs.readFileSync(__dirname + "/index.html", "utf8");
  assert.equal((html.match(/id="goodtv-play"/g) || []).length, 1);
  assert.equal(html.includes('id="goodtv-play-day"'), false);
  assert.ok(html.indexOf('id="goodtv-play-range"') > html.indexOf('id="goodtv-play"'));
});


test("rapid clicks start only one queue", async () => {
  const h = setup();
  await h.openBibleModal("스1");
  await Promise.all([h.click(), h.click()]);
  assert.deepEqual(h.chapters(), ["15/001.mp3"]);
  assert.equal(h.properties.get("#goodtv-play:disabled"), false);
});

test("a late resume result cannot restore playback after closing", async () => {
  const h = setup();
  await h.openBibleModal("스1");
  await h.click();
  await h.click();
  let finish;
  h.audio.play = () => new Promise((resolve) => { finish = resolve; });
  const resume = h.click();
  h.closeBibleModal();
  finish();
  await resume;
  assert.equal(h.goodtvDayRuntime.playing, false);
  assert.equal(h.text.get("#goodtv-play"), "▶ 재생");
  assert.equal(h.properties.get("#goodtv-play:disabled"), false);
});

test("a late resume failure cannot stop a newly selected chapter", async () => {
  const h = setup();
  await h.openBibleModal("스1");
  await h.click();
  await h.click();
  const play = h.audio.play;
  let fail;
  h.audio.play = () => new Promise((resolve, reject) => { fail = reject; });
  const resume = h.click();
  await h.openBibleModal("행1");
  h.audio.play = play;
  await h.click();
  fail(new Error("old resume canceled"));
  await resume;
  assert.equal(h.goodtvDayRuntime.playing, true);
  assert.equal(h.chapters().at(-1), "44/001.mp3");
  assert.equal(h.text.get("#goodtv-play"), "❚❚ 일시정지");
  assert.equal(h.text.get("#goodtv-play-range"), "행1 재생");
});


test("repeat keeps the current chapter and disabling it advances to the next", async () => {
  const h = setup();
  await h.openBibleModal("스1");
  assert.equal(h.goodtvDayRuntime.repeat, false);
  h.repeat();
  assert.equal(h.properties.get("#goodtv-repeat:aria-pressed"), "true");
  assert.match(h.text.get("#goodtv-play-range"), /스1 → 행1.*스1 한 장 반복/);
  await h.click();
  await h.ended();
  await h.ended();
  assert.deepEqual(h.chapters(), ["15/001.mp3", "15/001.mp3", "15/001.mp3"]);
  assert.equal(h.audio.loop, true);
  assert.equal(h.goodtvDayRuntime.idx, 0);
  assert.equal(h.storage.has("bibleRead:progress:v2"), false);
  h.repeat();
  assert.equal(h.properties.get("#goodtv-repeat:aria-pressed"), "false");
  assert.equal(h.text.get("#goodtv-play-range"), "스1 → 행1까지 이어서 재생");
  await h.ended();
  await h.ended();
  assert.deepEqual(h.chapters(), ["15/001.mp3", "15/001.mp3", "15/001.mp3", "44/001.mp3"]);
  assert.equal(h.audio.loop, false);
  assert.equal(h.goodtvDayRuntime.playing, false);
});

test("repeat toggled while paused preserves playback position", async () => {
  const h = setup();
  await h.openBibleModal("스1");
  await h.click();
  h.audio.currentTime = 41;
  await h.click();
  const loads = h.loads();
  h.repeat();
  assert.equal(h.audio.paused, true);
  assert.equal(h.audio.currentTime, 41);
  assert.equal(h.loads(), loads);
  await h.click();
  assert.equal(h.positions.at(-1), 41);
  await h.ended();
  await h.ended();
  assert.equal(h.chapters().at(-1), "15/001.mp3");
  assert.match(h.text.get("#goodtv-play-range"), /스1 → 행1.*스1 한 장 반복/);
});

test("enabling repeat on the last track repeats that track instead of returning to the selection", async () => {
  const h = setup();
  await h.openBibleModal("스1");
  await h.click();
  await h.ended();
  h.repeat();
  await h.ended();
  assert.deepEqual(h.chapters(), ["15/001.mp3", "44/001.mp3", "44/001.mp3"]);
  assert.match(h.text.get("#goodtv-play-range"), /행1 한 장 반복/);
  h.repeat();
  await h.ended();
  assert.equal(h.goodtvDayRuntime.playing, false);
});

test("repeat can replay a completed range instead of only the last chapter", async () => {
  const h = setup();
  await h.openBibleModal("스1");
  await h.click();
  await h.ended();
  await h.ended();
  h.repeat();
  assert.deepEqual(h.chapters(), ["15/001.mp3", "44/001.mp3"]);
  await h.click();
  assert.equal(h.chapters().at(-1), "15/001.mp3");
});

test("single-chapter repeat starts from zero without reloading and stops when disabled", async () => {
  const h = setup();
  await h.openBibleModal("행1");
  h.repeat();
  await h.click();
  h.audio.currentTime = 120;
  const loads = h.loads();
  await h.ended();
  assert.equal(h.loads(), loads);
  assert.deepEqual(h.chapters(), ["44/001.mp3", "44/001.mp3"]);
  assert.equal(h.positions.at(-1), 0);
  h.repeat();
  await h.ended();
  assert.equal(h.goodtvDayRuntime.playing, false);
});

test("repeating the first chapter cannot complete a Day until all chapters finish", async () => {
  const h = setup();
  await h.openBibleModal("창1");
  h.repeat();
  await h.click();
  for (let i = 0; i < 4; i++) await h.ended();
  assert.equal(h.storage.has("bibleRead:progress:v2"), false);
  assert.equal(h.goodtvDayRuntime.playing, true);
  assert.deepEqual(h.chapters(), Array(5).fill("1/001.mp3"));
  h.repeat();
  for (let i = 0; i < 4; i++) await h.ended();
  assert.equal(JSON.parse(h.storage.get("bibleRead:progress:v2")).cycles["1"].completed["1"], true);
  assert.equal(h.goodtvDayRuntime.playing, false);
  assert.deepEqual(h.chapters().slice(-3), ["40/001.mp3", "15/001.mp3", "44/001.mp3"]);
});

test("a new Day replaces the frozen range and closing cancels repeat playback", async () => {
  const h = setup();
  await h.openBibleModal("스1");
  h.repeat();
  await h.click();
  h.state.PLAN.push(plan[1]);
  h.state.selectedDay = 2;
  h.resetGoodtvForDayChange();
  await h.openBibleModal("행2");
  await h.click();
  await h.ended();
  assert.deepEqual(h.chapters(), ["15/001.mp3", "44/002.mp3", "44/002.mp3"]);
  h.closeBibleModal();
  await h.ended();
  assert.equal(h.goodtvDayRuntime.queue.length, 0);
  assert.equal(h.goodtvDayRuntime.playing, false);
  assert.equal(h.played.length, 3);
});

test("partial completion preserves an existing manual Day completion", async () => {
  const h = setup();
  h.storage.set("bibleRead:progress:v2", JSON.stringify({ cycles: { "1": { completed: { "1": true } } } }));
  await h.openBibleModal("행1");
  await h.click();
  await h.ended();
  assert.equal(JSON.parse(h.storage.get("bibleRead:progress:v2")).cycles["1"].completed["1"], true);
});

test("repeat is a separate toggle with an accessible default-off state", () => {
  const html = fs.readFileSync(__dirname + "/index.html", "utf8");
  const toggle = html.match(/<button[^>]*id="goodtv-repeat"[^>]*>/)?.[0] || "";
  assert.equal(toggle.includes('aria-pressed="false"'), true);
  assert.equal(toggle.includes('type="button"'), true);
  assert.equal(html.includes('aria-label="현재 장 반복"'), true);
  assert.equal(html.includes("🔁 한 장 반복"), true);
});

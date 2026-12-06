const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const test = require("node:test");
const { createHash } = require("node:crypto");

const read = (name) => fs.readFileSync(__dirname + "/" + name, "utf8");
const bible = JSON.parse(read("../data/bible_db.json"));
const plan = JSON.parse(read("data.json"));
const source = read("app.js");
const boot = source.indexOf("  (async () => {", source.indexOf("// 10) Boot"));
assert.ok(boot > 0);
const catalog = read("goodtv-chapters.js");
const fixture = catalog + "\n" + source.slice(0, boot) + `
  Object.assign(globalThis, { openBibleModal, closeBibleModal, bindGoodtvControls,
    resetGoodtvStateKeepPanel, buildGoodtvDayQueue, buildBibleIndex, versesInRange, chapterClip });
})();`;

function setup(readings = plan[0].readings) {
  const storage = new Map(), uiValues = new Map(), events = new Map(), players = [];
  const states = new Map();
  const ui = (sel) => {
    if (states.has(sel)) return states.get(sel);
    const view = { length: 1 };
    for (const method of ["text", "attr", "prop", "html", "empty", "append", "addClass", "removeClass", "toggleClass", "removeAttr"]) {
      view[method] = (...args) => {
        if (method === "text" && !args.length) return uiValues.get(sel);
        if (method === "text" || method === "html") uiValues.set(sel, args[0]);
        if (method === "prop" || method === "attr") uiValues.set(sel + ":" + args[0], args[1]);
        if (method === "removeAttr") uiValues.delete(sel + ":" + args[0]);
        return view;
      };
    }
    view.hasClass = () => false;
    view.off = (event) => { events.delete(sel + ":" + event); return view; };
    view.on = (event, fn) => { events.set(sel + ":" + event, fn); return view; };
    states.set(sel, view);
    return view;
  };
  let sync;
  const loads = [], timeouts = new Map();
  let clockId = 0;
  class Player {
    constructor(_, cfg) { this.cfg = cfg; this.time = cfg.playerVars.start; players.push(this); loads.push(cfg.videoId); }
    ready() {
      if (this.initialized) return;
      this.initialized = true;
      this.cfg.events.onReady({target:this});
    }
    loadVideoById({videoId,startSeconds,endSeconds}) {
      this.time = startSeconds;
      this.end = endSeconds;
      loads.push(videoId);
    }
    cueVideoById(options) { this.loadVideoById(options); this.playState = 5; }
    getVideoData() { return {video_id: loads.at(-1)}; }
    state(data) { this.playState = data; this.cfg.events.onStateChange({target: this, data}); }
    fail(data) { this.cfg.events.onError({target: this, data}); }
    getCurrentTime() { return this.time; }
    getPlayerState() { return this.playState; }
    isMuted() { return Boolean(this.muted); }
    playVideo() { this.state(1); }
    mute() { this.muted = true; }
    unMute() { this.muted = false; }
    seekTo(t) { this.time = t; }
    destroy() { this.destroyed = true; }
  }
  const ctx = vm.createContext({
    window: { YT: { Player, PlayerState: { PLAYING: 1, ENDED: 0 } } },
    document: { createElement: () => ({}) }, location: { origin: "http://localhost" }, $: ui, console,
    localStorage: { getItem: (k) => storage.get(k), setItem: (k, v) => storage.set(k, v) },
    fetch: async () => ({ ok: true, json: async () => bible }),
    clearTimeout(id) { timeouts.delete(id); },
    setTimeout(fn, ms) { timeouts.set(++clockId, {fn, ms}); return clockId; },
    clearInterval() {}, setInterval(fn) { sync = fn; return 1; },
  });
  vm.runInContext(fixture, ctx);
  const state = { PLAN: [{readings}], selectedDay: 1, cycle: 1, days: 365 };
  ctx.bindGoodtvControls(state);
  return { ctx, state, players, loads, storage, uiValues,
    async retry() {
      const task = [...timeouts.entries()].find(([,v]) => v.ms < 2000);
      if (!task) return;
      timeouts.delete(task[0]); task[1].fn(); await new Promise(setImmediate);
    }, current: () => players.at(-1),
    open: (token) => ctx.openBibleModal(token, state),
    click: () => events.get("#goodtv-play:click")(),
    repeat: () => events.get("#goodtv-repeat:click")(),
    tick: () => sync(),
    async end() { const player = players.at(-1); player.ready(); player.state(1); player.state(0); await new Promise(setImmediate); },
  };
}

test("365일 배정은 날짜 순서대로 구약 1독, 시편과 신약 2독을 정확히 채운다", async () => {
  const {ctx} = setup();
  const idx = ctx.buildBibleIndex(bible.Bible);
  const all = new Map();
  const videos = new Set();
  let slots = 0, clips = 0;
  assert.equal(plan.length, 365);
  for (const [i, day] of plan.entries()) {
    const date = new Date(Date.UTC(2025, 0, i + 1)).toISOString().slice(5, 10);
    assert.equal(day.date, date);
    assert.equal(day.day, i + 1);
    assert.equal(day.readings.length, 4);
    slots += day.readings.length;
    const queue = await ctx.buildGoodtvDayQueue({PLAN:plan,selectedDay:i+1});
    for (const item of queue) {
      const key = item.bookNum + ":" + item.chapter;
      const verses = idx.bcToVerses.get(key);
      const clip = ctx.chapterClip(item);
      assert.ok(clip && clip.startSeconds < clip.endSeconds, item.token);
      videos.add(clip.videoId);
      assert.ok(item.vStart == null || (item.vStart >= 1 && item.vEnd <= verses.at(-1).end), item.token);
      const selected = ctx.versesInRange(verses, item.vStart, item.vEnd);
      assert.ok(selected.length, item.token);
      for (const v of selected) {
        const ref = key + ":" + v.p;
        all.set(ref, (all.get(ref) || 0) + 1);
      }
      clips++;
    }
  }
  assert.equal(slots, 1460);
  assert.equal(clips, 1623);
  assert.equal(videos.size, 66);
  assert.equal(all.size, 31088);
  for (const v of bible.Bible) {
    const key = [v.book, v.chapter, v.paragraph].join(":");
    assert.equal(all.get(key), v.book === 19 || v.book >= 40 ? 2 : 1, key);
  }
});

test("검증한 개역개정 본문, 절 번호, 합절이 보존된다", () => {
  const hash = createHash("sha256");
  for (const v of bible.Bible) {
    const text = v.sentence.replace(/<[^>]+>/g, "").replace(/[^\p{L}\p{N}]/gu, "");
    hash.update([v.book,v.chapter,v.paragraph,v.paragraphEnd ?? v.paragraph,text].join("|")+"\n");
  }
  assert.equal(hash.digest("hex"), "a787f9df2d257aa55ab1539e44b54a427b9c920764b2074d4400697782110a8c");
});

test("날마다성경 고유 분량과 장 경계 양쪽의 절 범위를 지킨다", async () => {
  const {ctx} = setup();
  assert.deepEqual(plan[202].readings, ["삿5","행9","렘18","막4"]);
  assert.equal(plan[58].readings[0], "출11,12:1-28");
  assert.equal(plan[59].readings[0], "출12:29-51");
  assert.equal(plan[219].readings[2], "렘36-37");
  const queue = await ctx.buildGoodtvDayQueue({PLAN:plan,selectedDay:131});
  assert.deepEqual(Array.from(queue.filter(v=>v.short==="사"), v=>[v.chapter,v.vStart,v.vEnd]), [[9,8,21],[10,1,4]]);
  assert.deepEqual(plan[338].readings, ["대하5,6:1-11","요일4","나3","눅19"]);
});

for (const [token, count] of [["창1",4],["스1",2],["행1",1]]) {
  test(token+"부터 그날 끝까지 듣고, 전체 분량만 자동 완료한다", async () => {
    const h = setup(); await h.open(token); await h.click();
    for (let i=0;i<count;i++) await h.end();
    assert.equal(h.loads.length,count);
    assert.equal(h.players.length,1);
    assert.match(h.uiValues.get("#goodtv-day-status"),/재생 완료/);
    const done = JSON.parse(h.storage.get("bibleRead:progress:v2") || "{}").cycles?.["1"]?.completed?.["1"];
    assert.equal(Boolean(done),count===4);
    await h.click();
    assert.equal(h.current().cfg.videoId,h.players[0].cfg.videoId);
  });
}

test("하나의 영상에서 다음 장으로 넘어갈 때 화면 본문과 듣기 링크도 갱신된다", async () => {
  const h=setup(["창1-2","마1"]); await h.open("창1-2"); await h.click();
  const player=h.current(); player.ready(); player.state(1); player.time=player.cfg.playerVars.end-1; h.tick();
  await new Promise(setImmediate);
  assert.equal(h.uiValues.get("#bible-modal-title"),"창2");
  assert.match(h.uiValues.get("#goodtv-official:href"),/\/1\/2$/);
});

test("권 전환 직후 HTML5 오류가 나면 현재 장부터 다시 연결하고 진도를 유지한다",async()=>{
  const h=setup(plan[202].readings); await h.open("삿5"); await h.click(); await h.end();
  const first=h.current(), acts=h.loads.at(-1);
  first.state(1); first.fail(5); await h.retry();
  const next=h.current(); assert.notEqual(next,first);
  assert.equal(next.cfg.videoId,acts); assert.equal(next.cfg.playerVars.start,0);
  first.state(0); next.ready(); assert.equal(next.muted,true);
  h.tick(); assert.equal(next.time,0);
  next.time=1; h.tick(); assert.equal(next.time,2395);
  h.tick(); assert.equal(next.muted,false); assert.equal(h.storage.size,0);
  await h.end(); await h.end(); await h.end();
  assert.equal(JSON.parse(h.storage.get("bibleRead:progress:v2")).cycles["1"].completed["1"],true);
});

test("마지막 복구는 표준 플레이어 준비 후 원래 장의 양 끝 시각으로 로드한다",async()=>{
  const h=setup(plan[202].readings);
  await h.open("삿5"); await h.click(); await h.end();
  const acts=h.loads.at(-1);
  h.current().fail(5); await h.retry();
  h.current().ready(); h.current().fail(5); await h.retry();
  const p=h.current();
  assert.equal(p.cfg.host,"https://www.youtube.com");
  assert.equal(p.cfg.videoId,undefined);
  p.ready(); assert.equal(h.loads.at(-1),acts);
  assert.equal(p.time,2395); assert.equal(p.end,2755);
  await h.end(); await h.end(); await h.end();
  assert.equal(JSON.parse(h.storage.get("bibleRead:progress:v2")).cycles["1"].completed["1"],true);
});

test("복구는 두 번으로 제한하고 모달을 닫으면 예약된 복구도 취소한다",async()=>{
  const h=setup(); await h.open("창1"); await h.click();
  for(let i=0;i<3;i++){h.current().fail(5);await h.retry();}
  assert.equal(h.players.length,3); assert.match(h.uiValues.get("#goodtv-day-status"),/링크/);
  await h.click(); h.current().fail(5); h.ctx.closeBibleModal(); await h.retry();
  assert.equal(h.players.length,4); assert.equal(h.storage.size,0);
});

test("임베드 제한과 삭제된 영상은 재시도 없이 해당 장 링크를 제공한다",async()=>{
  for(const code of [100,101,150,153]){
    const h=setup(); await h.open("스1"); await h.click(); h.current().fail(code); await h.retry();
    assert.equal(h.players.length,1); assert.match(h.uiValues.get("#goodtv-official:href"),/\/15\/1$/);
  }
});

test("닫기나 날짜 전환 뒤 이전 재생 이벤트는 다음 장을 열 수 없다",async()=>{
  const h=setup(); await h.open("창1"); await h.click(); const p=h.current(); p.ready();p.state(1);
  h.ctx.closeBibleModal(); p.state(0); assert.equal(h.players.length,1);
  await h.open("마1");await h.click(); const p2=h.current();p2.ready();p2.state(1);
  h.ctx.resetGoodtvStateKeepPanel();p2.state(0);assert.equal(h.players.length,2);
});

test("한 장 반복과 반복 해제, 일시정지 위치를 유지한다",async()=>{
  const h=setup(); await h.open("스1"); await h.click(); const p=h.current();p.ready();p.state(2);
  p.time=p.cfg.playerVars.start+15;h.repeat();await new Promise(setImmediate);
  assert.equal(h.current().cfg.playerVars.start,p.time);assert.equal(h.current().cfg.playerVars.autoplay,0);
  await h.end();assert.equal(h.current().cfg.videoId,p.cfg.videoId);
  h.repeat();await new Promise(setImmediate);await h.end();assert.notEqual(h.loads.at(-1),p.cfg.videoId);
});

test("절 분할은 동일한 장에서도 정확한 시작 위치를 선택하며 기존 수동 완료를 보존한다",async()=>{
  const h=setup(["눅1:1-38","눅1:39-80"]);
  h.storage.set("bibleRead:progress:v2",JSON.stringify({cycles:{"1":{completed:{"1":true}}}}));
  await h.open("눅1:39-80");await h.click();await h.end();
  assert.equal(h.players.length,1);
  assert.equal(JSON.parse(h.storage.get("bibleRead:progress:v2")).cycles["1"].completed["1"],true);
});

"use strict";

const STORAGE_KEY = "shiguang.dream-os.v1";
const DB_NAME = "shiguang-file-handles";
const DB_STORE = "handles";
const VAULT_HANDLE_KEY = "obsidian-vault";
const COLORS = [
  ["#0f766e", "#dff3e9", "🌱"],
  ["#5b7cfa", "#e9edff", "✦"],
  ["#f67c64", "#ffebe7", "☀"],
  ["#9b6cf2", "#f0e9ff", "◈"],
  ["#e99a22", "#fff1d8", "⌁"]
];

const initialState = () => ({
  version: 1,
  dreams: [],
  tasks: [],
  reviews: [],
  logs: [],
  settings: { autoSync: true, gentleNudge: true },
  focus: { taskId: null, remaining: 900, running: false, lastStartedAt: null },
  meta: { createdAt: new Date().toISOString(), lastSync: null }
});

let state = loadState();
let currentView = "today";
let selectedDreamId = state.dreams[0]?.id || null;
let vaultHandle = null;
let vaultPermission = "unknown";
let focusInterval = null;
let syncTimer = null;

const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];
const uid = prefix => `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
const nowIso = () => new Date().toISOString();
const dateKey = value => {
  const d = value ? new Date(value) : new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
};
const formatDate = value => value ? new Intl.DateTimeFormat("zh-CN", { month: "short", day: "numeric" }).format(new Date(value)) : "未设日期";
const formatDateLong = value => new Intl.DateTimeFormat("zh-CN", { year: "numeric", month: "long", day: "numeric", weekday: "long" }).format(value ? new Date(value) : new Date());
const escapeHtml = value => String(value ?? "").replace(/[&<>'"]/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" })[char]);
const clamp = (n, min, max) => Math.min(max, Math.max(min, n));
const dreamById = id => state.dreams.find(dream => dream.id === id);
const taskById = id => state.tasks.find(task => task.id === id);

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return initialState();
    const parsed = JSON.parse(raw);
    return {
      ...initialState(),
      ...parsed,
      dreams: Array.isArray(parsed.dreams) ? parsed.dreams : [],
      tasks: Array.isArray(parsed.tasks) ? parsed.tasks : [],
      reviews: Array.isArray(parsed.reviews) ? parsed.reviews : [],
      logs: Array.isArray(parsed.logs) ? parsed.logs : [],
      settings: { ...initialState().settings, ...(parsed.settings || {}) },
      focus: { ...initialState().focus, ...(parsed.focus || {}) },
      meta: { ...initialState().meta, ...(parsed.meta || {}) }
    };
  } catch (error) {
    console.warn("无法读取本机数据，已使用空白状态。", error);
    return initialState();
  }
}

function persist({ render = true, sync = true } = {}) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  if (render) renderAll();
  if (sync && state.settings.autoSync && vaultHandle) scheduleVaultSync();
}

function scoreDream(dream) {
  return clamp(Math.round(Number(dream.importance || 3) * 10 + Number(dream.urgency || 3) * 7 + Number(dream.momentum || 3) * 3), 0, 100);
}

function dreamProgress(dreamId) {
  const tasks = state.tasks.filter(task => task.dreamId === dreamId);
  if (!tasks.length) return 0;
  return Math.round(tasks.filter(task => task.status === "done").length / tasks.length * 100);
}

function readyTasks() {
  return state.tasks.filter(task => task.status !== "done" && Number(task.minutes) <= 15).sort((a, b) => {
    const da = scoreDream(dreamById(a.dreamId) || {});
    const db = scoreDream(dreamById(b.dreamId) || {});
    return db - da || new Date(a.createdAt) - new Date(b.createdAt);
  });
}

function pendingBreakdowns() {
  return state.tasks.filter(task => task.status !== "done" && Number(task.minutes) > 15);
}

function logEvent(type, text, extra = {}) {
  state.logs.unshift({ id: uid("log"), type, text, createdAt: nowIso(), ...extra });
  state.logs = state.logs.slice(0, 500);
}

function greeting() {
  const hour = new Date().getHours();
  if (hour < 6) return "夜深了，先照顾好自己";
  if (hour < 11) return "早上好，选一件最重要的小事";
  if (hour < 14) return "中午好，给今天留一点余地";
  if (hour < 18) return "下午好，让下一步足够小";
  return "晚上好，记得为今天收尾";
}

function coachMessage() {
  const ready = readyTasks();
  const unfinished = state.tasks.filter(task => task.status !== "done");
  if (!state.dreams.length) return "先写下一个你真正在意的梦想。方向不必完美，只要足够真实。";
  if (!state.tasks.length) return "梦想已经有了轮廓。现在把它拆成一个可以开始的动作。";
  if (pendingBreakdowns().length) return `还有 ${pendingBreakdowns().length} 个任务太大。把它们继续拆小，直到不需要鼓起勇气就能开始。`;
  if (ready.length) return `你已经准备好 ${ready.length} 个小行动。选一个，专注 15 分钟就够了。`;
  if (unfinished.length) return "先不追求更多。看看现有任务里，哪一步可以重新缩小。";
  return "你完成了当前清单。停一下，感受这份推进，再决定下一个方向。";
}

function setView(view) {
  currentView = view;
  $$("[data-view-panel]").forEach(panel => panel.classList.toggle("active", panel.dataset.viewPanel === view));
  $$(".nav-item").forEach(item => item.classList.toggle("active", item.dataset.view === view));
  document.body.classList.remove("nav-open");
  $("#menuButton").setAttribute("aria-expanded", "false");
  renderView(view);
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function renderAll() {
  updateHeader();
  renderView(currentView);
  updateSyncPill();
}

function renderView(view) {
  const renderers = { today: renderToday, dreams: renderDreams, breakdown: renderBreakdown, focus: renderFocus, review: renderReview, vault: renderVault };
  renderers[view]?.();
}

function updateHeader() {
  $("#topDate").textContent = formatDateLong();
  $("#topGreeting").textContent = greeting();
}

function updateSyncPill(status, label) {
  const pill = $("#syncPill");
  if (!pill) return;
  pill.className = "sync-pill";
  if (status) pill.classList.add(status);
  const text = label || (vaultPermission === "granted" ? "已连接 Vault" : vaultHandle ? "等待 Vault 授权" : "仅存本机");
  pill.querySelector("b").textContent = text;
}

function emptyState(title, message, buttonText, action, extra = "") {
  return `<div class="empty-state">${extra}<div class="empty-orbit" aria-hidden="true"><i></i><b>✦</b></div><h3>${escapeHtml(title)}</h3><p>${escapeHtml(message)}</p><button class="button button-primary" data-action="${action}">${escapeHtml(buttonText)}</button></div>`;
}

function renderToday() {
  const container = $("#view-today");
  const completedToday = state.tasks.filter(task => task.status === "done" && dateKey(task.completedAt) === dateKey()).length;
  const ready = readyTasks().slice(0, 4);
  const topDream = [...state.dreams].filter(d => d.status !== "completed").sort((a, b) => scoreDream(b) - scoreDream(a))[0];
  const focusMinutes = state.logs.filter(log => log.type === "focus" && dateKey(log.createdAt) === dateKey()).reduce((sum, log) => sum + Number(log.minutes || 0), 0);
  const reviewDone = state.reviews.some(review => review.date === dateKey());

  container.innerHTML = `
    <div class="hero-grid">
      <article class="hero-card">
        <div class="hero-glow"></div>
        <span class="eyebrow">今天的方向</span>
        <h1>${state.dreams.length ? "让梦想落在今天的十五分钟里。" : "把你想去的地方，变成今天能做的一小步。"}</h1>
        <p>${state.dreams.length ? `当前优先梦想：${escapeHtml(topDream?.title || "等待选择")}。不需要一口气走完，先完成一个可见的动作。` : "这里会帮你管理多个梦想、判断轻重缓急，再一步步拆到可以立刻开始。"}</p>
        <div class="hero-actions">
          <button class="button button-primary" data-action="${state.dreams.length ? "go-breakdown" : "add-dream"}">${state.dreams.length ? "拆解下一步" : "写下第一个梦想"}</button>
          <button class="button button-secondary" data-action="go-focus">开始 15 分钟</button>
        </div>
      </article>
      <aside class="coach-card">
        <div class="coach-avatar" aria-hidden="true">✦</div>
        <h3>给你的一句话</h3>
        <p>${escapeHtml(coachMessage())}</p>
        <div class="coach-foot"><span>温和提醒 · 不做评价</span><span>${new Date().getHours() < 18 ? "今天" : "今晚"}</span></div>
      </aside>
    </div>

    <div class="stat-grid">
      <article class="stat-card"><span>进行中的梦想</span><strong>${state.dreams.filter(d => d.status !== "completed").length}</strong><small>保持聚焦</small></article>
      <article class="stat-card"><span>可立即执行</span><strong>${readyTasks().length}</strong><small>≤ 15 分钟</small></article>
      <article class="stat-card"><span>今天已完成</span><strong>${completedToday}</strong><small>每一步都算数</small></article>
      <article class="stat-card"><span>今日专注</span><strong>${focusMinutes}<small> 分钟</small></strong><small>${reviewDone ? "复盘已完成" : "等待晚间复盘"}</small></article>
    </div>

    <div class="dashboard-grid">
      <section class="panel panel-pad">
        <div class="panel-head"><div><span class="eyebrow">下一步</span><h2>现在可以做什么</h2></div><button class="button button-ghost button-small" data-action="go-breakdown">查看全部</button></div>
        ${ready.length ? `<div class="task-list">${ready.map(task => taskRow(task)).join("")}</div>` : emptyState("还没有 15 分钟行动", "把一个大任务继续拆小，直到它清晰、具体、可以立刻开始。", "去拆解任务", state.dreams.length ? "go-breakdown" : "add-dream")}
      </section>
      <aside class="panel panel-pad">
        <div class="panel-head"><div><span class="eyebrow">优先事项</span><h2>${topDream ? escapeHtml(topDream.title) : "等待一个方向"}</h2></div>${topDream ? `<span class="time-chip">${scoreDream(topDream)} 分</span>` : ""}</div>
        ${topDream ? `
          <p>${escapeHtml(topDream.why || topDream.vision || "为这个梦想写下一句真正重要的理由。")}</p>
          <div class="progress-wrap"><div class="progress-label"><span>任务进度</span><b>${dreamProgress(topDream.id)}%</b></div><div class="progress-track"><span style="width:${dreamProgress(topDream.id)}%"></span></div></div>
          <div class="dream-meta"><span class="tag">${escapeHtml(topDream.category)}</span><span class="tag">目标 ${formatDate(topDream.targetDate)}</span></div>
          <button class="button button-secondary" data-action="select-dream-breakdown" data-id="${topDream.id}">继续推进</button>
        ` : `<p>梦想可以很大，也可以只是“想让生活多一点什么”。写下来，我们再一起把它变清晰。</p><button class="button button-primary" data-action="add-dream">新增梦想</button>`}
      </aside>
    </div>`;
}

function taskRow(task) {
  const dream = dreamById(task.dreamId);
  const isDone = task.status === "done";
  return `<article class="task-row ${isDone ? "done" : ""}">
    <button class="check-button" data-action="toggle-task" data-id="${task.id}" aria-label="${isDone ? "恢复任务" : "完成任务"}">${isDone ? "✓" : ""}</button>
    <div><div class="task-title">${escapeHtml(task.title)}</div><div class="task-meta"><span>${escapeHtml(dream?.title || "未关联梦想")}</span><span>·</span><span>${escapeHtml(task.outcome || "完成这一步")}</span></div></div>
    <div class="task-actions"><span class="time-chip ready">${Number(task.minutes) || 15} 分钟</span>${!isDone ? `<button class="mini-icon" title="专注执行" data-action="focus-task" data-id="${task.id}">▶</button>` : ""}</div>
  </article>`;
}

function renderDreams() {
  const container = $("#view-dreams");
  const dreams = [...state.dreams].sort((a, b) => scoreDream(b) - scoreDream(a));
  container.innerHTML = `
    <header class="page-heading"><div><span class="eyebrow">梦想地图</span><h1>看清所有方向，再决定先走哪条路。</h1><p>优先分由重要性、紧迫性和当前动力共同计算。它只帮助选择，不替你定义人生。</p></div><div class="heading-actions"><button class="button button-primary" data-action="add-dream">＋ 新增梦想</button></div></header>
    ${dreams.length ? `
      <div class="dream-grid">${dreams.map((dream, index) => dreamCard(dream, index)).join("")}</div>
      <section style="margin-top:1.5rem">
        <div class="panel-head"><div><span class="eyebrow">优先矩阵</span><h2>重要 × 紧迫</h2></div><span class="tag">分数仅作参考</span></div>
        ${priorityBoard(dreams)}
      </section>
    ` : `<section class="panel">${emptyState("你的梦想地图还是空白", "先记下一个此刻最牵动你的方向。你可以稍后补充日期、分数和详细计划。", "新增第一个梦想", "add-dream")}</section>`}`;
}

function dreamCard(dream, index) {
  const [color, soft, icon] = COLORS[index % COLORS.length];
  const progress = dreamProgress(dream.id);
  return `<article class="dream-card" style="--card-color:${color};--card-soft:${soft};--score:${scoreDream(dream)}">
    <div class="dream-top"><div class="dream-icon" aria-hidden="true">${icon}</div><div class="score-ring" title="优先分"><span>${scoreDream(dream)}</span></div></div>
    <h3>${escapeHtml(dream.title)}</h3><p class="why">${escapeHtml(dream.why || dream.vision || "还没有写下为什么。")}</p>
    <div class="dream-meta"><span class="tag">${escapeHtml(dream.category)}</span><span class="tag">${escapeHtml(dream.horizon)}</span>${dream.status === "paused" ? `<span class="tag urgent">已暂停</span>` : ""}</div>
    <div class="progress-wrap"><div class="progress-label"><span>行动进度</span><b>${progress}%</b></div><div class="progress-track"><span style="width:${progress}%"></span></div></div>
    <div class="dream-actions"><button class="button button-primary button-small" data-action="select-dream-breakdown" data-id="${dream.id}">拆解任务</button><button class="button button-ghost button-small" data-action="edit-dream" data-id="${dream.id}">编辑</button><button class="mini-icon" title="更多操作" data-action="dream-menu" data-id="${dream.id}">•••</button></div>
  </article>`;
}

function priorityBoard(dreams) {
  const groups = [
    { title: "重要且紧迫", note: "优先处理，避免同时推进太多", color: "#f67c64", list: dreams.filter(d => d.importance >= 4 && d.urgency >= 4) },
    { title: "重要但不紧迫", note: "主动安排时间，长期价值通常在这里", color: "#0f766e", list: dreams.filter(d => d.importance >= 4 && d.urgency < 4) },
    { title: "紧迫但较次要", note: "缩小、委托或限制投入", color: "#f4b942", list: dreams.filter(d => d.importance < 4 && d.urgency >= 4) },
    { title: "可暂缓观察", note: "先保留，不必因为记录了就立刻行动", color: "#8b9b95", list: dreams.filter(d => d.importance < 4 && d.urgency < 4) }
  ];
  return `<div class="priority-board">${groups.map(group => `<section class="quadrant" style="--q-color:${group.color}"><h3><i></i>${group.title}</h3><p>${group.note}</p>${group.list.length ? group.list.map(d => `<div class="quadrant-item">${escapeHtml(d.title)} · ${scoreDream(d)} 分</div>`).join("") : `<div class="quadrant-item" style="opacity:.55">暂无梦想</div>`}</section>`).join("")}</div>`;
}

function renderBreakdown() {
  const container = $("#view-breakdown");
  if (!selectedDreamId || !dreamById(selectedDreamId)) selectedDreamId = state.dreams[0]?.id || null;
  const selected = dreamById(selectedDreamId);
  container.innerHTML = `
    <header class="page-heading"><div><span class="eyebrow">任务拆解</span><h1>不断问“下一步是什么”，直到能在 15 分钟内完成。</h1><p>大任务不是失败，只是还不够具体。每一层都写成看得见结果的动作。</p></div>${selected ? `<button class="button button-primary" data-action="add-task" data-dream-id="${selected.id}">＋ 添加下一步</button>` : ""}</header>
    ${state.dreams.length ? `<div class="breakdown-layout">
      <aside class="panel dream-selector">${state.dreams.map(dream => `<button class="selector-item ${dream.id === selectedDreamId ? "active" : ""}" data-action="choose-breakdown-dream" data-id="${dream.id}"><strong>${escapeHtml(dream.title)}</strong><span>${state.tasks.filter(t => t.dreamId === dream.id && t.status !== "done").length} 个待办 · ${dreamProgress(dream.id)}%</span></button>`).join("")}</aside>
      <section class="panel tree-panel">
        <div class="panel-head"><div><span class="eyebrow">当前梦想</span><h2>${escapeHtml(selected?.title)}</h2></div><span class="time-chip">${scoreDream(selected)} 优先分</span></div>
        <div class="tree-guide"><b>拆解判断：</b><span>是否清楚第一步？</span><span>·</span><span>是否有可见完成标准？</span><span>·</span><span>能否在 15 分钟内完成？</span></div>
        ${renderTaskTree(selected.id)}
      </section>
    </div>` : `<section class="panel">${emptyState("先有一个梦想，才能开始拆解", "不用写得宏大或完整。先给这个方向一个名字，再把它变成下一步。", "新增梦想", "add-dream")}</section>`}`;
}

function renderTaskTree(dreamId) {
  const tasks = state.tasks.filter(task => task.dreamId === dreamId);
  if (!tasks.length) return emptyState("还没有行动路径", "从一个阶段目标或下一步开始。超过 15 分钟的任务会被标记为“继续拆分”。", "添加第一步", "add-task", `<input type="hidden" data-empty-dream="${dreamId}">`);
  const roots = tasks.filter(task => !task.parentId || !tasks.some(parent => parent.id === task.parentId));
  const build = task => {
    const children = tasks.filter(child => child.parentId === task.id);
    const ready = Number(task.minutes) <= 15;
    const done = task.status === "done";
    return `<li class="tree-node"><div class="tree-card ${ready ? "ready-action" : "needs-breakdown"} ${done ? "done" : ""}">
      <div class="tree-card-main"><strong>${escapeHtml(task.title)}</strong><small>${escapeHtml(task.outcome || "完成这一步")} · ${Number(task.minutes) || 15} 分钟</small></div>
      <div class="task-actions"><span class="time-chip ${ready ? "ready" : "break"}">${ready ? "可执行" : "继续拆分"}</span>${!ready && !done ? `<button class="mini-icon" title="添加子任务" data-action="add-child-task" data-id="${task.id}">＋</button>` : ""}${ready && !done ? `<button class="mini-icon" title="开始专注" data-action="focus-task" data-id="${task.id}">▶</button>` : ""}<button class="mini-icon" title="完成或恢复" data-action="toggle-task" data-id="${task.id}">${done ? "↺" : "✓"}</button><button class="mini-icon" title="编辑" data-action="edit-task" data-id="${task.id}">⋯</button></div>
    </div>${children.length ? `<ul>${children.map(build).join("")}</ul>` : ""}</li>`;
  };
  return `<ul class="task-tree">${roots.map(build).join("")}</ul>`;
}

function renderFocus() {
  const container = $("#view-focus");
  const tasks = readyTasks();
  if (!taskById(state.focus.taskId) || Number(taskById(state.focus.taskId)?.minutes) > 15 || taskById(state.focus.taskId)?.status === "done") {
    state.focus.taskId = tasks[0]?.id || null;
    state.focus.running = false;
    state.focus.remaining = 900;
    state.focus.lastStartedAt = null;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  }
  const current = taskById(state.focus.taskId);
  container.innerHTML = `
    <header class="page-heading"><div><span class="eyebrow">专注执行</span><h1>十五分钟，只做眼前这一小步。</h1><p>关闭多余窗口，允许结果不完美。计时结束后，你可以完成、继续或重新拆小。</p></div></header>
    <div class="focus-stage">
      <section class="focus-card">
        <div class="focus-task"><label for="focusTaskSelect" class="field-label">这 15 分钟，我要完成</label><select id="focusTaskSelect" ${tasks.length ? "" : "disabled"}>${tasks.length ? tasks.map(task => `<option value="${task.id}" ${task.id === state.focus.taskId ? "selected" : ""}>${escapeHtml(task.title)} · ${escapeHtml(dreamById(task.dreamId)?.title || "")}</option>`).join("") : `<option>还没有可执行的任务</option>`}</select></div>
        <div class="timer-ring" id="timerRing"><div class="timer-time" id="timerTime">15:00<small>专注时间</small></div></div>
        <div class="focus-controls">
          <button class="button button-primary" data-action="toggle-focus" ${current ? "" : "disabled"}>${state.focus.running ? "暂停一下" : state.focus.remaining < 900 ? "继续专注" : "开始专注"}</button>
          <button class="button button-secondary" data-action="reset-focus" ${current ? "" : "disabled"}>重新计时</button>
          ${current ? `<button class="button button-secondary" data-action="complete-focus-task" data-id="${current.id}">完成任务</button>` : ""}
        </div>
        <p class="focus-tip">${current ? `完成标准：${escapeHtml(current.outcome || "完成这一步，并留下可见结果")}` : "先去任务拆解页，准备一个不超过 15 分钟的行动。"}</p>
      </section>
      ${!tasks.length ? `<div class="notice info" style="margin-top:1rem">没有可执行任务。先把一个大任务继续拆小，再回来开始计时。</div>` : ""}
    </div>`;
  syncTimerDisplay();
}

function renderReview() {
  const container = $("#view-review");
  const todayReview = state.reviews.find(review => review.date === dateKey());
  const recent = [...state.reviews].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 7);
  container.innerHTML = `
    <header class="page-heading"><div><span class="eyebrow">每日复盘</span><h1>记录真实发生的事，而不是审判自己。</h1><p>把进展、阻力和明天的第一步留在这里。复盘会作为独立 Markdown 自动存进 Obsidian。</p></div></header>
    <div class="review-layout">
      <form class="panel review-form" id="reviewForm">
        <div class="panel-head"><div><span class="eyebrow">${dateKey()}</span><h2>${todayReview ? "更新今天的复盘" : "为今天轻轻收尾"}</h2></div></div>
        <div class="field-full"><span class="field-label">今天整体感觉如何？</span><div class="mood-row">${[[1,"😣"],[2,"😕"],[3,"😐"],[4,"🙂"],[5,"🌟"]].map(([value, icon]) => `<label class="mood-option"><input type="radio" name="mood" value="${value}" ${(todayReview?.mood || 3) == value ? "checked" : ""}><span title="${value} 分">${icon}</span></label>`).join("")}</div></div>
        <div class="field-full" style="margin-top:1rem"><label for="reviewWins">今天值得记住的进展</label><textarea id="reviewWins" name="wins" placeholder="哪怕只是开始了五分钟……">${escapeHtml(todayReview?.wins || "")}</textarea></div>
        <div class="field-full" style="margin-top:.8rem"><label for="reviewBlockers">遇到的阻力</label><textarea id="reviewBlockers" name="blockers" placeholder="是什么让行动变难？不急着解决，先看见它。">${escapeHtml(todayReview?.blockers || "")}</textarea></div>
        <div class="field-full" style="margin-top:.8rem"><label for="reviewTomorrow">明天最小的第一步</label><input id="reviewTomorrow" name="tomorrow" value="${escapeHtml(todayReview?.tomorrow || "")}" placeholder="例如：打开文档，写下三个标题"></div>
        <button class="button button-primary" type="submit" style="margin-top:1rem">${todayReview ? "保存更新" : "保存今天的复盘"}</button>
      </form>
      <aside class="panel review-history">
        <div class="panel-head"><div><span class="eyebrow">最近记录</span><h2>你的过程轨迹</h2></div></div>
        ${recent.length ? recent.map(review => `<article class="review-entry"><header><strong>${escapeHtml(review.date)}</strong><span>${["","😣","😕","😐","🙂","🌟"][review.mood] || "😐"}</span></header><p>${escapeHtml(review.wins || "这一天没有留下进展文字。")}</p>${review.tomorrow ? `<span class="tag">下一步：${escapeHtml(review.tomorrow)}</span>` : ""}</article>`).join("") : `<p>第一篇复盘会出现在这里。几句话就够，不需要写成完整日记。</p>`}
      </aside>
    </div>`;
}

function renderVault() {
  const container = $("#view-vault");
  const supported = "showDirectoryPicker" in window;
  const connected = vaultHandle && vaultPermission === "granted";
  const fileCount = buildMarkdownFiles().length;
  container.innerHTML = `
    <header class="page-heading"><div><span class="eyebrow">Obsidian 存档</span><h1>你的记录，由你保管。</h1><p>网站只会在你选择的 Vault 中创建“拾光”文件夹。不会读取、上传或修改该文件夹之外的内容。</p></div></header>
    <div class="vault-hero">
      <section class="panel vault-card">
        <div class="panel-head"><div><span class="eyebrow">安全授权</span><h2>${connected ? "已连接到 Obsidian Vault" : vaultHandle ? "已记住 Vault，等待重新授权" : "连接你的 Obsidian Vault"}</h2></div></div>
        <p>${supported ? "点击后，浏览器会打开系统文件夹选择器。请选择你的 Obsidian Vault 根目录；授权仅保存在本机浏览器中。" : "当前浏览器不支持直接写入文件夹。你仍可下载完整 Markdown 备份，再手动放入 Obsidian。建议使用最新版 Chrome 或 Edge。"}</p>
        <ul class="security-list"><li>默认数据只存于当前浏览器，不经过远程服务器</li><li>每次写入前检查浏览器授予的文件夹权限</li><li>只在所选 Vault 内创建和更新“拾光”目录</li><li>随时可以断开连接；原有 Markdown 不会被删除</li></ul>
        <div class="heading-actions">
          ${supported ? `<button class="button button-primary" data-action="connect-vault">${vaultHandle ? "重新授权并同步" : "选择 Vault 并授权"}</button>` : ""}
          <button class="button button-secondary" data-action="sync-vault" ${connected ? "" : "disabled"}>立即同步</button>
          <button class="button button-secondary" data-action="export-markdown">下载 Markdown 备份</button>
          ${vaultHandle ? `<button class="button button-danger" data-action="disconnect-vault">断开连接</button>` : ""}
        </div>
        ${!supported ? `<div class="notice" style="margin-top:1rem">浏览器兼容提示：直接写入本机文件夹需要 File System Access API。下载备份不受影响。</div>` : ""}
        <div class="file-tree">${escapeHtml(`你的 Vault/\n└─ 拾光/\n   ├─ 梦想/\n   ├─ 计划与任务/\n   ├─ 每日复盘/\n   ├─ 过程日志/\n   ├─ 梦想总览.md\n   └─ 使用说明.md`)}</div>
      </section>
      <aside>
        <section class="vault-status">
          <div class="status-orb" aria-hidden="true">◇</div><h2 style="margin-top:1rem">${connected ? "同步已就绪" : "仅存本机"}</h2><p>${connected ? `已获准写入“${escapeHtml(vaultHandle.name)}”。后续更改可自动保存为 Markdown。` : "所有内容仍安全保存在当前浏览器。连接 Vault 后会生成可被 Obsidian 直接索引的 Markdown。"}</p>
          <dl><dt>待生成文件</dt><dd>${fileCount}</dd><dt>自动同步</dt><dd>${state.settings.autoSync ? "开启" : "关闭"}</dd><dt>最近同步</dt><dd>${state.meta.lastSync ? new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit", month: "numeric", day: "numeric" }).format(new Date(state.meta.lastSync)) : "尚未"}</dd></dl>
        </section>
        <section class="panel panel-pad" style="margin-top:1rem">
          <div class="panel-head"><h3>保存设置</h3></div>
          <div class="setting-row"><div><strong>内容变更后自动同步</strong><p>仅在 Vault 权限有效时写入</p></div><label class="switch"><input type="checkbox" data-setting="autoSync" ${state.settings.autoSync ? "checked" : ""}><span></span></label></div>
          <div class="setting-row"><div><strong>温和督促提示</strong><p>根据任务状态显示鼓励文字</p></div><label class="switch"><input type="checkbox" data-setting="gentleNudge" ${state.settings.gentleNudge ? "checked" : ""}><span></span></label></div>
        </section>
      </aside>
    </div>`;
}

function openDialog({ eyebrow = "", title, body, submitText = "保存", cancelText = "取消", onSubmit, danger = false }) {
  const dialog = $("#appDialog");
  $("#dialogEyebrow").textContent = eyebrow;
  $("#dialogTitle").textContent = title;
  $("#dialogBody").innerHTML = body;
  $("#dialogActions").innerHTML = `<button class="button button-secondary" value="cancel" type="button" data-dialog-close>${cancelText}</button>${onSubmit ? `<button class="button ${danger ? "button-danger" : "button-primary"}" type="submit">${submitText}</button>` : ""}`;
  const form = $("#dialogForm");
  form.onsubmit = event => {
    event.preventDefault();
    const result = onSubmit?.(new FormData(form), form);
    if (result !== false) dialog.close();
  };
  $("#dialogActions [data-dialog-close]")?.addEventListener("click", () => dialog.close());
  dialog.showModal();
  setTimeout(() => $("#dialogBody input:not([type=hidden]), #dialogBody textarea, #dialogBody select")?.focus(), 40);
}

function openDreamForm(existing) {
  const dream = existing || { title: "", vision: "", why: "", category: "个人成长", horizon: "一年内", targetDate: "", importance: 4, urgency: 3, momentum: 3, status: "active" };
  openDialog({
    eyebrow: existing ? "编辑梦想" : "新的方向",
    title: existing ? "让这个梦想更清晰" : "写下一个真正想去的地方",
    submitText: existing ? "保存修改" : "保存梦想",
    body: `<div class="field-grid">
      <div class="field-full"><label for="dreamTitle">梦想名称 *</label><input id="dreamTitle" name="title" required maxlength="80" value="${escapeHtml(dream.title)}" placeholder="例如：完成第一部短片"></div>
      <div class="field-full"><label for="dreamWhy">为什么它对你重要？</label><textarea id="dreamWhy" name="why" maxlength="600" placeholder="这个理由会在犹豫时提醒你。">${escapeHtml(dream.why)}</textarea></div>
      <div class="field-full"><label for="dreamVision">你希望看到怎样的结果？</label><textarea id="dreamVision" name="vision" maxlength="600" placeholder="尽量写成可以观察到的画面。">${escapeHtml(dream.vision)}</textarea></div>
      <div class="field"><label for="dreamCategory">领域</label><select id="dreamCategory" name="category">${["个人成长","健康与活力","事业与创造","关系与家庭","财务与自由","体验与旅行","其他"].map(item => `<option ${item === dream.category ? "selected" : ""}>${item}</option>`).join("")}</select></div>
      <div class="field"><label for="dreamHorizon">时间尺度</label><select id="dreamHorizon" name="horizon">${["三个月内","一年内","三年内","长期愿景"].map(item => `<option ${item === dream.horizon ? "selected" : ""}>${item}</option>`).join("")}</select></div>
      <div class="field"><label for="dreamTarget">希望达成日期</label><input id="dreamTarget" type="date" name="targetDate" value="${escapeHtml(dream.targetDate)}"></div>
      <div class="field"><label for="dreamStatus">状态</label><select id="dreamStatus" name="status"><option value="active" ${dream.status === "active" ? "selected" : ""}>进行中</option><option value="paused" ${dream.status === "paused" ? "selected" : ""}>暂时搁置</option><option value="completed" ${dream.status === "completed" ? "selected" : ""}>已实现</option></select></div>
      ${rangeField("importance", "重要性", dream.importance, "它与你真正重视的生活有多相关？")}
      ${rangeField("urgency", "紧迫性", dream.urgency, "是否存在时间窗口或现实期限？")}
      ${rangeField("momentum", "当前动力", dream.momentum, "你现在有多想开始？")}
    </div>`,
    onSubmit: data => {
      const title = String(data.get("title") || "").trim();
      if (!title) return false;
      const payload = {
        title, why: String(data.get("why") || "").trim(), vision: String(data.get("vision") || "").trim(),
        category: String(data.get("category")), horizon: String(data.get("horizon")), targetDate: String(data.get("targetDate") || ""),
        status: String(data.get("status")), importance: Number(data.get("importance")), urgency: Number(data.get("urgency")), momentum: Number(data.get("momentum")), updatedAt: nowIso()
      };
      if (existing) Object.assign(existing, payload);
      else {
        const created = { id: uid("dream"), ...payload, createdAt: nowIso() };
        state.dreams.push(created); selectedDreamId = created.id;
        logEvent("dream", `新增梦想：${title}`, { dreamId: created.id });
      }
      persist(); toast(existing ? "梦想已更新" : "梦想已收好。下一步，把它拆小。", "success");
    }
  });
  $$("input[type=range]").forEach(input => input.addEventListener("input", () => input.closest(".field").querySelector(".range-value").textContent = input.value));
}

function rangeField(name, label, value, help) {
  return `<div class="field"><label for="range-${name}">${label}</label><div class="range-line"><input id="range-${name}" type="range" min="1" max="5" step="1" name="${name}" value="${value}"><span class="range-value">${value}</span></div><span class="field-help">${help}</span></div>`;
}

function openTaskForm({ dreamId, parentId = null, task = null }) {
  const dream = dreamById(dreamId || task?.dreamId);
  if (!dream) return;
  const candidates = state.tasks.filter(item => item.dreamId === dream.id && item.id !== task?.id);
  openDialog({
    eyebrow: task ? "编辑任务" : parentId ? "继续往下拆" : "添加行动层级",
    title: task ? "调整这一步" : "这一步具体要做什么？",
    submitText: task ? "保存修改" : "加入行动路径",
    body: `<div class="field-grid">
      <div class="field-full"><label>所属梦想</label><input value="${escapeHtml(dream.title)}" disabled></div>
      <div class="field-full"><label for="taskParent">上一级任务</label><select id="taskParent" name="parentId"><option value="">作为顶层目标</option>${candidates.map(item => `<option value="${item.id}" ${(parentId || task?.parentId) === item.id ? "selected" : ""}>${escapeHtml(item.title)}</option>`).join("")}</select></div>
      <div class="field-full"><label for="taskTitle">动作名称 *</label><input id="taskTitle" name="title" required maxlength="100" value="${escapeHtml(task?.title || "")}" placeholder="用动词开头，例如：列出三位采访对象"></div>
      <div class="field-full"><label for="taskOutcome">怎样算完成？ *</label><input id="taskOutcome" name="outcome" required maxlength="180" value="${escapeHtml(task?.outcome || "")}" placeholder="例如：得到一份包含姓名和联系方式的清单"></div>
      <div class="field"><label for="taskMinutes">预计需要几分钟？</label><input id="taskMinutes" type="number" name="minutes" min="1" max="480" value="${Number(task?.minutes) || (parentId ? 15 : 30)}"></div>
      <div class="field"><label for="taskDue">计划日期</label><input id="taskDue" type="date" name="due" value="${escapeHtml(task?.due || "")}"></div>
      <div class="field-full"><span class="field-label">如果现在做，最大的阻力是什么？</span><div class="radio-cards"><label class="radio-card"><input type="radio" name="friction" value="unclear" ${(task?.friction || "unclear") === "unclear" ? "checked" : ""}><span><strong>不知道怎么开始</strong><small>继续明确第一步</small></span></label><label class="radio-card"><input type="radio" name="friction" value="effort" ${task?.friction === "effort" ? "checked" : ""}><span><strong>感觉太费力</strong><small>把范围再缩小</small></span></label><label class="radio-card"><input type="radio" name="friction" value="resource" ${task?.friction === "resource" ? "checked" : ""}><span><strong>缺少资源</strong><small>先找人、信息或工具</small></span></label><label class="radio-card"><input type="radio" name="friction" value="none" ${task?.friction === "none" ? "checked" : ""}><span><strong>可以直接开始</strong><small>安排 15 分钟执行</small></span></label></div></div>
      <div class="field-full"><div class="notice info">预计时间超过 15 分钟时，这一步会标记为“继续拆分”。给它添加更小的子任务，直到出现可以直接执行的动作。</div></div>
    </div>`,
    onSubmit: data => {
      const title = String(data.get("title") || "").trim();
      const outcome = String(data.get("outcome") || "").trim();
      if (!title || !outcome) return false;
      const minutes = clamp(Number(data.get("minutes")) || 15, 1, 480);
      const payload = { dreamId: dream.id, parentId: String(data.get("parentId") || "") || null, title, outcome, minutes, due: String(data.get("due") || ""), friction: String(data.get("friction") || "unclear"), status: task?.status || "todo", updatedAt: nowIso() };
      if (task) Object.assign(task, payload);
      else {
        const created = { id: uid("task"), ...payload, createdAt: nowIso() };
        state.tasks.push(created);
        logEvent("task", `新增任务：${title}`, { dreamId: dream.id, taskId: created.id });
      }
      persist(); toast(minutes <= 15 ? "很好，这已经是一个可执行的小行动。" : "已记录。它还需要继续拆到 15 分钟以内。", minutes <= 15 ? "success" : "");
    }
  });
}

function openQuickCapture() {
  const dreamOptions = state.dreams.map(dream => `<option value="${dream.id}">${escapeHtml(dream.title)}</option>`).join("");
  openDialog({
    eyebrow: "随手记下",
    title: "别让想法从指缝溜走",
    submitText: "保存记录",
    body: `<div class="field-grid"><div class="field"><label for="captureType">记录类型</label><select id="captureType" name="type"><option value="log">过程想法</option><option value="task" ${state.dreams.length ? "" : "disabled"}>新的行动</option><option value="dream">新的梦想</option></select></div><div class="field"><label for="captureDream">关联梦想</label><select id="captureDream" name="dreamId"><option value="">暂不关联</option>${dreamOptions}</select></div><div class="field-full"><label for="captureText">内容 *</label><textarea id="captureText" name="text" required maxlength="500" placeholder="此刻想到什么？"></textarea></div></div>`,
    onSubmit: data => {
      const text = String(data.get("text") || "").trim();
      const type = String(data.get("type"));
      const dreamId = String(data.get("dreamId") || "");
      if (!text) return false;
      if (type === "dream") {
        const created = { id: uid("dream"), title: text, why: "", vision: "", category: "其他", horizon: "长期愿景", targetDate: "", status: "active", importance: 3, urgency: 2, momentum: 3, createdAt: nowIso(), updatedAt: nowIso() };
        state.dreams.push(created); selectedDreamId = created.id; logEvent("dream", `快速记录梦想：${text}`, { dreamId: created.id });
      } else if (type === "task" && dreamId) {
        const created = { id: uid("task"), dreamId, parentId: null, title: text, outcome: "完成并留下可见结果", minutes: 15, due: "", friction: "unclear", status: "todo", createdAt: nowIso(), updatedAt: nowIso() };
        state.tasks.push(created); logEvent("task", `快速记录任务：${text}`, { dreamId, taskId: created.id });
      } else logEvent("note", text, dreamId ? { dreamId } : {});
      persist(); toast("已经替你收好了。", "success");
    }
  });
}

function openDreamMenu(dream) {
  openDialog({
    eyebrow: "梦想设置", title: dream.title,
    body: `<p>你可以暂时搁置一个方向，也可以删除它和所属任务。删除后，本机浏览器中的记录无法恢复；已同步到 Obsidian 的旧文件不会自动删除。</p><div class="heading-actions"><button type="button" class="button button-secondary" data-modal-action="toggle-pause">${dream.status === "paused" ? "恢复进行" : "暂时搁置"}</button><button type="button" class="button button-danger" data-modal-action="delete-dream">删除梦想与任务</button></div>`,
    onSubmit: null
  });
  $("[data-modal-action=toggle-pause]").addEventListener("click", () => { dream.status = dream.status === "paused" ? "active" : "paused"; dream.updatedAt = nowIso(); logEvent("dream", `${dream.status === "paused" ? "暂停" : "恢复"}梦想：${dream.title}`, { dreamId: dream.id }); $("#appDialog").close(); persist(); });
  $("[data-modal-action=delete-dream]").addEventListener("click", () => {
    if (!confirm(`确定删除“${dream.title}”及其所有任务吗？此操作无法撤销。`)) return;
    state.dreams = state.dreams.filter(item => item.id !== dream.id);
    state.tasks = state.tasks.filter(task => task.dreamId !== dream.id);
    selectedDreamId = state.dreams[0]?.id || null;
    $("#appDialog").close(); persist(); toast("已从本机记录中删除", "");
  });
}

function openHelp() {
  openDialog({
    eyebrow: "使用说明", title: "从梦想到 15 分钟行动",
    body: `<ol><li><strong>记录梦想：</strong>先写下名字和真正重要的理由，不必一开始就完整。</li><li><strong>判断优先级：</strong>调整重要性、紧迫性和当前动力；优先分会自动计算。</li><li><strong>逐层拆解：</strong>为梦想添加阶段目标，再为大任务添加子任务。只有 15 分钟以内的任务会进入“可执行”清单。</li><li><strong>开始专注：</strong>选择一个小行动，使用 15 分钟计时器执行。完成后记录过程。</li><li><strong>每日复盘：</strong>写下进展、阻力和明天的第一步。</li><li><strong>连接 Obsidian：</strong>在“Obsidian 存档”中选择 Vault。网站只在其中创建“拾光”目录。</li></ol><div class="notice info">隐私说明：应用没有账号系统，也不会把梦想内容发送到远程服务。清除浏览器站点数据会删除尚未同步的本机记录，请定期连接 Vault 或下载备份。</div>`,
    onSubmit: null
  });
}

function toggleTask(task) {
  if (!task) return;
  const done = task.status !== "done";
  task.status = done ? "done" : "todo";
  task.completedAt = done ? nowIso() : null;
  task.updatedAt = nowIso();
  logEvent(done ? "complete" : "task", `${done ? "完成" : "恢复"}任务：${task.title}`, { dreamId: task.dreamId, taskId: task.id });
  if (state.focus.taskId === task.id && done) resetFocus(false);
  persist();
  toast(done ? "完成了一小步，真好。" : "任务已恢复", done ? "success" : "");
}

function toggleFocus() {
  if (!state.focus.taskId) return;
  if (state.focus.running) {
    updateFocusRemaining();
    state.focus.running = false;
    state.focus.lastStartedAt = null;
    clearInterval(focusInterval); focusInterval = null;
    logEvent("focus-pause", `暂停专注：${taskById(state.focus.taskId)?.title || ""}`, { taskId: state.focus.taskId });
  } else {
    state.focus.running = true;
    state.focus.lastStartedAt = Date.now();
    startFocusTicker();
    logEvent("focus-start", `开始专注：${taskById(state.focus.taskId)?.title || ""}`, { taskId: state.focus.taskId });
  }
  persist({ render: false, sync: false });
  renderFocus();
}

function startFocusTicker() {
  clearInterval(focusInterval);
  focusInterval = setInterval(() => {
    updateFocusRemaining();
    syncTimerDisplay();
    if (state.focus.remaining <= 0) finishFocusRound();
  }, 500);
}

function updateFocusRemaining() {
  if (!state.focus.running || !state.focus.lastStartedAt) return;
  const elapsed = Math.floor((Date.now() - state.focus.lastStartedAt) / 1000);
  if (elapsed <= 0) return;
  state.focus.remaining = Math.max(0, state.focus.remaining - elapsed);
  state.focus.lastStartedAt = Date.now();
}

function syncTimerDisplay() {
  updateFocusRemaining();
  const time = $("#timerTime");
  const ring = $("#timerRing");
  if (!time || !ring) return;
  const minutes = Math.floor(state.focus.remaining / 60);
  const seconds = state.focus.remaining % 60;
  time.innerHTML = `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}<small>专注时间</small>`;
  ring.style.setProperty("--timer-progress", `${state.focus.remaining / 900 * 100}%`);
}

function finishFocusRound() {
  clearInterval(focusInterval); focusInterval = null;
  state.focus.running = false; state.focus.lastStartedAt = null; state.focus.remaining = 0;
  const task = taskById(state.focus.taskId);
  logEvent("focus", `完成 15 分钟专注：${task?.title || "未命名任务"}`, { taskId: task?.id, dreamId: task?.dreamId, minutes: 15 });
  persist({ render: false });
  renderFocus();
  toast("15 分钟到了。你已经让梦想向前移动。", "success");
  if ("Notification" in window && Notification.permission === "granted") new Notification("拾光 · 专注结束", { body: "15 分钟到了，记录一下结果吧。" });
}

function resetFocus(render = true) {
  clearInterval(focusInterval); focusInterval = null;
  state.focus.running = false; state.focus.lastStartedAt = null; state.focus.remaining = 900;
  persist({ render: false, sync: false });
  if (render) renderFocus();
}

function completeFocusTask(id) {
  const task = taskById(id);
  if (!task) return;
  const elapsed = Math.max(0, Math.round((900 - state.focus.remaining) / 60));
  if (elapsed > 0) logEvent("focus", `专注并完成：${task.title}`, { taskId: task.id, dreamId: task.dreamId, minutes: elapsed });
  toggleTask(task);
  resetFocus(false);
  renderFocus();
}

function toast(message, type = "") {
  const region = $("#toastRegion");
  const el = document.createElement("div");
  el.className = `toast ${type}`;
  el.textContent = message;
  region.appendChild(el);
  setTimeout(() => el.remove(), 3400);
}

function yaml(value) {
  return `"${String(value ?? "").replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n")}"`;
}

function safeName(value, fallback = "未命名") {
  const cleaned = String(value || fallback).replace(/[\\/:*?"<>|#\[\]]/g, "-").replace(/\s+/g, " ").trim().replace(/[. ]+$/g, "");
  return (cleaned || fallback).slice(0, 72);
}

function buildMarkdownFiles() {
  const files = [];
  const updated = nowIso();
  const dreamLines = state.dreams.slice().sort((a, b) => scoreDream(b) - scoreDream(a)).map(dream => `| [[梦想/${safeName(dream.title)}-${dream.id.slice(-5)}|${dream.title.replace(/\|/g, "\\|")}]] | ${scoreDream(dream)} | ${dreamProgress(dream.id)}% | ${dream.status} |`).join("\n");
  files.push({ path: "梦想总览.md", content: `---\ntype: dream-dashboard\nupdated: ${updated}\nsource: shiguang\n---\n\n# 梦想总览\n\n> 由「拾光 · 梦想行动舱」自动生成。请在网站中编辑结构化内容，避免下次同步覆盖手工修改。\n\n| 梦想 | 优先分 | 行动进度 | 状态 |\n|---|---:|---:|---|\n${dreamLines || "| 暂无梦想 | - | - | - |"}\n\n## 当前可执行行动\n\n${readyTasks().map(task => `- [ ] ${task.title}（${task.minutes} 分钟） · [[梦想/${safeName(dreamById(task.dreamId)?.title)}-${task.dreamId.slice(-5)}]]`).join("\n") || "- 暂无，请先拆解任务"}\n` });
  files.push({ path: "使用说明.md", content: `# 拾光存档说明\n\n本目录由「拾光 · 梦想行动舱」在你的明确授权下创建。\n\n- **梦想/**：每个梦想的愿景、动机、优先级和状态。\n- **计划与任务/**：按梦想组织的树形任务清单。\n- **每日复盘/**：每天一篇复盘。\n- **过程日志/**：按日期归档的操作与想法。\n- **梦想总览.md**：可执行行动和总体进度。\n\n> 安全设计：网站只会在你选定的 Vault 中创建或更新「拾光」目录，不会上传内容。\n` });

  state.dreams.forEach(dream => {
    const slug = `${safeName(dream.title)}-${dream.id.slice(-5)}`;
    const relatedTasks = state.tasks.filter(task => task.dreamId === dream.id);
    files.push({ path: `梦想/${slug}.md`, content: `---\ntype: dream\nid: ${yaml(dream.id)}\nstatus: ${yaml(dream.status)}\ncategory: ${yaml(dream.category)}\nhorizon: ${yaml(dream.horizon)}\ntarget_date: ${yaml(dream.targetDate || "")}\nimportance: ${Number(dream.importance) || 0}\nurgency: ${Number(dream.urgency) || 0}\nmomentum: ${Number(dream.momentum) || 0}\npriority_score: ${scoreDream(dream)}\ncreated: ${dream.createdAt}\nupdated: ${dream.updatedAt || dream.createdAt}\n---\n\n# ${dream.title}\n\n## 为什么重要\n\n${dream.why || "_尚未记录_"}\n\n## 想看到的结果\n\n${dream.vision || "_尚未记录_"}\n\n## 当前进度\n\n- 行动进度：${dreamProgress(dream.id)}%\n- 任务数量：${relatedTasks.length}\n- 可立即执行：${relatedTasks.filter(task => task.status !== "done" && task.minutes <= 15).length}\n\n## 相关计划\n\n- [[计划与任务/${slug}-行动路径|查看行动路径]]\n` });
    const taskMap = new Map(relatedTasks.map(task => [task.id, task]));
    const roots = relatedTasks.filter(task => !task.parentId || !taskMap.has(task.parentId));
    const taskLines = [];
    const walk = (task, depth) => {
      taskLines.push(`${"  ".repeat(depth)}- [${task.status === "done" ? "x" : " "}] ${task.title} ^${task.id}`);
      taskLines.push(`${"  ".repeat(depth + 1)}- 完成标准：${task.outcome || "完成这一步"}`);
      taskLines.push(`${"  ".repeat(depth + 1)}- 预计：${task.minutes} 分钟${task.minutes <= 15 ? " ✅ 可执行" : " ⚠️ 继续拆分"}`);
      relatedTasks.filter(child => child.parentId === task.id).forEach(child => walk(child, depth + 1));
    };
    roots.forEach(root => walk(root, 0));
    files.push({ path: `计划与任务/${slug}-行动路径.md`, content: `---\ntype: action-plan\ndream_id: ${yaml(dream.id)}\ndream: ${yaml(dream.title)}\nupdated: ${updated}\n---\n\n# ${dream.title} · 行动路径\n\n> 只有不超过 15 分钟的动作才算“准备好执行”。\n\n${taskLines.join("\n") || "_尚未添加任务_"}\n` });
  });

  state.reviews.forEach(review => files.push({ path: `每日复盘/${safeName(review.date)}.md`, content: `---\ntype: daily-review\ndate: ${review.date}\nmood: ${review.mood}\nupdated: ${review.updatedAt || review.createdAt}\n---\n\n# ${review.date} 每日复盘\n\n## 今天值得记住的进展\n\n${review.wins || "_未记录_"}\n\n## 遇到的阻力\n\n${review.blockers || "_未记录_"}\n\n## 明天最小的第一步\n\n- [ ] ${review.tomorrow || "待确定"}\n` }));

  const groupedLogs = state.logs.reduce((map, log) => { const key = dateKey(log.createdAt); (map[key] ||= []).push(log); return map; }, {});
  Object.entries(groupedLogs).forEach(([day, logs]) => files.push({ path: `过程日志/${day}.md`, content: `---\ntype: process-log\ndate: ${day}\nupdated: ${updated}\n---\n\n# ${day} 过程日志\n\n${logs.slice().reverse().map(log => `- ${new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit" }).format(new Date(log.createdAt))} · ${log.text}${log.minutes ? `（${log.minutes} 分钟）` : ""}`).join("\n")}\n` }));
  return files;
}

function openDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(DB_STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function idbGet(key) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const request = db.transaction(DB_STORE).objectStore(DB_STORE).get(key);
    request.onsuccess = () => resolve(request.result || null);
    request.onerror = () => reject(request.error);
  });
}

async function idbSet(key, value) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(DB_STORE, "readwrite");
    tx.objectStore(DB_STORE).put(value, key);
    tx.oncomplete = resolve; tx.onerror = () => reject(tx.error);
  });
}

async function idbDelete(key) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(DB_STORE, "readwrite");
    tx.objectStore(DB_STORE).delete(key);
    tx.oncomplete = resolve; tx.onerror = () => reject(tx.error);
  });
}

async function restoreVaultHandle() {
  if (!("indexedDB" in window)) return;
  try {
    vaultHandle = await idbGet(VAULT_HANDLE_KEY);
    if (vaultHandle) vaultPermission = await queryPermission(vaultHandle);
  } catch (error) { console.warn("无法恢复 Vault 授权", error); }
  updateSyncPill();
  if (currentView === "vault") renderVault();
}

async function queryPermission(handle) {
  if (!handle?.queryPermission) return "unknown";
  return handle.queryPermission({ mode: "readwrite" });
}

async function connectVault() {
  if (!("showDirectoryPicker" in window)) { toast("当前浏览器不支持文件夹授权，请使用 Markdown 下载备份。", "error"); return; }
  try {
    let handle = vaultHandle;
    if (!handle) handle = await window.showDirectoryPicker({ id: "shiguang-obsidian-vault", mode: "readwrite", startIn: "documents" });
    let permission = await queryPermission(handle);
    if (permission !== "granted" && handle.requestPermission) permission = await handle.requestPermission({ mode: "readwrite" });
    if (permission !== "granted") { vaultPermission = permission; toast("没有获得写入权限，未更改任何文件。", "error"); renderVault(); return; }
    vaultHandle = handle; vaultPermission = "granted";
    await idbSet(VAULT_HANDLE_KEY, handle);
    await syncToVault(true);
  } catch (error) {
    if (error.name !== "AbortError") { console.error(error); toast("连接失败，请确认选择的是可写文件夹。", "error"); }
  }
}

async function getNestedDirectory(root, parts) {
  let current = root;
  for (const part of parts) current = await current.getDirectoryHandle(part, { create: true });
  return current;
}

async function writeTextFile(root, path, content) {
  const parts = path.split("/");
  const fileName = parts.pop();
  const dir = await getNestedDirectory(root, parts);
  const handle = await dir.getFileHandle(fileName, { create: true });
  const writable = await handle.createWritable();
  await writable.write(content);
  await writable.close();
}

function scheduleVaultSync() {
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => syncToVault(false), 900);
}

async function syncToVault(requestPermission = false) {
  if (!vaultHandle) { if (requestPermission) setView("vault"); return; }
  try {
    let permission = await queryPermission(vaultHandle);
    if (permission !== "granted" && requestPermission && vaultHandle.requestPermission) permission = await vaultHandle.requestPermission({ mode: "readwrite" });
    vaultPermission = permission;
    if (permission !== "granted") { updateSyncPill("error", "等待 Vault 授权"); if (requestPermission) toast("请重新授权后再同步。", "error"); return; }
    updateSyncPill("syncing", "正在写入 Vault");
    const appRoot = await vaultHandle.getDirectoryHandle("拾光", { create: true });
    const files = buildMarkdownFiles();
    for (const file of files) await writeTextFile(appRoot, file.path, file.content);
    state.meta.lastSync = nowIso();
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    updateSyncPill("connected", "已同步到 Vault");
    if (currentView === "vault") renderVault();
    if (requestPermission) toast(`已写入 ${files.length} 个 Markdown 文件。`, "success");
  } catch (error) {
    console.error("同步失败", error);
    updateSyncPill("error", "同步失败");
    toast("同步失败：没有改动 Vault 之外的文件。请检查权限和磁盘空间。", "error");
  }
}

async function disconnectVault() {
  if (!confirm("断开后将停止自动同步，但不会删除 Vault 中已有的 Markdown。确定继续吗？")) return;
  try { await idbDelete(VAULT_HANDLE_KEY); } catch (error) { console.warn(error); }
  vaultHandle = null; vaultPermission = "unknown";
  updateSyncPill(); renderVault(); toast("已断开。Vault 中已有文件保持不变。", "");
}

function exportMarkdown() {
  const files = buildMarkdownFiles();
  const content = `---\ntype: shiguang-full-backup\nexported: ${nowIso()}\nfile_count: ${files.length}\n---\n\n# 拾光 · 完整 Markdown 备份\n\n> 下面按原始文件路径合并。你可以保留本文件，或按“原始路径”拆分到 Obsidian。\n\n${files.map(file => `\n---\n\n## 原始路径：${file.path}\n\n${file.content}`).join("\n")}`;
  const blob = new Blob([content], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url; anchor.download = `拾光-完整备份-${dateKey()}.md`; anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast("Markdown 备份已开始下载。", "success");
}

document.addEventListener("click", event => {
  const nav = event.target.closest("[data-view]");
  if (nav) { setView(nav.dataset.view); return; }
  const target = event.target.closest("[data-action]");
  if (!target) return;
  const action = target.dataset.action;
  const id = target.dataset.id;
  const actions = {
    "add-dream": () => openDreamForm(),
    "edit-dream": () => openDreamForm(dreamById(id)),
    "dream-menu": () => openDreamMenu(dreamById(id)),
    "quick-capture": openQuickCapture,
    "open-help": openHelp,
    "go-breakdown": () => setView("breakdown"),
    "go-focus": () => setView("focus"),
    "select-dream-breakdown": () => { selectedDreamId = id; setView("breakdown"); },
    "choose-breakdown-dream": () => { selectedDreamId = id; renderBreakdown(); },
    "add-task": () => openTaskForm({ dreamId: target.dataset.dreamId || selectedDreamId || $("[data-empty-dream]")?.dataset.emptyDream }),
    "add-child-task": () => { const parent = taskById(id); openTaskForm({ dreamId: parent?.dreamId, parentId: id }); },
    "edit-task": () => { const task = taskById(id); openTaskForm({ dreamId: task?.dreamId, task }); },
    "toggle-task": () => toggleTask(taskById(id)),
    "focus-task": () => { state.focus.taskId = id; resetFocus(false); setView("focus"); },
    "toggle-focus": toggleFocus,
    "reset-focus": () => resetFocus(true),
    "complete-focus-task": () => completeFocusTask(id),
    "connect-vault": connectVault,
    "sync-vault": () => syncToVault(true),
    "disconnect-vault": disconnectVault,
    "export-markdown": exportMarkdown
  };
  actions[action]?.();
});

document.addEventListener("change", event => {
  if (event.target.id === "focusTaskSelect") {
    state.focus.taskId = event.target.value; resetFocus(false); renderFocus();
  }
  if (event.target.matches("[data-setting]")) {
    state.settings[event.target.dataset.setting] = event.target.checked;
    persist({ render: false });
    if (currentView === "vault") renderVault();
  }
});

document.addEventListener("submit", event => {
  if (event.target.id !== "reviewForm") return;
  event.preventDefault();
  const data = new FormData(event.target);
  const existing = state.reviews.find(review => review.date === dateKey());
  const payload = { mood: Number(data.get("mood")) || 3, wins: String(data.get("wins") || "").trim(), blockers: String(data.get("blockers") || "").trim(), tomorrow: String(data.get("tomorrow") || "").trim(), updatedAt: nowIso() };
  if (existing) Object.assign(existing, payload);
  else state.reviews.push({ id: uid("review"), date: dateKey(), ...payload, createdAt: nowIso() });
  logEvent("review", `${existing ? "更新" : "完成"} ${dateKey()} 每日复盘`);
  persist(); toast("今天已经好好收尾了。", "success");
});

$("#menuButton").addEventListener("click", () => {
  const open = document.body.classList.toggle("nav-open");
  $("#menuButton").setAttribute("aria-expanded", String(open));
});
$("#mobileScrim").addEventListener("click", () => { document.body.classList.remove("nav-open"); $("#menuButton").setAttribute("aria-expanded", "false"); });

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && state.focus.running) { updateFocusRemaining(); syncTimerDisplay(); }
});

window.addEventListener("beforeunload", () => {
  updateFocusRemaining();
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
});

async function boot() {
  updateHeader();
  renderAll();
  await restoreVaultHandle();
  if (state.focus.running) startFocusTicker();
  if ("serviceWorker" in navigator && location.protocol !== "file:") navigator.serviceWorker.register("./sw.js").catch(() => {});
}

boot();
